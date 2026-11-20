# Thiết kế Kiến trúc Lưu trữ VGO Dual-Engine & Tối giản Trải nghiệm Người dùng cho PeerDrop

**Mã tài liệu:** `SPEC-PEERDROP-VGO-STORAGE-2026-11`  
**Ngày tạo:** 2026-11-20  
**Tác giả:** Antigravity Engineering & User  
**Trạng thái:** Chờ duyệt (Pending Approval)  
**Tài liệu tham chiếu:** [competitor_analysis_vgo.md](../../competitor_analysis_vgo.md)

---

## 1. Mục tiêu & Bối cảnh

### 1.1 Vấn đề hiện tại
PeerDrop hiện đang lưu tạm toàn bộ các chunk nhị phân vào Origin Private File System (OPFS) của trình duyệt và ghi chép nhật ký từng block 1 MiB vào IndexedDB trước khi cho phép xuất ra ổ đĩa hoặc tải về. Thiết kế này mang tính kỹ thuật cao, dẫn đến các bất cập:
1. **Trải nghiệm người dùng cồng kềnh:** Phơi bày khối *"Quản lý dữ liệu cục bộ"* với hàng loạt nút bấm phức tạp (*"Xác nhận đã lưu"*, *"Xác nhận và xóa bản trong trình duyệt"*, *"Kiểm tra dữ liệu"*).
2. **Thừa thao tác I/O:** Dữ liệu phải ghi vào OPFS trước, sau đó lại đọc từ OPFS để ghi ra thư mục đĩa thật hoặc tạo Blob URL tải về.
3. **Rác bộ nhớ tiềm ẩn:** Nếu người dùng tắt tab trước khi timer 60s dọn dẹp chạy xong, file tạm kẹt lại trong OPFS mà người dùng không biết.

### 1.2 Mục tiêu thiết kế
Tái cấu trúc hệ thống lưu trữ của PeerDrop để tương đương 100% với kiến trúc của **VGO QuickClip Pro**:
1. **Desktop Chromium (Chrome/Edge/Opera):** Ghi trực tiếp từ WebRTC DataChannel xuống ổ đĩa thật thông qua File System Access API (`FileSystemWritableFileStream`), không lưu trung gian qua OPFS.
2. **Mobile / Safari / Firefox:** Gom trực tiếp các chunk vào RAM (`Blob`), tự động kích hoạt tải xuống tuần tự vào thư mục Downloads của hệ điều hành. Có cảnh báo nếu tổng dung lượng lô vượt quá 500 MB (`RAM_WARN`).
3. **Cơ chế Resume tinh gọn:** Bỏ cơ chế resume ở mức block 1MB phức tạp; thay thế bằng cơ chế **Resume ở cấp độ File (File-Boundary Resume)** dựa trên đối soát danh sách tệp (Batch Manifest) lưu tại IndexedDB với TTL 24 giờ.
4. **Tối giản UI:** Loại bỏ hoàn toàn khối *"Quản lý dữ liệu cục bộ"*; người nhận chỉ bấm *"Chấp nhận"* 1 lần là file tự lưu vào máy; tích hợp nút xem trước (Media Preview) và mở thư mục lưu trực tiếp trên danh sách file.

---

## 2. Kiến trúc Tầng Lưu trữ Mới (Dual-Engine Storage)

Hệ thống lưu trữ mới được định nghĩa lại thông qua một interface hướng trực tiếp `DirectTransferStoragePort` thay thế cho `OpfsClient`.

```
                                [ Bắt đầu nhận File / Batch ]
                                              │
                          Hỗ trợ window.showDirectoryPicker()?
                                      (Desktop Chromium)
                                      ┌───────┴───────┐
                                 CÓ   │               │  KHÔNG (Mobile / Safari / Firefox)
                                      ▼               ▼
                        ┌────────────────────────┐  ┌─────────────────────────────────────┐
                        │  DirectDiskStorage     │  │  MemoryBlobStorage                  │
                        │  (Ghi thẳng ra đĩa)    │  │  (Gom trong RAM)                    │
                        └─────────────┬──────────┘  └──────────────────┬──────────────────┘
                                      │                                │
                                      │                     Tổng dung lượng > 500 MB?
                                      │                     ┌──────────┴──────────┐
                                      │                CÓ   │                     │  KHÔNG
                                      │                     ▼                     ▼
                                      │              Hiện cảnh báo RAM       Gom chunk vào
                                      │              (Nguy cơ crash)         Uint8Array[]
                                      │                     │                     │
                                      ▼                     └──────────┬──────────┘
                         Mở WritableFileStream                         ▼
                         Ghi chunk trực tiếp                  Tạo Blob & tự động click
                         (Flush định kỳ 8MB)                  <a download> tải về máy
                                      │                                │
                                      ▼                                ▼
                          ✓ File nằm sẵn trên đĩa            ✓ Thu hồi URL & giải phóng RAM
                          (Không tốn bộ nhớ tạm)             (Không lưu file tạm trong trình duyệt)
```

### 2.1 Engine 1: Direct Disk Streaming (`DirectDiskStorage`)
* **Điều kiện kích hoạt:** Trình duyệt hỗ trợ `window.showDirectoryPicker` và người dùng đã cấp quyền ghi vào thư mục (`mode: 'readwrite'`).
* **Quy trình hoạt động:**
  1. Khi người nhận bấm *"Chấp nhận và chọn thư mục"*, nhận về `dirHandle: FileSystemDirectoryHandle`.
  2. Với mỗi file bắt đầu truyền (`file.start`):
     - Lấy file handle an toàn: `fileHandle = await dirHandle.getFileHandle(safeExportName(manifest.name), { create: true })`.
     - Khởi tạo luồng ghi: `writable = await fileHandle.createWritable({ keepExistingData: false })`.
  3. Khi nhận từng chunk nhị phân từ WebRTC DataChannel:
     - Ghi tuần tự: `await writable.write(chunk)`.
     - Để tối ưu I/O cơ học và NVMe, thực hiện flush bộ đệm mỗi 8 MiB (`FLUSH_SIZE = 8_388_608` bytes).
  4. Khi nhận xong file:
     - Đóng luồng ghi: `await writable.close()`.
     - File đã hoàn chỉnh ngay trong thư mục người dùng chọn. Không cần thêm bất kỳ bước xuất file hay dọn dẹp nào.

### 2.2 Engine 2: Volatile RAM Blob Storage (`MemoryBlobStorage`)
* **Điều kiện kích hoạt:** Mobile browsers, Safari, Firefox hoặc người dùng không chọn thư mục.
* **Cảnh báo giới hạn RAM:**
  - Hằng số: `RAM_WARN_THRESHOLD = 524_288_000` (500 MB).
  - Trước khi chấp nhận lô: Nếu `totalSize > RAM_WARN_THRESHOLD`, hiển thị SweetAlert2/modal cảnh báo:
    > *"Lô này [X] MB. Trình duyệt này không ghi thẳng xuống đĩa được nên toàn bộ file sẽ nằm trong RAM rồi mới tải về, tab có thể bị treo hoặc tự tải lại. Khuyên dùng Chrome/Edge trên máy tính để nhận lô lớn."*
* **Quy trình hoạt động:**
  1. Khởi tạo mảng bộ đệm trong RAM cho file: `chunks: Uint8Array[] = []`.
  2. Nhận từng chunk: `chunks.push(chunk)`. Cập nhật tiến độ `bytesReceived`.
  3. Khi nhận xong file:
     - Ghép thành Blob: `blob = new Blob(chunks, { type: manifest.mimeType || 'application/octet-stream' })`.
     - Giải phóng mảng chunks: `chunks = []`.
     - Tự động kích hoạt tải xuống:
       ```typescript
       const url = URL.createObjectURL(blob);
       const link = document.createElement('a');
       link.href = url;
       link.download = safeExportName(manifest.name);
       document.body.appendChild(link);
       link.click();
       link.remove();
       setTimeout(() => URL.revokeObjectURL(url), 15000);
       ```
  4. Nếu là nhận nhiều file (batch): Trì hoãn 500ms giữa các file để download manager của thiết bị di động không bị nghẽn.

---

## 3. Cơ chế Khắc phục Sự cố & Resume ở Cấp độ File (File-Boundary Resume)

### 3.1 Metadata trong IndexedDB
Sử dụng một database IndexedDB đơn giản `peerdrop-kv` (object store `batch-sessions`), tương tự cấu trúc `inbox`/`outbox` của VGO.
* Khóa bản ghi: `batchId` (string).
* Thời gian sống (TTL): 24 giờ (`Date.now() - savedAt < 86_400_000`).
* Schema bản ghi:
  ```typescript
  interface StoredBatchSession {
    batchId: string;
    role: 'sender' | 'receiver';
    folderName?: string;
    directoryHandle?: FileSystemDirectoryHandle;
    files: Array<{
      index: number;
      name: string;
      size: number;
      mimeType: string;
      status: 'pending' | 'transferring' | 'saved' | 'failed';
    }>;
    updatedAt: number;
  }
  ```

### 3.2 Quy trình Bắt tay Tiếp tục (Resume Handshake)
Khi bị rớt kết nối hoặc người dùng reload trang:
1. **Kiểm tra phiên dở dang:** Khi trang load, kiểm tra IndexedDB. Nếu có phiên chưa hoàn tất và `Date.now() - updatedAt < 24h`, hiển thị thanh thông báo:
   > *"Phát hiện lượt nhận dở dang ([X]/[Y] file đã lưu). Bấm để tiếp tục nhận."*
2. **Xác thực đĩa vật lý (Phía Bên Nhận):**
   - Trên Desktop: Yêu cầu quyền truy cập lại `await dirHandle.requestPermission({ mode: 'readwrite' })`.
   - Quét thư mục: Lặp qua danh sách file. Nếu file tồn tại và `file.size === expectedSize`, đánh dấu file đó là `saved`.
   - Nếu file đang dở dang (`size < expectedSize`), xóa bỏ file dở dang để chuẩn bị ghi đè sạch từ đầu.
3. **Gửi gói tin bắt tay:** Bên nhận gửi gói tin qua WebRTC DataChannel:
   ```json
   {
     "type": "BATCH_RESUME",
     "epoch": "uuid",
     "batchId": "b1a2-c3d4",
     "completedIndices": [0, 1]
   }
   ```
4. **Phía Bên Gửi đối soát:**
   - Đối chiếu danh sách tệp với `completedIndices`.
   - Bỏ qua (skip) các file đã nằm trong `completedIndices`.
   - Bắt đầu truyền từ file chưa hoàn tất đầu tiên (`nextIndex = 2`) từ byte 0.

---

## 4. Tái cấu trúc Giao diện Người dùng (UI/UX)

### 4.1 Loại bỏ các thành phần rườm rà
* **Xóa bỏ hoàn toàn:**
  - Accordion `<details className="local-management"><summary>Quản lý dữ liệu cục bộ</summary>...`.
  - Các nút hành động kỹ thuật: *"Xác nhận đã lưu"*, *"Xác nhận và xóa bản trong trình duyệt"*, *"Kiểm tra dữ liệu"*.
  - Các thông báo mang tính debug: *"Checkpoint gần nhất"*, *"Tự động dọn dẹp bộ nhớ tạm sau 60s"*.

### 4.2 Thiết kế bảng danh sách lượt nhận mới (`BatchTransferPanel`)
* Mỗi dòng file chỉ hiển thị trạng thái tinh gọn:
  - `Đang chờ` (queued)
  - `Đang truyền... [45% - 12 MB/s]` (transferring)
  - `✓ Đã lưu` (saved)
  - `Gặp lỗi` (failed)
* **Tích hợp nút "👁️ Xem trước":**
  - Hiển thị trực tiếp bên cạnh trạng thái `✓ Đã lưu` đối với các định dạng được hỗ trợ (ảnh, video, audio, text, PDF theo `SAFE_MIME_REGEX`).
* **Tiện ích "📂 Xem thư mục":**
  - Trên Desktop: Sau khi nhận xong, hiển thị nút *"📂 Mở thư mục"* gọi `window.showOpenFilePicker({ startIn: dirHandle })` để hệ điều hành bật cửa sổ xem thư mục ngay lập tức.
* **Hiệu ứng chúc mừng:**
  - Bắn pháo hoa `canvas-confetti` + rung phản hồi haptic `navigator.vibrate(300)` khi hoàn tất 100% lô file.

---

## 5. Kế hoạch Di chuyển Codebase (Migration Plan)

| Thành phần cũ (OPFS Architecture) | Thay thế bằng (VGO Architecture) |
| :--- | :--- |
| `src/web/src/features/storage/opfs-client.ts` | Bỏ khỏi luồng truyền chính (giữ lại nếu có test phụ thuộc cũ) |
| `src/web/src/features/storage/storage-engine.ts` | Thay bằng `DirectDiskStorage` & `MemoryBlobStorage` |
| `src/web/src/features/storage/journal.ts` | Thay bằng `batch-kv.ts` (lưu manifest lô, TTL 24h) |
| `src/web/src/features/storage/HistoryPanel.tsx` | Bỏ `<details className="local-management">`, giữ lại logic resume đơn giản |
| `src/web/src/features/storage/export.ts` | Tích hợp vào bước hoàn tất của từng Engine |
| `src/web/src/features/transfer/batch-controller.ts` | Bỏ bước `save()` trung gian từ OPFS; stream trực tiếp |

---

## 6. Tiêu chí Kiểm thử & Chấp nhận (Acceptance Criteria)

1. **Desktop Direct Stream:**
   - Khi nhận file trên Chrome Desktop, file được ghi trực tiếp vào thư mục chỉ định.
   - Không xuất hiện bất kỳ file tạm nào trong `navigator.storage.getDirectory()`.
   - Bắt đầu truyền 1 file 2GB không làm tăng dung lượng RAM của trình duyệt.
2. **Mobile Blob Stream:**
   - Trên Mobile hoặc Safari, nhận file dưới 500MB tự động tải về qua trình quản lý tải xuống.
   - Nhận lô > 500MB hiển thị popup cảnh báo bộ nhớ trước khi bắt đầu.
3. **Resume Handshake:**
   - Khi ngắt kết nối giữa chừng ở file thứ 2 trong lô 3 file, khi kết nối lại, hệ thống tự động bỏ qua file 1 và bắt đầu truyền từ file 2.
4. **UI Cleanliness:**
   - Không còn dòng chữ *"Quản lý dữ liệu cục bộ"* hay nút *"Xác nhận đã lưu"* nào trên giao diện.
   - Tất cả 148+ unit tests và E2E tests được cập nhật tương thích với kiến trúc mới.
