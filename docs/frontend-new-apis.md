# Tài liệu các API mới & thay đổi cho Frontend

Tài liệu tổng hợp **22 API mới** và **các thay đổi trên API cũ** kể từ commit `origin/master` (`2afbf97` — *"Thêm api xuất hóa đơn"*).

- **Swagger UI:** `http://localhost:3000/api-docs/`
- **OpenAPI JSON:** `http://localhost:3000/api-docs.json`
- **Xác thực:** trừ mục đánh dấu *Công khai*, mọi API đều gửi header `Authorization: Bearer <accessToken>`.
- **Quy ước lỗi:** tất cả phản hồi lỗi trả JSON `{ "message": "..." }` bằng tiếng Việt.

---

## 1. Bảng tổng hợp 22 API mới

| # | Method & Path | Quyền | Thành công | Mô tả |
|---|---|---|---|---|
| 1 | `GET /health` | Công khai | `200` | Kiểm tra server & kết nối PostgreSQL |
| 2 | `POST /api/auth/logout` | Công khai (cần `refreshToken`) | `204` | Đăng xuất thiết bị hiện tại |
| 3 | `POST /api/auth/logout-all` | Đã đăng nhập | `204` | Đăng xuất tất cả thiết bị |
| 4 | `GET /api/auth/me` | Đã đăng nhập | `200` | Lấy thông tin tài khoản hiện tại |
| 5 | `POST /api/auth/change-password` | Đã đăng nhập | `204` | Tự đổi mật khẩu (thu hồi mọi phiên) |
| 6 | `GET /api/users` | `ADMIN` | `200` | Danh sách tài khoản (lọc & phân trang) |
| 7 | `PATCH /api/users/:id` | `ADMIN` | `200` | Cập nhật `fullName`, `role`, `isActive` |
| 8 | `PATCH /api/users/:id/reset-password` | `ADMIN` | `204` | Đặt lại mật khẩu cho nhân viên |
| 9 | `POST /api/products/:productId/units` | `ADMIN`, `MANAGER` | `201` | Thêm đơn vị bán mới cho sản phẩm |
| 10 | `GET /api/inventory/batches` | `ADMIN`, `MANAGER` | `200` | Danh sách lô hàng & lọc sắp hết hạn |
| 11 | `GET /api/inventory/low-stock` | `ADMIN`, `MANAGER` | `200` | Danh sách sản phẩm sắp hết / dưới ngưỡng |
| 12 | `POST /api/inventory/adjust` | `ADMIN`, `MANAGER` | `200` | Kiểm kê, báo hỏng, hủy hàng hết hạn |
| 13 | `GET /api/inventory/movements` | `ADMIN`, `MANAGER` | `200` | Lịch sử xuất / nhập / điều chỉnh kho |
| 14 | `POST /api/orders/:id/return` | `MANAGER`, `ADMIN` | `200` | Hoàn trả toàn bộ hóa đơn & hoàn tồn kho |
| 15 | `GET /api/reports/sales/export` | `ADMIN`, `MANAGER` | `200` | Xuất báo cáo doanh thu ra file Excel `.xlsx` |
| 16 | `GET /api/reports/top-products` | `ADMIN`, `MANAGER` | `200` | Top sản phẩm bán chạy theo doanh thu / SL |
| 17 | `GET /api/reports/inventory-valuation` | `ADMIN`, `MANAGER` | `200` | Tổng giá trị tồn kho theo giá nhập |
| 18 | `POST /api/payments/vietqr` | `CASHIER`, `MANAGER` | `201` | Tạo đơn chờ `PENDING_PAYMENT`, trừ kho FEFO & sinh URL VietQR |
| 19 | `GET /api/payments/vietqr/:orderId/status` | `CASHIER` (đơn mình), `MANAGER`, `ADMIN` | `200` | Kiểm tra trạng thái thanh toán VietQR |
| 20 | `POST /api/payments/vietqr/:orderId/cancel` | `CASHIER` (đơn mình), `MANAGER`, `ADMIN` | `200` | Hủy đơn chờ & hoàn kho FEFO |
| 21 | `POST /api/payments/vietqr/:orderId/confirm` | `MANAGER`, `ADMIN` | `200` | Xác nhận thủ công dự phòng khi webhook chậm |
| 22 | `POST /api/payments/vietqr/webhook` | SePay (`Apikey`) | `200` | Webhook SePay tự động xác nhận tiền vào |

---

## 2. Thay đổi quan trọng trên API cũ (FE cần cập nhật)

> **Quan trọng — Breaking changes:**

1. **`POST /api/auth/refresh` (xoay vòng token mới):**
   - `refreshToken` chuyển từ JWT sang chuỗi ngẫu nhiên lưu SHA-256 trong PostgreSQL (hết hạn sau **7 ngày**). Token JWT cũ sẽ trả `401` (user đăng nhập lại 1 lần).
   - **Response `200` mới trả về CẢ 2 token** — FE bắt buộc phải lưu đè `refreshToken` mới sau mỗi lần refresh:
     ```json
     {
       "accessToken": "eyJ...",
       "refreshToken": "chuoi_ngau_nhien_moi..."
     }
     ```
2. **`POST /api/pos/checkout`:**
   - Thêm field tùy chọn **`discountAmount`** (number, `>= 0`, mặc định `0`, không được lớn hơn tổng tiền hàng `subtotal`). Tổng tiền `total = subtotal - discountAmount`; tổng `payments[].amount` phải bằng `total`.
   - Khi `unit_id` không tồn tại hoặc sản phẩm ngừng bán, mã lỗi đổi từ `400` → **`404`**.
3. **Nhóm API `/api/products` & `/api/products/barcode/:barcode`:**
   - Bổ sung field **`min_stock_threshold`** (integer `>= 0`, mặc định `0`) trong `POST /api/products`, `PATCH /api/products/:productId`, và response của `GET /api/products`, `GET /api/products/barcode/:barcode`.
   - *(Ghi chú kỹ thuật: metadata sản phẩm được cache Redis 10 phút, còn `available_base_qty` luôn lấy trực tiếp từ Postgres nên tồn kho luôn chính xác tức thì.)*
4. **Thay đổi phân quyền (RBAC):**
   - **`/api/shifts/*`**: mở toàn quyền cho **`ADMIN`** (trước chỉ `CASHIER`, `MANAGER`). `GET /pending` và `POST /approve` cho phép `MANAGER` và `ADMIN`.
   - **`/api/reports/*`**: mở toàn quyền cho **`MANAGER`** (trước chỉ `ADMIN`).
   - `POST /api/shifts/close` & `GET /api/shifts/current`: chỉ tính doanh thu tiền mặt từ đơn `COMPLETED` (bỏ qua đơn `REFUNDED`).
   - `GET /api/reports/sales`: chỉ nhận **cặp `from` + `to`** *hoặc* **`shiftId`** (không truyền trộn `from` lẻ với `shiftId`).
5. **Hành vi HTTP chung:**
   - Gọi sai HTTP method vào một path hợp lệ (VD `PUT /api/products`) trả **`405 Method Not Allowed`** kèm header `Allow`.
   - Chuỗi chứa ký tự NUL (`\u0000`) bị từ chối với **`400`**.

---

## 3. Chi tiết từng API mới

### 3.1. Hệ thống

#### `GET /health` *(Công khai)*
Kiểm tra trạng thái server và PostgreSQL.

- **Response `200`:** `{ "status": "ok" }`
- **Response `503`:** `{ "status": "error" }`

---

### 3.2. Auth (`/api/auth`)

#### `POST /api/auth/logout` *(Công khai — không cần `Bearer`)*
Thu hồi 1 `refreshToken` của thiết bị hiện tại (idempotent: token đã xóa vẫn trả `204`).

- **Body:**
  ```json
  { "refreshToken": "chuoi_refresh_token" }
  ```
- **Response:** `204 No Content`
- **Lỗi:** `400`

#### `POST /api/auth/logout-all` *(Đã đăng nhập)*
Thu hồi toàn bộ `refreshToken` của user đang đăng nhập trên mọi thiết bị. *(Lưu ý: `accessToken` cũ vẫn có hiệu lực cho đến khi hết hạn tối đa 15 phút.)*

- **Body:** không có.
- **Response:** `204 No Content`
- **Lỗi:** `401`

#### `GET /api/auth/me` *(Đã đăng nhập)*
Lấy hồ sơ user hiện tại.

- **Response `200`:**
  ```json
  {
    "id": 14,
    "username": "cashier01",
    "fullName": "Nguyễn Văn An",
    "role": "CASHIER",
    "isActive": true,
    "createdAt": "2026-12-01T03:00:00.000Z"
  }
  ```
- **Lỗi:** `401`

#### `POST /api/auth/change-password` *(Đã đăng nhập)*
Tự đổi mật khẩu và thu hồi toàn bộ `refreshToken` (FE nên chuyển về màn hình đăng nhập sau khi thành công).

- **Body** (`additionalProperties: false`):
  ```json
  {
    "currentPassword": "mat_khau_cu",
    "newPassword": "mat_khau_moi_tu_8_ky_tu"
  }
  ```
  - `newPassword`: `8..72` ký tự, không toàn khoảng trắng, không vượt `72` bytes UTF-8.
- **Response:** `204 No Content`
- **Lỗi:** `400` (sai định dạng), `401` (thiếu token hoặc sai `currentPassword`)

---

### 3.3. Quản lý nhân viên (`/api/users` — chỉ `ADMIN`)

#### `GET /api/users`
- **Query params (tùy chọn):**
  - `role`: `ADMIN` | `MANAGER` | `CASHIER`
  - `isActive`: `true` | `false`
  - `page`: integer `>= 1` (mặc định `1`)
  - `pageSize`: integer `1..100` (mặc định `20`)
- **Response `200`:**
  ```json
  {
    "rows": [
      {
        "id": 2,
        "username": "cashier01",
        "fullName": "Nguyễn Văn An",
        "role": "CASHIER",
        "isActive": true,
        "createdAt": "2026-12-01T03:00:00.000Z"
      }
    ],
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
  ```
- **Lỗi:** `400`, `401`, `403`

#### `PATCH /api/users/:id`
Cập nhật thông tin nhân viên (ít nhất 1 field). Khi đặt `isActive: false`, toàn bộ `refreshToken` của tài khoản đó bị xóa ngay.

- **Body** (`additionalProperties: false`):
  ```json
  {
    "fullName": "Trần Thị Bình",
    "role": "MANAGER",
    "isActive": false
  }
  ```
  - `fullName`: `string (1..100) | null`
  - `role`: `MANAGER` | `CASHIER`
  - `isActive`: `boolean`
  - Không cho `ADMIN` tự khóa/tự đổi role của chính mình (`400`) hoặc sửa tài khoản `ADMIN` khác (`403`).
- **Response `200`:**
  ```json
  {
    "id": 2,
    "username": "cashier01",
    "fullName": "Trần Thị Bình",
    "role": "MANAGER",
    "isActive": false
  }
  ```
- **Lỗi:** `400`, `401`, `403`, `404`

#### `PATCH /api/users/:id/reset-password`
Đặt lại mật khẩu mới cho nhân viên và thu hồi toàn bộ `refreshToken` của tài khoản đó.

- **Body** (`additionalProperties: false`):
  ```json
  { "newPassword": "mat_khau_moi_tu_8_ky_tu" }
  ```
- **Response:** `204 No Content`
- **Lỗi:** `400`, `401`, `403`, `404`

---

### 3.4. Sản phẩm (`/api/products`)

#### `POST /api/products/:productId/units` *(`ADMIN`, `MANAGER`)*
Thêm đơn vị bán mới (VD: `lốc`, `thùng`) cho sản phẩm đã tồn tại.

- **Body:**
  ```json
  {
    "unit_name": "lốc",
    "conversion_rate": 6,
    "barcode": "8931234567891",
    "price": 55000
  }
  ```
  - `barcode`: tùy chọn, có thể `null`.
  - `price`: number `>= 0`.
- **Response `201`:**
  ```json
  {
    "id": 9,
    "unit_name": "lốc",
    "conversion_rate": 6,
    "barcode": "8931234567891",
    "price": "55000.00"
  }
  ```
- **Lỗi:** `400`, `401`, `403`, `404` (không tìm thấy sản phẩm), `409` (trùng barcode)

---

### 3.5. Kho hàng (`/api/inventory` — `ADMIN`, `MANAGER`)

#### `GET /api/inventory/batches`
Xem danh sách lô nhập kho (sắp xếp hạn dùng gần nhất trước).

- **Query params (tùy chọn):**
  - `productId`: integer `>= 1`
  - `status`: `ACTIVE` | `EXPIRED`
  - `expiringInDays`: integer `0..3650` (khi truyền mà không chọn `status`, mặc định chỉ lấy `ACTIVE` sắp hết hạn trong `N` ngày tới)
  - `page`: integer `>= 1` (mặc định `1`)
  - `pageSize`: integer `1..100` (mặc định `20`)
- **Response `200`:**
  ```json
  {
    "rows": [
      {
        "id": 10,
        "batchCode": "LO-001",
        "productId": 1,
        "productSku": "NUOC500",
        "productName": "Nước suối",
        "baseUnit": "chai",
        "importPrice": "6000.00",
        "manufacturingDate": null,
        "expiryDate": "2026-12-25T00:00:00.000Z",
        "initialQty": 100,
        "remainingQty": 24,
        "status": "ACTIVE",
        "createdAt": "2026-12-01T03:00:00.000Z"
      }
    ],
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
  ```
- **Lỗi:** `400`, `401`, `403`

#### `GET /api/inventory/low-stock`
Liệt kê sản phẩm đang kinh doanh (`isActive: true`) có tổng tồn bán được **`<= min_stock_threshold`**. *(Cache Redis 60s.)*

- **Response `200`:**
  ```json
  [
    {
      "id": 1,
      "sku": "NUOC500",
      "name": "Nước suối",
      "base_unit": "chai",
      "min_stock_threshold": 10,
      "available_base_qty": 6
    }
  ]
  ```
- **Lỗi:** `401`, `403`

#### `POST /api/inventory/adjust`
Điều chỉnh số lượng tồn theo lô và ghi sổ `stock_movements`.

- **Body** (`additionalProperties: false`):
  ```json
  {
    "batchId": 10,
    "type": "DAMAGED",
    "qtyChange": -2,
    "note": "Bể khi vận chuyển"
  }
  ```
  - `type`: `STOCKTAKE_ADJUST` | `DAMAGED` | `EXPIRED_WRITEOFF`
  - `qtyChange`:
    - `DAMAGED` / `EXPIRED_WRITEOFF`: bắt buộc **âm** (`< 0`).
    - `STOCKTAKE_ADJUST`: khác `0` (âm hoặc dương).
  - Tồn sau điều chỉnh phải nằm trong khoảng `0..2147483647`.
  - Khi `type = EXPIRED_WRITEOFF` và `afterQty === 0`, lô tự động chuyển sang `status = "EXPIRED"`.
- **Response `200`:**
  ```json
  {
    "batchId": 10,
    "beforeQty": 24,
    "afterQty": 22,
    "status": "ACTIVE"
  }
  ```
- **Lỗi:** `400`, `401`, `403`, `404`

#### `GET /api/inventory/movements`
Sổ lịch sử xuất / nhập / điều chỉnh kho (mới nhất trước).

- **Query params (tùy chọn):**
  - `productId`: integer `>= 1`
  - `batchId`: integer `>= 1`
  - `type`: `IMPORT` | `SALE` | `RETURN` | `EXPIRED_WRITEOFF` | `DAMAGED` | `STOCKTAKE_ADJUST`
  - `from`, `to`: `YYYY-MM-DD` (tính cả 2 ngày theo giờ Việt Nam `+07:00`, `from <= to`)
  - `page`, `pageSize` (mặc định `1`, `20`, tối đa `100`)
- **Response `200`:**
  ```json
  {
    "rows": [
      {
        "id": "99",
        "productId": 1,
        "productSku": "NUOC500",
        "productName": "Nước suối",
        "batchId": 10,
        "batchCode": "LO-001",
        "type": "DAMAGED",
        "qtyChange": -2,
        "beforeQty": 24,
        "afterQty": 22,
        "referenceType": "ADJUSTMENT",
        "referenceId": null,
        "unitCost": "6000.00",
        "note": "Bể khi vận chuyển",
        "createdBy": 5,
        "createdByUsername": "manager01",
        "createdAt": "2026-12-20T05:00:00.000Z"
      }
    ],
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
  ```
- **Lỗi:** `400`, `401`, `403`

---

### 3.6. Hóa đơn (`/api/orders`)

#### `POST /api/orders/:id/return` *(`MANAGER`, `ADMIN`)*
Hoàn trả **toàn bộ** hóa đơn đang ở trạng thái `COMPLETED`: đổi `status` sang `REFUNDED`, cộng lại số lượng về đúng các lô cũ (lô đã `EXPIRED` vẫn giữ nguyên `EXPIRED` để không bán lại), ghi `stock_movements` loại `RETURN`.

- **Path param:** `id` — chuỗi số BIGINT `orderId` (VD `42`).
- **Body** (tùy chọn, `additionalProperties: false`):
  ```json
  { "note": "Khách đổi ý trả lại" }
  ```
- **Response `200`:**
  ```json
  {
    "orderId": "42",
    "status": "REFUNDED",
    "restoredMovements": 1
  }
  ```
- **Lỗi:** `400` (ID/body sai), `401`, `403` (`CASHIER` bị chặn), `404` (không thấy đơn), `409` (đơn đã hoàn trả trước đó)

---

### 3.7. Báo cáo (`/api/reports` — `ADMIN`, `MANAGER`)

*(Tất cả báo cáo đều có cache Redis: `15 phút` cho khoảng ngày quá khứ, `2 phút` cho ngày hôm nay / valuation.)*

#### `GET /api/reports/sales/export`
Xuất báo cáo doanh thu ra file Excel `.xlsx` (dùng chung query params với `GET /api/reports/sales`: cặp `from` + `to` **hoặc** `shiftId`, `groupBy=day|month|shift`).

- **Response `200`:** binary file
  - `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
  - `Content-Disposition: attachment; filename="sales-report.xlsx"`
  - Các cột: `Kỳ`, `Số đơn`, `Doanh thu`, `Giá vốn`, `Lợi nhuận gộp`, `Đơn thiếu giá vốn`.
- **Lỗi:** `400`, `401`, `403`

#### `GET /api/reports/top-products`
Top sản phẩm bán chạy từ các đơn `COMPLETED`.

- **Query params (tùy chọn):**
  - `from`, `to`: `YYYY-MM-DD` (giờ VN `+07:00`, `from <= to`)
  - `limit`: integer `1..100` (mặc định `10`)
  - `sortBy`: `revenue` | `qty` (mặc định `revenue`)
- **Response `200`:**
  ```json
  {
    "sortBy": "revenue",
    "limit": 10,
    "rows": [
      {
        "productId": 1,
        "sku": "NUOC500",
        "name": "Nước suối",
        "totalBaseQty": 45,
        "revenue": "450000.00"
      }
    ]
  }
  ```
- **Lỗi:** `400`, `401`, `403`

#### `GET /api/reports/inventory-valuation`
Tổng giá trị tồn kho bán được theo giá nhập của từng lô (`ACTIVE`, chưa hết hạn, `remainingQty > 0`).

- **Response `200`:**
  ```json
  {
    "grandTotalValue": "100000.75",
    "items": [
      {
        "productId": 1,
        "sku": "NUOC500",
        "name": "Nước suối",
        "baseUnit": "chai",
        "totalBaseQty": 10,
        "totalValue": "80000.50"
      }
    ]
  }
  ```
- **Lỗi:** `401`, `403`

---

### 3.8. Thanh toán VietQR (`/api/payments/vietqr`)

Dùng **VietQR Quick Link (`img.vietqr.io`)** + **Webhook SePay**. `POST /api/pos/checkout` cũ vẫn giữ nguyên cho luồng tiền mặt / cũ. Khi có đơn `PENDING_PAYMENT` trong ca, `POST /api/shifts/close` sẽ trả `409`.

#### `POST /api/payments/vietqr` (`CASHIER`, `MANAGER`)
Hỗ trợ header `Idempotency-Key`. `payments` chỉ nhận `CASH`/`BANK`, đúng **1** dòng `BANK` là số nguyên dương VND. Trừ kho FEFO ngay và tạo đơn `PENDING_PAYMENT`.

- **Body:** giống `/api/pos/checkout` (`shiftId`, `items`, `payments`, `discountAmount` tùy chọn).
- **Response `201`:**
  ```json
  {
    "orderId": "42",
    "orderCode": "ORD539e1c9b9cb4d15dbe7bde04",
    "status": "PENDING_PAYMENT",
    "total": 20000,
    "bankAmount": 20000,
    "paymentCode": "MM4A7F9B2C1D",
    "qrUrl": "https://img.vietqr.io/image/VCB-0123456789-compact2.png?amount=20000&addInfo=MM4A7F9B2C1D&accountName=MINI%20MART",
    "bankInfo": { "bankId": "VCB", "accountNo": "0123456789", "accountName": "MINI MART", "template": "compact2" },
    "expiresAt": "2026-12-21T09:45:00.000Z"
  }
  ```
- **Lỗi:** `400`, `401`, `403`, `404`, `409`, `503` (chưa cấu hình `VIETQR_BANK_ID`/`VIETQR_ACCOUNT_NO`).

#### `GET /api/payments/vietqr/:orderId/status` (`CASHIER` đơn mình, `MANAGER`, `ADMIN`)
FE gọi định kỳ (poll) để biết đơn đã chuyển sang `COMPLETED` / `CANCELLED` hay quá hạn (`isExpired`).

- **Response `200`:** `{ orderId, orderCode, status, paymentStatus, total, bankAmount, paymentCode, qrUrl, expiresAt, paidAt, providerTxId, isExpired }`
- **Lỗi:** `400`, `401`, `403`, `404`.

#### `POST /api/payments/vietqr/:orderId/cancel` (`CASHIER` đơn mình, `MANAGER`, `ADMIN`)
Hủy đơn `PENDING_PAYMENT`, hoàn kho FEFO (`ORDER_CANCEL`), đổi sang `CANCELLED`. Đơn quá hạn cũng được BullMQ worker tự hủy mỗi phút.

- **Body (tùy chọn):** `{ "note": "Khách đổi ý" }`
- **Response `200`:** `{ "orderId": "42", "status": "CANCELLED", "restoredMovements": 1 }`
- **Lỗi:** `400`, `401`, `403`, `404`, `409`.

#### `POST /api/payments/vietqr/:orderId/confirm` (`MANAGER`, `ADMIN`)
Xác nhận thủ công dự phòng khi webhook SePay chậm/mất kết nối.

- **Body (tùy chọn):** `{ "referenceCode": "FT123456" }`
- **Response `200`:** `{ orderId, orderCode, status: "COMPLETED", paidAt, providerTxId }`
- **Lỗi:** `400`, `401`, `403`, `404`, `409`.

#### `POST /api/payments/vietqr/webhook` *(SePay — không dùng JWT)*
Xác thực bằng header `Authorization: Apikey <VIETQR_WEBHOOK_SECRET>`.

- **Body (chuẩn SePay):** `{ "id": 92704, "transferType": "in", "transferAmount": 20000, "content": "CHUYEN KHOAN MM4A7F9B2C1D", "accountNumber": "0123456789" }`
- **Response `200`:** `{ "success": true, "orderId": "42", "orderCode": "...", "status": "COMPLETED", "paidAt": "...", "providerTxId": "sepay:92704" }` (hoặc `{ "success": true, "ignored": true, "reason": "..." }`).
- **Lỗi:** `400`, `401`, `503`.

---

## 4. Checklist nhanh cho Frontend

- [ ] **Auth interceptor:** cập nhật lưu đè cả `accessToken` và `refreshToken` mới khi gọi `POST /api/auth/refresh`; gọi `POST /api/auth/logout` khi đăng xuất và thêm nút "Đăng xuất mọi thiết bị" (`POST /api/auth/logout-all`).
- [ ] **Tài khoản cá nhân:** màn hình hồ sơ (`GET /api/auth/me`) và đổi mật khẩu (`POST /api/auth/change-password`).
- [ ] **Quản lý nhân viên (`ADMIN`):** danh sách/lọc (`GET /api/users`), sửa/khóa/đổi vai trò (`PATCH /api/users/:id`), đặt lại mật khẩu (`PATCH /api/users/:id/reset-password`).
- [ ] **Sản phẩm & POS:** thêm input `min_stock_threshold`, nút thêm đơn vị bán mới (`POST /api/products/:productId/units`), ô giảm giá `discountAmount` ở màn hình thanh toán, xử lý `404` khi `unit_id` không tồn tại.
- [ ] **Quản lý kho (`ADMIN`/`MANAGER`):** tab danh sách lô & lọc sắp hết hạn (`GET /api/inventory/batches`), cảnh báo sắp hết hàng (`GET /api/inventory/low-stock`), form kiểm kê/báo hỏng/hủy hết hạn (`POST /api/inventory/adjust`), lịch sử kho (`GET /api/inventory/movements`).
- [ ] **Hóa đơn:** nút hoàn trả toàn đơn cho `MANAGER`/`ADMIN` (`POST /api/orders/:id/return`), hiển thị badge `REFUNDED`.
- [ ] **Báo cáo (`ADMIN`/`MANAGER`):** mở menu báo cáo cho `MANAGER`, thêm nút tải Excel (`GET /api/reports/sales/export`), biểu đồ top sản phẩm (`GET /api/reports/top-products`), thẻ tổng giá trị tồn kho (`GET /api/reports/inventory-valuation`).
- [ ] **Thanh toán VietQR:** màn hình hiển thị ảnh `qrUrl`, đếm ngược `expiresAt`, poll `GET /api/payments/vietqr/:orderId/status`, nút hủy (`POST /cancel`), nút xác nhận thủ công cho `MANAGER`/`ADMIN` (`POST /confirm`), và xử lý `409` khi đóng ca còn đơn `PENDING_PAYMENT`.
