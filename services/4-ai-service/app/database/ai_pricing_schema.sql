-- =====================================================================
-- SPORTY MICROSERVICES ARCHITECTURE - AI SERVICE (FastAPI + Ollama)
-- Database: sporty_ai_db
-- Engine: Microsoft SQL Server 2019 / 2022
-- =====================================================================

IF NOT EXISTS (SELECT * FROM sys.databases WHERE name = 'sporty_ai_db')
BEGIN
    CREATE DATABASE sporty_ai_db;
END
GO

USE sporty_ai_db;
GO

-- 1. Forecasts Table (Dự báo nhu cầu đặt sân theo chuỗi thời gian)
-- Lưu ý: branch_id và field_id là logical references sang Identity & Catalog service
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[forecasts]') AND type in (N'U'))
BEGIN
    CREATE TABLE forecasts (
        id INT IDENTITY(1,1) PRIMARY KEY,
        branch_id INT NULL,                         -- Logical reference sang Branches
        field_id INT NOT NULL,                      -- Logical reference sang Fields
        forecast_date DATE NOT NULL,
        forecast_hour INT NULL CHECK (forecast_hour BETWEEN 0 AND 23),
        predicted_demand_level NVARCHAR(50) DEFAULT 'medium' CHECK (predicted_demand_level IN ('very_low', 'low', 'medium', 'high', 'peak')),
        predicted_booking_count INT DEFAULT 0,
        confidence_score FLOAT DEFAULT 0.85,
        weather_condition NVARCHAR(100) NULL,      -- 'sunny', 'rainy', 'cloudy'
        model_version NVARCHAR(100) DEFAULT 'v1-prophet-xgboost',
        created_at DATETIME2 DEFAULT GETDATE()
    );
    CREATE INDEX IX_forecasts_field_date ON forecasts(field_id, forecast_date);
    CREATE INDEX IX_forecasts_branch ON forecasts(branch_id);
END
GO

-- 2. Pricing Logs Table (Lịch sử tính toán và đề xuất giá động từ thuật toán AI)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[pricing_logs]') AND type in (N'U'))
BEGIN
    CREATE TABLE pricing_logs (
        id INT IDENTITY(1,1) PRIMARY KEY,
        field_id INT NOT NULL,                      -- Logical reference sang Fields
        base_price DECIMAL(10, 2) NOT NULL,
        suggested_price DECIMAL(10, 2) NOT NULL,
        final_price DECIMAL(10, 2) NOT NULL,
        factor_demand FLOAT DEFAULT 1.0,           -- Hệ số nhu cầu (VD: 1.2 = tăng 20%)
        factor_weather FLOAT DEFAULT 1.0,          -- Hệ số thời tiết
        factor_peak_hour FLOAT DEFAULT 1.0,         -- Hệ số giờ cao điểm
        reason NVARCHAR(500) NULL,                 -- Diễn giải đề xuất từ LLM Ollama
        applied_at DATETIME2 DEFAULT GETDATE(),
        created_at DATETIME2 DEFAULT GETDATE()
    );
    CREATE INDEX IX_pricing_logs_field ON pricing_logs(field_id);
    CREATE INDEX IX_pricing_logs_applied ON pricing_logs(applied_at);
END
GO

-- 3. AI Agent Conversations Table (Lưu vết tương tác Trợ lý Đặt sân Thông minh Ollama)
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[ai_agent_conversations]') AND type in (N'U'))
BEGIN
    CREATE TABLE ai_agent_conversations (
        id INT IDENTITY(1,1) PRIMARY KEY,
        session_id NVARCHAR(100) NOT NULL,
        user_id INT NULL,                           -- Logical reference sang Users
        role NVARCHAR(20) NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
        content NVARCHAR(MAX) NOT NULL,
        intent NVARCHAR(100) NULL,                 -- 'search_fields', 'book_slot', 'check_price'
        extracted_entities NVARCHAR(MAX) NULL,      -- JSON entities (date, time, sport_type...)
        created_at DATETIME2 DEFAULT GETDATE()
    );
    CREATE INDEX IX_ai_agent_session ON ai_agent_conversations(session_id);
END
GO

-- =====================================================================
-- SEED INITIAL DATA (AI Service)
-- =====================================================================

IF NOT EXISTS (SELECT 1 FROM forecasts)
BEGIN
    INSERT INTO forecasts (branch_id, field_id, forecast_date, forecast_hour, predicted_demand_level, predicted_booking_count, confidence_score, weather_condition)
    VALUES 
    (1, 1, CAST(GETDATE() AS DATE), 18, 'peak', 4, 0.92, 'sunny'),
    (1, 2, CAST(GETDATE() AS DATE), 19, 'high', 3, 0.88, 'sunny'),
    (3, 3, CAST(GETDATE() AS DATE), 17, 'medium', 2, 0.85, 'cloudy');
END
GO

IF NOT EXISTS (SELECT 1 FROM pricing_logs)
BEGIN
    INSERT INTO pricing_logs (field_id, base_price, suggested_price, final_price, factor_demand, factor_peak_hour, reason)
    VALUES 
    (1, 200000, 230000, 230000, 1.15, 1.1, N'Giờ cao điểm chiều tối và nhu cầu đặt sân bóng đá tăng cao');
END
GO
