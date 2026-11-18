# PeerDrop documentation

Tài liệu thiết kế, vận hành và kiểm chứng của PeerDrop. Phần gửi theo lượt mở rộng kiến trúc MVP với lời mời QR, chọn thư mục trước khi nhận và triển khai Compose.

| Tài liệu | Vai trò | Trạng thái |
| --- | --- | --- |
| [System Architecture Document](architecture/peerdrop-architecture.md) | Kiến trúc MVP gồm ghép đôi, xác thực, giao thức, resume và chiến lược kiểm thử | Nền tảng của ứng dụng |
| [Thiết kế gửi theo lượt](superpowers/specs/2026-11-18-peerdrop-batch-transfer-design.md) | QR, chọn thư mục, giao thức gửi tuần tự và Compose | Đã duyệt |
| [Kế hoạch triển khai gửi theo lượt](superpowers/plans/2026-11-18-peerdrop-batch-transfer.md) | Phạm vi thay đổi, thứ tự thực hiện và kiểm chứng | Đã duyệt |
| [Báo cáo nghiệm thu gửi theo lượt](validation/batch-transfer-acceptance.md) | Kết quả các gate và giới hạn đã đo | Bản hiện hành |
| [Runbook](development/local-runbook.md) | Chạy local, Compose, HTTP/HTTPS, automation và chẩn đoán | Bản hiện hành |
| [Nghiệm thu MVP](validation/mvp-acceptance.md) | Kết quả trước khi bổ sung gửi nhiều file | Lịch sử |

Mọi gate nghiệm thu dùng automation. Báo cáo ghi rõ runtime trình duyệt, cấu hình giả lập mobile và phạm vi đã đo.
