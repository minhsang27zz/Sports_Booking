-- =====================================================================
-- SPORTY MICROSERVICES ARCHITECTURE - PAYMENT SERVICE
-- Database: sporty_payment_db
-- Engine: Microsoft SQL Server 2019 / 2022
-- =====================================================================

IF NOT EXISTS (SELECT * FROM sys.databases WHERE name = 'sporty_payment_db')
BEGIN
    CREATE DATABASE sporty_payment_db;
END
GO

USE sporty_payment_db;
GO

-- 1. Payments Table (Bảng Thanh toán và Giao dịch hệ thống)
-- Lưu ý: booking_id là định danh logic (Logical Reference) trỏ sang Booking Service
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[payments]') AND type in (N'U'))
BEGIN
    CREATE TABLE payments (
        id INT IDENTITY(1,1) PRIMARY KEY,
        booking_id INT NOT NULL,                     -- Logical reference sang Bookings
        booking_code NVARCHAR(50) NULL,             -- Mã đơn đặt sân (SP2026...)
        amount DECIMAL(10, 2) NOT NULL,
        transaction_code NVARCHAR(100) NULL UNIQUE, -- Mã giao dịch ngân hàng / SePay
        payment_method NVARCHAR(50) DEFAULT N'QR_BANKING', -- VNPay, MoMo, QR_BANKING, CASH, SePay
        payment_provider NVARCHAR(50) DEFAULT 'sepay',     -- vietqr, sepay, manual
        status NVARCHAR(50) DEFAULT N'Đang xử lý',         -- Đang xử lý, Thành công, Thất bại, Đã hoàn tiền
        bank_code NVARCHAR(20) NULL,                -- MB, VCB, ACB...
        account_number NVARCHAR(50) NULL,
        transfer_content NVARCHAR(255) NULL,        -- Nội dung CK (chứa booking_code)
        qr_code_url NVARCHAR(MAX) NULL,             -- URL ảnh mã VietQR sinh ra
        sepay_transaction_id NVARCHAR(100) NULL,    -- ID từ SePay Webhook
        metadata NVARCHAR(MAX) NULL,                -- JSON lưu chi tiết thông tin thanh toán
        paid_at DATETIME2 NULL,
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE()
    );
    CREATE INDEX IX_payments_booking_id ON payments(booking_id);
    CREATE INDEX IX_payments_booking_code ON payments(booking_code);
    CREATE INDEX IX_payments_status ON payments(status);
END
GO

-- 2. Payment Transactions Log Table (Ghi nhận lịch sử Webhook & Logs giao dịch)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[payment_transactions]') AND type in (N'U'))
BEGIN
    CREATE TABLE payment_transactions (
        id INT IDENTITY(1,1) PRIMARY KEY,
        payment_id INT NULL,
        gateway_name NVARCHAR(50) NOT NULL,         -- 'sepay', 'vietqr', 'manual'
        event_type NVARCHAR(50) NOT NULL,           -- 'webhook_received', 'verified', 'failed'
        raw_payload NVARCHAR(MAX) NULL,             -- Toàn bộ JSON payload từ ngân hàng / SePay
        ip_address NVARCHAR(50) NULL,
        is_processed BIT DEFAULT 0,
        processed_at DATETIME2 NULL,
        created_at DATETIME2 DEFAULT GETDATE(),
        FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE SET NULL
    );
    CREATE INDEX IX_payment_tx_payment_id ON payment_transactions(payment_id);
END
GO

-- 3. Reconciliations Table (Đối soát tài chính - Doanh thu ngân hàng vs Hệ thống)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[reconciliations]') AND type in (N'U'))
BEGIN
    CREATE TABLE reconciliations (
        id INT IDENTITY(1,1) PRIMARY KEY,
        batch_date DATE NOT NULL,
        total_system_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
        total_bank_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
        discrepancy_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
        total_transactions INT NOT NULL DEFAULT 0,
        matched_count INT NOT NULL DEFAULT 0,
        unmatched_count INT NOT NULL DEFAULT 0,
        status NVARCHAR(30) DEFAULT 'pending' CHECK (status IN ('pending', 'matched', 'discrepancy', 'resolved')),
        reconciled_by INT NULL,                     -- Staff / Admin thực hiện
        notes NVARCHAR(MAX) NULL,
        created_at DATETIME2 DEFAULT GETDATE(),
        updated_at DATETIME2 DEFAULT GETDATE()
    );
    CREATE INDEX IX_reconciliations_batch_date ON reconciliations(batch_date);
END
GO

-- =====================================================================
-- SEED INITIAL DATA (Payment Service)
-- =====================================================================

IF NOT EXISTS (SELECT 1 FROM payments)
BEGIN
    INSERT INTO payments (booking_id, booking_code, amount, transaction_code, payment_method, payment_provider, status, paid_at)
    VALUES 
    (1, N'SP202604010001', 160000, N'TRA-1ASDFQWER', N'VNPay', N'vnpay', N'Thành công', GETDATE()),
    (2, N'SP202604010002', 50000, N'MB-98721345', N'QR_BANKING', N'sepay', N'Thành công', GETDATE());
END
GO
