# SƠ ĐỒ TRÌNH TỰ: THANH TOÁN VIETQR & SỰ KIỆN BẤT ĐỒNG BỘ QUA RABBITMQ (A2 & A5)

Sơ đồ thể hiện luồng xử lý thanh toán tự động không chạm (Zero-touch Automated Payment), cơ chế kiểm soát bảo mật Webhook, xử lý Idempotent chống trùng lặp và đồng bộ sự kiện phân tán qua **RabbitMQ Message Broker**.

```mermaid
sequenceDiagram
    autonumber
    actor User as Khách Hàng (Payment.jsx)
    participant Bank as Ngân Hàng / App VietQR
    participant SePay as SePay Payment Gateway
    participant GW as API Gateway (Port 5000)
    participant S3 as 3-Payment-Service (Port 5003)
    participant RMQ as RabbitMQ (Exchange: sporty_events)
    participant S2 as 2-Booking-Service (Port 5002)

    User->>GW: POST /api/payment/request {bookingId: 101}
    GW->>S3: Chuyển tiếp yêu cầu sinh VietQR
    S3-->>GW: Trả về QuickLink VietQR (Napas247 MBBank 270320057979 + Số tiền + Mã SP2026102299)
    GW-->>User: Hiển thị mã QR động trên giao diện

    Note over User,Bank: Khách hàng quét mã QR trên ứng dụng ngân hàng và chuyển khoản
    User->>Bank: Xác thực chuyển khoản 300.000đ
    Bank-->>SePay: Biến động số dư tài khoản ngân hàng nhận tiền

    Note over SePay,GW: SePay gửi Webhook thông báo giao dịch thành công
    SePay->>GW: POST /api/payment/webhook (Header: Authorization Apikey SECRET_XYZ)
    GW->>S3: Chuyển tiếp Webhook tới Payment Service

    Note over S3: 1. Xác thực Webhook Secret & Kiểm tra Idempotency
    S3->>S3: IdempotencyService.acquireWebhookLock(refCode="TX_998877")
    alt Giao dịch đã được ghi nhận trước đó (Duplicate)
        S3-->>GW: HTTP 200 OK {"duplicate": true, "message": "Bỏ qua xử lý lặp"}
        GW-->>SePay: Hoàn tất (Không xử lý lại)
    else Giao dịch mới hợp lệ
        S3->>S3: Lưu payment_transactions & Cập nhật payments table (status="paid")
        
        Note over S3,RMQ: 2. Xuất bản sự kiện bất đồng bộ (Publish Event)
        S3->>RMQ: Publish "payment.succeeded" (Routing Key: payment.succeeded) {bookingCode: "SP2026102299", amount: 300000}
        S3-->>GW: HTTP 200 OK {"success": true}
        GW-->>SePay: Phản hồi 200 OK tiếp nhận thành công
    end

    Note over RMQ,S2: 3. Tiêu thụ sự kiện tại Booking Service (Event Consumer)
    RMQ->>S2: Consume event "payment.succeeded"
    Note over S2: Cập nhật CSDL nội bộ độc lập:
    S2->>S2: UPDATE bookings SET payment_status='paid', booking_status=N'Đã duyệt'
    S2->>S2: UPDATE booking_holds SET status='confirmed'
    S2->>S2: CheckInsService.generateCheckInToken(bookingId) -> Tạo Single-use QR Token

    Note over User,S2: 4. Đồng bộ giao diện người dùng
    par Polling hoặc WebSocket
        User->>GW: GET /api/bookings/101/payment-status
        GW->>S2: Tra cứu trạng thái
        S2-->>User: HTTP 200 OK {"payment_status": "paid", "booking_status": "Đã duyệt"}
    and Real-time Broadcast
        S2-->>User: Socket.io Event: booking_confirmed {bookingId: 101, qrToken: "QR_SP..."}
    end

    User->>User: Giao diện Payment.jsx tự động chuyển sang trang Hoàn Tất & Hiển thị mã QR Điểm danh
```
