import type {
  CatalogBranchLite,
  CatalogFieldLite,
  PosterThemeId,
  VacantSlotItem,
} from '../../pages/admin/auto-marketing/types';
import {
  AVAILABLE_BRANCHES,
  AVAILABLE_SPORTS,
  AVAILABLE_TIME_WINDOWS,
  normalizePosterTheme,
  normalizeTimeWindowValue,
} from '../../pages/admin/auto-marketing/types';

export type QuickSuggestionFilterTag =
  | 'AI_SUGGESTED'
  | 'DEMAND_BOOST'
  | 'CUSTOMER'
  | 'EVENT'
  | 'TOURNAMENT';

export type QuickSuggestionFilterTab = 'ALL' | QuickSuggestionFilterTag;

export type QuickSuggestionSource = 'DATA_DRIVEN' | 'STATIC_TEMPLATE';

export interface SupportedBranchOption {
  id: number | null;
  name: string;
  short?: string;
}

export interface QuickSuggestionItem {
  id: string;
  icon: string;
  label: string;
  full_label: string;
  category: string;
  filter_tags: QuickSuggestionFilterTag[];
  is_ai_suggested: boolean;
  source: QuickSuggestionSource;
  badge_text?: string;
  metric_pill?: string;
  data_evidence?: string | null;
  priority_score?: number;
  prompt: string;
  branch_id: number | null;
  branch_name: string;
  sport_types: string[];
  required_sport?: string | null;
  applicable_time_window: string;
  discount_percent: number;
  bonus_perks: string[];
  poster_theme: PosterThemeId;
  duration_days?: number;
  objective_hint?: string;
  audience_hint?: string;
}

export interface QuickSuggestionsApiResponse {
  success: boolean;
  generated_at?: string;
  data_connected: boolean;
  supported_sports: string[];
  supported_branches: Array<{ id: number; name: string }>;
  business_signals_summary?: Record<string, unknown>;
  default_visible_count: number;
  suggestions: QuickSuggestionItem[];
}

export const DEFAULT_VISIBLE_SUGGESTIONS = 6;

export const QUICK_SUGGESTION_FILTER_TABS: Array<{
  id: QuickSuggestionFilterTab;
  label: string;
}> = [
  { id: 'ALL', label: 'Tất cả' },
  { id: 'AI_SUGGESTED', label: 'AI đề xuất' },
  { id: 'DEMAND_BOOST', label: 'Kích cầu' },
  { id: 'CUSTOMER', label: 'Khách hàng' },
  { id: 'EVENT', label: 'Sự kiện' },
  { id: 'TOURNAMENT', label: 'Giải đấu' },
];

const VALID_FILTER_TAGS = new Set<QuickSuggestionFilterTag>([
  'AI_SUGGESTED',
  'DEMAND_BOOST',
  'CUSTOMER',
  'EVENT',
  'TOURNAMENT',
]);

function stripVietnameseAccents(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export function normalizeSportName(raw?: unknown): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const plain = stripVietnameseAccents(s);

  if (plain.includes('pickleball') || plain.includes('pickle')) return 'Pickleball';
  if (
    plain.includes('bong da') ||
    plain.includes('football') ||
    plain.includes('soccer') ||
    plain.includes('futsal') ||
    plain.includes('san 5') ||
    plain.includes('san 7') ||
    plain.includes('san 11')
  ) {
    return 'Bóng đá';
  }
  if (plain.includes('cau long') || plain.includes('badminton')) return 'Cầu lông';
  if (plain.includes('tennis') || plain.includes('quan vot')) return 'Tennis';
  if (plain.includes('bong ro') || plain.includes('basketball') || plain.includes('3x3')) {
    return 'Bóng rổ';
  }
  if (plain.includes('bong chuyen') || plain.includes('volleyball')) return 'Bóng chuyền';
  return null;
}

export function resolveSupportedSports(params: {
  apiSports?: string[] | null;
  fields?: CatalogFieldLite[];
  vacantSlots?: VacantSlotItem[];
}): string[] {
  const { apiSports, fields, vacantSlots } = params;

  if (Array.isArray(apiSports) && apiSports.length > 0) {
    const normalizedApi = Array.from(
      new Set(
        apiSports
          .map((item) => normalizeSportName(item) || String(item || '').trim())
          .filter(Boolean)
      )
    );
    if (normalizedApi.length > 0) return normalizedApi;
  }

  const derived = new Set<string>();
  if (Array.isArray(fields) && fields.length > 0) {
    for (const f of fields) {
      if (!f || typeof f !== 'object') continue;
      const st = String(f.status || '').toUpperCase().trim();
      if (f.is_active === false || st === 'INACTIVE' || st === 'DELETED' || st === 'DISABLED') {
        continue;
      }
      const candidates = [f.sport_type, f.sportType, f.type, f.category_name, f.category, f.name];
      for (const candidate of candidates) {
        const norm = normalizeSportName(candidate);
        if (norm) {
          derived.add(norm);
          break;
        }
      }
    }
  }

  if (derived.size === 0 && Array.isArray(vacantSlots) && vacantSlots.length > 0) {
    for (const slot of vacantSlots) {
      const norm = normalizeSportName(slot?.sport_type);
      if (norm) derived.add(norm);
    }
  }

  if (derived.size > 0) {
    return Array.from(derived);
  }

  return [...AVAILABLE_SPORTS];
}

export function resolveSupportedBranches(params: {
  apiBranches?: Array<{ id: number; name: string }> | null;
  branches?: CatalogBranchLite[];
  vacantSlots?: VacantSlotItem[];
}): SupportedBranchOption[] {
  const { apiBranches, branches, vacantSlots } = params;
  const byId = new Map<number, SupportedBranchOption>();

  if (Array.isArray(apiBranches) && apiBranches.length > 0) {
    for (const b of apiBranches) {
      const id = Number(b?.id);
      const name = String(b?.name || '').trim();
      if (Number.isFinite(id) && id > 0 && name) {
        byId.set(id, { id, name, short: name.replace(/^SPORTY\s+/i, '').trim() || name });
      }
    }
  }

  if (byId.size === 0 && Array.isArray(branches) && branches.length > 0) {
    for (const b of branches) {
      if (!b || typeof b !== 'object') continue;
      const st = String(b.status || '').toUpperCase().trim();
      if (b.is_active === false || st === 'INACTIVE' || st === 'DELETED') continue;
      const id = Number(b.id);
      const rawName = String(b.name || '').trim();
      if (Number.isFinite(id) && id > 0 && rawName) {
        const displayName = rawName.toUpperCase().includes('SPORTY')
          ? rawName
          : `SPORTY ${rawName}`;
        byId.set(id, {
          id,
          name: displayName,
          short: rawName.replace(/^SPORTY\s+/i, '').trim() || rawName,
        });
      }
    }
  }

  if (byId.size === 0 && Array.isArray(vacantSlots) && vacantSlots.length > 0) {
    for (const s of vacantSlots) {
      const id = Number(s?.branch_id);
      const name = String(s?.branch_name || '').trim();
      if (Number.isFinite(id) && id > 0 && name && !byId.has(id)) {
        byId.set(id, { id, name, short: name.replace(/^SPORTY\s+/i, '').trim() || name });
      }
    }
  }

  if (byId.size === 0) {
    return AVAILABLE_BRANCHES.map((b) => ({ ...b }));
  }

  return [
    { id: null, name: 'Toàn hệ thống SPORTY', short: 'Tất cả' },
    ...Array.from(byId.values()).sort((a, b) => Number(a.id) - Number(b.id)),
  ];
}

// =============================================================================
// COMPLETE 23 CURATED STATIC TEMPLATES (4 GROUPS — ZERO FABRICATED METRICS)
// =============================================================================

export const STATIC_QUICK_SUGGESTION_TEMPLATES: QuickSuggestionItem[] = [
  // 1. NHÓM KÍCH CẦU (DEMAND_BOOST — 5 MẪU)
  {
    id: 'tpl_golden_hour_30',
    icon: '⚡',
    label: 'Giờ vàng giảm 30%',
    full_label: '⚡ Giờ vàng giảm 30%',
    category: 'DEMAND_BOOST',
    filter_tags: ['DEMAND_BOOST'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 78,
    objective_hint: 'Kích cầu lấp đầy nhanh các khung giờ chiều sớm trong tuần bằng ưu đãi Giờ Vàng hấp dẫn',
    audience_hint: 'Người chơi tự do, nhóm bạn trẻ và câu lạc bộ phong trào linh hoạt thời gian',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông'],
    applicable_time_window: '14:00-17:00',
    discount_percent: 30,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'amber_night',
    duration_days: 3,
  },
  {
    id: 'tpl_low_booking_boost',
    icon: '📉',
    label: 'Kích cầu sân ít người đặt',
    full_label: '📉 Kích cầu sân ít người đặt',
    category: 'DEMAND_BOOST',
    filter_tags: ['DEMAND_BOOST'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 76,
    objective_hint: 'Tăng công suất khai thác cho các sân và khung giờ thấp điểm ít lượt đặt trong ngày thường',
    audience_hint: 'Khách hàng đặt sân lẻ, nhân viên văn phòng nghỉ trưa và sinh viên khu vực lân cận',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông'],
    applicable_time_window: '11:00-14:00',
    discount_percent: 25,
    bonus_perks: ['Tặng trà đá ca sân'],
    poster_theme: 'emerald_stadium',
    duration_days: 5,
  },
  {
    id: 'tpl_evening_court_deal',
    icon: '🌙',
    label: 'Ưu đãi sân buổi tối',
    full_label: '🌙 Ưu đãi sân buổi tối',
    category: 'DEMAND_BOOST',
    filter_tags: ['DEMAND_BOOST'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 73,
    objective_hint: 'Thúc đẩy đặt lịch sớm và giữ nhịp sôi động cho ca sân buổi tối sau giờ làm việc',
    audience_hint: 'Dân văn phòng, đội thể thao phong trào và nhóm bạn rèn luyện thể lực buổi tối',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông'],
    applicable_time_window: '18:00-22:00',
    discount_percent: 15,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'midnight_glass',
    duration_days: 4,
  },
  {
    id: 'tpl_early_morning_sport',
    icon: '🌅',
    label: 'Thể thao sáng sớm',
    full_label: '🌅 Thể thao sáng sớm',
    category: 'DEMAND_BOOST',
    filter_tags: ['DEMAND_BOOST'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 74,
    objective_hint: 'Khai thác hiệu quả khung giờ sáng sớm và xây dựng thói quen tập luyện khởi đầu ngày mới',
    audience_hint: 'Người yêu thể thao buổi sáng, cư dân quanh sân và câu lạc bộ rèn luyện sức khỏe sớm',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Cầu lông', 'Tennis'],
    applicable_time_window: '06:00-08:00',
    discount_percent: 25,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'cyan_neon',
    duration_days: 7,
  },
  {
    id: 'tpl_flash_sale_vacant',
    icon: '🔥',
    label: 'Flash Sale khung giờ trống',
    full_label: '🔥 Flash Sale khung giờ trống',
    category: 'DEMAND_BOOST',
    filter_tags: ['DEMAND_BOOST'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 79,
    objective_hint: 'Chốt nhanh các ca sân còn trống trong ngắn hạn bằng chương trình Flash Sale giới hạn lượt',
    audience_hint: 'Khách đặt sân nhanh trên website SPORTY và các đội tìm sân giao lưu gấp trong ngày',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông'],
    applicable_time_window: '08:00-11:00',
    discount_percent: 30,
    bonus_perks: ['Miễn phí thuê bóng/cầu'],
    poster_theme: 'festival_gold',
    duration_days: 2,
  },

  // 2. NHÓM KHÁCH HÀNG (CUSTOMER — 6 MẪU)
  {
    id: 'tpl_student_promo',
    icon: '🎓',
    label: 'Ưu đãi học sinh, sinh viên',
    full_label: '🎓 Ưu đãi học sinh, sinh viên',
    category: 'CUSTOMER',
    filter_tags: ['CUSTOMER', 'DEMAND_BOOST'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 77,
    objective_hint: 'Thu hút cộng đồng học sinh, sinh viên đặt sân rèn luyện thể thao đều đặn các buổi chiều',
    audience_hint: 'Học sinh, sinh viên và các câu lạc bộ thể thao trường học trên địa bàn',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Bóng rổ'],
    applicable_time_window: '14:00-17:00',
    discount_percent: 30,
    bonus_perks: ['Miễn phí thuê bóng/cầu'],
    poster_theme: 'cyan_neon',
    duration_days: 7,
  },
  {
    id: 'tpl_group_booking',
    icon: '👥',
    label: 'Đặt sân theo nhóm',
    full_label: '👥 Đặt sân theo nhóm',
    category: 'CUSTOMER',
    filter_tags: ['CUSTOMER'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 72,
    objective_hint: 'Khuyến khích khách hàng đặt sân theo nhóm hoặc đặt liền nhiều giờ để tăng giá trị mỗi đơn',
    audience_hint: 'Nhóm bạn từ 4 người trở lên, đội thể thao phong trào và câu lạc bộ sinh hoạt định kỳ',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông'],
    applicable_time_window: '18:00-22:00',
    discount_percent: 20,
    bonus_perks: ['Tặng trà đá ca sân', 'Miễn phí thuê bóng/cầu'],
    poster_theme: 'emerald_stadium',
    duration_days: 7,
  },
  {
    id: 'tpl_welcome_new_customer',
    icon: '🆕',
    label: 'Chào mừng khách hàng mới',
    full_label: '🆕 Chào mừng khách hàng mới',
    category: 'CUSTOMER',
    filter_tags: ['CUSTOMER'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 75,
    objective_hint: 'Gia tăng tỷ lệ chuyển đổi lượt đặt sân đầu tiên cho thành viên mới đăng ký tài khoản SPORTY',
    audience_hint: 'Khách hàng mới tạo tài khoản hoặc lần đầu trải nghiệm đặt sân trực tuyến tại SPORTY',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Tennis'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 25,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'emerald_stadium',
    duration_days: 7,
  },
  {
    id: 'tpl_loyal_customer_vip',
    icon: '💎',
    label: 'Tri ân khách hàng thân thiết',
    full_label: '💎 Tri ân khách hàng thân thiết',
    category: 'CUSTOMER',
    filter_tags: ['CUSTOMER'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 71,
    objective_hint: 'Gắn kết và giữ chân nhóm khách hàng thân thiết có lịch sử đặt sân thường xuyên tại hệ thống',
    audience_hint: 'Hội viên thân thiết, đội trưởng các đội đặt lịch cố định hàng tuần tại SPORTY',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Tennis', 'Bóng rổ'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 20,
    bonus_perks: ['Miễn phí nước uống', 'Miễn phí thuê bóng/cầu'],
    poster_theme: 'midnight_glass',
    duration_days: 7,
  },
  {
    id: 'tpl_winback_dormant',
    icon: '🔄',
    label: 'Thu hút khách hàng lâu ngày chưa quay lại',
    full_label: '🔄 Thu hút khách hàng lâu ngày chưa quay lại',
    category: 'CUSTOMER',
    filter_tags: ['CUSTOMER', 'DEMAND_BOOST'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 74,
    objective_hint: 'Kích hoạt lại nhóm khách hàng cũ đã tạm ngưng đặt sân quay trở lại tập luyện cùng đồng đội',
    audience_hint: 'Khách hàng từng đặt sân tại SPORTY nhưng chưa phát sinh lịch đặt mới trong thời gian gần đây',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 25,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'amber_night',
    duration_days: 5,
  },
  {
    id: 'tpl_corporate_tournament',
    icon: '🏢',
    label: 'Giải thể thao doanh nghiệp',
    full_label: '🏢 Giải thể thao doanh nghiệp',
    category: 'CUSTOMER',
    filter_tags: ['CUSTOMER', 'TOURNAMENT', 'EVENT'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 70,
    objective_hint: 'Thu hút các công ty, đoàn thể thuê cụm sân tổ chức giải giao hữu nội bộ và gắn kết nhân sự',
    audience_hint: 'Doanh nghiệp, công đoàn công ty và câu lạc bộ thể thao khối văn phòng',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Tennis'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 20,
    bonus_perks: ['Miễn phí nước uống', 'Tặng trà đá ca sân'],
    poster_theme: 'midnight_glass',
    duration_days: 7,
  },

  // 3. NHÓM SỰ KIỆN & GIẢI ĐẤU (EVENT / TOURNAMENT — 7 MẪU)
  {
    id: 'tpl_christmas_active',
    icon: '🎄',
    label: 'Giáng sinh năng động',
    full_label: '🎄 Giáng sinh năng động',
    category: 'EVENT',
    filter_tags: ['EVENT'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 68,
    objective_hint: 'Tạo không khí thể thao sôi nổi mùa Giáng sinh và thúc đẩy đặt sân giao lưu cuối năm',
    audience_hint: 'Cộng đồng người chơi thể thao, nhóm bạn và gia đình năng động dịp Giáng sinh',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Bóng rổ'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 25,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'festival_gold',
    duration_days: 5,
  },
  {
    id: 'tpl_new_year_kickoff',
    icon: '🎆',
    label: 'Chào năm mới',
    full_label: '🎆 Chào năm mới',
    category: 'EVENT',
    filter_tags: ['EVENT'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 69,
    objective_hint: 'Khởi động năm mới tràn đầy năng lượng với chuỗi ưu đãi khai sân đầu năm tại SPORTY',
    audience_hint: 'Toàn bộ hội viên và các đội thể thao mở màn lịch tập luyện đầu năm mới',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Tennis'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 25,
    bonus_perks: ['Miễn phí nước uống', 'Tặng trà đá ca sân'],
    poster_theme: 'festival_gold',
    duration_days: 5,
  },
  {
    id: 'tpl_tet_sports',
    icon: '🧧',
    label: 'Tết thể thao',
    full_label: '🧧 Tết thể thao',
    category: 'EVENT',
    filter_tags: ['EVENT'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 67,
    objective_hint: 'Khuyến khích rèn luyện sức khỏe và giao hữu khai xuân rộn ràng dịp Tết cổ truyền',
    audience_hint: 'Các đội bóng, nhóm bạn họp mặt đầu xuân và người chơi duy trì thể lực dịp Tết',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Tennis'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 30,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'festival_gold',
    duration_days: 7,
  },
  {
    id: 'tpl_national_holiday',
    icon: '🇻🇳',
    label: 'Chào mừng ngày lễ',
    full_label: '🇻🇳 Chào mừng ngày lễ',
    category: 'EVENT',
    filter_tags: ['EVENT'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 72,
    objective_hint: 'Tăng lượng đặt sân trong kỳ nghỉ lễ lớn bằng gói ưu đãi thể thao gắn kết cộng đồng',
    audience_hint: 'Người chơi thể thao, gia đình và các nhóm bạn nghỉ lễ tại thành phố',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Tennis', 'Bóng rổ'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 25,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'festival_gold',
    duration_days: 4,
  },
  {
    id: 'tpl_sporty_birthday',
    icon: '🎂',
    label: 'Sinh nhật SPORTY',
    full_label: '🎂 Sinh nhật SPORTY',
    category: 'EVENT',
    filter_tags: ['EVENT'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 71,
    objective_hint: 'Lan tỏa thương hiệu và tri ân toàn thể khách hàng nhân dịp tuần lễ kỷ niệm Sinh nhật SPORTY',
    audience_hint: 'Toàn bộ khách hàng mới và hội viên thân thiết trên toàn hệ thống sân SPORTY',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Tennis', 'Bóng rổ'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 30,
    bonus_perks: ['Miễn phí nước uống', 'Miễn phí thuê bóng/cầu'],
    poster_theme: 'festival_gold',
    duration_days: 5,
  },
  {
    id: 'tpl_community_tournament',
    icon: '🏆',
    label: 'Giải đấu thể thao phong trào',
    full_label: '🏆 Giải đấu thể thao phong trào',
    category: 'TOURNAMENT',
    filter_tags: ['EVENT', 'TOURNAMENT'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 75,
    objective_hint: 'Tổ chức sân chơi thi đấu phong trào sôi nổi giúp kết nối cộng đồng và lấp đầy cụm sân cuối tuần',
    audience_hint: 'Các đội thể thao bán chuyên, câu lạc bộ phong trào và vận động viên tự do đăng ký thi đấu',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 20,
    bonus_perks: ['Miễn phí nước uống', 'Tặng trà đá ca sân'],
    poster_theme: 'emerald_stadium',
    duration_days: 7,
  },
  {
    id: 'tpl_weekend_combo',
    icon: '🎉',
    label: 'Combo cuối tuần',
    full_label: '🎉 Combo cuối tuần',
    category: 'EVENT',
    filter_tags: ['EVENT', 'DEMAND_BOOST'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 76,
    objective_hint: 'Thúc đẩy khách đặt trọn gói ca sân Thứ Bảy - Chủ Nhật kèm quà tặng giải nhiệt tại sân',
    audience_hint: 'Nhóm bạn, gia đình và các câu lạc bộ thể thao sinh hoạt dịp cuối tuần',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá', 'Cầu lông', 'Tennis'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 20,
    bonus_perks: ['Tặng trà đá ca sân'],
    poster_theme: 'emerald_stadium',
    duration_days: 3,
  },

  // 4. NHÓM MÔN THỂ THAO (SPORT-SPECIFIC — 5 MẪU, LỌC THEO SUPPORTED_SPORTS)
  {
    id: 'tpl_football_fest',
    icon: '⚽',
    label: 'Ngày hội bóng đá',
    full_label: '⚽ Ngày hội bóng đá',
    category: 'SPORT',
    filter_tags: ['EVENT', 'TOURNAMENT'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 74,
    required_sport: 'Bóng đá',
    objective_hint: 'Khuấy động phong trào sân cỏ và tăng tỷ lệ đặt lịch cho hệ thống sân Bóng đá',
    audience_hint: 'Các đội phủi, câu lạc bộ bóng đá phong trào và nhóm cầu thủ giao hữu hàng tuần',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng đá'],
    applicable_time_window: '06:00-22:00',
    discount_percent: 25,
    bonus_perks: ['Tặng trà đá ca sân', 'Miễn phí thuê bóng/cầu'],
    poster_theme: 'emerald_stadium',
    duration_days: 3,
  },
  {
    id: 'tpl_badminton_challenge',
    icon: '🏸',
    label: 'Thử thách cầu lông',
    full_label: '🏸 Thử thách cầu lông',
    category: 'SPORT',
    filter_tags: ['EVENT', 'DEMAND_BOOST'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 73,
    required_sport: 'Cầu lông',
    objective_hint: 'Tăng công suất đặt thảm sân Cầu lông và kết nối người chơi giao lưu đôi nam/nữ',
    audience_hint: 'Vợt thủ phong trào, nhân viên văn phòng và học sinh sinh viên yêu thích Cầu lông',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Cầu lông'],
    applicable_time_window: '14:00-17:00',
    discount_percent: 20,
    bonus_perks: ['Miễn phí thuê bóng/cầu'],
    poster_theme: 'cyan_neon',
    duration_days: 5,
  },
  {
    id: 'tpl_basketball_3x3',
    icon: '🏀',
    label: 'Giải bóng rổ 3x3',
    full_label: '🏀 Giải bóng rổ 3x3',
    category: 'SPORT',
    filter_tags: ['EVENT', 'TOURNAMENT'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 72,
    required_sport: 'Bóng rổ',
    objective_hint: 'Thu hút các đội bóng trẻ tham gia tranh tài 3x3 và đặt lịch tập luyện sân Bóng rổ',
    audience_hint: 'Các đội bóng rổ học đường, sinh viên và cộng đồng Streetball 3x3 năng động',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Bóng rổ'],
    applicable_time_window: '14:00-17:00',
    discount_percent: 25,
    bonus_perks: ['Miễn phí nước uống', 'Miễn phí thuê bóng/cầu'],
    poster_theme: 'amber_night',
    duration_days: 4,
  },
  {
    id: 'tpl_tennis_meetup',
    icon: '🎾',
    label: 'Giao lưu tennis',
    full_label: '🎾 Giao lưu tennis',
    category: 'SPORT',
    filter_tags: ['EVENT', 'CUSTOMER'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 71,
    required_sport: 'Tennis',
    objective_hint: 'Nâng cao tỷ lệ lấp đầy cụm sân Tennis ca sáng và kết nối hội viên giao lưu cọ xát',
    audience_hint: 'Hội viên câu lạc bộ Tennis, doanh nhân và người chơi bán chuyên khu vực thành phố',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Tennis'],
    applicable_time_window: '08:00-11:00',
    discount_percent: 20,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'emerald_stadium',
    duration_days: 5,
  },
  {
    id: 'tpl_pickleball_fest',
    icon: '🏓',
    label: 'Ngày hội Pickleball',
    full_label: '🏓 Ngày hội Pickleball',
    category: 'SPORT',
    filter_tags: ['EVENT', 'CUSTOMER'],
    is_ai_suggested: false,
    source: 'STATIC_TEMPLATE',
    priority_score: 72,
    required_sport: 'Pickleball',
    objective_hint: 'Lan tỏa bộ môn Pickleball hiện đại và thu hút người chơi mới trải nghiệm đặt sân',
    audience_hint: 'Người chơi mới làm quen Pickleball, gia đình trẻ và cộng đồng thể thao hiện đại',
    prompt: '',
    branch_id: null,
    branch_name: 'Toàn hệ thống SPORTY',
    sport_types: ['Pickleball'],
    applicable_time_window: '08:00-11:00',
    discount_percent: 25,
    bonus_perks: ['Miễn phí nước uống'],
    poster_theme: 'cyan_neon',
    duration_days: 4,
  },
];

// =============================================================================
// SPORT FILTERING, PROMPT FORMATTING, API NORMALIZATION & SMART ROTATION
// =============================================================================

export function inferRequiredSport(item: Partial<QuickSuggestionItem>): string | null {
  if (item.required_sport) {
    return normalizeSportName(item.required_sport) || String(item.required_sport).trim();
  }
  const combined = `${item.id || ''} ${item.label || ''} ${item.full_label || ''}`;
  const plain = stripVietnameseAccents(combined);
  if (plain.includes('pickleball') || plain.includes('pickle')) return 'Pickleball';
  if (plain.includes('tennis') || plain.includes('quan vot')) return 'Tennis';
  if (plain.includes('bong ro') || plain.includes('basketball') || plain.includes('3x3')) {
    return 'Bóng rổ';
  }
  if (plain.includes('cau long') || plain.includes('badminton')) return 'Cầu lông';
  if (plain.includes('bong da') || plain.includes('football') || plain.includes('futsal')) {
    return 'Bóng đá';
  }
  return null;
}

export function sanitizeSportsForSupported(
  rawSports: string[] | undefined,
  supportedSports: string[]
): string[] {
  const safeSupported = supportedSports.length > 0 ? supportedSports : [...AVAILABLE_SPORTS];
  const supportedSet = new Set(safeSupported.map((s) => stripVietnameseAccents(s)));

  const matched: string[] = [];
  for (const s of rawSports || []) {
    const canonical = normalizeSportName(s) || String(s || '').trim();
    if (!canonical) continue;
    const key = stripVietnameseAccents(canonical);
    const exactSupported = safeSupported.find((sup) => stripVietnameseAccents(sup) === key);
    if (exactSupported && supportedSet.has(key) && !matched.includes(exactSupported)) {
      matched.push(exactSupported);
    }
  }

  if (matched.length > 0) return matched;
  return safeSupported.slice(0, Math.min(2, safeSupported.length));
}

function getTimeWindowFriendlyLabel(timeWindow: string): string {
  const norm = normalizeTimeWindowValue(timeWindow);
  const found = AVAILABLE_TIME_WINDOWS.find((w) => w.value === norm);
  return found ? found.label : norm;
}

export function formatSuggestionCampaignPrompt(
  item: QuickSuggestionItem,
  options?: {
    fallbackBranchId?: number | null;
    fallbackBranchName?: string;
    supportedSports?: string[];
  }
): string {
  const supported =
    options?.supportedSports && options.supportedSports.length > 0
      ? options.supportedSports
      : [...AVAILABLE_SPORTS];
  const validSports = sanitizeSportsForSupported(item.sport_types, supported);
  const sportsText = validSports.join(', ');

  const effectiveBranchName =
    item.branch_name && item.branch_name.trim()
      ? item.branch_name.trim()
      : options?.fallbackBranchName?.trim() || 'Toàn hệ thống SPORTY';

  const normWindow = normalizeTimeWindowValue(item.applicable_time_window);
  const windowLabel = getTimeWindowFriendlyLabel(normWindow);
  const durationText =
    item.duration_days && item.duration_days > 0 ? ` (triển khai ${item.duration_days} ngày)` : '';

  const safeDiscount = Math.min(40, Math.max(5, Math.round(Number(item.discount_percent) || 20)));
  const perksText =
    Array.isArray(item.bonus_perks) && item.bonus_perks.length > 0
      ? `, tặng kèm ${item.bonus_perks.join(' + ')}`
      : '';

  const rawPrompt = String(item.prompt || '').trim();
  const hasFullStructure =
    rawPrompt.length >= 80 &&
    rawPrompt.includes('Mục tiêu') &&
    rawPrompt.includes('Đối tượng') &&
    (rawPrompt.includes('Hình thức ưu đãi') || rawPrompt.includes('Ưu đãi'));

  if (hasFullStructure) {
    return rawPrompt;
  }

  const realEvidenceSuffix =
    item.is_ai_suggested && item.data_evidence && String(item.data_evidence).trim()
      ? ` (${String(item.data_evidence).trim()})`
      : '';

  const objectiveLine =
    rawPrompt.length > 12
      ? `${rawPrompt}${realEvidenceSuffix && !rawPrompt.includes(String(item.data_evidence)) ? realEvidenceSuffix : ''}`
      : `${
          item.objective_hint ||
          `Triển khai chiến dịch "${item.label}" nhằm gia tăng lượt đặt sân trực tuyến`
        }${realEvidenceSuffix}`;

  const audienceLine =
    item.audience_hint ||
    (item.filter_tags.includes('TOURNAMENT')
      ? 'Các đội thể thao phong trào, câu lạc bộ và nhóm người chơi đăng ký thi đấu giao hữu'
      : item.filter_tags.includes('CUSTOMER')
        ? 'Hội viên SPORTY, khách hàng đặt sân trực tuyến và các nhóm bạn tập luyện định kỳ'
        : 'Người chơi thể thao tự do, đội nhóm phong trào và hội viên đặt sân trên hệ thống SPORTY');

  return [
    `Chiến dịch: ${item.full_label || `${item.icon} ${item.label}`.trim()}`,
    `- Mục tiêu: ${objectiveLine}.`,
    `- Đối tượng khách hàng: ${audienceLine}.`,
    `- Môn thể thao: ${sportsText}.`,
    `- Chi nhánh áp dụng: ${effectiveBranchName}.`,
    `- Thời gian áp dụng: Khung giờ ${windowLabel}${durationText}.`,
    `- Hình thức ưu đãi: Giảm ${safeDiscount}% giá đặt sân${perksText} khi áp mã voucher & check-in QR tại sân.`,
  ].join('\n');
}

export function normalizeApiSuggestionItem(
  raw: Record<string, unknown>,
  idx: number
): QuickSuggestionItem {
  const icon = String(raw.icon || '✨').trim();
  const rawLabel = String(raw.label || raw.title || `Gợi ý chiến dịch #${idx + 1}`).trim();
  const cleanLabel = rawLabel.startsWith(icon) ? rawLabel.slice(icon.length).trim() : rawLabel;
  const fullLabel = String(raw.full_label || `${icon} ${cleanLabel}`).trim();

  const isAiSuggested = Boolean(raw.is_ai_suggested && raw.source !== 'STATIC_TEMPLATE');
  const source: QuickSuggestionSource = isAiSuggested ? 'DATA_DRIVEN' : 'STATIC_TEMPLATE';

  const rawTags = Array.isArray(raw.filter_tags) ? raw.filter_tags : [];
  const filterTags: QuickSuggestionFilterTag[] = [];
  for (const t of rawTags) {
    const up = String(t || '')
      .toUpperCase()
      .trim() as QuickSuggestionFilterTag;
    if (VALID_FILTER_TAGS.has(up) && !filterTags.includes(up)) {
      if (up === 'AI_SUGGESTED' && !isAiSuggested) continue;
      filterTags.push(up);
    }
  }

  const category = String(raw.category || 'DEMAND_BOOST').toUpperCase().trim();
  if (isAiSuggested && !filterTags.includes('AI_SUGGESTED')) {
    filterTags.unshift('AI_SUGGESTED');
  }
  if (
    category === 'DEMAND_BOOST' ||
    category === 'CUSTOMER' ||
    category === 'EVENT' ||
    category === 'TOURNAMENT'
  ) {
    const catTag = category as QuickSuggestionFilterTag;
    if (!filterTags.includes(catTag)) filterTags.push(catTag);
  }
  if (filterTags.length === 0) {
    filterTags.push('DEMAND_BOOST');
  }

  const branchIdRaw = raw.branch_id;
  const branchId =
    branchIdRaw !== undefined && branchIdRaw !== null && branchIdRaw !== ''
      ? Number(branchIdRaw)
      : null;
  const branchName = String(
    raw.branch_name ||
      (branchId && Number.isFinite(branchId) ? `SPORTY Quận ${branchId}` : 'Toàn hệ thống SPORTY')
  ).trim();

  const rawSportList = Array.isArray(raw.sport_types)
    ? raw.sport_types.map((s) => String(s).trim()).filter(Boolean)
    : typeof raw.sport_types === 'string'
      ? raw.sport_types
          .split(/[,;]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  const rawPerks = Array.isArray(raw.bonus_perks)
    ? raw.bonus_perks.map((p) => String(p).trim()).filter(Boolean)
    : ['Miễn phí nước uống'];

  const discNum = Number(raw.discount_percent ?? 20);
  const clampedDisc = Number.isFinite(discNum) ? Math.min(40, Math.max(5, Math.round(discNum))) : 20;

  const durationNum = raw.duration_days !== undefined ? Number(raw.duration_days) : undefined;

  return {
    id: String(raw.id || `sug_${idx}_${stripVietnameseAccents(cleanLabel).replace(/\s+/g, '_')}`),
    icon,
    label: cleanLabel,
    full_label: fullLabel,
    category,
    filter_tags: filterTags,
    is_ai_suggested: isAiSuggested,
    source,
    badge_text: isAiSuggested ? String(raw.badge_text || 'AI đề xuất') : undefined,
    metric_pill:
      isAiSuggested && raw.metric_pill ? String(raw.metric_pill).trim() : undefined,
    data_evidence:
      isAiSuggested && raw.data_evidence ? String(raw.data_evidence).trim() : null,
    priority_score:
      raw.priority_score !== undefined && Number.isFinite(Number(raw.priority_score))
        ? Number(raw.priority_score)
        : isAiSuggested
          ? 92
          : 70,
    prompt: String(raw.prompt || '').trim(),
    branch_id: Number.isFinite(branchId as number) ? branchId : null,
    branch_name: branchName,
    sport_types: rawSportList,
    required_sport: raw.required_sport ? String(raw.required_sport) : undefined,
    applicable_time_window: normalizeTimeWindowValue(
      String(raw.applicable_time_window || '08:00-11:00')
    ),
    discount_percent: clampedDisc,
    bonus_perks: rawPerks.length > 0 ? rawPerks : ['Miễn phí nước uống'],
    poster_theme: normalizePosterTheme(raw.poster_theme),
    duration_days:
      durationNum !== undefined && Number.isFinite(durationNum) && durationNum > 0
        ? Math.round(durationNum)
        : 3,
    objective_hint: raw.objective_hint ? String(raw.objective_hint) : undefined,
    audience_hint: raw.audience_hint ? String(raw.audience_hint) : undefined,
  };
}

export function filterAndPrepareSuggestions(
  rawItems: QuickSuggestionItem[],
  supportedSports: string[]
): QuickSuggestionItem[] {
  const safeSupported = supportedSports.length > 0 ? supportedSports : [...AVAILABLE_SPORTS];
  const supportedKeys = new Set(safeSupported.map((s) => stripVietnameseAccents(s)));

  const out: QuickSuggestionItem[] = [];
  const seenKeys = new Set<string>();

  for (const item of rawItems) {
    const reqSport = inferRequiredSport(item);
    if (reqSport && !supportedKeys.has(stripVietnameseAccents(reqSport))) {
      continue;
    }

    const dedupeKey = `${item.is_ai_suggested ? 'ai' : 'tpl'}:${stripVietnameseAccents(item.label)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const sanitizedSports = sanitizeSportsForSupported(
      reqSport ? [reqSport] : item.sport_types,
      safeSupported
    );

    const prepared: QuickSuggestionItem = {
      ...item,
      sport_types: sanitizedSports,
      applicable_time_window: normalizeTimeWindowValue(item.applicable_time_window),
      discount_percent: Math.min(40, Math.max(5, Math.round(Number(item.discount_percent) || 20))),
      poster_theme: normalizePosterTheme(item.poster_theme),
    };

    if (!prepared.prompt.trim()) {
      prepared.prompt = formatSuggestionCampaignPrompt(prepared, {
        supportedSports: safeSupported,
      });
    }

    out.push(prepared);
  }

  return out;
}

export function buildMergedSuggestionsList(params: {
  apiSuggestions?: Array<Record<string, unknown>> | null;
  supportedSports: string[];
}): QuickSuggestionItem[] {
  const { apiSuggestions, supportedSports } = params;

  if (!Array.isArray(apiSuggestions) || apiSuggestions.length === 0) {
    return filterAndPrepareSuggestions(STATIC_QUICK_SUGGESTION_TEMPLATES, supportedSports);
  }

  const normalizedApi = apiSuggestions.map((raw, idx) => normalizeApiSuggestionItem(raw, idx));
  const apiLabelSet = new Set(normalizedApi.map((item) => stripVietnameseAccents(item.label)));

  const missingStatic = STATIC_QUICK_SUGGESTION_TEMPLATES.filter(
    (tpl) => !apiLabelSet.has(stripVietnameseAccents(tpl.label))
  );

  return filterAndPrepareSuggestions([...normalizedApi, ...missingStatic], supportedSports);
}

export function rotateSuggestionsForDisplay(
  items: QuickSuggestionItem[],
  rotationStep: number
): QuickSuggestionItem[] {
  if (items.length <= 1 || rotationStep <= 0) {
    return items;
  }

  const aiItems = items.filter((i) => i.is_ai_suggested);
  const staticItems = items.filter((i) => !i.is_ai_suggested);

  const rotateSlice = <T,>(arr: T[], step: number): T[] => {
    if (arr.length <= 1) return arr;
    const shift = ((step * 3) % arr.length + arr.length) % arr.length;
    if (shift === 0) {
      const altShift = 1 % arr.length;
      return [...arr.slice(altShift), ...arr.slice(0, altShift)];
    }
    return [...arr.slice(shift), ...arr.slice(0, shift)];
  };

  const rotatedAi = rotateSlice(aiItems, rotationStep);
  const rotatedStatic = rotateSlice(staticItems, rotationStep);

  // Surface a fresh blend of AI-suggested + rotated static items in the top 6
  if (rotatedAi.length === 0) {
    return rotatedStatic;
  }
  const leadAiCount = Math.min(3, rotatedAi.length);
  return [
    ...rotatedAi.slice(0, leadAiCount),
    ...rotatedStatic.slice(0, Math.max(0, DEFAULT_VISIBLE_SUGGESTIONS - leadAiCount)),
    ...rotatedAi.slice(leadAiCount),
    ...rotatedStatic.slice(Math.max(0, DEFAULT_VISIBLE_SUGGESTIONS - leadAiCount)),
  ];
}
