# Mini Mart Backend

REST API cho danh mục sản phẩm, nhập lô, bán hàng theo hạn dùng và quản lý ca thu ngân.

## Chạy trên máy phát triển

1. Cài Node.js và Docker Compose. Dự án đã được kiểm tra với Node.js 24.
2. Nếu chưa có `.env`, sao chép `.env.example` thành `.env`. Đặt hai JWT secret khác nhau và điền `SEED_PASSWORD`. Khi dùng Docker Compose, giữ các giá trị `DB_USER`, `DB_PASSWORD` và `DB_NAME` khớp với các biến `POSTGRES_*` tương ứng.
3. Chạy các lệnh sau tại thư mục gốc dự án.

   ```sh
   docker compose up -d --wait postgres redis
   npm ci
   npm run migrate
   npm run seed
   npm start
   ```

   Trên Windows, dùng `npm.cmd` nếu PowerShell chặn `npm.ps1`. Lệnh seed tạo tài khoản từ `SEED_USERNAME`, `SEED_PASSWORD` và `SEED_ROLE`. Nếu tài khoản đã tồn tại, lệnh giữ nguyên mật khẩu và vai trò hiện tại.

4. Mở Swagger tại `http://localhost:3000/api-docs/`. Đăng nhập bằng tài khoản `MANAGER`, dùng `accessToken` để Authorize, rồi tạo sản phẩm, nhập lô, mở ca, thanh toán và đóng ca theo [hướng dẫn API cho mobile](docs/mobile-api-guide.md).

### Cấp tài khoản nhân viên

Để tạo tài khoản quản trị đầu tiên, đặt `SEED_ROLE=ADMIN`, chọn một `SEED_USERNAME` chưa tồn tại cùng mật khẩu tương ứng, rồi chạy `npm run seed`. Đăng nhập bằng tài khoản đó và dùng access token để gọi `POST /api/users`. API cấp tài khoản `CASHIER` hoặc `MANAGER`. Nếu bỏ qua `role`, tài khoản được cấp quyền `CASHIER`.

Chạy `npm test` để kiểm tra các quy tắc FEFO và checkout. Khi cập nhật từ phiên bản cũ, chạy lại `npm run migrate` để thêm cột và chỉ mục cho checkout. Nếu còn yêu cầu thanh toán gửi trước khi nâng cấp mà chưa rõ kết quả, đối soát đơn hàng trước khi gửi lại vì các key cũ chỉ nằm trong Redis.
