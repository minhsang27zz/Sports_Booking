-- =====================================================================
-- SPORTY MICROSERVICES ARCHITECTURE - BOOKING SERVICE
-- Database: sporty_booking_db
-- Engine: Microsoft SQL Server 2019 / 2022
-- =====================================================================

IF NOT EXISTS (SELECT * FROM sys.databases WHERE name = 'sporty_booking_db')
BEGIN
    CREATE DATABASE sporty_booking_db;
END
GO

USE sporty_booking_db;
GO

-- 1. Promotions Table (Khuyến mãi / Mã giảm giá)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[promotions]') AND type in (N'U'))
BEGIN
    CREATE TABLE promotions (
        id INT IDENTITY(1,1) PRIMARY KEY,
        code NVARCHAR(50) NOT NULL UNIQUE,
        description NVARCHAR(255) NULL,
        discount_percentage INT CHECK (discount_percentage BETWEEN 1 AND 100),
        max_discount DECIMAL(10, 2) NULL,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        is_active BIT DEFAULT 1,
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE()
    );
    CREATE INDEX IX_promotions_code ON promotions(code);
END
GO

-- 2. Bookings Table (Đơn đặt sân)
-- Lưu ý: user_id và field_id là các định danh logic (Cross-Service Logical References),
-- không tạo FOREIGN KEY chéo database theo chuẩn Microservices Database-per-Service.
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[bookings]') AND type in (N'U'))
BEGIN
    CREATE TABLE bookings (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL,               -- Logical reference sang Users (Identity Service)
        field_id INT NOT NULL,              -- Logical reference sang Fields (Catalog Service)
        promotion_id INT NULL,              -- Khóa ngoại nội bộ sang Promotions
        booking_code NVARCHAR(30) NULL,     -- e.g., SP202605200001
        booking_date DATE NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        time_slots NVARCHAR(500) NULL,      -- e.g. 07:00, 14:00
        total_hours INT DEFAULT 1,          -- Tổng số giờ đặt
        original_price DECIMAL(10, 2) NULL,
        discount_amount DECIMAL(10, 2) NULL,
        total_price DECIMAL(10, 2) NOT NULL,

        -- Trạng thái đơn đặt sân
        booking_status NVARCHAR(50) DEFAULT N'Chờ thanh toán',
        status NVARCHAR(50) DEFAULT 'pending', -- Đồng bộ tương thích frontend

        -- Trạng thái thanh toán
        payment_status NVARCHAR(50) DEFAULT 'pending_payment',

        -- Thông tin giao dịch thanh toán QR
        payment_method NVARCHAR(50) NULL,
        paid_at DATETIME2 NULL,
        payment_transaction_id NVARCHAR(100) NULL,
        payment_expired_at DATETIME2 NULL,
        bank_account NVARCHAR(50) NULL,
        transfer_content NVARCHAR(255) NULL,

        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (promotion_id) REFERENCES promotions(id) ON DELETE SET NULL
    );
    CREATE INDEX IX_bookings_booking_code ON bookings(booking_code);
    CREATE INDEX IX_bookings_user_id ON bookings(user_id);
    CREATE INDEX IX_bookings_field_date ON bookings(field_id, booking_date);
    CREATE INDEX IX_bookings_status ON bookings(booking_status);
END
GO

-- 2.1 Booking Items Table (Chi tiết các khung giờ trong từng đơn đặt sân - Hỗ trợ đặt nhiều khung giờ)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[booking_items]') AND type in (N'U'))
BEGIN
    CREATE TABLE booking_items (
        id INT IDENTITY(1,1) PRIMARY KEY,
        booking_id INT NOT NULL,
        field_id INT NOT NULL,
        booking_date DATE NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        slot_label NVARCHAR(50) NULL,
        price DECIMAL(10, 2) NOT NULL,
        created_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
    );
    CREATE INDEX IX_booking_items_slot ON booking_items(field_id, booking_date, start_time, end_time);
    CREATE INDEX IX_booking_items_booking_id ON booking_items(booking_id);
END
GO

-- 3. Booking Holds Table (Cơ chế giữ chỗ tạm thời - Locking Slot phòng chống race-condition / double booking)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[booking_holds]') AND type in (N'U'))
BEGIN
    CREATE TABLE booking_holds (
        id INT IDENTITY(1,1) PRIMARY KEY,
        field_id INT NOT NULL,              -- Logical reference sang Field
        user_id INT NOT NULL,               -- Logical reference sang User
        hold_token NVARCHAR(100) NOT NULL UNIQUE,
        booking_date DATE NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        expires_at DATETIME2 NOT NULL,      -- Mặc định hết hạn sau 10 phút nếu chưa hoàn tất
        status NVARCHAR(30) DEFAULT 'holding' CHECK (status IN ('holding', 'confirmed', 'expired', 'released')),
        created_at DATETIME2 DEFAULT GETDATE()
    );
    CREATE INDEX IX_booking_holds_slot ON booking_holds(field_id, booking_date, start_time, end_time);
    CREATE INDEX IX_booking_holds_token ON booking_holds(hold_token);
END
GO

-- 4. Check-Ins Table (Quản lý quét mã QR điểm danh khách vào sân thực tế)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[check_ins]') AND type in (N'U'))
BEGIN
    CREATE TABLE check_ins (
        id INT IDENTITY(1,1) PRIMARY KEY,
        booking_id INT NOT NULL,            -- Khóa ngoại nội bộ với Bookings
        qr_checkin_token NVARCHAR(150) NOT NULL UNIQUE,
        checkin_time DATETIME2 NULL,
        staff_id INT NULL,                  -- Nhân viên phụ trách quét QR điểm danh
        status NVARCHAR(30) DEFAULT 'pending' CHECK (status IN ('pending', 'checked_in', 'no_show', 'cancelled')),
        is_used BIT DEFAULT 0,              -- Cờ đánh dấu đã quét mã QR
        used_at DATETIME2 NULL,             -- Thời điểm quét xác nhận vào sân
        notes NVARCHAR(500) NULL,
        created_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
    );
    CREATE INDEX IX_check_ins_token ON check_ins(qr_checkin_token);
    CREATE INDEX IX_check_ins_booking ON check_ins(booking_id);
END
GO

-- 5. Pricing Locks Table (Khóa giá động do AI Dynamic Pricing cấp phép trong phiên đặt)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[pricing_locks]') AND type in (N'U'))
BEGIN
    CREATE TABLE pricing_locks (
        id INT IDENTITY(1,1) PRIMARY KEY,
        field_id INT NOT NULL,
        user_id INT NOT NULL,
        slot_date DATE NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        locked_price DECIMAL(10, 2) NOT NULL,
        lock_token NVARCHAR(100) NOT NULL UNIQUE,
        expires_at DATETIME2 NOT NULL,
        created_at DATETIME2 DEFAULT GETDATE()
    );
    CREATE INDEX IX_pricing_locks_token ON pricing_locks(lock_token);
END
GO

-- =====================================================================
-- SEED INITIAL DATA (Booking Service)
-- =====================================================================

IF NOT EXISTS (SELECT 1 FROM promotions)
BEGIN
    INSERT INTO promotions (code, description, discount_percentage, max_discount, start_date, end_date) VALUES
    (N'WELCOME2026', N'Giảm 20% cho khách hàng mới', 20, 50000, '2026-01-01', '2026-12-31'),
    (N'SUMMERFUN', N'Giảm 10% mùa hè', 10, 30000, '2026-06-01', '2026-08-31'),
    (N'HUGE50', N'Giảm 50% sự kiện cực sốc', 50, 100000, '2026-04-01', '2026-05-01');
END
GO

IF NOT EXISTS (SELECT 1 FROM bookings)
BEGIN
    INSERT INTO bookings (user_id, field_id, promotion_id, booking_code, booking_date, start_time, end_time, total_price, booking_status, status, payment_status, payment_method, paid_at, payment_transaction_id)
    VALUES 
    (9, 1, 1, N'SP202604010001', CAST(GETDATE() AS DATE), '18:00', '19:00', 160000, N'Đã duyệt', 'confirmed', 'paid', N'VNPay', GETDATE(), N'TRA-1ASDFQWER'),
    (4, 3, NULL, N'SP202604010002', CAST(GETDATE() AS DATE), '08:00', '09:00', 50000, N'Đã duyệt', 'confirmed', 'paid', N'QR_BANKING', GETDATE(), N'MB-98721345'),
    (5, 5, NULL, N'SP202604010003', CAST(GETDATE() AS DATE), '17:00', '18:00', 150000, N'Chờ thanh toán', 'pending', 'pending_payment', N'QR_BANKING', NULL, NULL);
END
GO
