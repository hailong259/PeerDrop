# PeerDrop Documentation

Technical architecture, architectural decision records, local development, HTTPS setup, and release procedures for PeerDrop.

| Document | Scope |
| --- | --- |
| [System Architecture](architecture/peerdrop-architecture.md) | Control/data plane separation, pairing, auth, WebRTC signaling, protocol framing, OPFS durability, and threat model |
| [Architecture Decision Records](adr/README.md) | MADR records for key design, security, linting, container, and release decisions |
| [Local Runbook](development/local-runbook.md) | Local dev workflow, Docker Compose (HTTP/HTTPS/TURN), automated test gates, and troubleshooting |
| [Local SDK & HTTPS Setup](development/local-https.md) | Installing the pinned .NET SDK into `.dotnet/` and provisioning trusted local TLS certificates |
| [Releasing PeerDrop](development/releasing.md) | Semantic versioning, release checklist, `v*` tag triggers, and signed container publishing |
