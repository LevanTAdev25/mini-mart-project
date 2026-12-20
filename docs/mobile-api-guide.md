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
| `POST /api/auth/refresh` | Refresh token hợp lệ | `200` |
| `POST /api/users` | `ADMIN` | `201` |
| `GET /api/products` | Có access token hợp lệ | `200` |
| `GET /api/products?is_active=false` | `ADMIN`, `MANAGER` | `200` |
| `POST /api/products` | `ADMIN`, `MANAGER` | `201` |
| `GET /api/products/barcode/{barcode}` | Có access token hợp lệ | `200` |
| `PATCH /api/products/{productId}` | `ADMIN`, `MANAGER` | `200` |
| `PATCH /api/products/{productId}/units/{unitId}` | `ADMIN`, `MANAGER` | `200` |
| `POST /api/inventory/import` | `ADMIN`, `MANAGER` | `201` |
| `GET /api/shifts/current` | `CASHIER`, `MANAGER` | `200` |
| `GET /api/shifts/history` | `CASHIER`, `MANAGER` | `200` |
| `POST /api/shifts/open` | `CASHIER`, `MANAGER` | `201` |
| `POST /api/pos/checkout` | `CASHIER`, `MANAGER` | `201` |
| `GET /api/orders` | `CASHIER`, `MANAGER`, `ADMIN` | `200` |
| `GET /api/orders/{id}` | `CASHIER`, `MANAGER`, `ADMIN` | `200` |
| `POST /api/shifts/close` | `CASHIER`, `MANAGER` | `200` |
| `GET /api/shifts/pending` | `MANAGER` | `200` |
| `POST /api/shifts/approve` | `MANAGER` | `200` |
| `GET /api/reports/sales` | `ADMIN` | `200` |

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

Lưu token trong vùng lưu trữ bảo mật của app nếu cần duy trì phiên khi mở lại app. Dùng `user.role` để hiển thị chức năng tương ứng. Access token có thời hạn mặc định 15 phút và refresh token mặc định 7 ngày, có thể thay đổi ở backend.

### Làm mới access token

`POST /api/auth/refresh` nhận `{"refreshToken":"<refreshToken>"}` và trả `200` với `{"accessToken":"<accessToken_moi>"}`.

Khi API yêu cầu xác thực trả `401`, thử làm mới access token một lần rồi gửi lại request với access token mới. Giữ nguyên refresh token đã nhận khi đăng nhập. Nếu làm mới cũng trả `401`, đưa người dùng về màn hình đăng nhập.

### Cấp tài khoản nhân viên

`POST /api/users`

```json
{
  "username": "thu_ngan_01",
  "password": "<mat-khau-do-quan-tri-vien-dat>",
  "fullName": "Nguyễn Văn An",
  "role": "CASHIER"
}
```

`username` dài tối đa 50 ký tự. Mật khẩu dài ít nhất 8 ký tự và tối đa 72 byte UTF-8. `fullName` là tùy chọn, dài tối đa 100 ký tự. Chọn `CASHIER` hoặc `MANAGER`. Nếu bỏ qua `role`, API dùng `CASHIER`.

Phản hồi `201`

```json
{ "id": 2, "username": "thu_ngan_01", "fullName": "Nguyễn Văn An", "role": "CASHIER" }
```

Tên đăng nhập đã tồn tại trả `409`. Tài khoản mới dùng `POST /api/auth/login` để đăng nhập.

### Lấy danh sách sản phẩm

`GET /api/products` trả danh sách sản phẩm đang hoạt động cùng các đơn vị bán. Yêu cầu này không có body hay tham số phân trang.

Bỏ qua `is_active` hoặc truyền `true` để xem sản phẩm đang bán. Chỉ `ADMIN` và `MANAGER` được truyền `false` để xem sản phẩm ngừng bán. Các vai trò khác nhận `403` khi yêu cầu danh sách này. Giá trị khác hoặc tham số lặp lại sẽ trả về `400`.

Để mở bán lại, lấy `id` từ danh sách ngừng bán rồi gửi `PATCH /api/products/{id}` với body `{"is_active":true}`.

Phản hồi `200`

```json
[
  {
    "id": 1,
    "sku": "NUOC500",
    "name": "Nước suối 500 ml",
    "base_unit": "chai",
    "available_base_qty": 10,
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
- `available_base_qty` là số lượng còn bán được tính theo `base_unit`. Hàng hết hạn hoặc thuộc lô đã ngưng bán không được tính. Nếu sản phẩm hết hàng, giá trị là `0`.
- Khi thêm vào giỏ, cộng `qty × conversion_rate` của tất cả các dòng cùng sản phẩm và cho phép tổng bằng `available_base_qty`. Ví dụ, nếu còn 10 chai và giỏ đã có một lốc 6 chai, có thể thêm tối đa 4 chai lẻ.
- `price` là chuỗi thập phân. `barcode` có thể là `null` và `units` có thể là `[]`.
- Nếu danh sách là `[]`, dùng tài khoản `ADMIN` hoặc `MANAGER` để tạo sản phẩm đầu tiên.

### Tạo sản phẩm và đơn vị bán

`POST /api/products`

```json
{
  "sku": "NUOC500",
  "name": "Nước suối 500 ml",
  "base_unit": "chai",
  "units": [
    { "unit_name": "chai", "conversion_rate": 1, "barcode": "8931234567890", "price": 10000 },
    { "unit_name": "lốc", "conversion_rate": 6, "price": 55000 }
  ]
}
```

Gửi ít nhất một đơn vị bán. Giá nhập vào là số JSON từ `0` đến `9999999999999.99`. Có thể bỏ qua `barcode` hoặc gửi `null`. API trả `409` nếu SKU hoặc mã vạch bị trùng. Phản hồi `201` là đối tượng sản phẩm có cùng cấu trúc với từng phần tử của `GET /api/products`.

### Tra cứu mã vạch và cập nhật sản phẩm

- `GET /api/products/barcode/8931234567890` trả `id`, `sku`, `name`, `base_unit`, `available_base_qty` và đối tượng `unit` có cấu trúc giống một phần tử trong `units`. Dùng `unit.id` làm `unit_id` khi thanh toán. API trả `404` khi không tìm thấy mã hoặc sản phẩm đã ngừng bán.
- `PATCH /api/products/{productId}` nhận các trường cần đổi trong `sku`, `name`, `is_active`. Gửi `{"is_active":false}` để ngừng bán hoặc `true` để mở bán lại. Phản hồi chứa `id`, `sku`, `name`, `base_unit` và `is_active`.
- `PATCH /api/products/{productId}/units/{unitId}` nhận các trường cần đổi trong `unit_name`, `barcode`, `price`. Gửi `{"price":11000}` để đổi giá bán cho giao dịch mới hoặc `{"barcode":null}` để bỏ mã vạch. Phản hồi là đơn vị vừa cập nhật.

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

`productId` và `qty` là số nguyên dương. `qty` tính theo `base_unit`. `batchCode` dài từ 1 đến 50 ký tự sau khi bỏ khoảng trắng đầu cuối. `importPrice` là số JSON từ `0` đến `9999999999999.99`. Có thể bỏ qua hoặc gửi `null` cho `mfgDate` và `expDate`. Nếu có cả hai, dùng `YYYY-MM-DD` và ngày sản xuất phải trước hoặc bằng ngày hết hạn.

Phản hồi `201`

```json
{ "batchId": 1 }
```

### Mở ca

`POST /api/shifts/open`

```json
{ "openingCash": 100000 }
```

`openingCash` là số JSON từ `0` đến `9999999999999.99`. Mỗi tài khoản có thể có một ca đang mở. Nếu gọi lại khi còn ca mở, API trả `409`. Dùng `shiftId` để thanh toán và đóng ca.

Phản hồi `201`

```json
{ "shiftId": 1 }
```

### Lấy lại ca đang mở

`GET /api/shifts/current` trả ca đang mở của tài khoản đang đăng nhập. App có thể gọi khi khởi động lại, sau khi mở ca nhận `409` hoặc khi vào màn hình **Đóng ca** để lấy `expectedCash` mới nhất. Giá trị này bằng tiền đầu ca cộng tổng các khoản thanh toán `CASH` đã ghi nhận thành công của ca đó. Ví dụ với một đơn thanh toán 55.000 ₫ bằng tiền mặt:

```json
{ "shiftId": 1, "openingCash": 100000, "expectedCash": 155000, "openedAt": "2026-12-08T02:00:00.000Z" }
```

Phản hồi là `200` với body `null` nếu tài khoản chưa có ca mở.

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
- `unit_id` và `qty` là số nguyên dương. `qty` tính theo đơn vị bán đã chọn. Các đơn vị bán thuộc cùng sản phẩm dùng chung tồn kho.
- `method` nhận `CASH`, `BANK` hoặc `MIXED`. `amount` là số JSON từ `0` đến `9999999999999.99`. Backend lấy giá bán từ danh mục rồi đối chiếu tổng các khoản thanh toán theo hai chữ số thập phân. Nếu tiền thanh toán thiếu hoặc thừa, API trả `400`.
- Backend tự chọn lô còn bán được theo hạn dùng gần nhất trước, sau đó mới đến lô không có hạn dùng.
- Số tồn có thể thay đổi trong lúc giỏ đang mở. Backend kiểm tra lại khi chốt đơn. Nếu số lượng vượt tồn, API trả `409`. Tải lại tồn kho để cập nhật giới hạn trong giỏ.

Phản hồi `201`

```json
{ "orderId": "1", "orderCode": "ORD539e1c9b9cb4d15dbe7bde04", "total": 20000 }
```

`orderId` là chuỗi, còn `total` là số. App nên dùng `total` trả về để hiển thị kết quả bán hàng.

Gửi header `Idempotency-Key` với một UUID mới cho mỗi giao dịch. Khi gửi lại, giữ nguyên tài khoản, payload và key. Backend lưu key cùng đơn trong PostgreSQL. Các yêu cầu đồng thời có cùng key và payload trả về cùng đơn hàng. Dùng lại key với payload khác trả `409`. Bỏ qua header sẽ khiến mỗi yêu cầu được xử lý như một giao dịch mới.

### Lịch sử và chi tiết hóa đơn

`CASHIER` chỉ xem được đơn do mình bán. `MANAGER` và `ADMIN` xem được tất cả đơn. Có thể tra cứu cả khi đã đóng ca.

`GET /api/orders?from=2026-12-19&to=2026-12-19&page=1&pageSize=20`

Ví dụ trên lấy hóa đơn trong ngày 19/12 theo giờ Việt Nam. Có thể bỏ một hoặc cả hai mốc ngày. API tính cả ngày đầu và ngày cuối, trả `400` nếu ngày sai định dạng `YYYY-MM-DD`, không tồn tại hoặc `from` sau `to`.

Kết quả gồm `rows` (mới nhất trước), `page` (mặc định 1), `pageSize` (mặc định 20, tối đa 100) và `hasMore`. Nếu `hasMore` là `true`, tăng `page` thêm 1 và giữ nguyên bộ lọc. Trang không có đơn trả về `rows: []`.

`GET /api/orders/42`

Dùng chuỗi `orderId` từ checkout hoặc từ `rows` để xem chi tiết. API trả `400` nếu ID không hợp lệ, `404` nếu đơn không tồn tại hoặc nằm ngoài quyền xem. Mỗi phần tử trong `rows` có cùng các trường như ví dụ dưới đây, trừ `items` và `payments`.

```json
{
  "orderId": "42", "orderCode": "ORD42", "createdAt": "2026-12-19T03:00:00.000Z",
  "cashierId": 14, "shiftId": 7, "status": "COMPLETED",
  "subtotal": "20000.00", "discountTotal": "0.00", "total": "20000.00",
  "items": [
    { "productId": 1, "productName": "Nước suối", "unitId": 2, "unitName": "chai",
      "qty": 2, "baseQty": 2, "unitPrice": "10000.00", "lineTotal": "20000.00" }
  ],
  "payments": [{ "method": "CASH", "amount": "20000.00" }]
}
```

Hai API tra cứu trả tiền dưới dạng chuỗi thập phân. Đơn giá và thành tiền được lưu lúc bán. Tên sản phẩm và đơn vị lấy từ danh mục hiện tại nên có thể thay đổi sau khi bán.

### Đóng ca

`POST /api/shifts/close`

```json
{ "shiftId": 1, "actualCash": 120000 }
```

`actualCash` là số tiền kiểm đếm thực tế từ `0` đến `9999999999999.99`. Backend tính `expected` bằng tiền mở ca cộng tổng khoản thanh toán có `method: CASH`. `BANK` và `MIXED` không được tính vào tiền mặt của ca. Khi cần ghi nhận đơn có cả tiền mặt và chuyển khoản, gửi hai dòng `CASH` và `BANK` với số tiền tương ứng.

Phản hồi `200`

```json
{ "expected": 120000, "actual": 120000, "variance": 0 }
```

`variance = actual - expected`. Khi có chênh lệch, gửi thêm `note` có nội dung giải trình. API trả `400` nếu thiếu ghi chú. Có ghi chú thì ca chuyển sang `PENDING_APPROVAL`. Khi `variance` bằng `0`, ca chuyển sang `CLOSED`. App dùng `variance` trong phản hồi để hiển thị kết quả đóng ca.

### Xem lịch sử ca làm

`GET /api/shifts/history?status=PENDING_APPROVAL&page=1&pageSize=20`

`CASHIER` xem ca của mình. `MANAGER` xem ca của mọi tài khoản và có thể lọc theo `cashierId`, ví dụ `?cashierId=14&status=CLOSED`. Nếu `CASHIER` gửi mã tài khoản khác, API trả `403`.

Bộ lọc `status` nhận `OPEN`, `CLOSED` hoặc `PENDING_APPROVAL`. Bỏ qua `status` để xem cả ba trạng thái. Danh sách sắp xếp theo thời điểm mở ca mới nhất. Mặc định API trả trang `1` với tối đa `20` ca. `pageSize` tối đa là `100`.

Phản hồi gồm `rows`, `page`, `pageSize` và `hasMore`. Nếu `hasMore` là `true`, gọi cùng bộ lọc với `page` tăng thêm `1`. Khi không có ca phù hợp, `rows` là `[]`.

Mỗi ca có mã ca, tài khoản thu ngân, trạng thái, thời điểm mở và đóng, tiền đầu ca, tiền dự kiến, tiền thực tế, chênh lệch và ghi chú. Các khoản tiền là chuỗi thập phân. Với ca `OPEN`, `expected`, `actual`, `variance`, `note` và `closedAt` là `null` vì chưa đối soát.

### Duyệt ca lệch tiền

`GET /api/shifts/pending` trả về danh sách ca chờ duyệt cho `MANAGER`, gồm mã ca, tài khoản thu ngân, tiền dự kiến, tiền thực tế, chênh lệch, ghi chú và thời điểm kết ca. `expected`, `actual` và `variance` là chuỗi thập phân. Khi không có ca chờ duyệt, API trả `[]`.

Sau khi xem giải trình, quản lý gọi `POST /api/shifts/approve` với body `{"shiftId":7}`. Phản hồi `200` là `{"shiftId":7,"status":"CLOSED"}`. API trả `404` nếu mã ca không tồn tại hoặc `409` nếu ca đang mở hay đã đóng. Nếu nhận `409`, tải lại danh sách ca chờ duyệt.

### Báo cáo doanh thu và lợi nhuận

`GET /api/reports/sales?from=2026-12-01&to=2026-12-31&groupBy=day` dành cho `ADMIN`. Hai mốc ngày đều được tính theo múi giờ Việt Nam. Dùng `groupBy=month` để nhóm theo tháng hoặc `groupBy=shift` để nhóm theo ca. Có thể lọc một ca bằng `shiftId` và bỏ qua ngày.

```json
{
  "groupBy": "day",
  "rows": [
    {
      "bucket": "2026-12-09",
      "orderCount": 2,
      "revenue": "30000.00",
      "cogs": "20000.00",
      "grossProfit": "10000.00",
      "ordersWithoutCost": 0
    }
  ]
}
```

Doanh thu lấy từ tổng các đơn hoàn tất. Giá vốn lấy từ từng lô xuất bán, lợi nhuận gộp bằng doanh thu trừ giá vốn. Nếu một nhóm có đơn thiếu giá vốn, `cogs` và `grossProfit` của nhóm là `null`. `ordersWithoutCost` cho biết số đơn bị thiếu. Nếu không có đơn phù hợp, `rows` là mảng rỗng.

## Xử lý lỗi trên app

Lỗi từ các API trên thường có JSON dạng `{ "message": "..." }`. Dùng mã HTTP để quyết định hành động, sau đó dùng `message` làm thông tin bổ sung khi cần.

| Mã | Tình huống | Cách xử lý trên app |
| --- | --- | --- |
| `400` | Body sai định dạng, ca không hợp lệ, đơn vị bán không tồn tại, thanh toán sai tổng hoặc đóng ca lệch tiền thiếu `note` | Giữ dữ liệu đã nhập và hiển thị trường hoặc điều kiện cần sửa. |
| `401` | Sai thông tin đăng nhập hoặc token thiếu, sai, hết hạn | Báo lỗi trên form đăng nhập. Với phiên đang dùng, thử làm mới access token trước khi yêu cầu đăng nhập lại. |
| `403` | Tài khoản thiếu quyền | Báo không có quyền và kiểm tra lại `user.role`. |
| `404` | Sản phẩm, đơn vị hoặc mã vạch không tìm thấy | Tải lại danh mục và kiểm tra ID hoặc mã vạch. |
| `409` | Trùng tên đăng nhập, SKU hoặc mã vạch, ca đang mở, thiếu tồn kho, key đã dùng cho giỏ khác hoặc tiền ca vượt giới hạn | Đọc `message` để xử lý theo thao tác. |
| `500` | Lỗi backend hoặc cơ sở dữ liệu | Hiển thị lỗi chung. Với thanh toán, giữ key và dữ liệu giao dịch để xử lý khi kết quả chưa rõ. |

## Luồng kiểm thử từ đăng nhập đến đóng ca

1. Đăng nhập bằng tài khoản `MANAGER` và lưu `accessToken`.
2. Lấy danh sách sản phẩm. Nếu danh mục trống, tạo sản phẩm mẫu. Chọn một đơn vị bán giá `10000.00` và hệ số `1`, hoặc điều chỉnh số tiền và số lượng theo dữ liệu thật.
3. Nhập 10 đơn vị cơ sở với `productId` của sản phẩm. Khi thử theo ngày khác, chọn hạn dùng còn hiệu lực hoặc bỏ `expDate`.
4. Mở ca với `openingCash` là `100000`. Lưu `shiftId` trả về.
5. Bán 2 đơn vị với `unit_id` đã chọn và thanh toán `20000` bằng `CASH`. Kiểm tra `total` và lưu `orderId`. Sau khi đã nhận phản hồi, gửi lại cùng key để kiểm tra API trả lại cùng `orderId`.
6. Đóng ca với `actualCash` là `120000`. Nếu ca chỉ có giao dịch trên, phản hồi có `variance` bằng `0`.
