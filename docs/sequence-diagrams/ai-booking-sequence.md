# SƠ ĐỒ TRÌNH TỰ: TRỢ LÝ AI AGENT ĐẶT SÂN THÔNG MINH (A1 & A3)

Sơ đồ biểu diễn luồng giao tiếp đa dịch vụ khi Khách hàng tương tác với Trợ lý AI cục bộ (Local LLM Qwen2.5 3B) để tìm sân, nhận đề xuất định giá động và tiến hành giữ chỗ tự động.

```mermaid
sequenceDiagram
    autonumber
    actor User as Khách Hàng (Web Frontend)
    participant GW as API Gateway (Port 5000)
    participant S4 as 4-AI-Service (Port 5004)
    participant Ollama as Ollama Engine (Qwen2.5 3B Q4)
    participant S1 as 1-Identity-Catalog (Port 5001)
    participant S2 as 2-Booking-Service (Port 5002)

    User->>GW: POST /api/ai/chat {"message": "Tìm sân bóng đá 7 người ở Quận 1 tối nay lúc 19h"}
    GW->>S4: Forward request kèm JWT Header
    
    Note over S4,Ollama: 1. Phân tích ngữ nghĩa & Trích xuất thực thể (NLU)
    S4->>Ollama: Prompt nhận diện Intent & Slot Extraction
    Ollama-->>S4: Intent: book_court | sport: bóng đá, court: sân 7, branch: Quận 1, time: 19:00

    Note over S4,S1: 2. Gọi Tool tra cứu danh mục sân
    S4->>S1: GET /api/fields?branch=Quận 1&type=Bóng Đá 7 người
    S1-->>S4: Danh sách sân: Sân 7A (ID: 1, Giá niêm yết: 300.000đ/h)

    Note over S4,S2: 3. Kiểm tra tính khả dụng & Khung giờ trống
    S4->>S2: GET /api/fields/1/booked-slots?date=2026-10-23
    S2-->>S4: Slot 19:00 - 20:00 còn trống (Available)

    Note over S4: 4. Chạy mô hình dự báo nhu cầu & Định giá động
    S4->>S4: DynamicPricingEngine.evaluate(slot=19h, weather=sunny)
    Note over S4: Kích hoạt RULE_2_PEAK_HOUR (+10%), Giá trần bảo vệ <= 330.000đ

    Note over S4,S2: 5. Khóa giữ chỗ tạm thời (Hold Slot)
    S4->>S2: POST /api/booking-holds/hold {fieldId: 1, userId: 101, startTime: "19:00", durationMinutes: 10}
    S2-->>S4: Cấp holdToken: HOLD_179264_ABC, expiresAt: 19:10

    Note over S4,Ollama: 6. Sinh phản hồi tự nhiên tiếng Việt
    S4->>Ollama: Generate response với holdToken và thông tin sân
    Ollama-->>S4: "Em đã tìm thấy Sân 7A tại Quận 1 lúc 19h và giữ chỗ tạm cho anh trong 10 phút..."

    S4-->>GW: HTTP 200 OK (Response text, fieldId, price, holdToken)
    GW-->>User: Hiển thị câu trả lời AI & Popup xác nhận đặt sân
```
