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
  database: process.env.IDENTITY_DB_NAME || 'sporty_identity_catalog_db',
  options: {
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: true,
    enableArithAbort: true,
    ...(instanceName ? { instanceName } : {}),
  },
  pool: {
    max: 20,
    min: 2,
    idleTimeoutMillis: 30000,
  },
};

let pool: ConnectionPool | null = null;

export async function getDbPool(): Promise<ConnectionPool> {
  if (!pool || !pool.connected) {
    try {
      pool = await new ConnectionPool(sqlConfig).connect();
      console.log(`[IdentityCatalogDB] Connected to MSSQL Database: ${sqlConfig.database}`);
    } catch (err: any) {
      console.error('[IdentityCatalogDB] Connection error:', err.message);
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
 * Khởi tạo cơ sở dữ liệu và tự động kiểm tra, đồng bộ cấu trúc bảng
 */
export async function initDatabase(): Promise<void> {
  try {
    // 1. Kết nối master để đảm bảo database tồn tại
    const masterConfig: SqlConfig = { ...sqlConfig, database: 'master' };
    const masterPool = await new sql.ConnectionPool(masterConfig).connect();
    const dbName = sqlConfig.database;

    const checkDb = await masterPool.request()
      .input('dbName', sql.NVarChar, dbName)
      .query(`SELECT database_id FROM sys.databases WHERE name = @dbName`);

    if (checkDb.recordset.length === 0) {
      console.log(`[IdentityCatalogDB] Đang tạo database ${dbName}...`);
      await masterPool.request().query(`CREATE DATABASE [${dbName}]`);
      console.log(`[IdentityCatalogDB] ✅ Đã tạo database ${dbName}!`);
    }
    await masterPool.close();

    // 2. Kết nối vào sporty_identity_catalog_db để đồng bộ cấu trúc
    const p = await getDbPool();
    console.log(`[IdentityCatalogDB] Đang đồng bộ hóa cấu trúc bảng cho ${dbName}...`);

    // Tạo các bảng cơ bản nếu chưa có
    await p.request().query(`
      -- Roles
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[roles]') AND type in (N'U'))
      BEGIN
        CREATE TABLE roles (
          id INT PRIMARY KEY,
          name NVARCHAR(50) NOT NULL UNIQUE,
          description NVARCHAR(255) NULL
        );
        INSERT INTO roles (id, name, description) VALUES 
        (1, N'Admin', N'Quản trị viên toàn quyền hệ thống'),
        (2, N'Staff', N'Nhân viên quản lý sân và vận hành cơ sở'),
        (3, N'User', N'Khách hàng đặt sân');
      END;

      -- Branches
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
      END;

      -- Users
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[users]') AND type in (N'U'))
      BEGIN
        CREATE TABLE users (
          id INT IDENTITY(1,1) PRIMARY KEY,
          username NVARCHAR(100) NOT NULL UNIQUE,
          password NVARCHAR(255) NOT NULL,
          full_name NVARCHAR(100) NULL,
          fullname NVARCHAR(100) NULL,
          email NVARCHAR(150) NULL,
          phone NVARCHAR(20) NOT NULL,
          role_id INT NOT NULL DEFAULT 3,
          branch_id INT NULL,
          is_locked BIT NOT NULL DEFAULT 0,
          avatar NVARCHAR(500) NULL,
          favorite_sports NVARCHAR(255) NULL,
          sport_types NVARCHAR(255) NULL,
          age INT NULL,
          position NVARCHAR(100) NULL,
          favorite_position NVARCHAR(100) NULL,
          skill_level NVARCHAR(50) DEFAULT 'intermediate',
          fair_play INT DEFAULT 100,
          fair_play_score DECIMAL(5,2) DEFAULT 100.0,
          created_at DATETIME2 DEFAULT GETDATE(),
          updated_at DATETIME2 DEFAULT GETDATE()
        );
      END;

      -- Columns migration on Users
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

      -- Fields
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[fields]') AND type in (N'U'))
      BEGIN
        CREATE TABLE fields (
          id INT IDENTITY(1,1) PRIMARY KEY,
          branch_id INT NULL,
          name NVARCHAR(255) NOT NULL,
          type NVARCHAR(100) NOT NULL,
          price_per_hour DECIMAL(10, 2) NOT NULL,
          image_url NVARCHAR(500) NULL,
          status NVARCHAR(30) DEFAULT 'active' CHECK (status IN ('active', 'maintenance', 'inactive')),
          description NVARCHAR(MAX) NULL,
          created_at DATETIME2 DEFAULT GETDATE(),
          updated_at DATETIME2 DEFAULT GETDATE()
        );
      END;

      -- Reviews
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[reviews]') AND type in (N'U'))
      BEGIN
        CREATE TABLE reviews (
          id INT IDENTITY(1,1) PRIMARY KEY,
          user_id INT NOT NULL,
          field_id INT NOT NULL,
          rating INT NOT NULL CHECK (rating >= 1 AND rating <= 5),
          comment NVARCHAR(MAX) NULL,
          created_at DATETIME2 DEFAULT GETDATE(),
          updated_at DATETIME2 DEFAULT GETDATE()
        );
      END;

      -- Matchmaking Posts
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
          skill_level NVARCHAR(50) DEFAULT 'intermediate',
          required_players INT DEFAULT 1,
          current_players INT DEFAULT 1,
          status NVARCHAR(30) DEFAULT 'open' CHECK (status IN ('open', 'matched', 'closed', 'cancelled')),
          contact_phone NVARCHAR(20) NULL,
          description NVARCHAR(MAX) NULL,
          created_at DATETIME2 DEFAULT GETDATE(),
          updated_at DATETIME2 DEFAULT GETDATE()
        );
      END;

      -- Users migration bổ sung cho Matchmaking ELO và tọa độ
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='elo_rating')
        ALTER TABLE users ADD elo_rating INT DEFAULT 1200;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='lat')
        ALTER TABLE users ADD lat FLOAT NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='lng')
        ALTER TABLE users ADD lng FLOAT NULL;

      -- Matchmaking Posts migration bổ sung chia tiền và target ELO
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='total_court_price')
        ALTER TABLE matchmaking_posts ADD total_court_price DECIMAL(10,2) DEFAULT 0;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='split_price_per_player')
        ALTER TABLE matchmaking_posts ADD split_price_per_player DECIMAL(10,2) DEFAULT 0;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='target_elo')
        ALTER TABLE matchmaking_posts ADD target_elo INT DEFAULT 1200;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='lat')
        ALTER TABLE matchmaking_posts ADD lat FLOAT NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='lng')
        ALTER TABLE matchmaking_posts ADD lng FLOAT NULL;

      -- Matchmaking Participants (Quản lý thành viên tham gia và phân chia tiền sân)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[matchmaking_participants]') AND type in (N'U'))
      BEGIN
        CREATE TABLE matchmaking_participants (
          id INT IDENTITY(1,1) PRIMARY KEY,
          post_id INT NOT NULL,
          user_id INT NOT NULL,
          joined_at DATETIME2 DEFAULT GETDATE(),
          payment_status NVARCHAR(30) DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'refunded')),
          split_amount DECIMAL(10,2) DEFAULT 0
        );
        CREATE INDEX IX_matchmaking_participants_post ON matchmaking_participants(post_id);
        CREATE INDEX IX_matchmaking_participants_user ON matchmaking_participants(user_id);
      END;
    `);

    console.log(`[IdentityCatalogDB] ✅ Đồng bộ cấu trúc bảng hoàn tất!`);
  } catch (err: any) {
    console.error(`[IdentityCatalogDB] Lỗi khởi tạo cơ sở dữ liệu:`, err.message);
  }
}

export { sql };
export default getDbPool;
