# PeerDrop

PeerDrop transfers files directly between two approved browsers over a native WebRTC DataChannel. Invite the second device with a QR code or link. A batch contains up to 32 files and transfers them in order after the receiver chooses a writable directory. The app verifies each file with SHA-256 before confirming it was saved. A healthy file already transferring can finish when signaling expires or restarts.

The connection uses local ICE candidates and optional STUN servers. Failed direct connectivity produces an error. Available browser storage and foreground operation affect the file sizes each device can receive.

- [Architecture](docs/architecture/peerdrop-architecture.md)
- [Local runbook and automated gates](docs/development/local-runbook.md)
- [Measured acceptance](docs/validation/batch-transfer-acceptance.md)
- [Implementation decisions and tradeoffs](docs/development/implementation-decisions.md)
- [Batch transfer design](docs/superpowers/specs/2026-11-18-peerdrop-batch-transfer-design.md)
- [Implementation plan](docs/superpowers/plans/2026-11-18-peerdrop-batch-transfer.md)

## Run with Compose

```sh
docker compose up --build
```

Open `http://localhost:8080`. To invite a second device, set `PeerDrop__PublicOrigin` to the address and port it can reach. That origin determines the link and QR code. Set `PEERDROP_HOST_PORT` if you choose a different published port. See the [runbook](docs/development/local-runbook.md) for LAN access, optional HTTPS and browser requirements for receiving files.

## Automated verification

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer All
pwsh -NoProfile -NonInteractive -File scripts/Test-Compose.ps1
```

Requires PowerShell 7, Node/npm, Git and Docker Desktop in Linux-container mode. The runner provisions isolated TLS, services and persistent browser profiles automatically. Chromium/WebKit desktop and mobile-emulated results describe the reported runner; physical Android/iOS, native OS Files dialogs and Internet NAT traversal are outside this phase's measurements.
