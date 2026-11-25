# Tài liệu Thiết kế: Cải tiến UX/UI Phổ thông, Tiến trình Thống nhất & Flow Resume 2 Tầng

- **Ngày:** 2026-11-25
- **Trạng thái:** Đã thống nhất thiết kế — Chờ duyệt tài liệu spec
- **Phạm vi:** Toàn bộ không gian sau khi ghép đôi (`TransferWorkspace`), thanh tiến trình tải, ngôn ngữ hiển thị và flow khôi phục file tải dở (Resume) trên cả Máy tính và Điện thoại.

---

## 1. Bối cảnh & Phân tích Vấn đề Hiện tại

Qua rà soát mã nguồn hiện tại (`src/web/src/App.tsx`, `BatchTransferPanel.tsx`, `TransferPanel.tsx`, `HistoryPanel.tsx`, `TextShareCard.tsx`, `progress.ts`, `batch-controller.ts`), giao diện sau khi ghép đôi đang tồn tại 3 nhóm vấn đề lớn đối với người dùng phổ thông:

1. **Bố cục dài, nhiều khối cạnh tranh sự chú ý:**
   - Khi đã ghép đôi, `App.tsx` hiển thị đồng thời theo chiều dọc: `ConnectedPeerCard`, `TextShareCard` (luôn mở khung nhập liệu lớn), `BatchTransferPanel` (với `DropZone` vẫn hiện ngay cả khi máy gửi đang truyền file), `TransferPanel` và `HistoryPanel`. Trên điện thoại, người dùng phải cuộn nhiều lần mới thấy thông tin mình cần.
2. **3 thanh tiến trình chồng lên nhau & lộ thuật ngữ kỹ thuật:**
   - Trong lúc truyền file, `BatchTransferPanel` vẽ 1 thanh tiến trình tổng (`batch-overall-progress`) và 1 thanh nhỏ trên từng dòng file (`mini-progress-bar`), đồng thời lồng `TransferPanel` ở đáy với thêm 1 thanh `<progress>` thứ ba (`transfer-counters`) kèm tốc độ/ETA và 2 nút hủy kỹ thuật (`Dừng và giữ phần đã nhận` / `Dừng và xóa phần đã nhận`).
   - Giao diện hiển thị các thuật ngữ kỹ thuật không thân thiện: đơn vị `KiB / MiB / GiB`, trạng thái `"Đang chuẩn bị và tính SHA-256"`, `"Đã xác minh"`, `"Chờ xác nhận đã lưu"`, huy hiệu `"✓ Đã dọn dẹp"`.
3. **Flow Resume đứt gãy, 1 chiều và gặp lỗi trên Mobile:**
   - Danh sách file tải dở bị ẩn bên trong nút thu gọn `"Tiếp tục file chưa hoàn tất"` ở đáy `HistoryPanel`.
   - Khi đứt kết nối trong cùng phiên (chưa tải lại trang), máy gửi không tận dụng `File` đang giữ trong RAM để tự nối tiếp, thậm chí nút `"Tiếp tục lượt gửi"` bị ẩn khi `durableOffset > 0`.
   - Trên thiết bị di động / Safari (`!canChooseDirectory()`), `BatchController.resumeRecord()` chặn người dùng bằng lỗi `DIRECTORY_PICKER_UNSUPPORTED`.
   - Sau khi tải lại trang, máy gửi không biết máy nhận đang có file tải dở cho tới khi máy nhận bấm Tiếp tục; lúc nhận yêu cầu, máy gửi hiện thông báo `"Vân tay file sẽ được kiểm tra..."` và bắt thao tác 2 bước (`Chọn file` → `Kiểm tra nguồn và tiếp tục`).

---

## 2. Mục tiêu Thiết kế & Nguyên tắc Cốt lõi

- **Một việc chính tại mỗi thời điểm:** Màn hình chỉ tập trung vào trạng thái hiện hành (`idle`, `staged`, `incoming`, `active`, `done`, `resuming`). Khi đang truyền hoặc xử lý yêu cầu nhận/resume, ẩn hoàn toàn vùng chọn file và khung soạn tin nhắn.
- **Tối đa 1 thanh tiến trình hiển thị:** Hợp nhất thành một Card Tiến trình duy nhất cho cả 1 file lẫn nhiều file.
- **Ngôn ngữ đời thường:** Dùng đơn vị `KB / MB / GB`, thay mọi trạng thái kỹ thuật bằng diễn đạt tự nhiên, ẩn chi tiết nội bộ (SHA-256, dọn dẹp OPFS, diagnostics mặc định).
- **Resume thông minh 2 tầng:** Tự động chạy tiếp không cần thao tác nếu mạng chập chờn trong cùng phiên; đồng bộ 2 chiều và chọn lại file 1 chạm nếu đã tải lại trang; chạy được trên cả Mobile lẫn Desktop.
- **Bảo toàn 100% lớp bảo mật & toàn vẹn dữ liệu:** Không thay đổi cơ chế cấp phép `TransferPermit` / `BatchOfferPermit`, xác thực `validateManifest`, kiểm tra khớp file `validateResumeSource` (`fastFingerprint` + SHA-256) và cơ chế ghi an toàn OPFS/IndexedDB.

---

## 3. Kiến trúc Giao diện Sau ghép đôi (`TransferWorkspace`)

### 3.1. Cấu trúc phân cấp Component
Thay thế cách render rời rạc trong `App.tsx` bằng bố cục gọn 3 phần:
1. **`ConnectedPeerCard` (giữ gọn trên cùng):** Tên thiết bị đối tác, chấm trạng thái + mô tả ngắn (`Sẵn sàng · Wi-Fi cùng mạng` / `Đang truyền dữ liệu` / `Đang kết nối lại...`), và nút `Đóng phiên` (Chủ phiên) hoặc `Ngắt kết nối` (Khách).
2. **`TransferWorkspace` (trung tâm điều phối theo pha):** Quản lý hiển thị dựa trên trạng thái hiện tại:
   - **Pha `idle` (Rảnh):**
     - Nếu có bản tải dở: Hiển thị **Resume Banner** ngay trên đầu workspace.
     - Thanh chuyển tab 2 chế độ: **`📁 Gửi File`** | **`💬 Gửi Tin nhắn`**.
     - Ở tab `Gửi File`: Hiển thị `DropZone` rộng rãi. Nếu máy kia vừa gửi văn bản/OTP trong phiên, hiển thị 1 thanh **Tin mới** nhỏ gọn bên dưới `DropZone` kèm nút `Sao chép` 1 chạm (để người dùng không bỏ lỡ OTP/link khi đang gửi file).
     - Ở tab `Gửi Tin nhắn`: Hiển thị khung nhập văn bản gọn + nút `Gửi ngay` + khung tin nhắn vừa nhận có nút `Sao chép`.
   - **Pha `staged` (Đã chọn file chờ gửi):** Ẩn vùng kéo thả lớn (chỉ giữ nút `+ Thêm / Đổi file`), hiển thị danh sách file đã chọn, tổng dung lượng (`MB/GB`) và nút chính `Gửi X file ngay`.
   - **Pha `incoming` (Có lượt gửi đến):** Ẩn tab và `DropZone`; hiển thị Card lời mời nhận file nổi bật với tên thiết bị gửi, số file, tổng dung lượng, xem trước tối đa 3 tên file đầu và 2 nút rõ ràng:
     - Trên trình duyệt hỗ trợ chọn thư mục (Desktop Chromium): `Chọn thư mục lưu & Nhận` và `Từ chối`.
     - Trên trình duyệt không hỗ trợ (Mobile/Safari/Firefox): `Nhận và tải về máy` và `Từ chối` (giữ cảnh báo dung lượng nếu tổng lượt > 500 MB).
   - **Pha `active` (Đang truyền) & Pha `resuming` (Đang phối hợp Resume):** Ẩn toàn bộ tab, ô tin nhắn và `DropZone`; chỉ hiển thị duy nhất **`ActiveTransferCard`** hoặc **`ResumeCard`**.
   - **Pha `done` (Hoàn tất):** Hiển thị tóm tắt thành công, nút `👁 Xem` cho các file media/tài liệu an toàn, nút `📂 Mở thư mục lưu` (nếu là máy nhận trên Desktop có thư mục) và nút chính `Gửi hoặc nhận lượt mới` để quay về pha `idle`.
3. **Footer & `DiagnosticsPanel`:** Giữ thông báo ngắn gọn (`Giữ màn hình mở khi đang truyền file`) và đặt nút mở `Chi tiết kết nối` (chứa `DiagnosticsPanel`) ở góc footer; chỉ tự mở nổi bật khi kết nối gặp lỗi (`connection.state === 'failed'`).

### 3.2. Tương thích Giao diện & Hiệu năng
- Giữ nguyên hệ thống CSS variables `--pd-*` hỗ trợ Light/Dark mode trong `src/web/src/styles/theme.css`.
- Giữ nguyên class `body.transferring` để tắt blur/animation nặng trong lúc ghi đĩa tốc độ cao trên mobile.
- Mọi thao tác chạm trên mobile đảm bảo kích thước nút tối thiểu `44px`.

---

## 4. Thanh Tiến trình Thống nhất & Ngôn ngữ Phổ thông

### 4.1. Loại bỏ thanh tiến trình trùng lặp
- Tạo các component tách biệt, đơn nhiệm: `TransferWorkspace.tsx` (điều phối pha hiển thị), `ActiveTransferCard.tsx` (1 thẻ tiến trình duy nhất), `ResumeBanner.tsx` (nhắc file dở), và `ResumeSourcePrompt.tsx` (chọn lại file 1 chạm trên máy gửi). Gỡ bỏ hoàn toàn phần UI tiến trình trùng lặp của `TransferPanel.tsx` và nút thu gọn của `HistoryPanel.tsx` khỏi `App.tsx`.
- **Chế độ 1 file (`snapshot.entries.length === 1` hoặc resume đơn lẻ):**
  - Hiển thị duy nhất 1 `<progress>` (có `role="progressbar"` và `aria-valuenow` chuẩn), tên file, dung lượng đã truyền / tổng (`180 MB / 400 MB`), phần trăm lớn (`45%`), tốc độ (`⚡ 24.5 MB/s`) và thời gian còn lại (`Còn khoảng 9 giây`).
  - Không hiển thị danh sách `ol.batch-entries` 1 phần tử gây lặp thông tin.
- **Chế độ nhiều file (`snapshot.entries.length > 1`):**
  - Hiển thị **1 thanh tiến trình tổng thể duy nhất** tính theo `calculateBatchProgress(snapshot)`: dòng tiêu đề `Đang nhận · 2 / 6 file` (hoặc `Đang gửi · 2 / 6 file`), tổng dung lượng đã xử lý / tổng batch, phần trăm tổng, tốc độ hiện tại và ETA tổng hợp:
    $$\text{batchEtaSeconds} = \frac{\text{totalBytes} - \text{completedBytes}}{\text{currentBytesPerSecond}}$$
    (hiển thị `—` nếu tốc độ chưa ổn định hoặc đang tạm dừng).
  - Danh sách file bên dưới **không chứa thanh `<progress>` con (`mini-progress-bar`)**. Mỗi dòng chỉ gồm icon trạng thái (`✅`, `🔵`, `💾`, `⚠️`, `⚪`), tên file, dung lượng và nhãn gọn (`Đã lưu` / `Đã gửi` / `64%` / `Đang lưu...` / `Gián đoạn` / `Đang chờ`).
  - Khi danh sách có hơn 4 file, mặc định hiển thị tối đa 4–5 dòng xoay quanh file hiện tại và cung cấp nút `Xem tất cả X file ▾` / `Thu gọn danh sách ▴`.

### 4.2. Chuẩn hóa Đơn vị & Từ điển Trạng thái Phổ thông
- **Định dạng dung lượng (`formatBytes` trong `progress.ts`):**
  - Cập nhật trực tiếp hàm `formatBytes(bytes)` để sử dụng bội số `1024` nhưng hiển thị nhãn phổ thông `['B', 'KB', 'MB', 'GB', 'TB', 'PB']` (giúp dung lượng hiển thị khớp với File Explorer trên Windows/Android, thống nhất trên toàn bộ `DropZone`, `ActiveTransferCard`, `ResumeBanner` và `DiagnosticsPanel`).
  - Giữ các thuộc tính `data-received`, `data-durable`, `data-total` trên container tiến trình ở dạng số byte thuần cho mục đích kiểm thử tự động, không hiển thị các con số kỹ thuật này ra giao diện người dùng.
- **Ánh xạ trạng thái sang ngôn ngữ đời thường:**

| Giai đoạn kỹ thuật (`TransferStage` / `BatchStage`) | Nhãn bên Gửi (`send`) | Nhãn bên Nhận (`receive`) |
| --- | --- | --- |
| `preparing` / `authorizing` | `Đang chuẩn bị file...` | `Đang chuẩn bị nhận...` |
| `awaiting-consent` / `choosing-directory` | `Đang chờ máy kia xác nhận...` | `Đang chờ chọn nơi lưu...` |
| `transferring` | `Đang gửi` | `Đang nhận` |
| `paused` | `Đang tạm dừng` | `Đang tạm dừng` |
| `recovering` | `Đang kết nối lại...` | `Đang chuẩn bị tải tiếp...` |
| `verifying` / `verified` / `exporting` / `export-pending` | `Đang hoàn tất phía người nhận...` | `Đang hoàn tất & lưu file...` |
| `saved` / `done` | `Đã gửi xong` | `Đã lưu` / `Đã nhận xong` |
| `failed` / `cancelled` | `Gián đoạn` / `Đã hủy` | `Gián đoạn` / `Đã hủy` |

- **Ẩn huy hiệu `✓ Đã dọn dẹp`:** Xóa bỏ `.auto-cleaned-badge` khỏi DOM giao diện.
- **Nút Hủy thông minh (Thay thế 2 nút Dừng giữ/xóa):**
  - Khi đang truyền chỉ hiển thị **2 nút gọn**: `Tạm dừng` (hoặc `Tiếp tục`) và `Hủy`.
  - Nếu bấm `Hủy` khi lượng dữ liệu đã truyền thành công bằng `0`: dừng và hủy ngay lập tức không hỏi thêm.
  - Nếu bấm `Hủy` khi đã truyền được `> 0%`: mở hộp xác nhận inline ngay trong card với 3 lựa chọn rõ ràng: **`Dừng & giữ phần tải dở`**, **`Hủy và xóa hẳn`**, và **`Quay lại`**.

---

## 5. Kiến trúc Flow Resume 2 Tầng & Khôi phục Batch/Mobile

### 5.1. Tầng 1: Tự động Tiếp tục trong Cùng Phiên (Zero-click Auto-Resume)
- **Bộ đệm RAM theo phiên (`SessionFileCache`):**
  - Tách thành module chuyên biệt `src/web/src/features/transfer/session-file-cache.ts` (được giữ theo `sessionId` trong `App.tsx`), ánh xạ `transferId → File`. Cache này tồn tại xuyên suốt các lần `transport` đóng/mở lại (renegotiation WebRTC tạo `epoch` mới) và chỉ bị xóa khi đóng phiên (`closeSession`) hoặc `sessionId` thay đổi.
  - Lưu thêm `interruptedTransferId` trong bộ nhớ phiên phía máy nhận khi một lượt đang truyền bị đứt do mất DataChannel (`CHANNEL_CLOSED` / `recovering`) mà `durableOffset > 0`.
- **Luồng thực thi tự động khi WebRTC nối lại:**
  1. Kênh dữ liệu mở lại với `epoch` mới và hoàn tất `HELLO` / `ACCEPT_PROTOCOL`.
  2. Máy nhận phát hiện có `interruptedTransferId` vẫn còn bản ghi hợp lệ trong OPFS (`storage.recover`) → tự động gọi `requestResume(record)` (sử dụng `batch.directory` đã chọn từ trước nếu trên Desktop còn quyền ghi, hoặc chế độ mobile fallback nếu không có directory handle).
  3. Máy gửi nhận `RESUME_OFFER` qua `onResumeOffer(record)` → tra cứu `SessionFileCache.get(record.manifest.transferId)`.
  4. Nếu tìm thấy `File` gốc trong RAM: máy gửi **tự động gọi `transferController.resume(cachedFile, record)`** ngay lập tức (vẫn chạy qua `validateResumeSource` và xin `TransferPermit` từ máy chủ điều phối như bình thường).
  5. Giao diện cả 2 bên hiển thị thông báo ngắn màu xanh: `"✓ Kết nối đã khôi phục — tự động tải tiếp từ X%"` và thanh tiến trình chạy tiếp mượt mà mà người dùng không phải bấm hay chọn lại file.
  6. Nếu không còn `File` trong RAM (ví dụ tab máy gửi vừa bị reload), luồng tự chuyển sang Tầng 2 bên dưới.

### 5.2. Tầng 2: Sau khi Tải lại Trang / Mở lại Trình duyệt (Đồng bộ 2 chiều, 1 chạm)
1. **Hiển thị nhắc nhở chủ động (Thay cho nút thu gọn ở đáy `HistoryPanel`):**
   - Trước khi ghép đôi (`phase !== 'paired'`): Nếu `storage.list()` có bản ghi chưa hoàn tất (`!exportable(record.stage)`), hiển thị **Resume Banner** ngay phía trên khu vực ghép đôi: liệt kê tên file, % đã nhận, dung lượng, nút `Xóa` và dòng hướng dẫn `"Hãy ghép đôi lại với máy gửi để tải tiếp phần còn lại"`.
   - Sau khi ghép đôi (`phase === 'paired'`): Banner nâng cấp có nút chính **`Tiếp tục tải`** và nút **`Xóa`**.
2. **Đồng bộ thông tin 2 chiều qua `RESUME_AVAILABLE`:**
   - Thêm thông điệp điều khiển mới vào `ControlMessage` trong `src/web/src/features/transfer/protocol-types.ts` (giữ `protocolVersion: 2`, không phá vỡ hợp đồng `HELLO`/`ACCEPT_PROTOCOL`):
     ```ts
     {
       type: 'RESUME_AVAILABLE';
       epoch: string;
       files: Array<{ transferId: string; name: string; size: number; durableOffset: number }>;
     }
     ```
   - `parseControl` kiểm tra chặt bằng `exactKeys`, `isUuid(transferId)`, `byteString(name, 1024)`, `isUint(size)`, `isUint(durableOffset) && durableOffset <= size`, giới hạn tối đa 16 phần tử `files` và nằm trong giới hạn `CONTROL_BYTES`.
   - Ngay khi `HELLO` / `ACCEPT_PROTOCOL` hoàn tất, nếu máy nhận có bản ghi tải dở hợp lệ trong OPFS, máy nhận gửi `RESUME_AVAILABLE` sang máy gửi.
   - Máy gửi nhận được thông điệp này sẽ hiển thị 1 **Banner thông tin nhẹ** ở đầu workspace (`"Máy kia đang có file tải dở: [Tên file] (X%) — Chờ máy kia bấm Tiếp tục"`), giúp cả 2 người dùng hiểu cùng một ngữ cảnh ngay lập tức.
3. **Hỗ trợ đầy đủ Mobile / Safari trong `BatchController.resumeRecord()`:**
   - Trong `src/web/src/features/transfer/batch-controller.ts`, loại bỏ điều kiện chặn `if (!this.deps.canChooseDirectory()) throw new Error('DIRECTORY_PICKER_UNSUPPORTED')` ở `resumeRecord()`.
   - Khi `canChooseDirectory()` là `true` (Desktop Chromium): mở chọn thư mục lưu đích trước khi gửi `RESUME_OFFER`, sau khi xong xuất ra thư mục đó qua `exportVerifiedFile`.
   - Khi `canChooseDirectory()` là `false` (Mobile / Safari / Firefox): bỏ qua bước chọn thư mục, ghi tiếp vào OPFS; ngay khi file hoàn tất & xác minh (`verified`), tự động kích hoạt tải file xuống máy qua cơ chế fallback `<a download>` và dọn OPFS nền như luồng nhận mới.
4. **Chọn lại file 1 chạm trên Máy Gửi:**
   - Khi máy nhận bấm **`Tiếp tục tải`**, máy nhận chuyển ngay sang Card chờ có thanh tiến trình giữ nguyên % cũ và thông báo rõ: `"⏳ Đang chờ [Tên máy gửi] chọn lại file..."` kèm nút `Hủy tải tiếp`.
   - Trên máy gửi, khi nhận `RESUME_OFFER` (`resumeRequest`), hiển thị **Card Hướng dẫn chọn lại file**:
     - Tiêu đề rõ: `"Chọn lại file để gửi tiếp"` + tên file + dung lượng + % máy kia đang có.
     - Vùng bấm / kéo-thả lớn `"📂 Chọn lại [tên file]"` (`<input type="file">`).
     - Bỏ hoàn toàn nút xác nhận bước 2 `"Kiểm tra nguồn và tiếp tục"`. Ngay trong sự kiện `onChange` hoặc `onDrop`, UI tự động gọi `controller.resume(selectedFile, resumeRequest)` và chuyển sang trạng thái kiểm tra → truyền tiếp.
     - Vẫn giữ nút `Không tiếp tục` (`controller.reject(...)`) để hủy yêu cầu resume và trả 2 máy về trạng thái sẵn sàng gửi file mới.
5. **Khôi phục Batch nhiều file bị dừng (`stopped`):**
   - Trong `BatchTransferPanel.tsx`, sửa điều kiện hiển thị nút tiếp tục trên máy gửi: không ẩn nút chỉ vì `durableOffset > 0`.
   - Nếu đang dừng trong cùng phiên (`batchSnapshot.stage === 'stopped'`): khi người dùng bấm `Tiếp tục lượt gửi`, nếu file hiện tại có `durableOffset > 0` trên máy nhận thì kích hoạt luồng resume file hiện tại (tự động từ `SessionFileCache` hoặc yêu cầu máy nhận phát `RESUME_OFFER`), sau đó tiếp tục các file kế tiếp trong batch.
   - Tận dụng `batchKvStore` (`src/web/src/features/storage/batch-kv.ts`) kết hợp thông điệp `BATCH_RESUME` đã định nghĩa sẵn trong `batch-types.ts` để bỏ qua các file có `index` đã nằm trong `completedIndices` khi khôi phục một lượt nhiều file.

---

## 6. Xử lý Lỗi & An toàn Dữ liệu

| Mã lỗi kỹ thuật | Thông báo thân thiện hiển thị cho người dùng | Hành động khắc phục đi kèm |
| --- | --- | --- |
| `SOURCE_MISMATCH` | `"File vừa chọn không khớp với bản gốc. Bạn vừa chọn '[tên file sai]', nhưng máy kia cần '[tên file gốc] ([dung lượng])'."` | Giữ nguyên Card Resume để người dùng chọn lại file khác ngay (không hủy phiên resume). |
| `PARTIAL_NOT_FOUND` / `PARTIAL_FILE_MISSING` | `"Dữ liệu tải dở không còn trên trình duyệt nên không thể tải tiếp."` | Nút `Xóa nhắc nhở` dọn bản ghi hỏng khỏi UI và cho nhận lại từ đầu. |
| `DIRECTORY_PERMISSION_DENIED` | `"Trình duyệt chưa được cấp quyền lưu vào thư mục này. Hãy chọn lại thư mục khác."` | Nút `Chọn lại thư mục` kích hoạt lại `chooseDirectory()`. |
| `RELAY_LIMIT_EXCEEDED` | `"Tổng dung lượng vượt quá giới hạn 300 MB khi truyền qua mạng từ xa (máy chủ trung gian). Hãy nối cùng mạng Wi-Fi hoặc chia nhỏ file."` | Cho phép chọn lại file nhỏ hơn. |
| `CHANNEL_CLOSED` / `PEER_OFFLINE` | `"Kết nối giữa hai thiết bị tạm thời bị ngắt. Phần dữ liệu đã truyền vẫn được giữ an toàn."` | Tự kích hoạt khôi phục kết nối hoặc quay lại trạng thái chờ nối lại. |

---

## 7. Danh sách File Ảnh hưởng & Chiến lược Kiểm thử

### 7.1. Các File Mã nguồn Dự kiến Thay đổi
- **UI & Components:**
  - `src/web/src/App.tsx`: Quản lý `SessionFileCache`, `interruptedTransferId`, truyền xuống `TransferWorkspace`, bỏ layout lồng `TransferPanel` + `HistoryPanel` cũ.
  - `src/web/src/features/dashboard/ConnectedPeerCard.tsx`: Gọn hóa nhãn trạng thái và đưa `DiagnosticsPanel` ra footer / error drawer.
  - `src/web/src/features/dashboard/DropZone.tsx`: Điều chỉnh pha `staged` gọn hơn.
  - `src/web/src/features/transfer/TextShareCard.tsx`: Hỗ trợ chế độ tab `Gửi Tin nhắn` và thanh `Tin mới` gọn khi đang ở tab `Gửi File`.
  - Tạo mới `src/web/src/features/transfer/TransferWorkspace.tsx`, `ActiveTransferCard.tsx`, `ResumeBanner.tsx`, `ResumeSourcePrompt.tsx`, `session-file-cache.ts`; hợp nhất và gỡ bỏ phần UI trùng lặp khỏi `BatchTransferPanel.tsx`, `TransferPanel.tsx` và `HistoryPanel.tsx`.
  - `src/web/src/styles/theme.css` & `src/web/src/app.css`: Style cho tab switcher, 1 thanh progress bar, hộp xác nhận hủy inline, và Resume Banner responsive.
- **Logic, Formatting & Protocol:**
  - `src/web/src/features/transfer/progress.ts`: Cập nhật `formatBytes` sang `['B', 'KB', 'MB', 'GB', 'TB', 'PB']` và thêm hàm `formatUserStageLabel` cho nhãn đời thường (giữ nguyên `formatProgress` cho telemetry nội bộ).
  - `src/web/src/features/transfer/batch-ui-helpers.ts`: Chuẩn hóa nhãn người gửi/người nhận và hàm tính ETA tổng batch.
  - `src/web/src/features/transfer/protocol-types.ts`: Thêm và validate thông điệp `RESUME_AVAILABLE` trong `ControlMessage` (giữ `protocolVersion: 2`).
  - `src/web/src/features/transfer/transfer-controller.ts` & `batch-controller.ts` & `batch-transfer-session.ts`: Hỗ trợ gửi/nhận `RESUME_AVAILABLE`, sửa `resumeRecord()` hỗ trợ `allowMobileFallback`, kết nối `SessionFileCache` cho Tầng 1 auto-resume, và nối `batchKvStore` với `BATCH_RESUME`.

### 7.2. Kế hoạch Kiểm thử (Unit & E2E)
1. **Unit Tests (Vitest):**
   - Cập nhật `progress.test.ts`, `batch-ui.test.ts`, `text-share-card.test.ts`, `protocol.test.ts`, `batch-controller.test.ts`, `resume.test.ts`.
   - Thêm unit test cho:
     - `parseControl` với `RESUME_AVAILABLE` (hợp lệ, quá số lượng file, thiếu trường).
     - `BatchController.resumeRecord()` khi `canChooseDirectory() === false` với `allowMobileFallback: true`.
     - Tính ETA tổng hợp cho batch nhiều file.
     - Định dạng đơn vị `KB/MB/GB` và ánh xạ trạng thái phổ thông.
2. **E2E Tests (Playwright):**
   - Cập nhật các test phụ thuộc UI cũ: `focused-transfer-ui.spec.ts`, `progress.spec.ts`, `resume.spec.ts`, `batch-sender-ui.spec.ts`, `batch-workflows.spec.ts`, `vgo-features.spec.ts`.
   - Xác minh bắt buộc các kịch bản mới:
     - Chỉ có đúng 1 thanh progress bar hiển thị trong lúc truyền 1 file và nhiều file.
     - Bấm `Hủy` khi > 0% hiện hộp xác nhận `Dừng & giữ phần tải dở` / `Hủy và xóa hẳn`.
     - **Tầng 1:** Giả lập đứt DataChannel giữa chừng và khôi phục → tự động resume mà không cần chọn lại file.
     - **Tầng 2:** Đóng mở lại trình duyệt → ghép đôi lại → cả 2 máy thấy trạng thái tải dở → máy nhận bấm 1 nút → máy gửi chọn lại file 1 chạm tự chạy tiếp; kiểm tra `SOURCE_MISMATCH` vẫn cho chọn lại file gốc.
     - **Mobile viewport / no-directory-picker:** Kiểm tra `resumeRecord()` hoàn tất và kích hoạt tải xuống thành công không lỗi `DIRECTORY_PICKER_UNSUPPORTED`.
