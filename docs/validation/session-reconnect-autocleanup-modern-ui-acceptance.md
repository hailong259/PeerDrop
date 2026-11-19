# Nghiệm thu tự động tái kết nối, tự dọn dẹp và giao diện Dashboard

Phạm vi theo [thiết kế đã duyệt](../superpowers/specs/2026-11-19-session-reconnect-autocleanup-modern-ui-design.md) và [kế hoạch](../superpowers/plans/2026-11-19-session-reconnect-autocleanup-modern-ui.md). Các tài liệu trước: [Nghiệm thu MVP](mvp-acceptance.md) và [Nghiệm thu gửi theo lượt](batch-transfer-acceptance.md).

**Đạt nghiệm thu tự động**. Bộ hồi quy pass 350/350 và Compose pass 3/3, không lỗi, skip hoặc retry. Git base là `2c25499` trên nhánh `main`.

## Lệnh kiểm chứng

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer All
pwsh -NoProfile -NonInteractive -File scripts/Test-Compose.ps1
```

Build và kiểm thử sử dụng Linux containers, .NET SDK 10.0.115, ASP.NET Core 10.0.15, Node 26.13.1 và Playwright 1.65.0.

## Bộ hồi quy (Test Pyramid)

Chạy từ 06:51 đến 07:10 UTC ngày 2026-11-19.

| Lớp | Pass | Báo cáo |
| --- | ---: | --- |
| .NET server (unit, integration, harness) | 73 (27 + 43 + 3) | `server-All.trx` |
| Web unit (Vitest) | 148 | `browser-unit.json` |
| Browser harness | 8 | `test-harness.json` |
| Browser integration | 29 | `test-integration.json` |
| Chromium desktop và Pixel 7 mô phỏng | 78 (39 + 39) | `test-e2e.json` |
| WebKit desktop và iPhone 13 mô phỏng | 14 (7 + 7) | `test-compat.json` |
| **Tổng cộng** | **350** | **350 passed, 0 failed, 0 skipped** |

## Production Compose Acceptance

**3/3 pass**, không skip hoặc retry, trên Docker Linux amd64. Báo cáo lưu tại `test-artifacts/compose/59dbe7de3846/`.

| Profile | Kết quả |
| --- | --- |
| HTTP loopback | Khởi động container, bootstrap, WebSocket, WebRTC và truyền file thành công |
| HTTPS trực tiếp | Khởi động container với Test CA, cookie Secure, HTTPS, WebSocket, WebRTC và truyền file thành công |
| LAN (HTTP non-loopback) | Ghép đôi qua URL, DataChannel kết nối, thông báo thiếu camera trên non-secure context |

## Các hành vi mới được kiểm chứng

| Tính năng | Hành vi kiểm chứng | Test case |
| --- | --- | --- |
| **Reconnection sau F5** | Guest hoặc Owner F5 trang web, đọc lại `sessionId` từ `sessionStorage`, gọi `GET /api/sessions/current?sessionId=...` và kết nối lại WebRTC mà không bị ngắt giữa chừng | `e2e/reconnection.spec.ts` |
| **Cô lập Session Storage** | Tab mới mở không nhận nhầm phiên của tab cũ, hai cặp phiên song song hoạt động độc lập | `e2e/session-isolation.spec.ts` |
| **Auto-cleanup OPFS** | Sau khi file nhận được export thành công ra đĩa, dữ liệu tạm trong OPFS tự động xóa ngầm sau 60s an toàn | `storage/export.test.ts`, `e2e/mvp-workflows.spec.ts` |
| **Modern Dashboard UI** | Bố cục 3 khu vực: ConnectedPeerCard (avatar, trạng thái pulse), DropZone (kéo thả file/thư mục), TransferFeed (tiến độ thời gian thực) | `dashboard/dashboard.test.ts`, `e2e/focused-transfer-ui.spec.ts` |
| **Theme System** | Hỗ trợ Light, Dark và Auto (theo hệ điều hành), đồng bộ qua `localStorage` và CSS variables | `theme/theme.test.ts` |
