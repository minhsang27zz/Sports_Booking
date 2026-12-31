import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { initDatabase } from './database/ormconfig';
import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';

// Ưu tiên nạp .env của riêng 2-booking-service
const localEnvPath = path.resolve(__dirname, '../.env');
if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath, override: process.env.SPORTY_PRESERVE_ENV !== '1' });
} else {
  dotenv.config();
}

async function bootstrap() {
  // 1. Tự động kiểm tra và khởi tạo Database / Đồng bộ Table Schema
  await initDatabase();

  const app = await NestFactory.create(AppModule);

  app.enableCors({
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  const config = new DocumentBuilder()
    .setTitle('SPORTY - Booking Microservice')
    .setDescription('Microservice quản lý Đơn đặt sân, Giữ chỗ Real-time (Socket.io), Điểm danh Check-in QR, Khóa giá động và Báo cáo')
    .setVersion('1.0.0')
    .addTag('Bookings', 'Quản lý đơn đặt sân chính thức')
    .addTag('Booking Holds', 'Cơ chế giữ sân tạm thời chống Double Booking')
    .addTag('Promotions & Vouchers', 'Quản lý mã giảm giá')
    .addTag('Check-Ins', 'Điểm danh quét mã QR một lần')
    .addTag('Pricing Lock', 'Khóa giá động do AI đề xuất')
    .addTag('Admin - Reports', 'Thống kê và xuất báo cáo 9 subtabs')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = process.env.BOOKING_SERVICE_PORT || (process.env.PORT && process.env.PORT !== '5000' && process.env.PORT !== '5001' ? parseInt(process.env.PORT, 10) : 5002);
  await app.listen(port);
  console.log(`[BookingService] ✅ Đang chạy tại http://localhost:${port}`);
  console.log(`[BookingService] 📑 Swagger docs khả dụng tại http://localhost:${port}/api/docs`);
}
bootstrap();
