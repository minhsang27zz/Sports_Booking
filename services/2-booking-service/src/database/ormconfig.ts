import * as sql from 'mssql';
import { ConnectionPool, config as SqlConfig, Transaction } from 'mssql';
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
  database: process.env.BOOKING_DB_NAME || 'sporty_booking_db',
  options: {
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: true,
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
      console.log(`[BookingDB] Connected to MSSQL Database: ${sqlConfig.database}`);
    } catch (err: any) {
      console.error('[BookingDB] Connection error:', err.message);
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
 * Tạo một giao dịch mới phục vụ xử lý đồng thời (Concurrency DB Lock)
 */
export async function createTransaction(): Promise<{ transaction: Transaction; pool: ConnectionPool }> {
  const p = await getDbPool();
  const transaction = new sql.Transaction(p);
  return { transaction, pool: p };
}

/**
 * Khởi tạo cơ sở dữ liệu và tự động kiểm tra, đồng bộ cấu trúc bảng
 */
export async function initDatabase(): Promise<void> {
  try {
    // 1. Kết nối master để đảm bảo database sporty_booking_db tồn tại
    const masterConfig: SqlConfig = { ...sqlConfig, database: 'master' };
    const masterPool = await new sql.ConnectionPool(masterConfig).connect();
    const dbName = sqlConfig.database;

    const checkDb = await masterPool.request()
      .input('dbName', sql.NVarChar, dbName)
      .query(`SELECT database_id FROM sys.databases WHERE name = @dbName`);

    if (checkDb.recordset.length === 0) {
      console.log(`[BookingDB] Đang tạo database ${dbName}...`);
      await masterPool.request().query(`CREATE DATABASE [${dbName}]`);
      console.log(`[BookingDB] ✅ Đã tạo database ${dbName}!`);
    }
    await masterPool.close();

    // 2. Kết nối vào sporty_booking_db để đồng bộ cấu trúc
    const p = await getDbPool();
    console.log(`[BookingDB] Đang đồng bộ hóa cấu trúc bảng cho ${dbName}...`);

    await p.request().query(`
      -- 1. Bảng promotions (Khuyến mãi)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[promotions]') AND type in (N'U'))
      BEGIN
        CREATE TABLE promotions (
          id INT IDENTITY(1,1) PRIMARY KEY,
          code NVARCHAR(50) NOT NULL UNIQUE,
          description NVARCHAR(255) NULL,
          discount_percentage INT CHECK (discount_percentage BETWEEN 1 AND 100),
          max_discount DECIMAL(10, 2) NULL,
          min_order_amount DECIMAL(10, 2) DEFAULT 0,
          usage_limit INT NULL,
          used_count INT DEFAULT 0,
          start_date DATE NOT NULL,
          end_date DATE NOT NULL,
          is_active BIT DEFAULT 1,
          created_at DATETIME2 DEFAULT GETDATE(),
          updated_at DATETIME2 DEFAULT GETDATE()
        );
        CREATE INDEX IX_promotions_code ON promotions(code);
      END;

      -- Migration: Bổ sung cột quản lý số lượng phát hành và đơn tối thiểu cho promotions
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('promotions') AND name='usage_limit')
        ALTER TABLE promotions ADD usage_limit INT NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('promotions') AND name='used_count')
        ALTER TABLE promotions ADD used_count INT DEFAULT 0;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('promotions') AND name='min_order_amount')
        ALTER TABLE promotions ADD min_order_amount DECIMAL(10, 2) DEFAULT 0;

      -- 2. Bảng bookings (Đơn đặt sân)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[bookings]') AND type in (N'U'))
      BEGIN
        CREATE TABLE bookings (
          id INT IDENTITY(1,1) PRIMARY KEY,
          user_id INT NOT NULL,
          field_id INT NOT NULL,
          promotion_id INT NULL,
          booking_code NVARCHAR(50) NULL,
          booking_date DATE NOT NULL,
          start_time TIME NOT NULL,
          end_time TIME NOT NULL,
          original_price DECIMAL(10, 2) NULL,
          discount_amount DECIMAL(10, 2) DEFAULT 0,
          promo_code NVARCHAR(50) NULL,
          total_price DECIMAL(10, 2) NOT NULL,
          booking_status NVARCHAR(50) DEFAULT N'Chờ thanh toán',
          status NVARCHAR(50) DEFAULT 'pending',
          payment_status NVARCHAR(50) DEFAULT 'pending_payment',
          payment_method NVARCHAR(50) NULL,
          paid_at DATETIME2 NULL,
          payment_transaction_id NVARCHAR(100) NULL,
          payment_expired_at DATETIME2 NULL,
          bank_account NVARCHAR(50) NULL,
          transfer_content NVARCHAR(255) NULL,
          customer_name NVARCHAR(150) NULL,
          customer_phone NVARCHAR(30) NULL,
          field_name NVARCHAR(255) NULL,
          branch_name NVARCHAR(255) NULL,
          notes NVARCHAR(500) NULL,
          created_at DATETIME2 DEFAULT GETDATE(),
          updated_at DATETIME2 DEFAULT GETDATE(),
          FOREIGN KEY (promotion_id) REFERENCES promotions(id) ON DELETE SET NULL
        );
        CREATE INDEX IX_bookings_booking_code ON bookings(booking_code);
        CREATE INDEX IX_bookings_user_id ON bookings(user_id);
        CREATE INDEX IX_bookings_field_date ON bookings(field_id, booking_date);
        CREATE INDEX IX_bookings_status ON bookings(booking_status);
      END;

      -- Migration: Bổ sung snapshot columns vào bookings nếu chưa có
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='customer_name')
        ALTER TABLE bookings ADD customer_name NVARCHAR(150) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='customer_phone')
        ALTER TABLE bookings ADD customer_phone NVARCHAR(30) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='field_name')
        ALTER TABLE bookings ADD field_name NVARCHAR(255) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='branch_name')
        ALTER TABLE bookings ADD branch_name NVARCHAR(255) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='notes')
        ALTER TABLE bookings ADD notes NVARCHAR(500) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='original_price')
        ALTER TABLE bookings ADD original_price DECIMAL(10, 2) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='discount_amount')
        ALTER TABLE bookings ADD discount_amount DECIMAL(10, 2) DEFAULT 0;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='promo_code')
        ALTER TABLE bookings ADD promo_code NVARCHAR(50) NULL;

      -- 3. Bảng booking_holds (Giữ sân tạm thời)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[booking_holds]') AND type in (N'U'))
      BEGIN
        CREATE TABLE booking_holds (
          id INT IDENTITY(1,1) PRIMARY KEY,
          field_id INT NOT NULL,
          user_id INT NOT NULL,
          hold_token NVARCHAR(100) NOT NULL UNIQUE,
          booking_date DATE NOT NULL,
          start_time TIME NOT NULL,
          end_time TIME NOT NULL,
          expires_at DATETIME2 NOT NULL,
          status NVARCHAR(30) DEFAULT 'holding' CHECK (status IN ('holding', 'confirmed', 'expired', 'released')),
          created_at DATETIME2 DEFAULT GETDATE()
        );
        CREATE INDEX IX_booking_holds_slot ON booking_holds(field_id, booking_date, start_time, end_time);
        CREATE INDEX IX_booking_holds_token ON booking_holds(hold_token);
      END;

      -- Unique Filtered Index chống Double Booking tuyệt đối cấp độ CSDL
      IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UQ_booking_holds_active_slot')
      BEGIN
        DELETE FROM booking_holds WHERE status = 'holding';
        CREATE UNIQUE NONCLUSTERED INDEX UQ_booking_holds_active_slot
        ON booking_holds (field_id, booking_date, start_time, end_time)
        WHERE status = 'holding';
      END;

      -- 4. Bảng check_ins (Điểm danh QR)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[check_ins]') AND type in (N'U'))
      BEGIN
        CREATE TABLE check_ins (
          id INT IDENTITY(1,1) PRIMARY KEY,
          booking_id INT NOT NULL,
          qr_checkin_token NVARCHAR(150) NOT NULL UNIQUE,
          checkin_time DATETIME2 NULL,
          staff_id INT NULL,
          status NVARCHAR(30) DEFAULT 'pending' CHECK (status IN ('pending', 'checked_in', 'no_show', 'cancelled')),
          is_used BIT DEFAULT 0,
          used_at DATETIME2 NULL,
          notes NVARCHAR(500) NULL,
          created_at DATETIME2 DEFAULT GETDATE(),
          FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
        );
        CREATE INDEX IX_check_ins_token ON check_ins(qr_checkin_token);
        CREATE INDEX IX_check_ins_booking ON check_ins(booking_id);
      END;

      -- Migration bổ sung cột is_used và used_at cho check_ins nếu chưa có
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('check_ins') AND name='is_used')
        ALTER TABLE check_ins ADD is_used BIT DEFAULT 0;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('check_ins') AND name='used_at')
        ALTER TABLE check_ins ADD used_at DATETIME2 NULL;

      -- 5. Bảng pricing_locks (Khóa giá động)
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
      END;
    `);

    // 3. Seed dữ liệu mặc định nếu chưa có
    await seedDefaultData(p);

    console.log(`[BookingDB] ✅ Đồng bộ cấu trúc bảng hoàn tất!`);
  } catch (err: any) {
    console.error(`[BookingDB] Lỗi khởi tạo cơ sở dữ liệu:`, err.message);
  }
}

async function seedDefaultData(p: ConnectionPool): Promise<void> {
  // Seed Promotions
  const checkPromo = await p.request().query('SELECT COUNT(*) as count FROM promotions');
  if (checkPromo.recordset[0].count === 0) {
    console.log('[BookingDB] Đang seed dữ liệu promotions mẫu...');
    await p.request().query(`
      INSERT INTO promotions (code, description, discount_percentage, max_discount, min_order_amount, usage_limit, used_count, start_date, end_date) VALUES
      (N'WELCOME2026', N'Giảm 20% cho khách hàng mới', 20, 50000, 0, 100, 2, '2026-01-01', '2026-12-31'),
      (N'SUMMERFUN', N'Giảm 10% mùa hè rực lửa', 10, 30000, 100000, 50, 1, '2026-06-01', '2026-12-31'),
      (N'HUGE50', N'Giảm 50% sự kiện cực sốc', 50, 100000, 150000, 20, 0, '2026-01-01', '2026-12-31'),
      (N'VIPSPORTY', N'Ưu đãi thành viên VIP 15%', 15, 75000, 0, 50, 0, '2026-01-01', '2026-12-31');
    `);
  } else {
    // Khởi tạo giá trị mặc định cho các mã cũ chưa có usage_limit hoặc used_count
    await p.request().query(`
      UPDATE promotions SET
        usage_limit = ISNULL(usage_limit, 50),
        used_count = ISNULL(used_count, 0),
        min_order_amount = ISNULL(min_order_amount, 0),
        end_date = CASE WHEN end_date < CAST(GETDATE() AS DATE) AND code IN (N'WELCOME2026', N'SUMMERFUN', N'HUGE50', N'VIPSPORTY') THEN '2026-12-31' ELSE end_date END
      WHERE usage_limit IS NULL OR used_count IS NULL;
    `);
  }

  // Seed Bookings (Kế thừa từ fix_and_seed.js)
  const checkBooking = await p.request().query('SELECT COUNT(*) as count FROM bookings');
  if (checkBooking.recordset[0].count === 0) {
    console.log('[BookingDB] Đang seed dữ liệu bookings mẫu từ fix_and_seed.js...');
    await p.request().query(`
      INSERT INTO bookings (
        user_id, field_id, promotion_id, booking_code, booking_date, start_time, end_time, total_price, 
        booking_status, status, payment_status, payment_method, paid_at, payment_transaction_id,
        customer_name, customer_phone, field_name, branch_name
      ) VALUES
      (9, 1, 1, N'SP202604010001', CAST(GETDATE() AS DATE), '18:00', '19:00', 160000, N'Đã duyệt', 'confirmed', 'paid', N'VNPay', GETDATE(), N'TRA-1ASDFQWER', N'Trần Minh Khách', '0901234567', N'Sân Bóng Đá Mini A1', N'SPORTY Quận 1'),
      (4, 3, NULL, N'SP202604010002', CAST(GETDATE() AS DATE), '08:00', '09:00', 50000, N'Đã duyệt', 'confirmed', 'paid', N'QR_BANKING', GETDATE(), N'MB-98721345', N'Nguyễn Văn An', '0912345678', N'Sân Cầu Lông Số 1', N'SPORTY Quận 7'),
      (5, 5, NULL, N'SP202604010003', CAST(GETDATE() AS DATE), '17:00', '18:00', 150000, N'Chờ thanh toán', 'pending', 'pending_payment', N'QR_BANKING', NULL, NULL, N'Lê Thị Bình', '0923456789', N'Sân Tennis Vip 1', N'SPORTY Thủ Đức'),
      (9, 2, NULL, N'SP202604010004', DATEADD(day, -1, CAST(GETDATE() AS DATE)), '19:00', '20:00', 200000, N'Đã duyệt', 'confirmed', 'paid', N'VNPay', DATEADD(day, -1, GETDATE()), N'TRA-2BCDE', N'Trần Minh Khách', '0901234567', N'Sân Bóng Đá Mini A2', N'SPORTY Quận 1'),
      (4, 4, 2, N'SP202604010005', DATEADD(day, -2, CAST(GETDATE() AS DATE)), '15:00', '16:00', 90000, N'Đã duyệt', 'confirmed', 'paid', N'QR_BANKING', DATEADD(day, -2, GETDATE()), N'MB-778899', N'Nguyễn Văn An', '0912345678', N'Sân Cầu Lông Số 2', N'SPORTY Quận 7');
    `);

    // Seed check-in tương ứng cho các đơn đã thanh toán
    await p.request().query(`
      INSERT INTO check_ins (booking_id, qr_checkin_token, checkin_time, status, notes)
      SELECT id, 'QR_' + booking_code, paid_at, 'checked_in', N'Điểm danh tự động demo'
      FROM bookings WHERE payment_status = 'paid';
    `);
  }
}

export { sql };
export default getDbPool;
