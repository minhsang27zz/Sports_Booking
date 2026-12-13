export const ATTRIBUTION_STORAGE_KEY = 'sporty_attribution_token';
export const ATTRIBUTION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export type AttributionVariant = 'A' | 'B' | 'SINGLE';

export interface AttributionToken {
  campaign_code: string;
  placement: string;
  variant: AttributionVariant;
  utm_source: string;
  voucher: string;
  clicked_at: string;
  expires_at: string;
}

export interface RecordBannerClickInput {
  campaign_code?: string | null;
  placement?: string | null;
  variant?: string | null;
  utm_source?: string | null;
  voucher?: string | null;
}

/**
 * Normalize variant strictly to 'A' | 'B' | 'SINGLE' for stateless A/B attribution consistency.
 */
export function normalizeAttributionVariant(raw?: string | null): AttributionVariant {
  const upper = String(raw ?? '').trim().toUpperCase();
  if (upper === 'A' || upper === 'VARIANT_A') return 'A';
  if (upper === 'B' || upper === 'VARIANT_B') return 'B';
  return 'SINGLE';
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

function parseExpiryTimestamp(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return asNumber;
    }
    const parsed = new Date(raw).getTime();
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function persistAttributionToken(token: AttributionToken): AttributionToken {
  const storage = getSafeLocalStorage();
  if (storage) {
    try {
      storage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(token));
    } catch {
      // Ignore storage quota or private-mode restrictions
    }
  }
  return token;
}

/**
 * Remove stored attribution token immediately.
 */
export function clearAttributionToken(): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(ATTRIBUTION_STORAGE_KEY);
  } catch {
    // Ignore storage error
  }
}

/**
 * Retrieve currently active attribution token from localStorage.
 * Automatically purges expired (> 7 days) or malformed entries.
 */
export function getActiveAttributionToken(): AttributionToken | null {
  const storage = getSafeLocalStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(ATTRIBUTION_STORAGE_KEY);
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      storage.removeItem(ATTRIBUTION_STORAGE_KEY);
      return null;
    }

    const record = parsed as Record<string, unknown>;
    const now = Date.now();
    const expiresMs = parseExpiryTimestamp(record.expires_at);
    const clickedMs = parseExpiryTimestamp(record.clicked_at);

    if (
      expiresMs === null ||
      expiresMs <= now ||
      (clickedMs !== null && now - clickedMs > ATTRIBUTION_TTL_MS)
    ) {
      storage.removeItem(ATTRIBUTION_STORAGE_KEY);
      return null;
    }

    const campaignCode = String(record.campaign_code ?? '').trim();
    const voucher = String(record.voucher ?? '').trim().toUpperCase();
    const utmSource = String(record.utm_source ?? '').trim();

    if (!campaignCode && !voucher && !utmSource) {
      storage.removeItem(ATTRIBUTION_STORAGE_KEY);
      return null;
    }

    return {
      campaign_code: campaignCode,
      placement: String(record.placement ?? 'UNKNOWN').trim() || 'UNKNOWN',
      variant: normalizeAttributionVariant(
        typeof record.variant === 'string' ? record.variant : null
      ),
      utm_source: utmSource || 'sporty_web',
      voucher,
      clicked_at:
        typeof record.clicked_at === 'string' && record.clicked_at.trim()
          ? record.clicked_at
          : new Date(clickedMs ?? now).toISOString(),
      expires_at:
        typeof record.expires_at === 'string' && record.expires_at.trim()
          ? record.expires_at
          : new Date(expiresMs).toISOString(),
    };
  } catch {
    clearAttributionToken();
    return null;
  }
}

/**
 * Record a banner/popup/ticker/CTA click using Last-Touch attribution (7-day TTL)
 * with exact variant ('A' | 'B' | 'SINGLE').
 */
export function recordBannerClick(input: RecordBannerClickInput): AttributionToken | null {
  const campaignCode = String(input?.campaign_code ?? '').trim();
  const voucher = String(input?.voucher ?? '').trim().toUpperCase();
  const utmSource = String(input?.utm_source ?? '').trim();
  const placement = String(input?.placement ?? '').trim() || 'UNKNOWN';
  const variant = normalizeAttributionVariant(input?.variant);

  if (!campaignCode && !voucher && !utmSource) {
    return getActiveAttributionToken();
  }

  const now = Date.now();
  const token: AttributionToken = {
    campaign_code: campaignCode,
    placement,
    variant,
    utm_source: utmSource || 'sporty_web',
    voucher,
    clicked_at: new Date(now).toISOString(),
    expires_at: new Date(now + ATTRIBUTION_TTL_MS).toISOString(),
  };

  return persistAttributionToken(token);
}

/**
 * Parse attribution parameters from a URL query string (or window.location.search).
 * Captures `utm_campaign`, `campaign`, `utm_source`, `voucher`, `variant`/`utm_content`
 * and persists using Last-Touch overwrite with 7-day TTL.
 */
export function captureAttributionFromUrl(search?: string): AttributionToken | null {
  const rawSearch =
    typeof search === 'string'
      ? search
      : typeof window !== 'undefined'
      ? window.location.search
      : '';

  if (!rawSearch || !rawSearch.trim()) {
    return getActiveAttributionToken();
  }

  try {
    const params = new URLSearchParams(rawSearch);
    const utmCampaign = (params.get('utm_campaign') || '').trim();
    const campaign = (params.get('campaign') || '').trim();
    const utmSource = (params.get('utm_source') || '').trim();
    const voucher = (params.get('voucher') || '').trim().toUpperCase();

    if (!utmCampaign && !campaign && !utmSource && !voucher) {
      return getActiveAttributionToken();
    }

    const utmSourceLower = utmSource.toLowerCase();
    const inferredPlacement =
      utmSourceLower === 'poster_qr'
        ? 'POSTER_QR'
        : utmSourceLower === 'facebook_fanpage' || utmSourceLower === 'facebook' || utmSourceLower === 'fb'
          ? 'FACEBOOK_FANPAGE'
          : utmSourceLower === 'social_webhook'
            ? 'SOCIAL_WEBHOOK'
            : (params.get('utm_medium') || 'URL_PARAM');

    const placementParam = (params.get('placement') || inferredPlacement).trim();

    const variantParam = normalizeAttributionVariant(
      params.get('variant') || params.get('utm_content')
    );

    return recordBannerClick({
      campaign_code: utmCampaign || campaign,
      placement: placementParam,
      variant: variantParam,
      utm_source: utmSource || 'direct_link',
      voucher,
    });
  } catch {
    return getActiveAttributionToken();
  }
}
