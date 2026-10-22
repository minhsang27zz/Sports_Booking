import { Injectable, NestMiddleware } from '@nestjs/common';
import rateLimit from 'express-rate-limit';
import { Request, Response, NextFunction } from 'express';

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
