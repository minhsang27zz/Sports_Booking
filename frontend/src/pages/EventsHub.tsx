import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import {
  Trophy,
  Flame,
  Clock,
  CalendarClock,
  MapPin,
  Users,
  Award,
  Coins,
  Bell,
  Zap,
  Sparkles,
  Tag,
  Copy,
  Check,
  Gift,
  X,
  CheckCircle2,
  AlertCircle,
  Filter,
  ArrowRight,
  Ticket,
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';
import {
  subscribeTournamentUpdates,
  subscribeMarketingUpdates,
  formatVND,
} from '../utils/pricingSocket';
import {
  recordBannerClick,
  getActiveAttributionToken,
} from '../utils/attributionTracker';
import LeaderboardPage from './LeaderboardPage';

interface TournamentItem {
  id: number;
  slug: string;
  title: string;
  subtitle?: string | null;
  event_type?: string | null;
  eventType?: string | null;
  sport_type?: string | null;
  sportType?: string | null;
  branch_id?: number | null;
  branchId?: number | null;
  branch_name?: string | null;
  branchName?: string | null;
  format?: string | null;
  prize_pool_text?: string | null;
  prizePoolText?: string | null;
  entry_fee?: number | null;
  entryFee?: number | null;
  early_bird_fee?: number | null;
  earlyBirdFee?: number | null;
  early_bird_deadline?: string | null;
  earlyBirdDeadline?: string | null;
  effective_entry_fee?: number | null;
  effectiveEntryFee?: number | null;
  is_early_bird_active?: boolean | null;
  isEarlyBirdActive?: boolean | null;
  min_participants?: number | null;
  minParticipants?: number | null;
  max_participants?: number | null;
  maxParticipants?: number | null;
  team_size?: number | null;
  teamSize?: number | null;
  confirmed_count?: number | null;
  confirmedCount?: number | null;
  holding_count?: number | null;
  holdingCount?: number | null;
  occupied_slots?: number | null;
  occupiedSlots?: number | null;
  remaining_slots?: number | null;
  remainingSlots?: number | null;
  teaser_start_at?: string | null;
  registration_open_at?: string | null;
  registrationOpenAt?: string | null;
  registration_deadline?: string | null;
  registrationDeadline?: string | null;
  event_start_at?: string | null;
  eventStartAt?: string | null;
  event_end_at?: string | null;
  eventEndAt?: string | null;
  banner_wide_url?: string | null;
  bannerWideUrl?: string | null;
  poster_vertical_url?: string | null;
  posterVerticalUrl?: string | null;
  linked_campaign_code?: string | null;
  linkedCampaignCode?: string | null;
  status?: string | null;
}

interface PromoBannerItem {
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
  bannerSubtext?: string | null;
  banner_subtext?: string | null;
  campaignType?: string | null;
  campaign_type?: string | null;
  displayStatus?: string | null;
  display_status?: string | null;
  lifecycleStatus?: string | null;
  lifecycle_status?: string | null;
  discountPercent?: number | null;
  discount_percent?: number | null;
  posterImageUrl?: string | null;
  poster_image_url?: string | null;
  bannerWideUrl?: string | null;
  banner_wide_url?: string | null;
  sportTypes?: string[] | string | null;
  sport_types?: string[] | string | null;
  branchId?: number | null;
  branch_id?: number | null;
  branchName?: string | null;
  branch_name?: string | null;
  applicableTimeWindow?: string | null;
  applicable_time_window?: string | null;
  bonusPerks?: string[] | string | null;
  bonus_perks?: string[] | string | null;
  bonus_perks_json?: string | null;
  remainingCount?: number | null;
  remaining_count?: number | null;
  startAt?: string | null;
  start_at?: string | null;
  endAt?: string | null;
  end_at?: string | null;
}

const SPORT_FILTERS = [
  { id: 'all', label: 'Tất cả', icon: '🏟️' },
  { id: 'Bóng đá', label: 'Bóng đá', icon: '⚽' },
  { id: 'Cầu lông', label: 'Cầu lông', icon: '🏸' },
  { id: 'Tennis', label: 'Tennis', icon: '🎾' },
  { id: 'Bóng rổ', label: 'Bóng rổ', icon: '🏀' },
  { id: 'Pickleball', label: 'Pickleball', icon: '🏓' },
];

const BRANCH_FILTERS = [
  { id: 'all', label: 'Tất cả cơ sở' },
  { id: '1', label: 'SPORTY Quận 1' },
  { id: '2', label: 'SPORTY Quận 7' },
  { id: '3', label: 'SPORTY Thủ Đức' },
];

const BRANCH_NAME_MAP: Record<number, string> = {
  1: 'SPORTY Quận 1',
  2: 'SPORTY Quận 7',
  3: 'SPORTY Thủ Đức',
};

const FORMAT_LABEL_MAP: Record<string, string> = {
  KNOCKOUT: 'Loại trực tiếp',
  ROUND_ROBIN: 'Vòng tròn tính điểm',
  LEAGUE: 'Giải đấu League',
  CHALLENGE: 'Thử thách đối kháng',
};

const VN_PHONE_REGEX = /^(0|\+84|84)[35789]\d{8}$/;

function stripDiacritics(input: string): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function normalizeSportKey(raw?: string | null): string {
  const s = stripDiacritics(String(raw || ''));
  if (!s) return '';
  if (s === 'all' || s === 'tat ca' || s.includes('tat ca')) return 'all';
  if (s.includes('bong da') || s.includes('football') || s.includes('soccer') || s.includes('futsal')) {
    return 'football';
  }
  if (s.includes('cau long') || s.includes('badminton')) return 'badminton';
  if (s.includes('tennis') || s.includes('quan vot')) return 'tennis';
  if (s.includes('bong ro') || s.includes('basketball')) return 'basketball';
  if (s.includes('pickleball')) return 'pickleball';
  return s;
}

function resolveMediaUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const clean = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${API_BASE_URL}${clean}`;
}

function resolveSportFallbackImage(sport?: string | null): string {
  const key = normalizeSportKey(sport);
  if (key === 'badminton') return '/badminton_bg.png';
  if (key === 'tennis') return '/tennis_bg.png';
  if (key === 'basketball') return '/basketball_bg.png';
  return '/soccer_bg.png';
}

function parseMs(raw?: string | null): number | null {
  if (!raw) return null;
  const ms = new Date(String(raw).trim()).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const hhmmss = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return days > 0 ? `${days}d ${hhmmss}` : hhmmss;
}

function formatDateTimeShort(raw?: string | null): string {
  if (!raw) return '';
  const d = new Date(String(raw).trim());
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function normalizeStringList(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      // fallback split
    }
  }
  return str
    .split(/[,;|]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function readStoredUser(): Record<string, any> | null {
  try {
    const raw = localStorage.getItem('user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const EventsHub: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [tournaments, setTournaments] = useState<TournamentItem[]>([]);
  const [promoBanners, setPromoBanners] = useState<PromoBannerItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [copiedCode, setCopiedCode] = useState<string>('');

  // Quick Filters & Section Tabs
  const [selectedSport, setSelectedSport] = useState<string>(() => {
    const qSport = searchParams.get('sport') || '';
    if (!qSport) return 'all';
    const matched = SPORT_FILTERS.find(
      (f) => f.id !== 'all' && normalizeSportKey(f.id) === normalizeSportKey(qSport)
    );
    return matched ? matched.id : 'all';
  });
  const [selectedBranch, setSelectedBranch] = useState<string>(() => {
    const qBranch = searchParams.get('branchId') || searchParams.get('branch') || '';
    return BRANCH_FILTERS.some((b) => b.id === qBranch) ? qBranch : 'all';
  });
  const [activeTab, setActiveTab] = useState<'all' | 'open' | 'upcoming' | 'promos' | 'leaderboard'>(() => {
    const qTab = (searchParams.get('tab') || '').trim().toLowerCase();
    if (qTab === 'leaderboard' || qTab === 'open' || qTab === 'upcoming' || qTab === 'promos') {
      return qTab;
    }
    return 'all';
  });

  // Notify Lead Modal State (UPCOMING tournaments)
  const [notifyTarget, setNotifyTarget] = useState<TournamentItem | null>(null);
  const [notifyName, setNotifyName] = useState<string>('');
  const [notifyPhone, setNotifyPhone] = useState<string>('');
  const [notifyEmail, setNotifyEmail] = useState<string>('');
  const [notifyConsent, setNotifyConsent] = useState<boolean>(true);
  const [notifySubmitting, setNotifySubmitting] = useState<boolean>(false);
  const [notifyError, setNotifyError] = useState<string>('');
  const [notifySuccess, setNotifySuccess] = useState<string>('');

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Giải Đấu & Ưu Đãi | SPORTY';
    return () => {
      document.title = prevTitle;
    };
  }, []);

  const fetchHubData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [tRes, pRes] = await Promise.all([
        axios.get(`${API_BASE_URL}/api/tournaments`).catch(() => ({ data: { tournaments: [] } })),
        axios
          .get(`${API_BASE_URL}/api/promotions/active-banners`)
          .catch(() => ({ data: { banners: [] } })),
      ]);

      const rawTournaments: TournamentItem[] = Array.isArray(tRes.data?.tournaments)
        ? tRes.data.tournaments
        : Array.isArray(tRes.data?.data)
        ? tRes.data.data
        : Array.isArray(tRes.data)
        ? tRes.data
        : [];

      const rawBanners: PromoBannerItem[] = Array.isArray(pRes.data?.banners)
        ? pRes.data.banners
        : Array.isArray(pRes.data?.data)
        ? pRes.data.data
        : [];

      setTournaments(rawTournaments);
      setPromoBanners(rawBanners);
      setNowMs(Date.now());
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchHubData(false);
  }, [fetchHubData]);

  // Live Socket.io updates for tournaments & marketing banners (zero F5!)
  useEffect(() => {
    const unsubTournament = subscribeTournamentUpdates(() => {
      fetchHubData(true);
    });
    const unsubMarketing = subscribeMarketingUpdates(() => {
      fetchHubData(true);
    });
    return () => {
      if (typeof unsubTournament === 'function') unsubTournament();
      if (typeof unsubMarketing === 'function') unsubMarketing();
    };
  }, [fetchHubData]);

  // 1-second live countdown clock
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Close notify modal on Escape
  useEffect(() => {
    if (!notifyTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNotifyTarget(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [notifyTarget]);

  const matchesQuickFilters = useCallback(
    (sportValue?: string | string[] | null, branchIdValue?: number | string | null) => {
      if (selectedSport !== 'all') {
        const targetKey = normalizeSportKey(selectedSport);
        const list = Array.isArray(sportValue)
          ? sportValue.filter(Boolean)
          : sportValue
          ? [String(sportValue)]
          : [];
        if (list.length > 0) {
          const keys = list.map((s) => normalizeSportKey(s));
          if (!keys.includes('all') && !keys.includes(targetKey)) return false;
        }
      }

      if (selectedBranch !== 'all') {
        const bId =
          branchIdValue !== null && branchIdValue !== undefined && String(branchIdValue).trim() !== ''
            ? String(branchIdValue)
            : null;
        if (bId !== null && bId !== selectedBranch) return false;
      }

      return true;
    },
    [selectedSport, selectedBranch]
  );

  const openTournaments = useMemo(() => {
    return tournaments.filter((t) => {
      const st = String(t.status || '').toUpperCase();
      if (st !== 'REGISTRATION_OPEN' && st !== 'FULL') return false;
      return matchesQuickFilters(t.sport_type || t.sportType, t.branch_id ?? t.branchId);
    });
  }, [tournaments, matchesQuickFilters]);

  const upcomingTournaments = useMemo(() => {
    return tournaments.filter((t) => {
      const st = String(t.status || '').toUpperCase();
      if (st !== 'UPCOMING') return false;
      return matchesQuickFilters(t.sport_type || t.sportType, t.branch_id ?? t.branchId);
    });
  }, [tournaments, matchesQuickFilters]);

  const activePromotions = useMemo(() => {
    return promoBanners.filter((b) => {
      const cType = String(b.campaignType || b.campaign_type || 'PROMOTION').toUpperCase();
      const disc = Number(b.discountPercent ?? b.discount_percent ?? 0);
      const endMs = parseMs(b.endAt || b.end_at);
      if (endMs !== null && endMs <= nowMs) return false;
      if (cType !== 'PROMOTION' || disc <= 0) return false;
      const sports = normalizeStringList(b.sportTypes ?? b.sport_types);
      return matchesQuickFilters(sports, b.branchId ?? b.branch_id);
    });
  }, [promoBanners, nowMs, matchesQuickFilters]);

  const openNotifyModal = (t: TournamentItem) => {
    const storedUser = readStoredUser();
    let storedPhone = '';
    try {
      storedPhone =
        localStorage.getItem('sporty_campaign_phone') ||
        sessionStorage.getItem('sporty_campaign_phone') ||
        '';
    } catch {
      // ignore
    }
    setNotifyName(String(storedUser?.name || storedUser?.full_name || '').trim());
    setNotifyPhone(
      String(
        storedUser?.phone || storedUser?.phone_number || storedUser?.phoneNumber || storedPhone || ''
      ).trim()
    );
    setNotifyEmail(String(storedUser?.email || '').trim());
    setNotifyConsent(true);
    setNotifyError('');
    setNotifySuccess('');
    setNotifyTarget(t);
  };

  const handleSubmitNotifyLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!notifyTarget) return;

    const cleanPhone = notifyPhone.replace(/[\s.-]/g, '').trim();
    if (!VN_PHONE_REGEX.test(cleanPhone)) {
      setNotifyError('Vui lòng nhập số điện thoại Việt Nam hợp lệ (VD: 0912345678).');
      return;
    }

    setNotifySubmitting(true);
    setNotifyError('');
    try {
      const storedUser = readStoredUser();
      const attr = getActiveAttributionToken();
      const res = await axios.post(`${API_BASE_URL}/api/marketing/leads`, {
        source_type: 'TOURNAMENT_NOTIFY',
        tournament_slug: notifyTarget.slug,
        campaign_code: notifyTarget.linked_campaign_code || notifyTarget.linkedCampaignCode || undefined,
        user_id: storedUser?.id ? Number(storedUser.id) : undefined,
        full_name: notifyName.trim() || undefined,
        phone: cleanPhone,
        email: notifyEmail.trim() || undefined,
        interested_sport: notifyTarget.sport_type || notifyTarget.sportType || undefined,
        branch_id: notifyTarget.branch_id ?? notifyTarget.branchId ?? undefined,
        consent_marketing: notifyConsent,
        attribution_placement: attr?.placement || 'EVENTS_HUB',
        attribution_variant: attr?.variant || 'upcoming_notify',
      });

      try {
        localStorage.setItem('sporty_campaign_phone', cleanPhone);
        sessionStorage.setItem('sporty_campaign_phone', cleanPhone);
      } catch {
        // ignore
      }

      const wasUpserted = Boolean(res.data?.upserted);
      setNotifySuccess(
        wasUpserted
          ? 'Đã cập nhật thông tin nhắc lịch của bạn! SPORTY sẽ thông báo ngay khi giải mở cổng đăng ký.'
          : 'Đăng ký nhận thông báo thành công! SPORTY sẽ nhắc bạn ngay khi giải mở đăng ký.'
      );
    } catch (err: any) {
      setNotifyError(
        err?.response?.data?.detail ||
          err?.response?.data?.message ||
          'Không thể gửi yêu cầu nhận thông báo. Vui lòng thử lại!'
      );
    } finally {
      setNotifySubmitting(false);
    }
  };

  const handleOpenTournamentDetail = (t: TournamentItem) => {
    recordBannerClick({
      campaign_code: t.linked_campaign_code || t.linkedCampaignCode || t.slug,
      placement: 'EVENTS_HUB',
      variant: 'tournament_card',
      utm_source: 'events_hub',
      voucher: '',
    });
    navigate(`/events/${encodeURIComponent(t.slug)}`);
  };

  const handleCopyVoucher = (code: string) => {
    if (!code) return;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopiedCode(code);
    window.setTimeout(() => setCopiedCode(''), 2000);
  };

  const handleApplyPromoCard = (b: PromoBannerItem) => {
    const voucherCode = String(b.voucherCode || b.voucher_code || b.code || '').trim().toUpperCase();
    const campaignCode = String(b.campaignCode || b.campaign_code || '').trim();
    const branchId = b.branchId ?? b.branch_id ?? null;
    const sports = normalizeStringList(b.sportTypes ?? b.sport_types);
    const firstSport =
      sports.length > 0 && !/^(all|tất cả|tat ca)$/i.test(sports[0]) ? sports[0] : '';

    recordBannerClick({
      campaign_code: campaignCode,
      placement: 'EVENTS_HUB',
      variant: 'promo_card',
      utm_source: 'events_hub',
      voucher: voucherCode,
    });

    const params = new URLSearchParams();
    if (voucherCode) params.set('voucher', voucherCode);
    if (campaignCode) params.set('campaign', campaignCode);
    if (branchId !== null && branchId !== undefined) params.set('branchId', String(branchId));
    if (firstSport) params.set('sport', firstSport);
    params.set('utm_source', 'events_hub');
    navigate(`/fields?${params.toString()}`);
  };

  const renderTournamentCard = (t: TournamentItem) => {
    const status = String(t.status || 'UPCOMING').toUpperCase();
    const isFull = status === 'FULL';
    const isUpcoming = status === 'UPCOMING';
    const sportName = t.sport_type || t.sportType || 'Thể thao';
    const branchId = t.branch_id ?? t.branchId ?? null;
    const branchLabel =
      t.branch_name ||
      t.branchName ||
      (branchId && BRANCH_NAME_MAP[Number(branchId)]) ||
      'Hệ thống SPORTY';
    const formatLabel = FORMAT_LABEL_MAP[String(t.format || 'KNOCKOUT').toUpperCase()] || t.format || 'Giải đấu';

    const maxTeams = Math.max(1, Number(t.max_participants ?? t.maxParticipants ?? 16));
    const confirmedCount = Math.max(0, Number(t.confirmed_count ?? t.confirmedCount ?? 0));
    const holdingCount = Math.max(0, Number(t.holding_count ?? t.holdingCount ?? 0));
    const remainingSlots = Math.max(
      0,
      Number(t.remaining_slots ?? t.remainingSlots ?? maxTeams - confirmedCount - holdingCount)
    );
    const confirmedPct = Math.min(100, Math.round((confirmedCount / maxTeams) * 100));
    const holdingPct = Math.min(100 - confirmedPct, Math.round((holdingCount / maxTeams) * 100));

    const entryFee = Number(t.entry_fee ?? t.entryFee ?? 0);
    const earlyBirdFee =
      t.early_bird_fee !== null && t.early_bird_fee !== undefined
        ? Number(t.early_bird_fee)
        : t.earlyBirdFee !== null && t.earlyBirdFee !== undefined
        ? Number(t.earlyBirdFee)
        : null;
    const isEarlyBird = Boolean(
      (t.is_early_bird_active ?? t.isEarlyBirdActive) &&
        earlyBirdFee !== null &&
        earlyBirdFee < entryFee
    );
    const effectiveFee = Number(
      t.effective_entry_fee ?? t.effectiveEntryFee ?? (isEarlyBird && earlyBirdFee !== null ? earlyBirdFee : entryFee)
    );

    const openMs = parseMs(t.registration_open_at || t.registrationOpenAt);
    const deadlineMs = parseMs(t.registration_deadline || t.registrationDeadline);
    const countdownTarget = isUpcoming ? openMs : deadlineMs;
    const countdownMs = countdownTarget !== null ? Math.max(0, countdownTarget - nowMs) : null;
    const isUrgent =
      !isUpcoming &&
      !isFull &&
      ((remainingSlots > 0 && remainingSlots <= 3) ||
        (countdownMs !== null && countdownMs > 0 && countdownMs <= 24 * 3600 * 1000));

    const rawImg = resolveMediaUrl(
      t.banner_wide_url || t.bannerWideUrl || t.poster_vertical_url || t.posterVerticalUrl
    );
    const imgKey = `${t.id}_${rawImg || ''}`;
    const imgSrc = rawImg && !failedImages[imgKey] ? rawImg : resolveSportFallbackImage(sportName);

    return (
      <article
        key={t.id || t.slug}
        className={`rounded-3xl overflow-hidden bg-slate-950/80 backdrop-blur-xl border transition-all flex flex-col justify-between shadow-2xl group ${
          isUrgent
            ? 'border-rose-400/65 hover:border-rose-400'
            : isUpcoming
            ? 'border-amber-400/40 hover:border-amber-400/75'
            : 'border-white/15 hover:border-emerald-400/65'
        }`}
      >
        {/* Top Visual Banner */}
        <div>
          <div className="relative h-48 sm:h-52 overflow-hidden bg-slate-900">
            <img
              src={imgSrc}
              alt={t.title}
              onError={() => {
                if (rawImg) setFailedImages((prev) => ({ ...prev, [imgKey]: true }));
              }}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/35 to-black/40" />

            {/* Top Badges */}
            <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 flex-wrap">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-extrabold uppercase tracking-wide backdrop-blur-md border ${
                  isFull
                    ? 'bg-amber-500/25 border-amber-400/60 sporty-hub-txt-amber'
                    : isUrgent
                    ? 'bg-rose-500/30 border-rose-400/70 animate-pulse sporty-hub-txt-rose'
                    : isUpcoming
                    ? 'bg-amber-500/20 border-amber-400/55 sporty-hub-txt-amber'
                    : 'bg-emerald-500/25 border-emerald-400/60 sporty-hub-txt-emerald'
                }`}
              >
                {isFull ? (
                  <>
                    <Users className="w-3.5 h-3.5" /> Đã đủ đội • Nhận chờ
                  </>
                ) : isUrgent ? (
                  <>
                    <Flame className="w-3.5 h-3.5" /> Còn {remainingSlots} suất cuối
                  </>
                ) : isUpcoming ? (
                  <>
                    <Clock className="w-3.5 h-3.5" /> Sắp khởi tranh
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" /> Đang mở đăng ký
                  </>
                )}
              </span>

              {countdownMs !== null && countdownMs > 0 && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-950/80 border border-white/15 tabular-nums sporty-hub-txt-white">
                  <CalendarClock className="w-3 h-3 text-emerald-400" />
                  {isUpcoming ? 'Mở sau ' : 'Còn '}
                  {formatCountdown(countdownMs)}
                </span>
              )}
            </div>

            {/* Bottom Sport + Branch tags */}
            <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-lg bg-emerald-500/20 border border-emerald-400/40 text-[11px] font-extrabold sporty-hub-txt-emerald">
                  🏟️ {sportName}
                </span>
                <span className="px-2.5 py-0.5 rounded-lg bg-slate-900/80 border border-white/15 text-[11px] font-bold sporty-hub-txt-muted">
                  {formatLabel}
                </span>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-slate-950/80 border border-white/15 text-[11px] font-bold sporty-hub-txt-white">
                <MapPin className="w-3 h-3 text-emerald-400" /> {branchLabel}
              </span>
            </div>
          </div>

          {/* Body Content */}
          <div className="p-5 space-y-3.5">
            <div>
              <h3 className="text-lg sm:text-xl font-black leading-snug mb-1 sporty-hub-txt-white">
                {t.title}
              </h3>
              {t.subtitle && (
                <p className="text-xs sm:text-sm line-clamp-2 m-0 sporty-hub-txt-muted">
                  {t.subtitle}
                </p>
              )}
            </div>

            {/* Prize Pool + Entry Fee / Early Bird */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-2xl bg-amber-500/10 border border-amber-400/30 p-3">
                <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase sporty-hub-txt-amber">
                  <Award className="w-3.5 h-3.5" /> Giải thưởng
                </div>
                <div className="text-xs sm:text-sm font-black mt-1 leading-snug sporty-hub-txt-white">
                  {t.prize_pool_text || t.prizePoolText || 'Cúp & Huy chương SPORTY'}
                </div>
              </div>

              <div className="rounded-2xl bg-emerald-500/10 border border-emerald-400/30 p-3">
                <div className="flex items-center justify-between gap-1 text-[10.5px] font-bold uppercase sporty-hub-txt-emerald">
                  <span className="inline-flex items-center gap-1 sporty-hub-txt-emerald">
                    <Coins className="w-3.5 h-3.5" /> Lệ phí
                  </span>
                  {isEarlyBird && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-400 text-[9.5px] font-black sporty-hub-txt-dark">
                      EARLY BIRD
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-baseline gap-1.5 flex-wrap">
                  {effectiveFee <= 0 ? (
                    <span className="text-sm font-black sporty-hub-txt-emerald">Miễn phí</span>
                  ) : (
                    <>
                      <span className="text-sm font-black sporty-hub-txt-white">
                        {formatVND(effectiveFee)}
                      </span>
                      {isEarlyBird && (
                        <span className="text-[11px] line-through sporty-hub-txt-muted">
                          {formatVND(entryFee)}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Live Progress Bar */}
            <div className="rounded-2xl bg-slate-900/80 border border-white/10 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-bold sporty-hub-txt-white">
                  <Users className="w-3.5 h-3.5 text-emerald-400" />
                  Đã chốt {confirmedCount}/{maxTeams} đội
                </span>
                {holdingCount > 0 ? (
                  <span className="text-[11px] font-bold sporty-hub-txt-amber">
                    +{holdingCount} đang giữ chỗ 10p
                  </span>
                ) : (
                  <span className="text-[11px] font-bold sporty-hub-txt-emerald">
                    {remainingSlots > 0 ? `Còn ${remainingSlots} suất` : 'Hết suất chính thức'}
                  </span>
                )}
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-800 overflow-hidden flex">
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-500"
                  style={{ width: `${confirmedPct}%` }}
                />
                {holdingPct > 0 && (
                  <div
                    className="h-full bg-amber-400/80 transition-all duration-500"
                    style={{ width: `${holdingPct}%` }}
                  />
                )}
              </div>
              {(t.event_start_at || t.eventStartAt) && (
                <div className="text-[11px] sporty-hub-txt-muted">
                  📅 Khởi tranh: <strong className="sporty-hub-txt-white">{formatDateTimeShort(t.event_start_at || t.eventStartAt)}</strong>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Card Footer CTA */}
        <div className="px-5 pb-5 pt-1">
          {isUpcoming ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => openNotifyModal(t)}
                className="flex-1 py-3 px-4 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-400 hover:from-amber-300 hover:to-orange-300 font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20 transition-all cursor-pointer border-0"
              >
                <Bell className="w-4 h-4 text-slate-950" />
                <span className="sporty-hub-txt-dark">Nhắc tôi khi mở đăng ký</span>
              </button>
              <button
                type="button"
                onClick={() => handleOpenTournamentDetail(t)}
                className="py-3 px-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 border border-white/15 font-bold text-xs flex items-center justify-center cursor-pointer sporty-hub-txt-white"
                title="Xem chi tiết thể lệ"
              >
                Chi tiết
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => handleOpenTournamentDetail(t)}
              className="w-full py-3 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 transition-all cursor-pointer border-0"
            >
              <Zap className="w-4 h-4 text-slate-950 fill-current" />
              <span className="sporty-hub-txt-dark">
                {isFull ? 'Xem thể lệ & Đăng ký chờ' : 'Xem thể lệ & Đăng ký đội'}
              </span>
              <ArrowRight className="w-4 h-4 text-slate-950" />
            </button>
          )}
        </div>
      </article>
    );
  };

  const renderPromoCard = (b: PromoBannerItem) => {
    const voucherCode = String(b.voucherCode || b.voucher_code || b.code || '').trim().toUpperCase();
    const headline = String(
      b.bannerHeadline || b.banner_headline || b.campaignTitle || b.campaign_title || voucherCode
    ).trim();
    const discountPct = Math.round(Number(b.discountPercent ?? b.discount_percent ?? 0));
    const perks = normalizeStringList(b.bonusPerks ?? b.bonus_perks ?? b.bonus_perks_json);
    const endMs = parseMs(b.endAt || b.end_at);
    const remMs = endMs !== null ? Math.max(0, endMs - nowMs) : null;
    const rawImg = resolveMediaUrl(
      b.bannerWideUrl || b.banner_wide_url || b.posterImageUrl || b.poster_image_url
    );
    const imgKey = `promo_${b.id || voucherCode}_${rawImg || ''}`;
    const hasImg = Boolean(rawImg && !failedImages[imgKey]);

    return (
      <article
        key={b.id || b.campaignCode || voucherCode}
        className="rounded-3xl overflow-hidden bg-slate-950/80 backdrop-blur-xl border border-emerald-400/35 hover:border-emerald-400/75 transition-all flex flex-col justify-between shadow-xl"
      >
        <div>
          <div className="relative h-40 overflow-hidden bg-slate-900 flex items-center justify-center">
            {hasImg && rawImg ? (
              <img
                src={rawImg}
                alt={headline}
                onError={() => setFailedImages((prev) => ({ ...prev, [imgKey]: true }))}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="flex flex-col items-center justify-center p-4">
                <Sparkles className="w-10 h-10 text-emerald-400 mb-1" />
                <span className="text-2xl font-black sporty-hub-txt-emerald">-{discountPct}%</span>
              </div>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-transparent to-black/35" />
            <span className="absolute top-3 left-3 px-3 py-1 rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 text-xs font-black sporty-hub-txt-dark">
              -{discountPct}% ĐẶT SÂN
            </span>
            {remMs !== null && remMs > 0 && (
              <span className="absolute top-3 right-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-950/80 border border-white/15 text-[11px] font-bold tabular-nums sporty-hub-txt-white">
                <CalendarClock className="w-3 h-3 text-emerald-400" /> {formatCountdown(remMs)}
              </span>
            )}
          </div>

          <div className="p-5 space-y-2.5">
            <h3 className="text-base sm:text-lg font-black leading-snug sporty-hub-txt-white">
              {headline}
            </h3>
            {b.bannerSubtext && (
              <p className="text-xs line-clamp-2 m-0 sporty-hub-txt-muted">{b.bannerSubtext}</p>
            )}
            <div className="flex flex-wrap gap-1.5">
              {(b.applicableTimeWindow || b.applicable_time_window) && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/40 text-[11px] font-bold sporty-hub-txt-amber">
                  <Clock className="w-3 h-3" /> {b.applicableTimeWindow || b.applicable_time_window}
                </span>
              )}
              {(b.remainingCount ?? b.remaining_count) !== null &&
                (b.remainingCount ?? b.remaining_count) !== undefined && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-sky-500/15 border border-sky-400/40 text-[11px] font-bold sporty-hub-txt-sky">
                    <Ticket className="w-3 h-3" /> Còn {b.remainingCount ?? b.remaining_count} suất
                  </span>
                )}
            </div>
            {perks.length > 0 && (
              <div className="flex items-center gap-1.5 text-xs font-bold sporty-hub-txt-amber">
                <Gift className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate sporty-hub-txt-amber">Tặng kèm: {perks.join(' • ')}</span>
              </div>
            )}
          </div>
        </div>

        <div className="px-5 pb-5 pt-1 flex items-center gap-2">
          {voucherCode && (
            <button
              type="button"
              onClick={() => handleCopyVoucher(voucherCode)}
              className="py-2.5 px-3 rounded-xl bg-slate-900 border border-dashed border-emerald-400/60 text-xs font-black flex items-center gap-1.5 cursor-pointer shrink-0 sporty-hub-txt-emerald"
              title="Sao chép mã ưu đãi"
            >
              <Tag className="w-3.5 h-3.5" />
              <span className="sporty-hub-txt-emerald">{voucherCode}</span>
              {copiedCode === voucherCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => handleApplyPromoCard(b)}
            className="flex-1 py-2.5 px-3 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer border-0"
          >
            <Zap className="w-3.5 h-3.5 text-slate-950 fill-current" />
            <span className="sporty-hub-txt-dark">Đặt sân ngay</span>
          </button>
        </div>
      </article>
    );
  };

  return (
    <div className="min-h-screen bg-transparent pt-28 pb-16 px-4 sm:px-6 lg:px-8 relative sporty-events-hub-root">
      <div className="max-w-7xl mx-auto space-y-7">
        {/* Hero Header */}
        <div className="relative rounded-3xl overflow-hidden border border-white/15 bg-slate-950/70 backdrop-blur-xl p-6 sm:p-8 shadow-2xl">
          <div className="absolute -right-16 -top-16 w-80 h-80 bg-amber-500/15 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -left-16 -bottom-16 w-80 h-80 bg-emerald-500/15 rounded-full blur-3xl pointer-events-none" />

          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2.5 max-w-3xl">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-xs font-extrabold uppercase tracking-wider sporty-hub-txt-amber">
                <Trophy className="w-3.5 h-3.5" /> Trung Tâm Giải Đấu, Sự Kiện & Ưu Đãi SPORTY
              </div>
              <h1 className="text-[28px] sm:text-[36px] font-extrabold sporty-vi-heading sporty-hub-txt-white m-0">
                Đấu Trường <span className="sporty-hub-txt-amber">Giải Đấu Cộng Đồng</span> &{' '}
                <span className="sporty-hub-txt-emerald">Ưu Đãi Đặt Sân</span>
              </h1>
              <p className="text-sm sm:text-base leading-relaxed m-0 sporty-hub-txt-muted">
                Cập nhật trực tiếp số suất đăng ký theo thời gian thực, thanh toán VietQR tự động giữ chỗ 10 phút và săn ưu đãi đặt sân giá tốt nhất toàn hệ thống SPORTY.
              </p>
            </div>

            <div className="flex flex-wrap gap-2.5 shrink-0">
              <div className="px-4 py-3 rounded-2xl bg-slate-900/90 border border-emerald-400/30 text-center min-w-[110px]">
                <div className="text-2xl font-black sporty-hub-txt-emerald">{openTournaments.length}</div>
                <div className="text-[11px] font-bold sporty-hub-txt-muted">Đang mở ĐK</div>
              </div>
              <div className="px-4 py-3 rounded-2xl bg-slate-900/90 border border-amber-400/30 text-center min-w-[110px]">
                <div className="text-2xl font-black sporty-hub-txt-amber">{upcomingTournaments.length}</div>
                <div className="text-[11px] font-bold sporty-hub-txt-muted">Sắp khởi tranh</div>
              </div>
              <div className="px-4 py-3 rounded-2xl bg-slate-900/90 border border-sky-400/30 text-center min-w-[110px]">
                <div className="text-2xl font-black sporty-hub-txt-sky">{activePromotions.length}</div>
                <div className="text-[11px] font-bold sporty-hub-txt-muted">Ưu đãi sân</div>
              </div>
            </div>
          </div>
        </div>

        {/* Quick Filter Bar (Sport + Branch + 3 Section Tabs) */}
        <div className="rounded-3xl bg-slate-950/70 backdrop-blur-xl border border-white/10 p-4 sm:p-5 space-y-4 shadow-xl">
          {/* Row 1: Section Tabs */}
          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'all', label: `Tất cả (${openTournaments.length + upcomingTournaments.length + activePromotions.length})` },
              { id: 'open', label: `🔥 Đang mở đăng ký (${openTournaments.length})` },
              { id: 'upcoming', label: `⏳ Sắp khởi tranh (${upcomingTournaments.length})` },
              { id: 'promos', label: `🎟️ Ưu đãi đặt sân (${activePromotions.length})` },
              { id: 'leaderboard', label: '🏅 Bảng Phong Thần & Thử Thách Tháng' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as any)}
                className={`px-4 py-2 rounded-2xl font-extrabold text-xs sm:text-sm transition-all cursor-pointer border ${
                  activeTab === tab.id
                    ? 'bg-emerald-500 border-emerald-400 shadow-lg shadow-emerald-500/20 sporty-hub-txt-dark'
                    : 'bg-slate-900/80 border-white/10 hover:border-emerald-400/40 sporty-hub-txt-muted'
                }`}
              >
                <span className={activeTab === tab.id ? 'sporty-hub-txt-dark' : 'sporty-hub-txt-muted'}>
                  {tab.label}
                </span>
              </button>
            ))}
          </div>

          {/* Row 2: Sport & Branch Quick Filters */}
          {activeTab !== 'leaderboard' && (
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-3 border-t border-white/10">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0">
              <span className="inline-flex items-center gap-1 text-xs font-bold mr-1 shrink-0 sporty-hub-txt-muted">
                <Filter className="w-3.5 h-3.5 text-emerald-400" /> Bộ môn:
              </span>
              {SPORT_FILTERS.map((sf) => (
                <button
                  key={sf.id}
                  type="button"
                  onClick={() => setSelectedSport(sf.id)}
                  className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center gap-1.5 shrink-0 cursor-pointer border transition-all ${
                    selectedSport === sf.id
                      ? 'bg-emerald-500/25 border-emerald-400 sporty-hub-txt-emerald'
                      : 'bg-slate-900/70 border-white/10 hover:border-white/25 sporty-hub-txt-muted'
                  }`}
                >
                  <span>{sf.icon}</span>
                  <span className={selectedSport === sf.id ? 'sporty-hub-txt-emerald' : 'sporty-hub-txt-muted'}>
                    {sf.label}
                  </span>
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 text-xs font-bold mr-1 sporty-hub-txt-muted">
                <MapPin className="w-3.5 h-3.5 text-amber-400" /> Chi nhánh:
              </span>
              {BRANCH_FILTERS.map((bf) => (
                <button
                  key={bf.id}
                  type="button"
                  onClick={() => setSelectedBranch(bf.id)}
                  className={`px-3 py-1.5 rounded-xl font-bold text-xs cursor-pointer border transition-all ${
                    selectedBranch === bf.id
                      ? 'bg-amber-500/20 border-amber-400 sporty-hub-txt-amber'
                      : 'bg-slate-900/70 border-white/10 hover:border-white/25 sporty-hub-txt-muted'
                  }`}
                >
                  <span className={selectedBranch === bf.id ? 'sporty-hub-txt-amber' : 'sporty-hub-txt-muted'}>
                    {bf.label}
                  </span>
                </button>
              ))}
            </div>
          </div>
          )}
        </div>

        {activeTab === 'leaderboard' ? (
          <LeaderboardPage embedded />
        ) : loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-96 rounded-3xl bg-slate-900/60 border border-white/10 animate-pulse"
              />
            ))}
          </div>
        ) : (
          <div className="space-y-10">
            {/* Section 1: Đang mở đăng ký (REGISTRATION_OPEN & FULL) */}
            {(activeTab === 'all' || activeTab === 'open') && (
              <section className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xl sm:text-2xl font-black flex items-center gap-2 m-0 sporty-hub-txt-white">
                    <span>🔥</span> Đang mở đăng ký
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-emerald-500/20 border border-emerald-400/40 sporty-hub-txt-emerald">
                      {openTournaments.length}
                    </span>
                  </h2>
                </div>

                {openTournaments.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {openTournaments.map((t) => renderTournamentCard(t))}
                  </div>
                ) : (
                  <div className="rounded-3xl bg-slate-950/60 border border-white/10 p-8 text-center">
                    <Trophy className="w-10 h-10 text-slate-500 mx-auto mb-2" />
                    <p className="text-sm m-0 sporty-hub-txt-muted">
                      Hiện chưa có giải đấu nào đang mở đăng ký khớp bộ lọc này. Hãy xem mục Sắp khởi tranh hoặc đổi bộ lọc!
                    </p>
                  </div>
                )}
              </section>
            )}

            {/* Section 2: Sắp khởi tranh (UPCOMING) */}
            {(activeTab === 'all' || activeTab === 'upcoming') && (
              <section className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xl sm:text-2xl font-black flex items-center gap-2 m-0 sporty-hub-txt-white">
                    <span>⏳</span> Sắp khởi tranh
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-amber-500/20 border border-amber-400/40 sporty-hub-txt-amber">
                      {upcomingTournaments.length}
                    </span>
                  </h2>
                </div>

                {upcomingTournaments.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {upcomingTournaments.map((t) => renderTournamentCard(t))}
                  </div>
                ) : (
                  <div className="rounded-3xl bg-slate-950/60 border border-white/10 p-8 text-center">
                    <Clock className="w-10 h-10 text-slate-500 mx-auto mb-2" />
                    <p className="text-sm m-0 sporty-hub-txt-muted">
                      Chưa có giải đấu sắp khởi tranh nào khớp bộ lọc hiện tại.
                    </p>
                  </div>
                )}
              </section>
            )}

            {/* Section 3: Ưu đãi đặt sân (Active PROMOTION Banners) */}
            {(activeTab === 'all' || activeTab === 'promos') && (
              <section className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xl sm:text-2xl font-black flex items-center gap-2 m-0 sporty-hub-txt-white">
                    <span>🎟️</span> Ưu đãi đặt sân
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-sky-500/20 border border-sky-400/40 sporty-hub-txt-sky">
                      {activePromotions.length}
                    </span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => navigate('/fields')}
                    className="text-xs font-bold bg-transparent border-0 cursor-pointer sporty-hub-txt-emerald hover:underline"
                  >
                    Xem tất cả sân →
                  </button>
                </div>

                {activePromotions.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {activePromotions.map((b) => renderPromoCard(b))}
                  </div>
                ) : (
                  <div className="rounded-3xl bg-slate-950/60 border border-white/10 p-8 text-center">
                    <Sparkles className="w-10 h-10 text-slate-500 mx-auto mb-2" />
                    <p className="text-sm m-0 sporty-hub-txt-muted">
                      Hiện chưa có chương trình ưu đãi đặt sân nào khớp bộ lọc hiện tại.
                    </p>
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>

      {/* Modal Nhắc tôi khi mở đăng ký (POST /api/marketing/leads) */}
      {notifyTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Nhận thông báo giải ${notifyTarget.title}`}
          onClick={() => setNotifyTarget(null)}
          className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 sporty-events-hub-root"
          style={{ zIndex: 1300 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-slate-950 border border-amber-400/50 p-6 shadow-2xl relative"
          >
            <button
              type="button"
              onClick={() => setNotifyTarget(null)}
              aria-label="Đóng"
              className="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center cursor-pointer border-0"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="w-11 h-11 rounded-2xl bg-amber-500/20 border border-amber-400/50 flex items-center justify-center shrink-0">
                <Bell className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <div className="text-[11px] font-extrabold uppercase tracking-wider sporty-hub-txt-amber">
                  Nhắc lịch mở cổng đăng ký
                </div>
                <h3 className="text-base font-black m-0 sporty-hub-txt-white leading-snug">
                  {notifyTarget.title}
                </h3>
              </div>
            </div>

            {notifySuccess ? (
              <div className="space-y-4 py-2 text-center">
                <div className="w-14 h-14 rounded-full bg-emerald-500/20 border border-emerald-400/50 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-8 h-8 text-emerald-400" />
                </div>
                <p className="text-sm font-semibold m-0 sporty-hub-txt-emerald">{notifySuccess}</p>
                <button
                  type="button"
                  onClick={() => setNotifyTarget(null)}
                  className="w-full py-2.5 rounded-xl bg-emerald-500 font-black text-sm cursor-pointer border-0 sporty-hub-txt-dark"
                >
                  Đóng
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitNotifyLead} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-bold mb-1 sporty-hub-txt-muted">
                    Họ và tên (hoặc tên đội dự kiến)
                  </label>
                  <input
                    type="text"
                    value={notifyName}
                    onChange={(e) => setNotifyName(e.target.value)}
                    placeholder="VD: Nguyễn Văn A / FC Sài Gòn"
                    className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold mb-1 sporty-hub-txt-muted">
                    Số điện thoại nhận thông báo *
                  </label>
                  <input
                    type="tel"
                    required
                    value={notifyPhone}
                    onChange={(e) => {
                      setNotifyPhone(e.target.value);
                      if (notifyError) setNotifyError('');
                    }}
                    placeholder="VD: 0912345678"
                    className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold mb-1 sporty-hub-txt-muted">
                    Email (Tùy chọn)
                  </label>
                  <input
                    type="email"
                    value={notifyEmail}
                    onChange={(e) => setNotifyEmail(e.target.value)}
                    placeholder="email@example.com"
                    className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <label className="flex items-start gap-2 cursor-pointer text-xs pt-1">
                  <input
                    type="checkbox"
                    checked={notifyConsent}
                    onChange={(e) => setNotifyConsent(e.target.checked)}
                    className="mt-0.5 w-3.5 h-3.5 accent-amber-400 cursor-pointer"
                  />
                  <span className="sporty-hub-txt-muted">
                    Đồng ý nhận thông báo mở đăng ký giải đấu và ưu đãi từ SPORTY (có thể hủy bất cứ lúc nào).
                  </span>
                </label>

                {notifyError && (
                  <div className="flex items-center gap-1.5 text-xs font-semibold sporty-hub-txt-rose">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span className="sporty-hub-txt-rose">{notifyError}</span>
                  </div>
                )}

                <div className="flex gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setNotifyTarget(null)}
                    className="flex-1 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 font-bold text-xs cursor-pointer border-0 sporty-hub-txt-white"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={notifySubmitting}
                    className="flex-1 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-400 hover:from-amber-300 hover:to-orange-300 font-black text-xs cursor-pointer border-0 sporty-hub-txt-dark"
                  >
                    {notifySubmitting ? 'Đang gửi...' : '🔔 Đăng ký nhắc lịch'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      <style>{`
        .light-mode .sporty-events-hub-root .sporty-hub-txt-white,
        .sporty-events-hub-root .sporty-hub-txt-white { color: #ffffff !important; }
        .light-mode .sporty-events-hub-root .sporty-hub-txt-emerald,
        .sporty-events-hub-root .sporty-hub-txt-emerald { color: #6ee7b7 !important; }
        .light-mode .sporty-events-hub-root .sporty-hub-txt-amber,
        .sporty-events-hub-root .sporty-hub-txt-amber { color: #fcd34d !important; }
        .light-mode .sporty-events-hub-root .sporty-hub-txt-sky,
        .sporty-events-hub-root .sporty-hub-txt-sky { color: #7dd3fc !important; }
        .light-mode .sporty-events-hub-root .sporty-hub-txt-rose,
        .sporty-events-hub-root .sporty-hub-txt-rose { color: #fda4af !important; }
        .light-mode .sporty-events-hub-root .sporty-hub-txt-muted,
        .sporty-events-hub-root .sporty-hub-txt-muted { color: #cbd5e1 !important; }
        .light-mode .sporty-events-hub-root .sporty-hub-txt-dark,
        .sporty-events-hub-root .sporty-hub-txt-dark { color: #052e16 !important; }
      `}</style>
    </div>
  );
};

export default EventsHub;
