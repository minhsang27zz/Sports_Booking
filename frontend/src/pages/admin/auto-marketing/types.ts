import { API_BASE_URL } from '../../../utils/apiConfig';
import { formatDateTime, vietnamDateTimeInput } from '../../../utils/dateTime';

export type CreationMode = 'ADMIN_IDEA_COPILOT' | 'AUTO_DATASET';

export type RegenerateScope = 'FULL' | 'CONTENT_ONLY' | 'POSTER_ONLY';

export type CampaignType =
  | 'PROMOTION'
  | 'TOURNAMENT'
  | 'COMPETITION'
  | 'EVENT'
  | 'ANNOUNCEMENT';

export type DisplayMode = 'LIVE' | 'UPCOMING_TEASER';

export type PosterSource = 'AI_GENERATED' | 'CUSTOM_UPLOAD';

export type MediaSlot = 'poster' | 'banner';

export type PlacementId =
  | 'HOMEPAGE_HERO'
  | 'HOMEPAGE_POPUP'
  | 'TOP_TICKER'
  | 'COURT_GRID'
  | 'MATCHMAKING_BANNER';

export interface EventMetadata {
  prize_pool?: string;
  entry_fee?: string;
  max_teams?: number | null;
  registration_deadline?: string;
  sponsors?: string;
  event_slug?: string;
  video_url?: string | null;
  promo_video_url?: string | null;
}

export interface AbVariantContent {
  headline?: string;
  subheadline?: string;
  cta_label?: string;
  poster_theme?: PosterThemeId | string;
  poster_image_url?: string;
  banner_wide_url?: string;
}

export interface AbVariantsMap {
  A?: AbVariantContent;
  B?: AbVariantContent;
}

export interface ActiveLearningInsight {
  has_data: boolean;
  top_ctr_theme?: string | null;
  top_ctr_pct?: number | null;
  top_headline_patterns?: string[];
  top_cta_verbs?: string[];
  avoid_patterns?: string[];
  summary_badge?: string | null;
  sample_campaigns?: number;
}

export interface RecommendedTournamentPayload {
  title: string;
  sport_type: string;
  branch_id: number | null;
  branch_name: string;
  format: 'KNOCKOUT' | 'ROUND_ROBIN' | 'LEAGUE' | 'CHALLENGE';
  max_participants: number;
  min_participants: number;
  team_size: number;
  entry_fee: number;
  early_bird_fee?: number | null;
  prize_pool_text: string;
  estimated_gross_revenue_vnd: number;
  estimated_net_revenue_vnd: number;
  matchmaking_posts_30d?: number;
  repeat_players_count?: number;
  weekend_vacancy_pct?: number;
  rationale?: string;
}

export interface CampaignTypeMeta {
  id: CampaignType;
  label: string;
  shortLabel: string;
  emoji: string;
  description: string;
  badgeClass: string;
  activeButtonClass: string;
  defaultCtaLabel: string;
  defaultCtaUrl: string;
  defaultTheme: PosterThemeId;
}

export interface PlacementMeta {
  id: PlacementId;
  label: string;
  shortLabel: string;
  description: string;
  activeClass: string;
  accentTextClass: string;
}

export type SyncStatusNormalized =
  | 'SYNCED_BOOKING_SERVICE'
  | 'PENDING'
  | 'SYNC_FAILED'
  | 'REVOKED';

export type LifecycleStatusNormalized =
  | 'DRAFT'
  | 'SCHEDULED'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'REVOKED'
  | 'SYNC_FAILED';

export type LiveDisplayStatus = 'UPCOMING_TEASER' | 'ACTIVE' | 'URGENT';

export type PosterThemeId =
  | 'emerald_stadium'
  | 'festival_gold'
  | 'midnight_glass'
  | 'cyan_neon'
  | 'amber_night'
  | 'tournament_championship'
  | 'community_cup'
  | 'event_announcement';

export interface PosterThemeMeta {
  id: PosterThemeId;
  label: string;
  shortLabel: string;
  category: 'PROMOTION' | 'EVENT';
  accentClass: string;
  previewGradient: string;
}

export const EVENT_POSTER_THEMES: PosterThemeId[] = [
  'tournament_championship',
  'community_cup',
  'event_announcement',
];

export const PROMO_POSTER_THEMES: PosterThemeId[] = [
  'emerald_stadium',
  'festival_gold',
  'midnight_glass',
  'cyan_neon',
  'amber_night',
];

// Full Studio poster theme cycle (existing core promo themes + 3 new event/tournament themes)
export const POSTER_THEME_CYCLE: PosterThemeId[] = [
  'emerald_stadium',
  'festival_gold',
  'midnight_glass',
  'tournament_championship',
  'community_cup',
  'event_announcement',
];

export const POSTER_THEME_META: Record<PosterThemeId, PosterThemeMeta> = {
  emerald_stadium: {
    id: 'emerald_stadium',
    label: 'Emerald Stadium',
    shortLabel: 'Emerald',
    category: 'PROMOTION',
    accentClass: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15',
    previewGradient: 'from-emerald-950 via-teal-950 to-[#090d16]',
  },
  festival_gold: {
    id: 'festival_gold',
    label: 'Festival Gold',
    shortLabel: 'Festival Gold',
    category: 'PROMOTION',
    accentClass: 'text-amber-300 border-amber-500/45 bg-amber-500/15',
    previewGradient: 'from-red-950 via-amber-950 to-[#090d16]',
  },
  midnight_glass: {
    id: 'midnight_glass',
    label: 'Midnight Glass',
    shortLabel: 'Midnight Glass',
    category: 'PROMOTION',
    accentClass: 'text-cyan-200 border-cyan-400/40 bg-cyan-500/15',
    previewGradient: 'from-slate-900 via-indigo-950 to-[#090d16]',
  },
  cyan_neon: {
    id: 'cyan_neon',
    label: 'Cyan Neon',
    shortLabel: 'Cyan Neon',
    category: 'PROMOTION',
    accentClass: 'text-cyan-300 border-cyan-500/40 bg-cyan-500/15',
    previewGradient: 'from-cyan-950 via-sky-950 to-[#090d16]',
  },
  amber_night: {
    id: 'amber_night',
    label: 'Amber Night',
    shortLabel: 'Amber Night',
    category: 'PROMOTION',
    accentClass: 'text-orange-300 border-orange-500/40 bg-orange-500/15',
    previewGradient: 'from-orange-950 via-amber-950 to-[#090d16]',
  },
  tournament_championship: {
    id: 'tournament_championship',
    label: 'Championship Gold',
    shortLabel: 'Championship',
    category: 'EVENT',
    accentClass: 'text-amber-300 border-amber-400/50 bg-amber-500/20',
    previewGradient: 'from-amber-950 via-stone-950 to-[#090d16]',
  },
  community_cup: {
    id: 'community_cup',
    label: 'Community Cup',
    shortLabel: 'Community Cup',
    category: 'EVENT',
    accentClass: 'text-emerald-300 border-emerald-400/50 bg-emerald-500/20',
    previewGradient: 'from-emerald-950 via-cyan-950 to-[#090d16]',
  },
  event_announcement: {
    id: 'event_announcement',
    label: 'Event Announcement',
    shortLabel: 'Event Notice',
    category: 'EVENT',
    accentClass: 'text-sky-300 border-sky-400/50 bg-sky-500/20',
    previewGradient: 'from-sky-950 via-blue-950 to-[#090d16]',
  },
};

export const CAMPAIGN_TYPES_ORDER: CampaignType[] = [
  'PROMOTION',
  'TOURNAMENT',
  'COMPETITION',
  'EVENT',
  'ANNOUNCEMENT',
];

export const CAMPAIGN_TYPE_META: Record<CampaignType, CampaignTypeMeta> = {
  PROMOTION: {
    id: 'PROMOTION',
    label: 'Ưu đãi đặt sân',
    shortLabel: 'Ưu đãi',
    emoji: '🏷️',
    description: 'Mã giảm giá đặt sân & kích cầu khung giờ vắng',
    badgeClass: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300',
    activeButtonClass: 'bg-emerald-500/20 border-emerald-400/65 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.2)]',
    defaultCtaLabel: 'Đặt sân áp mã ngay',
    defaultCtaUrl: '/fields',
    defaultTheme: 'emerald_stadium',
  },
  TOURNAMENT: {
    id: 'TOURNAMENT',
    label: 'Giải đấu',
    shortLabel: 'Giải đấu',
    emoji: '🏆',
    description: 'Giải đấu phong trào / mở rộng, có giải thưởng & hạn đăng ký',
    badgeClass: 'bg-amber-500/15 border-amber-500/45 text-amber-300',
    activeButtonClass: 'bg-amber-500/20 border-amber-400/65 text-amber-200 shadow-[0_0_12px_rgba(245,158,11,0.2)]',
    defaultCtaLabel: 'Đăng ký đội thi đấu',
    defaultCtaUrl: '/matchmaking',
    defaultTheme: 'tournament_championship',
  },
  COMPETITION: {
    id: 'COMPETITION',
    label: 'Cuộc thi',
    shortLabel: 'Cuộc thi',
    emoji: '🥇',
    description: 'Cuộc thi kỹ năng, thử thách thể thao cộng đồng',
    badgeClass: 'bg-orange-500/15 border-orange-500/45 text-orange-300',
    activeButtonClass: 'bg-orange-500/20 border-orange-400/65 text-orange-200 shadow-[0_0_12px_rgba(249,115,22,0.2)]',
    defaultCtaLabel: 'Tham gia tranh tài',
    defaultCtaUrl: '/matchmaking',
    defaultTheme: 'community_cup',
  },
  EVENT: {
    id: 'EVENT',
    label: 'Sự kiện',
    shortLabel: 'Sự kiện',
    emoji: '🎉',
    description: 'Ngày hội thể thao, giao lưu, khai trương cụm sân',
    badgeClass: 'bg-cyan-500/15 border-cyan-500/45 text-cyan-300',
    activeButtonClass: 'bg-cyan-500/20 border-cyan-400/65 text-cyan-200 shadow-[0_0_12px_rgba(6,182,212,0.2)]',
    defaultCtaLabel: 'Xem chi tiết sự kiện',
    defaultCtaUrl: '/fields',
    defaultTheme: 'event_announcement',
  },
  ANNOUNCEMENT: {
    id: 'ANNOUNCEMENT',
    label: 'Thông báo',
    shortLabel: 'Thông báo',
    emoji: '📢',
    description: 'Thông báo lịch hoạt động, mở sân mới, tin cộng đồng',
    badgeClass: 'bg-indigo-500/15 border-indigo-400/45 text-indigo-200',
    activeButtonClass: 'bg-indigo-500/20 border-indigo-400/65 text-indigo-200 shadow-[0_0_12px_rgba(99,102,241,0.2)]',
    defaultCtaLabel: 'Xem thông báo',
    defaultCtaUrl: '/fields',
    defaultTheme: 'event_announcement',
  },
};

export const AVAILABLE_PLACEMENTS: PlacementMeta[] = [
  {
    id: 'HOMEPAGE_HERO',
    label: 'Banner Hero Trang chủ',
    shortLabel: 'Hero Trang chủ',
    description: 'Carousel nổi bật công khai ngay dưới Hero Trang chủ',
    activeClass: 'bg-emerald-500/15 border-emerald-500/45 text-emerald-200',
    accentTextClass: 'text-emerald-300',
  },
  {
    id: 'HOMEPAGE_POPUP',
    label: 'Popup Poster Trang chủ',
    shortLabel: 'Popup Poster',
    description: 'Hiển thị modal Poster khi khách ghé thăm (giới hạn 24h)',
    activeClass: 'bg-amber-500/15 border-amber-500/45 text-amber-200',
    accentTextClass: 'text-amber-300',
  },
  {
    id: 'TOP_TICKER',
    label: 'Thanh Thông báo Đầu trang',
    shortLabel: 'Top Ticker',
    description: 'Dải thông báo gọn dưới thanh điều hướng toàn trang',
    activeClass: 'bg-indigo-500/15 border-indigo-400/45 text-indigo-200',
    accentTextClass: 'text-indigo-300',
  },
  {
    id: 'COURT_GRID',
    label: 'Nhãn trên Lưới đặt sân',
    shortLabel: 'Lưới đặt sân',
    description: 'Dải banner & nhãn nổi bật trên trang Danh sách sân',
    activeClass: 'bg-cyan-500/15 border-cyan-500/45 text-cyan-200',
    accentTextClass: 'text-cyan-300',
  },
  {
    id: 'MATCHMAKING_BANNER',
    label: 'Banner Ghép đội / Tìm đối',
    shortLabel: 'Ghép đội',
    description: 'Hiển thị theo môn thể thao tại trang Tìm đối & Ghép kèo',
    activeClass: 'bg-fuchsia-500/15 border-fuchsia-500/45 text-fuchsia-200',
    accentTextClass: 'text-fuchsia-300',
  },
];

export const PLACEMENT_META_MAP: Record<string, PlacementMeta> = AVAILABLE_PLACEMENTS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<string, PlacementMeta>
);

export interface DatasetMeta {
  historical_csv: string;
  historical_rows: number;
  reviews_csv: string;
  reviews_rows: number;
  chromadb_status: string;
  llm_engine: string;
  rf_mae: number;
  rf_wape: number;
}

export interface GuardrailsConfig {
  floor_pct: number;
  ceiling_pct: number;
}

export interface BranchWeatherItem {
  branch_id: number | null;
  branch_name: string;
  short_name: string;
  temperature_c: number;
  rain_probability_num: number;
  rain_probability: string;
  condition: string;
  is_raining: boolean;
}

export type McpStepStatus = 'COMPLETED' | 'SUCCESS' | 'RUNNING' | 'PENDING' | 'ERROR';

export interface McpPipelineStep {
  step_index: number;
  tool_name: string;
  label: string;
  subtitle: string;
  status: McpStepStatus;
  latency_ms: number;
  source_service: string;
  rbac_check: string;
  output_summary: string;
  jsonrpc_request: Record<string, unknown>;
  jsonrpc_response: Record<string, unknown>;
  raw_output: Record<string, unknown>;
}

export interface FacilityAlertItem {
  field_id?: number;
  court_name?: string;
  aspect?: string;
  severity?: string;
  issue_summary?: string;
  recommended_action?: string;
}

export interface VacantSlotItem {
  slot_id: string;
  field_id: number | null;
  field_name: string;
  branch_id: number;
  branch_name: string;
  sport_type: string;
  target_slot: string;
  applicable_time_window: string;
  time_period: string;
  target_date: string;
  occupancy_pct: number;
  predicted_occupancy: number;
  severity: string;
  recommended_discount_pct: number;
  base_price: number;
  discounted_price: number;
  weather_label: string;
  temperature_c: number;
  rain_probability_num: number;
  is_raining: boolean;
  facility_safety_status: 'OK' | 'WARNING' | 'CRITICAL_ALERT' | string;
  maintenance_alert: boolean;
  facility_alerts: FacilityAlertItem[];
  safety_advisory: string;
}

export interface MarketingCampaign {
  id?: number | null;
  campaign_code: string;
  source_mode: CreationMode;
  campaign_type: CampaignType;
  display_mode: DisplayMode;
  teaser_start_at: string | null;
  cta_label: string | null;
  cta_url: string | null;
  priority: number;
  event_metadata: EventMetadata;
  admin_idea_prompt: string;
  latest_revision_note: string | null;
  version_no: number;
  branch_id: number | null;
  branch_name: string;
  sport_types: string;
  sport_types_list: string[];
  applicable_time_window: string;
  start_at: string | null;
  end_at: string | null;
  voucher_code: string;
  discount_percent: number;
  bonus_perks: string[];
  price_floor_pct: number;
  allow_floor_override: boolean;
  target_placements: string[];
  campaign_title: string;
  social_post_content: string;
  homepage_banner_headline: string;
  homepage_banner_subtext: string;
  hashtags: string[];
  poster_source: PosterSource;
  poster_image_path: string;
  ai_poster_image_path: string;
  custom_poster_image_path: string;
  banner_image_path: string;
  poster_theme: PosterThemeId;
  poster_cache_ts: number;
  poster_render_ms?: number;
  ab_test_enabled: boolean;
  ab_variants: AbVariantsMap | null;
  ab_winner_variant: 'A' | 'B' | null;
  drip_group_code: string | null;
  drip_stage_no: number | null;
  active_learning_insight?: ActiveLearningInsight | null;
  rag_sources: string[];
  ragas_faithfulness: number;
  guardrail_status: string;
  double_discount_warning: boolean;
  double_discount_detail: string | null;
  facility_safety_status: string;
  facility_alerts: FacilityAlertItem[];
  key_selling_points: string[];
  qr_payload: string | null;
  trace_id: string | null;
  cache_status: string;
  status: string;
  sync_status: SyncStatusNormalized;
  lifecycle_status: LifecycleStatusNormalized;
  used_count: number;
  revenue_generated: number;
  usage_limit: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  is_live_on_web?: boolean;
  booking_promotion_id?: number | null;
  origin_source?: 'AI_STUDIO' | 'WEB_PROMOTION';
}

export interface IdeaComposerFormState {
  campaign_type: CampaignType;
  display_mode: DisplayMode;
  teaser_start_at: string;
  cta_label: string;
  cta_url: string;
  priority: number;
  event_metadata: EventMetadata;
  admin_idea_prompt: string;
  start_at: string;
  end_at: string;
  branch_id: number | null;
  branch_name: string;
  sport_types: string[];
  applicable_time_window: string;
  discount_percent: number;
  bonus_perks: string[];
  target_placements: string[];
  price_floor_pct: number;
  allow_floor_override: boolean;
  poster_theme: PosterThemeId;
  ab_test_enabled?: boolean;
}

export interface MediaFileInspection {
  valid: boolean;
  error?: string;
  warning?: string | null;
  previewUrl?: string;
  width?: number;
  height?: number;
  sizeBytes: number;
  sizeKb: number;
  aspectRatio?: number;
}

export const DEFAULT_DATASET_META: DatasetMeta = {
  historical_csv: 'historical_simulated_bookings.csv',
  historical_rows: 18360,
  reviews_csv: 'facility_reviews_labeled.csv',
  reviews_rows: 100,
  chromadb_status: 'ChromaDB CPU + Ollama Qwen2.5-3B Local',
  llm_engine: 'Ollama Qwen2.5-3B Local',
  rf_mae: 0.0446,
  rf_wape: 8.02,
};

export interface CatalogBranchLite {
  id?: number;
  name?: string;
  address?: string;
  status?: string;
  is_active?: boolean;
}

export interface CatalogFieldLite {
  id?: number;
  name?: string;
  type?: string;
  sport_type?: string;
  sportType?: string;
  category?: string;
  category_name?: string;
  branch_id?: number;
  status?: string;
  is_active?: boolean;
}

export const AVAILABLE_BRANCHES: Array<{ id: number | null; name: string; short: string }> = [
  { id: null, name: 'Toàn hệ thống SPORTY', short: 'Tất cả' },
  { id: 1, name: 'SPORTY Quận 1', short: 'Quận 1' },
  { id: 2, name: 'SPORTY Quận 7', short: 'Quận 7' },
  { id: 3, name: 'SPORTY Thủ Đức', short: 'Thủ Đức' },
];

export const AVAILABLE_SPORTS = ['Bóng đá', 'Cầu lông', 'Tennis', 'Bóng rổ'];

export const AVAILABLE_TIME_WINDOWS: Array<{ value: string; label: string; isOffPeak: boolean }> = [
  { value: '06:00-08:00', label: '06:00-08:00 (Ca sáng sớm)', isOffPeak: true },
  { value: '08:00-11:00', label: '08:00-11:00 (Ca sáng vắng)', isOffPeak: true },
  { value: '11:00-14:00', label: '11:00-14:00 (Ca trưa thấp điểm)', isOffPeak: true },
  { value: '14:00-17:00', label: '14:00-17:00 (Ca chiều sớm)', isOffPeak: true },
  { value: '18:00-22:00', label: '18:00-22:00 (Ca tối sôi động)', isOffPeak: false },
  { value: '06:00-22:00', label: '06:00-22:00 (Cả ngày sự kiện)', isOffPeak: false },
];

export const PRESET_BONUS_PERKS = [
  'Miễn phí nước uống',
  'Tặng trà đá ca sân',
  'Miễn phí thuê bóng/cầu',
];

export const CANONICAL_MCP_STAGES: Array<{
  step_index: number;
  tool_name: string;
  label: string;
  subtitle: string;
  source_service: string;
}> = [
  {
    step_index: 1,
    tool_name: 'mcp_get_admin_or_low_occupancy_context',
    label: '1. get_admin_idea',
    subtitle: 'mcp_get_admin_or_low_occupancy_context',
    source_service: 'AI Service (5004) & Catalog (5001)',
  },
  {
    step_index: 2,
    tool_name: 'mcp_enrich_marketing_context',
    label: '2. enrich_mcp_context',
    subtitle: 'mcp_enrich_marketing_context',
    source_service: 'ChromaDB CPU + facility_reviews_labeled.csv',
  },
  {
    step_index: 3,
    tool_name: 'mcp_generate_campaign_content',
    label: '3. generate_ideas_content',
    subtitle: 'mcp_generate_campaign_content',
    source_service: 'Ollama Qwen2.5-3B Local (11434)',
  },
  {
    step_index: 4,
    tool_name: 'mcp_render_campaign_poster_png',
    label: '4. render_campaign_poster (.PNG API)',
    subtitle: 'mcp_render_campaign_poster_png',
    source_service: 'Pillow CPU Renderer (<500ms)',
  },
  {
    step_index: 5,
    tool_name: 'mcp_stage_campaign_for_publish',
    label: '5. push_homepage_ads & voucher',
    subtitle: 'mcp_stage_campaign_for_publish',
    source_service: 'Booking Service (5002) + Socket.io',
  },
];

export function getAdminAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  try {
    const token = localStorage.getItem('token');
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const userStr = localStorage.getItem('user');
    if (userStr) {
      const u = JSON.parse(userStr);
      if (!headers.Authorization && (u.token || u.accessToken)) {
        headers.Authorization = `Bearer ${u.token || u.accessToken}`;
      }
      if (u.role_id === 1 || String(u.role || '').toLowerCase() === 'admin') {
        headers['x-user-role'] = 'admin';
      }
      if (u.id) {
        headers['x-user-id'] = String(u.id);
      }
    }
  } catch {
    // Ignore localStorage parse errors
  }
  return headers;
}

export function getAdminDisplayName(): string {
  try {
    const userStr = localStorage.getItem('user');
    if (userStr) {
      const u = JSON.parse(userStr);
      return String(u.full_name || u.fullName || u.name || u.username || u.email || 'Admin');
    }
  } catch {
    // Ignore
  }
  return 'Admin';
}

export function normalizeCampaignType(raw?: unknown): CampaignType {
  const v = String(raw || '').trim().toUpperCase();
  if (
    v === 'TOURNAMENT' ||
    v === 'COMPETITION' ||
    v === 'EVENT' ||
    v === 'ANNOUNCEMENT' ||
    v === 'PROMOTION'
  ) {
    return v;
  }
  return 'PROMOTION';
}

export function normalizeDisplayMode(raw?: unknown): DisplayMode {
  const v = String(raw || '').trim().toUpperCase();
  if (v === 'UPCOMING_TEASER' || v === 'TEASER') return 'UPCOMING_TEASER';
  return 'LIVE';
}

export function normalizePosterSource(raw?: unknown): PosterSource {
  const v = String(raw || '').trim().toUpperCase();
  if (v === 'CUSTOM_UPLOAD' || v === 'CUSTOM' || v === 'UPLOADED') return 'CUSTOM_UPLOAD';
  return 'AI_GENERATED';
}

export function parseEventMetadata(raw?: unknown): EventMetadata {
  let obj: Record<string, unknown> | null = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw.trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = null;
    }
  }
  if (!obj) return {};

  const maxTeamsRaw = obj.max_teams ?? obj.maxTeams;
  const maxTeamsNum =
    maxTeamsRaw !== undefined && maxTeamsRaw !== null && String(maxTeamsRaw).trim() !== ''
      ? Number(maxTeamsRaw)
      : null;

  return {
    prize_pool:
      obj.prize_pool !== undefined && obj.prize_pool !== null
        ? String(obj.prize_pool).trim()
        : obj.prizePool !== undefined && obj.prizePool !== null
          ? String(obj.prizePool).trim()
          : undefined,
    entry_fee:
      obj.entry_fee !== undefined && obj.entry_fee !== null
        ? String(obj.entry_fee).trim()
        : obj.entryFee !== undefined && obj.entryFee !== null
          ? String(obj.entryFee).trim()
          : undefined,
    max_teams: maxTeamsNum !== null && Number.isFinite(maxTeamsNum) && maxTeamsNum > 0 ? Math.round(maxTeamsNum) : null,
    registration_deadline:
      obj.registration_deadline !== undefined && obj.registration_deadline !== null
        ? String(obj.registration_deadline).trim()
        : obj.registrationDeadline !== undefined && obj.registrationDeadline !== null
          ? String(obj.registrationDeadline).trim()
          : undefined,
    sponsors:
      obj.sponsors !== undefined && obj.sponsors !== null
        ? String(obj.sponsors).trim()
        : undefined,
    event_slug:
      obj.event_slug !== undefined && obj.event_slug !== null
        ? String(obj.event_slug).trim()
        : obj.eventSlug !== undefined && obj.eventSlug !== null
          ? String(obj.eventSlug).trim()
          : undefined,
  };
}

export function cleanEventMetadataForApi(meta?: EventMetadata | null): EventMetadata | null {
  if (!meta) return null;
  const out: EventMetadata = {};
  if (meta.prize_pool && meta.prize_pool.trim()) out.prize_pool = meta.prize_pool.trim();
  if (meta.entry_fee && meta.entry_fee.trim()) out.entry_fee = meta.entry_fee.trim();
  if (meta.max_teams !== undefined && meta.max_teams !== null && Number.isFinite(Number(meta.max_teams)) && Number(meta.max_teams) > 0) {
    out.max_teams = Math.round(Number(meta.max_teams));
  }
  if (meta.registration_deadline && meta.registration_deadline.trim()) {
    out.registration_deadline = meta.registration_deadline.trim();
  }
  if (meta.sponsors && meta.sponsors.trim()) out.sponsors = meta.sponsors.trim();
  if (meta.event_slug && meta.event_slug.trim()) out.event_slug = meta.event_slug.trim();
  if (meta.video_url && meta.video_url.trim()) out.video_url = meta.video_url.trim();
  if (meta.promo_video_url && meta.promo_video_url.trim()) {
    out.promo_video_url = meta.promo_video_url.trim();
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function normalizeTargetPlacements(
  raw: unknown,
  fallback: string[] = ['HOMEPAGE_HERO', 'COURT_GRID']
): string[] {
  const list = parseStringArray(raw, fallback);
  const mapped: string[] = [];
  for (const item of list) {
    const upper = item.trim().toUpperCase();
    const canonical = upper === 'HOMEPAGE_BANNER' ? 'HOMEPAGE_HERO' : upper;
    if (canonical && !mapped.includes(canonical)) {
      mapped.push(canonical);
    }
  }
  return mapped.length > 0 ? mapped : fallback;
}

export function formatPlacementLabel(placement: string): string {
  const canonical = String(placement || '').trim().toUpperCase() === 'HOMEPAGE_BANNER'
    ? 'HOMEPAGE_HERO'
    : String(placement || '').trim().toUpperCase();
  return PLACEMENT_META_MAP[canonical]?.shortLabel || placement;
}

export function computeLiveDisplayStatus(campaign: {
  display_mode?: DisplayMode;
  lifecycle_status?: LifecycleStatusNormalized;
  start_at?: string | null;
  end_at?: string | null;
  teaser_start_at?: string | null;
  usage_limit?: number | null;
  used_count?: number;
}): LiveDisplayStatus {
  const now = Date.now();
  const startMs = campaign.start_at ? new Date(campaign.start_at).getTime() : NaN;
  const endMs = campaign.end_at ? new Date(campaign.end_at).getTime() : NaN;

  if (
    campaign.display_mode === 'UPCOMING_TEASER' &&
    (!Number.isNaN(startMs) ? now < startMs : campaign.lifecycle_status === 'SCHEDULED')
  ) {
    return 'UPCOMING_TEASER';
  }
  if (campaign.lifecycle_status === 'SCHEDULED' && campaign.teaser_start_at) {
    return 'UPCOMING_TEASER';
  }
  const remainingCount =
    campaign.usage_limit && campaign.usage_limit > 0
      ? Math.max(0, campaign.usage_limit - Number(campaign.used_count || 0))
      : null;
  const hoursLeft = !Number.isNaN(endMs) ? (endMs - now) / (1000 * 60 * 60) : Infinity;
  if ((hoursLeft > 0 && hoursLeft <= 24) || (remainingCount !== null && remainingCount <= 3)) {
    return 'URGENT';
  }
  return 'ACTIVE';
}

export const ALLOWED_MEDIA_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const MAX_MEDIA_FILE_BYTES = 5 * 1024 * 1024; // 5MB

export async function inspectLocalImageFile(
  file: File,
  slot: MediaSlot
): Promise<MediaFileInspection> {
  const sizeBytes = file.size;
  const sizeKb = Math.max(1, Math.round(sizeBytes / 1024));
  const lowerName = (file.name || '').toLowerCase();

  if (
    lowerName.endsWith('.svg') ||
    lowerName.endsWith('.html') ||
    lowerName.endsWith('.htm') ||
    file.type === 'image/svg+xml' ||
    file.type === 'text/html'
  ) {
    return {
      valid: false,
      sizeBytes,
      sizeKb,
      error: 'Không hỗ trợ tệp SVG/HTML vì lý do bảo mật. Vui lòng chọn ảnh PNG, JPG hoặc WebP.',
    };
  }

  const extOk = /\.(png|jpe?g|webp)$/i.test(lowerName);
  const mimeOk = ALLOWED_MEDIA_MIME_TYPES.has((file.type || '').toLowerCase());
  if (!mimeOk && !extOk) {
    return {
      valid: false,
      sizeBytes,
      sizeKb,
      error: 'Định dạng ảnh không hợp lệ. Chỉ chấp nhận PNG, JPG/JPEG hoặc WebP.',
    };
  }

  if (sizeBytes > MAX_MEDIA_FILE_BYTES) {
    const mb = (sizeBytes / (1024 * 1024)).toFixed(2);
    return {
      valid: false,
      sizeBytes,
      sizeKb,
      error: `Dung lượng ảnh quá lớn (${mb} MB). Giới hạn tối đa là 5 MB.`,
    };
  }

  const previewUrl = URL.createObjectURL(file);

  return new Promise<MediaFileInspection>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || 0;
      const height = img.naturalHeight || 0;
      const aspectRatio = width > 0 && height > 0 ? width / height : 1;
      const warnings: string[] = [];

      if (width < 600 || height < 600) {
        if (slot === 'banner' && width >= 600 && height >= 360) {
          // Wide banners like 1600x600 have height 600, allow >= 360 without harsh width warning unless < 600 wide or < 360 tall
          if (height < 600) {
            warnings.push(
              `Chiều cao ảnh banner (${width}×${height}px) nhỏ hơn mức khuyến nghị 1600×600px — có thể hơi mờ trên màn hình lớn.`
            );
          }
        } else {
          warnings.push(
            `Độ phân giải ảnh hơi thấp (${width}×${height}px < 600px) — ảnh có thể bị mờ trên màn hình lớn.`
          );
        }
      }

      if (slot === 'poster') {
        if (aspectRatio > 1.5 || aspectRatio < 0.45) {
          warnings.push(
            `Tỷ lệ khung hình ${aspectRatio.toFixed(2)}:1 lệch khỏi chuẩn Poster dọc (~0.69:1 hoặc 4:5). Website sẽ tự động dùng chế độ Adaptive phù hợp.`
          );
        }
      } else if (slot === 'banner') {
        if (aspectRatio < 1.6 || aspectRatio > 4.0) {
          warnings.push(
            `Tỷ lệ banner ngang (${aspectRatio.toFixed(2)}:1) lệch khỏi khuyến nghị 16:6 (~2.67:1). Nên dùng ảnh ngang rộng (>= 1.6:1) để hiển thị Full-Bleed đẹp nhất.`
          );
        }
      }

      resolve({
        valid: true,
        previewUrl,
        width,
        height,
        sizeBytes,
        sizeKb,
        aspectRatio,
        warning: warnings.length > 0 ? warnings.join(' ') : null,
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(previewUrl);
      resolve({
        valid: false,
        sizeBytes,
        sizeKb,
        error: 'Không thể đọc dữ liệu ảnh (tệp bị lỗi hoặc không phải ảnh raster PNG/JPG/WebP hợp lệ).',
      });
    };
    img.src = previewUrl;
  });
}

export function parseAbVariants(raw?: unknown): AbVariantsMap | null {
  let obj: Record<string, unknown> | null = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw.trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = null;
    }
  }
  if (!obj) return null;

  const parseOne = (v: unknown): AbVariantContent | undefined => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const o = v as Record<string, unknown>;
    return {
      headline: o.headline !== undefined && o.headline !== null ? String(o.headline) : undefined,
      subheadline:
        o.subheadline !== undefined && o.subheadline !== null
          ? String(o.subheadline)
          : o.subtext !== undefined && o.subtext !== null
            ? String(o.subtext)
            : undefined,
      cta_label:
        o.cta_label !== undefined && o.cta_label !== null
          ? String(o.cta_label)
          : o.ctaLabel !== undefined && o.ctaLabel !== null
            ? String(o.ctaLabel)
            : undefined,
      poster_theme:
        o.poster_theme !== undefined && o.poster_theme !== null
          ? normalizePosterTheme(o.poster_theme)
          : o.posterTheme !== undefined && o.posterTheme !== null
            ? normalizePosterTheme(o.posterTheme)
            : undefined,
      poster_image_url:
        o.poster_image_url || o.posterImageUrl || o.poster_image_path
          ? normalizePosterPath(o.poster_image_url ?? o.posterImageUrl ?? o.poster_image_path)
          : undefined,
      banner_wide_url:
        o.banner_wide_url || o.bannerWideUrl || o.banner_image_url || o.banner_image_path
          ? normalizePosterPath(
              o.banner_wide_url ?? o.bannerWideUrl ?? o.banner_image_url ?? o.banner_image_path
            )
          : undefined,
    };
  };

  const A = parseOne(obj.A ?? obj.a);
  const B = parseOne(obj.B ?? obj.b);
  if (!A && !B) return null;
  return { A, B };
}

export function normalizeActiveLearningInsight(raw?: unknown): ActiveLearningInsight | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const hasData = Boolean(o.has_data ?? o.hasData);
  const topCtrPctRaw = o.top_ctr_pct ?? o.topCtrPct;
  const topCtrPct =
    topCtrPctRaw !== undefined && topCtrPctRaw !== null && Number.isFinite(Number(topCtrPctRaw))
      ? Number(topCtrPctRaw)
      : null;

  return {
    has_data: hasData,
    top_ctr_theme:
      o.top_ctr_theme || o.topCtrTheme ? String(o.top_ctr_theme ?? o.topCtrTheme) : null,
    top_ctr_pct: topCtrPct,
    top_headline_patterns: parseStringArray(
      o.top_headline_patterns ?? o.topHeadlinePatterns,
      []
    ),
    top_cta_verbs: parseStringArray(o.top_cta_verbs ?? o.topCtaVerbs, []),
    avoid_patterns: parseStringArray(o.avoid_patterns ?? o.avoidPatterns, []),
    summary_badge:
      o.summary_badge || o.summaryBadge ? String(o.summary_badge ?? o.summaryBadge) : null,
    sample_campaigns:
      o.sample_campaigns !== undefined ? Number(o.sample_campaigns) : undefined,
  };
}

export function normalizeRecommendedTournament(raw?: unknown): RecommendedTournamentPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const title = String(o.title ?? '').trim();
  if (!title) return null;

  const fmtRaw = String(o.format ?? 'KNOCKOUT').toUpperCase().trim();
  const format: RecommendedTournamentPayload['format'] =
    fmtRaw === 'ROUND_ROBIN' || fmtRaw === 'LEAGUE' || fmtRaw === 'CHALLENGE'
      ? fmtRaw
      : 'KNOCKOUT';

  const branchIdRaw = o.branch_id ?? o.branchId;
  const branchId =
    branchIdRaw !== undefined && branchIdRaw !== null && String(branchIdRaw).trim() !== ''
      ? Number(branchIdRaw)
      : null;
  const ebRaw = o.early_bird_fee ?? o.earlyBirdFee;

  return {
    title,
    sport_type: String(o.sport_type ?? o.sportType ?? 'Bóng đá'),
    branch_id: branchId !== null && Number.isFinite(branchId) ? branchId : null,
    branch_name: String(
      o.branch_name ?? o.branchName ?? (branchId ? `SPORTY Chi nhánh #${branchId}` : 'Toàn hệ thống SPORTY')
    ),
    format,
    max_participants: Number(o.max_participants ?? o.maxParticipants ?? 16),
    min_participants: Number(o.min_participants ?? o.minParticipants ?? 4),
    team_size: Number(o.team_size ?? o.teamSize ?? 5),
    entry_fee: Number(o.entry_fee ?? o.entryFee ?? 300000),
    early_bird_fee:
      ebRaw !== undefined && ebRaw !== null && String(ebRaw).trim() !== ''
        ? Number(ebRaw)
        : null,
    prize_pool_text: String(o.prize_pool_text ?? o.prizePoolText ?? ''),
    estimated_gross_revenue_vnd: Number(
      o.estimated_gross_revenue_vnd ?? o.estimatedGrossRevenueVnd ?? 0
    ),
    estimated_net_revenue_vnd: Number(
      o.estimated_net_revenue_vnd ?? o.estimatedNetRevenueVnd ?? 0
    ),
    matchmaking_posts_30d:
      o.matchmaking_posts_30d !== undefined ? Number(o.matchmaking_posts_30d) : undefined,
    repeat_players_count:
      o.repeat_players_count !== undefined ? Number(o.repeat_players_count) : undefined,
    weekend_vacancy_pct:
      o.weekend_vacancy_pct !== undefined ? Number(o.weekend_vacancy_pct) : undefined,
    rationale: o.rationale ? String(o.rationale) : undefined,
  };
}

export function normalizePosterTheme(raw?: unknown): PosterThemeId {
  const v = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_');
  if (v === 'festival_gold') return 'festival_gold';
  if (v === 'midnight_glass' || v === 'purple_cyber') return 'midnight_glass';
  if (v === 'cyan_neon' || v === 'ocean_blue') return 'cyan_neon';
  if (v === 'amber_night' || v === 'amber_fire') return 'amber_night';
  if (v === 'tournament_championship') return 'tournament_championship';
  if (v === 'community_cup') return 'community_cup';
  if (v === 'event_announcement') return 'event_announcement';
  return 'emerald_stadium';
}

export function getNextPosterTheme(
  current: PosterThemeId,
  campaignType?: CampaignType
): PosterThemeId {
  const pool: PosterThemeId[] =
    campaignType && campaignType !== 'PROMOTION'
      ? EVENT_POSTER_THEMES
      : campaignType === 'PROMOTION'
        ? ['emerald_stadium', 'festival_gold', 'midnight_glass']
        : POSTER_THEME_CYCLE;
  const idx = pool.indexOf(current);
  if (idx < 0) return pool[0];
  return pool[(idx + 1) % pool.length];
}

export function normalizePosterPath(raw?: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (
    s.startsWith('http://') ||
    s.startsWith('https://') ||
    s.startsWith('data:image/') ||
    s.startsWith('blob:')
  ) {
    return s;
  }
  if (s.includes('/api/ai/marketing/posters/')) {
    const fname = s.split('/api/ai/marketing/posters/').pop()?.split('?')[0]?.trim() || '';
    return fname ? `/api/ai/marketing/posters/${fname}` : '';
  }
  const cleanFile = s.replace(/\\/g, '/').split('/').pop()?.split('?')[0] || '';
  if (/\.(png|jpe?g|webp)$/i.test(cleanFile)) {
    return `/api/ai/marketing/posters/${cleanFile}`;
  }
  return s.startsWith('/') ? s : `/${s}`;
}

export function buildPosterImgSrc(
  posterImagePath?: string | null,
  versionNo = 1,
  cacheTs?: number
): string | null {
  const clean = normalizePosterPath(posterImagePath);
  if (!clean) return null;
  if (clean.startsWith('data:image/') || clean.startsWith('blob:')) return clean;
  const base =
    clean.startsWith('http://') || clean.startsWith('https://')
      ? clean
      : `${API_BASE_URL}${clean}`;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}v=${versionNo}&t=${cacheTs || Date.now()}`;
}

export function normalizeSyncStatus(
  syncStatus?: unknown,
  status?: unknown
): SyncStatusNormalized {
  const sSync = String(syncStatus || '').toUpperCase().trim();
  const sStat = String(status || '').toUpperCase().trim();

  if (sSync === 'REVOKED' || sStat === 'REVOKED') return 'REVOKED';
  if (
    sSync === 'SYNC_FAILED' ||
    sSync === 'FAILED' ||
    sSync === 'ERROR' ||
    sStat === 'SYNC_FAILED'
  ) {
    return 'SYNC_FAILED';
  }
  if (
    sSync === 'SYNCED_BOOKING_SERVICE' ||
    sSync === 'SYNCED' ||
    sSync === 'SUCCESS' ||
    sStat === 'SYNCED' ||
    sStat === 'ACTIVE' ||
    sStat === 'APPROVED' ||
    sStat === 'PUBLISHED'
  ) {
    return 'SYNCED_BOOKING_SERVICE';
  }
  return 'PENDING';
}

export function normalizeLifecycleStatus(
  rawLifecycle?: unknown,
  status?: unknown,
  syncStatus?: unknown,
  startAt?: string | null,
  endAt?: string | null
): LifecycleStatusNormalized {
  const lc = String(rawLifecycle || '').toUpperCase().trim();
  if (
    lc === 'ACTIVE' ||
    lc === 'SCHEDULED' ||
    lc === 'EXPIRED' ||
    lc === 'REVOKED' ||
    lc === 'DRAFT' ||
    lc === 'SYNC_FAILED'
  ) {
    return lc as LifecycleStatusNormalized;
  }

  const st = String(status || '').toUpperCase().trim();
  const sy = String(syncStatus || '').toUpperCase().trim();
  if (st === 'REVOKED' || sy === 'REVOKED') return 'REVOKED';
  if (st === 'SYNC_FAILED' || sy === 'SYNC_FAILED') return 'SYNC_FAILED';
  if (st === 'DRAFT' || (sy === 'PENDING' && st !== 'SYNCED' && st !== 'ACTIVE')) return 'DRAFT';
  if (st === 'EXPIRED') return 'EXPIRED';

  const now = Date.now();
  const sTime = startAt ? new Date(startAt).getTime() : NaN;
  const eTime = endAt ? new Date(endAt).getTime() : NaN;
  if (!Number.isNaN(sTime) && now < sTime) return 'SCHEDULED';
  if (!Number.isNaN(eTime) && now > eTime) return 'EXPIRED';
  if (sy === 'SYNCED_BOOKING_SERVICE' || sy === 'SYNCED' || st === 'SYNCED' || st === 'ACTIVE') {
    return 'ACTIVE';
  }
  return 'DRAFT';
}

export function parseStringArray(raw: unknown, fallback: string[] = []): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x).trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const s = raw.trim();
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) {
          return parsed.map((x) => String(x).trim()).filter(Boolean);
        }
      } catch {
        // fallback below
      }
    }
    return s
      .split(/[,;]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }
  return fallback;
}

export function parseHashtags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((h) => String(h).trim())
      .filter(Boolean)
      .map((h) => (h.startsWith('#') ? h : `#${h}`));
  }
  if (typeof raw === 'string' && raw.trim()) {
    const s = raw.trim();
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) return parseHashtags(parsed);
      } catch {
        // fallback
      }
    }
    return s
      .split(/[\s,;]+/)
      .map((h) => h.trim())
      .filter(Boolean)
      .map((h) => (h.startsWith('#') ? h : `#${h}`));
  }
  return [];
}

function parseRainPercent(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
  const m = String(val || '').match(/\d+/);
  return m ? Number(m[0]) : 10;
}

export function inferTimePeriod(targetSlot: string, explicit?: unknown): string {
  if (explicit && String(explicit).trim()) return String(explicit).trim();
  const match = String(targetSlot || '').match(/(\d{1,2})/);
  const h = match ? Number(match[1]) : 9;
  if (h < 11) return 'Sáng';
  if (h < 15) return 'Trưa';
  if (h < 18) return 'Chiều';
  return 'Tối';
}

export function normalizeTimeWindowValue(raw?: string | null): string {
  const clean = String(raw || '08:00-11:00').replace(/\s+/g, '');
  if (AVAILABLE_TIME_WINDOWS.some((w) => w.value === clean)) return clean;
  const nums = clean.match(/\d{1,2}/g);
  const startH = nums && nums.length >= 1 ? Number(nums[0]) : 8;
  const endH = nums && nums.length >= 3 ? Number(nums[2]) : nums && nums.length >= 2 ? Number(nums[1]) : startH + 3;
  if (startH <= 7 && endH >= 20) return '06:00-22:00';
  if (startH < 8) return '06:00-08:00';
  if (startH < 11) return '08:00-11:00';
  if (startH < 14) return '11:00-14:00';
  if (startH < 17) return '14:00-17:00';
  if (startH >= 17) return '18:00-22:00';
  return '06:00-22:00';
}

export function normalizeVacantSlot(raw: Record<string, unknown>, idx = 0): VacantSlotItem {
  const branchId = Number(raw.branch_id ?? raw.branchId ?? 1);
  const branchName = String(raw.branch_name ?? raw.branchName ?? `SPORTY Quận ${branchId}`);
  const targetSlot = String(
    raw.target_slot ??
      raw.targetSlot ??
      raw.applicable_time_window ??
      raw.target_hours ??
      '08:00-11:00'
  );
  const applicableWindow = String(
    raw.applicable_time_window ?? targetSlot.replace(/\s+/g, '')
  );

  const rawOcc = raw.occupancy_pct ?? raw.occupancyPct ?? raw.predicted_occupancy_pct;
  const predFrac = Number(raw.predicted_occupancy ?? raw.predictedOccupancy ?? 0);
  let occPct =
    rawOcc !== undefined && rawOcc !== null
      ? Number(rawOcc)
      : predFrac > 0 && predFrac <= 1
        ? Math.round(predFrac * 100)
        : Math.round(predFrac);
  if (!Number.isFinite(occPct) || occPct <= 0) occPct = 25;
  if (occPct <= 1) occPct = Math.round(occPct * 100);

  const severity = String(
    raw.severity ?? (occPct <= 27 ? 'Ế nặng' : occPct <= 38 ? 'Vắng' : 'Thấp điểm')
  );

  const weatherObj = (raw.weather ?? raw.weather_info ?? {}) as Record<string, unknown>;
  const tempC = Number(
    raw.temperature_c ?? raw.temperatureC ?? weatherObj.temperature_c ?? weatherObj.temperatureC ?? 31.5
  );
  const rainNum = parseRainPercent(
    raw.rain_probability_num ??
      raw.rain_probability ??
      weatherObj.rain_probability_num ??
      weatherObj.rain_probability ??
      10
  );
  const isRaining = Boolean(raw.is_raining ?? weatherObj.is_raining ?? rainNum >= 50);

  const basePrice = Number(raw.base_price ?? raw.basePrice ?? 180000);
  const discountPct = Number(
    raw.recommended_discount_pct ?? raw.recommendedDiscountPct ?? raw.discount_pct ?? (occPct <= 26 ? 25 : 20)
  );
  const discountedPrice = Number(
    raw.discounted_price ?? raw.discountedPrice ?? Math.round((basePrice * (100 - discountPct)) / 100)
  );

  const rawAlerts = Array.isArray(raw.facility_alerts) ? (raw.facility_alerts as FacilityAlertItem[]) : [];
  const safetyStatus = String(
    raw.facility_safety_status ?? (raw.maintenance_alert ? 'CRITICAL_ALERT' : rawAlerts.length > 0 ? 'WARNING' : 'OK')
  ).toUpperCase();

  return {
    slot_id: String(raw.slot_id ?? raw.slotId ?? raw.id ?? `SLOT_${branchId}_${idx}`),
    field_id:
      raw.field_id !== undefined && raw.field_id !== null
        ? Number(raw.field_id)
        : raw.fieldId !== undefined && raw.fieldId !== null
          ? Number(raw.fieldId)
          : null,
    field_name: String(raw.field_name ?? raw.fieldName ?? ''),
    branch_id: branchId,
    branch_name: branchName,
    sport_type: String(raw.sport_type ?? raw.sportType ?? 'Bóng đá'),
    target_slot: targetSlot,
    applicable_time_window: applicableWindow,
    time_period: inferTimePeriod(targetSlot, raw.time_period ?? raw.timePeriod),
    target_date: String(raw.target_date ?? raw.targetDate ?? new Date().toISOString().slice(0, 10)),
    occupancy_pct: Math.round(occPct),
    predicted_occupancy: predFrac > 0 ? predFrac : Number((occPct / 100).toFixed(4)),
    severity,
    recommended_discount_pct: Math.min(40, Math.max(5, Math.round(discountPct))),
    base_price: basePrice,
    discounted_price: discountedPrice,
    weather_label: String(
      raw.weather_label ??
        raw.weatherLabel ??
        `${Number.isFinite(tempC) ? tempC.toFixed(1) : '31.5'}°C • Mưa ${rainNum}%`
    ),
    temperature_c: Number.isFinite(tempC) ? tempC : 31.5,
    rain_probability_num: rainNum,
    is_raining: isRaining,
    facility_safety_status: safetyStatus,
    maintenance_alert: Boolean(raw.maintenance_alert ?? safetyStatus === 'CRITICAL_ALERT'),
    facility_alerts: rawAlerts,
    safety_advisory: String(
      raw.safety_advisory ??
        'Cơ sở vật chất ổn định, đủ điều kiện triển khai chiến dịch khuyến mãi.'
    ),
  };
}

export function normalizeCampaign(
  raw: Record<string, unknown>,
  envelope?: Record<string, unknown>
): MarketingCampaign {
  const env = envelope || {};
  const code = String(
    raw.campaign_code ?? raw.campaignCode ?? env.campaign_code ?? raw.campaign_id ?? 'MKT_DRAFT'
  );
  const sourceModeRaw = String(raw.source_mode ?? raw.sourceMode ?? 'ADMIN_IDEA_COPILOT').toUpperCase();
  const source_mode: CreationMode =
    sourceModeRaw === 'AUTO_DATASET' ? 'AUTO_DATASET' : 'ADMIN_IDEA_COPILOT';

  const campaign_type = normalizeCampaignType(
    raw.campaign_type ?? raw.campaignType ?? env.campaign_type
  );
  const display_mode = normalizeDisplayMode(
    raw.display_mode ?? raw.displayMode ?? env.display_mode
  );
  const teaser_start_at = raw.teaser_start_at
    ? String(raw.teaser_start_at)
    : raw.teaserStartAt
      ? String(raw.teaserStartAt)
      : env.teaser_start_at
        ? String(env.teaser_start_at)
        : null;
  const cta_label =
    raw.cta_label !== undefined && raw.cta_label !== null && String(raw.cta_label).trim()
      ? String(raw.cta_label).trim()
      : raw.ctaLabel !== undefined && raw.ctaLabel !== null && String(raw.ctaLabel).trim()
        ? String(raw.ctaLabel).trim()
        : null;
  const cta_url =
    raw.cta_url !== undefined && raw.cta_url !== null && String(raw.cta_url).trim()
      ? String(raw.cta_url).trim()
      : raw.ctaUrl !== undefined && raw.ctaUrl !== null && String(raw.ctaUrl).trim()
        ? String(raw.ctaUrl).trim()
        : null;
  const priorityVal = Number(raw.priority ?? env.priority ?? 50);
  const priority = Number.isFinite(priorityVal)
    ? Math.min(100, Math.max(0, Math.round(priorityVal)))
    : 50;
  const event_metadata = parseEventMetadata(
    raw.event_metadata ??
      raw.eventMetadata ??
      raw.event_metadata_json ??
      raw.eventMetadataJson ??
      env.event_metadata
  );

  const branchIdVal = raw.branch_id ?? raw.branchId;
  const branch_id =
    branchIdVal !== undefined && branchIdVal !== null && branchIdVal !== ''
      ? Number(branchIdVal)
      : null;
  const branch_name = String(
    raw.branch_name ?? raw.branchName ?? (branch_id ? `SPORTY Quận ${branch_id}` : 'Toàn hệ thống SPORTY')
  );

  const sportList = parseStringArray(raw.sport_types ?? raw.sportTypes ?? raw.sport_type, ['Bóng đá']);
  const sport_types = sportList.join(', ');
  const applicable_time_window = String(
    raw.applicable_time_window ?? raw.applicableTimeWindow ?? raw.target_slot ?? '08:00-11:00'
  );

  const defaultDiscount = campaign_type === 'PROMOTION' ? 25 : 0;
  const rawDiscount = raw.discount_percent ?? raw.discountPercent ?? raw.discount_pct;
  const discountVal =
    rawDiscount !== undefined && rawDiscount !== null && String(rawDiscount).trim() !== ''
      ? Number(rawDiscount)
      : defaultDiscount;
  const start_at = raw.start_at ? String(raw.start_at) : raw.startAt ? String(raw.startAt) : null;
  const end_at = raw.end_at ? String(raw.end_at) : raw.endAt ? String(raw.endAt) : null;

  const status = String(raw.status ?? env.status ?? 'DRAFT').toUpperCase();
  const sync_status = normalizeSyncStatus(
    raw.sync_status ?? raw.syncStatus ?? env.sync_status,
    status
  );
  const lifecycle_status = normalizeLifecycleStatus(
    raw.lifecycle_status ?? raw.lifecycleStatus ?? env.lifecycle_status,
    status,
    sync_status,
    start_at,
    end_at
  );

  const faithNum = Number(
    raw.ragas_faithfulness ?? raw.ragasFaithfulness ?? env.ragas_faithfulness ?? 0.94
  );

  const poster_source = normalizePosterSource(
    raw.poster_source ?? raw.posterSource ?? env.poster_source
  );
  const posterPath = normalizePosterPath(
    raw.poster_image_url ??
      raw.posterImageUrl ??
      raw.poster_image_path ??
      raw.posterImagePath ??
      env.posterImageUrl ??
      env.poster_image_path
  );
  const aiPosterPath = normalizePosterPath(
    raw.ai_poster_image_path ??
      raw.aiPosterImagePath ??
      raw.ai_poster_image_url ??
      raw.aiPosterImageUrl ??
      env.ai_poster_image_path ??
      (poster_source === 'AI_GENERATED' ? posterPath : '')
  );
  const customPosterPath = normalizePosterPath(
    raw.custom_poster_image_path ??
      raw.customPosterImagePath ??
      raw.custom_poster_image_url ??
      raw.customPosterImageUrl ??
      env.custom_poster_image_path ??
      (poster_source === 'CUSTOM_UPLOAD' ? posterPath : '')
  );
  const bannerImagePath = normalizePosterPath(
    raw.banner_image_path ??
      raw.bannerImagePath ??
      raw.banner_image_url ??
      raw.bannerImageUrl ??
      raw.banner_wide_url ??
      raw.bannerWideUrl ??
      env.bannerImageUrl ??
      env.banner_image_path
  );

  const posterMeta = (env.poster_meta ?? {}) as Record<string, unknown>;
  const renderMs =
    posterMeta.render_ms !== undefined ? Number(posterMeta.render_ms) : undefined;

  return {
    id: raw.id !== undefined && raw.id !== null ? Number(raw.id) : null,
    campaign_code: code,
    source_mode,
    campaign_type,
    display_mode,
    teaser_start_at,
    cta_label,
    cta_url,
    priority,
    event_metadata,
    admin_idea_prompt: String(raw.admin_idea_prompt ?? raw.adminIdeaPrompt ?? ''),
    latest_revision_note:
      raw.latest_revision_note !== undefined && raw.latest_revision_note !== null
        ? String(raw.latest_revision_note)
        : null,
    version_no: Number(raw.version_no ?? raw.versionNo ?? env.version_no ?? 1),
    branch_id,
    branch_name,
    sport_types,
    sport_types_list: sportList,
    applicable_time_window,
    start_at,
    end_at,
    voucher_code: String(raw.voucher_code ?? raw.voucherCode ?? '').toUpperCase(),
    discount_percent: Number.isFinite(discountVal) ? discountVal : defaultDiscount,
    bonus_perks: parseStringArray(raw.bonus_perks ?? raw.bonusPerks ?? raw.bonus_perks_json, []),
    price_floor_pct: Number(raw.price_floor_pct ?? raw.priceFloorPct ?? 60),
    allow_floor_override: Boolean(raw.allow_floor_override ?? raw.allowFloorOverride ?? false),
    target_placements: normalizeTargetPlacements(
      raw.target_placements ?? raw.targetPlacements ?? raw.target_placements_json,
      ['HOMEPAGE_HERO', 'COURT_GRID']
    ),
    campaign_title: String(
      raw.campaign_title ?? raw.campaignTitle ?? raw.campaign_name ?? `Chiến dịch ${code}`
    ),
    social_post_content: String(
      raw.social_post_content ?? raw.socialPostContent ?? raw.marketing_copy ?? ''
    ),
    homepage_banner_headline: String(
      raw.homepage_banner_headline ??
        raw.homepageBannerHeadline ??
        raw.banner_headline ??
        raw.campaign_title ??
        ''
    ),
    homepage_banner_subtext: String(
      raw.homepage_banner_subtext ?? raw.homepageBannerSubtext ?? raw.banner_subtext ?? ''
    ),
    hashtags: parseHashtags(raw.hashtags ?? raw.hashtags_json),
    poster_source,
    poster_image_path: posterPath || (poster_source === 'CUSTOM_UPLOAD' ? customPosterPath : aiPosterPath),
    ai_poster_image_path: aiPosterPath,
    custom_poster_image_path: customPosterPath,
    banner_image_path: bannerImagePath,
    poster_theme: normalizePosterTheme(raw.poster_theme ?? raw.posterTheme ?? posterMeta.poster_theme),
    poster_cache_ts: Date.now(),
    poster_render_ms: Number.isFinite(renderMs) ? renderMs : undefined,
    ab_test_enabled: Boolean(
      raw.ab_test_enabled ?? raw.abTestEnabled ?? env.ab_test_enabled ?? false
    ),
    ab_variants: parseAbVariants(
      raw.ab_variants ??
        raw.abVariants ??
        raw.ab_variants_json ??
        raw.abVariantsJson ??
        env.ab_variants ??
        env.ab_variants_json
    ),
    ab_winner_variant: (() => {
      const w = String(
        raw.ab_winner_variant ?? raw.abWinnerVariant ?? env.ab_winner_variant ?? ''
      )
        .trim()
        .toUpperCase();
      return w === 'A' || w === 'B' ? (w as 'A' | 'B') : null;
    })(),
    drip_group_code:
      raw.drip_group_code || raw.dripGroupCode || env.drip_group_code
        ? String(raw.drip_group_code ?? raw.dripGroupCode ?? env.drip_group_code)
        : null,
    drip_stage_no: (() => {
      const s = raw.drip_stage_no ?? raw.dripStageNo ?? env.drip_stage_no;
      return s !== undefined && s !== null && Number.isFinite(Number(s)) ? Number(s) : null;
    })(),
    active_learning_insight: normalizeActiveLearningInsight(
      raw.active_learning_insight ?? env.active_learning_insight
    ),
    rag_sources: parseStringArray(
      raw.rag_sources ?? raw.ragSources ?? raw.rag_sources_json,
      ['facility_reviews_labeled.csv', 'ChromaDB SPORTY KB']
    ),
    ragas_faithfulness: Number.isFinite(faithNum) ? Number(faithNum.toFixed(2)) : 0.94,
    guardrail_status: String(
      raw.guardrail_status ?? raw.guardrailStatus ?? env.guardrail_status ?? 'PASS'
    ).toUpperCase(),
    double_discount_warning: Boolean(
      raw.double_discount_warning ?? env.double_discount_warning ?? false
    ),
    double_discount_detail:
      raw.double_discount_detail || env.double_discount_detail
        ? String(raw.double_discount_detail ?? env.double_discount_detail)
        : null,
    facility_safety_status: String(
      raw.facility_safety_status ?? env.facility_safety_status ?? 'OK'
    ).toUpperCase(),
    facility_alerts: Array.isArray(raw.facility_alerts ?? env.facility_alerts)
      ? ((raw.facility_alerts ?? env.facility_alerts) as FacilityAlertItem[])
      : [],
    key_selling_points: parseStringArray(
      raw.key_selling_points ?? env.key_selling_points,
      []
    ),
    qr_payload:
      raw.qr_payload || env.qr_payload ? String(raw.qr_payload ?? env.qr_payload) : null,
    trace_id:
      raw.trace_id || env.trace_id ? String(raw.trace_id ?? env.trace_id) : null,
    cache_status: String(raw.cache_status ?? env.cache_status ?? 'BYPASS').toUpperCase(),
    status,
    sync_status,
    lifecycle_status,
    used_count: Number(raw.used_count ?? raw.usedCount ?? 0),
    revenue_generated: Number(raw.revenue_generated ?? raw.revenueGenerated ?? 0),
    usage_limit:
      raw.usage_limit !== undefined && raw.usage_limit !== null
        ? Number(raw.usage_limit)
        : raw.usageLimit !== undefined && raw.usageLimit !== null
          ? Number(raw.usageLimit)
          : null,
    created_by: String(raw.created_by ?? raw.createdBy ?? 'Admin'),
    created_at: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? raw.updatedAt ?? raw.created_at ?? new Date().toISOString()),
  };
}

export function createInitialMcpSteps(): McpPipelineStep[] {
  return CANONICAL_MCP_STAGES.map((stage) => ({
    step_index: stage.step_index,
    tool_name: stage.tool_name,
    label: stage.label,
    subtitle: stage.subtitle,
    status: 'PENDING',
    latency_ms: 0,
    source_service: stage.source_service,
    rbac_check: 'ALLOW (Admin JWT • Role 1)',
    output_summary: stage.step_index === 5 ? 'Chờ Admin duyệt & phát hành' : 'Sẵn sàng thực thi',
    jsonrpc_request: {
      jsonrpc: '2.0',
      id: `mcp-${stage.step_index}`,
      method: 'tools/call',
      params: { name: stage.tool_name, arguments: {} },
    },
    jsonrpc_response: {},
    raw_output: {},
  }));
}

export function normalizeMcpStagesTrace(
  mcpStagesTrace: Record<string, unknown> | null | undefined,
  prevSteps?: McpPipelineStep[],
  mergeWithPrev = false
): McpPipelineStep[] {
  const baseSteps =
    mergeWithPrev && prevSteps && prevSteps.length === 5
      ? prevSteps.map((s) => ({ ...s }))
      : createInitialMcpSteps();

  if (!mcpStagesTrace || typeof mcpStagesTrace !== 'object') {
    return baseSteps;
  }

  const rawStagesArr = Array.isArray(mcpStagesTrace.stages)
    ? (mcpStagesTrace.stages as Array<Record<string, unknown>>)
    : [];

  const stageByIndex = new Map<number, Record<string, unknown>>();
  for (const item of rawStagesArr) {
    if (!item || typeof item !== 'object') continue;
    const stNum = Number(item.stage ?? item.step_index ?? 0);
    if (stNum >= 1 && stNum <= 5) {
      stageByIndex.set(stNum, item);
    } else if (item.tool) {
      const found = CANONICAL_MCP_STAGES.find((c) => c.tool_name === String(item.tool));
      if (found) stageByIndex.set(found.step_index, item);
    }
  }

  return baseSteps.map((step) => {
    const idx = step.step_index;
    const msKey = `stage${idx}_ms`;
    const explicitMs = Number(mcpStagesTrace[msKey] ?? 0);
    const traceObj = stageByIndex.get(idx);

    if (!traceObj && (!Number.isFinite(explicitMs) || explicitMs <= 0)) {
      return step;
    }

    const rawSt = String(traceObj?.status || (explicitMs > 0 ? 'completed' : 'pending'))
      .toUpperCase()
      .trim();
    let status: McpStepStatus = step.status;
    if (rawSt === 'COMPLETED' || rawSt === 'SUCCESS' || rawSt === 'OK') {
      status = 'COMPLETED';
    } else if (rawSt === 'ERROR' || rawSt === 'FAILED') {
      status = 'ERROR';
    } else if (rawSt === 'RUNNING') {
      status = 'RUNNING';
    }

    const lat = Number(traceObj?.latency_ms ?? explicitMs ?? step.latency_ms);
    const cleanLat = Number.isFinite(lat) ? Math.round(lat * 10) / 10 : 0;

    return {
      ...step,
      status,
      latency_ms: cleanLat,
      output_summary:
        status === 'ERROR'
          ? `Lỗi thực thi ${step.tool_name} (${cleanLat}ms)`
          : `Hoàn tất ${step.tool_name} trong ${cleanLat} ms (Cache: BYPASS)`,
      jsonrpc_request: {
        jsonrpc: String(traceObj?.jsonrpc || '2.0'),
        id: `mcp-stage-${idx}`,
        method: String(traceObj?.method || 'tools/call'),
        params: {
          name: String(traceObj?.tool || step.tool_name),
          rbac: 'admin (Role 1)',
        },
      },
      jsonrpc_response: traceObj ? { ...traceObj } : { stage: idx, latency_ms: cleanLat, status },
      raw_output: traceObj ? { ...traceObj } : { stage: idx, latency_ms: cleanLat, status },
    };
  });
}

export function toDatetimeLocalValue(dateOrIso?: Date | string | null): string {
  return vietnamDateTimeInput(dateOrIso ?? new Date()) || vietnamDateTimeInput(new Date());
}

export function normalizeIsoForApi(datetimeLocalVal: string): string {
  if (!datetimeLocalVal) return '';
  return datetimeLocalVal.length === 16 ? `${datetimeLocalVal}:00` : datetimeLocalVal;
}

export function formatVnd(amount: number | null | undefined): string {
  const n = Number(amount || 0);
  if (!Number.isFinite(n)) return '0đ';
  return `${Math.round(n).toLocaleString('vi-VN')}đ`;
}

export { formatDateTime as formatTimestampVN };

export function formatShortRangeVN(startAt?: string | null, endAt?: string | null): string {
  return `${formatDateTime(startAt)} → ${formatDateTime(endAt)}`;
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}
