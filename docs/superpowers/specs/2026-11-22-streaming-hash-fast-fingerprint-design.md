# Thiết kế Kỹ thuật: Streaming Hash On-the-Fly & Fast Fingerprint cho PeerDrop

## 1. Bối cảnh & Vấn đề (Context & Problem)
Trong kiến trúc PeerDrop MVP ban đầu, trước khi truyền file, bên gửi (Sender) phải chạy băm SHA-256 toàn bộ file (`fullFileSha256`) trong Web Worker để đưa vào `FileManifest`.

Cách tiếp cận này dẫn tới các vấn đề lớn:
1. **Nghẽn trải nghiệm khởi tạo (High TTFB):** Với file dung lượng lớn (5GB – 50GB), người gửi phải đợi từ 30 giây đến vài phút để băm xong file mới phát được `FILE_OFFER`.
2. **Lãng phí I/O ổ đĩa kép (Double Read/Double Verify):**
   - Sender đọc toàn bộ file lần 1 để băm, sau đó đọc lại lần 2 để gửi.
   - Receiver ghi toàn bộ các block xuống OPFS, sau đó khi nhận `FILE_END` lại phải mở file đọc lại toàn bộ lần nữa từ OPFS để chạy `storage.verify()`.
3. **Dư thừa kiểm tra toàn vẹn:** WebRTC DataChannel đã chạy trên SCTP over DTLS (được bảo vệ toàn vẹn bằng AEAD), đồng thời PeerDrop đã có `BLOCK_BEGIN { sha256 }` kiểm tra từng block 1MB trước khi ghi vào đĩa.

---

## 2. Mục tiêu Thiết kế (Design Goals)
* **Khởi tạo tức thì (Zero TTFB):** Sender phát `FILE_OFFER` trong $< 10\text{ms}$ sau khi chọn file.
* **Đọc đĩa 1 lần duy nhất (Single-Pass Read):** Sender chỉ đọc file một lần duy nhất: vừa cắt block gửi mạng, vừa nạp vào bộ băm lũy kế.
* **Xác thực 0-IO ở Receiver:** Receiver vừa nhận block vừa nạp vào bộ băm lũy kế. Khi nhận `FILE_END`, đối chiếu hash tức thì mà không cần đọc lại đĩa OPFS.
* **Fast Fingerprint cho Resume:** Định danh file nguồn tức thì ($< 3\text{ms}$) bằng vân tay kết hợp (1MB đầu + 1MB cuối + metadata) thay cho `fullFileSha256`.
* **Dual-Track Resume:** Khi tiếp tục file bị đứt, Sender vừa gửi tiếp các block còn thiếu vừa chạy luồng ngầm băm phần prefix, đảm bảo `FILE_END` luôn có `fullFileSha256` chuẩn 100%.

---

## 3. Kiến trúc Chi tiết (Architecture Details)

### 3.1. Fast Fingerprint Specification
Thuật toán sinh vân tay nhanh:
* Đầu vào: `file: File | Blob`, `name: string`, `size: number`, `lastModified: number`.
* Logic:
  - Nếu `size <= 2 * 1048576` (<= 2MB):
    - Đọc toàn bộ nội dung file.
    - `fastFingerprint = sha256(metadataBytes + fileBytes)`.
  - Nếu `size > 2 * 1048576`:
    - Đọc 1MB đầu: `head = file.slice(0, 1048576)`.
    - Đọc 1MB cuối: `tail = file.slice(size - 1048576, size)`.
    - `fastFingerprint = sha256(metadataBytes + headBytes + tailBytes)`.
* `metadataBytes`: Chuỗi UTF-8 mã hóa `name + "\0" + size + "\0" + lastModified + "\0"`.
* Thời gian tính: $< 3\text{ms}$ trong môi trường trình duyệt.

### 3.2. Cấu trúc Giao thức (Protocol Changes)
1. **`FileManifest`**:
   ```typescript
   export interface FileManifest {
     protocolVersion: 2;
     transferId: string;
     size: number;
     fastFingerprint: string;
     integrityBlockSize: 1048576;
     name: string;
     mimeType: string;
     lastModified: number;
     fullFileSha256?: string; // Optional lúc đầu, cập nhật sau khi verified
   }
   ```
2. **`FILE_END` Message**:
   ```typescript
   export type ControlMessage =
     | ...
     | (FileIdentity & { type: 'FILE_END'; fullFileSha256: string });
   ```
3. **`FILE_OFFER` & `RESUME_OFFER`**:
   Mang `FileManifest` chứa `fastFingerprint`.

### 3.3. Luồng Truyền Streaming Hash (Normal Flow)
1. Sender gọi `prepareFastManifest(file)`: Hoàn tất trong $< 5\text{ms}$, tạo `transferId` và `fastFingerprint`.
2. Sender gửi `FILE_OFFER`.
3. Receiver chấp thuận (`FILE_ACCEPT`). Receiver khởi tạo `receiverHasher = sha256.create()`.
4. Sender khởi tạo `senderHasher = sha256.create()`.
5. Vòng lặp truyền:
   - Sender đọc 1MB block từ đĩa.
   - `senderHasher.update(blockBytes)`.
   - Tính SHA-256 block và gửi `BLOCK_BEGIN { sha256 }` + DATA + `BLOCK_END`.
   - Receiver nhận block, ghi vào OPFS, đồng thời `receiverHasher.update(blockBytes)`.
6. Kết thúc truyền:
   - Sender hoàn thành: `const fullFileSha256 = bytesToHex(senderHasher.digest())`.
   - Sender gửi `FILE_END { fullFileSha256 }`.
   - Receiver so sánh `bytesToHex(receiverHasher.digest()) === message.fullFileSha256`:
     - Nếu khớp: Receiver gọi `storage.setVerified(id, fullFileSha256)`. Không cần đọc lại OPFS!
     - Gửi `FILE_VERIFIED` về cho Sender.

### 3.4. Luồng Resume (Dual-Track Flow)
1. Khi phiên bị đứt tại `durableOffset`:
   - Receiver có `durableOffset` và `fastFingerprint` trong journal IndexedDB.
   - Receiver gửi `RESUME_OFFER { durableOffset, manifest }`.
2. Sender nhận `RESUME_OFFER`:
   - Hiển thị chọn lại file nguồn.
   - Sender kiểm tra: `computeFastFingerprint(file) === manifest.fastFingerprint` ($< 3\text{ms}$).
   - Nếu không khớp: Báo lỗi `SOURCE_MISMATCH` ngay tức khắc.
   - Nếu khớp: Gửi `RESUME_ACCEPT`.
3. Dual-track hashing:
   - **Track 1 (Mạng):** Sender nhảy đến `durableOffset`, bắt đầu đọc từ `durableOffset` đến cuối file, gửi các block còn thiếu qua DataChannel và nạp vào `tailHasher = sha256.create()`.
   - **Track 2 (Worker ngầm):** Web Worker đọc tuần tự phần prefix từ $0 \rightarrow \text{durableOffset}$ từ ổ đĩa cục bộ vào `headHasher = sha256.create()`.
   - Vì tốc độ đọc ổ đĩa cục bộ vượt xa tốc độ mạng P2P, Track 2 sẽ hoàn tất trước Track 1 rất lâu.
   - Khi Track 1 gửi xong block cuối, sender kết hợp (hoặc worker nối tiếp nạp nốt phần tail) để hoàn thiện `fullFileSha256` chính xác 100% của toàn bộ file và gửi qua `FILE_END`.
4. Phía Receiver khi Resume:
   - Nếu Receiver chưa reload trang: Vẫn giữ `receiverHasher` lũy kế từ trước, tiếp tục nạp các block mới nhận.
   - Nếu Receiver đã reload trang (mất in-memory hasher): Khi nhận `FILE_END`, Receiver gọi `storage.verify(id, expectedFullSha256)` đọc lại từ OPFS để xác thực toàn vẹn.

---

## 4. Kế hoạch Kiểm thử & Đo lường (Testing & Verification Strategy)

### 4.1. Unit Tests
* `tests/unit/fast-fingerprint.test.ts`:
  - Kiểm tra file rỗng (0 bytes).
  - Kiểm tra file nhỏ (< 1MB), file vừa (1.5MB), file lớn (> 5MB).
  - Kiểm tra tính phân biệt: Sửa 1 byte ở đầu file, ở giữa file, hoặc ở cuối file đều làm thay đổi `fastFingerprint`.
  - Benchmark thời gian: Khẳng định thời gian tính $< 5\text{ms}$ với kích thước bất kỳ.
* `tests/unit/streaming-hasher.test.ts`:
  - Khẳng định hash lũy kế theo block cho kết quả giống hệt SHA-256 chuẩn của Node.js / WebCrypto.
* `tests/unit/protocol.test.ts`:
  - Validate schema của `FILE_OFFER`, `FILE_END`, `RESUME_OFFER` theo `protocolVersion: 2`.

### 4.2. Integration Tests
* `tests/integration/streaming-transfer.integration.spec.ts`:
  - Khởi tạo transfer: Đo thời gian từ lúc gọi `offer()` đến lúc gửi `FILE_OFFER` qua DataChannel ($< 15\text{ms}$).
  - Truyền hoàn tất file và xác minh `FILE_VERIFIED` thành công mà không kích hoạt thao tác đọc lại file ở receiver.
* `tests/integration/dual-track-resume.integration.spec.ts`:
  - Gián đoạn tại 30%, kích hoạt resume.
  - Sender kiểm tra nguồn bằng fast fingerprint và chạy song song prefix worker.
  - Sau khi resume thành công, kiểm tra hash của file nhận được trong OPFS khớp 100% với file gốc.
  - Test từ chối nguồn sai: Cố tình truyền file khác khi resume $\rightarrow$ báo lỗi `SOURCE_MISMATCH` ngay tức thì.

### 4.3. E2E Tests (Playwright)
* Cập nhật và chạy thành công:
  - `src/web/tests/e2e/resume.spec.ts`
  - `src/web/tests/e2e/focused-transfer-ui.spec.ts`
  - `src/web/tests/integration/batch-transfer.integration.spec.ts`
* Thu thập bằng chứng đo lường (Test evidence artifact) chứng minh hiệu năng I/O và TTFB được cải thiện vượt trội.
