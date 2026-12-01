# Security Policy

## Supported Versions

Security fixes are applied to the `main` branch and latest tagged release.

| Version | Supported |
| --- | --- |
| `main` | :white_check_mark: |
| latest release (`v*` tags) | :white_check_mark: |

## Security Architecture Summary

PeerDrop is designed around strict separation between signaling and data transfer:

- **Direct P2P Data Plane**: File bytes and text messages travel directly between browsers over WebRTC DTLS-encrypted `RTCDataChannel`s—never stored on or proxied through the ASP.NET Core signaling server.
- **Ephemeral Actor Credentials**: Browser sessions authenticate with short-lived, cryptographically random tokens stored in `HttpOnly`, `SameSite=Strict` cookies (`__Host-peerdrop` over HTTPS).
- **Origin, CSRF & Security Header Enforcement**: All `/api` and `/hubs` routes enforce `PublicOrigin` host/origin validation and `X-CSRF-TOKEN` checks; every response carries strict `Content-Security-Policy` (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, and `Strict-Transport-Security` (when `PublicOrigin` uses HTTPS).
- **Rate Limits & Bounded State**: Per-IP and per-actor sliding-window rate limiters plus validated startup `PeerDrop:Limits` caps protect memory and signaling endpoints; `/health/diag` is disabled in Production.
- **Single-Use Transfer Permits**: File and batch offers require short-lived, actor-bound SignalR permits before data transfer begins.
- **Integrity Verification**: Every transferred block and completed file is verified with SHA-256 (`@noble/hashes` and WebCrypto inside dedicated Web Workers) before export/confirmation; untrusted text and PDF previews use size-bounded escaped `<pre>` blocks and fixed-MIME Blob isolation without `<iframe sandbox="allow-scripts allow-same-origin">`.
- **STUN-Only / Bounded TURN Policy**: By default, only local host candidates and credential-free `stun:`/`stuns:` URLs are permitted; optional `compose.turn.yaml` TURN credentials validate against weak/default secrets on startup and reject relay transfers above 300 MiB.
- **Hardened Supply Chain & Container**: Release container images run non-root on chiseled Ubuntu (paired with Compose runtime hardening `read_only: true`, `cap_drop: ALL`, `no-new-privileges:true` in `compose.yaml`), pinned by digest and accompanied by Trivy scans, SPDX SBOMs, SLSA provenance, and keyless Cosign signatures.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, please report them privately using **GitHub Security Advisories** ("Report a vulnerability" under the **Security** tab of this repository).

Please include:

- A clear description of the vulnerability and its potential impact
- Steps to reproduce or a minimal proof-of-concept
- Any relevant browser/server environment details (`PublicOrigin`, reverse proxy, Docker Compose, etc.)

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
