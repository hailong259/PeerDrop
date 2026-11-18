# Implementation decisions and tradeoffs

These are all 41 chronological Ruling entries from the Native execution ledger, including the fresh review scope decisions. Historical limitations describe their execution point; later verified results in [MVP acceptance](../validation/mvp-acceptance.md) supersede them. The final automated run passed 255/255, with the earlier unexplained mobile observation explicitly retained. These historical entries precede the user's explicit local-merge authorization on 2026-11-18. That authorization permits the necessary MVP commit and merge into main; pushing remains outside scope.

## 1

The user's Native selection authorizes execution of the current automation-only plan, including reversible isolation and setup — created a linked worktree and copied the current uncommitted documentation into it, leaving the main checkout untouched — wrong assumptions would require reapplying worktree changes, not data loss.

## 2

No commits or pushes are authorized — task checkpoints will remain uncommitted, with task evidence and full working-tree files used for the final review rather than pretending HEAD contains changes — reviewer must include untracked files.

## 3

.worktrees/ is excluded in the repository-local .git/info/exclude rather than committing an ignore change — preserves the user's explicit commit boundary while preventing accidental nested-worktree staging — local exclusion does not travel to another clone.

## 4

use owned persistent browser profiles for storage/relaunch probes — diagnostics proved WebKit 27.2 on Linux exposes OPFS but ephemeral contexts fail getDirectory with UnknownError, while persistent contexts support OPFS sync handles successfully; Chromium succeeds in both — tests measure ordinary persistent browsing, not private-mode persistence. A dedicated unsupported-private-mode compatibility case remains appropriate later.

## 5

report maximum observed read-buffer size rather than a constant claimed total-RAM metric — worker instrumentation measures ArrayBuffer read lengths; browser/OS RAM is not measured — product engine-owned buffer accounting still required in Task 9.

## 6

the final browser run has 36 passed / 0 failed / 0 skipped in both JSON and Docker test output; Windows PowerShell 5 emitted SetConsoleWindowTitle after the tests, so the outer wrapper failed. PowerShell 7 NonInteractive + the same Docker image was smoke-tested through Git Bash (exit 0). Use pwsh for runners and validate the already-completed full report rather than rerunning unchanged browser cases solely for the host-console error — no test failure is hidden; cost if wrong is a runner portability issue, covered again by Task 5 harness lifecycle tests.

## 7

use xunit.v3.mtp-off 4.0.3 with xunit.runner.visualstudio 4.0.1 to preserve the plan's VSTest filter commands — this is an officially supported xUnit package variant, not a downgrade or fake test pass — cost is retaining VSTest rather than MTP-native CLI.

## 8

update ASP.NET test/client packages and actual application runtime to 10.0.15 via an SDK 10.0.115 installed only in ignored worktree .dotnet, verified against Microsoft's SHA512 release metadata — the plan's matching-10.0.11 pin conflicts with a published high-severity fix — cost is a local SDK download and explicit build wrapper; machine/global runtimes remain untouched. Sources: https://github.com/advisories/GHSA-334f-vvp4-7g6p and https://xunit.net/docs/getting-started/v3/microsoft-testing-platform .

## 9

server verification uses an owned Linux SDK 10.0.115 / ASP.NET 10.0.15 in /tmp/peerdrop-native-mvp-sdk-10.0.115, SHA512-verified from Microsoft metadata, with separate /tmp artifacts — Windows child builds repeatedly stalled under this command host while the same source passed 11/11 on Linux — cost is that Windows server build/runtime is not yet certified; no source assertion or test was skipped. Node/web builds remain Windows.

## 10

additional join budgets are 10/minute/actor and 100/minute/process, with a hard 1400-key tracking cap and sliding 60-second windows — implements the spec actor/global budgets without per-guessed-code dictionaries — cost is shared-process throttling under high legitimate load. Invitation refresh also clears pending requests from the retired invitation to prevent stale approval.

## 11

retain one current hub connection per actor, invalidate the previous binding on replacement; cap at 100 bindings, 400 invocations/minute/binding and 3 attempt starts/minute/session — stable actor identity and bounded state prevent ambiguous routing across tabs — cost is a replaced tab losing control-plane access while an already-approved DataChannel must keep its current file. Candidate budget is 256 total non-null candidates per attempt, excluding end-of-candidates markers.

## 12

already-committed HTTP mutations survive a timed-out notification; cancel its underlying write and log a generic warning, with current state replayed on observe — avoids retained pending writes and false mutation failure — cost is needing reconnect/observe when delivery fails. Typed-client trailing cancellation-token behavior checked against https://github.com/dotnet/aspnetcore/blob/main/src/SignalR/server/Core/src/Internal/TypedClientBuilder.cs .

## 13

build an owned browser-test Docker image with Playwright 1.65.0 and the SHA512-pinned Linux SDK 10.0.115; use temporary anonymous volumes for Linux node_modules and browser profiles, with artifacts retained in the worktree — avoids Windows native-package collisions and host trust-store changes — cost is a cached SDK/image download. Add runner/process helper files required by this lifecycle instead of relying on externally running services.

## 14

initialize only HTTP fixtures from current UTC, retaining explicit fixed clocks for direct policy tests — CookieContainer uses wall time independently of the injected server clock — cost is non-fixed fixture start timestamps; all expiry assertions remain relative and clock-controlled.

## 15

extend JoinRequestView with untrusted label (max 64 UTF-16 code units) and add a private JoinRequestResolved callback containing only requestId/reason for reject, refresh, another accepted peer and owner-close — pending browsers need a real resolution without obtaining membership/signaling — cost is one mirrored protocol event. Snapshot pending requests and mutate under the same registry lock before sending callbacks.

## 16

QR E2E decodes actual PNG pixels with exact dev-only jsqr 1.4.0/pngjs 7.0.0 and opens the decoded URL — tests the QR artifact rather than only its adjacent link — cost is two small test dependencies.

## 17

bring the planned real-WebSocket signaling integration forward from Task 6 to Task 5 to verify the typed client/proxy security seam alongside pairing; it uses real auth/SignalR and a bounded SDP marker, and does not claim an RTC connection — cost is an earlier test-host import; Task 6 still owns real WebRTC. Browser runner preserves separate JSON reports per layer.

## 18

defer unused files.ts/native-export.ts helpers until their first consumers in Tasks 7/12; artifact lifecycle currently lives in LocalApp rather than an empty artifacts.ts — avoids untested placeholder fixtures — cost is that this foundation gate does not yet test generated file bytes or export boundaries, which remain required later. Task 11 must add control-only reset/re-pair after backend restart; unavailable sessions currently remain in UI to avoid treating expiry as user-close.

## 19

add authenticated GET /api/connection-config from operator STUN URLs and fail startup for non-STUN configuration; empty configuration is allowed for local host-candidate gates — avoids hard-coding an external STUN service — cost is that Internet traversal requires operator-provided STUN, while local tests prove only direct local connectivity.

## 20

provision container-owned D-Bus/Avahi and NSS mDNS for the real native runtime — restore its platform network dependency without RTC mocks, address rewriting, media permissions or TURN — cost is additional isolated runner packages/services; positive channel verification still required.

## 21

prepare the independent new codec/hash files while Task 6 runs its already-built browser gates; do not edit any existing browser input during that run — its build/unit discovery has already completed, and the new modules are not imported by the active gate — cost is that Task 6 results cover its captured build, while Task 7 and final gates must separately verify the expanded tree.

## 22

add hash-core.ts shared by real worker and deterministic unit tests, plus protocol-validation.ts for wire validators — isolates audited incremental hashing from the Worker boundary without running large hashing on the browser main thread — cost is two small internal modules. Bring the streamed files fixture and one real-worker integration forward to prove the bundle and independent on-disk SHA-256 now.

## 23

make the test client await an existing Heartbeat(Guid.Empty) invocation with the exact expected SESSION_EXPIRED result before returning — a dispatch barrier establishes registration without sleeps, retries, new product endpoints or membership — cost is one rate-budget invocation per test connection. Existing production client already awaits observation before connection-ready.

## 24

add storage-engine.ts/opfs-io.ts/storage-worker-runtime.ts internal seams so unit tests control actual short writes/transactions and test-only workers terminate at real commit boundaries — keeps product OPFS/IndexedDB pipeline intact and normal build free of fault controls — cost is three small internal modules. RPC allows at most 8 pending requests and consumes bounded block buffers at its transfer boundary.

## 25

await actual SDP/permit callback TaskCompletionSources with bounded deadlines, matching existing lifecycle event tests — observes the event under assertion rather than assuming cross-request ordering — cost is two bounded one-shot fixture signals; no production behavior changes or retries.

## 26

extend TransferDependencies with authorization {sessionId,localActorId,remoteActorId} — the written interface omits the trusted identity context needed to bind permits to the correct session/sender/receiver — cost is one mandatory identity object in app/harness callers; never infer identity from an untrusted FILE_OFFER.

## 27

expose optional storage onBuffer observer and optional hash-buffer callback; instrument actual bounded allocations rather than static estimates — makes the cross-worker byte-buffer target reviewable — cost is small local worker event traffic. Added identity-negative coverage. Closed-protocol regression observed RED (future offer still called authorization after protocol timeout), fixed with an early closed/lifetime guard. Final full integration gate follows to cover shared worker/fixture changes.

## 28

add continueCurrent() and encode PAUSE {paused:boolean}, processing only authenticated current-file pause/cancel control ahead of an awaiting storage write — the plan exposed pause but omitted a way to continue a still-healthy approved association; controls must remain responsive during flush — cost is one v1 wire field and one controller method, requiring matching updated peers. No new permit is granted and no ACK/credit advances from telemetry. Test-only app storage boundary returns real OpfsClient/fault worker and is removed from normal builds.

## 29

receiver initiates RESUME_OFFER after verified recovery as architecture 13.5 requires; source then validates full file and obtains its own fresh permit in RESUME_ACCEPT, receiver confirms readiness with FILE_ACCEPT before DATA — resolves the plan interface omitting receiver initiation and ensures neither old journal nor receiver-only consent grants source sending rights — cost is requestResume(record), onResumeOffer callback, a permitId on RESUME_ACCEPT and one extra readiness message. Both metadata messages are bound to new session/actors/epoch; no file bytes/hash go through signaling.

## 30

optional StoragePort.interrupt terminates the owned worker, rejects RPC waits, creates a fresh worker and waits for the previous transfer Web Lock to release; late create/recover cleanup honors keep/delete — prevents long verify/recovery or cancelled storage from retaining a lease — cost is local worker recreation. Each transport retains its own storage worker; a separate idle history client reads/list/checks records independently of signaling, avoiding cross-epoch cleanup touching a new engine worker. Verified records survive session close. Control reset/re-pair is offered after the current live file finishes or its channel closes, so a new peer/session cannot be silently attached to the old channel.

## 31

inject an internal file-offset TimeProvider only in Testing from an owned artifact file, bounded 0..7 days; keep monotonic timestamps/timers delegated to the source and reject configuration outside Testing — automates actual registry expiry without host-clock changes or public time-travel endpoints — cost is one internal provider and atomic fixture file writes. Browser host always starts at offset 0; expiry tests advance only their own backend.

## 32

confirmSaved(id,removePartial,storage) explicitly receives its owned StoragePort — the plan omitted the storage context required by a stateless module — cost is one argument in callers. exportVerifiedFile accepts native:null for the real browser download choice and an optional byte-buffer observer; export-pending/saved records remain eligible for a re-verified retry, and native success never auto-deletes the partial. Keep at most four page-owned download URL leases, reuse a same-transfer lease, revoke on confirmation/pagehide — avoids both premature revocation of a large download and unbounded pending leases — cost is requiring confirmation/cleanup before a fifth distinct pending download.

## 33

receiver-local export progress is surfaced from HistoryPanel without adding a remote Saved message — only the receiving device can establish its local save/confirmation outcome; source remains Verified — cost is source UI not claiming remote filesystem completion. History full-prefix checks perform final verification to recover interrupted export stages.

## 34

add scopeViolation plus monotonic stageDurationMs/connectionDurationMs to the scalar diagnostics allowlist — relay detection and elapsed-stage display require these explicit non-sensitive fields — cost is three extra exported scalar fields. Unavailable RTT/storage timings remain null; never infer an IP, NAT kind, browser RAM or storage latency.

## 35

the standard review-package guard rejects BASE=HEAD because commits were not authorized; use a generated tracked working-tree diff plus every untracked non-ignored file and the verified source manifest — ensures the fresh reviewer sees the actual implementation rather than an empty committed range without staging/committing — cost is reviewing a snapshot rather than immutable commits; source fingerprint and final diff checks bind the snapshot.

## 36

physical Android/iOS/native OS save dialogs remain outside the approved automated gate — measured browser runtimes and a declared real-handle picker boundary are the evidence — cost is no physical-device/OS-dialog certification.

## 37

Internet NAT traversal/external STUN reachability remain unmeasured — local direct-channel and STUN-only configuration evidence cannot establish external topology behavior — cost is no cross-Internet connectivity guarantee.

## 38

background/locked-screen operation, multi-GiB stress and total browser/OS RAM remain unmeasured — foreground functional sizes and instrumented engine byte buffers are the approved scope — cost is no claim on these environments or limits.

## 39

cloud/production deployment and distributed availability remain excluded — this phase is a local single-process in-memory MVP — cost is sessions disappear on backend restart and no production-scale availability claim.

## 40

source-evidence harness uses an owned temporary Git repository with a synthetic empty baseline, isolated Git config/no hooks/signing, and validated cleanup — a Linux container cannot clone the bind-mounted Windows worktree gitdir; the actual CLI still needs a real HEAD to test capture/verify — cost is Git as a test prerequisite and disposable fixture history only; no staging or commits in the MVP checkout.

## 41

retain bounded passive control/worker boundary traces and report the unreproduced mobile first-block observation — 50 isolated diagnostic cases and source inspection did not justify a behavior change — cost is an unclassified intermittent risk, explicitly retained; acceptance still requires a new zero-retry full All pass.

## Deferred minors

None. The reviewer Minor about central package inputs was regraded Important and fixed with RED→GREEN plus the full suite. The unclassified earlier mobile observation remains a reported risk; it was not declared fixed.

## Integration authorization, 2026-11-18

The user explicitly selected local merge to main. The pre-execution main design documents are retained as file/patch copies, a stash and a backup branch. Architecture/spec/index match the feature copies; the completed feature plan incorporates the earlier planning decisions. Bash scripts retain LF through .gitattributes despite the host Git CRLF default, and the attribute file is included in the build-input fingerprint. Cost: one explicit checkout policy and a fresh post-merge evidence identity. No remote push is authorized.

Post-merge test contract: require credential revocation/disconnection rather than guaranteed delivery of the final LongPolling notice. Controlled reproduction showed the old cookie's next poll correctly returning 401 before reading the queued notification. Normal/held-poll integration covers old/new cookies and absence of user-close; a separate unit test verifies attempted notice, bounded cancellation and abort. Cost: explicit best-effort notice semantics. Application authentication behavior is unchanged. Native targeted tests passed 3/3, then the complete post-merge gate passed 257/257 with no skips or retries; details and retained evidence are in [MVP automated acceptance](../validation/mvp-acceptance.md).
