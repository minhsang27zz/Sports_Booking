# SPORTY - Datasets & Testing Suite

Thư mục này chứa tập dữ liệu mẫu và các kịch bản kiểm thử tự động cho kiến trúc Microservices của hệ thống **SPORTY** (SPORTY_Booking).

## 1. Cấu trúc thư mục

- `datasets/`: Chứa các tệp dữ liệu mẫu để huấn luyện và kiểm thử thuật toán AI:
  - Dữ liệu chuỗi thời gian lịch sử đặt sân (Time-series booking history).
  - Dữ liệu thời tiết và nhiệt độ giả lập.
- `tests/`: Kịch bản kiểm thử tích hợp (Integration Tests) và End-to-End (E2E) qua API Gateway.

## 2. Kịch bản kiểm thử nhanh qua API Gateway (Port 5000)

```bash
# 1. Kiểm tra kết nối API Gateway
curl http://localhost:5000/api/test

# 2. Lấy danh sách sân bóng từ Catalog Service qua Gateway
curl http://localhost:5000/api/fields/availability

# 3. Lấy thông tin báo cáo từ Booking Service qua Gateway
curl http://localhost:5000/api/admin/reports/overview

# 4. Giao tiếp với Trợ lý AI Ollama qua Gateway
curl -X POST http://localhost:5000/api/ai/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "Cho tôi biết sân bóng đá nào còn trống hôm nay?"}'
```
