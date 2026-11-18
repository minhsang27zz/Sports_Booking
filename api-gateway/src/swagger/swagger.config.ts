import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function setupSwagger(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('SPORTY - Central API Gateway & Microservices Platform')
    .setDescription(
      `Hệ thống Đặt sân và Quản trị Sân thể thao Thông minh SPORTY (SPORTY_Booking)
      Kiến trúc Microservices gồm:
      - 1. Identity & Catalog Service (Port 5001): Quản lý Users, RBAC, Branches, Fields, Reviews, Matchmaking.
      - 2. Booking Service (Port 5002): Quản lý Đơn đặt sân, Giữ chỗ Real-time (Socket.io), Check-in QR, Pricing Lock, Báo cáo doanh thu.
      - 3. Payment Service (Port 5003): Tích hợp VietQR, Webhook SePay ngân hàng tự động, Đối soát tài chính.
      - 4. AI Service (Port 5004): Trợ lý AI Ollama LLM, Dự báo nhu cầu đặt sân, Thuật toán định giá động Dynamic Pricing.`
    )
    .setVersion('1.0.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'Authorization',
        description: 'Nhập JWT Token xác thực',
        in: 'header',
      },
      'bearer-auth'
    )
    .addTag('System & Health', 'Endpoint kiểm tra trạng thái hoạt động của Gateway')
    .addTag('Auth', 'Đăng ký, Đăng nhập, Profile (Identity Service)')
    .addTag('Admin - Users & Staff', 'Quản lý Người dùng, Phân quyền Nhân viên (Identity Service)')
    .addTag('Branches', 'Quản lý Chi nhánh Sân thể thao (Catalog Service)')
    .addTag('Fields', 'Quản lý Sân bóng, Sân cầu lông, Tennis (Catalog Service)')
    .addTag('Bookings', 'Đặt sân, Duyệt đơn, Lịch sử đặt (Booking Service)')
    .addTag('Booking Holds', 'Giữ chỗ tạm thời chống trùng slot Real-time (Booking Service)')
    .addTag('Promotions & Vouchers', 'Quản lý mã giảm giá và áp dụng voucher (Booking Service)')
    .addTag('Pricing Lock', 'Khóa giá động do AI đề xuất (Booking Service)')
    .addTag('Check-Ins', 'Điểm danh vào sân bằng mã QR (Booking Service)')
    .addTag('Admin - Reports', 'Báo cáo doanh thu, lượt đặt, hiệu suất (Booking Service)')
    .addTag('Payment & Webhook', 'Thanh toán tự động VietQR, SePay Webhook (Payment Service)')
    .addTag('Payment Reconciliation', 'Đối soát tài chính giao dịch ngân hàng (Payment Service)')
    .addTag('Matchmaking & Split Bill', 'Ghép đội thông minh theo ELO & Haversine, chia tiền sân tự động (B1)')
    .addTag('AI - Booking Assistant', 'Trợ lý AI Đặt sân Thông minh cục bộ Ollama (AI Service)')
    .addTag('AI - Speech-to-Text', 'Nhận diện giọng nói tiếng Việt cục bộ Whisper & Đặt sân bằng giọng nói (B2)')
    .addTag('AI - Auto Marketing', 'Tự động đề xuất Voucher giờ thấp điểm & Soạn nội dung tiếp thị bằng LLM chờ duyệt (B2)')
    .addTag('AI - Demand & Dynamic Pricing', 'Dự báo Nhu cầu & Định giá Động (AI Service)')
    .addTag('AI - Review Sentiment & Alerts', 'Phân loại sắc thái đánh giá, trích xuất 3 khía cạnh cơ sở hạ tầng & Cảnh báo đỏ (B3)')
    .addTag('AI - RAG & MCP Protocol', 'Động cơ tri thức ChromaDB & Giao thức MCP JSON-RPC 2.0 (S2)')
    .addTag('AI - Semantic Cache & Router', 'Bộ nhớ đệm ngữ nghĩa SQLite & Bộ định tuyến 4 luồng tối ưu độ trễ < 20ms (S3)')
    .addTag('AI - MLOps & Tracing', 'Giám sát vết thực thi 8 tầng, đo lường độ trễ P50/P95/P99 & Phát hiện Data Drift (S4)')
    .addTag('AI - Ragas Evaluation', 'Đánh giá tự động chất lượng RAG & Agent theo 4 thước đo Ragas trên CPU (S4)')
    .addTag('AI - Active Learning & Feedback', 'Vòng lặp thu thập phản hồi, hàng đợi kiểm duyệt & xuất dữ liệu Fine-tuning QLoRA (S4)')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document, {
    customSiteTitle: 'SPORTY API Documentation',
    customCss: '.swagger-ui .topbar { display: block; background-color: #1e293b; }',
  });
}
