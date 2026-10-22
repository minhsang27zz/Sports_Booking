# 📖 HƯỚNG DẪN THỬ NGHIỆM VÀ GIẢ LẬP SEPAY WEBHOOK TRÊN MÔI TRƯỜNG LOCAL (PHASE 4)

Tài liệu này cung cấp hướng dẫn chi tiết dành cho Nhà phát triển (Developer), Kỹ sư QA/QC và Quản trị viên để kiểm thử toàn diện luồng thanh toán trực tuyến **VietQR** và **SePay Webhook** trong kiến trúc Microservices của hệ thống SPORTY.

---

## 1. Kiến Trúc & Luồng Thanh Toán Tự Động

```
  +------------------+         +--------------------+         +---------------------+
  |   Frontend UI    | ------> |    API Gateway     | ------> | 3-Payment-Service   |
  |  (Payment.jsx)   | (POST)  |    (Port 5000)     |         |    (Port 5003)      |
  +------------------+         +--------------------+         +---------------------+
           |                                                             |
           | 1. Poll trạng thái (/api/bookings/:id/payment-status)        | 2. Lưu payment 'pending'
           v                                                             v
  +------------------+                                        +---------------------+
  | 2-Booking-Service| <====================================  | RabbitMQ / Fallback |
  |   (Port 5002)    |       Sự kiện 'PaymentConfirmed'       |    sporty_events    |
  +------------------+                                        +---------------------+
           |
           | Kích hoạt:
           | - Đổi trạng thái -> 'paid', 'confirmed', 'Đã duyệt'
           | - Sinh mã QR Check-in dùng một lần
           | - Cập nhật booking_holds -> 'confirmed'
           | - Phát Socket.io real-time broadcast
```

---

## 2. Cấu Hình Biến Môi Trường (.env)

Tệp `services/3-payment-service/.env` hoặc `.env` tại thư mục gốc:

```env
PORT=5003
PAYMENT_DB_NAME=sporty_payment_db
DB_SERVER=localhost
DB_USER=sa
DB_PASSWORD=your_mssql_password
DB_PORT=1433

# Cấu hình Ngân hàng VietQR
BANK_CODE=MB
BANK_ACCOUNT_NO=270320057979
BANK_ACCOUNT_NAME=TRUONG MINH SANG
VIETQR_TEMPLATE=compact

# Khóa bảo mật Webhook SePay
SEPAY_WEBHOOK_SECRET=SEPAY_SECURE_TOKEN_2026_XYZ
SEPAY_API_KEY=SEPAY_SECURE_TOKEN_2026_XYZ

# Kết nối RabbitMQ & Booking Service
RABBITMQ_URI=amqp://guest:guest@localhost:5672
BOOKING_SERVICE_URL=http://localhost:5002
```

---

## 3. Quy Chuẩn Xác Thực Bảo Mật Webhook

SePay Gateway gửi yêu cầu webhook qua phương thức `POST` kèm khóa API trong header:

```http
POST /api/payment/webhook HTTP/1.1
Host: localhost:5000
Content-Type: application/json
Authorization: Apikey SEPAY_SECURE_TOKEN_2026_XYZ
```

- Nếu `SEPAY_WEBHOOK_SECRET` được cấu hình, mọi request không có hoặc sai header `Authorization` sẽ bị từ chối với HTTP `401 Unauthorized`.
- Trong môi trường local development, nếu biến `SEPAY_WEBHOOK_SECRET` để trống, hệ thống sẽ tự động chấp nhận payload để thuận tiện cho việc debug.

---

## 4. Cơ Chế Xử Lý Idempotent Chống Ghi Nhận Trùng (Idempotency)

SePay có thể gửi lại (retry) cùng 1 webhook nhiều lần do độ trễ mạng hoặc timeout. Hệ thống SPORTY áp dụng cơ chế 2 lớp bảo vệ:

1. **Khóa phân tán & Transaction mức SERIALIZABLE** tại `IdempotencyService`:
   - Bảng `payment_transactions` lưu `reference_code` (mã giao dịch duy nhất từ ngân hàng/SePay).
   - Truy vấn với gợi ý khóa `WITH (UPDLOCK, HOLDLOCK)`.
   - Nếu `reference_code` đã tồn tại, transaction rollback ngay lập tức và trả về HTTP `200 OK` với thông điệp:
     ```json
     {
       "success": true,
       "message": "Giao dịch đã được ghi nhận trước đó, bỏ qua xử lý lặp.",
       "duplicate": true,
       "referenceCode": "TX_998877"
     }
     ```
2. **Unique Filtered Index trên MSSQL**:
   - `UQ_payment_tx_reference_code` trên `payment_transactions (reference_code)` và `UQ_payments_transaction_code` trên `payments (transaction_code)`.
   - Bắt các mã lỗi MSSQL `2601` và `2627` để triệt tiêu race-condition khi có 20+ request đồng thời.

---

## 5. Mẫu Payload Chuẩn Của SePay Webhook

Dưới đây là cấu trúc payload JSON thực tế từ SePay:

```json
{
  "id": 99887766,
  "gateway": "MBBank",
  "transactionDate": "2026-10-22 10:30:00",
  "accountNumber": "270320057979",
  "subAccount": null,
  "transferType": "in",
  "transferAmount": 160000,
  "accumulated": 5000000,
  "code": null,
  "content": "SP202610227603 chuyen tien san bong A",
  "referenceCode": "MBVCB.99887766",
  "description": "SP202610227603 chuyen tien san bong A"
}
```

> **Lưu ý quan trọng**: Trường `content` hoặc `description` **bắt buộc phải chứa mã đơn** dạng `SP...` (ví dụ `SP202610227603`) để Payment Service đối chiếu và tìm đơn đặt sân tương ứng.

---

## 6. Hướng Dẫn Thử Nghiệm Bằng cURL / PowerShell / Postman

### Cách 1: Sử dụng cURL (Command Line)

```bash
# 1. Gọi khởi tạo mã QR thanh toán (Tương tự khi khách mở trang Payment.jsx)
curl -X POST http://localhost:5000/api/payment/request \
  -H "Content-Type: application/json" \
  -d '{"bookingId": 1}'

# 2. Giả lập SePay gửi Webhook thành công
curl -X POST http://localhost:5000/api/payment/webhook \
  -H "Content-Type: application/json" \
  -H "Authorization: Apikey SEPAY_SECURE_TOKEN_2026_XYZ" \
  -d '{
    "id": 12345678,
    "gateway": "MBBank",
    "transactionDate": "2026-10-22 10:30:00",
    "accountNumber": "270320057979",
    "transferType": "in",
    "transferAmount": 160000,
    "content": "SP202604010001 thanh toan san",
    "description": "SP202604010001 thanh toan san"
  }'

# 3. Gửi lại chính xác webhook trên lần 2 để kiểm tra Idempotency
# Kết quả mong đợi: Trả về duplicate=true, không tạo thêm bản ghi, không bắn event lặp
curl -X POST http://localhost:5000/api/payment/webhook \
  -H "Content-Type: application/json" \
  -H "Authorization: Apikey SEPAY_SECURE_TOKEN_2026_XYZ" \
  -d '{
    "id": 12345678,
    "gateway": "MBBank",
    "transactionDate": "2026-10-22 10:30:00",
    "accountNumber": "270320057979",
    "transferType": "in",
    "transferAmount": 160000,
    "content": "SP202604010001 thanh toan san",
    "description": "SP202604010001 thanh toan san"
  }'
```

### Cách 2: Sử dụng PowerShell trên Windows

```powershell
# Giả lập Webhook SePay
$headers = @{
  "Content-Type"  = "application/json"
  "Authorization" = "Apikey SEPAY_SECURE_TOKEN_2026_XYZ"
}
$body = @{
  id             = [int]((Get-Date).Ticks % 10000000)
  gateway        = "MBBank"
  transferAmount = 160000
  content        = "SP202604010001 thanh toan"
} | ConvertTo-Json

Invoke-RestMethod -Uri "http://localhost:5000/api/payment/webhook" -Method POST -Headers $headers -Body $body
```

### Cách 3: Sử dụng nút Giả Lập trên giao diện Web (Payment.jsx)

1. Người dùng đặt sân tại trang chủ, hệ thống chuyển sang `/payment?bookingId=...`.
2. Trên màn hình quét mã QR có nút bấm **[⚡ Mô phỏng thanh toán SePay]**.
3. Khi click, frontend tự động gọi:
   `POST http://localhost:5000/api/payment/simulate-webhook/{bookingCode}`
4. Giao diện sau 3 giây sẽ tự động chuyển sang trạng thái **"Thanh toán thành công"** và hiển thị mã QR Check-in để vào sân!

---

## 7. Các API Đối Soát Doanh Thu Dành Cho Quản Trị Viên (Admin)

| Phương thức | Đường dẫn API | Chức năng |
|:---:|:---|:---|
| `GET` | `/api/admin/payments` | Tra cứu lịch sử thanh toán, lọc theo ngày/trạng thái/từ khóa |
| `GET` | `/api/admin/payments/stats` | Báo cáo tổng doanh thu, số tiền chờ, tỷ lệ thành công |
| `GET` | `/api/admin/payments/reconciliations` | Danh sách lịch sử các đợt đối soát tài chính |
| `POST` | `/api/admin/payments/reconcile` | Chạy phiên đối soát tài chính theo ngày (so sánh hệ thống vs ngân hàng) |
| `GET` | `/api/admin/payments/:id` | Xem chi tiết 1 giao dịch thanh toán kèm toàn bộ raw payload webhook |

---

## 8. Kết Luận
Với kiến trúc trên, **3-Payment-Service** bảo đảm:
- Tính an toàn bảo mật tuyệt đối cho Webhook.
- Tính toàn vẹn dữ liệu với cơ chế **Idempotency** chống xử lý trùng lặp.
- Khả năng phục hồi cao (**Fault-tolerant**) với RabbitMQ Retry và Fallback REST đồng bộ sang Booking Service.
- Giữ nguyên 100% giao diện và tương thích hoàn toàn với frontend `Payment.jsx`.
