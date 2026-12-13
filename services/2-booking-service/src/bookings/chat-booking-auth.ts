import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';

export function requireChatCustomer(authorization?: string): number {
  const parts = authorization?.match(/^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/i);
  if (!parts) throw new UnauthorizedException('Bạn cần đăng nhập');
  const [, header, payload, signature] = parts;
  let claims: Record<string, unknown>;
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT configuration missing');
    const expected = createHmac('sha256', secret).update(header + '.' + payload).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error();
    if (JSON.parse(Buffer.from(header, 'base64url').toString()).alg !== 'HS256') throw new Error();
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const now = Date.now() / 1000;
    if (typeof claims.exp !== 'number' || claims.exp <= now
      || (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now))) throw new Error();
  } catch {
    throw new UnauthorizedException('Phiên đăng nhập không hợp lệ hoặc đã hết hạn');
  }
  const id = Number(claims.sub ?? claims.id ?? claims.userId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new UnauthorizedException('Phiên đăng nhập không hợp lệ');
  if (!['user', 'customer', '3'].includes(String(claims.role ?? claims.role_id).toLowerCase())) {
    throw new ForbiddenException('Chỉ tài khoản khách hàng có thể giữ chỗ qua chatbot');
  }
  return id;
}
