import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Sparkles,
  Copy,
  Check,
  Zap,
  CalendarClock,
  Trophy,
  Megaphone,
  Flame,
  ExternalLink,
  QrCode,
  Volume2,
  VolumeX,
  X,
  ArrowRight,
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';
import { subscribeMarketingUpdates } from '../utils/pricingSocket';
import { useLanguage } from '../context/LanguageContext';
import { recordBannerClick } from '../utils/attributionTracker';
import { resolveBannerVariant } from '../utils/abVariantResolver';
import { trackBannerClick, trackVoucherCopy } from '../utils/analyticsClient';
import { useBannerImpression } from '../hooks/useBannerImpression';
import HeroMediaBackground, { resolveRemoteMediaUrl } from './HeroMediaBackground';

const MAX_CAMPAIGN_SLIDES = 4;
const AUTO_ROTATE_MS = 7000;

const parseBannerTimestamp = (raw) => {
  if (!raw) return null;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw.getTime();
  }
  const str = String(raw).trim();
  if (!str) return null;
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
};

const formatRemainingTime = (msRemaining) => {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const hhmmss = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return days > 0 ? `${days}d ${hhmmss}` : hhmmss;
};

const normalizeStringList = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((p) => String(p).trim()).filter(Boolean);
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parsed.map((p) => String(p).trim()).filter(Boolean);
    } catch {
      // fallback split
    }
  }
  return str
    .split(/[,;|]/)
    .map((p) => p.trim())
    .filter(Boolean);
};

const normalizeBonusPerks = (banner) =>
  normalizeStringList(banner?.bonusPerks ?? banner?.bonus_perks ?? banner?.bonus_perks_json);

const parseEventMetadata = (banner) => {
  const raw =
    banner?.eventMetadata ??
    banner?.event_metadata ??
    banner?.eventMetadataJson ??
    banner?.event_metadata_json;
  if (!raw) return null;

  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const normalized = {
    prizePool: String(obj.prize_pool ?? obj.prizePool ?? '').trim(),
    entryFee: String(obj.entry_fee ?? obj.entryFee ?? '').trim(),
    maxTeams: obj.max_teams ?? obj.maxTeams ?? null,
    registrationDeadline: String(obj.registration_deadline ?? obj.registrationDeadline ?? '').trim(),
    sponsors: String(obj.sponsors ?? '').trim(),
    eventSlug: String(obj.event_slug ?? obj.eventSlug ?? obj.slug ?? '').trim(),
  };

  if (
    !normalized.prizePool &&
    !normalized.entryFee &&
    (normalized.maxTeams === null || normalized.maxTeams === undefined || normalized.maxTeams === '') &&
    !normalized.registrationDeadline &&
    !normalized.sponsors &&
    !normalized.eventSlug
  ) {
    return null;
  }
  return normalized;
};

const isBannerVisibleAt = (banner, nowMs) => {
  if (!banner) return false;
  const lifecycle = String(banner.lifecycleStatus || banner.lifecycle_status || '')
    .trim()
    .toUpperCase();
  if (['EXPIRED', 'REVOKED', 'DRAFT', 'ARCHIVED'].includes(lifecycle)) return false;

  const endMs = parseBannerTimestamp(banner.endAt || banner.end_at);
  if (endMs !== null && endMs <= nowMs) return false;

  const startMs = parseBannerTimestamp(banner.startAt || banner.start_at);
  const teaserMs = parseBannerTimestamp(banner.teaserStartAt || banner.teaser_start_at);
  const displayStatus = String(banner.displayStatus || banner.display_status || '')
    .trim()
    .toUpperCase();
  const displayMode = String(banner.displayMode || banner.display_mode || '')
    .trim()
    .toUpperCase();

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
};

const resolveDisplayStatus = (banner, nowMs) => {
  const startMs = parseBannerTimestamp(banner.startAt || banner.start_at);
  const endMs = parseBannerTimestamp(banner.endAt || banner.end_at);
  const serverStatus = String(banner.displayStatus || banner.display_status || '')
    .trim()
    .toUpperCase();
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
};

const sortHeroBanners = (list) => {
  return [...list]
    .sort((a, b) => {
      const scoreDiff =
        Number(b.personalizationScore ?? b.personalization_score ?? 0) -
        Number(a.personalizationScore ?? a.personalization_score ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      const matchDiff =
        Number(Boolean(b.isPersonalizedMatch || b.is_personalized_match)) -
        Number(Boolean(a.isPersonalizedMatch || a.is_personalized_match));
      if (matchDiff !== 0) return matchDiff;
      const priDiff = Number(b.priority ?? 50) - Number(a.priority ?? 50);
      if (priDiff !== 0) return priDiff;
      const endA = parseBannerTimestamp(a.endAt || a.end_at) ?? Number.MAX_SAFE_INTEGER;
      const endB = parseBannerTimestamp(b.endAt || b.end_at) ?? Number.MAX_SAFE_INTEGER;
      if (endA !== endB) return endA - endB;
      const syncA = parseBannerTimestamp(a.syncedAt || a.synced_at || a.createdAt || a.created_at) ?? 0;
      const syncB = parseBannerTimestamp(b.syncedAt || b.synced_at || b.createdAt || b.created_at) ?? 0;
      if (syncA !== syncB) return syncB - syncA;
      return Number(b.id ?? b.promotionId ?? 0) - Number(a.id ?? a.promotionId ?? 0);
    })
    .slice(0, MAX_CAMPAIGN_SLIDES);
};

const readPersonalizedAuthContext = () => {
  try {
    const token = (localStorage.getItem('token') || '').trim();
    const rawUser = localStorage.getItem('user');
    const user = rawUser ? JSON.parse(rawUser) : null;
    const rawFav = user?.favorite_sports ?? user?.favoriteSports ?? '';
    const favoriteSports = Array.isArray(rawFav)
      ? rawFav.map((s) => String(s).trim()).filter(Boolean).join(',')
      : String(rawFav || '').trim();
    const preferredBranchId = user?.preferred_branch_id ?? user?.preferredBranchId ?? null;
    return { token, favoriteSports, preferredBranchId };
  } catch {
    return { token: '', favoriteSports: '', preferredBranchId: null };
  }
};

const usePrefersReducedMotion = () => {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e) => setReduced(e.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return reduced;
};

const ActiveCampaignBannerSection = () => {
  const navigate = useNavigate();
  const { t } = useLanguage();
  const reducedMotion = usePrefersReducedMotion();

  const [banners, setBanners] = useState([]);
  const [heroMediaConfig, setHeroMediaConfig] = useState(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedCode, setCopiedCode] = useState('');
  const [isPaused, setIsPaused] = useState(false);
  const [qrModalBanner, setQrModalBanner] = useState(null);
  const [bgMuted, setBgMuted] = useState(true);
  const [activeSlideHasVideo, setActiveSlideHasVideo] = useState(false);
  const [prevSlideId, setPrevSlideId] = useState('');

  const touchStartRef = useRef({ x: 0, y: 0, active: false });

  const fetchActiveBanners = useCallback(async () => {
    try {
      const { token, favoriteSports, preferredBranchId } = readPersonalizedAuthContext();
      const params = { placement: 'HOMEPAGE_HERO' };
      if (favoriteSports) params.favoriteSports = favoriteSports;
      if (
        preferredBranchId !== null &&
        preferredBranchId !== undefined &&
        String(preferredBranchId).trim() !== ''
      ) {
        params.preferredBranchId = preferredBranchId;
      }
      const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
      const res = await axios.get(`${API_BASE_URL}/api/promotions/active-banners`, {
        params,
        headers,
      });
      const rawList = Array.isArray(res.data?.banners)
        ? res.data.banners
        : Array.isArray(res.data?.data)
        ? res.data.data
        : [];
      const currentNow = Date.now();
      const validList = sortHeroBanners(rawList.filter((item) => isBannerVisibleAt(item, currentNow)));
      setBanners(validList);
      setNowMs(currentNow);
    } catch (err) {
      console.error('[ActiveCampaignBannerSection] Không thể tải banner chiến dịch:', err?.message || err);
    }
  }, []);

  const fetchHeroMediaConfig = useCallback(async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/api/ai/marketing/hero-media`, { timeout: 6000 });
      if (res.data && typeof res.data === 'object') {
        setHeroMediaConfig(res.data);
      }
    } catch {
      // Silent fallback to crisp local sport photos
    }
  }, []);

  useEffect(() => {
    fetchActiveBanners();
    fetchHeroMediaConfig();
    const onAuthOrPrefChange = () => {
      setCurrentIndex(0);
      fetchActiveBanners();
    };
    window.addEventListener('sporty:auth-changed', onAuthOrPrefChange);
    window.addEventListener('sporty:preferences-updated', onAuthOrPrefChange);
    return () => {
      window.removeEventListener('sporty:auth-changed', onAuthOrPrefChange);
      window.removeEventListener('sporty:preferences-updated', onAuthOrPrefChange);
    };
  }, [fetchActiveBanners, fetchHeroMediaConfig]);

  // Real-time Socket.io auto-show / auto-update / auto-hide
  useEffect(() => {
    const unsubscribe = subscribeMarketingUpdates((evt) => {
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

      fetchActiveBanners();
      fetchHeroMediaConfig();
    });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [fetchActiveBanners, fetchHeroMediaConfig]);

  // Live 1-second ticking countdown + instant auto-expiry removal without F5
  useEffect(() => {
    if (banners.length === 0) return;
    const timer = setInterval(() => {
      const tickNow = Date.now();
      setNowMs(tickNow);

      let hadExpired = false;
      setBanners((prev) => {
        const stillVisible = prev.filter((item) => {
          const endMs = parseBannerTimestamp(item.endAt || item.end_at);
          if (endMs !== null && endMs <= tickNow) {
            hadExpired = true;
            return false;
          }
          return true;
        });
        if (stillVisible.length !== prev.length) {
          return stillVisible;
        }
        return prev;
      });

      if (hadExpired) {
        fetchActiveBanners();
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [banners.length, fetchActiveBanners]);

  // Close Poster Lightbox Modal on Escape
  useEffect(() => {
    if (!qrModalBanner) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setQrModalBanner(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [qrModalBanner]);

  const activeCampaignBanners = useMemo(() => {
    return sortHeroBanners(banners.filter((item) => isBannerVisibleAt(item, nowMs)));
  }, [banners, nowMs]);

  // Unified slide list: up to 4 active campaigns + 1 default SPORTY Brand Slide
  const slides = useMemo(() => {
    const campaignSlides = activeCampaignBanners.map((raw, idx) => {
      const resolved = resolveBannerVariant(raw);
      const campaignType = String(resolved.campaignType || resolved.campaign_type || 'PROMOTION')
        .trim()
        .toUpperCase();
      const voucherCode = String(resolved.voucherCode || resolved.voucher_code || resolved.code || '')
        .trim()
        .toUpperCase();
      const campaignCode = String(resolved.campaignCode || resolved.campaign_code || '').trim();
      const headline = String(
        resolved.bannerHeadline ||
          resolved.banner_headline ||
          resolved.campaignTitle ||
          resolved.campaign_title ||
          voucherCode ||
          'Chiến dịch nổi bật SPORTY'
      ).trim();
      const sportTypes = normalizeStringList(resolved.sportTypes ?? resolved.sport_types);

      return {
        id: `camp-${resolved.id ?? resolved.promotionId ?? campaignCode ?? idx}`,
        kind: campaignType,
        isBrand: false,
        banner: resolved,
        campaignCode,
        variantKey: resolved.variantKey || 'SINGLE',
        headline,
        shortTitle: headline,
        sportTypes,
      };
    });

    const brandSlide = {
      id: 'sporty-brand-default',
      kind: 'BRAND',
      isBrand: true,
      banner: null,
      campaignCode: '',
      variantKey: 'SINGLE',
      headline: 'NÂNG TẦM TRẬN ĐẤU CỦA BẠN',
      shortTitle: 'Đặt sân SPORTY 4.0',
      sportTypes: ['Bóng đá'],
    };

    return [...campaignSlides, brandSlide];
  }, [activeCampaignBanners]);

  const safeIndex = slides.length > 0 ? Math.min(currentIndex, slides.length - 1) : 0;
  const activeSlide = slides[safeIndex] || slides[0];
  const activeSlideId = activeSlide?.id || '';

  // Cleanly reset audio toggle visibility on slide switch before active slide reports video readiness
  if (activeSlideId !== prevSlideId) {
    setPrevSlideId(activeSlideId);
    if (activeSlideHasVideo) {
      setActiveSlideHasVideo(false);
    }
  }

  const handleVideoActiveChange = useCallback((hasVideoReady) => {
    setActiveSlideHasVideo(Boolean(hasVideoReady));
  }, []);

  // Keep index in bounds when slides shrink dynamically
  useEffect(() => {
    if (currentIndex >= slides.length) {
      setCurrentIndex(0);
    }
  }, [currentIndex, slides.length]);

  const isLightboxOpen = Boolean(qrModalBanner);
  const effectivePaused = isPaused || isLightboxOpen;

  // Auto-rotate every 7 seconds (pause on hover or when modal open)
  useEffect(() => {
    if (slides.length <= 1 || effectivePaused) return;
    const slideTimer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % slides.length);
    }, AUTO_ROTATE_MS);
    return () => clearInterval(slideTimer);
  }, [slides.length, effectivePaused, safeIndex]);

  // Valid >=1000ms impression hook (called unconditionally, enabled strictly for active campaign slides)
  const impressionRef = useBannerImpression({
    campaignCode: activeSlide?.isBrand ? '' : activeSlide?.campaignCode || '',
    placement: 'HOMEPAGE_HERO',
    variant: activeSlide?.variantKey || 'SINGLE',
    enabled: Boolean(activeSlide && !activeSlide.isBrand && activeSlide.campaignCode),
  });

  const handleTouchStart = (e) => {
    if (!e.touches || e.touches.length === 0) return;
    setIsPaused(true);
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      active: true,
    };
  };

  const handleTouchEnd = (e) => {
    setIsPaused(false);
    if (!touchStartRef.current.active || slides.length <= 1) return;
    touchStartRef.current.active = false;
    const touch = e.changedTouches && e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - touchStartRef.current.x;
    const dy = touch.clientY - touchStartRef.current.y;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) {
        setCurrentIndex((prev) => (prev + 1) % slides.length);
      } else {
        setCurrentIndex((prev) => (prev - 1 + slides.length) % slides.length);
      }
    }
  };

  // Extract active slide display fields
  const banner = activeSlide?.banner || null;
  const isBrand = Boolean(activeSlide?.isBrand || !banner);
  const campaignType = isBrand ? 'BRAND' : activeSlide.kind;
  const isPromotion = campaignType === 'PROMOTION';
  const isTournamentLike = campaignType === 'TOURNAMENT' || campaignType === 'COMPETITION';

  const voucherCode = banner
    ? String(banner.voucherCode || banner.voucher_code || banner.code || '')
        .trim()
        .toUpperCase()
    : '';
  const campaignCode = activeSlide?.campaignCode || '';
  const activeVariantKey = activeSlide?.variantKey || 'SINGLE';
  const headline = activeSlide?.headline || 'NÂNG TẦM TRẬN ĐẤU CỦA BẠN';
  const subtext = banner
    ? String(banner.bannerSubtext || banner.banner_subtext || '').trim()
    : t('home.subtitle') ||
      'Hệ thống đặt sân thể thao thông minh, cáp kèo ELO và đấu trường giải đấu cộng đồng chuyên nghiệp hàng đầu Việt Nam.';
  const discountPercent = banner
    ? Math.max(0, Math.round(Number(banner.discountPercent ?? banner.discount_percent ?? 0)))
    : 0;
  const bonusPerks = banner ? normalizeBonusPerks(banner) : [];
  const eventMeta = banner ? parseEventMetadata(banner) : null;
  const timeWindow = banner
    ? String(banner.applicableTimeWindow || banner.applicable_time_window || '').trim()
    : '';
  const sportTypes = activeSlide?.sportTypes || [];
  const remainingCount = banner ? banner.remainingCount ?? banner.remaining_count ?? null : null;
  const branchId = banner ? banner.branchId ?? banner.branch_id ?? null : null;
  const branchName = banner ? String(banner.branchName || banner.branch_name || '').trim() : '';
  const isPersonalizedMatch = Boolean(
    banner && (banner.isPersonalizedMatch || banner.is_personalized_match)
  );
  const posterImageUrl = banner
    ? resolveRemoteMediaUrl(
        banner.posterImageUrl || banner.poster_image_url || banner.poster_image_path
      )
    : null;

  const displayStatus = banner ? resolveDisplayStatus(banner, nowMs) : 'ACTIVE';
  const startMs = banner ? parseBannerTimestamp(banner.startAt || banner.start_at) : null;
  const endMs = banner ? parseBannerTimestamp(banner.endAt || banner.end_at) : null;
  const countdownMs =
    banner && displayStatus === 'UPCOMING_TEASER' && startMs !== null
      ? Math.max(0, startMs - nowMs)
      : banner && endMs !== null
      ? Math.max(0, endMs - nowMs)
      : null;

  const firstSport =
    sportTypes.length > 0 && !/^(all|tất cả|tat ca)$/i.test(String(sportTypes[0]).trim())
      ? String(sportTypes[0]).trim()
      : '';

  const showVoucherBox = Boolean(!isBrand && voucherCode && (isPromotion || discountPercent > 0));

  const rawCtaLabel = isBrand
    ? 'ĐẶT SÂN NGAY'
    : String(banner?.ctaLabel || banner?.cta_label || '').trim() ||
      (isPromotion
        ? 'ÁP MÃ ĐẶT SÂN NGAY'
        : isTournamentLike
        ? 'ĐĂNG KÝ ĐỘI NGAY'
        : 'KHÁM PHÁ NGAY');
  // Avoid double icon when backend cta_label already starts with ⚡ or similar leading symbol
  const primaryCtaLabel = rawCtaLabel.replace(/^[\s⚡🔥🚀🎯✨▶📱]+/u, '').trim() || rawCtaLabel;

  // Build single concise `•`-separated info line (Tier 3)
  const infoMetaParts = [];
  if (isBrand) {
    infoMetaParts.push('Bóng đá • Cầu lông • Tennis • Bóng rổ • Pickleball');
    infoMetaParts.push('Đặt sân 30s & Giữ chỗ VietQR tự động');
  } else {
    if (branchName) infoMetaParts.push(branchName);
    if (firstSport) infoMetaParts.push(sportTypes.slice(0, 2).join(', '));
    if (eventMeta?.prizePool) infoMetaParts.push(`Giải thưởng ${eventMeta.prizePool}`);
    if (eventMeta?.entryFee) infoMetaParts.push(`Lệ phí ${eventMeta.entryFee}`);
    if (timeWindow) infoMetaParts.push(`Khung giờ ${timeWindow}`);
    if (remainingCount !== null && Number(remainingCount) > 0) {
      infoMetaParts.push(`Còn ${remainingCount} suất`);
    }
    // If Tier 1 showed personalization pill, neatly display countdown here so nothing is lost
    if (isPersonalizedMatch && countdownMs !== null) {
      infoMetaParts.push(
        `${displayStatus === 'UPCOMING_TEASER' ? 'Mở sau' : 'Còn'} ${formatRemainingTime(countdownMs)}`
      );
    }
    if (bonusPerks.length > 0) {
      infoMetaParts.push(`🎁 Tặng kèm: ${bonusPerks.slice(0, 2).join(', ')}`);
    }
  }

  const handleCopyVoucher = () => {
    if (!voucherCode) return;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(voucherCode).catch(() => {});
    }
    recordBannerClick({
      campaign_code: campaignCode,
      placement: 'HOMEPAGE_HERO',
      variant: activeVariantKey,
      utm_source: 'homepage_hero',
      voucher: voucherCode,
    });
    trackVoucherCopy({
      campaign_code: campaignCode,
      placement: 'HOMEPAGE_HERO',
      variant: activeVariantKey,
    });
    setCopiedCode(voucherCode);
    setTimeout(() => setCopiedCode(''), 2200);
  };

  const handleNavigateCTA = () => {
    if (isBrand || !banner) {
      navigate('/fields');
      return;
    }

    recordBannerClick({
      campaign_code: campaignCode,
      placement: 'HOMEPAGE_HERO',
      variant: activeVariantKey,
      utm_source: 'homepage_hero',
      voucher: showVoucherBox ? voucherCode : '',
    });
    trackBannerClick({
      campaign_code: campaignCode,
      placement: 'HOMEPAGE_HERO',
      variant: activeVariantKey,
    });

    const rawCtaUrl = String(banner.ctaUrl || banner.cta_url || '').trim();
    const resolvedSlug = String(
      eventMeta?.eventSlug ||
        banner.tournamentSlug ||
        banner.tournament_slug ||
        banner.slug ||
        ''
    ).trim();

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

    if (!isPromotion && resolvedSlug) {
      navigate(
        `/events/${encodeURIComponent(resolvedSlug)}?utm_source=homepage_hero&utm_campaign=${encodeURIComponent(
          campaignCode || resolvedSlug
        )}`
      );
      return;
    }

    if (isPromotion) {
      const params = new URLSearchParams();
      if (voucherCode) params.set('voucher', voucherCode);
      if (campaignCode) params.set('campaign', campaignCode);
      if (branchId !== null && branchId !== undefined && String(branchId).trim() !== '') {
        params.set('branchId', String(branchId));
      }
      if (firstSport) params.set('sport', firstSport);
      params.set('utm_source', 'homepage_hero');
      navigate(`/fields?${params.toString()}`);
      return;
    }

    if (isTournamentLike || campaignType === 'EVENT') {
      const params = new URLSearchParams();
      if (campaignCode) params.set('campaign', campaignCode);
      if (firstSport) params.set('sport', firstSport);
      params.set('utm_source', 'homepage_hero');
      navigate(`/events?${params.toString()}`);
      return;
    }

    const params = new URLSearchParams();
    if (campaignCode) params.set('campaign', campaignCode);
    if (branchId !== null && branchId !== undefined && String(branchId).trim() !== '') {
      params.set('branchId', String(branchId));
    }
    if (firstSport) params.set('sport', firstSport);
    params.set('utm_source', 'homepage_hero');
    navigate(`/fields?${params.toString()}`);
  };

  // Tier 1 Primary Pill styling (Dark glass — NEVER white text on bright solid green)
  const primaryPill = isBrand
    ? {
        className: 'bg-emerald-500/15 border-emerald-400/30 sporty-hero-emerald',
        icon: <Sparkles className="w-3.5 h-3.5 text-emerald-300" />,
        label: t('home.badge') || 'HỆ THỐNG ĐẶT SÂN THỂ THAO 4.0',
      }
    : displayStatus === 'URGENT'
    ? {
        className: 'bg-rose-500/20 border-rose-400/45 sporty-hero-rose',
        icon: <Flame className="w-3.5 h-3.5 text-rose-300" />,
        label:
          remainingCount !== null && Number(remainingCount) > 0 && Number(remainingCount) <= 3
            ? `SẮP HẾT • CÒN ${remainingCount} SUẤT`
            : discountPercent > 0
            ? `ƯU ĐÃI SẮP KẾT THÚC • -${discountPercent}%`
            : 'SẮP KẾT THÚC',
      }
    : displayStatus === 'UPCOMING_TEASER'
    ? {
        className: 'bg-amber-500/15 border-amber-400/35 sporty-hero-amber',
        icon: <CalendarClock className="w-3.5 h-3.5 text-amber-300" />,
        label: isTournamentLike ? 'GIẢI ĐẤU SẮP KHỞI TRANH' : 'SẮP DIỄN RA',
      }
    : isTournamentLike || campaignType === 'EVENT'
    ? {
        className: 'bg-amber-500/15 border-amber-400/35 sporty-hero-amber',
        icon: isTournamentLike ? (
          <Trophy className="w-3.5 h-3.5 text-amber-300" />
        ) : (
          <Megaphone className="w-3.5 h-3.5 text-amber-300" />
        ),
        label: isTournamentLike ? 'GIẢI ĐẤU ĐANG MỞ ĐĂNG KÝ' : 'SỰ KIỆN CỘNG ĐỒNG SPORTY',
      }
    : {
        className: 'bg-emerald-500/15 border-emerald-400/30 sporty-hero-emerald',
        icon: <Sparkles className="w-3.5 h-3.5 text-emerald-300" />,
        label: discountPercent > 0 ? `ƯU ĐÃI ĐẶT SÂN • GIẢM ${discountPercent}%` : 'ƯU ĐÃI ĐANG DIỄN RA',
      };

  // Keep time ranges like 08:00-11:00 unbroken on a single line (no orphaned "11:00!" on next line)
  const formattedHeadline = String(headline || '').replace(
    /(\d{1,2}:\d{2})\s*[-–—]\s*(\d{1,2}:\d{2})/g,
    '$1\u2011$2'
  );

  return (
    <section
      ref={impressionRef}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      aria-label="SPORTY Cinematic Hero Slider"
      className="relative w-full min-h-[88vh] lg:h-[92vh] overflow-hidden bg-[#060b13] flex flex-col justify-between sporty-cinematic-hero"
    >
      {/* Hybrid Clean-Text Media Backgrounds (Crossfading Stack; hidden videos pause & mute automatically) */}
      {slides.map((slide, idx) => (
        <HeroMediaBackground
          key={slide.id}
          slideId={slide.id}
          slideKind={slide.kind}
          banner={slide.banner}
          sportTypes={slide.sportTypes}
          headline={slide.headline}
          isActive={idx === safeIndex}
          isMuted={bgMuted}
          onVideoActiveChange={idx === safeIndex ? handleVideoActiveChange : undefined}
          durationMs={AUTO_ROTATE_MS}
          reducedMotion={reducedMotion}
          heroMediaConfig={heroMediaConfig}
        />
      ))}

      {/* Subtle Dark-Glass Audio Toggle Pill directly over Active Video Backdrop */}
      {activeSlideHasVideo && (
        <button
          type="button"
          onClick={() => setBgMuted((prev) => !prev)}
          aria-pressed={!bgMuted}
          aria-label={bgMuted ? 'Bật tiếng video nền' : 'Tắt tiếng video nền'}
          title={bgMuted ? 'Bật tiếng video nền' : 'Tắt tiếng video nền'}
          className={`absolute top-24 right-5 sm:right-8 lg:right-12 z-20 inline-flex items-center gap-2 px-3.5 py-2 rounded-full border backdrop-blur-md text-xs font-bold tracking-wide transition-all duration-200 cursor-pointer shadow-lg shadow-black/30 active:scale-95 ${
            bgMuted
              ? 'bg-slate-950/65 hover:bg-slate-900/85 border-white/20 hover:border-white/35 sporty-hero-white'
              : 'bg-emerald-950/75 hover:bg-emerald-900/85 border-emerald-400/45 sporty-hero-emerald'
          }`}
        >
          {bgMuted ? (
            <>
              <VolumeX className="w-4 h-4 shrink-0 opacity-90" />
              <span className="sporty-hero-white">Bật tiếng</span>
            </>
          ) : (
            <>
              <Volume2 className="w-4 h-4 shrink-0" />
              <span className="sporty-hero-emerald">Đang phát tiếng</span>
            </>
          )}
        </button>
      )}

      {/* Main Left-Anchored 4-Tier Minimalist Content Stage (Sits flush-left so center & right showcase video cleanly) */}
      <div className="relative z-10 flex-1 flex items-end lg:items-end w-full pt-24 sm:pt-28 pb-10 sm:pb-12 lg:pb-14">
        <div className="w-full px-5 sm:px-8 lg:px-12 xl:px-16">
          <div
            key={activeSlide.id}
            onMouseEnter={() => setIsPaused(true)}
            onMouseLeave={() => setIsPaused(false)}
            className="w-full max-w-3xl sporty-hero-slide-enter overflow-visible"
          >
            {/* TIER 1: 1–2 Refined Dark-Glass Pills */}
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border backdrop-blur-md text-[11px] font-bold uppercase tracking-wider leading-normal ${primaryPill.className}`}
              >
                {primaryPill.icon}
                <span>{primaryPill.label}</span>
              </span>

              {!isBrand && isPersonalizedMatch ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 backdrop-blur-md text-[11px] font-bold leading-normal sporty-hero-emerald">
                  🎯 Môn bạn yêu thích
                </span>
              ) : !isBrand && countdownMs !== null ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-950/75 border border-white/15 backdrop-blur-md text-[11px] font-bold font-mono tabular-nums leading-normal sporty-hero-white">
                  <CalendarClock className="w-3.5 h-3.5 text-emerald-400" />
                  <span>
                    {displayStatus === 'UPCOMING_TEASER' ? 'Mở sau ' : 'Còn '}
                    {formatRemainingTime(countdownMs)}
                  </span>
                </span>
              ) : null}
            </div>

            {/* TIER 2: Override-proof Vietnamese Headline (.sporty-hero-heading locks line-height: 1.38, letter-spacing: 0em, clamp font-size; immune to Tailwind sm:text-*xl & Bootstrap h1) */}
            <h1
              className={`max-w-3xl sporty-hero-heading drop-shadow-[0_4px_20px_rgba(0,0,0,0.72)] sporty-hero-white ${
                isBrand ? 'sporty-hero-heading--brand' : ''
              }`}
            >
              {isBrand ? (
                <>
                  <span>
                    NÂNG TẦM <span className="sporty-hero-emerald">TRẬN ĐẤU</span>
                  </span>
                  <br />
                  <span>CỦA BẠN</span>
                </>
              ) : (
                formattedHeadline
              )}
            </h1>

            {/* TIER 3: Concise description + clean metadata line (max-w-2xl so phrases never orphan) */}
            <div className="space-y-2.5 mt-2 max-w-2xl">
              {subtext && (
                <p className="text-[14px] sm:text-[15.5px] leading-relaxed m-0 sporty-hero-muted">
                  {subtext}
                </p>
              )}

              {infoMetaParts.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-[13px] font-semibold leading-relaxed sporty-hero-meta">
                  {infoMetaParts.map((part, idx) => (
                    <React.Fragment key={`${part}-${idx}`}>
                      {idx > 0 && <span aria-hidden="true" className="opacity-60">•</span>}
                      <span className={isBrand ? 'whitespace-nowrap' : ''}>{part}</span>
                    </React.Fragment>
                  ))}
                </div>
              )}
            </div>

            {/* TIER 4: Single Sleek Horizontal Action Row (Consistent UPPERCASE across all CTA buttons) */}
            <div className="flex flex-wrap items-center gap-2.5 pt-5">
              {showVoucherBox && (
                <button
                  type="button"
                  onClick={handleCopyVoucher}
                  title="Nhấn để sao chép mã ưu đãi"
                  className="inline-flex items-center gap-1.5 border border-dashed border-emerald-400/60 bg-slate-900/75 hover:bg-slate-900/95 backdrop-blur-md px-3.5 py-2.5 rounded-full font-mono text-xs sm:text-[13px] font-bold uppercase transition-all cursor-pointer sporty-hero-emerald"
                >
                  <span className="sporty-hero-emerald">{voucherCode}</span>
                  {copiedCode === voucherCode ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-sans uppercase sporty-hero-emerald">
                      <Check className="w-3.5 h-3.5" /> ĐÃ COPY
                    </span>
                  ) : (
                    <Copy className="w-3.5 h-3.5 opacity-85" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={handleNavigateCTA}
                className="inline-flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 font-extrabold text-xs sm:text-sm uppercase tracking-wide px-5 py-2.5 rounded-full whitespace-nowrap shadow-lg shadow-emerald-500/25 transition-all active:scale-[0.98] cursor-pointer border-0 sporty-hero-cta-dark"
              >
                {isPromotion || isBrand ? (
                  <Zap className="w-4 h-4 fill-current shrink-0" />
                ) : (
                  <ExternalLink className="w-4 h-4 shrink-0" />
                )}
                <span className="sporty-hero-cta-dark">{primaryCtaLabel}</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>

              {isBrand && (
                <button
                  type="button"
                  onClick={() => navigate('/events')}
                  className="inline-flex items-center justify-center gap-2 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/20 font-bold text-xs sm:text-sm uppercase tracking-wide px-4 py-2.5 rounded-full whitespace-nowrap transition-all cursor-pointer sporty-hero-white"
                >
                  <Trophy className="w-4 h-4 text-amber-300 shrink-0" />
                  <span className="sporty-hero-white">KHÁM PHÁ GIẢI ĐẤU</span>
                </button>
              )}

              {!isBrand && posterImageUrl && (
                <button
                  type="button"
                  onClick={() => setQrModalBanner({ headline, posterImageUrl, voucherCode })}
                  className="inline-flex items-center justify-center gap-1.5 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/20 font-bold text-xs sm:text-[13px] uppercase tracking-wide px-3.5 py-2.5 rounded-full whitespace-nowrap transition-all cursor-pointer sporty-hero-white"
                  title="Xem Poster & Mã QR chiến dịch"
                >
                  <QrCode className="w-4 h-4 text-emerald-300 shrink-0" />
                  <span className="sporty-hero-white">MÃ QR</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Minimalist Progress Switcher Dock Flush-Left at Bottom of Hero (clear of right-hand AI Chat FAB) */}
      {slides.length > 1 && (
        <div className="relative z-10 w-full">
          <div className="w-full px-5 sm:px-8 lg:px-12 xl:px-16 pb-7 pr-24 sm:pr-44 lg:pr-56">
            <div className="max-w-2xl grid grid-cols-2 sm:flex sm:flex-nowrap items-stretch gap-3 sm:gap-5">
              {slides.map((slide, idx) => {
                const isCurrent = idx === safeIndex;
                const numLabel = String(idx + 1).padStart(2, '0');
                return (
                  <button
                    key={slide.id}
                    type="button"
                    onClick={() => setCurrentIndex(idx)}
                    aria-label={`Chuyển sang slide ${numLabel}: ${slide.shortTitle}`}
                    aria-current={isCurrent ? 'true' : undefined}
                    className={`group flex-1 min-w-0 text-left bg-transparent border-0 p-0 cursor-pointer transition-opacity duration-200 ${
                      isCurrent ? 'opacity-100' : 'opacity-55 hover:opacity-85'
                    }`}
                  >
                    <div className="flex items-center gap-2 mb-1.5 min-w-0">
                      <span
                        className={`font-mono text-xs font-extrabold py-1 leading-normal shrink-0 ${
                          isCurrent ? 'sporty-hero-emerald' : 'sporty-hero-muted'
                        }`}
                      >
                        {numLabel}
                      </span>
                      <span className="text-xs sm:text-[12.5px] font-bold uppercase tracking-wide py-1 leading-normal truncate sporty-hero-white">
                        {slide.shortTitle}
                      </span>
                    </div>

                    {/* Thin Progress Track */}
                    <div className="w-full h-0.5 bg-white/15 rounded-full overflow-hidden">
                      {isCurrent ? (
                        <div
                          key={`${slide.id}-${safeIndex}`}
                          className="h-full bg-emerald-400 rounded-full"
                          style={{
                            width: reducedMotion ? '100%' : '0%',
                            animation: reducedMotion
                              ? 'none'
                              : `sportyHeroProgress ${AUTO_ROTATE_MS}ms linear forwards`,
                            animationPlayState: effectivePaused ? 'paused' : 'running',
                          }}
                        />
                      ) : (
                        <div className="h-full w-0 bg-emerald-400" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Poster & QR Zoom Lightbox Modal (Portal) */}
      {qrModalBanner &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Poster chiến dịch ${qrModalBanner.headline}`}
            onClick={() => setQrModalBanner(null)}
            className="fixed inset-0 bg-black/85 backdrop-blur-md flex items-center justify-center p-4 sporty-cinematic-hero"
            style={{ zIndex: 1350 }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-lg rounded-3xl overflow-hidden bg-slate-950 border border-emerald-400/45 shadow-2xl"
            >
              <button
                type="button"
                onClick={() => setQrModalBanner(null)}
                aria-label="Đóng Poster"
                className="absolute top-3 right-3 z-10 w-9 h-9 rounded-full bg-slate-900/90 hover:bg-slate-800 border border-white/20 text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>

              <div className="bg-black/80 p-3 flex items-center justify-center">
                <img
                  src={qrModalBanner.posterImageUrl}
                  alt={qrModalBanner.headline}
                  className="w-full max-h-[72vh] object-contain rounded-2xl block"
                />
              </div>

              <div className="px-5 py-4 flex items-center justify-between gap-3 border-t border-white/10">
                <div className="min-w-0">
                  <div className="text-sm font-black truncate sporty-hero-white">
                    {qrModalBanner.headline}
                  </div>
                  {qrModalBanner.voucherCode && (
                    <div className="text-xs font-mono font-bold mt-0.5 sporty-hero-emerald">
                      Mã ưu đãi: {qrModalBanner.voucherCode}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setQrModalBanner(null)}
                  className="px-4 py-2 rounded-full bg-emerald-500 hover:bg-emerald-400 font-extrabold text-xs border-0 cursor-pointer shrink-0 sporty-hero-cta-dark"
                >
                  Đóng
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      <style>{`
        @keyframes sportyHeroProgress {
          from { width: 0%; }
          to { width: 100%; }
        }
        @keyframes sportyHeroFadeUp {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .sporty-hero-slide-enter {
          animation: sportyHeroFadeUp 0.45s cubic-bezier(0.22, 1, 0.36, 1);
        }
        @media (prefers-reduced-motion: reduce) {
          .sporty-hero-slide-enter {
            animation: none !important;
          }
        }
        /* Protect cinematic dark hero typography (including nested spans) from global .light-mode !important overrides */
        .light-mode .sporty-cinematic-hero .sporty-hero-white,
        .light-mode .sporty-cinematic-hero .sporty-hero-white span:not([class*="sporty-hero-"]),
        .sporty-cinematic-hero .sporty-hero-white,
        .sporty-cinematic-hero .sporty-hero-white span:not([class*="sporty-hero-"]) {
          color: #ffffff !important;
        }
        .light-mode .sporty-cinematic-hero .sporty-hero-muted,
        .light-mode .sporty-cinematic-hero .sporty-hero-muted span:not([class*="sporty-hero-"]),
        .sporty-cinematic-hero .sporty-hero-muted,
        .sporty-cinematic-hero .sporty-hero-muted span:not([class*="sporty-hero-"]) {
          color: rgba(226, 232, 240, 0.9) !important;
        }
        .light-mode .sporty-cinematic-hero .sporty-hero-meta,
        .light-mode .sporty-cinematic-hero .sporty-hero-meta span:not([class*="sporty-hero-"]),
        .sporty-cinematic-hero .sporty-hero-meta,
        .sporty-cinematic-hero .sporty-hero-meta span:not([class*="sporty-hero-"]) {
          color: rgba(203, 213, 225, 0.92) !important;
        }
        .light-mode .sporty-cinematic-hero .sporty-hero-emerald,
        .light-mode .sporty-cinematic-hero .sporty-hero-emerald span:not([class*="sporty-hero-"]),
        .sporty-cinematic-hero .sporty-hero-emerald,
        .sporty-cinematic-hero .sporty-hero-emerald span:not([class*="sporty-hero-"]) {
          color: #6ee7b7 !important;
        }
        .light-mode .sporty-cinematic-hero .sporty-hero-amber,
        .light-mode .sporty-cinematic-hero .sporty-hero-amber span:not([class*="sporty-hero-"]),
        .sporty-cinematic-hero .sporty-hero-amber,
        .sporty-cinematic-hero .sporty-hero-amber span:not([class*="sporty-hero-"]) {
          color: #fcd34d !important;
        }
        .light-mode .sporty-cinematic-hero .sporty-hero-rose,
        .light-mode .sporty-cinematic-hero .sporty-hero-rose span:not([class*="sporty-hero-"]),
        .sporty-cinematic-hero .sporty-hero-rose,
        .sporty-cinematic-hero .sporty-hero-rose span:not([class*="sporty-hero-"]) {
          color: #fda4af !important;
        }
        .light-mode .sporty-cinematic-hero .sporty-hero-cta-dark,
        .light-mode .sporty-cinematic-hero .sporty-hero-cta-dark span:not([class*="sporty-hero-"]),
        .sporty-cinematic-hero .sporty-hero-cta-dark,
        .sporty-cinematic-hero .sporty-hero-cta-dark span:not([class*="sporty-hero-"]) {
          color: #020617 !important;
        }
      `}</style>
    </section>
  );
};

export default ActiveCampaignBannerSection;
