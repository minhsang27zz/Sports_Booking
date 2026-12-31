import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { initDatabase } from './database/ormconfig';
import { runSeedData } from './database/seed';
import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';

// Nạp cấu hình từ .env của service
const localEnvPath = path.resolve(__dirname, '../.env');
if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath, override: process.env.SPORTY_PRESERVE_ENV !== '1' });
} else {
  dotenv.config();
}

async function bootstrap() {
  console.log('-----------------------------------------------------------------');
  console.log('🚀 [IdentityCatalogService] Đang khởi tạo và kết nối MSSQL...');

  // 1. Tự động kiểm tra, đồng bộ cấu trúc bảng và nạp dữ liệu mẫu
  await initDatabase();
  await runSeedData();

  const app = await NestFactory.create(AppModule);

  app.enableCors({
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  const config = new DocumentBuilder()
    .setTitle('SPORTY - Identity & Catalog Microservice')
    .setDescription(
      'Dịch vụ Quản lý Định danh & Danh mục Sân Thể Thao (SPORTY Identity & Catalog Service):\n' +
      '- Xác thực tài khoản, phân quyền RBAC (admin, staff, user) & JWT\n' +
      '- Quản lý Người dùng, Nhân sự cơ sở, Hồ sơ thể thao & Điểm Fair-play\n' +
      '- Quản lý Chi nhánh sân thể thao, tọa độ bản đồ\n' +
      '- Quản lý Sân thể thao, môn chơi, bảng giá niêm yết\n' +
      '- Đánh giá & Bình luận sân\n' +
      '- Ghép đội & Tìm đối thủ thể thao'
    )
    .setVersion('1.0.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'Authorization',
        description: 'Nhập Bearer Token',
        in: 'header',
      },
      'bearer-auth'
    )
    .addTag('Auth', 'Đăng ký, Đăng nhập, Profile, Session JWT')
    .addTag('Admin - Users & Staff', 'Quản lý người dùng, Khóa tài khoản, Phân quyền nhân sự')
    .addTag('Branches', 'Quản lý chi nhánh cơ sở thể thao')
    .addTag('Fields', 'Quản lý sân bóng, loại hình thể thao, bảng giá niêm yết')
    .addTag('Reviews', 'Đánh giá và nhận xét sau khi trải nghiệm sân')
    .addTag('Matchmaking', 'Khung mô-đun tìm bạn chơi và ghép trận thể thao')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document, {
    customSiteTitle: 'SPORTY Identity & Catalog Service Docs',
  });

  const port = process.env.IDENTITY_SERVICE_PORT || (process.env.PORT && process.env.PORT !== '5000' ? process.env.PORT : 5001);
  await app.listen(port);
  console.log('=================================================================');
  console.log(`🚀 [IdentityCatalogService] Đang lắng nghe trên cổng: http://localhost:${port}`);
  console.log(`📖 Tài liệu Swagger / OpenAPI: http://localhost:${port}/api/docs`);
  console.log('=================================================================');
}
bootstrap();
