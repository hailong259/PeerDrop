# PeerDrop · Cải thiện UI Tiến trình gửi nhận nhiều file và Trải nghiệm Bên gửi

## 1. Mục tiêu

Nâng cấp trải nghiệm người dùng trên giao diện PeerDrop khi gửi và nhận file, tập trung vào hai điểm chính:
1. **Tiến trình gửi nhận nhiều file (Dual Progress Bar):** Hiển thị trực quan cả thanh tiến trình tổng thể của toàn bộ lượt gửi/nhận (dung lượng tích lũy & số lượng file) lẫn thanh tiến trình chi tiết trên từng dòng file đang truyền. Khắc phục tình trạng thanh tiến trình chỉ hiển thị ở file sau cùng.
2. **Chuẩn hóa giao diện bên gửi (Sender UI Alignment & Fix Preview):** Phân tách rõ ràng ngữ cảnh bên gửi (`send`) so với bên nhận (`receive`), hiển thị đúng các nhãn trạng thái ("Đã gửi", "Đang gửi", "Đã gửi toàn bộ file"), loại bỏ badge không phù hợp ("✓ Đã dọn dẹp"), và sửa lỗi nút "Xem trước" (Preview) ở bên gửi để xem được nội dung file gốc trực tiếp từ bộ nhớ.

---

## 2. Hiện trạng & Phân tích nguyên nhân kỹ thuật

### 2.1. Thanh tiến trình chỉ thể hiện ở file sau cùng
* **Hiện trạng:** Trong `App.tsx`, component `TransferPanel` chỉ nhận `progress` của file đơn lẻ đang được truyền (`currentFile` / `transferId`).
* **Nguyên nhân:** Khi gửi một lượt nhiều file (batch transfer), mỗi file lần lượt được truyền qua WebRTC. Khi file $N-1$ hoàn tất, file $N$ bắt đầu và ghi đè `progress`. Khi toàn bộ lượt kết thúc, `progress` dừng lại ở giá trị của file cuối cùng (100%).
* **Hạn chế:** Người dùng không nắm được tổng thể cả đợt đã gửi/nhận được bao nhiêu phần trăm dung lượng, và các file trong danh sách không có tiến trình trực quan riêng khi đang chạy.

### 2.2. Nhãn bên gửi bị nhầm lẫn với bên nhận & Nút "Xem trước" không hoạt động
* **Hiện trạng:**
  - Tiêu đề trạng thái hiển thị "Đã lưu toàn bộ file" ngay cả trên máy người gửi.
  - Tóm tắt hiển thị "1/1 file đã lưu".
  - Dòng file hiển thị nhãn "Đã lưu", kèm badge "✓ Đã dọn dẹp".
  - Khu vực thông số hiển thị "Đã nhận: 4 MiB / 4 MiB", "Tốc độ nhận".
  - Nút "👁️ Xem trước" bấm vào không có bất kỳ phản hồi nào.
* **Nguyên nhân:**
  - `BatchTransferPanel` và `TransferPanel` dùng chung một bộ từ điển nhãn (`items`, `stages`, `labels`) cố định theo ngữ cảnh nhận file mà không rẽ nhánh theo `direction === 'send'`. Badge "✓ Đã dọn dẹp" (dọn dẹp OPFS) vốn chỉ áp dụng cho máy nhận.
  - Hàm `openPreview(entry)` trong `BatchTransferPanel` tìm file qua `controller?.currentDirectory.getFileHandle(...)`. Thư mục `currentDirectory` (`FileSystemDirectoryHandle`) chỉ được chọn và lưu ở máy nhận. Ở máy gửi, biến này là `undefined`, khiến khối lệnh rơi vào `catch` âm thầm mà không hiển thị xem trước, dù máy gửi đang nắm giữ trực tiếp danh sách `File` gốc trong RAM.

---

## 3. Thiết kế chi tiết

### 3.1. Kiến trúc Thanh tiến trình kép (Dual Progress Bar)

#### A. Thanh tiến trình tổng thể (Overall Batch Progress)
* **Vị trí:** Đặt ngay dưới dòng `batch-summary` trong `BatchTransferPanel`.
* **Công thức tính toán:**
  $$\text{completedBytes} = \sum_{i \in \text{saved}} \text{size}_i + (\text{currentProgress.bytesReceived} \text{ hoặc } \text{bytesQueued})$$
  $$\text{totalBytes} = \sum_{i \in \text{entries}} \text{size}_i$$
  $$\text{overallPercent} = \begin{cases} 
  100\% & \text{khi stage } = \text{'done'} \\
  \min\left(100, \frac{\text{completedBytes}}{\text{totalBytes}} \times 100\right) & \text{khi } \text{totalBytes} > 0 \\
  0\% & \text{trường hợp khác}
  \end{cases}$$
* **Hiển thị:**
  - Tóm tắt: `2/5 file đã gửi · 15.2 MiB / 40.0 MiB (38%)` (hoặc `... file đã lưu` nếu là bên nhận).
  - Thanh `<progress className="overall-batch-progress" value={overallPercent} max={100} />` trải dài theo chiều ngang của card, thể hiện tiến độ liên tục của toàn bộ lượt.

#### B. Thanh tiến trình chi tiết trên từng dòng file (Per-item Mini Progress)
* **Vị trí:** Trong từng item thẻ `<li>` của `ol.batch-entries`.
* **Trạng thái từng file:**
  - **File đang truyền (`transferring`):**
    - Hiển thị thanh tiến trình mini (chiều cao 4px, góc bo nhẹ) ngay dưới tên file và dung lượng.
    - Cập nhật tỷ lệ % theo thời gian thực từ `entry.progress` hoặc `currentProgress`.
    - Hiển thị text tiến độ nhỏ: ví dụ `65% · 2.6 MiB / 4.0 MiB`.
  - **File đã hoàn tất (`saved`):**
    - Trạng thái hiển thị dải màu xanh hoàn tất hoặc icon xác nhận `✓`.
  - **File đang chờ (`queued`):**
    - Thanh mini ẩn hoặc ở mức 0%, màu xám nhạt thể hiện đang trong hàng đợi.
  - **File gặp lỗi (`failed`):**
    - Thanh chuyển sang màu đỏ cảnh báo.

#### C. Lược bỏ khối đáy TransferPanel khi truyền batch
* **Quyết định thiết kế:** Khối `TransferPanel` ở đáy card sẽ được **ẩn hoàn toàn** trong quá trình truyền batch:
  - Thanh tiến trình tổng thể ở trên và thanh tiến trình mini trên từng dòng file đã cung cấp đầy đủ thông tin trực quan cho người dùng.
  - Thông số Tốc độ (Speed) và thời gian còn lại (ETA) được tích hợp gọn gàng ngay cạnh thanh tiến trình tổng thể ở trên (ví dụ: `18.4 MiB/s · Còn 5s`).
  - Nút "✕ Hủy lượt gửi" được đưa lên tiêu đề của danh sách file, giúp thao tác trực quan và tiện dụng.
  - Khi hoàn tất toàn bộ lượt gửi (`done`), khối đáy hoàn toàn biến mất, giao diện chỉ hiển thị danh sách file đã gửi kèm nút "👁️ Xem trước" sạch sẽ, giải quyết triệt để vấn đề thanh tiến trình bị kẹt ở file sau cùng.

---

### 3.2. Chuẩn hóa giao diện Bên Gửi (Sender UI Alignment)

Tách biệt từ điển trạng thái dựa vào `isIncoming = snapshot.direction === 'receive'` (hoặc prop `direction === 'receive'`):

| Thành phần giao diện | Bên Nhận (`incoming = true`) | Bên Gửi (`incoming = false`) |
| :--- | :--- | :--- |
| **Tiêu đề card** | `Nhận file` | `Gửi file` |
| **Trạng thái chung (`batch-state`)** | `Đang truyền file` / `Đã lưu toàn bộ file` | `Đang gửi file` / `Đã gửi toàn bộ file` |
| **Dòng tóm tắt (`batch-summary`)** | `X/Y file đã lưu` | `X/Y file đã gửi` |
| **Trạng thái từng file (`item-stage`)** | `Đang lưu` / `Đã lưu` | `Đang gửi` / `Đã gửi` |
| **Badge dọn dẹp bộ nhớ tạm** | `✓ Đã dọn dẹp` (khi đã dọn dẹp OPFS) | **Ẩn hoàn toàn** (không hiển thị) |
| **Bộ đếm tiến trình (`TransferPanel`)** | `Đã nhận: X / Y` | `Đã gửi: X / Y` |
| **Tốc độ truyền (`TransferPanel`)** | `Tốc độ nhận: Z/s` | `Tốc độ gửi: Z/s` |

---

### 3.3. Sửa tính năng Xem trước (Preview) ở Bên Gửi

#### A. Truy xuất File gốc ở Bên Gửi
* Trong lớp `BatchController` (`batch-controller.ts`):
  - Thuộc tính `batch.files: readonly File[]` đã lưu trữ đầy đủ các đối tượng `File` của trình duyệt khi người gửi bắt đầu gửi (`offer(files)`).
  - Thêm phương thức công khai:
    ```typescript
    getFile(transferId: string): File | undefined {
      if (!this.batch) return undefined;
      const index = this.batch.view.entries.findIndex(e => e.transferId === transferId);
      return index >= 0 ? this.batch.files[index] : undefined;
    }
    ```

#### B. Xử lý mở xem trước trong `BatchTransferPanel.tsx`
* Cập nhật hàm `openPreview(entry: BatchItem)`:
  ```typescript
  async function openPreview(entry: BatchItem) {
    try {
      if (incoming) {
        // Bên nhận: đọc từ thư mục người dùng đã chọn hoặc OPFS
        const dir = controller?.currentDirectory;
        if (dir) {
          const handle = await dir.getFileHandle(entry.savedFileName ?? entry.name);
          const file = await handle.getFile();
          setPreview({ file, name: entry.savedFileName ?? entry.name, mimeType: file.type || '' });
        }
      } else {
        // Bên gửi: lấy trực tiếp File gốc từ BatchController
        const file = controller?.getFile(entry.transferId);
        if (file) {
          setPreview({ file, name: file.name, mimeType: file.type || '' });
        }
      }
    } catch {
      // Bắt lỗi nhẹ nhàng nếu file không còn khả dụng
    }
  }
  ```
* Nút "👁️ Xem trước" tiếp tục dùng điều kiện `canPreviewMedia('', entry.name)` để chỉ hiển thị cho các tệp đa phương tiện, tài liệu hỗ trợ (ảnh, video, audio, text, PDF).
* Khi kích hoạt, `MediaPreviewModal` sẽ render trực tiếp nội dung qua URL object của file gốc mà không gặp bất kỳ lỗi filesystem nào.

---

## 4. Xử lý trường hợp ngoại lệ (Edge Cases)

1. **Gửi file có kích thước 0 byte hoặc danh sách rỗng:**
   - Hệ thống lọc tiền kiểm `filterZeroByteCloudFiles` đã được kích hoạt, các file không hợp lệ được báo lỗi trước khi tạo batch.
2. **Một file trong batch gặp lỗi (`failed`):**
   - Thanh tiến trình mini của file đó chuyển sang trạng thái lỗi (màu đỏ).
   - Thanh tiến trình tổng thể vẫn phản ánh chính xác lượng bytes thực tế đã truyền được của các file thành công.
3. **Thu hồi / hủy lượt truyền giữa chừng:**
   - Khi bấm "Dừng lượt gửi" hoặc đối phương hủy, tiến trình tổng thể dừng lại ở tỷ lệ hiện tại, nhãn hiển thị trạng thái đã hủy rõ ràng.
4. **File gửi không có MIME type chuẩn:**
   - `MediaPreviewModal` có cơ chế nhận diện qua phần đuôi mở rộng file (`.jpg`, `.png`, `.mp4`, `.pdf`, `.txt`,...), đảm bảo xem trước chính xác.

---

## 5. Kế hoạch Kiểm chứng & Test

1. **Unit Tests (Vitest):**
   - Test phương thức `controller.getFile(transferId)` trên `BatchController`: trả về đúng instance `File` tương ứng với `transferId`.
   - Test component `BatchTransferPanel`:
     - Render đúng nhãn bên gửi khi `direction = 'send'`: "Đã gửi", "X/Y file đã gửi", không xuất hiện chữ "Đã lưu" hoặc badge "✓ Đã dọn dẹp".
     - Kiểm tra thanh tiến trình tổng thể `overall-batch-progress` tính toán đúng tỷ lệ phần trăm theo tổng dung lượng.
     - Kiểm tra thanh tiến trình mini hiển thị đúng khi file ở stage `transferring`.
     - Kiểm tra nút "Xem trước" kích hoạt modal với đúng đối tượng `File` khi là bên gửi.
   - Test component `TransferPanel`:
     - Hiển thị đúng nhãn `"Đã gửi"` / `"Tốc độ gửi"` khi truyền prop `direction="send"`.
2. **Regression Testing:**
   - Chạy toàn bộ 186 unit tests hiện có để đảm bảo không hồi quy bất kỳ tính năng truyền nhận nào.
