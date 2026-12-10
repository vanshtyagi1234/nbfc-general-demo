// DataRakshaq POC runtime: every platform call a client POC page makes.
//
// Load order on a POC page (see .claude/skills/datarakshaq-poc-building/templates/poc-page.html):
//   <script src="pocs/<slug>/config.js"></script>   -> window.POC_CONFIG
//   <script src="js/poc-runtime.js"></script>        -> window.Poc
//
// The page draws its own screens and calls:
//   await Poc.consent.open("registration")  -> { outcome: "granted" | "rejected" | "blocked" | "closed" }
//   await Poc.auth.sendOtp("9000011111")    -> requestId (throws with a readable message)
//   await Poc.auth.verifyOtp("123456")      -> session { principalId, name } (record picker included)
//   await Poc.consents.list()               -> [{ id, purpose, grantedAt }]
//   await Poc.consents.downloadReceipt(id, name)
//   Poc.links.open("preferences")           -> opens the patient portal page in a new tab
//   Poc.restart()                           -> signs out, clears saved choices, re-shows the cookie banner
//
// Built from the NBFC demo's index.html integration (pending -> linked consent,
// cookie-session bridge, restart) and the hospital demo's shared-phone record picker.
(function () {
  "use strict";

  var SDK_FILE = "esahamati.0.4.1.min.js";
  var COOKIE_BANNER_FILE = "cookie-banner.0.2.8.min.js";

  var cfg = window.POC_CONFIG;
  if (!cfg) throw new Error("poc-runtime.js: load pocs/<slug>/config.js first");
  var API = cfg.API_BASE;
  var ORG = cfg.ORG_ID;
  var CONSENT_UI = String(cfg.CONSENT_UI || "").replace(/\/+$/, "");
  var PENDING_KEY = "cmp_pending_session_" + ORG;
  var COOKIE_KEY = "cmp_cookie_session_" + ORG;

  var session = { token: null, principalId: null, name: "", phone: "", requestId: null };

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function isSafeUrl(value) {
    try {
      var u = new URL(value, window.location.href);
      return u.protocol === "https:" || u.protocol === "http:";
    } catch (e) { return false; }
  }

  function readStorage(key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } }
  function writeStorage(key, value) { try { window.localStorage.setItem(key, value); } catch (e) { console.warn("[poc] storage blocked:", e); } }
  function dropStorage(key) { try { window.localStorage.removeItem(key); } catch (e) { /* private browsing */ } }

  async function api(method, path, body, token) {
    var headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    var res = await fetch(API + path, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body) });
    var data = await res.json().catch(function () { return {}; });
    return { ok: res.ok && data.success !== false, status: res.status, body: data };
  }

  // ---------------------------------------------------------------- brand
  function applyBrand() {
    var b = cfg.BRAND || {};
    var root = document.documentElement.style;
    root.setProperty("--brand-primary", b.primaryColor);
    root.setProperty("--brand-secondary", b.secondaryColor);
    root.setProperty("--brand-accent", b.accentColor || b.primaryColor);
    if (b.fontFamily) root.setProperty("--brand-font", b.fontFamily);
    if (b.fontCssUrl && isSafeUrl(b.fontCssUrl)) {
      var link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = b.fontCssUrl;
      document.head.appendChild(link);
    }
    if (b.faviconUrl && isSafeUrl(b.faviconUrl)) {
      var icon = document.querySelector("link[rel='icon']") || document.createElement("link");
      icon.rel = "icon";
      icon.href = b.faviconUrl;
      document.head.appendChild(icon);
    }
    document.querySelectorAll("[data-brand]").forEach(function (el) {
      var key = el.getAttribute("data-brand");
      if (key === "logo") {
        if (b.logoUrl && isSafeUrl(b.logoUrl)) { el.src = b.logoUrl; el.alt = b.name || ""; }
        else el.hidden = true;
      } else if (b[key] != null) {
        el.textContent = b[key];
      }
    });
  }

  // The fixed strip that says this is a demonstration, so a page styled like the
  // client's own site is never taken for it.
  function mountDemoRibbon() {
    var b = cfg.BRAND || {};
    var bar = document.createElement("div");
    bar.className = "poc-ribbon";
    bar.setAttribute("role", "note");
    bar.innerHTML =
      "<span><strong>Demo</strong> &middot; DataRakshaq proof of concept for " + escapeHtml(b.fullName || b.name) +
      ". Not a live service; sign in with a demo patient and OTP " + escapeHtml(cfg.DEMO_OTP) + ".</span>" +
      "<span class='poc-ribbon-links'>" +
      "<a href='" + escapeHtml(cfg.ADMIN_URL) + "' target='_blank' rel='noopener'>Admin console</a>" +
      "<a href='#' data-poc-portal='login'>Patient portal</a>" +
      (cfg.OPERATORS && cfg.OPERATORS.length ? "<a href='" + escapeHtml(cfg.ADMIN_URL + "/assist/login") + "' target='_blank' rel='noopener'>Counter (operator)</a>" : "") +
      "<button type='button' data-poc-restart>Restart demo</button></span>";
    bar.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:2147483000;display:flex;gap:12px;flex-wrap:wrap;" +
      "justify-content:space-between;align-items:center;padding:8px 14px;background:#111827;color:#F9FAFB;" +
      "font:500 12px/1.4 system-ui,sans-serif";
    document.body.appendChild(bar);
    document.body.style.paddingBottom = "48px";
    bar.querySelectorAll("a").forEach(function (a) { a.style.cssText = "color:#F9FAFB;margin-left:12px;text-decoration:underline"; });
    var btn = bar.querySelector("[data-poc-restart]");
    btn.style.cssText = "margin-left:12px;padding:4px 10px;border:1px solid #F9FAFB;border-radius:6px;background:transparent;color:#F9FAFB;cursor:pointer;font:inherit";
    btn.addEventListener("click", function () { restart(); });
    bar.querySelector("[data-poc-portal]").addEventListener("click", function (e) { e.preventDefault(); openPortal("login"); });
  }

  // ---------------------------------------------------------------- SDK
  var sdkReady = new Promise(function (resolve) {
    if (window.location.protocol === "file:") {
      document.addEventListener("DOMContentLoaded", function () {
        var bar = document.createElement("div");
        bar.setAttribute("role", "alert");
        bar.textContent = "Serve this page over http(s) (npm run serve, then http://localhost:8000/): opened from disk, the consent pop-up and sign-in are blocked.";
        bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:12px;background:#B91C1C;color:#fff;font:600 14px system-ui;text-align:center";
        document.body.appendChild(bar);
      });
    }
    var pending = 2;
    function done() { if (--pending === 0) resolve(); }
    [CONSENT_UI + "/sdk/" + SDK_FILE, CONSENT_UI + "/sdk/" + COOKIE_BANNER_FILE].forEach(function (src) {
      var s = document.createElement("script");
      s.src = src;
      s.async = false;
      s.onload = done;
      s.onerror = function () { console.error("[poc] could not load " + src); done(); };
      document.head.appendChild(s);
    });
  });

  // ---------------------------------------------------------------- cookie banner
  function mountCookieBanner() {
    document.querySelectorAll("es-cookie-banner").forEach(function (el) { el.remove(); });
    var banner = document.createElement("es-cookie-banner");
    banner.setAttribute("org-id", ORG);
    banner.setAttribute("api-base", API);
    function capture(e) {
      var id = e.detail && e.detail.sessionId;
      if (typeof id === "string" && id) window.__cookieBannerSessionId = id;
    }
    banner.addEventListener("granted", capture);
    banner.addEventListener("withdrawn", capture);
    document.body.appendChild(banner);
    var stored = readStorage(COOKIE_KEY);
    if (stored) window.__cookieBannerSessionId = stored;
  }

  // ---------------------------------------------------------------- consent
  async function linkPending() {
    var sessionId = readStorage(PENDING_KEY);
    if (!sessionId || !session.token) return;
    var r = await api("POST", "/consent/pending/link", { orgId: ORG, sessionId: sessionId }, session.token);
    if (r.ok) dropStorage(PENDING_KEY);
    else console.warn("[poc] pending-consent link failed:", r.status, r.body.error);
  }

  async function linkCookieSession() {
    var sessionId = readStorage(COOKIE_KEY);
    if (!sessionId || !session.token) return;
    var r = await api("POST", "/consent/cookies/link-session", { orgId: ORG, sessionId: sessionId }, session.token);
    if (!r.ok) console.warn("[poc] cookie-session link failed:", r.status);
  }

  // Opens the consent screen for a profile key from config (PROFILE_CODES) or a raw
  // code. Signed in: recorded for the person (/consent/grant). Not signed in:
  // recorded anonymously (/consent/pending/grant) and linked after the OTP.
  async function openConsent(key) {
    await sdkReady;
    var code = (cfg.PROFILE_CODES && cfg.PROFILE_CODES[key]) || key;
    if (!window.customElements.get("es-consent-modal")) throw new Error("The consent screen did not load. Check your connection.");
    var modal = document.createElement("es-consent-modal");
    modal.setAttribute("org-id", ORG);
    modal.setAttribute("api-base", API);
    modal.setAttribute("consent-ui-base", CONSENT_UI);
    modal.setAttribute("profile-code", code);
    // TRADEOFF: the consent UI keeps a token it is handed for up to 24h and restores
    // it on later opens, so after Restart Demo the next run's first (anonymous)
    // screen can record against the previous person. Use a private window per run.
    if (session.token) modal.setAttribute("auth-token", session.token);
    document.body.appendChild(modal);

    return new Promise(function (resolve) {
      var settled = false;
      // Set synchronously on granted/rejected: the SDK's "close" can arrive while
      // the link call below is in flight, and must not override the decision.
      var decided = false;
      function finish(result) {
        if (settled) return;
        settled = true;
        setTimeout(function () { modal.remove(); }, 400);
        resolve(result);
      }
      async function record(e, outcome) {
        decided = true;
        var id = e.detail && e.detail.sessionId;
        if (typeof id === "string" && id.length > 0 && id.length <= 128) writeStorage(PENDING_KEY, id);
        if (session.token) await linkPending();
        finish({ outcome: outcome, detail: e.detail });
      }
      modal.addEventListener("granted", function (e) { record(e, "granted"); });
      modal.addEventListener("rejected", function (e) {
        // DPDP S.6: refusing a required purpose cannot unlock the next step.
        if (e.detail && e.detail.hadMandatory) { decided = true; return finish({ outcome: "blocked", detail: e.detail }); }
        record(e, "rejected");
      });
      modal.addEventListener("close", function () { if (!decided) finish({ outcome: "closed" }); });
      modal.addEventListener("error", function (e) {
        finish({ outcome: "error", message: (e.detail && e.detail.message) || "The consent screen failed." });
      });
      setTimeout(function () {
        modal.open = true;
        modal.show().catch(function (err) { finish({ outcome: "error", message: err.message }); });
      }, 50);
    });
  }

  // ---------------------------------------------------------------- sign-in
  function normalisePhone(input) {
    var digits = String(input || "").replace(/\D/g, "");
    if (digits.length === 12 && digits.indexOf("91") === 0) digits = digits.slice(2);
    if (!/^[6-9]\d{9}$/.test(digits)) throw new Error("Enter a valid 10-digit mobile number.");
    return "+91" + digits;
  }

  async function sendOtp(phoneInput) {
    var phone = normalisePhone(phoneInput);
    var r = await api("POST", "/auth/otp/send", { orgId: ORG, phone: phone });
    if (!r.ok) throw new Error(r.body.error || "Couldn't send the code. Please try again.");
    session.phone = phone;
    session.requestId = r.body.data.requestId;
    return session.requestId;
  }

  async function verifyOtp(otp) {
    if (!/^\d{6}$/.test(String(otp))) throw new Error("Enter all 6 digits.");
    var r = await api("POST", "/auth/otp/verify", { requestId: session.requestId, otp: String(otp) });
    if (!r.ok) {
      // An unknown number gets a "sent" with no code stored, so a failure here may
      // be a wrong code or a number that is not a patient of this organisation.
      throw new Error("That code didn't work. Use " + cfg.DEMO_OTP + " with one of the demo patients.");
    }
    var data = r.body.data;
    if (data.recordSelectionRequired) data = await chooseRecord(data);
    if (!data) throw new Error("Sign-in cancelled.");
    session.token = data.token;
    session.principalId = data.principalId;
    session.name = data.name || session.name;
    await linkPending();
    await linkCookieSession();
    return { principalId: session.principalId, name: session.name, phone: session.phone };
  }

  function endUnusedSession(token) {
    if (!token) return;
    fetch(API + "/auth/principal/logout", { method: "POST", keepalive: true, headers: { Authorization: "Bearer " + token } }).catch(function () { /* best effort */ });
  }

  // More than one person uses this phone (a family number at a hospital): ask which.
  async function chooseRecord(data) {
    var candidates = data.recordSelectionBlocked ? [] : (data.candidates || []);
    if (candidates.length < 2) {
      endUnusedSession(data.token);
      throw new Error("More than one person uses this number and their records look the same. Please ask the front desk.");
    }
    var chosen = await new Promise(function (resolve) {
      var overlay = document.createElement("div");
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Which patient are you?");
      overlay.className = "poc-dialog";
      var html = "<div class='poc-dialog-box'><h3>Which patient are you?</h3><p>More than one person uses this mobile number.</p>";
      candidates.forEach(function (c, i) {
        var bits = [];
        if (c.customerIdHint) bits.push("ID ending " + c.customerIdHint);
        if (c.createdMonth) bits.push("added " + c.createdMonth);
        html += "<button type='button' data-i='" + i + "'>" + escapeHtml(c.nameHint || "Name not available") +
          (bits.length ? " (" + escapeHtml(bits.join(", ")) + ")" : "") + "</button>";
      });
      html += "<button type='button' data-cancel>Cancel</button></div>";
      overlay.innerHTML = html;
      overlay.addEventListener("click", function (e) {
        var t = e.target.closest("button");
        if (!t) return;
        overlay.remove();
        resolve(t.hasAttribute("data-cancel") ? null : candidates[Number(t.getAttribute("data-i"))].principalId);
      });
      document.body.appendChild(overlay);
    });
    if (!chosen) { endUnusedSession(data.token); return null; }
    var r = await api("POST", "/auth/principal/select-record", { principalId: chosen }, data.token);
    if (!r.ok) {
      if (r.body.code === "RECORDS_INDISTINGUISHABLE") endUnusedSession(data.token);
      throw new Error("We could not open that record. Please try again.");
    }
    return r.body.data;
  }

  // ---------------------------------------------------------------- consents
  async function listConsents() {
    if (!session.token) throw new Error("Sign in first.");
    var r = await api("GET", "/consent/" + encodeURIComponent(session.principalId), undefined, session.token);
    if (!r.ok) throw new Error(r.body.error || "Couldn't load your consents.");
    return ((r.body.data && r.body.data.consents) || [])
      .filter(function (c) { return c.status === "granted"; })
      .map(function (c) { return { id: c.consentId, purpose: c.purposeName || c.purposeCode, grantedAt: c.grantedAt }; });
  }

  async function downloadReceipt(consentId, label) {
    var res = await fetch(API + "/consent/artifact/" + encodeURIComponent(consentId) + "/download", {
      headers: { Authorization: "Bearer " + session.token }
    });
    if (!res.ok) throw new Error("Download failed (" + res.status + ").");
    var blob = await res.blob();
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = String(label || "consent-receipt").replace(/[^\w.-]+/g, "-") + ".html";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ---------------------------------------------------------------- links
  // Patient portal pages: login, preferences, data-access, correction, grievance,
  // nominee, notice, cookies, dashboard. The page asks for its own OTP sign-in.
  function portalUrl(slug) {
    var url = new URL(CONSENT_UI + "/" + ORG + "/" + (slug || "login"));
    var cookieSession = window.__cookieBannerSessionId;
    if (typeof cookieSession === "string" && cookieSession.length > 0 && cookieSession.length <= 128) {
      url.searchParams.set("cookie_session", cookieSession);
    }
    return url.toString();
  }
  function openPortal(slug) { window.open(portalUrl(slug), "_blank", "noopener"); }

  // ---------------------------------------------------------------- restart
  function clearSavedChoices() {
    try {
      for (var i = window.localStorage.length - 1; i >= 0; i--) {
        var key = window.localStorage.key(i);
        if (key && key.indexOf("cmp_") === 0) window.localStorage.removeItem(key);
      }
    } catch (e) { /* private browsing */ }
    document.cookie.split(";").forEach(function (c) {
      var name = c.split("=")[0].trim();
      if (!name) return;
      var expired = name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
      document.cookie = expired;
      document.cookie = expired + "; domain=" + window.location.hostname;
    });
    window.__cookieBannerSessionId = undefined;
  }

  function restart() {
    endUnusedSession(session.token);
    session = { token: null, principalId: null, name: "", phone: "", requestId: null };
    clearSavedChoices();
    mountCookieBanner();
    window.dispatchEvent(new CustomEvent("poc:restart"));
  }

  // ---------------------------------------------------------------- boot
  document.addEventListener("DOMContentLoaded", function () {
    applyBrand();
    mountDemoRibbon();
    sdkReady.then(mountCookieBanner);
  });

  window.Poc = {
    config: cfg,
    escapeHtml: escapeHtml,
    session: function () { return { signedIn: Boolean(session.token), principalId: session.principalId, name: session.name, phone: session.phone }; },
    consent: { open: openConsent },
    auth: { sendOtp: sendOtp, verifyOtp: verifyOtp, logout: function () { endUnusedSession(session.token); session.token = null; } },
    consents: { list: listConsents, downloadReceipt: downloadReceipt },
    links: { portalUrl: portalUrl, open: openPortal, admin: cfg.ADMIN_URL, operator: cfg.ADMIN_URL + "/assist/login" },
    restart: restart,
  };
})();
