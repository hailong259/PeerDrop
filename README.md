# PeerDrop

Browser-to-browser file transfer for two approved peers, with five-character pairing codes, SignalR signaling and a native WebRTC DataChannel. Files use incremental SHA-256, durable OPFS/IndexedDB checkpoints, recovery and explicit export confirmation. A healthy approved transfer continues when signaling expires or restarts.

The MVP uses STUN only. Failed direct connectivity produces an error; there is no TURN or server upload fallback. One active file per session, foreground operation, and storage/export capability checks define the current scope. No universal maximum file size is promised.

- [Architecture](docs/architecture/peerdrop-architecture.md)
- [Local runbook and automated gates](docs/development/local-runbook.md)
- [Measured acceptance](docs/validation/mvp-acceptance.md)
- [Implementation decisions and tradeoffs](docs/development/implementation-decisions.md)
- [Implementation plan](docs/superpowers/plans/2026-11-13-peerdrop-mvp.md)

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer All
```

Requires PowerShell 7, Node/npm, Git and Docker Desktop in Linux-container mode. The runner provisions isolated TLS, services and persistent browser profiles automatically. Chromium/WebKit desktop and mobile-emulated results describe the reported runner; physical Android/iOS, native OS Files dialogs and Internet NAT traversal are outside this phase's measurements.
