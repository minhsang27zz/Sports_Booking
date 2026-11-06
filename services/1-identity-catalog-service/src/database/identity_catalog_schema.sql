-- =====================================================================
-- SPORTY MICROSERVICES ARCHITECTURE - IDENTITY & CATALOG SERVICE
-- Database: sporty_identity_catalog_db
-- Engine: Microsoft SQL Server 2019 / 2022
-- =====================================================================

IF NOT EXISTS (SELECT * FROM sys.databases WHERE name = 'sporty_identity_catalog_db')
BEGIN
    CREATE DATABASE sporty_identity_catalog_db;
END
GO

USE sporty_identity_catalog_db;
GO

-- 1. Roles Table
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[roles]') AND type in (N'U'))
BEGIN
    CREATE TABLE roles (
        id INT PRIMARY KEY, -- 1: Admin, 2: Staff, 3: User
        name NVARCHAR(50) NOT NULL UNIQUE,
        description NVARCHAR(255) NULL
    );
END
GO

IF NOT EXISTS (SELECT 1 FROM roles)
BEGIN
    INSERT INTO roles (id, name, description) VALUES 
    (1, N'Admin', N'Quản trị viên toàn quyền hệ thống'),
    (2, N'Staff', N'Nhân viên quản lý sân và vận hành cơ sở'),
    (3, N'User', N'Khách hàng đặt sân');
END
GO

-- 2. Branches Table (Chi nhánh cơ sở thể thao)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[branches]') AND type in (N'U'))
BEGIN
    CREATE TABLE branches (
        id INT IDENTITY(1,1) PRIMARY KEY,
        name NVARCHAR(255) NOT NULL,
        address NVARCHAR(255) NOT NULL,
        phone NVARCHAR(20) NULL,
        lat FLOAT NULL,
        lng FLOAT NULL,
        map_embed NVARCHAR(MAX) NULL,
        status NVARCHAR(30) DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'maintenance')),
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE()
    );
    CREATE INDEX IX_branches_name ON branches(name);
END
GO

-- 3. Users Table (Người dùng, Nhân viên, Admin & Hồ sơ thể thao)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[users]') AND type in (N'U'))
BEGIN
    CREATE TABLE users (
        id INT IDENTITY(1,1) PRIMARY KEY,
        username NVARCHAR(100) NOT NULL UNIQUE,
        password NVARCHAR(255) NOT NULL,
        full_name NVARCHAR(100) NULL,
        fullname NVARCHAR(100) NULL, -- Hỗ trợ tương thích ngược frontend
        email NVARCHAR(150) NULL,
        phone NVARCHAR(20) NOT NULL,
        role_id INT NOT NULL DEFAULT 3,
        branch_id INT NULL,          -- Thuộc chi nhánh nếu là nhân viên
        is_locked BIT NOT NULL DEFAULT 0,
        avatar NVARCHAR(500) NULL,

        -- Cấu trúc dữ liệu hồ sơ thể thao (Sport Profile & Matchmaking)
        favorite_sports NVARCHAR(255) NULL,      -- Môn thể thao yêu thích: 'Bóng Đá, Cầu Lông'
        sport_types NVARCHAR(255) NULL,          -- Alias tương thích
        age INT NULL,                            -- Độ tuổi
        position NVARCHAR(100) NULL,             -- Vị trí sở trường: 'Tiền đạo', 'Hậu vệ', 'Đơn', 'Đôi'
        favorite_position NVARCHAR(100) NULL,    -- Alias tương thích
        skill_level NVARCHAR(50) DEFAULT 'intermediate', -- Trình độ: beginner, intermediate, advanced, pro
        fair_play INT DEFAULT 100,               -- Điểm Fair-play uy tín (thang điểm 100)
        fair_play_score DECIMAL(5,2) DEFAULT 100.0,

        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE NO ACTION,
        FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL
    );
    CREATE INDEX IX_users_username ON users(username);
    CREATE INDEX IX_users_role_id ON users(role_id);
    CREATE INDEX IX_users_phone ON users(phone);
END
GO

-- Bổ sung các cột nếu bảng users đã tồn tại từ trước (Migration tự động)
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='fullname')
    ALTER TABLE users ADD fullname NVARCHAR(100) NULL;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='branch_id')
    ALTER TABLE users ADD branch_id INT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='is_locked')
    ALTER TABLE users ADD is_locked BIT NOT NULL DEFAULT 0;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='favorite_sports')
    ALTER TABLE users ADD favorite_sports NVARCHAR(255) NULL;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='sport_types')
    ALTER TABLE users ADD sport_types NVARCHAR(255) NULL;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='age')
    ALTER TABLE users ADD age INT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='position')
    ALTER TABLE users ADD position NVARCHAR(100) NULL;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='favorite_position')
    ALTER TABLE users ADD favorite_position NVARCHAR(100) NULL;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='skill_level')
    ALTER TABLE users ADD skill_level NVARCHAR(50) DEFAULT 'intermediate';
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='fair_play')
    ALTER TABLE users ADD fair_play INT DEFAULT 100;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='fair_play_score')
    ALTER TABLE users ADD fair_play_score DECIMAL(5,2) DEFAULT 100.0;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='elo_rating')
    ALTER TABLE users ADD elo_rating INT DEFAULT 1200;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='lat')
    ALTER TABLE users ADD lat FLOAT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='lng')
    ALTER TABLE users ADD lng FLOAT NULL;
GO

-- 4. Fields Table (Sân thể thao)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[fields]') AND type in (N'U'))
BEGIN
    CREATE TABLE fields (
        id INT IDENTITY(1,1) PRIMARY KEY,
        branch_id INT NULL,
        name NVARCHAR(255) NOT NULL,
        type NVARCHAR(100) NOT NULL, -- e.g., 'Bóng Đá', 'Cầu Lông', 'Tennis', 'Bóng Rổ'
        price_per_hour DECIMAL(10, 2) NOT NULL,
        image_url NVARCHAR(500) NULL,
        status NVARCHAR(30) DEFAULT 'active' CHECK (status IN ('active', 'maintenance', 'inactive')),
        description NVARCHAR(MAX) NULL,
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL
    );
    CREATE INDEX IX_fields_branch_id ON fields(branch_id);
    CREATE INDEX IX_fields_type ON fields(type);
    CREATE INDEX IX_fields_status ON fields(status);
END
GO

-- 5. Reviews Table (Đánh giá sân từ khách hàng)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[reviews]') AND type in (N'U'))
BEGIN
    CREATE TABLE reviews (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL,
        field_id INT NOT NULL,
        rating INT NOT NULL CHECK (rating >= 1 AND rating <= 5),
        comment NVARCHAR(MAX) NULL,
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE CASCADE
    );
    CREATE INDEX IX_reviews_field_id ON reviews(field_id);
    CREATE INDEX IX_reviews_user_id ON reviews(user_id);
END
GO

-- 6. Matchmaking Posts Table (Ghép đội, tìm đối thủ thể thao)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[matchmaking_posts]') AND type in (N'U'))
BEGIN
    CREATE TABLE matchmaking_posts (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL,
        title NVARCHAR(255) NOT NULL,
        sport_type NVARCHAR(100) NOT NULL,
        branch_id INT NULL,
        field_id INT NULL,
        match_date DATE NOT NULL,
        match_time TIME NOT NULL,
        skill_level NVARCHAR(50) DEFAULT 'intermediate', -- beginner, intermediate, advanced
        required_players INT DEFAULT 1,
        current_players INT DEFAULT 1,
        total_court_price DECIMAL(10,2) DEFAULT 0,
        split_price_per_player DECIMAL(10,2) DEFAULT 0,
        target_elo INT DEFAULT 1200,
        lat FLOAT NULL,
        lng FLOAT NULL,
        status NVARCHAR(30) DEFAULT 'open' CHECK (status IN ('open', 'matched', 'closed', 'cancelled')),
        contact_phone NVARCHAR(20) NULL,
        description NVARCHAR(MAX) NULL,
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL,
        FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL
    );
    CREATE INDEX IX_matchmaking_sport ON matchmaking_posts(sport_type);
    CREATE INDEX IX_matchmaking_date ON matchmaking_posts(match_date);
END
GO

-- 7. Matchmaking Participants Table (Thành viên tham gia ghép đội)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[matchmaking_participants]') AND type in (N'U'))
BEGIN
    CREATE TABLE matchmaking_participants (
        id INT IDENTITY(1,1) PRIMARY KEY,
        post_id INT NOT NULL,
        user_id INT NOT NULL,
        joined_at DATETIME2 DEFAULT GETDATE(),
        payment_status NVARCHAR(30) DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'refunded')),
        split_amount DECIMAL(10,2) DEFAULT 0,
        FOREIGN KEY (post_id) REFERENCES matchmaking_posts(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IX_matchmaking_participants_post ON matchmaking_participants(post_id);
    CREATE INDEX IX_matchmaking_participants_user ON matchmaking_participants(user_id);
END
GO

-- =====================================================================
-- SEED INITIAL DATA (Bảo toàn dữ liệu tương thích frontend)
-- =====================================================================

IF NOT EXISTS (SELECT 1 FROM branches)
BEGIN
    INSERT INTO branches (name, address, phone, lat, lng, map_embed, status) VALUES 
    (N'SPORTY Quận 1', N'123 Lê Lợi, P. Bến Thành, Q.1, TP. HCM', N'(028) 3822 0000', 10.7716, 106.7012, N'https://www.google.com/maps/embed?...', 'active'),
    (N'SPORTY Quận 7', N'56 Nguyễn Lương Bằng, P. Tân Phú, Q.7, TP. HCM', N'(028) 5410 6789', 10.7292, 106.7198, N'https://www.google.com/maps/embed?...', 'active'),
    (N'SPORTY Thủ Đức', N'280 Võ Văn Ngân, P. Bình Thọ, TP. Thủ Đức', N'(028) 3720 1234', 10.8498, 106.7585, N'https://www.google.com/maps/embed?...', 'active');
END
GO

IF NOT EXISTS (SELECT 1 FROM users WHERE username = 'admin')
BEGIN
    -- Mật khẩu mặc định: 123456 (đã mã hóa bcrypt 10 rounds)
    INSERT INTO users (username, password, full_name, fullname, email, phone, role_id, is_locked, favorite_sports, age, position, skill_level, fair_play) VALUES 
    (N'admin', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Quản trị viên', N'Quản trị viên', N'admin@sporty.com', N'0123456789', 1, 0, N'Bóng Đá, Tennis', 30, N'Hậu vệ', N'advanced', 100),
    (N'staff', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Nhân viên CSKH', N'Nhân viên CSKH', N'staff@sporty.com', N'0999888777', 2, 0, N'Cầu Lông', 26, N'Đánh đôi', N'intermediate', 100),
    (N'staff_q7', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Nguyễn Văn Hùng (Staff Q7)', N'Nguyễn Văn Hùng (Staff Q7)', N'hung.staff@sporty.com', N'0988777666', 2, 0, N'Bóng Đá', 28, N'Thủ môn', N'intermediate', 100),
    (N'user', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Người dùng', N'Người dùng', N'user@gmail.com', N'0987654321', 3, 0, N'Bóng Đá', 23, N'Tiền vệ', N'intermediate', 98),
    (N'hoanghai99', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Nguyễn Hoàng Hải', N'Nguyễn Hoàng Hải', N'hoanghai@gmail.com', N'0901234567', 3, 0, N'Bóng Đá', 25, N'Tiền đạo', N'advanced', 99),
    (N'linhdan_le', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Lê Linh Đan', N'Lê Linh Đan', N'linhdan@gmail.com', N'0912345678', 3, 0, N'Cầu Lông', 22, N'Đơn nữ', N'intermediate', 96),
    (N'minhtuanbk', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Trần Minh Tuấn', N'Trần Minh Tuấn', N'tuan.tran@yahoo.com', N'0923456789', 3, 0, N'Bóng Rổ', 27, N'Hậu vệ ghi điểm', N'advanced', 100),
    (N'thuytien_ng', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Ngô Thuỷ Tiên', N'Ngô Thuỷ Tiên', N'tien_ngo@outlook.com', N'0934567890', 3, 0, N'Tennis', 24, N'Đánh đơn', N'beginner', 94),
    (N'quocdat9x', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Phạm Quốc Đạt', N'Phạm Quốc Đạt', N'dat.pham@live.com', N'0945678901', 3, 0, N'Bóng Đá', 29, N'Trung vệ', N'intermediate', 97),
    (N'ngocmai_98', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Vũ Ngọc Mai', N'Vũ Ngọc Mai', N'ngocmai98@gmail.com', N'0956789012', 3, 0, N'Cầu Lông', 26, N'Đánh đôi', N'intermediate', 95),
    (N'soccerboy', N'$2a$10$BLVBwi6wJwIsHuOyp7ToieR2joqCCSYd.CLsHVek3UlMvk5zIMsrm', N'Đoàn Văn Hậu', N'Đoàn Văn Hậu', N'hau.doan@vn.net', N'0967890123', 3, 0, N'Bóng Đá', 25, N'Hậu vệ cánh', N'advanced', 100);
END
GO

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
