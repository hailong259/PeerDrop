# ADR 0005: Application-Managed CSP, HSTS, and Safe Media Preview

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

PeerDrop previews untrusted received files (`text/*`, images, audio/video, PDFs) inside the browser on the same origin as the authenticated SignalR/API control plane. An unsafe `<iframe sandbox="allow-scripts allow-same-origin">` or missing Content Security Policy would allow active HTML/SVG/JS payloads in received files to escape sandboxing and make authenticated requests to `/api/*`.

Furthermore, inline scripts in `index.html` violate `script-src 'self'`, while Chromium refuses to render `blob:` PDFs inside an `<iframe sandbox>`.

## Decision

- Emit strict security headers directly in `SecurityHeaders` middleware (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`), plus `Strict-Transport-Security` (`max-age=31536000; includeSubDomains`) strictly when `PeerDrop:PublicOrigin` uses HTTPS.
- Restrict CSP to `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src blob:; frame-src blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; connect-src 'self' <wsOrigin>`.
- Move pre-paint theme initialization into an external same-origin script [`src/web/public/theme-boot.js`](../../src/web/public/theme-boot.js) loaded before stylesheets so dark mode renders without FOUC or `'unsafe-inline'`.
- Render text previews as escaped React text inside a size-bounded `<pre>` (`MAX_TEXT_PREVIEW_BYTES`) and render PDFs in a sandbox-free `<iframe>` backed by a newly constructed `Blob` with forced MIME type `application/pdf` (verified by `%PDF-` signature), while keeping images/video/audio in native `<img>`, `<video>`, and `<audio>` elements.

## Consequences

- Reverse proxies must **not** duplicate or override these response headers.
- Active HTML/SVG scripts inside downloaded files cannot execute under PeerDrop's origin while Chrome PDF preview, OPFS workers, and WebSocket signaling continue working under `script-src 'self'`.
