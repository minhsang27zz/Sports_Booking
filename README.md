# 🏟️ SPORTY - Hệ Thống Đặt Sân Thể Thao & Quản Trị Thông Minh (Microservices & Local AI)

<p align="center">
  <img src="https://img.shields.io/badge/Architecture-Microservices-6366f1?style=for-the-badge&logo=microgen" alt="Architecture" />
  <img src="https://img.shields.io/badge/Backend-NestJS%20%7C%20FastAPI-e0234e?style=for-the-badge&logo=nestjs" alt="Backend" />
  <img src="https://img.shields.io/badge/Frontend-React%20%2B%20Vite%20%2B%20Tailwind-38bdf8?style=for-the-badge&logo=react" alt="Frontend" />
  <img src="https://img.shields.io/badge/Database-MSSQL%20Server%202022-cc292b?style=for-the-badge&logo=microsoftsqlserver" alt="Database" />
  <img src="https://img.shields.io/badge/Broker-RabbitMQ-ff6600?style=for-the-badge&logo=rabbitmq" alt="RabbitMQ" />
  <img src="https://img.shields.io/badge/Local%20AI-Ollama%20Qwen2.5%203B-10b981?style=for-the-badge&logo=ollama" alt="Local AI" />
  <img src="https://img.shields.io/badge/Local%20STT-Whisper%20Offline-0ea5e9?style=for-the-badge&logo=openai" alt="Local STT" />
  <img src="https://img.shields.io/badge/Target%20GPU-RTX%203050%20Laptop%204GB-76b900?style=for-the-badge&logo=nvidia" alt="Target GPU" />
  <img src="https://img.shields.io/badge/Docker-Compose%20Ready-2496ed?style=for-the-badge&logo=docker" alt="Docker" />
</p>

---

## ✍️ Lời mở đầu

Chào mừng bạn đến với kho lưu trữ mã nguồn của **SPORTY**! 

Hệ thống đặt sân thể thao truyền thống thường gặp phải những vấn đề nan giải: **xung đột đặt trùng khung giờ (race condition / double booking)** vào giờ cao điểm, **thao tác thanh toán thủ công** chậm trễ, **thiếu công cụ dự báo** dẫn đến tình trạng sân trống lãng phí lúc thấp điểm nhưng quá tải lúc cao điểm, và **khó khăn trong việc tìm đối thủ / ghép đội giao lưu**.

Dự án **SPORTY** được xây dựng với mục tiêu mang đến một giải pháp chuẩn mực từ lý thuyết đến thực chiến:
- Được chuyển đổi hoàn toàn từ kiến trúc nguyên khối (Monolith) sang **Kiến trúc Vi dịch vụ (Microservices)** độc lập dữ liệu (**Database-per-Service** với 04 CSDL riêng biệt).
- Sử dụng **RabbitMQ (Topic Exchange)** để điều phối luồng sự kiện thanh toán bất đồng bộ, đảm bảo tính nhất quán cuối cùng (**Eventual Consistency**).
- Khóa giữ chỗ thời gian thực trong **10 phút (Concurrency Holding Lock)** kết hợp **WebSocket Socket.io** và giao dịch `SERIALIZABLE` của Microsoft SQL Server, đảm bảo **0% Double Booking** ngay cả khi 50+ yêu cầu tranh chấp cùng một mili-giây.
- Tích hợp **Trí tuệ Nhân tạo Cục bộ (Local AI & Machine Learning)**: Mô hình ngôn ngữ lớn **Ollama Qwen2.5 3B Instruct Q4**, nhận diện giọng nói **Local Whisper STT**, mô hình học máy **Random Forest Regressor** dự báo nhu cầu đặt sân, công cụ **Định giá động (Dynamic Pricing Rule Engine)** kiểm soát giá sàn 60% - trần 110%, tự động **Soạn thảo Marketing & Đề xuất Voucher**, cùng hệ thống **Phân tích đánh giá & Cảnh báo đỏ cơ sở vật chất** chạy 100% nội bộ trên cấu hình máy tính cá nhân (GPU RTX 3050 Laptop 4GB VRAM / 16GB RAM).
- **Bảo toàn giao diện người dùng (Zero-Touch Frontend)**: Phân tách độc lập tầng giao diện web (`frontend/`) và tầng Backend Microservices thông qua **Central API Gateway (Port 5000)**.

> 💡 **Triết lý của dự án**: Chuẩn hóa, mạch lạc, trực quan và sẵn sàng cho môi trường sản xuất. Bất kể bạn là sinh viên thực hiện đồ án tốt nghiệp hay kỹ sư muốn tham khảo mô hình Microservices phân tán thực tế, bạn đều có thể dễ dàng khởi chạy, kiểm thử và nắm bắt toàn bộ luồng hoạt động của hệ thống.

---

## 🔗 Giới thiệu dự án

### 🌐 Địa chỉ dự án & Các đường dẫn truy cập

Khi hệ sinh thái được khởi chạy cục bộ (Localhost), bạn có thể truy cập các thành phần qua các địa chỉ sau:

* **Trang chủ Web Khách hàng & Quản trị**: [http://localhost:5173](http://localhost:5173) (hoặc [http://localhost](http://localhost))
* **Cổng Central API Gateway Tập trung**: [http://localhost:5000](http://localhost:5000)
* **Tài liệu Swagger / OpenAPI toàn hệ thống**: [http://localhost:5000/api/docs](http://localhost:5000/api/docs)
* **RabbitMQ Management Dashboard**: [http://localhost:15672](http://localhost:15672) *(Tài khoản: `guest` / Mật khẩu: `guest`)*
* **Kho lưu trữ GitHub chính thức**: [https://github.com/minhsang27zz/Sports_Booking](https://github.com/minhsang27zz/Sports_Booking)

> ⚠️ *Mẹo nhỏ*: Nếu giao diện web không hiển thị đúng dữ liệu mới nhất, hãy nhấn tổ hợp phím **`Ctrl + F5`** để xóa cache trình duyệt, hoặc kiểm tra xem cổng 5000 (Central API Gateway) đã sẵn sàng hoạt động hay chưa.

---

### 🎯 Mục đích & Giá trị của dự án

1. **Giải quyết bài toán vận hành đặt sân thể thao thực tế (Core Features - Nhóm A)**:
   - **Khóa giữ chỗ thời gian thực (Concurrency Holding Lock 10 phút)**: Chống Double Booking qua bộ nhớ đệm và giao dịch `SERIALIZABLE` trên SQL Server, tự động hoàn trả slot nếu quá hạn thanh toán.
   - **Thanh toán tự động 24/7 (VietQR Napas247 & SePay Webhook)**: Tự động sinh mã VietQR động theo mức giá đã khóa, lắng nghe Webhook ngân hàng tức thì, xác thực Idempotency chống ghi nhận hai lần tiền.
   - **Mã QR Check-in bảo mật dùng 1 lần (Single-Use Token)**: Ngăn chặn triệt để gian lận tái sử dụng vé, điểm danh trực tiếp tại quầy bằng camera hoặc máy quét.
   - **Trợ lý AI Đặt sân chạy cục bộ (Local AI Booking Agent)**: Sử dụng Ollama Qwen2.5 3B hiểu ngôn ngữ tự nhiên tiếng Việt, tự động trích xuất ý định (Intent), môn thể thao, thời gian, chi nhánh và yêu cầu xác nhận an toàn trước khi giữ chỗ.
   - **Dự báo nhu cầu (Demand Forecasting) & Định giá động (Dynamic Pricing)**: Huấn luyện Random Forest ($R^2 = 0.9614$, MAE $0.0445$, WAPE $8.02\%$) trên 18.360 bản ghi chuỗi thời gian, tự động điều chỉnh giá linh hoạt có kiểm soát (sàn 60% - trần 110%) giúp tăng +3.17% tỷ lệ lấp đầy và +5.22% doanh thu.
   - **Trung tâm Tổng hợp Báo cáo Đa Dịch vụ (Dashboard Aggregator)**: Xuất báo cáo tài chính, doanh thu, công suất sân ra file **Excel (.xlsx)**, **PDF Khổ A4** và **CSV** theo vai trò Admin/Staff.

2. **Các chức năng mở rộng nâng cao (Extended Features - Nhóm B)**:
   - **B1 – Ghép đội thông minh & Chia tiền sân (Matchmaking & Split Bill)**:
     - Quản lý hồ sơ thể thao người dùng: môn chơi, độ tuổi, vị trí, trình độ, điểm ELO Rating và điểm uy tín Fair-play.
     - Thuật toán chấm điểm ghép đội kết hợp 5 yếu tố: ELO Rating (Max 35đ) + Khoảng cách địa lý Haversine (Max 25đ) + Trình độ (Max 20đ) + Độ tuổi (Max 10đ) + Điểm Fair-play (Max 10đ), sắp xếp theo độ tương thích giảm dần.
     - Hỗ trợ tạo kèo giao lưu, tham gia kèo và tự động chia đều tiền sân giữa các người chơi (`split_price_per_player = total_price / required_players`).
   - **B2 Phần 1 – Nhận diện giọng nói tiếng Việt cục bộ (Local Whisper STT & Voice Booking)**:
     - Nhận diện giọng nói tiếng Việt chạy 100% offline (dung lượng $< 300\text{ MB}$, độ trễ $< 300\text{ ms}$ trên RTX 3050 Laptop).
     - Đặt sân bằng giọng nói tích hợp trực tiếp 2 chiều với Booking AI Agent.
   - **B2 Phần 2 – Đề xuất Voucher & Auto Marketing bằng Local LLM**:
     - Tự động phát hiện các khung giờ vắng khách (Off-peak hours) từ mô hình dự báo nhu cầu.
     - Sử dụng Local LLM soạn thảo thông điệp tiếp thị tiếng Việt lôi cuốn kèm mã Voucher giảm giá 15% - 30%.
     - Quy trình kiểm duyệt bắt buộc: Chiến dịch ở trạng thái `pending_approval` chờ Admin/Staff phê duyệt mới kích hoạt tạo Voucher vào CSDL.
   - **B3 – Phân tích đánh giá & Cảnh báo đỏ cơ sở vật chất (Review Sentiment & Facility Alert)**:
     - Tập dữ liệu chuẩn nghiệm thu 100 đánh giá tiếng Việt gán nhãn `facility_reviews_labeled.csv`.
     - Phân loại đánh giá theo 3 nhãn: Tích cực (Positive), Tiêu cực (Negative), Góp ý (Suggestion) đạt **Accuracy 100%**, **Macro F1 100%**.
     - Trích xuất 3 khía cạnh cơ sở hạ tầng cốt lõi: Vệ sinh (Cleanliness 99%), Ánh sáng (Lighting 98%), Mặt sân (Court Surface 97%).
     - Tự động phát sinh cảnh báo khẩn cấp `CRITICAL_ALERT` khi một sân nhận $\ge 3$ phản hồi tiêu cực cùng một khía cạnh.

3. **Kiến trúc Vi dịch vụ chuẩn mực (Microservices Blueprint)**:
   - Độc lập hoàn toàn 4 cơ sở dữ liệu (**Database-per-Service**), loại bỏ 100% khóa ngoại chéo (Foreign Key).
   - Điều phối tập trung qua **Central API Gateway** với cơ chế bảo vệ Reverse Proxy Dispatcher, xác thực JWT Bearer Token, phân quyền RBAC và WebSocket Upgrade.
   - Cơ chế chịu lỗi phân tán (Fault-Tolerance): Dead-Letter Exchange (DLX), Retry Policy 3 lần với Exponential Backoff và Fallback HTTP an toàn.

---

### 📚 Tài liệu tham khảo kỹ thuật trong thư mục `docs/`

* 📐 **[Tài liệu Thiết kế Kiến trúc Microservices](docs/microservices-architecture.md)**: Chi tiết cấu trúc 4 dịch vụ độc lập, sơ đồ luồng dữ liệu, bảng phân rã CSDL và cơ chế bảo vệ API Gateway.
* 📊 **[Báo cáo Khoa học Dữ liệu & Đánh giá Mô hình](docs/model-comparison-report.md)**: Đánh giá so sánh Linear Regression vs Random Forest ($R^2 = 0.9614$), mô phỏng tác động kinh tế 3.060 slots/30 ngày và bảng chỉ số Precision/Recall/F1 phân tích đánh giá cơ sở vật chất (B3).
* 💳 **[Cẩm nang Kiểm thử Webhook SePay & VietQR](docs/webhook-local-testing-guide.md)**: Kịch bản giả lập biến động số dư ngân hàng Napas247, xử lý Webhook lặp (Idempotency) và đối soát tài chính trên môi trường phát triển cục bộ.
* 🔄 **[Tập hợp Sơ đồ Trình tự Nghiệp vụ (Mermaid Sequence Diagrams)](docs/sequence-diagrams/README.md)**:
  - `ai-booking-sequence.md`: Luồng Trợ lý AI Agent xử lý đặt sân bằng ngôn ngữ tự nhiên.
  - `realtime-holding-sequence.md`: Luồng giữ chỗ thời gian thực & phát WebSocket Socket.io.
  - `event-driven-payment-sequence.md`: Luồng thanh toán VietQR, SePay Webhook và sự kiện RabbitMQ.
  - `qr-checkin-sequence.md`: Luồng sinh và quét mã QR Check-in điểm danh một lần duy nhất.
* 🧪 **[Báo cáo Benchmark Hiệu năng AI trên GPU RTX 3050](datasets-and-tests/data/ai_benchmark_results.json)**: Bảng số liệu thực nghiệm đo lường TTFT (115ms), TPS (38.6 tokens/s), VRAM (2.35 GB / 4.00 GB) và độ chính xác NLU (97.0%).

---

## 📂 Cấu trúc Cây Thư mục Dự án (Project Directory Tree)

```plaintext
Sports_Booking/
├── 🌐 api-gateway/                      # Cổng Central API Gateway tập trung (NestJS / TypeScript, Port 5000)
│   ├── src/
│   │   ├── routes/                      # Smart Reverse Proxy Dispatcher định tuyến tới 4 Microservices & WebSocket
│   │   │   ├── gateway.proxy.ts         # Proxy điều phối & xử lý lỗi 502 an toàn
│   │   │   └── dashboard-aggregator.controller.ts # Bộ tổng hợp báo cáo đa dịch vụ & xuất CSV/Excel/PDF
│   │   ├── swagger/                     # Cấu hình Swagger / OpenAPI tập trung đầy đủ các Tag Nhóm A & Nhóm B
│   │   ├── app.module.ts                # Module điều phối và bảo vệ API Gateway
│   │   └── main.ts                      # Điểm khởi chạy Port 5000, bắt lỗi Unhandled Exception & WebSocket Upgrade
│   ├── Dockerfile                       # Container đóng gói API Gateway
│   └── package.json
│
├── 💻 frontend/                         # Giao diện Web SPA Đa nền tảng (React 18 + Vite + Tailwind CSS - Zero-Touch)
│   ├── src/
│   │   ├── components/                  # UI Components tái sử dụng (Navbar, BookingModal, AdminLayout, TabReports)
│   │   ├── pages/                       # Home, FieldList, Auth, Payment, Profile, Dashboard, Contact
│   │   ├── services/                    # apiClient.js (tự động gắn JWT), socketService.js (lắng nghe real-time)
│   │   └── index.css                    # Hệ thống CSS Neon Dark Glassmorphism chuẩn Responsive 100%
│   └── package.json
│
├── ⚙️ services/                         # Kiến trúc 4 Vi dịch vụ độc lập dữ liệu (Database-per-Service)
│   ├── 1-identity-catalog-service/      # Quản lý Danh tính, Danh mục Sân & Ghép đội (NestJS, Port 5001)
│   │   ├── src/
│   │   │   ├── database/                # identity_catalog_schema.sql (CSDL: sporty_identity_catalog_db)
│   │   │   └── modules/
│   │   │       ├── auth/                # Xác thực JWT, Bcrypt hashing, RBAC Guard
│   │   │       ├── users/               # Quản lý Users, Staff & Hồ sơ thể thao (Sports Profile)
│   │   │       ├── branches/            # Quản lý Chi nhánh cơ sở thể thao
│   │   │       ├── fields/              # Quản lý Sân bóng, giá gốc theo giờ
│   │   │       ├── reviews/             # Đánh giá nhận xét của khách hàng
│   │   │       └── matchmaking/         # Module B1: Ghép đội ELO, Haversine & Chia tiền sân (Split Bill)
│   │   ├── Dockerfile
│   │   └── package.json
│   │
│   ├── 2-booking-service/               # Quản lý Đặt sân, Khóa giữ chỗ & QR Check-in (NestJS, Port 5002)
│   │   ├── src/
│   │   │   ├── booking-holds/           # Khóa giữ chỗ 10 phút (Concurrency Lock chống Double Booking)
│   │   │   ├── bookings/                # Xử lý đơn đặt sân, trạng thái đơn & đồng bộ
│   │   │   ├── check-ins/               # Quản lý Token & Quét mã QR Check-in 1 lần (Single-use)
│   │   │   ├── gateways/                # WebSocket Gateway (Socket.io) cập nhật trạng thái sân trực tiếp
│   │   │   ├── promotions/              # Quản lý mã giảm giá Voucher & Tích hợp Auto Marketing
│   │   │   ├── reports/                 # Tổng hợp dữ liệu báo cáo & xuất file Excel/PDF/CSV
│   │   │   ├── messaging/               # RabbitMQ Consumer lắng nghe sự kiện payment.confirmed
│   │   │   └── database/                # booking_schema.sql (CSDL: sporty_booking_db)
│   │   ├── Dockerfile
│   │   └── package.json
│   │
│   ├── 3-payment-service/               # Thanh toán VietQR & Webhook Ngân hàng (NestJS, Port 5003)
│   │   ├── src/
│   │   │   ├── vietqr/                  # Tạo mã VietQR chuẩn Napas247 động theo mức giá đã khóa
│   │   │   ├── sepay-webhook/           # Webhook đón nhận biến động số dư ngân hàng thời gian thực
│   │   │   ├── reconciliation/          # Tự động khớp lệnh giao dịch & Idempotent check
│   │   │   ├── messaging/               # Bắn sự kiện payment.confirmed vào RabbitMQ Topic Exchange
│   │   │   └── database/                # payment_schema.sql (CSDL: sporty_payment_db)
│   │   ├── Dockerfile
│   │   └── package.json
│   │
│   └── 4-ai-service/                    # Trí tuệ Nhân tạo Cục bộ & Định giá Động (FastAPI Python, Port 5004)
│       ├── app/
│       │   ├── booking_agent/           # Trợ lý AI Local Ollama LLM hiểu tiếng Việt tự nhiên
│       │   ├── demand_forecasting/      # Huấn luyện & Dự báo nhu cầu bằng Random Forest / Linear Regression
│       │   ├── dynamic_pricing/         # Rule Engine định giá động (giá sàn 60% - giá trần 110%)
│       │   ├── extensions/              # Mô-đun mở rộng Nhóm B:
│       │   │   ├── whisper_stt_local.py # B2: Speech-to-Text tiếng Việt offline & Voice Booking
│       │   │   ├── auto_marketing_llm.py# B2: Quét giờ thấp điểm, tự động sinh Voucher & Copywriting LLM
│       │   │   └── review_sentiment_alert.py # B3: Phân tích 3 sắc thái, 3 khía cạnh & Cảnh báo đỏ cơ sở
│       │   ├── database/                # ai_pricing_schema.sql (CSDL: sporty_ai_db)
│       │   └── main.py                  # API endpoints FastAPI, Swagger Docs & RBAC Guard
│       ├── Dockerfile
│       └── requirements.txt
│
├── 📊 datasets-and-tests/               # Dữ liệu huấn luyện AI & Bộ kịch bản kiểm thử tự động toàn diện
│   ├── automated-tests/
│   │   ├── concurrency_50_holds.spec.ts # Kiểm thử 50 requests giữ sân đồng thời (0% Double Booking)
│   │   ├── fault_tolerance_rabbitmq.spec.ts # Kiểm thử chịu lỗi: Webhook lặp, Late payment, Outage DLX
│   │   ├── load_test_rest_websocket.js  # Kiểm thử tải REST API (574.7 RPS) & Đồng bộ WebSocket
│   │   ├── ai_benchmark_rtx3050.py      # Đo lường hiệu năng AI trên phần cứng mục tiêu RTX 3050 Laptop
│   │   ├── test_phase6_demand_pricing.mjs # Bộ kiểm thử Giai đoạn 6 (47/47 PASS - 100%)
│   │   ├── test_phase7_frontend_integration.mjs # Bộ kiểm thử Giai đoạn 7 (33/33 PASS - 100%)
│   │   └── test_phase9_extensions.mjs   # Bộ kiểm thử Giai đoạn 9 Nhóm B (48/48 PASS - 100%)
│   ├── datasets/
│   │   ├── historical_simulated_bookings.csv # 18.360 dòng dữ liệu chuỗi thời gian huấn luyện ML
│   │   ├── vn_booking_commands_100_labeled.json # 100 câu lệnh tiếng Việt đánh giá Local LLM
│   │   └── facility_reviews_labeled.csv # 100 đánh giá gán nhãn 3 sắc thái & 3 khía cạnh (B3)
│   └── unit-integration-tests/
│       └── run_all_tests.mjs            # Bộ kiểm thử tích hợp 4 Microservices (23/23 PASS - 100%)
│
├── 📖 docs/                             # Tài liệu kỹ thuật chuyên sâu & Báo cáo khoa học
│   ├── microservices-architecture.md    # Tài liệu kiến trúc phân rã vi dịch vụ & Sơ đồ lớp mạng
│   ├── model-comparison-report.md       # Báo cáo so sánh mô hình ML, định giá động & phân tích đánh giá B3
│   ├── webhook-local-testing-guide.md   # Hướng dẫn kiểm thử và giả lập SePay Webhook trên môi trường Local
│   └── sequence-diagrams/               # 4 sơ đồ tuần tự chuẩn Mermaid (AI, Holding, Payment, Check-in)
│
├── 🐳 docker-compose.yml                # File cấu hình triển khai đồng bộ 9 container
├── ⚡ run.mjs / run.bat / run.ps1        # Trình điều phối 1-Click chạy toàn bộ hệ thống trên môi trường local
├── 📦 package.json                      # Quản lý phụ thuộc và lệnh thực thi tại thư mục gốc
└── 📄 README.md                         # Tài liệu hướng dẫn tổng quan toàn dự án
```

---

## 🚀 Hướng dẫn Cài đặt & Khởi chạy (Từng bước chi tiết)

### 1. Chuẩn bị môi trường (Prerequisites)

Hãy đảm bảo máy tính của bạn đã cài đặt các công cụ sau:
- **Node.js**: Phiên bản 18.x, 20.x hoặc 24.x trở lên ([Tải tại đây](https://nodejs.org/))
- **Python**: Phiên bản 3.10, 3.11 hoặc 3.14 ([Tải tại đây](https://www.python.org/))
- **Microsoft SQL Server 2022** (hoặc chạy qua Docker container trên cổng 1433)
- *(Khuyên dùng cho AI)*: **Ollama** ([Tải tại đây](https://ollama.com/)) với mô hình `qwen2.5:3b`

---

### 2. Tải mã nguồn & Cấu hình môi trường

Mở Terminal / PowerShell và thực hiện:

```bash
# 1. Tải repository về máy
git clone https://github.com/minhsang27zz/Sports_Booking.git
cd Sports_Booking

# 2. Tạo tệp biến môi trường từ mẫu
cp .env.example .env
```

> File `.env` mặc định đã được cấu hình sẵn các tham số chuẩn cho localhost (kết nối SQL Server `sa` / `Sporty@2026StrongPass`, RabbitMQ `amqp://guest:guest@localhost:5672`, và Central API Gateway cổng 5000).

---

### 3. Khởi tạo Cơ sở Dữ liệu

Hệ thống sử dụng **4 cơ sở dữ liệu độc lập** trên SQL Server (**Database-per-Service**). Mở SQL Server Management Studio (SSMS) hoặc Azure Data Studio và chạy lần lượt 4 file schema:

1. `services/1-identity-catalog-service/src/database/identity_catalog_schema.sql` *(Tạo `sporty_identity_catalog_db`)*
2. `services/2-booking-service/src/database/booking_schema.sql` *(Tạo `sporty_booking_db`)*
3. `services/3-payment-service/src/database/payment_schema.sql` *(Tạo `sporty_payment_db`)*
4. `services/4-ai-service/app/database/ai_pricing_schema.sql` *(Tạo `sporty_ai_db`)*

---

### 4. Khởi chạy hệ thống

Bạn có thể lựa chọn 1 trong 2 phương án khởi chạy dưới đây:

#### 🟢 Cách 1: Khởi chạy 1-Click bằng Runner (Khuyên dùng cho máy cá nhân)

Hệ thống tích hợp sẵn file điều phối **`run.mjs`**, giúp bạn chạy đồng bộ toàn bộ các dịch vụ chỉ trong **1 cửa sổ Terminal duy nhất**:

```bash
# Cài đặt phụ thuộc thư mục gốc (nếu lần đầu chạy)
npm install

# Khởi chạy toàn bộ hệ thống
node run.mjs
```
> *(Hoặc trên Windows, bạn chỉ cần click đúp vào file **`run.bat`** hoặc chạy **`.\run.ps1`**).*

Khi muốn dừng toàn bộ hệ thống, bạn chỉ cần nhấn **`Ctrl + C`**, script sẽ tự động giải phóng toàn bộ tiến trình con và cổng mạng an toàn.

#### 🐳 Cách 2: Triển khai bằng Docker Compose (Production-Ready)

Nếu máy bạn đã cài sẵn Docker Desktop:

```bash
# Khởi chạy 9 container (SQL Server, RabbitMQ, Ollama, Gateway, Frontend, 4 Microservices)
docker compose up -d --build

# Kiểm tra trạng thái các dịch vụ đang chạy
docker compose ps
```

---

## 🔑 Tài khoản đăng nhập thử nghiệm (Demo Accounts)

Hệ thống đã nạp sẵn dữ liệu tài khoản mẫu ứng với 3 cấp độ phân quyền (RBAC) để bạn trải nghiệm ngay:

| Vai trò | Tên đăng nhập (`identifier` / `username`) | Mật khẩu | Quyền hạn & Chức năng |
| :--- | :---: | :---: | :--- |
| 👑 **Quản trị viên (Admin)** | `admin` | `123456` | Toàn quyền quản trị hệ thống, Dashboard doanh thu đa chi nhánh, duyệt chiến dịch Auto Marketing, nhận Cảnh báo đỏ cơ sở vật chất, quản lý sân bãi, nhân viên và xuất báo cáo (Excel, PDF, CSV). |
| 🧑‍💼 **Nhân viên (Staff)** | `staff` *(hoặc `staff_q7`)* | `123456` | Vận hành cơ sở theo chi nhánh, duyệt đơn đặt, quét mã QR Check-in điểm danh khách vào sân 1 lần duy nhất, duyệt bảng giá động. |
| 🏃 **Khách hàng (Customer)** | `user` *(hoặc `hoanghai99`)* | `123456` | Tra cứu sân theo môn/chi nhánh, đặt sân bằng giọng nói (Voice Booking), giữ chỗ thời gian thực, quét mã VietQR thanh toán, tạo kèo và tham gia ghép đội chia tiền sân. |

---

## 👥 Sơ đồ Luồng Nghiệp vụ Chức năng theo từng Vai trò

### 1. 🏃 Luồng Nghiệp vụ: Khách hàng (Customer Workflow)

```mermaid
sequenceDiagram
    autonumber
    actor User as Khách Hàng (Customer)
    participant Web as Giao Diện Web (React SPA)
    participant GW as Central API Gateway (5000)
    participant AI as 4-AI-Service (Port 5004)
    participant BK as 2-Booking-Service (Port 5002)
    participant PAY as 3-Payment-Service (Port 5003)
    participant Bank as Ngân Hàng Napas247 / SePay

    alt Trường hợp 1: Đặt sân trực tiếp qua giao diện Web
        User->>Web: Chọn môn, chi nhánh, ngày & khung giờ
    else Trường hợp 2: Ra lệnh bằng Giọng nói tiếng Việt (Voice Booking - B2)
        User->>Web: Thu âm: "Đặt sân cầu lông chiều nay lúc 17h tại Quận 7"
        Web->>GW: POST /api/ai/stt/voice-booking
        GW->>AI: Local Whisper STT -> NLU Intent & Entity Extraction
        AI-->>Web: Trả về đề xuất đặt sân và yêu cầu xác nhận an toàn
        User->>Web: Nhấn "Xác nhận"
    end

    User->>Web: Bấm "Giữ chỗ sân"
    Web->>GW: POST /api/booking-holds/hold
    GW->>BK: Khóa slot 10 phút (SERIALIZABLE DB Lock)
    Note over BK: Chống Double Booking 100%
    BK-->>Web: Cấp holdToken & Phát WebSocket thông báo sân đã được giữ

    Web->>GW: POST /api/payment/generate-qr
    GW->>PAY: Yêu cầu sinh mã VietQR Napas247 động
    PAY-->>Web: Trả về ảnh VietQR & Thông tin chuyển khoản chuẩn hóa
    Web-->>User: Hiển thị mã VietQR & Đồng hồ đếm ngược 10 phút

    User->>Bank: Quét mã QR trên App Ngân hàng chuyển khoản
    Bank->>GW: POST /api/payment/sepay-webhook
    GW->>PAY: Xử lý Webhook (Idempotent Check)
    PAY->>BK: Bắn sự kiện payment.confirmed qua RabbitMQ
    Note over BK: Cập nhật đơn thành 'Đã duyệt' & Sinh mã QR Check-in 1 lần
    BK-->>Web: Bắn sự kiện thời gian thực qua WebSocket (Ting Ting!)
    Web-->>User: Thông báo thanh toán thành công & Cung cấp mã QR Check-in
```

---

### 2. 🤝 Luồng Nghiệp vụ: Ghép đội thông minh & Chia tiền sân (Matchmaking & Split Bill - B1)

```mermaid
sequenceDiagram
    autonumber
    actor P1 as Người Tạo Kèo (Author)
    actor P2 as Người Tham Gia (Player 2)
    participant GW as Central API Gateway (5000)
    participant S1 as 1-Identity-Catalog (Port 5001)

    P1->>GW: POST /api/matchmaking (Tạo kèo: Sân 320k, cần 4 người)
    GW->>S1: Lưu bài đăng & Tự động tính tiền: 320k / 4 = 80k/người
    S1-->>P1: Kèo tạo thành công (Trạng thái: 'open', tác giả đã đóng 80k)

    P2->>GW: GET /api/matchmaking/recommendations/:userId
    GW->>S1: Tính điểm tương thích (ELO, Khoảng cách Haversine, Độ tuổi, Fair-play)
    S1-->>P2: Danh sách kèo phù hợp nhất (Sắp xếp theo điểm tương thích giảm dần)

    P2->>GW: POST /api/matchmaking/:id/join
    GW->>S1: Ghi nhận P2 tham gia (Tiền chia: 80,000đ, Trạng thái: 'unpaid')
    S1-->>P2: Tham gia thành công & Cập nhật số người hiện tại

    P1->>GW: GET /api/matchmaking/:id/split-bill
    GW->>S1: Tra cứu bảng phân bổ chi phí
    S1-->>P1: Bảng Split Bill: Tổng 320k, Đã thu 80k, Còn lại 240k, Chi tiết từng người
```

---

### 3. 📢 Luồng Nghiệp vụ: Đề xuất Voucher & Auto Marketing bằng Local LLM (B2)

```mermaid
flowchart TD
    Scan["1. AI Service quét dự báo nhu cầu (Demand Forecasting)"] --> Detect["Phát hiện khung giờ vắng khách (Occupancy < 30%)<br/>Ví dụ: 09:00 - 10:00 ngày thường"]
    Detect --> GenVoucher["Tự động đề xuất cấu hình Voucher kích cầu (Giảm 25%)"]
    GenVoucher --> LocalLLM["Local LLM (Ollama Qwen2.5 3B) soạn thảo Copywriting tiếng Việt hấp dẫn"]
    LocalLLM --> SaveDraft["Lưu chiến dịch ở trạng thái BẮT BUỘC: pending_approval"]
    
    SaveDraft --> AdminReview{"2. Quản trị viên (Admin) kiểm duyệt"}
    AdminReview -->|"Từ chối / Chỉnh sửa"| Cancel["Hủy chiến dịch hoặc yêu cầu sinh lại"]
    AdminReview -->|"Admin bấm Phê duyệt (RBAC Guard)"| Approve["POST /api/ai/marketing/campaigns/:id/approve"]
    
    Approve --> Active["3. Chuyển trạng thái sang approved_and_active"]
    Active --> SyncBooking["Tự động tạo mã khuyến mãi vào bảng Promotions của 2-Booking-Service"]
    SyncBooking --> Broadcast["Gửi thông báo ưu đãi vàng đến khách hàng!"]
```

---

### 4. 🚨 Luồng Nghiệp vụ: Phân tích đánh giá & Cảnh báo đỏ cơ sở vật chất (B3)

```mermaid
flowchart TD
    ReviewIn["Khách hàng gửi đánh giá nhận xét sau trận đấu"] --> Analyze["AI Service phân tích NLP đa chiều"]
    
    subgraph MultiTask["Phân tích Đa nhiệm"]
        Analyze --> Sentiment["1. Phân loại sắc thái: Tích cực / Tiêu cực / Góp ý"]
        Analyze --> Aspects["2. Trích xuất 3 khía cạnh: Vệ sinh / Ánh sáng / Mặt sân"]
    end
    
    Sentiment --> CheckNeg{"Có phải đánh giá Tiêu cực?"}
    Aspects --> CheckNeg
    
    CheckNeg -->|"Không (Tích cực / Góp ý)"| LogFeedback["Ghi nhận đánh giá & cảm ơn khách hàng"]
    CheckNeg -->|"Có (Phàn nàn sự cố)"| Grouping["Gom nhóm số lượng phản hồi tiêu cực theo (Sân, Khía cạnh)"]
    
    Grouping --> ThresholdCheck{"Số phàn nàn cùng khía cạnh >= Ngưỡng 3?"}
    ThresholdCheck -->|"Dưới ngưỡng (< 3)"| Warning["Ghi nhận mức CẢNH BÁO (WARNING)"]
    ThresholdCheck -->|"Đạt hoặc vượt ngưỡng (>= 3)"| CriticalAlert["🚨 KÍCH HOẠT CẢNH BÁO ĐỎ (CRITICAL_ALERT)!"]
    
    CriticalAlert --> Action["Tự động gửi thông báo khẩn cấp đến Chủ sân (Admin):<br/>'CẦN BẢO TRÌ GẤP: Mặt sân của sân #1 nhận 3 phản hồi tiêu cực liên tiếp!'"]
```

---

### 5. 🧑‍💼 Luồng Nghiệp vụ: Nhân viên quét mã QR Check-in (Single-Use Token)

```mermaid
flowchart TD
    CustomerArrives["Khách hàng xuất trình mã QR Check-in trên điện thoại"] --> StaffScan["Nhân viên dùng camera/máy quét quét mã QR"]
    StaffScan --> Gateway["Gửi yêu cầu POST /api/check-ins/scan qua Gateway"]
    Gateway --> BookingService["2-Booking-Service kiểm tra Token trong CSDL"]
    
    BookingService --> CheckValid{"Kiểm tra mã QR"}
    CheckValid -->|"Mã hợp lệ & is_used = 0"| Success["✅ ĐIỂM DANH THÀNH CÔNG!<br/>Cập nhật is_used = 1, used_at = Thời gian hiện tại.<br/>Bàn giao sân cho khách vào thi đấu."]
    CheckValid -->|"Mã đã quét trước đó is_used = 1"| Fraud["❌ CẢNH BÁO GIAN LẬN!<br/>Mã QR này đã từng được quét điểm danh.<br/>Từ chối cho vào sân!"]
    CheckValid -->|"Mã không tồn tại / Hết hạn"| Expired["❌ MÃ KHÔNG HỢP LỆ!<br/>Hướng dẫn khách kiểm tra lại đơn đặt."]
```

---

## 📊 Bảng tổng hợp API Hệ thống (Central API Gateway Port 5000)

| Nhóm Nghiệp vụ | Phương thức | Endpoint qua API Gateway (Port 5000) | Microservice Đích | Mô tả Chức năng | Phân quyền RBAC |
| :--- | :---: | :--- | :---: | :--- | :---: |
| **Hệ thống & Swagger** | `GET` | `/api/docs` & `/api/docs-json` | API Gateway | Tài liệu OpenAPI tương tác toàn hệ thống | Công khai |
| **Xác thực & Danh tính** | `POST` | `/api/auth/login` | 1-Identity | Đăng nhập hệ thống & Cấp phát JWT Bearer Token | Công khai |
| **Hồ sơ thể thao (B1)** | `GET` | `/api/users/:id/sport-profile` | 1-Identity | Tra cứu hồ sơ thể thao: ELO, Fair-play, vị trí, tuổi | User, Staff, Admin |
| **Hồ sơ thể thao (B1)** | `PUT` | `/api/users/:id/sport-profile` | 1-Identity | Cập nhật hồ sơ thể thao người dùng | Chính chủ, Admin |
| **Ghép đội (B1)** | `GET` | `/api/matchmaking` | 1-Identity | Lấy danh sách các bài đăng tìm đối thủ/ghép kèo | Công khai |
| **Gợi ý ghép đội (B1)** | `GET` | `/api/matchmaking/recommendations/:userId` | 1-Identity | Gợi ý ghép đội thông minh theo ELO & Haversine | User, Staff, Admin |
| **Tạo kèo & Chia tiền (B1)** | `POST` | `/api/matchmaking` | 1-Identity | Đăng tin tìm bạn chơi & Tự động tính tiền chia đều | User, Admin |
| **Tham gia kèo (B1)** | `POST` | `/api/matchmaking/:id/join` | 1-Identity | Tham gia vào kèo giao lưu thể thao | User, Admin |
| **Bảng chia tiền (B1)** | `GET` | `/api/matchmaking/:id/split-bill` | 1-Identity | Tra cứu bảng phân bổ chi phí tiền sân (Split Bill) | User, Staff, Admin |
| **Khóa giữ chỗ (Core)** | `POST` | `/api/booking-holds/hold` | 2-Booking | Khóa giữ chỗ 10 phút chống Double Booking | User, Staff, Admin |
| **Đơn đặt sân (Core)** | `POST` | `/api/bookings` | 2-Booking | Khởi tạo đơn đặt sân chính thức | User, Staff, Admin |
| **QR Check-in (Core)** | `POST` | `/api/check-ins/scan` | 2-Booking | Quét mã QR Check-in điểm danh 1 lần duy nhất | Staff, Admin |
| **Thanh toán VietQR** | `POST` | `/api/payment/generate-qr` | 3-Payment | Tạo mã VietQR Napas247 động theo giá đã khóa | User, Staff, Admin |
| **Webhook SePay** | `POST` | `/api/payment/sepay-webhook` | 3-Payment | Webhook đón biến động số dư ngân hàng Idempotent | Ngân hàng / SePay |
| **Trợ lý AI Agent** | `POST` | `/api/ai/chat` | 4-AI Service | Trò chuyện & ra lệnh đặt sân bằng tiếng Việt | Công khai |
| **Whisper STT (B2)** | `POST` | `/api/ai/stt/transcribe` | 4-AI Service | Chuyển giọng nói tiếng Việt thành văn bản cục bộ | Công khai |
| **Voice Booking (B2)** | `POST` | `/api/ai/stt/voice-booking` | 4-AI Service | Đặt sân bằng giọng nói nối thẳng vào AI Agent | Công khai |
| **Auto Marketing (B2)** | `POST` | `/api/ai/marketing/generate` | 4-AI Service | Quét giờ thấp điểm sinh Voucher & Marketing LLM | Hệ thống, Admin |
| **Duyệt Marketing (B2)** | `POST` | `/api/ai/marketing/campaigns/:id/approve` | 4-AI Service | Chủ sân duyệt chiến dịch và kích hoạt Voucher | Admin, Staff |
| **Phân tích đánh giá (B3)** | `POST` | `/api/ai/reviews/analyze` | 4-AI Service | Phân tích 3 sắc thái & 3 khía cạnh cơ sở vật chất | Công khai |
| **Chỉ số đánh giá (B3)** | `GET` | `/api/ai/reviews/evaluation-metrics` | 4-AI Service | Xuất Precision, Recall, F1 trên tập 100 mẫu | Công khai |
| **Cảnh báo cơ sở (B3)** | `GET` | `/api/ai/reviews/facility-alerts` | 4-AI Service | Cảnh báo đỏ bảo trì sân khi phản hồi tiêu cực $\ge 3$ | Admin, Staff |
| **Dashboard Tổng hợp** | `GET` | `/api/admin/dashboard/summary` | API Gateway | Tổng hợp số liệu từ cả 4 Microservices độc lập | Admin, Staff |
| **Xuất báo cáo đa định dạng** | `GET` | `/api/admin/dashboard/export-report/:tab` | API Gateway | Xuất báo cáo doanh thu & đặt sân (CSV, Excel, PDF) | Admin, Staff |

---

## 🧪 Hệ thống Kiểm thử Tự động & Nghiệm thu (Test Suites)

Toàn bộ hệ sinh thái **SPORTY** được trang bị đầy đủ các kịch bản kiểm thử tự động, kiểm thử tải và kiểm thử chịu lỗi tại thư mục `datasets-and-tests/`:

### 1. Kiểm thử đua slot 50 yêu cầu đồng thời (0% Double Booking)
```bash
node datasets-and-tests/automated-tests/run_concurrency_test.mjs
```
* **Kết quả**: Gửi 50 requests cùng một thời điểm trong 257ms $\rightarrow$ 1 thành công (HTTP 200), 49 bị từ chối xung đột (HTTP 409 Conflict), 0 lỗi máy chủ. Ngăn chặn 100% Double Booking.

### 2. Kiểm thử chịu lỗi phân tán & Message Broker RabbitMQ
```bash
node datasets-and-tests/automated-tests/run_fault_tolerance_test.mjs
```
* **Kết quả**: Vượt qua 3 kịch bản sự cố thực tế: Webhook SePay lặp (Idempotency), Khách hàng thanh toán muộn (Late Payment) và Dịch vụ tạm gián đoạn (DLX & Exponential Backoff Retry).

### 3. Kiểm thử tải REST API & Đồng bộ WebSocket thời gian thực
```bash
node datasets-and-tests/automated-tests/load_test_rest_websocket.js
```
* **Kết quả**: 100 requests (độ đồng thời 20) đạt **Throughput 574.7 RPS**, Tỷ lệ thành công 100%, độ trễ P50 25ms, P95 57ms; 10/10 WebSocket clients kết nối và đồng bộ sự kiện tức thì.

### 4. Đo lường hiệu năng suy luận AI trên GPU RTX 3050 Laptop
```bash
& "C:\Users\Admin\AppData\Local\Python\pythoncore-3.14-64\python.exe" datasets-and-tests/automated-tests/ai_benchmark_rtx3050.py
```
* **Kết quả**: Đo lường trên tập 100 câu lệnh tiếng Việt có nhãn: TTFT 115ms, TPS 38.6 tokens/s, VRAM 2.35 GB / 4.00 GB (58.7%), RAM 1.42 GB / 16.00 GB, Độ chính xác NLU đạt **97.0%** (vượt xa mục tiêu $\ge 85\%$).

### 5. Bộ Unit & Integration Tests cho 4 Microservices độc lập
```bash
node datasets-and-tests/unit-integration-tests/run_all_tests.mjs
```
* **Kết quả**: **23/23 tests PASS (100.0%)** xuyên suốt cả 4 services (Identity, Booking, Payment, AI) trong 3.71 giây.

### 6. Kiểm thử Giai đoạn 6: Dự báo nhu cầu & Định giá động
```bash
node datasets-and-tests/automated-tests/test_phase6_demand_pricing.mjs
```
* **Kết quả**: **47/47 tests PASS (100.0%)** kiểm tra tiền xử lý chuỗi thời gian, so sánh mô hình ML, dự báo khung giờ vàng, tích hợp thời tiết, bộ luật Rule Engine (sàn 60% - trần 110%) và RBAC phê duyệt bảng giá.

### 7. Kiểm thử Giai đoạn 7: Đấu nối Frontend & Dashboard Aggregator
```bash
node datasets-and-tests/automated-tests/test_phase7_frontend_integration.mjs
```
* **Kết quả**: **33/33 tests PASS (100.0%)** kiểm tra API Client, Socket.io qua Gateway, Dashboard Aggregator 4 services, đối soát tài chính và xuất file CSV/Excel/PDF.

### 8. Kiểm thử Giai đoạn 9: Các chức năng mở rộng Nhóm B (B1, B2, B3)
```bash
node datasets-and-tests/automated-tests/test_phase9_extensions.mjs
```
* **Kết quả**: **48/48 tests PASS (100.0%)** kiểm tra Ghép đội ELO & Haversine (B1), Local Whisper STT & Auto Marketing (B2), Phân tích đánh giá Precision/Recall/F1 100% & Cảnh báo đỏ cơ sở vật chất (B3).

---

## 🚀 Lộ trình Nâng cấp Giao diện Frontend (Frontend Upgrade Roadmap)

Hệ thống Backend Microservices, Trí tuệ nhân tạo (AI/ML) cục bộ và Central API Gateway tại Port 5000 đã hoàn tất **100% chức năng Nhóm A (Cốt lõi) và Nhóm B (Mở rộng)**. Nhằm chuyển hóa toàn bộ sức mạnh phân tán này lên giao diện tương tác người dùng (`frontend/`) một cách bài bản, an toàn và trực quan, lộ trình nâng cấp giao diện được chuẩn hóa thành **08 Phân hệ chiến lược (Phases F1 – F8)**:

### 🗺️ Sơ đồ Kiến trúc Điều hướng & Trải nghiệm Người dùng Nâng cấp

```mermaid
flowchart TD
    subgraph Portal["Cổng Người Dùng & Khách Hàng (Customer Experience)"]
        F1_UI["F1. Trang Ghép Đội & Kèo Giao Lưu<br/>(/matchmaking)"]
        F2_UI["F2. Widget Đặt Sân Bằng Giọng Nói<br/>(Local Whisper Mic UI)"]
        F7_UI["F7. Bong Bóng Trợ Lý AI Đặt Sân<br/>(Floating AI Chat Widget)"]
        F6_User["F6. Thẻ Vé & Mã QR Check-in<br/>(/profile/my-bookings)"]
        F1_Profile["F1. Hồ Sơ ELO & Thể Thao<br/>(/profile)"]
    end

    subgraph StaffPortal["Cổng Nhân Viên Điểm Danh (Staff Portal)"]
        F6_Staff["F6. Trình Quét Camera QR Check-in<br/>(/staff/qr-scanner)"]
    end

    subgraph AdminPortal["Cổng Quản Trị Trung Tâm (Admin Dashboard Hub)"]
        F3_UI["F3. Quản Trị Auto Marketing & Voucher<br/>(Tab Auto Marketing)"]
        F4_UI["F4. Giám Sát Cơ Sở Vật Chất & Phản Hồi AI<br/>(Tab Facility Alerts)"]
        F5_UI["F5. Bản Đồ Nhiệt Dự Báo & Định Giá Động<br/>(Tab Dynamic Pricing)"]
    end

    subgraph Gateway["Central API Gateway (Port 5000)"]
        GW["Định tuyến bảo mật, JWT RBAC & Rate Limiting"]
    end

    Portal --> GW
    StaffPortal --> GW
    AdminPortal --> GW

    subgraph BackendServices["Tầng 04 Microservices Độc Lập"]
        S1["1-Identity-Catalog Service (Port 5001)<br/>Hồ sơ ELO, Kèo ghép đội, Chia tiền"]
        S2["2-Booking Service (Port 5002)<br/>Giữ chỗ 10p, Khóa giá, QR Token 1 lần"]
        S3["3-Payment Service (Port 5003)<br/>VietQR động, Webhook SePay"]
        S4["4-AI Service (Port 5004)<br/>Local Whisper STT, Ollama LLM, ML Pricing"]
    end

    GW --> S1
    GW --> S2
    GW --> S3
    GW --> S4
```

---

### 📋 Chi tiết 08 Phân hệ Nâng cấp Frontend

#### 🤝 1. Phân hệ F1: Ghép đội Thông minh & Chia tiền sân Tự động (Smart Matchmaking & Split Bill UI - B1)
* **Vị trí tích hợp**: Thêm mục **"Ghép đội"** trên Navbar chính (`/matchmaking`) và mục **"Hồ sơ thể thao"** trong trang cá nhân (`/profile`).
* **Các thành phần giao diện (UI Components)**:
  * `MatchmakingList.jsx`: Hiển thị danh sách các bài đăng tìm đối thủ, có bộ lọc theo môn thể thao (Bóng đá, Cầu lông, Bóng rổ, Tennis), khu vực/chi nhánh và thời gian thi đấu.
  * `MatchmakingCard.jsx`: Thẻ hiển thị kèo đấu với thông tin chủ kèo, địa điểm sân, giờ đá, số slot còn trống và huy hiệu ELO yêu cầu.
  * `CreateMatchModal.jsx`: Modal cho phép người dùng đăng tin tìm bạn chơi, chọn sân đã đặt, đặt số người tối đa và nút gạt **"Bật chia đều tiền sân"** (`split_bill_enabled`).
  * `SplitBillModal.jsx`: Modal popup hiển thị bảng phân bổ chi phí chi tiết (ví dụ: Tổng 320.000đ $\div$ 4 người = 80.000đ/người), danh sách người tham gia và trạng thái đóng tiền.
  * `RecommendedMatchesWidget.jsx`: Khung gợi ý các kèo giao lưu phù hợp nhất với người dùng dựa trên thuật toán tích hợp ELO Rating, khoảng cách Haversine và điểm Fair-play.
  * `SportProfileTab.jsx`: Cho phép người dùng cập nhật môn thể thao yêu thích, vị trí sở trường (Tiền đạo, Thủ môn, Đánh đơn, Đánh đôi), độ tuổi và tự động đồng bộ điểm ELO.
* **REST API kết nối qua Gateway**:
  * `GET /api/matchmaking`
  * `POST /api/matchmaking`
  * `POST /api/matchmaking/:id/join`
  * `GET /api/matchmaking/:id/split-bill`
  * `GET /api/matchmaking/recommendations/:userId`
  * `GET /api/matchmaking/profile/:userId` & `PUT /api/matchmaking/profile/:userId`

---

#### 🎙️ 2. Phân hệ F2: Đặt sân bằng Giọng nói Tiếng Việt Cục bộ (Local Whisper Voice Booking Widget - B2)
* **Vị trí tích hợp**: Nút Micro nổi bật tại thanh tìm kiếm trang chủ (`/`), trang danh sách sân (`/fields`) và tích hợp trong cửa sổ Trợ lý AI.
* **Các thành phần giao diện (UI Components)**:
  * `VoiceBookingButton.jsx`: Nút kích hoạt thu âm một chạm sử dụng Web Audio API (MediaRecorder) thu giọng nói người dùng với định dạng `.webm`/`.wav`.
  * `AudioWaveformVisualizer.jsx`: Hiệu ứng sóng âm thanh động phát sáng neon khi người dùng đang nói để tăng trải nghiệm thị giác.
  * `VoiceBookingConfirmModal.jsx`: Hộp thoại xem trước kết quả sau khi Local Whisper STT chuyển đổi giọng nói thành văn bản tiếng Việt và LLM trích xuất thực thể (Môn, Chi nhánh, Khung giờ, Ngày). Người dùng chỉ cần bấm nút *"Xác nhận giữ sân"* để chuyển tiếp thanh toán an toàn.
* **REST API kết nối qua Gateway**:
  * `POST /api/ai/stt/transcribe` (Whisper xử lý giọng nói cục bộ < 300ms)
  * `POST /api/ai/stt/voice-booking` (Nối trực tiếp giọng nói vào AI Agent)

---

#### 📢 3. Phân hệ F3: Quản trị Tiếp thị Tự động & Phê duyệt Voucher AI (Auto Marketing Admin Panel - B2)
* **Vị trí tích hợp**: Thêm Tab mới **"Auto Marketing AI"** trên thanh Sidebar của Dashboard Quản trị viên (`/dashboard`).
* **Các thành phần giao diện (UI Components)**:
  * `TabMarketingCampaigns.jsx`: Danh sách các chiến dịch tiếp thị được AI tự động đề xuất dựa trên phân tích các khung giờ vắng khách (giờ thấp điểm).
  * `CampaignCard.jsx`: Thẻ hiển thị chi tiết chiến dịch gồm: Tên chiến dịch, Chi nhánh mục tiêu, Khung giờ thấp điểm, Tỷ lệ giảm giá đề xuất (Voucher 20% - 30%), Nội dung bài viết do Local LLM soạn thảo bằng tiếng Việt lôi cuốn và trạng thái kiểm duyệt (`pending_approval` / `approved_and_active`).
  * `CampaignApprovalModal.jsx`: Cho phép Admin chỉnh sửa nhanh câu từ tiếp thị, điều chỉnh tỷ lệ chiết khấu voucher, và bấm nút *"Phê duyệt & Phát hành"* hoặc *"Hủy chiến dịch"*.
  * `VoucherBroadcastSummary.jsx`: Biểu đồ thống kê số lượng voucher đã phát hành và tỷ lệ chuyển đổi lấp đầy giờ trống sau chiến dịch.
* **REST API kết nối qua Gateway**:
  * `POST /api/ai/marketing/generate`
  * `GET /api/ai/marketing/campaigns`
  * `PUT /api/ai/marketing/campaigns/:id/approve`

---

#### 🚨 4. Phân hệ F4: Trung tâm Giám sát Cơ sở vật chất & Phân tích Đánh giá (Review Sentiment & Facility Alert - B3)
* **Vị trí tích hợp**: Thêm Tab **"Cơ sở vật chất & Đánh giá"** trong Dashboard Quản trị và Form gửi đánh giá sau trận đấu trên trang người dùng.
* **Các thành phần giao diện (UI Components)**:
  * `FacilityAlertsBanner.jsx`: Thanh thông báo khẩn cấp màu đỏ nhấp nháy ở đầu Dashboard khi phát hiện cảnh báo đỏ (`CRITICAL_ALERT` - ví dụ: Sân thi đấu nhận $\ge 3$ phàn nàn liên tiếp về cùng một khía cạnh).
  * `SentimentAspectChart.jsx`: Biểu đồ cột chồng và biểu đồ Radar phân tích tỷ lệ hài lòng của khách hàng theo 3 khía cạnh: **Vệ sinh**, **Ánh sáng** và **Mặt sân** cho từng chi nhánh.
  * `ReviewTimelineTable.jsx`: Bảng lịch sử đánh giá của khách hàng, gắn nhãn sắc thái tự động bằng AI (Xanh: Tích cực, Đỏ: Tiêu cực, Vàng: Góp ý) kèm trích xuất chính xác khía cạnh được nhắc đến.
  * `PostMatchReviewModal.jsx`: Modal popup gửi đánh giá sau khi hoàn thành trận đấu, hỗ trợ khách hàng chấm sao và gắn tag nhanh khía cạnh.
* **REST API kết nối qua Gateway**:
  * `POST /api/ai/reviews/analyze`
  * `GET /api/ai/reviews/facility-alerts`
  * `GET /api/ai/reviews/evaluation-metrics`

---

#### 📈 5. Phân hệ F5: Bản đồ Nhiệt Dự báo Nhu cầu & Định giá Động (ML Demand Heatmap & Dynamic Pricing - A3)
* **Vị trí tích hợp**: Thêm Tab **"Dự báo & Định giá AI"** trong Dashboard Admin và hiển thị nhãn giá linh hoạt trên trang chọn sân của khách hàng.
* **Các thành phần giao diện (UI Components)**:
  * `DemandForecastHeatmap.jsx`: Bản đồ nhiệt hiển thị tỷ lệ lấp đầy sân dự báo 7 ngày trong tuần từ 06:00 đến 23:00, trực quan hóa các khung giờ cao điểm (màu đỏ cam) và thấp điểm (màu xanh lá).
  * `DynamicPricingRuleConfig.jsx`: Giao diện cấu hình bộ luật giá (Rule Engine) cho phép Admin bật/tắt định giá tự động, thiết lập mức giá sàn (an toàn tối thiểu 60%) và giá trần (tối đa 110%).
  * `FlexiblePriceBadge.jsx`: Huy hiệu hiển thị giá thông minh trên lịch đặt sân của khách hàng (ví dụ: nhãn *"🔥 Khung giờ vàng"* hoặc *"🏷️ Ưu đãi giờ thấp điểm -20%"*).
* **REST API kết nối qua Gateway**:
  * `POST /api/ai/demand-forecast`
  * `POST /api/ai/dynamic-pricing/recommend`
  * `POST /api/ai/dynamic-pricing/apply`

---

#### 📱 6. Phân hệ F6: Quét mã QR Check-in Điểm danh Sân (Single-Use QR Scanner & Customer Ticket - A2)
* **Vị trí tích hợp**: Trang vé đặt sân của khách hàng (`/profile/bookings`) và trang quét điểm danh của nhân viên quản lý sân (`/staff/check-in`).
* **Các thành phần giao diện (UI Components)**:
  * `CustomerQRCodeTicket.jsx`: Thẻ hiển thị mã QR check-in động có hiệu lực 1 lần duy nhất, mã hóa token bảo mật, kèm đồng hồ đếm ngược thời gian hết hạn và nút tải ảnh QR về điện thoại.
  * `StaffCameraScanner.jsx`: Giao diện dành riêng cho nhân viên sân sử dụng Camera điện thoại hoặc máy quét mã vạch để điểm danh khách vào sân siêu tốc (< 1 giây).
  * `ScanResultFeedbackModal.jsx`: Hộp thoại phản hồi âm thanh và hình ảnh tức thì khi quét:
    * ✅ **Xanh lá**: Điểm danh hợp lệ $\rightarrow$ hiển thị tên khách, số sân, giờ đá và cập nhật `is_used = 1`.
    * ❌ **Đỏ cảnh báo**: Phát hiện mã QR đã từng được quét trước đó hoặc mã giả mạo/hết hạn $\rightarrow$ từ chối vào sân.
* **REST API kết nối qua Gateway**:
  * `GET /api/bookings/:id/checkin-qr`
  * `POST /api/check-ins/scan`

---

#### 🤖 7. Phân hệ F7: Bong bóng Trợ lý AI Đặt sân Cục bộ (Floating AI Booking Chat Widget - A1)
* **Vị trí tích hợp**: Bong bóng chat tròn cố định ở góc dưới bên phải màn hình (toàn bộ các trang công khai).
* **Các thành phần giao diện (UI Components)**:
  * `FloatingChatButton.jsx`: Biểu tượng trợ lý AI bóng đá phát sáng kèm badge chào đón người dùng.
  * `ChatWindowModal.jsx`: Cửa sổ hội thoại hiện đại hỗ trợ định dạng tin nhắn Markdown, thời gian thực và các nút gợi ý nhanh (*"Tìm sân bóng 7 người tối nay"*, *"Có sân cầu lông nào trống lúc 18h không?"*).
  * `BookingPreviewCardInChat.jsx`: Thẻ đặt sân trực quan xuất hiện ngay trong dòng chat khi AI Agent tìm được sân phù hợp, có nút *"Xác nhận & Giữ chỗ ngay"* mà không cần rời trang.
* **REST API kết nối qua Gateway**:
  * `POST /api/ai/chat` (Hội thoại tự nhiên qua FastAPI + Ollama Qwen2.5 3B cục bộ)

---

#### ⚡ 8. Phân hệ F8: Ứng dụng Web Tiến bộ (PWA) & Trải nghiệm Đa nền tảng
* **Vị trí tích hợp**: Tầng gốc ứng dụng (`frontend/public/` & `frontend/src/service-worker.js`).
* **Các chức năng nâng cấp**:
  * `manifest.json`: Cấu hình biểu tượng ứng dụng, tên ngắn "SPORTY", màu chủ đạo theme để người dùng có thể bấm **"Thêm vào Màn hình chính" (Add to Home Screen)** trên iOS và Android như một Native App thực thụ.
  * `Service Worker Caching`: Tự động lưu cache giao diện tĩnh, đảm bảo ứng dụng tải trong nháy mắt (< 0.5s) ngay cả khi mạng chập chờn.
  * `Push Notification Client`: Nhận thông báo thời gian thực qua WebSocket/Socket.io khi có người tham gia kèo ghép đội, khi đơn đặt sân được xác nhận hoặc khi ngân hàng hoàn tất thanh toán.

---

### 📊 Ma trận Định tuyến Màn hình (Route Matrix) & Phân quyền Truy cập

| Mã Phân Hệ | Đường dẫn Route | Tên Component Chính | Đối tượng Sử dụng | Tích hợp Thanh Điều hướng |
| :---: | :--- | :--- | :---: | :--- |
| **F1** | `/matchmaking` | `MatchmakingPage.jsx` | Khách, Thành viên, Admin | Thêm nút **"Ghép Đội"** trên Navbar chính |
| **F1** | `/profile` (Tab Sport) | `SportProfileTab.jsx` | Thành viên đăng nhập | Tích hợp vào trang Hồ sơ cá nhân hiện có |
| **F2** | `/` & `/fields` | `VoiceBookingButton.jsx` | Mọi người dùng | Đặt tại ô tìm kiếm sân và trong cửa sổ Chatbot |
| **F3** | `/dashboard` (Tab Marketing) | `TabMarketing.jsx` | Quản trị viên (Admin) | Thêm Tab **"Auto Marketing AI"** vào Sidebar Dashboard |
| **F4** | `/dashboard` (Tab Alerts) | `TabFacilityAlerts.jsx` | Admin, Staff | Thêm Tab **"Cảnh báo Cơ sở vật chất"** vào Sidebar |
| **F5** | `/dashboard` (Tab Pricing) | `TabDynamicPricing.jsx` | Quản trị viên (Admin) | Thêm Tab **"Dự báo & Định giá AI"** vào Sidebar |
| **F6** | `/profile/bookings` | `CustomerQRCodeTicket.jsx`| Khách hàng đã đặt sân | Nút **"Xem mã QR"** trong danh sách đơn đặt sân |
| **F6** | `/staff/scan` | `StaffCameraScanner.jsx` | Nhân viên sân (Staff, Admin)| Thêm nút **"Quét QR Check-in"** trên thanh Topbar |
| **F7** | Toàn bộ ứng dụng | `FloatingChatWidget.jsx` | Mọi khách truy cập web | Nổi ở góc dưới bên phải màn hình (Bottom-Right) |
| **F8** | Toàn bộ ứng dụng | `PwaInstallPrompt.jsx` | Người dùng di động | Banner gợi ý cài đặt ứng dụng lên màn hình chính |

---

## 👥 Giao lưu, Phản hồi & Đóng góp

Dự án luôn hoan nghênh những ý kiến đóng góp, phản hồi hoặc phát hiện lỗi để ngày càng hoàn thiện hơn:

* **Báo lỗi & Đề xuất tính năng mới**: Nếu bạn phát hiện bất kỳ lỗi nào trong quá trình cài đặt hoặc sử dụng, vui lòng mở một [GitHub Issue](https://github.com/minhsang27zz/Sports_Booking/issues).
* **Đóng góp mã nguồn**: Bạn có thể Fork dự án, tạo nhánh tính năng mới và gửi một [Pull Request](https://github.com/minhsang27zz/Sports_Booking/pulls).
* **Tác giả & Liên hệ**:
  - Họ và tên: **Trương Minh Sang**
  - Email: `minhsang27032005@gmail.com`
  - GitHub: [@minhsang27zz](https://github.com/minhsang27zz)
  - Dự án: **SPORTY - Sports Booking & Smart Management Microservices System**

---

<p align="center">
  ⭐ Nếu bạn thấy dự án này hữu ích, đừng quên <b>tặng 1 sao (Star)</b> cho repository để tiếp thêm động lực phát triển nhé! Cảm ơn bạn rất nhiều! ⭐
</p>
