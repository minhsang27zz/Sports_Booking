import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { setupSwagger } from './swagger/swagger.config';
import { gatewayProxyDispatcher } from './routes/gateway.proxy';
import * as dotenv from 'dotenv';
dotenv.config();

async function bootstrap() {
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

  const port = process.env.PORT || 5000;
  await app.listen(port);

  console.log(`=================================================================`);
  console.log(`🚀 [SPORTY API GATEWAY] Đã khởi chạy thành công trên cổng ${port}`);
  console.log(`📖 Tài liệu Swagger / OpenAPI: http://localhost:${port}/api/docs`);
  console.log(`🌐 Cổng tiếp nhận lưu lượng Frontend: http://localhost:${port}`);
  console.log(`=================================================================`);
}
bootstrap();
