-- Create Database
IF NOT EXISTS (SELECT * FROM sys.databases WHERE name = 'sport_booking_db')
BEGIN
    CREATE DATABASE sport_booking_db;
END
GO

USE sport_booking_db;
GO

-- 0. Roles Table (Normalization)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[roles]') AND type in (N'U'))
BEGIN
    CREATE TABLE roles (
        id INT PRIMARY KEY, -- 1: Admin, 2: Staff, 3: User
        name NVARCHAR(50) NOT NULL UNIQUE
    );
END
GO

-- Insert default roles
IF NOT EXISTS (SELECT 1 FROM roles)
BEGIN
    INSERT INTO roles (id, name) VALUES 
    (1, N'Admin'),
    (2, N'Staff'),
    (3, N'User');
END
GO

-- 1. Branches Table
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[branches]') AND type in (N'U'))
BEGIN
    CREATE TABLE branches (
        id INT IDENTITY(1,1) PRIMARY KEY,
        name NVARCHAR(255) NOT NULL,
        address NVARCHAR(255) NOT NULL,
        phone NVARCHAR(20),
        lat FLOAT,
        lng FLOAT,
        map_embed NVARCHAR(MAX),
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE()
    );
END
GO

-- 2. Users Table
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[users]') AND type in (N'U'))
BEGIN
    CREATE TABLE users (
        id INT IDENTITY(1,1) PRIMARY KEY,
        username NVARCHAR(100) NOT NULL UNIQUE,
        password NVARCHAR(255) NOT NULL,
        full_name NVARCHAR(100),
        email NVARCHAR(100),
        phone NVARCHAR(20) NOT NULL,
        role_id INT NOT NULL DEFAULT 3, 
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE NO ACTION
    );
END
GO

-- 3. Fields Table
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[fields]') AND type in (N'U'))
BEGIN
    CREATE TABLE fields (
        id INT IDENTITY(1,1) PRIMARY KEY,
        branch_id INT NULL,
        name NVARCHAR(255) NOT NULL,
        type NVARCHAR(100) NOT NULL, -- e.g., 'Bóng Đá', 'Cầu Lông', 'Tennis'
        price_per_hour DECIMAL(10, 2) NOT NULL,
        image_url NVARCHAR(255),
        status NVARCHAR(20) DEFAULT 'active' CHECK (status IN ('active', 'maintenance', 'inactive')),
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL
    );
END
GO

-- 4. Promotions Table (New - Giảm giá / Khuyến mãi)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[promotions]') AND type in (N'U'))
BEGIN
    CREATE TABLE promotions (
        id INT IDENTITY(1,1) PRIMARY KEY,
        code NVARCHAR(50) NOT NULL UNIQUE,
        description NVARCHAR(255),
        discount_percentage INT CHECK (discount_percentage BETWEEN 1 AND 100),
        max_discount DECIMAL(10, 2),
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        is_active BIT DEFAULT 1,
        created_at DATETIME2 DEFAULT GETDATE()
    );
END
GO

-- 5. Bookings Table
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[bookings]') AND type in (N'U'))
BEGIN
    CREATE TABLE bookings (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL,
        field_id INT NOT NULL,
        promotion_id INT NULL,
        booking_date DATE NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        total_price DECIMAL(10, 2) NOT NULL,

        -- Trạng thái đặt sân
        booking_status NVARCHAR(50) DEFAULT N'Chờ thanh toán' CHECK (booking_status IN (
            N'Chờ duyệt', N'Chờ thanh toán', N'Đã duyệt',
            N'Đã đặt sân', N'Đã huỷ', N'Hết hạn', N'Đã hoàn thành'
        )),

        -- Trạng thái thanh toán
        payment_status NVARCHAR(50) DEFAULT 'pending_payment' CHECK (payment_status IN (
            N'Chưa thanh toán', N'Đã thanh toán', N'Đã hoàn tiền',
            'pending_payment', 'paid', 'expired'
        )),

        -- Thông tin thanh toán QR
        booking_code NVARCHAR(30) NULL,          -- SP202605200001
        payment_method NVARCHAR(50) NULL,         -- QR_BANKING, CASH, etc.
        paid_at DATETIME2 NULL,
        payment_transaction_id NVARCHAR(100) NULL UNIQUE, -- mã GD ngân hàng (chống trùng)
        payment_expired_at DATETIME2 NULL,        -- hết hạn QR
        bank_account NVARCHAR(50) NULL,           -- số TK nhận
        transfer_content NVARCHAR(255) NULL,      -- nội dung CK = booking_code

        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE CASCADE,
        FOREIGN KEY (promotion_id) REFERENCES promotions(id) ON DELETE SET NULL
    );
    CREATE INDEX IX_bookings_booking_code ON bookings(booking_code);
END
GO


-- 6. Payments Table (New - Quản lý Thanh toán & Giao dịch)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[payments]') AND type in (N'U'))
BEGIN
    CREATE TABLE payments (
        id INT IDENTITY(1,1) PRIMARY KEY,
        booking_id INT NOT NULL,
        amount DECIMAL(10, 2) NOT NULL,
        transaction_code NVARCHAR(100) UNIQUE,
        payment_method NVARCHAR(50) DEFAULT N'VNPay' CHECK (payment_method IN (N'VNPay', N'MoMo', N'Tiền mặt', N'Chuyển khoản')),
        status NVARCHAR(50) DEFAULT N'Đang xử lý' CHECK (status IN (N'Đang xử lý', N'Thành công', N'Thất bại')),
        created_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
    );
END
GO

-- 7. Reviews Table (New - Đánh giá và Bình luận sân)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[reviews]') AND type in (N'U'))
BEGIN
    CREATE TABLE reviews (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL,
        field_id INT NOT NULL,
        rating INT NOT NULL CHECK (rating >= 1 AND rating <= 5),
        comment NVARCHAR(MAX),
        created_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE NO ACTION, -- Xoá tự động khi User chưa bị xoá, tránh đè Cycle Trigger
        FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE CASCADE
    );
END
GO

-- 8. Notifications Table (New - Hệ thống thông báo)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[notifications]') AND type in (N'U'))
BEGIN
    CREATE TABLE notifications (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL,
        title NVARCHAR(255) NOT NULL,
        content NVARCHAR(MAX) NOT NULL,
        is_read BIT DEFAULT 0,
        created_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
END
GO


-- ==========================================
-- INSERT DEMO DATA FOR WEBSITE
-- ==========================================

-- Insert Branches
IF NOT EXISTS (SELECT 1 FROM branches)
BEGIN
    INSERT INTO branches (name, address, phone, lat, lng, map_embed) VALUES 
    (N'SPORTY Quận 1', N'123 Lê Lợi, P. Bến Thành, Q.1, TP. HCM', N'(028) 3822 0000', 10.7716, 106.7012, N'https://www.google.com/maps/embed...'),
    (N'SPORTY Quận 7', N'56 Nguyễn Lương Bằng, P. Tân Phú, Q.7, TP. HCM', N'(028) 5410 6789', 10.7292, 106.7198, N'https://www.google.com/maps/embed...'),
    (N'SPORTY Thủ Đức', N'280 Võ Văn Ngân, P. Bình Thọ, TP. Thủ Đức', N'(028) 3720 1234', 10.8498, 106.7585, N'https://www.google.com/maps/embed...');
END

-- Insert Users (Bổ sung 10 User đa dạng, mật khẩu đã mã hoá bcrypt cho chuỗi '123456')
IF NOT EXISTS (SELECT 1 FROM users WHERE username = 'admin')
BEGIN
    INSERT INTO users (username, password, full_name, email, phone, role_id) VALUES 
    (N'admin', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Quản trị viên', N'admin@sporty.com', N'0123456789', 1),
    (N'staff', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Nhân viên CSKH', N'staff@sporty.com', N'0999888777', 2),
    (N'user', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Người dùng', N'user@gmail.com', N'0987654321', 3),
    (N'hoanghai99', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Nguyễn Hoàng Hải', N'hoanghai@gmail.com', N'0901234567', 3),
    (N'linhdan_le', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Lê Linh Đan', N'linhdan@gmail.com', N'0912345678', 3),
    (N'minhtuanbk', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Trần Minh Tuấn', N'tuan.tran@yahoo.com', N'0923456789', 3),
    (N'thuytien_ng', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Ngô Thuỷ Tiên', N'tien_ngo@outlook.com', N'0934567890', 3),
    (N'quocdat9x', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Phạm Quốc Đạt', N'dat.pham@live.com', N'0945678901', 3),
    (N'ngocmai_98', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Vũ Ngọc Mai', N'ngocmai98@gmail.com', N'0956789012', 3),
    (N'soccerboy', N'$2a$10$553fCd0dkH6R5AdKAt1HS.q8NVsdpRpC2eqes7nq9nOgJOF0rUklu', N'Đoàn Văn Hậu', N'hau.doan@vn.net', N'0967890123', 3);
END

-- Insert Fields (Nhiều sân hơn)
IF NOT EXISTS (SELECT 1 FROM fields)
BEGIN
    DECLARE @Branch1 INT = (SELECT TOP 1 id FROM branches WHERE name LIKE N'%Quận 1%');
    DECLARE @Branch2 INT = (SELECT TOP 1 id FROM branches WHERE name LIKE N'%Quận 7%');
    DECLARE @Branch3 INT = (SELECT TOP 1 id FROM branches WHERE name LIKE N'%Thủ Đức%');

    INSERT INTO fields (branch_id, name, type, price_per_hour, image_url, status) VALUES 
    (@Branch1, N'Sân bóng cỏ nhân tạo A', N'Bóng Đá', 200000, N'/soccer_bg.png', N'active'),
    (@Branch1, N'Sân bóng cỏ nhân tạo B', N'Bóng Đá', 220000, N'/soccer_bg.png', N'active'),
    (@Branch3, N'Sân cầu lông Sky (Sân 1)', N'Cầu Lông', 50000, N'/badminton_bg.png', N'active'),
    (@Branch3, N'Sân cầu lông Sky (Sân 2)', N'Cầu Lông', 50000, N'/badminton_bg.png', N'active'),
    (@Branch1, N'Sân Tennis Riverside', N'Tennis', 150000, N'/tennis_bg.png', N'active'),
    (@Branch2, N'Sân bóng rổ Đa Năng', N'Bóng Rổ', 80000, N'/basketball_bg.png', N'active'),
    (@Branch2, N'Sân bóng đá Mini C', N'Bóng Đá', 180000, N'/soccer_bg.png', N'active');
END
GO

-- Insert Promotions (Voucher Demo)
IF NOT EXISTS (SELECT 1 FROM promotions)
BEGIN
    INSERT INTO promotions (code, description, discount_percentage, max_discount, start_date, end_date) VALUES
    (N'WELCOME2026', N'Giảm 20% cho khách hàng mới', 20, 50000, '2026-01-01', '2026-12-31'),
    (N'SUMMERFUN', N'Giảm 10% mùa hè', 10, 30000, '2026-06-01', '2026-08-31'),
    (N'HUGE50', N'Giảm 50% sự kiện cực sốc', 50, 100000, '2026-04-01', '2026-05-01');
END
GO

-- Insert Reviews (Cảm nhận thật tế cho UI hiển thị đẹp)
IF NOT EXISTS (SELECT 1 FROM reviews)
BEGIN
    DECLARE @User1 INT = (SELECT TOP 1 id FROM users WHERE username = 'hoanghai99');
    DECLARE @User2 INT = (SELECT TOP 1 id FROM users WHERE username = 'linhdan_le');
    DECLARE @User3 INT = (SELECT TOP 1 id FROM users WHERE username = 'soccerboy');
    
    DECLARE @Field1 INT = (SELECT TOP 1 id FROM fields WHERE name LIKE N'%nhân tạo A%');
    DECLARE @Field2 INT = (SELECT TOP 1 id FROM fields WHERE name LIKE N'%cầu lông Sky (Sân 1)%');
    DECLARE @Field3 INT = (SELECT TOP 1 id FROM fields WHERE name LIKE N'%Tennis%');

    IF (@User1 IS NOT NULL AND @Field1 IS NOT NULL)
    BEGIN
        INSERT INTO reviews (user_id, field_id, rating, comment) VALUES 
        (@User1, @Field1, 5, N'Sân rất đẹp, mặt cỏ êm, ánh sáng đèn pha cực tốt cho buổi tối.'),
        (@User2, @Field2, 4, N'Sân cầu lông thảm chuẩn, tuy nhiên khu vực vệ sinh phòng thay đồ hơi nóng.'),
        (@User3, @Field1, 5, N'Tuyệt vời! Giá hợp lý so với các sân lân cận.'),
        (@User1, @Field3, 4, N'Mặt sân tennis chuẩn, nhặt bóng nhiệt tình.'),
        (@User2, @Field1, 3, N'Khá ổn nhưng cuối tuần đông quá đặt toàn hết sân.');
    END
END
GO

-- Insert Bookings & Notifications Demo
IF NOT EXISTS (SELECT 1 FROM bookings)
BEGIN
    DECLARE @Promo1 INT = (SELECT TOP 1 id FROM promotions WHERE code = 'WELCOME2026');
    DECLARE @User4 INT = (SELECT TOP 1 id FROM users WHERE username = 'ngocmai_98');
    DECLARE @Field4 INT = (SELECT TOP 1 id FROM fields WHERE name LIKE N'%nhân tạo A%');

    IF (@User4 IS NOT NULL AND @Field4 IS NOT NULL)
    BEGIN
        -- Add valid booking
        INSERT INTO bookings (user_id, field_id, promotion_id, booking_date, start_time, end_time, total_price, booking_status, payment_status)
        VALUES (@User4, @Field4, @Promo1, GETDATE(), '18:00', '19:00', 160000, N'Đã duyệt', N'Đã thanh toán');

        -- Get the newly inserted booking id
        DECLARE @Booking1 INT = IDENT_CURRENT('bookings');

        -- Save transaction
        INSERT INTO payments (booking_id, amount, transaction_code, payment_method, status)
        VALUES (@Booking1, 160000, N'TRA-1ASDFQWER', N'VNPay', N'Thành công');

        -- Add Notification
        INSERT INTO notifications (user_id, title, content, is_read) VALUES
        (@User4, N'Xác nhận đặt sân thành công!', N'Cảm ơn bạn đã đặt sân cỏ nhân tạo. Tổng tiền giảm còn 160,000 VND.', 0),
        (@User4, N'Bạn được tặng Voucher!', N'Bạn vừa nhận được Voucher WELCOME2026 giảm 20% cho lần tới.', 1);
    END
END
GO
