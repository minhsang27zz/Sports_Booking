import * as http from 'http';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { createProxyMiddleware, fixRequestBody } from 'http-proxy-middleware';
import { Request, Response, NextFunction } from 'express';
import {
  verifyBearerJwt,
  isAdminVerified,
  hasValidInternalSecret,
  createAdminJwtMiddleware,
  requireAdminJwtMiddleware,
  requireAuthenticatedJwtMiddleware,
  requireStaffOrAdminJwtMiddleware,
} from '../middlewares/jwt-auth.guard';
import {
  publicLeadsRateLimiter,
  publicTournamentWriteRateLimiter,
  publicTelemetryBatchRateLimiter,
} from '../middlewares/rate-limiter.middleware';

function normalizeLocalLoopbackUrl(rawUrl: string): string {
  return rawUrl.replace(/^(https?:\/\/)localhost(?=(?::\d+)?(?:\/|$))/i, '$1127.0.0.1');
}

const IDENTITY_URL = normalizeLocalLoopbackUrl(
  process.env.IDENTITY_SERVICE_URL || 'http://127.0.0.1:5001'
);
const BOOKING_URL = normalizeLocalLoopbackUrl(
  process.env.BOOKING_SERVICE_URL || 'http://127.0.0.1:5002'
);
const PAYMENT_URL = normalizeLocalLoopbackUrl(
  process.env.PAYMENT_SERVICE_URL || 'http://127.0.0.1:5003'
);
const AI_URL = normalizeLocalLoopbackUrl(
  process.env.AI_SERVICE_URL || 'http://127.0.0.1:5004'
);

const aiKeepAliveAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 64,
  maxFreeSockets: 16,
});

const requireAdminCampaignMetricsMiddleware = createAdminJwtMiddleware(
  'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền truy cập thống kê chiến dịch khuyến mãi.'
);

const requireAdminMarketingLeadsMiddleware = createAdminJwtMiddleware(
  'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền quản lý danh sách Marketing Leads.'
);

const requireAdminTournamentsMiddleware = createAdminJwtMiddleware(
  'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền quản trị Giải đấu & Sự kiện.'
);

const requireAdminRevenueAttributionMiddleware = createAdminJwtMiddleware(
  'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền xem báo cáo phân bổ doanh thu Marketing.'
);

const requireAdminPhase4BookingMiddleware = createAdminJwtMiddleware(
  'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền điều phối chiến dịch Win-Back & Thông báo hệ thống.'
);

function normalizePath(rawUrl?: string): string {
  const clean = (rawUrl || '/').split('?')[0];
  return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean;
}

type InternalProxyTarget = 'identity' | 'booking' | 'ai';

function resolveBlockedInternalTarget(path: string): InternalProxyTarget | null {
  if (
    path === '/api/internal/users' ||
    path.startsWith('/api/internal/users/') ||
    path === '/api/internal/loyalty' ||
    path.startsWith('/api/internal/loyalty/')
  ) {
    return 'identity';
  }

  if (
    path === '/api/promotions/internal' ||
    path.startsWith('/api/promotions/internal/') ||
    path === '/api/bookings/internal' ||
    path.startsWith('/api/bookings/internal/') ||
    path === '/api/internal/bookings' ||
    path.startsWith('/api/internal/bookings/') ||
    path === '/api/internal/tournaments' ||
    path.startsWith('/api/internal/tournaments/') ||
    path === '/api/internal/referrals' ||
    path.startsWith('/api/internal/referrals/') ||
    path === '/api/internal/notifications' ||
    path.startsWith('/api/internal/notifications/')
  ) {
    return 'booking';
  }

  if (path === '/api/ai/internal' || path.startsWith('/api/ai/internal/')) {
    return 'ai';
  }

  return null;
}

function isPublicMarketingLeadsRoute(path: string): boolean {
  return (
    path === '/api/marketing/leads' ||
    path === '/api/marketing/leads/unsubscribe' ||
    path === '/api/marketing/unsubscribe'
  );
}

function isAuthenticatedBookingPhase4Route(path: string): boolean {
  return (
    path === '/api/notifications' ||
    path.startsWith('/api/notifications/') ||
    path === '/api/wallet' ||
    path.startsWith('/api/wallet/') ||
    path === '/api/challenges' ||
    path.startsWith('/api/challenges/') ||
    path === '/api/referrals' ||
    path.startsWith('/api/referrals/')
  );
}

function isAuthenticatedIdentityMeRoute(path: string): boolean {
  return path === '/api/users/me' || path.startsWith('/api/users/me/');
}

function isPublicLeaderboardRoute(method: string, path: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') {
    return false;
  }
  return path === '/api/leaderboard' || path.startsWith('/api/leaderboard/');
}

function isAdminPhase4BookingRoute(path: string): boolean {
  return (
    path === '/api/admin/marketing/run-winback-cycle' ||
    path.startsWith('/api/admin/marketing/run-winback-cycle/') ||
    path === '/api/admin/notifications' ||
    path.startsWith('/api/admin/notifications/')
  );
}

function isAdminMarketingLeadsRoute(path: string): boolean {
  return (
    path === '/api/admin/marketing/leads' ||
    path.startsWith('/api/admin/marketing/leads/')
  );
}

function isAdminTournamentsRoute(path: string): boolean {
  return (
    path === '/api/admin/tournaments' ||
    path.startsWith('/api/admin/tournaments/')
  );
}

function isPublicTournamentWriteRateLimitedRoute(method: string, path: string): boolean {
  if (method !== 'POST') {
    return false;
  }
  return (
    /^\/api\/tournaments\/[^/]+\/register$/.test(path) ||
    /^\/api\/tournaments\/registrations\/[^/]+\/request-bank-refund$/.test(path)
  );
}

function isPublicTournamentsRoute(path: string): boolean {
  return path === '/api/tournaments' || path.startsWith('/api/tournaments/');
}

function isPublicBookingGetRoute(method: string, path: string): boolean {
  if (method !== 'GET') {
    return false;
  }
  return (
    path === '/api/bookings/slot-prices' ||
    path === '/api/promotions/active-banners' ||
    path === '/api/promotions/available' ||
    path === '/api/promotions'
  );
}

function isAuthenticatedBookingActionRoute(method: string, path: string): boolean {
  if (method === 'GET') {
    return (
      path === '/api/bookings/me' ||
      path === '/api/auth/bookings' ||
      /^\/api\/check-ins\/booking\/\d+$/.test(path)
    );
  }
  if (method !== 'POST') {
    return false;
  }
  return (
    path === '/api/promotions/validate' ||
    path === '/api/booking-holds/hold' ||
    /^\/api\/check-ins\/generate\/\d+$/.test(path)
  );
}

function isStaffOrAdminCheckInRoute(method: string, path: string): boolean {
  if (method === 'POST' && (path === '/api/check-ins/scan' || path === '/api/check-ins/verify')) {
    return true;
  }
  if (
    (method === 'PATCH' || method === 'POST') &&
    /^\/api\/check-ins\/[^/]+\/deliver-perks$/.test(path)
  ) {
    return true;
  }
  if (method === 'GET' && (path === '/api/check-ins' || path === '/api/check-ins/admin/list')) {
    return true;
  }
  return false;
}

function isAdminCampaignMetricsRoute(path: string): boolean {
  return (
    path === '/api/promotions/campaign-metrics' ||
    path.startsWith('/api/promotions/campaign-metrics/')
  );
}

function isAdminPricingRoute(path: string): boolean {
  return path.startsWith('/api/ai/pricing') || path.startsWith('/api/ai/admin/pricing');
}

function isAdminAutoMarketingRoute(path: string): boolean {
  return path.startsWith('/api/admin/auto-marketing');
}

function isPublicSportsNewsRoute(method: string, path: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') {
    return false;
  }
  return path === '/api/news' || path.startsWith('/api/news/');
}

function isAdminSportsNewsRoute(path: string): boolean {
  return path === '/api/admin/news' || path.startsWith('/api/admin/news/');
}

function isPublicMarketingPosterRoute(path: string): boolean {
  return (
    (path.startsWith('/api/ai/marketing/posters/') &&
      path.length > '/api/ai/marketing/posters/'.length) ||
    (path.startsWith('/api/ai/marketing/videos/') &&
      path.length > '/api/ai/marketing/videos/'.length) ||
    path === '/api/ai/marketing/hero-media'
  );
}

function isPublicMarketingTelemetryRoute(path: string): boolean {
  return path === '/api/ai/marketing/telemetry/batch';
}

function isAdminRevenueAttributionRoute(path: string): boolean {
  return (
    path === '/api/admin/marketing/revenue-attribution' ||
    path.startsWith('/api/admin/marketing/revenue-attribution/')
  );
}

function isAdminMarketingCopilotRoute(path: string): boolean {
  // Bảo vệ toàn bộ /api/ai/marketing/quick-suggestions*, /opportunities*, /campaigns*, /analytics*, /active-learning*, /webhook-logs*
  // bao gồm: /campaigns/draft, /campaigns/draft-with-media, /campaigns/generate-event-drip, /campaigns/drip/*,
  // /campaigns/:code/upload-media, /switch-poster-source, /regenerate, /generate-ab-variant, /promote-ab-winner,
  // /campaigns/:code/dispatch-social-webhook, /campaigns/:code/webhook-logs, /approve, /revoke
  return (
    path === '/api/ai/marketing/quick-suggestions' ||
    path.startsWith('/api/ai/marketing/quick-suggestions/') ||
    path === '/api/ai/marketing/opportunities' ||
    path.startsWith('/api/ai/marketing/opportunities/') ||
    path === '/api/ai/marketing/campaigns' ||
    path.startsWith('/api/ai/marketing/campaigns/') ||
    path === '/api/ai/marketing/analytics' ||
    path.startsWith('/api/ai/marketing/analytics/') ||
    path === '/api/ai/marketing/active-learning' ||
    path.startsWith('/api/ai/marketing/active-learning/') ||
    path === '/api/ai/marketing/webhook-logs' ||
    path.startsWith('/api/ai/marketing/webhook-logs/') ||
    path === '/api/ai/marketing/social' ||
    path.startsWith('/api/ai/marketing/social/') ||
    path.startsWith('/api/ai/marketing/hero-media/')
  );
}

/**
 * Kiểm tra xem request có phải multipart/form-data hay không.
 * Với multipart/form-data (upload ảnh poster/banner nhị phân), tuyệt đối KHÔNG gọi fixRequestBody
 * để giữ nguyên raw stream & Content-Length gốc đi thẳng tới microservice đích.
 */
function isMultipartRequest(req: any): boolean {
  const contentType = String(req?.headers?.['content-type'] || '').toLowerCase();
  return contentType.includes('multipart/form-data');
}

function safeFixRequestBody(proxyReq: any, req: any): void {
  if (isMultipartRequest(req)) {
    return;
  }
  fixRequestBody(proxyReq, req);
}

/**
 * Gỡ bỏ toàn bộ header x-user-* giả mạo từ client và tiêm lại giá trị đã xác thực từ JWT.
 * Chạy TRƯỚC fixRequestBody để không bao giờ gây lỗi ERR_HTTP_HEADERS_SENT khi body được ghi vào stream.
 */
function forwardVerifiedUserHeaders(proxyReq: any, req: any): void {
  if (!proxyReq || proxyReq.headersSent) {
    return;
  }

  proxyReq.removeHeader('x-user-role');
  proxyReq.removeHeader('x-user-id');
  proxyReq.removeHeader('x-user-name');
  proxyReq.removeHeader('x-branch-id');

  const authHeader = (req?.headers?.['authorization'] || '') as string;
  if (!authHeader) {
    return;
  }

  const verified = verifyBearerJwt(authHeader);
  if (verified.valid && verified.payload) {
    const payload = verified.payload;
    if (verified.role) {
      proxyReq.setHeader('x-user-role', verified.role);
    }

    const resolvedUserId = verified.userId ?? payload.userId ?? payload.id ?? payload.sub;
    if (
      resolvedUserId !== undefined &&
      resolvedUserId !== null &&
      String(resolvedUserId).trim() !== ''
    ) {
      proxyReq.setHeader('x-user-id', String(resolvedUserId));
    }

    const resolvedUsername =
      verified.username ??
      payload.username ??
      payload.name ??
      payload.full_name ??
      payload.fullname;
    if (
      resolvedUsername !== undefined &&
      resolvedUsername !== null &&
      String(resolvedUsername).trim() !== ''
    ) {
      const rawName = String(resolvedUsername).trim();
      const safeHeaderName = /^[\x20-\x7E]+$/.test(rawName)
        ? rawName
        : encodeURIComponent(rawName);
      proxyReq.setHeader('x-user-name', safeHeaderName);
    }

    const resolvedBranchId = verified.branchId ?? payload.branchId ?? payload.branch_id;
    if (
      resolvedBranchId !== undefined &&
      resolvedBranchId !== null &&
      String(resolvedBranchId).trim() !== ''
    ) {
      proxyReq.setHeader('x-branch-id', String(resolvedBranchId));
    }
  }
}

const proxyErrorHandler = (err: any, _req: any, res: any) => {
  if (res && !res.headersSent && typeof res.status === 'function') {
    res.status(502).json({
      success: false,
      message: 'Dịch vụ tạm thời bận hoặc đang khởi động, vui lòng thử lại sau.',
    });
  } else if (res && typeof res.end === 'function') {
    // Raw WebSocket socket fallback on upgrade error
    try {
      res.end();
    } catch {}
  }
};

// 1. Proxy cho Identity & Catalog Service (Port 5001) - Chuyển tiếp x-user-id / x-user-role đã xác thực từ JWT
export const identityProxy = createProxyMiddleware({
  target: IDENTITY_URL,
  changeOrigin: true,
  logLevel: 'warn',
  onProxyReq: (proxyReq: any, req: any) => {
    forwardVerifiedUserHeaders(proxyReq, req);
    safeFixRequestBody(proxyReq, req);
  },
  onError: proxyErrorHandler,
});

// 2. Proxy cho Booking Service (Port 5002) - Xác thực & chuyển tiếp x-user-role / x-user-id / x-user-name chống spoofing
export const bookingProxy = createProxyMiddleware({
  target: BOOKING_URL,
  changeOrigin: true,
  logLevel: 'warn',
  ws: false,
  onProxyReq: (proxyReq: any, req: any) => {
    forwardVerifiedUserHeaders(proxyReq, req);
    safeFixRequestBody(proxyReq, req);
  },
  onError: proxyErrorHandler,
});

// 2b. Proxy chuyên biệt cho Socket.io (/socket.io -> Booking Service Port 5002)
// Hỗ trợ mượt mà cả HTTP Long-Polling lẫn WebSocket Upgrade (upgrade được gắn tường minh tại main.ts)
export const socketIoProxy = createProxyMiddleware({
  target: BOOKING_URL,
  changeOrigin: true,
  logLevel: 'warn',
  ws: false,
  onProxyReqWs: (_proxyReq: any, _req: any, socket: any) => {
    socket.on('error', () => {});
  },
  onError: proxyErrorHandler,
});

// 3. Proxy cho Payment Service (Port 5003)
export const paymentProxy = createProxyMiddleware({
  target: PAYMENT_URL,
  changeOrigin: true,
  logLevel: 'warn',
  onProxyReq: (proxyReq: any, req: any) => {
    forwardVerifiedUserHeaders(proxyReq, req);
    safeFixRequestBody(proxyReq, req);
  },
  onError: proxyErrorHandler,
});

// 4. Proxy cho AI Service (Port 5004) - Hỗ trợ SSE Streaming, Multipart Upload Streaming & Forwarding Verified User Role
export const aiProxy = createProxyMiddleware({
  target: AI_URL,
  agent: AI_URL.startsWith('http://') ? aiKeepAliveAgent : undefined,
  changeOrigin: true,
  logLevel: 'warn',
  proxyTimeout: 300000,
  timeout: 300000,
  onProxyReq: (proxyReq: any, req: any) => {
    // Tiêm thông tin định danh từ JWT hợp lệ trước khi xử lý body; bỏ qua fixRequestBody nếu là multipart/form-data
    forwardVerifiedUserHeaders(proxyReq, req);
    safeFixRequestBody(proxyReq, req);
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
    if (proxyRes.headers['x-ai-latency-ms']) {
      res.setHeader('X-AI-Latency-Ms', proxyRes.headers['x-ai-latency-ms']);
    }
  },
  onError: proxyErrorHandler,
});

/**
 * Smart Gateway Dispatcher Handler cho Express/NestJS:
 * Tự động phân tích URI path và chuyển hướng chính xác đến Microservice tương ứng
 */
export function gatewayProxyDispatcher(req: Request, res: Response, next: NextFunction) {
  const path = normalizePath(req.path || req.url || '/');

  // Root hoặc Test endpoint hoặc Swagger Docs hoặc Dashboard Aggregator
  if (
    path === '/' ||
    path === '/api/test' ||
    path.startsWith('/api/docs') ||
    path.startsWith('/api/admin/dashboard')
  ) {
    return next();
  }

  // Socket.io Polling & WebSocket Routes -> Booking Service (Port 5002)
  if (path.startsWith('/socket.io')) {
    return socketIoProxy(req, res, next);
  }

  // CHẶN TRUY CẬP NGOÀI TỚI TOÀN BỘ ENDPOINT NỘI BỘ:
  // - Identity: /api/internal/users/*, /api/internal/loyalty/*
  // - Booking: /api/promotions/internal/*, /api/bookings/internal/*, /api/internal/bookings/*, /api/internal/tournaments/*, /api/internal/referrals/*, /api/internal/notifications/*
  // - AI: /api/ai/internal/*
  // Chỉ cho phép đi qua Gateway nếu mang header x-internal-secret hợp lệ; ngược lại trả HTTP 403.
  const internalTarget = resolveBlockedInternalTarget(path);
  if (internalTarget) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    if (!hasValidInternalSecret(req)) {
      return res.status(403).json({
        success: false,
        statusCode: 403,
        message: 'FORBIDDEN: Endpoint nội bộ chỉ dành cho giao tiếp giữa các Microservices.',
      });
    }
    if (internalTarget === 'identity') {
      return identityProxy(req, res, next);
    }
    if (internalTarget === 'ai') {
      return aiProxy(req, res, next);
    }
    return bookingProxy(req, res, next);
  }

  // PUBLIC GET Community Leaderboard -> Booking Service Port 5002 (tự động tiêm x-user-id nếu có JWT hợp lệ)
  if (isPublicLeaderboardRoute(req.method, path)) {
    return bookingProxy(req, res, next);
  }

  // AUTHENTICATED JWT Gate (Phase 4 Customer Retention & Loyalty -> Booking Service Port 5002):
  // /api/notifications*, /api/wallet*, /api/challenges*, /api/referrals*
  if (isAuthenticatedBookingPhase4Route(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireAuthenticatedJwtMiddleware(req, res, () => bookingProxy(req, res, next));
  }

  // AUTHENTICATED JWT Gate (Phase 4 User Preferences & Loyalty -> Identity Service Port 5001):
  // /api/users/me/preferences, /api/users/me/loyalty
  if (isAuthenticatedIdentityMeRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireAuthenticatedJwtMiddleware(req, res, () => identityProxy(req, res, next));
  }

  // ADMIN-ONLY Phase 4 Booking Operations (Role 1 JWT -> Booking Service Port 5002):
  // /api/admin/marketing/run-winback-cycle, /api/admin/notifications/*
  if (isAdminPhase4BookingRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireAdminPhase4BookingMiddleware(req, res, () => bookingProxy(req, res, next));
  }

  // PUBLIC GET Booking & Promotions Routes (KHÔNG yêu cầu JWT, độ trễ tối thiểu -> Booking Service Port 5002)
  // Bao gồm: GET /api/bookings/slot-prices, GET /api/promotions/active-banners, GET /api/promotions/available, GET /api/promotions
  if (isPublicBookingGetRoute(req.method, path)) {
    return bookingProxy(req, res, next);
  }

  // PUBLIC GET /api/ai/marketing/posters/:filename (Không yêu cầu JWT, chuyển thẳng sang AI Service Port 5004 cho Banner & thẻ <img>)
  if ((req.method === 'GET' || req.method === 'HEAD') && isPublicMarketingPosterRoute(path)) {
    return aiProxy(req, res, next);
  }

  // PUBLIC GET SPORTY AI Sports News (/api/news, /api/news/* -> AI Service Port 5004; tự động chuyển tiếp JWT nếu user đã đăng nhập)
  if (isPublicSportsNewsRoute(req.method, path)) {
    return aiProxy(req, res, next);
  }

  // ADMIN-ONLY SPORTY AI Sports News Management (Role 1 JWT bắt buộc -> AI Service Port 5004)
  if (isAdminSportsNewsRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireAdminJwtMiddleware(req, res, () => aiProxy(req, res, next));
  }

  // PUBLIC POST /api/ai/marketing/telemetry/batch (Upper-funnel batch telemetry -> AI Service Port 5004, chống spam 120 req/min)
  if (isPublicMarketingTelemetryRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return publicTelemetryBatchRateLimiter(req, res, () => aiProxy(req, res, next));
  }

  // ADMIN-ONLY Revenue Attribution (Role 1 JWT hoặc x-internal-secret -> Booking Service Port 5002)
  if (isAdminRevenueAttributionRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    if (hasValidInternalSecret(req)) {
      return bookingProxy(req, res, next);
    }
    return requireAdminRevenueAttributionMiddleware(req, res, () => bookingProxy(req, res, next));
  }

  // ADMIN-ONLY RBAC Gate (HTTP 403): GET /api/promotions/campaign-metrics -> Booking Service Port 5002
  if (isAdminCampaignMetricsRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireAdminCampaignMetricsMiddleware(req, res, () => bookingProxy(req, res, next));
  }

  // AUTHENTICATED JWT Gate (user | staff | admin, HTTP 401 nếu thiếu/sai JWT):
  // POST /api/promotions/validate & POST /api/booking-holds/hold -> Booking Service Port 5002
  if (isAuthenticatedBookingActionRoute(req.method, path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireAuthenticatedJwtMiddleware(req, res, () => bookingProxy(req, res, next));
  }

  // STAFF + ADMIN ONLY RBAC Gate (HTTP 401 nếu chưa đăng nhập, HTTP 403 nếu user Role 3):
  // POST /api/check-ins/scan, POST /api/check-ins/verify, PATCH /api/check-ins/:id/deliver-perks, GET /api/check-ins
  // (Giữ nguyên GET /api/check-ins/booking/:id và POST /api/check-ins/generate/:id cho khách hàng đã đăng nhập xem mã QR của mình)
  if (isStaffOrAdminCheckInRoute(req.method, path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireStaffOrAdminJwtMiddleware(req, res, () => bookingProxy(req, res, next));
  }

  // AI Marketing Co-Pilot Phase 1 & Phase 2 Admin-Only RBAC Gate (role === 'admin' / role_id === 1 qua JWT hợp lệ)
  // Bảo vệ toàn bộ /api/ai/marketing/opportunities và /api/ai/marketing/campaigns* (bao gồm POST .../campaigns/:code/revoke)
  if (isAdminMarketingCopilotRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireAdminJwtMiddleware(req, res, () => aiProxy(req, res, next));
  }

  // AI Dynamic Pricing Admin-Only RBAC Gate (role === 'admin' / role_id === 1 qua JWT hợp lệ)
  if (isAdminPricingRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }

    const authHeader = (req.headers['authorization'] || '') as string;
    const verified = verifyBearerJwt(authHeader);

    if (!isAdminVerified(verified)) {
      return res.status(403).json({
        success: false,
        statusCode: 403,
        message:
          'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền truy cập API Định giá Động AI.',
      });
    }
    return aiProxy(req, res, next);
  }

  // AI Auto-Marketing Admin-Only RBAC Gate (role === 'admin' / role_id === 1 qua JWT hợp lệ)
  if (isAdminAutoMarketingRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }

    const authHeader = (req.headers['authorization'] || '') as string;
    const verified = verifyBearerJwt(authHeader);

    if (!isAdminVerified(verified)) {
      return res.status(403).json({
        success: false,
        statusCode: 403,
        message:
          'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền truy cập API AI Auto-Marketing.',
      });
    }
    return aiProxy(req, res, next);
  }

  // PUBLIC Marketing Leads Capture & Unsubscribe (Rate-limited chống spam -> AI Service Port 5004)
  if (isPublicMarketingLeadsRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return publicLeadsRateLimiter(req, res, () => aiProxy(req, res, next));
  }

  // ADMIN-ONLY Marketing Leads Management (Role 1 JWT bắt buộc -> AI Service Port 5004)
  if (isAdminMarketingLeadsRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireAdminMarketingLeadsMiddleware(req, res, () => aiProxy(req, res, next));
  }

  // ADMIN-ONLY Tournaments Management (Role 1 JWT bắt buộc -> Booking Service Port 5002)
  if (isAdminTournamentsRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    return requireAdminTournamentsMiddleware(req, res, () => bookingProxy(req, res, next));
  }

  // PUBLIC Tournaments Hub, Registration & Status (Anti-spam rate limit trên POST register & request-bank-refund -> Booking Service Port 5002)
  // Lưu ý: bookingProxy tự động tiêm x-user-* nếu khách đã đăng nhập JWT hợp lệ, và gỡ bỏ header giả mạo nếu là guest.
  if (isPublicTournamentsRoute(path)) {
    if (req.method === 'OPTIONS') {
      return next();
    }
    if (isPublicTournamentWriteRateLimitedRoute(req.method, path)) {
      return publicTournamentWriteRateLimiter(req, res, () => bookingProxy(req, res, next));
    }
    return bookingProxy(req, res, next);
  }

  if (path.startsWith('/api/ai')) {
    return aiProxy(req, res, next);
  }

  // Payment Cancel Booking Route (handled by Booking Service)
  if (path.startsWith('/api/payment/cancel-booking')) {
    return bookingProxy(req, res, next);
  }

  // Payment Service Routes (bao gồm /api/payment*, /api/payments*, /api/admin/payments*, /api/vietqr*, /api/webhooks/sepay*)
  if (
    path.startsWith('/api/payment') ||
    path.startsWith('/api/payments') ||
    path.startsWith('/api/admin/payments') ||
    path.startsWith('/api/vietqr') ||
    path.startsWith('/api/webhooks/sepay')
  ) {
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
    path.startsWith('/api/internal/bookings') ||
    path.startsWith('/api/internal/tournaments')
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
