import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { setupSwagger } from './swagger/swagger.config';
import { gatewayProxyDispatcher, bookingProxy } from './routes/gateway.proxy';
import * as dotenv from 'dotenv';
dotenv.config();

async function bootstrap() {
  // Xử lý lỗi toàn cục bảo vệ API Gateway không bị crash khi microservice target hoặc socket ngắt đột ngột
  process.on('uncaughtException', (err) => {
    console.warn('[SPORTY API GATEWAY] Uncaught Exception:', err.message);
  });
  process.on('unhandledRejection', (reason: any) => {
    console.warn('[SPORTY API GATEWAY] Unhandled Rejection:', reason?.message || reason);
  });

  const app = await NestFactory.create(AppModule);

  // Cho phép CORS cho frontend (Vite chạy localhost:5173 / localhost:3000)
  app.enableCors({
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  // Tích hợp Swagger / OpenAPI tập trung
  setupSwagger(app);

  // Đăng ký Smart Reverse Proxy Dispatcher ở tầng Express để tiếp nhận mọi request
  app.use(gatewayProxyDispatcher);

  const port = process.env.GATEWAY_PORT || process.env.PORT || 5000;
  await app.listen(port, '0.0.0.0');

  // Gắn WebSocket Upgrade Handler cho Socket.io chuyển tiếp sang Booking Service (Port 5002)
  const server = app.getHttpServer();
  server.on('upgrade', (req: any, socket: any, head: any) => {
    socket.on('error', () => {
      // Bắt lỗi socket stream ngắt kết nối đột ngột để không làm sập Gateway
    });
    try {
      if (req.url && req.url.startsWith('/socket.io')) {
        (bookingProxy as any).upgrade(req, socket, head);
      } else {
        socket.destroy();
      }
    } catch (e) {
      socket.destroy();
    }
  });

  console.log(`=================================================================`);
  console.log(`🚀 [SPORTY API GATEWAY] Đã khởi chạy thành công trên cổng ${port}`);
  console.log(`📖 Tài liệu Swagger / OpenAPI: http://localhost:${port}/api/docs`);
  console.log(`🌐 Cổng tiếp nhận lưu lượng Frontend: http://localhost:${port}`);
  console.log(`=================================================================`);
}
bootstrap();
