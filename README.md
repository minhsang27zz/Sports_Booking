# SPORTY — Hệ Thống Quản Lý & Đặt Sân Thể Thao Thông Minh 4.0

<p align="center">
  <img src="https://img.shields.io/badge/Architecture-Microservices-4f46e5?style=for-the-badge" alt="Architecture Microservices" />
  <img src="https://img.shields.io/badge/Frontend-React%2018%20%7C%20Vite%20%7C%20Tailwind-0ea5e9?style=for-the-badge" alt="Frontend React Vite Tailwind" />
  <img src="https://img.shields.io/badge/Backend-NestJS%20%7C%20FastAPI-e11d48?style=for-the-badge" alt="Backend NestJS FastAPI" />
  <img src="https://img.shields.io/badge/Database-MSSQL%20Server%202022-b91c1c?style=for-the-badge" alt="Database MSSQL" />
  <img src="https://img.shields.io/badge/AI-100%25%20Pure%20Local%20Ollama%20%2B%20Offline%20RAG-10b981?style=for-the-badge" alt="100% Local AI" />
  <img src="https://img.shields.io/badge/Hardware-16GB%20RAM%20%7C%20RTX%203050%20Ti%204GB%20VRAM-65a30d?style=for-the-badge" alt="Target Hardware" />
</p>

## 1. Giới thiệu tổng quan

**SPORTY** là nền tảng **Quản lý & Đặt sân Thể thao Thông minh 4.0** được xây dựng theo kiến trúc **Microservices** hiện đại và tích hợp **100% Pure Local AI**. Hệ thống được thiết kế tối ưu cho phần cứng phổ thông (**16GB RAM / GPU RTX 3050 Ti 4GB VRAM**), phục vụ đồng thời trải nghiệm khách hàng trực tuyến và trung tâm điều hành quản trị đa chi nhánh cho **5 bộ môn thể thao cốt lõi**:

- **Bóng đá**
- **Cầu lông**
- **Pickleball**
- **Tennis**
- **Bóng rổ**

### Các nguyên tắc kiến trúc cốt lõi

- **Database-per-Service**: Phân tách độc lập 4 cơ sở dữ liệu Microsoft SQL Server theo từng miền nghiệp vụ (`sporty_identity_catalog_db`, `sporty_booking_db`, `sporty_payment_db`, `sporty_ai_db`), không sử dụng khóa ngoại chéo giữa các dịch vụ.
- **Zero Cloud AI Dependency (100% Local Ollama + Offline RAG)**: Toàn bộ tác vụ Trợ lý AI đặt sân, truy xuất tri thức RAG trên **ChromaDB (CPU)**, nhận diện giọng nói cục bộ, AI Marketing Co-Pilot, thiết kế ảnh bìa/poster trên **Pillow (CPU)** và Tòa soạn Tin tức AI đều vận hành hoàn toàn cục bộ, không gọi bất kỳ API Cloud LLM nào.
- **Zero External Web Scraping**: 100% nội dung tạp chí thể thao, ảnh bìa và video trình chiếu được sáng tác và phục vụ từ nguồn chính chủ nội bộ SPORTY, không thu thập nội dung hay nhúng ảnh từ báo điện tử bên thứ ba.

---

## 2. Kiến trúc Hệ thống & Stack Công nghệ

### Sơ đồ Kiến trúc Tổng thể

```mermaid
flowchart TB
    Client["Trình duyệt Web (Khách hàng / Nhân viên / Quản trị viên)"]
    FE["frontend (:5173) - React 18 + Vite + Tailwind CSS + Be Vietnam Pro"]
    GW["api-gateway (:5000) - NestJS Reverse Proxy + JWT RBAC + Rate Limit + WebSocket"]

    Client --> FE
    FE --> GW

    subgraph Services["Tầng 4 Microservices Độc Lập"]
        S1["1-identity-catalog-service (:5001) - NestJS + Identity / Catalog / Matchmaking"]
        S2["2-booking-service (:5002) - NestJS + Socket.io + Booking / QR / Tournaments"]
        S3["3-payment-service (:5003) - NestJS + VietQR / Webhook / Reconciliation"]
        S4["4-ai-service (:5004) - FastAPI + Local AI / RAG / Marketing / AI Newsroom v2.0"]
    end

    GW --> S1
    GW --> S2
    GW --> S3
    GW --> S4

    subgraph Infra["Hạ tầng Dữ liệu, Hàng đợi & Local AI"]
        DB1[("MSSQL: sporty_identity_catalog_db")]
        DB2[("MSSQL: sporty_booking_db")]
        DB3[("MSSQL: sporty_payment_db")]
        DB4[("MSSQL: sporty_ai_db")]
        MQ["RabbitMQ Message Broker"]
        OLL["Local Ollama Runtime (:11434) - Shared GGUF 4GB VRAM"]
        CPU["CPU Engines: ChromaDB Offline RAG + Pillow WebP/Poster + APScheduler"]
    end

    S1 --> DB1
    S2 --> DB2
    S3 --> DB3
    S4 --> DB4

    S3 --> MQ
    MQ --> S2
    S4 --> OLL
    S4 --> CPU
```

### Bảng 6 Thành phần Chính

| Thành phần | Cổng | Stack Công nghệ Chính | Trách nhiệm Nghiệp vụ |
| :--- | :---: | :--- | :--- |
| **`frontend`** | `:5173` | React 18, Vite 5, Tailwind CSS, Framer Motion, Recharts, Socket.io Client, `@fontsource/be-vietnam-pro` | Giao diện SPA cho Khách hàng (Đặt sân, Giải đấu, Đấu trường Cáp kèo, Bảng xếp hạng, Tạp chí Thể thao, Hồ sơ) và Trung tâm Quản trị (Admin / Staff Dashboard). |
| **`api-gateway`** | `:5000` | NestJS 10, `http-proxy-middleware`, `jsonwebtoken`, `express-rate-limit`, Swagger/OpenAPI | Cổng vào tập trung, Reverse Proxy cho REST & WebSocket, xác thực JWT, kiểm soát phân quyền RBAC, Rate Limiting và tổng hợp báo cáo đa dịch vụ. |
| **`1-identity-catalog-service`** | `:5001` | NestJS 10 (Node.js/TypeScript, Express adapter), `mssql`, `bcryptjs`, `jsonwebtoken` | Quản lý người dùng, phân quyền RBAC, danh mục chi nhánh & sân bãi, đánh giá khách hàng, hồ sơ thể thao ELO và sàn Cáp Kèo 2 Đội / Ghép Lẻ; lưu trữ tại **`sporty_identity_catalog_db`**. |
| **`2-booking-service`** | `:5002` | NestJS 10, Socket.io, `amqplib` (RabbitMQ), `mssql`, `pdfkit`, `xlsx` | Giữ chỗ sân theo TTL chống trùng giờ, quản lý đơn đặt sân, khóa giá động, Check-in QR Code & quyền lợi tại quầy, khuyến mãi, giải đấu & hoàn tiền Ví Credit, báo cáo Excel/PDF; lưu trữ tại **`sporty_booking_db`**. |
| **`3-payment-service`** | `:5003` | NestJS 10, `amqplib` (RabbitMQ), `mssql`, VietQR / Webhook | Khởi tạo mã VietQR động theo mức giá đã khóa, tiếp nhận Webhook thanh toán có kiểm tra Idempotency, đối soát giao dịch và phát sự kiện thanh toán sang Booking Service; lưu trữ tại **`sporty_payment_db`**. |
| **`4-ai-service`** | `:5004` | Python FastAPI, Local Ollama, ChromaDB (CPU), `sentence-transformers`, `scikit-learn`, Pillow (CPU), APScheduler, `pymssql` | Trợ lý AI đặt sân & RAG nội bộ, nhận diện giọng nói offline, dự báo nhu cầu & định giá động, AI Marketing Co-Pilot, kho Video nền cục bộ (HTTP 206), phân tích đánh giá cơ sở vật chất và Tòa soạn Tin tức AI tự động v2.0; lưu trữ tại **`sporty_ai_db`**. |

---

## 3. Các Nhóm Tính Năng Nổi Bật

### 1. Đặt sân Thời gian thực & Giữ chỗ Tự động
- Tra cứu danh sách cơ sở và sân trống theo bộ môn, chi nhánh, ngày và khung giờ.
- Áp dụng **Định giá động (Dynamic Pricing)** theo dự báo nhu cầu và khung giờ thấp/cao điểm.
- Cơ chế **giữ slot theo TTL** đồng bộ trực tiếp qua **Socket.io**, hạn chế tối đa xung đột đặt trùng khung giờ.
- Thanh toán linh hoạt bằng **VietQR** (đối soát Webhook tự động bất đồng bộ qua RabbitMQ) và **Ví Credit** nội bộ.

### 2. Check-in QR Code & Quản lý Quyền lợi Tại Quầy
- Mỗi đơn đặt sân hợp lệ sinh mã **QR Check-in dùng một lần (`Single-Use Token`)**, ngăn tái sử dụng vé.
- Trình quét QR tích hợp cho vai trò **Staff / Admin** để xác thực khách vào sân và quản lý bàn giao quyền lợi đi kèm tại quầy (nước uống, quà tặng và ưu đãi theo đơn).

### 3. Giải đấu & Sự kiện Cộng đồng
- Trung tâm Sự kiện (`/events` và `/events/:slug`) hỗ trợ tạo giải đấu, công bố thể lệ, thời hạn đăng ký và giải thưởng.
- Đội chơi đăng ký tham dự trực tuyến; Quản trị viên duyệt hồ sơ, theo dõi danh sách đội và xuất tệp **CSV**.
- Tích hợp cơ chế **hoàn tiền Ví Credit 105%** minh bạch khi xử lý hoàn trả/hủy giải theo chính sách hệ thống.

### 4. Đấu trường Cáp Kèo 2 Đội & Ghép Lẻ (Matchmaking)
- Phân tách rõ hai luồng nghiệp vụ trên `/matchmaking`: **Cáp kèo đối đầu 2 đội** và **Tuyển người đi lẻ / ghép đội chia tiền sân**.
- Gợi ý kèo phù hợp dựa trên điểm ELO, khoảng cách, trình độ và uy tín Fair-play.
- Tích hợp **Bảng xếp hạng ELO & Thử thách tháng** (`/leaderboard`) thúc đẩy gắn kết cộng đồng người chơi.

### 5. Trợ lý AI Đặt sân & RAG Nội bộ (100% Local Ollama + ChromaDB CPU)
- Bong bóng Trợ lý AI (`FloatingChatWidget`) hỗ trợ hội thoại tiếng Việt tự nhiên để hỏi sân trống, tra giá sân theo khung giờ, kiểm tra chính sách hoàn/hủy và quy định cơ sở.
- Vận hành hoàn toàn cục bộ bằng mô hình lượng tử hóa trên **Local Ollama** kết hợp **ChromaDB CPU** (`sentence-transformers`), bộ định tuyến truy vấn (`query_router`), bộ đệm ngữ nghĩa (`semantic_cache`) và kiểm soát ngữ cảnh RBAC — **0% phụ thuộc Cloud AI**.

### 6. AI Marketing Co-Pilot & Studio Chiến dịch
- **Radar giờ thấp điểm (`VacantSlotsRadar`)**: Tự động phát hiện các khung giờ có tỷ lệ lấp đầy thấp để đề xuất chiến dịch kích cầu và voucher giảm giá chờ Admin phê duyệt.
- **Studio thiết kế Poster CPU**: Tự động kết xuất Poster đa định dạng bằng **Pillow trên CPU (`0% VRAM`)** gắn sẵn **QR UTM Tracking**.
- **Kho Video nền & Trailer trang chủ cục bộ**: Hỗ trợ tải tệp `.mp4`, `.webm`, `.mov` dung lượng tối đa **300MB**, kiểm tra chữ ký định dạng (`magic-byte`), truyền phát mượt qua **HTTP 206 Partial Content Streaming**.
- **Popup Poster hàng ngày (`CampaignPosterQueueModal`)**: Hiển thị có chọn lọc cho **khách hàng đã đăng nhập** và tự động làm mới chu kỳ vào **`00:00` giờ Việt Nam (`UTC+7`)**.
- **Đo lường chuyển đổi (`Attribution`) & Giám sát cơ sở vật chất**: Gắn mã quy đổi doanh thu chiến dịch, quản lý liên kết giới thiệu (`Referral`) và cảnh báo đỏ cơ sở vật chất từ phân tích sắc thái đánh giá người chơi.

### 7. Tòa Soạn Tin Tức Thể Thao Chính Chủ (SPORTY Autonomous AI Newsroom v2.0 — 0% Cào báo ngoài)
- **2 luồng bài viết 100% bản quyền chính chủ**:
  - **Admin tự viết thủ công (`ADMIN_MANUAL`)**: Trình biên tập chuyên dụng hỗ trợ soạn cấu trúc tạp chí, tải ảnh bìa riêng (tự động loại bỏ siêu dữ liệu EXIF) hoặc chọn mẫu bìa tự động.
  - **AI Local Ollama (`sporty-editorial-writer:latest`) tự sáng tác**: Dùng chung tệp trọng số nền GGUF với trợ lý đặt sân (`0 MB` VRAM phát sinh khi chuyển persona), khai thác 4 nguồn dữ liệu sạch nội bộ gồm Sự kiện SPORTY (`AI_EVENT`), Ngân hàng 60+ chủ đề 5 bộ môn kèm dữ kiện neo `verified_facts` (`AI_TOPIC`), Bản tin tổng kết cộng đồng (`AI_COMMUNITY_DIGEST`) và Phiếu sự thật do Admin cung cấp (`AI_EVENT_BRIEF`).
- **Cổng kiểm duyệt tự động 5 tầng (`Auto-Publish Quality Gate`)**:
  1. Kiểm tra chính tả dấu tiếng Việt, cấu trúc bài và chặn ký tự ngoại lai.
  2. Chặn rò rỉ giọng điệu chatbot đặt sân và nội dung không phù hợp.
  3. Đối chiếu trung thực số liệu với `verified_facts` / Fact Sheet để chống ảo giác thông số.
  4. Khử trùng lặp ngữ nghĩa trên CPU với ngưỡng tương đồng **`< 0.72`** so với các bài gần nhất.
  5. Chấm điểm chất lượng tổng hợp (`0–100`): đạt ngưỡng tự đăng (mặc định `>= 85`) sẽ tự xuất bản `PUBLISHED`, dưới ngưỡng hoặc có cảnh báo sẽ chuyển vào hàng chờ `NEEDS_REVIEW`.
- **Lịch xuất bản ngoài giờ cao điểm & Vòng đời bài viết**:
  - Tự động chạy ngoài giờ cao điểm đặt sân vào **`05:30 / 10:30 / 15:30` giờ Việt Nam (`UTC+7`)** để không cạnh tranh GPU với khách đặt sân.
  - Hỗ trợ **công tắc kiểm duyệt tay tuyệt đối** (`auto_publish_enabled`), **hẹn giờ đăng (`SCHEDULED`)**, **tự động thu hồi tin hết hạn (`expires_at`)**, cơ chế lưu trữ cuộn tròn (`ROLLING_ARCHIVE`, bảo vệ bài ghim) và **bảo vệ liên kết tĩnh `ARCHIVED` trả về HTTP 200** tránh gãy link khi người dùng chia sẻ.
- **Ảnh bìa CPU & Hàng rào Bản quyền Đa tầng**:
  - **6 mẫu ảnh bìa tạp chí Pillow WebP `1200×630`** xoay vòng tự động trên CPU (`0% VRAM`), tự gắn tham số làm mới cache `?v=...`.
  - **Tường lửa mạng 13 host nội bộ**: Chặn mọi yêu cầu HTTP/socket đi ra ngoài phạm vi nội bộ SPORTY.
  - **3 ràng buộc `CHECK CONSTRAINT` cấp SQL Server**: Khóa cứng `origin_type` chính chủ, bắt buộc `source_url IS NULL` và chỉ cho phép đường dẫn ảnh bìa nội bộ SPORTY.

### 8. Bảo mật RBAC JWT & Chuẩn Typography Tiếng Việt
- Phân quyền đa cấp (**Admin / Staff / Customer**) kiểm tra đồng bộ tại API Gateway và các Microservice, kết hợp Rate Limiting cho tuyến API công khai.
- Tích hợp font **`Be Vietnam Pro`** và **`JetBrains Mono`** cục bộ cùng công cụ kiểm tra tự động **`frontend/scripts/check-vi-typography.mjs`** chạy trước mỗi lần build để đảm bảo dấu tiếng Việt không bị dính, lệch hoặc cắt xén trên mọi độ phân giải.

---

## 4. Tuyến trang Giao diện Chính (Frontend Routes)

| Tuyến đường (Route) | Đối tượng | Chức năng |
| :--- | :---: | :--- |
| `/` | Khách hàng | Trang chủ tích hợp Video nền cục bộ, điểm tin Tạp chí Thể thao và đặt sân nhanh |
| `/fields`, `/fields/:sport` | Khách hàng | Danh mục sân theo chi nhánh và 5 bộ môn cốt lõi kèm giá động theo giờ |
| `/events`, `/events/:slug` | Khách hàng | Trung tâm Giải đấu & Sự kiện cộng đồng, đăng ký đội trực tuyến |
| `/matchmaking` | Khách hàng | Đấu trường Cáp Kèo 2 Đội & Ghép Lẻ chia tiền sân |
| `/leaderboard` | Khách hàng | Bảng xếp hạng ELO & Thử thách tháng |
| `/news`, `/news/:slug` | Khách hàng | Tạp chí Thể thao SPORTY (lọc theo bộ môn, chuyên mục, tìm kiếm không dấu, CTA có Attribution) |
| `/payment`, `/profile` | Khách hàng | Thanh toán VietQR / Ví Credit, quản lý lịch đặt, mã QR Check-in và hồ sơ thể thao |
| `/login`, `/contact`, `/unsubscribe` | Công khai | Đăng nhập/Đăng ký, liên hệ cơ sở, tùy chọn hủy nhận thông báo |
| `/dashboard` | Admin / Staff | Trung tâm điều hành tổng hợp (Đơn đặt, Quét QR, Cơ sở/Sân, Khuyến mãi, Giải đấu, AI Marketing Co-Pilot, Định giá động, Tòa soạn AI, Cảnh báo cơ sở vật chất, Cáp kèo, Báo cáo) |

---

## 5. Cấu trúc Thư mục Mã nguồn

> Chỉ liệt kê cấu trúc mã nguồn ứng dụng công khai. Các tệp cấu hình bí mật, dữ liệu CSDL, tập dữ liệu huấn luyện, tài liệu nội bộ và thư mục media runtime đã được tách khỏi Git qua `.gitignore`.

```plaintext
Sports_Booking/
├── api-gateway/                         # Central API Gateway (NestJS, Port 5000)
│   ├── src/
│   │   ├── middlewares/                 # JWT Auth Guard, Rate Limiter
│   │   ├── routes/                      # Reverse Proxy Dispatcher & Dashboard Aggregator
│   │   ├── swagger/                     # Cấu hình OpenAPI / Swagger tập trung
│   │   ├── app.module.ts
│   │   └── main.ts
│   ├── Dockerfile
│   └── package.json
│
├── frontend/                            # Web SPA (React 18 + Vite + Tailwind CSS, Port 5173)
│   ├── scripts/
│   │   └── check-vi-typography.mjs      # Kiểm tra tự động chuẩn Typography tiếng Việt
│   ├── src/
│   │   ├── components/
│   │   │   ├── Admin/                   # Các tab quản trị & module Newsroom/ (Tòa soạn AI)
│   │   │   └── marketing/               # Popup Poster hàng ngày, TopAnnouncementBar, QuickSuggestions
│   │   ├── context/                     # ThemeContext, LanguageContext
│   │   ├── hooks/                       # Hook đo lường hiển thị chiến dịch
│   │   ├── pages/                       # Các trang Khách hàng & Admin (AutoMarketingAI, DynamicPricing...)
│   │   ├── services/                    # HTTP API client tích hợp JWT
│   │   ├── utils/                       # Attribution, Referral, Socket, DateTime, Localization
│   │   └── App.jsx                      # Định tuyến tổng thể SPA
│   ├── Dockerfile
│   └── package.json
│
├── services/                            # 4 Microservices độc lập dữ liệu
│   ├── 1-identity-catalog-service/      # NestJS + MSSQL sporty_identity_catalog_db (Port 5001)
│   │   └── src/modules/                 # auth, users, branches, fields, reviews, matchmaking
│   ├── 2-booking-service/               # NestJS + Socket.io + RabbitMQ + sporty_booking_db (Port 5002)
│   │   └── src/                         # booking-holds, bookings, check-ins, gateways, messaging,
│   │                                    # notifications, pricing-lock, promotions, reports, retention, tournaments
│   ├── 3-payment-service/               # NestJS + RabbitMQ + sporty_payment_db (Port 5003)
│   │   └── src/                         # vietqr, sepay-webhook, reconciliation, messaging
│   └── 4-ai-service/                    # FastAPI + Local Ollama + ChromaDB CPU + sporty_ai_db (Port 5004)
│       ├── app/
│       │   ├── booking_agent/           # Trợ lý AI đặt sân, chuẩn hóa tiếng lóng, guardrails
│       │   ├── demand_forecasting/      # Dự báo nhu cầu đặt sân (scikit-learn)
│       │   ├── dynamic_pricing/         # Rule Engine định giá động & thời tiết
│       │   ├── extensions/              # AI Marketing Co-Pilot, Poster/Cover Pillow CPU, Hero Video HTTP 206,
│       │   │                            # Review Alert, Whisper STT, Autonomous AI Newsroom v2.0
│       │   ├── mcp_server/              # Đăng ký công cụ nội bộ cho AI Agent
│       │   ├── mlops/                   # Tracer & vòng phản hồi đánh giá
│       │   ├── rag_engine/              # Chunker, Embedder, Retriever (ChromaDB CPU)
│       │   ├── router_cache/            # Query Router & Semantic Cache
│       │   ├── security/                # Contextual RBAC
│       │   └── main.py                  # Điểm khởi chạy FastAPI
│       ├── Dockerfile
│       └── requirements.txt
│
├── docker-compose.yml                   # Cấu hình triển khai đồng bộ các container
├── package.json                         # Script quản trị tại thư mục gốc
├── run.mjs                              # Trình khởi chạy đồng bộ môi trường phát triển cục bộ
└── README.md                            # Tài liệu tổng quan dự án
```

---

## 6. Hướng dẫn Cài đặt & Khởi chạy Môi trường Phát triển

### 6.1. Yêu cầu Hệ thống

- **Node.js**: phiên bản `18.x` trở lên (khuyến nghị `20.x` LTS).
- **Python**: phiên bản `3.11` trở lên.
- **Microsoft SQL Server 2022** (cài cục bộ hoặc chạy bằng Docker).
- **RabbitMQ** (chạy cục bộ hoặc bằng Docker cho luồng sự kiện thanh toán bất đồng bộ).
- **Ollama Local** (khuyến nghị phần cứng tối thiểu **16GB RAM**, GPU **4GB VRAM** như RTX 3050 Ti để chạy mượt mô hình lượng tử hóa cục bộ).

### 6.2. Cấu hình Biến Môi trường (`.env`)

Tạo tệp `.env` tại thư mục gốc dự án và điền thông tin môi trường của riêng bạn (thay toàn bộ giá trị trong dấu `<...>` bằng cấu hình thực tế, **không commit tệp `.env` lên Git**):

```env
# 1. Microsoft SQL Server (Database-per-Service)
DB_SERVER=<DB_HOST>
DB_PORT=1433
DB_USER=<DB_USER>
DB_PASSWORD=<DB_PASSWORD>
DB_ENCRYPT=true

IDENTITY_DB_NAME=sporty_identity_catalog_db
BOOKING_DB_NAME=sporty_booking_db
PAYMENT_DB_NAME=sporty_payment_db
AI_DB_NAME=sporty_ai_db

# 2. Cổng dịch vụ
GATEWAY_PORT=5000
IDENTITY_SERVICE_PORT=5001
BOOKING_SERVICE_PORT=5002
PAYMENT_SERVICE_PORT=5003
AI_SERVICE_PORT=5004
FRONTEND_PORT=5173

# 3. Bảo mật JWT (tối thiểu 32 ký tự ngẫu nhiên)
JWT_SECRET=<JWT_SECRET>

# 4. RabbitMQ Message Broker
RABBITMQ_USER=<RABBITMQ_USER>
RABBITMQ_PASS=<RABBITMQ_PASS>
RABBITMQ_URI=amqp://<RABBITMQ_USER>:<RABBITMQ_PASS>@localhost:5672

# 5. Thanh toán VietQR & Webhook
PAYMENT_PROVIDER=sepay
SEPAY_API_KEY=<SEPAY_API_KEY>
WEBHOOK_SECRET=<WEBHOOK_SECRET>
BANK_CODE=<BANK_CODE>
BANK_ACCOUNT_NO=<BANK_ACCOUNT_NO>
BANK_ACCOUNT_NAME=<BANK_ACCOUNT_NAME>

# 6. Local AI (Ollama)
OLLAMA_BASE_URL=http://localhost:11434
BOOKING_CHAT_MODEL=qwen2.5:3b-instruct-q4_K_M
OLLAMA_MODEL=qwen2.5:3b-instruct-q4_K_M

# 7. Môi trường ứng dụng
NODE_ENV=development
PUBLIC_FRONTEND_URL=http://localhost:5173
```

### 6.3. Chuẩn bị Mô hình Ollama Cục bộ

Khởi động Ollama và tải mô hình nền lượng tử hóa 4-bit tối ưu cho 4GB VRAM:

```powershell
ollama pull qwen2.5:3b-instruct-q4_K_M
```

> Lưu ý: Các persona chuyên biệt như trợ lý đặt sân (`sporty-booking-agent:latest`) và biên tập viên tòa soạn (`sporty-editorial-writer:latest`) dùng chung lớp trọng số GGUF nền để giữ mức tiêu thụ VRAM ổn định dưới `3.5GB` trên RTX 3050 Ti.

### 6.4. Cài đặt Phụ thuộc & Khởi chạy Từng Dịch vụ

#### Cài đặt thư viện Node.js & Python

```powershell
# 1. API Gateway & 3 NestJS Microservices
cd api-gateway; npm install; cd ..
cd services/1-identity-catalog-service; npm install; cd ../..
cd services/2-booking-service; npm install; cd ../..
cd services/3-payment-service; npm install; cd ../..

# 2. Frontend SPA
cd frontend; npm install; cd ..

# 3. AI Service (Python FastAPI)
cd services/4-ai-service
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
cd ../..
```

#### Khởi chạy từng thành phần (mở từng cửa sổ terminal riêng)

```powershell
# Terminal 1 - Identity & Catalog Service (:5001)
cd services/1-identity-catalog-service; npm run start:dev

# Terminal 2 - Booking Service (:5002)
cd services/2-booking-service; npm run start:dev

# Terminal 3 - Payment Service (:5003)
cd services/3-payment-service; npm run start:dev

# Terminal 4 - AI Service (:5004)
cd services/4-ai-service; uvicorn app.main:app --host 0.0.0.0 --port 5004 --reload

# Terminal 5 - API Gateway (:5000)
cd api-gateway; npm run start:dev

# Terminal 6 - Frontend Web SPA (:5173)
cd frontend; npm run dev
```

#### Khởi chạy web và máy ảo Android trên cùng máy tính

```powershell
# Mở web
.\run.cmd

# Mở máy ảo Android, có thể chạy lệnh này trước hoặc chạy riêng
.\run-mobile.cmd
```

Trong Git Bash dùng `./run` và `./run-mobile`. Khi dùng cả hai, chạy mỗi lệnh trong một terminal. Lệnh đầu khởi động các dịch vụ SPORTY còn thiếu trên cổng 5000–5004. Lệnh sau chờ và dùng lại các dịch vụ đó cùng cấu hình SQL Server. Chỉ lệnh web cần Vite trên cổng 5173.

Giữ mở terminal đã khởi động backend. `Ctrl+C` chỉ dừng các dịch vụ do terminal đó bật. Nếu cần chạy riêng backend, dùng `.\run.cmd --backend-only`. Khi cổng đang được ứng dụng khác sử dụng, chương trình báo lỗi và giữ nguyên tiến trình đó.

Máy ảo truy cập Gateway qua `http://10.0.2.2:5000`. Dùng `.\run-mobile.cmd -SkipBuild` khi đã có APK debug đúng địa chỉ máy chủ và chưa thay đổi mã Android. Xem các dịch vụ được dùng lại và trạng thái đọc danh sách sân trong terminal.

#### Hoặc triển khai bằng Docker Compose

```powershell
# Đảm bảo đã tạo tệp .env với đầy đủ biến môi trường bảo mật trước khi chạy
docker compose up -d --build
```

Sau khi khởi chạy thành công:
- **Ứng dụng Web SPORTY**: `http://localhost:5173`
- **Central API Gateway**: `http://localhost:5000`
- **Tài liệu OpenAPI (Swagger)**: `http://localhost:5000/api/docs`
- **Tài liệu FastAPI AI Service**: `http://localhost:5004/docs`

### 6.5. Kiểm tra Build & Chuẩn Typography Tiếng Việt

```powershell
# Kiểm tra chống dính/cắt dấu tiếng Việt trên toàn bộ Frontend
cd frontend; npm run check:typography

# Build kiểm chứng Frontend (tự động chạy check:typography trước vite build)
npm run build; cd ..

# Build kiểm chứng API Gateway & các NestJS Microservices
cd api-gateway; npm run build; cd ..
cd services/1-identity-catalog-service; npm run build; cd ../..
cd services/2-booking-service; npm run build; cd ../..
cd services/3-payment-service; npm run build; cd ../..

# Kiểm tra cú pháp Python cho 4-ai-service
cd services/4-ai-service; python -m compileall app; cd ../..
```

---

## 7. Lưu ý Bảo mật & Bản quyền Dữ liệu

Để bảo vệ tuyệt đối an toàn thông tin, dữ liệu nghiệp vụ và quyền riêng tư khi xuất bản mã nguồn lên GitHub, kho lưu trữ áp dụng cơ chế loại trừ nghiêm ngặt qua `.gitignore` đối với toàn bộ các nhóm tệp nhạy cảm sau:

- **Khóa bí mật & cấu hình môi trường**: Toàn bộ tệp `.env`, `.env.*`, chứng chỉ và khóa riêng tư.
- **Cơ sở dữ liệu & kịch bản SQL**: Toàn bộ tệp `.sql`, bản sao lưu `.bak`, tệp cơ sở dữ liệu cục bộ (`.db`, `.sqlite`, `.sqlite3`, `.mdf`, `.ldf`).
- **Tập dữ liệu & tài sản huấn luyện AI**: Các thư mục tập dữ liệu (`datasets/`), kho tri thức nội bộ, tập đánh giá và tệp trọng số mô hình (`.gguf`, `.joblib`, `.pkl`, `.safetensors`, `.onnx`).
- **Tài liệu nội bộ**: Toàn bộ tệp Markdown (`*.md`) trong kho lưu trữ **ngoại trừ duy nhất `README.md`** tại thư mục gốc.
- **Kho dữ liệu & Media phát sinh lúc vận hành**: Thư mục `data/`, `chroma_db/`, `uploads/`, nhật ký hệ thống (`logs/`, `*.log`) và tệp tạm runtime.

Khi triển khai mới, người phát triển cần tự khởi tạo tệp `.env` với khóa bí mật riêng, cấu hình kết nối cơ sở dữ liệu cục bộ và nạp tài nguyên vận hành trong môi trường độc lập của mình.
