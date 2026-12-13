export type AbVariantKey = 'A' | 'B' | 'SINGLE';

export interface AbVariantContent {
  headline?: string | null;
  bannerHeadline?: string | null;
  banner_headline?: string | null;
  subheadline?: string | null;
  subtext?: string | null;
  bannerSubtext?: string | null;
  banner_subtext?: string | null;
  cta_label?: string | null;
  ctaLabel?: string | null;
  poster_image_url?: string | null;
  posterImageUrl?: string | null;
  poster_image_path?: string | null;
  banner_wide_url?: string | null;
  bannerWideUrl?: string | null;
  banner_image_url?: string | null;
  banner_image_path?: string | null;
  poster_theme?: string | null;
  posterTheme?: string | null;
}

export interface AbVariantsMap {
  A?: AbVariantContent | null;
  B?: AbVariantContent | null;
  a?: AbVariantContent | null;
  b?: AbVariantContent | null;
}

export const VISITOR_ID_STORAGE_KEY = 'sporty_visitor_id';

/**
 * Standard 32-bit FNV-1a unsigned hash for deterministic 50/50 A/B bucketing.
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function generateVisitorId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `vis_${crypto.randomUUID()}`;
    }
  } catch {
    // fallback below
  }
  const randA = Math.random().toString(36).slice(2, 10);
  const randB = Math.random().toString(36).slice(2, 10);
  return `vis_${Date.now().toString(36)}_${randA}${randB}`;
}

/**
 * Retrieve or create a stable anonymous visitor ID stored in localStorage.
 */
export function getOrCreateVisitorId(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const existing = (window.localStorage.getItem(VISITOR_ID_STORAGE_KEY) || '').trim();
      if (existing) return existing;
      const created = generateVisitorId();
      window.localStorage.setItem(VISITOR_ID_STORAGE_KEY, created);
      return created;
    }
  } catch {
    // ignore storage errors (SSR / restricted private mode)
  }
  return 'vis_anonymous_fallback';
}

function readStoredUserId(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem('user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const uid = parsed.id ?? parsed.user_id ?? parsed.userId ?? null;
    if (uid !== null && uid !== undefined && String(uid).trim() !== '') {
      return `user_${String(uid).trim()}`;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve stable identity: logged-in user.id takes precedence over anonymous sporty_visitor_id.
 */
export function resolveVisitorIdentity(user?: Record<string, any> | null): string {
  if (user && typeof user === 'object') {
    const uid = user.id ?? user.user_id ?? user.userId ?? null;
    if (uid !== null && uid !== undefined && String(uid).trim() !== '') {
      return `user_${String(uid).trim()}`;
    }
  }
  const storedUserId = readStoredUserId();
  if (storedUserId) return storedUserId;
  return getOrCreateVisitorId();
}

/**
 * Pure deterministic 50/50 variant assignment using FNV-1a hash of "{identity}:{campaign_code}".
 */
export function assignAbVariant(
  campaignCode: string,
  identity?: string | number | null
): 'A' | 'B' {
  const resolvedIdentity =
    identity !== undefined && identity !== null && String(identity).trim() !== ''
      ? String(identity).trim()
      : resolveVisitorIdentity();
  const normalizedCode = String(campaignCode || '').trim();
  const hash = fnv1a32(`${resolvedIdentity}:${normalizedCode}`);
  return hash % 2 === 0 ? 'A' : 'B';
}

function parseAbVariants(banner: Record<string, any> | null | undefined): AbVariantsMap | null {
  if (!banner) return null;
  const raw =
    banner.abVariants ??
    banner.ab_variants ??
    banner.abVariantsJson ??
    banner.ab_variants_json;
  if (!raw) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as AbVariantsMap)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as AbVariantsMap;
  }
  return null;
}

function pickNonEmpty(...values: Array<string | null | undefined>): string | null {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

/**
 * Resolve final banner display fields & assigned variant ('A' | 'B' | 'SINGLE').
 * - When A/B testing is disabled and no winner locked -> returns variantKey: 'SINGLE'.
 * - When abWinnerVariant is 'A' or 'B' -> locks 100% traffic to winning variant.
 * - Otherwise -> deterministically assigns 'A' or 'B' via FNV-1a so all 5 placements & reloads match.
 */
export function resolveBannerVariant<T extends Record<string, any>>(
  banner: T,
  user?: Record<string, any> | null
): T & { variantKey: AbVariantKey; abVariantKey: AbVariantKey } {
  if (!banner || typeof banner !== 'object') {
    return { ...(banner || ({} as T)), variantKey: 'SINGLE', abVariantKey: 'SINGLE' };
  }

  const abTestEnabled = Boolean(banner.abTestEnabled ?? banner.ab_test_enabled);
  const rawWinner = String(banner.abWinnerVariant ?? banner.ab_winner_variant ?? '')
    .trim()
    .toUpperCase();
  const hasLockedWinner = rawWinner === 'A' || rawWinner === 'B';

  if (!abTestEnabled && !hasLockedWinner) {
    return {
      ...banner,
      variantKey: 'SINGLE',
      abVariantKey: 'SINGLE',
    };
  }

  const campaignCode = String(
    banner.campaignCode ||
      banner.campaign_code ||
      banner.voucherCode ||
      banner.voucher_code ||
      banner.id ||
      banner.promotionId ||
      ''
  ).trim();

  const variantKey: 'A' | 'B' = hasLockedWinner
    ? (rawWinner as 'A' | 'B')
    : assignAbVariant(campaignCode, resolveVisitorIdentity(user));

  const variantsMap = parseAbVariants(banner);
  const chosen: AbVariantContent | null =
    variantsMap?.[variantKey] ||
    variantsMap?.[variantKey.toLowerCase() as 'a' | 'b'] ||
    null;

  if (!chosen || typeof chosen !== 'object') {
    return {
      ...banner,
      variantKey,
      abVariantKey: variantKey,
    };
  }

  const nextHeadline = pickNonEmpty(
    chosen.headline,
    chosen.bannerHeadline,
    chosen.banner_headline
  );
  const nextSubtext = pickNonEmpty(
    chosen.subheadline,
    chosen.subtext,
    chosen.bannerSubtext,
    chosen.banner_subtext
  );
  const nextCtaLabel = pickNonEmpty(chosen.cta_label, chosen.ctaLabel);
  const nextPosterUrl = pickNonEmpty(
    chosen.poster_image_url,
    chosen.posterImageUrl,
    chosen.poster_image_path
  );
  const nextBannerWideUrl = pickNonEmpty(
    chosen.banner_wide_url,
    chosen.bannerWideUrl,
    chosen.banner_image_url,
    chosen.banner_image_path
  );
  const nextPosterTheme = pickNonEmpty(chosen.poster_theme, chosen.posterTheme);

  return {
    ...banner,
    ...(nextHeadline
      ? { bannerHeadline: nextHeadline, banner_headline: nextHeadline }
      : {}),
    ...(nextSubtext
      ? { bannerSubtext: nextSubtext, banner_subtext: nextSubtext }
      : {}),
    ...(nextCtaLabel
      ? { ctaLabel: nextCtaLabel, cta_label: nextCtaLabel }
      : {}),
    ...(nextPosterUrl
      ? {
          posterImageUrl: nextPosterUrl,
          poster_image_url: nextPosterUrl,
          poster_image_path: nextPosterUrl,
        }
      : {}),
    ...(nextBannerWideUrl
      ? {
          bannerWideUrl: nextBannerWideUrl,
          banner_wide_url: nextBannerWideUrl,
          bannerImageUrl: nextBannerWideUrl,
        }
      : {}),
    ...(nextPosterTheme
      ? { posterTheme: nextPosterTheme, poster_theme: nextPosterTheme }
      : {}),
    variantKey,
    abVariantKey: variantKey,
  };
}
