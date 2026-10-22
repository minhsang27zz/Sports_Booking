import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { initDatabase } from './database/ormconfig';
import * as dotenv from 'dotenv';
dotenv.config();

async function bootstrap() {
  // 1. Tự động kiểm tra và khởi tạo Database MSSQL độc lập (sporty_payment_db)
  try {
    await initDatabase();
  } catch (err: any) {
    console.error('[PaymentService] Lỗi khi kết nối hoặc khởi tạo CSDL:', err.message);
  }

  // 2. Khởi tạo ứng dụng NestJS
  const app = await NestFactory.create(AppModule);

  app.enableCors({
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  const config = new DocumentBuilder()
    .setTitle('SPORTY - Payment Microservice')
    .setDescription('Microservice quản lý Thanh toán QR Tự động VietQR, Webhook SePay và Đối soát tài chính (Giai đoạn 4)')
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = process.env.PORT || 5003;
  await app.listen(port);
  console.log(`[PaymentService] ✅ Đang chạy tại http://localhost:${port}`);
  console.log(`[PaymentService] 📑 Swagger docs khả dụng tại http://localhost:${port}/api/docs`);
}
bootstrap();
