import * as crypto from 'crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import * as jwt from 'jsonwebtoken';

export const ROLE_MAP: Record<number, string> = {
  1: 'admin',
  2: 'staff',
  3: 'user',
};

export interface VerifiedJwtResult {
  valid: boolean;
  payload?: Record<string, any>;
  role?: string;
  roleId?: number;
  userId?: string;
  username?: string;
  branchId?: string;
  reason?: string;
}

export function getJwtSecret(): string {
  return process.env.JWT_SECRET || 'sporty_jwt_super_secret_key_2026';
}

export function getInternalServiceSecret(): string {
  return (process.env.INTERNAL_SERVICE_SECRET || 'sporty_internal_secret_2026').trim();
}

export function getAllowedInternalServiceSecrets(): string[] {
  const explicit = (process.env.INTERNAL_SERVICE_SECRET || '').trim();
  if (explicit) {
    return [explicit];
  }
  return Array.from(new Set(['sporty_internal_secret_2026', getJwtSecret().trim()].filter(Boolean)));
}

/**
 * Xác thực Bearer JWT từ header Authorization sử dụng JWT_SECRET trong .env
 * và chuẩn hóa role từ role_id (1: admin, 2: staff, 3: user).
 */
export function verifyBearerJwt(authHeader?: string): VerifiedJwtResult {
  if (!authHeader || typeof authHeader !== 'string') {
    return { valid: false, reason: 'missing_authorization_header' };
  }

  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) {
    return { valid: false, reason: 'invalid_authorization_scheme' };
  }

  const token = trimmed.slice(7).trim();
  if (!token) {
    return { valid: false, reason: 'empty_bearer_token' };
  }

  try {
    const payload = jwt.verify(token, getJwtSecret()) as Record<string, any>;
    const rawRoleId = Number(payload?.role_id ?? payload?.roleId ?? 0);
    const roleId = Number.isFinite(rawRoleId) && rawRoleId > 0 ? rawRoleId : undefined;
    const resolvedRole = String(payload?.role || (roleId ? ROLE_MAP[roleId] : '') || 'user').toLowerCase();
    const rawUserId = payload?.userId ?? payload?.id ?? payload?.sub;
    const rawUsername = payload?.username ?? payload?.name ?? payload?.full_name ?? payload?.fullname;
    const rawBranchId = payload?.branchId ?? payload?.branch_id;

    return {
      valid: true,
      payload,
      role: resolvedRole,
      roleId,
      userId: rawUserId !== undefined && rawUserId !== null ? String(rawUserId) : undefined,
      username: rawUsername !== undefined && rawUsername !== null ? String(rawUsername) : undefined,
      branchId: rawBranchId !== undefined && rawBranchId !== null ? String(rawBranchId) : undefined,
    };
  } catch {
    return { valid: false, reason: 'invalid_or_expired_token' };
  }
}

/**
 * Kiểm tra quyền Quản trị viên (Admin - role === 'admin' || role_id === 1)
 * từ kết quả VerifiedJwtResult hoặc trực tiếp từ header Authorization.
 */
export function isAdminVerified(verifiedOrAuthHeader?: VerifiedJwtResult | string): boolean {
  const verified: VerifiedJwtResult =
    typeof verifiedOrAuthHeader === 'string'
      ? verifyBearerJwt(verifiedOrAuthHeader)
      : verifiedOrAuthHeader || { valid: false };

  if (!verified.valid) {
    return false;
  }

  const roleId =
    verified.roleId ?? Number(verified.payload?.role_id ?? verified.payload?.roleId ?? 0);
  return verified.role === 'admin' || roleId === 1;
}

/**
 * Kiểm tra quyền Nhân viên hoặc Quản trị viên (Staff/Admin - role === 'admin' | 'staff' || roleId === 1 | 2)
 * từ kết quả VerifiedJwtResult hoặc trực tiếp từ header Authorization.
 */
export function isStaffOrAdminVerified(verifiedOrAuthHeader?: VerifiedJwtResult | string): boolean {
  const verified: VerifiedJwtResult =
    typeof verifiedOrAuthHeader === 'string'
      ? verifyBearerJwt(verifiedOrAuthHeader)
      : verifiedOrAuthHeader || { valid: false };

  if (!verified.valid) {
    return false;
  }

  const roleId =
    verified.roleId ?? Number(verified.payload?.role_id ?? verified.payload?.roleId ?? 0);
  return (
    verified.role === 'admin' ||
    verified.role === 'staff' ||
    roleId === 1 ||
    roleId === 2
  );
}

/**
 * Xác thực khóa nội bộ x-internal-secret cho giao tiếp giữa các Microservices
 * sử dụng so sánh constant-time (crypto.timingSafeEqual) chống timing attack.
 */
export function hasValidInternalSecret(req?: Request | { headers?: Record<string, any> }): boolean {
  const rawHeader = req?.headers?.['x-internal-secret'];
  const providedValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!providedValue || typeof providedValue !== 'string') {
    return false;
  }

  const provided = providedValue.trim();
  const allowed = getAllowedInternalServiceSecrets();
  if (!provided || allowed.length === 0) {
    return false;
  }

  const providedBuf = Buffer.from(provided, 'utf8');
  return allowed.some((expected) => {
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (providedBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
  });
}

function attachVerifiedUserToRequest(req: Request, verified: VerifiedJwtResult): void {
  (req as any).user = {
    ...(verified.payload || {}),
    role: verified.role,
    role_id: verified.roleId,
    userId: verified.userId,
    username: verified.username,
    branchId: verified.branchId,
  };
}

/**
 * Factory tạo Express middleware bắt buộc JWT hợp lệ cho mọi vai trò (user | staff | admin).
 * Trả về HTTP 401 nếu thiếu hoặc token không hợp lệ.
 */
export function createAuthenticatedJwtMiddleware(
  unauthorizedMessage = 'UNAUTHORIZED: Token JWT không hợp lệ hoặc thiếu xác thực.'
) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') {
      return next();
    }

    const authHeader = (req.headers['authorization'] || '') as string;
    const verified = verifyBearerJwt(authHeader);

    if (!verified.valid) {
      return res.status(401).json({
        success: false,
        statusCode: 401,
        message: unauthorizedMessage,
      });
    }

    attachVerifiedUserToRequest(req, verified);
    return next();
  };
}

/**
 * Factory tạo Express middleware bắt buộc quyền Nhân viên (Role 2) hoặc Quản trị viên (Role 1).
 * Trả về HTTP 401 nếu chưa đăng nhập / token sai; trả về HTTP 403 nếu là khách hàng (user - Role 3).
 */
export function createStaffOrAdminJwtMiddleware(
  unauthorizedMessage = 'UNAUTHORIZED: Vui lòng đăng nhập bằng tài khoản Nhân viên hoặc Quản trị viên.',
  forbiddenMessage = 'FORBIDDEN: Chỉ Nhân viên (Staff - Role 2) hoặc Quản trị viên (Admin - Role 1) mới có quyền thực hiện thao tác này.'
) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') {
      return next();
    }

    const authHeader = (req.headers['authorization'] || '') as string;
    const verified = verifyBearerJwt(authHeader);

    if (!verified.valid) {
      return res.status(401).json({
        success: false,
        statusCode: 401,
        message: unauthorizedMessage,
      });
    }

    if (!isStaffOrAdminVerified(verified)) {
      return res.status(403).json({
        success: false,
        statusCode: 403,
        message: forbiddenMessage,
      });
    }

    attachVerifiedUserToRequest(req, verified);
    return next();
  };
}

/**
 * Factory tạo Express middleware bắt buộc JWT hợp lệ có quyền Admin (Role 1).
 * Cho phép OPTIONS đi qua để CORS preflight hoạt động bình thường;
 * trả HTTP 403 đối với user/staff hoặc token thiếu/không hợp lệ.
 */
export function createAdminJwtMiddleware(
  forbiddenMessage = 'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền truy cập.'
) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') {
      return next();
    }

    const authHeader = (req.headers['authorization'] || '') as string;
    const verified = verifyBearerJwt(authHeader);

    if (!isAdminVerified(verified)) {
      return res.status(403).json({
        success: false,
        statusCode: 403,
        message: forbiddenMessage,
      });
    }

    attachVerifiedUserToRequest(req, verified);
    return next();
  };
}

/**
 * Middleware tái sử dụng mặc định yêu cầu JWT hợp lệ (user | staff | admin) -> HTTP 401 nếu chưa đăng nhập.
 */
export const requireAuthenticatedJwtMiddleware = createAuthenticatedJwtMiddleware(
  'UNAUTHORIZED: Vui lòng đăng nhập với Bearer JWT hợp lệ để tiếp tục.'
);

/**
 * Middleware tái sử dụng mặc định yêu cầu quyền Staff/Admin (Role 1-2) -> HTTP 401 nếu chưa đăng nhập, HTTP 403 nếu user (Role 3).
 */
export const requireStaffOrAdminJwtMiddleware = createStaffOrAdminJwtMiddleware(
  'UNAUTHORIZED: Vui lòng đăng nhập với tài khoản Nhân viên hoặc Quản trị viên để quét mã Check-in.',
  'FORBIDDEN: Chỉ Nhân viên (Staff - Role 2) hoặc Quản trị viên (Admin - Role 1) mới có quyền truy cập nghiệp vụ Check-in & Phát quà.'
);

/**
 * Middleware tái sử dụng mặc định yêu cầu JWT Admin (Role 1) -> HTTP 403 nếu không đạt.
 */
export const requireAdminJwtMiddleware = createAdminJwtMiddleware(
  'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền truy cập API AI Marketing Co-Pilot.'
);

/**
 * NestJS Guard xác thực JWT hợp lệ sử dụng chung verifyBearerJwt.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (req?.method === 'OPTIONS') {
      return true;
    }

    const authHeader = (req?.headers?.['authorization'] || '') as string;
    const verified = verifyBearerJwt(authHeader);
    if (!verified.valid) {
      throw new UnauthorizedException({
        success: false,
        statusCode: 401,
        message: 'UNAUTHORIZED: Token JWT không hợp lệ hoặc thiếu xác thực.',
      });
    }

    attachVerifiedUserToRequest(req, verified);
    return true;
  }
}

/**
 * NestJS Guard xác thực nghiêm ngặt quyền Quản trị viên (Admin - Role 1), trả về HTTP 403 nếu không đạt.
 */
@Injectable()
export class AdminJwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (req?.method === 'OPTIONS') {
      return true;
    }

    const authHeader = (req?.headers?.['authorization'] || '') as string;
    const verified = verifyBearerJwt(authHeader);
    if (!isAdminVerified(verified)) {
      throw new ForbiddenException({
        success: false,
        statusCode: 403,
        message: 'FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền truy cập.',
      });
    }

    attachVerifiedUserToRequest(req, verified);
    return true;
  }
}
