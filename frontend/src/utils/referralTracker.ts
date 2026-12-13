export const REFERRAL_STORAGE_KEY = 'sporty_referral_code';
export const REFERRAL_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

export interface StoredReferralRecord {
  referral_code: string;
  captured_at: string;
  expires_at: string;
  source_path?: string;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function normalizeReferralCode(raw?: string | null): string {
  const cleaned = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  if (cleaned.length < 3 || cleaned.length > 40) return '';
  return cleaned;
}

export function clearReferralCode(): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.removeItem(REFERRAL_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function setReferralCode(rawCode: string, sourcePath?: string): string | null {
  const code = normalizeReferralCode(rawCode);
  if (!code) return null;

  const storage = getSafeStorage();
  if (storage) {
    const now = Date.now();
    const record: StoredReferralRecord = {
      referral_code: code,
      captured_at: new Date(now).toISOString(),
      expires_at: new Date(now + REFERRAL_TTL_MS).toISOString(),
      source_path: sourcePath || (typeof window !== 'undefined' ? window.location.pathname : '/'),
    };
    try {
      storage.setItem(REFERRAL_STORAGE_KEY, JSON.stringify(record));
    } catch {
      // ignore storage quota error
    }
  }
  return code;
}

export function getActiveReferralCode(): string | null {
  const storage = getSafeStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(REFERRAL_STORAGE_KEY);
    if (!raw) return null;

    // Support both plain string legacy value and structured JSON with 14-day TTL
    if (!raw.trim().startsWith('{')) {
      const legacyCode = normalizeReferralCode(raw);
      return legacyCode || null;
    }

    const parsed = JSON.parse(raw) as Partial<StoredReferralRecord>;
    const expiresMs = parsed?.expires_at ? new Date(parsed.expires_at).getTime() : Number.NaN;
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      storage.removeItem(REFERRAL_STORAGE_KEY);
      return null;
    }

    const code = normalizeReferralCode(parsed.referral_code);
    if (!code) {
      storage.removeItem(REFERRAL_STORAGE_KEY);
      return null;
    }
    return code;
  } catch {
    clearReferralCode();
    return null;
  }
}

/**
 * Capture `?ref=...` (or `?referral_code=` / `?referred_by=`) from URL search into localStorage (14-day TTL).
 */
export function captureReferralFromUrl(search?: string, pathname?: string): string | null {
  const rawSearch =
    typeof search === 'string'
      ? search
      : typeof window !== 'undefined'
      ? window.location.search
      : '';

  if (!rawSearch || !rawSearch.trim()) {
    return getActiveReferralCode();
  }

  try {
    const params = new URLSearchParams(rawSearch);
    const rawRef =
      params.get('ref') ||
      params.get('referral_code') ||
      params.get('referred_by') ||
      '';
    const normalized = normalizeReferralCode(rawRef);
    if (!normalized) {
      return getActiveReferralCode();
    }
    return setReferralCode(normalized, pathname);
  } catch {
    return getActiveReferralCode();
  }
}

export function getCurrentUserReferralCode(): string {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return '';
    const raw = window.localStorage.getItem('user');
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return '';
    const existing = normalizeReferralCode(parsed.referral_code || parsed.referralCode || '');
    if (existing) return existing;
    // Fallback deterministic display format only if backend hasn't populated yet
    const username = String(parsed.username || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 18);
    if (username && parsed.id) {
      return `REF_${username}_${parsed.id}`;
    }
    return '';
  } catch {
    return '';
  }
}

export function buildReferralShareUrl(path: string, referralCode?: string | null): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:5173';
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(cleanPath, origin);
  const code = normalizeReferralCode(referralCode || getCurrentUserReferralCode());
  if (code) {
    url.searchParams.set('ref', code);
  }
  return url.toString();
}
