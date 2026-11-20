# Tài liệu thiết kế: Tinh giản UI trạng thái đã ghép đôi (Paired State UI Cleanup)

## 1. Bối cảnh & Vấn đề (Context & Problem)
Khi hai thiết bị kết nối thành công (`phase === 'paired'`), giao diện hiện tại xuất hiện nhiều yếu tố dư thừa, lặp lại thông tin và làm rối mắt người dùng:
1. **Lặp lại thông tin 3 lần:**
   - Huy hiệu `• Đã ghép đôi` ở thanh trạng thái trên cùng.
   - Khung notice tĩnh lớn `Hai thiết bị đã ghép đôi.` ở giữa.
   - Thẻ thiết bị đối tác `ConnectedPeerCard` (`Sinh • Đã kết nối (Wi-Fi/LAN)`).
2. **Lộ chi tiết kỹ thuật nội bộ (Leaky Abstraction):**
   - Dòng `• Đã kết nối điều phối` là trạng thái kết nối máy chủ báo hiệu (Signaling Server), người dùng cuối không cần biết khi hệ thống đang hoạt động bình thường.
3. **Trùng lặp hành động (Action Duplication):**
   - Xuất hiện cùng lúc 2 nút: `Đóng phiên` (trong `PairingPanel`) và `Ngắt kết nối` (trong `ConnectedPeerCard`), gây khó hiểu cho người dùng về sự khác nhau giữa hai nút.

---

## 2. Mục tiêu thiết kế (Design Goals)
* **Tối giản hoàn toàn (Clean UI):** Khi đã ghép đôi thành công, ẩn toàn bộ cụm `PairingPanel` hiển thị (banner tĩnh, `Đã ghép đôi`, `Đã kết nối điều phối`, nút `Đóng phiên` dư thừa).
* **Tập trung vào trải nghiệm cốt lõi (User-Centric):** Đưa `ConnectedPeerCard` (thẻ thiết bị đối tác) lên vị trí trên cùng, ngay dưới Header. Mọi hành động truyền nhận (văn bản/clipboard, kéo thả gửi file) được đẩy lên cao, dễ thao tác ngay lập tức.
* **Hợp nhất hành động kết thúc phiên:** Thẻ thiết bị `ConnectedPeerCard` giữ vai trò duy nhất:
  - Đối với Chủ phiên (Owner): Nút hành động hiển thị `Đóng phiên` (gọi hàm đóng phiên và dọn dẹp kết nối).
  - Đối với Khách (Guest): Nút hành động hiển thị `Ngắt kết nối`.
* **Bảo toàn 100% tương thích kiểm thử tự động (E2E Test Compatibility):**
  - Giữ lại các phần tử test ID trong DOM ẩn (`pair-status`, `control-status`) để các bài test Playwright không bị break.
  - Nút đóng phiên của Owner vẫn khớp selector `getByRole('button', { name: 'Đóng phiên' })` của test `session-isolation.spec.ts`.

---

## 3. Chi tiết thay đổi (Proposed Changes)

### 3.1. `PairingPanel.tsx`
* Khi `phase === 'paired'`:
  - Ẩn hiển thị trực quan phần `.status-line` (giữ lại các thẻ `span[data-testid="pair-status"]` và `small[data-testid="control-status"]` ẩn trong DOM với lớp CSS ẩn / `aria-hidden` hoặc thu nhỏ không chiếm không gian).
  - Xóa bỏ hoàn toàn phần tử banner notice: `{phase==='paired'&&<p className="notice">Hai thiết bị đã ghép đôi.</p>}`.
  - Bỏ nút `Đóng phiên` độc lập trong `PairingPanel` khi ở trạng thái ghép đôi, ủy quyền việc này cho `ConnectedPeerCard` hoặc nhận callback đóng phiên thông qua thuộc tính từ `App.tsx`.

### 3.2. `ConnectedPeerCard.tsx`
* Nhận biết vai trò `isOwner`:
  - Nếu `isOwner === true`: Nút hành động hiển thị nhãn **`Đóng phiên`** (hoặc nút bấm có `aria-label="Đóng phiên"`).
  - Nếu `isOwner === false`: Nút hành động hiển thị nhãn **`Ngắt kết nối`**.
* Cập nhật callback ngắt kết nối/đóng phiên:
  - Khi Owner bấm `Đóng phiên`: Gọi hàm đóng phiên toàn diện (vừa ngắt WebRTC P2P vừa gọi API đóng Session trên server, xóa session storage).
  - Khi Guest bấm `Ngắt kết nối`: Đóng WebRTC P2P và dọn dẹp state phiên của khách.

### 3.3. `App.tsx`
* Truyền hàm xử lý đóng phiên hoàn chỉnh (`closeSession`) xuống `ConnectedPeerCard` thông qua prop `onDisconnect` (hoặc prop chuyên biệt `onCloseSession`).
* Đảm bảo trạng thái chuyển đổi mượt mà giữa trạng thái `paired` và quay về trạng thái `idle` (sẵn sàng tạo phiên / quét mã) khi một trong hai bên kết thúc kết nối.

---

## 4. Kế hoạch kiểm thử (Testing & Verification)
1. **Kiểm thử giao diện thủ công (Visual & Manual Check):**
   - Khi ở trạng thái `idle` / `inviting` / `pending`: `PairingPanel` hiển thị đầy đủ mã QR, mã 5 ký tự, ô nhập mã, danh sách duyệt.
   - Khi đã chuyển sang `paired`:
     - Không còn banner `Hai thiết bị đã ghép đôi.`.
     - Không còn thanh `Đã ghép đôi` / `Đã kết nối điều phối` gây nhiễu.
     - Không còn 2 nút đóng/ngắt trùng nhau.
     - Owner thấy nút `Đóng phiên`, Guest thấy nút `Ngắt kết nối`.
2. **Kiểm thử tự động (E2E Regression Tests):**
   - Chạy toàn bộ test suites liên quan đến pairing và connection:
     - `pairing.spec.ts`
     - `session-isolation.spec.ts`
     - `connection.spec.ts`
     - `vgo-features.spec.ts`
   - Đảm bảo 100% test pass.
