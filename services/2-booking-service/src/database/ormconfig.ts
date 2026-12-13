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
  params: Record<string, { type: sql.ISqlType; value: any }> = {},
  transaction?: Transaction,
): Promise<T[]> {
  const request = transaction ? new sql.Request(transaction) : (await getDbPool()).request();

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
      -- 1. Bảng promotions (Khuyến mãi & Banner chiến dịch)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[promotions]') AND type in (N'U'))
      BEGIN
        CREATE TABLE promotions (
          id INT IDENTITY(1,1) PRIMARY KEY,
          code NVARCHAR(50) NOT NULL UNIQUE,
          description NVARCHAR(255) NULL,
          discount_percentage INT,
          max_discount DECIMAL(10, 2) NULL,
          min_order_amount DECIMAL(10, 2) DEFAULT 0,
          usage_limit INT NULL,
          used_count INT DEFAULT 0,
          start_date DATE NOT NULL,
          end_date DATE NOT NULL,
          is_active BIT DEFAULT 1,
          campaign_type VARCHAR(30) NOT NULL CONSTRAINT DF_promotions_campaign_type DEFAULT 'PROMOTION',
          display_mode VARCHAR(20) NOT NULL CONSTRAINT DF_promotions_display_mode DEFAULT 'LIVE',
          teaser_start_at DATETIME2 NULL,
          banner_wide_url NVARCHAR(500) NULL,
          cta_label NVARCHAR(100) NULL,
          cta_url NVARCHAR(500) NULL,
          priority INT NOT NULL CONSTRAINT DF_promotions_priority DEFAULT 50,
          event_metadata_json NVARCHAR(MAX) NULL,
          created_at DATETIME2 DEFAULT GETDATE(),
          updated_at DATETIME2 DEFAULT GETDATE(),
          CONSTRAINT CK_promotions_discount_by_campaign_type CHECK (
            (ISNULL(campaign_type, 'PROMOTION') = 'PROMOTION' AND discount_percentage BETWEEN 1 AND 100)
            OR (ISNULL(campaign_type, 'PROMOTION') <> 'PROMOTION' AND discount_percentage BETWEEN 0 AND 100)
          )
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

      -- 5.1 Đảm bảo bảng booking_items và cột time_slots/total_hours trên bookings
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='time_slots')
        ALTER TABLE bookings ADD time_slots NVARCHAR(500) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('bookings') AND name='total_hours')
        ALTER TABLE bookings ADD total_hours INT DEFAULT 1;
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
      END;

      -- 6. Bảng dynamic_slot_prices (Bảng giá động cũ giữ tương thích ngược)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[dynamic_slot_prices]') AND type in (N'U'))
      BEGIN
        CREATE TABLE dynamic_slot_prices (
          id INT IDENTITY(1,1) PRIMARY KEY,
          field_id INT NOT NULL,
          slot_date DATE NOT NULL,
          slot_hour NVARCHAR(10) NOT NULL,
          base_price DECIMAL(10, 2) NOT NULL,
          applied_price DECIMAL(10, 2) NOT NULL,
          rule_id NVARCHAR(60) NULL,
          proposal_id NVARCHAR(80) NULL,
          proposal_version INT DEFAULT 1,
          approved_by NVARCHAR(120) NULL,
          updated_at DATETIME2 DEFAULT GETDATE(),
          CONSTRAINT UQ_dynamic_slot_prices_slot UNIQUE (field_id, slot_date, slot_hour)
        );
        CREATE INDEX IX_dynamic_slot_prices_lookup ON dynamic_slot_prices(field_id, slot_date);
      END;

      -- 7. Bảng dbo.ActiveSlotPrices (Bảng giá động chính thức AI Dynamic Pricing đã phê duyệt)
      IF OBJECT_ID(N'dbo.ActiveSlotPrices', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.ActiveSlotPrices (
          id INT IDENTITY(1,1) PRIMARY KEY,
          field_id INT NOT NULL,
          branch_id INT NULL,
          booking_date DATE NOT NULL,
          start_time VARCHAR(10) NOT NULL,
          end_time VARCHAR(10) NOT NULL,
          base_price DECIMAL(18, 2) NOT NULL,
          effective_price DECIMAL(18, 2) NOT NULL,
          change_percent DECIMAL(6, 2) NOT NULL DEFAULT 0,
          min_guardrail_pct DECIMAL(6, 2) NOT NULL DEFAULT 60,
          max_guardrail_pct DECIMAL(6, 2) NOT NULL DEFAULT 110,
          rule_code NVARCHAR(50) NULL,
          rule_name NVARCHAR(120) NULL,
          proposal_code VARCHAR(64) NULL,
          version_tag VARCHAR(20) NULL,
          approved_by NVARCHAR(100) NULL,
          approved_at DATETIME2 DEFAULT GETDATE(),
          is_active BIT NOT NULL DEFAULT 1
        );
      END;

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'UX_ActiveSlotPrices_Field_Date_Start'
          AND object_id = OBJECT_ID(N'dbo.ActiveSlotPrices')
      )
      BEGIN
        CREATE UNIQUE INDEX UX_ActiveSlotPrices_Field_Date_Start
        ON dbo.ActiveSlotPrices (field_id, booking_date, start_time);
      END;

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'IX_ActiveSlotPrices_Date_Active'
          AND object_id = OBJECT_ID(N'dbo.ActiveSlotPrices')
      )
      BEGIN
        CREATE INDEX IX_ActiveSlotPrices_Date_Active
        ON dbo.ActiveSlotPrices (booking_date, is_active, branch_id, field_id);
      END;

      -- Migration idempotent cho ActiveSlotPrices guardrails
      IF COL_LENGTH('dbo.ActiveSlotPrices', 'min_guardrail_pct') IS NULL
        ALTER TABLE dbo.ActiveSlotPrices ADD min_guardrail_pct DECIMAL(6, 2) NOT NULL DEFAULT 60;
      IF COL_LENGTH('dbo.ActiveSlotPrices', 'max_guardrail_pct') IS NULL
        ALTER TABLE dbo.ActiveSlotPrices ADD max_guardrail_pct DECIMAL(6, 2) NOT NULL DEFAULT 110;

      -- Migration idempotent cho booking_holds: bảo vệ giá trong phiên giữ chỗ (In-flight Hold Protection)
      IF COL_LENGTH('dbo.booking_holds', 'locked_price') IS NULL
        ALTER TABLE dbo.booking_holds ADD locked_price DECIMAL(18, 2) NULL;
      IF COL_LENGTH('dbo.booking_holds', 'slot_breakdown') IS NULL
        ALTER TABLE dbo.booking_holds ADD slot_breakdown NVARCHAR(MAX) NULL;
      IF COL_LENGTH('dbo.booking_holds', 'lock_token') IS NULL
        ALTER TABLE dbo.booking_holds ADD lock_token NVARCHAR(100) NULL;

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'IX_booking_holds_lock_token'
          AND object_id = OBJECT_ID(N'dbo.booking_holds')
      )
      BEGIN
        CREATE INDEX IX_booking_holds_lock_token ON dbo.booking_holds(lock_token);
      END;

      -- Migration idempotent cho pricing_locks & bookings
      IF COL_LENGTH('dbo.pricing_locks', 'slot_breakdown') IS NULL
        ALTER TABLE dbo.pricing_locks ADD slot_breakdown NVARCHAR(MAX) NULL;
      IF COL_LENGTH('dbo.pricing_locks', 'hold_token') IS NULL
        ALTER TABLE dbo.pricing_locks ADD hold_token NVARCHAR(100) NULL;

      IF COL_LENGTH('dbo.bookings', 'is_price_locked') IS NULL
        ALTER TABLE dbo.bookings ADD is_price_locked BIT DEFAULT 0;
      IF COL_LENGTH('dbo.bookings', 'hold_token') IS NULL
        ALTER TABLE dbo.bookings ADD hold_token NVARCHAR(100) NULL;
      IF COL_LENGTH('dbo.bookings', 'lock_token') IS NULL
        ALTER TABLE dbo.bookings ADD lock_token NVARCHAR(100) NULL;
      IF COL_LENGTH('dbo.bookings', 'slot_breakdown') IS NULL
        ALTER TABLE dbo.bookings ADD slot_breakdown NVARCHAR(MAX) NULL;

      -- =====================================================================
      -- Phase 2 Idempotent Migrations: Promotions Co-Pilot, Floor Guardrail,
      -- In-Flight Hold Voucher Snapshot & QR Check-in Bonus Perks
      -- =====================================================================

      -- 8.1 Nâng cấp dbo.promotions
      IF COL_LENGTH('dbo.promotions', 'campaign_code') IS NULL
        ALTER TABLE dbo.promotions ADD campaign_code VARCHAR(64) NULL;
      IF COL_LENGTH('dbo.promotions', 'voucher_code') IS NULL
        ALTER TABLE dbo.promotions ADD voucher_code VARCHAR(64) NULL;
      IF COL_LENGTH('dbo.promotions', 'campaign_title') IS NULL
        ALTER TABLE dbo.promotions ADD campaign_title NVARCHAR(255) NULL;
      IF COL_LENGTH('dbo.promotions', 'banner_headline') IS NULL
        ALTER TABLE dbo.promotions ADD banner_headline NVARCHAR(255) NULL;
      IF COL_LENGTH('dbo.promotions', 'banner_subtext') IS NULL
        ALTER TABLE dbo.promotions ADD banner_subtext NVARCHAR(500) NULL;
      IF COL_LENGTH('dbo.promotions', 'social_post_content') IS NULL
        ALTER TABLE dbo.promotions ADD social_post_content NVARCHAR(MAX) NULL;
      IF COL_LENGTH('dbo.promotions', 'poster_image_url') IS NULL
        ALTER TABLE dbo.promotions ADD poster_image_url NVARCHAR(500) NULL;
      IF COL_LENGTH('dbo.promotions', 'target_placements_json') IS NULL
        ALTER TABLE dbo.promotions ADD target_placements_json NVARCHAR(500) NULL;
      IF COL_LENGTH('dbo.promotions', 'branch_id') IS NULL
        ALTER TABLE dbo.promotions ADD branch_id INT NULL;
      IF COL_LENGTH('dbo.promotions', 'sport_types_json') IS NULL
        ALTER TABLE dbo.promotions ADD sport_types_json NVARCHAR(500) NULL;
      IF COL_LENGTH('dbo.promotions', 'applicable_time_window') IS NULL
        ALTER TABLE dbo.promotions ADD applicable_time_window VARCHAR(50) NULL;
      IF COL_LENGTH('dbo.promotions', 'play_date_from') IS NULL
        ALTER TABLE dbo.promotions ADD play_date_from DATE NULL;
      IF COL_LENGTH('dbo.promotions', 'play_date_to') IS NULL
        ALTER TABLE dbo.promotions ADD play_date_to DATE NULL;
      IF COL_LENGTH('dbo.promotions', 'start_at') IS NULL
        ALTER TABLE dbo.promotions ADD start_at DATETIME2 NULL;
      IF COL_LENGTH('dbo.promotions', 'end_at') IS NULL
        ALTER TABLE dbo.promotions ADD end_at DATETIME2 NULL;
      IF COL_LENGTH('dbo.promotions', 'discount_percent') IS NULL
        ALTER TABLE dbo.promotions ADD discount_percent DECIMAL(5, 2) NULL;
      IF COL_LENGTH('dbo.promotions', 'max_discount_amount') IS NULL
        ALTER TABLE dbo.promotions ADD max_discount_amount DECIMAL(18, 2) NULL;
      IF COL_LENGTH('dbo.promotions', 'price_floor_pct') IS NULL
        ALTER TABLE dbo.promotions ADD price_floor_pct DECIMAL(5, 2) NULL DEFAULT 60.0;
      IF COL_LENGTH('dbo.promotions', 'allow_floor_override') IS NULL
        ALTER TABLE dbo.promotions ADD allow_floor_override BIT NULL DEFAULT 0;
      IF COL_LENGTH('dbo.promotions', 'bonus_perks_json') IS NULL
        ALTER TABLE dbo.promotions ADD bonus_perks_json NVARCHAR(1000) NULL;
      IF COL_LENGTH('dbo.promotions', 'usage_limit') IS NULL
        ALTER TABLE dbo.promotions ADD usage_limit INT NULL;
      IF COL_LENGTH('dbo.promotions', 'used_count') IS NULL
        ALTER TABLE dbo.promotions ADD used_count INT NULL DEFAULT 0;
      IF COL_LENGTH('dbo.promotions', 'revenue_generated') IS NULL
        ALTER TABLE dbo.promotions ADD revenue_generated DECIMAL(18, 2) NULL DEFAULT 0;
      IF COL_LENGTH('dbo.promotions', 'lifecycle_status') IS NULL
        ALTER TABLE dbo.promotions ADD lifecycle_status VARCHAR(30) NULL DEFAULT 'ACTIVE';
      IF COL_LENGTH('dbo.promotions', 'approved_by') IS NULL
        ALTER TABLE dbo.promotions ADD approved_by NVARCHAR(100) NULL;
      IF COL_LENGTH('dbo.promotions', 'synced_at') IS NULL
        ALTER TABLE dbo.promotions ADD synced_at DATETIME2 NULL;

      -- 8.2 Nâng cấp dbo.booking_holds
      IF COL_LENGTH('dbo.booking_holds', 'applied_voucher_code') IS NULL
        ALTER TABLE dbo.booking_holds ADD applied_voucher_code VARCHAR(64) NULL;
      IF COL_LENGTH('dbo.booking_holds', 'applied_campaign_code') IS NULL
        ALTER TABLE dbo.booking_holds ADD applied_campaign_code VARCHAR(64) NULL;
      IF COL_LENGTH('dbo.booking_holds', 'voucher_discount_amount') IS NULL
        ALTER TABLE dbo.booking_holds ADD voucher_discount_amount DECIMAL(18, 2) NULL DEFAULT 0;
      IF COL_LENGTH('dbo.booking_holds', 'floor_clamped') IS NULL
        ALTER TABLE dbo.booking_holds ADD floor_clamped BIT NULL DEFAULT 0;
      IF COL_LENGTH('dbo.booking_holds', 'bonus_perks_json') IS NULL
        ALTER TABLE dbo.booking_holds ADD bonus_perks_json NVARCHAR(1000) NULL;

      -- 8.3 Nâng cấp dbo.bookings
      IF COL_LENGTH('dbo.bookings', 'applied_voucher_code') IS NULL
        ALTER TABLE dbo.bookings ADD applied_voucher_code VARCHAR(64) NULL;
      IF COL_LENGTH('dbo.bookings', 'applied_campaign_code') IS NULL
        ALTER TABLE dbo.bookings ADD applied_campaign_code VARCHAR(64) NULL;
      IF COL_LENGTH('dbo.bookings', 'voucher_discount_amount') IS NULL
        ALTER TABLE dbo.bookings ADD voucher_discount_amount DECIMAL(18, 2) NULL DEFAULT 0;
      IF COL_LENGTH('dbo.bookings', 'floor_clamped') IS NULL
        ALTER TABLE dbo.bookings ADD floor_clamped BIT NULL DEFAULT 0;
      IF COL_LENGTH('dbo.bookings', 'bonus_perks_json') IS NULL
        ALTER TABLE dbo.bookings ADD bonus_perks_json NVARCHAR(1000) NULL;
      IF COL_LENGTH('dbo.bookings', 'promo_metrics_counted') IS NULL
        ALTER TABLE dbo.bookings ADD promo_metrics_counted BIT NULL DEFAULT 0;

      -- 8.4 Nâng cấp dbo.pricing_locks
      IF COL_LENGTH('dbo.pricing_locks', 'applied_voucher_code') IS NULL
        ALTER TABLE dbo.pricing_locks ADD applied_voucher_code VARCHAR(64) NULL;
      IF COL_LENGTH('dbo.pricing_locks', 'applied_campaign_code') IS NULL
        ALTER TABLE dbo.pricing_locks ADD applied_campaign_code VARCHAR(64) NULL;
      IF COL_LENGTH('dbo.pricing_locks', 'voucher_discount_amount') IS NULL
        ALTER TABLE dbo.pricing_locks ADD voucher_discount_amount DECIMAL(18, 2) NULL DEFAULT 0;
      IF COL_LENGTH('dbo.pricing_locks', 'floor_clamped') IS NULL
        ALTER TABLE dbo.pricing_locks ADD floor_clamped BIT NULL DEFAULT 0;
      IF COL_LENGTH('dbo.pricing_locks', 'bonus_perks_json') IS NULL
        ALTER TABLE dbo.pricing_locks ADD bonus_perks_json NVARCHAR(1000) NULL;

      -- 8.5 Nâng cấp dbo.check_ins
      IF COL_LENGTH('dbo.check_ins', 'applied_campaign_code') IS NULL
        ALTER TABLE dbo.check_ins ADD applied_campaign_code VARCHAR(64) NULL;
      IF COL_LENGTH('dbo.check_ins', 'bonus_perks_json') IS NULL
        ALTER TABLE dbo.check_ins ADD bonus_perks_json NVARCHAR(1000) NULL;
      IF COL_LENGTH('dbo.check_ins', 'perks_delivered') IS NULL
        ALTER TABLE dbo.check_ins ADD perks_delivered BIT NULL DEFAULT 0;
      IF COL_LENGTH('dbo.check_ins', 'perks_delivered_at') IS NULL
        ALTER TABLE dbo.check_ins ADD perks_delivered_at DATETIME2 NULL;
      IF COL_LENGTH('dbo.check_ins', 'perks_delivered_by') IS NULL
        ALTER TABLE dbo.check_ins ADD perks_delivered_by NVARCHAR(100) NULL;
    `);

    // Batch 2 (tách riêng để tránh lỗi compile MSSQL trước khi cột mới tồn tại): Indexes trên dbo.promotions
    await p.request().query(`
      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'IX_promotions_campaign_code'
          AND object_id = OBJECT_ID(N'dbo.promotions')
      )
      BEGIN
        CREATE INDEX IX_promotions_campaign_code ON dbo.promotions(campaign_code);
      END;

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'IX_promotions_lifecycle_dates'
          AND object_id = OBJECT_ID(N'dbo.promotions')
      )
      BEGIN
        CREATE INDEX IX_promotions_lifecycle_dates ON dbo.promotions(lifecycle_status, start_at, end_at);
      END;
    `);

    // Batch 2.5 (Phase 4 & Phase 5 v2.0): Idempotent migration cột chiến dịch đa loại, COURT_CREDIT, Attribution, bảng Giải đấu & Retention Phase 4
    await ensurePromotionsPhase4Schema(p);
    await ensurePhase2TournamentsSchema(p);
    await ensurePhase4RetentionSchema(p);

    // 3. Seed dữ liệu mặc định nếu chưa có
    await seedDefaultData(p);

    // 4. Backfill idempotent cho các dòng promotions cũ (kể cả dữ liệu vừa seed) có cột Phase 2 đang NULL
    await p.request().query(`
      UPDATE dbo.promotions
      SET
        voucher_code = ISNULL(voucher_code, CAST(code AS VARCHAR(64))),
        discount_percent = ISNULL(discount_percent, CAST(discount_percentage AS DECIMAL(5, 2))),
        max_discount_amount = ISNULL(max_discount_amount, CAST(max_discount AS DECIMAL(18, 2))),
        price_floor_pct = ISNULL(price_floor_pct, 60.0),
        allow_floor_override = ISNULL(allow_floor_override, 0),
        used_count = ISNULL(used_count, 0),
        revenue_generated = ISNULL(revenue_generated, 0),
        start_at = ISNULL(start_at, CAST(start_date AS DATETIME2)),
        end_at = ISNULL(end_at, DATEADD(second, 86399, CAST(end_date AS DATETIME2))),
        lifecycle_status = CASE
          WHEN lifecycle_status IS NOT NULL THEN lifecycle_status
          WHEN is_active = 0 THEN 'REVOKED'
          WHEN GETDATE() > ISNULL(end_at, DATEADD(second, 86399, CAST(end_date AS DATETIME2))) THEN 'EXPIRED'
          WHEN GETDATE() < ISNULL(start_at, CAST(start_date AS DATETIME2)) THEN 'SCHEDULED'
          ELSE 'ACTIVE'
        END
      WHERE voucher_code IS NULL
         OR discount_percent IS NULL
         OR start_at IS NULL
         OR end_at IS NULL
         OR lifecycle_status IS NULL
         OR price_floor_pct IS NULL
         OR allow_floor_override IS NULL
         OR revenue_generated IS NULL;
    `);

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

/**
 * Migration idempotent Phase 4 & Phase 5 (v2.0) cho bảng dbo.promotions & dbo.bookings:
 * - Thêm cột chiến dịch đa loại + COURT_CREDIT 105% (discount_mode, fixed_discount_amount, bound_phone, bound_user_id, source_registration_code)
 * - Gỡ động CHECK constraint cũ theo sys.check_constraints và tạo CK_promotions_discount_by_campaign_type hỗ trợ COURT_CREDIT
 * - Tạo index IX_promotions_active_banners phục vụ GET /api/promotions/active-banners (< 25ms)
 * - Thêm cột Attribution vào dbo.bookings
 */
export async function ensurePromotionsPhase4Schema(existingPool?: ConnectionPool): Promise<void> {
  const p = existingPool || (await getDbPool());

  // Batch 1: Idempotent thêm cột mới trên dbo.promotions và dbo.bookings
  await p.request().query(`
    IF OBJECT_ID(N'dbo.promotions', N'U') IS NOT NULL
    BEGIN
      IF COL_LENGTH('dbo.promotions', 'campaign_type') IS NULL
        ALTER TABLE dbo.promotions ADD campaign_type VARCHAR(30) NOT NULL CONSTRAINT DF_promotions_campaign_type DEFAULT 'PROMOTION';
      IF COL_LENGTH('dbo.promotions', 'display_mode') IS NULL
        ALTER TABLE dbo.promotions ADD display_mode VARCHAR(20) NOT NULL CONSTRAINT DF_promotions_display_mode DEFAULT 'LIVE';
      IF COL_LENGTH('dbo.promotions', 'teaser_start_at') IS NULL
        ALTER TABLE dbo.promotions ADD teaser_start_at DATETIME2 NULL;
      IF COL_LENGTH('dbo.promotions', 'banner_wide_url') IS NULL
        ALTER TABLE dbo.promotions ADD banner_wide_url NVARCHAR(500) NULL;
      IF COL_LENGTH('dbo.promotions', 'cta_label') IS NULL
        ALTER TABLE dbo.promotions ADD cta_label NVARCHAR(100) NULL;
      IF COL_LENGTH('dbo.promotions', 'cta_url') IS NULL
        ALTER TABLE dbo.promotions ADD cta_url NVARCHAR(500) NULL;
      IF COL_LENGTH('dbo.promotions', 'priority') IS NULL
        ALTER TABLE dbo.promotions ADD priority INT NOT NULL CONSTRAINT DF_promotions_priority DEFAULT 50;
      IF COL_LENGTH('dbo.promotions', 'event_metadata_json') IS NULL
        ALTER TABLE dbo.promotions ADD event_metadata_json NVARCHAR(MAX) NULL;

      IF COL_LENGTH('dbo.promotions', 'discount_mode') IS NULL
        ALTER TABLE dbo.promotions ADD discount_mode VARCHAR(20) NOT NULL CONSTRAINT DF_promotions_discount_mode DEFAULT 'PERCENTAGE';
      IF COL_LENGTH('dbo.promotions', 'fixed_discount_amount') IS NULL
        ALTER TABLE dbo.promotions ADD fixed_discount_amount DECIMAL(18, 2) NULL;
      IF COL_LENGTH('dbo.promotions', 'bound_phone') IS NULL
        ALTER TABLE dbo.promotions ADD bound_phone VARCHAR(20) NULL;
      IF COL_LENGTH('dbo.promotions', 'bound_user_id') IS NULL
        ALTER TABLE dbo.promotions ADD bound_user_id INT NULL;
      IF COL_LENGTH('dbo.promotions', 'source_registration_code') IS NULL
        ALTER TABLE dbo.promotions ADD source_registration_code VARCHAR(40) NULL;

      IF COL_LENGTH('dbo.promotions', 'ab_test_enabled') IS NULL
        ALTER TABLE dbo.promotions ADD ab_test_enabled BIT NOT NULL CONSTRAINT DF_promotions_ab_test_enabled DEFAULT 0;
      IF COL_LENGTH('dbo.promotions', 'ab_variants_json') IS NULL
        ALTER TABLE dbo.promotions ADD ab_variants_json NVARCHAR(MAX) NULL;
      IF COL_LENGTH('dbo.promotions', 'ab_winner_variant') IS NULL
        ALTER TABLE dbo.promotions ADD ab_winner_variant VARCHAR(10) NULL;
    END;

    IF OBJECT_ID(N'dbo.bookings', N'U') IS NOT NULL
    BEGIN
      IF COL_LENGTH('dbo.bookings', 'attribution_campaign_code') IS NULL
        ALTER TABLE dbo.bookings ADD attribution_campaign_code VARCHAR(60) NULL;
      IF COL_LENGTH('dbo.bookings', 'attribution_placement') IS NULL
        ALTER TABLE dbo.bookings ADD attribution_placement VARCHAR(40) NULL;
      IF COL_LENGTH('dbo.bookings', 'attribution_variant') IS NULL
        ALTER TABLE dbo.bookings ADD attribution_variant VARCHAR(20) NULL;
    END;
  `);

  // Batch 2 (tách riêng để MSSQL compile cột campaign_type, discount_mode, fixed_discount_amount sau khi thêm)
  await p.request().query(`
    IF OBJECT_ID(N'dbo.promotions', N'U') IS NOT NULL
    BEGIN
      DECLARE @ckName SYSNAME;
      DECLARE @dropSql NVARCHAR(MAX);
      DECLARE ck_cursor CURSOR LOCAL FAST_FORWARD FOR
        SELECT cc.name
        FROM sys.check_constraints cc
        WHERE cc.parent_object_id = OBJECT_ID(N'dbo.promotions')
          AND NOT (cc.name = N'CK_promotions_discount_by_campaign_type' AND cc.definition LIKE '%COURT_CREDIT%')
          AND (
            cc.parent_column_id = COLUMNPROPERTY(OBJECT_ID(N'dbo.promotions'), 'discount_percentage', 'ColumnId')
            OR cc.definition LIKE '%discount_percentage%'
          );
      OPEN ck_cursor;
      FETCH NEXT FROM ck_cursor INTO @ckName;
      WHILE @@FETCH_STATUS = 0
      BEGIN
        SET @dropSql = N'ALTER TABLE dbo.promotions DROP CONSTRAINT ' + QUOTENAME(@ckName) + N';';
        EXEC sp_executesql @dropSql;
        FETCH NEXT FROM ck_cursor INTO @ckName;
      END;
      CLOSE ck_cursor;
      DEALLOCATE ck_cursor;

      IF NOT EXISTS (
        SELECT 1
        FROM sys.check_constraints
        WHERE parent_object_id = OBJECT_ID(N'dbo.promotions')
          AND name = N'CK_promotions_discount_by_campaign_type'
      )
      BEGIN
        ALTER TABLE dbo.promotions
        ADD CONSTRAINT CK_promotions_discount_by_campaign_type CHECK (
          (ISNULL(discount_mode, 'PERCENTAGE') = 'COURT_CREDIT' AND discount_percentage BETWEEN 0 AND 100 AND ISNULL(fixed_discount_amount, 0) > 0)
          OR (ISNULL(discount_mode, 'PERCENTAGE') <> 'COURT_CREDIT' AND ISNULL(campaign_type, 'PROMOTION') = 'PROMOTION' AND discount_percentage BETWEEN 1 AND 100)
          OR (ISNULL(discount_mode, 'PERCENTAGE') <> 'COURT_CREDIT' AND ISNULL(campaign_type, 'PROMOTION') <> 'PROMOTION' AND discount_percentage BETWEEN 0 AND 100)
        );
      END;

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'IX_promotions_active_banners'
          AND object_id = OBJECT_ID(N'dbo.promotions')
      )
      BEGIN
        CREATE INDEX IX_promotions_active_banners
          ON dbo.promotions(is_active, lifecycle_status, priority DESC, start_at, end_at, teaser_start_at);
      END;
    END;

    IF OBJECT_ID(N'dbo.bookings', N'U') IS NOT NULL
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'IX_bookings_attribution_paid'
          AND object_id = OBJECT_ID(N'dbo.bookings')
      )
      BEGIN
        CREATE INDEX IX_bookings_attribution_paid
          ON dbo.bookings(attribution_campaign_code, payment_status)
          INCLUDE (applied_campaign_code, attribution_placement, attribution_variant, paid_at, created_at, original_price, total_price, discount_amount, voucher_discount_amount);
      END;
    END;

    IF OBJECT_ID(N'dbo.tournament_registrations', N'U') IS NOT NULL
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'IX_tournament_registrations_attribution_paid'
          AND object_id = OBJECT_ID(N'dbo.tournament_registrations')
      )
      BEGIN
        CREATE INDEX IX_tournament_registrations_attribution_paid
          ON dbo.tournament_registrations(attribution_campaign_code, payment_status)
          INCLUDE (attribution_placement, attribution_variant, entry_fee_charged, created_at);
      END;
    END;
  `);
}

/**
 * Migration idempotent Phase 2 (v2.0) cho hệ thống Giải đấu & Sự kiện Cộng đồng:
 * - dbo.tournaments
 * - dbo.tournament_registrations (SQL Lazy TTL 10 phút, OVERBOOKED_CREDITED 105%, Attribution)
 * - dbo.tournament_court_blocks (Chặn sân động, 0ms unlock khi CANCELLED)
 */
export async function ensurePhase2TournamentsSchema(existingPool?: ConnectionPool): Promise<void> {
  const p = existingPool || (await getDbPool());
  await ensurePromotionsPhase4Schema(p);

  await p.request().query(`
    IF OBJECT_ID(N'dbo.tournaments', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.tournaments (
        id INT IDENTITY(1,1) PRIMARY KEY,
        slug VARCHAR(120) NOT NULL UNIQUE,
        title NVARCHAR(200) NOT NULL,
        subtitle NVARCHAR(300) NULL,
        event_type VARCHAR(30) NOT NULL CONSTRAINT DF_tournaments_event_type DEFAULT 'TOURNAMENT',
        sport_type NVARCHAR(50) NOT NULL,
        branch_id INT NOT NULL,
        format VARCHAR(30) NOT NULL CONSTRAINT DF_tournaments_format DEFAULT 'KNOCKOUT',
        prize_pool_text NVARCHAR(300) NULL,
        entry_fee DECIMAL(18, 2) NOT NULL CONSTRAINT DF_tournaments_entry_fee DEFAULT 0,
        early_bird_fee DECIMAL(18, 2) NULL,
        early_bird_deadline DATETIME2 NULL,
        min_participants INT NOT NULL CONSTRAINT DF_tournaments_min_participants DEFAULT 4,
        max_participants INT NOT NULL CONSTRAINT DF_tournaments_max_participants DEFAULT 16,
        team_size INT NOT NULL CONSTRAINT DF_tournaments_team_size DEFAULT 1,
        teaser_start_at DATETIME2 NULL,
        registration_open_at DATETIME2 NOT NULL,
        registration_deadline DATETIME2 NOT NULL,
        event_start_at DATETIME2 NOT NULL,
        event_end_at DATETIME2 NOT NULL,
        rules_markdown NVARCHAR(MAX) NULL,
        schedule_summary NVARCHAR(MAX) NULL,
        sponsors_json NVARCHAR(MAX) NULL,
        banner_wide_url NVARCHAR(500) NULL,
        poster_vertical_url NVARCHAR(500) NULL,
        linked_campaign_code VARCHAR(60) NULL,
        vip_early_access_hours INT NOT NULL CONSTRAINT DF_tournaments_vip_early_access_hours DEFAULT 24,
        status VARCHAR(30) NOT NULL CONSTRAINT DF_tournaments_status DEFAULT 'DRAFT',
        cancel_reason NVARCHAR(300) NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
        updated_at DATETIME2 NOT NULL DEFAULT SYSDATETIME()
      );
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'IX_tournaments_status_sport_branch'
        AND object_id = OBJECT_ID(N'dbo.tournaments')
    )
    BEGIN
      CREATE INDEX IX_tournaments_status_sport_branch
        ON dbo.tournaments(status, sport_type, branch_id);
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'IX_tournaments_slug'
        AND object_id = OBJECT_ID(N'dbo.tournaments')
    )
    BEGIN
      CREATE INDEX IX_tournaments_slug ON dbo.tournaments(slug);
    END;

    IF OBJECT_ID(N'dbo.tournament_registrations', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.tournament_registrations (
        id INT IDENTITY(1,1) PRIMARY KEY,
        tournament_id INT NOT NULL,
        registration_code VARCHAR(40) NOT NULL UNIQUE,
        user_id INT NULL,
        team_name NVARCHAR(120) NOT NULL,
        captain_name NVARCHAR(120) NOT NULL,
        contact_phone VARCHAR(20) NOT NULL,
        contact_email VARCHAR(150) NULL,
        members_json NVARCHAR(MAX) NULL,
        elo_avg INT NULL,
        notes NVARCHAR(500) NULL,
        entry_fee_charged DECIMAL(18, 2) NOT NULL DEFAULT 0,
        hold_expires_at DATETIME2 NULL,
        status VARCHAR(30) NOT NULL DEFAULT 'PENDING_PAYMENT',
        payment_status VARCHAR(30) NOT NULL DEFAULT 'UNPAID',
        payment_transaction_id VARCHAR(100) NULL,
        issued_credit_code VARCHAR(50) NULL,
        attribution_campaign_code VARCHAR(60) NULL,
        attribution_placement VARCHAR(40) NULL,
        attribution_variant VARCHAR(20) NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
        updated_at DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
        FOREIGN KEY (tournament_id) REFERENCES dbo.tournaments(id)
      );
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'IX_tournament_registrations_tid_status_hold'
        AND object_id = OBJECT_ID(N'dbo.tournament_registrations')
    )
    BEGIN
      CREATE INDEX IX_tournament_registrations_tid_status_hold
        ON dbo.tournament_registrations(tournament_id, status, hold_expires_at);
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'IX_tournament_registrations_code'
        AND object_id = OBJECT_ID(N'dbo.tournament_registrations')
    )
    BEGIN
      CREATE INDEX IX_tournament_registrations_code
        ON dbo.tournament_registrations(registration_code);
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'IX_tournament_registrations_attribution_paid'
        AND object_id = OBJECT_ID(N'dbo.tournament_registrations')
    )
    BEGIN
      CREATE INDEX IX_tournament_registrations_attribution_paid
        ON dbo.tournament_registrations(attribution_campaign_code, payment_status)
        INCLUDE (attribution_placement, attribution_variant, entry_fee_charged, created_at);
    END;

    IF OBJECT_ID(N'dbo.tournament_court_blocks', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.tournament_court_blocks (
        id INT IDENTITY(1,1) PRIMARY KEY,
        tournament_id INT NOT NULL,
        court_id INT NOT NULL,
        block_date DATE NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        notes NVARCHAR(200) NULL,
        FOREIGN KEY (tournament_id) REFERENCES dbo.tournaments(id) ON DELETE CASCADE
      );
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'IX_tournament_court_blocks_court_date'
        AND object_id = OBJECT_ID(N'dbo.tournament_court_blocks')
    )
    BEGIN
      CREATE INDEX IX_tournament_court_blocks_court_date
        ON dbo.tournament_court_blocks(court_id, block_date);
    END;

    IF OBJECT_ID(N'dbo.tournaments', N'U') IS NOT NULL
       AND COL_LENGTH('dbo.tournaments', 'vip_early_access_hours') IS NULL
    BEGIN
      ALTER TABLE dbo.tournaments
        ADD vip_early_access_hours INT NOT NULL CONSTRAINT DF_tournaments_vip_early_access_hours DEFAULT 24;
    END;
  `);
}

/**
 * Migration idempotent Phase 4 (v2.0) — Notification Bell, Email Dispatch Logs,
 * Monthly Check-in 5/5 Challenge Claims, Referral Anti-Fraud & VIP Early Access Hours.
 */
export async function ensurePhase4RetentionSchema(existingPool?: ConnectionPool): Promise<void> {
  const p = existingPool || (await getDbPool());
  await ensurePhase2TournamentsSchema(p);

  await p.request().query(`
    -- 1. dbo.user_notifications
    IF OBJECT_ID(N'dbo.user_notifications', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.user_notifications (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL,
        notification_type VARCHAR(40) NOT NULL,
        title NVARCHAR(200) NOT NULL,
        message NVARCHAR(500) NOT NULL,
        action_url NVARCHAR(300) NULL,
        metadata_json NVARCHAR(MAX) NULL,
        is_read BIT NOT NULL CONSTRAINT DF_user_notifications_is_read DEFAULT 0,
        read_at DATETIME2 NULL,
        dedupe_key VARCHAR(120) NULL,
        created_at DATETIME2 NOT NULL CONSTRAINT DF_user_notifications_created_at DEFAULT SYSDATETIME()
      );
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'UQ_user_notifications_dedupe'
        AND object_id = OBJECT_ID(N'dbo.user_notifications')
    )
    BEGIN
      CREATE UNIQUE NONCLUSTERED INDEX UQ_user_notifications_dedupe
        ON dbo.user_notifications(user_id, dedupe_key)
        WHERE dedupe_key IS NOT NULL;
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'IX_user_notifications_user_read'
        AND object_id = OBJECT_ID(N'dbo.user_notifications')
    )
    BEGIN
      CREATE INDEX IX_user_notifications_user_read
        ON dbo.user_notifications(user_id, is_read, created_at DESC);
    END;

    -- 2. dbo.notification_dispatch_logs
    IF OBJECT_ID(N'dbo.notification_dispatch_logs', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.notification_dispatch_logs (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NULL,
        recipient_email NVARCHAR(150) NULL,
        channel VARCHAR(30) NOT NULL,
        notification_type VARCHAR(40) NOT NULL,
        subject NVARCHAR(250) NULL,
        body_html NVARCHAR(MAX) NULL,
        metadata_json NVARCHAR(MAX) NULL,
        delivery_status VARCHAR(30) NOT NULL,
        error_message NVARCHAR(500) NULL,
        dedupe_key VARCHAR(120) NULL,
        created_at DATETIME2 NOT NULL CONSTRAINT DF_notification_dispatch_logs_created_at DEFAULT SYSDATETIME()
      );
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'IX_notification_dispatch_logs_type_created'
        AND object_id = OBJECT_ID(N'dbo.notification_dispatch_logs')
    )
    BEGIN
      CREATE INDEX IX_notification_dispatch_logs_type_created
        ON dbo.notification_dispatch_logs(notification_type, created_at DESC);
    END;

    -- 3. dbo.monthly_challenge_claims
    IF OBJECT_ID(N'dbo.monthly_challenge_claims', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.monthly_challenge_claims (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL,
        year_month VARCHAR(7) NOT NULL,
        completed_checkins INT NOT NULL CONSTRAINT DF_monthly_challenge_completed DEFAULT 5,
        reward_voucher_code VARCHAR(50) NULL,
        bonus_perk_text NVARCHAR(300) NULL,
        claimed_at DATETIME2 NOT NULL CONSTRAINT DF_monthly_challenge_claimed_at DEFAULT SYSDATETIME()
      );
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'UQ_monthly_challenge_user_month'
        AND object_id = OBJECT_ID(N'dbo.monthly_challenge_claims')
    )
    BEGIN
      CREATE UNIQUE INDEX UQ_monthly_challenge_user_month
        ON dbo.monthly_challenge_claims(user_id, year_month);
    END;

    -- 4. dbo.referral_conversions
    IF OBJECT_ID(N'dbo.referral_conversions', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.referral_conversions (
        id INT IDENTITY(1,1) PRIMARY KEY,
        referrer_user_id INT NOT NULL,
        referred_user_id INT NOT NULL,
        referral_code VARCHAR(40) NOT NULL,
        status VARCHAR(30) NOT NULL CONSTRAINT DF_referral_conversions_status DEFAULT 'REGISTERED',
        qualifying_type VARCHAR(30) NULL,
        qualifying_order_id INT NULL,
        referrer_voucher_code VARCHAR(50) NULL,
        referred_voucher_code VARCHAR(50) NULL,
        created_at DATETIME2 NOT NULL CONSTRAINT DF_referral_conversions_created_at DEFAULT SYSDATETIME(),
        rewarded_at DATETIME2 NULL
      );
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'UQ_referral_referred_user'
        AND object_id = OBJECT_ID(N'dbo.referral_conversions')
    )
    BEGIN
      CREATE UNIQUE INDEX UQ_referral_referred_user
        ON dbo.referral_conversions(referred_user_id);
    END;

    IF NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE name = 'IX_referral_referrer_status'
        AND object_id = OBJECT_ID(N'dbo.referral_conversions')
    )
    BEGIN
      CREATE INDEX IX_referral_referrer_status
        ON dbo.referral_conversions(referrer_user_id, status, created_at DESC);
    END;
  `);
}

export { sql };
export default getDbPool;
