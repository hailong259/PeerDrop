# Control plane foundation

Verified 2026-11-16; expanded and rerun 2026-11-17 during Task 5.

- Server: .NET SDK 10.0.115, ASP.NET 10.0.15, Ubuntu 24.04/WSL; isolated temporary build artifacts. 40 tests passed, zero failed/skipped; 19 unit, 19 HTTP/SignalR integration, 2 harness lifecycle tests.
- HTTP integration covers private cookies, anonymous credentials, renewal, expiry, Origin/CSRF, independent fixtures, pairing caps/rates, and concurrent approval.
- SignalR integration uses real LongPolling/TestServer transport with cookies and antiforgery headers. It covers pending/outsider denial, owner-only attempts, direct recipient routing, stale attempts, SDP/candidate budgets, live membership, transfer-start permits, and separate expiry/explicit-close/credential events.
- The backpressure unit test injects a blocked native write boundary and verifies its cancellation without rolling back already committed session state. This is separate from the transport integration tests.
- Frontend shell: exact dependencies resolved without peer conflicts on Windows Node 22.15.0/npm 11.2.0; TypeScript app/worker checks and Vite production build passed.

The November 17 server suite now passes **46/46 on both native Windows and the isolated Linux .NET 10.0.15 runner**: 19 unit, 24 HTTP/SignalR integration and 3 harness tests. It adds a wall-time-safe cookie fixture, bounded device labels, and private request-resolution notifications for pending guests without granting membership. Real browser workflow evidence is recorded separately in the Task 5 runner reports.

Evidence: ignored `.superpowers/sdd/2026-11-13-peerdrop-mvp/task-{2,3,4}-tests.log`, with RED logs and the reused-code/backpressure regression logs beside them. Dependency lockfiles are in source.

Server results alone do not establish WebSocket through HTTPS proxy, browser pairing UI, WebRTC, file transfer or physical mobile support. Task 5 adds browser evidence for pairing and WebSocket routing; WebRTC/file-transfer gates remain in Tasks 6–13. Earlier Windows console-host failures were resolved for the native 46-test run; the Windows developer start script has not been separately exercised interactively.
