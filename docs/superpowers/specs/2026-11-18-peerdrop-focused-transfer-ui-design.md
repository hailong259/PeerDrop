# PeerDrop · Giao diện tập trung vào gửi nhận file

## Mục tiêu

Người dùng ghép đôi bằng mã hoặc QR trên cùng một màn hình. Sau khi ghép đôi, khu vực chính dành cho gửi nhận file, tiến trình và các thao tác liên quan đến lượt đang chạy. Đường khôi phục file nhận dở có thể tìm thấy cả sau khi tải lại trang.

## Phương án

| Phương án | Ảnh hưởng |
| --- | --- |
| Đưa tiến trình vào lượt gửi nhận và hiện hành động khôi phục theo ngữ cảnh | Luồng chính gọn. Người dùng vẫn có thể tiếp tục file nhận dở, quản lý bản lưu và mở chi tiết lỗi khi cần. |
| Bỏ giao diện khôi phục và yêu cầu gửi lại từ đầu | Ít thao tác trên trang, nhưng lãng phí phần đã nhận khi một file lớn bị gián đoạn. |

Chọn phương án đầu và giữ nút **Tiếp tục file chưa hoàn tất**.

## Trước khi ghép đôi

- Đổi tên mục **Tham gia bằng QR** thành **Tham gia**. Hiện cùng lúc trường **Nhập mã 5 ký tự**, nút gửi mã **Tham gia** và nút **Bật camera quét QR**. Cho phép dán mã và gửi bằng Enter. Chuẩn hóa chữ thường thành chữ hoa. Nút chỉ khả dụng khi mã đúng định dạng và ứng dụng sẵn sàng gửi yêu cầu.
- Nhập mã, quét camera và mở liên kết mời đều dùng luồng yêu cầu ghép đôi hiện có. Chủ phiên duyệt thiết bị như hiện tại. Người dùng thấy lỗi mã sai hoặc hết hạn tại phần tham gia để sửa và thử lại.

## Sau khi ghép đôi

- Đưa file hiện tại, tiến trình trực tiếp, số file đã lưu và các nút tạm dừng, tiếp tục hoặc dừng vào khung **Gửi file / Nhận file**. Hiển thị nút và thông báo tương ứng với trạng thái hiện tại. Giữ phân biệt file đang nhận, đã xác minh và đã lưu thành công. Lỗi chọn thư mục hoặc ghi file xuất hiện trong luồng nhận, cạnh hành động cần thực hiện.
- Dùng trạng thái kết nối ngắn, dễ hiểu. Khi kết nối lỗi, cho phép mở **Chi tiết lỗi** tại thông báo lỗi, gồm các số liệu kỹ thuật và nút tải chẩn đoán hiện có.
- Khi kho trình duyệt có file nhận dở, hiện **Tiếp tục file chưa hoàn tất** cạnh khung ghép đôi trước khi kết nối và trong khung nhận sau khi kết nối. Trước khi có kết nối phù hợp, giải thích rằng người dùng cần ghép đôi để tiếp tục. Nếu có nhiều file nhận dở, cho người dùng chọn đúng file theo tên và lượng dữ liệu đã lưu.
- Khi tiếp tục, bên nhận chọn thư mục đích. Bên gửi chọn lại file nguồn. PeerDrop kiểm tra nguồn và checkpoint trước khi truyền tiếp. Khi không còn dữ liệu phù hợp, thông báo cần gửi lại file. Khi dữ liệu cục bộ tồn tại, cung cấp lối vào quản lý phụ để tải xuống bản cũ hoặc xóa bản trong trình duyệt theo yêu cầu.

## Kiểm chứng

- E2E Chromium desktop và mobile mô phỏng kiểm tra nhập mã thủ công, mã sai, camera QR và liên kết mời. Cả ba đường dùng phê duyệt chủ phiên.
- E2E kiểm tra màn hình mới khi chưa có file, đang truyền, lưu lỗi, mất kết nối và sau khi mở lại trình duyệt. Kiểm tra chọn đúng file khi có nhiều file nhận dở, chọn thư mục khi tiếp tục, xác minh nguồn, hash file đầu ra và khả năng mở chẩn đoán khi lỗi.
- Chạy bộ hồi quy tự động trên UI cập nhật, gồm các luồng gửi nhiều file theo thứ tự, tạm dừng, dừng, khôi phục và cập nhật tiến trình khi signaling gián đoạn. Dùng harness trình duyệt hiện có để cấp ảnh QR và directory handle sandbox.
