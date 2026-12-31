# ShopFlow Ops

Ứng dụng Windows quản lý profile AdsPower và chạy luồng **kiểm tra đơn mới → Google Sheet → tải Label đã in → Google Drive**. App mở trong cửa sổ Windows riêng bằng WebView2; backend chỉ lắng nghe trên máy cục bộ.

## Bản 0.2.17

- Đọc danh sách Seller Center khi TikTok chuyển sang dạng thẻ không có header Order/Order status. Chỉ nhận thẻ có một mã đơn và một trạng thái rõ ràng, vẫn kiểm tra link đơn trước khi mở chi tiết.

## Bản 0.2.16

- Preview Seller Center chỉ đọc trang Orders đang mở và không bắt người dùng chạy chẩn đoán lại chỉ vì lượt trước từng cần nhân viên xử lý.
- Khi xác minh danh sách sau khi mở chi tiết, ShopFlow bỏ qua thay đổi thứ tự dòng. Cảnh báo chỉ hiện khi nội dung mã đơn, trạng thái hoặc ngày đặt thay đổi.

## Bản 0.2.15

- Nhận diện bảng Orders dựa vào cột mã đơn và trạng thái, kể cả khi TikTok tách tiêu đề và dữ liệu hoặc hiển thị bảng dạng lưới trên cửa sổ hẹp.
- Bỏ qua bảng ẩn và các tiêu đề lặp. Nếu có nhiều bảng đơn khác nhau cùng hiển thị, ShopFlow báo để người dùng kiểm tra.
- Tab Orders do Auto mở dùng chiều rộng cố định để giảm khác biệt giữa các máy.

## Bản 0.2.14

- Trong **Cài đặt → AdsPower Local API**, nhập địa chỉ và key từ **AdsPower → API & MCP**. Bấm **Kiểm tra API** để thử thông tin đang nhập, sau đó **Lưu AdsPower**. Để trống ô key nếu muốn giữ key đã có.
- Kiểm tra phân biệt địa chỉ không trả lời, HTTP không thành công, mã từ chối AdsPower và quyền đọc Profile.
- Cài đè hoặc cập nhật trong ShopFlow giữ dữ liệu trong thư mục cài hiện tại, đồng thời sao lưu trạng thái workspace, cấu hình và kết nối trước khi thay mã ứng dụng. Giữ liên kết Shop khi máy hiện tại chỉ lấy được một phần danh sách Profile.

## Bản 0.2.13

- Profile & hàng đợi mở danh sách đơn bằng cùng thứ tự đã kiểm tra với Auto. Mã đơn hiện lặp trong một ô được tính một lần.

## Bản 0.2.12

- Đọc SKU và số lượng của đơn có thêm trạng thái bên dưới giá, ví dụ đơn đã hủy.
- Nút đồng bộ ở **Profile & hàng đợi** quét danh sách nhưng chỉ ghi đơn Chờ gửi. Preview vẫn đọc các trạng thái khác và liệt kê đơn lịch sử chưa có dữ liệu chi tiết.
- Khi lỗi, app báo mã đơn hoặc bước đã dừng cùng số lượng đã quét.

## Bản 0.2.11

- Auto đợi trang Orders ổn định và thử đọc lại nếu TikTok đang tải lại. Nếu TikTok yêu cầu đăng nhập, xác minh hoặc xác nhận, lượt vẫn dừng ngay.

## Bản 0.2.10

- Đọc được chi tiết đơn hiện banner **Shipment Instructions**. App vẫn dừng khi gặp hộp thoại xác minh hoặc xác nhận thật.
- Báo cáo Auto giữ số đơn và số trang đã quét, hiển thị bước dừng và tách riêng đơn Chờ gửi với đơn Chờ lấy hàng.

## Bản 0.2.9

- Tiếp tục quét khi gặp banner thông tin cập nhật phí vận chuyển. Hộp thoại xác nhận hoặc xác minh vẫn dừng lượt để người vận hành xem.
- Báo cáo tách số đơn đã quét ở mọi trạng thái, số đơn Chờ gửi và số đơn mới.

## Bản 0.2.8

- Trong **Profile & hàng đợi**, bấm **Dừng ngay** để hủy job đang đọc đơn và chọn lại Profile. Nếu yêu cầu ghi Sheet đã gửi đi, app để Google trả kết quả và đối chiếu lần ghi đó.
- Khi danh sách đơn đổi trong lúc quét, giữ lại các đơn đã xác minh, báo số đơn thực tế đọc được và ghi đơn chưa có. Bỏ qua mã đơn đã có trên Sheet.

## Bản 0.2.7

- Automation Center cho chọn nhiều Profile AdsPower đã liên kết shop. Bấm **Lưu Profile đã chọn** một lần, sau đó **Chạy lượt ngay** hoặc lưu lịch hằng ngày.
- App xử lý từng Profile theo thứ tự đã chọn, cộng tổng đơn mới, dòng Sheet và Label Drive, rồi hiện báo cáo chung kèm kết quả từng Profile.
- Profile không có đơn mới vẫn được ghi nhận là đã kiểm tra. Label chưa có được báo để kiểm tra ở lượt sau; kết quả Sheet/Drive chưa chắc chắn dừng các Profile còn lại để tránh ghi lặp.

## Bản 0.2.6

- RPA, AdsPower Local API và ghi đơn vào Sheet mặc định bật khi cài mới hoặc cập nhật.
- Không yêu cầu tick xác nhận hay nhập tham chiếu cấp quyền tự động hóa trên từng máy/shop.
- Mọi profile AdsPower đã liên kết đúng shop/thị trường đều dùng được RPA đọc đơn; không bị giới hạn ở profile đã chọn lần trước trong Cài đặt.
- Thêm shop lưu ngay vào workspace, chặn tên trùng cùng thị trường; liên kết profile giữ sau khi tải lại và shop mới xuất hiện ở phần chọn RPA.
- Nếu AdsPower từ chối lệnh đóng nhưng profile đã được đóng thật, app tự nhận diện và kết thúc job đã xác minh; nếu chưa đóng, app tiếp tục báo lỗi thay vì nhận hoàn thành sai.
- Sau lượt tự động, app hiện báo cáo nổi với số đơn mới (kể cả bằng 0), dòng Sheet, Label Drive và trạng thái kết thúc.
- Chọn profile đã liên kết đúng shop và thị trường để xác định tài khoản cần chạy. Việc chọn tài khoản không phải xác nhận cấp quyền.
- Giữ key, token, dữ liệu và cấu hình hiện có khi cập nhật. Bộ cài mới không chứa key, token, shop hay đơn thật của người dùng.
- Sửa nhận diện danh sách 0 đơn và trạng thái đơn có dòng đếm hạn “Ship in…”.

## Cài trên máy mới

1. Tải EXE từ [GitHub Releases](https://github.com/nson496/shopflow-ops/releases/latest), mở để cài và chạy ShopFlow.
2. Vào **Cài đặt → Key Google**, nhập OAuth Client ID và Client Secret rồi lưu. App tự tạo khóa mã hóa.
3. Khai báo đúng Redirect URI app hiển thị trong OAuth Web application client của Google Cloud. Bật Sheets API và Drive API cho project.
4. Bấm **Kết nối Google**, đăng nhập tài khoản có quyền sửa Sheet và thêm file vào thư mục Label. Google OAuth vẫn cần thực hiện trên mỗi máy; RPA không cần xác nhận lại.
5. Lưu link Sheet, tên tab và link thư mục Drive. Chọn **Cấp quyền thư mục Label** để cấp quyền cho thư mục cũ nếu cần, rồi **Kiểm tra kết nối** và **Đọc header Sheet**.
6. Mở AdsPower. Local API thường là `http://local.adspower.net:50325`. Chỉ nhập API key nếu AdsPower đang yêu cầu xác minh API.
7. Trong **Profile & hàng đợi**, làm mới danh sách và liên kết profile với đúng shop/thị trường. Đăng nhập Seller Center trong profile đó.
8. Trong **Automation Center → Chọn Profile chạy hằng ngày**, tick các Profile cần kiểm tra rồi bấm **Lưu Profile đã chọn**. Host mặc định là `seller-us.tiktok.com` trong Cài đặt; đổi khi dùng đúng Seller Center của thị trường khác.
9. Bấm **Chạy lượt ngay**. App xử lý từng Profile, hiển thị tiến độ, số dòng Sheet và số Label Drive, rồi báo cáo kết quả chung và kết thúc lượt chạy.

Key Google không thay thế đăng nhập OAuth, quyền Sheet/Drive hoặc phiên đăng nhập TikTok. Các tài nguyên được kiểm tra trước khi ghi. Lịch hằng ngày được cấu hình riêng theo giờ người dùng chọn và cần app/backend đang chạy.

## Hành vi của workflow

- Quét All orders theo trang, nhận các đơn Awaiting shipment. Xác minh shop và dữ liệu chi tiết trước khi đồng bộ.
- Chỉ ghi các dòng mới có khóa line item đã kiểm chứng vào Sheet. Không ghi đè cột thủ công/ẩn. Dùng batch và dấu vết chống trùng; kết quả ghi chưa chắc chắn sẽ dừng để đối chiếu.
- Tải PDF Label đã in từ Shipping labels → Print history, kiểm chứng barcode USPS khớp mã vận đơn, đặt tên theo **Order ID.pdf** và lưu vào thư mục Drive đã chọn.
- Nhãn chưa có sẵn được báo trong app để kiểm tra ở lượt sau. Workflow không tạo/mua Label hay xác nhận giao hàng.
- Drive sử dụng khóa chống trùng theo shop và Order ID. File cùng tên không thuộc khóa này hoặc file ở sai thư mục sẽ được báo để xử lý; app không tự ghi đè/di chuyển.
- Khi không có đơn mới, báo 0 đơn và hoàn tất. Có thể dùng mục **Lưu lại Label đã in · không ghi Sheet** để lưu nhãn cũ.
- CAPTCHA, yêu cầu đăng nhập, sai shop, cấu trúc trang lạ, phân trang không chắc chắn hoặc kết quả ghi/upload chưa xác định đều dừng để xử lý.

Việc bật RPA là chính sách cấu hình app, không sửa trạng thái tài khoản TikTok hay quyền Google. Các worker Inbox, listing, mua Label, hoàn tiền hoặc hủy đơn chưa được triển khai và không được tự bật bởi chính sách này.

## Dữ liệu và cập nhật

App cài tại `%LOCALAPPDATA%\ShopFlowOps`. Key/config lưu cục bộ trong `app/data/app-config.json` hoặc `.env`; Google token được mã hóa trong `app/data/google-token.enc`. Không đưa các file này vào GitHub, log hay thư mục public. Khi đã có token, giữ nguyên khóa mã hóa hiện tại.

Cập nhật trong **Cài đặt → Cập nhật ShopFlow** đọc repo công khai, không yêu cầu đăng nhập GitHub. Phiên bản mới cần tăng version trong package.json/package-lock.json và được đẩy lên main. Updater giữ `.env`, `data`, `exports` và dependency đã cài. Nếu thay đổi runtime/dependency, dùng bộ cài mới. Đóng cửa sổ có thể giữ backend trong khay hệ thống; chọn **Thoát ShopFlow** để thoát hoàn toàn.

## Phát triển và build

Cần Node.js 20.6 trở lên. Từ source:

```powershell
Copy-Item .env.example .env
npm.cmd install
npm.cmd start
npm.cmd test
```

Không chép `.env` hoặc dữ liệu thật vào bản phát hành. `.env.example` chỉ chứa các key trống và cấu hình mặc định. `APP_MODE=live` tạo workspace trắng. `APP_MODE=demo` chỉ dùng simulator kiểm thử, cô lập việc ghi thật.

`desktop/build.ps1` đóng gói Node runtime, WebView2 SDK/loader, bootstrapper Microsoft và source thành EXE. Truyền các đường dẫn SDK, bootstrapper, node_modules, Node LICENSE và OutputRoot. Tăng version trong `desktop/Setup.cs` và cache/version ở `public/index.html` cùng version package trước khi build. Kiểm tra payload không chứa `.env`, `data`, `exports`, token hoặc key thật trước khi phát hành.
