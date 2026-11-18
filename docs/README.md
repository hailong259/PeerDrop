# PeerDrop documentation

Đọc và review kiến trúc trước khi lập kế hoạch thực hiện chi tiết. Thư mục này hiện chứa tài liệu thiết kế, chưa có bằng chứng chạy ứng dụng.

| Tài liệu | Vai trò | Trạng thái |
| --- | --- | --- |
| [System Architecture Document](architecture/peerdrop-architecture.md) | Mục tiêu, kiến trúc, diagrams, pairing/authentication, file protocol, resume, bảo mật, local environment, testing strategy và rủi ro | Tài liệu kiến trúc chính, tổng hợp các quyết định đã chốt để review trước bước plan |
| [Thiết kế ngày 2026-11-13](superpowers/specs/2026-11-13-peerdrop-webrtc-design.md) | Bản lưu lịch sử của cuộc thảo luận và thiết kế đã được duyệt | Giữ để đối chiếu; thay đổi kiến trúc mới được cập nhật vào architecture document |
| [Implementation plan nháp](superpowers/plans/2026-11-13-peerdrop-mvp.md) | Task/file/interface/test commands đã phác thảo trước đó | Chưa dùng để thực hiện; cần đối chiếu architecture document sau khi review |

Trình tự: **Architecture document → review kiến trúc → detailed implementation plan → review kế hoạch → triển khai và kiểm chứng**.

Chính sách kiểm chứng hiện tại: **mọi gate bắt buộc chạy bằng automation**, gồm unit/integration/E2E/harness/compatibility. Không yêu cầu thiết bị vật lý hoặc manual verify; kết quả ghi rõ browser runtime, mobile emulation và native/network scope chưa đo.

Architecture document giữ roadmap ở mức định hướng và tiêu chí nghiệm thu. Task checklist, package pins, đường dẫn source/test và lệnh thực hiện thuộc implementation plan, không phải điều kiện để đọc hiểu kiến trúc.
