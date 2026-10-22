# SƠ ĐỒ TRÌNH TỰ: GIỮ CHỖ THỜI GIAN THỰC & CHỐNG DOUBLE-BOOKING

Sơ đồ thể hiện cơ chế khóa cơ sở dữ liệu đồng thời (**SERIALIZABLE Transaction & UPDLOCK, HOLDLOCK**) kết hợp phát sóng trạng thái thời gian thực (**Socket.io Real-time Broadcast**) tại `2-booking-service`.

```mermaid
sequenceDiagram
    autonumber
    actor ClientA as Khách Hàng A
    actor ClientB as Khách Hàng B
    participant GW as API Gateway (Port 5000)
    participant S2 as 2-Booking-Service (Port 5002)
    participant DB as sporty_booking_db (MSSQL)
    participant WS as Socket.io Gateway (court-status)

    Note over ClientA,ClientB: Khách A và Khách B cùng bấm chọn Slot 19:00 sân #1 tại cùng một mili-giây

    par Yêu cầu đồng thời (Race Condition)
        ClientA->>GW: POST /api/booking-holds/hold {fieldId: 1, date: "2026-10-23", time: "19:00"}
        ClientB->>GW: POST /api/booking-holds/hold {fieldId: 1, date: "2026-10-23", time: "19:00"}
    end

    GW->>S2: Chuyển tiếp Request A
    GW->>S2: Chuyển tiếp Request B

    Note over S2,DB: Giao dịch A chiếm được UPDLOCK trên bản ghi
    S2->>DB: BEGIN TRANSACTION (ISOLATION LEVEL SERIALIZABLE)
    S2->>DB: SELECT TOP 1 FROM booking_holds WITH (UPDLOCK, HOLDLOCK) WHERE slot="19:00"
    DB-->>S2: Chưa có ai giữ -> Trống (Lock Acquired)
    
    Note over S2,DB: Giao dịch B bị hàng đợi khóa (Lock Wait) chờ Transaction A hoàn tất
    S2->>DB: INSERT INTO booking_holds (hold_token, status="holding", expires_at=+10 mins)
    S2->>DB: COMMIT TRANSACTION
    
    S2-->>GW: HTTP 200 OK {success: true, holdToken: "HOLD_123_A", expiresAt: "19:10"}
    GW-->>ClientA: Giữ sân thành công! Đồng hồ đếm ngược 10:00 bắt đầu

    Note over S2,WS: Phát sự kiện thời gian thực tới tất cả Clients
    S2->>WS: broadcastSlotHold({fieldId: 1, time: "19:00", status: "held"})
    WS-->>ClientB: Event: slot_held (Khung giờ chuyển sang màu xám/khóa)

    Note over S2,DB: Giao dịch B tiếp tục chạy sau khi A commit -> Gặp xung đột
    S2->>DB: SELECT TOP 1 FROM booking_holds WITH (UPDLOCK, HOLDLOCK)
    DB-->>S2: Phát hiện bản ghi của Client A đang holding (Conflict)
    S2->>DB: ROLLBACK TRANSACTION
    
    S2-->>GW: HTTP 409 Conflict {"message": "Khung giờ này đang có người khác giữ chỗ!"}
    GW-->>ClientB: Báo lỗi xung đột, yêu cầu chọn khung giờ khác

    opt Trường hợp hết hạn giữ chỗ (TTL Expiration)
        Note over S2: Timer 10 phút hết hạn mà Client A chưa thanh toán
        S2->>DB: UPDATE booking_holds SET status='expired' WHERE hold_token="HOLD_123_A"
        S2->>WS: broadcastSlotReleased({fieldId: 1, time: "19:00"})
        WS-->>ClientA: Event: slot_released (Hết hạn giữ chỗ)
        WS-->>ClientB: Event: slot_released (Khung giờ mở lại màu xanh)
    end
```
