# SƠ ĐỒ TRÌNH TỰ: QUÉT MÃ QR CHECK-IN MỘT LẦN DUY NHẤT (SINGLE-USE QR CODE)

Sơ đồ thể hiện quy trình điểm danh khách hàng vào sân thể thao bằng mã QR bảo mật, đảm bảo nguyên tắc **Single-Use Verification** (Chống tái sử dụng mã QR và chống gian lận vào sân).

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Khách Hàng (Đã Thanh Toán)
    actor Staff as Nhân Viên Quản Lý Sân (Staff)
    participant GW as API Gateway (Port 5000)
    participant S2 as 2-Booking-Service (Port 5002)
    participant DB as sporty_booking_db (Bảng check_ins)

    Customer->>Customer: Mở chi tiết đơn đặt trên điện thoại (Hiển thị mã QR)
    Customer->>Staff: Xuất trình mã QR tại quầy tiếp tân

    Staff->>GW: POST /api/check-ins/scan {token: "QR_SP2026102299_XYZ", staffId: 2}
    GW->>S2: Chuyển tiếp yêu cầu xác minh điểm danh

    Note over S2,DB: Kiểm tra tính hợp lệ & Trạng thái mã QR trong CSDL
    S2->>DB: SELECT id, booking_id, is_used, used_at FROM check_ins WHERE token = @token
    
    alt Trường hợp 1: Quét lần đầu tiên (Hợp lệ)
        DB-->>S2: Bản ghi tồn tại, is_used = 0 (Chưa sử dụng)
        S2->>DB: UPDATE check_ins SET is_used = 1, used_at = GETDATE(), staff_id = 2 WHERE id = @id
        S2->>DB: UPDATE bookings SET booking_status = N'Đang sử dụng' WHERE id = @bookingId
        
        S2-->>GW: HTTP 200 OK
        GW-->>Staff: Điểm danh THÀNH CÔNG! Hiển thị: Khách hàng Nguyễn Văn A, Sân 7A, Giờ: 19:00 - 20:00
        Staff-->>Customer: Hướng dẫn khách vào sân nhận bóng và đồ tập
    else Trường hợp 2: Quét lần hai với cùng mã QR (Phát hiện gian lận)
        DB-->>S2: Bản ghi tồn tại, NHƯNG is_used = 1 (Đã quét lúc 18:55 bởi Staff #2)
        Note over S2: Kích hoạt cơ chế từ chối tái sử dụng (Anti-Replay Attack)
        S2-->>GW: HTTP 400 Bad Request {"success": false, "message": "Mã QR này đã được quét điểm danh trước đó lúc 18:55!"}
        GW-->>Staff: CẢNH BÁO: Mã QR đã được sử dụng! Từ chối cho vào sân
        Staff-->>Customer: Thông báo mã QR không còn hiệu lực
    end
```
