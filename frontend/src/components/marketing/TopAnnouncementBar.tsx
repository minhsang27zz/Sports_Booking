import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Sparkles,
  Trophy,
  Megaphone,
  Flame,
  CalendarClock,
  Ticket,
  ArrowRight,
  X,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';
import { subscribeMarketingUpdates } from '../../utils/pricingSocket';
import { useTheme } from '../../context/ThemeContext';
import { recordBannerClick } from '../../utils/attributionTracker';
import { resolveBannerVariant, type AbVariantsMap } from '../../utils/abVariantResolver';
import { trackBannerClick } from '../../utils/analyticsClient';
import { useBannerImpression } from '../../hooks/useBannerImpression';

const TOP_TICKER_DISMISS_KEY = 'sporty_top_ticker_dismissed';
const ROTATE_INTERVAL_MS = 5000;

export interface TopAnnouncementBarProps {
  onVisibilityChange?: (visible: boolean) => void;
}

interface TickerBannerItem {
  id?: number | string;
  promotionId?: number | string;
  campaignCode?: string | null;
  campaign_code?: string | null;
  voucherCode?: string | null;
  voucher_code?: string | null;
  code?: string | null;
  campaignTitle?: string | null;
  campaign_title?: string | null;
  bannerHeadline?: string | null;
  banner_headline?: string | null;
  campaignType?: string | null;
  campaign_type?: string | null;
  displayMode?: string | null;
  display_mode?: string | null;
  displayStatus?: string | null;
  display_status?: string | null;
  lifecycleStatus?: string | null;
  lifecycle_status?: string | null;
  teaserStartAt?: string | null;
  teaser_start_at?: string | null;
  startAt?: string | null;
  start_at?: string | null;
  endAt?: string | null;
  end_at?: string | null;
  discountPercent?: number | string | null;
  discount_percent?: number | string | null;
  remainingCount?: number | null;
  remaining_count?: number | null;
  usageLimit?: number | null;
  usage_limit?: number | null;
  priority?: number | null;
  branchId?: number | string | null;
  branch_id?: number | string | null;
  sportTypes?: string[] | string | null;
  sport_types?: string[] | string | null;
  ctaLabel?: string | null;
  cta_label?: string | null;
  ctaUrl?: string | null;
  cta_url?: string | null;
  createdAt?: string | null;
  created_at?: string | null;
  syncedAt?: string | null;
  synced_at?: string | null;
  abTestEnabled?: boolean | number | null;
  ab_test_enabled?: boolean | number | null;
  abVariants?: AbVariantsMap | string | null;
  ab_variants?: AbVariantsMap | string | null;
  abWinnerVariant?: string | null;
  ab_winner_variant?: string | null;
}

function readSessionDismissed(): boolean {
  try {
    return sessionStorage.getItem(TOP_TICKER_DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSessionDismissed(): void {
  try {
    sessionStorage.setItem(TOP_TICKER_DISMISS_KEY, '1');
  } catch {
    // ignore storage restriction
  }
}

function parseTimestamp(raw?: string | Date | null): number | null {
  if (!raw) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.getTime();
  const str = String(raw).trim();
  if (!str) return null;
  const ms = new Date(str).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function formatCompactCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const hhmmss = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return days > 0 ? `${days}d ${hhmmss}` : hhmmss;
}

function isTickerBannerVisible(banner: TickerBannerItem | null | undefined, nowMs: number): boolean {
  if (!banner) return false;
  const lifecycle = String(banner.lifecycleStatus || banner.lifecycle_status || '').trim().toUpperCase();
  if (['EXPIRED', 'REVOKED', 'DRAFT', 'ARCHIVED'].includes(lifecycle)) return false;

  const endMs = parseTimestamp(banner.endAt || banner.end_at);
  if (endMs !== null && endMs <= nowMs) return false;

  const startMs = parseTimestamp(banner.startAt || banner.start_at);
  const teaserMs = parseTimestamp(banner.teaserStartAt || banner.teaser_start_at);
  const displayStatus = String(banner.displayStatus || banner.display_status || '').trim().toUpperCase();
  const displayMode = String(banner.displayMode || banner.display_mode || '').trim().toUpperCase();

  if (startMs !== null && startMs > nowMs) {
    const isTeaser =
      displayStatus === 'UPCOMING_TEASER' ||
      displayMode === 'UPCOMING_TEASER' ||
      (lifecycle === 'SCHEDULED' && teaserMs !== null);
    if (!isTeaser) return false;
    if (teaserMs !== null && teaserMs > nowMs) return false;
  }

  const usageLimit = Number(banner.usageLimit ?? banner.usage_limit ?? 0);
  const rem = banner.remainingCount ?? banner.remaining_count ?? null;
  if (usageLimit > 0 && rem !== null && Number(rem) <= 0) {
    return false;
  }

  return true;
}

function resolveDisplayStatus(
  banner: TickerBannerItem,
  nowMs: number
): 'UPCOMING_TEASER' | 'URGENT' | 'ACTIVE' {
  const startMs = parseTimestamp(banner.startAt || banner.start_at);
  const endMs = parseTimestamp(banner.endAt || banner.end_at);
  const serverStatus = String(banner.displayStatus || banner.display_status || '').trim().toUpperCase();
  const rem = banner.remainingCount ?? banner.remaining_count ?? null;

  if (startMs !== null && nowMs < startMs) {
    return 'UPCOMING_TEASER';
  }
  if (
    serverStatus === 'URGENT' ||
    (endMs !== null && endMs - nowMs <= 24 * 3600 * 1000) ||
    (rem !== null && Number(rem) > 0 && Number(rem) <= 3)
  ) {
    return 'URGENT';
  }
  return 'ACTIVE';
}

function sortTickerBanners(list: TickerBannerItem[]): TickerBannerItem[] {
  return [...list].sort((a, b) => {
    const priDiff = Number(b.priority ?? 50) - Number(a.priority ?? 50);
    if (priDiff !== 0) return priDiff;
    const endA = parseTimestamp(a.endAt || a.end_at) ?? Number.MAX_SAFE_INTEGER;
    const endB = parseTimestamp(b.endAt || b.end_at) ?? Number.MAX_SAFE_INTEGER;
    if (endA !== endB) return endA - endB;
    const syncA = parseTimestamp(a.syncedAt || a.synced_at || a.createdAt || a.created_at) ?? 0;
    const syncB = parseTimestamp(b.syncedAt || b.synced_at || b.createdAt || b.created_at) ?? 0;
    return syncB - syncA;
  });
}

function extractFirstSport(banner: TickerBannerItem): string {
  const raw = banner.sportTypes ?? banner.sport_types;
  const list = Array.isArray(raw)
    ? raw.map((s) => String(s).trim()).filter(Boolean)
    : typeof raw === 'string' && raw.trim()
    ? raw
        .split(/[,;|]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  if (list.length === 0) return '';
  if (/^(all|tất cả|tat ca)$/i.test(list[0])) return '';
  return list[0];
}

const TopAnnouncementBar: React.FC<TopAnnouncementBarProps> = ({ onVisibilityChange }) => {
  const navigate = useNavigate();
  const { theme } = useTheme();
  const isLight = theme === 'light';

  const [banners, setBanners] = useState<TickerBannerItem[]>([]);
  const [dismissed, setDismissed] = useState<boolean>(() => readSessionDismissed());
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const fetchTickerBanners = useCallback(async () => {
    try {
      // PUBLIC endpoint — NO Authorization header
      const res = await axios.get(`${API_BASE_URL}/api/promotions/active-banners`, {
        params: { placement: 'TOP_TICKER' },
      });
      const rawList: TickerBannerItem[] = Array.isArray(res.data?.banners)
        ? res.data.banners
        : Array.isArray(res.data?.data)
        ? res.data.data
        : [];
      const tick = Date.now();
      const visible = sortTickerBanners(rawList.filter((item) => isTickerBannerVisible(item, tick)));
      setBanners(visible);
      setNowMs(tick);
      setActiveIndex((prev) => (visible.length === 0 ? 0 : Math.min(prev, visible.length - 1)));
    } catch {
      // Keep current ticker items on transient network failure
    }
  }, []);

  useEffect(() => {
    if (dismissed) return;
    fetchTickerBanners();
  }, [dismissed, fetchTickerBanners]);

  // Live Socket.io updates for TOP_TICKER
  useEffect(() => {
    if (dismissed) return;
    const unsubscribe = subscribeMarketingUpdates((evt: Record<string, any>) => {
      const eventName = String(evt?.eventName || '');
      const lifecycle = String(evt?.lifecycleStatus || evt?.lifecycle_status || '').toUpperCase();
      const action = String(evt?.action || '').toLowerCase();

      if (
        eventName === 'marketing:campaign_expired' ||
        lifecycle === 'EXPIRED' ||
        lifecycle === 'REVOKED' ||
        action === 'expire' ||
        action === 'revoke'
      ) {
        const targetCampaign = evt?.campaignCode || evt?.campaign_code || null;
        const targetVoucher = evt?.voucherCode || evt?.voucher_code || null;
        const targetId = evt?.promotionId ?? evt?.promotion_id ?? null;

        setBanners((prev) =>
          prev.filter((b) => {
            if (targetId && Number(b.promotionId ?? b.id) === Number(targetId)) return false;
            if (targetCampaign && (b.campaignCode || b.campaign_code) === targetCampaign) return false;
            if (
              targetVoucher &&
              String(b.voucherCode || b.voucher_code || '').toUpperCase() ===
                String(targetVoucher).toUpperCase()
            ) {
              return false;
            }
            return true;
          })
        );
      }

      fetchTickerBanners();
    });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [dismissed, fetchTickerBanners]);

  // 1-second live countdown & auto-expiry removal without F5
  useEffect(() => {
    if (dismissed || banners.length === 0) return;
    const timer = window.setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);
      let hadExpired = false;
      setBanners((prev) => {
        const alive = prev.filter((item) => {
          const endMs = parseTimestamp(item.endAt || item.end_at);
          if (endMs !== null && endMs <= tick) {
            hadExpired = true;
            return false;
          }
          return true;
        });
        if (alive.length !== prev.length) {
          setActiveIndex((idx) => (alive.length === 0 ? 0 : Math.min(idx, alive.length - 1)));
          return alive;
        }
        return prev;
      });
      if (hadExpired) {
        fetchTickerBanners();
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [dismissed, banners.length, fetchTickerBanners]);

  const visibleBanners = useMemo(() => {
    if (dismissed) return [];
    return sortTickerBanners(banners.filter((item) => isTickerBannerVisible(item, nowMs)));
  }, [dismissed, banners, nowMs]);

  // Smooth vertical auto-rotation every 5 seconds when multiple ticker items exist
  useEffect(() => {
    if (visibleBanners.length <= 1 || isPaused) return;
    const rotateTimer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % visibleBanners.length);
    }, ROTATE_INTERVAL_MS);
    return () => window.clearInterval(rotateTimer);
  }, [visibleBanners.length, isPaused]);

  const isVisible = !dismissed && visibleBanners.length > 0;

  useEffect(() => {
    if (typeof onVisibilityChange === 'function') {
      onVisibilityChange(isVisible);
    }
  }, [isVisible, onVisibilityChange]);

  useEffect(() => {
    return () => {
      if (typeof onVisibilityChange === 'function') {
        onVisibilityChange(false);
      }
    };
  }, [onVisibilityChange]);

  const safeIndex = visibleBanners.length > 0 ? Math.min(activeIndex, visibleBanners.length - 1) : 0;
  const currentRaw = isVisible ? visibleBanners[safeIndex] : null;
  const current = currentRaw ? resolveBannerVariant(currentRaw) : null;
  const activeCampaignCode = current
    ? String(current.campaignCode || current.campaign_code || '').trim()
    : '';
  const activeVariantKey = current?.variantKey || 'SINGLE';

  const impressionRef = useBannerImpression({
    campaignCode: activeCampaignCode,
    placement: 'TOP_TICKER',
    variant: activeVariantKey,
    enabled: isVisible && Boolean(activeCampaignCode),
  });

  // ZERO dead space when dismissed or no active TOP_TICKER banners
  if (!isVisible || !current) {
    return null;
  }

  const status = resolveDisplayStatus(current, nowMs);
  const campaignType = String(current.campaignType || current.campaign_type || 'PROMOTION')
    .trim()
    .toUpperCase();
  const isPromotion = campaignType === 'PROMOTION';
  const campaignCode = String(current.campaignCode || current.campaign_code || '').trim();
  const voucherCode = String(current.voucherCode || current.voucher_code || current.code || '')
    .trim()
    .toUpperCase();
  const discountPercent = Math.max(0, Math.round(Number(current.discountPercent ?? current.discount_percent ?? 0)));
  const headline = String(
    current.bannerHeadline ||
      current.banner_headline ||
      current.campaignTitle ||
      current.campaign_title ||
      voucherCode ||
      'Thông báo mới từ SPORTY'
  ).trim();
  const remainingCount = current.remainingCount ?? current.remaining_count ?? null;

  const startMs = parseTimestamp(current.startAt || current.start_at);
  const endMs = parseTimestamp(current.endAt || current.end_at);
  const targetCountdownMs =
    status === 'UPCOMING_TEASER' && startMs !== null
      ? Math.max(0, startMs - nowMs)
      : endMs !== null
      ? Math.max(0, endMs - nowMs)
      : null;

  const ctaLabel =
    String(current.ctaLabel || current.cta_label || '').trim() ||
    (isPromotion
      ? 'Đặt sân ngay'
      : campaignType === 'TOURNAMENT' || campaignType === 'COMPETITION'
      ? 'Đăng ký ngay'
      : 'Xem ngay');

  const handleDismiss = () => {
    writeSessionDismissed();
    setDismissed(true);
  };

  const handleCtaClick = () => {
    recordBannerClick({
      campaign_code: campaignCode,
      placement: 'TOP_TICKER',
      variant: activeVariantKey,
      utm_source: 'top_ticker',
      voucher: isPromotion ? voucherCode : '',
    });
    trackBannerClick({
      campaign_code: campaignCode,
      placement: 'TOP_TICKER',
      variant: activeVariantKey,
    });

    const rawCtaUrl = String(current.ctaUrl || current.cta_url || '').trim();
    if (rawCtaUrl) {
      if (/^https?:\/\//i.test(rawCtaUrl)) {
        window.open(rawCtaUrl, '_blank', 'noopener,noreferrer');
        return;
      }
      if (rawCtaUrl.startsWith('/')) {
        navigate(rawCtaUrl);
        return;
      }
    }

    if (isPromotion) {
      const branchVal = current.branchId ?? current.branch_id ?? '';
      const firstSport = extractFirstSport(current);
      const params = new URLSearchParams();
      if (voucherCode) params.set('voucher', voucherCode);
      if (campaignCode) params.set('campaign', campaignCode);
      if (branchVal !== '' && branchVal !== null && branchVal !== undefined) {
        params.set('branchId', String(branchVal));
      }
      if (firstSport) params.set('sport', firstSport);
      params.set('utm_source', 'top_ticker');
      navigate(`/fields?${params.toString()}`);
      return;
    }

    if (campaignType === 'TOURNAMENT' || campaignType === 'COMPETITION') {
      navigate(campaignCode ? `/matchmaking?campaign=${encodeURIComponent(campaignCode)}&utm_source=top_ticker` : '/matchmaking');
      return;
    }

    navigate(campaignCode ? `/fields?campaign=${encodeURIComponent(campaignCode)}&utm_source=top_ticker` : '/fields');
  };

  const statusConfig =
    status === 'UPCOMING_TEASER'
      ? {
          badgeBg: isLight ? 'rgba(245, 158, 11, 0.16)' : 'rgba(245, 158, 11, 0.22)',
          badgeBorder: 'rgba(245, 158, 11, 0.55)',
          badgeText: isLight ? '#b45309' : '#fcd34d',
          barBorder: isLight ? 'rgba(245, 158, 11, 0.45)' : 'rgba(251, 191, 36, 0.48)',
          dotColor: '#f59e0b',
          label: 'Sắp diễn ra',
          icon: <CalendarClock size={12} />,
        }
      : status === 'URGENT'
      ? {
          badgeBg: isLight ? 'rgba(239, 68, 68, 0.15)' : 'rgba(239, 68, 68, 0.24)',
          badgeBorder: 'rgba(248, 113, 113, 0.65)',
          badgeText: isLight ? '#b91c1c' : '#fca5a5',
          barBorder: isLight ? 'rgba(239, 68, 68, 0.48)' : 'rgba(248, 113, 113, 0.58)',
          dotColor: '#ef4444',
          label: remainingCount !== null && remainingCount <= 3 ? `Còn ${remainingCount} suất` : 'Sắp kết thúc',
          icon: <Flame size={12} />,
        }
      : {
          badgeBg: isLight ? 'rgba(16, 185, 129, 0.15)' : 'rgba(16, 185, 129, 0.22)',
          badgeBorder: 'rgba(52, 211, 153, 0.5)',
          badgeText: isLight ? '#047857' : '#6ee7b7',
          barBorder: isLight ? 'rgba(16, 185, 129, 0.4)' : 'rgba(52, 211, 153, 0.42)',
          dotColor: '#10b981',
          label:
            campaignType === 'TOURNAMENT' || campaignType === 'COMPETITION'
              ? 'Giải đấu'
              : campaignType === 'EVENT' || campaignType === 'ANNOUNCEMENT'
              ? 'Sự kiện'
              : discountPercent > 0
              ? `Ưu đãi -${discountPercent}%`
              : 'Đang diễn ra',
          icon:
            campaignType === 'TOURNAMENT' || campaignType === 'COMPETITION' ? (
              <Trophy size={12} />
            ) : campaignType === 'EVENT' || campaignType === 'ANNOUNCEMENT' ? (
              <Megaphone size={12} />
            ) : (
              <Sparkles size={12} />
            ),
        };

  return (
    <div
      ref={impressionRef}
      className="w-100 mt-2 sporty-top-ticker-wrap"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      role="region"
      aria-label="Thông báo chiến dịch nổi bật"
    >
      <div
        className={`d-flex align-items-center justify-content-between gap-2 px-3 sporty-top-ticker-bar ${
          status === 'URGENT' ? 'sporty-ticker-urgent' : ''
        }`}
        style={{
          minHeight: '38px',
          height: '38px',
          borderRadius: '999px',
          background: isLight
            ? 'linear-gradient(90deg, rgba(255,255,255,0.95), rgba(236,253,245,0.95))'
            : 'linear-gradient(90deg, rgba(8, 17, 29, 0.92), rgba(6, 46, 36, 0.88), rgba(15, 23, 42, 0.92))',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          border: `1px solid ${statusConfig.barBorder}`,
          boxShadow: isLight
            ? '0 6px 20px rgba(15, 23, 42, 0.1)'
            : '0 8px 24px rgba(0, 0, 0, 0.38)',
          overflow: 'hidden',
        }}
      >
        {/* Rotating Content Row */}
        <div
          key={`${current.id || campaignCode || safeIndex}-${safeIndex}`}
          className="d-flex align-items-center gap-2 flex-grow-1 sporty-ticker-slide"
          style={{ minWidth: 0, overflow: 'hidden' }}
        >
          {/* Status Badge */}
          <span
            className="d-inline-flex align-items-center gap-1 rounded-pill shrink-0 sporty-ticker-badge"
            style={{
              background: statusConfig.badgeBg,
              border: `1px solid ${statusConfig.badgeBorder}`,
              padding: '2px 9px',
              fontSize: '0.68rem',
              fontWeight: 800,
              letterSpacing: '0.3px',
              whiteSpace: 'nowrap',
              color: statusConfig.badgeText,
            }}
          >
            <span
              style={{
                width: '6px',
                height: '6px',
                borderRadius: '50%',
                background: statusConfig.dotColor,
                display: 'inline-block',
                flexShrink: 0,
              }}
            />
            {statusConfig.icon}
            <span className="sporty-ticker-badge-text" style={{ color: statusConfig.badgeText }}>
              {statusConfig.label}
            </span>
          </span>

          {/* Concise Headline */}
          <span
            className="sporty-ticker-headline"
            title={headline}
            style={{
              fontSize: '0.78rem',
              fontWeight: 700,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              color: isLight ? '#0f172a' : '#f8fafc',
              minWidth: 0,
              flex: 1,
            }}
          >
            {headline}
          </span>

          {/* Live Countdown or Remaining Slots (Desktop / Tablet) */}
          <div className="d-none d-md-flex align-items-center gap-1.5 shrink-0">
            {targetCountdownMs !== null && (
              <span
                className="d-inline-flex align-items-center gap-1 rounded-pill sporty-ticker-meta"
                style={{
                  background: isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(0, 0, 0, 0.36)',
                  border: isLight ? '1px solid rgba(15, 23, 42, 0.12)' : '1px solid rgba(255, 255, 255, 0.14)',
                  padding: '2px 8px',
                  fontSize: '0.7rem',
                  fontWeight: 800,
                  fontVariantNumeric: 'tabular-nums',
                  color: status === 'URGENT' ? (isLight ? '#dc2626' : '#fca5a5') : isLight ? '#0f172a' : '#a7f3d0',
                  whiteSpace: 'nowrap',
                }}
              >
                <CalendarClock size={11} />
                {status === 'UPCOMING_TEASER' ? 'Mở sau ' : 'Còn '}
                {formatCompactCountdown(targetCountdownMs)}
              </span>
            )}

            {remainingCount !== null && remainingCount > 0 && status !== 'URGENT' && (
              <span
                className="d-none d-lg-inline-flex align-items-center gap-1 rounded-pill sporty-ticker-meta"
                style={{
                  background: isLight ? 'rgba(14, 165, 233, 0.12)' : 'rgba(56, 189, 248, 0.16)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  padding: '2px 8px',
                  fontSize: '0.68rem',
                  fontWeight: 700,
                  color: isLight ? '#0369a1' : '#7dd3fc',
                  whiteSpace: 'nowrap',
                }}
              >
                <Ticket size={11} /> Còn {remainingCount} suất
              </span>
            )}
          </div>
        </div>

        {/* Right Actions: Item indicator + CTA + Dismiss [×] */}
        <div className="d-flex align-items-center gap-1.5 shrink-0">
          {visibleBanners.length > 1 && (
            <span
              className="d-none d-sm-inline sporty-ticker-count"
              style={{
                fontSize: '0.66rem',
                fontWeight: 700,
                color: isLight ? '#64748b' : 'rgba(255,255,255,0.55)',
                whiteSpace: 'nowrap',
              }}
            >
              {safeIndex + 1}/{visibleBanners.length}
            </span>
          )}

          <button
            type="button"
            onClick={handleCtaClick}
            className="btn btn-sm d-inline-flex align-items-center gap-1 border-0 sporty-ticker-cta"
            style={{
              borderRadius: '999px',
              padding: '3px 11px',
              fontSize: '0.72rem',
              fontWeight: 800,
              whiteSpace: 'nowrap',
              background:
                status === 'URGENT'
                  ? 'linear-gradient(135deg, #f97316, #ef4444)'
                  : status === 'UPCOMING_TEASER'
                  ? 'linear-gradient(135deg, #fbbf24, #f59e0b)'
                  : 'linear-gradient(135deg, #2ecc71, #10b981)',
              color: status === 'URGENT' ? '#ffffff' : '#042f2e',
              cursor: 'pointer',
              lineHeight: 1.35,
            }}
          >
            <span>{ctaLabel}</span>
            <ArrowRight size={12} />
          </button>

          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Ẩn thanh thông báo"
            title="Ẩn thanh thông báo trong phiên này"
            className="btn btn-sm d-inline-flex align-items-center justify-content-center border-0 p-0"
            style={{
              width: '24px',
              height: '24px',
              borderRadius: '50%',
              background: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.1)',
              color: isLight ? '#334155' : '#cbd5e1',
              cursor: 'pointer',
            }}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <style>{`
        @keyframes sportyTickerSlideIn {
          0% {
            opacity: 0;
            transform: translateY(10px);
          }
          100% {
            opacity: 1;
            transform: translateY(0);
          }
        }
        @keyframes sportyTickerUrgentGlow {
          0%, 100% {
            box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.35), 0 8px 20px rgba(0, 0, 0, 0.3);
          }
          50% {
            box-shadow: 0 0 0 4px rgba(239, 68, 68, 0.16), 0 8px 24px rgba(239, 68, 68, 0.28);
          }
        }
        .sporty-ticker-slide {
          animation: sportyTickerSlideIn 0.35s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .sporty-ticker-urgent {
          animation: sportyTickerUrgentGlow 2.2s ease-in-out infinite;
        }
        .light-mode .sporty-top-ticker-bar .sporty-ticker-cta,
        .light-mode .sporty-top-ticker-bar .sporty-ticker-cta span {
          color: ${status === 'URGENT' ? '#ffffff' : '#042f2e'} !important;
        }
        .light-mode .sporty-top-ticker-bar .sporty-ticker-badge-text {
          color: ${statusConfig.badgeText} !important;
        }
      `}</style>
    </div>
  );
};

export default TopAnnouncementBar;
