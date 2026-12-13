import { API_BASE_URL } from './apiConfig';
import { getOrCreateVisitorId } from './abVariantResolver';

export type AnalyticsVariantKey = 'A' | 'B' | 'SINGLE';

export interface BannerTelemetryInput {
  campaign_code?: string | null;
  placement?: string | null;
  variant?: string | null;
}

interface TelemetryBucket {
  stat_date: string;
  campaign_code: string;
  placement: string;
  variant_key: AnalyticsVariantKey;
  impressions: number;
  unique_views: number;
  clicks: number;
  voucher_copies: number;
}

const FLUSH_INTERVAL_MS = 60_000; // 60 seconds
const MAX_BATCH_SIZE = 100;
const SESSION_ID_KEY = 'sporty_analytics_session_id';
const UNIQUE_VIEW_PREFIX = 'sporty_uview:';

const metaEnv: Record<string, any> = (import.meta as any)?.env || {};
const VITE_POSTHOG_KEY = String(metaEnv.VITE_POSTHOG_KEY || '').trim();
const VITE_POSTHOG_HOST = String(metaEnv.VITE_POSTHOG_HOST || 'https://app.posthog.com')
  .trim()
  .replace(/\/+$/, '');
const VITE_GA4_MEASUREMENT_ID = String(metaEnv.VITE_GA4_MEASUREMENT_ID || '').trim();
const VITE_ANALYTICS_MODE = String(metaEnv.VITE_ANALYTICS_MODE || 'hybrid')
  .trim()
  .toLowerCase();

const pendingBuckets = new Map<string, TelemetryBucket>();
let lifecycleInitialized = false;
let flushTimerId: number | null = null;

export function normalizeVariantKey(raw?: string | null): AnalyticsVariantKey {
  const upper = String(raw ?? '').trim().toUpperCase();
  if (upper === 'A' || upper === 'VARIANT_A') return 'A';
  if (upper === 'B' || upper === 'VARIANT_B') return 'B';
  return 'SINGLE';
}

function getVietnamStatDate(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback below
  }
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getOrCreateSessionId(): string {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const existing = (window.sessionStorage.getItem(SESSION_ID_KEY) || '').trim();
      if (existing) return existing;
      const created = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
      window.sessionStorage.setItem(SESSION_ID_KEY, created);
      return created;
    }
  } catch {
    // ignore storage errors
  }
  return 'sess_default';
}

function claimUniqueViewForSession(
  statDate: string,
  campaignCode: string,
  placement: string,
  variantKey: AnalyticsVariantKey
): boolean {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return true;
    const sessionId = getOrCreateSessionId();
    const key = `${UNIQUE_VIEW_PREFIX}${sessionId}:${statDate}:${campaignCode}:${placement}:${variantKey}`;
    if (window.sessionStorage.getItem(key) === '1') {
      return false;
    }
    window.sessionStorage.setItem(key, '1');
    return true;
  } catch {
    return true;
  }
}

/**
 * Optional PostHog & GA4 cloud event forwarding (100% safe no-op when keys are absent).
 */
function dispatchCloudAnalyticsEvent(
  eventName: 'banner_impression' | 'banner_click' | 'voucher_copy',
  payload: { campaign_code: string; placement: string; variant: AnalyticsVariantKey }
): void {
  if (typeof window === 'undefined') return;

  // GA4 gtag adapter
  if (VITE_GA4_MEASUREMENT_ID) {
    try {
      const w = window as any;
      if (typeof w.gtag === 'function') {
        w.gtag('event', eventName, {
          campaign_code: payload.campaign_code,
          placement: payload.placement,
          variant: payload.variant,
          send_to: VITE_GA4_MEASUREMENT_ID,
        });
      }
    } catch {
      // swallow cloud adapter errors
    }
  }

  // PostHog adapter (SDK if present, otherwise lightweight HTTP capture beacon)
  if (VITE_POSTHOG_KEY) {
    try {
      const w = window as any;
      if (w.posthog && typeof w.posthog.capture === 'function') {
        w.posthog.capture(eventName, payload);
      } else {
        const body = JSON.stringify({
          api_key: VITE_POSTHOG_KEY,
          event: eventName,
          distinct_id: getOrCreateVisitorId(),
          properties: {
            ...payload,
            $current_url: window.location?.href || '',
          },
          timestamp: new Date().toISOString(),
        });
        const captureUrl = `${VITE_POSTHOG_HOST}/capture/`;
        if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
          navigator.sendBeacon(captureUrl, new Blob([body], { type: 'application/json' }));
        } else if (typeof fetch === 'function') {
          fetch(captureUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            keepalive: true,
          }).catch(() => {});
        }
      }
    } catch {
      // swallow cloud adapter errors
    }
  }
}

function ensureLifecycleHooks(): void {
  if (lifecycleInitialized || typeof window === 'undefined') return;
  lifecycleInitialized = true;

  if (VITE_ANALYTICS_MODE !== 'cloud_only') {
    flushTimerId = window.setInterval(() => {
      flushAnalyticsBatch();
    }, FLUSH_INTERVAL_MS);

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          flushAnalyticsBatch();
        }
      });
    }

    window.addEventListener('pagehide', () => {
      flushAnalyticsBatch();
    });
  }
}

function getOrCreateBucket(
  campaignCode: string,
  placement: string,
  variantKey: AnalyticsVariantKey
): TelemetryBucket {
  const statDate = getVietnamStatDate();
  const bucketKey = `${statDate}|${campaignCode}|${placement}|${variantKey}`;
  const existing = pendingBuckets.get(bucketKey);
  if (existing) return existing;

  const created: TelemetryBucket = {
    stat_date: statDate,
    campaign_code: campaignCode,
    placement,
    variant_key: variantKey,
    impressions: 0,
    unique_views: 0,
    clicks: 0,
    voucher_copies: 0,
  };
  pendingBuckets.set(bucketKey, created);
  return created;
}

function sanitizeInput(input: BannerTelemetryInput): {
  campaign_code: string;
  placement: string;
  variant: AnalyticsVariantKey;
} | null {
  const campaign_code = String(input?.campaign_code ?? '').trim();
  if (!campaign_code) return null;
  const placement = String(input?.placement ?? 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN';
  const variant = normalizeVariantKey(input?.variant);
  return { campaign_code, placement, variant };
}

/**
 * Flush accumulated upper-funnel telemetry counters to 4-ai-service (NEVER 2-booking-service).
 * Uses navigator.sendBeacon with fetch(keepalive) fallback.
 */
export function flushAnalyticsBatch(): void {
  if (VITE_ANALYTICS_MODE === 'cloud_only' || pendingBuckets.size === 0) {
    return;
  }

  const allEvents = Array.from(pendingBuckets.values()).filter(
    (b) => b.impressions > 0 || b.unique_views > 0 || b.clicks > 0 || b.voucher_copies > 0
  );
  pendingBuckets.clear();

  if (allEvents.length === 0) return;

  // Strictly route to 4-ai-service telemetry batch endpoint (NEVER 2-booking-service)
  const endpoint = `${API_BASE_URL}/api/ai/marketing/telemetry/batch`;

  for (let offset = 0; offset < allEvents.length; offset += MAX_BATCH_SIZE) {
    const chunk = allEvents.slice(offset, offset + MAX_BATCH_SIZE);
    const jsonBody = JSON.stringify({ events: chunk });

    try {
      let sentByBeacon = false;
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([jsonBody], { type: 'application/json' });
        sentByBeacon = navigator.sendBeacon(endpoint, blob);
      }
      if (!sentByBeacon && typeof fetch === 'function') {
        fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: jsonBody,
          keepalive: true,
        }).catch(() => {});
      }
    } catch {
      // Never impact customer UX on telemetry failure
    }
  }
}

export function trackBannerImpression(input: BannerTelemetryInput): void {
  const clean = sanitizeInput(input);
  if (!clean) return;
  ensureLifecycleHooks();

  dispatchCloudAnalyticsEvent('banner_impression', clean);

  if (VITE_ANALYTICS_MODE === 'cloud_only') return;

  const bucket = getOrCreateBucket(clean.campaign_code, clean.placement, clean.variant);
  bucket.impressions += 1;
  if (claimUniqueViewForSession(bucket.stat_date, clean.campaign_code, clean.placement, clean.variant)) {
    bucket.unique_views += 1;
  }

  if (pendingBuckets.size >= MAX_BATCH_SIZE) {
    flushAnalyticsBatch();
  }
}

export function trackBannerClick(input: BannerTelemetryInput): void {
  const clean = sanitizeInput(input);
  if (!clean) return;
  ensureLifecycleHooks();

  dispatchCloudAnalyticsEvent('banner_click', clean);

  if (VITE_ANALYTICS_MODE === 'cloud_only') return;

  const bucket = getOrCreateBucket(clean.campaign_code, clean.placement, clean.variant);
  bucket.clicks += 1;

  if (pendingBuckets.size >= MAX_BATCH_SIZE) {
    flushAnalyticsBatch();
  }
}

export function trackVoucherCopy(input: BannerTelemetryInput): void {
  const clean = sanitizeInput(input);
  if (!clean) return;
  ensureLifecycleHooks();

  dispatchCloudAnalyticsEvent('voucher_copy', clean);

  if (VITE_ANALYTICS_MODE === 'cloud_only') return;

  const bucket = getOrCreateBucket(clean.campaign_code, clean.placement, clean.variant);
  bucket.voucher_copies += 1;

  if (pendingBuckets.size >= MAX_BATCH_SIZE) {
    flushAnalyticsBatch();
  }
}

export function stopAnalyticsFlushTimerForTests(): void {
  if (flushTimerId !== null && typeof window !== 'undefined') {
    window.clearInterval(flushTimerId);
    flushTimerId = null;
  }
}
