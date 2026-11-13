# PeerDrop MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Xây MVP truyền một file giữa hai browser với pairing 5 ký tự, SignalR, P2P/STUN-only, progress, integrity và resume sau khi mở lại browser trên PC/Android/iOS.

**Architecture:** Một ASP.NET Core process quản lý anonymous actors, phiên và signaling bằng in-memory registry. React/TypeScript chạy file engine, OPFS/IndexedDB, hash và progress; nội dung file chỉ đi qua WebRTC DataChannel. Control-plane expiry không cắt file đã được chấp thuận trên DataChannel còn tốt.

**Tech Stack:** .NET 10, SignalR client 10, React, TypeScript, Vite, native WebRTC, OPFS, IndexedDB/idb, incremental SHA-256/@noble/hashes; xUnit, Vitest và Playwright.

**Spec:** [Approved design](../specs/2026-11-13-peerdrop-webrtc-design.md). Người dùng duyệt ngày 2026-11-13. Đọc cả spec và plan trước khi thực hiện.

## Global Constraints

- "PC, Android, iPhone/iPad; dùng browser, ưu tiên Chrome"; thiết bị thật bắt buộc để công bố mobile storage/export support.
- "Chính xác hai thiết bị trong một phiên đã ghép đôi"; "Pairing Code đúng 5 ký tự".
- "Không fallback TURN, không triển khai coturn hoặc TURN credentials trong phase này"; ICE thất bại thì báo lỗi, không upload qua server.
- "Session in-memory; không Redis, database server, message queue hoặc microservices"; không cloud/production deployment.
- Một file hoạt động mỗi phiên, foreground-only; không cam kết dung lượng tối đa chung hoặc truyền nền.
- Credential random 256 bit; cookie Secure/HttpOnly/SameSite=Strict; owner duyệt guest trước SDP/ICE.
- Invitation TTL 10 phút; pending TTL 60 giây, cap 3; pairing 5 lần/phút/IP và 10 lần/phút/session; actor/global budgets bổ sung.
- Credential TTL 24 giờ; heartbeat 20 giây; dọn session không có peer hoạt động trong 10 phút; process cap 100 sessions và 100 actors.
- Initial ICE timeout 20 giây; disconnect grace 5 giây; tối đa một ICE restart/đợt, timeout 20 giây; không đoán loại NAT từ lỗi.
- SDP tối đa 64 KiB/message, candidate tối đa 4 KiB, tối đa 256 candidates/attempt; configure framework envelope size tương ứng.
- Integrity block 1 MiB; frame tối đa tổng cộng 16 KiB và không vượt negotiated maxMessageSize; high/low water 1 MiB/256 KiB; receiver credit 4 MiB.
- Thứ tự commit: hash → write đầy đủ → flush → IndexedDB transaction → CHECKPOINT_ACK; không ACK dữ liệu mới chỉ nằm trong RAM.
- Engine-owned buffers target dưới 32 MiB; không coi đó là tổng RAM của browser/OS hoặc bảo đảm cho mọi thiết bị.
- UI render tối đa mỗi 200 ms; receiver progress telemetry tối đa mỗi 500 ms khi thay đổi; ACK/credit độc lập telemetry.
- DataChannel đã được duyệt còn tốt tiếp tục file/progress khi signaling/session/credential mất hiệu lực; file mới và negotiation mới cần live authorization.
- Giữ partial khi pause, reload, hết session hoặc export fail; chỉ xóa theo thao tác người dùng. Không báo Saved chỉ vì gọi download.
- Đây là **kế hoạch chưa được thực thi**. Review plan và chọn cách thực hiện trước khi tạo source, cài dependency hoặc chạy spike.

## Review Focus

1. Mã 5 ký tự trùng/đoán mã và hai approve đồng thời: không nhầm phiên, không tự nhận peer thứ ba — Task 3.
2. Frame khai độ dài sai, offset ngoài safe integer và stale epoch: từ chối trước cấp phát/ghi — Task 7 và 9.
3. Crash giữa flush, journal và ACK hoặc journal còn nhưng file bị cắt: chỉ resume prefix đã xác minh — Task 8 và 11.
4. Backend restart/credential hết hạn trong khi DataChannel khỏe: progress/file tiếp tục; user cancel vẫn đóng ngay — Task 11.
5. iOS thiếu quota, người dùng hủy lưu hoặc export thất bại: giữ Verified/ExportPending và partial, không báo Saved — Task 1 và 12.

---

## 0. Checkout, toolchain và điểm dừng

Đã kiểm tra lúc viết plan: repo chưa có source/commit; có `.gitignore` bỏ `.superpowers/`. Máy có SDK `10.0.111`, ASP.NET/Core runtime `10.0.11`, Node `22.15.0`, npm `11.2.0`. Đây chỉ là inventory, chưa restore/build/test ứng dụng.

Các subsystem phụ thuộc chặt vào cùng consent/session/protocol nên dùng một plan tuần tự, không chia thành các dự án độc lập. Khi thực hiện mới áp dụng using-git-worktrees để chọn checkout cô lập, giữ nguyên tài liệu người dùng. Không tạo worktree trong bước viết plan.

Mỗi task có red/green hoặc tiêu chí nghiệm thu cụ thể. Task 1 là spike throwaway, dùng kiểm tra thủ công tối thiểu thay test suite; không tái dùng code spike vào sản phẩm khi chưa được cho phép. Các checkpoint commit bên dưới chỉ thực hiện khi người dùng cho phép commit; stage đúng files của task, không push hoặc gom các file khác.

**Gate A:** Task 1 phải có bằng chứng PC/Android/iOS và đường export khả dụng trước khi đi vào build MVP. Nếu chưa có thiết bị thật, ghi NOT RUN và báo điều kiện còn thiếu, không thay bằng device emulation. Nếu không có đường xuất khả dụng trên iOS, dừng để người dùng quyết định phạm vi; không tự bỏ iOS/resume hoặc thêm backend upload.

**Gate B:** Cross-network acceptance cần một origin signaling thật sự truy cập được từ hai mạng. Chưa có quyền router/public IP/tunnel được xác nhận; LAN tests vẫn chạy được nhưng không được coi là cross-network pass.

### Dependency choices tại thời điểm lập plan

Metadata registry đã được đọc, chưa restore để xác minh tổ hợp package. Dùng exact versions và lockfiles khi thực hiện; không cài `latest`.

| Nhóm | Phiên bản xuất phát |
| --- | --- |
| UI | react/react-dom 19.3.1; @types/react và @types/react-dom 19.3.0 |
| Tooling | typescript 7.0.2; vite 8.3.8; @vitejs/plugin-react 6.3.0; vitest 5.1.0; @playwright/test 1.65.0 |
| Browser runtime packages | @microsoft/signalr 10.0.11; @noble/hashes 2.4.0; idb 8.0.4; qrcode 1.5.4; @types/qrcode 1.5.6 |
| Test server | Microsoft.AspNetCore.Mvc.Testing và Microsoft.AspNetCore.SignalR.Client 10.0.11 để khớp runtime hiện có; Microsoft.NET.Test.Sdk 18.12.0; xunit.v3 4.0.3; xunit.runner.visualstudio 4.0.1 |

SDK `global.json` dùng 10.0.111, rollForward latestPatch; target net10.0. Task 2 xác minh compatibility của toàn bộ pins bằng restore/typecheck/build, kể cả peer dependencies; nếu package không tương thích, sửa quyết định version trong plan trước khi viết tiếp, không nâng runtime máy hoặc major framework ngầm. Hai ASP.NET test packages 10.0.11 đã được kiểm tra tồn tại qua NuGet; metadata latest 10.0.15 không phải lý do tự nâng shared runtime.

Metadata nguồn: [npm registry](https://registry.npmjs.org/), [NuGet flat-container API](https://learn.microsoft.com/en-us/nuget/api/package-base-address-resource). Toolchain tương thích tối thiểu phải đối chiếu [Vite guide](https://vite.dev/guide/) và [Vitest guide](https://vitest.dev/guide/). Hash API dùng incremental `.update()`/`.digest()`, không digest toàn file qua WebCrypto: [noble-hashes](https://github.com/paulmillr/noble-hashes).

## 1. File map và conventions

Mọi path bên dưới tính từ repo root. Task chỉ tạo files đã nêu; không dựng nhiều server projects/layers để dự phòng.

| Khu vực | Trách nhiệm |
| --- | --- |
| `.superpowers/experiments/browser-storage/` | Spike throwaway; không nằm trong production build/Git |
| `src/server/PeerDrop.Server.csproj`, `Program.cs` | Một web application, composition root |
| `src/server/Features/Actors/` | Actor credential, authentication handler, bootstrap/renew |
| `src/server/Features/Sessions/` | Pairing codes, atomic session transitions, membership |
| `src/server/Features/Signaling/` | Typed hub, authorization, attempt and transfer-start permits |
| `src/server/Security/`, `Infrastructure/` | Origin/CSRF, cleanup và bounded rate/resource limits |
| `src/web/src/features/pairing/` | Session API/SignalR clients và pairing UI |
| `src/web/src/features/connection/` | RTCPeerConnection, negotiation/retry policy, stats |
| `src/web/src/features/transfer/` | Manifest/hash, wire framing, send/receive engine, progress/UI |
| `src/web/src/features/storage/` | OPFS worker, IndexedDB journal, recovery, export/history |
| `tests/PeerDrop.Server.Tests/` | xUnit integration/policy tests; fake TimeProvider; TestServer |
| `src/web/tests/integration/` | Browser integration: WebSocket, RTCDataChannel, workers, OPFS và IndexedDB thật |
| `src/web/tests/harness/` | Fixtures, test-only host và kiểm tra lifecycle/isolation của harness |
| `src/web/tests/e2e/` | Playwright với hai browser contexts và local server fixture |
| `scripts/`, `docs/development/`, `docs/validation/` | Start-local, certificate runbook và bằng chứng thực tế |

**Commands thống nhất:** root npm workspace tên `@peerdrop/web`; scripts `dev`, `build`, `typecheck`, `test:unit` = `vitest run`, `test:integration` = `playwright test --project=integration-chromium`, `test:harness` = `playwright test --project=harness-chromium`, `test:e2e` = `playwright test --project=chromium`. Server tests qua VSTest-compatible xUnit runner với `dotnet test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj`. Browser E2E project tên `chromium`; `webkit` chỉ là kiểm tra bổ sung, không thay iPhone thật. Vitest chỉ include `src/**/*.test.ts`, không chạy lại Playwright specs.

**Shared conventions:** server GUID/UTC timestamp → JSON camelCase/ISO8601; frontend identifier là string UUID. API errors `{code: string, message: string}` dùng mã lỗi trong spec, không raw exception. C# domain failures dùng `DomainException.Code`, map status 400/401/403/404/409/429; HTTP status không được thay thế permission checks. Frontend `session-types.ts` là nơi mirror server DTO của Tasks 3–4, gồm `TransferPermit`; `protocol-types.ts` sở hữu `FileManifest`, `TransferStage`, `TransferProgress` và wire message types cho cả storage/engine/UI.

## 1.1. Test strategy và hợp đồng của test harness

Unit test không đủ để nghiệm thu MVP. Mỗi tính năng phải có bằng chứng tại lớp phù hợp, bao gồm đường thành công và các lỗi có thể làm sai quyền, mất dữ liệu hoặc hiển thị sai thành công.

### Các lớp kiểm thử bắt buộc

| Lớp | Runtime / đối tượng thật | Phần được giả lập có chủ đích | Phạm vi chứng minh |
| --- | --- | --- | --- |
| Unit | Policy, codecs, state/progress calculations | Clock, channel boundary, short-write/quota fixtures | Logic và invariants độc lập |
| Server integration | ASP.NET middleware, auth/CSRF, endpoints, DI, registry và SignalR hub trong WebApplicationFactory | TimeProvider, deterministic code generator | Quyền, routing, races và lifecycle qua request/hub thực |
| Browser integration | Browser thật, SignalR WebSocket qua HTTPS, WebRTC/worker/hash/OPFS/IndexedDB thực theo case | Chỉ fault boundary hoặc direct signaling adapter khi case không test SignalR | Các module browser hoạt động cùng nhau và dữ liệu thật được ghi/đọc |
| Application E2E | Hai browser contexts chạy React app + backend + SignalR + WebRTC + storage thật | Happy paths không mock thành phần cốt lõi; failure cases nêu rõ fault injection | Toàn bộ workflow người dùng và kết quả file cuối |
| Physical acceptance | PC/Android/iPhone thật; hai mạng Internet thật khi hạ tầng cho phép | Không thay bằng viewport/mobile emulation | Mobile lifecycle/export/RAM và NAT traversal ngoài lab |

Server tests gắn `[Trait("Layer", "Unit")]`, `Integration` hoặc `Harness`, tương ứng policy/direct registry, HTTP/hub pipeline hoặc fixture lifecycle. LongPolling/TestServer chứng minh auth/routing không thay WebSocket thật; `signaling.integration.spec.ts` chịu trách nhiệm đường WebSocket qua proxy. Browser integration cũng phải nêu rõ case có/không dùng backend thật, không gọi mọi fixture là E2E.

WebApplicationFactory/TestServer là cơ chế integration chính thức của ASP.NET Core; Playwright hỗ trợ fixtures và các browser contexts độc lập cho nhiều người dùng. [Microsoft: integration tests](https://learn.microsoft.com/en-us/aspnet/core/test/integration-tests?view=aspnetcore-10.0), [Playwright: fixtures](https://playwright.dev/docs/test-fixtures), [Playwright: isolation](https://playwright.dev/docs/browser-contexts)

### Harness được xây và kiểm tra ở đâu

- **Task 2:** ServerFixture tạo host/registry/clock mới cho từng test, không dùng tài khoản hoặc state từ máy dev. `ServerFixtureLifecycleTests.cs` chứng minh hai fixture độc lập và dispose dừng hosted services/timers.
- **Task 5:** `tests/harness/fixtures/local-app.ts`, `backend-process.ts`, `frontend-process.ts`, `peer-pair.ts`, `files.ts`, `artifacts.ts`; `tests/harness/lifecycle.spec.ts`; `tests/harness/host.html` và `browser-host.ts`. Chuyển fixture chung khỏi `tests/e2e/fixtures/`; giữ assertions nghiệp vụ trong feature specs. Thêm `scripts/Test-Local.ps1` để chọn lớp test, build prerequisites và trả exit code đúng.
- **Task 6:** `tests/integration/connection.integration.spec.ts`, `signaling.integration.spec.ts`: real channel open và real authenticated WebSocket, queue candidates/attempt generation ở seam thật.
- **Task 8:** `tests/integration/storage.integration.spec.ts`: OPFS/IndexedDB/worker thật, reload, lock giữa tabs, corruption/truncation và crash boundary.
- **Task 9:** `tests/integration/transfer.integration.spec.ts`: controller + real RTC channel + storage/hash, receiver chậm, credit, integrity; `tests/e2e/transfer.spec.ts` vẫn kiểm tra thao tác người dùng.
- **Task 12:** `tests/integration/export.integration.spec.ts`: stream/close/outcome/journal thật; E2E kiểm tra nút lưu và file download thực; iPhone Files thuộc physical acceptance.

Fixture API thống nhất: `LocalApp {origin:string;backend:BackendProcess;createPeers():Promise<PeerPair>;dispose():Promise<void>}`; `PeerPair {owner:Page;guest:Page;ownerContext:BrowserContext;guestContext:BrowserContext;dispose():Promise<void>}`; cả hai context riêng cookie/storage, trừ case hai tabs cùng receiver để kiểm tra lock. BackendProcess có start/stop/restart giữ nguyên địa chỉ cho cùng test. Files fixture sinh bytes theo stream và tính SHA-256 độc lập bằng Node crypto, không chỉ so hai kết quả dùng cùng implementation của app.

Harness project `harness-chromium` chỉ match `tests/harness/**/*.spec.ts`; `integration-chromium` match `tests/integration/**/*.spec.ts`; `chromium` match `tests/e2e/**/*.spec.ts`. Test-only host chỉ phục vụ ở test mode, không import vào normal build. Integration harness gọi module sản phẩm; không dựng lại thuật toán sản phẩm trong test helper.

### Điều kiện để kết quả harness đáng tin

1. Mỗi test có backend registry mới và hai browser contexts sạch; persistent-profile reopen case giữ profile chỉ trong chính case đó. Không tái sử dụng browser/session người dùng.
2. Fixture sở hữu cả frontend/backend process; không chạy đồng thời một Playwright `webServer` khác cho cùng services. `BackendProcess` launch trực tiếp DLL đã build; `FrontendProcess` launch Node/Vite CLI trực tiếp để teardown quản lý đúng PIDs, không kill toàn bộ `dotnet`/`node` trên máy.
3. Dùng readiness HTTP + instanceId khớp runId và bounded startup timeout 30 giây, không sleep cố định hoặc attach dev server đang chạy. Thêm `/health/ready` không chứa secrets; test frontend có readiness marker riêng ở test mode. Nếu port bận bởi process khác thì fail rõ.
4. Mặc định workers=1 cho các process/restart suites; test port lấy từ `PEERDROP_TEST_BASE_PORT` (mặc định 46100), tách khỏi dev 5173/5080. Giữ origin/port qua backend restart và browser reopen trong cùng test; không cho các test tranh profile/OPFS. Chỉ tăng workers sau khi chứng minh port/process/profile isolation.
5. TLS phải được trust thật, không `ignoreHTTPSErrors`; cấu hình STUN-only có validator. Browser integration local được phép không cần public STUN để dùng host candidates; kết quả đó không phải cross-network evidence.
6. Fault controls giới hạn test host/worker adapter: crash sau flush/trước journal, short write, quota error, slow write, credential/session expiry, riêng signaling disconnect. Không thêm API public để sửa clock/file trong app bình thường. Offline cả context cắt cả control/data không được dùng để chứng minh chỉ mất signaling.
7. Lifecycle specs chứng minh: startup failure vẫn cleanup, teardown chạy khi assertion fail, restart backend không reload frontend, test sau không thấy actor/journal test trước, origin ổn định trong case, không còn worker/file lock sau dispose. Chỉ xóa temp paths đã resolve trong workspace test-artifacts, không xóa thư mục profile bên ngoài.
8. Không fixed sleep để chờ progress/file; dùng observable state/ACK/checkpoint với deadline. E2E retries=0 mặc định; nếu lặp test để điều tra flaky, ghi cả lần fail, không dùng retry pass để che.
9. Full-MVP E2E happy path có truyền file phải assert full hash của **file đích đã xuất**, membership đúng và stage cuối; không chỉ assert progress 100%/toast. Focused E2E trước khi Task 12 có export chỉ chứng minh workflow tới Verified, không gọi là nghiệm thu toàn bộ. Với native download chưa xác nhận saved, assert ExportPending trước user confirmation.
10. Khi failure, giữ local trace/screenshot, browser/server logs đã loại secrets và metadata cần thiết trong ignored test-artifacts. Dùng file synthetic và credential test dùng một lần, không thu thập file/session thật hoặc tự upload report. Test runner/reporting fail phải trả exit khác 0, không đánh dấu skip âm thầm.

### Ma trận coverage tối thiểu theo tính năng

| Tính năng / rủi ro | Integration bắt buộc | E2E / physical bắt buộc | Task |
| --- | --- | --- | --- |
| Cookie/CSRF/Origin/renew/expiry | ActorAuthenticationTests qua middleware và endpoint thật | Pairing dùng cookie thực; expired control rights không authorize offer mới | 2, 5, 11 |
| Code 5 ký tự, collision, TTL, approve race, peer thứ ba | PairingEndpointTests + registry policy; hai approve cạnh tranh | Nhập mã/quét QR, owner duyệt, reject, refresh, expired code | 3, 5 |
| SignalR routing/permission/stale principal | HubSecurityTests + signaling.integration qua WebSocket | Pending/spoof không có SDP; hai cặp phiên không lẫn signaling | 4–6 |
| ICE/STUN/no TURN/retry | connection.integration qua real RTCPeerConnection | Hai app kết nối direct; deadline/failure không fallback; cross-network thật nếu có điều kiện | 6, 13 |
| Hash/framing/credit/backpressure | transfer.integration với real DataChannel/storage | File binary/empty/Unicode, receiver chậm, hash file xuất đúng, bộ nhớ hữu hạn | 7–9 |
| Journal/locks/crash/corruption | storage.integration với worker/OPFS/IndexedDB thật | Hai tab receiver, reload và reopen; rollback đúng prefix, không mất partial | 8, 11 |
| Consent/progress/state | Engine ACK/progress qua real channel; telemetry không tăng checkpoint | User reject không truyền bytes; sender/receiver hiển thị received/durable/verified/export riêng | 9–10 |
| Backend restart/session mất | Đoạn engine + control client tích hợp; deny new permit | Restart backend thật giữa file, progress tiếp tục, signaling quay lại không cắt file; cancel vẫn dừng | 11 |
| Resume/source mismatch/stale epoch | Hash + journal + controller tích hợp | Chọn lại đúng/sai nguồn, re-pair sau backend restart, chỉ gửi phần thiếu | 11 |
| Export/retention/quota/cancel | export.integration + journal thật | Download hash đúng; cancel/fail giữ partial; Files trên iOS thật | 1, 12 |
| Nhiều session độc lập và cleanup | Server nhiều actor/session; teardown clock/timers | Hai cặp browser độc lập, không nhận file/metadata của nhau; dispose không giữ lock | 3–5, 13 |
| Diagnostics/privacy | Snapshot từ stats và redaction được tích hợp | Không có cookie/code/file name trong diagnostic export; missing stats không làm hỏng UI | 13 |

Không dùng phần trăm coverage code làm điều kiện duy nhất. Gate tự động đòi Unit + Server integration + Browser integration + Application E2E + Harness lifecycle đều PASS; mobile/cross-network cần evidence riêng và ghi NOT RUN nếu chưa có điều kiện. Không thể chứng minh mọi môi trường chỉ bằng harness local.

Nếu native save picker/OS dialog không điều khiển được bằng automation của môi trường đang dùng, test stream/close bằng adapter ở integration và giữ native picker thành manual acceptance riêng. Full-workflow E2E chỉ ghi PASS cho đường export thực sự đã chạy và file đích đã kiểm tra; không giả lập picker rồi coi đó là bằng chứng đã lưu ra Files/Downloads trên thiết bị thật.

## Task 1: Spike khả năng lưu, reopen/resume và xuất file trên mobile

**Files:** Create throwaway `.superpowers/experiments/browser-storage/{package.json,index.html,probe.ts,storage-worker.ts}`; create `docs/validation/browser-storage-feasibility.md` và `docs/development/local-https.md`.

**Interfaces:** Không xuất production API. Report phải có model/OS/browser/version/origin, secure context/capabilities, quota/persist result, file size/hash, reopen result, export path, export hash/size, engine buffer và cách đo RAM; mỗi kết quả PASS/FAIL/NOT RUN kèm evidence.

- [ ] **Step 1:** Tạo probe tối thiểu dùng HTTPS origin ổn định, source file người dùng chọn, incremental hash, OPFS sync write/flush trong worker, journal checkpoint và native export. Có thao tác ghi một phần → đóng browser → mở lại → chọn nguồn → đối chiếu → tiếp tục; không dùng server hoặc ghép toàn file trong RAM.
- [ ] **Step 2:** Chạy `npm --prefix .superpowers/experiments/browser-storage install` với pins cần thiết; `npm --prefix .superpowers/experiments/browser-storage run dev -- --host 0.0.0.0`. Cài trust certificate theo runbook trên PC và mobile; không dùng ignore-certificate-errors. Xác nhận `isSecureContext === true` và origin giữ nguyên khi mở lại.
- [ ] **Step 3:** Chạy manual matrix PC Chrome, Android Chrome, iOS Chrome: 100 MiB → 1 GiB → 4 GiB → 10 GiB khi đủ chỗ; dừng khi thiết bị không đáp ứng. Đóng/mở browser giữa file; xác minh nguồn/đích bằng full SHA-256; thử cancel export, quota failure và xóa website data. Ghi cả mức thất bại, không chỉ mức pass.
- [ ] **Step 4:** Điền report, chọn export adapter khả dụng theo capability. Gate A PASS chỉ khi có đường nhận/lưu/reopen/resume/xuất trên từng nền tảng; nếu chỉ chưa có thiết bị thì NOT RUN, không công bố support. Spike đo file I/O, không chứng minh WebRTC/NAT traversal.
- [ ] **Step 5:** Review evidence và checkpoint `docs: record browser storage feasibility`; chỉ đưa report/runbook vào commit nếu được phép. Code spike giữ throwaway, không copy vào `src/`.

## Task 2: Local HTTPS shell và anonymous actor authentication

**Files:** Create `PeerDrop.slnx`, `global.json`, `package.json`, `package-lock.json`, `Directory.Packages.props`; `src/server/{PeerDrop.Server.csproj,Program.cs,appsettings.json,packages.lock.json}`; `src/server/Features/Actors/{ActorRegistry.cs,ActorAuthentication.cs,ActorEndpoints.cs}`; `src/server/Security/OriginAndCsrf.cs`; `src/server/Infrastructure/ApiErrors.cs`; `src/web/{package.json,index.html,vite.config.ts,tsconfig.json,tsconfig.app.json,tsconfig.worker.json}`; `src/web/src/{main.tsx,App.tsx}`; `scripts/Start-Local.ps1`; `tests/PeerDrop.Server.Tests/{PeerDrop.Server.Tests.csproj,packages.lock.json,ServerFixture.cs,ManualTimeProvider.cs,ActorAuthenticationTests.cs,ServerFixtureLifecycleTests.cs}`. Modify `.gitignore` để bỏ node_modules/bin/obj/certificates/test artifacts, giữ `.superpowers/`.

**Interfaces:** `ActorIdentity(Guid ActorId, Guid CredentialId, DateTimeOffset ExpiresAt)`; `ActorRegistry.Authenticate(string credential): ActorIdentity?`; `ActorRegistry.Renew(Guid actorId, Guid credentialId): IssuedCredential`; `IssuedCredential(ActorIdentity Identity,string Value)` chỉ dùng raw Value để set-cookie. `DomainException(string Code,int StatusCode)` trong ApiErrors, middleware trả error JSON. `POST /api/actor` bootstrap exact-origin JSON, trả `{actorId,expiresAt,csrfToken}`; `POST /api/actor/renew` cần cookie + `X-CSRF-TOKEN`. Tests: `ServerFixture.CreateActorAsync(): Task<TestActor>`; `TestActor(HttpClient Client,Guid ActorId,string CsrfToken)` client đã có Origin/CSRF headers; fixture expose `Clock: ManualTimeProvider`, có `Advance(TimeSpan)`.

- [ ] **Step 1:** Tạo solution/projects/test tooling trong task này, pin dependencies/lockfiles; thêm Integration tests `Bootstrap_sets_private_secure_cookie`, `Forged_or_expired_cookie_returns_401`, `Cross_origin_bootstrap_and_missing_csrf_are_rejected`, `Renew_rotates_verifier_and_keeps_actor_id`. Thêm Harness tests `Two_server_fixtures_do_not_share_actors_or_clock`, `Dispose_stops_hosted_services`. Assertions: cookie có Secure/HttpOnly/SameSite=Strict, raw secret không có trong JSON/log, registry hết hạn ở 24 giờ, old verifier bị từ chối sau renew.

```csharp
var actor = await app.CreateActorAsync();
app.Clock.Advance(TimeSpan.FromHours(24));
var response = await actor.Client.PostAsJsonAsync("/api/actor/renew", new { });
Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
```

- [ ] **Step 2:** Run `dotnet test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj --filter FullyQualifiedName~ActorAuthenticationTests`; expected đỏ vì auth/renew chưa thực hiện, không chấp nhận lỗi restore/toolchain như test đỏ nghiệp vụ.
- [ ] **Step 3:** Implement interfaces; dùng CSPRNG 32 bytes, lưu SHA-256 verifier, constant-time compare, actor cap 100. Vite HTTPS port 5173 proxy `/api` và `/hubs` tới loopback HTTP 5080 với forwarded proto/host từ proxy tin cậy; backend chỉ nhận loopback, chỉ tin proxy loopback, Origin/host allowlist theo `PublicOrigin`. Built-in antiforgery cho mutations; bootstrap đòi exact Origin và JSON/custom header trước khi cấp actor. Script nhận `-PublicOrigin`, `-CertPem`, `-KeyPem`, `-StunUrls`; không chứa private key hoặc tự cài global tools. Add `/health/ready` trả service identity/instanceId, không thông tin nhạy cảm; fixture mỗi test có host/registry/clock riêng và teardown finally. Tag tests theo Layer như mục 1.1.
- [ ] **Step 4:** Run test filter trên và `dotnet test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj --filter Layer=Harness`, `dotnet build PeerDrop.slnx`, `npm run typecheck --workspace @peerdrop/web`, `npm run build --workspace @peerdrop/web`; tất cả exit 0. Truy cập HTTPS từ mobile, bootstrap cookie cùng origin không redirect vòng lặp. Ghi dependency resolution/Node peer compatibility và certificate setup vào runbook.
- [ ] **Step 5:** Review runnable shell + auth và checkpoint `feat: add secure local shell and anonymous actors` nếu commit được cho phép.

## Task 3: Pairing 5 ký tự và session transitions nguyên tử

**Files:** Create `src/server/Features/Sessions/{SessionModels.cs,SessionOptions.cs,PairingCodeGenerator.cs,SessionRegistry.cs,SessionEndpoints.cs}`; `src/server/Infrastructure/SessionCleanupService.cs`; `tests/PeerDrop.Server.Tests/{PairingPolicyTests.cs,PairingEndpointTests.cs}`. Modify `Program.cs`, `ServerFixture.cs`.

**Interfaces:** `SessionView(Guid SessionId, Guid OwnerId, Guid? GuestId, string State)`; `Invitation(string Code, DateTimeOffset ExpiresAt)`; `CreateSessionReply(SessionView Session, Invitation Invitation)`; `JoinRequestView(Guid RequestId, Guid SessionId, Guid GuestId, string Reference, DateTimeOffset ExpiresAt)`. `SessionRegistry.Create(Guid ownerId): CreateSessionReply`; `RequestJoin(Guid guestId,string code): JoinRequestView`; `Approve(Guid ownerId,Guid sessionId,Guid requestId): SessionView`; `Reject(Guid ownerId,Guid sessionId,Guid requestId): void`; `RefreshInvitation(Guid ownerId,Guid sessionId): Invitation`; `Close(Guid ownerId,Guid sessionId): void`; `RequirePaired(Guid actorId,Guid sessionId): SessionView`; `SweepExpired(): void`.

- [ ] **Step 1:** Add tests `Code_is_exactly_five_crockford_base32_characters`, `Collision_regenerates_without_reassigning_existing_code`, `Invitation_expires_at_ten_minutes`, `Pending_expires_at_sixty_seconds_and_cap_is_three`, `Concurrent_approvals_accept_only_one_guest`, `Guest_cannot_approve`, `Third_peer_never_obtains_membership`, `Pairing_rate_limits_and_process_caps_are_bounded`. Tag direct-policy tests Layer=Unit, HTTP endpoint tests Layer=Integration. Force code collision via injected generator; approve two pending requests concurrently and assert one success, guest count 1, code invalidated; endpoint tests cũng thực hiện concurrent approve qua HTTP, không chỉ gọi registry.

```csharp
Assert.Matches("^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$", created.Invitation.Code);
Assert.Equal(1, successfulApprovals.Count);
Assert.Equal(HttpStatusCode.Forbidden, guestApproval.StatusCode);
```

- [ ] **Step 2:** Run `dotnet test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj --filter "FullyQualifiedName~PairingPolicyTests|FullyQualifiedName~PairingEndpointTests"`; expected behavior failures before transitions implemented.
- [ ] **Step 3:** Implement APIs `POST /api/sessions`, `/api/join-requests` body `{code}`, `/api/sessions/{id}/requests/{requestId}/approve` và `/reject`, `/api/sessions/{id}/invitation`, `/api/sessions/{id}/close`; cookie/CSRF cho mutations. Alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, exact 5 uppercase sau trim/case normalization, không dấu phân cách; reject ký tự không thuộc alphabet. Unique active-code index và accept dưới cùng khóa registry; pending không chiếm guest slot. TTL/budgets đúng Global Constraints; malformed/nonexistent code vẫn đi qua IP/actor/global limiter, không phụ thuộc đã resolve session hay chưa. Cleanup idle sessions không xóa client journal.
- [ ] **Step 4:** Run filter trên và toàn bộ server tests; PASS với clock điều khiển, không sleep 10 phút; assert chống đoán mã không biến thành unbounded dictionary theo từng code/IP.
- [ ] **Step 5:** Review policy/race results và checkpoint `feat: add five-character pairing and session approval` nếu được phép.

## Task 4: Authenticated SignalR và giới hạn quyền live

**Files:** Create `src/server/Features/Signaling/{PeerHub.cs,SignalingContracts.cs,SignalRConnections.cs,SignalingOptions.cs}`; `tests/PeerDrop.Server.Tests/{HubSecurityTests.cs,SignalRTestClient.cs}`. Modify `Program.cs`, `SessionRegistry.cs`, `ActorEndpoints.cs`, `SessionCleanupService.cs`.

**Interfaces:** `Attempt(Guid SessionId, Guid AttemptId, int Generation)`; `SdpEnvelope(Guid SessionId,Guid AttemptId,string Type,string Sdp)`; `IceEnvelope(Guid SessionId,Guid AttemptId,string? Candidate,string? SdpMid,int? SdpMLineIndex)`; `TransferPermit(Guid PermitId,Guid SessionId,Guid SenderId,Guid ReceiverId,Guid TransferId,DateTimeOffset ExpiresAt)`. Hub methods `ObserveSession(Guid)`, `BeginAttempt(Guid): Task<Attempt>`, `RelaySdp(SdpEnvelope)`, `RelayIce(IceEnvelope)`, `Heartbeat(Guid)`, `AuthorizeFileOffer(Guid sessionId,Guid transferId): Task<TransferPermit>`. Typed client callbacks `JoinRequested`, `SessionChanged`, `AttemptStarted`, `SdpReceived`, `IceReceived`, `FileOfferAuthorized`, `ControlSessionExpired`, `UserClosedSession`, `CredentialInvalidated`.

- [ ] **Step 1:** Add Integration tests `Pending_peer_cannot_observe_or_relay`, `Spoofed_target_or_session_is_rejected`, `Revoked_membership_is_checked_on_existing_connection`, `Old_attempt_candidates_are_rejected`, `Payload_and_candidate_budgets_are_enforced`, `File_offer_permit_requires_live_paired_session`. Assert expiry event khác explicit user-close, owner-only offerer, callbacks chỉ tới đúng hai peers; không broadcast SDP bằng group membership đơn thuần.

```csharp
await Assert.ThrowsAsync<HubException>(() =>
    pending.Connection.InvokeAsync("ObserveSession", sessionId));
Assert.Empty(pending.ReceivedSdp);
```

- [ ] **Step 2:** Run `dotnet test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj --filter FullyQualifiedName~HubSecurityTests`; RED phải là unauthorized/incorrect routing behavior, không phải không kết nối được test transport.
- [ ] **Step 3:** Implement hub, bind actor/connection server-side, heartbeat và stable actor re-auth. Dùng live registry mỗi method; không nhận sender/recipient tùy ý. Configure SignalR message cap 96 KiB cho JSON envelope, rồi enforce SDP 64 KiB/candidate 4 KiB/256 candidates trong domain; rate/bounded queues. On credential rotation/expiry, ngắt SignalR tương ứng và emit reason rõ, không phát UserClosedSession. `AuthorizeFileOffer` là chi tiết để thực thi invariant của spec: yêu cầu hai peer còn authenticated/online trên hub và membership hợp lệ; backend cấp permit random, bind hai peer/transferId, TTL 10 giây, thông báo cả hai; không nhận tên/size/hash/file bytes. Receiver chỉ nhận FILE_OFFER khi có permit đúng và chưa hết hạn; permit không cấp lại membership hoặc được dùng cho file khác. Test client expose `Connection: HubConnection` và `ReceivedSdp` callback buffer có cap, để tests thực sự đi qua hub.
- [ ] **Step 4:** Run server suite. In-memory SignalR test client có thể dùng LongPolling/TestServer để chứng minh auth/routing; Task 5 sẽ kiểm tra WebSocket thật qua HTTPS proxy. Chứng minh chỉ owner mở attempt, candidates sớm/stale có handling rõ và cleanup không lẫn session.
- [ ] **Step 5:** Review security contract và checkpoint `feat: secure signaling and transfer-start authorization` nếu được phép.

## Task 5: Pairing UI, QR và hai browser contexts

**Files:** Create `src/web/src/features/pairing/{session-types.ts,session-client.ts,signalr-client.ts,PairingPanel.tsx}`; `src/web/playwright.config.ts`; `src/web/tests/e2e/pairing.spec.ts`; `src/web/tests/harness/{lifecycle.spec.ts,host.html,browser-host.ts}`; `src/web/tests/harness/fixtures/{local-app.ts,backend-process.ts,frontend-process.ts,peer-pair.ts,files.ts,artifacts.ts}`; `scripts/Test-Local.ps1`. Modify `App.tsx`, root/web `package.json`, `vite.config.ts`, `scripts/Start-Local.ps1`.

**Interfaces:** `SessionClient.bootstrap(): Promise<{actorId:string;expiresAt:string}>`; `create(): Promise<CreateSessionReply>`; `join(code:string): Promise<JoinRequestView>`; `approve(sessionId:string,requestId:string): Promise<SessionView>`; `reject(sessionId:string,requestId:string): Promise<void>`; `refreshInvitation(sessionId:string): Promise<Invitation>`; `close(sessionId:string): Promise<void>`; `renew(): Promise<void>`. `SignalingClient.start(): Promise<void>`, `observe(sessionId:string): Promise<void>`, typed events và các hub methods Task 4. LocalApp/PeerPair/process APIs theo mục 1.1. `Test-Local.ps1 -Layer All|Unit|Integration|E2E|Harness -CertPem <path> -KeyPem <path> -BasePort <int>` chuẩn bị prerequisites đã có, chọn suite, fail-fast và không cài dependency ngầm.

- [ ] **Step 1:** Write `two_devices_pair_only_after_owner_approval`, `third_device_is_denied`, `qr_and_typed_code_join_same_session`, `refresh_invalidates_old_code`, `device_label_is_rendered_as_text`; cùng harness lifecycle cases tại mục 1.1: startup-failure cleanup, independent contexts, backend-only restart, stable origin, teardown-on-failure và no process/lock leaks. UI assertions: đúng 5 ký tự, B pending chưa được paired, A accept mới paired; owner secret không xuất hiện trong QR/URL/DOM.

```typescript
await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');
await owner.getByTestId('approve-peer').click();
await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
```

- [ ] **Step 2:** Viết assertions lifecycle trước khi implement fixture, kiểm tra RED đúng invariant rồi làm harness tối thiểu chạy được; sau đó run `npm run test:e2e --workspace @peerdrop/web -- tests/e2e/pairing.spec.ts`; expected RED trên UI/approval chưa có. Không dùng lỗi setup/certificate làm test đỏ nghiệp vụ; certificate phải trust trước khi chạy.
- [ ] **Step 3:** Implement create/join/pending/approval/error views, QR từ URL same origin, invitation clear khỏi URL sau khi parse và không gửi vào analytics/log. Typed wrapper dùng same-origin cookie và CSRF header; renewal rebind SignalR nhưng không làm side effect lên future DataChannel. Dùng `qrcode` local, không QR service ngoài. Implement harness contract mục 1.1, three Playwright projects/testMatch, readiness/PID ownership/isolated profiles và Test-Local script. Test-only module host không được phục vụ/import trong normal build; fixtures là execution mechanism, assertions nghiệp vụ nằm ở specs theo feature.
- [ ] **Step 4:** Run `npm run test:harness --workspace @peerdrop/web`, E2E pairing trên + typecheck; assert WebSocket qua proxy thật, pending browser không nhận SDP events và hai fixture độc lập. Harness PASS là prerequisite cho các browser suites tiếp theo. Pairing pass chỉ chứng minh control plane, chưa chứng minh P2P.
- [ ] **Step 5:** Review UI/security và checkpoint `feat: add owner-approved pairing workflow` nếu được phép.

## Task 6: WebRTC connection với STUN-only và bounded retry

**Files:** Create `src/web/src/features/connection/{connection-types.ts,connection-policy.ts,peer-connection.ts,peer-connection.test.ts}`; `src/web/tests/integration/{connection.integration.spec.ts,signaling.integration.spec.ts}`; `src/web/tests/e2e/connection.spec.ts`. Modify `signalr-client.ts`, `App.tsx`, `tests/harness/browser-host.ts`.

**Interfaces:** `ConnectionState = 'idle'|'negotiating'|'connected'|'recovering'|'failed'|'closed'`; `PeerConnectionController({signaling,session,iceServers,clock,onState,onChannel})`; `connect(): Promise<void>`, `acceptSdp(envelope): Promise<void>`, `acceptIce(envelope): Promise<void>`, `restartIce(): Promise<void>`, `close(reason:string): void`; `onChannel(channel: RTCDataChannel,epoch:string)` chuyển một channel reliable/ordered tới file engine. `canSignal` là trạng thái control plane, không được dùng tự động đóng channel đã được duyệt.

- [ ] **Step 1:** Unit tests `rejects_turn_configuration`, `queues_candidates_until_remote_description`, `drops_stale_attempts`, `owner_is_only_offerer`, `times_out_at_20_seconds`, `disconnect_grace_5_seconds_then_one_restart`, `stun_unavailable_does_not_alone_mean_ice_failure`. E2E `paired_browsers_open_direct_datachannel`, `no_candidate_pair_returns_error_without_upload_fallback`; test tạo failure có kiểm soát, không gọi đó là test NAT thật.

```typescript
await vi.advanceTimersByTimeAsync(20_000);
expect(states.at(-1)).toBe('failed');
expect(JSON.stringify(iceServers)).not.toMatch(/turns?:/);
```

- [ ] **Step 2:** Run `npm run test:unit --workspace @peerdrop/web -- src/features/connection/peer-connection.test.ts`; RED theo hành vi, dùng injected factory/fake clock, không sleep thực 20 giây.
- [ ] **Step 3:** Implement owner-controlled SDP/Trickle ICE; policy `all` với STUN URLs duy nhất; generation/attempt validation; queue có cap; timeout/restart đúng spec. Dùng `getStats()` chỉ cho diagnostics, không suy luận loại NAT. Channel label `peerdrop.v1`, ordered/reliable không maxRetransmits/maxPacketLifeTime. Nếu cùng association phục hồi thì giữ epoch; nếu rebuild channel thì epoch UUID mới và bỏ queue cũ. Khi không có live signaling, không gửi restart qua session cũ; để data association còn tốt hoạt động.
- [ ] **Step 4:** Run unit filter, `npm run test:integration --workspace @peerdrop/web -- tests/integration/connection.integration.spec.ts tests/integration/signaling.integration.spec.ts`, rồi `npm run test:e2e --workspace @peerdrop/web -- tests/e2e/connection.spec.ts`; real WebSocket kiểm tra auth/membership/attempt routing, real RTC channel kiểm tra negotiation. Record candidate pair types không relay. Hai contexts trên một máy không chứng minh cross-network.
- [ ] **Step 5:** Review negotiation/retry và checkpoint `feat: establish direct-only WebRTC connections` nếu được phép.

## Task 7: Manifest, incremental hashing và binary framing

**Files:** Create `src/web/src/features/transfer/{protocol-types.ts,manifest.ts,hashing.ts,hash-worker.ts,framing.ts,protocol.test.ts,hashing.test.ts}`.

**Interfaces:** `FileManifest {protocolVersion:1;transferId:string;size:number;fullFileSha256:string;integrityBlockSize:1048576;name:string;mimeType:string;lastModified:number}`; `prepareManifest(file:File,signal:AbortSignal,onProgress:(bytes:number)=>void): Promise<FileManifest>`; `hashSource(file:Blob,signal:AbortSignal,onProgress:(bytes:number)=>void): Promise<string>`; `encodeFrame(frame:DataFrame,maxMessageBytes:number): ArrayBuffer`; `decodeFrame(buffer:ArrayBuffer,limits:FrameLimits): DataFrame`. `DataFrame {transferId:string;epoch:string;blockIndex:number;offset:number;payload:Uint8Array}`; `FrameLimits {transferId:string;epoch:string;fileSize:number;maxMessageBytes:number}`. `ControlMessage` là discriminated union của các messages tại spec 10.2, validate cả JSON input. Khai báo trước trong `protocol-types.ts`: `TransferStage = 'idle'|'preparing'|'awaiting-consent'|'transferring'|'recovering'|'paused'|'verifying'|'verified'|'exporting'|'export-pending'|'saved'|'cancelled'|'failed'` và `TransferProgress {transferId:string;stage:TransferStage;bytesQueued:number;bytesReceived:number;durableOffset:number;totalBytes:number;bytesPerSecond:number|null;etaSeconds:number|null;updatedAt:number}` để storage Task 8 không phụ thuộc ngược Task 9.

- [ ] **Step 1:** Tests `incremental_hash_matches_known_sha256_with_bounded_reads`, `empty_file_has_correct_hash`, `frame_total_never_exceeds_16384`, `truncated_or_oversized_payload_is_rejected`, `unsafe_offset_and_wrong_epoch_are_rejected`, `unsupported_protocol_and_unbounded_control_json_are_rejected`. Assert 16 KiB gồm header, frame offset + length không vượt size, full hash không giữ toàn file; finite maxMessageSize thấp hơn phải giảm payload.

```typescript
expect(encodeFrame(frame, 16_384).byteLength).toBeLessThanOrEqual(16_384);
expect(() => decodeFrame(truncatedFrame, limits)).toThrow();
expect(() => decodeFrame(unsafeOffsetFrame, limits)).toThrow();
```

- [ ] **Step 2:** Run `npm run test:unit --workspace @peerdrop/web -- src/features/transfer/protocol.test.ts src/features/transfer/hashing.test.ts`; expected RED vì codec/streaming hash chưa có.
- [ ] **Step 3:** Chốt fixed binary header 64 bytes: magic ASCII `PDRP` 4, version/type/reserved 4 (version 1, DATA type 1, reserved zero), transfer UUID 16, epoch UUID 16, blockIndex uint32, absoluteOffset uint64, payloadLength uint32, reserved 8 zero bytes; big-endian; kiểm tra uint64 <= Number.MAX_SAFE_INTEGER trước conversion. Payload ceiling `min(16384, negotiatedFiniteMax)-64`; max 0/unbounded không được hạ thành 0, dùng 16384; finite max <=64 trả PROTOCOL_UNSUPPORTED trước gửi. Control JSON cap 8 KiB; manifest giới hạn display name 1024 UTF-8 bytes/type 256, tên chỉ hiển thị. Incremental SHA-256 worker đọc tối đa 1 MiB/lần, dùng audited library API, không tự viết crypto. Verify package worker build/license trước commit.
- [ ] **Step 4:** Run unit tests + typecheck/build gồm worker tsconfig; fuzz deterministic length/offset/version/epoch inputs bằng fixture nhỏ. PASS phải có codec round-trip và từ chối malformed trước copy/allocate theo kích thước input khai báo.
- [ ] **Step 5:** Review protocol contract và checkpoint `feat: add bounded file framing and streaming hashing` nếu được phép.

## Task 8: OPFS/IndexedDB journal và recovery theo prefix an toàn

**Files:** Create `src/web/src/features/storage/{storage-types.ts,capabilities.ts,journal.ts,opfs-worker.ts,opfs-client.ts,recovery.ts,storage.test.ts}`; `src/web/tests/integration/storage.integration.spec.ts`. Modify `tests/harness/browser-host.ts`. Hashing imports từ Task 7, không copy spike.

**Interfaces:** `Checkpoint {durableOffset:number;nextBlockIndex:number}`; `TransferRecord {manifest:FileManifest;checkpoint:Checkpoint;stage:TransferStage;updatedAt:number;locator:string}`. `StoragePort.create(manifest:FileManifest): Promise<TransferRecord>`; `commitBlock(transferId:string,index:number,bytes:Uint8Array,expectedSha256:string): Promise<Checkpoint>`; `recover(transferId:string): Promise<TransferRecord>`; `verify(transferId:string): Promise<boolean>`; `getFile(transferId:string): Promise<File>`; `get(transferId:string): Promise<TransferRecord|null>`; `setStage(transferId:string,stage:TransferStage): Promise<TransferRecord>`; `list(): Promise<TransferRecord[]>`; `close(transferId:string): Promise<void>`; `discard(transferId:string): Promise<void>`. `StorageCapabilities {secureContext:boolean;opfs:boolean;syncAccessHandle:boolean;indexedDb:boolean;webLocks:boolean;quotaBytes:number|null;usageBytes:number|null;persistent:boolean}`; `detectStorageCapabilities(): Promise<StorageCapabilities>`, thiếu requirement thì STORAGE_UNSUPPORTED.

- [ ] **Step 1:** Tests `ack_checkpoint_is_available_only_after_hash_write_flush_and_journal_commit`, `short_write_is_completed_before_flush`, `crash_after_flush_before_journal_rolls_back_tail`, `committed_metadata_with_short_or_corrupt_file_rolls_back_prefix`, `second_writer_cannot_lock_same_transfer`, `quota_error_keeps_previous_checkpoint`. Spy event order phải bằng `['hash','write-complete','flush','journal-commit','checkpoint-return']`; không dùng mock chỉ trả successful write mà bỏ short-write.

```typescript
expect(events).toEqual(['hash', 'write-complete', 'flush', 'journal-commit', 'checkpoint-return']);
expect(recovered.checkpoint.durableOffset).toBe(1_048_576);
expect(actualFileSize).toBe(recovered.checkpoint.durableOffset);
```

- [ ] **Step 2:** Run `npm run test:unit --workspace @peerdrop/web -- src/features/storage/storage.test.ts`; RED tại incorrect commit/recovery semantics. Tạo small byte fixtures nhiều block, journal/file mismatch có chủ đích.
- [ ] **Step 3:** Implement worker + typed client và IndexedDB schema `transfers`/`blocks` version 1. Lock `peerdrop-transfer:{transferId}` qua Web Locks; OPFS path dùng UUID không display name. Loop short write; write trả 0 khi chưa hết block phải fail, không lặp vô hạn; sau đó flush, một transaction journal commit; không update offset ở finally hoặc trước transaction complete. `recover` đọc/hash prefix từng block, truncate suffix và transaction hạ checkpoint; bounded cursor thay load tất cả block records. `getFile` đóng/flush sync handle trước khi lấy snapshot/export; không ghi song song trong lúc verify/export. Request persist và estimate nhưng luôn handle write failure.
- [ ] **Step 4:** Run unit + `npm run test:integration --workspace @peerdrop/web -- tests/integration/storage.integration.spec.ts`; dùng OPFS/IndexedDB/worker thật, reload cùng origin rồi verify prefix; crash tại các boundary, cố tình sửa/truncate file và thử tab thứ hai. Test hooks chỉ nằm trong harness test, không có endpoint debug để sửa file trong app bình thường; E2E user-facing reopen được làm ở Task 11.
- [ ] **Step 5:** Review crash windows và checkpoint `feat: persist verified blocks and recover safe checkpoints` nếu được phép.

## Task 9: Truyền file end-to-end với credit và bộ nhớ hữu hạn

**Files:** Create `src/web/src/features/transfer/{transfer-controller.ts,send.ts,receive.ts,transfer.test.ts}`; `src/web/tests/integration/transfer.integration.spec.ts`. Modify `protocol-types.ts`, `tests/harness/browser-host.ts`, `tests/harness/fixtures/files.ts`. UI E2E transfer được tạo ở Task 10 sau khi có TransferPanel.

**Interfaces:** Consumes TransferStage/TransferProgress/FileManifest từ Task 7, StoragePort từ Task 8 và TransferPermit từ Task 5. `TransferDependencies {channel:RTCDataChannel;epoch:string;storage:StoragePort;authorizeOffer:(transferId:string)=>Promise<TransferPermit>;onOffer:(manifest:FileManifest)=>void;onProgress:(snapshot:TransferProgress)=>void}`. `createTransferController(deps:TransferDependencies): TransferController`; controller có `offer(file:File): Promise<void>`, `onPermit(permit:TransferPermit): void`, `accept(transferId:string): Promise<void>`, `reject(transferId:string): void`, `pause(): void`, `cancel(keepPartial:boolean): Promise<void>`, `dispose(): void`. Nội bộ send/receive không cần public API ngoài controller.

- [ ] **Step 1:** Tests `slow_receiver_stops_sender_at_four_mib_outstanding`, `high_water_waits_for_low_water_without_busy_poll`, `send_does_not_advance_durable_progress`, `corrupt_block_never_acknowledged`, `zero_byte_file_verifies_without_data_frames`, `unauthorized_or_replayed_file_offer_is_rejected`, `permit_event_racing_file_offer_is_handled_with_bounded_wait`, `second_active_file_is_rejected`. Assert outstanding credit tính từ durable ACK, không từ telemetry; app queues có cap, AbortSignal/close hủy mọi wait.

```typescript
expect(metrics.maxOutstandingBytes).toBeLessThanOrEqual(4 * 1_048_576);
expect(metrics.maxEngineBufferBytes).toBeLessThan(32 * 1_048_576);
expect(receiverCheckpoint.durableOffset).toBe(0); // corrupt first block
```

- [ ] **Step 2:** Run `npm run test:unit --workspace @peerdrop/web -- src/features/transfer/transfer.test.ts`; RED ở behavior chưa có. Test channel harness điều khiển bufferedAmount, low event, ACK và storage delay, không sleep để đo tốc độ giả.
- [ ] **Step 3:** Implement controller: prepare manifest/hash → lấy server permit Task 4 → FILE_OFFER → user consent/storage preflight → sequential blocks/frames. FILE_OFFER phải có permitId và đúng transfer/sender/receiver; onPermit có thể đến khác thứ tự so với DataChannel, chỉ queue tối đa một offer chờ permit đến deadline 10 giây; không gửi DATA trước accept. Consume permit một lần cho một offer/epoch. HELLO negotiate version/frame limits; receiver kiểm tra epoch/offset/size/credit trước allocate; mỗi block tối đa 1 MiB. `commitBlock` xong mới ACK; EOF chạy full-file verify, chỉ khi hash khớp mới FILE_VERIFIED. Copy/transfer ArrayBuffer ownership có giới hạn; không giữ mọi block/chunk đã gửi. Foreground cancel gửi CANCEL rồi close channel ngay và giữ/xóa partial theo lựa chọn.
- [ ] **Step 4:** Run unit + `npm run test:integration --workspace @peerdrop/web -- tests/integration/transfer.integration.spec.ts`; controller + real RTCDataChannel + worker/OPFS/IndexedDB/hash truyền binary 0 B, 8 MiB, 64 MiB, independent Node SHA-256 trùng; thêm slow write, corrupt frame, stale epoch và receiver reject. Chưa cần TransferPanel ở task này. Instrument engine-owned live buffer bytes, assert peak <32 MiB và không tăng theo tổng file size; không lấy metric đó làm tổng RAM. Fixture lớn sinh theo stream/disk, không đọc toàn fixture trong test RAM.
- [ ] **Step 5:** Review flow/integrity/memory evidence và checkpoint `feat: transfer verified files with bounded backpressure` nếu được phép.

## Task 10: UI consent, progress realtime và trạng thái chính xác

**Files:** Create `src/web/src/features/transfer/{TransferPanel.tsx,transfer-state.ts,progress.ts,progress.test.ts}`; `src/web/tests/e2e/{transfer.spec.ts,progress.spec.ts}`. Modify `App.tsx`, `transfer-controller.ts`, `protocol-types.ts`.

**Interfaces:** `formatProgress(progress:TransferProgress,now:number): ProgressView`; `ProgressView {receivedPercent:number;durablePercent:number;speedText:string;etaText:string;stageLabel:string;stale:boolean}`. `ProgressPublisher.publish(snapshot:TransferProgress,force?:boolean): void`, `stop(): void`; packet TRANSFER_PROGRESS mang received/durable/stage/total, không authorize membership hoặc tăng credit. `TransferPanel` dùng controller cùng `onOffer`/`onProgress`, phân biệt control-plane status và file status.

- [ ] **Step 1:** Tests `queued_received_durable_verified_saved_are_distinct`, `zero_byte_progress_is_finite`, `publisher_limits_to_500_ms_but_flushes_stage_change`, `ui_coalesces_updates_to_200_ms`, `progress_packet_cannot_increase_credit_or_checkpoint`, `paused_progress_is_stale_and_eta_is_hidden`. Assert received=100% nhưng durable<100% chưa báo lưu đủ; verified chưa xuất không có Saved.

```typescript
const view = formatProgress({ ...snapshot, totalBytes: 100, bytesReceived: 100, durableOffset: 50 }, now);
expect(view.receivedPercent).toBe(100);
expect(view.durablePercent).toBe(50);
```

- [ ] **Step 2:** Run `npm run test:unit --workspace @peerdrop/web -- src/features/transfer/progress.test.ts`; RED với fake clock và byte snapshots, không screenshot test cho thuật toán phần trăm.
- [ ] **Step 3:** Implement consent tên/size + storage estimate, prepare/hash/recovery stages; hai thanh/counters received và safely-stored, speed/ETA là ước tính. Gửi progress qua DataChannel tối đa mỗi 500 ms, UI tối đa mỗi 200 ms; checkpoint credit vẫn theo ACK. Throttling dùng monotonic time, không tăng progress giả khi không có bytes; input/file name render text. Nút pause/cancel chỉ ảnh hưởng file được chọn, không xóa journal ngầm.
- [ ] **Step 4:** Run unit + `npm run test:e2e --workspace @peerdrop/web -- tests/e2e/transfer.spec.ts tests/e2e/progress.spec.ts`; điều khiển React UI từ create/join/approve đến chọn/accept file, assert receiver persisted bytes/hash và state Verified. User reject không có DATA, đổi chiều sau file hoàn tất, second concurrent offer bị chặn. Đối chiếu counters, delay storage để thấy received khác durable; không gọi Verified là Saved. Export E2E chỉ được nghiệm thu sau Task 12; không khẳng định timing SLA theo mỗi frame.
- [ ] **Step 5:** Review UI semantics và checkpoint `feat: show peer-to-peer transfer progress and consent` nếu được phép.

## Task 11: Resume qua reload/reopen và control-plane expiry

**Files:** Create `src/web/src/features/transfer/{resume.ts,resume.test.ts}`; `src/web/src/features/storage/HistoryPanel.tsx`; `src/web/tests/e2e/{resume.spec.ts,signaling-outage.spec.ts}`. Modify `transfer-controller.ts`, `peer-connection.ts`, `signalr-client.ts`, `transfer-state.ts`, `App.tsx`, `tests/harness/fixtures/backend-process.ts`, `tests/harness/lifecycle.spec.ts`.

**Interfaces:** `validateResumeSource(file:File,record:TransferRecord,signal:AbortSignal,onProgress:(bytes:number)=>void): Promise<void>` throws SOURCE_MISMATCH nếu size/full hash khác; không chỉ filename. `TransferController.resume(file:File,record:TransferRecord): Promise<void>` trên channel/epoch mới. `handleControlEvent(event:ControlEvent): void` dùng `ControlEvent = {type:'unavailable'|'session-expired'|'credential-invalidated'|'user-closed';sessionId:string}`; `unavailable/session-expired/credential-invalidated` không dispose live approved transfer, user-closed thì cancel/close. `HistoryPanel` list/recover/discard từ StoragePort, không lấy credential từ journal.

- [ ] **Step 1:** Tests `same_name_and_size_but_different_source_is_rejected`, `resumes_only_reverified_contiguous_prefix`, `new_epoch_discards_old_frames_and_acks`, `recovery_resets_uncommitted_progress`, `session_expired_does_not_close_approved_live_file`, `new_offer_and_restart_require_new_authorization`, `local_cancel_closes_channel_even_when_api_is_down`. Add E2E `reopen_browser_then_repair_and_resume`, `backend_restart_keeps_current_file_and_both_progress_views_running`, `restored_signaling_with_missing_session_does_not_interrupt_channel`.

```typescript
await expect(validateResumeSource(changedFile, record, signal, () => {}))
  .rejects.toMatchObject({ code: 'SOURCE_MISMATCH' });
expect(liveChannel.readyState).toBe('open'); // after control-session expiry
```

- [ ] **Step 2:** Run `npm run test:unit --workspace @peerdrop/web -- src/features/transfer/resume.test.ts`; RED theo các invariants trên. E2E fixture tách frontend/backend process, giữ same HTTPS origin và OPFS; server expiry/credential expiry test dùng injected test-only clock nội bộ hoặc cấu hình TTL trong test host, không thêm public time-travel API.
- [ ] **Step 3:** Implement nguồn full SHA-256 match → receiver recover prefix → consent/re-pair khi cần → authorize resume transport → RESUME_OFFER/ACCEPT → seek durableOffset. Channel mới có HELLO/epoch mới; resume frames/ACK cũ bị bỏ. ICE restart trên cùng association chỉ khi control plane cho phép, giữ bytes/ACK đang hợp lệ. Khi signaler mất session nhưng data khỏe, tiếp tục hết file; không giới hạn offline lease và không tự gửi file mới. Nếu DataChannel mất khi không còn quyền signaling thì pause, yêu cầu ghép đôi lại, không fallback. Đọc receiver prefix/final hash theo stream; UI hiển thị chi phí O(N).
- [ ] **Step 4:** Run unit + `npm run test:e2e --workspace @peerdrop/web -- tests/e2e/resume.spec.ts tests/e2e/signaling-outage.spec.ts`; restart backend thật giữa file, xác nhận durable bytes tiếp tục tăng, hash đích đúng, new offer bị chặn, cancel đóng ngay. Reload chỉ chứng minh reload; thêm persistent-profile close/relaunch giữ đúng user-data-dir cho reopen test. Xóa source/journal hoặc đổi origin phải trả lỗi rõ, không giả pass resume.
- [ ] **Step 5:** Review restart/reopen evidence và checkpoint `feat: resume durable transfers across browser and signaling restarts` nếu được phép.

## Task 12: Xuất file, retention và cleanup có xác nhận

**Files:** Create `src/web/src/features/storage/{export.ts,export.test.ts}`; `src/web/tests/integration/export.integration.spec.ts`; `src/web/tests/e2e/export.spec.ts`. Modify `TransferPanel.tsx`, `HistoryPanel.tsx`, `opfs-client.ts`, `opfs-worker.ts`, `transfer-state.ts`, `tests/harness/browser-host.ts`, `tests/e2e/transfer.spec.ts`, `docs/validation/browser-storage-feasibility.md`.

**Interfaces:** `ExportOutcome = {kind:'saved'} | {kind:'download-started'} | {kind:'cancelled'} | {kind:'failed';code:string}`; `exportVerifiedFile(record:TransferRecord,storage:StoragePort,signal:AbortSignal): Promise<ExportOutcome>`; `confirmSaved(transferId:string,removePartial:boolean): Promise<void>`. Chỉ record Verified mới xuất; stream từ OPFS sang picker writable nếu có; adapter mobile theo evidence Task 1. Không có implicit server storage hoặc Blob từ all chunks.

- [ ] **Step 1:** Tests `picker_close_success_can_mark_saved`, `download_started_remains_export_pending`, `cancel_or_quota_failure_keeps_verified_partial`, `partial_cleanup_requires_user_confirmation`, `active_or_unverified_file_cannot_export`, `display_name_never_controls_opfs_path`. Assert exported bytes/hash khớp và release handles/locks/object URLs đúng lifecycle; không revoke object URL sớm làm download fail.

```typescript
expect(outcome.kind).toBe('download-started');
expect((await storage.get(transferId))?.stage).toBe('export-pending');
expect(await storage.get(transferId)).not.toBeNull();
```

- [ ] **Step 2:** Run `npm run test:unit --workspace @peerdrop/web -- src/features/storage/export.test.ts`; RED trước outcome/state policy. Inject native picker/download adapter để unit test không giả thành physical iOS evidence.
- [ ] **Step 3:** Implement export theo capability đã chứng minh ở Task 1. Stream copy, await close, handle AbortError/cancel/disk-full; native download chỉ được DownloadStarted/ExportPending, cần user confirm saved trước cleanup. Lịch sử không auto-delete partial chưa hoàn tất; user có keep/resume/delete rõ ràng. Trong lúc export/verify, không có writer đang mở sync handle; hủy thao tác release lock/worker nhưng không mất checkpoint. Full-file verification fail không cho Saved.
- [ ] **Step 4:** Run unit, `npm run test:integration --workspace @peerdrop/web -- tests/integration/export.integration.spec.ts`, rồi `npm run test:e2e --workspace @peerdrop/web -- tests/e2e/export.spec.ts tests/e2e/transfer.spec.ts`; stream/close/outcome/journal thật, so file download xuất bằng Node SHA-256 độc lập, cancel/failed stream giữ journal. Chạy lại iPhone thật đường nhận P2P → reopen/resume → verify → Files, cập nhật evidence về peak disk/RAM và mức file pass/fail. Desktop automation không thay phần này.
- [ ] **Step 5:** Review retention/export evidence và checkpoint `feat: export verified files without losing resumable data` nếu được phép.

## Task 13: Diagnostics, runbook và nghiệm thu toàn bộ MVP

**Files:** Create `src/web/src/features/connection/{diagnostics.ts,DiagnosticsPanel.tsx}`; `src/web/src/features/connection/diagnostics.test.ts`; `src/web/tests/e2e/{mvp-workflows.spec.ts,session-isolation.spec.ts}`; `docs/development/local-runbook.md`; `docs/validation/mvp-acceptance.md`; `README.md`. Modify `App.tsx`, `scripts/Start-Local.ps1`, `scripts/Test-Local.ps1`, harness artifacts, server feature logs và `.gitignore` cho test reports (không ignore các evidence Markdown).

**Interfaces:** `ConnectionDiagnostics {localCandidateType:string|null;remoteCandidateType:string|null;protocol:string|null;rttSeconds:number|null;connectionState:string;iceState:string}`; `readConnectionDiagnostics(pc:RTCPeerConnection): Promise<ConnectionDiagnostics>`; `redactDiagnostics(value:unknown): Record<string,unknown>` chỉ output scalar allowlist từ ConnectionDiagnostics + `stage`, `bytesQueued`, `bytesReceived`, `durableOffset`, `totalBytes`, `engineBufferBytes`, `outstandingBytes`, `storageWriteMs`. UI panel xuất diagnostics khi user chủ động; không tự post lên backend. Runbook chỉ local, same-origin HTTPS, configurable STUN, no TURN.

- [ ] **Step 1:** Add `missing_stats_fields_are_displayed_as_unknown`, `relay_candidate_is_flagged_as_scope_violation`, `diagnostic_export_excludes_credentials_codes_sdp_ice_and_filenames`; E2E đóng/dispose không leak timer/worker/lock hoặc còn chặn writer khi mở lại. `mvp-workflows.spec.ts` có UI workflows create→pair→approve→connect→consent→transfer→verify→export/hash; thêm interruption/reopen/re-pair/resume→export/hash và backend-outage→finish/export. `session-isolation.spec.ts` dùng hai cặp/four contexts, assert không lẫn peer/signaling/file. Acceptance file có mỗi hàng ở matrix mục 1.1 và spec 14.3, PASS/FAIL/NOT RUN cùng evidence reference, chưa đánh dấu pass trước khi chạy.

```typescript
expect(redactDiagnostics({ rttSeconds: 0.1, code: 'K7M4P', cookie: 'secret' }))
  .toEqual({ rttSeconds: 0.1 });
```

- [ ] **Step 2:** Run `npm run test:unit --workspace @peerdrop/web -- src/features/connection/diagnostics.test.ts`; RED cho field filtering/missing stats behavior. Không log raw browser objects rồi redact bằng regex.
- [ ] **Step 3:** Implement panel/timings, bounded local counters, structured server logs không secrets/file metadata. Viết runbook trust certificate trên PC/Android/iOS; stable origin/QR; start/stop services; verify STUN-only candidate pair; cách tái hiện direct failure và signaling outage. Cross-network có hai lựa chọn tunnel HTTPS/WebSocket hoặc public inbound sau khi người dùng chọn điều kiện môi trường; không tự cấu hình router, đăng ký tunnel hoặc deploy cloud. VPN phải ghi là overlay test.
- [ ] **Step 4:** Chạy final gates bên dưới một lần trên final tree; chỉ rerun khi thay đổi/failure cần. Chạy manual physical matrix và ghi cả giới hạn. Khi thiếu iOS/cross-network evidence, báo rõ phần chưa kiểm chứng và không gọi MVP đa nền tảng hoàn chỉnh; vẫn có thể bàn giao code/test report như phần việc đã thực hiện nếu người dùng chấp nhận phạm vi đó.
- [ ] **Step 5:** Review whole branch theo cách thực hiện được chọn, checkpoint `docs: add local runbook and measured MVP acceptance` nếu được phép; không push/deploy tự động.

## 2. Final verification commands và bằng chứng

Chạy từ repo root sau Task 13, **không chạy trong bước lập plan**:

```powershell
dotnet restore PeerDrop.slnx --locked-mode
dotnet build PeerDrop.slnx --no-restore
dotnet test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj --no-build
npm ci
npm run typecheck --workspace @peerdrop/web
npm run test:unit --workspace @peerdrop/web
npm run build --workspace @peerdrop/web
npm run test:harness --workspace @peerdrop/web
npm run test:integration --workspace @peerdrop/web
npm run test:e2e --workspace @peerdrop/web
git diff --check
```

Enable NuGet lockfiles trong Task 2, commit package-lock/ packages.lock theo cùng dependency change khi commit được cho phép. Playwright browser binaries và HTTPS trust phải chuẩn bị ở execution; nếu cần download browser tools thì đó là setup của tests, không được chạy ở planning này. Expected: mọi lệnh exit 0, tests pass không có accepted skip bị che; ghi số tests/thời điểm/commit/tree.

`Test-Local.ps1 -Layer All` chạy gates trên, server suite unfiltered một lần để không bỏ sót test; từng layer riêng dùng server trait filter tương ứng, Integration kết hợp `Layer=Integration` và browser integration, Harness kết hợp `Layer=Harness` và browser harness. Mỗi task thêm test tại lớp sở hữu; cuối MVP không chỉ chạy unit. Runner dừng khi suite fail, giữ report và trả exit khác 0; không tự tạo PASS/skip khi thiếu certificate, browser, build hoặc process startup.

Report `docs/validation/mvp-acceptance.md` phải có các dòng riêng: Server unit, Server integration, Server harness, Browser unit, Browser integration, Browser harness, Application E2E, Physical mobile, Cross-network. Mỗi dòng ghi command/environment/test count/failed/skipped, timestamp/tree và artifact path; các lớp chưa chạy ghi NOT RUN. Dữ liệu test không phải dữ liệu cá nhân của người dùng. Không gọi tất cả là unit chỉ vì cùng dùng xUnit hoặc Playwright.

Manual evidence bắt buộc: PC↔PC, PC↔Android, PC↔iOS, Android↔iOS với cả hai chiều; zero-byte/binary/Unicode filename; tăng file sizes có số đo; browser reopen/resume; backend restart trong khi data còn tốt; iOS export đúng file; direct failure không có relay/fallback. Cross-network ghi PASS chỉ khi hai mạng thật, signaling truy cập được và selected candidate pair là direct; nếu chưa có hạ tầng thì NOT RUN.

Không coi `git diff --check`, typecheck, mocked protocol test, desktop WebKit hoặc hai localhost contexts là bằng chứng physical iOS/cross-network. Mốc MVP bao gồm resume và export, không kết thúc ở demo file nhỏ.

## 3. Spec coverage và self-review

| Spec | Task / evidence |
| --- | --- |
| 1–6 scope/architecture/stack | Tasks 1–2; file map, dependency resolution |
| 7 anonymous auth, permission và pairing | Tasks 2–5, Review Focus 1 |
| 8 lifecycle, stale principal, expiry-vs-close | Tasks 3–4 và 11, Review Focus 4 |
| 9 STUN-only/ICE/retry | Task 6; Task 13 physical/cross-network evidence |
| 10 bounded framing/hash/backpressure | Tasks 7 và 9, Review Focus 2 |
| 11 journal/crash/reopen/source match | Tasks 8 và 11, Review Focus 3 |
| 12 realtime progress / iOS export | Tasks 1, 10 và 12, Review Focus 5 |
| 13 sequence behaviors | Tasks 3–6, 9, 11–12 |
| 14 local HTTPS, test scope, integration/E2E/harness | Tasks 1–2, 5–6, 8–13; test strategy mục 1.1 và layered gates mục 2 |
| 15 failure scenarios/observability | Task-specific failure tests + Task 13 |
| 16 bounded resources/compatibility | Tasks 3–4, 7–9 và 13; no scale infrastructure |
| 17 roadmap/feasibility gates | Gate A/B và task order; no claim complete before evidence |
| 18 builder choices/approval | Explicit interfaces, version pins, review/execution choice trước implementation |

Self-review khi viết plan: đối chiếu coverage, signatures/type names, mỗi step có kết quả kiểm chứng, năm Review Focus có test owner, không có production source được tạo. Lựa chọn execution chưa được người dùng chỉ định; cần review plan và chọn Native hoặc Subagent-driven trước khi thực hiện.
