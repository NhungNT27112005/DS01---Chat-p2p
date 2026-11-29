
## Cập nhật 29/11/2026: chat nhóm qua mạng

Giao diện hiện dùng `groupNetworkTransport.js` qua `chatClient.createGroupTransport`, thay cho BroadcastChannel mô tả trong mục demo cũ. Không cần cùng trình duyệt hay cùng máy. `localGroupTransport.js` chỉ còn là adapter demo cũ.

Adapter dùng chung connection manager của chat riêng: thiết lập DIRECT hoặc fallback RELAY theo từng người nhận. Các envelope nhóm được JSON-encode trong gói `GROUP_RPC`; ứng dụng đích kiểm tra/lưu rồi trả `GROUP_RPC_ACK`. Relay dùng schema chung hiện có và giữ nguyên content, không quản lý quyền nhóm. Packet transport có ID riêng cho mỗi lượt RPC; envelope bên trong giữ nguyên messageId khi retry để chống trùng. Adapter không ghi vào lịch sử chat riêng.

ACK được đối chiếu requestId, messageId, session và peer nhận; danh tính sender lấy từ kết nối DIRECT hoặc relay đã kiểm tra vé signaling. Đây là ràng buộc peer với phiên kết nối, không phải hệ thống đăng nhập tài khoản. Timeout adapter là 18 giây, service nhóm 20 giây/lần, tối đa hai lần theo cấu hình mặc định. Nhóm lớn vẫn bị giới hạn bởi kích thước gói 32 KiB.

Để dùng Cloudflare: cả hai máy mở cùng URL giao diện HTTPS; `VITE_SIGNAL_URL` và `VITE_RELAY_URL` trỏ URL tunnel công khai, origin giao diện nằm trong `ALLOWED_ORIGINS`; relay giữ `SIGNAL_INTERNAL_URL` cục bộ. Khởi động lại signaling/relay sau thay đổi protocol, khởi động lại Vite sau thay đổi env. Đăng ký Peer ID khác nhau, chọn tab nhóm, tạo nhóm và chọn người online. Cloudflare không thay TURN; RELAY là đường dự phòng khi DIRECT không kết nối được.

Kiểm chứng: browser-e2e có kịch bản tạo nhóm, đồng bộ, gửi fan-out, thành viên trả lời và application ACK giữa ba browser context độc lập (không thể dùng chung BroadcastChannel). Đây là mạng thật localhost với WebRTC/Socket.IO; chưa phải bằng chứng hai máy qua Cloudflare hoặc WAN. Các giới hạn creator offline, snapshot thu hồi, storage và retry của groupChat vẫn giữ nguyên.
## Thứ tự hiển thị chat riêng

Chat riêng dùng `localOrder` (chỉ lưu cục bộ, không tin giá trị do peer gửi) để giữ thứ tự tin nhận/gửi tại máy, tránh đồng hồ máy khác kéo tin đã nhận xuống dưới các câu trả lời. ACK không đổi vị trí; trong một luồng sender/session/receiver, sequence vẫn dùng để sắp tin đến muộn. Thứ tự cục bộ được lưu cùng lịch sử và giữ qua reload. Đây không phải thứ tự tổng thống nhất giữa mọi máy khi gửi đồng thời. Lịch sử cũ chỉ có timestamp không thể tự suy ra chính xác thứ tự thực tế đã mất. Kiểm thử `history.test.js` bao phủ hi → Ok → =))) với đồng hồ sender lệch và tải lại lịch sử.
## Cập nhật: thứ tự nhân quả và tự đồng bộ tin nhóm khi online lại

Chat riêng và nhóm mới mang `logicalTime` (đồng hồ Lamport). Khi đã thấy tin của người khác, tin gửi tiếp theo có số logic lớn hơn; sắp tăng dần theo logicalTime, rồi senderId/messageId để phá hòa. Relay giữ nguyên trường này cho chat riêng. Đây là thứ tự nhân quả, không phải chứng minh thời điểm UTC giữa các tin gửi đồng thời. Giờ máy vẫn dùng để hiển thị nhãn thời gian. `localOrder` cũ chỉ là phương án tương thích; dữ liệu cũ không có metadata nhân quả không thể khôi phục chắc chắn. Cần cập nhật mọi client và restart relay để giữ logicalTime.

Chính sách offline mới thay thế mục báo lỗi offline trước đó: tin của người gửi được lưu bền vững cùng danh sách người nhận; thành viên online vẫn nhận qua fan-out. Người offline có delivery `waiting` và nhãn “chờ đồng bộ khi online”, không có nút gửi lại chỉ vì offline. Lỗi xử lý/storage thực sự vẫn là `failed` và có thể thử lại.

Khi reconnect, đổi danh sách online, relay sẵn sàng hoặc nhận snapshot nhóm mới, service tự đồng bộ thành viên và kéo tin còn thiếu bằng `GROUP_CATCHUP_REQUEST` từ từng tác giả đang online. Mỗi response chỉ chứa một tin gốc để không dồn cả lịch sử vào gói RPC. Peer nhận kiểm tra, lưu và xác nhận messageId trong request tiếp theo; tác giả cập nhật delivery thành received sau xác nhận. Mất ACK có thể gửi lại nhưng cùng ID chỉ lưu một lần. Mỗi lượt tối đa 1000 tin/tác giả, có thể chạy đồng bộ tiếp để lấy phần còn lại; các tin đã xác nhận bị bỏ qua.

Chỉ tác giả cung cấp tin gửi của chính mình; không giả danh chuyển tiếp tin của người khác. Chỉ phục vụ thành viên hiện tại và các tin vốn đã có người đó trong danh sách nhận. Thành viên thêm sau không lấy được tin trước lúc gia nhập; người bị xóa không được kéo lịch sử mới. Nếu creator offline, dùng snapshot đã biết để thử kéo từ tác giả khác; phía cung cấp vẫn kiểm tra quyền/version, có thể cần đợi creator để cập nhật snapshot.

Đây là outbox phân tán trong storage peer, không phải lưu trữ trên relay. Nếu tác giả cũng offline thì tin chờ tới khi tác giả online; nếu xóa storage của tác giả trước khi đồng bộ thì không bảo đảm lấy lại tin. Đổi hostname Quick Tunnel làm đổi origin/localStorage, nên cần dùng cùng URL ổn định để giữ lịch sử. Không tự xóa dữ liệu người dùng để sửa thứ tự.

Kiểm thử bổ sung trong `tests/group-sync.test.js`: đồng hồ lệch, reload, offline không chặn người online, tự kéo từ nhiều tác giả, cập nhật receipt, chống trùng, thêm/xóa thành viên và quyền truy cập lịch sử. Browser-e2e thử peer offline rồi reconnect thực với Socket.IO/WebRTC, tự nhận tin thiếu mà người gửi không thao tác gửi lại.

Nhãn thời gian chat riêng/nhóm: dưới 24 giờ hiện HH:mm; từ 1 ngày hiện số ngày, từ 7 ngày hiện số tuần, từ 30 ngày hiện số tháng, từ 365 ngày hiện số năm (lấy phần nguyên). Một tháng quy ước 30 ngày, năm 365 ngày. Tự cập nhật mỗi phút; hover xem ngày giờ đầy đủ trên máy người gửi. Chỉ đổi hiển thị, không đổi timestamp hay thứ tự tin.
