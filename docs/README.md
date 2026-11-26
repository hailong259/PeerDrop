# PeerDrop Documentation

Technical architecture, local development, HTTPS setup, and implementation decision records for PeerDrop.

| Document | Scope |
| --- | --- |
| [System Architecture](architecture/peerdrop-architecture.md) | Control/data plane separation, pairing, auth, WebRTC signaling, protocol framing, OPFS durability, and threat model |
| [Local Runbook](development/local-runbook.md) | Local dev workflow, Docker Compose (HTTP/HTTPS), automated test gates, and troubleshooting |
| [Local SDK & HTTPS Setup](development/local-https.md) | Installing the pinned .NET SDK into `.dotnet/` and provisioning trusted local TLS certificates |
| [Implementation Decisions](development/implementation-decisions.md) | Chronological engineering decisions and technical tradeoffs |
