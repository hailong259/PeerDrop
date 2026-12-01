# ADR 0005: Application-Managed CSP, HSTS, and Safe Media Preview

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

PeerDrop previews untrusted received files (`text/*`, images, audio/video, PDFs) inside the browser on the same origin as the authenticated SignalR/API control plane. An unsafe `<iframe sandbox="allow-scripts allow-same-origin">` or missing Content Security Policy would allow active HTML/SVG/JS payloads in received files to escape sandboxing and make authenticated requests to `/api/*`.

Furthermore, inline scripts in `index.html` violate `script-src 'self'`, while Chromium refuses to render `blob:` PDFs inside an `<iframe sandbox>`.

## Considered Options

1. **Application-managed CSP/HSTS headers (registered via `OnStarting`), external `theme-boot.js`, escaped text `<pre>` preview, and magic-byte-verified sandbox-free PDF `<iframe>`.**
2. **Hosting previews on a separate sandbox domain with wildcard CORS / cross-origin messaging.**
3. **Permitting `'unsafe-inline'` scripts or keeping `<iframe sandbox="allow-scripts allow-same-origin">` on the main origin.**

## Decision Outcome

Chosen option: **Option 1** — emit strict security headers in `SecurityHeaders` middleware via `Response.OnStarting(...)` so headers survive error `Response.Clear()` (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, and conditional HTTPS HSTS), move theme bootstrap into external [`src/web/public/theme-boot.js`](../../src/web/public/theme-boot.js), escape text previews inside bounded `<pre>` (`MAX_TEXT_PREVIEW_BYTES`), and render `%PDF-`-validated PDFs in a sandbox-free `<iframe>` backed by a newly constructed `application/pdf` `Blob`.

### Consequences

- **Pros:** Active HTML/SVG/JS payloads inside downloaded files cannot execute under PeerDrop's origin; zero-FOUC dark mode works under `script-src 'self'`; Chromium native PDF viewer, OPFS workers, and error responses retain full header protections.
- **Cons:** Reverse proxies must not duplicate or override PeerDrop's security headers; non-PDF/non-media document types (such as arbitrary HTML) are excluded from inline rendering and must be saved/opened outside the origin.
