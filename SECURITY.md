# Security Policy

## Supported Versions

Security fixes are applied to the `main` branch and latest tagged release.

| Version | Supported          |
| ------- | ------------------ |
| `main`  | :white_check_mark: |

## Security Architecture Summary

PeerDrop is designed around strict separation between signaling and data transfer:

- **Direct P2P Data Plane**: File bytes and text messages travel directly between browsers over WebRTC DTLS-encrypted `RTCDataChannel`s—never stored on or proxied through the ASP.NET Core signaling server.
- **Ephemeral Actor Credentials**: Browser sessions authenticate with short-lived, cryptographically random tokens stored in `HttpOnly`, `SameSite=Strict` cookies (`__Host-peerdrop` over HTTPS).
- **Origin & CSRF Enforcement**: All `/api` and `/hubs` routes enforce `PublicOrigin` host/origin validation and `X-CSRF-TOKEN` antiforgery checks.
- **Single-Use Transfer Permits**: File and batch offers require short-lived, actor-bound SignalR permits before data transfer begins.
- **Integrity Verification**: Every transferred block and completed file is verified with SHA-256 (`@noble/hashes` inside a dedicated Web Worker) before export/confirmation.
- **STUN-Only / Bounded TURN Policy**: By default, only local host candidates and credential-free `stun:`/`stuns:` URLs are permitted unless TURN relay is explicitly configured.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, please report them privately using **GitHub Security Advisories** ("Report a vulnerability" under the **Security** tab of this repository).

Please include:

- A clear description of the vulnerability and its potential impact
- Steps to reproduce or a minimal proof-of-concept
- Any relevant browser/server environment details (`PublicOrigin`, reverse proxy, Docker Compose, etc.)

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
