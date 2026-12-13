import * as crypto from 'crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

export interface VerifiedJwtClaims {
  userId: number | null;
  roleId: number | null;
  role: string | null;
  isAdmin: boolean;
  isStaff: boolean;
  username?: string | null;
  email?: string | null;
  phone?: string | null;
}

export function getJwtSecret(): string {
  return (process.env.JWT_SECRET || 'sporty_jwt_super_secret_key_2026').trim();
}

export function getBookingInternalSecret(): string {
  return (process.env.INTERNAL_SERVICE_SECRET || 'sporty_internal_secret_2026').trim();
}

export function getIdentityInternalSecret(): string {
  return (
    process.env.INTERNAL_SERVICE_SECRET ||
    process.env.JWT_SECRET ||
    'sporty_jwt_super_secret_key_2026'
  ).trim();
}

export function getAiInternalSecret(): string {
  return (process.env.INTERNAL_SERVICE_SECRET || 'sporty_internal_secret_2026').trim();
}

export function getUnsubscribeHmacSecret(): string {
  return (
    process.env.UNSUBSCRIBE_HMAC_SECRET ||
    process.env.JWT_SECRET ||
    'sporty_jwt_super_secret_key_2026'
  ).trim();
}

function safeEqualString(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Xác thực header x-internal-secret (chấp nhận cả chuẩn INTERNAL_SERVICE_SECRET/sporty_internal_secret_2026
 * lẫn chuẩn fallback JWT_SECRET/sporty_jwt_super_secret_key_2026 của 1-identity-catalog-service để giao tiếp nội bộ liền mạch).
 */
export function isValidInternalSecret(secretHeader?: string): boolean {
  const provided = typeof secretHeader === 'string' ? secretHeader.trim() : '';
  if (!provided) return false;

  const candidates = new Set<string>([
    getBookingInternalSecret(),
    getIdentityInternalSecret(),
  ]);

  for (const expected of candidates) {
    if (safeEqualString(provided, expected)) {
      return true;
    }
  }
  return false;
}

export function assertValidInternalSecret(secretHeader?: string): void {
  if (!isValidInternalSecret(secretHeader)) {
    throw new ForbiddenException(
      'FORBIDDEN: Thiếu hoặc sai header x-internal-secret hợp lệ cho endpoint nội bộ giữa các Microservices.',
    );
  }
}

/**
 * Xác thực tùy chọn Bearer JWT (hoặc raw token từ Socket.io auth/query).
 */
export function parseJwtClaimsOptional(authorizationOrToken?: string | null): VerifiedJwtClaims | null {
  if (!authorizationOrToken || typeof authorizationOrToken !== 'string') return null;
  const trimmed = authorizationOrToken.trim();
  if (!trimmed) return null;

  const token = trimmed.toLowerCase().startsWith('bearer ') ? trimmed.slice(7).trim() : trimmed;
  const parts = token.match(/^([\w-]+)\.([\w-]+)\.([\w-]+)$/);
  if (!parts) return null;

  const [, header, payload, signature] = parts;
  try {
    const secret = getJwtSecret();
    if (!secret) return null;
    const expected = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;

    const headerObj = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    if (headerObj?.alg !== 'HS256') return null;

    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const now = Date.now() / 1000;
    if (typeof claims.exp === 'number' && claims.exp <= now) return null;
    if (typeof claims.nbf === 'number' && claims.nbf > now) return null;

    const uid = Number(claims.sub ?? claims.id ?? claims.userId ?? claims.user_id);
    const userId = Number.isSafeInteger(uid) && uid > 0 ? uid : null;
    const rawRoleId = claims.role_id ?? claims.roleId;
    const roleId =
      rawRoleId !== undefined && rawRoleId !== null && Number.isFinite(Number(rawRoleId))
        ? Number(rawRoleId)
        : null;
    const role = claims.role ? String(claims.role).toLowerCase() : null;
    const isAdmin = roleId === 1 || role === 'admin' || role === '1';
    const isStaff = isAdmin || roleId === 2 || role === 'staff' || role === '2';

    return {
      userId,
      roleId,
      role,
      isAdmin,
      isStaff,
      username: claims.username || claims.name || claims.full_name || null,
      email: claims.email || null,
      phone: claims.phone || null,
    };
  } catch {
    return null;
  }
}

/**
 * Lấy danh tính người dùng từ JWT đã xác thực hoặc header x-user-id do API Gateway chuyển tiếp.
 */
export function resolveAuthenticatedUserOptional(
  authorization?: string,
  xUserIdHeader?: string,
  xUserRoleHeader?: string,
): VerifiedJwtClaims | null {
  const fromJwt = parseJwtClaimsOptional(authorization);
  if (fromJwt && fromJwt.userId) {
    return fromJwt;
  }

  if (xUserIdHeader !== undefined && xUserIdHeader !== null && String(xUserIdHeader).trim() !== '') {
    const uid = Number(xUserIdHeader);
    if (Number.isSafeInteger(uid) && uid > 0) {
      const roleStr = String(xUserRoleHeader || 'user').trim().toLowerCase();
      const isAdmin = roleStr === 'admin' || roleStr === '1';
      const isStaff = isAdmin || roleStr === 'staff' || roleStr === '2';
      return {
        userId: uid,
        roleId: isAdmin ? 1 : isStaff ? 2 : 3,
        role: roleStr || 'user',
        isAdmin,
        isStaff,
      };
    }
  }

  return null;
}

export function assertAuthenticatedUser(
  authorization?: string,
  xUserIdHeader?: string,
  xUserRoleHeader?: string,
): VerifiedJwtClaims & { userId: number } {
  const user = resolveAuthenticatedUserOptional(authorization, xUserIdHeader, xUserRoleHeader);
  if (!user || !user.userId) {
    throw new UnauthorizedException('Vui lòng đăng nhập để sử dụng tính năng này.');
  }
  return user as VerifiedJwtClaims & { userId: number };
}

export function assertAdminOrInternal(
  authorization?: string,
  internalSecret?: string,
  xUserRoleHeader?: string,
): VerifiedJwtClaims {
  if (isValidInternalSecret(internalSecret)) {
    return { userId: 1, roleId: 1, role: 'admin', isAdmin: true, isStaff: true, username: 'InternalService' };
  }
  if (authorization) {
    const claims = parseJwtClaimsOptional(authorization);
    if (!claims) {
      throw new UnauthorizedException('Phiên đăng nhập không hợp lệ hoặc đã hết hạn.');
    }
    if (!claims.isAdmin) {
      throw new ForbiddenException('FORBIDDEN: Chỉ Quản trị viên (Admin - Role 1) mới có quyền thực hiện thao tác này.');
    }
    return claims;
  }
  if (xUserRoleHeader && ['admin', '1'].includes(String(xUserRoleHeader).trim().toLowerCase())) {
    return { userId: 1, roleId: 1, role: 'admin', isAdmin: true, isStaff: true, username: 'GatewayAdmin' };
  }
  throw new UnauthorizedException('Yêu cầu Admin JWT (Role 1) hoặc x-internal-secret hợp lệ.');
}

/**
 * Chuẩn hóa slug bộ môn cho Socket.io room `sport:{sportSlug}` (accent-insensitive).
 */
export function normalizeSportSlug(raw?: string | null): string {
  const s = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
  if (!s) return '';
  if (s.includes('bong da') || s.includes('football') || s.includes('soccer') || s.includes('futsal')) return 'football';
  if (s.includes('cau long') || s.includes('badminton')) return 'badminton';
  if (s.includes('pickleball')) return 'pickleball';
  if (s.includes('tennis') || s.includes('quan vot')) return 'tennis';
  if (s.includes('bong ro') || s.includes('basketball')) return 'basketball';
  if (s.includes('bong chuyen') || s.includes('volleyball')) return 'volleyball';
  return s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Sinh HMAC-SHA256 1-Click Unsubscribe Token khớp 1:1 với 4-ai-service:
 * payload_b64url = base64url(JSON.stringify({ email, phone, user_id })) (khóa sắp xếp alphabet)
 * sig = HMAC-SHA256(secret, payload_b64url).hex
 * token = `${payload_b64url}.${sig}`
 */
export function generateUnsubscribeToken(params: {
  email?: string | null;
  phone?: string | null;
  user_id?: number | null;
}): string {
  const canonicalPayload = JSON.stringify({
    email: params.email ? String(params.email).trim().toLowerCase() : null,
    phone: params.phone ? String(params.phone).trim() : null,
    user_id: params.user_id !== undefined && params.user_id !== null ? Number(params.user_id) : null,
  });
  const payloadB64Url = Buffer.from(canonicalPayload, 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getUnsubscribeHmacSecret())
    .update(payloadB64Url)
    .digest('hex');
  return `${payloadB64Url}.${sig}`;
}

export function buildUnsubscribeUrl(params: {
  email?: string | null;
  phone?: string | null;
  user_id?: number | null;
}): string {
  const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
  const token = generateUnsubscribeToken(params);
  return `${frontendUrl}/unsubscribe?token=${encodeURIComponent(token)}`;
}
