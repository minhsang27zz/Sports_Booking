import { AVAILABLE_BRANCHES, normalizePosterPath } from './types';

export type TournamentEventType = 'TOURNAMENT' | 'COMPETITION' | 'COMMUNITY_EVENT';

export type TournamentFormat = 'KNOCKOUT' | 'ROUND_ROBIN' | 'LEAGUE' | 'CHALLENGE';

export type TournamentStatus =
  | 'DRAFT'
  | 'UPCOMING'
  | 'REGISTRATION_OPEN'
  | 'FULL'
  | 'ONGOING'
  | 'COMPLETED'
  | 'CANCELLED';

export type RegistrationStatus =
  | 'PENDING_PAYMENT'
  | 'CONFIRMED'
  | 'WAITLIST'
  | 'OVERBOOKED_CREDITED'
  | 'CANCELLED';

export type RegistrationPaymentStatus =
  | 'FREE'
  | 'UNPAID'
  | 'PAID'
  | 'CREDITED_105'
  | 'BANK_REFUND_PENDING'
  | 'BANK_REFUNDED';

export type LeadSourceType =
  | 'POPUP_BANNER'
  | 'TOURNAMENT_NOTIFY'
  | 'CORPORATE_CUP'
  | 'HERO_CTA';

export type LeadStatus = 'NEW' | 'CONTACTED' | 'CONVERTED';

export interface TournamentCourtBlock {
  id?: number;
  tournament_id?: number;
  court_id: number;
  court_name?: string;
  block_date: string; // YYYY-MM-DD
  start_time: string; // HH:mm
  end_time: string; // HH:mm
  notes?: string;
}

export interface TournamentSponsorItem {
  name: string;
  tier?: string;
  logo_url?: string;
}

export interface AdminTournament {
  id: number;
  slug: string;
  title: string;
  subtitle: string;
  event_type: TournamentEventType;
  sport_type: string;
  branch_id: number;
  branch_name: string;
  format: TournamentFormat;
  prize_pool_text: string;
  entry_fee: number;
  early_bird_fee: number | null;
  early_bird_deadline: string | null;
  effective_entry_fee: number;
  is_early_bird_active: boolean;
  min_participants: number;
  max_participants: number;
  team_size: number;
  vip_early_access_hours: number;
  teaser_start_at: string | null;
  registration_open_at: string;
  registration_deadline: string;
  event_start_at: string;
  event_end_at: string;
  rules_markdown: string;
  schedule_summary: string;
  sponsors: TournamentSponsorItem[];
  banner_wide_url: string;
  poster_vertical_url: string;
  linked_campaign_code: string | null;
  status: TournamentStatus;
  cancel_reason: string | null;
  confirmed_count: number;
  holding_count: number;
  occupied_slots: number;
  remaining_slots: number;
  low_registration_alert: boolean;
  bank_refund_pending_count: number;
  court_blocks: TournamentCourtBlock[];
  created_at: string;
  updated_at: string;
}

export interface AdminTournamentRegistration {
  id: number;
  tournament_id: number;
  registration_code: string;
  user_id: number | null;
  team_name: string;
  captain_name: string;
  contact_phone: string;
  contact_email: string;
  members: string[];
  elo_avg: number | null;
  notes: string;
  entry_fee_charged: number;
  hold_expires_at: string | null;
  status: RegistrationStatus;
  payment_status: RegistrationPaymentStatus;
  payment_transaction_id: string | null;
  issued_credit_code: string | null;
  attribution_campaign_code: string | null;
  attribution_placement: string | null;
  attribution_variant: string | null;
  created_at: string;
  updated_at: string;
}

export interface MarketingLead {
  id: number;
  source_type: LeadSourceType | string;
  campaign_code: string | null;
  tournament_slug: string | null;
  user_id: number | null;
  full_name: string | null;
  phone: string;
  email: string | null;
  interested_sport: string | null;
  branch_id: number | null;
  notes: string | null;
  consent_marketing: boolean;
  unsubscribed_at: string | null;
  attribution_placement: string | null;
  attribution_variant: string | null;
  status: LeadStatus;
  created_at: string;
  updated_at: string;
}

export interface MarketingLeadsStats {
  total: number;
  new: number;
  contacted: number;
  converted: number;
  consented: number;
  unsubscribed: number;
}

export const TOURNAMENT_EVENT_TYPE_META: Record<
  TournamentEventType,
  { label: string; emoji: string; badgeClass: string }
> = {
  TOURNAMENT: {
    label: 'Giải đấu',
    emoji: '🏆',
    badgeClass: 'bg-amber-500/15 border-amber-500/45 text-amber-300',
  },
  COMPETITION: {
    label: 'Cuộc thi',
    emoji: '🥇',
    badgeClass: 'bg-orange-500/15 border-orange-500/45 text-orange-300',
  },
  COMMUNITY_EVENT: {
    label: 'Sự kiện cộng đồng',
    emoji: '🎉',
    badgeClass: 'bg-cyan-500/15 border-cyan-500/45 text-cyan-300',
  },
};

export const TOURNAMENT_FORMAT_LABELS: Record<TournamentFormat, string> = {
  KNOCKOUT: 'Loại trực tiếp (Knockout)',
  ROUND_ROBIN: 'Vòng tròn tính điểm',
  LEAGUE: 'Giải đấu League',
  CHALLENGE: 'Thử thách / Tranh tài',
};

export const TOURNAMENT_STATUS_META: Record<
  TournamentStatus,
  { label: string; badgeClass: string; dotClass?: string }
> = {
  DRAFT: {
    label: 'Bản nháp',
    badgeClass: 'bg-slate-700/50 border-slate-600 text-slate-300',
  },
  UPCOMING: {
    label: 'Sắp khởi tranh',
    badgeClass: 'bg-amber-500/15 border-amber-500/45 text-amber-300',
  },
  REGISTRATION_OPEN: {
    label: 'Đang mở đăng ký',
    badgeClass: 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300',
    dotClass: 'bg-emerald-400 animate-pulse',
  },
  FULL: {
    label: 'Đã đủ đội (FULL)',
    badgeClass: 'bg-cyan-500/15 border-cyan-500/45 text-cyan-200',
  },
  ONGOING: {
    label: 'Đang thi đấu',
    badgeClass: 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200',
    dotClass: 'bg-indigo-400 animate-pulse',
  },
  COMPLETED: {
    label: 'Đã kết thúc',
    badgeClass: 'bg-slate-800 border-slate-700 text-slate-400',
  },
  CANCELLED: {
    label: 'Đã hủy giải',
    badgeClass: 'bg-rose-500/15 border-rose-500/45 text-rose-300',
  },
};

export const LEAD_SOURCE_META: Record<
  string,
  { label: string; badgeClass: string }
> = {
  POPUP_BANNER: {
    label: 'Popup Banner',
    badgeClass: 'bg-amber-500/15 border-amber-500/40 text-amber-200',
  },
  TOURNAMENT_NOTIFY: {
    label: 'Nhắc mở giải đấu',
    badgeClass: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200',
  },
  CORPORATE_CUP: {
    label: 'Giải doanh nghiệp',
    badgeClass: 'bg-indigo-500/15 border-indigo-400/45 text-indigo-200',
  },
  HERO_CTA: {
    label: 'Hero CTA',
    badgeClass: 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200',
  },
};

export function slugifyVietnamese(input: string): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
}

export function resolveBranchName(
  branchId: number | null | undefined,
  branches?: Array<{ id?: number; name?: string }>
): string {
  if (branchId === null || branchId === undefined) return 'Toàn hệ thống SPORTY';
  const id = Number(branchId);
  if (Array.isArray(branches)) {
    const found = branches.find((b) => Number(b?.id) === id);
    if (found?.name) return found.name;
  }
  const fallback = AVAILABLE_BRANCHES.find((b) => b.id === id);
  return fallback?.name || `SPORTY Chi nhánh #${id}`;
}

function normalizeTimeHHMM(raw?: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '08:00';
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (m) return `${m[1].padStart(2, '0')}:${m[2]}`;
  return '08:00';
}

function normalizeDateYYYYMMDD(raw?: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString().slice(0, 10);
  }
  return s;
}

export function parseSponsorsList(raw: unknown): TournamentSponsorItem[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    const s = raw.trim();
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = s.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
      }
    } else {
      list = s.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
    }
  }

  const out: TournamentSponsorItem[] = [];
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ name: item.trim() });
    } else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      const name = String(o.name ?? o.title ?? '').trim();
      if (name) {
        out.push({
          name,
          tier: o.tier ? String(o.tier).trim() : undefined,
          logo_url: o.logo_url || o.logoUrl ? String(o.logo_url ?? o.logoUrl).trim() : undefined,
        });
      }
    }
  }
  return out;
}

export function normalizeCourtBlock(raw: Record<string, unknown>): TournamentCourtBlock {
  return {
    id: raw.id !== undefined && raw.id !== null ? Number(raw.id) : undefined,
    tournament_id:
      raw.tournament_id !== undefined || raw.tournamentId !== undefined
        ? Number(raw.tournament_id ?? raw.tournamentId)
        : undefined,
    court_id: Number(raw.court_id ?? raw.courtId ?? raw.field_id ?? raw.fieldId ?? 0),
    court_name:
      raw.court_name || raw.courtName || raw.field_name || raw.fieldName
        ? String(raw.court_name ?? raw.courtName ?? raw.field_name ?? raw.fieldName)
        : undefined,
    block_date: normalizeDateYYYYMMDD(raw.block_date ?? raw.blockDate),
    start_time: normalizeTimeHHMM(raw.start_time ?? raw.startTime),
    end_time: normalizeTimeHHMM(raw.end_time ?? raw.endTime),
    notes: raw.notes ? String(raw.notes) : '',
  };
}

export function normalizeAdminTournament(
  raw: Record<string, unknown>,
  branches?: Array<{ id?: number; name?: string }>
): AdminTournament {
  const branchId = Number(raw.branch_id ?? raw.branchId ?? 1);
  const entryFee = Number(raw.entry_fee ?? raw.entryFee ?? 0);
  const earlyBirdFeeRaw = raw.early_bird_fee ?? raw.earlyBirdFee;
  const earlyBirdFee =
    earlyBirdFeeRaw !== undefined && earlyBirdFeeRaw !== null && String(earlyBirdFeeRaw) !== ''
      ? Number(earlyBirdFeeRaw)
      : null;
  const earlyBirdDeadline =
    raw.early_bird_deadline || raw.earlyBirdDeadline
      ? String(raw.early_bird_deadline ?? raw.earlyBirdDeadline)
      : null;

  const now = Date.now();
  const ebMs = earlyBirdDeadline ? new Date(earlyBirdDeadline).getTime() : NaN;
  const computedEarlyBirdActive =
    earlyBirdFee !== null &&
    Number.isFinite(earlyBirdFee) &&
    earlyBirdFee >= 0 &&
    !Number.isNaN(ebMs) &&
    now <= ebMs;
  const isEarlyBirdActive = Boolean(
    raw.is_early_bird_active ?? raw.isEarlyBirdActive ?? computedEarlyBirdActive
  );
  const effectiveEntryFee = Number(
    raw.effective_entry_fee ??
      raw.effectiveEntryFee ??
      (isEarlyBirdActive && earlyBirdFee !== null ? earlyBirdFee : entryFee)
  );

  const minP = Number(raw.min_participants ?? raw.minParticipants ?? 4);
  const maxP = Number(raw.max_participants ?? raw.maxParticipants ?? 16);
  const confirmed = Number(raw.confirmed_count ?? raw.confirmedCount ?? 0);
  const holding = Number(raw.holding_count ?? raw.holdingCount ?? 0);
  const occupied = Number(raw.occupied_slots ?? raw.occupiedSlots ?? confirmed + holding);
  const remaining = Number(
    raw.remaining_slots ?? raw.remainingSlots ?? Math.max(0, maxP - occupied)
  );

  const statusRaw = String(raw.status ?? 'DRAFT').toUpperCase().trim() as TournamentStatus;
  const regDeadline = String(raw.registration_deadline ?? raw.registrationDeadline ?? '');
  const deadlineMs = regDeadline ? new Date(regDeadline).getTime() : NaN;
  const hoursToDeadline = !Number.isNaN(deadlineMs) ? (deadlineMs - now) / (1000 * 60 * 60) : Infinity;
  const computedLowRegAlert =
    statusRaw === 'REGISTRATION_OPEN' &&
    hoursToDeadline > 0 &&
    hoursToDeadline <= 48 &&
    confirmed < minP;
  const lowRegAlert = Boolean(
    raw.low_registration_alert ?? raw.lowRegistrationAlert ?? computedLowRegAlert
  );

  const rawBlocks = raw.court_blocks ?? raw.courtBlocks;
  const courtBlocks = Array.isArray(rawBlocks)
    ? rawBlocks.map((b) => normalizeCourtBlock((b || {}) as Record<string, unknown>))
    : [];

  const evTypeRaw = String(raw.event_type ?? raw.eventType ?? 'TOURNAMENT').toUpperCase();
  const eventType: TournamentEventType =
    evTypeRaw === 'COMPETITION' || evTypeRaw === 'COMMUNITY_EVENT' ? evTypeRaw : 'TOURNAMENT';

  const fmtRaw = String(raw.format ?? 'KNOCKOUT').toUpperCase();
  const format: TournamentFormat =
    fmtRaw === 'ROUND_ROBIN' || fmtRaw === 'LEAGUE' || fmtRaw === 'CHALLENGE'
      ? fmtRaw
      : 'KNOCKOUT';

  return {
    id: Number(raw.id ?? 0),
    slug: String(raw.slug ?? ''),
    title: String(raw.title ?? ''),
    subtitle: String(raw.subtitle ?? ''),
    event_type: eventType,
    sport_type: String(raw.sport_type ?? raw.sportType ?? 'Bóng đá'),
    branch_id: Number.isFinite(branchId) ? branchId : 1,
    branch_name: String(raw.branch_name ?? raw.branchName ?? resolveBranchName(branchId, branches)),
    format,
    prize_pool_text: String(raw.prize_pool_text ?? raw.prizePoolText ?? ''),
    entry_fee: Number.isFinite(entryFee) ? entryFee : 0,
    early_bird_fee: earlyBirdFee !== null && Number.isFinite(earlyBirdFee) ? earlyBirdFee : null,
    early_bird_deadline: earlyBirdDeadline,
    effective_entry_fee: Number.isFinite(effectiveEntryFee) ? effectiveEntryFee : entryFee,
    is_early_bird_active: isEarlyBirdActive,
    min_participants: Number.isFinite(minP) ? minP : 4,
    max_participants: Number.isFinite(maxP) ? maxP : 16,
    team_size: Number(raw.team_size ?? raw.teamSize ?? 1),
    vip_early_access_hours: (() => {
      const rawVip = raw.vip_early_access_hours ?? raw.vipEarlyAccessHours;
      if (rawVip === undefined || rawVip === null || String(rawVip).trim() === '') return 24;
      const n = Number(rawVip);
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : 24;
    })(),
    teaser_start_at:
      raw.teaser_start_at || raw.teaserStartAt
        ? String(raw.teaser_start_at ?? raw.teaserStartAt)
        : null,
    registration_open_at: String(raw.registration_open_at ?? raw.registrationOpenAt ?? ''),
    registration_deadline: regDeadline,
    event_start_at: String(raw.event_start_at ?? raw.eventStartAt ?? ''),
    event_end_at: String(raw.event_end_at ?? raw.eventEndAt ?? ''),
    rules_markdown: String(raw.rules_markdown ?? raw.rulesMarkdown ?? ''),
    schedule_summary: String(raw.schedule_summary ?? raw.scheduleSummary ?? ''),
    sponsors: parseSponsorsList(raw.sponsors ?? raw.sponsors_json ?? raw.sponsorsJson),
    banner_wide_url: normalizePosterPath(raw.banner_wide_url ?? raw.bannerWideUrl),
    poster_vertical_url: normalizePosterPath(raw.poster_vertical_url ?? raw.posterVerticalUrl),
    linked_campaign_code:
      raw.linked_campaign_code || raw.linkedCampaignCode
        ? String(raw.linked_campaign_code ?? raw.linkedCampaignCode)
        : null,
    status: statusRaw,
    cancel_reason:
      raw.cancel_reason || raw.cancelReason
        ? String(raw.cancel_reason ?? raw.cancelReason)
        : null,
    confirmed_count: confirmed,
    holding_count: holding,
    occupied_slots: occupied,
    remaining_slots: remaining,
    low_registration_alert: lowRegAlert,
    bank_refund_pending_count: Number(
      raw.bank_refund_pending_count ?? raw.bankRefundPendingCount ?? 0
    ),
    court_blocks: courtBlocks,
    created_at: String(raw.created_at ?? raw.createdAt ?? ''),
    updated_at: String(raw.updated_at ?? raw.updatedAt ?? ''),
  };
}

export function normalizeTournamentRegistration(
  raw: Record<string, unknown>
): AdminTournamentRegistration {
  const rawMembers = raw.members ?? raw.members_json ?? raw.membersJson;
  let members: string[] = [];
  if (Array.isArray(rawMembers)) {
    members = rawMembers
      .map((m) =>
        typeof m === 'string'
          ? m.trim()
          : m && typeof m === 'object'
            ? String((m as Record<string, unknown>).name ?? '').trim()
            : ''
      )
      .filter(Boolean);
  } else if (typeof rawMembers === 'string' && rawMembers.trim()) {
    const s = rawMembers.trim();
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) {
          members = parsed
            .map((m) =>
              typeof m === 'string'
                ? m.trim()
                : m && typeof m === 'object'
                  ? String((m as Record<string, unknown>).name ?? '').trim()
                  : ''
            )
            .filter(Boolean);
        }
      } catch {
        members = s.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
      }
    } else {
      members = s.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
    }
  }

  return {
    id: Number(raw.id ?? 0),
    tournament_id: Number(raw.tournament_id ?? raw.tournamentId ?? 0),
    registration_code: String(raw.registration_code ?? raw.registrationCode ?? ''),
    user_id:
      raw.user_id !== undefined && raw.user_id !== null
        ? Number(raw.user_id)
        : raw.userId !== undefined && raw.userId !== null
          ? Number(raw.userId)
          : null,
    team_name: String(raw.team_name ?? raw.teamName ?? ''),
    captain_name: String(raw.captain_name ?? raw.captainName ?? ''),
    contact_phone: String(raw.contact_phone ?? raw.contactPhone ?? ''),
    contact_email: String(raw.contact_email ?? raw.contactEmail ?? ''),
    members,
    elo_avg:
      raw.elo_avg !== undefined && raw.elo_avg !== null
        ? Number(raw.elo_avg)
        : raw.eloAvg !== undefined && raw.eloAvg !== null
          ? Number(raw.eloAvg)
          : null,
    notes: String(raw.notes ?? ''),
    entry_fee_charged: Number(raw.entry_fee_charged ?? raw.entryFeeCharged ?? 0),
    hold_expires_at:
      raw.hold_expires_at || raw.holdExpiresAt
        ? String(raw.hold_expires_at ?? raw.holdExpiresAt)
        : null,
    status: String(raw.status ?? 'PENDING_PAYMENT').toUpperCase() as RegistrationStatus,
    payment_status: String(
      raw.payment_status ?? raw.paymentStatus ?? 'UNPAID'
    ).toUpperCase() as RegistrationPaymentStatus,
    payment_transaction_id:
      raw.payment_transaction_id || raw.paymentTransactionId
        ? String(raw.payment_transaction_id ?? raw.paymentTransactionId)
        : null,
    issued_credit_code:
      raw.issued_credit_code || raw.issuedCreditCode
        ? String(raw.issued_credit_code ?? raw.issuedCreditCode)
        : null,
    attribution_campaign_code:
      raw.attribution_campaign_code || raw.attributionCampaignCode
        ? String(raw.attribution_campaign_code ?? raw.attributionCampaignCode)
        : null,
    attribution_placement:
      raw.attribution_placement || raw.attributionPlacement
        ? String(raw.attribution_placement ?? raw.attributionPlacement)
        : null,
    attribution_variant:
      raw.attribution_variant || raw.attributionVariant
        ? String(raw.attribution_variant ?? raw.attributionVariant)
        : null,
    created_at: String(raw.created_at ?? raw.createdAt ?? ''),
    updated_at: String(raw.updated_at ?? raw.updatedAt ?? ''),
  };
}

export function normalizeMarketingLead(raw: Record<string, unknown>): MarketingLead {
  const statusRaw = String(raw.status ?? 'NEW').toUpperCase().trim();
  const status: LeadStatus =
    statusRaw === 'CONTACTED' || statusRaw === 'CONVERTED' ? statusRaw : 'NEW';
  const branchRaw = raw.branch_id ?? raw.branchId;

  return {
    id: Number(raw.id ?? 0),
    source_type: String(raw.source_type ?? raw.sourceType ?? 'POPUP_BANNER').toUpperCase(),
    campaign_code:
      raw.campaign_code || raw.campaignCode
        ? String(raw.campaign_code ?? raw.campaignCode)
        : null,
    tournament_slug:
      raw.tournament_slug || raw.tournamentSlug
        ? String(raw.tournament_slug ?? raw.tournamentSlug)
        : null,
    user_id:
      raw.user_id !== undefined && raw.user_id !== null
        ? Number(raw.user_id)
        : raw.userId !== undefined && raw.userId !== null
          ? Number(raw.userId)
          : null,
    full_name:
      raw.full_name || raw.fullName ? String(raw.full_name ?? raw.fullName) : null,
    phone: String(raw.phone ?? ''),
    email: raw.email ? String(raw.email) : null,
    interested_sport:
      raw.interested_sport || raw.interestedSport
        ? String(raw.interested_sport ?? raw.interestedSport)
        : null,
    branch_id:
      branchRaw !== undefined && branchRaw !== null && String(branchRaw) !== ''
        ? Number(branchRaw)
        : null,
    notes: raw.notes ? String(raw.notes) : null,
    consent_marketing:
      raw.consent_marketing !== undefined
        ? Boolean(raw.consent_marketing)
        : raw.consentMarketing !== undefined
          ? Boolean(raw.consentMarketing)
          : true,
    unsubscribed_at:
      raw.unsubscribed_at || raw.unsubscribedAt
        ? String(raw.unsubscribed_at ?? raw.unsubscribedAt)
        : null,
    attribution_placement:
      raw.attribution_placement || raw.attributionPlacement
        ? String(raw.attribution_placement ?? raw.attributionPlacement)
        : null,
    attribution_variant:
      raw.attribution_variant || raw.attributionVariant
        ? String(raw.attribution_variant ?? raw.attributionVariant)
        : null,
    status,
    created_at: String(raw.created_at ?? raw.createdAt ?? ''),
    updated_at: String(raw.updated_at ?? raw.updatedAt ?? ''),
  };
}
