# Hướng dẫn tích hợp API Mini Mart cho ứng dụng mobile

Ứng dụng lấy danh mục sản phẩm, nhập hàng và xử lý bán hàng qua REST API. Để chạy thử toàn bộ luồng, dùng tài khoản `MANAGER` và chuẩn bị ít nhất một sản phẩm có đơn vị bán trong PostgreSQL.

## Kết nối backend trên môi trường phát triển

| Nơi gọi API | Base URL |
| --- | --- |
| Postman trên máy chạy backend | `http://localhost:3000` |
| Android Emulator của Android Studio trên máy chạy backend | `http://10.0.2.2:3000` |
| Điện thoại thật hoặc máy khác cùng mạng với backend | `http://<IP_LAN_CUA_MAY_BACKEND>:3000` |

Nếu chạy backend trên Windows, dùng `ipconfig` để xem IPv4 của card mạng đang kết nối. Từ điện thoại, thử mở `/api-docs/` bằng trình duyệt để kiểm tra đường mạng. Nếu trình duyệt mở được nhưng app báo chặn HTTP, kiểm tra cấu hình cleartext trên Android hoặc App Transport Security trên iOS cho môi trường phát triển. Dùng HTTPS khi triển khai. [Android Emulator](https://developer.android.com/studio/run/emulator-networking-address) · [Android Network Security](https://developer.android.com/privacy-and-security/security-config) · [Apple App Transport Security](https://developer.apple.com/documentation/security/preventing-insecure-network-connections)

Các yêu cầu `POST` gửi JSON với `Content-Type: application/json`. Các API sau đăng nhập dùng header `Authorization: Bearer <accessToken>`. Các JSON bên dưới mô tả dữ liệu mẫu. Thay ID bằng giá trị thật do API trả về.

## API và quyền truy cập

| Phương thức và đường dẫn | Quyền | Thành công |
| --- | --- | --- |
| `POST /api/auth/login` | Công khai | `200` |
| `GET /api/products` | Có access token hợp lệ | `200` |
| `POST /api/inventory/import` | `ADMIN`, `MANAGER` | `201` |
| `POST /api/shifts/open` | `CASHIER`, `MANAGER` | `201` |
| `POST /api/pos/checkout` | `CASHIER`, `MANAGER` | `201` |
| `POST /api/shifts/close` | `CASHIER`, `MANAGER` | `200` |

### Đăng nhập

`POST /api/auth/login`

```json
{
  "username": "ten_tai_khoan",
  "password": "mat_khau"
}
```

Phản hồi `200`

```json
{
  "accessToken": "<accessToken>",
  "refreshToken": "<refreshToken>",
  "user": { "id": 1, "role": "MANAGER" }
}
```

Lưu `accessToken` trong vùng lưu trữ bảo mật của app nếu cần duy trì phiên khi mở lại app. Dùng `user.role` để hiển thị chức năng tương ứng. Access token có thời hạn mặc định 15 phút và refresh token mặc định 7 ngày, có thể thay đổi ở backend. Phiên bản hiện tại chưa có API làm mới token. Khi API yêu cầu xác thực trả `401`, đưa người dùng về màn hình đăng nhập.

### Lấy danh sách sản phẩm

`GET /api/products` trả danh sách sản phẩm đang hoạt động cùng các đơn vị bán. Yêu cầu này không có body hay tham số phân trang.

Phản hồi `200`

```json
[
  {
    "id": 1,
    "sku": "NUOC500",
    "name": "Nước suối 500 ml",
    "base_unit": "chai",
    "units": [
      {
        "id": 3,
        "unit_name": "chai",
        "conversion_rate": 1,
        "barcode": "8931234567890",
        "price": "10000.00"
      }
    ]
  }
]
```

- `id` ở cấp sản phẩm là `productId` dùng để nhập hàng.
- `units[].id` là `unit_id` dùng khi bán. `conversion_rate` là số đơn vị cơ sở trong một đơn vị bán. Ví dụ một lốc gồm sáu chai có hệ số `6`.
- `price` là chuỗi thập phân. `barcode` có thể là `null` và `units` có thể là `[]`.
- Nếu danh sách là `[]`, cần chuẩn bị sản phẩm và đơn vị bán trong PostgreSQL. Hiện chưa có API tạo sản phẩm hoặc đơn vị bán.

### Nhập lô hàng

`POST /api/inventory/import`

```json
{
  "productId": 1,
  "batchCode": "LO-001",
  "importPrice": 8000,
  "qty": 10,
  "mfgDate": "2026-12-01",
  "expDate": "2027-06-01"
}
```

`productId` và `qty` là số nguyên dương. `qty` tính theo `base_unit`. `batchCode` dài từ 1 đến 50 ký tự sau khi bỏ khoảng trắng đầu cuối. `importPrice` là số JSON từ `0` đến dưới `10^13`. Có thể bỏ qua hoặc gửi `null` cho `mfgDate` và `expDate`. Nếu có cả hai, dùng `YYYY-MM-DD` và ngày sản xuất phải trước hoặc bằng ngày hết hạn.

Phản hồi `201`

```json
{ "batchId": 1 }
```

### Mở ca

`POST /api/shifts/open`

```json
{ "openingCash": 100000 }
```

`openingCash` là số JSON từ `0` đến dưới `10^13`. Mỗi tài khoản có thể có một ca đang mở. Nếu gọi lại khi còn ca mở, API trả `409`. App cần lưu `shiftId` theo tài khoản để dùng khi thanh toán và đóng ca. Hiện chưa có API lấy lại ca đang mở.

Phản hồi `201`

```json
{ "shiftId": 1 }
```

### Thanh toán

`POST /api/pos/checkout`

```json
{
  "shiftId": 1,
  "items": [{ "unit_id": 3, "qty": 2 }],
  "payments": [{ "method": "CASH", "amount": 20000 }]
}
```

- `shiftId` phải thuộc ca đang mở của tài khoản gọi API. Hai mảng `items` và `payments` phải có ít nhất một phần tử.
- `unit_id` và `qty` là số nguyên dương. `qty` tính theo đơn vị bán đã chọn. Gộp các dòng có cùng `unit_id` trước khi gửi.
- `method` nhận `CASH`, `BANK` hoặc `MIXED`. `amount` là số JSON từ `0` đến dưới `10^13`. App cần kiểm tra tổng `payments[].amount` khớp tổng giỏ hàng. Backend lấy giá bán từ danh mục, tính `total` và hiện chưa đối chiếu tổng khoản thanh toán với `total`.
- Backend tự chọn lô còn bán được theo hạn dùng gần nhất trước, sau đó mới đến lô không có hạn dùng.

Phản hồi `201`

```json
{ "orderId": "1", "orderCode": "ORD1796600000000", "total": 20000 }
```

`orderId` là chuỗi, còn `total` là số. App nên dùng `total` trả về để hiển thị kết quả bán hàng.

Gửi header `Idempotency-Key` với một UUID mới cho mỗi giao dịch. Nếu phải gửi lại cùng giao dịch, dùng cùng tài khoản, payload và key. Backend lưu phản hồi thành công theo key và tài khoản trong 24 giờ khi Redis ghi thành công. App nên khóa nút thanh toán lúc yêu cầu đang chạy. Cơ chế hiện tại có thể xử lý hai yêu cầu đồng thời nếu cả hai đến trước khi phản hồi được lưu, nên tránh tự gửi lại song song hoặc dùng key mới khi chưa biết kết quả.

### Đóng ca

`POST /api/shifts/close`

```json
{ "shiftId": 1, "actualCash": 120000 }
```

`actualCash` là số tiền kiểm đếm thực tế từ `0` đến dưới `10^13`. Backend tính `expected` bằng tiền mở ca cộng tổng khoản thanh toán có `method: CASH`. `BANK` và `MIXED` không được tính vào tiền mặt của ca. Khi cần ghi nhận đơn có cả tiền mặt và chuyển khoản, gửi hai dòng `CASH` và `BANK` với số tiền tương ứng.

Phản hồi `200`

```json
{ "expected": 120000, "actual": 120000, "variance": 0 }
```

`variance = actual - expected`. Khi có chênh lệch, gửi thêm `note` có nội dung giải trình. API trả `400` nếu thiếu ghi chú. Có ghi chú thì ca chuyển sang `PENDING_APPROVAL`. Khi `variance` bằng `0`, ca chuyển sang `CLOSED`. Trạng thái không nằm trong JSON phản hồi và hiện chưa có API duyệt ca.

## Xử lý lỗi trên app

Lỗi từ các API trên thường có JSON dạng `{ "message": "..." }`. Dùng mã HTTP để quyết định hành động, sau đó dùng `message` làm thông tin bổ sung khi cần.

| Mã | Tình huống | Cách xử lý trên app |
| --- | --- | --- |
| `400` | Body sai định dạng, ca không hợp lệ, đơn vị bán không tồn tại hoặc đóng ca lệch tiền thiếu `note` | Giữ dữ liệu đã nhập và hiển thị trường hoặc điều kiện cần sửa. |
| `401` | Sai thông tin đăng nhập hoặc access token thiếu, sai, hết hạn | Báo lỗi trên form đăng nhập hoặc yêu cầu đăng nhập lại khi phiên hết hạn. |
| `403` | Tài khoản thiếu quyền | Báo không có quyền và kiểm tra lại `user.role`. |
| `409` | Đã có ca đang mở hoặc không đủ tồn kho khi thanh toán | Dùng ca đã mở, hoặc yêu cầu người dùng điều chỉnh giỏ hàng. |
| `500` | Lỗi backend hoặc cơ sở dữ liệu | Hiển thị lỗi chung. Với thanh toán, giữ key và dữ liệu giao dịch để xử lý khi kết quả chưa rõ. |

## Luồng kiểm thử từ đăng nhập đến đóng ca

1. Đăng nhập bằng tài khoản `MANAGER` và lưu `accessToken`.
2. Lấy danh sách sản phẩm. Chọn một sản phẩm có đơn vị bán giá `10000.00` và hệ số `1`, hoặc điều chỉnh số tiền và số lượng theo dữ liệu thật.
3. Nhập 10 đơn vị cơ sở với `productId` của sản phẩm. Khi thử theo ngày khác, chọn hạn dùng còn hiệu lực hoặc bỏ `expDate`.
4. Mở ca với `openingCash` là `100000`. Lưu `shiftId` trả về.
5. Bán 2 đơn vị với `unit_id` đã chọn và thanh toán `20000` bằng `CASH`. Kiểm tra `total` và lưu `orderId`. Sau khi đã nhận phản hồi, gửi lại cùng key để kiểm tra API trả lại cùng `orderId`.
6. Đóng ca với `actualCash` là `120000`. Nếu ca chỉ có giao dịch trên, phản hồi có `variance` bằng `0`.
