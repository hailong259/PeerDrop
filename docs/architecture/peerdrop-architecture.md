# PeerDrop — System Architecture Document

> Tài liệu này mô tả kiến trúc MVP. [Thiết kế ghép đôi bằng QR và gửi theo lượt](../superpowers/specs/2026-11-18-peerdrop-batch-transfer-design.md) cập nhật chính sách public origin, giao thức điều phối lượt, cách chọn thư mục nhận và triển khai Compose.

- **Phiên bản:** 1.1
- **Cập nhật:** 2026-11-16, Asia/Saigon
- **Vai trò:** Tài liệu kiến trúc chính để đọc và review trước khi lập kế hoạch thực hiện chi tiết.
- **Cơ sở quyết định:** Các quyết định trong bản thiết kế đã được người dùng duyệt ngày 2026-11-13, bao gồm pairing 5 ký tự và bổ sung integration/E2E test harness.
- **Trạng thái:** Bản tổng hợp để review; không phải implementation plan hoặc xác nhận khả năng runtime đã được kiểm chứng.

Tài liệu này trình bày mục tiêu, cấu trúc hệ thống, các quyết định và giới hạn kỹ thuật độc lập với task triển khai. Trình tự làm việc hiện tại: **review architecture document → lập/review detailed implementation plan → triển khai và kiểm chứng**. Kế hoạch chi tiết đã tạo trước đó được giữ ở trạng thái bản nháp tham khảo, chưa dùng để thực hiện.

Bản thiết kế ngày 2026-11-13 được giữ làm [bản lưu lịch sử](../superpowers/specs/2026-11-13-peerdrop-webrtc-design.md); nội dung kiến trúc hiện hành được duy trì trong tài liệu này.

## Mục lục

- [1. Mục đích và cơ sở thiết kế](#1-mục-đích-và-cơ-sở-thiết-kế)
- [2. Mục tiêu, phạm vi và điều cần tránh](#2-mục-tiêu-phạm-vi-và-điều-cần-tránh)
- [3. Approaches và lựa chọn](#3-approaches-và-lựa-chọn)
- [4. High-level architecture](#4-high-level-architecture)
- [5. C4 Container view](#5-c4-container-view)
- [6. Technology stack](#6-technology-stack)
- [7. Authentication, authorization và threat model](#7-authentication-authorization-và-threat-model)
- [8. Session lifecycle và signaling contract](#8-session-lifecycle-và-signaling-contract)
- [9. ICE/STUN: direct-only policy](#9-icestun-direct-only-policy)
- [10. File identity và transfer protocol](#10-file-identity-và-transfer-protocol)
- [11. Durable storage và crash-safe resume](#11-durable-storage-và-crash-safe-resume)
- [12. File completion và giới hạn iOS](#12-file-completion-và-giới-hạn-ios)
- [13. Sequence diagrams](#13-sequence-diagrams)
- [14. Local development và kiểm thử khác mạng](#14-local-development-và-kiểm-thử-khác-mạng)
- [15. Reliability, observability và lỗi](#15-reliability-observability-và-lỗi)
- [16. Bottlenecks và khả năng mở rộng](#16-bottlenecks-và-khả-năng-mở-rộng)
- [17. Lộ trình định hướng và tiêu chí nghiệm thu](#17-lộ-trình-định-hướng-và-tiêu-chí-nghiệm-thu)
- [18. Các quyết định để lại cho bước lập kế hoạch](#18-các-quyết-định-để-lại-cho-bước-lập-kế-hoạch)

## 1. Mục đích và cơ sở thiết kế

PeerDrop giúp hai thiết bị truyền file trực tiếp bằng trình duyệt, kể cả khi dùng hai mạng Internet khác nhau nếu ICE tìm được đường P2P. Giai đoạn này dành cho local development/testing; backend không nhận hoặc lưu nội dung file.

Repo hiện chưa có source ứng dụng. Tài liệu này tổng hợp yêu cầu ban đầu và các quyết định trong cuộc trao đổi, đồng thời chỉ rõ những lựa chọn do người thiết kế đề xuất. Không có kết quả runtime hoặc chứng nhận dung lượng file từ tài liệu này.

### Quyết định đã được người dùng chọn

| Nội dung | Quyết định |
| --- | --- |
| Thiết bị | PC, Android, iPhone/iPad; dùng browser, ưu tiên Chrome |
| Số peer | Chính xác hai thiết bị trong một phiên đã ghép đôi |
| Pairing Code | Đúng 5 ký tự |
| Signaling | ASP.NET Core SignalR |
| Connectivity phase hiện tại | ICE với STUN, chỉ P2P trực tiếp; không kết nối được thì báo lỗi |
| TURN | Không fallback TURN, không triển khai coturn hoặc TURN credentials trong phase này |
| Dung lượng | Tận dụng tối đa khả năng thực tế, không chọn trần file tùy ý |
| Resume | Có cả sau reload hoặc đóng/mở browser, nếu dữ liệu cục bộ còn hợp lệ |
| Thao tác khi resume | Chấp nhận chọn lại file gốc, ghép đôi và xác nhận lại khi cần |
| Authentication | Không cần tài khoản; credential riêng cho mỗi browser, quyền theo phiên, chủ phiên duyệt peer còn lại |
| Mất quyền control plane khi đang truyền | DataChannel đã được duyệt còn tốt thì file tiếp tục, kể cả backend mất/hết hạn session; ghép đôi lại khi cần tạo kết nối mới |
| Server storage | Session in-memory; không Redis, database server, message queue hoặc microservices |
| Deployment | Local development/testing; không triển khai cloud/production |
| Kiểm chứng phase hiện tại | Mọi gate bắt buộc bằng automation; không yêu cầu thiết bị vật lý, thao tác verify thủ công hoặc hai mạng Internet thật |

### Lựa chọn do người thiết kế đề xuất, đã được duyệt cùng tài liệu

- React + TypeScript; gọi WebRTC API trực tiếp, không thêm wrapper P2P.
- Một backend ASP.NET Core, chia module theo trách nhiệm; frontend dev server proxy API/SignalR để có cùng origin.
- Một file đang truyền trong mỗi phiên; hai thiết bị có thể đổi chiều sau khi file hoàn tất hoặc bị hủy. Không truyền hai chiều đồng thời trong MVP.
- Truyền khi trang hoạt động ở foreground. Khi browser bị dừng, mục tiêu là khôi phục sau khi mở lại; không cam kết truyền nền hoặc khi khóa màn hình.
- OPFS làm nơi lưu dữ liệu đang nhận, IndexedDB lưu manifest/checkpoint. Đây là lưu trữ phía browser, không phải bổ sung database cho backend.
- Các tham số mặc định trong tài liệu là điểm khởi đầu cho kiểm thử, có thể cấu hình và điều chỉnh bằng số liệu.

## 2. Mục tiêu, phạm vi và điều cần tránh

MVP hoàn chỉnh phải có: tạo phiên; chia sẻ QR/mã; duyệt peer; bảo vệ signaling; kết nối P2P; người nhận đồng ý nhận file; tiến độ có ý nghĩa; kiểm tra toàn vẹn; resume có điều kiện; thông báo lỗi và dọn tài nguyên.

Không đưa vào MVP: tài khoản người dùng, danh bạ thiết bị, nhiều peer, chuyển tiếp file qua backend, TURN, production hosting, hạ tầng phân tán hoặc đảm bảo chạy nền trên mobile.

Các kết quả bị coi là thất bại dù demo truyền được file:

- Giữ toàn bộ file trong RAM hoặc hàng đợi tăng theo dung lượng file.
- Báo thành công khi mới gọi `send()` hoặc khi file chỉ nằm trong vùng tạm mà chưa có đường xuất file khả dụng.
- Chấp nhận peer chỉ vì client gửi đúng `sessionId`, hoặc cho phép peer chưa duyệt nhận SDP/ICE.
- Resume từ dữ liệu chưa ghi/kiểm tra hoặc tiếp tục với file nguồn khác.
- Ngầm chuyển nội dung file qua server khi P2P thất bại.
- Công bố mọi thiết bị hỗ trợ file không giới hạn hoặc coi test cùng LAN là bằng chứng NAT traversal qua Internet.

## 3. Approaches và lựa chọn

Hai phương án đã được trình bày trước khi viết tài liệu:

| Phương án | Điểm mạnh | Đánh đổi | Kết quả |
| --- | --- | --- | --- |
| ASP.NET Core + SignalR + WebRTC trực tiếp | Có sẵn điều phối kết nối/thông điệp hai chiều; phù hợp backend .NET và team nhỏ | Thêm client/protocol SignalR; vẫn tự xây pairing, session và giao thức file | **Người dùng chọn** |
| ASP.NET Core + WebSocket thuần + WebRTC trực tiếp | Giao thức signaling nhỏ, kiểm soát trực tiếp | Tự xây quản lý kết nối, heartbeat, dispatch và reconnect | Không chọn |

Không đưa microservices vào lựa chọn vì ngoài phạm vi. Với một process backend và session in-memory, modular monolith nhẹ là đủ; không dựng các lớp/assembly chỉ để dự phòng scale. SignalR cung cấp Hub và quản lý transport nhưng không cung cấp file resume. [Microsoft: SignalR overview](https://learn.microsoft.com/en-us/aspnet/core/signalr/introduction?view=aspnetcore-10.0)

## 4. High-level architecture

```mermaid
flowchart TB
    A[Browser A: PeerDrop web app]
    B[Browser B: PeerDrop web app]
    API[Local ASP.NET Core: session, pairing, authorization]
    HUB[SignalR Hub: SDP, ICE, connection attempt]
    MEM[(In-memory session registry)]
    STUN[Configured STUN endpoint]
    LOCAL[(Receiver local storage: OPFS + IndexedDB)]
    A <-->|HTTPS: create, approve, reconnect| API
    B <-->|HTTPS: join, reconnect| API
    A <-->|Authenticated signaling| HUB
    B <-->|Authenticated signaling| HUB
    API --- MEM
    HUB --- MEM
    A <-.->|Address discovery| STUN
    B <-.->|Address discovery| STUN
    A <-->|WebRTC DataChannel: metadata, file frames, ACK| B
    B --- LOCAL
```

Control Plane tạo phiên, cấp/xác thực credential, duyệt membership, chuyển tiếp signaling có kiểm soát và quản lý expiration. Data Plane đọc file, hash, gửi frame, điều tiết, ghi dữ liệu, checkpoint và hoàn tất hoàn toàn ở browser.

STUN giúp thu thập địa chỉ ứng viên; ICE kiểm tra các cặp địa chỉ để chọn đường kết nối. STUN không chuyển tiếp file và không bảo đảm đi qua mọi NAT/firewall. Signaling không thuộc WebRTC và phải được cung cấp riêng. [WebRTC: peer connections](https://webrtc.org/getting-started/peer-connections)

## 5. C4 Container view

Sơ đồ dưới dùng quy ước C4 ở mức container bằng Mermaid thông thường để dễ render trong công cụ Markdown; browser storage được biểu diễn như thành phần lưu trữ phía client, không phải dịch vụ server.

```mermaid
flowchart LR
    UA[Person A]
    UB[Person B]
    subgraph SYSTEM[PeerDrop]
      SPA[Web application: React / TypeScript]
      BACKEND[API application: ASP.NET Core + SignalR]
    end
    subgraph DA[Device A]
      BA[Browser instance A]
      SRC[(Source file)]
    end
    subgraph DB[Device B]
      BB[Browser instance B]
      DEST[(OPFS partial file + IndexedDB metadata)]
      FILES[(User-visible saved file)]
    end
    ST[External or separately reachable STUN endpoint]
    UA --> BA
    UB --> BB
    SPA -->|Same application loaded on both devices| BA
    SPA --> BB
    BA <-->|HTTPS / SignalR| BACKEND
    BB <-->|HTTPS / SignalR| BACKEND
    SRC --> BA
    BA <-->|DTLS-protected WebRTC DataChannel| BB
    BA -.-> ST
    BB -.-> ST
    BB --> DEST
    DEST -->|Validated export path| FILES
```

| Container / component | Trách nhiệm | Không chịu trách nhiệm |
| --- | --- | --- |
| Web application | UI, QR, peer consent, WebRTC engine, file storage adapter, diagnostics | Không coi UI state là authorization |
| ASP.NET Core process | HTTP bootstrap; cookie authentication; membership; SignalR; timeout/cleanup/rate limit | Không giữ byte file, hash file hoặc danh sách chunks |
| In-memory registry trong process | Browser actors, session, pending requests, live memberships, attempt generation | Không là journal bền vững hoặc cơ sở cho resume file |
| STUN endpoint | STUN Binding để hỗ trợ ICE discovery | Không relay; không xác thực quyền trong phiên PeerDrop |
| OPFS + IndexedDB ở browser | Partial file, manifest, checkpoint, block hashes | Không cấp quyền truy cập server/session |

Backend đề xuất có các module Sessions/Pairing, PeerAuthentication, Signaling và Diagnostics. Frontend tách UI, SessionClient, PeerConnectionController, TransferProtocol, FileStorage và TransferJournal. Cấu trúc file/class cụ thể để builder quyết định.

## 6. Technology stack

| Phần | Đề xuất | Lý do |
| --- | --- | --- |
| UI | React + TypeScript, dev server hỗ trợ HTTPS/proxy | Quản lý trạng thái kết nối/file và type của giao thức rõ ràng |
| Backend | ASP.NET Core 10 + SignalR | Phù hợp lựa chọn đã chốt; một runtime/process |
| Transport file | Native RTCPeerConnection + một RTCDataChannel reliable/ordered | Dùng transport browser, giảm dependency và giữ kiểm soát protocol |
| File I/O | File slices/streams; OPFS trong dedicated worker | Lưu dữ liệu từng phần, có checkpoint bền vững theo khả năng browser |
| Metadata | IndexedDB | Truy vấn journal qua reload; hỗ trợ transaction cho checkpoint |
| Hash | SHA-256 incremental bằng thư viện được rà soát; WebCrypto cho block giới hạn | Hash toàn file mà không đọc toàn file vào RAM |
| QR | Thư viện nhỏ chạy cục bộ ở frontend | Không gửi invitation ra dịch vụ tạo QR ngoài |
| Diagnostics | Structured server logs + browser getStats + local diagnostic panel | Phân biệt connectivity, network, storage và CPU |

Builder chọn package/version cụ thể sau khi kiểm tra license, maintenance và browser target; không dùng latest không ghim phiên bản. Không cài dependency trong nhiệm vụ thiết kế này.

Chrome iOS dùng WebKit trong khi Chrome PC/Android dùng Blink; phải kiểm tra capability trên từng thiết bị, không phân nhánh chỉ bằng tên browser. [Chrome: Blink](https://developer.chrome.com/docs/web-platform/blink)

## 7. Authentication, authorization và threat model

### 7.1. Tin cậy và danh tính

MVP xác thực quyền của browser actor trong phiên, không xác minh danh tính pháp lý, tài khoản hoặc phần cứng của thiết bị. Browser B được chấp nhận vì có invitation hợp lệ và được A duyệt. Tên thiết bị chỉ là nhãn do client cung cấp, phải coi là không đáng tin.

Tin cậy code frontend và backend signaling do nhóm phát triển vận hành, qua HTTPS được thiết bị tin cậy. DTLS bảo vệ dữ liệu với peer có fingerprint đã trao đổi qua signaling; nếu frontend/signaling bị kiểm soát bởi kẻ tấn công thì mô hình này không cung cấp xác minh độc lập. [RFC 8827: WebRTC security architecture](https://www.rfc-editor.org/rfc/rfc8827.html)

### 7.2. Credential và invitation khác nhau

- Bootstrap cấp cho mỗi browser actor một credential random 256 bit, lưu cookie `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, không `Domain`, ưu tiên prefix `__Host-`.
- Registry lưu hash verifier và actor identifier. Cookie không chứa file, Pairing Code hoặc quyền owner do client tự khai.
- Membership owner/guest là dữ liệu hiện tại trong registry, không chỉ dựa vào claim cũ ở kết nối SignalR.
- `sessionId`, `peerId`, `requestId`, `transferId` và SignalR `ConnectionId` là identifier, không phải bằng chứng quyền.
- Pairing Code đúng 5 ký tự base32 dễ đọc, không có dấu phân cách, ví dụ `K7M4P`; sinh bằng CSPRNG, TTL đề xuất 10 phút. Backend bảo đảm mã không trùng giữa các invitation còn hiệu lực bằng thao tác đăng ký nguyên tử; nếu trùng thì sinh lại. QR chứa URL invitation tương ứng; không chứa cookie/credential của owner. Mã ngắn là một bí mật chia sẻ có entropy thấp hơn credential, cần rate limit và owner approval.
- Mã chỉ hết hiệu lực khi được chấp nhận hoặc hết hạn/hủy; tạo pending request không tự chiếm guest slot. Sau accept phải vô hiệu hóa invitation atomically.

Random credential cần nguồn ngẫu nhiên mật mã, hết hạn và kiểm soát lưu trữ. Cookie có thể dùng trực tiếp với browser SignalR; không cần JWT hoặc hệ thống tài khoản cho mô hình này. [OWASP: Session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), [Microsoft: SignalR authentication](https://learn.microsoft.com/en-us/aspnet/core/signalr/authn-and-authz?view=aspnetcore-10.0)

### 7.3. Quy trình duyệt và bảo vệ hub

1. A đã bootstrap tạo session và trở thành owner.
2. B bootstrap riêng, nộp invitation; backend tạo JoinRequest chờ duyệt, chỉ gửi yêu cầu đó tới owner.
3. A nhìn thấy yêu cầu, có thể đối chiếu request reference hiển thị trên B qua kênh đang dùng để chia sẻ invitation. Reference này chỉ giúp chọn đúng yêu cầu trong mô hình signaling đáng tin; không được gọi là xác minh mật mã độc lập.
4. A accept/reject qua thao tác có kiểm tra CSRF. Accept thực hiện dưới khóa/transaction logic theo session; tối đa một owner và một guest.
5. Hub chỉ nhận SDP/ICE giữa hai membership đang có hiệu lực. Server suy ra sender/recipient từ principal và registry, không tin trường senderId hoặc target tùy ý client gửi.
6. Session group chỉ dùng routing. Mỗi hub invocation vẫn kiểm tra live membership, expiry, message size và attempt generation; peer pending không nhận signaling của phiên đã paired.
7. Reconnect xác thực cookie lại và bind connection mới. Không lấy ConnectionId làm danh tính, không dựa vào group tự phục hồi.

SignalR cache principal cho vòng đời connection; thay đổi quyền không tự cập nhật. Vì vậy live authorization ở từng method và chủ động ngắt **kết nối SignalR** khi revoke/expiry là yêu cầu của thiết kế. Credential/session control plane hết hạn không tự thu hồi consent của DataChannel đang truyền tốt; chính sách này được mô tả ở mục 8. [Microsoft: authentication lifecycle](https://learn.microsoft.com/en-us/aspnet/core/signalr/authn-and-authz?view=aspnetcore-10.0)

### 7.4. HTTP, logs và resource protection

- Cùng origin cho browser-facing API/hub; kiểm tra Origin cho WebSocket, CSRF cho HTTP thay đổi trạng thái. CORS không thay thế authentication hoặc WebSocket Origin checks.
- Không đặt credential vào QR, URL chia sẻ hoặc localStorage; không log cookie, invitation, SDP/ICE đầy đủ, tên file hoặc nội dung file mặc định.
- TLS có chứng chỉ được PC và điện thoại tin cậy; không dùng chế độ bỏ qua lỗi certificate để coi là test thành công.
- Rate limit theo IP, actor và session, cùng trần tài nguyên toàn process; IP không phải identity vì NAT/mobile có thể đổi IP.
- Tên file chỉ dùng hiển thị/đề xuất lưu; không ghép thành đường dẫn OPFS. Dùng ID nội bộ cho filename tạm, escape nội dung UI, không render/execute file nhận.
- Credential có thể bị lạm dụng nếu bị đánh cắp; HttpOnly không loại bỏ rủi ro XSS gọi API ngay trong origin.

Microsoft lưu ý CORS không bảo vệ WebSocket; phải kiểm soát origin và tránh lộ token trong logs. [Microsoft: SignalR security](https://learn.microsoft.com/en-us/aspnet/core/signalr/security?view=aspnetcore-10.0)

### 7.5. Resume và quyền mới

Local journal không cấp quyền server. Nếu server restart hoặc credential/session mất hiệu lực, hai browser tạo/ghép một session mới và duyệt lại; sau đó người nhận chủ động chọn partial file cần tiếp tục. Manifest hợp lệ và hash giống nhau không thay cho consent hoặc authorization.

Không tự coi peer mới là cùng một người chỉ vì gửi cùng transferId. Người dùng cho phép tiếp tục dữ liệu với peer vừa duyệt; đây là ranh giới tin cậy của cơ chế anonymous pairing đã chọn.

## 8. Session lifecycle và signaling contract

Phân biệt ba định danh: `sessionId` cho phiên ghép đôi trên server; `attemptId` cho một lần negotiation; `transferId` cho file/journal phía client. Resume có thể dùng sessionId mới nhưng giữ transferId và manifest cục bộ.

```mermaid
stateDiagram-v2
    [*] --> WaitingForPeer
    WaitingForPeer --> Paired: owner duyệt guest
    Paired --> Negotiating: tạo attempt mới
    Negotiating --> Connected: DataChannel open
    Negotiating --> ConnectionFailed: ICE failed hoặc timeout
    ConnectionFailed --> Negotiating: người dùng thử lại
    Connected --> Recovering: mất kết nối
    Recovering --> Connected: kết nối phục hồi
    Recovering --> ConnectionFailed: hết retry budget
    Connected --> Paired: hoàn tất file, giữ cặp thiết bị
    WaitingForPeer --> Closed: hết hạn hoặc hủy
    Paired --> Closed: hết hạn hoặc hủy
    ConnectionFailed --> Closed: hết hạn hoặc hủy
    Closed --> [*]
```

Đây là lifecycle của control session và các trạng thái kết nối mà frontend báo cho nó; không dùng lifecycle này làm lifecycle của file transfer. Control session có thể Closed vì hết hạn trong khi file vẫn Transferring trên DataChannel đã được duyệt. Server không nhận heartbeat từng byte hoặc biết chính xác file đã ghi bao nhiêu; dữ liệu file/progress chi tiết nằm ở client.

HTTP capabilities đề xuất: bootstrap actor; create session; submit join request; approve/reject; refresh invitation; credential renewal; close session. Hub capabilities đề xuất: observe own session; begin attempt; relay offer/answer/candidate/end-of-candidates; heartbeat. Builder quyết định REST routes/method names và typed DTO.

Owner là offerer cố định cho một phiên, độc lập với ai gửi file, để tránh hai bên tạo offer đồng thời. Mỗi negotiation dùng attemptId mới được server chấp nhận; bỏ signaling cũ, queue ICE candidate theo attempt cho đến khi remote description sẵn sàng. Không relay nội dung file hoặc manifest qua hub.

Defaults do người thiết kế đề xuất:

| Tham số | Giá trị ban đầu / chính sách |
| --- | --- |
| Invitation TTL | 10 phút; refresh thay mã cũ |
| Pending request TTL / cap | 60 giây; tối đa 3 yêu cầu mỗi session |
| Pairing attempts | 5 lần/phút/IP và 10 lần/phút/session; actor/global budgets bổ sung |
| Credential | TTL 24 giờ, chủ động gia hạn qua HTTPS khi trang hoạt động; expiry/revoke vô hiệu hóa HTTP/SignalR tương ứng, không tự đóng DataChannel đang truyền tốt |
| Session liveness | Heartbeat 20 giây; dọn session không có peer hoạt động trong 10 phút; không dùng TTL invitation để cắt file đang truyền |
| ICE initial timeout | 20 giây từ attempt bắt đầu, có thể cấu hình |
| Transient disconnect | Grace 5 giây, sau đó tối đa một ICE restart trong mỗi đợt gián đoạn; một attempt tối đa 20 giây |
| Signaling payload | Offer/answer tối đa 64 KiB/message; candidate tối đa 4 KiB; tối đa 256 candidates/attempt và rate limit |
| Process budgets | 100 sessions, 100 actors; builder bảo đảm cleanup/reject rõ khi đầy; load test trước khi tăng |

Giá trị trên không phải tiêu chuẩn WebRTC hoặc hạn mức production. Configure SignalR nhận message phù hợp trần SDP, tránh framework default nhỏ hơn contract.

### Chính sách tiếp tục truyền khi control plane mất hiệu lực — đã được người dùng chọn

- DataChannel đã được hai bên chấp thuận còn tốt thì **file đang truyền tiếp tục**, kể cả backend restart, credential hết hạn hoặc session bị dọn vì mất heartbeat. Không đặt thời hạn offline control-plane riêng để ngắt file đó.
- Khi signaling trở lại mà session cũ không tồn tại hoặc quyền cũ không còn hợp lệ, chỉ báo trạng thái control plane và chuẩn bị rebootstrap/re-pair nếu cần; không buộc gián đoạn, thay peer hoặc thay DataChannel đang truyền.
- Quyền này chỉ áp dụng file đang được chấp thuận trên association hiện tại, đến khi hoàn tất hoặc người dùng dừng. Không cho FILE_OFFER mới nếu không có control session hợp lệ và hai membership đang được duyệt. Không làm ICE restart/negotiation mới qua session không hợp lệ; nếu channel mất và không tự phục hồi thì pause, xác thực/ghép đôi lại trước khi resume.
- Khi một người chủ động cancel/đóng phiên ở UI, browser đó gửi CANCEL nếu còn gửi được và đóng DataChannel ngay, kể cả HTTP đóng session không tới backend. Peer hợp lệ còn lại dừng khi nhận CANCEL hoặc thấy channel đóng. Một thông báo explicit user-close đã xác thực cũng phải đóng channel.
- Event hết hạn/mất session phải phân biệt với explicit user-close; không ánh xạ tất cả thành một SessionClosed event làm dừng dữ liệu. Thu hồi credential chỉ thu hồi control-plane access; tác vụ chủ động kết thúc file là thao tác riêng có semantics nói trên.
- Backend không thể cưỡng chế thu hồi packet trên DataChannel của peer độc hại. Thiết kế tin cậy hai frontend hợp lệ thực thi consent/cancel; không tuyên bố backend có khả năng ngắt đường dữ liệu khi nó không còn liên lạc.

Thanh tiến trình ở hai browser vẫn hoạt động độc lập với session signaling, theo mục 12.1.

## 9. ICE/STUN: direct-only policy

- `iceServers` chỉ có STUN endpoints do môi trường cấu hình; từ chối `turn:`/`turns:` trong phase hiện tại.
- Dùng ICE policy cho phép candidates trực tiếp; không đặt `iceTransportPolicy: relay`. Host, server-reflexive và peer-reflexive candidates đều có thể tạo đường trực tiếp.
- Dùng Trickle ICE, không chờ gathering xong mới trao đổi toàn bộ SDP.
- STUN timeout không tự động nghĩa là P2P thất bại: candidates khác có thể vẫn hoạt động. Báo lỗi dựa trên kết quả ICE/DataChannel và deadline của attempt.
- ICE failure/timeout hiển thị lỗi kết nối trực tiếp, giữ dữ liệu resume đã commit; không fallback TURN, HTTP upload hoặc WebSocket file transfer.
- Sau khi mạng trở lại, nếu cùng association còn hoạt động thì tiếp tục theo ACK hiện tại. Nếu dựng DataChannel mới, tạo transport epoch mới và làm resume handshake từ checkpoint; không trộn frames đang chờ từ association cũ.
- Diagnostics lấy selected candidate pair bằng getStats, hiển thị candidate type/protocol/RTT. Nếu có relay candidate thì cấu hình/test đang vi phạm phase STUN-only.

Không cam kết kết nối được qua mọi cặp NAT, CGNAT hoặc firewall. Thất bại kết nối có thông báo đúng và không mất checkpoint là một kết quả hợp lệ của phase này; không suy ra cụ thể loại NAT chỉ từ ICE failure.

## 10. File identity và transfer protocol

### 10.1. Scope và preparation

Một file đang hoạt động mỗi session; cần người nhận consent sau khi thấy tên, dung lượng và khả năng lưu. Người gửi giữ nguyên file nguồn trong toàn bộ lần truyền. Không sửa tại chỗ; nếu đọc lỗi hoặc phát hiện thay đổi, dừng và chọn lại.

Trước khi gửi dữ liệu, sender chạy incremental SHA-256 trên toàn file trong worker, tạo manifest gồm protocolVersion, transferId random, size, fullFileSha256, integrityBlockSize và display metadata. Không gửi danh sách toàn bộ block hashes trong một JSON lớn. Chi phí O(file size) trước truyền là lựa chọn ưu tiên correctness của MVP, UI phải hiển thị giai đoạn chuẩn bị riêng.

WebCrypto `digest()` không có streaming input. Không được gọi với ArrayBuffer của toàn file lớn; dùng thư viện incremental được rà soát cho full-file hash, hoặc WebCrypto chỉ cho block có kích thước giới hạn. [MDN: SubtleCrypto.digest](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest)

### 10.2. Channel và message model

Một DataChannel reliable, ordered, protocol version rõ ràng. String messages cho control nhỏ, ArrayBuffer cho binary frames; không dùng base64 cho file.

| Message | Nội dung / ý nghĩa |
| --- | --- |
| HELLO / ACCEPT_PROTOCOL | Version, frame/block limits, transport epoch; từ chối version không hỗ trợ |
| FILE_OFFER | Manifest và metadata; không chứa bytes file |
| FILE_ACCEPT / FILE_REJECT | Consent và storage capability; không cấp quyền server |
| RESUME_OFFER / RESUME_ACCEPT | Manifest phải trùng; checkpoint hợp lệ và epoch mới |
| BLOCK_BEGIN | Index, offset, length, SHA-256 của integrity block |
| DATA | transferId, epoch, index, offset và payload; header kích thước cố định có validate |
| BLOCK_END | Kết thúc block để kiểm tra/write/commit |
| CHECKPOINT_ACK | Contiguous durableOffset và credit window; không chỉ ACK đã đến network |
| TRANSFER_PROGRESS | Bytes đã nhận, durableOffset và stage của receiver; cập nhật hiển thị, không thay thế ACK/credit hoặc cấp quyền resume |
| FILE_END / FILE_VERIFIED | Đã đủ dữ liệu / đã xác minh full hash |
| PAUSE / CANCEL / ERROR | Mã lỗi có cấu trúc; quy định giữ/xóa partial rõ ràng |

Builder quyết định wire layout chính xác, kèm validation cho length, offset, integer overflow và epoch; không cho phép offset vượt size, block trùng mâu thuẫn hoặc frame vượt credit. Giới hạn safe integer phải kiểm tra trước mọi seek/read/write; không quảng cáo vượt khả năng biểu diễn và file API.

### 10.3. Chia phần và flow control

Phân biệt integrity block (đơn vị xác minh/checkpoint, đề xuất 1 MiB) với DataChannel frame (đề xuất tối đa tổng cộng 16 KiB, bao gồm header, và luôn nhỏ hơn/equal giới hạn negotiated nếu giới hạn đó thấp hơn).

Sender đồng thời chịu hai giới hạn: hàng đợi transport qua bufferedAmount và lượng bytes receiver cho phép nhưng chưa ACK bền vững. Giá trị khởi đầu: high-water 1 MiB, low-water 256 KiB; receiver credit 4 MiB. Không pre-read toàn file hoặc giữ danh sách buffer đã gửi.

`bufferedAmount` phản ánh queue gửi, không chứng minh peer đã lưu dữ liệu. `RTCSctpTransport.maxMessageSize` giới hạn message, không phải file size. [MDN: bufferedAmount](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel/bufferedAmount), [MDN: maxMessageSize](https://developer.mozilla.org/en-US/docs/Web/API/RTCSctpTransport/maxMessageSize)

Receiver chỉ nhận trong credit, xử lý I/O có thứ tự và bảo đảm queue hữu hạn. Dừng đọc/sản xuất dữ liệu khi đầy; lỗi I/O hoặc protocol làm pause/abort ngay. Target kiểm thử ban đầu cho buffer do engine quản lý là dưới 32 MiB khi file tăng; đây không phải cam kết tổng RAM của browser/OS, phải đo riêng.

## 11. Durable storage và crash-safe resume

### 11.1. Storage strategy

Baseline: OPFS partial file trong dedicated worker + IndexedDB journal. Dùng capability detection cho secure context, OPFS sync access handle, IndexedDB, WebRTC và Web Locks; thiếu tính năng bắt buộc thì thông báo browser chưa hỗ trợ resume của MVP. Không âm thầm thay bằng gom file vào RAM.

OPFS không phải thư mục Downloads/Files hiển thị cho người dùng. Browser kiểm soát quota/persistence; request `navigator.storage.persist()` nếu có và ghi nhận kết quả. Estimate quota là dự báo, không bảo đảm mọi write sẽ thành công. [WebKit: OPFS](https://webkit.org/blog/12257/the-file-system-access-api-with-origin-private-file-system/), [WebKit: storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/)

### 11.2. Journal tối thiểu

- Transfer record: transferId, immutable manifest, schemaVersion, local file locator, durableOffset, state và timestamps.
- Per-block record: index, expected hash, verified length. Lưu theo record/page, không load mọi block vào RAM.
- Không lưu session credential, pairing invitation hoặc tin cậy peer identity từ journal.
- Một writer giữ Web Lock theo transferId; tab thứ hai chỉ xem trạng thái hoặc bị từ chối resume đang chạy. Không cho hai worker ghi cùng partial file.

### 11.3. Commit order

Với mỗi block: nhận đủ → kiểm tra length/hash → write toàn bộ block (xử lý short write) → `flush()` → commit IndexedDB block record và durableOffset trong một transaction → gửi CHECKPOINT_ACK.

`flush()` yêu cầu commit thay đổi của sync access handle xuống disk theo API. OPFS và IndexedDB không có transaction chung; recovery vẫn phải đối chiếu, không xem đây là bảo đảm chống mọi mất điện/lỗi thiết bị. [MDN: flush](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemSyncAccessHandle/flush)

Nếu crash sau write nhưng trước journal commit, chỉ ACK/checkpoint cũ được tin cậy. Khi mở lại: lấy lock, kiểm tra file/journal, đọc và xác minh từng block của prefix đã commit; gặp block thiếu/sai thì rollback tới đầu block đó, truncate phần đuôi và hạ checkpoint. Dữ liệu vượt checkpoint được bỏ và truyền lại để giữ recovery đơn giản.

Không dùng một stream `createWritable()` mở suốt phiên rồi ACK mỗi write như thể bytes đã bền vững: API chỉ phản ánh thay đổi vào file khi stream đóng, thường qua temporary file. [MDN: createWritable](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable)

### 11.4. Resume handshake

1. Người nhận mở lại cùng origin/browser profile, chọn bản ghi partial còn tồn tại; recovery xác minh prefix và lấy checkpoint an toàn.
2. Người gửi chọn lại file và tính full SHA-256 incremental. Size và hash phải trùng manifest cũ; tên/lastModified chỉ hỗ trợ UI.
3. Hai peer xác thực/ghép đôi lại nếu cần. Người nhận đồng ý tiếp tục partial này với peer mới được duyệt.
4. Thiết lập P2P và DataChannel mới, epoch mới; exchange manifest và verified durableOffset.
5. Sender seek tới durableOffset, bỏ queue/ACK của association cũ; truyền tiếp. Khi đủ bytes, receiver đọc lại toàn file incremental để kiểm tra full hash.

Resume có chi phí đọc/hash nguồn và kiểm tra dữ liệu đã nhận O(N). Hiển thị các giai đoạn này; không hứa bấm tiếp tục là truyền ngay hoặc dùng hash prefix như bằng chứng file nguồn hoàn toàn giống nhau.

### 11.5. Retention và cleanup

Partial đã commit được giữ qua pause, mất mạng, session hết hạn và reload. Mặc định đề xuất không tự xóa partial chưa hoàn tất; UI có danh sách để người dùng resume/xóa và hiển thị dung lượng đang chiếm. Browser/OS vẫn có thể thu hồi dữ liệu nếu không có persistence hoặc người dùng xóa website data.

Cancel yêu cầu người dùng chọn giữ để tiếp tục hay xóa dữ liệu; lỗi protocol/hash giữ checkpoint an toàn và không tự sử dụng phần sai. Sau export được người dùng xác nhận, xóa partial và journal theo thao tác hoàn tất. Không xóa partial chỉ vì đã gọi hàm khởi động download.

## 12. File completion và giới hạn iOS

Ba mốc riêng: **đã nhận bytes**, **đã lưu và xác minh**, **đã xuất file để người dùng sử dụng**. Thanh tiến độ lưu an toàn dùng durableOffset/size; giai đoạn prepare/recovery/full verification/export hiển thị riêng. Zero-byte file là trường hợp hợp lệ riêng, không chia phần trăm cho 0.

### 12.1. Hiển thị tiến trình thời gian thực trên hai thiết bị

- Receiver cập nhật UI trực tiếp từ engine: bytes đã nhận, bytes đã commit, tổng dung lượng, tốc độ gần đây, ETA ước tính và stage. Đề xuất render tối đa mỗi 200 ms khi foreground, không render lại theo từng frame.
- Sender hiển thị cả số bytes đã đẩy vào transport và tiến độ receiver xác nhận. Số đã queue/send không được gắn nhãn đã lưu ở máy nhận.
- Receiver gửi TRANSFER_PROGRESS qua **DataChannel**, đề xuất tối đa mỗi 500 ms khi có thay đổi, và ngay khi đổi stage quan trọng. CHECKPOINT_ACK sau commit vẫn quyết định durable progress và credit; progress telemetry không thể làm tăng checkpoint resume.
- Primary progress cho phần lưu an toàn có thể tăng theo từng integrity block; secondary received counter/tốc độ cập nhật trong lúc block còn nhận. Không giả lập tăng đều hoặc nội suy thành bytes đã bền vững.
- Khi signaling session còn hợp lệ, cơ chế hiển thị hoạt động như trên. Khi signaling mất/hết session mà DataChannel còn tốt, cả hai UI vẫn cập nhật tiến trình qua engine/DataChannel, kèm cảnh báo control plane riêng. Khi DataChannel mất, giữ giá trị xác nhận gần nhất và hiển thị paused/stale, không tiếp tục chạy ETA giả.
- 100% phần truyền không tự có nghĩa đã xuất file: còn full hash verification và save/export, hiển thị bằng stage riêng. ETA không được coi là cam kết thời gian còn lại khi storage/hash/network biến động.
- Backend không nhận progress của file trong MVP; không thêm dashboard giám sát tập trung hoặc truyền telemetry file qua SignalR. Nếu sau này cần quan sát ở thiết bị thứ ba thì đó là yêu cầu bổ sung, không phải điều kiện cho progress ở hai peer.

Các khoảng cập nhật là đề xuất triển khai UI, không phải SLA của browser hoặc WebRTC. Test phải kiểm tra hiển thị vẫn thay đổi khi ngắt riêng signaling trong lúc DataChannel còn tốt.

### 12.2. Xuất file hoàn chỉnh

Export strategy đề xuất:

| Capability | Đường xuất | Yêu cầu kiểm chứng |
| --- | --- | --- |
| Có save picker + writable file handle | Copy theo stream từ OPFS sang file do người dùng chọn, close stream trước khi báo saved | Quyền ghi, disk full, cancel và peak disk usage |
| Không có save picker, có download từ File/blob URL lấy từ OPFS | Khởi động native save/download từ thao tác người dùng; giữ partial cho đến khi người dùng xác nhận đã lưu | Automation thu download artifact, kiểm tra hash/size và retention; không suy ra đã kiểm chứng iOS Files |
| Không có đường xuất đạt test cho dung lượng đó | Chặn nhận trước nếu biết không hỗ trợ; nếu phát hiện sau thì giữ partial và báo rõ lỗi xuất | Không gắn nhãn complete; không tự upload backend |

`showSaveFilePicker()` có mức hỗ trợ giới hạn; không giả định Chrome iOS có cùng save API với PC. [MDN: showSaveFilePicker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker)

Không cam kết Blob/File object từ OPFS sẽ được browser xuất với RAM hữu hạn ở mọi kích thước. Export có thể cần thêm dung lượng tương đương file bên ngoài OPFS và overhead của browser; phải đo. Không tạo Blob bằng cách gom tất cả ArrayBuffers.

**Automated feasibility gate, cập nhật theo yêu cầu người dùng:** kiểm tra nhận → lưu → browser relaunch → resume → xác minh → export artifact trong browser runtimes của harness. Không yêu cầu iPhone/Android vật lý hoặc manual verify để bắt đầu/hoàn tất phase. Native OS picker được thay tại boundary bằng test adapter trả real sandbox file handle; stream/write/close/hash/journal vẫn chạy thật, cùng native browser download path có artifact độc lập. Report phải phân biệt runtime/capability/emulated profile/exportMode đã chạy với native OS/device behavior chưa đo; không gọi sandbox export là bằng chứng iOS Files.

“Lớn nhất có thể” là mục tiêu tận dụng capability, không phải một hạn mức số học chung. Automation ghi file sizes pass/fail cùng runner OS/browser/version/capability profile, free storage, quota và engine-owned buffers; tổng browser/OS RAM chỉ báo khi có phép đo đáng tin. Functional fixtures chạy mặc định; stress 1 GiB, 4 GiB, 10 GiB là profile tự động opt-in theo disk/time budget, không là gate mặc định hoặc product limit.

## 13. Sequence diagrams

### 13.1. Tạo session

```mermaid
sequenceDiagram
    actor UserA
    participant A as Browser A
    participant API as Local API
    participant R as In-memory registry
    UserA->>A: Tạo phiên
    A->>API: Bootstrap actor nếu chưa có credential
    API->>R: Tạo actor / hash verifier
    API-->>A: Set-Cookie Secure, HttpOnly
    A->>API: CreateSession + CSRF protection
    API->>R: Owner membership + invitation TTL
    API-->>A: sessionId + invitation + expiresAt
    A-->>UserA: Hiện mã và QR, giữ credential riêng
```

### 13.2. Join và authorization

```mermaid
sequenceDiagram
    actor UserA
    participant A as Owner browser
    participant S as API / SignalR
    participant B as Guest browser
    actor UserB
    UserB->>B: Nhập mã / mở QR
    B->>S: Bootstrap riêng + submit invitation
    S->>S: TTL, rate limit, tạo pending request
    S-->>B: Pending + request reference
    S-->>A: JoinRequested (chưa relay SDP/ICE)
    UserA->>A: Accept đúng request
    A->>S: Approve với quyền owner
    S->>S: Atomic accept guest, invalidate invitation
    S-->>A: Paired
    S-->>B: Paired
    Note over A,B: Tối đa hai membership, credential hai browser độc lập
```

### 13.3. WebRTC connection và failure không TURN

```mermaid
sequenceDiagram
    participant A as Owner / offerer
    participant S as SignalR
    participant T as STUN
    participant B as Guest / answerer
    A->>S: BeginAttempt (authenticated)
    S-->>A: attemptId
    S-->>B: AttemptStarted
    A->>S: SDP offer + attemptId
    S->>B: Offer sau live authorization
    B->>S: SDP answer + attemptId
    S->>A: Answer
    A->>T: STUN Binding
    T-->>A: Mapped address nếu truy cập được
    B->>T: STUN Binding
    T-->>B: Mapped address nếu truy cập được
    A->>S: Trickle ICE candidates
    S->>B: Candidates của A
    B->>S: Trickle ICE candidates
    S->>A: Candidates của B
    A->>B: ICE connectivity checks (hai chiều)
    alt Có đường trực tiếp
      A->>B: DTLS / SCTP establishment
      B-->>A: DataChannel open
    else ICE failed hoặc attempt timeout
      A-->>A: ConnectionFailed, cho thử lại
      B-->>B: ConnectionFailed, giữ checkpoint
      Note over A,B: Không TURN, không HTTP/SignalR file fallback
    end
```

### 13.4. Truyền và checkpoint

```mermaid
sequenceDiagram
    participant A as Sender
    participant B as Receiver
    participant F as OPFS worker
    participant J as IndexedDB journal
    A->>A: Incremental full SHA-256, tạo manifest
    A->>B: FILE_OFFER qua DataChannel
    B->>B: User consent + storage preflight
    B-->>A: FILE_ACCEPT + credit
    loop Mỗi integrity block, trong giới hạn credit
      A->>B: BLOCK_BEGIN + các DATA frames + BLOCK_END
      B->>B: Kiểm tra length / block SHA-256
      B->>F: Write toàn bộ block rồi flush
      F-->>B: Write/flush thành công
      B->>J: Transaction commit block hash + durableOffset
      J-->>B: Committed
      B-->>A: CHECKPOINT_ACK + credit
    end
    A->>B: FILE_END
    B->>F: Đọc incremental để kiểm tra full SHA-256
    B-->>A: FILE_VERIFIED hoặc ERROR
```

### 13.5. Resume sau reload / đóng browser

```mermaid
sequenceDiagram
    participant A as Sender reopened
    participant S as API / SignalR
    participant B as Receiver reopened
    participant L as Local OPFS + IndexedDB
    B->>L: Lấy lock, đối chiếu journal / bytes / block hashes
    L-->>B: Safe durableOffset hoặc báo dữ liệu mất
    A->>A: User chọn lại nguồn, full SHA-256 khớp manifest
    A->>S: Xác thực lại / tạo phiên mới nếu cần
    B->>S: Join, owner duyệt lại nếu cần
    A->>B: P2P connection + DataChannel mới qua signaling
    B->>A: RESUME_OFFER + immutable manifest + safe offset
    A->>A: Kiểm tra manifest, reset transport epoch/queues
    A-->>B: RESUME_ACCEPT
    A->>B: Truyền từ safe offset
    Note over A,B: Không có quyền cũ hoặc dữ liệu cũ hợp lệ thì không tự resume
```

### 13.6. Hoàn tất và giải phóng

```mermaid
sequenceDiagram
    actor UserB
    participant A as Sender
    participant B as Receiver
    participant L as Local storage
    participant S as API / SignalR
    B->>L: Full-file hash khớp, chuyển Verified
    B-->>A: FILE_VERIFIED
    UserB->>B: Lưu / xuất file
    B->>B: Native save / stream copy theo capability
    alt Có xác nhận file đã lưu
      B->>L: Mark saved, cleanup theo lựa chọn user
      B-->>A: FILE_SAVED (nếu sender còn kết nối)
    else Browser chỉ xác nhận đã bắt đầu download
      B->>L: Giữ Verified / ExportPending
      B-->>UserB: Yêu cầu kiểm tra và xác nhận đã lưu
    end
    A->>S: Đóng phiên khi user kết thúc
    S->>S: Revoke membership, invalidate invitation, cleanup registry
    S-->>B: SessionClosed nếu còn online
    Note over A,B: Đóng PeerConnection, workers, file handles, không tự xóa partial vì server mất session
```

Không có sequence TURN fallback ở phase này; sơ đồ 13.3 thay thế bằng nhánh lỗi theo thay đổi phạm vi đã được người dùng yêu cầu.

## 14. Local development và kiểm thử khác mạng

### 14.1. Baseline không cần cloud

- ASP.NET Core chạy local process, frontend chạy HTTPS dev server. Browser chỉ thấy một origin; dev server proxy `/api` và hub về backend.
- Thiết bị trên LAN truy cập frontend qua LAN IP hoặc tên DNS local có certificate SAN tương ứng và trust chain được cài trên thiết bị.
- QR phải chứa origin mà thiết bị còn lại truy cập được; `localhost` trên điện thoại trỏ chính điện thoại, không phải máy dev.
- Giữ **scheme + host + port ổn định** qua các lần mở lại. Đổi LAN IP/origin hoặc dùng tunnel hostname mới có thể khiến browser không truy cập journal/OPFS cũ, dù bytes vẫn ở profile cũ.
- Không cần Docker Compose trong baseline STUN-only: không có database, Redis hoặc coturn để chạy. Có thể thêm lab networking về sau khi có mục tiêu kiểm thử cụ thể.
- STUN endpoint là dependency cấu hình, không hard-code một dịch vụ miễn phí làm bảo đảm hoạt động. Dùng endpoint được phép truy cập trong môi trường test; không có credential TURN.

### 14.2. Cross-network không được suy ra từ STUN

STUN không công bố frontend/signaling đang chạy local ra Internet. Trước một test thật qua Wi-Fi và 4G hoặc hai ISP, cần chọn một đường để cả hai browser truy cập cùng HTTPS origin:

| Đường test | Điều kiện | Được chứng minh |
| --- | --- | --- |
| HTTPS tunnel cho web + signaling | Dịch vụ tunnel hỗ trợ WebSocket; hostname ổn định khi test resume; chấp nhận dùng dịch vụ truy cập ngoài | Reachability của control plane; WebRTC vẫn phải đi trực tiếp ngoài tunnel |
| Public IP/IPv6 + router/firewall mapping | Có quyền và đường inbound khả dụng, certificate đúng origin | P2P trên topology Internet thật khi candidate pair cho thấy đường đó |
| VPN/private overlay | Hai thiết bị được nối vào overlay và browser truy cập origin đó | Connectivity trong topology overlay; **không** coi là bằng chứng NAT traversal Internet thông thường |
| Chỉ LAN | HTTPS origin truy cập được ở LAN | Pairing, protocol, I/O, resume; không chứng minh cross-network |

Chưa có xác nhận quyền router, public IP hay cho phép dùng tunnel; tài liệu không giả định chúng tồn tại. Các đường Internet/overlay ở bảng trên giải thích điều kiện kết nối sản phẩm, không phải gate nghiệm thu của phase này. Gate bắt buộc dùng direct RTC local và controlled failure injection tự động; không cần chuẩn bị thiết bị/mạng vật lý và không báo đã chứng minh Internet NAT traversal từ test local.

HTTPS/WebSocket tunnel giải quyết truy cập control plane và có thể thêm dependency ngoài, không biến dữ liệu file thành upload backend. [Cloudflare: tunnel routing](https://developers.cloudflare.com/tunnel/concepts/routing/)

### 14.3. Test matrix

| Nhóm | Ca kiểm thử bắt buộc |
| --- | --- |
| Pairing/auth | Mã hết hạn/sai; pending không có SDP; owner-only approve; hai accept cạnh tranh; peer thứ ba; spoof sessionId/target; expired/revoked credential; CSRF/Origin |
| Browser profiles | Chromium desktop/mobile-emulated: full functional E2E cả hai chiều; WebKit desktop/mobile-emulated: capability/compatibility và positive paths runtime cung cấp |
| File basics | Zero byte, binary, Unicode filename, file dài tên, nhiều mức dung lượng; hash nguồn/đích trùng |
| Backpressure | Receiver chậm, credit hết, bufferedAmount cao, hash/storage chậm; queue hữu hạn và UI còn tương tác |
| Recovery | Automated candidate/network-boundary interruption, ICE restart fail; reload; persistent browser relaunch; mất server session; file gốc chọn sai |
| Control-plane expiry khi đang truyền | Cắt signaling nhưng giữ DataChannel; cho session/credential hết hạn hoặc restart backend; file và progress hai peer tiếp tục; signaling trở lại không ngắt file; không cho file mới/negotiation mới bằng quyền hết hạn |
| Progress và consent | Bytes queued khác received khác durable; tiến độ receiver đi qua DataChannel, không phụ thuộc hub; explicit cancel đóng channel ngay cả khi API không truy cập được |
| Crash windows | Trước flush, sau flush/trước journal, sau journal/trước ACK; journal đi trước file do lỗi/sự cố; truncate/rollback an toàn |
| Storage/export | Quota đầy, storage bị xóa, thiếu capability, tự inject export cancel/fail; sandbox/browser-download artifact đúng hash; không mất partial khi export thất bại |
| Connectivity | Real local direct RTC, STUN-only config; tự drop/block candidates để quan sát lỗi không TURN; xem candidate pair; không yêu cầu Internet thật |
| Concurrency | Hai tab resume cùng file bị chặn; nhiều session độc lập trên backend không lẫn message hoặc membership |

Mọi gate kiểm chứng bắt buộc chạy bằng automation. Mobile emulation và browser runtimes trên runner kiểm tra protocol/UI/storage cùng controlled failures; chúng không tương đương Android/iOS native hoặc Internet NAT traversal. Thiết bị vật lý, native Files và Internet ngoài lab được ghi ngoài phạm vi đo của phase, không là điều kiện chặn. Test bắt buộc thiếu prerequisites là setup FAIL/NOT RUN, không silent skip hoặc fake positive pass.

Bổ sung theo yêu cầu người dùng: bộ test harness phải có **Unit + Server integration + Browser integration + Application E2E + Browser compatibility**, cùng kiểm tra lifecycle/isolation của chính harness. Server integration đi qua auth/CSRF/HTTP/SignalR pipeline; browser integration dùng worker/OPFS/IndexedDB/WebRTC thật theo case; full-workflow E2E dùng hai app/browser contexts và backend thật, không mock auth/signaling/RTC/storage/hash trên positive paths. OS picker có adapter được khai báo ở boundary, không yêu cầu người dùng bấm dialog hoặc verify thiết bị. Harness phải tự provision isolated TLS test runtime, start/stop/restart, readiness, cleanup và state isolation; mỗi tính năng có test owner/coverage matrix, không chỉ chạy unit. WebKit builds thiếu capability phải có expected-unsupported assertions và báo đúng phạm vi, không mock API để giả positive pass. Ở mức kiến trúc, đây là các lớp kiểm chứng và điều kiện nghiệm thu; files, fixtures và commands thuộc kế hoạch thực hiện.

## 15. Reliability, observability và lỗi

| Failure | Hành vi mong đợi | Dữ liệu giữ lại |
| --- | --- | --- |
| Signaling không truy cập được | Báo lỗi control plane riêng; không quy cho STUN; direct channel tốt có thể tiếp tục | Checkpoint cục bộ |
| ICE failed / deadline | Báo không tạo được P2P; cho retry; không đoán nguyên nhân NAT cụ thể | Checkpoint đã commit |
| DataChannel đứt | Pause; bounded restart; association mới dùng resume handshake | Prefix an toàn |
| B đóng tab | A dừng khi channel mất/credit hết; B recovery sau khi mở lại | Chỉ dữ liệu đã commit còn tồn tại |
| A chọn sai nguồn | Reject resume trước DATA | Partial cũ giữ nguyên |
| Block hash sai | Không ACK block; pause/error; rollback tới safe prefix | Các block đúng trước đó |
| Full-file hash sai | Không Verified/Saved; báo lỗi và yêu cầu chọn lại nguồn/kiểm tra | Giữ partial để chẩn đoán hoặc user xóa |
| Quota/disk full | Stop credit, flush/commit phần an toàn, báo thiếu chỗ | Phần đã commit |
| File/journal bị xóa | Báo resume unavailable; chỉ truyền mới sau consent | Không giả tạo tiến độ |
| Backend restart | File và progress trên DataChannel còn tốt tiếp tục; rebootstrap/re-pair chỉ cho control/connection mới | Local journal không bị ảnh hưởng trực tiếp |
| Export fail | Verified/ExportPending, cho thử lại | Không xóa partial |

Diagnostics browser đề xuất: stage durations (pair, offer/answer, ICE, channel-open, prepare hash, receive/write, final verify, export); bytes sent/received/durable; rolling throughput; bufferedAmount; outstanding credit; queue depth; storage latency/quota estimate; connection/ICE state; candidate type/protocol/RTT nếu browser cung cấp.

Phân biệt chậm do mạng, receiver I/O, hash CPU, preparation scan hoặc export. Log server chỉ giữ IDs nội bộ cần thiết, kết quả authorization, timeout/cleanup và lỗi có mã; không file bytes hoặc nội dung nhạy cảm. Chia sẻ diagnostics cần có thao tác người dùng và redaction.

Mã lỗi đề xuất: SIGNALING_UNREACHABLE, INVITATION_EXPIRED, SESSION_FULL, PEER_NOT_APPROVED, SESSION_EXPIRED, DIRECT_CONNECTION_FAILED, STORAGE_UNSUPPORTED, STORAGE_FULL, RESUME_DATA_MISSING, SOURCE_MISMATCH, INTEGRITY_FAILED, EXPORT_FAILED, PROTOCOL_UNSUPPORTED. Không render raw server exception cho người dùng.

## 16. Bottlenecks và khả năng mở rộng

Trong phase này bottleneck chính là uplink của sender, đường direct được ICE chọn, tốc độ ghi/hash ở mobile, quota và export. Signaling không mang bytes file nên bandwidth backend không tăng theo file size, nhưng vẫn cần giới hạn số connection, actor, session và lượng ICE messages.

Session in-memory mất khi restart và chỉ dùng một instance. Không dựng distributed abstraction ngoài nhu cầu: chỉ tách registry sau khi thật sự cần đa instance. Có thể thay STUN config hoặc bổ sung TURN ở phase tương lai qua thiết kế mới; không triển khai trước coturn hoặc credential service.

Browser storage và file protocol có schema/protocol version để phát hiện incompatibility; không tự migrate file đang dang dở nếu chưa có migration được kiểm thử. Nâng app vẫn cần đọc hoặc báo rõ journal version cũ, không xóa ngầm.

## 17. Lộ trình định hướng và tiêu chí nghiệm thu

Đây là roadmap thiết kế, chưa phải implementation plan và chưa cho phép viết product code.

| Giai đoạn | Kết quả | Gate |
| --- | --- | --- |
| 0 — Feasibility | Automated browser capability/storage/relaunch/hash/export probe | Chromium functional profiles và WebKit compatibility assertions pass; report runtime/profile/capabilities thực sự đã đo |
| 1 — Control plane | Anonymous cookie auth; pairing/approval; hai peer; expiry; SignalR an toàn | Các ca auth/race/expired credential đúng; không lộ file hoặc signaling cho pending peer |
| 2 — Direct connectivity | SDP/Trickle ICE; STUN-only; diagnostics; failure/retry | Real RTC local pass, fault-injected direct failure báo đúng và không có relay/upload fallback |
| 3 — File engine | Bounded framing/queues; credit; OPFS block commits; full hash; export | File artifact đúng hash, buffers hữu hạn, download/sandbox export assertions pass tự động |
| 4 — Resume và hoàn thiện MVP | Browser relaunch, re-pair, source verification, recovery crash windows, cleanup | Tất cả automated gates gồm resume/export và compatibility pass; report đúng phạm vi, không chờ thiết bị/mạng vật lý |
| Sau MVP | Tối ưu prehash/recovery cost, thêm browser pairs hoặc xem xét TURN | Đề xuất/thiết kế mới theo nhu cầu; không thuộc scope đã chốt |

Resume không bị đẩy ra ngoài MVP; việc chia milestone chỉ để giảm rủi ro triển khai. Bất kỳ throwaway spike nào ở giai đoạn 0 cần được người dùng đồng ý và ghi rõ phạm vi; tài liệu này không tự thực hiện spike.

## 18. Các quyết định để lại cho bước lập kế hoạch

Builder được chọn: cấu trúc source; package/version được rà soát; wire header cụ thể; API routes; typed DTO; cách tổ chức test fixtures; tối ưu worker/buffer trong giới hạn contract; tham số sau benchmark. Các lựa chọn này không được thay đổi phạm vi và điều kiện an toàn bên trên.

Người dùng đã duyệt các đề xuất của người thiết kế trong bản này: React/TypeScript và một backend; một file hoạt động mỗi phiên; foreground-only; baseline OPFS/IndexedDB và đường export theo capability; chi phí quét/hash O(N); defaults và retention không tự xóa partial; feasibility gate trước cam kết dung lượng.

Hạ tầng cross-network là điều kiện sản phẩm ngoài lab chưa xác định, không được coi đã có. Theo chính sách automation-only hiện tại, nó không là gate execution/acceptance; ghi ngoài phạm vi đo thay vì ngầm chờ thiết bị thật hoặc báo Internet traversal đã pass.

Tài liệu này là architecture baseline để review trước bước kế hoạch. Kế hoạch sau đó sẽ xác định task, source/test files, interfaces, thứ tự thực hiện và lệnh kiểm chứng, đồng thời bám các quyết định và điều kiện nghiệm thu ở đây. Bản nháp kế hoạch hiện có chưa được kích hoạt; việc tổ chức lại tài liệu không tự cho phép triển khai hoặc chạy spike.

Các giả định còn cần xác minh: đường signaling cho test cross-network, browser capabilities/quota, khả năng xuất file lớn trên iOS và mức dung lượng thực tế đã kiểm thử. Đây là điều kiện môi trường/feasibility, không được biến thành cam kết hỗ trợ đã được chứng minh.
