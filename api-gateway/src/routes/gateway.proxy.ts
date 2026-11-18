import { Injectable, NestMiddleware } from '@nestjs/common';
import { createProxyMiddleware, fixRequestBody } from 'http-proxy-middleware';
import { Request, Response, NextFunction } from 'express';

const IDENTITY_URL = process.env.IDENTITY_SERVICE_URL || 'http://127.0.0.1:5001';
const BOOKING_URL = process.env.BOOKING_SERVICE_URL || 'http://127.0.0.1:5002';
const PAYMENT_URL = process.env.PAYMENT_SERVICE_URL || 'http://127.0.0.1:5003';
const AI_URL = process.env.AI_SERVICE_URL || 'http://127.0.0.1:5004';

const proxyErrorHandler = (err: any, req: any, res: any) => {
  if (res && !res.headersSent && typeof res.status === 'function') {
    res.status(502).json({ success: false, message: 'Dịch vụ tạm thời bận hoặc đang khởi động, vui lòng thử lại sau.' });
  }
};

// 1. Proxy cho Identity & Catalog Service (Port 5001)
export const identityProxy = createProxyMiddleware({
  target: IDENTITY_URL,
  changeOrigin: true,
  logLevel: 'warn',
  onProxyReq: fixRequestBody,
  onError: proxyErrorHandler,
});

// 2. Proxy cho Booking Service (Port 5002)
export const bookingProxy = createProxyMiddleware({
  target: BOOKING_URL,
  changeOrigin: true,
  logLevel: 'warn',
  ws: false,
  onProxyReq: fixRequestBody,
  onProxyReqWs: (_proxyReq: any, _req: any, socket: any) => {
    socket.on('error', () => { });
  },
  onError: proxyErrorHandler,
});

// 3. Proxy cho Payment Service (Port 5003)
export const paymentProxy = createProxyMiddleware({
  target: PAYMENT_URL,
  changeOrigin: true,
  logLevel: 'warn',
  onProxyReq: fixRequestBody,
  onError: proxyErrorHandler,
});

// 4. Proxy cho AI Service (Port 5004) - Hỗ trợ SSE Streaming & Forwarding User Role
export const aiProxy = createProxyMiddleware({
  target: AI_URL,
  changeOrigin: true,
  logLevel: 'warn',
  onProxyReq: (proxyReq: any, req: any) => {
    fixRequestBody(proxyReq, req);

    // Trích xuất JWT token để chuyển tiếp x-user-role và x-user-id cho 4-ai-service
    const authHeader = req.headers['authorization'] || '';
    if (authHeader.startsWith('Bearer ')) {
      try {
        const token = authHeader.substring(7);
        const parts = token.split('.');
        if (parts.length === 3) {
          const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf-8'));
          if (payload && payload.role) {
            proxyReq.setHeader('x-user-role', payload.role);
          }
          if (payload && (payload.userId || payload.id)) {
            proxyReq.setHeader('x-user-id', String(payload.userId || payload.id));
          }
          if (payload && (payload.branchId || payload.branch_id)) {
            proxyReq.setHeader('x-branch-id', String(payload.branchId || payload.branch_id));
          }
        }
      } catch { }
    }
  },
  onProxyRes: (proxyRes: any, req: any, res: any) => {
    // Tắt hoàn toàn bộ đệm phản hồi cho luồng SSE Streaming (/api/ai/chat/stream)
    const reqUrl = req.url || '';
    const contentType = proxyRes.headers['content-type'] || '';
    if (reqUrl.includes('/stream') || contentType.includes('text/event-stream')) {
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
    }
    if (proxyRes.headers['x-ai-trace-id']) {
      res.setHeader('X-AI-Trace-Id', proxyRes.headers['x-ai-trace-id']);
    }
    if (proxyRes.headers['x-ai-route']) {
      res.setHeader('X-AI-Route', proxyRes.headers['x-ai-route']);
    }
    if (proxyRes.headers['x-ai-cache-status']) {
      res.setHeader('X-AI-Cache-Status', proxyRes.headers['x-ai-cache-status']);
    }
  },
  onError: proxyErrorHandler,
});

/**
 * Smart Gateway Dispatcher Handler cho Express/NestJS:
 * Tự động phân tích URI path và chuyển hướng chính xác đến Microservice tương ứng
 */
export function gatewayProxyDispatcher(req: Request, res: Response, next: NextFunction) {
  const path = req.path || req.url;

  // Root hoặc Test endpoint hoặc Swagger Docs hoặc Dashboard Aggregator
  if (
    path === '/' ||
    path === '/api/test' ||
    path.startsWith('/api/docs') ||
    path.startsWith('/api/admin/dashboard')
  ) {
    return next();
  }

  // Socket.io WebSocket & Polling Routes (Chuyển tiếp thời gian thực sang Booking Service Port 5002)
  if (path.startsWith('/socket.io')) {
    return bookingProxy(req, res, next);
  }

  // AI Service Routes
  if (path.startsWith('/api/ai')) {
    return aiProxy(req, res, next);
  }

  // Payment Cancel Booking Route (handled by Booking Service)
  if (path.startsWith('/api/payment/cancel-booking')) {
    return bookingProxy(req, res, next);
  }

  // Payment Service Routes
  if (path.startsWith('/api/payment') || path.startsWith('/api/admin/payments')) {
    return paymentProxy(req, res, next);
  }

  // Booking Service Routes (Ưu tiên cao hơn để không bị đè bởi /api/auth hay /api/fields)
  if (
    path.startsWith('/api/booking') ||
    path.startsWith('/api/bookings') ||
    path.startsWith('/api/auth/bookings') ||
    path.startsWith('/api/admin/bookings') ||
    path.startsWith('/api/fields/availability') ||
    path.includes('/booked-slots') ||
    path.startsWith('/api/booking-holds') ||
    path.startsWith('/api/pricing') ||
    path.startsWith('/api/promotions') ||
    path.startsWith('/api/admin/promotions') ||
    path.startsWith('/api/check-ins') ||
    path.startsWith('/api/admin/reports') ||
    path.startsWith('/api/internal/bookings')
  ) {
    return bookingProxy(req, res, next);
  }

  // Identity & Catalog Service Routes
  if (
    path.startsWith('/api/auth') ||
    path.startsWith('/api/users') ||
    path.startsWith('/api/admin/users') ||
    path.startsWith('/api/admin/staff') ||
    path.startsWith('/api/branches') ||
    path.startsWith('/api/admin/branches') ||
    path.startsWith('/api/fields') ||
    path.startsWith('/api/admin/fields') ||
    path.startsWith('/api/reviews') ||
    path.startsWith('/api/matchmaking') ||
    path.startsWith('/api/internal/fields')
  ) {
    return identityProxy(req, res, next);
  }

  // Fallback
  next();
}

@Injectable()
export class GatewayProxyMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    return gatewayProxyDispatcher(req, res, next);
  }
}
