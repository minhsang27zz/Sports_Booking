# TÀI LIỆU THIẾT KẾ KIẾN TRÚC MICROSERVICES - HỆ THỐNG SPORTY (SPORTY_Booking)
> **Giai đoạn 1**: Tái cấu trúc từ hệ thống nguyên khối (Monolith) sang kiến trúc Microservices và Trí tuệ Nhân tạo triển khai cục bộ (Local AI).

---

## 1. Tổng quan hệ sinh thái SPORTY

Hệ thống **SPORTY** (**SPORTY_Booking**) là nền tảng quản trị và đặt sân thể thao thông minh thế hệ mới, hỗ trợ đa cơ sở/chi nhánh và đa bộ môn (bóng đá, cầu lông, tennis, bóng rổ). Hệ thống giải quyết các bài toán cốt lõi:
- **Tối ưu trải nghiệm đặt sân trực tuyến**: Giữ chỗ tức thì qua Socket.io, hạn chế triệt để tình trạng race-condition (đặt trùng khung giờ).
- **Thanh toán tự động 24/7**: Tích hợp mã VietQR động theo chuẩn Napas247 và Webhook SePay ngân hàng tự động.
- **Trợ lý Trí tuệ Nhân tạo cục bộ (Local AI)**: Sử dụng Ollama LLM kết hợp thuật toán dự báo chuỗi thời gian (Time-series) và định giá động (Dynamic Pricing) nhằm kích cầu và tối đa hóa doanh thu.
- **Bảo toàn giao diện người dùng**: Tách rời hoàn toàn giao diện Web (`frontend/`) và Backend qua Central API Gateway.

---

## 2. Sơ đồ kiến trúc tổng thể (High-Level Architecture)

```mermaid
flowchart TB
    subgraph ClientLayer ["LỚP KHÁCH HÀNG (CLIENT LAYER)"]
        Frontend["Web Frontend (ReactJS + Vite + TailwindCSS)\nPort 5173 / Port 80"]
    end

    subgraph GatewayLayer ["CỔNG GIAO TIẾP TẬP TRUNG (API GATEWAY)"]
        Gateway["SPORTY API Gateway (NestJS)\nPort 5000\n- Reverse Proxy Dispatcher\n- JWT Authentication & RBAC Guard\n- Rate Limiting Middleware\n- Aggregated Swagger OpenAPI"]
    end

    subgraph MicroservicesLayer ["LỚP CÁC DỊCH VỤ MICROSERVICES"]
        S1["1. Identity & Catalog Service\n(NestJS + MSSQL)\nPort 5001\nAuth, Users, Branches, Fields, Reviews, Matchmaking"]
        S2["2. Booking Service\n(NestJS + MSSQL + Socket.io + RabbitMQ)\nPort 5002\nBookings, Booking-Holds, Check-Ins, Pricing-Lock, Reports"]
        S3["3. Payment Service\n(NestJS + MSSQL + RabbitMQ)\nPort 5003\nVietQR Generator, SePay Webhook, Reconciliation"]
        S4["4. AI Service\n(Python FastAPI + Ollama + MSSQL)\nPort 5004\nBooking Agent, Demand Forecasting, Dynamic Pricing"]
    end

    subgraph MessagingLayer ["LỚP GIAO TIẾP SỰ KIỆN (EVENT BROKER)"]
        RabbitMQ["RabbitMQ Message Broker\nPort 5672 (AMQP) | Port 15672 (UI)\nTopic Exchange: sporty_events\n- booking.created\n- payment.succeeded"]
    end

    subgraph DataLayer ["LỚP CƠ SỞ DỮ LIỆU (DATABASE-PER-SERVICE)"]
        DB1[("sporty_identity_catalog_db\n(Users, Roles, Branches, Fields, Reviews)")]
        DB2[("sporty_booking_db\n(Bookings, BookingHolds, CheckIns, Promotions)")]
        DB3[("sporty_payment_db\n(Payments, Transactions, Reconciliations)")]
        DB4[("sporty_ai_db\n(Forecasts, PricingLogs, Conversations)")]
    end

    subgraph AIEngineLayer ["LỚP TRÍ TUỆ NHÂN TẠO CỤC BỘ"]
        Ollama["Ollama Local AI Engine\nPort 11434 (LLM Llama3/Mistral/Qwen)"]
    end

    %% Luồng giao tiếp
    Frontend -->|REST HTTP / WebSocket| Gateway
    Gateway -->|Forward /api/auth, /api/branches, /api/fields| S1
    Gateway -->|Forward /api/booking, /api/admin/reports| S2
    Gateway -->|Forward /api/payment| S3
    Gateway -->|Forward /api/ai| S4

    S2 <-->|Publish / Subscribe Events| RabbitMQ
    S3 <-->|Publish payment.succeeded| RabbitMQ

    S1 --> DB1
    S2 --> DB2
    S3 --> DB3
    S4 --> DB4

    S4 <-->|Local Inference| Ollama
```

---

## 3. Chi tiết 04 Microservices & Lược đồ Cơ sở Dữ liệu Độc lập

Hệ thống tuân thủ nghiêm ngặt nguyên lý **Database-per-Service**:
- Mỗi Microservice hoàn toàn làm chủ cơ sở dữ liệu riêng.
- **Tuyệt đối không có Khóa ngoại (Foreign Key) chéo cơ sở dữ liệu**.
- Mối liên kết giữa các miền nghiệp vụ được thực hiện thông qua **Logical References** (ví dụ: `user_id`, `field_id`, `booking_id` dưới dạng INT/BIGINT bình thường).

### 3.1. Dịch vụ 1: Identity & Catalog Service (`services/1-identity-catalog-service/`)
- **Công nghệ**: Node.js, NestJS, TypeScript, Microsoft SQL Server (`mssql`), bcryptjs, jsonwebtoken.
- **Cổng dịch vụ**: `5001`.
- **Tài liệu Swagger**: `http://localhost:5001/api/docs`.
- **Cơ sở dữ liệu**: `sporty_identity_catalog_db`.
- **Lược đồ CSDL**:
  - `roles`: Bảng chuẩn hóa danh mục vai trò người dùng (1: Admin, 2: Staff, 3: User).
  - `branches`: Quản lý các chi nhánh cơ sở thể thao (tên, địa chỉ, số điện thoại, tọa độ GPS lat/lng, bản đồ map_embed).
  - `users`: Quản lý người dùng, nhân viên chi nhánh và quản trị viên (username, password băm bcrypt, email, phone, branch_id, is_locked).
  - `fields`: Danh mục các sân thể thao (branch_id, tên sân, loại sân Bóng Đá/Cầu Lông/Tennis, đơn giá mỗi giờ, ảnh đại diện, trạng thái hoạt động).
  - `reviews`: Đánh giá từ 1 đến 5 sao và bình luận của khách hàng về chất lượng sân.
  - `matchmaking_posts`: Nền tảng ghép đội, tìm bạn chơi thể thao theo trình độ và địa bàn.

### 3.2. Dịch vụ 2: Booking Service (`services/2-booking-service/`)
- **Công nghệ**: Node.js, NestJS, Socket.io, RabbitMQ (`amqplib`), Microsoft SQL Server (`mssql`).
- **Cổng dịch vụ**: `5002`.
- **Tài liệu Swagger**: `http://localhost:5002/api/docs`.
- **Cơ sở dữ liệu**: `sporty_booking_db`.
- **Lược đồ CSDL**:
  - `promotions`: Quản lý mã giảm giá (voucher), tỉ lệ chiết khấu (%) và thời hạn sử dụng.
  - `bookings`: Đơn đặt sân chính thức (mã `booking_code`, `user_id`, `field_id`, ngày giờ đặt, tổng tiền, trạng thái đặt sân, trạng thái thanh toán).
  - `booking_holds`: Cơ chế khóa giữ chỗ tạm thời (Holding Lock) trong 10 phút, ngăn chặn race-condition khi nhiều khách cùng chọn một slot.
  - `check_ins`: Quản lý quét mã QR điểm danh khách vào sân thực tế của nhân viên CSKH.
  - `pricing_locks`: Bản ghi khóa giá động do AI đề xuất trong 15 phút đặt sân.
- **Mô-đun Báo cáo (Reports)**: Tổng hợp các báo cáo doanh thu theo ngày, doanh thu chi nhánh, lượt đặt sân và tỷ lệ lấp đầy.

### 3.3. Dịch vụ 3: Payment Service (`services/3-payment-service/`)
- **Công nghệ**: Node.js, NestJS, RabbitMQ, Axios, Microsoft SQL Server (`mssql`).
- **Cổng dịch vụ**: `5003`.
- **Tài liệu Swagger**: `http://localhost:5003/api/docs`.
- **Cơ sở dữ liệu**: `sporty_payment_db`.
- **Lược đồ CSDL**:
  - `payments`: Lưu trữ giao dịch thanh toán (booking_id, booking_code, số tiền, hình thức QR_BANKING/SePay, trạng thái).
  - `payment_transactions`: Lưu trữ vết (audit log) chi tiết toàn bộ webhook nhận về từ SePay/Ngân hàng.
  - `reconciliations`: Lập bảng đối soát tài chính tự động (so sánh số dư ngân hàng và doanh thu hệ thống).
- **Mô-đun VietQR & SePay**: Tự động sinh mã VietQR Napas247 kèm cú pháp nội dung chuyển khoản chuẩn hóa để webhook khớp lệnh tức thì.

### 3.4. Dịch vụ 4: AI Service (`services/4-ai-service/`)
- **Công nghệ**: Python 3.10, FastAPI, Uvicorn, Ollama Client, Microsoft SQL Server (`pymssql`).
- **Cổng dịch vụ**: `5004`.
- **Tài liệu Swagger UI**: `http://localhost:5004/docs`.
- **Cơ sở dữ liệu**: `sporty_ai_db`.
- **Lược đồ CSDL**:
  - `forecasts`: Dự báo nhu cầu đặt sân theo chuỗi thời gian (mức độ nhu cầu peak/high/medium/low, số lượt đặt dự đoán, độ tin cậy confidence).
  - `pricing_logs`: Lịch sử thuật toán định giá động (giá gốc base_price, hệ số nhu cầu, thời tiết, giờ cao điểm, giá đề xuất).
  - `ai_agent_conversations`: Lưu trữ lịch sử hội thoại của Trợ lý Đặt sân Thông minh phục vụ học tăng cường (RLHF).
- **Trí tuệ nhân tạo cục bộ (Local AI)**: Tích hợp trực tiếp máy chủ Ollama chạy mô hình LLM trên GPU/CPU nội bộ, đảm bảo bảo mật dữ liệu và không phát sinh chi phí token API bên thứ ba.

---

## 4. Cổng giao tiếp trung tâm API Gateway (`api-gateway/`)

Cổng API Gateway đóng vai trò là điểm tiếp nhận lưu lượng duy nhất từ phía ứng dụng Web Frontend, chạy trên **Cổng 5000** (khớp với cấu hình ban đầu của Monolith Backend):

1. **Reverse Proxy & Định tuyến trong suốt (Transparent Dispatcher)**:
   - Giữ nguyên 100% định dạng đường dẫn URL (`/api/*`) và cấu trúc JSON trả về.
   - Ứng dụng Web Frontend (`frontend/`) không cần sửa đổi bất kỳ dòng mã nào.
2. **Kiểm soát Truy cập Dựa trên Vai trò (RBAC)**:
   - `admin` (Role 1): Toàn quyền truy cập quản trị hệ thống, báo cáo doanh thu, quản lý chi nhánh và nhân sự.
   - `staff` (Role 2): Quản lý lịch sân, duyệt đơn, hủy đơn, điểm danh QR check-in khách tại cơ sở.
   - `user` (Role 3): Tìm kiếm sân, đặt sân, thanh toán, quản lý trang cá nhân và tham gia ghép đội.
3. **Giới hạn Tần suất Gọi API (Rate Limiting)**:
   - Bảo vệ hệ thống khỏi các cuộc tấn công DDoS và vét slot đặt sân tự động thông qua cửa sổ 15 phút / 1000 requests.
4. **Tài liệu Swagger Tập trung**:
   - Truy cập tại `http://localhost:5000/api/docs`.
5. **Bộ tổng hợp dữ liệu Dashboard đa dịch vụ (Gateway Aggregator - A4)**:
   - Endpoint: `GET /api/admin/dashboard/summary` tổng hợp song song từ cả 4 dịch vụ:
     + Doanh thu & lượt đặt sân (2-booking-service)
     + Tỷ lệ lấp đầy & Khung giờ cao/thấp điểm (2-booking-service + 4-ai-service)
     + Đối soát thanh toán VietQR / SePay (3-payment-service)
     + Chất lượng dự báo nhu cầu MAE/WAPE & Tăng trưởng định giá động (4-ai-service)
   - Endpoint: `GET /api/admin/dashboard/search-bookings` phục vụ bộ lọc tìm kiếm lịch đặt đa chi nhánh.
6. **Hệ thống Xuất Báo cáo Đa định dạng (CSV, Excel, PDF)**:
   - CSV: Đính kèm UTF-8 BOM (`\uFEFF`) chống lỗi font tiếng Việt trên Microsoft Excel.
   - Excel (`.xlsx`): Định dạng nhị phân chuẩn Office OpenXML qua thư viện `xlsx`.
   - PDF (`.pdf`): Khổ A4 Landscape chuẩn mực với header thương hiệu `#2ecc71` qua thư viện `pdfkit`.

---

## 5. Cơ chế Giao tiếp & Luồng Dữ liệu Bất đồng bộ

```mermaid
sequenceDiagram
    autonumber
    actor User as Khách hàng (Frontend)
    participant GW as API Gateway (5000)
    participant BK as Booking Service (5002)
    participant PM as Payment Service (5003)
    participant MQ as RabbitMQ Broker
    participant AI as AI Service (5004)

    Note over User,GW: Khách hàng tiến hành chọn sân & giữ chỗ
    User->>GW: POST /api/booking/confirm
    GW->>BK: Chuyển tiếp đơn đặt
    BK->>BK: Kiểm tra slot trống & Lưu sporty_booking_db
    BK->>MQ: Bắn sự kiện "booking.created"
    BK-->>User: Trả về mã đơn SP2026... & bookingId

    Note over User,PM: Khách hàng quét mã VietQR thanh toán
    User->>GW: POST /api/payment/request
    GW->>PM: Tạo thông tin chuyển khoản VietQR
    PM-->>User: Hiển thị ảnh QR VietQR Napas247

    Note over PM,BK: Ngân hàng gửi Webhook sau khi khách chuyển tiền
    GW->>PM: POST /api/payment/webhook (từ SePay)
    PM->>PM: Cập nhật sporty_payment_db thành "Thành công"
    PM->>MQ: Bắn sự kiện "payment.succeeded"
    MQ->>BK: Nhận sự kiện "payment.succeeded"
    BK->>BK: Cập nhật đơn đặt thành "paid" & "confirmed"
    BK-->>User: Socket.io thông báo đơn đặt sân hoàn tất!
```

---

## 6. Hướng dẫn Triển khai & Khởi chạy Toàn diện

### 6.1. Khởi chạy toàn bộ hệ thống bằng Docker Compose (Khuyến nghị)

```bash
# Bước 1: Sao chép file cấu hình môi trường
cp .env.example .env

# Bước 2: Khởi chạy đồng bộ 9 thành phần dịch vụ
docker compose up -d --build

# Bước 3: Kiểm tra trạng thái các container đang chạy
docker compose ps
```

### 6.2. Địa chỉ truy cập các dịch vụ

| Thành phần | Địa chỉ truy cập | Ghi chú |
| :--- | :--- | :--- |
| **Web Frontend (SPORTY)** | `http://localhost:5173` hoặc `http://localhost` | Giao diện ReactJS/Vite nguyên vẹn |
| **API Gateway Tập trung** | `http://localhost:5000` | Điểm tiếp nhận lưu lượng chính |
| **Swagger Toàn hệ thống** | `http://localhost:5000/api/docs` | OpenAPI Document tập trung |
| **Identity & Catalog Swagger** | `http://localhost:5001/api/docs` | Swagger riêng của Service 1 |
| **Booking Service Swagger** | `http://localhost:5002/api/docs` | Swagger riêng của Service 2 |
| **Payment Service Swagger** | `http://localhost:5003/api/docs` | Swagger riêng của Service 3 |
| **AI Service Swagger UI** | `http://localhost:5004/docs` | Swagger FastAPI của Service 4 |
| **RabbitMQ Management Dashboard**| `http://localhost:15672` | Đăng nhập: `guest` / `guest` |
| **Microsoft SQL Server 2022** | `localhost:1433` | SA User: `sa` |
| **Ollama Local AI API** | `http://localhost:11434` | Endpoint gọi mô hình LLM |

### 6.3. Khởi tạo 04 Cơ sở Dữ liệu Microsoft SQL Server

Chạy lần lượt 04 tệp SQL tương ứng trên SQL Server để khởi tạo 04 cơ sở dữ liệu độc lập:
1. `services/1-identity-catalog-service/src/database/identity_catalog_schema.sql`
2. `services/2-booking-service/src/database/booking_schema.sql`
3. `services/3-payment-service/src/database/payment_schema.sql`
4. `services/4-ai-service/app/database/ai_pricing_schema.sql`
