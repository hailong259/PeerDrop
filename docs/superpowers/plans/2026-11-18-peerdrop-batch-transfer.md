# PeerDrop QR, Batch Transfer and Compose Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Triển khai UI đã duyệt, ghép đôi từ QR, gửi nhiều file tuần tự đến thư mục đã chọn và chạy ứng dụng bằng Compose qua HTTP hoặc HTTPS.

**Architecture:** ASP.NET Core cấp URL mời và permit từ một backend SignalR. React điều phối consent và thứ tự file trên một DataChannel đáng tin cậy, dùng file engine và kho OPFS/IndexedDB hiện tại. Compose đóng gói bản build thường và backend trong cùng runtime, hỗ trợ TLS trực tiếp hoặc qua proxy.

**Tech Stack:** ASP.NET Core/SignalR .NET 10, React, TypeScript, Vite, WebRTC, OPFS/IndexedDB, qrcode, jsQR, xUnit, Vitest, Playwright, Docker Compose.

**Spec:** [2026-11-18 PeerDrop batch transfer design](../specs/2026-11-18-peerdrop-batch-transfer-design.md), đã duyệt.

## Global Constraints

- Backend dùng một public origin cấu hình bằng `PeerDrop:PublicOrigin`. Cả Development và Production nhận HTTP hoặc HTTPS. Cert tùy cách deploy. Không tự redirect scheme. URL QR do backend sinh từ origin này.
- Giữ đúng hai thiết bị, mã Crockford 5 ký tự, chủ phiên duyệt thiết bị, SignalR, STUN-only và chính sách foreground của MVP. QR hợp lệ chỉ tự gửi yêu cầu ghép đôi. Peer chưa được duyệt không nhận SDP/ICE hoặc permit.
- Một lượt đang chờ hoặc đã duyệt, tối đa 32 file/lượt, chờ consent tối đa 120 giây. Một file đang hoạt động. Chọn thư mục có quyền ghi một lần trước file đầu tiên. Chỉ bắt đầu file kế khi file hiện tại đã xác minh và lưu xong.
- Giữ block 1 MiB, binary frame tối đa 16 KiB gồm header 64 B, control message tối đa 8192 byte và không vượt khả năng DataChannel đã thương lượng. Giữ credit 4 MiB, ngưỡng backpressure, journal bền vững và mục tiêu dưới 32 MiB buffer do engine sở hữu.
- Lượt duyệt không cấp quyền file. Mỗi file mới cần permit và control session hợp lệ. File đã chấp nhận và DataChannel còn tốt có thể hoàn tất cả lưu khi mất signaling. Không gửi nội dung, tên, hash hoặc progress qua backend.
- Giữ bản đã lưu, checkpoint và bản OPFS theo chính sách MVP. Khi picker không hỗ trợ, chưa được cấp quyền hoặc storage không sẵn sàng, không bắt đầu nhận. Resume đọc được journal cũ và vẫn kiểm tra toàn bộ hash nguồn.
- Giữ lockfiles và phiên bản SDK 10.0.115, runtime 10.0.15, Node container 26.13.1, Playwright 1.65.0. Dùng `jsqr@1.4.0` đã có trong lockfile, chuyển sang runtime dependency và nạp khi cần quét.
- Tất cả gate bắt buộc chạy bằng automation. Playwright không retry, không bỏ qua lỗi TLS. Tách kết quả desktop, mobile mô phỏng và compatibility. Không có bước dùng thiết bị thật, Internet NAT thật hoặc bấm hộp thoại OS thủ công.
- Thực hiện trên worktree cô lập khi kế hoạch được duyệt. Giữ checkpoint nhỏ theo task. Chỉ commit khi được người dùng cho phép, không mặc định push hoặc merge.

## Review Focus

1. Public origin HTTPS đứng sau TLS proxy vẫn phát cookie Secure và URL đúng, còn proxy ngoài danh sách không thể cấp scheme/host qua header giả định. Task 1.
2. Scan lặp, khởi tạo UI lại và mời ngoài origin không tạo yêu cầu trùng hoặc điều hướng ngoài PeerDrop. Task 2.
3. Hộp chọn thư mục trả về sau khi lời mời hết hạn, bị hủy hoặc đổi epoch phải bỏ handle và không gửi accept. Task 6.
4. File đã Verified nhưng stream đích chưa close hoặc báo lỗi phải giữ file kế ở hàng đợi. Tin Saved cũ hoặc trùng không được tiến hàng đợi. Task 7.
5. Signaling mất khi còn file chờ và trở lại trên phiên khác. File đang chạy có thể xong; danh sách chờ không tự chạy trên phiên mới. Task 7.

## File map

| Chủ sở hữu | Files và trách nhiệm |
| --- | --- |
| Runtime origin | `src/server/Security/PublicOrigin.cs`, `Program.cs`, `OriginAndCsrf.cs`, Actor auth/endpoints, `scripts/Start-Local.ps1`, `src/web/vite.config.ts`. Chọn scheme, cookie, listener và proxy. |
| Pairing | Session endpoints/models và frontend pairing types/panel, `invitation-link.ts`, `qr-scanner.ts`. URL mời, scan, gửi yêu cầu, UI ghép đôi. |
| Storage | `src/web/src/features/storage/directory-destination.ts`, export, storage types/engine và HistoryPanel. Picker, handle đích, file name và journal. |
| Batch | `src/web/src/features/transfer/batch-protocol.ts`, `batch-permits.ts`, `batch-controller.ts`, `batch-types.ts`, `BatchTransferPanel.tsx`, file engine và App. Phân quyền, protocol, consent, thứ tự và UI. |
| Packaging và test | `Dockerfile`, `.dockerignore`, `compose.yaml`, `compose.https.yaml`, `scripts/Test-Compose.ps1`. App image, smoke suites và dấu vân tay nguồn. |

Lệnh dưới đây chạy từ repo root trên PowerShell, trừ khi có ghi chú. `dotnet test` dùng `& .\.dotnet\dotnet.exe test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj` với filter ở task. `Test-Local.ps1` chạy mỗi lượt trên report/port range riêng hoặc nối tiếp trong cùng worktree.

---

### Task 1: Chọn public origin và hỗ trợ HTTP/HTTPS

**Files** — Tạo `src/server/Security/PublicOrigin.cs`, `tests/PeerDrop.Server.Tests/PublicOriginIntegrationTests.cs`. Sửa `src/server/Program.cs`, `src/server/Security/OriginAndCsrf.cs`, `src/server/Features/Actors/ActorAuthentication.cs`, `ActorEndpoints.cs` cùng thư mục, `tests/PeerDrop.Server.Tests/ServerFixture.cs`, `SignalRTestClient.cs`, `scripts/Start-Local.ps1`, `src/web/vite.config.ts`.

**Interfaces** — `PublicOrigin.Parse(string?) → PublicOrigin`. Instance cung cấp `Uri Address`, `bool IsHttps`, `string ActorCookieName`, `string CsrfCookieName`, `string InvitationUrl(string code)`. HTTPS giữ `__Host-peerdrop` và `__Host-peerdrop-xsrf`. HTTP dùng `peerdrop-http` và `peerdrop-http-xsrf`. Env proxy tin cậy dùng `PeerDrop__TrustedProxies__0` trở đi, giới hạn một hop.

- [x] Thêm test `production_origin_controls_cookies_and_websocket` cho HTTP/HTTPS. Bootstrap và renew đọc lại cookie đã phát, cookie theo host với `Path=/`, HttpOnly và SameSite Strict. Kiểm tra Secure và tên theo bảng trên. Cookie profile khác không được dùng để xác thực. Đúng CSRF và Origin thì bắt tay SignalR, sai thì từ chối.
- [x] Thêm `https_proxy_preserves_public_scheme_only_for_trusted_address` và `origin_rejects_non_web_scheme_path_query_fragment_or_userinfo`. Test dùng địa chỉ proxy và `X-Forwarded-Proto: https` rõ ràng.
- [x] Chạy `dotnet test --filter FullyQualifiedName~PublicOriginIntegrationTests`. RED ở HTTP startup, cookie và proxy. Thêm origin DI duy nhất, kiểm tra khi khởi động và kiểm tra origin hiệu lực sau forwarded headers; giữ Host, CSRF và auth. So sánh scheme/authority đã chuẩn hóa. Không bật chuyển hướng.
- [x] Đặt launcher mặc định `-PublicOrigin 'http://localhost:5173'`. Khi URL là HTTP, Vite chạy HTTP và không đọc biến cert. Chỉ yêu cầu `-CertPem/-KeyPem` khi chọn HTTPS. Giữ proxy WS và cổng phía người dùng. Bind loopback nếu dùng địa chỉ loopback, địa chỉ bind cấu hình riêng nếu dùng LAN.
- [x] Chạy lại test trên và `pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Unit`. PASS, cookie HTTPS cũ vẫn hoạt động. Smoke hai chế độ launcher bằng HTTP readiness và browser ở Task 9.

### Task 2: URL mời, QR và UI ghép đôi

**Files** — Sửa `src/server/Features/Sessions/SessionEndpoints.cs`, `SessionModels.cs` cùng thư mục, `src/web/src/features/pairing/session-types.ts`, `PairingPanel.tsx`, `src/web/src/app.css`, `src/web/package.json`, `package-lock.json`. Tạo `src/web/src/features/pairing/invitation-link.ts`, `qr-scanner.ts`, `invitation-link.test.ts` cùng thư mục. Test `tests/PeerDrop.Server.Tests/PairingEndpointTests.cs`, `src/web/tests/e2e/pairing.spec.ts`, `src/web/tests/harness/fixtures/peer-pair.ts` và `src/web/tests/compatibility/browser-capabilities.spec.ts`.

**Interfaces** — Endpoint trả `InvitationReply(string Code, DateTimeOffset ExpiresAt, string Url)` khi create/refresh, phía TS `Invitation {code:string; expiresAt:string; url:string}`. `parseInvitationUrl(value:string, expectedOrigin:string): string | null`. `scanInvitation(video:HTMLVideoElement, expectedOrigin:string, signal:AbortSignal): Promise<string>` trả mã hợp lệ. Lời mời ban đầu dùng một controller thuộc lifecycle của app và được xử lý qua một đường gửi yêu cầu chung.

- [x] Thêm test `invitation_url_tracks_configured_origin_and_new_code` cho HTTP cổng 8080 và HTTPS cổng 8443. Test URL từ response và QR giải mã ra cùng URL; mã đổi khác mã cũ. Thêm test parser từ chối sai scheme/host/port/path, fragment, credentials, query trùng hoặc mã sai độ dài.
- [x] Thêm E2E `invitation_link_auto_requests_once_and_waits_for_owner` và `camera_qr_auto_requests_without_navigation`. Các tín hiệu lặp từ QR, remount và reconnect sinh đúng một POST. Chưa duyệt thì blocked. Thêm case không camera và hủy khi yêu cầu stream chưa trả về.
- [x] Chạy `dotnet test --filter FullyQualifiedName~PairingEndpointTests`, `npm.cmd run test:unit --workspace @peerdrop/web -- invitation-link.test.ts`, và `Test-Local.ps1 -Layer E2E -TestFiles pairing.spec.ts`. RED vì response chưa có URL và guest còn nhập mã.
- [x] Tạo URL ở endpoint qua `PublicOrigin.InvitationUrl` để registry giữ code và TTL. Frontend tạo QR từ `invitation.url`. Capture URL một lần trước khi dọn query, đợi actor và signaling sẵn sàng, dùng guard cho in-flight/đã gửi. Thử lại chủ động nếu lỗi mạng xảy ra trước khi app có kết quả; server giữ chống trùng yêu cầu của cùng actor.
- [x] Nạp jsQR từ workspace runtime lockfile. Quét frame camera sau giới hạn kích thước và tần suất, ưu tiên camera sau nếu có. Hủy và dispose dừng mọi track kể cả stream resolve muộn. QR ngoài origin báo lỗi. Dùng UI đã duyệt với QR có thể phóng to và nút **Bật camera quét QR**. Tách API scanner nhận frame nguồn thử nghiệm ở test build để thử decoder thật bằng QR do app sinh.
- [x] Chạy lại gate RED ở trên và `Test-Local.ps1 -Layer Compatibility -TestFiles browser-capabilities.spec.ts`. PASS. Test helpers dùng URL mời, không giữ một nhánh nhập mã ẩn để chạy test.

### Task 3: Chọn thư mục và xuất file đã xác minh

**Files** — Tạo `src/web/src/features/storage/directory-destination.ts`, `directory-destination.test.ts` cùng thư mục, `src/web/tests/harness/app-directory-picker-boundary.ts`. Sửa `src/web/src/features/storage/export.ts`, `storage-types.ts`, `storage-engine.ts`, `storage-worker-runtime.ts`, `opfs-client.ts`, `HistoryPanel.tsx` và `src/web/tests/integration/export.integration.spec.ts`.

**Interfaces** — `chooseReceiveDirectory(): Promise<FileSystemDirectoryHandle | null>` trả null khi người dùng hủy. `directoryDestination(directory:FileSystemDirectoryHandle): NativeExportPort`. Destination chooser chuyển về handle file mới đã được cấp tên không trùng. `StoragePort.markSaved(transferId:string, savedFileName:string): Promise<TransferRecord>` ghi stage và tên thật vào journal cùng một lần put. `TransferRecord.savedFileName?: string` tương thích record cũ.

- [x] Thêm các test `directory_write_permission_required`, `collision_suffix_preserves_extension_and_existing_bytes`, `failed_close_preserves_verified_record`, `old_record_without_saved_name_remains_exportable`. Bao gồm Unicode, tên đường dẫn bị cắt sạch, file rỗng, thư mục trùng tên và tên cuối đã lưu.
- [x] Chạy `npm.cmd run test:unit --workspace @peerdrop/web -- directory-destination.test.ts export.test.ts` và `Test-Local.ps1 -Layer Integration -TestFiles export.integration.spec.ts`. RED vì chưa có đường ghi directory handle và tên thực ở journal.
- [x] Mở picker đồng bộ từ thao tác người dùng với mode readwrite, kiểm tra quyền hiệu lực, cấp hậu tố theo thứ tự `file (1).ext`, `file (2).ext`. Với thư mục đã chọn, xác minh nguồn trước khi tạo handle file mới. Đường picker legacy vẫn mở từ user activation. Ghi theo lát 1 MiB, chờ close rồi markSaved. Nếu close thành công nhưng ghi journal lỗi, retry journal trong tab này với cùng tên thay vì tạo bản thứ hai. Lịch sử ưu tiên tên thật nếu có.
- [x] Chạy lại hai gate. PASS. Sandbox test dùng directory/file handle thật. Chỉ hộp thoại OS được thay ở test build. So sánh bytes và hash artifact độc lập, xác nhận lỗi không xóa bản verified.

### Task 4: Permit riêng cho lời mời lượt

**Files** — Sửa `src/server/Features/Signaling/SignalingContracts.cs`, `PeerHub.cs`, `SignalRConnections.cs`, `src/web/src/features/pairing/session-types.ts`, `signalr-client.ts`, `tests/PeerDrop.Server.Tests/HubSecurityTests.cs`, `SignalRTestClient.cs`, `SignalingBackpressureTests.cs`. Tạo `src/web/src/features/transfer/batch-permits.ts` và `batch-permits.test.ts` cùng thư mục.

**Interfaces** — `BatchOfferPermit(Guid PermitId, Guid SessionId, Guid SenderId, Guid ReceiverId, Guid BatchId, DateTimeOffset ExpiresAt)`. Hub `Task<BatchOfferPermit> AuthorizeBatchOffer(Guid sessionId, Guid batchId)`, client method tương ứng và event `BatchOfferAuthorized`. `BatchPermitCache.put(permit)` và `consume(permitId,batchId): boolean` dùng identity truyền vào lúc tạo, hạn 10 giây, tối đa hai permit chờ và bộ nhớ replay 64 mục chỉ trong cửa sổ TTL.

- [x] Thêm `batch_permit_requires_live_paired_peers_and_opaque_id`, `batch_permit_reaches_only_the_approved_recipient` và unit cache kiểm tra sai actor, phiên, ID, TTL, replay và burst. Kiểm tra permit file không được dùng làm permit batch.
- [x] Chạy `dotnet test --filter 'FullyQualifiedName~HubSecurityTests|FullyQualifiedName~SignalingBackpressureTests'` và `npm.cmd run test:unit --workspace @peerdrop/web -- batch-permits.test.ts`. RED vì hub method và cache chưa có.
- [x] Thêm hub method dùng cùng guard, quota và deadline notify như quyền file. Gửi permit đến đúng recipient trước khi trả permit cho sender. Cache tách theo purpose, hết hạn theo clock, dọn khi thay epoch và chặn trùng.
- [x] Chạy lại hai gate. PASS. Xác minh DTO SignalR không có tên hoặc dữ liệu file.

### Task 5: Hợp đồng DataChannel và tương thích phiên bản

**Files** — Tạo `src/web/src/features/transfer/batch-types.ts`, `batch-protocol.ts`, `batch-protocol.test.ts` cùng thư mục. Sửa `src/web/src/features/transfer/protocol-types.ts`, `transfer-controller.ts`, `protocol.test.ts`, `src/web/tests/unit/transfer-fixture.ts`.

**Interfaces** — `BatchEntry {transferId:string; name:string; size:number}`. `BatchMessage` có `epoch`, `batchId`. `BATCH_OFFER` mang `permitId`, `entries: BatchEntry[]`. `BATCH_ACCEPT`, `BATCH_CANCEL`, `BATCH_DONE` dùng identity chung. `BATCH_REJECT` thêm `code`. `BATCH_FILE_SAVED` thêm `transferId`, `index`. `BATCH_STOP` thêm `index` và `code`. `BATCH_CONTINUE` thêm `index` để nối lại lượt đã được duyệt. `parseBatchMessage(raw:string, negotiatedMax:number): BatchMessage`, `serializeBatchMessage(message, negotiatedMax): string`. File offer đối chiếu bằng transfer ID đã đăng ký ở index hiện tại.

- [x] Thêm test chặn danh sách 0/33 file, ID trùng, tên vượt 1024 UTF-8 byte, size vượt giới hạn manifest hoặc tổng vượt safe integer, field thừa, stale epoch và JSON vượt min(8192, negotiatedMax). Thêm test peer v1 hoặc peer im lặng không nhận app message v2.
- [x] Chạy `npm.cmd run test:unit --workspace @peerdrop/web -- batch-protocol.test.ts protocol.test.ts transfer.test.ts`. RED vì chưa có message v2 và handshake guard.
- [x] Dùng cùng label `peerdrop.v1` để các build nhận ra kênh, thương lượng `HELLO/ACCEPT_PROTOCOL` với `protocolVersion:2`. Parse được schema HELLO v1 để báo cần tải lại. Khi gặp v1 hoặc không có handshake hợp lệ trong 5 giây, khóa file/batch và báo `PROTOCOL_UNSUPPORTED`. Chỉ mở cổng gửi sau ACK v2 hợp lệ, nhận lặp idempotent. Giữ manifest v1, header nhị phân, credit, buffer và checkpoint. Dùng một đường phân luồng control trên DataChannel, không xử lý một message ở hai listener.
- [x] Chạy lại unit gate và `Test-Local.ps1 -Layer Integration -TestFiles transfer.integration.spec.ts`. PASS. Hỗn hợp phiên bản kết thúc an toàn, browser native v2 vẫn truyền theo giới hạn MVP.

### Task 6: Điều phối consent, picker và tranh chấp lượt

**Files** — Tạo `src/web/src/features/transfer/batch-controller.ts`, `batch-controller.test.ts` cùng thư mục. Sửa `src/web/src/features/transfer/batch-types.ts` cho trạng thái controller.

**Interfaces** — `createBatchController(deps:BatchDependencies): BatchController`. `offer(files:readonly File[]): Promise<void>`, `accept(): Promise<void>`, `reject(): void`, `cancel(keepPartial:boolean): Promise<void>`, `onControl(message:BatchMessage): void`, `dispose(): void`. Dependencies gồm `identity` với epoch/session/role, `authorizeBatchOffer`, cổng gửi batch, `canAuthorize`, picker, `onState(snapshot:BatchSnapshot)`, clock và phương thức hẹn giờ. `BatchSnapshot` gồm direction, `batchId`, entries, `currentIndex`, trạng thái lượt và mỗi file, cùng reason code khi có lỗi. Controller giữ handle cục bộ.

- [x] Thêm test `content_credit_is_zero_until_directory_accept`, `late_picker_after_cancel_timeout_or_epoch_change_is_ignored`, `both_sides_offer_owner_wins`, `picker_cancel_leaves_offer_pending`, `unsupported_picker_never_accepts`. Thử offer chéo với permit của guest về muộn. Dùng fake clock cho mốc 120 giây và kiểm tra từ chối rồi tạo lượt mới.
- [x] Chạy `npm.cmd run test:unit --workspace @peerdrop/web -- batch-controller.test.ts`. RED vì chưa có state và kiểm tra callback picker muộn.
- [x] Freeze danh sách gồm ID file từng mục từ khi offer. Gửi metadata sau permit hợp lệ. Nếu offer đến trước event permit, giữ tối đa một offer trong 3 giây, khi hết hạn hoặc mất authority thì dọn. Receiver chờ picker có quyền ghi rồi mới gửi accept. Ràng buộc kết quả picker với batch ID, epoch, trạng thái và thời hạn, kiểm tra live authority trước accept. Hai offer đồng thời chọn owner, khi đã duyệt thì busy cho mọi lời mời khác. Giữ bộ nhớ giới hạn và dọn timer khi kết thúc.
- [x] Chạy lại unit gate. PASS. Cancel/timeout/old message có thể lập lượt mới trên cùng kênh.

### Task 7: Gửi, lưu tuần tự và resume

**Files** — Sửa `src/web/src/features/transfer/manifest.ts`, `transfer-controller.ts`, `batch-controller.ts`, `batch-controller.test.ts`. Tạo `src/web/tests/integration/batch-transfer.integration.spec.ts` và `src/web/tests/harness/batch-transfer-host.ts`.

**Interfaces** — `TransferController.offer(file:File, transferId?:string): Promise<void>` dùng ID mục đã đăng ký; `prepareManifest(..., transferId?:string)`. Guard của file controller kiểm tra manifest hiện tại với consent của batch hoặc resume trước khi storage create/credit. `BatchController.onFileProgress(progress:TransferProgress): void`, `handleAuthorityChange(): void`, `resumeQueue(): Promise<void>`, `retrySave(): Promise<void>`. `BATCH_FILE_SAVED` chỉ phát khi journal Saved đã ghi thành công.

- [x] Thêm test `second_file_stays_queued_until_matching_saved_message`, `control_loss_finishes_current_save_and_revalidates_before_next`, `resumed_record_requires_directory_before_receiving`. Dùng ít nhất ba file, gồm zero-byte, Unicode và file nhiều block. Held writable close, stale/duplicate Saved và đổi epoch không tiến queue. Lỗi export giữ verified và thử lại lưu mà không truyền lại.
- [x] Chạy `npm.cmd run test:unit --workspace @peerdrop/web -- batch-controller.test.ts transfer.test.ts resume.test.ts` và `Test-Local.ps1 -Layer Integration -TestFiles batch-transfer.integration.spec.ts`. RED vì chưa ràng buộc queue với kết quả lưu.
- [x] Kết nối batch controller với file engine trong browser integration fixture. Cấp permit đúng file khi bắt đầu, chỉ tự accept offer khớp ID, tên và kích thước đã duyệt ở index hiện tại. Tách engine progress đã nhận/đã bền vững/đã xác minh với tiến độ lưu của batch. Export từ bản verified vào handle đích và gửi Saved đúng chiều. Khi lỗi, dừng lượt và giữ kết quả từng mục. Receiver có thể chọn lại thư mục để retry export. Sender dùng `BATCH_CONTINUE` để tiếp tục queue đã duyệt với quyền còn hợp lệ và đúng index. File dừng giữa lúc truyền phải resume hoặc thử lại trước khi chuyển mục, file đã verify chỉ cần retry lưu. Kiểm tra race giữa user cancel và đang flush/close. Không tự xóa file đích đã lưu.
- [x] Giữ resume từng file sau re-pair hoặc reload. Receiver chọn đích trước khi yêu cầu resume và xác minh prefix. Sender chọn lại nguồn và kiểm tra toàn bộ hash như MVP. Lưu sau verify. Chuyển sang lượt mới khi còn các file chưa bắt đầu trên phiên cũ. Khi signaling mất, khóa lượt chờ và file kế, giữ current đã accept. Khi khôi phục chỉ mở Resume queue cho cùng session/epoch còn quyền.
- [x] Chạy lại hai gate. PASS. Artifact của mọi file đã lưu có SHA-256 trùng nguồn. Luồng native integration chứng minh thư mục và xử lý mất signaling trước khi nối UI.

### Task 8: Giao diện gửi nhận nhiều file và luồng người dùng

**Files** — Tạo `src/web/src/features/transfer/BatchTransferPanel.tsx`, `src/web/tests/e2e/batch-workflows.spec.ts`. Sửa `src/web/src/App.tsx`, `app.css`, `src/web/src/features/transfer/TransferPanel.tsx`, `src/web/src/features/storage/HistoryPanel.tsx`, `src/web/tests/harness/fixtures/ui-transfer.ts` và E2E hiện có `transfer.spec.ts`, `progress.spec.ts`, `resume.spec.ts`, `export.spec.ts`, `mvp-workflows.spec.ts`, `session-isolation.spec.ts`, `signaling-outage.spec.ts` trong `src/web/tests/e2e/`.

**Interfaces** — `BatchTransferPanel({controller,snapshot,readiness}): React.JSX.Element` lấy capability và trạng thái transport do App tổng hợp. Giữ transfer panel cho chọn lại nguồn khi resume, progress/diagnostics, các thao tác pause/continue và hủy file hiện tại. UI batch có danh sách chọn file, xóa mục, **Gửi N file**, **Chấp nhận và chọn thư mục**, **Từ chối** và thông báo riêng cho từng file.

- [x] Thêm E2E `desktop_and_mobile_receive_a_batch_after_one_directory_choice`, `rejected_batch_leaves_no_bytes_or_file`, `revoked_write_access_can_retry_without_resending_verified_file`. Đo bằng số lần picker, native artifact hash, thứ tự trạng thái và việc một lượt mới chạy được sau từ chối.
- [x] Chạy `Test-Local.ps1 -Layer E2E -TestFiles batch-workflows.spec.ts`. RED vì UI chưa có chọn nhiều file và actions của lượt.
- [x] Nối một batch controller mỗi epoch trong App. Mọi luồng file mới trên UI, kể cả một file, đi qua controller. HistoryPanel yêu cầu chọn thư mục trước khi resume; vẫn giữ export bản cũ. Ghép component theo bản mẫu đã duyệt. `input multiple` và vùng kéo thả desktop cùng đường xử lý, giữ thứ tự. Hai phía thấy trạng thái và tiến độ, có khả năng thao tác bằng bàn phím. Tên file dài không tạo overflow ở kích thước 390 px. Người dùng thấy ngay bên kia chưa chọn thư mục hoặc trình duyệt thiếu quyền.
- [x] Chuyển các E2E của MVP sang cùng đường gửi một mục và chọn thư mục thật ở sandbox. Giữ test lịch sử tải xuống và export legacy ở test fixtures thích hợp. Chạy `Test-Local.ps1 -Layer E2E` và `Test-Local.ps1 -Layer Compatibility`. PASS desktop, mobile mô phỏng và capability assertions; không thêm nhánh bypass để đạt test.

### Task 9: Đóng gói Compose và smoke test

**Files** — Tạo `Dockerfile`, `.dockerignore`, `compose.yaml`, `compose.https.yaml`, `scripts/Test-Compose.ps1`, `src/web/tests/compose/production.spec.ts`. Sửa `src/server/Program.cs`, `src/web/playwright.config.ts`, `scripts/write-test-evidence.mjs`, `src/web/tests/harness/source-evidence.spec.ts`, `docs/development/local-runbook.md` và `README.md`.

**Interfaces** — Service `peerdrop` bind cổng 8080 trong container. HTTP qua `docker compose up --build`, HTTPS trực tiếp qua `docker compose -f compose.yaml -f compose.https.yaml up --build`. Env `PEERDROP_HOST_PORT`, `PeerDrop__PublicOrigin`, STUN tùy chọn và file certificate chỉ đọc ở override HTTPS. Listener HTTP nội bộ phục vụ được sau proxy cấu hình tin cậy. `scripts/Test-Compose.ps1` là gate chuẩn, gọi từ host Docker, không đưa Docker socket vào browser runner.

- [x] Viết smoke `production_http_without_certs_and_https_with_test_ca` cho hai chế độ Production. Mở app/Worker, URL mời đúng scheme và cổng, bootstrap, ghép đôi SignalR WebSocket. Dùng runner chung network namespace với service để thử HTTP loopback, thêm origin HTTP non-loopback để xác nhận hành vi thiếu camera/picker. Với profile có capability, Playwright thay duy nhất hộp thoại picker bằng sandbox directory handle từ browser context và xác minh artifact. App image vẫn là build thường. Kiểm tra route API không tồn tại trả 404, bản thường không lộ test pages hoặc test fault controls.
- [x] Chạy `pwsh -NoProfile -NonInteractive -File scripts/Test-Compose.ps1` sau khi dựng runner smoke. RED vì chưa có service/image và app static.
- [x] Đóng gói bằng Node `26.13.1-bookworm-slim`, `npm ci` và Vite normal build. Build .NET bằng SDK 10.0.115 từ archive Microsoft với SHA-512 đã ghim. Linux x64 dùng checksum trong `scripts/prepare-browser-runner.mjs`, kiểm chứng metadata chính thức cho arch được hỗ trợ thêm. Dùng runtime `mcr.microsoft.com/dotnet/aspnet:10.0.15`. Tag `sdk:10.0.115` không có manifest khi lập kế hoạch. Locked restore/publish, copy asset vào web root và phục vụ app cùng API/SignalR. Không đóng gói khóa, toolchain, tests hoặc artifacts.
- [x] Dùng Compose base HTTP không cần cert và override HTTPS chuyển listener sang TLS cùng cổng nội bộ, mount cert/khóa chỉ đọc. Tạo project name, ports và CA thử riêng cho mỗi smoke, chỉ tin trong runner. Chờ readiness có deadline, dọn đúng project và volume thuộc test trong `finally`. Cập nhật dấu vân tay với Dockerfile, dockerignore, Compose files và đầu vào smoke. Test đổi một trong các file đó khiến verify thất bại. Gate HTTPS của launcher đi qua proxy loopback thật và phải dùng URL/cookie HTTPS dù backend nhận HTTP.
- [x] Chạy lại smoke, `Test-Local.ps1 -Layer Harness -TestFiles source-evidence.spec.ts`, và chạy tự động launcher HTTP/HTTPS với cert thử của Task 1. PASS, chưa có container/volume/process test tồn đọng.

### Task 10: Nghiệm thu tích hợp

**Files** — Tạo `docs/validation/batch-transfer-acceptance.md`. Sửa `docs/README.md` để liên kết spec, plan và báo cáo. Dùng baseline [MVP acceptance](../../validation/mvp-acceptance.md) làm lịch sử.

**Interfaces** — Hai gate bắt buộc `scripts/Test-Local.ps1 -Layer All` và `scripts/Test-Compose.ps1`. Báo cáo cả hai gắn cùng hash đầu vào.

- [x] Chạy `git diff --check`, kiểm tra lockfiles và gói build thường. Kiểm tra hết các item của spec và review full diff theo phương thức Native đã chọn khi thực thi.
- [x] Chạy `pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer All` và `pwsh -NoProfile -NonInteractive -File scripts/Test-Compose.ps1` trên cùng cây nguồn. Cả hai exit 0, không skipped/retried hoặc input drift. Giữ báo cáo từng lớp, runtime versions, hash nguồn và SHA-256 artifact đầu ra.
- [x] Ghi chính xác thực nghiệm từ runner, bao gồm trace của các case thất bại nếu có và các giới hạn platform đo được. Xác nhận đã chạy từ HTTP Production và HTTPS Production, UI camera mô phỏng và directory handle thật được phân biệt. Chỉ báo hoàn thành sau cả hai gate.
