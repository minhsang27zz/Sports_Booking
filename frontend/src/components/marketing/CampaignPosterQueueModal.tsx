import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  X,
  Clock,
  Gift,
  TicketPercent,
  Check,
  Copy,
  CalendarClock,
  Trophy,
  Megaphone,
  Sparkles,
  Flame,
  Award,
  Coins,
  Users,
  Calendar,
  ExternalLink,
  MapPin,
  ArrowRight,
  ZoomIn,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';
import { subscribeMarketingUpdates } from '../../utils/pricingSocket';
import { recordBannerClick, getActiveAttributionToken } from '../../utils/attributionTracker';
import { resolveBannerVariant, type AbVariantsMap } from '../../utils/abVariantResolver';
import { trackBannerClick, trackVoucherCopy } from '../../utils/analyticsClient';
import { useBannerImpression } from '../../hooks/useBannerImpression';

export interface AuthUserSnapshot {
  id?: number | string | null;
  user_id?: number | string | null;
  name?: string | null;
  username?: string | null;
  email?: string | null;
  phone?: string | null;
  phone_number?: string | null;
  phoneNumber?: string | null;
  role_id?: number | string | null;
  roleId?: number | string | null;
}

export interface CampaignPosterQueueModalProps {
  user?: AuthUserSnapshot | null;
}

export interface EventMetadataShape {
  prize_pool?: string | null;
  prizePool?: string | null;
  entry_fee?: string | null;
  entryFee?: string | null;
  max_teams?: number | string | null;
  maxTeams?: number | string | null;
  registration_deadline?: string | null;
  registrationDeadline?: string | null;
  sponsors?: string | null;
  event_slug?: string | null;
  eventSlug?: string | null;
  slug?: string | null;
}

export interface CampaignBannerItem {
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
  displayMode?: string | null;
  display_mode?: string | null;
  displayStatus?: string | null;
  display_status?: string | null;
  posterImageUrl?: string | null;
  poster_image_url?: string | null;
  poster_image_path?: string | null;
  bannerWideUrl?: string | null;
  banner_wide_url?: string | null;
  bannerImageUrl?: string | null;
  ctaLabel?: string | null;
  cta_label?: string | null;
  ctaUrl?: string | null;
  cta_url?: string | null;
  priority?: number | null;
  eventMetadata?: EventMetadataShape | string | null;
  event_metadata?: EventMetadataShape | string | null;
  eventMetadataJson?: string | null;
  event_metadata_json?: string | null;
  branchId?: number | string | null;
  branch_id?: number | string | null;
  branchName?: string | null;
  branch_name?: string | null;
  sportTypes?: string[] | string | null;
  sport_types?: string[] | string | null;
  applicableTimeWindow?: string | null;
  applicable_time_window?: string | null;
  discountPercent?: number | string | null;
  discount_percent?: number | string | null;
  bonusPerks?: string[] | string | null;
  bonus_perks?: string[] | string | null;
  bonus_perks_json?: string | null;
  remainingCount?: number | null;
  remaining_count?: number | null;
  usageLimit?: number | null;
  usage_limit?: number | null;
  teaserStartAt?: string | null;
  teaser_start_at?: string | null;
  startAt?: string | null;
  start_at?: string | null;
  endAt?: string | null;
  end_at?: string | null;
  createdAt?: string | null;
  created_at?: string | null;
  syncedAt?: string | null;
  synced_at?: string | null;
  lifecycleStatus?: string | null;
  lifecycle_status?: string | null;
  abTestEnabled?: boolean | number | null;
  ab_test_enabled?: boolean | number | null;
  abVariants?: AbVariantsMap | string | null;
  ab_variants?: AbVariantsMap | string | null;
  abWinnerVariant?: string | null;
  ab_winner_variant?: string | null;
}

interface MarketingSocketPayload {
  eventName?: string;
  action?: string;
  lifecycleStatus?: string | null;
  lifecycle_status?: string | null;
  promotionId?: number | string | null;
  promotion_id?: number | string | null;
  campaignCode?: string | null;
  campaign_code?: string | null;
  voucherCode?: string | null;
  voucher_code?: string | null;
}

interface AudienceSnapshot {
  isAdminOrStaff: boolean;
  isEligibleCustomer: boolean;
  userId: string;
  authUser: AuthUserSnapshot | null;
}

const CAMPAIGN_PHONE_STORAGE_KEY = 'sporty_campaign_phone';
const LEGACY_POPUP_DISMISS_STORAGE_PREFIX = 'sporty_popup_dismissed_';
const POPUP_DAILY_SEEN_PREFIX = 'sporty_popup_seen_v2__';
const VN_UTC_OFFSET_MS = 7 * 60 * 60 * 1000; // Asia/Ho_Chi_Minh (UTC+7)
const VN_PHONE_REGEX = /^(0|\+84)[35789]\d{8}$/;

const BRANCH_NAME_MAP: Record<number, string> = {
  1: 'SPORTY Quận 1',
  2: 'SPORTY Quận 7',
  3: 'SPORTY Thủ Đức',
};

/**
 * Returns deterministic YYYY-MM-DD calendar date in Vietnam timezone (UTC+7 / Asia/Ho_Chi_Minh).
 * Rolls over at exact 00:00:00.000 VN midnight regardless of client OS timezone.
 */
export function getVietnamDateKey(nowMs = Date.now()): string {
  const vnShifted = new Date(nowMs + VN_UTC_OFFSET_MS);
  const y = vnShifted.getUTCFullYear();
  const m = String(vnShifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(vnShifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDailySeenStorageKey(userId: string, vnDateKey: string): string {
  const safeUid = String(userId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${POPUP_DAILY_SEEN_PREFIX}u${safeUid}__${vnDateKey}`;
}

function purgeStalePopupDailyKeys(currentVnDateKey: string): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith(LEGACY_POPUP_DISMISS_STORAGE_PREFIX)) {
        keysToRemove.push(k);
      } else if (k.startsWith(POPUP_DAILY_SEEN_PREFIX) && !k.endsWith(`__${currentVnDateKey}`)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore storage iteration error
  }

  try {
    const sessionKeysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(LEGACY_POPUP_DISMISS_STORAGE_PREFIX)) {
        sessionKeysToRemove.push(k);
      }
    }
    for (const k of sessionKeysToRemove) {
      sessionStorage.removeItem(k);
    }
  } catch {
    // ignore sessionStorage error
  }
}

function readSeenCampaignKeysForUserToday(userId: string, vnDateKey: string): Set<string> {
  if (!userId || !vnDateKey) return new Set();
  const storageKey = getDailySeenStorageKey(userId, vnDateKey);
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.map((item) => String(item || '').trim()).filter(Boolean));
    }
  } catch {
    // ignore parse error
  }
  return new Set();
}

function isPopupSeenForUserToday(userId: string, campaignKey: string, vnDateKey: string): boolean {
  if (!userId || !campaignKey || !vnDateKey) return false;
  return readSeenCampaignKeysForUserToday(userId, vnDateKey).has(campaignKey);
}

function markPopupSeenForUserToday(userId: string, campaignKey: string, vnDateKey: string): void {
  if (!userId || !campaignKey || !vnDateKey) return;
  const storageKey = getDailySeenStorageKey(userId, vnDateKey);
  try {
    const existing = readSeenCampaignKeysForUserToday(userId, vnDateKey);
    existing.add(campaignKey);
    localStorage.setItem(storageKey, JSON.stringify(Array.from(existing)));
  } catch {
    // ignore storage quota error
  }
}

function readStoredAuthUser(): AuthUserSnapshot | null {
  try {
    const raw = localStorage.getItem('user');
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as AuthUserSnapshot;
    }
    return null;
  } catch {
    return null;
  }
}

function extractValidUserPhone(authUser?: AuthUserSnapshot | null): string {
  if (!authUser) return '';
  const raw = String(authUser.phone || authUser.phone_number || authUser.phoneNumber || '')
    .replace(/[\s.-]/g, '')
    .trim();
  return VN_PHONE_REGEX.test(raw) ? raw : '';
}

function extractAuthUserId(authUser?: AuthUserSnapshot | null): string {
  if (!authUser || typeof authUser !== 'object') return '';
  const raw = authUser.id ?? authUser.user_id ?? authUser.email ?? authUser.username ?? '';
  return String(raw).trim();
}

function resolveAudienceSnapshot(propUser?: AuthUserSnapshot | null): AudienceSnapshot {
  const storedUser = readStoredAuthUser();
  const authUser =
    propUser && typeof propUser === 'object'
      ? storedUser
        ? { ...storedUser, ...propUser }
        : propUser
      : storedUser;

  const userId = extractAuthUserId(authUser);
  const roleId = Number(authUser?.role_id ?? authUser?.roleId ?? 0);
  const isAdminOrStaff = Boolean(authUser && (roleId === 1 || roleId === 2));
  const isEligibleCustomer = Boolean(userId) && !isAdminOrStaff;

  return {
    isAdminOrStaff,
    isEligibleCustomer,
    userId,
    authUser: authUser || null,
  };
}

function readStoredCampaignPhone(): string {
  try {
    const fromSession = (sessionStorage.getItem(CAMPAIGN_PHONE_STORAGE_KEY) || '').trim();
    if (fromSession) return fromSession;
  } catch {
    // ignore
  }
  try {
    const fromLocal = (localStorage.getItem(CAMPAIGN_PHONE_STORAGE_KEY) || '').trim();
    if (fromLocal) return fromLocal;
  } catch {
    // ignore
  }
  return '';
}

function parseTimestampMs(raw?: string | Date | null): number | null {
  if (!raw) return null;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw.getTime();
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed).getTime();
  return Number.isNaN(parsed) ? null : parsed;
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

function resolveRemotePosterUrl(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = String(url).trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const clean = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${API_BASE_URL}${clean}`;
}

function getCampaignKey(campaign: CampaignBannerItem): string {
  return String(
    campaign.campaignCode ||
      campaign.campaign_code ||
      campaign.voucherCode ||
      campaign.voucher_code ||
      campaign.code ||
      campaign.id ||
      campaign.promotionId ||
      ''
  ).trim();
}

function isCampaignVisibleNow(campaign: CampaignBannerItem | null | undefined, nowMs: number): boolean {
  if (!campaign) return false;
  const lifecycle = String(campaign.lifecycleStatus || campaign.lifecycle_status || '')
    .trim()
    .toUpperCase();
  if (['EXPIRED', 'REVOKED', 'DRAFT', 'ARCHIVED'].includes(lifecycle)) return false;

  const endMs = parseTimestampMs(campaign.endAt || campaign.end_at);
  if (endMs !== null && endMs <= nowMs) return false;

  const startMs = parseTimestampMs(campaign.startAt || campaign.start_at);
  const teaserMs = parseTimestampMs(campaign.teaserStartAt || campaign.teaser_start_at);
  const displayStatus = String(campaign.displayStatus || campaign.display_status || '')
    .trim()
    .toUpperCase();
  const displayMode = String(campaign.displayMode || campaign.display_mode || '')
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

  const usageLimit = Number(campaign.usageLimit ?? campaign.usage_limit ?? 0);
  const rem = campaign.remainingCount ?? campaign.remaining_count ?? null;
  if (usageLimit > 0 && rem !== null && Number(rem) <= 0) {
    return false;
  }

  return true;
}

function resolveDisplayStatus(
  campaign: CampaignBannerItem,
  nowMs: number
): 'UPCOMING_TEASER' | 'URGENT' | 'ACTIVE' {
  const startMs = parseTimestampMs(campaign.startAt || campaign.start_at);
  const endMs = parseTimestampMs(campaign.endAt || campaign.end_at);
  const serverStatus = String(campaign.displayStatus || campaign.display_status || '')
    .trim()
    .toUpperCase();
  const rem = campaign.remainingCount ?? campaign.remaining_count ?? null;

  if (startMs !== null && nowMs < startMs) return 'UPCOMING_TEASER';
  if (
    serverStatus === 'URGENT' ||
    (endMs !== null && endMs - nowMs <= 24 * 3600 * 1000) ||
    (rem !== null && Number(rem) > 0 && Number(rem) <= 3)
  ) {
    return 'URGENT';
  }
  return 'ACTIVE';
}

function getSafeOrderTimestamp(campaign: CampaignBannerItem): number {
  const ms = new Date(
    campaign.syncedAt || campaign.synced_at || campaign.createdAt || campaign.created_at || 0
  ).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function sortCampaignsByPriorityAndRecency(list: CampaignBannerItem[]): CampaignBannerItem[] {
  return [...list].sort((a, b) => {
    const priDiff = Number(b.priority ?? 50) - Number(a.priority ?? 50);
    if (priDiff !== 0) return priDiff;
    const timeDiff = getSafeOrderTimestamp(b) - getSafeOrderTimestamp(a);
    if (timeDiff !== 0) return timeDiff;
    return Number(b.id ?? b.promotionId ?? 0) - Number(a.id ?? a.promotionId ?? 0);
  });
}

function normalizeStringArray(raw: string[] | string | null | undefined): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(str);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      // fallback split
    }
  }
  return str
    .split(/[,;|]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseEventMetadata(campaign: CampaignBannerItem): {
  prizePool: string;
  entryFee: string;
  maxTeams: string;
  registrationDeadline: string;
  sponsors: string;
  eventSlug: string;
} | null {
  const raw =
    campaign.eventMetadata ??
    campaign.event_metadata ??
    campaign.eventMetadataJson ??
    campaign.event_metadata_json;
  if (!raw) return null;

  let obj: unknown = raw;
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
  const rec = obj as EventMetadataShape;
  const prizePool = String(rec.prize_pool ?? rec.prizePool ?? '').trim();
  const entryFee = String(rec.entry_fee ?? rec.entryFee ?? '').trim();
  const rawTeams = rec.max_teams ?? rec.maxTeams;
  const maxTeams =
    rawTeams !== null && rawTeams !== undefined && String(rawTeams).trim() !== ''
      ? String(rawTeams).trim()
      : '';
  const registrationDeadline = String(
    rec.registration_deadline ?? rec.registrationDeadline ?? ''
  ).trim();
  const sponsors = String(rec.sponsors ?? '').trim();
  const eventSlug = String(rec.event_slug ?? rec.eventSlug ?? rec.slug ?? '').trim();

  if (!prizePool && !entryFee && !maxTeams && !registrationDeadline && !sponsors && !eventSlug) {
    return null;
  }
  return { prizePool, entryFee, maxTeams, registrationDeadline, sponsors, eventSlug };
}

function normalizeSportDisplayLabel(rawSport: string): string {
  const lower = rawSport
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();

  if (
    lower.includes('bong da') ||
    lower.includes('football') ||
    lower.includes('soccer') ||
    lower.includes('futsal')
  ) {
    return 'BÓNG ĐÁ';
  }
  if (lower.includes('cau long') || lower.includes('badminton')) {
    return 'CẦU LÔNG';
  }
  if (lower.includes('tennis') || lower.includes('quan vot')) {
    return 'TENNIS';
  }
  if (lower.includes('bong ro') || lower.includes('basketball')) {
    return 'BÓNG RỔ';
  }
  return rawSport.trim().toUpperCase();
}

function resolveSportFallbackImage(sportTypes: string[]): string {
  const first = sportTypes[0] || '';
  const norm = first
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();

  if (norm.includes('cau long') || norm.includes('badminton')) return '/badminton_bg.png';
  if (norm.includes('tennis') || norm.includes('quan vot')) return '/tennis_bg.png';
  if (norm.includes('bong ro') || norm.includes('basketball')) return '/basketball_bg.png';
  return '/soccer_bg.png';
}

function formatEventHeadline(campaign: CampaignBannerItem): string {
  const rawPrimary = String(campaign.bannerHeadline || campaign.banner_headline || '').trim();
  const rawSecondary = String(campaign.campaignTitle || campaign.campaign_title || '').trim();
  let chosen = rawPrimary || rawSecondary;

  if (!chosen) {
    const voucher = String(campaign.voucherCode || campaign.voucher_code || campaign.code || '').trim();
    return voucher ? `ƯU ĐÃI ${voucher.toUpperCase()}` : 'ƯU ĐÃI ĐẶC BIỆT SPORTY';
  }

  chosen = chosen
    .replace(/^\[AI\s*Marketing\]\s*/i, '')
    .replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/gu, '')
    .trim();

  return (chosen || 'ƯU ĐÃI ĐẶC BIỆT SPORTY').toUpperCase();
}

function resolveBranchDisplay(campaign: CampaignBannerItem): string {
  const explicitName = String(campaign.branchName || campaign.branch_name || '').trim();
  if (explicitName) return explicitName;

  const rawBranchId = campaign.branchId ?? campaign.branch_id ?? null;
  if (rawBranchId !== null && rawBranchId !== undefined && String(rawBranchId).trim() !== '') {
    const numericId = Number(rawBranchId);
    if (Number.isFinite(numericId) && BRANCH_NAME_MAP[numericId]) {
      return BRANCH_NAME_MAP[numericId];
    }
    return `SPORTY Chi nhánh ${rawBranchId}`;
  }

  return 'toàn hệ thống SPORTY';
}

const CampaignPosterQueueModal: React.FC<CampaignPosterQueueModalProps> = ({ user }) => {
  const navigate = useNavigate();

  const [audience, setAudience] = useState<AudienceSnapshot>(() => resolveAudienceSnapshot(user));
  const [vnDateKey, setVnDateKey] = useState<string>(() => getVietnamDateKey());
  const [campaigns, setCampaigns] = useState<CampaignBannerItem[]>([]);
  const [dismissedInView, setDismissedInView] = useState<Set<string>>(() => new Set());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [cardPhase, setCardPhase] = useState<'visible' | 'exiting' | 'entering'>('visible');
  const [copiedVoucher, setCopiedVoucher] = useState<string>('');
  const [imageFallbackStep, setImageFallbackStep] = useState<number>(0);
  const [zoomedPosterOpen, setZoomedPosterOpen] = useState<boolean>(false);

  const isEligibleCustomer = audience.isEligibleCustomer;
  const activeUserId = audience.userId;
  const validProfilePhone = extractValidUserPhone(audience.authUser);

  const isEligibleRef = useRef<boolean>(isEligibleCustomer);
  isEligibleRef.current = isEligibleCustomer;
  const vnDateKeyRef = useRef<string>(vnDateKey);
  vnDateKeyRef.current = vnDateKey;
  const campaignsRef = useRef<CampaignBannerItem[]>(campaigns);
  campaignsRef.current = campaigns;
  const fetchSeqRef = useRef<number>(0);
  const isTransitioningRef = useRef<boolean>(false);
  const transitionTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const syncAudienceState = useCallback(() => {
    const next = resolveAudienceSnapshot(user);
    setAudience((prev) => {
      if (
        prev.isEligibleCustomer === next.isEligibleCustomer &&
        prev.isAdminOrStaff === next.isAdminOrStaff &&
        prev.userId === next.userId &&
        extractValidUserPhone(prev.authUser) === extractValidUserPhone(next.authUser)
      ) {
        return prev;
      }
      return next;
    });
  }, [user]);

  useEffect(() => {
    syncAudienceState();
    window.addEventListener('sporty:auth-changed', syncAudienceState);
    window.addEventListener('storage', syncAudienceState);
    return () => {
      window.removeEventListener('sporty:auth-changed', syncAudienceState);
      window.removeEventListener('storage', syncAudienceState);
    };
  }, [syncAudienceState]);

  const fetchPopupCampaigns = useCallback(async () => {
    if (!isEligibleRef.current) return;
    const reqSeq = ++fetchSeqRef.current;
    try {
      const headers: Record<string, string> = {};
      try {
        const tok = localStorage.getItem('token');
        if (tok) headers.Authorization = `Bearer ${tok}`;
      } catch {
        // ignore
      }
      // ONLY campaigns ticked with HOMEPAGE_POPUP pop up automatically for logged-in customers
      const res = await axios.get(`${API_BASE_URL}/api/promotions/active-banners`, {
        params: { placement: 'HOMEPAGE_POPUP' },
        headers: Object.keys(headers).length > 0 ? headers : undefined,
      });
      if (!isEligibleRef.current || reqSeq !== fetchSeqRef.current) {
        return;
      }
      const rawList: CampaignBannerItem[] = Array.isArray(res.data?.banners)
        ? res.data.banners
        : Array.isArray(res.data?.data)
        ? res.data.data
        : [];
      const currentTick = Date.now();
      const validSorted = sortCampaignsByPriorityAndRecency(
        rawList.filter((item) => isCampaignVisibleNow(item, currentTick))
      );
      setCampaigns(validSorted);
      setNowMs(currentTick);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[CampaignPosterQueueModal] Không thể tải popup chiến dịch:', msg);
    }
  }, []);

  // Reset per-account view state & fetch immediately whenever a customer logs in, switches account, or logs out
  useEffect(() => {
    const todayKey = getVietnamDateKey();
    purgeStalePopupDailyKeys(todayKey);
    if (todayKey !== vnDateKeyRef.current) {
      setVnDateKey(todayKey);
    }

    // Clear in-memory queue state on account switch/logout so new account gets its own unseen posters immediately
    setDismissedInView(new Set());
    setCardPhase('visible');
    setZoomedPosterOpen(false);
    isTransitioningRef.current = false;

    if (!isEligibleCustomer || !activeUserId) {
      fetchSeqRef.current += 1;
      setCampaigns([]);
      return;
    }

    fetchPopupCampaigns();
  }, [isEligibleCustomer, activeUserId, fetchPopupCampaigns]);

  // Automatic 00:00 Vietnam Midnight Rollover Watcher (works even across open tab midnight or sleeping laptop wake)
  useEffect(() => {
    if (!isEligibleCustomer || !activeUserId) return;

    const checkMidnightRollover = () => {
      const currentDayKey = getVietnamDateKey(Date.now());
      if (currentDayKey !== vnDateKeyRef.current) {
        purgeStalePopupDailyKeys(currentDayKey);
        setVnDateKey(currentDayKey);
        setDismissedInView(new Set());
        setCardPhase('visible');
        isTransitioningRef.current = false;
        fetchPopupCampaigns();
      }
    };

    const rolloverInterval = window.setInterval(checkMidnightRollover, 15000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkMidnightRollover();
      }
    };

    window.addEventListener('focus', checkMidnightRollover);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(rolloverInterval);
      window.removeEventListener('focus', checkMidnightRollover);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isEligibleCustomer, activeUserId, fetchPopupCampaigns]);

  // Real-time Socket.io updates (only for logged-in customers)
  useEffect(() => {
    if (!isEligibleCustomer) return;

    const unsubscribe = subscribeMarketingUpdates((evt: MarketingSocketPayload) => {
      const eventName = String(evt?.eventName || '');
      const lifecycle = String(evt?.lifecycleStatus || evt?.lifecycle_status || '')
        .trim()
        .toUpperCase();
      const action = String(evt?.action || '').trim().toLowerCase();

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

        setCampaigns((prev) =>
          prev.filter((c) => {
            if (
              targetId !== null &&
              targetId !== undefined &&
              Number(c.promotionId ?? c.id) === Number(targetId)
            ) {
              return false;
            }
            if (targetCampaign && (c.campaignCode || c.campaign_code) === targetCampaign) {
              return false;
            }
            if (
              targetVoucher &&
              String(c.voucherCode || c.voucher_code || c.code || '').toUpperCase() ===
                String(targetVoucher).toUpperCase()
            ) {
              return false;
            }
            return true;
          })
        );
        fetchPopupCampaigns();
        return;
      }

      if (
        eventName === 'marketing:campaign_activated' ||
        eventName === 'marketing:campaign_updated' ||
        eventName === 'marketing:updated'
      ) {
        setImageFallbackStep(0);
        fetchPopupCampaigns();
      }
    });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [isEligibleCustomer, fetchPopupCampaigns]);

  // Live 1-second timer for countdown, exact midnight rollover, and instant auto-expiry removal
  useEffect(() => {
    if (!isEligibleCustomer || campaigns.length === 0) return;

    const timer = window.setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);

      const nextDayKey = getVietnamDateKey(tick);
      if (nextDayKey !== vnDateKeyRef.current) {
        purgeStalePopupDailyKeys(nextDayKey);
        setVnDateKey(nextDayKey);
        setDismissedInView(new Set());
        fetchPopupCampaigns();
        return;
      }

      const hasExpired = campaignsRef.current.some((item) => !isCampaignVisibleNow(item, tick));
      if (hasExpired) {
        setCampaigns((prev) => prev.filter((item) => isCampaignVisibleNow(item, tick)));
        fetchPopupCampaigns();
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isEligibleCustomer, campaigns.length, fetchPopupCampaigns]);

  const sortedActive = useMemo(() => {
    if (!isEligibleCustomer || !activeUserId) return [];
    const alive = campaigns.filter((c) => isCampaignVisibleNow(c, nowMs));
    return sortCampaignsByPriorityAndRecency(alive);
  }, [isEligibleCustomer, activeUserId, campaigns, nowMs]);

  const pendingQueue = useMemo(() => {
    if (!isEligibleCustomer || !activeUserId) return [];
    return sortedActive.filter((c) => {
      const key = getCampaignKey(c);
      if (!key) return true;
      if (dismissedInView.has(key)) return false;
      return !isPopupSeenForUserToday(activeUserId, key, vnDateKey);
    });
  }, [isEligibleCustomer, activeUserId, sortedActive, dismissedInView, vnDateKey]);

  const currentCampaign = pendingQueue[0] || null;
  const resolvedCampaign = useMemo(
    () => (currentCampaign ? resolveBannerVariant(currentCampaign, audience.authUser) : null),
    [currentCampaign, audience.authUser]
  );
  const currentCampaignKey = currentCampaign ? getCampaignKey(currentCampaign) : '';
  const activeCampaignCode = resolvedCampaign
    ? String(resolvedCampaign.campaignCode || resolvedCampaign.campaign_code || '').trim()
    : '';
  const activeVariantKey = resolvedCampaign?.variantKey || 'SINGLE';
  const isModalOpen = isEligibleCustomer && Boolean(resolvedCampaign);

  const impressionRef = useBannerImpression({
    campaignCode: activeCampaignCode,
    placement: 'HOMEPAGE_POPUP',
    variant: activeVariantKey,
    enabled: isModalOpen && Boolean(activeCampaignCode),
  });

  useEffect(() => {
    setImageFallbackStep(0);
    setCopiedVoucher('');
    setZoomedPosterOpen(false);
  }, [currentCampaignKey, activeVariantKey]);

  useEffect(() => {
    return () => {
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Lock body scroll while modal is open
  useEffect(() => {
    if (!isModalOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isModalOpen]);

  const totalPendingCount = pendingQueue.length;

  const handleDismissCurrent = useCallback(() => {
    if (!currentCampaign || isTransitioningRef.current) return;
    const keyToDismiss = getCampaignKey(currentCampaign);
    const hasNext = pendingQueue.length > 1;

    // Mark seen for this user on today's VN date — automatically resets at 00:00 Vietnam midnight
    if (keyToDismiss && activeUserId) {
      markPopupSeenForUserToday(activeUserId, keyToDismiss, vnDateKey);
    }

    isTransitioningRef.current = true;
    setCardPhase('exiting');

    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
    }

    transitionTimerRef.current = window.setTimeout(() => {
      setDismissedInView((prev) => {
        if (!keyToDismiss || prev.has(keyToDismiss)) return prev;
        const next = new Set(prev);
        next.add(keyToDismiss);
        return next;
      });

      if (hasNext) {
        setCardPhase('entering');
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            setCardPhase('visible');
            isTransitioningRef.current = false;
          });
        });
      } else {
        setCardPhase('visible');
        isTransitioningRef.current = false;
      }
    }, 150);
  }, [currentCampaign, pendingQueue.length, activeUserId, vnDateKey]);

  // Allow dismissing zoom lightbox or modal with Escape key
  useEffect(() => {
    if (!isModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (zoomedPosterOpen) {
          setZoomedPosterOpen(false);
        } else {
          handleDismissCurrent();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModalOpen, zoomedPosterOpen, handleDismissCurrent]);

  if (!isEligibleCustomer || !resolvedCampaign) {
    return null;
  }

  const campaignType = String(resolvedCampaign.campaignType || resolvedCampaign.campaign_type || 'PROMOTION')
    .trim()
    .toUpperCase();
  const isPromotion = campaignType === 'PROMOTION';
  const displayStatus = resolveDisplayStatus(resolvedCampaign, nowMs);

  const voucherCode = String(
    resolvedCampaign.voucherCode || resolvedCampaign.voucher_code || resolvedCampaign.code || ''
  )
    .trim()
    .toUpperCase();
  const campaignCode = String(
    resolvedCampaign.campaignCode || resolvedCampaign.campaign_code || ''
  ).trim();
  const discountPercent = Math.max(
    0,
    Math.round(Number(resolvedCampaign.discountPercent ?? resolvedCampaign.discount_percent ?? 0))
  );
  const headlineText = formatEventHeadline(resolvedCampaign);
  const subtext = String(resolvedCampaign.bannerSubtext || resolvedCampaign.banner_subtext || '').trim();
  const eventMeta = parseEventMetadata(resolvedCampaign);

  const rawSports = normalizeStringArray(resolvedCampaign.sportTypes ?? resolvedCampaign.sport_types);
  const hasAllSports =
    rawSports.length === 0 ||
    rawSports.some((s) => /^(all|tất cả|tat ca)$/i.test(s.trim()));
  const normalizedSportsList = hasAllSports
    ? []
    : Array.from(new Set(rawSports.map((s) => normalizeSportDisplayLabel(s)).filter(Boolean)));
  const firstSport = !hasAllSports && rawSports.length > 0 ? rawSports[0] : '';

  const timeWindow = String(
    resolvedCampaign.applicableTimeWindow || resolvedCampaign.applicable_time_window || ''
  ).trim();
  const bonusPerks = normalizeStringArray(
    resolvedCampaign.bonusPerks ?? resolvedCampaign.bonus_perks ?? resolvedCampaign.bonus_perks_json
  );
  const perksText = bonusPerks.join(', ');
  const branchDisplay = resolveBranchDisplay(resolvedCampaign);
  const branchIdVal = resolvedCampaign.branchId ?? resolvedCampaign.branch_id ?? '';
  const remainingCount = resolvedCampaign.remainingCount ?? resolvedCampaign.remaining_count ?? null;

  const startMs = parseTimestampMs(resolvedCampaign.startAt || resolvedCampaign.start_at);
  const endMs = parseTimestampMs(resolvedCampaign.endAt || resolvedCampaign.end_at);
  const countdownMs =
    displayStatus === 'UPCOMING_TEASER' && startMs !== null
      ? Math.max(0, startMs - nowMs)
      : endMs !== null
      ? Math.max(0, endMs - nowMs)
      : null;

  // REAL Poster Image Resolution (NO hardcoded /campaign_poster_hero.png as primary!)
  const realPosterUrl = resolveRemotePosterUrl(
    resolvedCampaign.posterImageUrl ||
      resolvedCampaign.poster_image_url ||
      resolvedCampaign.poster_image_path ||
      resolvedCampaign.bannerWideUrl ||
      resolvedCampaign.banner_wide_url ||
      resolvedCampaign.bannerImageUrl
  );
  const sportFallbackImg = resolveSportFallbackImage(rawSports);

  const imageCandidates = [
    ...(realPosterUrl ? [realPosterUrl] : []),
    '/campaign_poster_hero.png',
    sportFallbackImg,
    '/soccer_bg.png',
  ].filter((src, idx, arr) => Boolean(src) && arr.indexOf(src) === idx);

  const activeImageSrc = imageCandidates[Math.min(imageFallbackStep, imageCandidates.length - 1)];
  const isShowingRealPoster = Boolean(realPosterUrl && imageFallbackStep === 0);

  const handleHeroImageError = () => {
    setImageFallbackStep((prev) =>
      prev < imageCandidates.length - 1 ? prev + 1 : prev
    );
  };

  const showVoucherSection = Boolean(voucherCode && (isPromotion || discountPercent > 0));
  const formattedPopupHeadline = String(headlineText || '').replace(
    /(\d{1,2}:\d{2})\s*[-–—]\s*(\d{1,2}:\d{2})/g,
    '$1\u2011$2'
  );
  const totalTodayCount = Math.max(sortedActive.length, pendingQueue.length);
  const currentStepIndex = Math.max(1, totalTodayCount - pendingQueue.length + 1);
  const ctaLabel =
    String(resolvedCampaign.ctaLabel || resolvedCampaign.cta_label || '').trim() ||
    (isPromotion
      ? 'ĐẶT SÂN ÁP MÃ NGAY'
      : campaignType === 'TOURNAMENT' || campaignType === 'COMPETITION'
      ? 'ĐĂNG KÝ THAM GIA NGAY'
      : 'XEM CHI TIẾT NGAY');

  const statusMeta =
    displayStatus === 'UPCOMING_TEASER'
      ? {
          label: 'Sắp diễn ra',
          countdownPrefix: 'Mở sau:',
          badgeClass: 'bg-amber-500/20 border-amber-400/60 text-amber-200',
          textColor: '#fde68a',
          icon: <CalendarClock size={12} />,
        }
      : displayStatus === 'URGENT'
      ? {
          label:
            remainingCount !== null && remainingCount > 0 && remainingCount <= 3
              ? `Còn ${remainingCount} suất`
              : 'Sắp kết thúc',
          countdownPrefix: 'Còn lại:',
          badgeClass: 'bg-rose-500/25 border-rose-400/70 text-rose-200 animate-pulse',
          textColor: '#fecdd3',
          icon: <Flame size={12} />,
        }
      : {
          label:
            campaignType === 'TOURNAMENT' || campaignType === 'COMPETITION'
              ? 'Giải đấu đang mở'
              : campaignType === 'EVENT' || campaignType === 'ANNOUNCEMENT'
              ? 'Sự kiện nổi bật'
              : 'Đang diễn ra',
          countdownPrefix: 'Còn lại:',
          badgeClass: 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200',
          textColor: '#a7f3d0',
          icon:
            campaignType === 'TOURNAMENT' || campaignType === 'COMPETITION' ? (
              <Trophy size={12} />
            ) : campaignType === 'EVENT' || campaignType === 'ANNOUNCEMENT' ? (
              <Megaphone size={12} />
            ) : (
              <Sparkles size={12} />
            ),
        };

  const handleCopyVoucher = () => {
    if (!voucherCode) return;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(voucherCode).catch(() => {});
    }
    recordBannerClick({
      campaign_code: campaignCode,
      placement: 'HOMEPAGE_POPUP',
      variant: activeVariantKey,
      utm_source: 'homepage_popup',
      voucher: voucherCode,
    });
    trackVoucherCopy({
      campaign_code: campaignCode,
      placement: 'HOMEPAGE_POPUP',
      variant: activeVariantKey,
    });
    setCopiedVoucher(voucherCode);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedVoucher('');
    }, 2200);
  };

  const handlePrimaryCta = () => {
    // Use ONLY a genuinely valid VN phone from logged-in profile or stored lead (never garbage like "0")
    const storedCandidate = readStoredCampaignPhone().replace(/[\s.-]/g, '').trim();
    const cleanPhone = validProfilePhone || (VN_PHONE_REGEX.test(storedCandidate) ? storedCandidate : '');

    if (showVoucherSection && voucherCode && navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(voucherCode).catch(() => {});
    }

    // Record Last-Touch attribution & upper-funnel click telemetry before navigation
    const recordedAttr =
      recordBannerClick({
        campaign_code: campaignCode,
        placement: 'HOMEPAGE_POPUP',
        variant: activeVariantKey,
        utm_source: 'homepage_popup',
        voucher: showVoucherSection ? voucherCode : '',
      }) || getActiveAttributionToken();

    trackBannerClick({
      campaign_code: campaignCode,
      placement: 'HOMEPAGE_POPUP',
      variant: activeVariantKey,
    });

    // Silently record customer lead from logged-in profile when a valid VN phone exists
    if (cleanPhone) {
      const parsedBranch =
        branchIdVal !== '' && branchIdVal !== null && branchIdVal !== undefined
          ? Number(branchIdVal)
          : undefined;
      const storedUid = audience.authUser?.id ?? audience.authUser?.user_id;
      const leadHeaders: Record<string, string> = {};
      try {
        const tok = localStorage.getItem('token');
        if (tok) leadHeaders.Authorization = `Bearer ${tok}`;
      } catch {
        // ignore
      }
      axios
        .post(
          `${API_BASE_URL}/api/marketing/leads`,
          {
            source_type: 'POPUP_BANNER',
            campaign_code: campaignCode || undefined,
            tournament_slug: eventMeta?.eventSlug || undefined,
            user_id: storedUid !== undefined && storedUid !== null ? Number(storedUid) : undefined,
            full_name:
              String(audience.authUser?.name || audience.authUser?.username || '').trim() ||
              undefined,
            phone: cleanPhone,
            email: String(audience.authUser?.email || '').trim() || undefined,
            interested_sport: firstSport || undefined,
            branch_id: Number.isFinite(parsedBranch) ? parsedBranch : undefined,
            consent_marketing: true,
            attribution_placement: recordedAttr?.placement || 'HOMEPAGE_POPUP',
            attribution_variant: recordedAttr?.variant || activeVariantKey,
          },
          { headers: leadHeaders }
        )
        .catch(() => {
          // Never block navigation if lead service is transiently unreachable
        });
    }

    // Mark seen for this user on today's VN date (resets automatically at 00:00 Vietnam midnight)
    if (currentCampaignKey && activeUserId) {
      markPopupSeenForUserToday(activeUserId, currentCampaignKey, vnDateKey);
      setDismissedInView((prev) => {
        if (prev.has(currentCampaignKey)) return prev;
        const next = new Set(prev);
        next.add(currentCampaignKey);
        return next;
      });
    }

    const rawCtaUrl = String(resolvedCampaign.ctaUrl || resolvedCampaign.cta_url || '').trim();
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

    if (!isPromotion && eventMeta?.eventSlug) {
      navigate(
        `/events/${encodeURIComponent(eventMeta.eventSlug)}?utm_source=homepage_popup&utm_campaign=${encodeURIComponent(
          campaignCode || eventMeta.eventSlug
        )}`
      );
      return;
    }

    if (isPromotion) {
      const params = new URLSearchParams();
      if (voucherCode) params.set('voucher', voucherCode);
      if (campaignCode) params.set('campaign', campaignCode);
      if (branchIdVal !== null && branchIdVal !== undefined && String(branchIdVal).trim() !== '') {
        params.set('branchId', String(branchIdVal));
      }
      if (firstSport) params.set('sport', firstSport);
      if (cleanPhone) params.set('phone', cleanPhone);
      params.set('utm_source', 'homepage_popup');
      navigate(`/fields?${params.toString()}`);
      return;
    }

    if (campaignType === 'TOURNAMENT' || campaignType === 'COMPETITION' || campaignType === 'EVENT') {
      const params = new URLSearchParams();
      if (campaignCode) params.set('campaign', campaignCode);
      if (firstSport) params.set('sport', firstSport);
      params.set('utm_source', 'homepage_popup');
      navigate(`/events?${params.toString()}`);
      return;
    }

    const params = new URLSearchParams();
    if (campaignCode) params.set('campaign', campaignCode);
    if (branchIdVal !== null && branchIdVal !== undefined && String(branchIdVal).trim() !== '') {
      params.set('branchId', String(branchIdVal));
    }
    if (firstSport) params.set('sport', firstSport);
    params.set('utm_source', 'homepage_popup');
    navigate(`/fields?${params.toString()}`);
  };

  const cardMotionClasses =
    cardPhase === 'exiting'
      ? 'opacity-0 scale-95 duration-150'
      : cardPhase === 'entering'
      ? 'opacity-0 scale-95 duration-200'
      : 'opacity-100 scale-100 duration-200';

  const isTournamentTheme =
    displayStatus === 'UPCOMING_TEASER' ||
    campaignType === 'TOURNAMENT' ||
    campaignType === 'COMPETITION';
  const cardBorderGlowClass =
    displayStatus === 'URGENT'
      ? 'border-rose-400/70 shadow-[0_24px_70px_rgba(244,63,94,0.28)]'
      : isTournamentTheme
      ? 'border-amber-300/65 shadow-[0_24px_70px_rgba(245,158,11,0.24)]'
      : 'border-emerald-400/55 shadow-[0_24px_70px_rgba(16,185,129,0.25)]';
  const leftHaloClass =
    displayStatus === 'URGENT'
      ? 'bg-rose-500/20'
      : isTournamentTheme
      ? 'bg-amber-400/18'
      : 'bg-emerald-500/18';

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Chiến dịch ${headlineText}`}
      onClick={handleDismissCurrent}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/75 backdrop-blur-md transition-opacity duration-200 sporty-popup-modal-root"
      style={{ zIndex: 1200 }}
    >
      <div
        ref={impressionRef}
        onClick={(e) => e.stopPropagation()}
        className={`relative w-full max-w-[820px] max-h-[92vh] rounded-[28px] bg-gradient-to-br from-[#0e1929] via-[#0b131f] to-[#070d16] border-[1.5px] ${cardBorderGlowClass} overflow-y-auto md:overflow-hidden select-none transform transition-all ease-out ${cardMotionClasses}`}
      >
        {/* Subtle ambient corner glow matching campaign state */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute -top-24 -left-20 w-72 h-72 rounded-full blur-3xl ${leftHaloClass}`}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 -right-20 w-72 h-72 rounded-full bg-cyan-500/10 blur-3xl"
        />

        {/* Desktop 2-Column Split Card (Stacked gracefully on mobile — zero desktop scroll!) */}
        <div className="relative z-10 grid grid-cols-1 md:grid-cols-12 md:items-stretch">
          {/* LEFT COLUMN (5 cols): Crisp Full-Frame Portrait Poster (click to zoom QR) */}
          <div className="relative md:col-span-5 bg-slate-950/75 border-b md:border-b-0 md:border-r border-white/10 p-3.5 sm:p-4 flex items-center justify-center">
            {isShowingRealPoster ? (
              <button
                type="button"
                onClick={() => setZoomedPosterOpen(true)}
                title="Bấm để phóng to Poster & quét mã QR"
                className="group relative w-full max-w-[260px] md:max-w-none rounded-2xl overflow-hidden border border-white/15 bg-slate-950 shadow-2xl cursor-zoom-in p-0 block"
              >
                <img
                  src={activeImageSrc}
                  alt={headlineText}
                  onError={handleHeroImageError}
                  draggable={false}
                  className="w-full max-h-[290px] md:max-h-[470px] object-contain md:object-cover block transition-transform duration-300 group-hover:scale-[1.02]"
                />
                <span className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1.5 rounded-full bg-slate-950/85 border border-white/20 backdrop-blur-md px-2.5 py-1 text-[11px] font-bold opacity-90 group-hover:opacity-100 transition-opacity sporty-popup-txt-white">
                  <ZoomIn size={12} className="text-emerald-300" />
                  <span className="sporty-popup-txt-white">Phóng to QR</span>
                </span>
              </button>
            ) : (
              <div className="relative w-full h-[220px] md:h-full md:min-h-[420px] rounded-2xl overflow-hidden border border-white/15 bg-slate-950 flex flex-col justify-between p-4">
                <img
                  src={activeImageSrc}
                  alt={headlineText}
                  onError={handleHeroImageError}
                  draggable={false}
                  className="absolute inset-0 w-full h-full object-cover object-center opacity-75"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/45 to-slate-950/35" />
                <div className="relative z-10 inline-flex items-center gap-2 font-extrabold tracking-wide text-sm sporty-popup-txt-white">
                  <span className="w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center shrink-0">
                    <Sparkles size={12} color="#052e16" />
                  </span>
                  <span className="sporty-popup-txt-white">SPORTY</span>
                </div>
                {discountPercent > 0 && (
                  <div className="relative z-10 text-left">
                    <div className="text-[11px] font-bold uppercase tracking-wider sporty-popup-txt-emerald">
                      Ưu đãi đặc biệt
                    </div>
                    <div className="text-5xl font-black leading-none mt-1 sporty-popup-txt-white">
                      -{discountPercent}%
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* RIGHT COLUMN (7 cols): Clean 4-Tier Non-Redundant Offer Card */}
          <div className="md:col-span-7 flex flex-col justify-between gap-4 p-5 sm:p-6 md:p-7 text-left">
            {/* TOP SECTION: Tier 1 Status Bar + Tier 2 Headline & Concise Chips */}
            <div className="space-y-3.5">
              {/* TIER 1: Status Pill + Countdown + Close Button */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider sporty-popup-txt-status ${statusMeta.badgeClass}`}
                    style={{ color: statusMeta.textColor }}
                  >
                    {statusMeta.icon}
                    <span>{statusMeta.label}</span>
                  </span>
                  {countdownMs !== null && (
                    <span
                      className="inline-flex items-center gap-1.5 rounded-full bg-slate-900/90 border border-white/15 px-2.5 py-1 text-[11px] font-mono font-bold tabular-nums sporty-popup-txt-white"
                      style={{ color: '#f8fafc' }}
                    >
                      <Clock size={11} className="text-emerald-400 shrink-0" />
                      <span>
                        {statusMeta.countdownPrefix} {formatCountdown(countdownMs)}
                      </span>
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleDismissCurrent}
                  title={pendingQueue.length > 1 ? 'Đóng để xem chiến dịch tiếp theo' : 'Đóng (Esc)'}
                  aria-label={pendingQueue.length > 1 ? 'Đóng để xem chiến dịch tiếp theo' : 'Đóng'}
                  className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-slate-200 flex items-center justify-center transition-all active:scale-90 cursor-pointer border border-white/10 shrink-0"
                >
                  <X size={16} strokeWidth={2.5} />
                </button>
              </div>

              {/* TIER 2: Crisp Vietnamese Headline (Be Vietnam Pro, zero clipped/colliding diacritics) */}
              <div className="space-y-2">
                <h2 className="text-[20px] sm:text-[23px] font-extrabold uppercase sporty-vi-heading [text-wrap:balance] m-0 sporty-popup-txt-amber">
                  {formattedPopupHeadline}
                </h2>

                {subtext && (
                  <p className="text-[13px] sm:text-[13.5px] leading-relaxed m-0 sporty-popup-txt-muted">
                    {subtext}
                  </p>
                )}
              </div>

              {/* Concise Non-Redundant Info Chips (2–4 crisp pills max) */}
              {eventMeta ? (
                <div className="grid grid-cols-2 gap-2">
                  {eventMeta.prizePool && (
                    <div className="rounded-xl bg-slate-900/80 border border-amber-400/25 px-3 py-2">
                      <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider sporty-popup-txt-amber">
                        <Award size={12} /> Giải thưởng
                      </div>
                      <div className="text-xs sm:text-[13px] font-extrabold mt-0.5 sporty-popup-txt-white">
                        {eventMeta.prizePool}
                      </div>
                    </div>
                  )}
                  {eventMeta.entryFee && (
                    <div className="rounded-xl bg-slate-900/80 border border-emerald-400/25 px-3 py-2">
                      <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider sporty-popup-txt-emerald">
                        <Coins size={12} /> Lệ phí
                      </div>
                      <div className="text-xs sm:text-[13px] font-extrabold mt-0.5 sporty-popup-txt-white">
                        {eventMeta.entryFee}
                      </div>
                    </div>
                  )}
                  {eventMeta.maxTeams && (
                    <div className="rounded-xl bg-slate-900/80 border border-sky-400/25 px-3 py-2">
                      <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider sporty-popup-txt-sky">
                        <Users size={12} /> Quy mô
                      </div>
                      <div className="text-xs sm:text-[13px] font-extrabold mt-0.5 sporty-popup-txt-white">
                        Tối đa {eventMeta.maxTeams} đội
                      </div>
                    </div>
                  )}
                  {eventMeta.registrationDeadline && (
                    <div className="rounded-xl bg-slate-900/80 border border-pink-400/25 px-3 py-2">
                      <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider sporty-popup-txt-pink">
                        <Calendar size={12} /> Hạn đăng ký
                      </div>
                      <div className="text-xs sm:text-[13px] font-extrabold mt-0.5 sporty-popup-txt-white">
                        {eventMeta.registrationDeadline}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900/85 border border-white/10 px-2.5 py-1.5 text-xs font-semibold sporty-popup-txt-white">
                    <MapPin size={13} className="text-emerald-400 shrink-0" />
                    <span className="sporty-popup-txt-white">{branchDisplay}</span>
                  </span>

                  {normalizedSportsList.length > 0 && (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900/85 border border-white/10 px-2.5 py-1.5 text-xs font-semibold sporty-popup-txt-white">
                      <Sparkles size={13} className="text-cyan-400 shrink-0" />
                      <span className="sporty-popup-txt-white">
                        {normalizedSportsList.join(', ')}
                      </span>
                    </span>
                  )}

                  {timeWindow && (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900/85 border border-white/10 px-2.5 py-1.5 text-xs font-mono font-semibold sporty-popup-txt-white">
                      <Clock size={13} className="text-amber-400 shrink-0" />
                      <span className="sporty-popup-txt-white">
                        {timeWindow.replace(/\s*[-–—]\s*/, '\u2011')}
                      </span>
                    </span>
                  )}

                  {perksText && (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/12 border border-amber-400/30 px-2.5 py-1.5 text-xs font-semibold sporty-popup-txt-amber">
                      <Gift size={13} className="text-amber-300 shrink-0" />
                      <span className="sporty-popup-txt-amber">{perksText}</span>
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* BOTTOM SECTION: Tier 3 Perforated Voucher Ticket + Tier 4 CTA & Midnight Footer */}
            <div className="space-y-3.5 pt-1">
              {/* TIER 3: Perforated Ticket-Style Voucher Card (FULL 100% visible code, zero '...' truncation!) */}
              {showVoucherSection && (
                <div className="relative rounded-2xl border border-dashed border-emerald-400/55 bg-gradient-to-r from-emerald-950/55 via-[#102033]/90 to-[#0e1a2b]/95 px-4 py-3 flex items-center justify-between gap-3">
                  {/* Left & Right Ticket Cutout Notches */}
                  <span
                    aria-hidden="true"
                    className="absolute -left-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-[#0b131f] border-r border-emerald-400/40"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute -right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-[#0b131f] border-l border-emerald-400/40"
                  />

                  <div className="flex items-center gap-3 min-w-0 pl-1">
                    <span className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center text-emerald-300 shrink-0">
                      <TicketPercent size={20} />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider sporty-popup-txt-muted">
                        <span className="sporty-popup-txt-muted">Mã ưu đãi</span>
                        {discountPercent > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-[10px] font-extrabold sporty-popup-txt-emerald">
                            -{discountPercent}%
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-base sm:text-lg font-extrabold tracking-wider break-all leading-snug mt-0.5 sporty-popup-txt-emerald">
                        {voucherCode}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleCopyVoucher}
                    title="Sao chép mã ưu đãi"
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-extrabold border transition-all cursor-pointer shrink-0 active:scale-95 ${
                      copiedVoucher && copiedVoucher === voucherCode
                        ? 'bg-emerald-500/25 border-emerald-400/70 sporty-popup-txt-emerald'
                        : 'bg-white/10 hover:bg-white/20 border-white/20 sporty-popup-txt-white'
                    }`}
                  >
                    {copiedVoucher && copiedVoucher === voucherCode ? (
                      <>
                        <Check size={14} />
                        <span className="sporty-popup-txt-emerald">Đã chép</span>
                      </>
                    ) : (
                      <>
                        <Copy size={14} />
                        <span className="sporty-popup-txt-white">Sao chép</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* TIER 4: Primary CTA Button */}
              <button
                type="button"
                onClick={handlePrimaryCta}
                className={`w-full rounded-xl py-3.5 px-5 font-extrabold text-sm uppercase tracking-wide shadow-lg transition-all cursor-pointer border-0 flex items-center justify-center gap-2 active:scale-[0.99] ${
                  displayStatus === 'URGENT'
                    ? 'bg-gradient-to-r from-orange-500 to-rose-500 hover:from-orange-400 hover:to-rose-400 shadow-rose-500/25'
                    : displayStatus === 'UPCOMING_TEASER'
                    ? 'bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 shadow-amber-500/25'
                    : 'bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 shadow-emerald-500/25'
                }`}
              >
                {!isPromotion && (
                  <ExternalLink
                    size={15}
                    color={displayStatus === 'UPCOMING_TEASER' ? '#042f2e' : '#042f2e'}
                  />
                )}
                <span
                  className={
                    displayStatus === 'URGENT' ? 'sporty-popup-txt-white' : 'sporty-popup-txt-dark'
                  }
                >
                  {ctaLabel}
                </span>
                <ArrowRight
                  size={16}
                  color={displayStatus === 'URGENT' ? '#ffffff' : '#042f2e'}
                />
              </button>

              {/* Footer: Midnight Reset Notice + Queue Progress Dots (1/N -> 2/N) + Dismiss */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/10">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] select-none sporty-popup-txt-muted">
                  <Clock size={12} className="shrink-0 opacity-80" />
                  <span className="sporty-popup-txt-muted">Hẹn gặp lại sau 00:00 ngày mai</span>
                </span>

                {totalTodayCount > 1 && (
                  <div className="inline-flex items-center gap-1.5" aria-label={`Chiến dịch ${currentStepIndex} trên ${totalTodayCount}`}>
                    {Array.from({ length: totalTodayCount }).map((_, idx) => {
                      const stepNo = idx + 1;
                      const isActiveDot = stepNo === currentStepIndex;
                      return (
                        <span
                          key={stepNo}
                          className={`h-1.5 rounded-full transition-all duration-200 ${
                            isActiveDot ? 'w-5 bg-emerald-400' : 'w-1.5 bg-white/25'
                          }`}
                        />
                      );
                    })}
                    <span className="font-mono text-[11px] font-bold ml-1 sporty-popup-txt-emerald">
                      {currentStepIndex}/{totalTodayCount}
                    </span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleDismissCurrent}
                  className="text-xs font-bold underline underline-offset-4 bg-transparent border-0 p-0 cursor-pointer sporty-popup-txt-muted hover:text-white shrink-0"
                >
                  {totalPendingCount > 1 ? 'Xem ưu đãi tiếp →' : 'Để sau'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Crisp Full-Screen Poster & QR Zoom Lightbox */}
      {zoomedPosterOpen && isShowingRealPoster && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Phóng to Poster ${headlineText}`}
          onClick={(e) => {
            e.stopPropagation();
            setZoomedPosterOpen(false);
          }}
          className="fixed inset-0 flex items-center justify-center p-4 bg-black/90 backdrop-blur-md"
          style={{ zIndex: 1300 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-lg w-full rounded-3xl overflow-hidden bg-slate-950 border border-emerald-400/50 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setZoomedPosterOpen(false)}
              aria-label="Đóng phóng to Poster"
              className="absolute top-3 right-3 z-10 w-9 h-9 rounded-full bg-slate-900/90 hover:bg-slate-800 border border-white/20 text-white flex items-center justify-center cursor-pointer"
            >
              <X size={16} />
            </button>
            <div className="bg-black p-3 flex items-center justify-center">
              <img
                src={activeImageSrc}
                alt={headlineText}
                className="w-full max-h-[82vh] object-contain rounded-2xl block"
              />
            </div>
          </div>
        </div>
      )}

      <style>{`
        /* Protect dark modal card text from global .light-mode !important rules */
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-white,
        .sporty-popup-modal-root .sporty-popup-txt-white {
          color: #ffffff !important;
        }
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-emerald,
        .sporty-popup-modal-root .sporty-popup-txt-emerald {
          color: #6ee7b7 !important;
        }
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-amber,
        .sporty-popup-modal-root .sporty-popup-txt-amber {
          color: #fcd34d !important;
        }
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-sky,
        .sporty-popup-modal-root .sporty-popup-txt-sky {
          color: #7dd3fc !important;
        }
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-pink,
        .sporty-popup-modal-root .sporty-popup-txt-pink {
          color: #f9a8d4 !important;
        }
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-rose,
        .sporty-popup-modal-root .sporty-popup-txt-rose {
          color: #fda4af !important;
        }
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-muted,
        .sporty-popup-modal-root .sporty-popup-txt-muted {
          color: #cbd5e1 !important;
        }
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-dark,
        .sporty-popup-modal-root .sporty-popup-txt-dark {
          color: #042f2e !important;
        }
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-status,
        .light-mode .sporty-popup-modal-root .sporty-popup-txt-status span {
          color: ${statusMeta.textColor} !important;
        }
      `}</style>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};

export default CampaignPosterQueueModal;
