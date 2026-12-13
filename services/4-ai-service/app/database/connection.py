import os
import sys
from pathlib import Path
import pymssql
from dotenv import load_dotenv

if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except:
        pass

# Tự động nạp cấu hình từ .env của 4-ai-service (ưu tiên) và .env thư mục gốc
_SERVICE_ENV = Path(__file__).resolve().parents[2] / ".env"
_ROOT_ENV = Path(__file__).resolve().parents[4] / ".env"
if _SERVICE_ENV.exists():
    load_dotenv(dotenv_path=_SERVICE_ENV, override=False)
if _ROOT_ENV.exists():
    load_dotenv(dotenv_path=_ROOT_ENV, override=False)
load_dotenv(override=False)

_RAW_SERVER = os.getenv("DB_SERVER", "localhost").strip()
SERVER = _RAW_SERVER.split("\\")[0].split(",")[0].strip() or "localhost"
USER = os.getenv("DB_USER", "sa").strip()
PASSWORD = os.getenv("DB_PASSWORD", "123456")
DATABASE = os.getenv("AI_DB_NAME", "sporty_ai_db").strip()
PORT = int(os.getenv("DB_PORT", "1433"))

def get_connection(db_name: str = None):
    target_db = db_name or DATABASE
    try:
        conn = pymssql.connect(
            server=SERVER,
            user=USER,
            password=PASSWORD,
            database=target_db,
            port=PORT,
            login_timeout=15,
            timeout=60,
            charset="utf8",
            as_dict=True
        )
        return conn
    except Exception as e:
        print(f"[AI Service DB] Connection warning ({SERVER}:{PORT}/{target_db}): {e}")
        return None

def execute_query(query: str, params: tuple = ()):
    conn = get_connection()
    if not conn:
        return []
    try:
        with conn.cursor(as_dict=True) as cursor:
            cursor.execute(query, params)
            return cursor.fetchall()
    except Exception as e:
        print(f"[AI Service DB Query Error]: {e}")
        return []
    finally:
        try:
            conn.close()
        except:
            pass

def execute_non_query(query: str, params: tuple = ()):
    conn = get_connection()
    if not conn:
        return False
    try:
        with conn.cursor() as cursor:
            cursor.execute(query, params)
            conn.commit()
            return True
    except Exception as e:
        print(f"[AI Service DB Non-Query Error]: {e}")
        return False
    finally:
        try:
            conn.close()
        except:
            pass

def init_database():
    """
    Tự động kiểm tra và khởi tạo database sporty_ai_db và các bảng độc lập
    """
    print(f"[AI Service DB] Đang kiểm tra kết nối MSSQL Server tại {SERVER}:{PORT}...")

    # 1. Kết nối master để tạo database nếu chưa có
    master_conn = get_connection("master")
    if master_conn:
        try:
            with master_conn.cursor() as cursor:
                cursor.execute("SELECT database_id FROM sys.databases WHERE name = %s", (DATABASE,))
                row = cursor.fetchone()
                if not row:
                    print(f"[AI Service DB] Đang tạo cơ sở dữ liệu {DATABASE}...")
                    # Autocommit để chạy lệnh CREATE DATABASE
                    master_conn.autocommit(True)
                    safe_db_ident = DATABASE.replace("]", "]]")
                    cursor.execute(f"CREATE DATABASE [{safe_db_ident}]")
                    print(f"[AI Service DB] ✅ Đã tạo thành công database {DATABASE}!")
        except Exception as e:
            print(f"[AI Service DB] Master check warning: {e}")
        finally:
            master_conn.close()

    # 2. Kết nối vào sporty_ai_db để đồng bộ cấu trúc bảng
    ai_conn = get_connection(DATABASE)
    if not ai_conn:
        print(f"[AI Service DB] ⚠️ Chưa thể kết nối tới {DATABASE}. Service sẽ chạy với bộ nhớ tạm (In-memory fallback).")
        return False

    try:
        with ai_conn.cursor() as cursor:
            print(f"[AI Service DB] Đang đồng bộ hóa cấu trúc bảng cho {DATABASE}...")

            # Bảng forecasts
            cursor.execute("""
            IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[forecasts]') AND type in (N'U'))
            BEGIN
                CREATE TABLE forecasts (
                    id INT IDENTITY(1,1) PRIMARY KEY,
                    branch_id INT NULL,
                    field_id INT NOT NULL,
                    forecast_date DATE NOT NULL,
                    forecast_hour INT NULL CHECK (forecast_hour BETWEEN 0 AND 23),
                    predicted_demand_level NVARCHAR(50) DEFAULT 'medium' CHECK (predicted_demand_level IN ('very_low', 'low', 'medium', 'high', 'peak')),
                    predicted_booking_count INT DEFAULT 0,
                    confidence_score FLOAT DEFAULT 0.85,
                    weather_condition NVARCHAR(100) NULL,
                    model_version NVARCHAR(100) DEFAULT 'v1-prophet-xgboost',
                    created_at DATETIME2 DEFAULT GETDATE()
                );
                CREATE INDEX IX_forecasts_field_date ON forecasts(field_id, forecast_date);
            END;
            """)

            # Bảng pricing_logs
            cursor.execute("""
            IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[pricing_logs]') AND type in (N'U'))
            BEGIN
                CREATE TABLE pricing_logs (
                    id INT IDENTITY(1,1) PRIMARY KEY,
                    field_id INT NOT NULL,
                    base_price DECIMAL(10, 2) NOT NULL,
                    suggested_price DECIMAL(10, 2) NOT NULL,
                    final_price DECIMAL(10, 2) NOT NULL,
                    factor_demand FLOAT DEFAULT 1.0,
                    factor_weather FLOAT DEFAULT 1.0,
                    factor_peak_hour FLOAT DEFAULT 1.0,
                    reason NVARCHAR(500) NULL,
                    applied_at DATETIME2 DEFAULT GETDATE(),
                    created_at DATETIME2 DEFAULT GETDATE(),
                    sync_status NVARCHAR(30) NULL DEFAULT 'PENDING',
                    synced_slots_count INT NULL DEFAULT 0,
                    synced_at DATETIME2 NULL,
                    proposal_code NVARCHAR(64) NULL,
                    version_tag NVARCHAR(20) NULL,
                    status NVARCHAR(30) NULL DEFAULT 'APPROVED',
                    sync_error NVARCHAR(500) NULL
                );
                CREATE INDEX IX_pricing_logs_field ON pricing_logs(field_id);
            END;
            """)

            # Migration idempotent bổ sung các cột đồng bộ Live & Revoke cho pricing_logs
            cursor.execute("""
            IF COL_LENGTH('dbo.pricing_logs', 'sync_status') IS NULL
                ALTER TABLE dbo.pricing_logs ADD sync_status NVARCHAR(30) NULL DEFAULT 'PENDING';
            IF COL_LENGTH('dbo.pricing_logs', 'synced_slots_count') IS NULL
                ALTER TABLE dbo.pricing_logs ADD synced_slots_count INT NULL DEFAULT 0;
            IF COL_LENGTH('dbo.pricing_logs', 'synced_at') IS NULL
                ALTER TABLE dbo.pricing_logs ADD synced_at DATETIME2 NULL;
            IF COL_LENGTH('dbo.pricing_logs', 'proposal_code') IS NULL
                ALTER TABLE dbo.pricing_logs ADD proposal_code NVARCHAR(64) NULL;
            IF COL_LENGTH('dbo.pricing_logs', 'version_tag') IS NULL
                ALTER TABLE dbo.pricing_logs ADD version_tag NVARCHAR(20) NULL;
            IF COL_LENGTH('dbo.pricing_logs', 'status') IS NULL
                ALTER TABLE dbo.pricing_logs ADD status NVARCHAR(30) NULL DEFAULT 'APPROVED';
            IF COL_LENGTH('dbo.pricing_logs', 'sync_error') IS NULL
                ALTER TABLE dbo.pricing_logs ADD sync_error NVARCHAR(500) NULL;
            """)

            # Nếu tồn tại bảng dbo.PricingLogs (tên alias không dấu gạch dưới), cũng migration idempotent
            cursor.execute("""
            IF OBJECT_ID('dbo.PricingLogs', 'U') IS NOT NULL
            BEGIN
                IF COL_LENGTH('dbo.PricingLogs', 'sync_status') IS NULL
                    ALTER TABLE dbo.PricingLogs ADD sync_status NVARCHAR(30) NULL DEFAULT 'PENDING';
                IF COL_LENGTH('dbo.PricingLogs', 'synced_slots_count') IS NULL
                    ALTER TABLE dbo.PricingLogs ADD synced_slots_count INT NULL DEFAULT 0;
                IF COL_LENGTH('dbo.PricingLogs', 'synced_at') IS NULL
                    ALTER TABLE dbo.PricingLogs ADD synced_at DATETIME2 NULL;
                IF COL_LENGTH('dbo.PricingLogs', 'proposal_code') IS NULL
                    ALTER TABLE dbo.PricingLogs ADD proposal_code NVARCHAR(64) NULL;
                IF COL_LENGTH('dbo.PricingLogs', 'version_tag') IS NULL
                    ALTER TABLE dbo.PricingLogs ADD version_tag NVARCHAR(20) NULL;
                IF COL_LENGTH('dbo.PricingLogs', 'status') IS NULL
                    ALTER TABLE dbo.PricingLogs ADD status NVARCHAR(30) NULL DEFAULT 'APPROVED';
                IF COL_LENGTH('dbo.PricingLogs', 'sync_error') IS NULL
                    ALTER TABLE dbo.PricingLogs ADD sync_error NVARCHAR(500) NULL;
            END;
            """)

            # Bảng PricingPolicyConfigs (Lưu cấu hình chính sách định giá, khóa cứng Guardrails [60%, 110%])
            cursor.execute("""
            IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[PricingPolicyConfigs]') AND type in (N'U'))
            BEGIN
                CREATE TABLE PricingPolicyConfigs (
                    id INT IDENTITY(1,1) PRIMARY KEY,
                    config_key NVARCHAR(50) NOT NULL UNIQUE DEFAULT 'GLOBAL_CONFIG',
                    min_guardrail_pct FLOAT DEFAULT 0.60,
                    max_guardrail_pct FLOAT DEFAULT 1.10,
                    rules_config_json NVARCHAR(MAX) NULL,
                    slot_overrides_json NVARCHAR(MAX) NULL,
                    updated_by NVARCHAR(100) NULL,
                    updated_at DATETIME2 DEFAULT GETDATE()
                );
            END;
            IF NOT EXISTS (SELECT 1 FROM PricingPolicyConfigs WHERE config_key = 'GLOBAL_CONFIG')
            BEGIN
                INSERT INTO PricingPolicyConfigs (config_key, min_guardrail_pct, max_guardrail_pct, rules_config_json, updated_by)
                VALUES ('GLOBAL_CONFIG', 0.60, 1.10, N'{"peak_hour_pct": 10.0, "morning_discount_pct": 25.0, "rain_discount_pct": 30.0}', 'SYSTEM');
            END;
            UPDATE PricingPolicyConfigs
            SET min_guardrail_pct = CASE WHEN min_guardrail_pct IS NULL OR min_guardrail_pct < 0.60 OR min_guardrail_pct > 1.00 THEN 0.60 ELSE min_guardrail_pct END,
                max_guardrail_pct = CASE WHEN max_guardrail_pct IS NULL OR max_guardrail_pct > 1.10 OR max_guardrail_pct < 1.00 THEN 1.10 ELSE max_guardrail_pct END
            WHERE min_guardrail_pct IS NULL OR min_guardrail_pct < 0.60 OR min_guardrail_pct > 1.00
               OR max_guardrail_pct IS NULL OR max_guardrail_pct > 1.10 OR max_guardrail_pct < 1.00;
            """)

            # Bảng ai_agent_conversations
            cursor.execute("""
            IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[ai_agent_conversations]') AND type in (N'U'))
            BEGIN
                CREATE TABLE ai_agent_conversations (
                    id INT IDENTITY(1,1) PRIMARY KEY,
                    session_id NVARCHAR(100) NOT NULL,
                    user_id INT NULL,
                    role NVARCHAR(20) NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
                    content NVARCHAR(MAX) NOT NULL,
                    intent NVARCHAR(100) NULL,
                    extracted_entities NVARCHAR(MAX) NULL,
                    created_at DATETIME2 DEFAULT GETDATE()
                );
                CREATE INDEX IX_ai_agent_session ON ai_agent_conversations(session_id);
            END;
            """)

            # Bảng dbo.MarketingCampaigns (Phase 1 AI Marketing Co-Pilot)
            cursor.execute("""
            IF OBJECT_ID(N'dbo.MarketingCampaigns', N'U') IS NULL
            BEGIN
                CREATE TABLE dbo.MarketingCampaigns (
                    id INT IDENTITY(1,1) PRIMARY KEY,
                    campaign_code VARCHAR(64) NOT NULL UNIQUE,
                    source_mode VARCHAR(30) NOT NULL DEFAULT 'ADMIN_IDEA_COPILOT',
                    admin_idea_prompt NVARCHAR(MAX) NULL,
                    latest_revision_note NVARCHAR(1000) NULL,
                    version_no INT NOT NULL DEFAULT 1,
                    branch_id INT NULL,
                    branch_name NVARCHAR(150) NULL,
                    sport_types NVARCHAR(255) NULL,
                    applicable_time_window VARCHAR(50) NULL,
                    start_at DATETIME2 NULL,
                    end_at DATETIME2 NULL,
                    voucher_code VARCHAR(64) NULL,
                    discount_percent DECIMAL(5,2) NOT NULL DEFAULT 0,
                    bonus_perks_json NVARCHAR(1000) NULL,
                    price_floor_pct DECIMAL(5,2) NOT NULL DEFAULT 60.0,
                    allow_floor_override BIT NOT NULL DEFAULT 0,
                    target_placements_json NVARCHAR(500) NULL,
                    campaign_title NVARCHAR(255) NULL,
                    social_post_content NVARCHAR(MAX) NULL,
                    homepage_banner_headline NVARCHAR(255) NULL,
                    homepage_banner_subtext NVARCHAR(500) NULL,
                    hashtags_json NVARCHAR(500) NULL,
                    poster_image_path NVARCHAR(500) NULL,
                    poster_theme VARCHAR(50) NULL DEFAULT 'emerald_stadium',
                    rag_sources_json NVARCHAR(1000) NULL,
                    ragas_faithfulness DECIMAL(5,4) NULL DEFAULT 0.90,
                    guardrail_status VARCHAR(30) NULL DEFAULT 'PASS',
                    trace_id VARCHAR(64) NULL,
                    status VARCHAR(30) NOT NULL DEFAULT 'DRAFT',
                    sync_status VARCHAR(50) NULL DEFAULT 'PENDING',
                    created_by NVARCHAR(100) NULL,
                    created_at DATETIME2 DEFAULT GETDATE(),
                    updated_at DATETIME2 DEFAULT GETDATE()
                );
            END;
            """)

            # Migration idempotent cho các cột & chỉ mục của dbo.MarketingCampaigns
            cursor.execute("""
            IF COL_LENGTH('dbo.MarketingCampaigns', 'campaign_code') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD campaign_code VARCHAR(64) NOT NULL DEFAULT '';
            IF COL_LENGTH('dbo.MarketingCampaigns', 'source_mode') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD source_mode VARCHAR(30) NOT NULL DEFAULT 'ADMIN_IDEA_COPILOT';
            IF COL_LENGTH('dbo.MarketingCampaigns', 'admin_idea_prompt') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD admin_idea_prompt NVARCHAR(MAX) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'latest_revision_note') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD latest_revision_note NVARCHAR(1000) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'version_no') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD version_no INT NOT NULL DEFAULT 1;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'branch_id') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD branch_id INT NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'branch_name') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD branch_name NVARCHAR(150) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'sport_types') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD sport_types NVARCHAR(255) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'applicable_time_window') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD applicable_time_window VARCHAR(50) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'start_at') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD start_at DATETIME2 NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'end_at') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD end_at DATETIME2 NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'voucher_code') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD voucher_code VARCHAR(64) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'discount_percent') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD discount_percent DECIMAL(5,2) NOT NULL DEFAULT 0;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'bonus_perks_json') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD bonus_perks_json NVARCHAR(1000) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'price_floor_pct') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD price_floor_pct DECIMAL(5,2) NOT NULL DEFAULT 60.0;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'allow_floor_override') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD allow_floor_override BIT NOT NULL DEFAULT 0;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'target_placements_json') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD target_placements_json NVARCHAR(500) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'campaign_title') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD campaign_title NVARCHAR(255) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'social_post_content') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD social_post_content NVARCHAR(MAX) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'homepage_banner_headline') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD homepage_banner_headline NVARCHAR(255) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'homepage_banner_subtext') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD homepage_banner_subtext NVARCHAR(500) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'hashtags_json') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD hashtags_json NVARCHAR(500) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'poster_image_path') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD poster_image_path NVARCHAR(500) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'poster_theme') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD poster_theme VARCHAR(50) NULL DEFAULT 'emerald_stadium';
            IF COL_LENGTH('dbo.MarketingCampaigns', 'rag_sources_json') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD rag_sources_json NVARCHAR(1000) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'ragas_faithfulness') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD ragas_faithfulness DECIMAL(5,4) NULL DEFAULT 0.90;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'guardrail_status') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD guardrail_status VARCHAR(30) NULL DEFAULT 'PASS';
            IF COL_LENGTH('dbo.MarketingCampaigns', 'trace_id') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD trace_id VARCHAR(64) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'status') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD status VARCHAR(30) NOT NULL DEFAULT 'DRAFT';
            IF COL_LENGTH('dbo.MarketingCampaigns', 'sync_status') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD sync_status VARCHAR(50) NULL DEFAULT 'PENDING';
            IF COL_LENGTH('dbo.MarketingCampaigns', 'created_by') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD created_by NVARCHAR(100) NULL;
            IF COL_LENGTH('dbo.MarketingCampaigns', 'created_at') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD created_at DATETIME2 DEFAULT GETDATE();
            IF COL_LENGTH('dbo.MarketingCampaigns', 'updated_at') IS NULL
                ALTER TABLE dbo.MarketingCampaigns ADD updated_at DATETIME2 DEFAULT GETDATE();
            """)

            cursor.execute("""
            IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_MarketingCampaigns_campaign_code' AND object_id = OBJECT_ID(N'dbo.MarketingCampaigns'))
                CREATE INDEX IX_MarketingCampaigns_campaign_code ON dbo.MarketingCampaigns(campaign_code);
            IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_MarketingCampaigns_status_created' AND object_id = OBJECT_ID(N'dbo.MarketingCampaigns'))
                CREATE INDEX IX_MarketingCampaigns_status_created ON dbo.MarketingCampaigns(status, created_at DESC);
            IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_MarketingCampaigns_branch_id' AND object_id = OBJECT_ID(N'dbo.MarketingCampaigns'))
                CREATE INDEX IX_MarketingCampaigns_branch_id ON dbo.MarketingCampaigns(branch_id);
            """)

            # Bảng dbo.MarketingCampaignRevisions (Lịch sử phiên bản chỉnh sửa chiến dịch)
            cursor.execute("""
            IF OBJECT_ID(N'dbo.MarketingCampaignRevisions', N'U') IS NULL
            BEGIN
                CREATE TABLE dbo.MarketingCampaignRevisions (
                    id INT IDENTITY(1,1) PRIMARY KEY,
                    campaign_id INT NULL,
                    campaign_code VARCHAR(64) NOT NULL,
                    version_no INT NOT NULL,
                    regenerate_scope VARCHAR(30) NOT NULL DEFAULT 'FULL',
                    revision_note NVARCHAR(1000) NULL,
                    draft_snapshot_json NVARCHAR(MAX) NULL,
                    poster_image_path NVARCHAR(500) NULL,
                    poster_theme VARCHAR(50) NULL,
                    ragas_faithfulness DECIMAL(5,4) NULL,
                    trace_id VARCHAR(64) NULL,
                    created_by NVARCHAR(100) NULL,
                    created_at DATETIME2 DEFAULT GETDATE()
                );
            END;
            """)

            # Migration idempotent cho các cột & chỉ mục của dbo.MarketingCampaignRevisions
            cursor.execute("""
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'campaign_id') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD campaign_id INT NULL;
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'campaign_code') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD campaign_code VARCHAR(64) NOT NULL DEFAULT '';
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'version_no') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD version_no INT NOT NULL DEFAULT 1;
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'regenerate_scope') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD regenerate_scope VARCHAR(30) NOT NULL DEFAULT 'FULL';
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'revision_note') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD revision_note NVARCHAR(1000) NULL;
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'draft_snapshot_json') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD draft_snapshot_json NVARCHAR(MAX) NULL;
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'poster_image_path') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD poster_image_path NVARCHAR(500) NULL;
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'poster_theme') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD poster_theme VARCHAR(50) NULL;
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'ragas_faithfulness') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD ragas_faithfulness DECIMAL(5,4) NULL;
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'trace_id') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD trace_id VARCHAR(64) NULL;
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'created_by') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD created_by NVARCHAR(100) NULL;
            IF COL_LENGTH('dbo.MarketingCampaignRevisions', 'created_at') IS NULL
                ALTER TABLE dbo.MarketingCampaignRevisions ADD created_at DATETIME2 DEFAULT GETDATE();
            """)

            cursor.execute("""
            IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_MarketingCampaignRevisions_code_version' AND object_id = OBJECT_ID(N'dbo.MarketingCampaignRevisions'))
                CREATE INDEX IX_MarketingCampaignRevisions_code_version ON dbo.MarketingCampaignRevisions(campaign_code, version_no DESC);
            """)

            # Seed dữ liệu mẫu nếu chưa có
            cursor.execute("SELECT COUNT(1) AS cnt FROM forecasts")
            cnt = cursor.fetchone()
            count_val = cnt.get('cnt', 0) if isinstance(cnt, dict) else cnt[0]
            if count_val == 0:
                print(f"[AI Service DB] Đang seed dữ liệu ban đầu cho forecasts và pricing_logs...")
                cursor.execute("""
                INSERT INTO forecasts (branch_id, field_id, forecast_date, forecast_hour, predicted_demand_level, predicted_booking_count, confidence_score, weather_condition)
                VALUES 
                (1, 1, CAST(GETDATE() AS DATE), 18, 'peak', 4, 0.92, 'sunny'),
                (1, 2, CAST(GETDATE() AS DATE), 19, 'high', 3, 0.88, 'sunny'),
                (3, 3, CAST(GETDATE() AS DATE), 17, 'medium', 2, 0.85, 'cloudy');

                INSERT INTO pricing_logs (field_id, base_price, suggested_price, final_price, factor_demand, factor_peak_hour, reason)
                VALUES 
                (1, 200000, 220000, 220000, 1.05, 1.1, N'Giờ cao điểm chiều tối và nhu cầu đặt sân bóng đá tăng cao (kẹp trần 110%)');
                """)

            ai_conn.commit()
            print(f"[AI Service DB] ✅ Đồng bộ cấu trúc bảng cho {DATABASE} hoàn tất!")
            return True
    except Exception as e:
        print(f"[AI Service DB] Lỗi khởi tạo cấu trúc bảng: {e}")
        return False
    finally:
        ai_conn.close()
