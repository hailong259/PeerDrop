# Local development and automated verification

Run commands from the implementation checkout. The application uses one HTTPS browser origin; the frontend proxies API and SignalR to a loopback ASP.NET Core process. File bytes travel over the native WebRTC DataChannel. STUN URLs are optional configuration; TURN URLs and server file upload are unsupported.

## One-command acceptance gate

Requirements: PowerShell 7, Node/npm, Git and Docker Desktop running Linux containers. The runner downloads pinned SDK/browser dependencies when missing and verifies the SDK SHA-512. It owns the container, ephemeral CA, TLS keys, backend/frontend processes, D-Bus/Avahi services, browser profiles and synthetic files.

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer All
```

This runs locked .NET restore/build, TypeScript checks, normal/test builds, server tests, frontend unit tests, harness tests, native browser integration, Chromium E2E and WebKit compatibility. The normal build is checked for test-control leakage. Suites fail fast, with zero retries; missing prerequisites fail setup. The container trust store is disposable; Windows/user trust stores are untouched. No phone, router, tunnel or native OS dialog is required.

The Docker image is `peerdrop-tests:pw1.65.0-sdk10.0.115` (Playwright 1.65.0, SDK 10.0.115, runtime 10.0.15). Chromium desktop/Pixel 7 and WebKit desktop/iPhone 13 profiles use owned persistent directories. Mobile profiles emulate viewport/touch/UA. They do not certify physical Android/iOS or native Files behavior. Empty STUN configuration exercises local host candidates; Internet NAT traversal is outside the measured gate.

## Focused gates

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Unit
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Harness
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Integration
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer E2E -TestFiles export.spec.ts
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Compatibility
```

Use one `-TestFiles` filename from a native PowerShell CLI invocation, or pass an actual PowerShell array when invoking the script in-process. Gates share `test-artifacts/web`, report paths and the default port range, so run one gate at a time per checkout. `-BasePort` reserves a different owned range when using a separate checkout.

## Evidence and fault boundaries

`test-artifacts/reports/` contains server TRX, frontend-unit JSON, browser-suite JSON and the source manifest. The manifest hashes build/test inputs, including untracked source; the runner verifies they stayed unchanged during a gate. Documentation and generated artifacts are excluded. Browser JSON attachments identify runtime/profile, measured sizes, engine buffer counters and independently computed output hashes. `test-artifacts/runs/` holds owned process logs and synthetic files. Failure traces/screenshots are under `test-artifacts/playwright/`. These local artifacts and TLS keys are ignored by Git; the acceptance Markdown is retained source.

Happy paths use real auth, SignalR WebSocket, RTC, hash workers, OPFS and IndexedDB. Controlled failures include dropped candidates, storage barriers/worker termination, corrupted frames, quota faults and backend-only restart. A bounded internal clock file exists only in the Testing host for real session/credential expiry; other environments reject it. The host clock is unchanged.

Native export automation substitutes only the OS picker with a real sandbox file handle. The application still re-verifies the source, streams writes and awaits close. Node hashes a collected destination artifact independently. Browser-download tests collect a real download and verify its hash before clicking the confirmation UI. Injected cancel/quota/permission/close failures retain the source and journal.

Each fixture starts and waits for its own backend/frontend instance. `app.backend.stop/restart()` affects only signaling. `app.reopenPeers()` closes both native contexts and launches the same owned profiles at the same origin. Teardown closes every owned generation, kills only owned processes and removes only the validated profile root. Tests assert cleanup on failure as well as success; the container is removed on exit.

## Interactive local development

Install the verified Windows SDK into ignored `.dotnet` as described in [local HTTPS setup](local-https.md), then:

```powershell
npm.cmd ci
pwsh -NoProfile -NonInteractive -File scripts/dotnet.ps1 build PeerDrop.slnx
pwsh -NoProfile -File scripts/Start-Local.ps1 -CertPem C:/certs/localhost.crt -KeyPem C:/certs/localhost.key
```

Supply a certificate already trusted by your browser with a matching SAN. The default origin is `https://localhost:5173`, backend `http://127.0.0.1:5080`. Configure an authorized STUN endpoint with `-StunUrls stun:your-server:3478`. Keep scheme, hostname, port and browser profile stable for recovery. The script restores its environment and stops its owned backend when the frontend exits. Interactive setup is optional and is not an acceptance gate.

## Troubleshooting

| Observation | Check |
| --- | --- |
| TLS/readiness failure | Docker is running; chosen ports are free; retain setup log. Do not bypass TLS validation. |
| Direct connection fails | Inspect local candidate type/protocol/RTT from the connection panel; a missing stat remains unknown. No TURN/upload fallback is attempted. |
| Signaling unavailable mid-file | Keep both pages visible. A healthy approved DataChannel can finish; a new file or negotiation needs a fresh valid session. |
| Browser reopened | Re-pair if needed, choose the history record, then reselect the original source. Both full source hash and receiver prefix are checked. |
| Download started | Verify the downloaded file, then explicitly confirm saved. The retained browser copy is removed only on request. |
| Storage missing/locked/full | Keep the source; close a competing writer or free space. Deleted browser data cannot be resumed. |

Diagnostics export is user initiated and local. It allowlists scalar counters, enum states, candidate types, RTT and elapsed times. It excludes credentials, pair codes, session IDs, SDP, candidate addresses, file names/hashes and raw browser objects. Storage-write latency remains unknown when unmeasured. Default server logging is Warning; optional `Logging__LogLevel__PeerDrop=Information` enables structured rejection codes/internal trace IDs without request bodies or exception payloads.

Credential-rotation integration uses a controlled LongPolling gate. Once the old cookie is revoked, its next HTTP poll can return 401 before a queued best-effort notification is read. Tests require the old connection to close, the old cookie to fail, the renewed cookie to work, and no user-close event; they assert the notice reason when delivered. A separate unit test verifies that the server attempts CredentialInvalidated, cancels a blocked write at its existing deadline and aborts the old connection. This is a harness assertion correction; application authentication behavior is unchanged.
