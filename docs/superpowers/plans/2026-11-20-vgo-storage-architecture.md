# VGO Dual-Engine Storage & UI Simplification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thay thế hoàn toàn cơ chế lưu trữ OPFS phức tạp của PeerDrop bằng kiến trúc lưu trữ kép (Dual-Engine) giống 100% VGO QuickClip Pro: ghi trực tiếp xuống ổ đĩa trên Desktop, gom trong RAM trên Mobile/Safari (với cảnh báo RAM 500MB), resume ở cấp độ file qua IndexedDB TTL 24h, loại bỏ hoàn toàn giao diện kỹ thuật "Quản lý dữ liệu cục bộ", và xây dựng bộ kiểm thử End-to-End (E2E) toàn diện cùng unit/integration tests bảo đảm hệ thống hoạt động ổn định trên mọi môi trường.

**Architecture:** 
1. **Desktop Engine (`direct-disk-storage.ts`):** Nhận `FileSystemDirectoryHandle`, tạo file trực tiếp và stream các chunk vào `FileSystemWritableFileStream`, flush mỗi 8MB, hoàn toàn không lưu file tạm vào OPFS hay IndexedDB.
2. **Mobile Engine (`memory-blob-storage.ts`):** Gom các chunk vào RAM (`Uint8Array[]`), tự động tạo `Blob` và kích hoạt tải xuống tuần tự qua thẻ `<a>`. Có cảnh báo giới hạn 500MB (`RAM_WARN_THRESHOLD`).
3. **Session Persistence & Resume (`batch-kv.ts`):** Lưu metadata lượt gửi vào IndexedDB `peerdrop-kv` với TTL 24h. Bắt tay resume qua thông điệp `BATCH_RESUME` chứa danh sách `completedIndices`, người gửi tự động bỏ qua file đã xong và truyền tiếp file còn thiếu từ byte 0.
4. **UI Streamlining:** Xóa bỏ khối `<details className="local-management">` ("Quản lý dữ liệu cục bộ"), gắn nút "👁️ Xem trước" và "📂 Mở thư mục" trực tiếp trên danh sách file `BatchTransferPanel`.
5. **E2E & Integration Testing:** Xây dựng file test Playwright mới `src/web/tests/e2e/vgo-dual-engine.spec.ts` bao phủ toàn bộ các kịch bản thực tế (Direct stream, Mobile RAM fallback, 500MB warning, đứt mạng resume, preview/folder reveal), đồng thời cập nhật toàn bộ test suite hồi quy (regression test suite).

**Architecture Diagram:**
```
                     [ Nhận Batch Offer ]
                              │
            Hỗ trợ window.showDirectoryPicker()?
                        (Desktop)
                        ┌─────┴─────┐
                   CÓ   │           │  KHÔNG (Mobile / Safari)
                        ▼           ▼
             ┌─────────────────────┐┌───────────────────────────────┐
             │ DirectDiskStorage   ││ MemoryBlobStorage             │
             │ WritableFileStream  ││ Chunks in RAM (Uint8Array[])  │
             │ Flush 8MB ra đĩa    ││ > 500MB: Cảnh báo RAM         │
             └──────────┬──────────┘└───────────────┬───────────────┘
                        │                           ▼
                        │             Tạo Blob & tự động click <a>  │
                        │             Tải về thư mục Downloads      │
                        │                           │
                        ▼                           ▼
              ✓ Đã lưu trên đĩa           ✓ Giải phóng RAM & URL
```

---

## Danh sách Tệp Tác động (File Structure)

- **Tạo mới:**
  - `src/web/src/features/storage/direct-disk-storage.ts` & `direct-disk-storage.test.ts`: Engine ghi trực tiếp ra đĩa qua `FileSystemWritableFileStream`.
  - `src/web/src/features/storage/memory-blob-storage.ts` & `memory-blob-storage.test.ts`: Engine gom RAM và tải tuần tự cho mobile/safari.
  - `src/web/src/features/storage/batch-kv.ts` & `batch-kv.test.ts`: IndexedDB lưu metadata lô gửi với TTL 24h phục vụ resume.
  - `src/web/tests/e2e/vgo-dual-engine.spec.ts`: Bộ kiểm thử End-to-End toàn diện bằng Playwright cho luồng Dual-Engine và UI mới.
- **Chỉnh sửa:**
  - `src/web/src/features/transfer/batch-protocol.ts`: Thêm định nghĩa message `BATCH_RESUME`.
  - `src/web/src/features/transfer/batch-controller.ts`: Tích hợp resume theo danh sách file hoàn tất (`completedIndices`), chuyển giao lưu trực tiếp.
  - `src/web/src/features/transfer/batch-transfer-session.ts`: Kết nối dual-engine vào phiên truyền batch.
  - `src/web/src/features/storage/HistoryPanel.tsx`: Xóa khối `<details className="local-management">`.
  - `src/web/src/features/transfer/BatchTransferPanel.tsx`: Tích hợp cảnh báo RAM 500MB, nút "📂 Mở thư mục", nút "👁️ Xem trước" và pháo hoa ăn mừng `confetti`.
  - `src/web/src/App.tsx`: Khởi tạo dual-engine lưu trữ thay thế cho luồng OPFS bắt buộc.
  - Cập nhật các test suite hồi quy:
    - `src/web/tests/e2e/export.spec.ts`
    - `src/web/tests/e2e/transfer.spec.ts`
    - `src/web/tests/e2e/batch-workflows.spec.ts`
    - `src/web/tests/e2e/vgo-features.spec.ts`
    - `src/web/tests/harness/fixtures/ui-transfer.ts`

---

## Tasks

### Task 1: Direct Disk Streaming Engine (`direct-disk-storage.ts`)

- [ ] **Step 1: Viết failing test cho `DirectDiskStorage`**
  Tạo `src/web/src/features/storage/direct-disk-storage.test.ts`:
  - Test ghi tuần tự các chunk nhị phân vào mock `FileSystemWritableFileStream`.
  - Test tự động flush mỗi khi tích lũy đủ 8 MiB (`FLUSH_SIZE = 8_388_608`).
  - Test đóng luồng `close()` khi file hoàn tất và trả về tên file an toàn.
  - Test xử lý lỗi phân quyền hoặc hết dung lượng đĩa.

- [ ] **Step 2: Chạy test để xác nhận FAIL**
  ```bash
  pnpm --dir src/web vitest run src/features/storage/direct-disk-storage.test.ts
  ```

- [ ] **Step 3: Triển khai `direct-disk-storage.ts`**
  Tạo `src/web/src/features/storage/direct-disk-storage.ts`:
  - Lớp `DirectDiskStorage` nhận `directoryHandle: FileSystemDirectoryHandle`.
  - Phương thức `openFile(name: string, size: number): Promise<DirectFileStream>`.
  - `DirectFileStream.write(bytes: Uint8Array): Promise<void>`.
  - `DirectFileStream.close(): Promise<string>`.
  - `DirectFileStream.abort(): Promise<void>`.

- [ ] **Step 4: Chạy test để xác nhận PASS**
  ```bash
  pnpm --dir src/web vitest run src/features/storage/direct-disk-storage.test.ts
  ```

- [ ] **Step 5: Commit Task 1**
  ```bash
  git add src/web/src/features/storage/direct-disk-storage.ts src/web/src/features/storage/direct-disk-storage.test.ts
  git commit -m "feat(storage): implement direct disk streaming engine via FileSystemWritableFileStream"
  ```

---

### Task 2: Volatile RAM Blob Storage (`memory-blob-storage.ts`)

- [ ] **Step 1: Viết failing test cho `MemoryBlobStorage`**
  Tạo `src/web/src/features/storage/memory-blob-storage.test.ts`:
  - Test tích lũy chunks nhị phân vào mảng RAM.
  - Test chuyển đổi mảng chunks thành `Blob` và kích hoạt synthetic `<a download>`.
  - Test giải phóng mảng chunks và thu hồi `URL.revokeObjectURL()`.
  - Test hằng số `RAM_WARN_THRESHOLD = 524_288_000` (500 MB).

- [ ] **Step 2: Chạy test để xác nhận FAIL**
  ```bash
  pnpm --dir src/web vitest run src/features/storage/memory-blob-storage.test.ts
  ```

- [ ] **Step 3: Triển khai `memory-blob-storage.ts`**
  Tạo `src/web/src/features/storage/memory-blob-storage.ts`:
  - Hằng số `RAM_WARN_THRESHOLD = 524_288_000`.
  - Lớp `MemoryBlobStorage` quản lý bộ nhớ đệm tạm thời cho file.
  - Cung cấp hàm `saveAndDownload(name: string, mimeType: string, chunks: Uint8Array[]): Promise<void>`.

- [ ] **Step 4: Chạy test để xác nhận PASS**
  ```bash
  pnpm --dir src/web vitest run src/features/storage/memory-blob-storage.test.ts
  ```

- [ ] **Step 5: Commit Task 2**
  ```bash
  git add src/web/src/features/storage/memory-blob-storage.ts src/web/src/features/storage/memory-blob-storage.test.ts
  git commit -m "feat(storage): implement memory blob storage engine with RAM exhaustion guard"
  ```

---

### Task 3: Batch Manifest Key-Value Store với TTL 24h (`batch-kv.ts`)

- [ ] **Step 1: Viết failing test cho `batch-kv.ts`**
  Tạo `src/web/src/features/storage/batch-kv.test.ts`:
  - Test lưu trữ và đọc lại `StoredBatchSession`.
  - Test cập nhật trạng thái file hoàn tất (`completedIndices`).
  - Test tự động bỏ qua / xóa bản ghi cũ hơn 24 giờ (`TTL = 86_400_000` ms).

- [ ] **Step 2: Chạy test để xác nhận FAIL**
  ```bash
  pnpm --dir src/web vitest run src/features/storage/batch-kv.test.ts
  ```

- [ ] **Step 3: Triển khai `batch-kv.ts`**
  Tạo `src/web/src/features/storage/batch-kv.ts`:
  - Khởi tạo IndexedDB `peerdrop-kv`, object store `batch-sessions`.
  - Hàm `saveBatchSession(session: StoredBatchSession): Promise<void>`.
  - Hàm `getBatchSession(batchId: string): Promise<StoredBatchSession | null>`.
  - Hàm `markFileCompleted(batchId: string, fileIndex: number): Promise<void>`.
  - Hàm `cleanExpiredSessions(): Promise<void>`.

- [ ] **Step 4: Chạy test để xác nhận PASS**
  ```bash
  pnpm --dir src/web vitest run src/features/storage/batch-kv.test.ts
  ```

- [ ] **Step 5: Commit Task 3**
  ```bash
  git add src/web/src/features/storage/batch-kv.ts src/web/src/features/storage/batch-kv.test.ts
  git commit -m "feat(storage): implement IndexedDB batch session store with 24-hour TTL"
  ```

---

### Task 4: Giao thức & Cơ chế Resume Cấp độ File (`BATCH_RESUME`)

- [ ] **Step 1: Viết failing test cho `BATCH_RESUME` handshake**
  Cập nhật `src/web/src/features/transfer/batch-protocol.test.ts` & `batch-controller.test.ts`:
  - Test định dạng message `BATCH_RESUME`.
  - Test khi nhận `BATCH_RESUME`, Bên Gửi bỏ qua các file trong `completedIndices` và bắt đầu từ file chưa có.
  - Test Bên Nhận quét thư mục hoặc `batch-kv` để tạo `completedIndices`.

- [ ] **Step 2: Chạy test để xác nhận FAIL**
  ```bash
  pnpm --dir src/web vitest run src/features/transfer/batch-protocol.test.ts
  ```

- [ ] **Step 3: Triển khai `BATCH_RESUME` trong `batch-protocol.ts` và `batch-controller.ts`**
  - Thêm `BATCH_RESUME` vào `BatchMessage` union type trong `batch-protocol.ts`.
  - Trong `batch-controller.ts`: Xử lý message `BATCH_RESUME`, bỏ qua các file đã hoàn tất và dịch chuyển `currentIndex`.

- [ ] **Step 4: Chạy test để xác nhận PASS**
  ```bash
  pnpm --dir src/web vitest run src/features/transfer/batch-protocol.test.ts src/features/transfer/batch-controller.test.ts
  ```

- [ ] **Step 5: Commit Task 4**
  ```bash
  git add src/web/src/features/transfer/batch-protocol.ts src/web/src/features/transfer/batch-controller.ts src/web/src/features/transfer/batch-protocol.test.ts src/web/src/features/transfer/batch-controller.test.ts
  git commit -m "feat(transfer): implement file-boundary batch resume protocol and controller logic"
  ```

---

### Task 5: Tích hợp Dual-Engine vào `batch-transfer-session.ts` và `App.tsx`

- [ ] **Step 1: Viết test tích hợp cho Dual-Engine Session**
  Cập nhật `src/web/src/features/transfer/batch-controller.test.ts`:
  - Kiểm tra đường truyền khi có thư mục: gọi `DirectDiskStorage`.
  - Kiểm tra đường truyền khi không có thư mục (mobile): gọi `MemoryBlobStorage`.

- [ ] **Step 2: Cập nhật `batch-transfer-session.ts`**
  - Kết nối luồng nhận file trực tiếp với `DirectDiskStorage` hoặc `MemoryBlobStorage`.
  - Bỏ bước phụ thuộc vào `OpfsClient` cho các luồng batch transfer.

- [ ] **Step 3: Cập nhật `App.tsx`**
  - Kết nối `batch-kv` để phát hiện phiên dở dang khi reload trang.
  - Đảm bảo phiên truyền không đòi hỏi tạo file trung gian trong OPFS.

- [ ] **Step 4: Chạy kiểm thử toàn bộ `src/features/transfer`**
  ```bash
  pnpm --dir src/web vitest run src/features/transfer
  ```

- [ ] **Step 5: Commit Task 5**
  ```bash
  git add src/web/src/features/transfer/batch-transfer-session.ts src/web/src/App.tsx
  git commit -m "feat(transfer): integrate dual-engine storage into batch transfer sessions"
  ```

---

### Task 6: Tối giản UI — Xóa "Quản lý dữ liệu cục bộ" & Tích hợp Tiện ích VGO

- [ ] **Step 1: Cập nhật `HistoryPanel.tsx`**
  - Xóa bỏ khối `<details className="local-management">`.
  - Xóa các nút "Xác nhận đã lưu", "Xác nhận và xóa bản trong trình duyệt", "Kiểm tra dữ liệu".
  - Chỉ giữ lại giao diện thanh thông báo tiếp tục phiên dở dang (`local-resume`) khi có `unfinished` items.

- [ ] **Step 2: Cập nhật `BatchTransferPanel.tsx`**
  - Thêm cảnh báo RAM 500MB trước khi nhận trên thiết bị không có thư mục.
  - Thêm nút "👁️ Xem trước" trên từng dòng file đã hoàn thành (`stage === 'saved'`).
  - Thêm nút "📂 Mở thư mục" trên Desktop khi hoàn tất lô:
    ```typescript
    async function openDownloadFolder(dirHandle: FileSystemDirectoryHandle) {
      try {
        if ('showOpenFilePicker' in window) {
          await window.showOpenFilePicker({ startIn: dirHandle });
        }
      } catch {}
    }
    ```
  - Bổ sung hiệu ứng ăn mừng `confetti` khi hoàn thành 100% lô file.

- [ ] **Step 3: Chạy test unit cho UI**
  ```bash
  pnpm --dir src/web vitest run src/features/storage/HistoryPanel.test.tsx src/features/transfer/BatchTransferPanel.test.tsx
  ```

- [ ] **Step 4: Commit Task 6**
  ```bash
  git add src/web/src/features/storage/HistoryPanel.tsx src/web/src/features/transfer/BatchTransferPanel.tsx
  git commit -m "feat(ui): remove local data management accordion and add VGO folder reveal, media preview, confetti"
  ```

---

### Task 7: Xây dựng Bộ Kiểm thử End-to-End (E2E) Toàn diện cho Dual-Engine (`vgo-dual-engine.spec.ts`)

- [ ] **Step 1: Viết test E2E cho Direct Disk Streaming trên Desktop**
  Tạo `src/web/tests/e2e/vgo-dual-engine.spec.ts`:
  - Kịch bản `desktop_direct_disk_streaming_e2e`:
    - Ghép đôi Owner và Guest.
    - Owner gửi 2 file nhị phân (kèm SHA-256 xác thực).
    - Guest bấm *"Chấp nhận và chọn thư mục"*.
    - Xác thực file được ghi trực tiếp vào thư mục sandbox của Guest.
    - Kiểm tra `expectVerified` và `batch-stage` đạt `done`.
    - Kiểm tra DOM: Khối *"Quản lý dữ liệu cục bộ"* **HOÀN TOÀN BIẾN MẤT** (`toHaveCount(0)`).
    - Kiểm tra nút *"📂 Xem thư mục"* hiển thị trên giao diện sau khi hoàn tất.

- [ ] **Step 2: Viết test E2E cho Mobile RAM Blob Download Fallback & Cảnh báo 500MB**
  Thêm vào `vgo-dual-engine.spec.ts`:
  - Kịch bản `mobile_ram_blob_download_fallback_e2e`:
    - Giả lập môi trường không hỗ trợ `showDirectoryPicker`.
    - Gửi file mẫu, Guest bấm *"Chấp nhận và tải về"*.
    - Thu thập download qua Playwright download event (`collectDownload`).
    - Kiểm tra kích thước và hash SHA-256 của file tải về khớp 100% với file gốc.
  - Kịch bản `mobile_ram_exhaustion_warning_e2e`:
    - Gửi lô file có tổng dung lượng > 500MB.
    - Xác minh Guest hiển thị cảnh báo RAM trước khi bấm chấp nhận.

- [ ] **Step 3: Viết test E2E cho File-Boundary Batch Resume sau khi rớt mạng**
  Thêm vào `vgo-dual-engine.spec.ts`:
  - Kịch bản `file_boundary_batch_resume_after_disconnect_e2e`:
    - Gửi lô 3 file (`fileA.bin`, `fileB.bin`, `fileC.bin`).
    - `fileA.bin` truyền xong và được ghi thành công ra đĩa.
    - Mô phỏng ngắt WebRTC DataChannel khi đang truyền `fileB.bin`.
    - Kết nối lại DataChannel giữa 2 bên.
    - Guest gửi `BATCH_RESUME` chứa `completedIndices: [0]`.
    - Xác minh Owner **bỏ qua `fileA.bin`** và truyền ngay `fileB.bin` từ byte 0, tiếp theo là `fileC.bin`.
    - Toàn bộ 3 file đều được ghi đầy đủ và toàn vẹn ra đĩa.

- [ ] **Step 4: Viết test E2E cho Media Preview & Confetti trong Batch Row**
  Thêm vào `vgo-dual-engine.spec.ts`:
  - Kịch bản `media_preview_in_batch_row_e2e`:
    - Gửi ảnh PNG.
    - Sau khi hoàn tất, nút *"👁️ Xem"* xuất hiện trực tiếp ngay trên dòng của file đó trong danh sách batch.
    - Bấm *"👁️ Xem"* hiển thị `MediaPreviewModal` với ảnh preview chuẩn xác, không cần mở qua "Quản lý dữ liệu cục bộ".

- [ ] **Step 5: Chạy kiểm thử Playwright cho `vgo-dual-engine.spec.ts`**
  ```bash
  pnpm --dir src/web playwright test src/tests/e2e/vgo-dual-engine.spec.ts
  ```

- [ ] **Step 6: Commit Task 7**
  ```bash
  git add src/web/tests/e2e/vgo-dual-engine.spec.ts
  git commit -m "test(e2e): add comprehensive Playwright end-to-end tests for VGO dual-engine storage"
  ```

---

### Task 8: Cập nhật & Kiểm tra Toàn bộ Test Suite Hồi quy (Regression Test Suite)

- [ ] **Step 1: Cập nhật test harness `ui-transfer.ts`**
  - Trong `src/web/tests/harness/fixtures/ui-transfer.ts`:
    - Cập nhật hàm `openLocalFiles`: không còn dựa vào accordion cũ, bỏ qua nếu accordion đã bị xóa.
    - Cập nhật `acceptBatch`: hỗ trợ chọn sandbox directory cho direct stream hoặc mobile download.

- [ ] **Step 2: Cập nhật các test E2E cũ bị ảnh hưởng bởi việc xóa UI cũ**
  - `src/web/tests/e2e/transfer.spec.ts`: Bỏ bước click *"Xác nhận đã lưu"* thủ công vì file giờ đây đã tự động lưu ngay khi nhận.
  - `src/web/tests/e2e/export.spec.ts`: Cập nhật theo luồng Direct Disk Storage.
  - `src/web/tests/e2e/vgo-features.spec.ts`: Chuyển test `media_preview_modal_end_to_end` sang click nút preview trực tiếp trên batch row thay vì gọi `openLocalFiles`.

- [ ] **Step 3: Chạy toàn bộ Vitest unit test suite**
  ```bash
  pnpm --dir src/web test:unit
  ```
  Yêu cầu: 100% test unit PASS.

- [ ] **Step 4: Chạy toàn bộ Playwright E2E test suite**
  ```bash
  pnpm --dir src/web test:e2e
  ```
  Yêu cầu: Tất cả các specs E2E đều PASS.

- [ ] **Step 5: Chạy kiểm thử Server Tests (.NET)**
  ```bash
  dotnet test
  ```
  Yêu cầu: 73/73 tests .NET PASS.

- [ ] **Step 6: Commit Task 8**
  ```bash
  git add src/web/tests
  git commit -m "test: update regression test suite for VGO dual-engine architecture and verify all tests pass"
  ```

---

## Tiêu chí Nghiệm thu Cuối cùng (Final Verification)

1. `dotnet test` ➔ 73/73 tests PASS.
2. `pnpm --dir src/web vitest run` ➔ 100% unit tests PASS.
3. `pnpm --dir src/web playwright test` ➔ Tất cả các kịch bản E2E (kể cả kịch bản mới `vgo-dual-engine.spec.ts`) đều PASS.
4. Giao diện người dùng:
   - Hoàn toàn sạch bóng dòng chữ *"Quản lý dữ liệu cục bộ"* và các nút xác nhận thủ công.
   - Nhận trên Desktop: Chọn thư mục 1 lần ➔ file tự ghi thẳng ra ổ đĩa ➔ hoàn thành có pháo hoa và nút *"📂 Mở thư mục"*.
   - Nhận trên Mobile: Tự động tải về tuần tự; nếu lô > 500MB có cảnh báo RAM.
   - Resume: Khi kết nối lại sau đứt mạng, bên gửi tự động bỏ qua các file đã xong và truyền tiếp file còn thiếu từ byte 0.
