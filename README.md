# PeerDrop

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![.NET 10](https://img.shields.io/badge/.NET-10.0-512BD4)](global.json)
[![React 19](https://img.shields.io/badge/React-19-61DAFB)](src/web/package.json)

PeerDrop transfers files and text directly between two paired browsers over native WebRTC `RTCDataChannel`s—with zero server-side file storage, SHA-256 integrity verification, and crash-safe resume.

## Key Features

- **Direct Peer-to-Peer Transfer**: File bytes and text snippets travel directly between peers over DTLS-encrypted WebRTC DataChannels.
- **QR Code & 5-Character Pairing**: Invite a second device via QR code, invitation link, or 5-character code (with optional quick-pair mode).
- **Ordered Batch Transfers**: Send batches of up to 1,024 files sequentially with unified progress, speed/ETA telemetry, pause/cancel, and inline media preview.
- **Durable Storage & 2-Tier Auto-Resume**: Blocks are verified incrementally with SHA-256 inside a Web Worker, persisted to OPFS, and automatically resumed across transient WebRTC/tab reconnects or manual re-selection.
- **Direct Folder Export & Browser Fallback**: Streams verified files to a user-selected local folder via the File System Access API (with browser download fallback when directory picking is unavailable).
- **Resilient Signaling**: ASP.NET Core SignalR control plane with keepalive/reconnect recovery, single-use transfer permits, strict `PublicOrigin` + CSRF protection, and optional STUN/TURN support.
- **Bilingual UI**: Built-in English (default) and Vietnamese (`EN / VI`) localization with Light, Dark, and System themes.

## Architecture Overview

```text
Browser A (Sender) ──[HTTPS/SignalR: Pairing, SDP/ICE, Permits]──▶ ASP.NET Core Server
        ▲                                                                   │
        │                                                                   ▼
        └────────[WebRTC DTLS DataChannel: Binary Chunks & Control]──── Browser B (Receiver)
```

- **Control Plane (`src/server`)**: Ephemeral actor authentication, session lifecycle, SignalR signaling hub (`/hubs/peer`), STUN/TURN configuration, and health endpoints (`/health/live`, `/health/ready`; `/health/diag` in Development/Testing only).
- **Data Plane (`src/web`)**: React 19 + TypeScript client implementing WebRTC negotiation, block-level SHA-256 framing, OPFS durable journaling, and File System Access directory export.

See [docs/architecture/peerdrop-architecture.md](docs/architecture/peerdrop-architecture.md) for the full architecture specification.

## Quick Start

### Run with Docker Compose

```sh
docker compose up --build
```

Open `http://localhost:8080`. To invite a second device on your LAN or behind a reverse proxy, set `PeerDrop__PublicOrigin` to the reachable origin (which controls invitation links, QR codes, and host/CSRF validation):

```sh
PeerDrop__PublicOrigin=http://192.168.1.10:8080 docker compose up --build
```

Set `PEERDROP_HOST_PORT` if publishing on a non-default port. See [docs/development/local-runbook.md](docs/development/local-runbook.md) for optional HTTPS (`compose.https.yaml`), TURN relay (`compose.turn.yaml`), and reverse-proxy configuration.

#### Optional TURN Relay & Reverse Proxy

- **TURN relay (`compose.turn.yaml`)**: Attach `compose.turn.yaml` with `PEERDROP_TURN_SERVER`, `PEERDROP_TURN_SECRET`, and `PEERDROP_TURN_EXTERNAL_IP` when direct P2P cannot traverse restrictive NATs (see [local-runbook.md](docs/development/local-runbook.md#compose-deployment)).
- **Reverse proxy**: Set `PeerDrop__PublicOrigin` to the public HTTPS URL and `PeerDrop__TrustedProxies__0` to your proxy IP. Do not re-add or overwrite PeerDrop's `Content-Security-Policy` or `Strict-Transport-Security` headers at the proxy.

### Run Prebuilt Docker Hub Image

Multi-arch images (`linux/amd64`, `linux/arm64`) are published automatically by [CD](.github/workflows/cd.yml) on pushes to `main` (`:edge`) and `v*` release tags (`:latest` is available starting from the first tagged release). Configure `DOCKERHUB_USERNAME` as a **repository variable** (it is not a secret, and the scheduled edge scan needs it outside the `production` environment) and `DOCKERHUB_TOKEN` as a secret in the `production` GitHub environment:

```sh
docker run --rm -p 8080:8080 \
  -e PeerDrop__PublicOrigin=http://localhost:8080 \
  -v peerdrop-keys:/home/app/.aspnet/DataProtection-Keys \
  <dockerhub-username>/peerdrop:edge
```

### Local Development

Prerequisites: **Node.js 26+** (see [`.nvmrc`](.nvmrc)), **.NET 10 SDK** (see [global.json](global.json)), and **PowerShell 7 (`pwsh`)**.

```powershell
npm ci
pwsh -NoProfile -NonInteractive -File scripts/dotnet.ps1 build PeerDrop.slnx
npm run start:local
```

The Vite frontend runs at `http://localhost:5173` and proxies `/api`, `/health`, and `/hubs` to the ASP.NET Core backend at `http://127.0.0.1:5080`.

## Verification

### Fast Local Checks

```sh
npm run check
```

Runs Oxlint (`--type-aware --deny-warnings`), Prettier formatting check, TypeScript project build checks (`tsc -b`), Vitest unit/DOM coverage thresholds, production bundle leakage + size budget checks, and `.NET` Release build + tests.

### Containerized Acceptance Gates

Requires Docker Desktop (Linux containers), PowerShell 7, Node/npm, and Git:

```sh
npm run test:gate -- -Layer Unit
npm run test:gate -- -Layer All
npm run test:compose
```

## Documentation

- [Documentation Index](docs/README.md)
- [System Architecture](docs/architecture/peerdrop-architecture.md)
- [Architecture Decision Records](docs/adr/README.md)
- [Local Runbook & Verification Gates](docs/development/local-runbook.md)
- [Local SDK & HTTPS Setup](docs/development/local-https.md)
- [Releasing PeerDrop](docs/development/releasing.md)

## Contributing & Security

- Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a pull request.
- Report security issues privately as described in [SECURITY.md](SECURITY.md).
- Licensed under the [MIT License](LICENSE).
