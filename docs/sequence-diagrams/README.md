# BỘ SƠ ĐỒ TRÌNH TỰ NGHIỆP VỤ HỆ THỐNG SPORTY (SEQUENCE DIAGRAMS)

Thư mục này tập hợp các sơ đồ trình tự (Sequence Diagrams) biểu diễn chi tiết các luồng nghiệp vụ cốt lõi xuyên suốt kiến trúc Microservices của hệ thống **SPORTY** (`D:\doancosothue\Sports_Booking`).

---

## 1. Danh sách sơ đồ trình tự chi tiết

| STT | Tài liệu sơ đồ | Nghiệp vụ thể hiện | Các Microservices tham gia |
| :---: | :--- | :--- | :--- |
| **01** | [ai-booking-sequence.md](./ai-booking-sequence.md) | Trợ lý AI Agent hỗ trợ tìm kiếm và đặt sân thông minh bằng ngôn ngữ tự nhiên | Frontend $\rightarrow$ Gateway $\rightarrow$ 4-AI-Service $\rightarrow$ 1-Identity $\rightarrow$ 2-Booking |
| **02** | [realtime-holding-sequence.md](./realtime-holding-sequence.md) | Giữ chỗ thời gian thực (5-10 phút) & Chống Double Booking bằng DB Lock | Frontend $\rightarrow$ Gateway $\rightarrow$ 2-Booking (Socket.io + SERIALIZABLE) |
| **03** | [event-driven-payment-sequence.md](./event-driven-payment-sequence.md) | Luồng thanh toán VietQR, SePay Webhook & Xử lý sự kiện bất đồng bộ qua RabbitMQ | Frontend $\rightarrow$ 3-Payment $\rightarrow$ RabbitMQ $\rightarrow$ 2-Booking (Idempotent) |
| **04** | [qr-checkin-sequence.md](./qr-checkin-sequence.md) | Quy trình sinh và quét mã QR Check-in điểm danh một lần duy nhất tại sân | Khách hàng $\rightarrow$ Nhân viên (Staff) $\rightarrow$ 2-Booking (Check-in Token) |

---

## 2. Chuẩn hóa cú pháp và công cụ hiển thị
Tất cả các sơ đồ đều được mô hình hóa bằng ngôn ngữ **Mermaid** chuẩn (chuẩn GitHub Markdown & Antigravity IDE):
* Tương thích hoàn toàn với trình đọc Markdown của VS Code / GitHub / IDE.
* Phân chia rõ ràng ranh giới giữa Lớp Khách hàng (Frontend Client), Cổng tập trung (API Gateway), Các dịch vụ Microservices độc lập, Cơ sở dữ liệu và Message Broker.
