import * as sql from 'mssql';
import { ConnectionPool, config as SqlConfig } from 'mssql';
import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';
import { buildReferralCode } from '../common/loyalty.utils';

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
  connectionTimeout: 30000,
  requestTimeout: 60000,
  options: {
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE !== 'false',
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
          favorite_sports NVARCHAR(300) NULL,
          sport_types NVARCHAR(300) NULL,
          preferred_branch_id INT NULL,
          email_notifications_enabled BIT NOT NULL DEFAULT 1,
          referral_code VARCHAR(40) NULL,
          referred_by_code VARCHAR(40) NULL,
          loyalty_points INT NOT NULL DEFAULT 0,
          loyalty_tier VARCHAR(20) NOT NULL DEFAULT 'BRONZE',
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
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='favorite_sports')
        ALTER TABLE dbo.users ADD favorite_sports NVARCHAR(300) NULL;
      ELSE IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='favorite_sports' AND max_length > 0 AND max_length < 600)
        ALTER TABLE dbo.users ALTER COLUMN favorite_sports NVARCHAR(300) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='sport_types')
        ALTER TABLE dbo.users ADD sport_types NVARCHAR(300) NULL;
      ELSE IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='sport_types' AND max_length > 0 AND max_length < 600)
        ALTER TABLE dbo.users ALTER COLUMN sport_types NVARCHAR(300) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='preferred_branch_id')
        ALTER TABLE dbo.users ADD preferred_branch_id INT NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='email_notifications_enabled')
        ALTER TABLE dbo.users ADD email_notifications_enabled BIT NOT NULL DEFAULT 1;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='referral_code')
        ALTER TABLE dbo.users ADD referral_code VARCHAR(40) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='referred_by_code')
        ALTER TABLE dbo.users ADD referred_by_code VARCHAR(40) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='loyalty_points')
        ALTER TABLE dbo.users ADD loyalty_points INT NOT NULL DEFAULT 0;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.users') AND name='loyalty_tier')
        ALTER TABLE dbo.users ADD loyalty_tier VARCHAR(20) NOT NULL DEFAULT 'BRONZE';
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

      -- Matchmaking Posts migration bổ sung 2 chế độ: Đội vs Đội (team_vs_team) & Tuyển người đá chung (solo_recruit)
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='match_type')
        ALTER TABLE matchmaking_posts ADD match_type NVARCHAR(30) DEFAULT 'team_vs_team';
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='team_a_name')
        ALTER TABLE matchmaking_posts ADD team_a_name NVARCHAR(150) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='team_b_name')
        ALTER TABLE matchmaking_posts ADD team_b_name NVARCHAR(150) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='opponent_user_id')
        ALTER TABLE matchmaking_posts ADD opponent_user_id INT NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='opponent_name')
        ALTER TABLE matchmaking_posts ADD opponent_name NVARCHAR(150) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='cost_split_ratio')
        ALTER TABLE matchmaking_posts ADD cost_split_ratio NVARCHAR(50) DEFAULT N'Chia đôi 50-50';
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='needed_positions')
        ALTER TABLE matchmaking_posts ADD needed_positions NVARCHAR(200) NULL;
      IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='field_size')
        ALTER TABLE matchmaking_posts ADD field_size NVARCHAR(50) DEFAULT N'Sân 7';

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

      -- Loyalty Transactions (Phase 4: Lịch sử tích điểm & nâng hạng, chống cộng trùng 100%)
      IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[loyalty_transactions]') AND type in (N'U'))
      BEGIN
        CREATE TABLE dbo.loyalty_transactions (
          id INT IDENTITY(1,1) PRIMARY KEY,
          user_id INT NOT NULL,
          points_delta INT NOT NULL,
          reason_type VARCHAR(40) NOT NULL,
          reference_id VARCHAR(120) NOT NULL,
          description NVARCHAR(300) NULL,
          balance_after INT NOT NULL,
          tier_after VARCHAR(20) NOT NULL,
          created_at DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
          FOREIGN KEY (user_id) REFERENCES dbo.users(id) ON DELETE CASCADE
        );
      END;
    `);

    // Tạo các Index cho bảng loyalty_transactions (batch riêng biệt cho MSSQL)
    await p.request().query(`
      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'UQ_loyalty_tx_reason_ref' AND object_id = OBJECT_ID('dbo.loyalty_transactions')
      )
      BEGIN
        CREATE UNIQUE NONCLUSTERED INDEX UQ_loyalty_tx_reason_ref
        ON dbo.loyalty_transactions(user_id, reason_type, reference_id);
      END;

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'IX_loyalty_tx_user_created' AND object_id = OBJECT_ID('dbo.loyalty_transactions')
      )
      BEGIN
        CREATE NONCLUSTERED INDEX IX_loyalty_tx_user_created
        ON dbo.loyalty_transactions(user_id, created_at DESC);
      END;
    `);

    // Backfill referral_code cho toàn bộ user hiện có trước khi tạo Filtered Unique Index
    await backfillUserReferralCodes(p);

    // Tạo Filtered Unique Index UQ_users_referral_code (batch riêng biệt sau khi cột referral_code đã tồn tại)
    await p.request().query(`
      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = 'UQ_users_referral_code' AND object_id = OBJECT_ID('dbo.users')
      )
      BEGIN
        CREATE UNIQUE NONCLUSTERED INDEX UQ_users_referral_code
        ON dbo.users(referral_code)
        WHERE referral_code IS NOT NULL;
      END;
    `);

    // Làm sạch dữ liệu mẫu trùng lặp cũ và khởi tạo 2 nhóm kèo chuẩn nghiệp vụ
    await p.request().query(`
      IF EXISTS (SELECT 1 FROM matchmaking_posts WHERE team_a_name IS NULL)
      BEGIN
        DELETE FROM matchmaking_participants WHERE post_id IN (
          SELECT id FROM matchmaking_posts WHERE team_a_name IS NULL
        );
        DELETE FROM matchmaking_posts WHERE team_a_name IS NULL;
      END;

      UPDATE matchmaking_posts
      SET opponent_user_id = CASE WHEN team_b_name IS NOT NULL THEN opponent_user_id ELSE NULL END,
          opponent_name = CASE WHEN team_b_name IS NOT NULL THEN opponent_name ELSE NULL END
      WHERE team_a_name IS NOT NULL;

      IF NOT EXISTS (SELECT 1 FROM matchmaking_posts WHERE match_type IN ('team_vs_team', 'solo_recruit') AND team_a_name IS NOT NULL)
      BEGIN
        DECLARE @defaultUserId INT = ISNULL((SELECT TOP 1 id FROM users ORDER BY id ASC), 1);
        DECLARE @secondUserId INT = ISNULL((SELECT TOP 1 id FROM users WHERE id <> @defaultUserId ORDER BY id ASC), @defaultUserId);
        DECLARE @branch1 INT = (SELECT TOP 1 id FROM branches ORDER BY id ASC);

        -- 1. Kèo Đội vs Đội (Cáp kèo đối thủ 1 sân 2 đội - Đang chờ Đội B nhận kèo)
        INSERT INTO matchmaking_posts (
          user_id, title, sport_type, branch_id, match_date, match_time, skill_level,
          required_players, current_players, status, contact_phone, description,
          total_court_price, split_price_per_player, target_elo,
          match_type, team_a_name, team_b_name, cost_split_ratio, field_size
        ) VALUES
        (
          @defaultUserId,
          N'Tìm đội giao hữu Sân 7 tối nay - Đá vui vẻ văn minh',
          N'Bóng đá', @branch1, CAST(GETDATE() AS DATE), '19:00:00', 'intermediate',
          2, 1, 'open', '0909123456',
          N'Đội mình đã cọc sẵn Sân 7 cỏ nhân tạo loại A. Cần tìm 1 đội đối thủ trình độ văn phòng đá giao lưu rèn sức khỏe, không xoạc bóng ác ý.',
          400000, 200000, 1250,
          'team_vs_team', N'FC Hoàng Hải Q1', NULL, N'Chia đôi 50-50 (Mỗi đội 200k)', N'Sân 7'
        ),
        (
          @defaultUserId,
          N'Cáp kèo Sân 5 kèo nước ngọt / Tiền sân 7-3 tối mai',
          N'Bóng đá', @branch1, DATEADD(DAY, 1, CAST(GETDATE() AS DATE)), '20:30:00', 'advanced',
          2, 1, 'open', '0918888999',
          N'Bên mình gồm anh em trẻ khỏe muốn tìm đối cứng cáp kèo Sân 5. Đội đại diện bấm Nhận Kèo là chốt đủ 2 đội ra sân!',
          300000, 150000, 1400,
          'team_vs_team', N'FC Sài Gòn United', NULL, N'Thua 70% - Thắng 30%', N'Sân 5'
        ),
        -- 2. Kèo Đội vs Đội đã có User B đại diện nhận kèo (Đủ 2 đội trên 1 sân -> ĐÃ CHỐT KÈO)
        (
          @defaultUserId,
          N'Giao hữu Sân 7 Quận 7 - Kèo chia đôi tiền sân',
          N'Bóng đá', @branch1, CAST(GETDATE() AS DATE), '18:00:00', 'intermediate',
          2, 2, 'matched', '0903555777',
          N'Trận giao hữu giữa 2 đội đại diện đã chốt kèo thành công! Hẹn đúng 17h45 có mặt tại sân khởi động.',
          440000, 220000, 1300,
          'team_vs_team', N'FC Phú Mỹ Hưng', N'FC Brothers Q7', N'Chia đôi 50-50 (Mỗi đội 220k)', N'Sân 7'
        ),
        -- 3. Kèo Chơi Đơn / Tuyển Người Đá Chung (Dành cho cá nhân đi lẻ 1 mình muốn ghép đá chung)
        (
          @defaultUserId,
          N'Mình đi lẻ 1 mình cần gom thêm 4 anh em lẻ lập hội đá Sân 5',
          N'Bóng đá', @branch1, CAST(GETDATE() AS DATE), '19:30:00', 'intermediate',
          5, 2, 'open', '0987654321',
          N'Mình đam mê đá bóng nhưng đi lẻ 1 mình chưa có đội. Đăng bài rủ anh em cá nhân cùng cảnh ngộ đi đá chung lập team giao lưu, tiền sân chia đều theo đầu người!',
          300000, 60000, 1150,
          'solo_recruit', N'Hội Anh Em Đá Lẻ Q1', NULL, N'Chia đều 60k/người', N'Sân 5'
        ),
        (
          @defaultUserId,
          N'Đội bị bận đột xuất thiếu 1 Thủ môn & 2 Hậu vệ đi đá chung tối nay',
          N'Bóng đá', @branch1, CAST(GETDATE() AS DATE), '20:00:00', 'intermediate',
          4, 1, 'open', '0933222111',
          N'Team mình đã có kèo sẵn nhưng 3 anh em báo bận đột xuất. Cần tuyển gấp 3 bạn chơi đơn vào đá chung đội mình luôn, anh em mới tới giao lưu nhiệt tình!',
          240000, 50000, 1200,
          'solo_recruit', N'FC Văn Phòng Thủ Đức', NULL, N'Phụ thu 50k/người', N'Sân 7'
        ),
        (
          @defaultUserId,
          N'Tuyển 2 bạn đánh đơn/đôi Cầu lông giao lưu buổi tối',
          N'Cầu lông', @branch1, DATEADD(DAY, 1, CAST(GETDATE() AS DATE)), '18:30:00', 'intermediate',
          4, 2, 'open', '0977111222',
          N'Sân cầu lông thảm Yonex chuẩn thi đấu, đã có sẵn 2 người cần tuyển thêm 2 bạn lẻ vào đánh xoay tua vui vẻ.',
          160000, 40000, 1200,
          'solo_recruit', N'CLB Cầu Lông Sky', NULL, N'Chia đều 40k/người', N'Sân Đôi'
        );

        UPDATE matchmaking_posts
        SET opponent_user_id = @secondUserId,
            opponent_name = N'minhquan_fc',
            needed_positions = CASE
              WHEN title LIKE N'%Thủ môn%' THEN N'1 Thủ môn, 2 Hậu vệ'
              WHEN match_type = 'solo_recruit' AND sport_type = N'Bóng đá' THEN N'Đá lẻ tự do (Mọi vị trí)'
              WHEN match_type = 'solo_recruit' THEN N'Đánh đơn / Đánh đôi xoay tua'
              ELSE NULL
            END
        WHERE team_a_name IS NOT NULL;
      END;
    `);

    console.log(`[IdentityCatalogDB] ✅ Đồng bộ cấu trúc bảng hoàn tất!`);
  } catch (err: any) {
    console.error(`[IdentityCatalogDB] Lỗi khởi tạo cơ sở dữ liệu:`, err.message);
  }
}

/**
 * Backfill idempotent mã giới thiệu REF_{CLEAN_ALNUM_UPPER_USERNAME}_{ID} cho mọi user chưa có referral_code
 */
export async function backfillUserReferralCodes(existingPool?: ConnectionPool): Promise<number> {
  const p = existingPool || (await getDbPool());
  const missing = await p.request().query(`
    SELECT id, username
    FROM dbo.users
    WHERE referral_code IS NULL OR LTRIM(RTRIM(referral_code)) = ''
    ORDER BY id ASC
  `);

  let updated = 0;
  for (const row of missing.recordset || []) {
    const code = buildReferralCode(row.username, Number(row.id));
    await p
      .request()
      .input('id', sql.Int, Number(row.id))
      .input('referralCode', sql.VarChar(40), code)
      .query(`
        UPDATE dbo.users
        SET referral_code = @referralCode
        WHERE id = @id AND (referral_code IS NULL OR LTRIM(RTRIM(referral_code)) = '')
      `);
    updated++;
  }

  if (updated > 0) {
    console.log(`[IdentityCatalogDB] ✅ Đã backfill referral_code cho ${updated} người dùng.`);
  }
  return updated;
}

export { sql };
export default getDbPool;
