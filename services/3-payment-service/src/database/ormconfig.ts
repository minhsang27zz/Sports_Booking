import * as sql from 'mssql';
import { ConnectionPool, config as SqlConfig } from 'mssql';
import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';

// Tự động nạp cấu hình .env từ thư mục service hoặc thư mục gốc
dotenv.config();
const rootEnvPath = path.resolve(__dirname, '../../../../.env');
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}
const localEnvPath = path.resolve(__dirname, '../../.env');
if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath });
}

const serverStr = process.env.DB_SERVER || 'localhost';
const [serverName, instanceName] = serverStr.split('\\');

export const sqlConfig: SqlConfig = {
  user: process.env.DB_USER || 'sa',
  password: process.env.DB_PASSWORD || '123456',
  server: serverName,
  port: process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : 1433,
  database: process.env.PAYMENT_DB_NAME || 'sporty_payment_db',
  connectionTimeout: 30000,
  requestTimeout: 60000,
  options: {
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE !== 'false',
    enableArithAbort: true,
    ...(instanceName ? { instanceName } : {}),
  },
  pool: {
    max: 30,
    min: 2,
    idleTimeoutMillis: 30000,
  },
};

let pool: ConnectionPool | null = null;

export async function getDbPool(): Promise<ConnectionPool> {
  if (!pool || !pool.connected) {
    try {
      pool = await new sql.ConnectionPool(sqlConfig).connect();
      console.log(`[PaymentDB] Connected to MSSQL Database: ${sqlConfig.database}`);
    } catch (err: any) {
      console.error('[PaymentDB] Connection error:', err.message);
      throw err;
    }
  }
  return pool;
}

/**
 * Thực thi truy vấn tham số hóa (Parameterized Query) an toàn chống SQL Injection
 */
export async function executeQuery<T = any>(
  query: string,
  params: Record<string, { type: sql.ISqlType; value: any }> = {}
): Promise<T[]> {
  const p = await getDbPool();
  const request = p.request();

  for (const [key, param] of Object.entries(params)) {
    request.input(key, param.type, param.value);
  }

  const result = await request.query(query);
  return (result.recordset || []) as T[];
}

/**
 * Khởi tạo cơ sở dữ liệu và tự động kiểm tra, đồng bộ cấu trúc bảng cho Payment Service
 */
export async function initDatabase(): Promise<void> {
  try {
    // 1. Kết nối master để đảm bảo database sporty_payment_db tồn tại
    const masterConfig: SqlConfig = { ...sqlConfig, database: 'master' };
    const masterPool = await new sql.ConnectionPool(masterConfig).connect();
    const dbName = sqlConfig.database;

    const checkDb = await masterPool.request()
      .input('dbName', sql.NVarChar, dbName)
      .query(`SELECT database_id FROM sys.databases WHERE name = @dbName`);

    if (checkDb.recordset.length === 0) {
      console.log(`[PaymentDB] Đang tạo database ${dbName}...`);
      await masterPool.request().query(`CREATE DATABASE [${dbName}]`);
      console.log(`[PaymentDB] ✅ Đã tạo database ${dbName}!`);
    }
    await masterPool.close();

    // 2. Kết nối vào sporty_payment_db để đồng bộ cấu trúc
    const p = await getDbPool();
    console.log(`[PaymentDB] Đang đồng bộ hóa cấu trúc bảng cho ${dbName}...`);

    await p.request().query(`
      -- 1. Bảng payments (Bảng Thanh toán và Giao dịch hệ thống)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[payments]') AND type in (N'U'))
      BEGIN
        CREATE TABLE payments (
          id INT IDENTITY(1,1) PRIMARY KEY,
          booking_id INT NOT NULL,                     -- Logical reference sang Bookings (2-booking-service)
          booking_code NVARCHAR(50) NULL,             -- Mã đơn đặt sân (SP2026...)
          amount DECIMAL(10, 2) NOT NULL,
          transaction_code NVARCHAR(100) NULL,        -- Mã giao dịch ngân hàng / SePay (Unique khi có giá trị)
          payment_method NVARCHAR(50) DEFAULT N'QR_BANKING', -- VNPay, MoMo, QR_BANKING, CASH, SePay
          payment_provider NVARCHAR(50) DEFAULT 'sepay',     -- vietqr, sepay, manual
          status NVARCHAR(50) DEFAULT N'Đang xử lý',         -- Đang xử lý (pending), Thành công (paid), Thất bại (failed)
          bank_code NVARCHAR(20) NULL,                -- MB, VCB, ACB...
          account_number NVARCHAR(50) NULL,
          transfer_content NVARCHAR(255) NULL,        -- Nội dung CK (chứa booking_code)
          qr_code_url NVARCHAR(MAX) NULL,             -- URL ảnh mã VietQR sinh ra
          sepay_transaction_id NVARCHAR(100) NULL,    -- ID từ SePay Webhook
          metadata NVARCHAR(MAX) NULL,                -- JSON lưu chi tiết thông tin thanh toán
          customer_name NVARCHAR(150) NULL,
          paid_at DATETIME2 NULL,
          created_at DATETIME2 DEFAULT GETDATE(),
          updated_at DATETIME2 DEFAULT GETDATE()
        );
        CREATE INDEX IX_payments_booking_id ON payments(booking_id);
        CREATE INDEX IX_payments_booking_code ON payments(booking_code);
        CREATE INDEX IX_payments_status ON payments(status);
      END;

      -- Unique Filtered Index cho transaction_code chống duplicate transaction
      IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UQ_payments_transaction_code')
      BEGIN
        CREATE UNIQUE NONCLUSTERED INDEX UQ_payments_transaction_code
        ON payments (transaction_code)
        WHERE transaction_code IS NOT NULL;
      END;

      -- 2. Bảng payment_transactions (Lưu lịch sử Raw Webhook & Idempotency Log)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[payment_transactions]') AND type in (N'U'))
      BEGIN
        CREATE TABLE payment_transactions (
          id INT IDENTITY(1,1) PRIMARY KEY,
          payment_id INT NULL,
          gateway_name NVARCHAR(50) NOT NULL,         -- 'sepay', 'vietqr', 'manual'
          event_type NVARCHAR(50) NOT NULL,           -- 'webhook_received', 'verified', 'failed'
          reference_code NVARCHAR(100) NULL,          -- Mã tham chiếu duy nhất từ webhook (SePay id)
          raw_payload NVARCHAR(MAX) NULL,             -- Toàn bộ JSON payload từ ngân hàng / SePay
          ip_address NVARCHAR(50) NULL,
          is_processed BIT DEFAULT 0,
          processed_at DATETIME2 NULL,
          created_at DATETIME2 DEFAULT GETDATE(),
          FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE SET NULL
        );
        CREATE INDEX IX_payment_tx_payment_id ON payment_transactions(payment_id);
      END;

      -- Unique Filtered Index cho reference_code trên payment_transactions chống ghi nhận webhook trùng
      IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UQ_payment_tx_reference_code')
      BEGIN
        CREATE UNIQUE NONCLUSTERED INDEX UQ_payment_tx_reference_code
        ON payment_transactions (reference_code)
        WHERE reference_code IS NOT NULL;
      END;

      -- 3. Bảng reconciliations (Đối soát tài chính)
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
          reconciled_by INT NULL,
          notes NVARCHAR(MAX) NULL,
          created_at DATETIME2 DEFAULT GETDATE(),
          updated_at DATETIME2 DEFAULT GETDATE()
        );
        CREATE INDEX IX_reconciliations_batch_date ON reconciliations(batch_date);
      END;
    `);

    // 2b. Idempotent schema migration cho thanh toán Giải đấu (Tournament REG... VietQR & SePay)
    await p.request().query(`
      IF COL_LENGTH('dbo.payments', 'payment_type') IS NULL
      BEGIN
        ALTER TABLE dbo.payments
        ADD payment_type VARCHAR(30) NOT NULL CONSTRAINT DF_payments_payment_type DEFAULT 'BOOKING';
      END;

      IF COL_LENGTH('dbo.payments', 'registration_code') IS NULL
      BEGIN
        ALTER TABLE dbo.payments
        ADD registration_code VARCHAR(40) NULL;
      END;

      IF COL_LENGTH('dbo.payments', 'tournament_id') IS NULL
      BEGIN
        ALTER TABLE dbo.payments
        ADD tournament_id INT NULL;
      END;

      IF COL_LENGTH('dbo.payments', 'expires_at') IS NULL
      BEGIN
        ALTER TABLE dbo.payments
        ADD expires_at DATETIME2 NULL;
      END;

      IF COL_LENGTH('dbo.payments', 'customer_name') IS NULL
      BEGIN
        ALTER TABLE dbo.payments
        ADD customer_name NVARCHAR(150) NULL;
      END;

      IF COL_LENGTH('dbo.payment_transactions', 'reference_code') IS NULL
      BEGIN
        ALTER TABLE dbo.payment_transactions
        ADD reference_code NVARCHAR(100) NULL;
      END;
    `);

    // 2c. Tạo các index mới trong batch riêng (tránh lỗi compile-time MSSQL khi vừa ADD COLUMN)
    await p.request().query(`
      IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_payments_registration_code' AND object_id = OBJECT_ID(N'[dbo].[payments]'))
      BEGIN
        CREATE NONCLUSTERED INDEX IX_payments_registration_code
        ON dbo.payments (registration_code)
        WHERE registration_code IS NOT NULL;
      END;

      IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_payments_payment_type' AND object_id = OBJECT_ID(N'[dbo].[payments]'))
      BEGIN
        CREATE NONCLUSTERED INDEX IX_payments_payment_type
        ON dbo.payments (payment_type);
      END;

      IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UQ_payment_tx_reference_code' AND object_id = OBJECT_ID(N'[dbo].[payment_transactions]'))
      BEGIN
        CREATE UNIQUE NONCLUSTERED INDEX UQ_payment_tx_reference_code
        ON dbo.payment_transactions (reference_code)
        WHERE reference_code IS NOT NULL;
      END;
    `);

    // 3. Seed dữ liệu mặc định ban đầu nếu bảng trống
    await seedDefaultData(p);

    console.log(`[PaymentDB] ✅ Đồng bộ cấu trúc bảng hoàn tất!`);
  } catch (err: any) {
    console.error(`[PaymentDB] Lỗi khởi tạo cơ sở dữ liệu:`, err.message);
  }
}

async function seedDefaultData(p: ConnectionPool): Promise<void> {
  const checkPayment = await p.request().query('SELECT COUNT(*) as count FROM payments');
  if (checkPayment.recordset[0].count === 0) {
    console.log('[PaymentDB] Đang seed dữ liệu payments mẫu...');
    await p.request().query(`
      INSERT INTO payments (booking_id, booking_code, amount, transaction_code, payment_method, payment_provider, status, bank_code, account_number, transfer_content, customer_name, paid_at)
      VALUES 
      (1, N'SP202604010001', 160000, N'TRA-1ASDFQWER', N'VNPay', N'vnpay', N'Thành công', N'MB', N'270320057979', N'SP202604010001', N'Trần Minh Khách', GETDATE()),
      (2, N'SP202604010002', 50000, N'MB-98721345', N'QR_BANKING', N'sepay', N'Thành công', N'MB', N'270320057979', N'SP202604010002', N'Nguyễn Văn An', GETDATE()),
      (3, N'SP202604010003', 150000, NULL, N'QR_BANKING', N'sepay', N'Đang xử lý', N'MB', N'270320057979', N'SP202604010003', N'Lê Thị Bình', NULL);
    `);
  }
}

export { sql };
export default getDbPool;
