# Nhật ký Thay đổi Logic & File — Mini Mart Backend

Tài liệu này ghi nhận chi tiết toàn bộ các file đã tạo mới / chỉnh sửa và những logic nghiệp vụ đã thay đổi trong đợt chuẩn hóa vừa rồi.

> **Lưu ý về cơ sở dữ liệu & bảo mật:**
> - **Đã tách bảng `roles`** và chuyển `users.role` sang `users.role_id` (FK tới `roles.id`), kèm migration bảo toàn dữ liệu cũ.
> - **Thu hồi JWT tạm thời trên Redis** qua key `user:{userId}:revoked_before` với TTL = `ACCESS_TOKEN_TTL_SECONDS` (không thêm cột DB, không dùng `jti` denylist hay bảng `sessions`).
> - **Không** thêm `token_version` trong DB và **không** thêm bảng `audit_logs`.

---

## 1. Cơ sở dữ liệu & Seed (`prisma/`)

### `prisma/schema.prisma` *(Sửa)*
- Bỏ `enum UserRole`, thêm `model Role` (bảng `roles`: `id`, `name` unique, `description`, `createdAt`, relation `users`).
- `model User`: thay cột `role UserRole` bằng `roleId Int @map("role_id")` + FK `role Role` + index `users_role_id`. Đặt tên các relation (`ShiftCashier`, `ShiftClosedBy`, `ShiftApprovedBy`, `OrderCashier`, `OrderRefundedBy`) để hỗ trợ nhiều FK trỏ tới `users`.
- `model Shift`: thêm `closedBy`, `approvedBy`, `approvedAt`, `approvalNote` (nullable) và quan hệ `closer`, `approver`, `refundedOrders`.
- `model Order`: thêm `discountReason`, `refundMethod`, `refundShiftId`, `refundedBy`, `refundedAt` (nullable), quan hệ `refundShift`, `refunder`, và index `orders_refund_shift_id`, `orders_status_idx`.
- `model InventoryBatch`: thêm unique composite `@@unique([productId, batchCode], map: "inventory_batches_product_batch_code_key")`.

### `prisma/migrations/20261222140000_roles_and_business_logic_fixes/migration.sql` *(Mới)*
- Tạo bảng `roles`, seed 3 vai trò mặc định (`ADMIN`, `MANAGER`, `CASHIER`).
- Thêm `users.role_id`, map dữ liệu cũ từ `users.role::text` sang `roles.id`, đặt `NOT NULL`, bỏ cột `role` và `DROP TYPE "user_role"`, thêm index và FK.
- Thêm các cột mới cho `shifts`, `orders`, index; tự đổi tên các lô trùng `(product_id, batch_code)` cũ bằng hậu tố `-<id>` (giữ nguyên mọi lô và FK) trước khi tạo unique index `inventory_batches_product_batch_code_key`.

### `prisma/seed.js` *(Sửa)*
- `upsert` đủ 3 vai trò mặc định vào bảng `roles` trước khi seed user bằng `roleId`.

---

## 2. Tiện ích ngày giờ & Background Job (`src/utils/`, `src/jobs/`)

### `src/utils/date.js` *(Mới)*
- Gom toàn bộ hàm ngày giờ nghiệp vụ theo múi giờ Việt Nam (`Asia/Ho_Chi_Minh`, `+07:00`) vào một nơi: `VN_TODAY_SQL`, `todayVnString()`, `todayVnDate()`, `startOfDayVn(dateStr)`, `nextDayVn(dateStr)`.

### `src/jobs/expiryWorker.js` *(Sửa)*
- Thay ngày UTC (`toISOString().slice(0, 10)`) bằng `todayVnDate()`.
- Thêm `tz: 'Asia/Ho_Chi_Minh'` vào lịch BullMQ `daily-expiry-check` (`0 1 * * *`).

---

## 3. Thu hồi JWT trên Redis & Tách bảng Role (`src/config/`, `src/middlewares/`, `src/modules/auth/`, `src/modules/users/`)

### `src/config/cache.js` *(Sửa)*
- Thêm `getAccessTokenTtlSeconds()` parse `process.env.JWT_EXPIRES` (hỗ trợ `s/m/h/d`, mặc định `900s`).
- Thêm `setUserRevokedBefore(userId, timestampMs = Date.now())`: ghi `SET user:{userId}:revoked_before <timestampMs> EX <ACCESS_TOKEN_TTL_SECONDS>` (fail-open).
- Thêm `getUserRevokedBefore(userId)`: trả `null` khi `!redis` (giữ `NODE_ENV === 'test'` không fallback DB) hoặc khi key không tồn tại; **không nuốt lỗi** khi Redis lỗi kết nối/timeout để middleware `auth.js` phân biệt và fallback sang PostgreSQL.

### `src/middlewares/auth.js` *(Sửa)*
- Chuyển sang `async function auth(req, res, next)`.
- Sau `jwt.verify` và kiểm tra `tokenUse`, đọc `revokedBefore = await getUserRevokedBefore(claims.sub ?? claims.id)`.
- Nếu Redis sống nhưng không có key (`null`) → cho qua, không query DB.
- Nếu Redis có key → trả `401` nếu `typeof claims.iat_ms !== 'number' || claims.iat_ms < revokedBefore`.
- Nếu Redis lỗi kết nối/timeout → fallback truy vấn `prisma.user.findUnique({ where: { id }, select: { isActive: true, role: { select: { name: true } } } })`, trả `401` nếu `!user || user.isActive !== true || user.role?.name !== claims.role`.

### `src/modules/auth/auth.service.js` *(Sửa)*
- `signAccessToken(user, issuedAtMs = Date.now())`: bổ sung claim `sub: String(user.id)` và `iat_ms: issuedAtMs`.
- Cập nhật các truy vấn `user` đọc qua quan hệ `role: { select: { name: true } }` và trả `role` dạng chuỗi (`ADMIN | MANAGER | CASHIER`) như cũ.
- `login`: trả thêm `username` và `fullName` trong `user` (`{ id, username, fullName, role }`).
- `revokeAllTokens(userId)`: xóa mọi refresh token trong DB + ghi `user:{userId}:revoked_before` lên Redis.
- `changePassword(userId, currentPassword, newPassword)`: trong transaction đổi mật khẩu, xóa mọi refresh token cũ, cấp refresh token mới; sau commit ghi `revoked_before` lên Redis và ký `accessToken` mới có `iat_ms = Math.max(Date.now(), revokedAt)` để thiết bị hiện tại không bị văng ra. Trả `{ accessToken, refreshToken }`.

### `src/modules/auth/auth.routes.js` *(Sửa)*
- `POST /api/auth/change-password`: đổi response từ `204` sang `200` JSON `{ accessToken, refreshToken }`.

### `src/modules/users/user.routes.js` *(Sửa)*
- Đổi `router.use(auth, authorize('ADMIN'))` thành `router.use(auth)`.
- Mở `GET /api/users` cho cả `ADMIN` và `MANAGER` (để `MANAGER` lọc lịch sử ca theo nhân viên).
- Giữ nguyên `authorize('ADMIN')` cho `POST /`, `PATCH /:id`, `PATCH /:id/reset-password`.

### `src/modules/users/user.service.js` *(Sửa)*
- Cập nhật toàn bộ query đọc/ghi `role` qua bảng `roles` (`connect: { name }`, `where.role = { name }`) và flatten `role: user.role.name` trong response.
- `updateEmployee`: khi khóa tài khoản (`isActive: false`) **hoặc đổi `role`**, xóa mọi refresh token trong DB và gọi `setUserRevokedBefore(targetId)` sau commit.
- `resetEmployeePassword`: xóa mọi refresh token trong DB và gọi `setUserRevokedBefore(targetId)` sau commit.

---

## 4. Bán hàng POS & VietQR (`src/modules/pos/`, `src/modules/payments/`)

### `src/modules/pos/pos.routes.js` *(Sửa)*
- Bỏ `MIXED` khỏi `payments[].method` (chỉ còn `CASH` và `BANK`).
- Đổi `payments[].amount` từ `.min(0)` sang `.gt(0)`; đổi mảng `payments` sang `.default([])` (cho phép rỗng khi đơn `0đ`).
- Thêm field `discountReason` (tùy chọn ở schema, bắt buộc trong service khi `discountAmount > 0`).
- Truyền `actorRole: req.user.role` xuống `checkout(...)`.

### `src/modules/pos/pos.service.js` *(Sửa)*
- Thêm `getCashierMaxDiscountPercent()` đọc `CASHIER_MAX_DISCOUNT_PERCENT` (mặc định `0%`).
- Khi `discountAmount > 0`: chặn `CASHIER` vượt trần (`403`), bắt buộc `discountReason` (`400`), đưa `discountReason` vào `checkoutFingerprint` và lưu vào `orders.discount_reason`.
- Kiểm tra `payments`: đơn `0đ` không nhận dòng thanh toán rác; đơn `> 0đ` bắt buộc có thanh toán khớp `total`.
- Đổi `CURRENT_DATE` trong câu SQL khóa lô FEFO sang `(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`.

### `src/modules/payments/payment.routes.js` & `src/modules/payments/payment.service.js` *(Sửa)*
- Đồng bộ `payments[].amount > 0`, thêm `discountReason`, và truyền `actorRole` xuống `checkoutPendingVietQR(...)` để hưởng cùng kiểm soát giảm giá và múi giờ VN.

---

## 5. Ca làm việc (`src/modules/shift/`)

### `src/modules/shift/shift.routes.js` *(Sửa)*
- Tách bạch quyền `ADMIN`:
  - `/current`, `/open`, `/close`: chỉ `CASHIER`, `MANAGER` (gỡ quyền mở/đóng ca khỏi `ADMIN`).
  - `/history`: `CASHIER`, `MANAGER`, `ADMIN`.
  - `/pending`, `/approve`, `POST /:id/force-close`: `MANAGER`, `ADMIN`.
- `POST /approve`: nhận thêm `note` tùy chọn và truyền `approverId: req.user.id`.
- Thêm `POST /:id/force-close`: yêu cầu `actualCash` và `note` bắt buộc (`>= 3` ký tự).

### `src/modules/shift/shift.service.js` *(Sửa)*
- Sửa `cashRevenueForShift` → `cashNetCentsForShift`:
  - Cộng `payments.amount` (`method = 'CASH'`, `order.shiftId = shiftId`, `order.status IN ('COMPLETED', 'REFUNDED')`).
  - Trừ `orders.total` (`status = 'REFUNDED'`, `refundMethod = 'CASH'`, `refundShiftId = shiftId`).
  - Đảm bảo không trừ 2 lần và không làm lệch các ca đã đóng trước đó.
- Tách helper `finalizeShiftCloseTx` dùng chung cho `closeShift` và `forceCloseShift`.
- Thêm `forceCloseShift({ shiftId, actorId, actualCash, note })`: khóa ca `OPEN` không ràng buộc `cashier_id`, kiểm tra không còn đơn `PENDING_PAYMENT`, lưu `closedBy`.
- Sửa `approveShift({ shiftId, approverId, note })`: chặn tự duyệt (`shift.cashierId === approverId` → `403`), lưu `approvedBy`, `approvedAt`, `approvalNote`.
- `listShiftHistory`: trả thêm `closedBy`, `approvedBy`, `approvedAt`, `approvalNote`.

---

## 6. Hóa đơn & Hoàn trả (`src/modules/orders/`)

### `src/modules/orders/order.routes.js` *(Sửa)*
- `GET /api/orders`: thêm filter tùy chọn `shiftId` và `status` (`PENDING_PAYMENT`, `COMPLETED`, `REFUNDED`, `CANCELLED`).
- `POST /api/orders/:id/return`: bắt buộc `note` (`>= 3` ký tự), bắt buộc `refundMethod` (`CASH | BANK`), và bắt buộc `refundShiftId` khi `refundMethod = CASH`.

### `src/modules/orders/order.service.js` *(Sửa)*
- Dùng `startOfDayVn`, `nextDayVn` từ `src/utils/date.js`.
- Áp dụng filter `shiftId`, `status` trong `listOrders`.
- Bổ sung `discountReason`, `refundMethod`, `refundShiftId`, `refundedBy`, `refundedAt` trong summary/detail.
- `returnOrder`: nếu hoàn `CASH`, khóa và kiểm tra `refundShiftId` đang `OPEN` thuộc người thao tác (`400` nếu sai); lưu đầy đủ `refundMethod`, `refundShiftId`, `refundedBy`, `refundedAt`.

---

## 7. Kho & Sản phẩm (`src/modules/inventory/`, `src/modules/products/`)

### `src/modules/inventory/inventory.routes.js` *(Sửa)*
- `POST /api/inventory/adjust`: bắt buộc `note` (`>= 3` ký tự).

### `src/modules/inventory/inventory.service.js` *(Sửa)*
- Dùng `todayVnString`, `todayVnDate`, `startOfDayVn`, `nextDayVn` từ `src/utils/date.js`.
- Thay `CURRENT_DATE` bằng `(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date` ở `sellableBatchCondition` và `listLowStock`.
- `importBatch`: chặn `expDate <= todayVnString()` (`400`), bắt `P2002` trùng `(productId, batchCode)` (`409`), lưu `unitCost: toMoney(importPrice)` cho movement `IMPORT`.
- `adjustBatch`: đọc thêm `expiry_date` trong `FOR UPDATE`, chặn `qtyChange > 0` nếu lô `EXPIRED` hoặc đã quá hạn (`400`).

### `src/modules/products/product.routes.js` *(Sửa)*
- Tách `productBase` trước `.refine()` để tương thích Zod v4 (`.pick()` không gọi được trên schema có refinement).
- `productInput`: bắt buộc mảng `units` có ít nhất 1 đơn vị `conversion_rate === 1`.
- `GET /api/products`: thêm query `search`, `page` (mặc định `1`), `pageSize` (mặc định `20`, tối đa `100`).

### `src/modules/products/product.service.js` *(Sửa)*
- `listProducts({ isActive, search, page, pageSize })`: hỗ trợ tìm kiếm không phân biệt hoa/thường theo `name`/`sku` và phân trang; trả `{ rows, page, pageSize, hasMore }`. Chỉ cache danh sách khi không có `search` (cache key gồm `isActive:page:pageSize`).

---

## 8. Báo cáo (`src/modules/reports/`)

### `src/modules/reports/report.routes.js` *(Sửa)*
- `GET /api/reports/inventory-valuation`: thêm query `includeInactive` (`'true' | 'false'`, mặc định `'false'`).

### `src/modules/reports/report.service.js` *(Sửa)*
- Dùng `todayVnString()` từ `src/utils/date.js`.
- `getSalesReport` & `exportSalesReportExcel`: bổ sung `refundedCount`, `refundedTotal`, `inventoryLoss` (tổng thất thoát từ `EXPIRED_WRITEOFF`, `DAMAGED`, `STOCKTAKE_ADJUST < 0` theo ngày/tháng giờ VN; `null` khi `groupBy = shift`), và `netProfitEstimate`. Dùng `UNION` buckets để không sót kỳ chỉ có hoàn trả hoặc thất thoát.
- `getTopProducts`: tính `grossRevenue` (trước giảm giá) và `netRevenue` (đã phân bổ `discount_total` theo tỷ trọng `line_total / subtotal`); gán `revenue = netRevenue` để khớp `sales` và sắp xếp theo `netRevenue` khi `sortBy = revenue`.
- `getInventoryValuation({ includeInactive = false })`: thay `CURRENT_DATE` bằng `(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`, mặc định lọc `p.is_active = true`, tách cache key theo `includeInactive`.

---

## 9. Tests (`tests/`)
- Cập nhật mock/assertion và bổ sung test cho toàn bộ thay đổi mới trên 8 file:
  - `tests/checkout.test.js`
  - `tests/catalog-shift.test.js`
  - `tests/orders.test.js`
  - `tests/inventory.test.js`
  - `tests/employee-accounts.test.js`
  - `tests/refresh-report.test.js`
  - `tests/vietqr.test.js`
  - `tests/cache.test.js`

---

## 10. Kết quả kiểm chứng

| Kiểm tra | Lệnh | Kết quả |
|---|---|---|
| Validate Prisma schema | `npx.cmd prisma validate` | Hợp lệ |
| Generate Prisma Client | `npx.cmd prisma generate` | Thành công (v6.19.3) |
| Smoke check app | `node -e "require('./src/app'); console.log('app loaded ok')"` | `app loaded ok` |
| Toàn bộ Jest tests | `npm.cmd test` | **9/9 suites, 117/117 tests passed** |
| Apply migration & kiểm tra drift | `prisma migrate resolve --rolled-back` → `prisma migrate deploy` → `prisma migrate status` → `prisma migrate diff --exit-code` | **Thành công** (`Database schema is up to date!`, `No difference detected.`). Đã tự khử trùng 2 cặp lô cũ (`LO-001` → `LO-001`, `LO-001-2`, `LO-001-3`; `ô` → `ô`, `ô-15`). |
| Seed idempotent | Chạy `npm.cmd run seed` 2 lần liên tiếp | **Thành công** (`Seed account already exists`), bảng `roles` đủ 3 vai trò và `users` map đúng `role_id`. |
| Fix tràn số `numeric(18,2)` | `src/modules/reports/report.service.js` | Đổi toàn bộ `::numeric(18,2)::text` sang `ROUND((...)::numeric, 2)::text` (không giới hạn precision 18) và xử lý số âm trong `decimalToBigIntCents`. |
| Đồng bộ OpenAPI 3.0 | `src/config/openapi.yaml` | Cập nhật schema khớp với toàn bộ contract mới (`login`, `change-password` 200, `users`, `products` pagination/search, `inventory` import/adjust, `orders` filter/return, `pos`/`payments` bỏ `MIXED` & `PositiveAmount`, `shifts` RBAC/force-close/approve, `reports` các trường mới & `includeInactive`). |
| Schemathesis (sau sửa) | `schemathesis run http://127.0.0.1:3099/api-docs.json` (40/42 ops, 2.579 test cases) | **0 `ST101` (500), 0 `ST103`, 0 `ST108`**. Còn 12 `ST202` (đều là ràng buộc chéo/trạng thái dữ liệu hợp lệ trả `400`). |
