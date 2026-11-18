# Pairing automation gate

Verified 2026-11-17 by `scripts/Test-Local.ps1 -Layer All` at Task 5.

| Layer | Passing checks |
| --- | ---: |
| .NET server unit/integration/harness | 46 |
| Frontend unit | 4 |
| Browser harness lifecycle | 6 |
| Browser integration: real SignalR WebSocket | 1 |
| Chromium desktop/mobile-emulated pairing E2E | 12 |
| WebKit desktop/mobile-emulated compatibility | 4 |
| Total | 73 |

Zero failures, skips or retries. Both production and test builds and app/worker typechecks pass. Evidence: `.superpowers/sdd/2026-11-13-peerdrop-mvp/task-5-tests.log` and per-layer JSON under ignored `test-artifacts/reports/`.

E2E covers explicit owner approval/rejection, exact five-character codes, retired-code and third-peer denial, untrusted label rendering, and opening an invitation decoded from actual QR PNG pixels. The integration test routes an SDP marker over real cookie-authenticated WebSockets and proves an unapproved peer receives none; it does not establish an RTC channel. Harness assertions cover process/profile cleanup, startup rollback, actor/storage isolation, stable origin and backend-only restart.

WebKit 27.2 in the runner exposes RTCPeerConnection, OPFS and IndexedDB, passes a real worker sync-handle probe, and does not expose the native save picker. Functional RTC and file-transfer gates are still pending Tasks 6–13. These are Linux browser runtimes with emulated mobile viewports/UA/touch, not physical Android/iOS or Internet NAT evidence.
