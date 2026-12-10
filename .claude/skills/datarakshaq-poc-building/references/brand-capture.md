# Making the POC look like the client's website

The client should open the POC and recognise their own site: same logo, same colours, same type, a header
and hero built the way theirs are. The demo ribbon at the bottom is what says it is not the real site.

## Steps

1. `node $S/extract-brand.mjs https://client.example` - reads the home page and its same-site stylesheets.
2. Open the client's site yourself if you can (a browser tool, or a web-fetch agent asked to describe the
   header, nav labels, hero, buttons and footer). The JSON gives values; it does not give layout.
3. Choose, then save the logo: `node $S/extract-brand.mjs https://client.example --slug <slug> --logo <url> --favicon <url>`.
4. Put the values in `poc.json` → `brand`; the provisioner sends primary/secondary/logo/font to the org, so
   the consent pop-up, cookie banner, receipts and portal match too.

## Choosing colours

- **Primary** = the colour of their main buttons and links ("Book Appointment", "Apply Now"). Usually the
  most-used saturated colour in `colours.brandLike`, or the logo's main colour.
- **Secondary** = their dark header / footer / heading colour (often a navy or a deep brand tone).
- **Accent** = a second brand colour if they have one (teal next to navy, orange next to blue); else = primary.
- Distrust: framework defaults (`--primary: #007bff`, `#0d6efd` Bootstrap blue, `#6c757d` grey,
  `#3B82F6` Tailwind blue) unless the site really uses them; `theme-color` of `#ffffff`; `og:image` (usually a
  banner). Example: maxhealthcare.in declares Bootstrap's `--primary: #007bff`, but its real colours are the
  most-used `#003A70` (navy) and `#35B6B4` (teal).
- White text must stay readable on the primary button (contrast 4.5:1); darken the primary slightly if not.
- All values `#RRGGBB`.

## Logo and favicon

- Prefer an SVG or a wide PNG from `logoCandidates` whose alt/class says logo. Look at it before choosing:
  some sites put a white logo on a dark header (then the template's white header needs the dark variant,
  or make the header the secondary colour).
- The script refuses an SVG with scripts or event handlers.
- Favicon: the largest `apple-touch-icon` / `icon` PNG.
- Files land in `assets/<slug>/` and are committed. The org's `logoUrl` points at the published copy
  (`publicBaseUrl` + `logoPath`), never at the client's own server (it may block hotlinking or change).

## Font

- Use the font from `fonts` that is their body/heading font; if `googleFontsCss` has it, put that URL in
  `brand.fontCssUrl` and the family in `brand.fontFamily` with fallbacks: `"Poppins, system-ui, sans-serif"`.
- A licensed font (Typekit, self-hosted commercial) cannot be copied: pick the closest Google Font and say so.

## Layout

Rebuild the header (logo left, their nav labels, a call-to-action button shaped like theirs), and a hero in
their style (gradient, photo-like block, or flat colour). Keep the journey cards centred and simple: the
point of the demo is the consent flow, not a site clone. Don't copy their photographs, copy or trademarks
beyond the logo and name the client has agreed to show in their own POC.
