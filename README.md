# Mini Mart Backend

REST API (Express 5 + Prisma + PostgreSQL + Redis/BullMQ) cho quản lý tài khoản, danh mục sản phẩm, kho theo hạn dùng (FEFO), bán hàng, ca thu ngân, hoàn trả hóa đơn và báo cáo doanh thu.

## Chạy trên máy phát triển

1. Cài Node.js và Docker Compose. Dự án đã được kiểm tra với Node.js 24.
2. Tạo file `.env` tại thư mục gốc với các biến môi trường cần thiết:

   ```env
   PORT=3000

   # Database (Prisma)
   DATABASE_URL="postgresql://admin:secret@127.0.0.1:5432/minimart?schema=public"
   POSTGRES_USER=admin
   POSTGRES_PASSWORD=secret
   POSTGRES_DB=minimart

   # Redis (BullMQ jobs + cache)
   REDIS_HOST=localhost
   REDIS_PORT=6379

   # Auth (access token JWT; refresh token lưu SHA-256 hash trong PostgreSQL)
   JWT_SECRET=thay_bang_chuoi_bi_mat_manh
   JWT_EXPIRES=15m

   # CORS (tùy chọn, phân tách bằng dấu phẩy; để trống sẽ mở cho dev)
   # CORS_ORIGIN=http://localhost:5173

   # VietQR (BANK) + SePay Webhook
   # VIETQR_BANK_ID=VCB
   # VIETQR_ACCOUNT_NO=0123456789
   # VIETQR_ACCOUNT_NAME=MINI MART
   # VIETQR_TEMPLATE=compact2
   # VIETQR_CODE_PREFIX=MM
   # VIETQR_EXPIRES_MINUTES=15
   # VIETQR_WEBHOOK_SECRET=thay_bang_api_key_sepay

   # Seed accounts (tùy chọn; mặc định admin / 123456 chỉ dùng cho dev)
   SEED_ADMIN_USERNAME=admin
   SEED_ADMIN_PASSWORD=thay_mat_khau_manh
   # SEED_USERNAME=minimart_manager
   # SEED_PASSWORD=thay_mat_khau_manh
   # SEED_ROLE=MANAGER
   ```

3. Chạy các lệnh sau tại thư mục gốc dự án (trên Windows, dùng `npm.cmd` nếu PowerShell chặn `npm.ps1`):

   ```sh
   docker compose up -d --wait postgres redis
   npm ci
   npm run migrate
   npm run seed
   npm start
   ```

   Database được quản lý theo hướng **code-first** qua Prisma (`prisma/schema.prisma` và `prisma/migrations/`):
   - Khi sửa `prisma/schema.prisma` ở môi trường dev: `npm run migrate:dev -- --name <ten_migration>`
   - Áp dụng các migration đã commit: `npm run migrate` (`prisma migrate deploy`)
   - Sinh lại Prisma Client sau khi sửa schema (tắt server đang chạy trước nếu gặp lỗi `EPERM` trên Windows): `npm run db:generate`

## Tài liệu API & Endpoint hệ thống

- **Swagger UI:** `http://localhost:3000/api-docs/`
- **OpenAPI JSON:** `http://localhost:3000/api-docs.json`
- **Healthcheck:** `http://localhost:3000/health`
- **Các API mới & thay đổi cho Frontend:** [docs/frontend-new-apis.md](docs/frontend-new-apis.md)
- **Hướng dẫn API cho mobile (luồng lõi):** [docs/mobile-api-guide.md](docs/mobile-api-guide.md) *(lưu ý đọc kèm `docs/frontend-new-apis.md` để cập nhật format `/api/auth/refresh` và phân quyền mới)*

## Cấp tài khoản & Phân quyền

- `npm run seed` (`prisma/seed.js`) tự tạo tài khoản `ADMIN` từ `SEED_ADMIN_USERNAME`/`SEED_ADMIN_PASSWORD` (mặc định `admin` / `123456` — **chỉ dùng cho local dev**, hãy đặt mật khẩu mạnh ở môi trường dùng chung). Nếu có khai báo `SEED_USERNAME` và `SEED_PASSWORD`, script sẽ tạo thêm tài khoản tương ứng (`SEED_ROLE` mặc định là `MANAGER`). Tài khoản đã tồn tại được giữ nguyên (`skipDuplicates: true`).
- Đăng nhập bằng `ADMIN` qua `POST /api/auth/login`, lấy `accessToken` để Authorize trên Swagger rồi quản lý tài khoản nhân viên (`GET`/`POST /api/users`, `PATCH /api/users/:id`, `PATCH /api/users/:id/reset-password`).

## Redis & Kiểm thử

- **Redis** được dùng cho:
  - **BullMQ jobs** chạy định kỳ: kiểm tra & hủy lô hết hạn (`expiryWorker.js`, 01:00 hằng ngày), dọn refresh token hết hạn (`tokenCleanupWorker.js`, 03:00 hằng ngày) và tự hủy & hoàn kho đơn VietQR quá hạn (`vietqrExpiryWorker.js`, mỗi phút).
  - **Cache fail-open** (`src/config/cache.js`): metadata sản phẩm/barcode (`600s`, tách khỏi tồn kho live), cảnh báo tồn thấp (`60s`) và các báo cáo (`900s` quá khứ / `120s` hôm nay & định giá tồn kho). Nếu Redis tắt, API tự fallback về PostgreSQL.
- Chạy toàn bộ unit test:

  ```sh
  npm test
  ```
