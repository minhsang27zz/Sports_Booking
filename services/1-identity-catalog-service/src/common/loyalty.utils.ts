import * as crypto from 'crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';

export type LoyaltyTier = 'BRONZE' | 'SILVER' | 'GOLD' | 'PRO';

export const TIER_ORDER: Record<LoyaltyTier, number> = {
  BRONZE: 0,
  SILVER: 1,
  GOLD: 2,
  PRO: 3,
};

export const TIER_THRESHOLDS: Record<LoyaltyTier, number> = {
  BRONZE: 0,
  SILVER: 300,
  GOLD: 1000,
  PRO: 2500,
};

export function computeLoyaltyTier(points: number): LoyaltyTier {
  const safePoints = Math.max(0, Math.floor(Number(points) || 0));
  if (safePoints >= 2500) return 'PRO';
  if (safePoints >= 1000) return 'GOLD';
  if (safePoints >= 300) return 'SILVER';
  return 'BRONZE';
}

export function normalizeLoyaltyTier(tier?: string | null, fallbackPoints = 0): LoyaltyTier {
  const upper = String(tier || '').trim().toUpperCase();
  if (upper === 'BRONZE' || upper === 'SILVER' || upper === 'GOLD' || upper === 'PRO') {
    return upper;
  }
  return computeLoyaltyTier(fallbackPoints);
}

export function getTierProgress(points: number): {
  loyalty_points: number;
  loyalty_tier: LoyaltyTier;
  next_tier: LoyaltyTier | null;
  next_tier_threshold: number | null;
  points_to_next_tier: number;
} {
  const safePoints = Math.max(0, Math.floor(Number(points) || 0));
  const tier = computeLoyaltyTier(safePoints);
  if (tier === 'BRONZE') {
    return {
      loyalty_points: safePoints,
      loyalty_tier: 'BRONZE',
      next_tier: 'SILVER',
      next_tier_threshold: 300,
      points_to_next_tier: Math.max(0, 300 - safePoints),
    };
  }
  if (tier === 'SILVER') {
    return {
      loyalty_points: safePoints,
      loyalty_tier: 'SILVER',
      next_tier: 'GOLD',
      next_tier_threshold: 1000,
      points_to_next_tier: Math.max(0, 1000 - safePoints),
    };
  }
  if (tier === 'GOLD') {
    return {
      loyalty_points: safePoints,
      loyalty_tier: 'GOLD',
      next_tier: 'PRO',
      next_tier_threshold: 2500,
      points_to_next_tier: Math.max(0, 2500 - safePoints),
    };
  }
  return {
    loyalty_points: safePoints,
    loyalty_tier: 'PRO',
    next_tier: null,
    next_tier_threshold: null,
    points_to_next_tier: 0,
  };
}

export function isTierUpgraded(previousTier: LoyaltyTier, newTier: LoyaltyTier): boolean {
  return TIER_ORDER[newTier] > TIER_ORDER[previousTier];
}

/**
 * Tạo mã giới thiệu duy nhất theo định dạng REF_{CLEAN_ALNUM_UPPER_USERNAME}_{ID} (tối đa 40 ký tự)
 */
export function buildReferralCode(username: string | null | undefined, userId: number): string {
  const suffix = `_${userId}`;
  const prefix = 'REF_';
  const maxBaseLen = Math.max(1, 40 - prefix.length - suffix.length);
  const cleaned = String(username || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'D')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();
  const base = (cleaned || 'USER').slice(0, maxBaseLen);
  return `${prefix}${base}${suffix}`;
}

export function normalizePhone(phone?: string | null): string {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  let digits = raw.replace(/[^\d+]/g, '');
  if (digits.startsWith('+84')) {
    digits = '0' + digits.slice(3);
  } else if (digits.startsWith('84') && digits.length >= 10 && digits.length <= 12) {
    digits = '0' + digits.slice(2);
  }
  return digits.replace(/\D/g, '');
}

export function normalizeEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

export function normalizeTextKey(input?: string | null): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SPORT_ALIAS_GROUPS: string[][] = [
  ['bong da', 'football', 'soccer', 'futsal'],
  ['cau long', 'badminton'],
  ['pickleball', 'pickle ball'],
  ['tennis', 'quan vot'],
  ['bong ro', 'basketball'],
  ['bong chuyen', 'volleyball'],
  ['bong ban', 'table tennis', 'ping pong'],
];

export function canonicalSportKey(sport?: string | null): string {
  const norm = normalizeTextKey(sport);
  if (!norm) return '';
  for (const group of SPORT_ALIAS_GROUPS) {
    if (group.some((alias) => norm === alias || norm.includes(alias) || alias.includes(norm))) {
      return group[0];
    }
  }
  return norm;
}

export function parseFavoriteSports(
  input: string | string[] | null | undefined,
): { csv: string | null; list: string[] } {
  const rawItems: string[] = Array.isArray(input)
    ? input.map((item) => String(item ?? ''))
    : typeof input === 'string'
      ? input.split(/[,;|]/g)
      : [];

  const seen = new Set<string>();
  const list: string[] = [];

  for (const raw of rawItems) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normalizeTextKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push(trimmed);
  }

  if (list.length === 0) {
    return { csv: null, list: [] };
  }

  let csv = list.join(', ');
  if (csv.length > 300) {
    const truncated: string[] = [];
    let currentLen = 0;
    for (const item of list) {
      const nextLen = currentLen + (truncated.length > 0 ? 2 : 0) + item.length;
      if (nextLen > 300) break;
      truncated.push(item);
      currentLen = nextLen;
    }
    csv = truncated.join(', ');
    return { csv: csv || null, list: truncated };
  }

  return { csv, list };
}

export function matchesSportFilter(
  favoriteSportsRaw: string | null | undefined,
  sportFilter?: string | null,
): boolean {
  const target = canonicalSportKey(sportFilter);
  if (!target) return true;
  const { list } = parseFavoriteSports(favoriteSportsRaw);
  if (list.length === 0) return false;
  return list.some((s) => {
    const key = canonicalSportKey(s);
    return key === target || key.includes(target) || target.includes(key);
  });
}

export function getJwtSecret(): string {
  return (process.env.JWT_SECRET || 'sporty_jwt_super_secret_key_2026').trim();
}

export function extractBearerUserId(authHeader?: string): number {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new UnauthorizedException('Thiếu token xác thực hoặc Bearer token không hợp lệ.');
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    throw new UnauthorizedException('Token xác thực không được để trống.');
  }
  try {
    const decoded: any = jwt.verify(token, getJwtSecret());
    const id = Number(decoded?.id ?? decoded?.userId ?? decoded?.sub);
    if (!Number.isFinite(id) || id <= 0) {
      throw new UnauthorizedException('Token không chứa thông tin người dùng hợp lệ.');
    }
    return id;
  } catch (err) {
    if (err instanceof UnauthorizedException) throw err;
    throw new UnauthorizedException('Token không hợp lệ hoặc phiên đăng nhập đã hết hạn.');
  }
}

export function tryExtractBearerUserId(authHeader?: string): number | null {
  try {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    return extractBearerUserId(authHeader);
  } catch {
    return null;
  }
}

function getAllowedInternalSecrets(): string[] {
  const explicit = (process.env.INTERNAL_SERVICE_SECRET || '').trim();
  if (explicit) {
    return [explicit];
  }
  const jwtFallback = getJwtSecret();
  const legacyDefault = 'sporty_internal_secret_2026';
  return Array.from(new Set([jwtFallback, legacyDefault].filter(Boolean)));
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isValidInternalSecret(headerValue?: string | string[]): boolean {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const provided = String(raw || '').trim();
  if (!provided) return false;

  const allowed = getAllowedInternalSecrets();
  return allowed.some((expected) => timingSafeStringEqual(provided, expected));
}

export function assertValidInternalSecret(headerValue?: string | string[]): void {
  if (!isValidInternalSecret(headerValue)) {
    throw new ForbiddenException({
      success: false,
      statusCode: 403,
      message: 'FORBIDDEN: Thiếu hoặc sai header x-internal-secret cho API nội bộ.',
    });
  }
}

export function getBookingServiceBaseUrl(): string {
  return (process.env.BOOKING_SERVICE_URL || 'http://127.0.0.1:5002').replace(/\/+$/, '');
}

/**
 * Gọi API nội bộ của 2-booking-service (best-effort, timeout 4s, tự động tương thích secret)
 */
export async function postBookingInternalBestEffort(
  endpointPath: string,
  payload: Record<string, any>,
  contextLabel = 'BookingInternal',
): Promise<{ ok: boolean; status?: number; data?: any }> {
  const url = `${getBookingServiceBaseUrl()}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`;
  const explicitSecret = (process.env.INTERNAL_SERVICE_SECRET || '').trim();
  const secretsToTry = explicitSecret
    ? [explicitSecret]
    : Array.from(new Set(['sporty_internal_secret_2026', getJwtSecret()]));

  for (let i = 0; i < secretsToTry.length; i++) {
    const secret = secretsToTry[i];
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-secret': secret,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 403 && i + 1 < secretsToTry.length) {
        continue;
      }

      let data: any = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (!res.ok) {
        console.warn(`[${contextLabel}] HTTP ${res.status} calling ${url}:`, data?.message || res.statusText);
        return { ok: false, status: res.status, data };
      }
      return { ok: true, status: res.status, data };
    } catch (err: any) {
      console.warn(`[${contextLabel}] Best-effort call failed (${url}):`, err?.message || err);
      return { ok: false };
    }
  }
  return { ok: false };
}
