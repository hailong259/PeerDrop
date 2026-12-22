# Local SDK and TLS Setup

This guide explains how to configure the pinned .NET toolchain and trusted HTTPS certificates for interactive development and containerized browser verification.

## Containerized Isolated Browser Runner

All automated browser tests run inside a disposable Linux Docker image (`peerdrop-tests:pw1.65.1-sdk10.0.x`, tagged with the exact patch version from [`Dockerfile`](../../Dockerfile)) with Playwright `1.65.1`, the digest-pinned .NET `10.0.x` SDK from `Dockerfile`, D-Bus/Avahi mDNS, and Node `26.13.1`.

Key isolation properties:

- **Ephemeral CA & Keys**: Each run generates a fresh one-day test CA and `localhost` SAN leaf certificate via [`scripts/lib/certs.sh`](../../scripts/lib/certs.sh), installed solely inside the container's OS/NSS trust stores. Host trust stores are never modified.
- **Strict TLS Validation**: Playwright and Node test processes trust the container CA via `NODE_EXTRA_CA_CERTS` rather than setting `ignoreHTTPSErrors`.
- **Isolated Profiles**: Each test uses dedicated persistent Chromium desktop, Chromium mobile (Pixel 7 emulation), WebKit desktop, or WebKit mobile browser profiles cleaned up on exit.

Run any isolated test layer via:

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Harness
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer E2E -TestFiles pairing.spec.ts
```

## WebKit Runtime Notes

Playwright WebKit on Linux exposes the OPFS API in ephemeral contexts, but `getDirectory()` throws `UnknownError` unless backed by a persistent browser context. Compatibility and storage tests therefore use owned persistent contexts per test without mocking OPFS or WebRTC APIs.

D-Bus and `avahi-daemon` run inside the test container so WebKit's GLib WebRTC stack can register private `.local` ICE mDNS hostnames without modifying host networking.

## Local Application Toolchain

Pins across CI and local builds:

- **.NET SDK**: `10.0.x` feature band (`global.json` sets `10.0.100` with `rollForward: latestFeature`; `Dockerfile` digest-pins the container SDK and runtime `ASP.NET Core 10.0.16`). See [`global.json`](../../global.json) and [`Dockerfile`](../../Dockerfile).
- **Node.js**: `26.13.1` (see [`.nvmrc`](../../.nvmrc); `engines.node >= 26.0.0`).

[`scripts/dotnet.ps1`](../../scripts/dotnet.ps1) and [`scripts/Start-Local.ps1`](../../scripts/Start-Local.ps1) automatically prefer an isolated toolchain under `.dotnet/` when present, or fall back to any matching `dotnet` executable on `PATH` (cross-platform on Windows, macOS, and Linux).

### Installing an Isolated Local .NET SDK (Optional)

If you prefer not to modify your global .NET installation:

1. Download any `.NET SDK 10.0.x` archive matching the `10.0` feature band in [`global.json`](../../global.json) from Microsoft's official release metadata (or use `dotnet-install.sh` / `dotnet-install.ps1`), verify its checksum, and extract it into `.dotnet/` (gitignored).
2. Restore and build:

```powershell
pwsh -NoProfile -NonInteractive -File scripts/dotnet.ps1 restore PeerDrop.slnx --locked-mode
pwsh -NoProfile -NonInteractive -File scripts/dotnet.ps1 build PeerDrop.slnx --no-restore
npm ci
npm run typecheck
npm run build
```

### Local Interactive HTTPS

To run Vite with trusted HTTPS locally while proxying `/api`, `/health`, and `/hubs` to the loopback ASP.NET Core backend on `http://127.0.0.1:5080`:

```powershell
pwsh -NoProfile -File scripts/Start-Local.ps1 `
  -PublicOrigin https://localhost:5173 `
  -CertPem C:/path/localhost.crt `
  -KeyPem C:/path/localhost.key `
  -StunUrls stun:your-authorized-server:3478
```

Ensure the supplied certificate is already trusted by your browser and includes SAN entries for the `PublicOrigin` hostname.
