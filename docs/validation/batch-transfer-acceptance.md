# Nghiệm thu ghép đôi QR và gửi theo lượt

Phạm vi theo [thiết kế đã duyệt](../superpowers/specs/2026-11-18-peerdrop-batch-transfer-design.md) và [kế hoạch](../superpowers/plans/2026-11-18-peerdrop-batch-transfer.md). [Nghiệm thu MVP](mvp-acceptance.md) lưu kết quả của phiên bản một file trước khi có gửi theo lượt.

**Đạt nghiệm thu tự động**. Bộ hồi quy pass 324/324 và Compose pass 3/3, không lỗi, skip hoặc retry. Launcher Windows cũng pass cả HTTP và HTTPS. Hai gate chính cùng xác minh 182 đầu vào với SHA-256 `6011ee8f3ec55a773a2f89678e826ba8af6178d3855cd6ad35cb8a997120809a`. Git base là `a0cef917169d9a3805dbc4a66d28dde9af8fb450` trên worktree `feat/batch-transfer`.

## Lệnh kiểm chứng

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer All
pwsh -NoProfile -NonInteractive -File scripts/Test-Compose.ps1
```

Build và kiểm thử dùng Linux containers, .NET SDK 10.0.115, ASP.NET Core 10.0.15, Node 26.13.1 và Playwright 1.65.0. Source manifest của mỗi gate ghi SHA-256 của file nguồn, cấu hình build, lockfile và test. Dữ liệu đầu ra dưới `test-artifacts/`.

## Bộ hồi quy

Chạy từ 07:24:13 đến 07:42:18 UTC ngày 2026-11-18. Browser runtime gồm Chromium 158.0.8127.18 và WebKit 27.2 trên Linux. `test-artifacts/reports/acceptance-summary.json` tổng hợp số lượng, runtime và một số hash của artifact.

| Lớp | Pass | Báo cáo trong `test-artifacts/reports/` |
| --- | ---: | --- |
| .NET unit, integration, harness | 71 (26 + 42 + 3) | `server-All.trx` |
| Web unit | 132 | `browser-unit.json` |
| Browser harness | 8 | `test-harness.json` |
| Browser integration | 29 | `test-integration.json` |
| Chromium desktop và Pixel 7 mô phỏng | 70 (35 + 35) | `test-e2e.json` |
| WebKit desktop và iPhone 13 mô phỏng | 14 (7 + 7) | `test-compat.json` |

Các ca tích hợp truyền WebRTC 0 byte, 8 MiB và 64 MiB và kiểm tra tính toàn vẹn. Ca khôi phục 8 MiB kiểm tra checkpoint 1 MiB, ghép đôi lại và đối chiếu SHA-256 của file đã xuất với `a4b6c5fd40371b12b326890a7e5e4ea0a78a51c3bce6a667d44077f08a93e008`.

## Production Compose

**3/3 pass**, không skip hoặc retry, trên Docker Linux amd64. Source SHA-256 `6011ee8f3ec55a773a2f89678e826ba8af6178d3855cd6ad35cb8a997120809a` phủ 182 đầu vào. Chạy từ 07:20 đến 07:22 UTC ngày 2026-11-18. Báo cáo và source manifest nằm trong `test-artifacts/compose/fc5572b898a7/`.

| Profile | Kết quả |
| --- | --- |
| HTTP loopback | Bootstrap và cookie HTTP, URL mời đúng origin, SignalR WebSocket, WebRTC và lưu file đã xác minh |
| HTTPS trực tiếp | Certificate có CA thử, cookie Secure, URL HTTPS, SignalR WebSocket, WebRTC và lưu file đã xác minh |
| HTTP non-loopback | Ghép đôi qua URL và DataChannel kết nối. Trình duyệt báo thiếu camera và chặn thao tác cần OPFS hoặc picker |

Hai artifact `compose-smoke.bin` trong `http-playwright/` và `https-playwright/` có cùng kích thước 262.157 byte và SHA-256 `fc56198568b118dd86935b0afdf737451f2910cd77c820c87128a36c7b68a83f`. Build Production mở app và worker, trả 404 cho API/hub không tồn tại và trang harness.

## Launcher Windows

`Start-Local.ps1` chạy thành công ở cả hai scheme. Chromium 158.0.8127.18 mở URL mời, ghép đôi bằng SignalR WebSocket và mở DataChannel. Hai chế độ dùng backend HTTP loopback, còn URL mời và cookie theo scheme trước proxy Vite. CA thử chỉ được tin trong container kiểm thử.

## Hành vi được kiểm tra

| Hành vi | Kiểm chứng |
| --- | --- |
| URL mời dùng public origin, mã 5 ký tự, scan trong trang và mở link bên ngoài | Test server ghép đôi, parser, `e2e/pairing-qr.spec.ts` |
| Quyền signaling ràng buộc hai actor, session, mục đích và thời hạn | Server integration và `batch-permits.test.ts` |
| Bên nhận được chọn thư mục một lần hoặc từ chối | `e2e/batch-workflows.spec.ts` và `integration/batch-transfer.integration.spec.ts` |
| Gửi tuần tự, kiểm tra hash, chờ đóng file trước khi gửi mục tiếp theo | `integration/batch-transfer.integration.spec.ts` |
| Hết hạn, hủy, chọn thư mục trả về trễ và trùng thông báo | `batch-controller.test.ts`, `batch-protocol.test.ts` |
| Tiếp tục file đang chạy khi signaling mất, hàng đợi chờ điều phối | `e2e/signaling-outage.spec.ts` và `batch-controller.test.ts` |
| HTTPS/HTTP, URL mời và SignalR thật, ghi file với handle có quyền | `compose/production.spec.ts` |
| HTTP non-loopback thiếu camera/picker, vẫn ghép đôi qua URL | `compose/production.spec.ts` |

## Phạm vi đo

Chromium desktop và Pixel 7 mô phỏng, WebKit desktop và iPhone 13 mô phỏng. Scan QR được cấp ảnh đầu vào bằng automation. Ghi file dùng directory handle sandbox thực của browser. Bộ kiểm thử không đo camera vật lý, hộp thoại chọn thư mục của hệ điều hành, kết nối Internet qua NAT hoặc dung lượng tối đa trên thiết bị.

## Các lỗi phát hiện trong khi kiểm chứng

- Proxy Vite chuyển `ws/wss` trong forwarded proto. Launcher dùng `http/https` theo kết nối đến proxy để backend khớp public origin.
- Production HTTPS dùng WebSocket trên HTTP/2. Kestrel nhận `CONNECT` trong khi middleware trước đó đưa request vào kiểm tra CSRF của thao tác HTTP ghi dữ liệu. WebSocket vẫn cần xác thực và Origin đúng. [Tài liệu WebSockets của ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/websockets?view=aspnetcore-10.0)
- Kiểm tra Compose ban đầu đếm socket chính xác theo số tab. Tab khách tạo socket trước khi đi theo link và có thể mở socket mới sau điều hướng. Kiểm tra hiện yêu cầu mỗi peer có WebSocket đúng scheme.
- Vòng review đã bổ sung năm kiểm thử hồi quy cho bắt tay v2 lệch nhịp, hủy trước khi quyền đến, chấp nhận sau hạn, signaling phục hồi khi đang gửi và mất thông báo xác nhận đã lưu. Các test đều tái hiện lỗi trước bản sửa.
- Một lượt chạy song song báo `ENOMEM` trong Compose. Docker cấp khoảng 898 MiB cho Linux, nên các gate browser sau đó chạy lần lượt. Lượt hồi quy tiếp theo pass toàn bộ 29 ca tích hợp.
- Lượt E2E đầy đủ đầu tiên pass 62/70. Bốn test trên mỗi cấu hình còn kỳ vọng hành vi MVP: bootstrap sau điều hướng QR bị coi là request lạ, và file sau khi ghi thành công vẫn được kỳ vọng ở `verified`. Các assertion đã chuyển sang kiểm tra bootstrap hợp lệ trên cùng origin và trạng thái `saved` sau khi đóng file. Các ca giữ file đang truyền khi phiên hoặc credential hết hạn đã pass trên cả hai cấu hình.
