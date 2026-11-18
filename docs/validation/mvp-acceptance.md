# MVP automated acceptance

Post-merge gate: **PASS — 257/257 automated checks, 0 failed, 0 skipped, 0 retries.** Completed 2026-11-18 09:03:48 Asia/Saigon (02:03:48 UTC), on main at `beb268e309fe5f65c1433f6b7e6601f763c1ed55`. An earlier unexplained mobile failure is recorded below rather than claimed resolved.

Integration update 2026-11-18: the user authorized the necessary MVP commit and local merge into main. The MVP was fast-forwarded as `d4a608097e9ef53d95437f4ccdaf4ad1d3a916fc`; follow-up commit `beb268e` corrects LongPolling credential-revocation test assertions and adds deterministic coverage, without changing application authentication behavior. Original main design documents are retained in a backup branch, stash and local backup directory. Bash scripts have an LF checkout policy, also included in the source fingerprint. No remote push was performed. The earlier pre-integration 255/255 run completed 2026-11-17 after one fresh whole-branch review and one verified fix pass; its source identity and reports remain preserved separately.

Scope: one local ASP.NET Core/SignalR backend, same-origin HTTPS frontend and native browser peers. All required gates are automated. Physical Android/iOS, native OS Files dialogs, Internet NAT traversal, background transfer and multi-GiB stress are **out of scope — not measured**.

## Final run identity

Command: `pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer All`.

Runner: owned Linux Docker image `peerdrop-tests:pw1.65.0-sdk10.0.115`; .NET SDK 10.0.115 / ASP.NET runtime 10.0.15, Node 26.13.1, Playwright 1.65.0. Runtime versions: Chromium 158.0.8127.18 and WebKit 27.2 on Linux; desktop and mobile-emulated viewport/touch/UA metadata are attached per test. Source SHA-256: `664e8161b60689c946db95ee6e10f5ffb202142fadc1d02eef69cc5db4fdb7c1`, tested HEAD `beb268e309fe5f65c1433f6b7e6601f763c1ed55`. Source identity: `test-artifacts/reports/source-manifest.json`. The manifest contains 153 build/test inputs, including central Directory.Packages.props, .gitattributes and the controlled LongPolling gate. Documentation and generated artifacts are excluded to allow this evidence report to be committed after execution without changing the tested source identity. Run interval: 2026-11-18 01:48:51–02:03:48 UTC.

| Layer | Final result | Passed / failed / skipped | Evidence |
| --- | --- | --- | --- |
| Server unit | PASS | 26 / 0 / 0 | `reports/server-All.trx`, Layer=Unit ownership |
| Server integration | PASS | 30 / 0 / 0 | same TRX, Layer=Integration ownership |
| Server harness | PASS | 3 / 0 / 0 | same TRX, Layer=Harness ownership |
| Browser unit | PASS | 93 / 0 / 0 | `reports/browser-unit.json` |
| Browser integration, Chromium | PASS | 27 / 0 / 0 | `reports/test-integration.json` |
| Browser harness, Chromium | PASS | 8 / 0 / 0 | `reports/test-harness.json` |
| Chromium desktop E2E | PASS | 29 / 0 / 0 | `reports/test-e2e.json`, chromium |
| Chromium mobile-emulated E2E | PASS | 29 / 0 / 0 | same JSON, chromium-mobile / Pixel 7 |
| WebKit desktop compatibility | PASS | 6 / 0 / 0 | `reports/test-compat.json`, webkit |
| WebKit mobile-emulated compatibility | PASS | 6 / 0 / 0 | same JSON, webkit-mobile / iPhone 13 |

The harness count includes seven browser lifecycle cases and one actual Node/Git evidence-CLI case in the Chromium harness project. Server rows are classified from actual TRX results using the source Layer traits; they are not three extra executions.

Paths above are relative to ignored `test-artifacts/`. Browser suites use zero retries; no required test is accepted as a silent skip. Capability-unsupported assertions must identify the actual missing API, preserve data and remain distinct from positive-path failures.

## Feature matrix

This covers plan section 1.1 and architecture section 14.3. Paths below are under `src/web/tests/` unless a server suite is named.

| Required behavior | Final result | Test evidence |
| --- | --- | --- |
| Pairing/auth: bad/expired code, pending denied SDP, owner approval, simultaneous accept, third peer | PASS | Server Actor/Pairing/HubSecurity suites; `e2e/pairing.spec.ts` |
| Credential expiration/revocation, spoofed IDs, CSRF and exact HTTP/WebSocket Origin | PASS | Server auth/hub suites; `integration/signaling-origin.integration.spec.ts` |
| Browser profiles and both transfer directions | PASS | `e2e/transfer.spec.ts`; `compatibility/connection.spec.ts`, `storage.spec.ts`, `export.spec.ts` |
| Zero-byte, binary, Unicode names, oversized-name rejection, independent hashes | PASS | Protocol/manifest unit; `integration/transfer.integration.spec.ts`; `e2e/transfer.spec.ts`, `mvp-workflows.spec.ts` |
| Slow receiver, 4 MiB credit, bounded buffers/frames and backpressure | PASS | Transfer unit; `integration/transfer.integration.spec.ts` |
| Responsive progress, pause/continue, queued/received/durable distinction and consent rejection | PASS | Progress unit; `e2e/progress.spec.ts`, `transfer.spec.ts` |
| Initial/restart deadlines, no candidates, error without TURN/upload fallback | PASS | Connection unit; `e2e/connection.spec.ts`; native integration/compatibility |
| Reload/persistent browser relaunch, re-pair, source mismatch and prefix recovery | PASS | Resume unit; `e2e/resume.spec.ts`, `mvp-workflows.spec.ts` |
| Backend restart, missing session, actual session/credential expiry, live two-peer progress | PASS | Server clock/security tests; `e2e/signaling-outage.spec.ts` |
| Explicit cancel works with signaling down and retains/deletes as chosen | PASS | Resume/engine unit; `e2e/signaling-outage.spec.ts` |
| Crash before flush, after flush/before journal and after journal/before ACK | PASS | Storage unit; `integration/storage.integration.spec.ts` |
| Truncated/corrupt prefix rolls back; deleted storage/origin change reports missing data | PASS | Storage unit/integration; `e2e/resume.spec.ts` |
| Quota/capability errors retain checkpoint; export cancellation/write/close errors retain source | PASS | Storage/export unit; `integration/export.integration.spec.ts`; `e2e/export.spec.ts`; compatibility |
| Native sandbox export and real browser download match independent destination hash | PASS | Export integration/E2E/compatibility; `e2e/mvp-workflows.spec.ts` |
| Download starts as ExportPending; cleanup requires explicit user confirmation | PASS | Export unit/integration/E2E |
| Competing writer lock and lease release across interruption/reopen | PASS | Storage integration; resume E2E; harness lifecycle |
| Two pairs/four contexts isolate membership, signaling and files | PASS | `e2e/session-isolation.spec.ts` |
| Harness readiness/startup failure/teardown/process/profile isolation | PASS | Server harness; `harness/lifecycle.spec.ts` |
| Redacted local diagnostics, selected pair, unknown stats, relay flag and polling cleanup | PASS | Diagnostics unit; `e2e/mvp-workflows.spec.ts` |
| Stable build/test inputs, locked restore, clean typecheck/build and no test controls in normal bundle | PASS | Runner log, source manifest, `harness/source-evidence.spec.ts` and normal-output guard |
| Same sender can send a new file after successful resume or rejecting resume | PASS | `e2e/resume.spec.ts`, both Chromium profiles; new target artifacts match independent hashes |

## Measurements and limits

Task 1's separate throwaway storage probe passed 36 cases with fixtures through 100 MiB. Product native RTC integration has measured 0, 8 MiB and 64 MiB; product export integration has measured 8 MiB. These are distinct evidence sets, not a product maximum. Stress at 1/4/10 GiB has not run.

The post-merge 8/64 MiB transfer run observed sender peaks 1,064,960 bytes and receiver peaks 1,966,450 / 2,265,898 bytes; the deliberately held-flush case peaked at 4,208,023 receiver bytes and exactly 4,194,304 outstanding sender bytes. These count live engine-owned byte buffers and explicit hash/storage worker allocations; they exclude JS overhead, browser/OS buffers and total RAM. Export uses bounded 1 MiB source slices. Final export peaks were 1,048,576 bytes on native Chromium and both WebKit profiles. Both sandbox writable and browser-download positive paths passed; no unsupported branch was needed. `reports/acceptance-summary.json` aggregates runtime counts/export hashes, and `reports/test-integration.json` retains transfer-evidence/credit-stall-evidence attachments. The 8 MiB exported SHA-256 was `a4b6c5fd40371b12b326890a7e5e4ea0a78a51c3bce6a667d44077f08a93e008`; zero-byte export matched the standard empty SHA-256.

Verified means the complete receiver source matched SHA-256. Native sandbox success means writes and close succeeded. A browser download means only DownloadStarted/ExportPending until the user confirms; automated tests verify the actual artifact before clicking confirmation. Files remain in private browser storage until explicit cleanup, and browser eviction/user data clearing remains possible.

The local direct route is demonstrated by the selected non-relay pair. No live Internet STUN/NAT topology is certified. WebKit's Linux runtime uses container-owned D-Bus/Avahi for native mDNS ICE and persistent profiles for native OPFS. No RTC/hash/storage mock supplies positive outcomes.

## Whole-branch review and verified corrections

A fresh read-only reviewer inspected the actual modified/untracked tree, architecture, plan, rulings, core implementation, relevant tests and recorded evidence. No Critical finding was identified. The resume-source UI retained a terminal resume request and hid the normal Send button; terminal progress now clears that request, while a wrong-source retry keeps it. Both successful-resume and rejection transitions reproduced four failing E2E cases before the fix and passed afterward, including a fresh file on the same healthy channel.

The central package file was missing from the evidence allowlist. It is now included, along with conventional Directory.Build/Packages props/targets and config casing. An actual isolated Git/Node CLI fixture reproduced the omission, then passed by proving that modifying the central package input invalidates verification. The fixture creates only disposable synthetic history; the MVP HEAD/index remain untouched. The original reviewer labelled this Minor; it was regraded Important because it weakened the claimed dependency-input identity. There are no deferred Minor findings. One full final suite verifies both corrections; no second review was substituted for regression evidence.

## Post-merge credential-revocation harness correction

The first post-merge gate failed at 56/57 server checks because a LongPolling integration test required delivery of CredentialInvalidated before disconnect. A controlled held-next-poll reproduction confirmed that the revoked cookie receives HTTP 401 before reading the queued best-effort notice, while the connection correctly becomes Disconnected. The integration test now verifies both normal and held-poll revocation: old cookie unauthorized, renewed cookie valid, old connection closed and no user-close event. Any delivered notice must have the exact expected reason. A separate unit test verifies attempted notification, cancellation of a blocked write at the existing deadline, removal of the authorized binding and abort. Both reproductions failed the old assertion; all three corrected/new cases passed on native Windows, followed by this full 257-check pass. No authentication implementation, timeout or retry policy was changed.

Post-merge logs and report snapshots are preserved under `.superpowers/merges/20261118T012723Z/`, including `post-merge-first-failure.log`, `rotation-poll-red.log`, `rotation-poll-green.log`, `post-merge-verified-All.log` and `post-merge-reports/`.

## Earlier unexplained observation

One earlier complete-suite attempt failed the mobile `backend_stopped_current_file_finishes_and_exports_without_signaling` case before backend shutdown: the counter showed 1 MiB received and 0 durable, and the retained snapshot showed Failed. Its root cause was not established. It was not waived as a passing case, hidden by retries, or fixed by increasing a timeout. Bounded passive native control/worker traces were added; 50 explicit isolated diagnostic repetitions (10 then 40), the pre-integration 255-check run and the post-merge 257-check run passed. This leaves an unclassified intermittent risk, not a claim that the old failure has been explained or fixed.

Preserved local evidence: `.superpowers/sdd/2026-11-13-peerdrop-mvp/final-fixed-first-All-failure.log`, `final-fixed-first-e2e-failure.json`, `first-outage-failure-0-guest.png`, `first-outage-failure-0-owner.png`, `outage-boundary-10-positive.json`, `outage-boundary-40-positive.json`; final reports/log/source manifest are copied under the same directory with `final-` names. Future occurrences in this workflow attach `outage-boundaries-owner/guest` with bounded error/control/RPC metadata. Original raw Playwright output is replaced by subsequent runs; the preserved files above are the retained evidence.
