import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ensurePromotionsPhase4Schema, executeQuery, getDbPool, sql } from '../database/ormconfig';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { IdentityLoyaltyClient } from '../common/identity-loyalty.client';
import {
  computeNextHourStr,
  fetchActiveSlotPriceRows,
  formatDbDate,
  normalizeHourStr,
  safeParseJson,
} from '../bookings/slot-pricing.helper';

export interface VoucherSlotInput {
  startTime: string;
  endTime?: string;
  basePrice?: number;
  effectivePrice?: number;
  dynamicEffectivePrice?: number;
  price?: number;
  [key: string]: any;
}

export interface VoucherEvaluationInput {
  voucherCode?: string;
  code?: string;
  fieldId?: number | null;
  branchId?: number | null;
  sportType?: string | null;
  date?: string | null;
  bookingDate?: string | null;
  slots?: Array<VoucherSlotInput | string>;
  originalPrice?: number;
  basePrice?: number;
  userId?: number | null;
  ignoreExpiry?: boolean;
}

export interface VoucherSlotEvaluation {
  startTime: string;
  endTime: string;
  basePrice: number;
  dynamicEffectivePrice: number;
  rawDiscountedPrice: number;
  floorPrice: number;
  floorClamped: boolean;
  voucherApplied: boolean;
  voucherDiscountAmount: number;
  finalSlotPrice: number;
  effectivePrice: number;
  ineligibleReason: string | null;
}

export interface VoucherEvaluationResult {
  success: boolean;
  valid: boolean;
  promotionId: number;
  voucherCode: string;
  code: string;
  campaignCode: string | null;
  campaignTitle: string | null;
  discountMode: 'PERCENTAGE' | 'COURT_CREDIT' | string;
  discount_mode: 'PERCENTAGE' | 'COURT_CREDIT' | string;
  fixedDiscountAmount: number | null;
  fixed_discount_amount: number | null;
  boundPhone?: string | null;
  sourceRegistrationCode?: string | null;
  discountPercent: number;
  maxDiscountAmount: number | null;
  priceFloorPct: number;
  allowFloorOverride: boolean;
  applicableTimeWindow: string | null;
  bonusPerks: string[];
  bonusPerksJson: string | null;
  baseTotalPrice: number;
  dynamicTotalPrice: number;
  originalPrice: number;
  voucherDiscountAmount: number;
  discountAmount: number;
  finalTotalPrice: number;
  finalPrice: number;
  floorClamped: boolean;
  qualifiedSlotCount: number;
  totalSlotCount: number;
  slots: VoucherSlotEvaluation[];
  slotBreakdown: VoucherSlotEvaluation[];
  message: string;
}

export interface ActiveBannerItem {
  id: number;
  promotionId: number;
  campaignCode: string | null;
  campaign_code: string | null;
  voucherCode: string;
  voucher_code: string;
  campaignType: string;
  campaign_type: string;
  displayMode: string;
  display_mode: string;
  displayStatus: 'UPCOMING_TEASER' | 'URGENT' | 'ACTIVE';
  display_status: 'UPCOMING_TEASER' | 'URGENT' | 'ACTIVE';
  campaignTitle: string;
  campaign_title: string;
  bannerHeadline: string;
  banner_headline: string;
  bannerSubtext: string;
  banner_subtext: string;
  socialPostContent: string;
  social_post_content: string;
  posterImageUrl: string | null;
  poster_image_url: string | null;
  bannerWideUrl: string | null;
  banner_wide_url: string | null;
  videoUrl: string | null;
  video_url: string | null;
  promoVideoUrl: string | null;
  promo_video_url: string | null;
  ctaLabel: string | null;
  cta_label: string | null;
  ctaUrl: string | null;
  cta_url: string | null;
  priority: number;
  eventMetadata: Record<string, any> | null;
  event_metadata: Record<string, any> | null;
  eventMetadataJson: string | null;
  event_metadata_json: string | null;
  abTestEnabled: boolean;
  ab_test_enabled: boolean;
  abVariants: Record<string, any> | null;
  ab_variants: Record<string, any> | null;
  abWinnerVariant: string | null;
  ab_winner_variant: string | null;
  targetPlacements: string[];
  target_placements: string[];
  branchId: number | null;
  branch_id: number | null;
  branchName: string | null;
  branch_name: string | null;
  sportTypes: string[];
  sport_types: string[];
  applicableTimeWindow: string | null;
  applicable_time_window: string | null;
  playDateFrom: string | null;
  play_date_from: string | null;
  playDateTo: string | null;
  play_date_to: string | null;
  teaserStartAt: string | null;
  teaser_start_at: string | null;
  startAt: string | null;
  start_at: string | null;
  endAt: string | null;
  end_at: string | null;
  discountPercent: number;
  discount_percent: number;
  maxDiscountAmount: number | null;
  max_discount_amount: number | null;
  priceFloorPct: number;
  price_floor_pct: number;
  allowFloorOverride: boolean;
  allow_floor_override: boolean;
  bonusPerks: string[];
  bonus_perks: string[];
  usageLimit: number | null;
  usage_limit: number | null;
  usedCount: number;
  used_count: number;
  remainingCount: number | null;
  remaining_count: number | null;
  revenueGenerated: number;
  revenue_generated: number;
  lifecycleStatus: string;
  lifecycle_status: string;
  approvedBy: string | null;
  approved_by: string | null;
  createdAt: string | null;
  created_at: string | null;
  syncedAt: string | null;
  synced_at: string | null;
  isPersonalizedMatch?: boolean;
  is_personalized_match?: boolean;
  personalizationReason?: string | null;
  personalization_reason?: string | null;
  personalizationScore?: number;
  personalization_score?: number;
}

export interface CampaignMetricItem {
  campaignCode: string;
  voucherCode: string;
  usedCount: number;
  used_count: number;
  revenueGenerated: number;
  revenue_generated: number;
  lifecycleStatus: string;
  lifecycle_status: string;
  usageLimit: number | null;
  usage_limit: number | null;
  discountPercent: number;
  startAt: string | null;
  endAt: string | null;
}

interface ParsedLocalDateTime {
  sqlStr: string; // 'YYYY-MM-DD HH:mm:ss.SSS' matching MSSQL server local time (SYSDATETIME)
  isoLocal: string; // 'YYYY-MM-DDTHH:mm:ss'
  dateStr: string; // 'YYYY-MM-DD'
  epochMs: number;
}

function pad2(n: number): string {
  return String(Math.trunc(n)).padStart(2, '0');
}

function pad3(n: number): string {
  return String(Math.trunc(n)).padStart(3, '0');
}

function stripDiacritics(input: string): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export function normalizeSportKey(raw?: string | null): string {
  const s = stripDiacritics(String(raw || ''));
  if (!s) return '';
  if (s === 'all' || s === 'tat ca' || s.includes('tat ca')) return 'all';
  if (s.includes('bong da') || s.includes('football') || s.includes('soccer') || s.includes('futsal') || s.includes('san bong')) {
    return 'football';
  }
  if (s.includes('cau long') || s.includes('badminton')) return 'badminton';
  if (s.includes('tennis') || s.includes('quan vot')) return 'tennis';
  if (s.includes('bong ro') || s.includes('basketball')) return 'basketball';
  if (s.includes('pickleball')) return 'pickleball';
  if (s.includes('bong chuyen') || s.includes('volleyball')) return 'volleyball';
  return s;
}

export function parseStringList(raw: any): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    const parsed = safeParseJson<any[]>(str, []);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item ?? '').trim()).filter(Boolean);
    }
  }
  return str
    .split(/[,;|]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function formatDateAsLocalParts(d: Date): ParsedLocalDateTime {
  const y = d.getFullYear();
  const m = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  const ss = pad2(d.getSeconds());
  const ms = pad3(d.getMilliseconds());
  return {
    sqlStr: `${y}-${m}-${day} ${hh}:${mm}:${ss}.${ms}`,
    isoLocal: `${y}-${m}-${day}T${hh}:${mm}:${ss}`,
    dateStr: `${y}-${m}-${day}`,
    epochMs: d.getTime(),
  };
}

/**
 * Chuyển đổi mọi định dạng ngày/giờ đầu vào (naive local ISO, UTC ISO có 'Z', offset '+07:00', hoặc YYYY-MM-DD)
 * về chuỗi giờ cục bộ của máy chủ SQL ('YYYY-MM-DD HH:mm:ss.SSS') để so khớp chính xác từng giây với SYSDATETIME().
 */
export function parseToLocalSqlDateTime(
  raw: string | Date | null | undefined,
  isEndOfDay = false,
): ParsedLocalDateTime | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return formatDateAsLocalParts(raw);
  }

  const str = String(raw).trim();
  if (!str) return null;

  // Date-only: YYYY-MM-DD
  const dateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const y = parseInt(dateOnly[1], 10);
    const mo = parseInt(dateOnly[2], 10) - 1;
    const da = parseInt(dateOnly[3], 10);
    const d = isEndOfDay ? new Date(y, mo, da, 23, 59, 59, 0) : new Date(y, mo, da, 0, 0, 0, 0);
    return Number.isNaN(d.getTime()) ? null : formatDateAsLocalParts(d);
  }

  // Naive local datetime (no timezone suffix 'Z' or '+/-HH:MM'): e.g. '2026-11-23T14:15:06' or '2026-11-23 14:15:06.123'
  const naiveMatch = str.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/,
  );
  if (naiveMatch) {
    const y = parseInt(naiveMatch[1], 10);
    const mo = parseInt(naiveMatch[2], 10) - 1;
    const da = parseInt(naiveMatch[3], 10);
    const hh = parseInt(naiveMatch[4], 10);
    const mi = parseInt(naiveMatch[5], 10);
    const ss = naiveMatch[6] ? parseInt(naiveMatch[6], 10) : 0;
    const msStr = naiveMatch[7] ? naiveMatch[7].slice(0, 3).padEnd(3, '0') : '000';
    const ms = parseInt(msStr, 10);
    const d = new Date(y, mo, da, hh, mi, ss, ms);
    return Number.isNaN(d.getTime()) ? null : formatDateAsLocalParts(d);
  }

  // Timezone-aware ISO string (has 'Z' or '+/-HH:MM'): convert instant to server local wall-clock time
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) return null;
  return formatDateAsLocalParts(parsed);
}

/**
 * Đọc cột DATETIME2 từ MSSQL (node-mssql/tedious mặc định đặt giá trị wall-clock vào các getter UTC)
 * trả về chuỗi ISO wall-clock 'YYYY-MM-DDTHH:mm:ss' nhất quán với SYSDATETIME().
 */
export function formatSqlDateTime(val: any): string | null {
  if (!val) return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const mo = pad2(val.getUTCMonth() + 1);
    const da = pad2(val.getUTCDate());
    const hh = pad2(val.getUTCHours());
    const mi = pad2(val.getUTCMinutes());
    const ss = pad2(val.getUTCSeconds());
    return `${y}-${mo}-${da}T${hh}:${mi}:${ss}`;
  }
  const s = String(val).trim();
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/);
  if (m) return `${m[1]}T${m[2]}`;
  return s;
}

const BRANCH_DISPLAY_NAME_MAP: Record<number, string> = {
  1: 'SPORTY Quận 1',
  2: 'SPORTY Quận 7',
  3: 'SPORTY Thủ Đức',
};

/**
 * Ánh xạ tên hiển thị chi nhánh nội bộ (không truy vấn chéo database Identity/Catalog)
 * - 1 -> 'SPORTY Quận 1', 2 -> 'SPORTY Quận 7', 3 -> 'SPORTY Thủ Đức'
 * - branchId === null -> 'Toàn hệ thống SPORTY'
 * - branchId không xác định -> null
 */
export function resolveBranchName(branchId?: number | null, explicitName?: string | null): string | null {
  const cleaned = typeof explicitName === 'string' ? explicitName.trim() : '';
  if (cleaned) return cleaned;
  if (branchId === null || branchId === undefined) {
    return 'Toàn hệ thống SPORTY';
  }
  const numId = Number(branchId);
  if (!Number.isFinite(numId)) return null;
  return BRANCH_DISPLAY_NAME_MAP[numId] ?? null;
}

function parseMinutes(hhmm: string): number | null {
  const norm = normalizeHourStr(hhmm);
  const m = norm.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function parseTimeWindows(raw?: string | null): Array<{ startMin: number; endMin: number }> {
  if (!raw) return [];
  const s = String(raw).trim();
  if (!s || /^all$/i.test(s) || /^tất cả$/i.test(s) || s === '00:00-24:00') return [];

  const windows: Array<{ startMin: number; endMin: number }> = [];
  for (const segment of s.split(/[,;]/)) {
    const match = segment.trim().match(/(\d{1,2}(?::\d{2})?)\s*[-–~to]+\s*(\d{1,2}(?::\d{2})?)/i);
    if (!match) continue;
    const startMin = parseMinutes(match[1]);
    const endRaw = match[2].trim();
    const endMin = /^24(?::00)?$/.test(endRaw) ? 24 * 60 : parseMinutes(endRaw);
    if (startMin !== null && endMin !== null && endMin > startMin) {
      windows.push({ startMin, endMin });
    }
  }
  return windows;
}

function isSlotInTimeWindows(startTime: string, windows: Array<{ startMin: number; endMin: number }>): boolean {
  if (!windows.length) return true;
  const slotMin = parseMinutes(startTime);
  if (slotMin === null) return false;
  return windows.some((w) => slotMin >= w.startMin && slotMin < w.endMin);
}

export const ALLOWED_CAMPAIGN_TYPES = [
  'PROMOTION',
  'TOURNAMENT',
  'COMPETITION',
  'EVENT',
  'ANNOUNCEMENT',
] as const;

export const ALLOWED_DISPLAY_MODES = ['LIVE', 'UPCOMING_TEASER'] as const;

export function normalizeCampaignType(raw?: any, fallback = 'PROMOTION'): string {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const upper = String(raw).trim().toUpperCase();
  if (!(ALLOWED_CAMPAIGN_TYPES as readonly string[]).includes(upper)) {
    throw new BadRequestException(
      `Loại chiến dịch (campaign_type) không hợp lệ: "${raw}". Chỉ chấp nhận: ${ALLOWED_CAMPAIGN_TYPES.join(', ')}!`,
    );
  }
  return upper;
}

export function normalizeDisplayMode(raw?: any, hasTeaserStartAt = false, fallback?: string): string {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (fallback) return fallback;
    return hasTeaserStartAt ? 'UPCOMING_TEASER' : 'LIVE';
  }
  const upper = String(raw).trim().toUpperCase();
  if (!(ALLOWED_DISPLAY_MODES as readonly string[]).includes(upper)) {
    throw new BadRequestException(
      `Chế độ hiển thị (display_mode) không hợp lệ: "${raw}". Chỉ chấp nhận: ${ALLOWED_DISPLAY_MODES.join(', ')}!`,
    );
  }
  return upper;
}

export function normalizePriority(raw?: any, fallback = 50): number {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const parsed = Math.round(Number(raw));
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(0, Math.min(1000, parsed));
}

export function parseEventMetadataSafe(raw: any): Record<string, any> | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return Object.keys(raw).length > 0 ? raw : null;
  }
  const str = String(raw).trim();
  if (!str) return null;
  try {
    const parsed = JSON.parse(str);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.keys(parsed).length > 0 ? parsed : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function normalizeEventMetadataInput(raw: any): {
  obj: Record<string, any> | null;
  json: string | null;
} {
  if (raw === null || raw === undefined || raw === '') {
    return { obj: null, json: null };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const keys = Object.keys(raw);
    if (keys.length === 0) return { obj: null, json: null };
    return { obj: raw, json: JSON.stringify(raw) };
  }
  if (typeof raw === 'string') {
    const str = raw.trim();
    if (!str) return { obj: null, json: null };
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const keys = Object.keys(parsed);
        if (keys.length === 0) return { obj: null, json: null };
        return { obj: parsed, json: JSON.stringify(parsed) };
      }
      throw new BadRequestException('event_metadata_json phải là một JSON object hợp lệ!');
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException(`event_metadata_json không đúng định dạng JSON: ${err.message}`);
    }
  }
  throw new BadRequestException('event_metadata phải là object hoặc chuỗi JSON object hợp lệ!');
}

export function normalizeAbWinnerVariant(raw?: any): 'A' | 'B' | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return null;
  }
  const upper = String(raw).trim().toUpperCase();
  if (upper === 'A' || upper === 'B') {
    return upper;
  }
  throw new BadRequestException(`ab_winner_variant không hợp lệ: "${raw}". Chỉ chấp nhận 'A', 'B' hoặc null!`);
}

export function parseAbVariantsSafe(raw: any): Record<string, any> | null {
  return parseEventMetadataSafe(raw);
}

export function normalizeAbVariantsInput(raw: any): {
  obj: Record<string, any> | null;
  json: string | null;
} {
  if (raw === null || raw === undefined || raw === '') {
    return { obj: null, json: null };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const keys = Object.keys(raw);
    if (keys.length === 0) return { obj: null, json: null };
    return { obj: raw, json: JSON.stringify(raw) };
  }
  if (typeof raw === 'string') {
    const str = raw.trim();
    if (!str) return { obj: null, json: null };
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const keys = Object.keys(parsed);
        if (keys.length === 0) return { obj: null, json: null };
        return { obj: parsed, json: JSON.stringify(parsed) };
      }
      throw new BadRequestException('ab_variants_json phải là một JSON object hợp lệ ({ A: ..., B: ... })!');
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException(`ab_variants_json không đúng định dạng JSON: ${err.message}`);
    }
  }
  throw new BadRequestException('ab_variants phải là object hoặc chuỗi JSON object hợp lệ!');
}

export function placementMatchesFilter(targetPlacements: string[], filterPlacement: string): boolean {
  const normFilter = String(filterPlacement || '').trim().toUpperCase();
  if (!normFilter) return true;
  if (normFilter === 'HOMEPAGE_HERO' || normFilter === 'HOMEPAGE_BANNER') {
    return targetPlacements.includes('HOMEPAGE_HERO') || targetPlacements.includes('HOMEPAGE_BANNER');
  }
  return targetPlacements.includes(normFilter);
}

export function computeDisplayStatus(params: {
  lifecycleStatus: string;
  isBeforeStart: boolean;
  isEndingSoon: boolean;
  usageLimit: number | null;
  remainingCount: number | null;
}): 'UPCOMING_TEASER' | 'URGENT' | 'ACTIVE' {
  const lifecycle = String(params.lifecycleStatus || 'ACTIVE').toUpperCase();
  if (params.isBeforeStart || lifecycle === 'SCHEDULED') {
    return 'UPCOMING_TEASER';
  }
  if (
    params.isEndingSoon ||
    (params.usageLimit !== null &&
      params.usageLimit > 0 &&
      params.remainingCount !== null &&
      params.remainingCount <= 3)
  ) {
    return 'URGENT';
  }
  return 'ACTIVE';
}

@Injectable()
export class PromotionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PromotionsService.name);
  private lifecycleTimer: NodeJS.Timeout | null = null;
  private activeSweepPromise: Promise<{ activated: any[]; expired: any[]; teasers: any[] }> | null = null;
  private lastSweepAtMs = 0;
  private schemaReady = false;
  private schemaInitPromise: Promise<void> | null = null;
  private readonly emittedTeaserKeys = new Set<string>();
  private readonly recentBranchCache = new Map<number, { branchId: number | null; expiresAt: number }>();

  constructor(
    private readonly courtStatusGateway: CourtStatusGateway,
    private readonly identityLoyaltyClient: IdentityLoyaltyClient,
  ) {}

  private inferBranchIdFromName(branchName?: string | null): number | null {
    const norm = stripDiacritics(String(branchName || ''));
    if (!norm) return null;
    if (norm.includes('quan 1') || norm.includes('q1') || norm.includes('q.1')) return 1;
    if (norm.includes('quan 7') || norm.includes('q7') || norm.includes('q.7')) return 2;
    if (norm.includes('thu duc')) return 3;
    if (norm.includes('go vap')) return 4;
    if (norm.includes('binh thanh')) return 5;
    const m = norm.match(/chi nhanh\s*#?(\d+)/);
    if (m) return parseInt(m[1], 10);
    return null;
  }

  private async getRecentPaidBookingBranchId(userId: number): Promise<number | null> {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid <= 0) return null;
    const now = Date.now();
    const cached = this.recentBranchCache.get(uid);
    if (cached && cached.expiresAt > now) {
      return cached.branchId;
    }
    try {
      const rows = await executeQuery(
        `
        SELECT TOP 1 branch_name, field_id
        FROM dbo.bookings WITH (NOLOCK)
        WHERE user_id = @userId
          AND (payment_status = 'paid' OR status = 'confirmed')
        ORDER BY COALESCE(paid_at, created_at) DESC, id DESC
        `,
        { userId: { type: sql.Int, value: uid } },
      );
      const branchId = rows.length ? this.inferBranchIdFromName(rows[0].branch_name) : null;
      this.recentBranchCache.set(uid, { branchId, expiresAt: now + 30_000 });
      return branchId;
    } catch {
      return null;
    }
  }

  private extractBannerSportKeys(banner: ActiveBannerItem): Set<string> {
    const keys = new Set<string>();
    const addRaw = (raw: any) => {
      if (!raw) return;
      if (Array.isArray(raw)) {
        raw.forEach((x) => addRaw(x));
        return;
      }
      const k = normalizeSportKey(String(raw));
      if (k && k !== 'all') keys.add(k);
    };

    for (const s of banner.sportTypes || []) {
      addRaw(s);
    }
    const meta = banner.eventMetadata || {};
    addRaw(meta.sport_type ?? meta.sportType ?? meta.sport ?? null);
    addRaw(meta.target_sports ?? meta.targetSports ?? null);

    // Quét thêm từ khóa bộ môn trong tiêu đề / mô tả banner (accent-insensitive)
    const haystack = stripDiacritics(
      `${banner.campaignTitle || ''} ${banner.bannerHeadline || ''} ${banner.bannerSubtext || ''}`,
    );
    if (haystack) {
      if (haystack.includes('cau long') || haystack.includes('badminton')) keys.add('badminton');
      if (
        haystack.includes('bong da') ||
        haystack.includes('football') ||
        haystack.includes('soccer') ||
        haystack.includes('futsal')
      ) {
        keys.add('football');
      }
      if (haystack.includes('pickleball')) keys.add('pickleball');
      if (haystack.includes('tennis') || haystack.includes('quan vot')) keys.add('tennis');
      if (haystack.includes('bong ro') || haystack.includes('basketball')) keys.add('basketball');
      if (haystack.includes('bong chuyen') || haystack.includes('volleyball')) keys.add('volleyball');
    }
    return keys;
  }

  /**
   * Tự động chạy migration idempotent Phase 4 (v2.0) cho bảng dbo.promotions một lần khi khởi động
   * để đảm bảo sporty_booking_db luôn nâng cấp sạch ngay cả khi service chạy độc lập.
   */
  async ensurePromotionsSchema(): Promise<void> {
    if (this.schemaReady) return;
    if (this.schemaInitPromise) return this.schemaInitPromise;

    this.schemaInitPromise = (async () => {
      try {
        await ensurePromotionsPhase4Schema();
        this.schemaReady = true;
        this.logger.log(
          '[PromotionsSchema] Đã xác minh & nâng cấp idempotent schema dbo.promotions (Phase 4 v2.0).',
        );
      } catch (err: any) {
        this.logger.warn(`[PromotionsSchema] Tự động migration tạm bỏ qua (sẽ thử lại): ${err.message}`);
      } finally {
        this.schemaInitPromise = null;
      }
    })();

    return this.schemaInitPromise;
  }

  private clearTeaserKeysForPromotion(promotionId: number): void {
    const prefix = `${promotionId}:`;
    for (const key of Array.from(this.emittedTeaserKeys)) {
      if (key.startsWith(prefix)) {
        this.emittedTeaserKeys.delete(key);
      }
    }
  }

  async onModuleInit() {
    await this.ensurePromotionsSchema();

    const rawInterval = parseInt(process.env.PROMO_SCHEDULER_INTERVAL_MS || '30000', 10);
    const intervalMs = Number.isFinite(rawInterval) && rawInterval >= 1000 ? rawInterval : 30000;

    // Quét lần đầu không chặn khởi động ứng dụng
    setTimeout(() => {
      this.runLifecycleSweep().catch((err) => {
        this.logger.warn(`[PromoScheduler] Quét khởi tạo tạm bỏ qua: ${err.message}`);
      });
    }, 1500);

    // Tiến trình nền 30s tự động phát teaser_start_at, chuyển SCHEDULED -> ACTIVE và ACTIVE -> EXPIRED + phát Socket.io
    this.lifecycleTimer = setInterval(() => {
      this.runLifecycleSweep().catch((err) => {
        this.logger.error(`[PromoScheduler] Lỗi quét vòng đời chiến dịch: ${err.message}`);
      });
    }, intervalMs);

    this.logger.log(`[PromoScheduler] Đã khởi động bộ quét vòng đời chiến dịch định kỳ mỗi ${intervalMs}ms.`);
  }

  onModuleDestroy() {
    if (this.lifecycleTimer) {
      clearInterval(this.lifecycleTimer);
      this.lifecycleTimer = null;
    }
  }

  /**
   * Quét vòng đời chiến dịch trên dbo.promotions trong 1 round-trip MSSQL (< 5ms):
   * - SCHEDULED -> ACTIVE khi SYSDATETIME() nằm trong [start_at, end_at] -> phát 'marketing:campaign_activated'
   * - ACTIVE/SCHEDULED -> EXPIRED (is_active = 0) khi SYSDATETIME() > end_at -> phát 'marketing:campaign_expired'
   * - SCHEDULED bước vào cửa sổ teaser_start_at .. start_at -> phát 'marketing:campaign_activated' (chống spam theo bộ nhớ)
   * Có thể gọi trực tiếp trước các truy vấn active-banners / validate để phản ánh tức thì ở cấp độ từng giây.
   */
  async runLifecycleSweep(): Promise<{ activated: any[]; expired: any[]; teasers: any[] }> {
    if (this.activeSweepPromise) {
      return this.activeSweepPromise;
    }

    const sweepPromise = (async () => {
      try {
        if (!this.schemaReady) {
          await this.ensurePromotionsSchema();
        }
        const pool = await getDbPool();
        const result: any = await pool.request().query(`
          UPDATE dbo.promotions
          SET lifecycle_status = 'ACTIVE',
              is_active = 1,
              updated_at = GETDATE()
          OUTPUT INSERTED.id, INSERTED.campaign_code, INSERTED.voucher_code, INSERTED.code,
                 INSERTED.campaign_type, INSERTED.display_mode, INSERTED.teaser_start_at,
                 INSERTED.campaign_title, INSERTED.banner_headline, INSERTED.branch_id,
                 INSERTED.poster_image_url, INSERTED.banner_wide_url, INSERTED.cta_label, INSERTED.cta_url,
                 INSERTED.priority, INSERTED.event_metadata_json, INSERTED.target_placements_json,
                 INSERTED.discount_percent, INSERTED.discount_percentage,
                 INSERTED.usage_limit, INSERTED.used_count,
                 INSERTED.start_at, INSERTED.end_at,
                 INSERTED.created_at, INSERTED.synced_at,
                 CASE WHEN INSERTED.end_at IS NOT NULL AND INSERTED.end_at <= DATEADD(HOUR, 24, SYSDATETIME()) THEN 1 ELSE 0 END AS is_ending_soon
          WHERE lifecycle_status = 'SCHEDULED'
            AND is_active = 1
            AND start_at IS NOT NULL
            AND end_at IS NOT NULL
            AND SYSDATETIME() >= start_at
            AND SYSDATETIME() <= end_at;

          UPDATE dbo.promotions
          SET lifecycle_status = 'EXPIRED',
              is_active = 0,
              updated_at = GETDATE()
          OUTPUT INSERTED.id, INSERTED.campaign_code, INSERTED.voucher_code, INSERTED.code,
                 INSERTED.campaign_type, INSERTED.display_mode, INSERTED.teaser_start_at,
                 INSERTED.campaign_title, INSERTED.banner_headline, INSERTED.branch_id,
                 INSERTED.poster_image_url, INSERTED.banner_wide_url, INSERTED.cta_label, INSERTED.cta_url,
                 INSERTED.priority, INSERTED.event_metadata_json, INSERTED.target_placements_json,
                 INSERTED.discount_percent, INSERTED.discount_percentage, INSERTED.start_at, INSERTED.end_at,
                 INSERTED.created_at, INSERTED.synced_at
          WHERE lifecycle_status IN ('ACTIVE', 'SCHEDULED')
            AND end_at IS NOT NULL
            AND SYSDATETIME() > end_at;

          SELECT
            id, campaign_code, voucher_code, code,
            ISNULL(campaign_type, 'PROMOTION') AS campaign_type,
            ISNULL(display_mode, 'LIVE') AS display_mode,
            teaser_start_at, campaign_title, banner_headline, branch_id,
            poster_image_url, banner_wide_url, cta_label, cta_url,
            ISNULL(priority, 50) AS priority,
            event_metadata_json, target_placements_json,
            discount_percent, discount_percentage,
            usage_limit, ISNULL(used_count, 0) AS used_count,
            start_at, end_at, created_at, synced_at
          FROM dbo.promotions
          WHERE lifecycle_status = 'SCHEDULED'
            AND is_active = 1
            AND (ISNULL(display_mode, 'LIVE') = 'UPCOMING_TEASER' OR teaser_start_at IS NOT NULL)
            AND teaser_start_at IS NOT NULL
            AND start_at IS NOT NULL
            AND (end_at IS NULL OR SYSDATETIME() <= end_at)
            AND SYSDATETIME() >= teaser_start_at
            AND SYSDATETIME() < start_at;
        `);

        const recordsets = Array.isArray(result?.recordsets) ? result.recordsets : [];
        const activated: any[] = recordsets[0] || [];
        const expired: any[] = recordsets[1] || [];
        const teaserRows: any[] = recordsets[2] || [];
        const newlyEnteredTeasers: any[] = [];
        const nowIso = new Date().toISOString();

        for (const row of activated) {
          const promoId = Number(row.id);
          this.clearTeaserKeysForPromotion(promoId);
          const rowBranchId = row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null;
          const createdAt = formatSqlDateTime(row.created_at);
          const syncedAt = formatSqlDateTime(row.synced_at);
          const teaserStartAt = formatSqlDateTime(row.teaser_start_at);
          const usageLimit = row.usage_limit !== null && row.usage_limit !== undefined ? Number(row.usage_limit) : null;
          const usedCount = Number(row.used_count || 0);
          const remainingCount = usageLimit && usageLimit > 0 ? Math.max(0, usageLimit - usedCount) : null;
          const displayStatus = computeDisplayStatus({
            lifecycleStatus: 'ACTIVE',
            isBeforeStart: false,
            isEndingSoon: Boolean(row.is_ending_soon),
            usageLimit,
            remainingCount,
          });
          const campaignType = String(row.campaign_type || 'PROMOTION').toUpperCase();
          const displayMode = String(row.display_mode || 'LIVE').toUpperCase();
          const eventMetadata = parseEventMetadataSafe(row.event_metadata_json);
          const targetPlacements = parseStringList(row.target_placements_json).map((p) => p.toUpperCase());

          this.courtStatusGateway.broadcastCampaignActivated({
            promotionId: promoId,
            campaignCode: row.campaign_code || null,
            campaignTitle: row.campaign_title || null,
            bannerHeadline: row.banner_headline || null,
            voucherCode: row.voucher_code || row.code,
            branchId: rowBranchId,
            branchName: resolveBranchName(rowBranchId, row.branch_name),
            campaignType,
            campaign_type: campaignType,
            displayMode,
            display_mode: displayMode,
            displayStatus,
            display_status: displayStatus,
            teaserStartAt,
            teaser_start_at: teaserStartAt,
            posterImageUrl: row.poster_image_url || null,
            poster_image_url: row.poster_image_url || null,
            bannerWideUrl: row.banner_wide_url || null,
            banner_wide_url: row.banner_wide_url || null,
            ctaLabel: row.cta_label || null,
            cta_label: row.cta_label || null,
            ctaUrl: row.cta_url || null,
            cta_url: row.cta_url || null,
            priority: Number(row.priority ?? 50),
            eventMetadata,
            event_metadata: eventMetadata,
            targetPlacements,
            target_placements: targetPlacements,
            discountPercent: Number(row.discount_percent ?? row.discount_percentage ?? 0),
            lifecycleStatus: 'ACTIVE',
            startAt: formatSqlDateTime(row.start_at),
            endAt: formatSqlDateTime(row.end_at),
            createdAt,
            created_at: createdAt,
            syncedAt,
            synced_at: syncedAt,
            action: 'activate',
            timestamp: nowIso,
          });
        }

        for (const row of teaserRows) {
          const promoId = Number(row.id);
          const teaserStartAt = formatSqlDateTime(row.teaser_start_at);
          const startAt = formatSqlDateTime(row.start_at);
          const teaserKey = `${promoId}:${teaserStartAt || ''}:${startAt || ''}`;
          if (this.emittedTeaserKeys.has(teaserKey)) {
            continue;
          }
          this.emittedTeaserKeys.add(teaserKey);
          newlyEnteredTeasers.push(row);

          const rowBranchId = row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null;
          const createdAt = formatSqlDateTime(row.created_at);
          const syncedAt = formatSqlDateTime(row.synced_at);
          const campaignType = String(row.campaign_type || 'PROMOTION').toUpperCase();
          const displayMode = String(row.display_mode || 'UPCOMING_TEASER').toUpperCase();
          const eventMetadata = parseEventMetadataSafe(row.event_metadata_json);
          const targetPlacements = parseStringList(row.target_placements_json).map((p) => p.toUpperCase());

          this.courtStatusGateway.broadcastCampaignActivated({
            promotionId: promoId,
            campaignCode: row.campaign_code || null,
            campaignTitle: row.campaign_title || null,
            bannerHeadline: row.banner_headline || null,
            voucherCode: row.voucher_code || row.code,
            branchId: rowBranchId,
            branchName: resolveBranchName(rowBranchId, row.branch_name),
            campaignType,
            campaign_type: campaignType,
            displayMode,
            display_mode: displayMode,
            displayStatus: 'UPCOMING_TEASER',
            display_status: 'UPCOMING_TEASER',
            teaserStartAt,
            teaser_start_at: teaserStartAt,
            posterImageUrl: row.poster_image_url || null,
            poster_image_url: row.poster_image_url || null,
            bannerWideUrl: row.banner_wide_url || null,
            banner_wide_url: row.banner_wide_url || null,
            ctaLabel: row.cta_label || null,
            cta_label: row.cta_label || null,
            ctaUrl: row.cta_url || null,
            cta_url: row.cta_url || null,
            priority: Number(row.priority ?? 50),
            eventMetadata,
            event_metadata: eventMetadata,
            targetPlacements,
            target_placements: targetPlacements,
            discountPercent: Number(row.discount_percent ?? row.discount_percentage ?? 0),
            lifecycleStatus: 'SCHEDULED',
            startAt,
            endAt: formatSqlDateTime(row.end_at),
            createdAt,
            created_at: createdAt,
            syncedAt,
            synced_at: syncedAt,
            action: 'teaser_activate',
            timestamp: nowIso,
          });
        }

        for (const row of expired) {
          const promoId = Number(row.id);
          this.clearTeaserKeysForPromotion(promoId);
          const rowBranchId = row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null;
          const createdAt = formatSqlDateTime(row.created_at);
          const syncedAt = formatSqlDateTime(row.synced_at);
          const campaignType = String(row.campaign_type || 'PROMOTION').toUpperCase();
          this.courtStatusGateway.broadcastCampaignExpired({
            promotionId: promoId,
            campaignCode: row.campaign_code || null,
            campaignTitle: row.campaign_title || null,
            bannerHeadline: row.banner_headline || null,
            voucherCode: row.voucher_code || row.code,
            branchId: rowBranchId,
            branchName: resolveBranchName(rowBranchId, row.branch_name),
            campaignType,
            campaign_type: campaignType,
            discountPercent: Number(row.discount_percent ?? row.discount_percentage ?? 0),
            lifecycleStatus: 'EXPIRED',
            startAt: formatSqlDateTime(row.start_at),
            endAt: formatSqlDateTime(row.end_at),
            createdAt,
            created_at: createdAt,
            syncedAt,
            synced_at: syncedAt,
            action: 'expire',
            timestamp: nowIso,
          });
        }

        if (activated.length > 0 || expired.length > 0 || newlyEnteredTeasers.length > 0) {
          this.logger.log(
            `[PromoScheduler] Chuyển trạng thái tức thì: activated=${activated.length}, teasers=${newlyEnteredTeasers.length}, expired=${expired.length}`,
          );
        }

        this.lastSweepAtMs = Date.now();
        return { activated, expired, teasers: newlyEnteredTeasers };
      } catch (err: any) {
        this.logger.warn(`[PromoScheduler] Sweep lỗi nhẹ: ${err.message}`);
        return { activated: [], expired: [], teasers: [] };
      } finally {
        this.activeSweepPromise = null;
      }
    })();

    this.activeSweepPromise = sweepPromise;
    return sweepPromise;
  }

  /**
   * [PUBLIC < 25ms, ZERO gọi Port 5004] Lấy danh sách banner chiến dịch đang ACTIVE hoặc UPCOMING_TEASER trên sporty_booking_db
   * Thực thi 1 round-trip SELECT duy nhất (cùng bộ lọc thời gian SYSDATETIME() chính xác tới từng giây)
   * và xếp hạng cá nhân hóa theo bộ môn yêu thích (+40), chi nhánh quen thuộc (+20), URGENT/LOW_SLOTS (+15)
   * với 30s TTL in-memory cache để luôn giữ độ trễ < 25ms. Khách vãng lai giữ nguyên thứ tự Phase 1-3!
   */
  async getActiveBanners(filters?: {
    branchId?: number | string | null;
    sportType?: string | null;
    placement?: string | null;
    userId?: number | string | null;
    favoriteSports?: string | string[] | null;
    preferredBranchId?: number | string | null;
  }) {
    if (!this.schemaReady) {
      await this.ensurePromotionsSchema();
    }

    // Kích hoạt quét vòng đời nền không chặn để giữ response latency < 10ms (mục tiêu < 25ms qua Gateway)
    if (Date.now() - this.lastSweepAtMs >= 2000 && !this.activeSweepPromise) {
      this.runLifecycleSweep().catch((err) => {
        this.logger.warn(`[PromoScheduler] Quét nền từ active-banners lỗi nhẹ: ${err.message}`);
      });
    }

    const parsedUserId =
      filters?.userId !== undefined &&
      filters?.userId !== null &&
      String(filters.userId).trim() !== '' &&
      Number.isSafeInteger(Number(filters.userId)) &&
      Number(filters.userId) > 0
        ? Number(filters.userId)
        : null;

    const explicitFavSports = parseStringList(filters?.favoriteSports);
    const explicitPrefBranchId =
      filters?.preferredBranchId !== undefined &&
      filters?.preferredBranchId !== null &&
      String(filters.preferredBranchId).trim() !== '' &&
      Number.isFinite(Number(filters.preferredBranchId))
        ? Number(filters.preferredBranchId)
        : null;

    // Chạy song song truy vấn SQL banners & tra cứu hồ sơ cá nhân hóa (có 30s cache -> ~0ms khi warm)
    const needIdentityFetch = parsedUserId !== null && (explicitFavSports.length === 0 || explicitPrefBranchId === null);

    const [rows, identityProfile] = await Promise.all([
      executeQuery(`
      SELECT
        id, code, campaign_code, voucher_code,
        ISNULL(campaign_type, 'PROMOTION') AS campaign_type,
        ISNULL(display_mode, 'LIVE') AS display_mode,
        teaser_start_at,
        campaign_title, description,
        banner_headline, banner_subtext, social_post_content,
        poster_image_url, banner_wide_url,
        cta_label, cta_url,
        ISNULL(priority, 50) AS priority,
        event_metadata_json,
        ISNULL(ab_test_enabled, 0) AS ab_test_enabled,
        ab_variants_json,
        ab_winner_variant,
        target_placements_json, branch_id, sport_types_json, applicable_time_window,
        play_date_from, play_date_to, start_at, end_at, start_date, end_date,
        discount_percent, discount_percentage, max_discount_amount, max_discount,
        price_floor_pct, allow_floor_override, bonus_perks_json,
        usage_limit, ISNULL(used_count, 0) AS used_count,
        ISNULL(revenue_generated, 0) AS revenue_generated,
        lifecycle_status, approved_by, created_at, synced_at,
        CASE
          WHEN start_at IS NOT NULL AND SYSDATETIME() < start_at THEN 1
          ELSE 0
        END AS is_before_start,
        CASE
          WHEN end_at IS NOT NULL AND end_at <= DATEADD(HOUR, 24, SYSDATETIME()) THEN 1
          ELSE 0
        END AS is_ending_soon
      FROM dbo.promotions
      WHERE is_active = 1
        AND ISNULL(discount_mode, 'PERCENTAGE') <> 'COURT_CREDIT'
        AND bound_user_id IS NULL
        AND bound_phone IS NULL
        AND (
          (
            lifecycle_status IN ('ACTIVE', 'SCHEDULED')
            AND start_at IS NOT NULL
            AND end_at IS NOT NULL
            AND SYSDATETIME() >= start_at
            AND SYSDATETIME() <= end_at
            AND (usage_limit IS NULL OR usage_limit <= 0 OR ISNULL(used_count, 0) < usage_limit)
          )
          OR (
            lifecycle_status = 'SCHEDULED'
            AND (ISNULL(display_mode, 'LIVE') = 'UPCOMING_TEASER' OR teaser_start_at IS NOT NULL)
            AND teaser_start_at IS NOT NULL
            AND start_at IS NOT NULL
            AND (end_at IS NULL OR SYSDATETIME() <= end_at)
            AND SYSDATETIME() >= teaser_start_at
            AND SYSDATETIME() < start_at
            AND (usage_limit IS NULL OR usage_limit <= 0 OR ISNULL(used_count, 0) < usage_limit)
          )
        )
        AND (
          campaign_code IS NOT NULL
          OR banner_headline IS NOT NULL
          OR poster_image_url IS NOT NULL
          OR banner_wide_url IS NOT NULL
          OR ISNULL(campaign_type, 'PROMOTION') <> 'PROMOTION'
        )
      ORDER BY ISNULL(priority, 50) DESC, end_at ASC, COALESCE(synced_at, created_at) DESC, id DESC
    `),
      needIdentityFetch
        ? this.identityLoyaltyClient.getUserLoyaltyProfile(parsedUserId!, { timeoutMs: 1200 }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const filterBranchId =
      filters?.branchId !== undefined && filters?.branchId !== null && String(filters.branchId).trim() !== ''
        ? parseInt(String(filters.branchId), 10)
        : null;
    const filterSportKey = filters?.sportType ? normalizeSportKey(filters.sportType) : '';
    const filterPlacement = filters?.placement ? String(filters.placement).trim().toUpperCase() : '';

    const banners: ActiveBannerItem[] = [];
    for (const row of rows) {
      const rowBranchId = row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null;
      if (filterBranchId !== null && Number.isFinite(filterBranchId) && rowBranchId !== null && rowBranchId !== filterBranchId) {
        continue;
      }

      const sportTypes = parseStringList(row.sport_types_json);
      if (filterSportKey && filterSportKey !== 'all' && sportTypes.length > 0) {
        const normalizedRowSports = sportTypes.map((s) => normalizeSportKey(s));
        if (!normalizedRowSports.includes('all') && !normalizedRowSports.includes(filterSportKey)) {
          continue;
        }
      }

      const parsedPlacements = parseStringList(row.target_placements_json).map((p) => p.toUpperCase());
      const targetPlacements = parsedPlacements.length > 0 ? parsedPlacements : ['HOMEPAGE_BANNER', 'COURT_GRID'];
      if (filterPlacement && !placementMatchesFilter(targetPlacements, filterPlacement)) {
        continue;
      }

      const bonusPerks = parseStringList(row.bonus_perks_json);
      const usageLimit = row.usage_limit !== null && row.usage_limit !== undefined ? Number(row.usage_limit) : null;
      const usedCount = Number(row.used_count || 0);
      const remainingCount = usageLimit && usageLimit > 0 ? Math.max(0, usageLimit - usedCount) : null;
      const voucherCode = String(row.voucher_code || row.code || '').trim().toUpperCase();
      const branchName = resolveBranchName(rowBranchId, row.branch_name);
      const createdAt = formatSqlDateTime(row.created_at);
      const syncedAt = formatSqlDateTime(row.synced_at);
      const teaserStartAt = formatSqlDateTime(row.teaser_start_at);
      const startAt = formatSqlDateTime(row.start_at);
      const endAt = formatSqlDateTime(row.end_at);
      const playDateFrom = row.play_date_from ? formatDbDate(row.play_date_from) : null;
      const playDateTo = row.play_date_to ? formatDbDate(row.play_date_to) : null;
      const campaignType = String(row.campaign_type || 'PROMOTION').toUpperCase();
      const displayMode = String(row.display_mode || (teaserStartAt ? 'UPCOMING_TEASER' : 'LIVE')).toUpperCase();
      const isBeforeStart = Boolean(row.is_before_start);
      const rawLifecycle = String(row.lifecycle_status || 'ACTIVE').toUpperCase();
      const lifecycleStatus = !isBeforeStart && rawLifecycle === 'SCHEDULED' ? 'ACTIVE' : rawLifecycle;
      const displayStatus = computeDisplayStatus({
        lifecycleStatus,
        isBeforeStart,
        isEndingSoon: Boolean(row.is_ending_soon),
        usageLimit,
        remainingCount,
      });
      const eventMetadata = parseEventMetadataSafe(row.event_metadata_json);
      const eventMetadataJson = eventMetadata ? JSON.stringify(eventMetadata) : null;
      const abTestEnabled = Boolean(row.ab_test_enabled);
      const abVariants = parseAbVariantsSafe(row.ab_variants_json);
      const abWinnerVariant = row.ab_winner_variant ? String(row.ab_winner_variant).trim().toUpperCase() : null;
      const discountPercent = Number(row.discount_percent ?? row.discount_percentage ?? 0);
      const maxDiscountAmount =
        row.max_discount_amount !== null && row.max_discount_amount !== undefined
          ? Number(row.max_discount_amount)
          : row.max_discount !== null && row.max_discount !== undefined
            ? Number(row.max_discount)
            : null;
      const priceFloorPct =
        row.price_floor_pct !== null && row.price_floor_pct !== undefined ? Number(row.price_floor_pct) : 60;
      const allowFloorOverride = Boolean(row.allow_floor_override);
      const campaignTitle = row.campaign_title || row.description || voucherCode;
      const bannerHeadline = row.banner_headline || row.campaign_title || row.description || voucherCode;
      const bannerSubtext = row.banner_subtext || '';
      const socialPostContent = row.social_post_content || '';
      const posterImageUrl = row.poster_image_url || null;
      const bannerWideUrl = row.banner_wide_url || null;
      const videoUrl =
        String(eventMetadata?.video_url ?? eventMetadata?.videoUrl ?? '').trim() || null;
      const promoVideoUrl =
        String(
          eventMetadata?.promo_video_url ??
            eventMetadata?.promoVideoUrl ??
            eventMetadata?.trailer_url ??
            eventMetadata?.trailerUrl ??
            '',
        ).trim() || null;
      const ctaLabel = row.cta_label || null;
      const ctaUrl = row.cta_url || null;
      const priority = Number(row.priority ?? 50);
      const revenueGenerated = Number(row.revenue_generated || 0);
      const approvedBy = row.approved_by || null;
      const applicableTimeWindow = row.applicable_time_window || null;

      banners.push({
        id: Number(row.id),
        promotionId: Number(row.id),
        campaignCode: row.campaign_code || null,
        campaign_code: row.campaign_code || null,
        voucherCode,
        voucher_code: voucherCode,
        campaignType,
        campaign_type: campaignType,
        displayMode,
        display_mode: displayMode,
        displayStatus,
        display_status: displayStatus,
        campaignTitle,
        campaign_title: campaignTitle,
        bannerHeadline,
        banner_headline: bannerHeadline,
        bannerSubtext,
        banner_subtext: bannerSubtext,
        socialPostContent,
        social_post_content: socialPostContent,
        posterImageUrl,
        poster_image_url: posterImageUrl,
        bannerWideUrl,
        banner_wide_url: bannerWideUrl,
        videoUrl,
        video_url: videoUrl,
        promoVideoUrl,
        promo_video_url: promoVideoUrl,
        ctaLabel,
        cta_label: ctaLabel,
        ctaUrl,
        cta_url: ctaUrl,
        priority,
        eventMetadata,
        event_metadata: eventMetadata,
        eventMetadataJson,
        event_metadata_json: eventMetadataJson,
        abTestEnabled,
        ab_test_enabled: abTestEnabled,
        abVariants,
        ab_variants: abVariants,
        abWinnerVariant,
        ab_winner_variant: abWinnerVariant,
        targetPlacements,
        target_placements: targetPlacements,
        branchId: rowBranchId,
        branch_id: rowBranchId,
        branchName,
        branch_name: branchName,
        sportTypes,
        sport_types: sportTypes,
        applicableTimeWindow,
        applicable_time_window: applicableTimeWindow,
        playDateFrom,
        play_date_from: playDateFrom,
        playDateTo,
        play_date_to: playDateTo,
        teaserStartAt,
        teaser_start_at: teaserStartAt,
        startAt,
        start_at: startAt,
        endAt,
        end_at: endAt,
        discountPercent,
        discount_percent: discountPercent,
        maxDiscountAmount,
        max_discount_amount: maxDiscountAmount,
        priceFloorPct,
        price_floor_pct: priceFloorPct,
        allowFloorOverride,
        allow_floor_override: allowFloorOverride,
        bonusPerks,
        bonus_perks: bonusPerks,
        usageLimit,
        usage_limit: usageLimit,
        usedCount,
        used_count: usedCount,
        remainingCount,
        remaining_count: remainingCount,
        revenueGenerated,
        revenue_generated: revenueGenerated,
        lifecycleStatus,
        lifecycle_status: lifecycleStatus,
        approvedBy,
        approved_by: approvedBy,
        createdAt,
        created_at: createdAt,
        syncedAt,
        synced_at: syncedAt,
        isPersonalizedMatch: false,
        is_personalized_match: false,
        personalizationReason: null,
        personalization_reason: null,
        personalizationScore: 0,
        personalization_score: 0,
      });
    }

    // === Phase 4 Personalized Ranking (< 25ms): Khách vãng lai giữ nguyên thứ tự Phase 1–3! ===
    const mergedFavRaw =
      explicitFavSports.length > 0
        ? explicitFavSports
        : identityProfile?.favorite_sports_list || [];
    const normalizedFavSportKeys = new Set<string>(
      mergedFavRaw
        .map((s) => normalizeSportKey(String(s)))
        .filter((k) => Boolean(k) && k !== 'all'),
    );

    let resolvedPrefBranchId =
      explicitPrefBranchId !== null
        ? explicitPrefBranchId
        : identityProfile?.preferred_branch_id ?? null;

    if (resolvedPrefBranchId === null && parsedUserId !== null) {
      resolvedPrefBranchId = await this.getRecentPaidBookingBranchId(parsedUserId);
    }

    const hasPersonalizationSignals =
      normalizedFavSportKeys.size > 0 || resolvedPrefBranchId !== null;

    if (hasPersonalizationSignals && banners.length > 0) {
      const indexed = banners.map((b, originalIdx) => {
        const bannerSportKeys = this.extractBannerSportKeys(b);
        let matchedSport = false;
        for (const fav of normalizedFavSportKeys) {
          if (bannerSportKeys.has(fav)) {
            matchedSport = true;
            break;
          }
        }

        const matchedBranch =
          resolvedPrefBranchId !== null &&
          b.branchId !== null &&
          Number(b.branchId) === Number(resolvedPrefBranchId);

        const metaRemaining =
          b.eventMetadata?.remaining_slots !== undefined && b.eventMetadata?.remaining_slots !== null
            ? Number(b.eventMetadata.remaining_slots)
            : null;
        const isUrgentOrLowSlots =
          b.displayStatus === 'URGENT' ||
          (b.remainingCount !== null && b.remainingCount > 0 && b.remainingCount <= 3) ||
          (metaRemaining !== null && Number.isFinite(metaRemaining) && metaRemaining > 0 && metaRemaining <= 2);

        let score = 0;
        if (matchedSport) score += 40;
        if (matchedBranch) score += 20;
        if (isUrgentOrLowSlots) score += 15;

        const isMatch = matchedSport || matchedBranch;
        let reason: string | null = null;
        if (matchedSport) {
          reason = '🎯 Dành riêng cho môn bạn yêu thích';
        } else if (matchedBranch) {
          reason = '📍 Dành riêng cho chi nhánh quen thuộc của bạn';
        }

        b.isPersonalizedMatch = isMatch;
        b.is_personalized_match = isMatch;
        b.personalizationReason = reason;
        b.personalization_reason = reason;
        b.personalizationScore = score;
        b.personalization_score = score;

        return { banner: b, score, priority: Number(b.priority ?? 50), originalIdx };
      });

      indexed.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.priority !== a.priority) return b.priority - a.priority;
        return a.originalIdx - b.originalIdx;
      });

      const ranked = indexed.map((x) => x.banner);
      return {
        success: true,
        personalized: true,
        count: ranked.length,
        banners: ranked,
        data: ranked,
      };
    }

    return {
      success: true,
      personalized: false,
      count: banners.length,
      banners,
      data: banners,
    };
  }

  /**
   * Lấy danh sách khuyến mãi đang hoạt động và còn lượt sử dụng (GET /api/promotions & GET /api/promotions/available)
   * BẢO VỆ NGHIÊM NGẶT: Chỉ trả về chiến dịch loại PROMOTION có discount > 0 và lifecycle_status = ACTIVE.
   * Các chiến dịch TOURNAMENT / COMPETITION / EVENT / ANNOUNCEMENT (0% hoặc phi khuyến mãi) tuyệt đối không lọt vào checkout voucher.
   */
  async getAllActivePromotions() {
    await this.runLifecycleSweep();

    const list = await executeQuery(`
      SELECT id, code, description, discount_percentage, max_discount,
             ISNULL(min_order_amount, 0) AS min_order_amount,
             usage_limit, ISNULL(used_count, 0) AS used_count,
             ISNULL(revenue_generated, 0) AS revenue_generated,
             start_date, end_date, is_active,
             campaign_code, voucher_code,
             ISNULL(campaign_type, 'PROMOTION') AS campaign_type,
             ISNULL(display_mode, 'LIVE') AS display_mode,
             teaser_start_at,
             campaign_title, banner_headline, banner_subtext,
             poster_image_url, banner_wide_url, cta_label, cta_url,
             ISNULL(priority, 50) AS priority,
             event_metadata_json,
             target_placements_json, branch_id, sport_types_json,
             applicable_time_window, play_date_from, play_date_to, start_at, end_at,
             discount_percent, max_discount_amount, price_floor_pct, allow_floor_override,
             bonus_perks_json, lifecycle_status, approved_by, synced_at
      FROM dbo.promotions
      WHERE is_active = 1
        AND ISNULL(discount_mode, 'PERCENTAGE') <> 'COURT_CREDIT'
        AND bound_user_id IS NULL
        AND bound_phone IS NULL
        AND ISNULL(campaign_type, 'PROMOTION') = 'PROMOTION'
        AND ISNULL(discount_percent, discount_percentage) > 0
        AND ISNULL(lifecycle_status, 'ACTIVE') = 'ACTIVE'
        AND (
          (start_at IS NOT NULL AND end_at IS NOT NULL AND SYSDATETIME() >= start_at AND SYSDATETIME() <= end_at)
          OR (start_at IS NULL AND start_date <= CAST(GETDATE() AS DATE) AND end_date >= CAST(GETDATE() AS DATE))
        )
        AND (usage_limit IS NULL OR usage_limit <= 0 OR ISNULL(used_count, 0) < usage_limit)
      ORDER BY ISNULL(discount_percent, discount_percentage) DESC, id DESC
    `);

    const formatted = list.map((p: any) => {
      const bonusPerks = parseStringList(p.bonus_perks_json);
      const sportTypes = parseStringList(p.sport_types_json);
      const targetPlacements = parseStringList(p.target_placements_json);
      const eventMetadata = parseEventMetadataSafe(p.event_metadata_json);
      return {
        ...p,
        remaining_count:
          p.usage_limit && Number(p.usage_limit) > 0
            ? Math.max(0, Number(p.usage_limit) - Number(p.used_count || 0))
            : null,
        campaignCode: p.campaign_code || null,
        voucherCode: p.voucher_code || p.code,
        campaignType: String(p.campaign_type || 'PROMOTION').toUpperCase(),
        displayMode: String(p.display_mode || 'LIVE').toUpperCase(),
        teaserStartAt: formatSqlDateTime(p.teaser_start_at),
        campaignTitle: p.campaign_title || p.description || p.code,
        bannerHeadline: p.banner_headline || null,
        bannerSubtext: p.banner_subtext || null,
        posterImageUrl: p.poster_image_url || null,
        bannerWideUrl: p.banner_wide_url || null,
        ctaLabel: p.cta_label || null,
        ctaUrl: p.cta_url || null,
        priority: Number(p.priority ?? 50),
        eventMetadata,
        targetPlacements,
        branchId: p.branch_id !== null && p.branch_id !== undefined ? Number(p.branch_id) : null,
        sportTypes,
        applicableTimeWindow: p.applicable_time_window || null,
        playDateFrom: p.play_date_from ? formatDbDate(p.play_date_from) : null,
        playDateTo: p.play_date_to ? formatDbDate(p.play_date_to) : null,
        startAt: formatSqlDateTime(p.start_at),
        endAt: formatSqlDateTime(p.end_at),
        discountPercent: Number(p.discount_percent ?? p.discount_percentage ?? 0),
        maxDiscountAmount:
          p.max_discount_amount !== null && p.max_discount_amount !== undefined
            ? Number(p.max_discount_amount)
            : p.max_discount !== null && p.max_discount !== undefined
              ? Number(p.max_discount)
              : null,
        priceFloorPct: p.price_floor_pct !== null && p.price_floor_pct !== undefined ? Number(p.price_floor_pct) : 60,
        allowFloorOverride: Boolean(p.allow_floor_override),
        bonusPerks,
        lifecycleStatus: p.lifecycle_status || 'ACTIVE',
      };
    });

    return { success: true, count: formatted.length, data: formatted };
  }

  /**
   * Lấy toàn bộ khuyến mãi & chiến dịch cho Quản trị viên (Admin Dashboard)
   */
  async getAllAdminPromotions() {
    await this.runLifecycleSweep();

    const list = await executeQuery(`
      SELECT id, code, description, discount_percentage, max_discount,
             ISNULL(min_order_amount, 0) AS min_order_amount,
             usage_limit, ISNULL(used_count, 0) AS used_count,
             ISNULL(revenue_generated, 0) AS revenue_generated,
             start_date, end_date, is_active, created_at, updated_at,
             campaign_code, voucher_code,
             ISNULL(campaign_type, 'PROMOTION') AS campaign_type,
             ISNULL(display_mode, 'LIVE') AS display_mode,
             teaser_start_at,
             campaign_title, banner_headline, banner_subtext,
             poster_image_url, banner_wide_url, cta_label, cta_url,
             ISNULL(priority, 50) AS priority,
             event_metadata_json,
             ISNULL(ab_test_enabled, 0) AS ab_test_enabled,
             ab_variants_json,
             ab_winner_variant,
             target_placements_json, branch_id, sport_types_json,
             applicable_time_window, play_date_from, play_date_to, start_at, end_at,
             discount_percent, max_discount_amount, price_floor_pct, allow_floor_override,
             bonus_perks_json, lifecycle_status, approved_by, synced_at
      FROM dbo.promotions
      ORDER BY id DESC
    `);

    const formatted = list.map((p: any) => {
      const eventMetadata = parseEventMetadataSafe(p.event_metadata_json);
      const abTestEnabled = Boolean(p.ab_test_enabled);
      const abVariants = parseAbVariantsSafe(p.ab_variants_json);
      const abWinnerVariant = p.ab_winner_variant ? String(p.ab_winner_variant).trim().toUpperCase() : null;
      return {
        ...p,
        remaining_count:
          p.usage_limit && Number(p.usage_limit) > 0
            ? Math.max(0, Number(p.usage_limit) - Number(p.used_count || 0))
            : null,
        campaignType: String(p.campaign_type || 'PROMOTION').toUpperCase(),
        displayMode: String(p.display_mode || 'LIVE').toUpperCase(),
        teaserStartAt: formatSqlDateTime(p.teaser_start_at),
        posterImageUrl: p.poster_image_url || null,
        bannerWideUrl: p.banner_wide_url || null,
        ctaLabel: p.cta_label || null,
        ctaUrl: p.cta_url || null,
        priority: Number(p.priority ?? 50),
        eventMetadata,
        abTestEnabled,
        ab_test_enabled: abTestEnabled,
        abVariants,
        ab_variants: abVariants,
        abWinnerVariant,
        ab_winner_variant: abWinnerVariant,
        discountPercent: Number(p.discount_percent ?? p.discount_percentage ?? 0),
        bonusPerks: parseStringList(p.bonus_perks_json),
        sportTypes: parseStringList(p.sport_types_json),
        targetPlacements: parseStringList(p.target_placements_json),
        startAt: formatSqlDateTime(p.start_at),
        endAt: formatSqlDateTime(p.end_at),
        lifecycleStatus: p.lifecycle_status || (p.is_active ? 'ACTIVE' : 'REVOKED'),
      };
    });

    return { success: true, count: formatted.length, data: formatted };
  }

  /**
   * Lấy chi tiết khuyến mãi theo ID
   */
  async getPromotionById(id: number) {
    if (!this.schemaReady) {
      await this.ensurePromotionsSchema();
    }
    const list = await executeQuery('SELECT * FROM dbo.promotions WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    if (!list.length) throw new NotFoundException('Không tìm thấy chương trình khuyến mãi');
    const p = list[0];
    return {
      success: true,
      data: {
        ...p,
        campaignType: String(p.campaign_type || 'PROMOTION').toUpperCase(),
        displayMode: String(p.display_mode || 'LIVE').toUpperCase(),
        teaserStartAt: formatSqlDateTime(p.teaser_start_at),
        posterImageUrl: p.poster_image_url || null,
        bannerWideUrl: p.banner_wide_url || null,
        ctaLabel: p.cta_label || null,
        ctaUrl: p.cta_url || null,
        priority: Number(p.priority ?? 50),
        eventMetadata: parseEventMetadataSafe(p.event_metadata_json),
        abTestEnabled: Boolean(p.ab_test_enabled),
        ab_test_enabled: Boolean(p.ab_test_enabled),
        abVariants: parseAbVariantsSafe(p.ab_variants_json),
        ab_variants: parseAbVariantsSafe(p.ab_variants_json),
        abWinnerVariant: p.ab_winner_variant ? String(p.ab_winner_variant).trim().toUpperCase() : null,
        ab_winner_variant: p.ab_winner_variant ? String(p.ab_winner_variant).trim().toUpperCase() : null,
        discountPercent: Number(p.discount_percent ?? p.discount_percentage ?? 0),
        bonusPerks: parseStringList(p.bonus_perks_json),
        sportTypes: parseStringList(p.sport_types_json),
        targetPlacements: parseStringList(p.target_placements_json),
        startAt: formatSqlDateTime(p.start_at),
        endAt: formatSqlDateTime(p.end_at),
      },
    };
  }

  /**
   * [EXPORTED FOR PHASE 2] Kiểm tra Dual-Layer Time/Condition + Tính giảm giá theo từng khung giờ
   * + Rào chắn Anti-Double-Discount 60% Floor Guardrail (không tràn giảm giá sang khung giờ không thỏa điều kiện).
   * Dùng chung cho POST /api/promotions/validate, ConcurrencyLockService.acquireSlotHold và BookingsService.confirmBooking!
   */
  async evaluateVoucherForSlots(input: VoucherEvaluationInput): Promise<VoucherEvaluationResult> {
    await this.runLifecycleSweep();

    const rawCode = input?.voucherCode ?? input?.code;
    if (!rawCode || !String(rawCode).trim()) {
      throw new BadRequestException('Vui lòng nhập mã khuyến mãi!');
    }
    const cleanCode = String(rawCode).trim().toUpperCase().slice(0, 64);

    const rows = await executeQuery(
      `
      SELECT TOP 1
        id, code, description, discount_percentage, max_discount,
        ISNULL(min_order_amount, 0) AS min_order_amount,
        usage_limit, ISNULL(used_count, 0) AS used_count,
        ISNULL(revenue_generated, 0) AS revenue_generated,
        start_date, end_date, is_active,
        campaign_code, voucher_code,
        ISNULL(campaign_type, 'PROMOTION') AS campaign_type,
        ISNULL(discount_mode, 'PERCENTAGE') AS discount_mode,
        fixed_discount_amount, bound_phone, bound_user_id, source_registration_code,
        campaign_title,
        branch_id, sport_types_json, applicable_time_window,
        play_date_from, play_date_to, start_at, end_at,
        discount_percent, max_discount_amount,
        ISNULL(price_floor_pct, 60.0) AS price_floor_pct,
        ISNULL(allow_floor_override, 0) AS allow_floor_override,
        bonus_perks_json, lifecycle_status,
        CASE
          WHEN start_at IS NOT NULL AND SYSDATETIME() < start_at THEN 'BEFORE_START'
          WHEN end_at IS NOT NULL AND SYSDATETIME() > end_at THEN 'AFTER_END'
          WHEN start_at IS NULL AND CAST(GETDATE() AS DATE) < start_date THEN 'BEFORE_START'
          WHEN end_at IS NULL AND CAST(GETDATE() AS DATE) > end_date THEN 'AFTER_END'
          ELSE 'IN_RANGE'
        END AS sql_time_state
      FROM dbo.promotions
      WHERE UPPER(voucher_code) = @code OR UPPER(code) = @code
      ORDER BY CASE WHEN UPPER(voucher_code) = @code THEN 0 ELSE 1 END, id DESC
      `,
      {
        code: { type: sql.NVarChar(64), value: cleanCode },
      },
    );

    if (!rows.length) {
      throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" không tồn tại trên hệ thống!`);
    }

    const promo = rows[0];
    const campaignType = String(promo.campaign_type || 'PROMOTION').trim().toUpperCase();
    const discountMode = String(promo.discount_mode || 'PERCENTAGE').trim().toUpperCase();
    const isCourtCredit = discountMode === 'COURT_CREDIT';
    const fixedDiscountAmount =
      promo.fixed_discount_amount !== null && promo.fixed_discount_amount !== undefined
        ? Number(promo.fixed_discount_amount)
        : 0;
    const rawEffectiveDiscount = Number(promo.discount_percent ?? promo.discount_percentage ?? 0);

    // === LAYER 0 (v2.0): Chặn tuyệt đối các chiến dịch sự kiện/giải đấu (không phải PROMOTION) hoặc giảm 0% lọt vào Checkout ===
    if (campaignType !== 'PROMOTION') {
      throw new BadRequestException(
        `Mã "${cleanCode}" thuộc chiến dịch ${campaignType}, không phải voucher khuyến mãi đặt sân!`,
      );
    }
    if (isCourtCredit) {
      if (!Number.isFinite(fixedDiscountAmount) || fixedDiscountAmount <= 0) {
        throw new BadRequestException(
          `Mã tín dụng đặt sân "${cleanCode}" không có số dư khấu trừ hợp lệ!`,
        );
      }
    } else if (!Number.isFinite(rawEffectiveDiscount) || rawEffectiveDiscount <= 0) {
      throw new BadRequestException(
        `Mã "${cleanCode}" không có mức giảm giá hợp lệ (> 0%), không thể áp dụng khi thanh toán đặt sân!`,
      );
    }

    const lifecycle = String(promo.lifecycle_status || (promo.is_active ? 'ACTIVE' : 'REVOKED')).toUpperCase();
    const sqlTimeState = String(promo.sql_time_state || 'IN_RANGE');

    // === LAYER 0.5 (Phase 4): Kiểm tra chủ sở hữu voucher cá nhân (WB_*, REF_*, CHAL_*, CR105_*) nếu bound_user_id được gán ===
    if (
      promo.bound_user_id !== null &&
      promo.bound_user_id !== undefined &&
      input.userId !== null &&
      input.userId !== undefined &&
      Number.isSafeInteger(Number(input.userId)) &&
      Number(input.userId) > 0 &&
      Number(promo.bound_user_id) !== Number(input.userId)
    ) {
      throw new BadRequestException(
        `Mã ưu đãi cá nhân "${cleanCode}" chỉ áp dụng riêng cho tài khoản được cấp!`,
      );
    }

    // === LAYER 1: Kiểm tra trạng thái & khung thời gian hiệu lực của chiến dịch ===
    if (!input.ignoreExpiry) {
      if (lifecycle === 'EXPIRED' || sqlTimeState === 'AFTER_END') {
        throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" đã hết hạn sử dụng!`);
      }
      if (lifecycle === 'REVOKED') {
        throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" đã bị thu hồi hoặc ngừng phát hành!`);
      }
      if (lifecycle === 'SCHEDULED' || sqlTimeState === 'BEFORE_START') {
        throw new BadRequestException(`Chương trình khuyến mãi "${cleanCode}" chưa đến thời gian áp dụng!`);
      }
      if (!promo.is_active || lifecycle !== 'ACTIVE') {
        throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" hiện không còn hiệu lực!`);
      }

      const usageLimit =
        promo.usage_limit !== null && promo.usage_limit !== undefined ? Number(promo.usage_limit) : null;
      const usedCount = Number(promo.used_count || 0);
      if (usageLimit !== null && usageLimit > 0 && usedCount >= usageLimit) {
        throw new BadRequestException(
          `Mã khuyến mãi "${cleanCode}" đã hết lượt sử dụng (${usedCount}/${usageLimit})!`,
        );
      }
    }

    // === LAYER 2: Kiểm tra điều kiện chi nhánh, bộ môn & ngày đặt sân (COURT_CREDIT miễn trừ hạn chế khung giờ/chi nhánh/bộ môn) ===
    const playDate = this.normalizeDateStr(input.date ?? input.bookingDate);
    if (!isCourtCredit) {
      const promoBranchId = promo.branch_id !== null && promo.branch_id !== undefined ? Number(promo.branch_id) : null;
      const reqBranchId = input.branchId !== null && input.branchId !== undefined ? Number(input.branchId) : null;
      if (promoBranchId !== null && reqBranchId !== null && Number.isFinite(reqBranchId) && promoBranchId !== reqBranchId) {
        throw new BadRequestException(
          `Mã "${cleanCode}" chỉ áp dụng cho chi nhánh #${promoBranchId}, không áp dụng cho chi nhánh #${reqBranchId}!`,
        );
      }

      const promoSports = parseStringList(promo.sport_types_json);
      if (promoSports.length > 0 && input.sportType) {
        const reqSportKey = normalizeSportKey(input.sportType);
        const promoSportKeys = promoSports.map((s) => normalizeSportKey(s));
        if (reqSportKey && !promoSportKeys.includes('all') && !promoSportKeys.includes(reqSportKey)) {
          throw new BadRequestException(
            `Mã "${cleanCode}" chỉ áp dụng cho bộ môn [${promoSports.join(', ')}], không áp dụng cho "${input.sportType}"!`,
          );
        }
      }

      const playDateFrom = promo.play_date_from ? formatDbDate(promo.play_date_from) : null;
      const playDateTo = promo.play_date_to ? formatDbDate(promo.play_date_to) : null;
      if (playDate) {
        if (playDateFrom && playDate < playDateFrom) {
          throw new BadRequestException(
            `Mã "${cleanCode}" chỉ áp dụng cho ngày chơi từ ${playDateFrom}${playDateTo ? ` đến ${playDateTo}` : ''}!`,
          );
        }
        if (playDateTo && playDate > playDateTo) {
          throw new BadRequestException(
            `Mã "${cleanCode}" chỉ áp dụng cho ngày chơi đến hết ngày ${playDateTo}!`,
          );
        }
      }
    }

    // Chuẩn hóa danh sách khung giờ cần tính giá
    let normalizedSlots: Array<{ startTime: string; endTime: string; basePrice: number; dynamicEffectivePrice: number }> = [];
    const hasExplicitSlots = Array.isArray(input.slots) && input.slots.length > 0;

    if (hasExplicitSlots) {
      // Nếu slot thiếu giá nhưng có fieldId & date, tra cứu nhanh ActiveSlotPrices nội bộ sporty_booking_db
      const activePriceByHour = new Map<string, any>();
      const needsLookup = (input.slots || []).some(
        (s) => typeof s === 'string' || (s && s.basePrice === undefined && s.effectivePrice === undefined && s.dynamicEffectivePrice === undefined && s.price === undefined),
      );
      if (needsLookup && input.fieldId && playDate) {
        const rowsActive = await fetchActiveSlotPriceRows(playDate, Number(input.fieldId));
        for (const r of rowsActive) {
          activePriceByHour.set(normalizeHourStr(r.start_time), r);
        }
      }

      for (const rawSlot of input.slots || []) {
        if (typeof rawSlot === 'string') {
          const st = normalizeHourStr(rawSlot);
          if (!st) continue;
          const act = activePriceByHour.get(st);
          const bp = act ? Number(act.base_price) : Number(input.basePrice || input.originalPrice || 0);
          const ep = act ? Number(act.effective_price) : bp;
          normalizedSlots.push({
            startTime: st,
            endTime: computeNextHourStr(st),
            basePrice: bp,
            dynamicEffectivePrice: ep,
          });
        } else if (rawSlot && typeof rawSlot === 'object') {
          const st = normalizeHourStr(rawSlot.startTime ?? rawSlot.start_time ?? rawSlot.slot ?? '00:00');
          const et =
            rawSlot.endTime || rawSlot.end_time
              ? normalizeHourStr(rawSlot.endTime ?? rawSlot.end_time)
              : computeNextHourStr(st);
          const act = activePriceByHour.get(st);
          const dynamicEff = Number(
            rawSlot.dynamicEffectivePrice ??
              rawSlot.effectivePrice ??
              rawSlot.effective_price ??
              rawSlot.price ??
              (act ? act.effective_price : undefined) ??
              rawSlot.basePrice ??
              rawSlot.base_price ??
              0,
          );
          const baseP = Number(
            rawSlot.basePrice ??
              rawSlot.base_price ??
              (act ? act.base_price : undefined) ??
              dynamicEff,
          );
          normalizedSlots.push({
            startTime: st,
            endTime: et,
            basePrice: Math.max(0, baseP),
            dynamicEffectivePrice: Math.max(0, dynamicEff),
          });
        }
      }
    } else {
      const singlePrice = Number(input.originalPrice ?? 0);
      if (!Number.isFinite(singlePrice) || singlePrice <= 0) {
        throw new BadRequestException('Vui lòng cung cấp danh sách khung giờ (slots) hoặc originalPrice hợp lệ!');
      }
      const singleBase = Number(input.basePrice ?? singlePrice);
      normalizedSlots.push({
        startTime: '00:00',
        endTime: '01:00',
        basePrice: Math.max(0, singleBase),
        dynamicEffectivePrice: singlePrice,
      });
    }

    if (normalizedSlots.length === 0) {
      throw new BadRequestException('Danh sách khung giờ kiểm tra voucher không hợp lệ!');
    }

    const baseTotalPrice = normalizedSlots.reduce((sum, s) => sum + s.basePrice, 0);
    const dynamicTotalPrice = normalizedSlots.reduce((sum, s) => sum + s.dynamicEffectivePrice, 0);

    // Kiểm tra giá trị đơn tối thiểu (nếu có)
    const minOrder = Number(promo.min_order_amount || 0);
    if (minOrder > 0 && dynamicTotalPrice < minOrder) {
      throw new BadRequestException(
        `Mã "${cleanCode}" chỉ áp dụng cho đơn đặt sân từ ${minOrder.toLocaleString('vi-VN')}đ trở lên!`,
      );
    }

    // === LAYER 2 (Time Window) + PER-SLOT DISCOUNT + 60% ANTI-DOUBLE-DISCOUNT FLOOR GUARDRAIL ===
    // Ngoại lệ đặc quyền cho COURT_CREDIT (Tín dụng đặt sân 105% hoàn lệ phí):
    // Khấu trừ thẳng tiền mặt lên tới fixed_discount_amount trên MỌI khung giờ (kể cả giờ vàng),
    // MIỄN TRỪ sàn 60% (floorClamped = false) và cho phép tổng cuối = 0đ!
    const windows = !isCourtCredit && hasExplicitSlots ? parseTimeWindows(promo.applicable_time_window) : [];
    const discountPercent = isCourtCredit ? 0 : Number(promo.discount_percent ?? promo.discount_percentage ?? 0);
    const priceFloorPct =
      promo.price_floor_pct !== null && promo.price_floor_pct !== undefined ? Number(promo.price_floor_pct) : 60.0;
    const allowFloorOverride = isCourtCredit ? true : Boolean(promo.allow_floor_override);
    const maxDiscountCap =
      isCourtCredit
        ? fixedDiscountAmount
        : promo.max_discount_amount !== null && promo.max_discount_amount !== undefined && Number(promo.max_discount_amount) > 0
          ? Number(promo.max_discount_amount)
          : promo.max_discount !== null && promo.max_discount !== undefined && Number(promo.max_discount) > 0
            ? Number(promo.max_discount)
            : null;

    let remainingCap = maxDiscountCap !== null ? maxDiscountCap : Number.POSITIVE_INFINITY;
    let qualifiedSlotCount = 0;
    const evaluatedSlots: VoucherSlotEvaluation[] = [];

    if (isCourtCredit) {
      let remainingCredit = Math.max(0, fixedDiscountAmount);
      for (const slot of normalizedSlots) {
        qualifiedSlotCount += 1;
        const floorPrice = Math.round((slot.basePrice * priceFloorPct) / 100);
        const deducted = Math.min(slot.dynamicEffectivePrice, remainingCredit);
        const finalSlotPrice = Math.max(0, slot.dynamicEffectivePrice - deducted);
        remainingCredit = Math.max(0, remainingCredit - deducted);

        evaluatedSlots.push({
          startTime: slot.startTime,
          endTime: slot.endTime,
          basePrice: slot.basePrice,
          dynamicEffectivePrice: slot.dynamicEffectivePrice,
          rawDiscountedPrice: finalSlotPrice,
          floorPrice,
          floorClamped: false,
          voucherApplied: deducted > 0,
          voucherDiscountAmount: deducted,
          finalSlotPrice,
          effectivePrice: finalSlotPrice,
          ineligibleReason: null,
        });
      }
    } else {
      for (const slot of normalizedSlots) {
        const qualifies = isSlotInTimeWindows(slot.startTime, windows);
        const floorPrice = Math.round((slot.basePrice * priceFloorPct) / 100);

        if (!qualifies) {
          evaluatedSlots.push({
            startTime: slot.startTime,
            endTime: slot.endTime,
            basePrice: slot.basePrice,
            dynamicEffectivePrice: slot.dynamicEffectivePrice,
            rawDiscountedPrice: slot.dynamicEffectivePrice,
            floorPrice,
            floorClamped: false,
            voucherApplied: false,
            voucherDiscountAmount: 0,
            finalSlotPrice: slot.dynamicEffectivePrice,
            effectivePrice: slot.dynamicEffectivePrice,
            ineligibleReason: promo.applicable_time_window
              ? `Ngoài khung giờ áp dụng (${promo.applicable_time_window})`
              : null,
          });
          continue;
        }

        qualifiedSlotCount += 1;
        const rawDiscount = Math.round((slot.dynamicEffectivePrice * discountPercent) / 100);
        const cappedDiscount = Math.min(rawDiscount, remainingCap);
        const rawDiscountedPrice = Math.max(0, slot.dynamicEffectivePrice - cappedDiscount);

        let finalSlotPrice = rawDiscountedPrice;
        let floorClamped = false;

        if (!allowFloorOverride) {
          if (slot.dynamicEffectivePrice <= floorPrice) {
            // Giá động đã chạm hoặc thấp hơn sàn -> giữ nguyên giá động (không cộng thêm, giảm voucher = 0)
            finalSlotPrice = slot.dynamicEffectivePrice;
            floorClamped = true;
          } else if (rawDiscountedPrice < floorPrice) {
            // Rào chắn chống giảm giá kép: kẹp cứng ở sàn (mặc định 60% giá niêm yết gốc)
            finalSlotPrice = floorPrice;
            floorClamped = true;
          }
        } else {
          finalSlotPrice = Math.max(1, rawDiscountedPrice);
          floorClamped = false;
        }

        const voucherDiscountAmount = Math.max(0, slot.dynamicEffectivePrice - finalSlotPrice);
        if (Number.isFinite(remainingCap)) {
          remainingCap = Math.max(0, remainingCap - voucherDiscountAmount);
        }

        evaluatedSlots.push({
          startTime: slot.startTime,
          endTime: slot.endTime,
          basePrice: slot.basePrice,
          dynamicEffectivePrice: slot.dynamicEffectivePrice,
          rawDiscountedPrice,
          floorPrice,
          floorClamped,
          voucherApplied: true,
          voucherDiscountAmount,
          finalSlotPrice,
          effectivePrice: finalSlotPrice,
          ineligibleReason: null,
        });
      }
    }

    if (qualifiedSlotCount === 0) {
      throw new BadRequestException(
        `Mã khuyến mãi "${cleanCode}" chỉ áp dụng cho khung giờ ${promo.applicable_time_window || 'quy định'}, không có khung giờ nào trong lựa chọn của bạn thỏa điều kiện!`,
      );
    }

    const totalVoucherDiscount = evaluatedSlots.reduce((sum, s) => sum + s.voucherDiscountAmount, 0);
    const finalTotalPrice = evaluatedSlots.reduce((sum, s) => sum + s.finalSlotPrice, 0);
    const anyFloorClamped = isCourtCredit ? false : evaluatedSlots.some((s) => s.floorClamped);
    const bonusPerks = parseStringList(promo.bonus_perks_json);
    const bonusPerksJson = bonusPerks.length > 0 ? JSON.stringify(bonusPerks) : null;
    const resolvedVoucherCode = String(promo.voucher_code || promo.code || cleanCode).trim().toUpperCase();

    const clampNote = anyFloorClamped
      ? ` (Đã kích hoạt rào chắn sàn ${priceFloorPct}% chống giảm giá kép)`
      : '';

    const message = isCourtCredit
      ? `Áp dụng thành công Mã Tín Dụng Đặt Sân (${resolvedVoucherCode})! Khấu trừ ${totalVoucherDiscount.toLocaleString('vi-VN')}đ (miễn trừ sàn 60%, áp dụng mọi khung giờ).`
      : `Áp dụng thành công mã ${resolvedVoucherCode} (-${discountPercent}%) trên ${qualifiedSlotCount}/${evaluatedSlots.length} khung giờ! Giảm ${totalVoucherDiscount.toLocaleString('vi-VN')}đ${clampNote}`;

    return {
      success: true,
      valid: true,
      promotionId: Number(promo.id),
      voucherCode: resolvedVoucherCode,
      code: resolvedVoucherCode,
      campaignCode: promo.campaign_code || null,
      campaignTitle: promo.campaign_title || promo.description || null,
      discountMode,
      discount_mode: discountMode,
      fixedDiscountAmount: isCourtCredit ? fixedDiscountAmount : null,
      fixed_discount_amount: isCourtCredit ? fixedDiscountAmount : null,
      boundPhone: promo.bound_phone || null,
      sourceRegistrationCode: promo.source_registration_code || null,
      discountPercent,
      maxDiscountAmount: maxDiscountCap,
      priceFloorPct,
      allowFloorOverride,
      applicableTimeWindow: isCourtCredit ? null : promo.applicable_time_window || null,
      bonusPerks,
      bonusPerksJson,
      baseTotalPrice,
      dynamicTotalPrice,
      originalPrice: dynamicTotalPrice,
      voucherDiscountAmount: totalVoucherDiscount,
      discountAmount: totalVoucherDiscount,
      finalTotalPrice,
      finalPrice: finalTotalPrice,
      floorClamped: anyFloorClamped,
      qualifiedSlotCount,
      totalSlotCount: evaluatedSlots.length,
      slots: evaluatedSlots,
      slotBreakdown: evaluatedSlots,
      message,
    };
  }

  /**
   * Kiểm tra và áp dụng mã khuyến mãi vào giá đặt sân (Endpoint legacy POST /api/promotions/apply)
   */
  async applyPromotion(code: string, originalPrice: number) {
    await this.runLifecycleSweep();

    if (!code) {
      throw new BadRequestException('Vui lòng nhập mã khuyến mãi!');
    }
    if (!originalPrice || originalPrice <= 0) {
      throw new BadRequestException('Giá gốc không hợp lệ!');
    }

    const cleanCode = code.trim().toUpperCase();
    const rows = await executeQuery(
      `
      SELECT id, code, voucher_code, campaign_code,
             ISNULL(campaign_type, 'PROMOTION') AS campaign_type,
             ISNULL(discount_mode, 'PERCENTAGE') AS discount_mode,
             fixed_discount_amount,
             description, discount_percentage, discount_percent,
             max_discount, max_discount_amount, ISNULL(min_order_amount, 0) AS min_order_amount,
             usage_limit, ISNULL(used_count, 0) AS used_count,
             start_date, end_date, start_at, end_at, is_active, lifecycle_status,
             bonus_perks_json,
             CASE
               WHEN start_at IS NOT NULL AND SYSDATETIME() < start_at THEN 'BEFORE_START'
               WHEN end_at IS NOT NULL AND SYSDATETIME() > end_at THEN 'AFTER_END'
               WHEN start_at IS NULL AND CAST(GETDATE() AS DATE) < start_date THEN 'BEFORE_START'
               WHEN end_at IS NULL AND CAST(GETDATE() AS DATE) > end_date THEN 'AFTER_END'
               ELSE 'IN_RANGE'
             END AS sql_time_state
      FROM dbo.promotions
      WHERE UPPER(code) = @code OR UPPER(voucher_code) = @code
      `,
      {
        code: { type: sql.NVarChar(64), value: cleanCode },
      },
    );

    if (!rows.length) {
      throw new NotFoundException(`Mã khuyến mãi "${cleanCode}" không tồn tại trên hệ thống!`);
    }

    const promo = rows[0];
    const campaignType = String(promo.campaign_type || 'PROMOTION').trim().toUpperCase();
    const discountMode = String(promo.discount_mode || 'PERCENTAGE').trim().toUpperCase();
    const isCourtCredit = discountMode === 'COURT_CREDIT';
    const fixedDiscountAmount =
      promo.fixed_discount_amount !== null && promo.fixed_discount_amount !== undefined
        ? Number(promo.fixed_discount_amount)
        : 0;
    const discountPctCheck = Number(promo.discount_percent ?? promo.discount_percentage ?? 0);
    if (campaignType !== 'PROMOTION') {
      throw new BadRequestException(
        `Mã "${cleanCode}" thuộc chiến dịch ${campaignType}, không phải voucher khuyến mãi đặt sân!`,
      );
    }
    if (isCourtCredit) {
      if (!Number.isFinite(fixedDiscountAmount) || fixedDiscountAmount <= 0) {
        throw new BadRequestException(
          `Mã tín dụng đặt sân "${cleanCode}" không có số dư khấu trừ hợp lệ!`,
        );
      }
    } else if (!Number.isFinite(discountPctCheck) || discountPctCheck <= 0) {
      throw new BadRequestException(
        `Mã "${cleanCode}" không có mức giảm giá hợp lệ (> 0%), không thể áp dụng khi thanh toán đặt sân!`,
      );
    }

    const lifecycle = String(promo.lifecycle_status || (promo.is_active ? 'ACTIVE' : 'REVOKED')).toUpperCase();
    const sqlTimeState = String(promo.sql_time_state || 'IN_RANGE');

    if (lifecycle === 'EXPIRED' || sqlTimeState === 'AFTER_END') {
      throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" đã hết hạn sử dụng!`);
    }
    if (lifecycle === 'REVOKED' || !promo.is_active) {
      throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" hiện đang tạm khóa hoặc ngừng phát hành!`);
    }
    if (lifecycle === 'SCHEDULED' || sqlTimeState === 'BEFORE_START') {
      throw new BadRequestException(`Chương trình khuyến mãi "${cleanCode}" chưa đến thời gian áp dụng!`);
    }

    // Kiểm tra giới hạn số lượng phát hành
    const usageLimit = promo.usage_limit !== null && promo.usage_limit !== undefined ? Number(promo.usage_limit) : null;
    const usedCount = Number(promo.used_count || 0);
    if (usageLimit !== null && usageLimit > 0 && usedCount >= usageLimit) {
      throw new BadRequestException(
        `Mã khuyến mãi "${cleanCode}" đã hết số lượng phát hành (${usedCount}/${usageLimit} lượt)!`,
      );
    }

    // Kiểm tra giá trị đơn tối thiểu
    const minOrder = Number(promo.min_order_amount || 0);
    if (!isCourtCredit && minOrder > 0 && originalPrice < minOrder) {
      throw new BadRequestException(
        `Mã "${cleanCode}" chỉ áp dụng cho đơn đặt sân từ ${minOrder.toLocaleString('vi-VN')}đ trở lên!`,
      );
    }

    const discountPct = isCourtCredit ? 0 : Number(promo.discount_percent ?? promo.discount_percentage ?? 0);
    const maxCap = isCourtCredit
      ? fixedDiscountAmount
      : promo.max_discount_amount !== null && promo.max_discount_amount !== undefined
        ? Number(promo.max_discount_amount)
        : promo.max_discount !== null && promo.max_discount !== undefined
          ? Number(promo.max_discount)
          : null;

    // Tính toán số tiền được giảm
    let discountAmount = isCourtCredit
      ? Math.min(originalPrice, fixedDiscountAmount)
      : Math.round((originalPrice * discountPct) / 100);
    if (!isCourtCredit && maxCap && maxCap > 0 && discountAmount > maxCap) {
      discountAmount = maxCap;
    }
    discountAmount = Math.min(discountAmount, originalPrice);

    const finalPrice = Math.max(0, originalPrice - discountAmount);
    const remainingCount = usageLimit && usageLimit > 0 ? Math.max(0, usageLimit - usedCount) : null;
    const bonusPerks = parseStringList(promo.bonus_perks_json);

    return {
      success: true,
      valid: true,
      promotionId: promo.id,
      code: promo.code,
      voucherCode: promo.voucher_code || promo.code,
      campaignCode: promo.campaign_code || null,
      discountMode,
      discount_mode: discountMode,
      fixedDiscountAmount: isCourtCredit ? fixedDiscountAmount : null,
      fixed_discount_amount: isCourtCredit ? fixedDiscountAmount : null,
      floorClamped: false,
      description: promo.description,
      discountPercentage: discountPct,
      discountPercent: discountPct,
      maxDiscount: maxCap,
      minOrderAmount: minOrder,
      usageLimit,
      usedCount,
      remainingCount,
      discountAmount,
      originalPrice,
      finalPrice,
      bonusPerks,
      message: isCourtCredit
        ? `Áp dụng thành công Mã Tín Dụng Đặt Sân ${promo.code}! Khấu trừ ${discountAmount.toLocaleString('vi-VN')}đ`
        : `Áp dụng thành công mã ${promo.code} (-${discountPct}%)! Giảm ${discountAmount.toLocaleString('vi-VN')}đ`,
    };
  }

  /**
   * Tăng bộ đếm số lượt đã sử dụng của mã giảm giá khi áp vào đơn đặt sân
   */
  async incrementUsage(promotionId: number) {
    if (!promotionId) return;
    await executeQuery(
      `
      UPDATE dbo.promotions
      SET used_count = ISNULL(used_count, 0) + 1,
          updated_at = GETDATE()
      WHERE id = @id
      `,
      {
        id: { type: sql.Int, value: promotionId },
      },
    );
  }

  /**
   * Hoàn lại 1 lượt sử dụng khi khách gỡ mã hoặc hủy đơn chưa thanh toán
   */
  async decrementUsage(promotionId: number) {
    if (!promotionId) return;
    await executeQuery(
      `
      UPDATE dbo.promotions
      SET used_count = CASE WHEN ISNULL(used_count, 0) > 0 THEN ISNULL(used_count, 0) - 1 ELSE 0 END,
          updated_at = GETDATE()
      WHERE id = @id
      `,
      {
        id: { type: sql.Int, value: promotionId },
      },
    );
  }

  /**
   * Thêm mới / Phát hành chương trình khuyến mãi hoặc chiến dịch sự kiện (Admin)
   * Hỗ trợ đầy đủ cả camelCase và snake_case; cho phép discount = 0 khi campaign_type !== 'PROMOTION'.
   */
  async createPromotion(body: any) {
    if (!this.schemaReady) {
      await this.ensurePromotionsSchema();
    }

    const campaignType = normalizeCampaignType(body?.campaignType ?? body?.campaign_type, 'PROMOTION');
    const isNonPromo = campaignType !== 'PROMOTION';

    const rawCode = body?.code ?? body?.voucherCode ?? body?.voucher_code ?? body?.campaignCode ?? body?.campaign_code;
    const rawDiscount =
      body?.discount_percentage ??
      body?.discountPercentage ??
      body?.discount_percent ??
      body?.discountPercent;
    const rawStart = body?.start_at ?? body?.startAt ?? body?.start_date ?? body?.startDate;
    const rawEnd = body?.end_at ?? body?.endAt ?? body?.end_date ?? body?.endDate;

    const discountVal =
      isNonPromo && (rawDiscount === undefined || rawDiscount === null || rawDiscount === '')
        ? 0
        : Number(rawDiscount);

    if (!rawCode || !String(rawCode).trim() || !rawStart || !rawEnd || !Number.isFinite(discountVal)) {
      throw new BadRequestException('Vui lòng điền đầy đủ các thông tin bắt buộc của mã khuyến mãi / chiến dịch!');
    }
    if (isNonPromo) {
      if (discountVal < 0 || discountVal > 100) {
        throw new BadRequestException('Mức giảm giá cho chiến dịch sự kiện/giải đấu phải nằm trong khoảng 0% - 100%!');
      }
    } else if (discountVal < 1 || discountVal > 100) {
      throw new BadRequestException('Mức giảm giá cho chương trình khuyến mãi (PROMOTION) phải nằm trong khoảng 1% - 100%!');
    }

    const cleanCode = String(rawCode).trim().toUpperCase().slice(0, 50);
    const existing = await executeQuery('SELECT id FROM dbo.promotions WHERE UPPER(code) = @code', {
      code: { type: sql.NVarChar(50), value: cleanCode },
    });
    if (existing.length) {
      throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" đã tồn tại trên hệ thống!`);
    }

    const rawCampaignCode = body?.campaignCode ?? body?.campaign_code;
    const campaignCode =
      rawCampaignCode && String(rawCampaignCode).trim() ? String(rawCampaignCode).trim().slice(0, 64) : null;
    const description = body?.description !== undefined ? String(body.description || '').slice(0, 255) || null : null;
    const rawMaxDiscount = body?.max_discount ?? body?.maxDiscount ?? body?.max_discount_amount ?? body?.maxDiscountAmount;
    const maxDiscountVal =
      rawMaxDiscount !== undefined && rawMaxDiscount !== null && Number(rawMaxDiscount) > 0
        ? Number(rawMaxDiscount)
        : null;
    const legacyMaxDiscount = maxDiscountVal !== null ? Math.min(99999999.99, maxDiscountVal) : null;
    const rawMinOrder = body?.min_order_amount ?? body?.minOrderAmount;
    const minOrderVal = rawMinOrder !== undefined && rawMinOrder !== null && Number(rawMinOrder) > 0 ? Number(rawMinOrder) : 0;
    const rawUsageLimit = body?.usage_limit ?? body?.usageLimit;
    const parsedLimit =
      rawUsageLimit !== undefined && rawUsageLimit !== null && Number(rawUsageLimit) > 0 ? Number(rawUsageLimit) : null;

    const startParsed = parseToLocalSqlDateTime(rawStart, false);
    const endParsed = parseToLocalSqlDateTime(rawEnd, true);
    if (!startParsed || !endParsed) {
      throw new BadRequestException('Thời gian bắt đầu hoặc kết thúc không hợp lệ!');
    }
    if (startParsed.epochMs >= endParsed.epochMs) {
      throw new BadRequestException('Thời gian bắt đầu phải nhỏ hơn thời gian kết thúc!');
    }

    const rawTeaser = body?.teaserStartAt ?? body?.teaser_start_at;
    const teaserParsed =
      rawTeaser !== undefined && rawTeaser !== null && String(rawTeaser).trim() !== ''
        ? parseToLocalSqlDateTime(rawTeaser, false)
        : null;
    if (rawTeaser !== undefined && rawTeaser !== null && String(rawTeaser).trim() !== '' && !teaserParsed) {
      throw new BadRequestException(`Thời gian teaser_start_at không hợp lệ: '${rawTeaser}'!`);
    }
    if (teaserParsed && teaserParsed.epochMs > endParsed.epochMs) {
      throw new BadRequestException('teaser_start_at không được lớn hơn end_at!');
    }

    const displayMode = normalizeDisplayMode(body?.displayMode ?? body?.display_mode, Boolean(teaserParsed));
    const priority = normalizePriority(body?.priority, 50);
    const posterImageUrl =
      String(body?.posterImageUrl ?? body?.poster_image_url ?? body?.posterImagePath ?? body?.poster_image_path ?? '')
        .trim()
        .slice(0, 500) || null;
    const bannerWideUrl =
      String(
        body?.bannerWideUrl ??
          body?.banner_wide_url ??
          body?.bannerImageUrl ??
          body?.banner_image_url ??
          body?.bannerImagePath ??
          body?.banner_image_path ??
          '',
      )
        .trim()
        .slice(0, 500) || null;
    const ctaLabel = String(body?.ctaLabel ?? body?.cta_label ?? '').trim().slice(0, 100) || null;
    const ctaUrl = String(body?.ctaUrl ?? body?.cta_url ?? '').trim().slice(0, 500) || null;
    const { obj: eventMetadataObj, json: eventMetadataJson } = normalizeEventMetadataInput(
      body?.eventMetadata ?? body?.event_metadata ?? body?.eventMetadataJson ?? body?.event_metadata_json,
    );
    const abTestEnabled = Boolean(body?.abTestEnabled ?? body?.ab_test_enabled ?? false);
    const { obj: abVariantsObj, json: abVariantsJson } = normalizeAbVariantsInput(
      body?.abVariants ?? body?.ab_variants ?? body?.abVariantsJson ?? body?.ab_variants_json,
    );
    const abWinnerVariant = normalizeAbWinnerVariant(body?.abWinnerVariant ?? body?.ab_winner_variant);

    const campaignTitle =
      String(body?.campaignTitle ?? body?.campaign_title ?? '').trim().slice(0, 255) || null;
    const bannerHeadline =
      String(body?.bannerHeadline ?? body?.banner_headline ?? '').trim().slice(0, 255) || null;
    const bannerSubtext =
      String(body?.bannerSubtext ?? body?.banner_subtext ?? '').trim().slice(0, 500) || null;
    const targetPlacementsArr = parseStringList(
      body?.targetPlacements ?? body?.target_placements ?? body?.targetPlacementsJson ?? body?.target_placements_json,
    ).map((p) => p.toUpperCase());
    const targetPlacementsJson =
      targetPlacementsArr.length > 0 ? JSON.stringify(targetPlacementsArr).slice(0, 500) : null;
    const rawBranchId = body?.branchId ?? body?.branch_id;
    const branchId =
      rawBranchId !== undefined && rawBranchId !== null && String(rawBranchId).trim() !== '' && Number.isFinite(Number(rawBranchId))
        ? Number(rawBranchId)
        : null;
    const sportTypesArr = parseStringList(
      body?.sportTypes ?? body?.sport_types ?? body?.sportTypesJson ?? body?.sport_types_json,
    );
    const sportTypesJson = sportTypesArr.length > 0 ? JSON.stringify(sportTypesArr).slice(0, 500) : null;
    const rawWindow = body?.applicableTimeWindow ?? body?.applicable_time_window;
    const applicableTimeWindow =
      rawWindow && String(rawWindow).trim() ? String(rawWindow).trim().replace(/\s+/g, '').slice(0, 50) : null;
    const bonusPerksArr = parseStringList(
      body?.bonusPerks ?? body?.bonus_perks ?? body?.bonusPerksJson ?? body?.bonus_perks_json,
    );
    const bonusPerksJson = bonusPerksArr.length > 0 ? JSON.stringify(bonusPerksArr).slice(0, 1000) : null;

    const rawActive = body?.is_active ?? body?.isActive;
    const activeBit = rawActive !== false ? 1 : 0;
    const discountInt = isNonPromo
      ? Math.min(100, Math.max(0, Math.round(discountVal)))
      : Math.min(100, Math.max(1, Math.round(discountVal)));

    const insertResult = await executeQuery(
      `
      DECLARE @startDt DATETIME2 = CAST(@startAt AS DATETIME2);
      DECLARE @endDt DATETIME2 = CAST(@endAt AS DATETIME2);
      DECLARE @teaserDt DATETIME2 = CASE WHEN @teaserStartAt IS NOT NULL THEN CAST(@teaserStartAt AS DATETIME2) ELSE NULL END;
      DECLARE @lifecycle VARCHAR(30) = CASE
        WHEN @isActive = 0 THEN 'REVOKED'
        WHEN SYSDATETIME() < @startDt THEN 'SCHEDULED'
        WHEN SYSDATETIME() > @endDt THEN 'EXPIRED'
        ELSE 'ACTIVE'
      END;

      INSERT INTO dbo.promotions (
        code, campaign_code, voucher_code,
        campaign_type, display_mode, teaser_start_at,
        campaign_title, description, banner_headline, banner_subtext,
        poster_image_url, banner_wide_url, cta_label, cta_url,
        priority, event_metadata_json,
        ab_test_enabled, ab_variants_json, ab_winner_variant,
        target_placements_json, branch_id, sport_types_json,
        applicable_time_window, bonus_perks_json,
        discount_percentage, discount_percent,
        max_discount, max_discount_amount, min_order_amount,
        usage_limit, used_count, revenue_generated,
        start_date, end_date, start_at, end_at,
        price_floor_pct, allow_floor_override,
        is_active, lifecycle_status, created_at, updated_at
      )
      OUTPUT INSERTED.id, INSERTED.lifecycle_status
      VALUES (
        @code, @campaignCode, @voucherCode,
        @campaignType, @displayMode, @teaserDt,
        @campaignTitle, @description, @bannerHeadline, @bannerSubtext,
        @posterImageUrl, @bannerWideUrl, @ctaLabel, @ctaUrl,
        @priority, @eventMetadataJson,
        @abTestEnabled, @abVariantsJson, @abWinnerVariant,
        @targetPlacementsJson, @branchId, @sportTypesJson,
        @applicableTimeWindow, @bonusPerksJson,
        @discount, @discountDec,
        @maxDiscount, @maxDiscountAmt, @minOrder,
        @usageLimit, 0, 0,
        @startDate, @endDate, @startDt, @endDt,
        60.0, 0,
        @isActive, @lifecycle, GETDATE(), GETDATE()
      )
      `,
      {
        code: { type: sql.NVarChar(50), value: cleanCode },
        campaignCode: { type: sql.VarChar(64), value: campaignCode },
        voucherCode: { type: sql.VarChar(64), value: cleanCode },
        campaignType: { type: sql.VarChar(30), value: campaignType },
        displayMode: { type: sql.VarChar(20), value: displayMode },
        teaserStartAt: { type: sql.VarChar(30), value: teaserParsed ? teaserParsed.sqlStr : null },
        campaignTitle: { type: sql.NVarChar(255), value: campaignTitle },
        description: { type: sql.NVarChar(255), value: description },
        bannerHeadline: { type: sql.NVarChar(255), value: bannerHeadline },
        bannerSubtext: { type: sql.NVarChar(500), value: bannerSubtext },
        posterImageUrl: { type: sql.NVarChar(500), value: posterImageUrl },
        bannerWideUrl: { type: sql.NVarChar(500), value: bannerWideUrl },
        ctaLabel: { type: sql.NVarChar(100), value: ctaLabel },
        ctaUrl: { type: sql.NVarChar(500), value: ctaUrl },
        priority: { type: sql.Int, value: priority },
        eventMetadataJson: { type: sql.NVarChar(sql.MAX), value: eventMetadataJson },
        abTestEnabled: { type: sql.Bit, value: abTestEnabled ? 1 : 0 },
        abVariantsJson: { type: sql.NVarChar(sql.MAX), value: abVariantsJson },
        abWinnerVariant: { type: sql.VarChar(10), value: abWinnerVariant },
        targetPlacementsJson: { type: sql.NVarChar(500), value: targetPlacementsJson },
        branchId: { type: sql.Int, value: branchId },
        sportTypesJson: { type: sql.NVarChar(500), value: sportTypesJson },
        applicableTimeWindow: { type: sql.VarChar(50), value: applicableTimeWindow },
        bonusPerksJson: { type: sql.NVarChar(1000), value: bonusPerksJson },
        discount: { type: sql.Int, value: discountInt },
        discountDec: { type: sql.Decimal(5, 2), value: discountVal },
        maxDiscount: { type: sql.Decimal(10, 2), value: legacyMaxDiscount },
        maxDiscountAmt: { type: sql.Decimal(18, 2), value: maxDiscountVal },
        minOrder: { type: sql.Decimal(10, 2), value: minOrderVal },
        usageLimit: { type: sql.Int, value: parsedLimit },
        startDate: { type: sql.Date, value: startParsed.dateStr },
        endDate: { type: sql.Date, value: endParsed.dateStr },
        startAt: { type: sql.VarChar(30), value: startParsed.sqlStr },
        endAt: { type: sql.VarChar(30), value: endParsed.sqlStr },
        isActive: { type: sql.Bit, value: activeBit },
      },
    );

    const createdId = insertResult[0]?.id ? Number(insertResult[0].id) : undefined;
    const createdLifecycle = String(insertResult[0]?.lifecycle_status || 'ACTIVE');

    this.courtStatusGateway.broadcastCampaignUpdated({
      promotionId: createdId ?? null,
      campaignCode: campaignCode || cleanCode,
      campaignTitle: campaignTitle || description || cleanCode,
      bannerHeadline: bannerHeadline || campaignTitle || description || cleanCode,
      voucherCode: cleanCode,
      branchId,
      campaignType,
      campaign_type: campaignType,
      displayMode,
      display_mode: displayMode,
      teaserStartAt: teaserParsed ? teaserParsed.isoLocal : null,
      teaser_start_at: teaserParsed ? teaserParsed.isoLocal : null,
      posterImageUrl,
      poster_image_url: posterImageUrl,
      bannerWideUrl,
      banner_wide_url: bannerWideUrl,
      ctaLabel,
      cta_label: ctaLabel,
      ctaUrl,
      cta_url: ctaUrl,
      priority,
      eventMetadata: eventMetadataObj,
      event_metadata: eventMetadataObj,
      abTestEnabled,
      ab_test_enabled: abTestEnabled,
      abVariants: abVariantsObj,
      ab_variants: abVariantsObj,
      abWinnerVariant,
      ab_winner_variant: abWinnerVariant,
      targetPlacements: targetPlacementsArr,
      target_placements: targetPlacementsArr,
      discountPercent: discountVal,
      lifecycleStatus: createdLifecycle,
      startAt: startParsed.isoLocal,
      endAt: endParsed.isoLocal,
      action: 'sync',
      timestamp: new Date().toISOString(),
    });

    return {
      success: true,
      message: `Phát hành mã khuyến mãi "${cleanCode}" thành công!`,
      id: createdId,
      campaignType,
      displayMode,
      priority,
    };
  }

  /**
   * Phát hành hàng loạt mã giảm giá (Batch Voucher Issuance) cho sự kiện / giải đấu / CLB
   */
  async issueBatchPromotions(body: {
    prefix?: string;
    quantity?: number;
    discount_percentage: number;
    max_discount?: number | null;
    min_order_amount?: number;
    usage_limit_per_code?: number | null;
    description?: string;
    start_date: string;
    end_date: string;
  }) {
    const prefix = (body.prefix || 'SPORTY').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
    const quantity = Math.min(20, Math.max(1, Number(body.quantity || 5)));
    const discount = Math.min(100, Math.max(1, Number(body.discount_percentage || 20)));
    const maxDiscount = body.max_discount ? Number(body.max_discount) : null;
    const minOrder = body.min_order_amount ? Number(body.min_order_amount) : 0;
    const usageLimit =
      body.usage_limit_per_code !== undefined &&
      body.usage_limit_per_code !== null &&
      Number(body.usage_limit_per_code) > 0
        ? Number(body.usage_limit_per_code)
        : 1;
    const startDate = body.start_date || new Date().toISOString().slice(0, 10);
    const endDate = body.end_date || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const startParsed = parseToLocalSqlDateTime(startDate, false);
    const endParsed = parseToLocalSqlDateTime(endDate, true);
    const desc =
      body.description || `Voucher phát hành theo lô [${prefix}] - Giảm ${discount}% (Giới hạn ${usageLimit} lượt/mã)`;

    const createdCodes: string[] = [];
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

    for (let i = 0; i < quantity; i++) {
      let randSuffix = '';
      for (let j = 0; j < 4; j++) {
        randSuffix += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      const code = `${prefix}_${randSuffix}`.slice(0, 50);
      try {
        await executeQuery(
          `
          INSERT INTO dbo.promotions (
            code, voucher_code, description, discount_percentage, discount_percent,
            max_discount, max_discount_amount, min_order_amount,
            usage_limit, used_count, revenue_generated,
            start_date, end_date, start_at, end_at,
            price_floor_pct, allow_floor_override,
            is_active, lifecycle_status, created_at, updated_at
          )
          VALUES (
            @code, @voucherCode, @description, @discount, @discountDec,
            @maxDiscount, @maxDiscountAmt, @minOrder,
            @usageLimit, 0, 0,
            @startDate, @endDate, CAST(@startAt AS DATETIME2), CAST(@endAt AS DATETIME2),
            60.0, 0,
            1, 'ACTIVE', GETDATE(), GETDATE()
          )
          `,
          {
            code: { type: sql.NVarChar(50), value: code },
            voucherCode: { type: sql.VarChar(64), value: code },
            description: { type: sql.NVarChar(255), value: desc },
            discount: { type: sql.Int, value: Math.round(discount) },
            discountDec: { type: sql.Decimal(5, 2), value: discount },
            maxDiscount: { type: sql.Decimal(10, 2), value: maxDiscount },
            maxDiscountAmt: { type: sql.Decimal(18, 2), value: maxDiscount },
            minOrder: { type: sql.Decimal(10, 2), value: minOrder },
            usageLimit: { type: sql.Int, value: usageLimit },
            startDate: { type: sql.Date, value: startDate },
            endDate: { type: sql.Date, value: endDate },
            startAt: { type: sql.VarChar(30), value: startParsed ? startParsed.sqlStr : `${startDate} 00:00:00.000` },
            endAt: { type: sql.VarChar(30), value: endParsed ? endParsed.sqlStr : `${endDate} 23:59:59.000` },
          },
        );
        createdCodes.push(code);
      } catch {
        // Bỏ qua nếu trùng ngẫu nhiên
      }
    }

    return {
      success: true,
      count: createdCodes.length,
      codes: createdCodes,
      message: `Đã phát hành thành công ${createdCodes.length} mã giảm giá (Mỗi mã tối đa ${usageLimit} lượt dùng)!`,
    };
  }

  /**
   * Cập nhật thông tin khuyến mãi / chiến dịch, giới hạn số lượng hoặc trạng thái phát hành (Admin)
   * Hỗ trợ đầy đủ cả camelCase và snake_case cho tất cả các trường cũ và mới (v2.0).
   */
  async updatePromotion(id: number, body: any) {
    if (!this.schemaReady) {
      await this.ensurePromotionsSchema();
    }

    const existingRows = await executeQuery('SELECT * FROM dbo.promotions WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    if (!existingRows.length) {
      throw new NotFoundException('Không tìm thấy mã khuyến mãi cần cập nhật!');
    }
    const cur = existingRows[0];

    const hasOwn = (k: string) => Object.prototype.hasOwnProperty.call(body || {}, k);

    const nextCampaignType =
      hasOwn('campaignType') || hasOwn('campaign_type')
        ? normalizeCampaignType(body.campaignType ?? body.campaign_type, String(cur.campaign_type || 'PROMOTION').toUpperCase())
        : String(cur.campaign_type || 'PROMOTION').toUpperCase();
    const isNonPromo = nextCampaignType !== 'PROMOTION';

    const rawNextCode = body.code ?? body.voucherCode ?? body.voucher_code;
    const nextCode = rawNextCode !== undefined && rawNextCode !== null && String(rawNextCode).trim()
      ? String(rawNextCode).trim().toUpperCase().slice(0, 50)
      : cur.code;
    const nextDesc = body.description !== undefined ? body.description : cur.description;

    const hasDiscountInput =
      hasOwn('discount_percentage') ||
      hasOwn('discountPercentage') ||
      hasOwn('discount_percent') ||
      hasOwn('discountPercent');
    const rawNextDiscount =
      body.discount_percentage ?? body.discountPercentage ?? body.discount_percent ?? body.discountPercent;
    const nextDiscount = hasDiscountInput
      ? Number(rawNextDiscount)
      : Number(cur.discount_percent ?? cur.discount_percentage ?? 0);

    if (!Number.isFinite(nextDiscount) || (isNonPromo ? nextDiscount < 0 || nextDiscount > 100 : nextDiscount < 1 || nextDiscount > 100)) {
      throw new BadRequestException(
        isNonPromo
          ? 'Mức giảm giá cho chiến dịch sự kiện/giải đấu phải nằm trong khoảng 0% - 100%!'
          : 'Mức giảm giá cho chương trình khuyến mãi (PROMOTION) phải nằm trong khoảng 1% - 100%!',
      );
    }
    const nextDiscountInt = isNonPromo
      ? Math.min(100, Math.max(0, Math.round(nextDiscount)))
      : Math.min(100, Math.max(1, Math.round(nextDiscount)));

    const hasMaxDisc =
      hasOwn('max_discount') || hasOwn('maxDiscount') || hasOwn('max_discount_amount') || hasOwn('maxDiscountAmount');
    const rawNextMax = body.max_discount ?? body.maxDiscount ?? body.max_discount_amount ?? body.maxDiscountAmount;
    const nextMaxDiscount = hasMaxDisc
      ? rawNextMax !== null && rawNextMax !== '' && Number(rawNextMax) > 0
        ? Number(rawNextMax)
        : null
      : cur.max_discount_amount ?? cur.max_discount;
    const nextLegacyMaxDiscount = nextMaxDiscount !== null && nextMaxDiscount !== undefined ? Math.min(99999999.99, Number(nextMaxDiscount)) : null;

    const nextMinOrder =
      hasOwn('min_order_amount') || hasOwn('minOrderAmount')
        ? Number(body.min_order_amount ?? body.minOrderAmount ?? 0)
        : Number(cur.min_order_amount || 0);

    const hasUsageLimit = hasOwn('usage_limit') || hasOwn('usageLimit');
    const rawNextLimit = body.usage_limit ?? body.usageLimit;
    const nextUsageLimit = hasUsageLimit
      ? rawNextLimit !== null && rawNextLimit !== '' && Number(rawNextLimit) > 0
        ? Number(rawNextLimit)
        : null
      : cur.usage_limit;

    const nextUsedCount =
      hasOwn('used_count') || hasOwn('usedCount')
        ? Math.max(0, Number(body.used_count ?? body.usedCount ?? 0))
        : Number(cur.used_count || 0);

    const nextStartRaw = body.start_at ?? body.startAt ?? body.start_date ?? body.startDate;
    const nextEndRaw = body.end_at ?? body.endAt ?? body.end_date ?? body.endDate;
    const nextStartDate = body.start_date ?? body.startDate ?? formatDbDate(cur.start_date);
    const nextEndDate = body.end_date ?? body.endDate ?? formatDbDate(cur.end_date);
    const nextIsActive =
      hasOwn('is_active') || hasOwn('isActive')
        ? (body.is_active ?? body.isActive) ? 1 : 0
        : cur.is_active ? 1 : 0;

    const nextStartParsed = parseToLocalSqlDateTime(
      nextStartRaw !== undefined ? nextStartRaw : cur.start_at ?? nextStartDate,
      false,
    );
    const nextEndParsed = parseToLocalSqlDateTime(
      nextEndRaw !== undefined ? nextEndRaw : cur.end_at ?? nextEndDate,
      true,
    );
    if (!nextStartParsed || !nextEndParsed || nextStartParsed.epochMs >= nextEndParsed.epochMs) {
      throw new BadRequestException('Thời gian bắt đầu (start_at) phải nhỏ hơn thời gian kết thúc (end_at)!');
    }

    const hasTeaserInput = hasOwn('teaserStartAt') || hasOwn('teaser_start_at');
    const rawNextTeaser = body.teaserStartAt ?? body.teaser_start_at;
    let nextTeaserParsed: ParsedLocalDateTime | null = null;
    if (hasTeaserInput) {
      if (rawNextTeaser !== null && rawNextTeaser !== undefined && String(rawNextTeaser).trim() !== '') {
        nextTeaserParsed = parseToLocalSqlDateTime(rawNextTeaser, false);
        if (!nextTeaserParsed) {
          throw new BadRequestException(`Thời gian teaser_start_at không hợp lệ: '${rawNextTeaser}'!`);
        }
      }
    } else if (cur.teaser_start_at) {
      const existingTeaserStr = formatSqlDateTime(cur.teaser_start_at);
      nextTeaserParsed = existingTeaserStr ? parseToLocalSqlDateTime(existingTeaserStr, false) : null;
    }

    const nextDisplayMode =
      hasOwn('displayMode') || hasOwn('display_mode')
        ? normalizeDisplayMode(body.displayMode ?? body.display_mode, Boolean(nextTeaserParsed))
        : String(cur.display_mode || (nextTeaserParsed ? 'UPCOMING_TEASER' : 'LIVE')).toUpperCase();

    const nextPriority =
      hasOwn('priority')
        ? normalizePriority(body.priority, Number(cur.priority ?? 50))
        : Number(cur.priority ?? 50);

    const hasPosterInput =
      hasOwn('posterImageUrl') || hasOwn('poster_image_url') || hasOwn('posterImagePath') || hasOwn('poster_image_path');
    const nextPosterImageUrl = hasPosterInput
      ? String(body.posterImageUrl ?? body.poster_image_url ?? body.posterImagePath ?? body.poster_image_path ?? '')
          .trim()
          .slice(0, 500) || null
      : cur.poster_image_url || null;

    const hasWideInput =
      hasOwn('bannerWideUrl') ||
      hasOwn('banner_wide_url') ||
      hasOwn('bannerImageUrl') ||
      hasOwn('banner_image_url') ||
      hasOwn('bannerImagePath') ||
      hasOwn('banner_image_path');
    const nextBannerWideUrl = hasWideInput
      ? String(
          body.bannerWideUrl ??
            body.banner_wide_url ??
            body.bannerImageUrl ??
            body.banner_image_url ??
            body.bannerImagePath ??
            body.banner_image_path ??
            '',
        )
          .trim()
          .slice(0, 500) || null
      : cur.banner_wide_url || null;

    const hasCtaLabel = hasOwn('ctaLabel') || hasOwn('cta_label');
    const nextCtaLabel = hasCtaLabel
      ? String(body.ctaLabel ?? body.cta_label ?? '').trim().slice(0, 100) || null
      : cur.cta_label || null;

    const hasCtaUrl = hasOwn('ctaUrl') || hasOwn('cta_url');
    const nextCtaUrl = hasCtaUrl
      ? String(body.ctaUrl ?? body.cta_url ?? '').trim().slice(0, 500) || null
      : cur.cta_url || null;

    const hasEventMeta =
      hasOwn('eventMetadata') || hasOwn('event_metadata') || hasOwn('eventMetadataJson') || hasOwn('event_metadata_json');
    const eventMetaNormalized = hasEventMeta
      ? normalizeEventMetadataInput(
          body.eventMetadata ?? body.event_metadata ?? body.eventMetadataJson ?? body.event_metadata_json,
        )
      : {
          obj: parseEventMetadataSafe(cur.event_metadata_json),
          json: cur.event_metadata_json || null,
        };

    const nextAbTestEnabled =
      hasOwn('abTestEnabled') || hasOwn('ab_test_enabled')
        ? Boolean(body.abTestEnabled ?? body.ab_test_enabled)
        : Boolean(cur.ab_test_enabled);
    const hasAbVariants =
      hasOwn('abVariants') || hasOwn('ab_variants') || hasOwn('abVariantsJson') || hasOwn('ab_variants_json');
    const abVariantsNormalized = hasAbVariants
      ? normalizeAbVariantsInput(body.abVariants ?? body.ab_variants ?? body.abVariantsJson ?? body.ab_variants_json)
      : {
          obj: parseAbVariantsSafe(cur.ab_variants_json),
          json: cur.ab_variants_json || null,
        };
    const nextAbWinnerVariant =
      hasOwn('abWinnerVariant') || hasOwn('ab_winner_variant')
        ? normalizeAbWinnerVariant(body.abWinnerVariant ?? body.ab_winner_variant)
        : cur.ab_winner_variant
          ? String(cur.ab_winner_variant).trim().toUpperCase()
          : null;

    const nextCampaignTitle =
      hasOwn('campaignTitle') || hasOwn('campaign_title')
        ? String(body.campaignTitle ?? body.campaign_title ?? '').trim().slice(0, 255) || null
        : cur.campaign_title || null;
    const nextBannerHeadline =
      hasOwn('bannerHeadline') || hasOwn('banner_headline')
        ? String(body.bannerHeadline ?? body.banner_headline ?? '').trim().slice(0, 255) || null
        : cur.banner_headline || null;
    const nextBannerSubtext =
      hasOwn('bannerSubtext') || hasOwn('banner_subtext')
        ? String(body.bannerSubtext ?? body.banner_subtext ?? '').trim().slice(0, 500) || null
        : cur.banner_subtext || null;

    const hasPlacements =
      hasOwn('targetPlacements') || hasOwn('target_placements') || hasOwn('targetPlacementsJson') || hasOwn('target_placements_json');
    const nextTargetPlacementsArr = hasPlacements
      ? parseStringList(
          body.targetPlacements ?? body.target_placements ?? body.targetPlacementsJson ?? body.target_placements_json,
        ).map((p) => p.toUpperCase())
      : parseStringList(cur.target_placements_json).map((p) => p.toUpperCase());
    const nextTargetPlacementsJson = hasPlacements
      ? nextTargetPlacementsArr.length > 0
        ? JSON.stringify(nextTargetPlacementsArr).slice(0, 500)
        : null
      : cur.target_placements_json || null;

    const updRes = await executeQuery(
      `
      DECLARE @startDt DATETIME2 = CAST(@startAt AS DATETIME2);
      DECLARE @endDt DATETIME2 = CAST(@endAt AS DATETIME2);
      DECLARE @teaserDt DATETIME2 = CASE WHEN @teaserStartAt IS NOT NULL THEN CAST(@teaserStartAt AS DATETIME2) ELSE NULL END;
      DECLARE @lifecycle VARCHAR(30) = CASE
        WHEN @isActive = 0 THEN 'REVOKED'
        WHEN SYSDATETIME() < @startDt THEN 'SCHEDULED'
        WHEN SYSDATETIME() > @endDt THEN 'EXPIRED'
        ELSE 'ACTIVE'
      END;

      UPDATE dbo.promotions SET
        code = @code,
        voucher_code = @voucherCode,
        campaign_type = @campaignType,
        display_mode = @displayMode,
        teaser_start_at = @teaserDt,
        campaign_title = @campaignTitle,
        banner_headline = @bannerHeadline,
        banner_subtext = @bannerSubtext,
        poster_image_url = @posterImageUrl,
        banner_wide_url = @bannerWideUrl,
        cta_label = @ctaLabel,
        cta_url = @ctaUrl,
        priority = @priority,
        event_metadata_json = @eventMetadataJson,
        ab_test_enabled = @abTestEnabled,
        ab_variants_json = @abVariantsJson,
        ab_winner_variant = @abWinnerVariant,
        target_placements_json = @targetPlacementsJson,
        description = @description,
        discount_percentage = @discount,
        discount_percent = @discountDec,
        max_discount = @maxDiscount,
        max_discount_amount = @maxDiscountAmt,
        min_order_amount = @minOrder,
        usage_limit = @usageLimit,
        used_count = @usedCount,
        start_date = @startDate,
        end_date = @endDate,
        start_at = @startDt,
        end_at = @endDt,
        is_active = @isActive,
        lifecycle_status = @lifecycle,
        updated_at = GETDATE()
      OUTPUT INSERTED.lifecycle_status, INSERTED.campaign_code, INSERTED.branch_id
      WHERE id = @id
      `,
      {
        id: { type: sql.Int, value: id },
        code: { type: sql.NVarChar(50), value: nextCode },
        voucherCode: { type: sql.VarChar(64), value: nextCode },
        campaignType: { type: sql.VarChar(30), value: nextCampaignType },
        displayMode: { type: sql.VarChar(20), value: nextDisplayMode },
        teaserStartAt: { type: sql.VarChar(30), value: nextTeaserParsed ? nextTeaserParsed.sqlStr : null },
        campaignTitle: { type: sql.NVarChar(255), value: nextCampaignTitle },
        bannerHeadline: { type: sql.NVarChar(255), value: nextBannerHeadline },
        bannerSubtext: { type: sql.NVarChar(500), value: nextBannerSubtext },
        posterImageUrl: { type: sql.NVarChar(500), value: nextPosterImageUrl },
        bannerWideUrl: { type: sql.NVarChar(500), value: nextBannerWideUrl },
        ctaLabel: { type: sql.NVarChar(100), value: nextCtaLabel },
        ctaUrl: { type: sql.NVarChar(500), value: nextCtaUrl },
        priority: { type: sql.Int, value: nextPriority },
        eventMetadataJson: { type: sql.NVarChar(sql.MAX), value: eventMetaNormalized.json },
        abTestEnabled: { type: sql.Bit, value: nextAbTestEnabled ? 1 : 0 },
        abVariantsJson: { type: sql.NVarChar(sql.MAX), value: abVariantsNormalized.json },
        abWinnerVariant: { type: sql.VarChar(10), value: nextAbWinnerVariant },
        targetPlacementsJson: { type: sql.NVarChar(500), value: nextTargetPlacementsJson },
        description: { type: sql.NVarChar(255), value: nextDesc },
        discount: { type: sql.Int, value: nextDiscountInt },
        discountDec: { type: sql.Decimal(5, 2), value: nextDiscount },
        maxDiscount: { type: sql.Decimal(10, 2), value: nextLegacyMaxDiscount },
        maxDiscountAmt: { type: sql.Decimal(18, 2), value: nextMaxDiscount !== null && nextMaxDiscount !== undefined ? Number(nextMaxDiscount) : null },
        minOrder: { type: sql.Decimal(10, 2), value: nextMinOrder },
        usageLimit: { type: sql.Int, value: nextUsageLimit },
        usedCount: { type: sql.Int, value: nextUsedCount },
        startDate: { type: sql.Date, value: nextStartParsed.dateStr },
        endDate: { type: sql.Date, value: nextEndParsed.dateStr },
        startAt: { type: sql.VarChar(30), value: nextStartParsed.sqlStr },
        endAt: { type: sql.VarChar(30), value: nextEndParsed.sqlStr },
        isActive: { type: sql.Bit, value: nextIsActive },
      },
    );

    const updatedLifecycle = String(updRes[0]?.lifecycle_status || (nextIsActive ? 'ACTIVE' : 'REVOKED'));
    const resolvedCampCode = updRes[0]?.campaign_code || cur.campaign_code || nextCode;
    const resolvedBranchId = updRes[0]?.branch_id !== null && updRes[0]?.branch_id !== undefined ? Number(updRes[0].branch_id) : null;

    if (updatedLifecycle === 'REVOKED' || updatedLifecycle === 'EXPIRED') {
      this.clearTeaserKeysForPromotion(id);
      this.courtStatusGateway.broadcastCampaignExpired({
        promotionId: id,
        campaignCode: resolvedCampCode,
        campaignTitle: nextCampaignTitle || nextDesc || nextCode,
        bannerHeadline: nextBannerHeadline || nextCampaignTitle || nextDesc || nextCode,
        voucherCode: nextCode,
        branchId: resolvedBranchId,
        campaignType: nextCampaignType,
        campaign_type: nextCampaignType,
        discountPercent: nextDiscount,
        lifecycleStatus: updatedLifecycle,
        action: updatedLifecycle === 'REVOKED' ? 'revoke' : 'expire',
        timestamp: new Date().toISOString(),
      });
    } else {
      this.courtStatusGateway.broadcastCampaignUpdated({
        promotionId: id,
        campaignCode: resolvedCampCode,
        campaignTitle: nextCampaignTitle || nextDesc || nextCode,
        bannerHeadline: nextBannerHeadline || nextCampaignTitle || nextDesc || nextCode,
        voucherCode: nextCode,
        branchId: resolvedBranchId,
        campaignType: nextCampaignType,
        campaign_type: nextCampaignType,
        displayMode: nextDisplayMode,
        display_mode: nextDisplayMode,
        teaserStartAt: nextTeaserParsed ? nextTeaserParsed.isoLocal : null,
        teaser_start_at: nextTeaserParsed ? nextTeaserParsed.isoLocal : null,
        posterImageUrl: nextPosterImageUrl,
        poster_image_url: nextPosterImageUrl,
        bannerWideUrl: nextBannerWideUrl,
        banner_wide_url: nextBannerWideUrl,
        ctaLabel: nextCtaLabel,
        cta_label: nextCtaLabel,
        ctaUrl: nextCtaUrl,
        cta_url: nextCtaUrl,
        priority: nextPriority,
        eventMetadata: eventMetaNormalized.obj,
        event_metadata: eventMetaNormalized.obj,
        abTestEnabled: nextAbTestEnabled,
        ab_test_enabled: nextAbTestEnabled,
        abVariants: abVariantsNormalized.obj,
        ab_variants: abVariantsNormalized.obj,
        abWinnerVariant: nextAbWinnerVariant,
        ab_winner_variant: nextAbWinnerVariant,
        targetPlacements: nextTargetPlacementsArr,
        target_placements: nextTargetPlacementsArr,
        discountPercent: nextDiscount,
        lifecycleStatus: updatedLifecycle,
        startAt: nextStartParsed.isoLocal,
        endAt: nextEndParsed.isoLocal,
        action: 'update',
        timestamp: new Date().toISOString(),
      });
    }

    return { success: true, message: `Đã cập nhật mã khuyến mãi "${nextCode}" thành công!` };
  }

  /**
   * Xóa chương trình khuyến mãi (Admin)
   */
  async deletePromotion(id: number) {
    const deleted = await executeQuery(
      `
      DELETE FROM dbo.promotions
      OUTPUT DELETED.id, DELETED.campaign_code, DELETED.voucher_code, DELETED.code,
             DELETED.campaign_title, DELETED.branch_id
      WHERE id = @id
      `,
      {
        id: { type: sql.Int, value: id },
      },
    );
    this.clearTeaserKeysForPromotion(id);
    if (deleted.length > 0) {
      const row = deleted[0];
      this.courtStatusGateway.broadcastCampaignExpired({
        promotionId: Number(row.id),
        campaignCode: row.campaign_code || row.voucher_code || row.code,
        campaignTitle: row.campaign_title || null,
        voucherCode: row.voucher_code || row.code,
        branchId: row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null,
        lifecycleStatus: 'REVOKED',
        action: 'revoke',
        timestamp: new Date().toISOString(),
      });
    }
    return { success: true, message: 'Đã xóa mã khuyến mãi thành công!' };
  }

  private normalizeDateStr(raw?: string | Date | null): string | null {
    if (!raw) return null;
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      return `${raw.getFullYear()}-${pad2(raw.getMonth() + 1)}-${pad2(raw.getDate())}`;
    }
    const str = String(raw).trim();
    const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) {
      return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`;
    }
    return null;
  }

  /**
   * Alias tên tường minh cho syncCampaign (phục vụ caller gọi syncCampaignFromAI)
   */
  async syncCampaignFromAI(
    rawBody: any,
    options?: {
      legacyMinDiscount?: number;
      legacySyncStatus?: string;
      defaultUsageLimitIfOmitted?: number | null;
    },
  ) {
    return this.syncCampaign(rawBody, options);
  }

  /**
   * [Internal Phase 2 / v2.0] Đồng bộ trọn gói chiến dịch AI Marketing Co-Pilot Stage 5 vào dbo.promotions
   * - Hỗ trợ đầy đủ camelCase & snake_case (bao gồm campaign_type, display_mode, teaser_start_at,
   *   banner_wide_url, poster_image_url, cta_label, cta_url, priority, event_metadata_json)
   * - Cho phép discount_percent = 0 khi campaign_type !== 'PROMOTION' (TOURNAMENT / COMPETITION / EVENT / ANNOUNCEMENT)
   * - Giữ nguyên rào chắn 1..40% (hoặc 1..95% khi allow_floor_override=true) cho PROMOTION
   * - MSSQL Transaction UPSERT (khớp campaign_code hoặc UPPER(code) = UPPER(voucher_code))
   * - Tự động tính lifecycle_status (SCHEDULED | ACTIVE | EXPIRED) bằng SYSDATETIME()
   * - Phát Socket.io 'marketing:campaign_updated' (và 'marketing:campaign_activated' nếu vừa bước vào teaser window + 'marketing:updated')
   */
  async syncCampaign(
    rawBody: any,
    options?: {
      legacyMinDiscount?: number;
      legacySyncStatus?: string;
      defaultUsageLimitIfOmitted?: number | null;
    },
  ) {
    if (!this.schemaReady) {
      await this.ensurePromotionsSchema();
    }

    // Cho phép hợp nhất nếu caller gửi cấu trúc lồng promotion_payload / homepage_banner_payload
    const body = {
      ...(rawBody?.homepage_banner_payload || {}),
      ...(rawBody?.promotion_payload || {}),
      ...(rawBody || {}),
    };

    const campaignType = normalizeCampaignType(body.campaignType ?? body.campaign_type, 'PROMOTION');
    const isNonPromo = campaignType !== 'PROMOTION';

    const rawCampaignCode = body.campaignCode ?? body.campaign_code ?? body.campaignId ?? body.campaign_id;
    const rawVoucher = body.voucherCode ?? body.voucher_code ?? body.code;

    const effectiveVoucherRaw =
      rawVoucher && String(rawVoucher).trim()
        ? String(rawVoucher).trim()
        : isNonPromo && rawCampaignCode && String(rawCampaignCode).trim()
          ? String(rawCampaignCode).trim()
          : null;

    if (!effectiveVoucherRaw) {
      throw new BadRequestException(
        isNonPromo
          ? 'Thiếu mã chiến dịch (campaignCode / voucherCode / code) để đồng bộ!'
          : 'Thiếu mã voucher (voucher_code / voucherCode / code) để đồng bộ!',
      );
    }
    const cleanVoucherCode = effectiveVoucherRaw.toUpperCase().slice(0, 64);
    const legacyCode = cleanVoucherCode.slice(0, 50);

    const campaignCode =
      rawCampaignCode && String(rawCampaignCode).trim()
        ? String(rawCampaignCode).trim().slice(0, 64)
        : cleanVoucherCode;

    const allowFloorOverride = Boolean(body.allowFloorOverride ?? body.allow_floor_override ?? false);
    const rawFloor = body.priceFloorPct ?? body.price_floor_pct;
    const priceFloorPct =
      rawFloor !== undefined && rawFloor !== null && Number.isFinite(Number(rawFloor))
        ? Math.max(5, Math.min(95, Number(rawFloor)))
        : 60.0;

    const rawDiscount =
      body.discountPercent ?? body.discount_percent ?? body.discountPercentage ?? body.discount_percentage;
    const discountPercent =
      isNonPromo && (rawDiscount === undefined || rawDiscount === null || rawDiscount === '')
        ? 0
        : Number(rawDiscount);
    const minDiscount = isNonPromo ? 0 : (options?.legacyMinDiscount ?? 1);
    const maxAllowedDiscount = allowFloorOverride ? 95 : 40;

    if (!Number.isFinite(discountPercent) || discountPercent < minDiscount || discountPercent > maxAllowedDiscount) {
      throw new BadRequestException(
        allowFloorOverride
          ? `Mức giảm giá không hợp lệ (${rawDiscount}%): khi bật allow_floor_override chỉ cho phép trong [${minDiscount}%, 95%]!`
          : `Mức giảm giá không hợp lệ (${rawDiscount}%): chỉ cho phép trong ngưỡng an toàn Guardrails [${minDiscount}%, 40%] (tương ứng sàn giá ${priceFloorPct}%)!`,
      );
    }
    const legacyDiscountInt = isNonPromo
      ? Math.min(100, Math.max(0, Math.round(discountPercent)))
      : Math.min(100, Math.max(1, Math.round(discountPercent)));

    const now = new Date();
    const defaultStart = formatDateAsLocalParts(now);
    const defaultEnd = formatDateAsLocalParts(new Date(now.getTime() + 30 * 86400000));

    const rawStartAt = body.startAt ?? body.start_at ?? body.startDate ?? body.start_date;
    const rawEndAt = body.endAt ?? body.end_at ?? body.validUntil ?? body.valid_until ?? body.endDate ?? body.end_date;

    const startParsed = rawStartAt !== undefined && rawStartAt !== null && String(rawStartAt).trim() !== ''
      ? parseToLocalSqlDateTime(rawStartAt, false)
      : defaultStart;
    const endParsed = rawEndAt !== undefined && rawEndAt !== null && String(rawEndAt).trim() !== ''
      ? parseToLocalSqlDateTime(rawEndAt, true)
      : defaultEnd;

    if (!startParsed) {
      throw new BadRequestException(`Thời gian bắt đầu (start_at) không hợp lệ: '${rawStartAt}'!`);
    }
    if (!endParsed) {
      throw new BadRequestException(`Thời gian kết thúc (end_at) không hợp lệ: '${rawEndAt}'!`);
    }
    if (startParsed.epochMs >= endParsed.epochMs) {
      throw new BadRequestException(
        `Rào chắn thời gian: start_at (${startParsed.isoLocal}) phải nhỏ hơn end_at (${endParsed.isoLocal})!`,
      );
    }

    const rawTeaserStartAt = body.teaserStartAt ?? body.teaser_start_at;
    const teaserParsed =
      rawTeaserStartAt !== undefined && rawTeaserStartAt !== null && String(rawTeaserStartAt).trim() !== ''
        ? parseToLocalSqlDateTime(rawTeaserStartAt, false)
        : null;
    if (
      rawTeaserStartAt !== undefined &&
      rawTeaserStartAt !== null &&
      String(rawTeaserStartAt).trim() !== '' &&
      !teaserParsed
    ) {
      throw new BadRequestException(`Thời gian teaser_start_at không hợp lệ: '${rawTeaserStartAt}'!`);
    }
    if (teaserParsed && teaserParsed.epochMs > endParsed.epochMs) {
      throw new BadRequestException(
        `Rào chắn thời gian: teaser_start_at (${teaserParsed.isoLocal}) không được lớn hơn end_at (${endParsed.isoLocal})!`,
      );
    }

    const displayMode = normalizeDisplayMode(body.displayMode ?? body.display_mode, Boolean(teaserParsed));
    const priority = normalizePriority(body.priority, 50);

    const playDateFrom = this.normalizeDateStr(body.playDateFrom ?? body.play_date_from);
    const playDateTo = this.normalizeDateStr(body.playDateTo ?? body.play_date_to);
    if (playDateFrom && playDateTo && playDateFrom > playDateTo) {
      throw new BadRequestException(`play_date_from (${playDateFrom}) không được lớn hơn play_date_to (${playDateTo})!`);
    }

    const rawMaxDiscount = body.maxDiscountAmount ?? body.max_discount_amount ?? body.maxDiscount ?? body.max_discount;
    const maxDiscountAmount =
      rawMaxDiscount !== undefined && rawMaxDiscount !== null && Number(rawMaxDiscount) > 0
        ? Number(rawMaxDiscount)
        : null;
    const legacyMaxDiscount =
      maxDiscountAmount !== null ? Math.min(99999999.99, maxDiscountAmount) : null;

    const rawMinOrder = body.minOrderAmount ?? body.min_order_amount;
    const minOrderAmount =
      rawMinOrder !== undefined && rawMinOrder !== null && Number(rawMinOrder) > 0 ? Number(rawMinOrder) : 0;

    const rawUsageLimit = body.usageLimit ?? body.usage_limit ?? body.maxUses ?? body.max_uses;
    let usageLimit: number | null;
    if (rawUsageLimit === null || rawUsageLimit === '') {
      usageLimit = null;
    } else if (rawUsageLimit !== undefined) {
      const parsedNum = Math.round(Number(rawUsageLimit));
      usageLimit = Number.isFinite(parsedNum) && parsedNum > 0 ? parsedNum : null;
    } else {
      usageLimit = options?.defaultUsageLimitIfOmitted ?? null;
    }

    const rawBranchId = body.branchId ?? body.branch_id;
    const branchId =
      rawBranchId !== undefined && rawBranchId !== null && String(rawBranchId).trim() !== '' && Number.isFinite(Number(rawBranchId))
        ? Number(rawBranchId)
        : null;

    const branchName = String(body.branchName ?? body.branch_name ?? '').trim();
    const campaignTitle = String(
      body.campaignTitle ?? body.campaign_title ?? body.campaignName ?? body.campaign_name ?? '',
    )
      .trim()
      .slice(0, 255) || null;
    const bannerHeadline = String(
      body.bannerHeadline ?? body.banner_headline ?? body.homepage_banner_headline ?? body.headline ?? campaignTitle ?? '',
    )
      .trim()
      .slice(0, 255) || null;
    const bannerSubtext = String(
      body.bannerSubtext ?? body.banner_subtext ?? body.homepage_banner_subtext ?? body.subtext ?? '',
    )
      .trim()
      .slice(0, 500) || null;
    const socialPostContent =
      body.socialPostContent !== undefined || body.social_post_content !== undefined
        ? String(body.socialPostContent ?? body.social_post_content ?? '')
        : null;
    const posterImageUrl = String(
      body.posterImageUrl ?? body.poster_image_url ?? body.posterImagePath ?? body.poster_image_path ?? '',
    )
      .trim()
      .slice(0, 500) || null;
    const bannerWideUrl = String(
      body.bannerWideUrl ??
        body.banner_wide_url ??
        body.bannerImageUrl ??
        body.banner_image_url ??
        body.bannerImagePath ??
        body.banner_image_path ??
        '',
    )
      .trim()
      .slice(0, 500) || null;
    const ctaLabel = String(body.ctaLabel ?? body.cta_label ?? '').trim().slice(0, 100) || null;
    const ctaUrl = String(body.ctaUrl ?? body.cta_url ?? '').trim().slice(0, 500) || null;
    const { obj: eventMetadataObj, json: eventMetadataJson } = normalizeEventMetadataInput(
      body.eventMetadata ?? body.event_metadata ?? body.eventMetadataJson ?? body.event_metadata_json,
    );
    const hasAbTestEnabledInput =
      Object.prototype.hasOwnProperty.call(body, 'abTestEnabled') ||
      Object.prototype.hasOwnProperty.call(body, 'ab_test_enabled');
    const inputAbTestEnabled = Boolean(body.abTestEnabled ?? body.ab_test_enabled ?? false);

    const hasAbVariantsInput =
      Object.prototype.hasOwnProperty.call(body, 'abVariants') ||
      Object.prototype.hasOwnProperty.call(body, 'ab_variants') ||
      Object.prototype.hasOwnProperty.call(body, 'abVariantsJson') ||
      Object.prototype.hasOwnProperty.call(body, 'ab_variants_json');
    const inputAbVariants = hasAbVariantsInput
      ? normalizeAbVariantsInput(body.abVariants ?? body.ab_variants ?? body.abVariantsJson ?? body.ab_variants_json)
      : { obj: null, json: null };

    const hasAbWinnerInput =
      Object.prototype.hasOwnProperty.call(body, 'abWinnerVariant') ||
      Object.prototype.hasOwnProperty.call(body, 'ab_winner_variant');
    const inputAbWinnerVariant = hasAbWinnerInput
      ? normalizeAbWinnerVariant(body.abWinnerVariant ?? body.ab_winner_variant)
      : null;

    const targetPlacementsArr = parseStringList(
      body.targetPlacements ?? body.target_placements ?? body.targetPlacementsJson ?? body.target_placements_json,
    ).map((p) => p.toUpperCase());
    const finalTargetPlacements =
      targetPlacementsArr.length > 0 ? targetPlacementsArr : ['HOMEPAGE_BANNER', 'COURT_GRID'];
    const targetPlacementsJson = JSON.stringify(finalTargetPlacements).slice(0, 500);

    const sportTypesArr = parseStringList(
      body.sportTypes ?? body.sport_types ?? body.sportTypesJson ?? body.sport_types_json ?? body.sportType ?? body.sport_type,
    );
    const sportTypesJson = sportTypesArr.length > 0 ? JSON.stringify(sportTypesArr).slice(0, 500) : null;

    const rawWindow = body.applicableTimeWindow ?? body.applicable_time_window ?? body.targetSlot ?? body.target_slot;
    const applicableTimeWindow =
      rawWindow && String(rawWindow).trim()
        ? String(rawWindow).trim().replace(/\s+/g, '').slice(0, 50)
        : null;

    const bonusPerksArr = parseStringList(
      body.bonusPerks ?? body.bonus_perks ?? body.bonusPerksJson ?? body.bonus_perks_json,
    );
    const bonusPerksJson = bonusPerksArr.length > 0 ? JSON.stringify(bonusPerksArr).slice(0, 1000) : null;

    const approvedBy = String(body.approvedBy ?? body.approved_by ?? body.createdBy ?? body.created_by ?? 'Admin')
      .trim()
      .slice(0, 100);

    const rawAction = String(body.action || 'publish').toLowerCase();
    const legacyAction: 'publish' | 'generate' | 'update' =
      rawAction === 'generate' ? 'generate' : rawAction === 'update' ? 'update' : 'publish';

    const fallbackDescParts = [
      `[AI Marketing${isNonPromo ? ` • ${campaignType}` : ''}] ${campaignTitle || cleanVoucherCode}`,
      branchName || null,
      sportTypesArr.length > 0 ? sportTypesArr.join(', ') : null,
      applicableTimeWindow || null,
      discountPercent > 0 ? `Giảm ${discountPercent}%` : null,
    ].filter(Boolean);
    const description = String(body.description || fallbackDescParts.join(' • '))
      .trim()
      .slice(0, 255);

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    let promotionId: number;
    let isExistingUpdate = false;
    let lifecycleStatus = 'ACTIVE';
    let isInTeaserWindow = false;
    let isEndingSoon = false;
    let persistedUsedCount = 0;
    let persistedRevenue = 0;
    let persistedAbTestEnabled = inputAbTestEnabled;
    let persistedAbVariantsObj: Record<string, any> | null = inputAbVariants.obj;
    let persistedAbVariantsJson: string | null = inputAbVariants.json;
    let persistedAbWinnerVariant: string | null = inputAbWinnerVariant;
    let dbCreatedAt: string | null = null;
    let dbSyncedAt: string | null = null;

    try {
      const checkReq = new sql.Request(transaction);
      checkReq.input('campaignCode', sql.VarChar(64), campaignCode);
      checkReq.input('legacyCode', sql.NVarChar(50), legacyCode);
      checkReq.input('voucherCode', sql.VarChar(64), cleanVoucherCode);

      // Ưu tiên khớp UNIQUE `code` trước để tuyệt đối tránh lỗi trùng khóa 2627 khi đồng bộ lại
      const existingRes = await checkReq.query(`
        SELECT TOP 1
          id, code, campaign_code,
          poster_image_url, banner_wide_url, campaign_title, banner_headline, banner_subtext,
          campaign_type, display_mode, teaser_start_at, cta_label, cta_url, priority, event_metadata_json,
          ISNULL(ab_test_enabled, 0) AS ab_test_enabled, ab_variants_json, ab_winner_variant,
          ISNULL(used_count, 0) AS used_count,
          ISNULL(revenue_generated, 0) AS revenue_generated
        FROM dbo.promotions WITH (UPDLOCK, HOLDLOCK)
        WHERE UPPER(code) = @legacyCode
           OR UPPER(voucher_code) = @voucherCode
           OR (@campaignCode IS NOT NULL AND campaign_code = @campaignCode)
        ORDER BY
          CASE
            WHEN UPPER(code) = @legacyCode THEN 0
            WHEN campaign_code = @campaignCode THEN 1
            ELSE 2
          END,
          id DESC
      `);

      if (existingRes.recordset.length > 0) {
        isExistingUpdate = true;
        const existingRow = existingRes.recordset[0];
        promotionId = Number(existingRow.id);
        persistedAbTestEnabled = hasAbTestEnabledInput ? inputAbTestEnabled : Boolean(existingRow.ab_test_enabled);
        persistedAbVariantsJson = hasAbVariantsInput ? inputAbVariants.json : (existingRow.ab_variants_json || null);
        persistedAbVariantsObj = hasAbVariantsInput
          ? inputAbVariants.obj
          : parseAbVariantsSafe(existingRow.ab_variants_json);
        persistedAbWinnerVariant = hasAbWinnerInput
          ? inputAbWinnerVariant
          : existingRow.ab_winner_variant
            ? String(existingRow.ab_winner_variant).trim().toUpperCase()
            : null;

        const updateReq = new sql.Request(transaction);
        updateReq.input('id', sql.Int, promotionId);
        updateReq.input('code', sql.NVarChar(50), legacyCode);
        updateReq.input('campaignCode', sql.VarChar(64), campaignCode);
        updateReq.input('voucherCode', sql.VarChar(64), cleanVoucherCode);
        updateReq.input('campaignType', sql.VarChar(30), campaignType);
        updateReq.input('displayMode', sql.VarChar(20), displayMode);
        updateReq.input('teaserStartAt', sql.VarChar(30), teaserParsed ? teaserParsed.sqlStr : null);
        updateReq.input('campaignTitle', sql.NVarChar(255), campaignTitle);
        updateReq.input('description', sql.NVarChar(255), description);
        updateReq.input('bannerHeadline', sql.NVarChar(255), bannerHeadline);
        updateReq.input('bannerSubtext', sql.NVarChar(500), bannerSubtext);
        updateReq.input('socialPostContent', sql.NVarChar(sql.MAX), socialPostContent);
        updateReq.input('posterImageUrl', sql.NVarChar(500), posterImageUrl);
        updateReq.input('bannerWideUrl', sql.NVarChar(500), bannerWideUrl);
        updateReq.input('ctaLabel', sql.NVarChar(100), ctaLabel);
        updateReq.input('ctaUrl', sql.NVarChar(500), ctaUrl);
        updateReq.input('priority', sql.Int, priority);
        updateReq.input('eventMetadataJson', sql.NVarChar(sql.MAX), eventMetadataJson);
        updateReq.input('abTestEnabled', sql.Bit, persistedAbTestEnabled ? 1 : 0);
        updateReq.input('abVariantsJson', sql.NVarChar(sql.MAX), persistedAbVariantsJson);
        updateReq.input('abWinnerVariant', sql.VarChar(10), persistedAbWinnerVariant);
        updateReq.input('targetPlacementsJson', sql.NVarChar(500), targetPlacementsJson);
        updateReq.input('branchId', sql.Int, branchId);
        updateReq.input('sportTypesJson', sql.NVarChar(500), sportTypesJson);
        updateReq.input('applicableTimeWindow', sql.VarChar(50), applicableTimeWindow);
        updateReq.input('playDateFrom', sql.Date, playDateFrom);
        updateReq.input('playDateTo', sql.Date, playDateTo);
        updateReq.input('startDate', sql.Date, startParsed.dateStr);
        updateReq.input('endDate', sql.Date, endParsed.dateStr);
        updateReq.input('startAt', sql.VarChar(30), startParsed.sqlStr);
        updateReq.input('endAt', sql.VarChar(30), endParsed.sqlStr);
        updateReq.input('discountInt', sql.Int, legacyDiscountInt);
        updateReq.input('discountDec', sql.Decimal(5, 2), discountPercent);
        updateReq.input('maxDiscount', sql.Decimal(10, 2), legacyMaxDiscount);
        updateReq.input('maxDiscountAmount', sql.Decimal(18, 2), maxDiscountAmount);
        updateReq.input('minOrder', sql.Decimal(10, 2), minOrderAmount);
        updateReq.input('priceFloorPct', sql.Decimal(5, 2), priceFloorPct);
        updateReq.input('allowFloorOverride', sql.Bit, allowFloorOverride ? 1 : 0);
        updateReq.input('bonusPerksJson', sql.NVarChar(1000), bonusPerksJson);
        updateReq.input('usageLimit', sql.Int, usageLimit);
        updateReq.input('approvedBy', sql.NVarChar(100), approvedBy);

        const updRes = await updateReq.query(`
          DECLARE @startDt DATETIME2 = CAST(@startAt AS DATETIME2);
          DECLARE @endDt DATETIME2 = CAST(@endAt AS DATETIME2);
          DECLARE @teaserDt DATETIME2 = CASE WHEN @teaserStartAt IS NOT NULL THEN CAST(@teaserStartAt AS DATETIME2) ELSE NULL END;
          DECLARE @nowDt DATETIME2 = SYSDATETIME();
          DECLARE @computedLifecycle VARCHAR(30) = CASE
            WHEN @nowDt < @startDt THEN 'SCHEDULED'
            WHEN @nowDt > @endDt THEN 'EXPIRED'
            ELSE 'ACTIVE'
          END;
          DECLARE @computedActive BIT = CASE WHEN @computedLifecycle IN ('SCHEDULED', 'ACTIVE') THEN 1 ELSE 0 END;

          UPDATE dbo.promotions
          SET code = @code,
              campaign_code = @campaignCode,
              voucher_code = @voucherCode,
              campaign_type = @campaignType,
              display_mode = @displayMode,
              teaser_start_at = @teaserDt,
              campaign_title = @campaignTitle,
              description = @description,
              banner_headline = @bannerHeadline,
              banner_subtext = @bannerSubtext,
              social_post_content = @socialPostContent,
              poster_image_url = @posterImageUrl,
              banner_wide_url = @bannerWideUrl,
              cta_label = @ctaLabel,
              cta_url = @ctaUrl,
              priority = @priority,
              event_metadata_json = @eventMetadataJson,
              ab_test_enabled = @abTestEnabled,
              ab_variants_json = @abVariantsJson,
              ab_winner_variant = @abWinnerVariant,
              target_placements_json = @targetPlacementsJson,
              branch_id = @branchId,
              sport_types_json = @sportTypesJson,
              applicable_time_window = @applicableTimeWindow,
              play_date_from = @playDateFrom,
              play_date_to = @playDateTo,
              start_date = @startDate,
              end_date = @endDate,
              start_at = @startDt,
              end_at = @endDt,
              discount_percentage = @discountInt,
              discount_percent = @discountDec,
              max_discount = @maxDiscount,
              max_discount_amount = @maxDiscountAmount,
              min_order_amount = @minOrder,
              price_floor_pct = @priceFloorPct,
              allow_floor_override = @allowFloorOverride,
              bonus_perks_json = @bonusPerksJson,
              usage_limit = @usageLimit,
              lifecycle_status = @computedLifecycle,
              is_active = @computedActive,
              approved_by = @approvedBy,
              synced_at = @nowDt,
              updated_at = GETDATE()
          OUTPUT INSERTED.id, INSERTED.lifecycle_status,
                 ISNULL(INSERTED.used_count, 0) AS used_count,
                 ISNULL(INSERTED.revenue_generated, 0) AS revenue_generated,
                 INSERTED.created_at,
                 INSERTED.synced_at,
                 CASE
                   WHEN INSERTED.lifecycle_status = 'SCHEDULED'
                    AND INSERTED.teaser_start_at IS NOT NULL
                    AND @nowDt >= INSERTED.teaser_start_at
                    AND @nowDt < INSERTED.start_at
                   THEN 1 ELSE 0
                 END AS is_in_teaser_window,
                 CASE
                   WHEN INSERTED.end_at IS NOT NULL AND INSERTED.end_at <= DATEADD(HOUR, 24, @nowDt)
                   THEN 1 ELSE 0
                 END AS is_ending_soon
          WHERE id = @id
        `);

        const r = updRes.recordset[0];
        lifecycleStatus = String(r?.lifecycle_status || 'ACTIVE');
        isInTeaserWindow = Boolean(r?.is_in_teaser_window);
        isEndingSoon = Boolean(r?.is_ending_soon);
        persistedUsedCount = Number(r?.used_count || 0);
        persistedRevenue = Number(r?.revenue_generated || 0);
        dbCreatedAt = formatSqlDateTime(r?.created_at);
        dbSyncedAt = formatSqlDateTime(r?.synced_at);
      } else {
        const insertReq = new sql.Request(transaction);
        insertReq.input('code', sql.NVarChar(50), legacyCode);
        insertReq.input('campaignCode', sql.VarChar(64), campaignCode);
        insertReq.input('voucherCode', sql.VarChar(64), cleanVoucherCode);
        insertReq.input('campaignType', sql.VarChar(30), campaignType);
        insertReq.input('displayMode', sql.VarChar(20), displayMode);
        insertReq.input('teaserStartAt', sql.VarChar(30), teaserParsed ? teaserParsed.sqlStr : null);
        insertReq.input('campaignTitle', sql.NVarChar(255), campaignTitle);
        insertReq.input('description', sql.NVarChar(255), description);
        insertReq.input('bannerHeadline', sql.NVarChar(255), bannerHeadline);
        insertReq.input('bannerSubtext', sql.NVarChar(500), bannerSubtext);
        insertReq.input('socialPostContent', sql.NVarChar(sql.MAX), socialPostContent);
        insertReq.input('posterImageUrl', sql.NVarChar(500), posterImageUrl);
        insertReq.input('bannerWideUrl', sql.NVarChar(500), bannerWideUrl);
        insertReq.input('ctaLabel', sql.NVarChar(100), ctaLabel);
        insertReq.input('ctaUrl', sql.NVarChar(500), ctaUrl);
        insertReq.input('priority', sql.Int, priority);
        insertReq.input('eventMetadataJson', sql.NVarChar(sql.MAX), eventMetadataJson);
        insertReq.input('abTestEnabled', sql.Bit, persistedAbTestEnabled ? 1 : 0);
        insertReq.input('abVariantsJson', sql.NVarChar(sql.MAX), persistedAbVariantsJson);
        insertReq.input('abWinnerVariant', sql.VarChar(10), persistedAbWinnerVariant);
        insertReq.input('targetPlacementsJson', sql.NVarChar(500), targetPlacementsJson);
        insertReq.input('branchId', sql.Int, branchId);
        insertReq.input('sportTypesJson', sql.NVarChar(500), sportTypesJson);
        insertReq.input('applicableTimeWindow', sql.VarChar(50), applicableTimeWindow);
        insertReq.input('playDateFrom', sql.Date, playDateFrom);
        insertReq.input('playDateTo', sql.Date, playDateTo);
        insertReq.input('startDate', sql.Date, startParsed.dateStr);
        insertReq.input('endDate', sql.Date, endParsed.dateStr);
        insertReq.input('startAt', sql.VarChar(30), startParsed.sqlStr);
        insertReq.input('endAt', sql.VarChar(30), endParsed.sqlStr);
        insertReq.input('discountInt', sql.Int, legacyDiscountInt);
        insertReq.input('discountDec', sql.Decimal(5, 2), discountPercent);
        insertReq.input('maxDiscount', sql.Decimal(10, 2), legacyMaxDiscount);
        insertReq.input('maxDiscountAmount', sql.Decimal(18, 2), maxDiscountAmount);
        insertReq.input('minOrder', sql.Decimal(10, 2), minOrderAmount);
        insertReq.input('priceFloorPct', sql.Decimal(5, 2), priceFloorPct);
        insertReq.input('allowFloorOverride', sql.Bit, allowFloorOverride ? 1 : 0);
        insertReq.input('bonusPerksJson', sql.NVarChar(1000), bonusPerksJson);
        insertReq.input('usageLimit', sql.Int, usageLimit);
        insertReq.input('approvedBy', sql.NVarChar(100), approvedBy);

        const insRes = await insertReq.query(`
          DECLARE @startDt DATETIME2 = CAST(@startAt AS DATETIME2);
          DECLARE @endDt DATETIME2 = CAST(@endAt AS DATETIME2);
          DECLARE @teaserDt DATETIME2 = CASE WHEN @teaserStartAt IS NOT NULL THEN CAST(@teaserStartAt AS DATETIME2) ELSE NULL END;
          DECLARE @nowDt DATETIME2 = SYSDATETIME();
          DECLARE @computedLifecycle VARCHAR(30) = CASE
            WHEN @nowDt < @startDt THEN 'SCHEDULED'
            WHEN @nowDt > @endDt THEN 'EXPIRED'
            ELSE 'ACTIVE'
          END;
          DECLARE @computedActive BIT = CASE WHEN @computedLifecycle IN ('SCHEDULED', 'ACTIVE') THEN 1 ELSE 0 END;

          INSERT INTO dbo.promotions (
            code, campaign_code, voucher_code,
            campaign_type, display_mode, teaser_start_at,
            campaign_title, description,
            banner_headline, banner_subtext, social_post_content,
            poster_image_url, banner_wide_url, cta_label, cta_url,
            priority, event_metadata_json,
            ab_test_enabled, ab_variants_json, ab_winner_variant,
            target_placements_json, branch_id, sport_types_json, applicable_time_window,
            play_date_from, play_date_to, start_date, end_date, start_at, end_at,
            discount_percentage, discount_percent, max_discount, max_discount_amount,
            min_order_amount, price_floor_pct, allow_floor_override, bonus_perks_json,
            usage_limit, used_count, revenue_generated, lifecycle_status, is_active,
            approved_by, synced_at, created_at, updated_at
          )
          OUTPUT INSERTED.id, INSERTED.lifecycle_status,
                 ISNULL(INSERTED.used_count, 0) AS used_count,
                 ISNULL(INSERTED.revenue_generated, 0) AS revenue_generated,
                 INSERTED.created_at,
                 INSERTED.synced_at,
                 CASE
                   WHEN INSERTED.lifecycle_status = 'SCHEDULED'
                    AND INSERTED.teaser_start_at IS NOT NULL
                    AND @nowDt >= INSERTED.teaser_start_at
                    AND @nowDt < INSERTED.start_at
                   THEN 1 ELSE 0
                 END AS is_in_teaser_window,
                 CASE
                   WHEN INSERTED.end_at IS NOT NULL AND INSERTED.end_at <= DATEADD(HOUR, 24, @nowDt)
                   THEN 1 ELSE 0
                 END AS is_ending_soon
          VALUES (
            @code, @campaignCode, @voucherCode,
            @campaignType, @displayMode, @teaserDt,
            @campaignTitle, @description,
            @bannerHeadline, @bannerSubtext, @socialPostContent,
            @posterImageUrl, @bannerWideUrl, @ctaLabel, @ctaUrl,
            @priority, @eventMetadataJson,
            @abTestEnabled, @abVariantsJson, @abWinnerVariant,
            @targetPlacementsJson, @branchId, @sportTypesJson, @applicableTimeWindow,
            @playDateFrom, @playDateTo, @startDate, @endDate, @startDt, @endDt,
            @discountInt, @discountDec, @maxDiscount, @maxDiscountAmount,
            @minOrder, @priceFloorPct, @allowFloorOverride, @bonusPerksJson,
            @usageLimit, 0, 0, @computedLifecycle, @computedActive,
            @approvedBy, @nowDt, @nowDt, @nowDt
          )
        `);

        const r = insRes.recordset[0];
        promotionId = Number(r?.id);
        lifecycleStatus = String(r?.lifecycle_status || 'ACTIVE');
        isInTeaserWindow = Boolean(r?.is_in_teaser_window);
        isEndingSoon = Boolean(r?.is_ending_soon);
        persistedUsedCount = Number(r?.used_count || 0);
        persistedRevenue = Number(r?.revenue_generated || 0);
        dbCreatedAt = formatSqlDateTime(r?.created_at);
        dbSyncedAt = formatSqlDateTime(r?.synced_at);
      }

      await transaction.commit();
    } catch (err) {
      try {
        await transaction.rollback();
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    const syncedAt = dbSyncedAt || new Date().toISOString();
    const createdAt = dbCreatedAt || syncedAt;
    const resolvedBranchName = resolveBranchName(branchId, branchName);
    const syncStatus = options?.legacySyncStatus || 'SYNCED_BOOKING_SERVICE';
    const remainingCount = usageLimit && usageLimit > 0 ? Math.max(0, usageLimit - persistedUsedCount) : null;
    const displayStatus =
      lifecycleStatus === 'ACTIVE' || isInTeaserWindow
        ? computeDisplayStatus({
            lifecycleStatus,
            isBeforeStart: isInTeaserWindow,
            isEndingSoon,
            usageLimit,
            remainingCount,
          })
        : lifecycleStatus;

    const socketPayload = {
      promotionId,
      campaignCode,
      campaignTitle,
      bannerHeadline,
      voucherCode: cleanVoucherCode,
      branchId,
      branchName: resolvedBranchName,
      campaignType,
      campaign_type: campaignType,
      displayMode,
      display_mode: displayMode,
      displayStatus,
      display_status: displayStatus,
      teaserStartAt: teaserParsed ? teaserParsed.isoLocal : null,
      teaser_start_at: teaserParsed ? teaserParsed.isoLocal : null,
      posterImageUrl,
      poster_image_url: posterImageUrl,
      bannerWideUrl,
      banner_wide_url: bannerWideUrl,
      ctaLabel,
      cta_label: ctaLabel,
      ctaUrl,
      cta_url: ctaUrl,
      priority,
      eventMetadata: eventMetadataObj,
      event_metadata: eventMetadataObj,
      abTestEnabled: persistedAbTestEnabled,
      ab_test_enabled: persistedAbTestEnabled,
      abVariants: persistedAbVariantsObj,
      ab_variants: persistedAbVariantsObj,
      abWinnerVariant: persistedAbWinnerVariant,
      ab_winner_variant: persistedAbWinnerVariant,
      targetPlacements: finalTargetPlacements,
      target_placements: finalTargetPlacements,
      discountPercent,
      lifecycleStatus,
      startAt: startParsed.isoLocal,
      endAt: endParsed.isoLocal,
      createdAt,
      created_at: createdAt,
      syncedAt,
      synced_at: syncedAt,
      action: isExistingUpdate ? 'update' : 'sync',
      approvedBy,
      timestamp: syncedAt,
    };

    // Nếu chiến dịch vừa bước thẳng vào cửa sổ UPCOMING_TEASER, phát 'marketing:campaign_activated' (kèm 'marketing:campaign_updated') đúng 1 lần
    const teaserKey = teaserParsed ? `${promotionId}:${teaserParsed.isoLocal}:${startParsed.isoLocal}` : '';
    if (isInTeaserWindow && teaserKey && !this.emittedTeaserKeys.has(teaserKey)) {
      this.emittedTeaserKeys.add(teaserKey);
      this.courtStatusGateway.broadcastCampaignActivated({
        ...socketPayload,
        action: 'teaser_activate',
      });
    } else {
      if (lifecycleStatus !== 'SCHEDULED') {
        this.clearTeaserKeysForPromotion(promotionId);
      }
      // Phát sự kiện Phase 2 / v2.0 'marketing:campaign_updated' để client cập nhật tức thì không cần F5
      this.courtStatusGateway.broadcastCampaignUpdated(socketPayload);
    }

    // Giữ tương thích ngược 100% sự kiện 'marketing:updated'
    this.courtStatusGateway.broadcastMarketingUpdated({
      campaignId: campaignCode,
      campaignName: campaignTitle || '',
      voucherCode: cleanVoucherCode,
      branchId,
      branchName: resolvedBranchName || '',
      sportType: sportTypesArr.join(', '),
      discountPercent,
      action: isExistingUpdate ? 'update' : legacyAction,
      syncStatus,
      timestamp: syncedAt,
    });

    this.logger.log(
      `[CampaignSync] Đã đồng bộ (${isExistingUpdate ? 'UPDATE' : 'INSERT'}) campaign="${campaignCode}" type=${campaignType} / voucher="${cleanVoucherCode}" (-${discountPercent}%, mode=${displayMode}, priority=${priority}, status=${lifecycleStatus}/${displayStatus}, by=${approvedBy}) -> promotionId=${promotionId}`,
    );

    return {
      success: true,
      synced: true,
      sync_status: syncStatus,
      promotionId,
      campaignCode,
      campaign_code: campaignCode,
      voucherCode: cleanVoucherCode,
      voucher_code: cleanVoucherCode,
      code: legacyCode,
      campaignType,
      campaign_type: campaignType,
      displayMode,
      display_mode: displayMode,
      displayStatus,
      display_status: displayStatus,
      teaserStartAt: teaserParsed ? teaserParsed.isoLocal : null,
      teaser_start_at: teaserParsed ? teaserParsed.isoLocal : null,
      posterImageUrl,
      poster_image_url: posterImageUrl,
      bannerWideUrl,
      banner_wide_url: bannerWideUrl,
      ctaLabel,
      cta_label: ctaLabel,
      ctaUrl,
      cta_url: ctaUrl,
      priority,
      eventMetadata: eventMetadataObj,
      event_metadata: eventMetadataObj,
      abTestEnabled: persistedAbTestEnabled,
      ab_test_enabled: persistedAbTestEnabled,
      abVariants: persistedAbVariantsObj,
      ab_variants: persistedAbVariantsObj,
      abWinnerVariant: persistedAbWinnerVariant,
      ab_winner_variant: persistedAbWinnerVariant,
      targetPlacements: finalTargetPlacements,
      target_placements: finalTargetPlacements,
      branchId,
      branchName: resolvedBranchName,
      lifecycleStatus,
      lifecycle_status: lifecycleStatus,
      startAt: startParsed.isoLocal,
      endAt: endParsed.isoLocal,
      discountPercent,
      discount_percent: discountPercent,
      maxDiscountAmount,
      priceFloorPct,
      allowFloorOverride,
      bonusPerks: bonusPerksArr,
      usageLimit,
      maxUses: usageLimit,
      usageCount: persistedUsedCount,
      usedCount: persistedUsedCount,
      remainingCount,
      totalRevenue: persistedRevenue,
      revenueGenerated: persistedRevenue,
      createdAt,
      created_at: createdAt,
      syncedAt,
      synced_at: syncedAt,
    };
  }

  /**
   * [Internal Legacy Alias] POST /api/promotions/internal/marketing-sync
   * Giữ tương thích ngược 100% với AI Auto-Marketing cũ (discount [5%, 40%], sync_status = 'SYNCED', mặc định maxUses = 50)
   */
  async syncMarketingPromotion(body: any) {
    return this.syncCampaign(body, {
      legacyMinDiscount: 5,
      legacySyncStatus: 'SYNCED',
      defaultUsageLimitIfOmitted: 50,
    });
  }

  /**
   * [Internal Phase 2] Thu hồi chiến dịch (lifecycle_status = 'REVOKED', is_active = 0)
   * Phát 'marketing:campaign_updated' (action: 'revoke') & 'marketing:campaign_expired'
   */
  async revokeCampaign(body: {
    campaignCode?: string;
    campaign_code?: string;
    voucherCode?: string;
    voucher_code?: string;
    code?: string;
    revokedBy?: string;
    revoked_by?: string;
  }) {
    const rawCamp = body?.campaignCode ?? body?.campaign_code;
    const rawVoucher = body?.voucherCode ?? body?.voucher_code ?? body?.code;

    const campaignCode = rawCamp && String(rawCamp).trim() ? String(rawCamp).trim().slice(0, 64) : null;
    const voucherCode = rawVoucher && String(rawVoucher).trim() ? String(rawVoucher).trim().toUpperCase().slice(0, 64) : null;
    const revokedBy = String(body?.revokedBy ?? body?.revoked_by ?? 'Admin').trim().slice(0, 100);

    if (!campaignCode && !voucherCode) {
      throw new BadRequestException('Vui lòng cung cấp campaignCode hoặc voucherCode để thu hồi chiến dịch!');
    }

    const updatedRows = await executeQuery(
      `
      UPDATE dbo.promotions
      SET lifecycle_status = 'REVOKED',
          is_active = 0,
          updated_at = GETDATE()
      OUTPUT INSERTED.id, INSERTED.campaign_code, INSERTED.voucher_code, INSERTED.code,
             ISNULL(INSERTED.campaign_type, 'PROMOTION') AS campaign_type,
             INSERTED.campaign_title, INSERTED.branch_id, INSERTED.discount_percent, INSERTED.discount_percentage
      WHERE (@campaignCode IS NOT NULL AND campaign_code = @campaignCode)
         OR (@voucherCode IS NOT NULL AND (UPPER(voucher_code) = @voucherCode OR UPPER(code) = @voucherCode))
      `,
      {
        campaignCode: { type: sql.VarChar(64), value: campaignCode },
        voucherCode: { type: sql.VarChar(64), value: voucherCode },
      },
    );

    const revokedAt = new Date().toISOString();

    if (updatedRows.length > 0) {
      for (const row of updatedRows) {
        const promoId = Number(row.id);
        this.clearTeaserKeysForPromotion(promoId);
        const resolvedCamp = row.campaign_code || campaignCode || row.voucher_code || row.code;
        const resolvedVoucher = row.voucher_code || row.code || voucherCode;
        const rowCampaignType = String(row.campaign_type || 'PROMOTION').toUpperCase();
        this.courtStatusGateway.broadcastCampaignExpired({
          promotionId: promoId,
          campaignCode: resolvedCamp,
          campaignTitle: row.campaign_title || null,
          voucherCode: resolvedVoucher,
          branchId: row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null,
          campaignType: rowCampaignType,
          campaign_type: rowCampaignType,
          discountPercent: Number(row.discount_percent ?? row.discount_percentage ?? 0),
          lifecycleStatus: 'REVOKED',
          action: 'revoke',
          revokedBy,
          timestamp: revokedAt,
        });
        this.courtStatusGateway.broadcastMarketingUpdated({
          campaignId: resolvedCamp,
          campaignName: row.campaign_title || '',
          voucherCode: resolvedVoucher,
          branchId: row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null,
          discountPercent: Number(row.discount_percent ?? row.discount_percentage ?? 0),
          action: 'update',
          syncStatus: 'REVOKED',
          timestamp: revokedAt,
        });
      }
    } else {
      // Vẫn phát sự kiện thu hồi cho UI đồng bộ trạng thái ngay cả khi chiến dịch chưa từng sync
      this.courtStatusGateway.broadcastCampaignExpired({
        campaignCode,
        voucherCode,
        lifecycleStatus: 'REVOKED',
        action: 'revoke',
        revokedBy,
        timestamp: revokedAt,
      });
    }

    this.logger.log(
      `[CampaignRevoke] Đã thu hồi campaign=${campaignCode || '-'} voucher=${voucherCode || '-'} (rows=${updatedRows.length}, by=${revokedBy})`,
    );

    return {
      success: true,
      revoked: true,
      revokedCount: updatedRows.length,
      campaignCode: updatedRows[0]?.campaign_code || campaignCode,
      voucherCode: updatedRows[0]?.voucher_code || updatedRows[0]?.code || voucherCode,
      lifecycleStatus: 'REVOKED',
      revokedBy,
      revokedAt,
    };
  }

  /**
   * [Phase 2 Admin/Internal] Thống kê live metrics (usedCount, revenueGenerated, lifecycleStatus) theo campaignCode
   */
  async getCampaignMetrics(campaignCodesQuery?: string) {
    await this.runLifecycleSweep();

    const parsedCodes = campaignCodesQuery
      ? Array.from(
          new Set(
            String(campaignCodesQuery)
              .split(',')
              .map((c) => c.trim())
              .filter(Boolean),
          ),
        ).slice(0, 200)
      : [];

    const params: Record<string, { type: sql.ISqlType; value: any }> = {};
    let whereClause = 'WHERE p.campaign_code IS NOT NULL';

    if (parsedCodes.length > 0) {
      const placeholders = parsedCodes.map((code, idx) => {
        const key = `cc${idx}`;
        params[key] = { type: sql.VarChar(64), value: code };
        return `@${key}`;
      });
      whereClause = `WHERE p.campaign_code IN (${placeholders.join(', ')}) OR UPPER(p.voucher_code) IN (${placeholders
        .map((p) => `UPPER(${p})`)
        .join(', ')})`;
    }

    const rows = await executeQuery(
      `
      SELECT
        p.id,
        p.campaign_code,
        ISNULL(p.voucher_code, p.code) AS voucher_code,
        ISNULL(p.used_count, 0) AS used_count,
        ISNULL(p.revenue_generated, 0) AS revenue_generated,
        ISNULL(p.lifecycle_status, CASE WHEN p.is_active = 1 THEN 'ACTIVE' ELSE 'REVOKED' END) AS lifecycle_status,
        p.usage_limit,
        ISNULL(p.discount_percent, p.discount_percentage) AS discount_percent,
        p.start_at,
        p.end_at
      FROM dbo.promotions p
      ${whereClause}
      ORDER BY p.id DESC
      `,
      params,
    );

    const metrics: Record<string, CampaignMetricItem> = {};
    for (const row of rows) {
      const key = String(row.campaign_code || row.voucher_code || '').trim();
      if (!key) continue;
      const usedCount = Number(row.used_count || 0);
      const revenueGenerated = Number(row.revenue_generated || 0);
      const lifecycleStatus = String(row.lifecycle_status || 'ACTIVE');
      const usageLimit = row.usage_limit !== null && row.usage_limit !== undefined ? Number(row.usage_limit) : null;

      metrics[key] = {
        campaignCode: key,
        voucherCode: String(row.voucher_code || '').trim().toUpperCase(),
        usedCount,
        used_count: usedCount,
        revenueGenerated,
        revenue_generated: revenueGenerated,
        lifecycleStatus,
        lifecycle_status: lifecycleStatus,
        usageLimit,
        usage_limit: usageLimit,
        discountPercent: Number(row.discount_percent || 0),
        startAt: formatSqlDateTime(row.start_at),
        endAt: formatSqlDateTime(row.end_at),
      };
    }

    return {
      success: true,
      metrics,
    };
  }

  /**
   * [Internal Legacy] Thống kê lượt dùng và tổng doanh thu thực tế theo mã voucher trong sporty_booking_db
   */
  async getMarketingUsageStats(codesQuery?: string) {
    const parsedCodes = codesQuery
      ? Array.from(
          new Set(
            String(codesQuery)
              .split(',')
              .map((c) => c.trim().toUpperCase())
              .filter(Boolean),
          ),
        ).slice(0, 200)
      : [];

    const params: Record<string, { type: sql.ISqlType; value: any }> = {};
    let whereClause = '';

    if (parsedCodes.length > 0) {
      const placeholders = parsedCodes.map((code, idx) => {
        const key = `code${idx}`;
        params[key] = { type: sql.NVarChar(50), value: code };
        return `@${key}`;
      });
      whereClause = `WHERE UPPER(p.code) IN (${placeholders.join(', ')})`;
    }

    const rows = await executeQuery<{
      id: number;
      code: string;
      discount_percentage: number;
      usage_limit: number | null;
      used_count: number;
      revenue_generated: number;
      is_active: boolean | number;
      booking_count: number;
      total_revenue: number;
    }>(
      `
      SELECT
        p.id,
        p.code,
        p.discount_percentage,
        p.usage_limit,
        ISNULL(p.used_count, 0) AS used_count,
        ISNULL(p.revenue_generated, 0) AS revenue_generated,
        p.is_active,
        COUNT(b.id) AS booking_count,
        ISNULL(SUM(b.total_price), 0) AS total_revenue
      FROM dbo.promotions p
      LEFT JOIN dbo.bookings b
        ON (b.promotion_id = p.id OR UPPER(b.promo_code) = UPPER(p.code) OR UPPER(b.applied_voucher_code) = UPPER(p.code))
        AND ISNULL(b.booking_status, N'') NOT IN (N'Đã huỷ', N'Đã hủy', N'cancelled', N'Hết hạn')
        AND ISNULL(b.status, '') NOT IN ('cancelled', 'canceled', 'expired')
      ${whereClause}
      GROUP BY p.id, p.code, p.discount_percentage, p.usage_limit, p.used_count, p.revenue_generated, p.is_active
      ORDER BY p.id DESC
      `,
      params,
    );

    const stats: Record<
      string,
      {
        usageCount: number;
        totalRevenue: number;
        isActive: boolean;
        maxUses: number | null;
        discountPercent: number;
      }
    > = {};

    for (const row of rows) {
      const codeKey = String(row.code).trim().toUpperCase();
      stats[codeKey] = {
        usageCount: Math.max(Number(row.used_count || 0), Number(row.booking_count || 0)),
        totalRevenue: Math.max(Number(row.revenue_generated || 0), Number(row.total_revenue || 0)),
        isActive: Boolean(row.is_active),
        maxUses: row.usage_limit !== null && row.usage_limit !== undefined ? Number(row.usage_limit) : null,
        discountPercent: Number(row.discount_percentage || 0),
      };
    }

    return {
      success: true,
      stats,
    };
  }

  /**
   * [Phase 3 Admin / Internal < 15ms] Tổng hợp Read-Only doanh thu & số đơn thanh toán
   * theo Attribution (campaign_code, placement, variant_key) từ dbo.bookings & dbo.tournament_registrations
   * trong 1 round-trip MSSQL duy nhất (ZERO lưu impression/click telemetry trên 2-booking-service!).
   */
  async getRevenueAttribution(filters?: {
    from?: string | null;
    to?: string | null;
    campaignCode?: string | null;
  }) {
    if (!this.schemaReady) {
      await this.ensurePromotionsSchema();
    }

    const t0 = performance.now();
    const fromParsed =
      filters?.from && String(filters.from).trim()
        ? parseToLocalSqlDateTime(filters.from, false)
        : null;
    const toParsed =
      filters?.to && String(filters.to).trim()
        ? parseToLocalSqlDateTime(filters.to, true)
        : null;
    const campaignCode =
      filters?.campaignCode && String(filters.campaignCode).trim()
        ? String(filters.campaignCode).trim().slice(0, 64)
        : null;

    const pool = await getDbPool();
    const req = pool.request();
    req.input('campaignCode', sql.VarChar(64), campaignCode);
    req.input('fromStr', sql.VarChar(30), fromParsed ? fromParsed.sqlStr : null);
    req.input('toStr', sql.VarChar(30), toParsed ? toParsed.sqlStr : null);

    const result: any = await req.query(`
      DECLARE @fromDt DATETIME2 = CASE WHEN @fromStr IS NOT NULL THEN CAST(@fromStr AS DATETIME2) ELSE NULL END;
      DECLARE @toDt DATETIME2 = CASE WHEN @toStr IS NOT NULL THEN CAST(@toStr AS DATETIME2) ELSE NULL END;

      -- Resultset 0: Paid Bookings (không đếm trùng discount_amount & voucher_discount_amount)
      SELECT
        COALESCE(NULLIF(LTRIM(RTRIM(b.attribution_campaign_code)), ''), NULLIF(LTRIM(RTRIM(b.applied_campaign_code)), '')) AS campaign_code,
        UPPER(COALESCE(NULLIF(LTRIM(RTRIM(b.attribution_placement)), ''), 'DIRECT_VOUCHER')) AS placement,
        UPPER(COALESCE(NULLIF(LTRIM(RTRIM(b.attribution_variant)), ''), 'SINGLE')) AS variant_key,
        COUNT(*) AS bookings_paid_count,
        SUM(
          CAST(
            COALESCE(
              NULLIF(b.voucher_discount_amount, 0),
              NULLIF(b.discount_amount, 0),
              CASE WHEN b.original_price IS NOT NULL AND b.original_price > b.total_price THEN b.original_price - b.total_price ELSE 0 END,
              0
            ) AS DECIMAL(18, 2)
          )
        ) AS discount_cost_vnd,
        SUM(
          CAST(
            COALESCE(
              NULLIF(b.original_price, 0),
              ISNULL(b.total_price, 0) + COALESCE(NULLIF(b.voucher_discount_amount, 0), NULLIF(b.discount_amount, 0), 0),
              ISNULL(b.total_price, 0)
            ) AS DECIMAL(18, 2)
          )
        ) AS gross_revenue_vnd,
        SUM(CAST(ISNULL(b.total_price, 0) AS DECIMAL(18, 2))) AS net_revenue_vnd
      FROM dbo.bookings b WITH (NOLOCK)
      WHERE (
        LOWER(ISNULL(b.payment_status, '')) = 'paid'
        OR (
          (LOWER(ISNULL(b.status, '')) = 'confirmed' OR ISNULL(b.booking_status, N'') = N'Đã duyệt')
          AND LOWER(ISNULL(b.payment_status, '')) NOT IN ('failed', 'cancelled', 'canceled', 'expired', 'pending_payment', 'unpaid')
        )
      )
        AND COALESCE(NULLIF(LTRIM(RTRIM(b.attribution_campaign_code)), ''), NULLIF(LTRIM(RTRIM(b.applied_campaign_code)), '')) IS NOT NULL
        AND (@campaignCode IS NULL OR COALESCE(NULLIF(LTRIM(RTRIM(b.attribution_campaign_code)), ''), NULLIF(LTRIM(RTRIM(b.applied_campaign_code)), '')) = @campaignCode)
        AND (@fromDt IS NULL OR COALESCE(b.paid_at, b.created_at) >= @fromDt)
        AND (@toDt IS NULL OR COALESCE(b.paid_at, b.created_at) <= @toDt)
      GROUP BY
        COALESCE(NULLIF(LTRIM(RTRIM(b.attribution_campaign_code)), ''), NULLIF(LTRIM(RTRIM(b.applied_campaign_code)), '')),
        UPPER(COALESCE(NULLIF(LTRIM(RTRIM(b.attribution_placement)), ''), 'DIRECT_VOUCHER')),
        UPPER(COALESCE(NULLIF(LTRIM(RTRIM(b.attribution_variant)), ''), 'SINGLE'));

      -- Resultset 1: Paid Tournament Registrations
      IF OBJECT_ID(N'dbo.tournament_registrations', N'U') IS NOT NULL
      BEGIN
        SELECT
          LTRIM(RTRIM(r.attribution_campaign_code)) AS campaign_code,
          UPPER(COALESCE(NULLIF(LTRIM(RTRIM(r.attribution_placement)), ''), 'EVENT_DIRECT')) AS placement,
          UPPER(COALESCE(NULLIF(LTRIM(RTRIM(r.attribution_variant)), ''), 'SINGLE')) AS variant_key,
          COUNT(*) AS tournament_regs_paid_count,
          SUM(CAST(ISNULL(r.entry_fee_charged, 0) AS DECIMAL(18, 2))) AS gross_revenue_vnd,
          SUM(CAST(ISNULL(r.entry_fee_charged, 0) AS DECIMAL(18, 2))) AS net_revenue_vnd
        FROM dbo.tournament_registrations r WITH (NOLOCK)
        WHERE UPPER(ISNULL(r.payment_status, '')) IN ('PAID', 'CREDITED_105')
          AND NULLIF(LTRIM(RTRIM(r.attribution_campaign_code)), '') IS NOT NULL
          AND (@campaignCode IS NULL OR LTRIM(RTRIM(r.attribution_campaign_code)) = @campaignCode)
          AND (@fromDt IS NULL OR r.created_at >= @fromDt)
          AND (@toDt IS NULL OR r.created_at <= @toDt)
        GROUP BY
          LTRIM(RTRIM(r.attribution_campaign_code)),
          UPPER(COALESCE(NULLIF(LTRIM(RTRIM(r.attribution_placement)), ''), 'EVENT_DIRECT')),
          UPPER(COALESCE(NULLIF(LTRIM(RTRIM(r.attribution_variant)), ''), 'SINGLE'));
      END
      ELSE
      BEGIN
        SELECT CAST(NULL AS VARCHAR(64)) AS campaign_code,
               CAST(NULL AS VARCHAR(40)) AS placement,
               CAST(NULL AS VARCHAR(20)) AS variant_key,
               CAST(0 AS INT) AS tournament_regs_paid_count,
               CAST(0 AS DECIMAL(18, 2)) AS gross_revenue_vnd,
               CAST(0 AS DECIMAL(18, 2)) AS net_revenue_vnd
        WHERE 1 = 0;
      END
    `);

    const recordsets = Array.isArray(result?.recordsets) ? result.recordsets : [];
    const bookingRows: any[] = recordsets[0] || [];
    const tourRows: any[] = recordsets[1] || [];

    const merged = new Map<
      string,
      {
        campaign_code: string;
        placement: string;
        variant_key: string;
        bookings_paid_count: number;
        tournament_regs_paid_count: number;
        discount_cost_vnd: number;
        gross_revenue_vnd: number;
        net_revenue_vnd: number;
      }
    >();

    const getOrInit = (camp: string, place: string, variant: string) => {
      const c = String(camp || '').trim();
      const p = String(place || 'DIRECT_VOUCHER').trim().toUpperCase();
      const v = String(variant || 'SINGLE').trim().toUpperCase();
      const key = `${c}::${p}::${v}`;
      let entry = merged.get(key);
      if (!entry) {
        entry = {
          campaign_code: c,
          placement: p,
          variant_key: v,
          bookings_paid_count: 0,
          tournament_regs_paid_count: 0,
          discount_cost_vnd: 0,
          gross_revenue_vnd: 0,
          net_revenue_vnd: 0,
        };
        merged.set(key, entry);
      }
      return entry;
    };

    for (const r of bookingRows) {
      if (!r.campaign_code) continue;
      const entry = getOrInit(r.campaign_code, r.placement, r.variant_key);
      entry.bookings_paid_count += Number(r.bookings_paid_count || 0);
      entry.discount_cost_vnd += Math.round(Number(r.discount_cost_vnd || 0));
      entry.gross_revenue_vnd += Math.round(Number(r.gross_revenue_vnd || 0));
      entry.net_revenue_vnd += Math.round(Number(r.net_revenue_vnd || 0));
    }

    for (const r of tourRows) {
      if (!r.campaign_code) continue;
      const entry = getOrInit(r.campaign_code, r.placement, r.variant_key);
      entry.tournament_regs_paid_count += Number(r.tournament_regs_paid_count || 0);
      entry.gross_revenue_vnd += Math.round(Number(r.gross_revenue_vnd || 0));
      entry.net_revenue_vnd += Math.round(Number(r.net_revenue_vnd || 0));
    }

    const rows = Array.from(merged.values()).sort(
      (a, b) => b.net_revenue_vnd - a.net_revenue_vnd || a.campaign_code.localeCompare(b.campaign_code),
    );

    const totals = rows.reduce(
      (acc, r) => {
        acc.bookings_paid_count += r.bookings_paid_count;
        acc.tournament_regs_paid_count += r.tournament_regs_paid_count;
        acc.discount_cost_vnd += r.discount_cost_vnd;
        acc.gross_revenue_vnd += r.gross_revenue_vnd;
        acc.net_revenue_vnd += r.net_revenue_vnd;
        return acc;
      },
      {
        bookings_paid_count: 0,
        tournament_regs_paid_count: 0,
        discount_cost_vnd: 0,
        gross_revenue_vnd: 0,
        net_revenue_vnd: 0,
      },
    );

    const queryMs = Number((performance.now() - t0).toFixed(2));
    return {
      success: true,
      query_ms: queryMs,
      rows,
      totals,
    };
  }
}
