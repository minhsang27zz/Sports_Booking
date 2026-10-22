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
