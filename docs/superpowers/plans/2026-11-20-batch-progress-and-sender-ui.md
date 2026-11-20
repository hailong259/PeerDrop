# Batch Progress and Sender UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cải thiện UI gửi nhận nhiều file trên PeerDrop với cơ chế tiến trình kép (thanh tổng thể + thanh mini trên từng file), chuẩn hóa nhãn dành riêng cho bên gửi ("Đã gửi", ẩn "✓ Đã dọn dẹp"), sửa lỗi nút "Xem trước" ở bên gửi bằng cách đọc trực tiếp từ bộ nhớ, và bổ sung E2E test toàn diện bằng Playwright.

**Architecture:** Mở rộng `BatchController` để cung cấp API truy xuất đối tượng `File` gốc theo `transferId`. Nâng cấp `BatchTransferPanel` để tính toán dung lượng tích lũy của toàn bộ lượt truyền, hiển thị thanh tiến trình kép và điều chỉnh nhãn linh hoạt dựa trên `snapshot.direction`. Ẩn khối chi tiết trùng lặp ở đáy card khi đã hoàn tất lượt truyền.

**Architecture Diagram:**

```mermaid
graph TD
    subgraph "Sender (Bên Gửi)"
        U[User Files Selection] --> BC[BatchController.offer]
        BC --> BF[batch.files in RAM]
        BC --> |getFile transferId| PV[MediaPreviewModal]
        BC --> BP[BatchTransferPanel]
        BP --> OP[Overall Progress Bar: Completed / Total Bytes]
        BP --> MP[Per-file Mini Progress on active file]
        BP --> SL["Sender Labels: 'Đang gửi' / 'Đã gửi' (Không có 'Đã dọn dẹp')"]
    end

    subgraph "Receiver (Bên Nhận)"
        RC[BatchController.receive] --> OPFS[FileSystemDirectory / OPFS]
        RC --> BP2[BatchTransferPanel]
        BP2 --> RL["Receiver Labels: 'Đang lưu' / 'Đã lưu' + '✓ Đã dọn dẹp'"]
    end

    BC <== WebRTC DataChannel ==> RC
```

**Tech Stack:** React 18, TypeScript, Vite, Vitest, Playwright, Tailwind CSS / Custom CSS (`app.css`, `theme.css`).

---

### Task 1: Thêm phương thức `getFile(transferId: string)` trên `BatchController`

**Files:**
- Modify: `src/web/src/features/transfer/batch-controller.ts`
- Test: `src/web/src/features/transfer/batch-controller.test.ts`

- [ ] **Step 1: Viết test kiểm tra phương thức `getFile` trên `BatchController`**

Mở [src/web/src/features/transfer/batch-controller.test.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/batch-controller.test.ts) và thêm test case:

```typescript
test('getFile returns the File object by transferId for sender batch', async () => {
  const deps = createTestBatchDependencies();
  const controller = new BatchController(deps);
  const file1 = new File(['content1'], 'test1.txt', { type: 'text/plain' });
  const file2 = new File(['content2'], 'test2.png', { type: 'image/png' });
  
  await controller.offer([file1, file2]);
  const entries = controller.snapshot?.entries;
  expect(entries).toBeDefined();
  expect(entries!.length).toBe(2);

  const retrieved1 = controller.getFile(entries![0].transferId);
  const retrieved2 = controller.getFile(entries![1].transferId);
  const nonExistent = controller.getFile('invalid-id');

  expect(retrieved1).toBe(file1);
  expect(retrieved2).toBe(file2);
  expect(nonExistent).toBeUndefined();
});
```

- [ ] **Step 2: Chạy test để xác nhận test thất bại**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/batch-controller.test.ts`
Expected: FAIL với lỗi `controller.getFile is not a function`.

- [ ] **Step 3: Triển khai phương thức `getFile` trong `BatchController`**

Trong [src/web/src/features/transfer/batch-controller.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/batch-controller.ts), thêm phương thức công khai vào class `BatchController`:

```typescript
  getFile(transferId: string): File | undefined {
    if (!this.batch) return undefined;
    const index = this.batch.view.entries.findIndex(entry => entry.transferId === transferId);
    return index >= 0 ? this.batch.files[index] : undefined;
  }
```

- [ ] **Step 4: Chạy lại test để xác nhận test vượt qua**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/batch-controller.test.ts`
Expected: PASS toàn bộ các test.

- [ ] **Step 5: Commit thay đổi Task 1**

```bash
git add src/web/src/features/transfer/batch-controller.ts src/web/src/features/transfer/batch-controller.test.ts
git commit -m "feat(batch): add getFile method to BatchController for accessing original sender files"
```

---

### Task 2: Hỗ trợ `direction` trong `TransferPanel` để hiển thị nhãn gửi/nhận chuẩn

**Files:**
- Modify: `src/web/src/features/transfer/TransferPanel.tsx`
- Modify: `src/web/src/App.tsx`

- [ ] **Step 1: Cập nhật component `TransferPanel` nhận prop `direction`**

Trong [src/web/src/features/transfer/TransferPanel.tsx](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/TransferPanel.tsx):
- Thêm `direction?: 'send' | 'receive'` vào `interface Props`.
- Đổi nhãn `"Đã nhận:"` thành: `direction === 'send' ? 'Đã gửi: ' : 'Đã nhận: '`.
- Đổi nhãn `"Tốc độ nhận:"` thành: `direction === 'send' ? 'Tốc độ gửi: ' : 'Tốc độ nhận: '`.
- Khi `progress.stage === 'saved'` hoặc `'verified'`, nếu là bên gửi (`direction === 'send'`), hiển thị `"Đã gửi"` thay vì `"Đã lưu"`.

Diff dự kiến:
```diff
interface Props {
  controller:TransferController|null;
  resumeRequest:TransferRecord|null;
  progress:TransferProgress|null;
  fileName?:string;
+ direction?:'send'|'receive';
  canOffer:boolean;
  dataOpen:boolean;
  storageError:string;
  loading:boolean;
  onCancel:(keep:boolean)=>Promise<void>;
}
```

- [ ] **Step 2: Truyền `direction` từ `App.tsx` vào `TransferPanel`**

Trong [src/web/src/App.tsx](file:///d:/Long/Repos/PeerDrop/src/web/src/App.tsx#L285-L292):
Truyền `direction={visibleBatch?.direction ?? displayedFile?.direction}` vào `<TransferPanel ... />`.

- [ ] **Step 3: Chạy unit tests để xác nhận không lỗi biên dịch hoặc gãy test hiện tại**

Run: `npm test`
Expected: PASS toàn bộ 186 unit tests.

- [ ] **Step 4: Commit thay đổi Task 2**

```bash
git add src/web/src/features/transfer/TransferPanel.tsx src/web/src/App.tsx
git commit -m "feat(ui): support direction prop in TransferPanel for sender/receiver labels"
```

---

### Task 3: Cải thiện `BatchTransferPanel` (Tiến trình kép, Nhãn bên gửi, Sửa Xem trước, Ẩn khối đáy khi hoàn tất)

**Files:**
- Modify: `src/web/src/features/transfer/BatchTransferPanel.tsx`
- Modify: `src/web/src/app.css`
- Create: `src/web/src/features/transfer/batch-ui.test.tsx`

- [ ] **Step 1: Viết Unit Test cho `BatchTransferPanel` (TDD)**

Tạo file [src/web/src/features/transfer/batch-ui.test.tsx](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/batch-ui.test.tsx) để kiểm tra các hành vi:
1. Khi `snapshot.direction === 'send'` và `stage === 'done'`:
   - Hiển thị `"Đã gửi toàn bộ file"` thay vì `"Đã lưu toàn bộ file"`.
   - Dòng tóm tắt hiển thị `"X/Y file đã gửi"` thay vì `"X/Y file đã lưu"`.
   - Trên item hiển thị `"Đã gửi"` thay vì `"Đã lưu"`.
   - KHÔNG xuất hiện badge `"✓ Đã dọn dẹp"`.
2. Có thanh tiến trình tổng thể `<progress data-testid="batch-overall-progress">` với giá trị tính toán đúng theo tổng dung lượng.
3. Khi file ở trạng thái `transferring`, hiển thị thanh tiến trình mini `<progress data-testid="item-mini-progress">`.
4. Khi click nút "👁️ Xem trước" ở bên gửi:
   - Gọi `controller.getFile(entry.transferId)` và mở modal `MediaPreviewModal`.

- [ ] **Step 2: Chạy test để xác nhận test thất bại**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/batch-ui.test.tsx`
Expected: FAIL vì các tính năng trên chưa được triển khai.

- [ ] **Step 3: Thêm CSS cho tiến trình kép và giao diện mới**

Trong [src/web/src/app.css](file:///d:/Long/Repos/PeerDrop/src/web/src/app.css):
Thêm các class:
- `.overall-batch-progress`: Thanh tiến trình tổng thể full-width với góc bo và màu sắc gradient hiện đại.
- `.mini-progress-bar`: Thanh tiến trình mini mảnh (chiều cao 4-5px) bên dưới tên file trong item `batch-entries`.
- `.item-stage-sent`: Style cho badge `"Đã gửi"`.

- [ ] **Step 4: Cập nhật `BatchTransferPanel.tsx`**

1. **Phân biệt từ điển trạng thái theo vai trò:**
   ```typescript
   const senderStages: Record<BatchStage, string> = {
     ...stages,
     transferring: 'Đang gửi file',
     done: 'Đã gửi toàn bộ file'
   };
   const senderItems: Record<string, string> = {
     ...items,
     transferring: 'Đang gửi',
     saved: 'Đã gửi'
   };
   ```
2. **Tính toán thanh tiến trình tổng thể (Overall Progress):**
   ```typescript
   const totalBatchBytes = snapshot?.entries.reduce((acc, e) => acc + e.size, 0) ?? 0;
   const activeItemBytes = current?.progress?.bytesReceived ?? current?.progress?.bytesQueued ?? 0;
   const savedBytes = snapshot?.entries
     .filter(e => e.stage === 'saved')
     .reduce((acc, e) => acc + e.size, 0) ?? 0;
   const completedBytes = snapshot?.stage === 'done' ? totalBatchBytes : savedBytes + activeItemBytes;
   const overallPercent = totalBatchBytes > 0 ? Math.min(100, Math.round((completedBytes / totalBatchBytes) * 100)) : 0;
   ```
3. **Hiển thị tiến trình mini trên từng dòng file:**
   - Trong `snapshot.entries.map((entry, index) => ...)`:
     - Thêm thanh `<progress className="mini-progress-bar" value={pct} max={100} />` khi `entry.stage === 'transferring'`.
4. **Chuẩn hóa nhãn và badge:**
   - `snapshot.entries.filter(e => e.stage === 'saved').length}/{snapshot.entries.length} ${incoming ? 'file đã lưu' : 'file đã gửi'}`.
   - Badge "✓ Đã dọn dẹp": `{incoming && entry.stage === 'saved' && <span className="auto-cleaned-badge">✓ Đã dọn dẹp</span>}`.
5. **Sửa tính năng Xem trước (`openPreview`):**
   ```typescript
   async function openPreview(entry: BatchItem) {
     try {
       if (incoming) {
         const dir = controller?.currentDirectory;
         if (dir) {
           const handle = await dir.getFileHandle(entry.savedFileName ?? entry.name);
           const file = await handle.getFile();
           setPreview({ file, name: entry.savedFileName ?? entry.name, mimeType: file.type || '' });
         }
       } else {
         const file = controller?.getFile?.(entry.transferId);
         if (file) {
           setPreview({ file, name: file.name, mimeType: file.type || '' });
         }
       }
     } catch {}
   }
   ```
6. **Ẩn khối đáy trùng lặp khi lượt gửi đã kết thúc:**
   - Khi `snapshot.stage === 'done'` (hoặc khi đang hiển thị tiến trình batch đầy đủ), ẩn phần `children` (TransferPanel) hoặc bao bọc với điều kiện phù hợp, không để hiển thị dòng `"Đã lưu 4 MiB / 4 MiB"` thừa ở dưới.

- [ ] **Step 5: Chạy unit tests để xác nhận test vượt qua**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/batch-ui.test.tsx`
Expected: PASS toàn bộ các test.

- [ ] **Step 6: Chạy toàn bộ unit test suite**

Run: `npm test`
Expected: Tất cả các file test (35 file test) đều PASS.

- [ ] **Step 7: Commit thay đổi Task 3**

```bash
git add src/web/src/features/transfer/BatchTransferPanel.tsx src/web/src/app.css src/web/src/features/transfer/batch-ui.test.tsx
git commit -m "feat(ui): implement dual progress bar, sender-specific labels, and memory preview in BatchTransferPanel"
```

---

### Task 4: Viết E2E Test Playwright kiểm chứng toàn bộ UI mới

**Files:**
- Create: `src/web/tests/e2e/batch-sender-ui.spec.ts`

- [ ] **Step 1: Viết test Playwright `batch-sender-ui.spec.ts`**

Tạo file [src/web/tests/e2e/batch-sender-ui.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/batch-sender-ui.spec.ts):
- Tạo 2 file fixture: 1 file ảnh `sample_photo.jpg` (mime `image/jpeg`), 1 file tài liệu `doc.txt`.
- Ghép đôi 2 peer (`owner` và `guest`).
- Bên gửi (`owner`) tải lên 2 file và bấm Gửi.
- Kiểm tra bên gửi:
  1. Trong lúc truyền:
     - Header hiển thị `"Đang gửi file"`.
     - Xuất hiện thanh tiến trình tổng thể `data-testid="batch-overall-progress"`.
     - File đang gửi có thanh mini progress `data-testid="item-mini-progress"`.
  2. Sau khi truyền xong (`data-stage="done"`):
     - Header hiển thị `"Đã gửi toàn bộ file"`.
     - Dòng tóm tắt hiển thị `"2/2 file đã gửi"`.
     - Item hiển thị nhãn `"Đã gửi"`.
     - Tuyệt đối **không tồn tại** badge `"✓ Đã dọn dẹp"` trên máy bên gửi.
     - Dưới đáy **không còn** khối `"Đã lưu · Đã nhận"`.
     - Nút `"👁️ Xem trước"` hiển thị trên file ảnh.
     - Bấm nút `"👁️ Xem trước"`: Modal xem trước xuất hiện (`.media-preview-dialog` hoặc modal preview) và render hình ảnh thành công!
- Kiểm tra bên nhận (`guest`):
  - Hiển thị `"2/2 file đã lưu"`.
  - Có badge `"✓ Đã dọn dẹp"`.

- [ ] **Step 2: Chạy test Playwright E2E để xác minh**

Run: `npx playwright test src/web/tests/e2e/batch-sender-ui.spec.ts`
Expected: PASS.

- [ ] **Step 3: Chạy lại các bài E2E test batch hiện có**

Run: `npx playwright test src/web/tests/e2e/batch-workflows.spec.ts src/web/tests/e2e/focused-transfer-ui.spec.ts`
Expected: PASS.

- [ ] **Step 4: Commit thay đổi Task 4**

```bash
git add src/web/tests/e2e/batch-sender-ui.spec.ts
git commit -m "test(e2e): add end-to-end test for batch dual progress, sender labels, and preview"
```

---

### Task 5: Kiểm chứng tổng thể và hoàn tất

**Files:** Toàn bộ repository

- [ ] **Step 1: Chạy toàn bộ Unit Tests**
Run: `npm test`
Expected: PASS 100%.

- [ ] **Step 2: Chạy build production web client**
Run: `npm run build --workspace @peerdrop/web`
Expected: Build thành công không có cảnh báo TypeScript hay cú pháp nào.

- [ ] **Step 3: Kiểm tra git status và commit cuối**
Run: `git status`
Expected: Working tree clean.
