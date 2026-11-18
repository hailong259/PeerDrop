# PeerDrop · Ghép đôi bằng QR, gửi nhiều file và chạy bằng Compose

Trạng thái: người dùng duyệt thiết kế ngày 2026-11-18. Tài liệu này bổ sung cho [kiến trúc MVP](../../architecture/peerdrop-architecture.md) và là đầu vào cho [kế hoạch triển khai](../plans/2026-11-18-peerdrop-batch-transfer.md).

## Mục tiêu

- Chạy ứng dụng bằng Docker Compose để hai trình duyệt truy cập cùng một địa chỉ. Người vận hành chọn HTTP hoặc HTTPS ở mọi môi trường, kể cả production. Quyết định này thay thế yêu cầu HTTPS bắt buộc của MVP.
- Làm mới giao diện ghép đôi và gửi nhận trên desktop và điện thoại, ưu tiên Chrome.
- Mở lời mời bằng QR và tự gửi yêu cầu ghép đôi. Chủ phiên duyệt thiết bị một lần theo quy tắc hiện tại.
- Bên gửi chọn nhiều file và bấm gửi một lần. Bên nhận chấp nhận cả lượt và chọn thư mục hoặc từ chối. Sau khi chấp nhận, các file được truyền và lưu lần lượt.

Phạm vi của đợt này là ứng dụng web và một backend. Mỗi phiên có đúng hai thiết bị, truyền trong tab đang mở. WebRTC dùng đường trực tiếp với STUN. Khi ICE thất bại, PeerDrop báo lỗi. File, danh sách file, hash và tiến trình đi qua DataChannel. SignalR chỉ điều phối kết nối và cấp quyền. Giữ checkpoint, resume từng file, bảo vệ phiên, và toàn bộ gate nghiệm thu bằng automation như baseline.

## Các phương án đã cân nhắc

| Phương án truyền | Đánh đổi | Quyết định |
| --- | --- | --- |
| Một lượt gồm nhiều file, truyền và lưu tuần tự | Một yêu cầu nhận và một thư mục cho cả lượt. Tái sử dụng engine, credit và checkpoint từng file. File sau chờ file trước hoàn tất. | Người dùng chọn |
| Truyền nhiều file song song | Có thể tận dụng đường truyền trong một số điều kiện. Cần thêm quota, credit, lịch và xử lý ghi đồng thời cho từng file. | Đã cân nhắc |

Người dùng đã duyệt hướng UI đưa mã QR, mã 5 ký tự và thao tác bật camera lên cùng màn hình, lấy ý tưởng sắp xếp từ [VGO Clip](https://vgo.io.vn/clip). Desktop trình bày hai phần cạnh nhau, mobile xếp dọc. Bản mẫu mới nhất là `pairing-qr-auto-request.html` trong phiên visual companion; các mô tả dưới đây là hợp đồng cho ứng dụng.

Về Compose, đề xuất đóng gói React đã build cùng ASP.NET Core trong một runtime. Phương án dùng web proxy và backend riêng giữ được cách chia lớp của dev server, nhưng thêm một chặng cấu hình WebSocket và forwarded headers. Một runtime đáp ứng địa chỉ chung, hữu ích cho mô hình một backend hiện tại. Đây là lựa chọn thiết kế của người viết.

## Ghép đôi và giao diện

1. Màn hình kết nối có phần **Mời thiết bị** và **Tham gia bằng QR**. Chủ phiên tạo lời mời và thấy QR có thể phóng to, mã 5 ký tự, trạng thái và thao tác đổi mã. Khi tạo phiên hoặc đổi mã, backend ghép mã mới vào địa chỉ từ cấu hình `PeerDrop:PublicOrigin` rồi trả URL mời cùng mã và hạn dùng. Frontend đưa nguyên URL này vào QR. Ví dụ `http://192.168.1.20:8080` tạo `http://192.168.1.20:8080/?code=K7M4P`, còn `https://drop.example.com` tạo `https://drop.example.com/?code=K7M4P`.
2. Quét từ camera hoặc app khác rồi mở URL sẽ vào trang PeerDrop. Trang kiểm tra và đọc mã, dọn mã khỏi URL sau khi đọc, đợi khởi tạo credential và signaling, rồi tự gửi yêu cầu đúng một lần. Tên thiết bị dùng tên đã lưu hoặc tên mặc định của app. Refresh sau khi URL được dọn không tự tạo yêu cầu thứ hai.
3. **Bật camera quét QR** chỉ xin quyền khi người dùng bấm. QR hợp lệ cùng origin gửi yêu cầu ngay tại trang đang mở. QR ngoài origin, sai đường dẫn hoặc sai định dạng báo lỗi tại chỗ. Hủy, rời màn hình, hoặc đọc QR thành công đều giải phóng camera. Khi quyền bị từ chối hoặc không có camera, hiển thị cách dùng app quét bên ngoài để mở lời mời.
4. Sau khi yêu cầu được gửi, thiết bị tham gia thấy đang chờ cùng mã đối chiếu. Chủ phiên xem tên thiết bị và mã đối chiếu để chấp nhận hoặc từ chối. Thiết kế đề xuất giữ bước duyệt thiết bị của MVP như trong bản mẫu. Tự động hóa áp dụng cho việc gửi yêu cầu ở thiết bị tham gia. Mã lời mời vẫn có TTL, giới hạn lượt thử và giới hạn thành viên theo baseline.
5. Sau khi ghép đôi và có DataChannel, mỗi thiết bị đều có thể gửi hoặc nhận. Màn hình hiển thị tên peer, tình trạng kết nối, chọn file, danh sách lượt gửi hoặc nhận hiện tại và lịch sử. Màn hình nhận hiển thị số lượng, tổng dung lượng, tên và kích thước từng file trước quyết định. Tiến độ phân biệt **Đang truyền**, **Đã xác minh** và **Đã lưu**. Giao diện phải giữ nhãn điều khiển, thứ tự tab, đọc trạng thái và thao tác được ở chiều rộng mobile.

UI tham gia dùng camera hoặc đường dẫn do app quét mở. Việc lặp lại cùng kết quả scan, React remount hoặc reconnect trong lúc cùng một yêu cầu đang được xử lý không tạo thêm yêu cầu. Chọn lần quét khác hoặc mở lời mời mới là lần thử mới. Cookie tiếp tục xác thực actor và chủ phiên tiếp tục duyệt thiết bị.

`PeerDrop:PublicOrigin` là nguồn duy nhất cho địa chỉ mời và kiểm tra origin của backend. Địa chỉ gồm scheme HTTP hoặc HTTPS, hostname hoặc IP, và cổng nếu khác mặc định. Cấu hình không chứa path ngoài `/`, query, fragment hoặc thông tin đăng nhập. Backend kiểm tra cấu hình khi khởi động. URL mời không phụ thuộc địa chỉ tab trình duyệt hay các header của request.

Backend chọn chính sách cookie actor và CSRF theo scheme đã cấu hình. HTTPS giữ tiền tố `__Host-` và thuộc tính `Secure`. HTTP dùng tên cookie riêng, phù hợp với HTTP. Cả hai dùng cookie theo host với `Path=/`, `HttpOnly` và `SameSite=Strict`, đồng thời giữ xác thực, đối chiếu origin và kiểm tra CSRF. HTTP mang cookie và signaling qua kết nối web không mã hóa. [Quy tắc tiền tố cookie](https://httpwg.org/http-extensions/draft-ietf-httpbis-rfc6265bis.html#name-the-__host-prefix)

## Vòng đời lượt gửi

| Bước | Hành vi |
| --- | --- |
| Chuẩn bị | Bên gửi chọn và chỉnh danh sách file, máy giữ tham chiếu file cục bộ theo thứ tự đã chọn. Khi bấm gửi, danh sách đóng lại và có ID riêng. Một file là một lượt có một mục. |
| Mời nhận | Bên nhận thấy thông tin lượt. Trong lúc chờ, hai bên có thể hủy yêu cầu theo vai trò. Không mở file đích, cấp credit hoặc gửi byte nội dung ở bước này. |
| Chọn thư mục | **Chấp nhận và chọn thư mục** mở picker có quyền ghi từ thao tác bấm. Picker bị hủy thì vẫn chờ. Nếu trình duyệt không hỗ trợ ghi vào thư mục người dùng chọn, báo lý do và vẫn cho **Từ chối**. Chỉ thư mục đã cấp quyền ghi mới cho phép chấp nhận lượt. Một lượt hết hạn hoặc bị hủy trong lúc picker mở không thể chuyển sang nhận. |
| Từ chối | Kết thúc lượt và trả trạng thái về bên gửi. Hai thiết bị vẫn có thể bắt đầu lượt mới trên cùng kết nối. |
| Truyền từng file | Mỗi file mới cần quyền signaling còn hiệu lực, manifest hợp lệ và khớp mục kế tiếp đã duyệt. Bên nhận chuẩn bị storage rồi tự trả chấp nhận ở tầng giao thức. Người dùng chỉ chọn thư mục một lần cho lượt. |
| Xác minh và lưu | Xác minh file hoàn chỉnh trong kho trình duyệt, rồi xuất theo stream vào thư mục. Khi ghi và đóng file thành công, báo **Đã lưu**. File tiếp theo chỉ bắt đầu sau thông báo lưu thành công của file trước. |
| Dừng hoặc lỗi | Dừng lượt ở file hiện tại và ghi rõ mục đã lưu, mục lỗi, mục chưa bắt đầu. Giữ file đã lưu và checkpoint hoặc bản đã xác minh. Mất quyền thư mục, quota hoặc lỗi ghi cho phép chọn lại thư mục và thử lưu bản đã xác minh. Khi nguyên nhân được xử lý, người dùng chủ động tiếp tục các mục còn lại nếu cùng phiên còn hợp lệ. |

Mỗi lượt có một thư mục đích cục bộ. Chọn thư mục khác khi thử lại chỉ áp dụng cho các file chưa lưu. Tên từ peer là tên hiển thị, sau khi làm sạch mới dùng làm tên file tại đích. Tên trùng được cấp hậu tố, giữ đuôi file nếu có. Kiểm tra tên trước khi mở handle ghi và không mở để ghi đè file đã tồn tại khi kiểm tra. Quyền ghi web không cung cấp thao tác tạo độc quyền nguyên tử với các app khác trên cùng thư mục. Hiển thị tên thực đã lưu trong lịch sử. Không tự mở file nhận.

Kho OPFS và journal dùng cho nhận, kiểm tra và resume. Xuất theo lát đọc có giới hạn bằng đường xuất hiện tại, qua handle chọn từ thư mục thay cho picker từng file. Bản sao trình duyệt vẫn có thể được dọn theo thao tác người dùng. Vì một file có thể có cả bản OPFS và bản ngoài thư mục đã chọn, kiểm tra quota chỉ là ước tính và lỗi hết chỗ phải được xử lý ở cả hai nơi. Chế độ tải xuống có thể dùng cho lịch sử file cũ, không thay thế chọn thư mục khi nhận lượt mới.

## Hợp đồng giữa hai peer

- Thêm vai trò điều phối lượt phía web bao quanh engine hiện tại. Mỗi cặp có tối đa một lượt đang chờ hoặc đã chấp nhận và một file đang hoạt động. Nếu cả hai gửi lời mời cùng lúc, giữ lượt phía chủ phiên và trả **Bận** cho lượt còn lại. Khi một lượt đã được chấp nhận, từ chối các lượt khác cho đến khi lượt đó kết thúc.
- Đề xuất tối đa 32 file/lượt và lời mời chờ tối đa 120 giây. Danh sách lời mời mang ID lượt, thứ tự, ID file duy nhất, tên và số byte. Kiểm tra giới hạn thấp hơn giữa trần control message hiện có và khả năng DataChannel đã thương lượng. Từ chối danh sách rỗng, trùng ID, tên/file ngoài giới hạn, tổng dung lượng không biểu diễn chính xác hoặc thông điệp quá dài trước khi mở picker. ID phiên, actor, chiều truyền và epoch phải khớp ngữ cảnh hiện tại.
- Xin SignalR quyền mời lượt với ID lượt opaque, mục đích riêng, ràng buộc phiên và hai actor. Quyền này có hạn và chỉ dùng một lần để kiểm tra lời mời đến, không chi phối thời gian người dùng chọn thư mục. Cấp và dùng quyền mời phải có giới hạn, kể cả khi backend đang xử lý lời mời đồng thời. Sau khi chấp nhận, từng file cần quyền mới từ cơ chế cấp quyền hiện có. Backend không nhận danh sách file hoặc tiến độ.
- Lời mời, chấp nhận, từ chối, hủy, kết quả lưu và trạng thái cuối lượt đi qua DataChannel. Liên kết chấp nhận với đúng lượt, đúng thứ tự và đúng file. Tin đến trễ, trùng, sai lượt hay sai epoch không thể khởi động hoặc kết thúc file khác. Thương lượng khả năng nhận lượt trước khi gửi tin mới. Peer bản cũ hiển thị yêu cầu tải lại phiên bản ứng dụng thay vì gửi nhầm sang giao thức cũ.
- Khi file đến, tái sử dụng `FILE_OFFER`, `FILE_ACCEPT`, block, credit, checkpoint và `FILE_VERIFIED` của engine. Chỉ cấp credit sau khi đã kiểm tra lượt đã duyệt, quyền lưu và storage sẵn sàng. Lời mời lượt không cấp credit. Thông báo lưu là trạng thái do peer nhận báo sau khi đóng stream, tách với việc xác minh toàn vẹn. Bên gửi chỉ tiến hàng đợi khi thông báo khớp đúng file đang chờ lưu.
- Mất quyền signaling khi đang truyền vẫn cho phép file đã được chấp nhận hoàn tất trên DataChannel còn tốt, xác minh và lưu. Khi đó các file sau và lượt còn chờ không thể bắt đầu. Nếu control trở lại trên cùng phiên hợp lệ, tiếp tục lượt đã duyệt bằng thao tác của người gửi và cấp quyền mới cho file tiếp theo. Nếu phải ghép đôi lại hoặc tab bị đóng, chỉ khôi phục từng file đã có checkpoint, kiểm tra nguồn và chọn thư mục trước khi truyền thêm byte. Các mục chưa bắt đầu có thể được người gửi chọn lại trong lượt mới.

Chi tiết tên message, hình dạng kiểu dữ liệu, xử lý deadline và cách hàng đợi báo tiến độ là phần của kế hoạch. Giữ giới hạn buffer, framing, integrity và các điều kiện kiểm chứng từ MVP.

## Chạy ứng dụng bằng Compose

Thêm `compose.yaml`, Dockerfile build nhiều stage, dockerignore và hướng dẫn cấu hình vào repo. Build frontend bằng dependency lock và .NET publish đúng SDK được ghim. Runtime dùng một image, chỉ phục vụ build thông thường và các route app. Phục vụ asset tĩnh, Worker, API, SignalR và readiness từ cùng một origin. URL chứa `?code=` mở đúng app và WebSocket đi qua origin đó. Route API hoặc hub không tồn tại phải trả lỗi API phù hợp.

Cấu hình `PeerDrop__PublicOrigin` trong môi trường Compose bằng địa chỉ HTTP hoặc HTTPS mà cả hai thiết bị truy cập được. Giá trị dùng cổng phía trình duyệt, có thể khác cổng nội bộ container. Local launcher cũng nhận cả hai scheme. Môi trường Development hoặc Production không quyết định scheme. Ứng dụng không ép redirect HTTP sang HTTPS.

| Cách chạy | Cấu hình triển khai |
| --- | --- |
| HTTP trực tiếp | Service chạy với listener HTTP và public origin HTTP. Có thể khởi động bằng `docker compose up --build` với origin và cổng phù hợp. Không cần chứng chỉ hoặc khóa. |
| HTTPS trực tiếp | Service kết thúc TLS. Public origin là HTTPS, chứng chỉ bao phủ hostname hoặc IP phía trình duyệt. Chứng chỉ và khóa được mount chỉ đọc. |
| HTTPS qua reverse proxy | Proxy kết thúc TLS và service nhận HTTP nội bộ. Public origin và cookie vẫn dùng HTTPS. Chỉ nhận forwarded headers từ proxy đã cấu hình tin cậy, giữ kiểm tra host và origin phía trình duyệt. |

Ứng dụng kiểm tra các khả năng thực tế của trình duyệt. Chrome có thể coi `http://localhost` là ngữ cảnh an toàn trên chính máy đó. Trên HTTP qua IP LAN hoặc tên miền thường, trình duyệt có thể chặn camera trong trang, kho lưu trữ hoặc picker. Trang và luồng mở lời mời từ app quét QR vẫn có thể hoạt động. Khi picker hoặc hạ tầng lưu trữ cần thiết không dùng được, PeerDrop báo lý do và lượt gửi không bắt đầu nhận dữ liệu. Điều kiện chọn thư mục để nhận vẫn áp dụng. Khi đổi origin, dữ liệu OPFS và journal thuộc origin cũ. Phiên signaling vẫn nằm trong RAM của một process. [W3C Secure Contexts](https://www.w3.org/TR/secure-contexts/#is-origin-trustworthy) · [Media Capture](https://w3c.github.io/mediacapture-main/#dom-mediadevices-getusermedia) · [Directory picker](https://wicg.github.io/file-system-access/#api-showdirectorypicker)

Gate HTTPS dùng CA thử để xác minh TLS thật mà không thay trust store của người dùng. Dockerfile và Compose phải được đưa vào dấu vân tay nguồn của bộ test khi có gate chạy các file này.

## Nghiệm thu tự động

| Lớp | Bằng chứng cần có |
| --- | --- |
| Unit | Parse URL và QR đúng origin, giới hạn và trùng kết quả quét. State lượt, tranh chấp hai chiều, permission gate, chọn tên trùng, tiến trình phân biệt Verified và Saved. |
| Server integration | URL khi tạo phiên hoặc đổi mã giữ đúng scheme và cổng từ cấu hình. HTTP và HTTPS đều có bootstrap, cookie, CSRF và SignalR sau xác thực. Kiểm tra cookie theo scheme và origin sai. Actor đã ghép đôi mới xin được quyền lượt và quyền từng file, đúng recipient, phiên, mục đích và hạn. Giữ các test rate-limit, restart và revoke. |
| Browser integration | DataChannel và worker thật. Chặn byte trước khi chọn thư mục. Truyền theo thứ tự, resume và xuất qua directory handle ghi thật ở sandbox. So sánh hash độc lập của các file đã lưu. Lỗi ghi hoặc close không tăng số file đã lưu. |
| E2E desktop/mobile mô phỏng | Mở URL từ ngoài và scan mô phỏng trong trang đều tự gửi một yêu cầu. Chủ phiên duyệt hoặc từ chối. Chấp nhận lượt và chọn thư mục, hủy picker, từ chối lượt, lưu đủ file, và xử lý lỗi giữa lượt. Mất signaling cho file hiện tại hoàn tất và không bắt đầu file kế. |
| Tương thích và harness | Dùng camera/input ảnh do automation cung cấp để kiểm tra decoder và lifecycle. Kiểm thử browser có/thiếu picker và quyền camera ở đúng ranh giới. Adapter picker chỉ thay hộp thoại OS, dùng handle thật ở phần ghi. Phân biệt kết quả runtime mô phỏng và thiết bị vật lý. |
| Compose smoke | Khởi động service ở môi trường Production với HTTP không cần TLS và HTTPS có CA thử. Ở cả hai, tải app, mở lời mời đúng scheme cấu hình và ghép đôi qua SignalR WebSocket. Kiểm tra DataChannel và luồng nhận đầy đủ trong browser profile có các capability bắt buộc. Kiểm tra thông báo thiếu camera hoặc picker trên origin HTTP không được trình duyệt tin cậy. Dừng service và thu hồi tài nguyên của gate. |

Giữ các lớp unit, integration, E2E, harness và compatibility hiện có. Test thao tác native ngoài browser dùng adapter được khai báo. Mốc nghiệm thu dựa trên automation; không yêu cầu thiết bị thật, hộp thoại OS thủ công hay NAT Internet thực.

## Quyết định còn để cho kế hoạch

Chọn decoder QR hỗ trợ các runtime mục tiêu, chi tiết cấu trúc component, schema wire, Docker build stages và test fixtures. Kế hoạch ghi các quyết định đó cùng lý do và lệnh kiểm tra. Thiết kế đã duyệt gồm quy tắc chủ phiên duyệt thiết bị, giới hạn 32 file và 120 giây chờ, chính sách dừng lượt ở file lỗi, thêm hậu tố khi trùng tên và runtime Compose một service.
