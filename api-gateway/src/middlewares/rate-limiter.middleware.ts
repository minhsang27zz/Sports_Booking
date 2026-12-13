import { Injectable, NestMiddleware } from '@nestjs/common';
import rateLimit from 'express-rate-limit';
import { Request, Response, NextFunction } from 'express';

const PUBLIC_LEADS_MAX_PER_MIN = Math.max(
  10,
  parseInt(process.env.PUBLIC_LEADS_RATE_LIMIT_MAX || '60', 10) || 60,
);
const PUBLIC_TOURNAMENT_WRITE_MAX_PER_MIN = Math.max(
  30,
  parseInt(process.env.TOURNAMENT_WRITE_RATE_LIMIT_MAX || '120', 10) || 120,
);
const PUBLIC_TELEMETRY_BATCH_MAX_PER_MIN = Math.max(
  60,
  parseInt(process.env.TELEMETRY_BATCH_RATE_LIMIT_MAX || '120', 10) || 120,
);

/**
 * Chống spam cho các endpoint công khai thu thập Marketing Leads (/api/marketing/leads*).
 */
export const publicLeadsRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 phút
  max: PUBLIC_LEADS_MAX_PER_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    statusCode: 429,
    message: 'Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau ít phút.',
  },
});

/**
 * Chống spam cho các thao tác ghi công khai trên Giải đấu
 * (POST /api/tournaments/:id/register & POST /api/tournaments/registrations/:code/request-bank-refund).
 */
export const publicTournamentWriteRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 phút
  max: PUBLIC_TOURNAMENT_WRITE_MAX_PER_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    statusCode: 429,
    message: 'Tần suất thao tác đăng ký/hoàn tiền quá cao. Vui lòng thử lại sau ít phút.',
  },
});

/**
 * Chống spam cho endpoint công khai nhận batch telemetry banner
 * (POST /api/ai/marketing/telemetry/batch -> AI Service Port 5004).
 */
export const publicTelemetryBatchRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 phút
  max: PUBLIC_TELEMETRY_BATCH_MAX_PER_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    statusCode: 429,
    message: 'Tần suất gửi telemetry quá cao. Vui lòng thử lại sau ít phút.',
  },
});

@Injectable()
export class RateLimiterMiddleware implements NestMiddleware {
  private limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 phút
    max: 1000, // Tối đa 1000 requests mỗi IP trong 15 phút
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: 'Hệ thống phát hiện tần suất gọi API quá cao. Vui lòng thử lại sau 15 phút.',
    },
  });

  use(req: Request, res: Response, next: NextFunction) {
    this.limiter(req, res, next);
  }
}
