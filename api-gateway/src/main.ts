import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';
import * as express from 'express';

// Nạp cấu hình .env từ thư mục gốc dự án và thư mục api-gateway trước khi import routes
const rootEnvPath = path.resolve(__dirname, '../../.env');
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}
const localEnvPath = path.resolve(__dirname, '../.env');
if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath, override: process.env.SPORTY_PRESERVE_ENV !== '1' });
} else {
  dotenv.config();
}

import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { setupSwagger } from './swagger/swagger.config';
import { gatewayProxyDispatcher, socketIoProxy } from './routes/gateway.proxy';

async function bootstrap() {
  // Xử lý lỗi toàn cục bảo vệ API Gateway không bị crash khi microservice target hoặc socket ngắt đột ngột
  process.on('uncaughtException', (err) => {
    console.warn('[SPORTY API GATEWAY] Uncaught Exception:', err.message);
  });
  process.on('unhandledRejection', (reason: any) => {
    console.warn('[SPORTY API GATEWAY] Unhandled Rejection:', reason?.message || reason);
  });

  // Tắt bodyParser mặc định của NestJS để tránh Express json() 100KB chặn hoặc làm hỏng stream multipart/form-data
  const app = await NestFactory.create(AppModule, { bodyParser: false });

  // Cho phép CORS cho frontend (Vite chạy localhost:5173 / localhost:3000)
  app.enableCors({
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  // Body-parser có chọn lọc: bỏ qua hoàn toàn luồng multipart/form-data (upload ảnh nhị phân)
  // để stream thẳng qua http-proxy-middleware sang microservice mà không bị HTTP 413 hay đứt stream
  const jsonBodyParser = express.json({ limit: '10mb' });
  const urlencodedBodyParser = express.urlencoded({ extended: true, limit: '10mb' });
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('multipart/form-data')) {
      return next();
    }
    return jsonBodyParser(req, res, (jsonErr) => {
      if (jsonErr) {
        return next(jsonErr);
      }
      return urlencodedBodyParser(req, res, next);
    });
  });

  // Tích hợp Swagger / OpenAPI tập trung
  setupSwagger(app);

  // Phục vụ tĩnh ảnh sân công khai (ví dụ /soccer_bg.png) cho Mobile/Web dùng trực tiếp API Gateway
  const publicAssetsDir = [
    path.resolve(__dirname, '../../frontend/public'),
    path.resolve(__dirname, '../../../frontend/public'),
  ].find((dir) => fs.existsSync(dir));

  if (publicAssetsDir) {
    const resolvedPublicRoot = path.resolve(publicAssetsDir);
    const allowedAssetExt = /\.(png|jpe?g|webp|svg|ico)$/i;
    app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const reqPath = String(req.path || '');
      if (reqPath.startsWith('/api') || reqPath.startsWith('/socket.io') || !allowedAssetExt.test(reqPath)) {
        return next();
      }
      const relative = reqPath.replace(/^\/+/, '');
      if (!relative || relative.includes('..') || relative.includes('\0')) {
        return next();
      }
      const candidate = path.resolve(resolvedPublicRoot, relative);
      if (!candidate.startsWith(resolvedPublicRoot + path.sep) || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
        return next();
      }
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.sendFile(candidate);
    });
  }

  // Đăng ký Smart Reverse Proxy Dispatcher ở tầng Express để tiếp nhận mọi request
  app.use(gatewayProxyDispatcher);

  const port = process.env.GATEWAY_PORT || process.env.PORT || 5000;
  await app.listen(port);

  // Gắn WebSocket Upgrade Handler cho Socket.io chuyển tiếp sang Booking Service (Port 5002)
  const server = app.getHttpServer();
  server.requestTimeout = 360000;
  server.setTimeout(360000);
  server.on('upgrade', (req: any, socket: any, head: any) => {
    socket.on('error', () => {
      // Bắt lỗi socket stream ngắt kết nối đột ngột để không làm sập Gateway
    });
    try {
      if (req.url && req.url.startsWith('/socket.io')) {
        (socketIoProxy as any).upgrade(req, socket, head);
      } else {
        socket.destroy();
      }
    } catch {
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
