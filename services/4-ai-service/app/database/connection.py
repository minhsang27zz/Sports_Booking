import os
import sys
import pymssql
from dotenv import load_dotenv

if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except:
        pass

# Tự động nạp cấu hình từ .env
load_dotenv()

SERVER = os.getenv("DB_SERVER", "localhost").split("\\")[0]
USER = os.getenv("DB_USER", "sa")
PASSWORD = os.getenv("DB_PASSWORD", "123456")
DATABASE = os.getenv("AI_DB_NAME", "sporty_ai_db")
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
            charset="utf8",
            as_dict=True
        )
        return conn
    except Exception as e:
        # Ghi log cảnh báo khi kết nối gặp sự cố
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
                cursor.execute(f"SELECT database_id FROM sys.databases WHERE name = '{DATABASE}'")
                row = cursor.fetchone()
                if not row:
                    print(f"[AI Service DB] Đang tạo cơ sở dữ liệu {DATABASE}...")
                    # Autocommit để chạy lệnh CREATE DATABASE
                    master_conn.autocommit(True)
                    cursor.execute(f"CREATE DATABASE [{DATABASE}]")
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
                    created_at DATETIME2 DEFAULT GETDATE()
                );
                CREATE INDEX IX_pricing_logs_field ON pricing_logs(field_id);
            END;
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
                (1, 200000, 230000, 230000, 1.15, 1.1, N'Giờ cao điểm chiều tối và nhu cầu đặt sân bóng đá tăng cao');
                """)

            ai_conn.commit()
            print(f"[AI Service DB] ✅ Đồng bộ cấu trúc bảng cho {DATABASE} hoàn tất!")
            return True
    except Exception as e:
        print(f"[AI Service DB] Lỗi khởi tạo cấu trúc bảng: {e}")
        return False
    finally:
        ai_conn.close()
