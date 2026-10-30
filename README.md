# 🏟️ SPORTY - Hệ Thống Đặt Sân Thể Thao & Quản Trị Thông Minh (Microservices & Local AI)

<p align="center">
  <img src="https://img.shields.io/badge/Architecture-Microservices-6366f1?style=for-the-badge&logo=microgen" alt="Architecture" />
  <img src="https://img.shields.io/badge/Backend-NestJS%20%7C%20FastAPI-e0234e?style=for-the-badge&logo=nestjs" alt="Backend" />
  <img src="https://img.shields.io/badge/Frontend-React%20%2B%20Vite%20%2B%20Tailwind-38bdf8?style=for-the-badge&logo=react" alt="Frontend" />
  <img src="https://img.shields.io/badge/Database-MSSQL%20Server%202022-cc292b?style=for-the-badge&logo=microsoftsqlserver" alt="Database" />
  <img src="https://img.shields.io/badge/Broker-RabbitMQ-ff6600?style=for-the-badge&logo=rabbitmq" alt="RabbitMQ" />
  <img src="https://img.shields.io/badge/Local%20AI-Ollama%20LLM-10b981?style=for-the-badge&logo=ollama" alt="Local AI" />
  <img src="https://img.shields.io/badge/Docker-Compose%20Ready-2496ed?style=for-the-badge&logo=docker" alt="Docker" />
</p>

---

## ✍️ Lời mở đầu

Chào mừng bạn đến với kho lưu trữ mã nguồn của **SPORTY**! 

Hệ thống đặt sân thể thao truyền thống thường gặp phải những vấn đề nan giải: **xung đột đặt trùng khung giờ (race condition)** vào giờ cao điểm, **thao tác thanh toán thủ công** chậm trễ, và **thiếu công cụ dự báo** dẫn đến tình trạng sân trống lãng phí lúc thấp điểm nhưng quá tải lúc cao điểm.

Dự án **SPORTY** được xây dựng với mục tiêu mang đến một giải pháp chuẩn mực từ lý thuyết đến thực chiến:
- Được chuyển đổi hoàn toàn từ kiến trúc nguyên khối (Monolith) sang **Kiến trúc Vi dịch vụ (Microservices)** độc lập dữ liệu (**Database-per-Service**).
- Sử dụng **RabbitMQ** để xử lý luồng sự kiện bất đồng bộ, đảm bảo tính nhất quán cuối cùng (**Eventual Consistency**).
- Tích hợp **Trí tuệ Nhân tạo Cục bộ (Local AI LLM)** kết hợp Machine Learning dự báo nhu cầu đặt sân và định giá động, chạy hoàn toàn nội bộ trên phần cứng máy trạm không tốn chi phí API đám mây.

> 💡 **Triết lý của dự án**: Đơn giản, rõ ràng, trực quan và dễ tiếp cận. Bất kể bạn là sinh viên đang làm đồ án hay kỹ sư muốn tham khảo mô hình Microservices thực tế, bạn đều có thể dễ dàng khởi chạy và hiểu toàn bộ luồng hoạt động của hệ thống ngay từ những bước đầu tiên.

---

## 🔗 Giới thiệu dự án

### 🌐 Địa chỉ dự án & Các đường dẫn truy cập

Khi hệ thống được khởi chạy cục bộ (Localhost), bạn có thể truy cập các thành phần qua các địa chỉ sau:

* **Trang chủ Web Khách hàng & Quản trị**: [http://localhost:5173](http://localhost:5173) (hoặc [http://localhost](http://localhost))
* **Cổng API Gateway Tập trung**: [http://localhost:5000](http://localhost:5000)
* **Tài liệu Swagger OpenAPI toàn hệ thống**: [http://localhost:5000/api/docs](http://localhost:5000/api/docs)
* **RabbitMQ Management Dashboard**: [http://localhost:15672](http://localhost:15672) *(Tài khoản: `guest` / Mật khẩu: `guest`)*
* **Kho lưu trữ GitHub chính thức**: [https://github.com/minhsang27zz/Sports_Booking](https://github.com/minhsang27zz/Sports_Booking)

> ⚠️ *Mẹo nhỏ*: Nếu giao diện web không hiển thị đúng dữ liệu mới nhất, hãy thử nhấn tổ hợp phím **`Ctrl + F5`** để xóa cache trình duyệt, hoặc kiểm tra xem cổng 5000 (API Gateway) đã sẵn sàng hoạt động hay chưa.

---

### 🎯 Mục đích & Giá trị của dự án

1. **Giải quyết bài toán đặt sân thực tế**:
   - Khóa giữ chỗ tự động trong **10 phút (Holding Lock)** qua bộ nhớ đệm và hàng đợi, giải quyết triệt để tranh chấp khi 50+ khách hàng cùng click đặt một sân vào một khung giờ.
   - Tự động sinh mã thanh toán **VietQR Napas247** động kèm webhook SePay xác thực giao dịch ngân hàng theo thời gian thực (24/7).
   - Điểm danh vào sân bằng **Mã QR Check-in** tiện lợi cho nhân viên cơ sở.
   - Hỗ trợ **Ghép đội thể thao (Matchmaking)** giúp khách hàng dễ dàng tìm đồng đội chơi bóng đá, cầu lông, tennis, bóng rổ.

2. **Dự án mẫu thực chiến về Kiến trúc Vi dịch vụ (Microservices Blueprint)**:
   - Chuẩn hóa giao tiếp giữa các dịch vụ qua **Central API Gateway** với cơ chế xác thực JWT RBAC và Rate Limiting.
   - Tách biệt hoàn toàn 4 dịch vụ nghiệp vụ với cơ sở dữ liệu riêng biệt (**Database-per-Service**), loại bỏ 100% ràng buộc khóa ngoại chéo giữa các database.
   - Giao tiếp bất đồng bộ bền vững qua hàng đợi tin nhắn **RabbitMQ (Topic Exchange)**.

3. **Ứng dụng Trí tuệ Nhân tạo Thiết thực (Local AI & Machine Learning)**:
   - Trợ lý thông minh **Booking Agent** sử dụng mô hình ngôn ngữ lớn (Ollama LLM) hiểu câu lệnh tiếng Việt tự nhiên, tự động trích xuất ý định và gợi ý sân trống.
   - Mô hình học máy chuỗi thời gian (**Random Forest Regressor** & **Linear Regression Baseline**) dự báo tỷ lệ lấp đầy sân dựa trên lịch sử, thời tiết và ngày lễ.
   - Cơ chế **Định giá động (Dynamic Pricing Engine)** tự động điều chỉnh giá linh hoạt có kiểm soát (sàn 60% - trần 110%) để tối ưu hóa công suất khai thác sân.

---

### 📚 Tài liệu tham khảo liên quan

Nếu bạn muốn tìm hiểu sâu hơn về kiến trúc kỹ thuật và kết quả đo đạc khoa học dữ liệu, vui lòng tham khảo các tài liệu chi tiết sau:

* 📐 **[Tài liệu Thiết kế Kiến trúc Microservices](docs/microservices-architecture.md)**: Chi tiết cấu trúc phân rã dịch vụ, sơ đồ lớp mạng, bảng phân chia Database-per-Service và nguyên lý hoạt động của API Gateway.
* 📊 **[Báo cáo Khoa học Dữ liệu & So sánh Mô hình Học máy](docs/model-comparison-report.md)**: Thống kê định lượng MAE, RMSE, WAPE trên 18.360 bản ghi chuỗi thời gian và đánh giá tác động doanh thu của bộ luật định giá động.
* 💳 **[Hướng dẫn Kiểm thử Tích hợp Webhook SePay & VietQR](docs/webhook-local-testing-guide.md)**: Kịch bản giả lập biến động số dư ngân hàng và đối soát thanh toán tự động trên môi trường phát triển cục bộ.
* 🧪 **[Tài liệu Bộ dữ liệu & Kịch bản Kiểm thử](datasets-and-tests/README.md)**: Hướng dẫn chạy các kịch bản kiểm thử tải, kiểm thử đồng thời 50 holds và đo lường độ trễ suy luận AI trên GPU RTX 3050 Laptop.
* 🔄 **[Tập hợp Sơ đồ Trình tự Nghiệp vụ (Sequence Diagrams)](docs/sequence-diagrams/README.md)**: Bộ sưu tập 4 sơ đồ tuần tự chi tiết về AI Agent, Holding Lock, Thanh toán VietQR và Quét mã QR Check-in.

---

## 📂 Cấu trúc Cây Thư mục Dự án (Project Directory Tree)

Dưới đây là sơ đồ cấu trúc thư mục toàn diện của hệ thống **SPORTY**, phân bổ theo đúng tiêu chuẩn thiết kế Microservices độc lập:

```plaintext
Sports_Booking/
├── 🌐 api-gateway/                      # Cổng API Gateway tập trung (NestJS / TypeScript, Port 5000)
│   ├── src/
│   │   ├── auth/                        # JWT Guard, RBAC Middleware (Role: Admin / Staff / Customer)
│   │   ├── proxy/                       # Bộ chuyển tiếp Reverse Proxy định tuyến tới các Microservices
│   │   ├── rate-limiter/                # Giới hạn tần suất gọi API (Rate Limiting) chống tấn công DoS
│   │   ├── app.module.ts                # Module điều phối và kết nối mạng nội bộ
│   │   └── main.ts                      # Điểm khởi chạy cổng 5000, tích hợp Swagger OpenAPI tập trung
│   ├── Dockerfile                       # Container đóng gói API Gateway
│   └── package.json
│
├── 💻 frontend/                         # Giao diện Web SPA Đa nền tảng (React 18 + Vite + Tailwind CSS + Bootstrap 5)
│   ├── src/
│   │   ├── components/                  # Các UI Components tái sử dụng & Tương thích Mobile
│   │   │   ├── Navbar.jsx               # Thanh điều hướng thích ứng (Mobile Drawer, User Profile Dropdown)
│   │   │   ├── BookingModal.jsx         # Hộp thoại chọn slot giờ & giữ chỗ thời gian thực (Holding Lock)
│   │   │   └── Admin/                   # Khu vực giao diện dành riêng cho Ban Quản trị & Nhân viên
│   │   │       ├── AdminLayout.jsx      # Bố cục trang quản trị với Sidebar thu gọn linh hoạt trên Mobile
│   │   │       ├── TabBookings.jsx      # Quản lý duyệt, hủy và theo dõi lịch đặt sân
│   │   │       ├── TabFields.jsx        # Quản lý danh sách sân bóng (Thêm / Sửa / Khóa sân)
│   │   │       ├── TabBranches.jsx      # Quản lý danh mục các chi nhánh cơ sở
│   │   │       ├── TabStaff.jsx         # Quản lý tài khoản nhân viên & phân công chi nhánh
│   │   │       ├── TabUsers.jsx         # Quản trị danh sách khách hàng thành viên
│   │   │       ├── TabReports.jsx       # Bộ lọc & Xuất báo cáo tài chính (Excel, PDF, CSV)
│   │   │       ├── ProfileModal.jsx     # Hộp thoại cập nhật hồ sơ cá nhân của Admin/Staff
│   │   │       └── reports/             # 9 phân hệ báo cáo chuyên sâu (Doanh thu, Lượt đặt, Chi nhánh,...)
│   │   ├── context/                     # Quản lý trạng thái toàn cục (ThemeContext, LanguageContext)
│   │   ├── pages/                       # Các trang màn hình chính của ứng dụng
│   │   │   ├── Home.jsx                 # Trang chủ giới thiệu & Hero Section sống động
│   │   │   ├── FieldList.jsx            # Danh sách sân thể thao (Bóng đá, Bóng rổ, Tennis, Cầu lông)
│   │   │   ├── Auth.jsx                 # Đăng nhập / Đăng ký tài khoản hệ thống
│   │   │   ├── Payment.jsx              # Thanh toán VietQR Napas247 & đồng hồ đếm ngược giao dịch
│   │   │   ├── Profile.jsx              # Hồ sơ cá nhân, lịch sử đơn đặt, mã QR check-in & bảo mật 2FA
│   │   │   ├── Contact.jsx              # Bản đồ vị trí chi nhánh & Hotline liên hệ
│   │   │   └── Dashboard.jsx            # Bảng điều khiển trung tâm với biểu đồ trực quan Recharts
│   │   ├── services/                    # Tầng giao tiếp mạng (Axios Client, WebSocket Socket.io)
│   │   ├── utils/                       # Bộ từ điển đa ngôn ngữ (Tiếng Việt / English)
│   │   ├── index.css                    # Hệ thống CSS Neon Glassmorphism & Tương thích 100% Mobile
│   │   └── App.jsx                      # Định tuyến React Router DOM & Điều khiển Slider nền
│   └── package.json
│
├── ⚙️ services/                         # Kiến trúc 4 Vi dịch vụ độc lập dữ liệu (Database-per-Service)
│   ├── 1-identity-catalog-service/      # Dịch vụ Quản lý Danh tính & Danh mục Sân (NestJS, Port 5001)
│   │   ├── src/
│   │   │   ├── database/                # identity_catalog_schema.sql (CSDL: sporty_identity_catalog_db)
│   │   │   └── modules/                 # Module Auth, Users, Roles, Branches, Fields, Pricing
│   │   ├── Dockerfile
│   │   └── package.json
│   │
│   ├── 2-booking-service/               # Dịch vụ Quản lý Đặt sân & Giữ chỗ (NestJS, Port 5002)
│   │   ├── src/
│   │   │   ├── booking-holds/           # Cơ chế khóa giữ chỗ tạm thời (Holding Lock 10 phút)
│   │   │   ├── bookings/                # Xử lý đơn đặt sân, trạng thái đơn & đồng bộ
│   │   │   ├── check-ins/               # Quản lý Token & Quét mã QR Check-in 1 lần (Single-use)
│   │   │   ├── gateways/                # WebSocket Gateway (Socket.io) cập nhật trạng thái sân trực tiếp
│   │   │   ├── messaging/               # RabbitMQ Consumer/Publisher lắng nghe sự kiện thanh toán
│   │   │   └── database/                # booking_schema.sql (CSDL: sporty_booking_db)
│   │   ├── Dockerfile
│   │   └── package.json
│   │
│   ├── 3-payment-service/               # Dịch vụ Thanh toán & Đối soát Ngân hàng (NestJS, Port 5003)
│   │   ├── src/
│   │   │   ├── vietqr/                  # Tạo mã VietQR chuẩn Napas247 động theo đơn đặt
│   │   │   ├── sepay-webhook/           # Webhook đón nhận biến động số dư ngân hàng thời gian thực
│   │   │   ├── reconciliation/          # Tự động khớp lệnh giao dịch & Idempotent check
│   │   │   ├── messaging/               # Bắn sự kiện payment.confirmed vào RabbitMQ Topic Exchange
│   │   │   └── database/                # payment_schema.sql (CSDL: sporty_payment_db)
│   │   ├── Dockerfile
│   │   └── package.json
│   │
│   └── 4-ai-service/                    # Dịch vụ Trí tuệ Nhân tạo Cục bộ & Định giá Động (FastAPI Python, Port 5004)
│       ├── app/
│       │   ├── booking_agent/           # Trợ lý AI Ollama LLM hiểu ngôn ngữ tự nhiên tiếng Việt
│       │   ├── demand_forecasting/      # Mô hình hồi quy Random Forest dự báo nhu cầu đặt sân
│       │   ├── dynamic_pricing/         # Công cụ tính toán giá động linh hoạt (sàn 60% - trần 110%)
│       │   ├── extensions/              # Mô-đun ghép đội thể thao thông minh (Matchmaking)
│       │   ├── database/                # ai_pricing_schema.sql (CSDL: sporty_ai_db)
│       │   └── main.py                  # API endpoints FastAPI & Swagger Docs
│       ├── Dockerfile
│       └── requirements.txt
│
├── 📊 datasets-and-tests/               # Dữ liệu huấn luyện AI & Bộ kịch bản kiểm thử tự động
│   ├── automated-tests/                 # Test đua slot 50 holds, test chịu lỗi RabbitMQ, test GPU RTX 3050
│   ├── time-series-training-data/       # 18.360 dòng dữ liệu chuỗi thời gian huấn luyện mô hình ML
│   └── unit-integration-tests/          # Kịch bản kiểm thử tích hợp toàn bộ các dịch vụ
│
├── 📖 docs/                             # Tài liệu kỹ thuật chuyên sâu & Báo cáo khoa học
│   ├── sequence-diagrams/               # 4 sơ đồ trình tự chuẩn Mermaid (AI, Holding, Payment, Check-in)
│   ├── microservices-architecture.md    # Tài liệu kiến trúc phân rã dịch vụ & Lớp mạng
│   ├── model-comparison-report.md       # Báo cáo so sánh mô hình ML (Random Forest vs Linear Regression)
│   └── webhook-local-testing-guide.md   # Hướng dẫn kiểm thử giả lập Webhook SePay ngân hàng
│
├── 📜 scripts/                          # Kịch bản hỗ trợ kiểm thử giai đoạn & di chuyển dữ liệu
│   ├── test_phase4_payment.mjs          # Script kiểm thử luồng thanh toán VietQR & Webhook
│   ├── test_phase5_ai_agent.mjs         # Script kiểm thử độ trễ & khả năng trích xuất ý định của AI
│   └── test_phase8_acceptance.mjs       # Kịch bản nghiệm thu tổng thể hệ thống (Acceptance Testing)
│
├── 🐳 docker-compose.yml                # File cấu hình triển khai 9 container đồng bộ
├── ⚡ run.mjs / run.bat / run.ps1        # Trình điều phối 1-Click chạy toàn bộ hệ thống trên môi trường local
├── 📦 package.json                      # Quản lý phụ thuộc và lệnh thực thi tại thư mục gốc
└── 📄 README.md                         # Tài liệu hướng dẫn tổng quan toàn dự án
```

---

## 🚀 Hướng dẫn cài đặt & Sử dụng (Từng bước chi tiết)

Bạn có thể đưa toàn bộ hệ thống lên chạy chỉ trong vài phút thông qua các bước đơn giản sau:

### 1. Chuẩn bị môi trường (Prerequisites)

Hãy đảm bảo máy tính của bạn đã cài đặt các công cụ sau:
- **Node.js** phiên bản 18.x hoặc 20.x trở lên ([Tải tại đây](https://nodejs.org/))
- **Python** phiên bản 3.10 hoặc 3.11 ([Tải tại đây](https://www.python.org/))
- **Microsoft SQL Server 2022** (hoặc chạy qua Docker)
- *(Tùy chọn cho AI)*: **Ollama** ([Tải tại đây](https://ollama.com/)) với mô hình `qwen2.5:3b` hoặc `llama3`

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

> File `.env` mặc định đã được cấu hình sẵn các tham số chuẩn cho localhost (kết nối SQL Server `sa` / `Sporty@2026StrongPass`, RabbitMQ, và API Gateway).

---

### 3. Khởi tạo Cơ sở Dữ liệu

Hệ thống sử dụng **4 cơ sở dữ liệu độc lập** trên SQL Server. Mở SQL Server Management Studio (SSMS) hoặc công cụ quản trị SQL của bạn và chạy lần lượt 4 file schema:

1. `services/1-identity-catalog-service/src/database/identity_catalog_schema.sql` *(Tạo `sporty_identity_catalog_db`)*
2. `services/2-booking-service/src/database/booking_schema.sql` *(Tạo `sporty_booking_db`)*
3. `services/3-payment-service/src/database/payment_schema.sql` *(Tạo `sporty_payment_db`)*
4. `services/4-ai-service/app/database/ai_pricing_schema.sql` *(Tạo `sporty_ai_db`)*

---

### 4. Khởi chạy hệ sinh thái

Bạn có thể lựa chọn 1 trong 2 phương án khởi chạy dưới đây:

#### 🟢 Cách 1: Khởi chạy 1-Click bằng Terminal Runner (Khuyên dùng cho máy cá nhân)

Hệ thống tích hợp sẵn file điều phối **`run.mjs`**, giúp bạn chạy đồng bộ toàn bộ 6 dịch vụ chỉ trong **1 cửa sổ duy nhất**:

```bash
# Cài đặt phụ thuộc thư mục gốc (nếu lần đầu chạy)
npm install

# Khởi chạy toàn bộ hệ thống
node run.mjs
```
> *(Hoặc trên Windows, bạn chỉ cần click đúp vào file **`run.bat`** hoặc chạy **`.\run.ps1`**).*

Khi muốn dừng toàn bộ các dịch vụ, bạn chỉ cần nhấn **`Ctrl + C`**, script sẽ tự động giải phóng toàn bộ tiến trình con và cổng mạng an toàn.

#### 🐳 Cách 2: Triển khai bằng Docker Compose (Production-Ready)

Nếu máy bạn đã cài sẵn Docker Desktop:

```bash
# Khởi chạy 9 container (SQL Server, RabbitMQ, Ollama, Gateway, Frontend, 4 Services)
docker compose up -d --build

# Kiểm tra trạng thái các dịch vụ đang chạy
docker compose ps
```

---

## 🔑 Tài khoản đăng nhập thử nghiệm (Demo Accounts)

Hệ thống đã nạp sẵn dữ liệu tài khoản mẫu ứng với 3 cấp độ phân quyền (RBAC) để bạn trải nghiệm ngay:

| Vai trò | Tên đăng nhập (`username`) | Mật khẩu | Quyền hạn & Chức năng |
| :--- | :---: | :---: | :--- |
| 👑 **Quản trị viên (Admin)** | `admin` | `123456` | Toàn quyền quản trị hệ thống, xem Dashboard doanh thu đa chi nhánh, quản lý sân bãi, quản lý nhân viên và xuất báo cáo (Excel, PDF, CSV). |
| 🧑‍💼 **Nhân viên (Staff)** | `staff` *(hoặc `staff_q7`)* | `123456` | Vận hành cơ sở, theo dõi lịch sân trong ngày, duyệt đơn và quét mã QR Check-in điểm danh khách vào sân. |
| 🏃 **Khách hàng (Customer)** | `user` | `123456` | Tìm kiếm sân theo môn/chi nhánh, giữ chỗ thời gian thực, quét mã VietQR thanh toán và tham gia ghép đội. |

---

## 👥 Sơ đồ Luồng Nghiệp vụ Chức năng theo từng Vai trò (Business Workflow Diagrams)

Hệ thống **SPORTY** được thiết kế chuẩn mực với sự phân định trách nhiệm rõ ràng giữa **3 vai trò người dùng (Customer, Staff, Admin)** và **Hệ thống điều phối nền tự động (Background Worker & AI Engine)**.

```mermaid
flowchart TD
    subgraph Roles["Các Vai Trò Người Dùng Trong Hệ Thống"]
        C["🏃 Khách Hàng (Customer)"]
        S["🧑‍💼 Nhân Viên Cơ Sở (Staff)"]
        A["👑 Quản Trị Viên (Admin)"]
        SYS["🤖 Hệ Thống Nền & AI (Background Services)"]
    end

    subgraph Gateway["Cổng API Gateway Tập Trung (Port 5000)"]
        GW["Reverse Proxy + JWT Guard + Rate Limiter"]
    end

    subgraph Services["Hệ Thống Vi Dịch Vụ (Microservices)"]
        S1["1-Identity-Catalog-Service"]
        S2["2-Booking-Service"]
        S3["3-Payment-Service"]
        S4["4-AI-Service"]
    end

    C -->|"Tra cứu sân, Đặt chỗ, Quét VietQR, Ghép đội"| GW
    S -->|"Điểm danh QR Check-in, Giám sát ca trực"| GW
    A -->|"Bảng điều khiển, Quản trị sân bãi, Xuất báo cáo"| GW
    SYS -->|"Hủy giữ chỗ quá hạn, Đối soát ngân hàng, Định giá động"| S2

    GW --> S1
    GW --> S2
    GW --> S3
    GW --> S4
```

---

### 1. 🏃 Luồng Nghiệp vụ: Khách hàng (Customer / Member Workflow)

Luồng nghiệp vụ xuyên suốt của khách hàng từ khi tìm kiếm sân thông minh (hoặc hỏi Trợ lý AI), khóa giữ chỗ thời gian thực, thanh toán tự động qua VietQR đến khi nhận mã QR Check-in và ghép đội thể thao:

```mermaid
sequenceDiagram
    autonumber
    actor User as Khách Hàng (Customer)
    participant Web as Giao Diện Web (React SPA)
    participant GW as API Gateway (5000)
    participant AI as 4-AI-Service (Ollama LLM)
    participant BK as 2-Booking-Service
    participant PAY as 3-Payment-Service
    participant Bank as Ngân Hàng / SePay

    alt Trường hợp A: Đặt sân trực tiếp qua giao diện
        User->>Web: Chọn môn, ngày, chi nhánh & khung giờ
    else Trường hợp B: Hỏi Trợ lý AI bằng tiếng Việt tự nhiên
        User->>Web: "Tìm giúp tôi sân bóng đá trống lúc 19h tối nay ở Quận 1"
        Web->>GW: POST /api/ai/agent/chat
        GW->>AI: Phân tích NLP & Trích xuất ý định
        AI-->>Web: Trả về câu trả lời & Gợi ý sân bóng phù hợp
        User->>Web: Nhấn nút chọn slot giờ được AI gợi ý
    end

    User->>Web: Nhấn "Xác nhận đặt sân"
    Web->>GW: POST /api/booking/holds (Khởi tạo giữ chỗ)
    GW->>BK: Thực thi Transaction khóa slot
    Note over BK: Kích hoạt Holding Lock 10 phút (Chống Double Booking)
    BK-->>Web: Khóa slot thành công & Phát WebSocket thông báo sân bận

    Web->>GW: POST /api/payment/request (Tạo thanh toán)
    GW->>PAY: Yêu cầu sinh mã VietQR Napas247
    PAY-->>Web: Trả về mã VietQR động chứa mã đơn & số tiền chính xác
    Web-->>User: Hiển thị mã QR & Đồng hồ đếm ngược 10 phút

    User->>Bank: Quét mã QR trên App Ngân hàng để chuyển khoản
    Bank->>PAY: Gửi Webhook SePay báo biến động số dư thành công
    Note over PAY: Đối soát Idempotent & Bắn sự kiện payment.confirmed vào RabbitMQ
    PAY-->>BK: RabbitMQ chuyển sự kiện xác nhận thanh toán
    Note over BK: Đổi trạng thái đơn thành 'Đã duyệt' & Tự động sinh mã QR Check-in
    BK-->>Web: Bắn thông báo thời gian thực qua WebSocket (Ting Ting!)
    Web-->>User: Màn hình "Thanh toán thành công" & Cung cấp mã QR Check-in
```

---

### 2. 🧑‍💼 Luồng Nghiệp vụ: Nhân viên Cơ sở (Staff Workflow)

Quy trình vận hành tại quầy tiếp tân cơ sở thể thao: theo dõi lịch sân trong ngày, đối soát khách hàng và thực hiện **điểm danh bằng mã QR bảo mật dùng 1 lần (Single-Use Token)** chống gian lận:

```mermaid
flowchart TD
    Start(["Nhân viên bắt đầu ca trực"]) --> Login["Đăng nhập hệ thống với tài khoản Staff"]
    Login --> SelectBranch["Hệ thống nhận diện chi nhánh phụ trách"]
    SelectBranch --> ViewSchedule["Xem sơ đồ trực quan & Danh sách đặt sân trong ngày"]

    ViewSchedule --> CustomerArrives{"Khách hàng đến sân xuất trình"}
    
    CustomerArrives -->|"Xuất trình mã QR trên điện thoại"| ScanQR["Nhân viên quét hoặc nhập mã QR Check-in"]
    CustomerArrives -->|"Đọc số điện thoại / Mã đơn đặt"| SearchBooking["Tra cứu đơn đặt trên hệ thống"]

    ScanQR --> VerifyToken{"Kiểm tra tính hợp lệ của mã QR"}
    SearchBooking --> CheckStatus{"Kiểm tra trạng thái đơn đặt"}

    VerifyToken -->|"Mã hợp lệ & is_used = 0"| SuccessCheckIn["Điểm danh THÀNH CÔNG!<br/>Hệ thống cập nhật is_used = 1, used_at = Thời gian hiện tại"]
    VerifyToken -->|"Mã đã quét trước đó is_used = 1"| FraudAlert["CẢNH BÁO GIAN LẬN!<br/>Mã QR đã từng được quét điểm danh. Từ chối vào sân!"]
    VerifyToken -->|"Mã không tồn tại / Hết hạn"| InvalidAlert["Mã QR không hợp lệ. Hướng dẫn khách kiểm tra lại!"]

    CheckStatus -->|"Đã thanh toán"| AllowEntry["Xác nhận cho khách nhận sân & dụng cụ thi đấu"]
    CheckStatus -->|"Chờ thanh toán / Đã hủy"| HandleIssue["Yêu cầu khách thanh toán tại quầy hoặc đặt lại"]

    SuccessCheckIn --> UpdateFieldStatus["Cập nhật trạng thái sân bóng: 'Đang sử dụng'"]
    UpdateFieldStatus --> Handover["Bàn giao sân, bóng và thiết bị thể thao cho khách"]
    Handover --> EndMatch["Khách hoàn tất giờ chơi -> Nhân viên kiểm tra sân & Sẵn sàng cho ca tiếp theo"]
```

---

### 3. 👑 Luồng Nghiệp vụ: Quản trị viên (Admin Management & Reporting Workflow)

Quy trình quản trị tổng thể hệ thống đa chi nhánh dành cho Admin: từ giám sát doanh thu thời gian thực, điều phối danh mục, phân công nhân sự đến xuất báo cáo tài chính đa định dạng:

```mermaid
flowchart TD
    AdminLogin(["Đăng nhập bằng tài khoản Quản trị viên (Admin)"]) --> DashboardOverview["Bảng điều khiển trung tâm (Dashboard)"]

    subgraph Monitoring["1. Giám sát & Phân tích thời gian thực"]
        DashboardOverview --> KPI1["Thống kê doanh thu thực tế & Lượt đặt sân theo ngày/tháng"]
        DashboardOverview --> KPI2["Biểu đồ phân bổ tỷ trọng doanh thu giữa các chi nhánh"]
        DashboardOverview --> KPI3["Tỷ lệ lấp đầy sân & Tỷ lệ hủy đơn đặt"]
    end

    subgraph CatalogOps["2. Quản trị Danh mục Sân bãi & Cơ sở"]
        DashboardOverview --> ManageBranches["Quản lý Chi nhánh: Thêm, sửa địa chỉ, hotline, tọa độ Google Maps"]
        DashboardOverview --> ManageFields["Quản lý Sân bóng: Thêm sân, loại sân (5/7/11 người), giá gốc/giờ, bảo trì"]
    end

    subgraph UserStaffOps["3. Quản trị Người dùng & Nhân sự"]
        DashboardOverview --> ManageStaff["Quản lý Nhân sự: Cấp tài khoản nhân viên, phân công chi nhánh, khóa/mở tài khoản"]
        DashboardOverview --> ManageCustomers["Quản lý Khách hàng: Tra cứu lịch sử chi tiêu, tần suất đặt sân"]
    end

    subgraph FinancialReports["4. Trung tâm Báo cáo Tài chính & Xuất File"]
        DashboardOverview --> ReportsTab["Truy cập Tab Báo cáo (Reports)"]
        ReportsTab --> FilterCriteria["Áp dụng bộ lọc: Khoảng thời gian, Chi nhánh, Môn thể thao, Trạng thái"]
        FilterCriteria --> PreviewData["Xem trước bảng dữ liệu chi tiết & Biểu đồ trực quan"]
        PreviewData --> ExportExcel["Xuất file Excel (.xlsx) phục vụ kế toán đối soát"]
        PreviewData --> ExportPDF["Xuất file PDF Khổ A4 chuyên nghiệp (Chứa biểu đồ & bảng dữ liệu)"]
        PreviewData --> ExportCSV["Xuất file CSV cho phân tích dữ liệu chuyên sâu"]
    end

    subgraph AIPricingOps["5. Quản trị Trí tuệ Nhân tạo & Định giá Động"]
        DashboardOverview --> MonitorAI["Giám sát độ chính xác mô hình dự báo nhu cầu (Random Forest)"]
        MonitorAI --> SetPricingRules["Cấu hình khung biên độ định giá động (Sàn 60% - Trần 110%)"]
    end
```

---

### 4. 🤖 Luồng Tự động: Hệ thống Nền & AI Engine (Background Workers & Event Pipeline)

Hệ thống hoạt động liên tục 24/7 nhờ các tiến trình nền độc lập, đảm bảo tính nhất quán cuối cùng (**Eventual Consistency**) và xử lý hàng loạt:

```mermaid
flowchart LR
    subgraph TimeoutWorker["1. Worker Quét Giữ Chỗ Quá Hạn"]
        CronTimer["Cron Job định kỳ (Mỗi 1 phút)"] --> ScanExpired["Quét bảng booking_holds tìm đơn quá 10 phút chưa thanh toán"]
        ScanExpired --> ReleaseSlot["Giải phóng khóa slot (Unlock Slot)"]
        ReleaseSlot --> BroadcastRelease["Phát sự kiện WebSocket: Sân đã trống trở lại"]
    end

    subgraph EventDrivenPayment["2. Luồng Sự kiện Bất đồng bộ qua RabbitMQ"]
        BankWebhook["SePay Webhook (Ngân hàng)"] --> PayService["3-Payment-Service"]
        PayService --> IdempotentCheck{"Kiểm tra trùng lặp giao dịch (Idempotency)"}
        IdempotentCheck -->|"Giao dịch mới"| PublishRabbitMQ["Bắn sự kiện 'payment.confirmed' vào RabbitMQ Topic Exchange"]
        PublishRabbitMQ --> ConsumeBooking["2-Booking-Service nhận sự kiện qua hàng đợi"]
        ConsumeBooking --> ConfirmBooking["Cập nhật CSDL: Đã duyệt & Tạo mã QR Check-in"]
    end

    subgraph AIDynamicPricing["3. Động Cơ Định Giá Động & Dự Báo Nhu Cầu"]
        HistoricalData["18.360 dòng dữ liệu lịch sử + Lịch lễ + Thời tiết"] --> MLModel["Mô hình Random Forest Regressor"]
        MLModel --> PredictDemand["Dự báo tỷ lệ lấp đầy sân theo khung giờ"]
        PredictDemand --> DynamicPricing["Tính toán hệ số định giá động: Cao điểm (+10%) / Thấp điểm (-40%)"]
        DynamicPricing --> PriceSync["Đồng bộ bảng giá mới sang 2-Booking-Service"]
    end
```

---

## 🎮 Hướng dẫn trải nghiệm các tính năng chính

```mermaid
graph LR
    A["1. Chọn sân & giờ"] --> B["2. Khóa giữ chỗ 10 phút"]
    B --> C["3. Quét mã VietQR chuyển khoản"]
    C --> D["4. SePay Webhook kích hoạt"]
    D --> E["5. RabbitMQ bắn sự kiện"]
    E --> F["6. Nhận QR Check-in hoàn tất"]
```

1. **Đặt sân trực tuyến & Trải nghiệm Holding Lock**:
   - Đăng nhập bằng tài khoản `user` tại [http://localhost:5173/login](http://localhost:5173/login).
   - Truy cập mục **Danh sách Sân**, chọn môn thể thao (Bóng đá, Cầu lông, Tennis, Bóng rổ), chọn chi nhánh và khung giờ.
   - Nhấn **Giữ chỗ**: Hệ thống sẽ khóa slot trong 10 phút, ngăn chặn mọi người dùng khác chọn cùng slot đó.

2. **Thanh toán tự động bằng VietQR & Webhook SePay**:
   - Hệ thống hiển thị mã VietQR động chứa số tài khoản, số tiền và nội dung chuyển khoản chuẩn hóa (ví dụ: `SP2026102201`).
   - Sau khi thanh toán được kích hoạt qua Webhook, giao dịch được xác thực tức thì và gửi thông báo xác nhận thành công về giao diện web qua WebSocket Socket.io.

3. **Trò chuyện với Trợ lý AI Thông minh (Booking AI Agent)**:
   - Nhấp vào biểu tượng Trợ lý AI ở góc màn hình.
   - Nhập câu hỏi tự nhiên bằng tiếng Việt: *"Tôi muốn tìm sân bóng đá còn trống vào 18h tối nay ở Quận 1?"* hoặc *"Giá thuê sân tennis cuối tuần này thế nào?"*.
   - Trợ lý AI sẽ tự động phân tích và đưa ra câu trả lời cùng đường dẫn đặt sân trực tiếp.

4. **Trang Quản trị & Báo cáo Doanh thu (Admin Dashboard)**:
   - Đăng nhập bằng tài khoản `admin` để tự động chuyển hướng đến `/dashboard`.
   - Xem thống kê trực quan doanh thu theo ngày/tháng, tỷ lệ lấp đầy sân, biểu đồ xu hướng.
   - Chọn tab **Báo cáo**, áp dụng bộ lọc ngày và xuất báo cáo tài chính ra file **Excel**, **PDF Khổ A4** hoặc **CSV** chỉ với 1 click.

---

## 🧪 Kiểm thử Tự động & Đo lường Hiệu năng

Dự án cung cấp bộ kịch bản kiểm thử tự động toàn diện trong thư mục `datasets-and-tests/`:

* **Kiểm thử đua slot đồng thời (50 Concurrency Holds)**:
  ```bash
  npx ts-node datasets-and-tests/automated-tests/concurrency_50_holds.spec.ts
  ```
* **Kiểm thử khả năng chịu lỗi Message Broker (RabbitMQ Fault-Tolerance)**:
  ```bash
  npx ts-node datasets-and-tests/automated-tests/fault_tolerance_rabbitmq.spec.ts
  ```
* **Đo lường hiệu năng suy luận AI trên GPU RTX 3050 Laptop (Latency, VRAM, F1-Score)**:
  ```bash
  python datasets-and-tests/automated-tests/ai_benchmark_rtx3050.py
  ```
* **Chạy kiểm thử tích hợp toàn bộ các dịch vụ qua API Gateway**:
  ```bash
  node datasets-and-tests/unit-integration-tests/run_all_tests.mjs
  ```

---

## 👥 Giao lưu, Phản hồi & Đóng góp

Dự án luôn hoan nghênh những ý kiến đóng góp, phản hồi hoặc phát hiện lỗi để ngày càng hoàn thiện hơn:

* **Báo lỗi & Đề xuất tính năng mới**: Nếu bạn phát hiện bất kỳ lỗi nào trong quá trình cài đặt hoặc sử dụng, vui lòng mở một [GitHub Issue](https://github.com/minhsang27zz/Sports_Booking/issues).
* **Đóng góp mã nguồn**: Bạn hoàn toàn có thể Fork dự án, tạo nhánh tính năng mới và gửi một [Pull Request](https://github.com/minhsang27zz/Sports_Booking/pulls).
* **Tác giả & Liên hệ**:
  - Họ và tên: **Trường Minh Sang**
  - GitHub: [@minhsang27zz](https://github.com/minhsang27zz)
  - Dự án: **SPORTY - Sports Booking Microservices System**

---

<p align="center">
  ⭐ Nếu bạn thấy dự án này hữu ích, đừng quên <b>tặng 1 sao (Star)</b> cho repository để tiếp thêm động lực phát triển nhé! Cảm ơn bạn rất nhiều! ⭐
</p>
