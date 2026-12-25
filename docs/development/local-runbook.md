# Local development and automated verification

Run commands from the implementation checkout. Compose serves the frontend, API and SignalR from one origin. In local development, Vite proxies API and SignalR to a loopback ASP.NET Core process. File bytes travel over the native WebRTC DataChannel, using local ICE candidates and optional STUN servers.

## Automated acceptance gates

Requirements: PowerShell 7, Node/npm, Git and Docker Desktop running Linux containers. The runner builds its container image using the digest-pinned .NET SDK from [`Dockerfile`](../../Dockerfile) and the Playwright version from `package-lock.json`. It owns the container, ephemeral CA, TLS keys, backend/frontend processes, D-Bus/Avahi services, browser profiles and synthetic files.

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer All
pwsh -NoProfile -NonInteractive -File scripts/Test-Compose.ps1
```

`Test-Local.ps1` runs locked .NET restore/build, TypeScript checks, normal/test builds, server and frontend unit tests, harness tests, native browser integration, Chromium E2E and WebKit compatibility. `Test-Compose.ps1` exercises the Production image over loopback HTTP, direct HTTPS with a disposable CA, and non-loopback HTTP. Both check the normal build for test-control leakage. The browser trust store belongs to the disposable container.

The Docker image is `peerdrop-tests:pw1.65.1-sdk10.0.x` (Playwright 1.65.1, digest-pinned .NET `10.0.x` SDK from `Dockerfile`, runtime 10.0.16). Chromium desktop/Pixel 7 and WebKit desktop/iPhone 13 profiles use owned persistent directories. Mobile profiles emulate viewport/touch/UA. They do not certify physical Android/iOS or native Files behavior. Empty STUN configuration exercises local host candidates; Internet NAT traversal is outside the measured gate.

## Focused gates

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Unit
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Harness
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Integration
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer E2E -TestFiles storage-export-modes.spec.ts
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Compatibility
```

Use one `-TestFiles` filename from a native PowerShell CLI invocation, or pass an actual PowerShell array when invoking the script in-process. Gates share `test-artifacts/web`, report paths and the default port range, so run one gate at a time per checkout. `-BasePort` reserves a different owned range when using a separate checkout.

## Evidence and fault boundaries

`test-artifacts/reports/` contains server TRX, frontend-unit JSON, browser-suite JSON and the source manifest. Each Compose run writes its reports, source manifest and browser artifacts to a separate directory under `test-artifacts/compose/`. Both manifests hash the source, build definitions and tests, including untracked inputs, and report any input changes during the run. `test-artifacts/runs/` holds local process logs and synthetic files. Browser failure traces and screenshots for `Test-Local.ps1` are under `test-artifacts/playwright/`.

Happy paths use real auth, SignalR WebSocket, RTC, hash workers, OPFS and IndexedDB. Controlled failures include dropped candidates, storage barriers/worker termination, corrupted frames, quota faults and backend-only restart. A bounded internal clock file exists only in the Testing host for real session/credential expiry; other environments reject it. The host clock is unchanged.

Native export automation substitutes only the OS picker with a real sandbox file handle. The application still re-verifies the source, streams writes and awaits close. Node hashes a collected destination artifact independently. Browser-download tests collect a real download and verify its hash before clicking the confirmation UI. Injected cancel/quota/permission/close failures retain the source and journal.

Each fixture starts and waits for its own backend/frontend instance. `app.backend.stop/restart()` affects only signaling. `app.reopenPeers()` closes both native contexts and launches the same owned profiles at the same origin. Teardown closes every owned generation, kills only owned processes and removes only the validated profile root. Tests assert cleanup on failure as well as success; the container is removed on exit.

## Interactive local development

Install the pinned .NET 10 SDK on `PATH` or into ignored `.dotnet/` as described in the [local SDK and TLS setup](local-https.md). Build the app and start the launcher.

```powershell
npm ci
pwsh -NoProfile -NonInteractive -File scripts/dotnet.ps1 build PeerDrop.slnx
npm run start:local
```

The default origin is `http://localhost:5173`. The backend runs at `http://127.0.0.1:5080`. To use HTTPS locally, pass a certificate the browser trusts and whose SAN matches the origin hostname.

```powershell
pwsh -NoProfile -File scripts/Start-Local.ps1 -PublicOrigin https://localhost:5173 -CertPem C:/certs/localhost.crt -KeyPem C:/certs/localhost.key
```

Pass `-StunUrls stun:your-server:3478` to configure a STUN server. Keep the scheme, hostname, port and browser profile stable to access previous transfers.

## Compose deployment

`docker compose up --build` starts one Production service over HTTP. The default public origin is `http://localhost:8080`. Set both the external port and the public origin when publishing on a different port. Set the public origin to a reachable LAN address or domain so a second device can open the invitation.

```powershell
$env:PEERDROP_HOST_PORT = '8080'
$env:PeerDrop__PublicOrigin = 'http://192.168.1.10:8080'
docker compose up --build
```

HTTP on a LAN address can pair via the invitation link. Browsers can require a secure context for the camera and persistent storage, and file receipt requires a writable directory picker. The app displays unavailable capabilities and blocks the affected action. A supported Chromium runtime can use the secure context provided by HTTP loopback.

For direct HTTPS, put the certificate and key in `PEERDROP_CERT_DIR` under the names `localhost.crt` and `localhost.key`. Use a certificate whose SAN matches your public hostname and a key readable by the container's app user. Compose mounts the directory read-only.

```powershell
$env:PeerDrop__PublicOrigin = 'https://localhost:8080'
$env:PEERDROP_CERT_DIR = 'C:/certs/peerdrop'
docker compose -f compose.yaml -f compose.https.yaml up --build
```

For TLS termination at a reverse proxy, use the HTTP Compose file with an HTTPS public origin. Configure `PeerDrop__TrustedProxies__0` as the proxy IP, and forward the public host, protocol, client IP and WebSocket upgrade. Set `PeerDrop__StunUrls__0` to an optional STUN URL. Because PeerDrop sets its own security headers (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Cross-Origin-Opener-Policy`), do not duplicate or overwrite those headers at the reverse proxy.

To add a coturn TURN relay overlay, pass `compose.turn.yaml` with a non-localhost `PEERDROP_TURN_SERVER`, a random `PEERDROP_TURN_SECRET` of at least 32 characters, and `PEERDROP_TURN_EXTERNAL_IP` set to the host's reachable public IP:

```powershell
$env:PEERDROP_TURN_SERVER = 'turn.example.com'
$env:PEERDROP_TURN_SECRET = '<32+-char-random-secret>'
$env:PEERDROP_TURN_EXTERNAL_IP = '203.0.113.10' # the host's public IP only
docker compose -f compose.yaml -f compose.turn.yaml up --build
```

With the default Docker bridge network, coturn's local address is the container's bridge IP (`172.x`), not the host's LAN IP. Set `PEERDROP_TURN_EXTERNAL_IP` to the public IP alone; a `public/private` pair that names the host LAN IP (for example `203.0.113.10/10.0.0.5`) does not match any coturn interface and breaks relay candidates. Use the pair form only when coturn runs with host networking and the private half is an address coturn actually listens on.

Optional relay limits (defaults in parentheses):

| Variable | coturn flag | Meaning |
| --- | --- | --- |
| `PEERDROP_TURN_USER_QUOTA` (`12`) | `--user-quota` | Concurrent allocations per TURN username. |
| `PEERDROP_TURN_TOTAL_QUOTA` (`1200`) | `--total-quota` | Concurrent allocations for the whole server. |
| `PEERDROP_TURN_MAX_BPS` (`0`) | `--max-bps` | Per-session bandwidth cap in bytes per second; `0` means no cap. |
| `PEERDROP_TURN_BPS_CAPACITY` (`0`) | `--bps-capacity` | Global server relay bandwidth cap in bytes per second; `0` means no cap. |
| `PEERDROP_TURN_MIN_PORT` / `PEERDROP_TURN_MAX_PORT` (`49152`–`49651`) | `--min-port` / `--max-port` | Published UDP relay port range (default 500 ports; raise on Linux prod with `network_mode: host` and `49152-65535`). |

For restrictive firewalls that block UDP or plaintext TCP/3478, layer `compose.turn-tls.yaml` on top of `compose.turn.yaml` to expose `turns:` over TLS on port `5349` (or set `PEERDROP_TURN_TLS_PORT=443`):

```powershell
$env:PEERDROP_TURN_CERT_PATH = 'C:/certs/turn/fullchain.pem'
$env:PEERDROP_TURN_KEY_PATH = 'C:/certs/turn/privkey.pem'
docker compose -f compose.yaml -f compose.turn.yaml -f compose.turn-tls.yaml up --build
```

When upgrading `coturn` from `4.6.3` to `4.7.0+`, remove `--no-tlsv1` and `--no-tlsv1_1` from `compose.turn-tls.yaml`. If enabling `--prometheus` metrics on coturn, **never** enable `--prometheus-username-labels` with TURN REST API ephemeral usernames (unbounded label cardinality leak).

The `coturn` service disables CLI access, multicast peers, and TCP relay (`--no-tcp-relay`; clients can still connect to TURN over TCP on port `3478` or TLS on `5349`, while peer relays use UDP), explicitly sets `--stale-nonce=600` and `--max-allocate-lifetime=1800`, uses `turnutils_stunclient` as its container healthcheck, and blocks private, loopback, link-local, CGNAT, benchmarking, reserved, ULA, IPv4-mapped (`::ffff:0:0/96`), and NAT64 (`64:ff9b::/96`) peer ranges via `--denied-peer-ip` to prevent SSRF. Do not add `--denied-peer-ip=::`: coturn treats a bare `::` as a wildcard and refuses every peer. The container runs with a read-only root filesystem, all capabilities dropped except `NET_BIND_SERVICE`, and tmpfs mounts for `/var/run`, `/var/lib/coturn`, and `/tmp`. `npm run test:compose` starts this overlay and checks that private and IPv4-mapped private peers are refused while a public peer is relayed. Note: in `compose.turn.yaml`, `coturn` receives `--static-auth-secret` on its container command line, which is visible to users or tooling on the Docker host that can inspect process arguments or container metadata.

## Troubleshooting

| Observation | Check |
| --- | --- |
| TLS/readiness failure | Docker is running; chosen ports are free; retain setup log. Do not bypass TLS validation. |
| Direct connection fails | Inspect local candidate type/protocol/RTT from the connection panel; a missing stat remains unknown. Without a configured TURN overlay, no TURN relay or server-side upload fallback is attempted; when `compose.turn.yaml` is enabled, relayed transfers above 300 MiB (`RELAY_MAX_BYTES`) are rejected. |
| Signaling unavailable mid-file | Keep both pages visible. The current approved file can finish on a healthy DataChannel. The next file waits for signaling authorization. |
| Browser reopened | Open **Resume unfinished files**, re-pair if needed, and choose the partial file and destination directory. The sender reselects the original source. PeerDrop checks the full source hash and the retained prefix. |
| Download started | Verify the downloaded file, then explicitly confirm saved. The retained browser copy is removed only on request. |
| Storage missing/locked/full | Keep the source; close a competing writer or free space. Deleted browser data cannot be resumed. |

Diagnostics export is user initiated and local. It allowlists scalar counters, enum states, candidate types, RTT and elapsed times. It excludes credentials, pair codes, session IDs, SDP, candidate addresses, file names/hashes and raw browser objects. Storage-write latency remains unknown when unmeasured. Default server logging is Warning; optional `Logging__LogLevel__PeerDrop=Information` enables structured rejection codes/internal trace IDs without request bodies or exception payloads.

Credential-rotation integration uses a controlled LongPolling gate. Once the old cookie is revoked, its next HTTP poll can return 401 before a queued best-effort notification is read. Tests require the old connection to close, the old cookie to fail, the renewed cookie to work, and no user-close event; they assert the notice reason when delivered. A separate unit test verifies that the server attempts CredentialInvalidated, cancels a blocked write at its existing deadline and aborts the old connection. This is a harness assertion correction; application authentication behavior is unchanged.
