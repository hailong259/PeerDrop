# VGO Dual-Engine Storage & UI Simplification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thay thế hoàn toàn cơ chế lưu trữ OPFS phức tạp của PeerDrop bằng kiến trúc lưu trữ kép (Dual-Engine) giống 100% VGO QuickClip Pro: ghi trực tiếp xuống ổ đĩa trên Desktop, gom trong RAM trên Mobile/Safari (với cảnh báo RAM 500MB), resume ở cấp độ file qua IndexedDB TTL 24h, và loại bỏ hoàn toàn giao diện kỹ thuật "Quản lý dữ liệu cục bộ".

**Architecture:** 
1. **Desktop Engine (`direct-disk-storage.ts`):** Nhận `FileSystemDirectoryHandle`, tạo file trực tiếp và stream các chunk vào `FileSystemWritableFileStream`, flush mỗi 8MB, hoàn toàn không lưu file tạm vào OPFS hay IndexedDB.
2. **Mobile Engine (`memory-blob-storage.ts`):** Gom các chunk vào RAM (`Uint8Array[]`), tự động tạo `Blob` và kích hoạt tải xuống tuần tự qua thẻ `<a>`. Có cảnh báo giới hạn 500MB (`RAM_WARN_THRESHOLD`).
3. **Session Persistence & Resume (`batch-kv.ts`):** Lưu metadata lượt gửi vào IndexedDB `peerdrop-kv` với TTL 24h. Bắt tay resume qua thông điệp `BATCH_RESUME` chứa danh sách `completedIndices`, người gửi tự động bỏ qua file đã xong và truyền tiếp file còn thiếu từ byte 0.
4. **UI Streamlining:** Xóa bỏ khối `<details className="local-management">` ("Quản lý dữ liệu cục bộ"), gắn nút "👁️ Xem trước" và "📂 Mở thư mục" trực tiếp trên danh sách file `BatchTransferPanel`.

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
- **Chỉnh sửa:**
  - `src/web/src/features/transfer/batch-protocol.ts`: Thêm định nghĩa message `BATCH_RESUME`.
  - `src/web/src/features/transfer/batch-controller.ts`: Tích hợp resume theo danh sách file hoàn tất (`completedIndices`), chuyển giao lưu trực tiếp.
  - `src/web/src/features/transfer/batch-transfer-session.ts`: Kết nối dual-engine vào phiên truyền batch.
  - `src/web/src/features/storage/HistoryPanel.tsx`: Xóa khối `<details className="local-management">`.
  - `src/web/src/features/transfer/BatchTransferPanel.tsx`: Tích hợp cảnh báo RAM 500MB, nút "📂 Mở thư mục", nút "👁️ Xem trước" và pháo hoa ăn mừng `confetti`.
  - `src/web/src/App.tsx`: Khởi tạo dual-engine lưu trữ thay thế cho luồng OPFS bắt buộc.

---

## Tasks

### Task 1: Direct Disk Streaming Engine (`direct-disk-storage.ts`)

- [ ] **Step 1: Viết failing test cho `DirectDiskStorage`**
  Tạo `src/web/src/features/storage/direct-disk-storage.test.ts`:
  - Test ghi tuần tự các chunk nhị phân vào mock `FileSystemWritableFileStream`.
  - Test tự động flush mỗi khi tích lũy đủ 8 MiB (`FLUSH_SIZE`).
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
  - Test cảnh báo `RAM_WARN_THRESHOLD = 524_288_000` (500 MB).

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

- [ ] **Step 3: Cập nhật các bài test E2E / Unit bị ảnh hưởng bởi việc xóa UI cũ**
  - Cập nhật `src/web/tests/e2e/export.spec.ts`, `transfer.spec.ts` để kiểm tra luồng nhận trực tiếp thay vì bấm nút "Xác nhận đã lưu" thủ công.

- [ ] **Step 4: Chạy toàn bộ test suite frontend**
  ```bash
  pnpm --dir src/web vitest run
  ```

- [ ] **Step 5: Commit Task 6**
  ```bash
  git add src/web/src/features/storage/HistoryPanel.tsx src/web/src/features/transfer/BatchTransferPanel.tsx src/web/tests
  git commit -m "feat(ui): remove local data management accordion and add VGO folder reveal, media preview, confetti"
  ```

---

## Tiêu chí Nghiệm thu Cuối cùng (Final Verification)

1. `pnpm --dir src/web vitest run` ➔ Tất cả các unit test đều PASS.
2. Không còn bất kỳ đoạn text *"Quản lý dữ liệu cục bộ"* hay các nút xác nhận thủ công nào trên UI.
3. Trên Desktop: Chọn thư mục 1 lần lúc nhận ➔ file tự ghi thẳng ra ổ đĩa ➔ hoàn tất có pháo hoa và nút *"📂 Mở thư mục"*.
4. Trên Mobile: Nhận tự động tải về qua thẻ `<a>` tải tuần tự; nếu lô > 500MB có cảnh báo RAM.
5. Resume: Khi ngắt mạng giữa chừng, kết nối lại sẽ tự động đối soát và truyền tiếp từ file chưa xong, không truyền lại file đã lưu.
