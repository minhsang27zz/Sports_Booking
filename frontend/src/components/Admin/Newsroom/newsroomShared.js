import {
  Trophy,
  Flame,
  Award,
  Users,
  CloudSun,
} from 'lucide-react';
import { API_BASE_URL } from '../../../utils/apiConfig';
import { formatDateTime } from '../../../utils/dateTime';

export const VIETNAM_TZ = 'Asia/Ho_Chi_Minh';
export const AI_GENERATION_TIMEOUT_MS = 240000;
export const DEFAULT_AUTHOR_LABEL = 'Ban Biên Tập SPORTY';

export const SPORTS = [
  'Bóng đá',
  'Cầu lông',
  'Pickleball',
  'Tennis',
  'Bóng rổ',
  'Thể thao chung',
];

export const CORE_FIVE_SPORTS = [
  'Bóng đá',
  'Cầu lông',
  'Pickleball',
  'Tennis',
  'Bóng rổ',
];

export const EDITORIAL_CATEGORIES = [
  'Sự kiện SPORTY',
  'Cẩm nang kỹ thuật',
  'Chiến thuật & Luật chơi',
  'Dụng cụ & Sân bãi',
  'Dinh dưỡng & Thể lực',
  'Nhịp đập cộng đồng',
];

export const COVER_TEMPLATES = [
  {
    id: 'split_magazine',
    label: 'Tạp chí Chia đôi',
    desc: 'Bố cục editorial 2 cột cân đối, tiêu đề nổi bật bên trái',
    swatch: 'from-emerald-500/40 to-slate-900',
  },
  {
    id: 'stat_spotlight',
    label: 'Điểm nhấn Số liệu',
    desc: 'Tập trung huy hiệu chuyên mục & điểm nhấn thể thao',
    swatch: 'from-cyan-500/40 to-slate-950',
  },
  {
    id: 'matchday_card',
    label: 'Thẻ Ngày Thi đấu',
    desc: 'Phong cách poster trận đấu năng động, tương phản cao',
    swatch: 'from-indigo-500/40 to-slate-950',
  },
  {
    id: 'tip_editorial',
    label: 'Cẩm nang Bí kíp',
    desc: 'Bố cục sạch sẽ chuyên cho bài hướng dẫn kỹ thuật',
    swatch: 'from-teal-500/40 to-slate-900',
  },
  {
    id: 'tournament_gold',
    label: 'Vinh quang Giải đấu',
    desc: 'Tông vàng kim & xanh đậm sang trọng cho sự kiện nổi bật',
    swatch: 'from-amber-500/45 to-slate-950',
  },
  {
    id: 'minimal_court',
    label: 'Tối giản Mặt sân',
    desc: 'Đường nét sân thể thao tối giản, thoáng mắt trên di động',
    swatch: 'from-lime-500/35 to-slate-900',
  },
];

export const TONE_OPTIONS = [
  { value: 'magazine', label: '📰 Tạp chí thể thao (Chuyên sâu)' },
  { value: 'hype', label: '🔥 Sôi động / Quảng bá sự kiện' },
  { value: 'beginner', label: '🎯 Thân thiện người mới ra sân' },
];

export const LENGTH_OPTIONS = [
  { value: 'short', label: 'Ngắn (~300 chữ)' },
  { value: 'standard', label: 'Tiêu chuẩn (~500 chữ)' },
  { value: 'deep', label: 'Chuyên sâu (~800 chữ)' },
];

export const EDITORIAL_ANGLE_OPTIONS = [
  { value: '', label: 'Tự động (theo chủ đề)' },
  { value: 'Hành trình & Kỳ vọng', label: 'Hành trình & Kỳ vọng' },
  { value: 'Định hướng & Mục tiêu', label: 'Định hướng & Mục tiêu' },
  { value: 'Phân tích chiến thuật', label: 'Phân tích chiến thuật' },
  { value: 'Cẩm nang thực chiến', label: 'Cẩm nang thực chiến' },
  { value: 'Sự kiện & Ưu đãi', label: 'Sự kiện & Ưu đãi' },
];

export const OFFPEAK_PRESETS = [
  { label: 'Thấp điểm chuẩn (05:30 • 10:30 • 15:30)', hours: '5,10,15', minute: 30 },
  { label: '2 đợt/ngày (06:00 • 15:00)', hours: '6,15', minute: 0 },
  { label: '4 đợt/ngày (05:30 • 09:30 • 14:30 • 21:30)', hours: '5,9,14,21', minute: 30 },
];

export const SPORT_META = {
  'Bóng đá': {
    badge: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300 asn-emerald',
    fallbackImg: '/soccer_bg.png',
    icon: '⚽',
    key: 'football',
  },
  'Cầu lông': {
    badge: 'bg-cyan-500/15 border-cyan-400/40 text-cyan-300 asn-cyan',
    fallbackImg: '/badminton_bg.png',
    icon: '🏸',
    key: 'badminton',
  },
  Pickleball: {
    badge: 'bg-lime-500/15 border-lime-400/40 text-lime-300 asn-emerald',
    fallbackImg: '/tennis_bg.png',
    icon: '🏓',
    key: 'pickleball',
  },
  Tennis: {
    badge: 'bg-amber-500/15 border-amber-400/40 text-amber-300 asn-amber',
    fallbackImg: '/tennis_bg.png',
    icon: '🎾',
    key: 'tennis',
  },
  'Bóng rổ': {
    badge: 'bg-orange-500/15 border-orange-400/40 text-orange-300 asn-amber',
    fallbackImg: '/basketball_bg.png',
    icon: '🏀',
    key: 'basketball',
  },
  'Thể thao chung': {
    badge: 'bg-slate-700/60 border-slate-500/45 text-slate-200',
    fallbackImg: '/soccer_bg.png',
    icon: '🏅',
    key: 'general',
  },
};

export const STATUS_META = {
  PUBLISHED: {
    label: 'Đã đăng',
    dotClass: 'bg-emerald-400',
    badgeClass: 'bg-emerald-500/15 border-emerald-400/45 text-emerald-300 asn-emerald',
  },
  NEEDS_REVIEW: {
    label: 'Chờ rà soát',
    dotClass: 'bg-amber-400 animate-pulse',
    badgeClass: 'bg-amber-500/20 border-amber-400/55 text-amber-200 asn-amber',
  },
  SCHEDULED: {
    label: 'Đã hẹn giờ',
    dotClass: 'bg-cyan-400',
    badgeClass: 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200 asn-cyan',
  },
  DRAFT: {
    label: 'Bản nháp',
    dotClass: 'bg-indigo-400',
    badgeClass: 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200 asn-indigo',
  },
  ARCHIVED: {
    label: 'Lưu trữ',
    dotClass: 'bg-slate-400',
    badgeClass: 'bg-slate-800/90 border-slate-600/80 text-slate-300 asn-muted',
  },
  HIDDEN: {
    label: 'Đã gỡ / Ẩn',
    dotClass: 'bg-rose-400',
    badgeClass: 'bg-rose-500/15 border-rose-400/40 text-rose-200 asn-rose',
  },
};

export const ORIGIN_META = {
  ADMIN_MANUAL: {
    label: '✍️ Tự viết thủ công',
    shortLabel: 'Thủ công 100%',
    badgeClass: 'bg-sky-500/15 border-sky-400/50 text-sky-200 asn-sky',
  },
  AI_PROMPT: {
    label: '⚡ AI Local (Ollama)',
    shortLabel: 'AI Ollama',
    badgeClass: 'bg-emerald-500/15 border-emerald-400/50 text-emerald-200 asn-emerald',
  },
  AI_EVENT: {
    label: '🏆 Sự kiện SPORTY',
    shortLabel: 'Sự kiện SPORTY',
    badgeClass: 'bg-amber-500/15 border-amber-400/45 text-amber-200 asn-amber',
  },
  AI_TOPIC: {
    label: '📖 Chuyên đề AI',
    shortLabel: 'Chuyên đề AI',
    badgeClass: 'bg-indigo-500/15 border-indigo-400/45 text-indigo-200 asn-indigo',
  },
  AI_COMMUNITY_DIGEST: {
    label: '🔥 Tổng kết cộng đồng',
    shortLabel: 'Cộng đồng tuần',
    badgeClass: 'bg-emerald-500/15 border-emerald-400/45 text-emerald-200 asn-emerald',
  },
  AI_EVENT_BRIEF: {
    label: '📝 Phiếu sự thật',
    shortLabel: 'Phiếu sự thật',
    badgeClass: 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200 asn-cyan',
  },
};

export const EVENT_TYPE_META = {
  TOURNAMENT: {
    label: 'Giải đấu SPORTY',
    icon: Trophy,
    badgeClass: 'bg-amber-500/15 border-amber-400/45 text-amber-200 asn-amber',
  },
  CAMPAIGN: {
    label: 'Chiến dịch ưu đãi',
    icon: Flame,
    badgeClass: 'bg-rose-500/15 border-rose-400/45 text-rose-200 asn-rose',
  },
  LEADERBOARD: {
    label: 'Bảng xếp hạng ELO',
    icon: Award,
    badgeClass: 'bg-indigo-500/15 border-indigo-400/45 text-indigo-200 asn-indigo',
  },
  MATCHMAKING: {
    label: 'Sàn cáp kèo',
    icon: Users,
    badgeClass: 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200 asn-cyan',
  },
  WEATHER: {
    label: 'Thời tiết ra sân',
    icon: CloudSun,
    badgeClass: 'bg-emerald-500/15 border-emerald-400/45 text-emerald-200 asn-emerald',
  },
};

export const DEFAULT_NEWSROOM_SETTINGS = {
  auto_publish_enabled: true,
  min_auto_publish_score: 85,
  publish_hours_csv: '5,10,15',
  publish_minute: 30,
  articles_per_run: 1,
  max_active_articles: 40,
  article_model: 'sporty-editorial-writer:latest',
  balance_five_sports: true,
  updated_at: null,
};

export function getAdminAuthHeaders() {
  const headers = {};
  try {
    const token = localStorage.getItem('token');
    if (token) headers.Authorization = `Bearer ${token}`;
    const userStr = localStorage.getItem('user');
    if (userStr) {
      const u = JSON.parse(userStr);
      if (!headers.Authorization && (u.token || u.accessToken)) {
        headers.Authorization = `Bearer ${u.token || u.accessToken}`;
      }
      if (u.role_id === 1 || String(u.role || '').toLowerCase() === 'admin') {
        headers['x-user-role'] = 'admin';
      }
      if (u.id) headers['x-user-id'] = String(u.id);
    }
  } catch {
    // Ignore localStorage parse errors
  }
  return headers;
}

export function extractApiError(err, fallback) {
  const status = err?.response?.status;
  if (status === 401 || status === 403) {
    return 'Yêu cầu quyền Quản trị viên (Admin JWT - Role 1) để vận hành Tòa Soạn AI SPORTY.';
  }
  const data = err?.response?.data;
  if (typeof data === 'string' && data.trim()) {
    return status ? `[HTTP ${status}] ${data.trim().slice(0, 180)}` : data.trim().slice(0, 180);
  }
  const serverMsg = data?.detail || data?.message || data?.error;
  if (serverMsg) return serverMsg;
  if (err?.code === 'ECONNABORTED' || String(err?.message || '').toLowerCase().includes('timeout')) {
    return 'Quá thời gian chờ phản hồi từ API Gateway / AI Local. Bạn có thể tắt bớt "Suy luận sâu" hoặc thử lại.';
  }
  if (!err?.response) {
    return `${fallback} (Mất kết nối hoặc Gateway/Proxy đã ngắt chờ.)`;
  }
  return fallback;
}

export const DEFAULT_SPORT_CTA_MAP = {
  'Bóng đá': {
    cta_label: 'Đặt sân Bóng đá SPORTY ngay',
    cta_url: '/fields?sport=football',
  },
  'Cầu lông': {
    cta_label: 'Đặt sân Cầu lông SPORTY ngay',
    cta_url: '/fields?sport=badminton',
  },
  Pickleball: {
    cta_label: 'Đặt sân Pickleball SPORTY ngay',
    cta_url: '/fields?sport=pickleball',
  },
  Tennis: {
    cta_label: 'Đặt sân Tennis SPORTY ngay',
    cta_url: '/fields?sport=tennis',
  },
  'Bóng rổ': {
    cta_label: 'Đặt sân Bóng rổ SPORTY ngay',
    cta_url: '/fields?sport=basketball',
  },
  'Thể thao chung': {
    cta_label: 'Khám phá & đặt sân thể thao SPORTY',
    cta_url: '/fields',
  },
};

export function getDefaultCtaForSport(sportType) {
  const raw = String(sportType || '').trim();
  if (DEFAULT_SPORT_CTA_MAP[raw]) return { ...DEFAULT_SPORT_CTA_MAP[raw] };
  const norm = stripVietnameseAccents(raw);
  if (
    norm.includes('bong da') ||
    norm.includes('football') ||
    norm.includes('soccer') ||
    norm.includes('futsal')
  ) {
    return { ...DEFAULT_SPORT_CTA_MAP['Bóng đá'] };
  }
  if (norm.includes('cau long') || norm.includes('badminton')) {
    return { ...DEFAULT_SPORT_CTA_MAP['Cầu lông'] };
  }
  if (norm.includes('pickleball') || norm.includes('picklebal')) {
    return { ...DEFAULT_SPORT_CTA_MAP.Pickleball };
  }
  if (norm.includes('tennis') || norm.includes('quan vot')) {
    return { ...DEFAULT_SPORT_CTA_MAP.Tennis };
  }
  if (norm.includes('bong ro') || norm.includes('basketball')) {
    return { ...DEFAULT_SPORT_CTA_MAP['Bóng rổ'] };
  }
  return { ...DEFAULT_SPORT_CTA_MAP['Thể thao chung'] };
}

export function normalizeTypoCorrections(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const original = String(item.original ?? item.from ?? item.raw ?? '').trim();
    const corrected = String(item.corrected ?? item.to ?? item.canonical_name ?? '').trim();
    const canonicalName = String(item.canonical_name ?? corrected).trim();
    if (!original || !corrected || original.toLowerCase() === corrected.toLowerCase()) continue;
    const key = `${original.toLowerCase()}->${corrected.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      original,
      corrected,
      from: original,
      to: corrected,
      canonical_name: canonicalName,
    });
  }
  return out;
}

export function applyTypoCorrectionsToText(text, corrections = []) {
  let result = String(text || '');
  const list = normalizeTypoCorrections(corrections).sort(
    (a, b) => b.original.length - a.original.length
  );
  if (!result || list.length === 0) return result;
  for (const pair of list) {
    const escaped = pair.original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^\\p{L}\\p{N}_])(${escaped})(?=[^\\p{L}\\p{N}_]|$)`, 'giu');
    result = result.replace(re, (_, prefix) => `${prefix}${pair.corrected}`);
  }
  return result;
}

export function isLongSentenceIssue(issue) {
  if (!issue) return false;
  const sub = String(issue.sub_type || issue.subtype || '').trim().toUpperCase();
  if (sub === 'LONG_SENTENCE') return true;
  if (sub === 'LONG_PARAGRAPH') return false;
  const action = String(issue.action_label || '').toLowerCase();
  if (action.includes('ngắt câu')) return true;
  if (action.includes('ngắt đoạn') || action.includes('tách 2 đoạn')) return false;
  const text = `${issue.badge_label || ''} ${issue.reason || ''} ${issue.message || ''}`.toLowerCase();
  return text.includes('câu văn dài') || text.includes('câu dài');
}

export function stripVietnameseAccents(input) {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export function resolveNewsCoverFallback(sportType) {
  const s = stripVietnameseAccents(sportType);
  if (s.includes('cau long') || s.includes('badminton')) return '/badminton_bg.png';
  if (s.includes('bong ro') || s.includes('basketball')) return '/basketball_bg.png';
  if (s.includes('tennis') || s.includes('pickleball') || s.includes('quan vot')) return '/tennis_bg.png';
  return '/soccer_bg.png';
}

export function resolveNewsThumbnailUrl(rawUrl, sportType = 'Thể thao chung', cacheBust = 0) {
  const fallback = resolveNewsCoverFallback(sportType);
  const s = String(rawUrl || '').trim();
  if (!s) return fallback;

  let resolved = s;
  if (!/^https?:\/\//i.test(s)) {
    if (s.startsWith('/api/')) resolved = `${API_BASE_URL}${s}`;
    else if (!s.startsWith('/')) resolved = `${API_BASE_URL}/${s}`;
  }

  if (cacheBust && resolved) {
    const cleanBase = resolved.replace(/([?&])v=\d+(&?)/g, (_, p1, p2) => (p2 ? p1 : ''));
    const sep = cleanBase.includes('?') ? '&' : '?';
    return `${cleanBase}${sep}v=${cacheBust}`;
  }
  return resolved;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function parseScheduleHours(csv) {
  if (!csv && csv !== 0) return [];
  const raw = Array.isArray(csv) ? csv : String(csv).split(/[,;\s]+/);
  const unique = new Set();
  for (const part of raw) {
    const trimmed = String(part).trim();
    if (!trimmed) continue;
    const num = Number(trimmed);
    if (Number.isInteger(num) && num >= 0 && num <= 23) unique.add(num);
  }
  return Array.from(unique).sort((a, b) => a - b);
}

export function formatScheduleSlots(csv, minute) {
  const hours = parseScheduleHours(csv);
  const safeMin = Math.min(
    59,
    Math.max(0, Number.isFinite(Number(minute)) ? Math.floor(Number(minute)) : 0)
  );
  return hours.map((h) => `${pad2(h)}:${pad2(safeMin)}`);
}

export function parseApiTimestampMs(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = String(value).trim();
  if (!text) return null;
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const normalized = text.replace(' ', 'T');
  const ms = Date.parse(hasZone ? normalized : `${normalized}+07:00`);
  return Number.isFinite(ms) ? ms : null;
}

export function formatRelativeTimeVN(value) {
  const ms = parseApiTimestampMs(value);
  if (ms === null) return '—';
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 0) {
    const absMin = Math.ceil(Math.abs(diffSec) / 60);
    if (absMin < 60) return `sau ${absMin} phút`;
    const absHours = Math.floor(absMin / 60);
    const remMin = absMin % 60;
    return remMin > 0 ? `sau ${absHours}g ${remMin}p` : `sau ${absHours} giờ`;
  }
  if (diffSec < 60) return 'Vừa xong';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} giờ trước`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays} ngày trước`;
  return formatDateTime(value);
}

export function formatNextRunVN(value) {
  if (!value) return { formatted: null, shortFormatted: null, countdown: null };
  const ms = parseApiTimestampMs(value);
  if (ms === null) return { formatted: String(value), shortFormatted: String(value), countdown: null };

  let formatted = formatDateTime(value);
  let shortFormatted = formatDateTime(value);
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: VIETNAM_TZ,
      hourCycle: 'h23',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(new Date(ms));
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    if (map.hour && map.minute && map.day && map.month && map.year) {
      formatted = `${map.hour}:${map.minute} • ${map.day}/${map.month}/${map.year}`;
      shortFormatted = `${map.hour}:${map.minute} ${map.day}/${map.month}`;
    }
  } catch {
    // Fallback
  }

  const diffMs = ms - Date.now();
  let countdown = null;
  if (diffMs <= 60_000 && diffMs > -60_000) {
    countdown = 'Sắp xuất bản';
  } else if (diffMs > 60_000) {
    const totalMin = Math.ceil(diffMs / 60_000);
    const hours = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    if (hours >= 24) countdown = `còn ${Math.floor(hours / 24)} ngày ${hours % 24}g`;
    else if (hours > 0) countdown = mins > 0 ? `còn ${hours}g ${mins}p` : `còn ${hours} giờ`;
    else countdown = `còn ${mins} phút`;
  }
  return { formatted, shortFormatted, countdown };
}

export function formatDurationMs(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 ms';
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(2)}s`;
}

export function toDatetimeLocalValue(raw) {
  if (!raw) return '';
  const text = String(raw).trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  if (match) return `${match[1]}T${match[2]}`;
  const ms = parseApiTimestampMs(text);
  if (ms === null) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function fromDatetimeLocalValue(localStr) {
  const clean = String(localStr || '').trim();
  if (!clean) return null;
  return clean.length === 16 ? `${clean}:00` : clean;
}

export function toVietnamIsoOffset(localStr) {
  const iso = fromDatetimeLocalValue(localStr);
  if (!iso) return '';
  return /[+-]\d{2}:\d{2}|Z$/i.test(iso) ? iso : `${iso}+07:00`;
}

export const FIXTURE_LEAGUE_SUGGESTIONS = [
  'Premier League',
  'Champions League',
  'Europa League',
  'La Liga',
  'Serie A',
  'Bundesliga',
  'Ligue 1',
  'V-League 1',
];

export function parseJsonStringArray(raw) {
  if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((x) => String(x || '').trim()).filter(Boolean);
      } catch {
        return [];
      }
    }
    return trimmed
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-•*\d.)\s]+/, '').trim())
      .filter(Boolean);
  }
  return [];
}

export function parseSectionsFromMarkdown(digestText) {
  const raw = String(digestText || '').trim();
  if (!raw) return [];
  const lines = raw.split(/\r?\n/);
  const result = [];
  let currentHeading = '';
  let bodyLines = [];
  for (const line of lines) {
    const m = line.match(/^#{2,3}\s+(.+)$/);
    if (m) {
      if (currentHeading || bodyLines.length > 0) {
        result.push({ heading: currentHeading, body: bodyLines.join('\n').trim() });
      }
      currentHeading = m[1].trim();
      bodyLines = [];
    } else {
      bodyLines.push(line);
    }
  }
  if (currentHeading || bodyLines.length > 0) {
    result.push({ heading: currentHeading, body: bodyLines.join('\n').trim() });
  }
  return result.filter((s) => s.heading || s.body);
}

export function parseSectionsList(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  return list
    .map((sec) => ({
      heading: String(sec?.heading ?? sec?.title ?? '').trim(),
      body: String(sec?.body ?? sec?.content ?? '').trim(),
    }))
    .filter((sec) => sec.heading || sec.body);
}

export function normalizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const autoPub =
    s.auto_publish_enabled !== undefined ? Boolean(s.auto_publish_enabled) : true;
  const minScoreNum = Number(s.min_auto_publish_score ?? 85);
  const hoursCsv = String(s.publish_hours_csv ?? s.cron_hours_csv ?? '5,10,15');
  const minuteNum = Number(s.publish_minute ?? s.cron_minute ?? 30);
  const perRunNum = Number(s.articles_per_run ?? 1);
  const maxActiveNum = Number(s.max_active_articles ?? 40);
  const model = String(s.article_model ?? 'sporty-editorial-writer:latest').trim();
  const balance = s.balance_five_sports !== undefined ? Boolean(s.balance_five_sports) : true;

  return {
    auto_publish_enabled: autoPub,
    min_auto_publish_score: Number.isFinite(minScoreNum)
      ? Math.min(95, Math.max(75, Math.round(minScoreNum)))
      : 85,
    publish_hours_csv: hoursCsv || '5,10,15',
    publish_minute: Number.isFinite(minuteNum) ? Math.min(59, Math.max(0, Math.floor(minuteNum))) : 30,
    articles_per_run: Number.isFinite(perRunNum) ? Math.min(3, Math.max(1, Math.floor(perRunNum))) : 1,
    max_active_articles: Number.isFinite(maxActiveNum)
      ? Math.min(200, Math.max(10, Math.floor(maxActiveNum)))
      : 40,
    article_model: model || 'sporty-editorial-writer:latest',
    balance_five_sports: balance,
    updated_at: s.updated_at ?? null,
  };
}

export function normalizeArticle(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const statusUpper = String(a.status ?? 'PUBLISHED').toUpperCase();
  const validStatuses = ['PUBLISHED', 'NEEDS_REVIEW', 'SCHEDULED', 'DRAFT', 'ARCHIVED', 'HIDDEN'];
  const status = validStatuses.includes(statusUpper) ? statusUpper : 'PUBLISHED';

  const originUpper = String(a.origin_type ?? 'AI_TOPIC').toUpperCase();
  const validOrigins = [
    'ADMIN_MANUAL',
    'AI_PROMPT',
    'AI_EVENT',
    'AI_TOPIC',
    'AI_COMMUNITY_DIGEST',
    'AI_EVENT_BRIEF',
  ];
  const originType = validOrigins.includes(originUpper) ? originUpper : 'AI_TOPIC';

  const rawQuality = a.quality_score;
  const qualityScore =
    rawQuality !== null && rawQuality !== undefined && Number.isFinite(Number(rawQuality))
      ? Math.min(100, Math.max(0, Math.round(Number(rawQuality))))
      : null;

  const tip = String(a.court_tip ?? a.practical_tip ?? '').trim();

  return {
    id: Number(a.id),
    slug: String(a.slug ?? ''),
    sport_type: String(a.sport_type ?? 'Thể thao chung'),
    category: String(a.category ?? 'Cẩm nang kỹ thuật'),
    title: String(a.title ?? '(Không có tiêu đề)'),
    sapo: String(a.sapo ?? '').trim(),
    summary_bullets: parseJsonStringArray(a.summary_bullets ?? a.summary_bullets_json),
    digest_content: String(a.digest_content ?? ''),
    sections: parseSectionsList(a.sections ?? a.sections_json),
    court_tip: tip,
    practical_tip: tip,
    cta_url: String(a.cta_url ?? ''),
    cta_label: String(a.cta_label ?? ''),
    origin_type: originType,
    cover_template: String(a.cover_template ?? ''),
    publish_mode: String(a.publish_mode ?? 'AUTO').toUpperCase(),
    scheduled_publish_at: a.scheduled_publish_at ?? null,
    expires_at: a.expires_at ?? null,
    linked_entity_ref: String(a.linked_entity_ref ?? ''),
    author_label: String(a.author_label ?? DEFAULT_AUTHOR_LABEL),
    ai_model_used: String(a.ai_model_used ?? ''),
    quality_score: qualityScore,
    quality_warnings: parseJsonStringArray(a.quality_warnings ?? a.quality_warnings_json),
    critical_errors: parseJsonStringArray(a.critical_errors),
    recommended_status: String(a.recommended_status ?? ''),
    fact_brief: parseJsonStringArray(a.fact_brief ?? a.fact_brief_json),
    topic_intent: String(a.topic_intent ?? a.context_summary?.topic_intent ?? '').trim(),
    editorial_angle: String(a.editorial_angle ?? a.context_summary?.editorial_angle ?? '').trim(),
    freeform_mode: Boolean(a.freeform_mode ?? a.context_summary?.freeform_mode ?? false),
    deep_reasoning: Boolean(a.deep_reasoning ?? a.context_summary?.deep_reasoning ?? false),
    allow_score_claims:
      a.allow_score_claims !== undefined && a.allow_score_claims !== null
        ? Boolean(a.allow_score_claims)
        : a.context_summary?.allow_score_claims !== undefined &&
            a.context_summary?.allow_score_claims !== null
          ? Boolean(a.context_summary.allow_score_claims)
          : undefined,
    mandatory_points: parseJsonStringArray(
      a.mandatory_points ?? a.context_summary?.mandatory_points ?? []
    ),
    match_facts:
      (a.match_facts && typeof a.match_facts === 'object' && a.match_facts) ||
      (a.context_summary?.match_facts &&
        typeof a.context_summary.match_facts === 'object' &&
        a.context_summary.match_facts) ||
      (a.context_summary?.match_telemetry &&
        typeof a.context_summary.match_telemetry === 'object' &&
        a.context_summary.match_telemetry) ||
      null,
    thumbnail_url: String(a.thumbnail_url ?? ''),
    reading_time_min: Number(a.reading_time_min ?? 2) || 2,
    view_count: Number(a.view_count ?? 0) || 0,
    is_pinned: Boolean(a.is_pinned ?? false),
    is_manual: Boolean(a.is_manual ?? false),
    status,
    published_at: a.published_at ?? a.auto_published_at ?? a.synced_at ?? null,
    auto_published_at: a.auto_published_at ?? null,
    updated_at: a.updated_at ?? null,
  };
}

export function normalizeTopic(raw) {
  const t = raw && typeof raw === 'object' ? raw : {};
  const statusUpper = String(t.status ?? 'PENDING').toUpperCase();
  const status = ['PENDING', 'USED', 'PAUSED'].includes(statusUpper) ? statusUpper : 'PENDING';
  const isActive = t.is_active !== undefined ? Boolean(t.is_active) : status !== 'PAUSED';
  const verifiedFactsStr = Array.isArray(t.verified_facts)
    ? t.verified_facts.join('\n')
    : String(t.verified_facts ?? '').trim();

  return {
    id: Number(t.id),
    sport_type: String(t.sport_type ?? 'Bóng đá'),
    category: String(t.category ?? 'Cẩm nang kỹ thuật'),
    topic_title: String(t.topic_title ?? ''),
    editorial_angle: String(t.editorial_angle ?? t.angle_notes ?? ''),
    angle_notes: String(t.angle_notes ?? t.editorial_angle ?? ''),
    target_tone: String(t.target_tone ?? 'magazine').toLowerCase(),
    cooldown_days: Math.min(180, Math.max(1, Number(t.cooldown_days ?? 30) || 30)),
    verified_facts: verifiedFactsStr,
    fact_bullets: parseJsonStringArray(t.fact_bullets ?? t.fact_bullets_json),
    priority: Math.min(100, Math.max(1, Number(t.priority ?? 50) || 50)),
    is_active: isActive,
    times_used: Math.max(0, Number(t.times_used ?? 0) || 0),
    status,
    last_used_at: t.last_used_at ?? null,
    created_at: t.created_at ?? null,
  };
}

export function normalizeInternalEvent(raw, idx = 0) {
  const e = raw && typeof raw === 'object' ? raw : {};
  const eventType = String(e.event_type ?? 'TOURNAMENT').toUpperCase();
  return {
    event_key: String(e.event_key ?? `${eventType}:${e.source_event_id ?? idx}`),
    event_type: eventType,
    source_event_id: e.source_event_id ?? null,
    sport_type: String(e.sport_type ?? 'Thể thao chung'),
    category: String(e.category ?? 'Sự kiện SPORTY'),
    title: String(e.title ?? 'Sự kiện SPORTY nổi bật'),
    subtitle: String(e.subtitle ?? ''),
    fact_bullets: parseJsonStringArray(e.fact_bullets ?? e.facts),
    existing_image_url: String(e.existing_image_url ?? ''),
    cta_url: String(e.cta_url ?? ''),
    cta_label: String(e.cta_label ?? ''),
    expires_at: e.expires_at ?? null,
    linked_entity_ref: String(e.linked_entity_ref ?? ''),
    freshness_score: Number(e.freshness_score ?? 0) || 0,
  };
}

export function normalizePublishLog(raw, idx = 0) {
  const l = raw && typeof raw === 'object' ? raw : {};
  return {
    id: l.id ?? `${l.run_code ?? 'run'}-${idx}`,
    run_code: String(l.run_code ?? '—'),
    trigger_source: String(l.trigger_source ?? 'MANUAL_BATCH').toUpperCase(),
    attempted_count: Number(l.attempted_count ?? 0) || 0,
    auto_published_count: Number(l.auto_published_count ?? 0) || 0,
    needs_review_count: Number(l.needs_review_count ?? 0) || 0,
    dedup_rejected_count: Number(l.dedup_rejected_count ?? 0) || 0,
    expired_archived_count: Number(l.expired_archived_count ?? 0) || 0,
    avg_quality_score:
      l.avg_quality_score !== null && l.avg_quality_score !== undefined
        ? Math.round(Number(l.avg_quality_score))
        : null,
    peak_vram_mb: Number(l.peak_vram_mb ?? 0) || 0,
    duration_ms: Number(l.duration_ms ?? 0) || 0,
    status: String(l.status ?? 'SUCCESS').toUpperCase(),
    error_message: l.error_message ?? null,
    created_at: l.created_at ?? null,
  };
}

export const NEWSROOM_LIGHT_MODE_CSS = `
  .admin-sports-news-panel .asn-dark-ink,
  .admin-sports-news-panel .asn-dark-ink span,
  .admin-sports-news-panel .asn-dark-ink svg,
  .admin-sports-news-panel .text-slate-950,
  .admin-sports-news-panel .text-slate-950 span,
  .admin-sports-news-panel .text-slate-950 svg{color:#020617!important}
  .admin-sports-news-panel .asn-white-ink,
  .admin-sports-news-panel .asn-white-ink span,
  .admin-sports-news-panel .asn-white-ink svg{color:#ffffff!important}
  .admin-sports-news-panel .asn-serp-surface,
  .admin-sports-news-panel .asn-serp-surface p{color:#334155!important}
  .admin-sports-news-panel .asn-serp-surface .asn-serp-link{color:#1a0dab!important}
  .admin-sports-news-panel .asn-serp-surface .asn-serp-url{color:#166534!important}
  .admin-sports-news-panel .asn-serp-surface .asn-serp-badge{color:#ffffff!important}
  .light-mode .admin-sports-news-panel h1,.light-mode .admin-sports-news-panel h2,.light-mode .admin-sports-news-panel h3,.light-mode .admin-sports-news-panel h4,.light-mode .admin-sports-news-panel p,.light-mode .admin-sports-news-panel label,.light-mode .admin-sports-news-panel span{color:#f1f5f9!important}
  .light-mode .admin-sports-news-panel .asn-muted,.light-mode .admin-sports-news-panel .asn-muted span{color:#94a3b8!important}
  .light-mode .admin-sports-news-panel .asn-emerald,.light-mode .admin-sports-news-panel .asn-emerald span{color:#6ee7b7!important}
  .light-mode .admin-sports-news-panel .asn-amber,.light-mode .admin-sports-news-panel .asn-amber span{color:#fcd34d!important}
  .light-mode .admin-sports-news-panel .asn-cyan,.light-mode .admin-sports-news-panel .asn-cyan span{color:#67e8f9!important}
  .light-mode .admin-sports-news-panel .asn-sky,.light-mode .admin-sports-news-panel .asn-sky span{color:#7dd3fc!important}
  .light-mode .admin-sports-news-panel .asn-purple,.light-mode .admin-sports-news-panel .asn-purple span{color:#d8b4fe!important}
  .light-mode .admin-sports-news-panel .asn-rose,.light-mode .admin-sports-news-panel .asn-rose span{color:#fca5a5!important}
  .light-mode .admin-sports-news-panel .asn-indigo,.light-mode .admin-sports-news-panel .asn-indigo span{color:#a5b4fc!important}
  .light-mode .admin-sports-news-panel .asn-dark-ink,
  .light-mode .admin-sports-news-panel .asn-dark-ink span,
  .light-mode .admin-sports-news-panel .asn-dark-ink svg,
  .light-mode .admin-sports-news-panel .text-slate-950,
  .light-mode .admin-sports-news-panel .text-slate-950 span,
  .light-mode .admin-sports-news-panel .text-slate-950 svg{color:#020617!important}
  .light-mode .admin-sports-news-panel .asn-white-ink,
  .light-mode .admin-sports-news-panel .asn-white-ink span,
  .light-mode .admin-sports-news-panel .asn-white-ink svg{color:#ffffff!important}
  .light-mode .admin-sports-news-panel .asn-serp-surface,.light-mode .admin-sports-news-panel .asn-serp-surface h3,.light-mode .admin-sports-news-panel .asn-serp-surface p,.light-mode .admin-sports-news-panel .asn-serp-surface span{color:#1f2937!important}
  .light-mode .admin-sports-news-panel .asn-serp-surface .asn-serp-link{color:#1a0dab!important}
  .light-mode .admin-sports-news-panel .asn-serp-surface .asn-serp-url{color:#166534!important}
  .light-mode .admin-sports-news-panel .asn-serp-surface .asn-serp-badge{color:#ffffff!important}
  .admin-sports-news-panel select option{background-color:#0f1726;color:#f1f5f9}
  .admin-sports-news-panel input[type="datetime-local"]{color-scheme:dark}
`;

export function parseBatchResultBanner(resData) {
  const src = resData?.summary || resData?.log || resData || {};
  const autoPub = Number(src.auto_published_count ?? 0);
  const needsRev = Number(src.needs_review_count ?? 0);
  const status = String(src.status ?? 'SUCCESS').toUpperCase();
  const headline =
    autoPub > 0
      ? `🤖 AI đã sáng tác & tự đăng ${autoPub} bài mới${needsRev > 0 ? ` (${needsRev} bài chờ rà soát)` : ''}`
      : needsRev > 0
        ? `📝 AI đã sáng tác ${needsRev} bài và chuyển sang Chờ rà soát`
        : 'Phiên xuất bản hoàn tất';
  return {
    status,
    headline,
    autoPub,
    needsRev,
    dedup: Number(src.dedup_rejected_count ?? 0),
    archived: Number(src.expired_archived_count ?? 0),
    avgQa: src.avg_quality_score != null ? Math.round(Number(src.avg_quality_score)) : null,
    vram: Number(src.peak_vram_mb ?? 0),
    durationMs: Number(src.duration_ms ?? 0),
    errorMsg: src.error_message || null,
  };
}

export function normalizeBackdrop(raw, idx = 0) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const sportType = String(b.sport_type ?? 'Thể thao chung');
  const inferredKey = SPORT_META[sportType]?.key || 'general';
  return {
    filename: String(b.filename ?? `backdrop-${idx}`),
    sport_key: String(b.sport_key ?? inferredKey),
    sport_type: sportType,
    url: String(b.preview_url ?? b.url ?? ''),
    size_kb: b.size_kb ?? (b.size_bytes ? Math.round(Number(b.size_bytes) / 1024) : null),
    width: b.width ?? null,
    height: b.height ?? null,
    updated_at: b.updated_at ?? null,
  };
}

export const NEWSROOM_DRAFT_STORAGE_KEY = 'sporty_newsroom_workspace_draft_v2';

export function parseLockedFactsToArray(raw) {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean);
  }
  const text = String(raw || '').trim();
  if (!text) return [];
  return text
    .split(/\s*•\s*|\r?\n/)
    .map((line) => line.replace(/^[-•*\d.)\s]+/, '').trim())
    .filter(Boolean);
}

export function formatLockedFactsToText(raw) {
  return parseLockedFactsToArray(raw).join(' • ');
}

export function summarizeLockedFactsPill(raw, maxLen = 34) {
  const items = parseLockedFactsToArray(raw);
  if (items.length === 0) return 'Chưa khóa sự kiện';
  const joined = items.slice(0, 2).join(' • ');
  if (joined.length <= maxLen) return joined;
  return `${joined.slice(0, maxLen - 1).trim()}…`;
}

export function summaryBulletsToSapoText(rawBullets) {
  const list = parseJsonStringArray(rawBullets);
  if (list.length === 0) return '';
  return list.join(' ');
}

export function sapoTextToSummaryBullets(sapoText) {
  const raw = String(sapoText || '').trim();
  if (!raw) return [];
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-•*\d.)\s]+/, '').trim())
    .filter(Boolean);
  if (lines.length >= 2) {
    if (lines.length <= 3) return lines;
    return [lines[0], lines[1], lines.slice(2).join(' ')];
  }
  const sentences = raw.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g);
  if (!sentences) return [raw];
  const clean = sentences.map((s) => s.trim()).filter(Boolean);
  if (clean.length <= 3) return clean;
  return [clean[0], clean[1], clean.slice(2).join(' ')];
}

export function countVietnameseWords(text) {
  const clean = String(text || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|]/g, ' ')
    .trim();
  if (!clean) return 0;
  return clean.split(/\s+/).filter(Boolean).length;
}

export function countDraftWords(draft) {
  if (!draft) return 0;
  const sapoParts =
    typeof draft.sapo_text === 'string'
      ? [draft.sapo_text]
      : Array.isArray(draft.summary_bullets)
        ? draft.summary_bullets
        : [];
  const parts = [
    draft.title || '',
    ...sapoParts,
    ...(Array.isArray(draft.sections)
      ? draft.sections.flatMap((s) => [s?.heading || '', s?.body || ''])
      : []),
    draft.court_tip || '',
  ];
  return countVietnameseWords(parts.join(' '));
}

export function slugifyVietnamese(input) {
  return stripVietnameseAccents(input)
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 72);
}

export function isValidInternalUrl(url) {
  const s = String(url || '').trim();
  if (!s) return true;
  if (/^(https?:)?\/\//i.test(s) || /^[a-z]+:/i.test(s)) return false;
  return s.startsWith('/');
}

function normalizeChecklistItem(item, defaultLabel, defaultOkMessage, failOnFalse = false) {
  if (item === null || item === undefined) {
    return { status: 'pass', ok: true, label: defaultLabel, message: defaultOkMessage };
  }
  if (typeof item === 'boolean') {
    return {
      status: item ? 'pass' : failOnFalse ? 'fail' : 'warn',
      ok: item,
      label: defaultLabel,
      message: item ? defaultOkMessage : 'Cần rà soát lại mục này',
    };
  }
  if (typeof item === 'string') {
    return { status: 'pass', ok: true, label: defaultLabel, message: item };
  }
  const rawStatus = String(item.status || '').toLowerCase();
  let status = 'pass';
  if (rawStatus === 'fail' || rawStatus === 'error' || rawStatus === 'red') status = 'fail';
  else if (rawStatus === 'warn' || rawStatus === 'warning' || rawStatus === 'amber') status = 'warn';
  else if (rawStatus === 'pass' || rawStatus === 'ok' || rawStatus === 'green') status = 'pass';
  else if (item.ok === false || item.passed === false) {
    status = item.severity === 'error' || failOnFalse ? 'fail' : 'warn';
  }

  let message = String(item.message || item.summary || item.detail || defaultOkMessage).trim();
  const prefixRe = new RegExp(
    `^${defaultLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*`,
    'i'
  );
  if (prefixRe.test(message)) {
    message = message.replace(prefixRe, '').trim();
  }

  return {
    status,
    ok: status === 'pass',
    label: String(item.label || defaultLabel),
    message: message || defaultOkMessage,
    count: Number(item.fixable_count ?? item.issue_count ?? item.count ?? 0) || 0,
  };
}

export const AUDIT_CATEGORY_META = {
  SPELLING: {
    label: 'Chính tả tiếng Việt',
    shortLabel: 'Chính tả',
    tone: 'red',
    badgeClass: 'bg-rose-500/18 border-rose-400/55 text-rose-200 asn-rose',
    highlightClass:
      'decoration-red-400 decoration-wavy underline underline-offset-4 bg-red-500/15 text-red-200 asn-rose rounded px-0.5 cursor-pointer font-semibold',
  },
  FACT_CHECK: {
    label: 'Đối chiếu số liệu & Bản quyền',
    shortLabel: 'Số liệu',
    tone: 'red',
    badgeClass: 'bg-rose-500/18 border-rose-400/55 text-rose-200 asn-rose',
    highlightClass:
      'decoration-red-400 decoration-wavy underline underline-offset-4 bg-red-500/15 text-red-200 asn-rose rounded px-0.5 cursor-pointer font-semibold',
  },
  GOOGLE_NEWS_STYLE: {
    label: 'Văn phong Google News',
    shortLabel: 'Văn phong',
    tone: 'amber',
    badgeClass: 'bg-amber-500/18 border-amber-400/55 text-amber-200 asn-amber',
    highlightClass:
      'bg-amber-500/15 border-b border-amber-400 text-amber-100 asn-amber rounded-t px-0.5 cursor-pointer',
  },
  GOOGLE_SEO: {
    label: 'Từ khóa & Tiêu đề Google SEO',
    shortLabel: 'Google SEO',
    tone: 'amber',
    badgeClass: 'bg-amber-500/18 border-amber-400/55 text-amber-200 asn-amber',
    highlightClass:
      'bg-amber-500/15 border-b border-amber-400 text-amber-100 asn-amber rounded-t px-0.5 cursor-pointer',
  },
  READABILITY: {
    label: 'Độ dễ đọc (Readability)',
    shortLabel: 'Readability',
    tone: 'amber',
    badgeClass: 'bg-amber-500/18 border-amber-400/55 text-amber-200 asn-amber',
    highlightClass:
      'bg-amber-500/15 border-b border-amber-400 text-amber-100 asn-amber rounded-t px-0.5 cursor-pointer',
  },
  EEAT: {
    label: 'E-E-A-T & Độc quyền SPORTY',
    shortLabel: 'E-E-A-T',
    tone: 'sky',
    badgeClass: 'bg-sky-500/18 border-sky-400/55 text-sky-200 asn-sky',
    highlightClass:
      'bg-sky-500/15 border-b border-sky-400 text-sky-100 asn-sky rounded-t px-0.5 cursor-pointer',
  },
};

export const AUDIT_CATEGORY_ORDER = [
  'SPELLING',
  'FACT_CHECK',
  'GOOGLE_NEWS_STYLE',
  'GOOGLE_SEO',
  'READABILITY',
  'EEAT',
];

export function resolveIssueCategory(rawCategory, rawType) {
  const c = String(rawCategory || '').trim().toUpperCase();
  if (AUDIT_CATEGORY_META[c]) return c;
  const t = String(rawType || '').trim().toUpperCase();
  if (t === 'SPELLING') return 'SPELLING';
  if (t === 'FACT_CHECK' || t === 'FACT_MISMATCH' || t === 'COPYRIGHT') return 'FACT_CHECK';
  if (t === 'GOOGLE_SEO' || t === 'SEO' || t === 'SEO_KEYWORDS') return 'GOOGLE_SEO';
  if (t === 'READABILITY') return 'READABILITY';
  if (t === 'EEAT' || t === 'EEAT_TITLE') return 'EEAT';
  return 'GOOGLE_NEWS_STYLE';
}

export function getIssueSectionIndex(issue) {
  if (!issue) return null;
  if (issue.section_index !== undefined && issue.section_index !== null && Number.isFinite(Number(issue.section_index))) {
    return Number(issue.section_index);
  }
  const field = String(issue.target_field || issue.field || '').trim();
  const m = field.match(/^section_(\d+)/);
  return m ? Number(m[1]) : null;
}

export function isDeletionFixIssue(issue) {
  if (!issue) return false;
  const exactText = String(issue.exact_text || '');
  const replacement = String(issue.suggestion_text ?? issue.replacement ?? '');
  if (!exactText || replacement !== '') return false;
  const kind = issue.stage4_kind || classifyStage4Issue(issue);
  if (kind === 'DUPLICATE_SENTENCE' || kind === 'FABRICATED_ACHIEVEMENT') return true;
  return /xóa|xoá/i.test(String(issue.action_label || ''));
}

export function isIssueSectionRewriteAction(issue) {
  if (!issue) return false;
  const kind = issue.stage4_kind || classifyStage4Issue(issue);
  const meta = kind ? STAGE4_ISSUE_META[kind] : null;
  if (!meta?.rewrite) return false;
  const replacement = String(issue.suggestion_text ?? issue.replacement ?? '');
  if (replacement.length > 0) return false;
  return getIssueSectionIndex(issue) !== null;
}

export function isIssueAutoFixable(issue) {
  if (!issue) return false;
  const cat = resolveIssueCategory(issue.category, issue.type);
  const field = String(issue.target_field || issue.field || '').trim();
  const suggestion = String(issue.suggestion_text ?? issue.replacement ?? '');
  if (suggestion.length > 0) return true;
  if (field === 'cta' || (issue.recommended_cta && typeof issue.recommended_cta === 'object')) {
    return true;
  }
  if (cat === 'READABILITY') return true;
  if (isDeletionFixIssue(issue)) return true;
  return false;
}

export function normalizeAuditResult(raw, draftFallback = null) {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw.audit && typeof raw.audit === 'object' ? raw.audit : raw;

  const rawScore = Number(a.google_readiness_score ?? a.score ?? a.quality_score ?? 0);
  const score = Number.isFinite(rawScore) ? Math.min(100, Math.max(0, Math.round(rawScore))) : 0;

  const rawChecklist = a.checklist && typeof a.checklist === 'object' ? a.checklist : {};
  const checklist = {
    spelling: normalizeChecklistItem(
      rawChecklist.spelling,
      'Chính tả',
      '✓ Chính tả tiếng Việt chuẩn',
      true
    ),
    eeat: normalizeChecklistItem(
      rawChecklist.eeat,
      'Độ độc quyền & E-E-A-T',
      'Đầy đủ dữ kiện thực tế từ SPORTY',
      false
    ),
    readability: normalizeChecklistItem(
      rawChecklist.readability,
      'Độ dễ đọc (Readability)',
      'Độ dài câu & đoạn văn chuẩn Mobile',
      false
    ),
    seo_keywords: normalizeChecklistItem(
      rawChecklist.seo_keywords,
      'Từ khóa Google SEO',
      'Mật độ từ khóa thể thao cân bằng',
      false
    ),
    copyright: normalizeChecklistItem(
      rawChecklist.copyright,
      'Bản quyền',
      '100% Nội dung nội bộ, không trùng lặp',
      true
    ),
  };

  const issues = (Array.isArray(a.issues) ? a.issues : []).map((iss, idx) => {
    const typeUpper = String(iss?.type || iss?.category || 'GOOGLE_NEWS_STYLE').toUpperCase();
    const category = resolveIssueCategory(iss?.category, typeUpper);
    const rawSev = String(iss?.severity || '').toLowerCase();
    const severity =
      rawSev === 'error' || rawSev === 'critical' || rawSev === 'high'
        ? 'error'
        : rawSev === 'info' || rawSev === 'low'
          ? 'info'
          : rawSev === 'warning' || rawSev === 'warn' || rawSev === 'medium'
            ? 'warning'
            : category === 'SPELLING' || category === 'FACT_CHECK'
              ? 'error'
              : category === 'EEAT'
                ? 'info'
                : 'warning';
    const issueId = String(iss?.issue_id || iss?.id || `issue-${idx}-${category}`);
    const targetField = String(iss?.target_field || iss?.field || '');
    const suggestionText = String(iss?.suggestion_text ?? iss?.replacement ?? '');
    const reasonText = String(iss?.reason || iss?.badge_label || iss?.message || 'Gợi ý tối ưu chuẩn Google News');
    const subType = String(iss?.sub_type || iss?.subtype || '').trim().toUpperCase();
    const longSentence =
      category === 'READABILITY' &&
      isLongSentenceIssue({
        sub_type: subType,
        action_label: iss?.action_label,
        badge_label: iss?.badge_label,
        reason: reasonText,
        message: iss?.message,
      });
    const actionLabel = String(
      iss?.action_label ||
        (category === 'SPELLING'
          ? 'Sửa nhanh'
          : category === 'READABILITY'
            ? longSentence
              ? 'Tự ngắt câu'
              : 'Tự ngắt đoạn'
            : 'Áp dụng')
    );

    const recommendedCta =
      iss?.recommended_cta && typeof iss.recommended_cta === 'object'
        ? {
            cta_label: String(iss.recommended_cta.cta_label || '').trim(),
            cta_url: String(iss.recommended_cta.cta_url || '').trim(),
          }
        : null;

    return {
      issue_id: issueId,
      id: issueId,
      category,
      type: typeUpper,
      sub_type: subType || (category === 'READABILITY' ? (longSentence ? 'LONG_SENTENCE' : 'LONG_PARAGRAPH') : ''),
      severity,
      target_field: targetField,
      field: targetField,
      section_index:
        iss?.section_index !== undefined && iss?.section_index !== null
          ? Number(iss.section_index)
          : /^section_(\d+)/.test(targetField)
            ? Number(targetField.match(/^section_(\d+)/)[1])
            : null,
      exact_text: String(iss?.exact_text || ''),
      suggestion_text: suggestionText,
      replacement: suggestionText,
      recommended_cta: recommendedCta,
      reason: reasonText,
      message: String(iss?.message || reasonText),
      badge_label: String(iss?.badge_label || reasonText),
      action_label: actionLabel,
      stage4_kind: classifyStage4Issue({
        sub_type: subType,
        type: typeUpper,
        reason: reasonText,
        badge_label: iss?.badge_label,
        message: iss?.message,
        action_label: actionLabel,
      }),
    };
  });

  const computedErrorCount = issues.filter((iss) => iss.severity === 'error').length;
  const computedWarningCount = issues.filter((iss) => iss.severity === 'warning').length;
  const computedInfoCount = issues.filter((iss) => iss.severity === 'info').length;
  const computedSpellingErrorCount = issues.filter(
    (iss) => iss.category === 'SPELLING' && (iss.severity === 'error' || iss.severity === 'warning')
  ).length;
  const computedLongSentenceCount = issues.filter(
    (iss) => iss.category === 'READABILITY' && isLongSentenceIssue(iss)
  ).length;
  const computedLongParagraphCount = issues.filter(
    (iss) => iss.category === 'READABILITY' && !isLongSentenceIssue(iss)
  ).length;

  const parseNonNegInt = (val, fallback) =>
    val !== undefined && val !== null && val !== '' && Number.isFinite(Number(val))
      ? Math.max(fallback, Math.max(0, Math.round(Number(val))))
      : fallback;

  const errorCount = parseNonNegInt(a.error_count, computedErrorCount);
  const warningCount = parseNonNegInt(a.warning_count, computedWarningCount);
  const infoCount = parseNonNegInt(a.info_count, computedInfoCount);
  const spellingErrorCount = parseNonNegInt(a.spelling_error_count, computedSpellingErrorCount);
  const longSentenceCount = parseNonNegInt(a.long_sentence_count, computedLongSentenceCount);
  const longParagraphCount = parseNonNegInt(a.long_paragraph_count, computedLongParagraphCount);
  const hasCriticalErrors =
    a.has_critical_errors !== undefined
      ? Boolean(a.has_critical_errors) || errorCount > 0
      : errorCount > 0;

  if (spellingErrorCount > 0) {
    checklist.spelling = {
      ...checklist.spelling,
      status: 'fail',
      ok: false,
      count: Math.max(checklist.spelling.count || 0, spellingErrorCount),
      message:
        rawChecklist.spelling?.summary ||
        rawChecklist.spelling?.message ||
        `🔴 ${spellingErrorCount} lỗi chính tả / từ ghép`,
    };
  }

  const passed =
    score < 85 || hasCriticalErrors
      ? false
      : a.passed_google_standard !== undefined
        ? Boolean(a.passed_google_standard)
        : true;

  const defaultStatusLabel = passed
    ? 'ĐẠT TIÊU CHUẨN GOOGLE NEWS'
    : hasCriticalErrors || score < 75
      ? 'CẦN SỬA LỖI TRƯỚC KHI ĐĂNG'
      : 'CẦN TỐI ƯU THÊM';
  const rawStatusLabel = String(a.status_label || '').trim();
  const safeStatusLabel =
    hasCriticalErrors || score < 75
      ? 'CẦN SỬA LỖI TRƯỚC KHI ĐĂNG'
      : !passed && /đạt\s*(tiêu\s*)?chuẩn/i.test(rawStatusLabel)
        ? defaultStatusLabel
        : rawStatusLabel || defaultStatusLabel;

  const rawComp = a.component_scores && typeof a.component_scores === 'object' ? a.component_scores : null;
  const clamp25 = (v) => Math.min(25, Math.max(0, Math.round(Number(v) || 0)));
  const fallbackQuarter = Math.min(25, Math.round(score / 4));
  const component_scores = rawComp
    ? {
        spelling_and_facts: clamp25(rawComp.spelling_and_facts),
        news_journalism_5w1h: clamp25(rawComp.news_journalism_5w1h),
        google_seo_readability: clamp25(rawComp.google_seo_readability),
        eeat_and_originality: clamp25(rawComp.eeat_and_originality),
      }
    : {
        spelling_and_facts: checklist.spelling.ok ? fallbackQuarter : Math.max(8, fallbackQuarter - 8),
        news_journalism_5w1h: fallbackQuarter,
        google_seo_readability: checklist.readability.ok ? fallbackQuarter : Math.max(10, fallbackQuarter - 6),
        eeat_and_originality: checklist.eeat.ok ? fallbackQuarter : Math.max(10, fallbackQuarter - 5),
      };

  const fallbackTitle = String(draftFallback?.title || 'Tiêu đề bài báo SPORTY').trim();
  const fallbackSlug = slugifyVietnamese(fallbackTitle) || 'bai-viet-sporty';
  const fallbackDesc =
    (Array.isArray(draftFallback?.summary_bullets) && draftFallback.summary_bullets.find(Boolean)) ||
    (Array.isArray(draftFallback?.sections) && draftFallback.sections[0]?.body?.slice(0, 155)) ||
    'Bản tin thể thao độc quyền biên soạn bởi Ban Biên Tập SPORTY.';

  const rawSerp = a.serp_preview && typeof a.serp_preview === 'object' ? a.serp_preview : {};
  const serpTitle = String(rawSerp.title || fallbackTitle);
  const serpUrl = String(rawSerp.slug_url || rawSerp.url || `https://sporty.vn/news/${fallbackSlug}`);
  const serpDesc = String(rawSerp.meta_description || rawSerp.description || fallbackDesc);
  const serp_preview = {
    title: serpTitle,
    slug_url: serpUrl,
    url: serpUrl,
    meta_description: serpDesc,
    description: serpDesc,
    is_title_truncated:
      rawSerp.is_title_truncated !== undefined
        ? Boolean(rawSerp.is_title_truncated)
        : fallbackTitle.length > 68,
    title_length: Number(rawSerp.title_length ?? fallbackTitle.length) || fallbackTitle.length,
    meta_length: Number(rawSerp.meta_length ?? serpDesc.length) || serpDesc.length,
  };

  const rawKwStats = a.keyword_stats && typeof a.keyword_stats === 'object' ? a.keyword_stats : {};
  const measuredFocusKeyword = String(
    a.measured_focus_keyword ??
      raw.measured_focus_keyword ??
      rawKwStats.measured_focus_keyword ??
      a.effective_focus_keyword ??
      raw.effective_focus_keyword ??
      rawKwStats.focus_keyword ??
      (Array.isArray(rawKwStats.keywords) && rawKwStats.keywords[0] ? rawKwStats.keywords[0] : '') ??
      ''
  ).trim();
  const effectiveFocusKeyword = String(
    a.effective_focus_keyword ??
      raw.effective_focus_keyword ??
      measuredFocusKeyword
  ).trim();
  const rawDensityVal =
    a.keyword_density_pct ??
    raw.keyword_density_pct ??
    rawKwStats.keyword_density_pct ??
    rawKwStats.density_pct ??
    rawKwStats.density_percent ??
    rawKwStats.density ??
    null;
  const keywordDensityPct =
    rawDensityVal !== null && rawDensityVal !== '' && Number.isFinite(Number(rawDensityVal))
      ? Number(rawDensityVal)
      : null;
  const typoCorrections = normalizeTypoCorrections(
    a.typo_corrections ?? raw.typo_corrections ?? []
  );
  const editorialMode = String(a.editorial_mode ?? raw.editorial_mode ?? '').trim();
  const intentType = String(a.intent_type ?? raw.intent_type ?? '').trim();
  const topicIntent = String(a.topic_intent ?? raw.topic_intent ?? intentType ?? '').trim();
  const inferredSportType = String(a.inferred_sport_type ?? raw.inferred_sport_type ?? '').trim();
  const duplicateMatchSlug = String(
    a.duplicate_match_slug ?? raw.duplicate_match_slug ?? ''
  ).trim();
  const rawDupSim = Number(
    a.duplicate_similarity_pct ?? raw.duplicate_similarity_pct ?? 0
  );
  const duplicateSimilarityPct = Number.isFinite(rawDupSim)
    ? Math.min(100, Math.max(0, Math.round(rawDupSim)))
    : 0;
  const rawDupPenalty = Number(
    a.duplicate_penalty ?? raw.duplicate_penalty ?? 0
  );
  const duplicatePenalty = Number.isFinite(rawDupPenalty)
    ? Math.max(0, Math.round(rawDupPenalty))
    : 0;
  const rawWritingScore = a.writing_quality_score ?? raw.writing_quality_score;
  const writingQualityScore =
    rawWritingScore !== undefined &&
    rawWritingScore !== null &&
    rawWritingScore !== '' &&
    Number.isFinite(Number(rawWritingScore))
      ? Math.min(100, Math.max(0, Math.round(Number(rawWritingScore))))
      : duplicatePenalty > 0
        ? Math.min(100, score + duplicatePenalty)
        : score;

  return {
    google_readiness_score: score,
    score,
    component_scores,
    passed_google_standard: passed,
    has_critical_errors: hasCriticalErrors,
    error_count: errorCount,
    warning_count: warningCount,
    info_count: infoCount,
    spelling_error_count: spellingErrorCount,
    long_sentence_count: longSentenceCount,
    long_paragraph_count: longParagraphCount,
    status_label: safeStatusLabel,
    word_count: Number(a.word_count ?? countDraftWords(draftFallback)) || 0,
    min_words: Number(a.min_words ?? raw.min_words ?? 0) || 0,
    body_word_count: Number(a.body_word_count ?? raw.body_word_count ?? 0) || 0,
    length_preset: String(a.length_preset ?? raw.length_preset ?? '').trim(),
    short_sections: normalizeShortSectionsList(a.short_sections ?? raw.short_sections),
    duplicate_sentence_count: Number(a.duplicate_sentence_count ?? raw.duplicate_sentence_count ?? 0) || 0,
    duplicate_match_slug: duplicateMatchSlug,
    duplicate_similarity_pct: duplicateSimilarityPct,
    duplicate_penalty: duplicatePenalty,
    writing_quality_score: writingQualityScore,
    keyword_stats: rawKwStats,
    measured_focus_keyword: measuredFocusKeyword,
    effective_focus_keyword: effectiveFocusKeyword,
    keyword_density_pct: keywordDensityPct,
    typo_corrections: typoCorrections,
    editorial_mode: editorialMode,
    intent_type: intentType,
    topic_intent: topicIntent,
    inferred_sport_type: inferredSportType,
    checklist,
    issues,
    serp_preview,
    elapsed_ms: Number(raw.elapsed_ms ?? a.elapsed_ms ?? 0) || 0,
  };
}

export function recomputeAuditSummaryAfterLocalFilter(prevAudit, remainingIssues = []) {
  if (!prevAudit) return prevAudit;
  const list = Array.isArray(remainingIssues) ? remainingIssues : [];
  const errorCount = list.filter((iss) => iss.severity === 'error').length;
  const warningCount = list.filter((iss) => iss.severity === 'warning').length;
  const spellingErrorCount = list.filter(
    (iss) =>
      resolveIssueCategory(iss.category, iss.type) === 'SPELLING' &&
      (iss.severity === 'error' || iss.severity === 'warning')
  ).length;
  const longSentenceCount = list.filter(
    (iss) => resolveIssueCategory(iss.category, iss.type) === 'READABILITY' && isLongSentenceIssue(iss)
  ).length;
  const longParagraphCount = list.filter(
    (iss) => resolveIssueCategory(iss.category, iss.type) === 'READABILITY' && !isLongSentenceIssue(iss)
  ).length;
  const hasCriticalErrors = errorCount > 0;
  const score = prevAudit.google_readiness_score ?? prevAudit.score ?? 0;
  const passed = score >= 85 && !hasCriticalErrors;
  const statusLabel = passed
    ? 'ĐẠT TIÊU CHUẨN GOOGLE NEWS'
    : hasCriticalErrors || score < 75
      ? 'CẦN SỬA LỖI TRƯỚC KHI ĐĂNG'
      : 'CẦN TỐI ƯU THÊM';

  return {
    ...prevAudit,
    issues: list,
    error_count: errorCount,
    warning_count: warningCount,
    spelling_error_count: spellingErrorCount,
    long_sentence_count: longSentenceCount,
    long_paragraph_count: longParagraphCount,
    has_critical_errors: hasCriticalErrors,
    passed_google_standard: passed,
    status_label: statusLabel,
  };
}

function replaceFirstFlexible(source, target, replacement) {
  const src = String(source || '');
  const needle = String(target || '');
  if (!needle) return { changed: false, value: src };
  const exactIdx = src.indexOf(needle);
  if (exactIdx !== -1) {
    return {
      changed: true,
      value: src.slice(0, exactIdx) + replacement + src.slice(exactIdx + needle.length),
    };
  }
  const lowerIdx = src.toLowerCase().indexOf(needle.toLowerCase());
  if (lowerIdx !== -1) {
    return {
      changed: true,
      value: src.slice(0, lowerIdx) + replacement + src.slice(lowerIdx + needle.length),
    };
  }
  return { changed: false, value: src };
}

export function splitLongVietnameseParagraph(bodyText, targetExcerpt = '') {
  const raw = String(bodyText || '');
  if (!raw.trim()) return raw;
  const paragraphs = raw.split(/\n{2,}/);
  let targetIdx = -1;

  if (targetExcerpt) {
    const snippet = targetExcerpt.trim().slice(0, 48).toLowerCase();
    targetIdx = paragraphs.findIndex((p) => p.toLowerCase().includes(snippet));
  }
  if (targetIdx === -1) {
    let maxWords = 0;
    paragraphs.forEach((p, idx) => {
      const wc = countVietnameseWords(p);
      if (wc > maxWords) {
        maxWords = wc;
        targetIdx = idx;
      }
    });
  }
  if (targetIdx === -1) return raw;

  const para = paragraphs[targetIdx].trim();
  const sentences = para.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g);
  if (sentences && sentences.length >= 2) {
    const totalWords = countVietnameseWords(para);
    const half = totalWords / 2;
    let running = 0;
    let bestSplit = 1;
    let bestDist = Infinity;
    for (let i = 0; i < sentences.length - 1; i += 1) {
      running += countVietnameseWords(sentences[i]);
      const dist = Math.abs(running - half);
      if (dist < bestDist) {
        bestDist = dist;
        bestSplit = i + 1;
      }
    }
    const firstPart = sentences.slice(0, bestSplit).join('').trim();
    const secondPart = sentences.slice(bestSplit).join('').trim();
    if (firstPart && secondPart) {
      paragraphs[targetIdx] = `${firstPart}\n\n${secondPart}`;
      return paragraphs.join('\n\n');
    }
  }

  // Fallback: split cleanly at midpoint comma or space
  const words = para.split(/\s+/);
  if (words.length >= 24) {
    const mid = Math.floor(words.length / 2);
    const firstPart = words.slice(0, mid).join(' ').trim();
    const secondPart = words.slice(mid).join(' ').trim();
    paragraphs[targetIdx] = `${firstPart}\n\n${secondPart}`;
    return paragraphs.join('\n\n');
  }
  return raw;
}

export function splitLongVietnameseSentence(bodyText, targetExcerpt = '') {
  const raw = String(bodyText || '');
  if (!raw.trim()) return raw;

  const sentences = raw.match(/[^.!?\n]+[.!?]?|\n+/g);
  if (!sentences || sentences.length === 0) return raw;

  let targetIdx = -1;
  if (targetExcerpt) {
    const snippet = targetExcerpt.replace(/\.{3}|…/g, '').trim().slice(0, 48).toLowerCase();
    if (snippet) {
      targetIdx = sentences.findIndex((s) => s.toLowerCase().includes(snippet));
    }
  }
  if (targetIdx === -1) {
    let maxWords = 35;
    sentences.forEach((s, idx) => {
      if (/^\n+$/.test(s)) return;
      const wc = countVietnameseWords(s);
      if (wc > maxWords) {
        maxWords = wc;
        targetIdx = idx;
      }
    });
  }
  if (targetIdx === -1) return raw;

  const orig = sentences[targetIdx];
  const leadingWs = (orig.match(/^\s*/) || [''])[0];
  const trimmed = orig.trim();
  if (countVietnameseWords(trimmed) <= 20) return raw;

  const capFirst = (txt) => {
    const s = String(txt || '').trim();
    if (!s) return s;
    return s.charAt(0).toLocaleUpperCase('vi-VN') + s.slice(1);
  };

  const connectors = [
    ', đồng thời ',
    ', tuy nhiên ',
    ', trong khi đó ',
    ', cùng với ',
    ', hứa hẹn mang đến ',
    ', mà còn ',
    ', giúp ',
    ', khiến ',
    ', tạo nên ',
    ', mang lại ',
    ', qua đó ',
    ', qua đấy ',
    ', và ',
    ', nhưng ',
    ', ',
  ];

  const halfChar = trimmed.length / 2;
  let bestSplit = null;
  for (const conn of connectors) {
    const lower = trimmed.toLowerCase();
    let idx = lower.indexOf(conn);
    while (idx !== -1) {
      const left = trimmed.slice(0, idx).trim();
      const rightStart = conn === ', ' ? idx + 2 : idx + 2;
      const right = trimmed.slice(rightStart).trim();
      const leftWords = countVietnameseWords(left);
      const rightWords = countVietnameseWords(right);
      if (leftWords >= 8 && rightWords >= 8) {
        const dist = Math.abs(idx - halfChar);
        if (!bestSplit || dist < bestSplit.dist) {
          bestSplit = { left, right, dist };
        }
      }
      idx = lower.indexOf(conn, idx + 1);
    }
    if (bestSplit) break;
  }

  let part1 = '';
  let part2 = '';
  if (bestSplit) {
    part1 = bestSplit.left.replace(/[,;:\s]+$/, '');
    part2 = capFirst(bestSplit.right);
  } else {
    const words = trimmed.split(/\s+/);
    const mid = Math.floor(words.length / 2);
    part1 = words.slice(0, mid).join(' ').replace(/[,;:\s]+$/, '');
    part2 = capFirst(words.slice(mid).join(' '));
  }

  if (!part1 || !part2) return raw;
  const endPunct1 = /[.!?]$/.test(part1) ? '' : '.';
  const endPunct2 = /[.!?]$/.test(part2) ? '' : '.';
  sentences[targetIdx] = `${leadingWs}${part1}${endPunct1} ${part2}${endPunct2}`;
  return sentences.join('');
}

export function applyAuditIssueFix(draft, issue) {
  if (!draft || !issue) return { changed: false, nextDraft: draft };
  const field = String(issue.target_field || issue.field || '').trim();
  const exactText = String(issue.exact_text || '');
  const replacement = String(issue.suggestion_text ?? issue.replacement ?? '');
  const typeUpper = String(issue.category || issue.type || '').toUpperCase();
  const isSentenceReadability = typeUpper === 'READABILITY' && isLongSentenceIssue(issue);
  const isDeletionFix = isDeletionFixIssue(issue);
  const hasReplacementOp = Boolean(replacement) || isDeletionFix;
  const cleanAfterDelete = (val) =>
    isDeletionFix
      ? String(val || '')
          .replace(/[ \t]{2,}/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .replace(/\s+([.,;!?])/g, '$1')
          .trim()
      : val;

  const nextDraft = {
    ...draft,
    summary_bullets: [...(draft.summary_bullets || ['', '', ''])],
    sections: (draft.sections || []).map((s) => ({ ...s })),
  };

  // 1. Readability auto-split when no explicit replacement is supplied
  if (typeUpper === 'READABILITY' && !replacement) {
    const splitter = isSentenceReadability ? splitLongVietnameseSentence : splitLongVietnameseParagraph;
    const secMatch = field.match(/^section_(\d+)/);
    if (secMatch) {
      const idx = Number(secMatch[1]);
      if (nextDraft.sections[idx]) {
        const split = splitter(nextDraft.sections[idx].body, exactText);
        if (split !== nextDraft.sections[idx].body) {
          nextDraft.sections[idx].body = split;
          return { changed: true, nextDraft };
        }
      }
    }
    for (let i = 0; i < nextDraft.sections.length; i += 1) {
      const split = splitter(nextDraft.sections[i].body, exactText);
      if (split !== nextDraft.sections[i].body) {
        nextDraft.sections[i].body = split;
        return { changed: true, nextDraft };
      }
    }
    return { changed: false, nextDraft: draft };
  }

  // 2. Targeted field update
  if (field === 'title') {
    if (exactText && hasReplacementOp) {
      const res = replaceFirstFlexible(nextDraft.title, exactText, replacement);
      if (res.changed) {
        nextDraft.title = cleanAfterDelete(res.value);
        return { changed: true, nextDraft };
      }
    }
    if (replacement) {
      nextDraft.title =
        replacement.length >= 18 || nextDraft.title.trim().length < 5
          ? replacement
          : `${nextDraft.title.trim()} (${replacement})`;
      return { changed: true, nextDraft };
    }
  }

  if (field === 'sapo' || field === 'summary' || field === 'summary_bullets') {
    if (typeof nextDraft.sapo_text === 'string') {
      if (exactText && hasReplacementOp) {
        const sapoRes = replaceFirstFlexible(nextDraft.sapo_text, exactText, replacement);
        if (sapoRes.changed) {
          nextDraft.sapo_text = cleanAfterDelete(sapoRes.value);
          nextDraft.summary_bullets = sapoTextToSummaryBullets(nextDraft.sapo_text);
          return { changed: true, nextDraft };
        }
      }
      if (replacement) {
        nextDraft.sapo_text = replacement;
        nextDraft.summary_bullets = sapoTextToSummaryBullets(replacement);
        return { changed: true, nextDraft };
      }
    }
    if (exactText && hasReplacementOp) {
      for (let i = 0; i < nextDraft.summary_bullets.length; i += 1) {
        const bRes = replaceFirstFlexible(nextDraft.summary_bullets[i], exactText, replacement);
        if (bRes.changed) {
          nextDraft.summary_bullets[i] = cleanAfterDelete(bRes.value);
          return { changed: true, nextDraft };
        }
      }
    }
    if (replacement) {
      nextDraft.summary_bullets = sapoTextToSummaryBullets(replacement);
      return { changed: true, nextDraft };
    }
  }

  const sumMatch = field.match(/^summary(?:_bullets)?_(\d+)$/);
  if (sumMatch) {
    const idx = Number(sumMatch[1]);
    while (nextDraft.summary_bullets.length <= idx) nextDraft.summary_bullets.push('');
    if (typeof nextDraft.sapo_text === 'string' && exactText && hasReplacementOp) {
      const sapoRes = replaceFirstFlexible(nextDraft.sapo_text, exactText, replacement);
      if (sapoRes.changed) {
        nextDraft.sapo_text = cleanAfterDelete(sapoRes.value);
        nextDraft.summary_bullets = sapoTextToSummaryBullets(nextDraft.sapo_text);
        return { changed: true, nextDraft };
      }
    }
    if (exactText && hasReplacementOp) {
      const res = replaceFirstFlexible(nextDraft.summary_bullets[idx], exactText, replacement);
      if (res.changed) {
        nextDraft.summary_bullets[idx] = cleanAfterDelete(res.value);
        if (typeof nextDraft.sapo_text === 'string') {
          nextDraft.sapo_text = summaryBulletsToSapoText(nextDraft.summary_bullets);
        }
        return { changed: true, nextDraft };
      }
    }
    if (replacement) {
      nextDraft.summary_bullets[idx] = replacement;
      if (typeof nextDraft.sapo_text === 'string') {
        nextDraft.sapo_text = summaryBulletsToSapoText(nextDraft.summary_bullets);
      }
      return { changed: true, nextDraft };
    }
  }

  const secMatch = field.match(/^section_(\d+)(?:_(heading|body))?$/);
  if (secMatch) {
    const idx = Number(secMatch[1]);
    const part = secMatch[2] || 'body';
    if (nextDraft.sections[idx]) {
      if (exactText && hasReplacementOp) {
        const res = replaceFirstFlexible(nextDraft.sections[idx][part], exactText, replacement);
        if (res.changed) {
          nextDraft.sections[idx][part] = cleanAfterDelete(res.value);
          return { changed: true, nextDraft };
        }
        const altPart = part === 'body' ? 'heading' : 'body';
        const altRes = replaceFirstFlexible(nextDraft.sections[idx][altPart], exactText, replacement);
        if (altRes.changed) {
          nextDraft.sections[idx][altPart] = cleanAfterDelete(altRes.value);
          return { changed: true, nextDraft };
        }
      } else if (replacement) {
        nextDraft.sections[idx][part] = replacement;
        return { changed: true, nextDraft };
      }
    }
  }

  if (field === 'court_tip') {
    const curTip = String(nextDraft.court_tip || '');
    const repLooksFullTip =
      Boolean(replacement) &&
      curTip.trim().length > 0 &&
      replacement.length >= Math.max(24, curTip.trim().length * 0.7) &&
      (replacement.toLowerCase().startsWith(curTip.trim().slice(0, 14).toLowerCase()) ||
        !/[.!?…]$/.test(curTip.trim()));
    if (repLooksFullTip) {
      nextDraft.court_tip = replacement;
      return { changed: true, nextDraft };
    }
    if (exactText && hasReplacementOp) {
      const res = replaceFirstFlexible(curTip, exactText, replacement);
      if (res.changed) {
        nextDraft.court_tip = cleanAfterDelete(res.value);
        return { changed: true, nextDraft };
      }
    }
    if (replacement) {
      nextDraft.court_tip = replacement;
      return { changed: true, nextDraft };
    }
  }

  if (field === 'cta_label' && (hasReplacementOp || issue.recommended_cta)) {
    const rec =
      issue.recommended_cta && typeof issue.recommended_cta === 'object'
        ? issue.recommended_cta
        : null;
    if (rec?.cta_label) {
      nextDraft.cta_label = rec.cta_label;
      if (rec.cta_url) nextDraft.cta_url = rec.cta_url;
      return { changed: true, nextDraft };
    }
    if (exactText && nextDraft.cta_label && nextDraft.cta_label.trim() !== exactText.trim()) {
      const res = replaceFirstFlexible(nextDraft.cta_label, exactText, replacement);
      if (res.changed) {
        nextDraft.cta_label = cleanAfterDelete(res.value);
        return { changed: true, nextDraft };
      }
    }
    nextDraft.cta_label = replacement;
    return { changed: true, nextDraft };
  }

  if (field === 'cta_url' && (hasReplacementOp || issue.recommended_cta)) {
    const rec =
      issue.recommended_cta && typeof issue.recommended_cta === 'object'
        ? issue.recommended_cta
        : null;
    if (rec?.cta_url) {
      nextDraft.cta_url = rec.cta_url;
      if (rec.cta_label) nextDraft.cta_label = rec.cta_label;
      return { changed: true, nextDraft };
    }
    nextDraft.cta_url = replacement;
    return { changed: true, nextDraft };
  }

  if (field === 'cta') {
    const defCta = getDefaultCtaForSport(nextDraft.sport_type);
    const rec =
      issue.recommended_cta && typeof issue.recommended_cta === 'object'
        ? issue.recommended_cta
        : null;
    nextDraft.cta_label = String(rec?.cta_label || defCta.cta_label).trim();
    nextDraft.cta_url = String(rec?.cta_url || defCta.cta_url).trim();
    return { changed: true, nextDraft };
  }

  // 3. Global fallback search when field wasn't exact or text shifted
  if (exactText && hasReplacementOp) {
    const titleRes = replaceFirstFlexible(nextDraft.title, exactText, replacement);
    if (titleRes.changed) {
      nextDraft.title = cleanAfterDelete(titleRes.value);
      return { changed: true, nextDraft };
    }
    if (typeof nextDraft.sapo_text === 'string') {
      const sapoRes = replaceFirstFlexible(nextDraft.sapo_text, exactText, replacement);
      if (sapoRes.changed) {
        nextDraft.sapo_text = cleanAfterDelete(sapoRes.value);
        nextDraft.summary_bullets = sapoTextToSummaryBullets(nextDraft.sapo_text);
        return { changed: true, nextDraft };
      }
    }
    for (let i = 0; i < nextDraft.summary_bullets.length; i += 1) {
      const bRes = replaceFirstFlexible(nextDraft.summary_bullets[i], exactText, replacement);
      if (bRes.changed) {
        nextDraft.summary_bullets[i] = cleanAfterDelete(bRes.value);
        if (typeof nextDraft.sapo_text === 'string') {
          nextDraft.sapo_text = summaryBulletsToSapoText(nextDraft.summary_bullets);
        }
        return { changed: true, nextDraft };
      }
    }
    for (let i = 0; i < nextDraft.sections.length; i += 1) {
      const bodyRes = replaceFirstFlexible(nextDraft.sections[i].body, exactText, replacement);
      if (bodyRes.changed) {
        nextDraft.sections[i].body = cleanAfterDelete(bodyRes.value);
        return { changed: true, nextDraft };
      }
      const headRes = replaceFirstFlexible(nextDraft.sections[i].heading, exactText, replacement);
      if (headRes.changed) {
        nextDraft.sections[i].heading = cleanAfterDelete(headRes.value);
        return { changed: true, nextDraft };
      }
    }
    const tipRes = replaceFirstFlexible(nextDraft.court_tip, exactText, replacement);
    if (tipRes.changed) {
      nextDraft.court_tip = cleanAfterDelete(tipRes.value);
      return { changed: true, nextDraft };
    }
    const ctaLabelRes = replaceFirstFlexible(nextDraft.cta_label, exactText, replacement);
    if (ctaLabelRes.changed) {
      nextDraft.cta_label = cleanAfterDelete(ctaLabelRes.value);
      return { changed: true, nextDraft };
    }
    const ctaUrlRes = replaceFirstFlexible(nextDraft.cta_url, exactText, replacement);
    if (ctaUrlRes.changed) {
      nextDraft.cta_url = cleanAfterDelete(ctaUrlRes.value);
      return { changed: true, nextDraft };
    }
  }

  // 4. Readability fallback split when exact_text shifted after a preceding fix
  if (typeUpper === 'READABILITY') {
    const splitter = isSentenceReadability ? splitLongVietnameseSentence : splitLongVietnameseParagraph;
    const secMatchFallback = field.match(/^section_(\d+)/);
    const targetIdx = secMatchFallback ? Number(secMatchFallback[1]) : -1;
    if (targetIdx >= 0 && nextDraft.sections[targetIdx]) {
      const split = splitter(nextDraft.sections[targetIdx].body, exactText);
      if (split !== nextDraft.sections[targetIdx].body) {
        nextDraft.sections[targetIdx].body = split;
        return { changed: true, nextDraft };
      }
    }
    for (let i = 0; i < nextDraft.sections.length; i += 1) {
      const split = splitter(nextDraft.sections[i].body, exactText);
      if (split !== nextDraft.sections[i].body) {
        nextDraft.sections[i].body = split;
        return { changed: true, nextDraft };
      }
    }
  }

  return { changed: false, nextDraft: draft };
}

export function applyBulkClearFixes(draft, issues = [], ignoredIds = new Set(), { errorsOnly = false } = {}) {
  const eligible = (Array.isArray(issues) ? issues : []).filter((iss) => {
    const id = iss.issue_id || iss.id;
    if (ignoredIds && ignoredIds.has(id)) return false;
    if (!isIssueAutoFixable(iss)) return false;
    if (errorsOnly) return iss.severity === 'error';
    const cat = resolveIssueCategory(iss.category, iss.type);
    return iss.severity === 'error' || cat === 'SPELLING' || cat === 'READABILITY';
  });

  // Always apply READABILITY before SPELLING so paragraph splits never break word-level replacements
  const ordered = [
    ...eligible.filter((i) => resolveIssueCategory(i.category, i.type) === 'READABILITY'),
    ...eligible.filter((i) => resolveIssueCategory(i.category, i.type) !== 'READABILITY'),
  ];

  let working = draft;
  let appliedCount = 0;
  const appliedIds = [];
  for (const iss of ordered) {
    const res = applyAuditIssueFix(working, iss);
    if (res.changed) {
      working = res.nextDraft;
      appliedCount += 1;
      appliedIds.push(iss.issue_id || iss.id);
    }
  }
  return { appliedCount, appliedIds, nextDraft: working };
}

export const TOPIC_INTENT_LABELS = {
  MATCH_RECAP: 'Tóm tắt diễn biến trận đấu',
  TACTICAL_PREVIEW: 'Nhận định & Phân tích chiến thuật',
  CLUB_STORY: 'Chân dung & Câu chuyện CLB',
  GENERAL_EDITORIAL: 'Bài viết tự do / Tổng hợp chuyên đề',
  DAILY_MATCHDAY: 'Nhịp đập thi đấu hôm nay',
  TECHNIQUE_GUIDE: 'Cẩm nang kỹ thuật thực chiến',
  GEAR_AND_HEALTH: 'Dụng cụ & Phòng tránh chấn thương',
  EVENT_PROMO: 'Sự kiện & Giải đấu SPORTY',
  NEXT_FIXTURE: 'Tra cứu trận tiếp theo',
  LAST_RESULT: 'Tra cứu kết quả gần nhất',
  FIXTURE_LIST: 'Tra cứu lịch thi đấu',
  STANDINGS: 'Tra cứu bảng xếp hạng',
  HEAD_TO_HEAD: 'Tra cứu lịch sử đối đầu',
  INJURY_NEWS: 'Tin chấn thương',
  TRANSFER_NEWS: 'Tin chuyển nhượng',
  PLAYER_FORM: 'Phong độ cầu thủ',
};

export const RESOLUTION_SOURCE_META = {
  LIVE_MATCH_TELEMETRY: {
    label: 'Dữ liệu diễn biến trận đấu thật',
    shortLabel: 'Diễn biến thật',
    tone: 'emerald',
    isMatchSource: true,
  },
  USER_INLINE_TIMELINE: {
    label: 'Diễn biến trích xuất trực tiếp từ Prompt',
    shortLabel: 'Diễn biến trực tiếp',
    tone: 'emerald',
    isMatchSource: true,
  },
  LOCAL_RAG_5SPORTS: {
    label: 'Kho tri thức Local RAG 5 môn thể thao',
    shortLabel: 'Local RAG 5 môn',
    tone: 'sky',
    isMatchSource: false,
  },
  SPORTY_INTERNAL_DB: {
    label: 'CSDL nội bộ SPORTY (100% Local)',
    shortLabel: 'CSDL nội bộ SPORTY',
    tone: 'sky',
    isMatchSource: false,
  },
  LOCAL_OFFLINE_KB: {
    label: 'Kho tri thức Offline SPORTY',
    shortLabel: 'Local Offline KB',
    tone: 'sky',
    isMatchSource: false,
  },
  FREEFORM_PROMPT: {
    label: 'Chế độ Tự do (theo Prompt, 0 RAG)',
    shortLabel: 'Tự do (0 RAG)',
    tone: 'indigo',
    isMatchSource: false,
  },
};

function normalizeSuggestedAngles(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map((item, idx) => {
      if (!item || typeof item !== 'object') return null;
      const label = String(item.label || '').trim();
      const expandedPrompt = String(item.expanded_prompt || item.expandedPrompt || '').trim();
      if (!label || !expandedPrompt) return null;
      return {
        id: String(item.id || `angle-${idx}`).trim(),
        label,
        expanded_prompt: expandedPrompt,
        intent: String(item.intent || '').trim().toUpperCase(),
        category: String(item.category || '').trim(),
        angle_note: String(item.angle_note || item.angleNote || '').trim(),
        seo_keyword: String(item.seo_keyword || item.seoKeyword || '').trim(),
      };
    })
    .filter(Boolean);
}

export function normalizeContextSummary(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const summary =
    raw.context_summary && typeof raw.context_summary === 'object' ? raw.context_summary : null;
  const packet =
    raw.context_packet && typeof raw.context_packet === 'object' ? raw.context_packet : null;
  const src = summary || packet || raw;
  const fallback = packet || raw;

  const resolutionSource = String(src.resolution_source ?? fallback.resolution_source ?? '')
    .trim()
    .toUpperCase();
  const topicIntent = String(src.topic_intent ?? fallback.topic_intent ?? '')
    .trim()
    .toUpperCase();
  const rawFacts =
    src.resolved_facts_preview ??
    fallback.resolved_facts_preview ??
    src.matched_facts ??
    fallback.matched_facts ??
    src.structured_fact_sheet ??
    fallback.structured_fact_sheet ??
    [];
  const resolvedFactsPreview = parseJsonStringArray(rawFacts);
  const tacticalArchetype = String(src.tactical_archetype ?? fallback.tactical_archetype ?? '').trim();
  const turningPoint = String(src.turning_point ?? fallback.turning_point ?? '').trim();
  const narrativeInsight = String(src.narrative_insight ?? fallback.narrative_insight ?? '').trim();
  const mandatoryPoints = parseJsonStringArray(
    src.mandatory_points ?? fallback.mandatory_points ?? []
  );
  const mustInclude = parseJsonStringArray(
    src.must_include ?? fallback.must_include ?? []
  );
  const avoidPoints = parseJsonStringArray(
    src.avoid_points ?? fallback.avoid_points ?? []
  );
  const dynamicH2Outline = parseJsonStringArray(
    src.dynamic_h2_outline ?? fallback.dynamic_h2_outline ?? []
  );
  const targetAudience = String(src.target_audience ?? fallback.target_audience ?? '').trim();
  const rawRagCount = src.matched_rag_count ?? fallback.matched_rag_count;
  const matchedRagCount =
    rawRagCount !== undefined && rawRagCount !== null && Number.isFinite(Number(rawRagCount))
      ? Math.max(0, Math.round(Number(rawRagCount)))
      : resolvedFactsPreview.length;
  const allowScoreClaims = Boolean(src.allow_score_claims ?? fallback.allow_score_claims ?? false);
  const rawElapsed = src.elapsed_ms ?? fallback.elapsed_ms ?? 0;
  const elapsedMs = Number.isFinite(Number(rawElapsed)) ? Math.max(0, Number(rawElapsed)) : 0;
  const matchTelemetry =
    (src.match_telemetry && typeof src.match_telemetry === 'object' && src.match_telemetry) ||
    (fallback.match_telemetry &&
      typeof fallback.match_telemetry === 'object' &&
      fallback.match_telemetry) ||
    null;
  const matchFacts =
    (src.match_facts && typeof src.match_facts === 'object' && src.match_facts) ||
    (fallback.match_facts && typeof fallback.match_facts === 'object' && fallback.match_facts) ||
    matchTelemetry ||
    null;
  const scoreSummary = String(
    src.score_summary ?? fallback.score_summary ?? src.match_summary ?? fallback.match_summary ?? ''
  ).trim();
  const sportType = String(
    src.sport_type ?? fallback.sport_type ?? fallback.inferred_sport_type ?? ''
  ).trim();
  const normalizedPrompt = String(
    src.normalized_prompt ?? fallback.normalized_prompt ?? ''
  ).trim();
  const effectiveFocusKeyword = String(
    src.effective_focus_keyword ?? fallback.effective_focus_keyword ?? ''
  ).trim();
  const inferredCategory = String(
    src.inferred_category ?? fallback.inferred_category ?? raw.inferred_category ?? ''
  ).trim();
  const editorialAngle = String(
    src.editorial_angle ?? fallback.editorial_angle ?? raw.editorial_angle ?? ''
  ).trim();
  const temporalFocus = String(
    src.temporal_focus ??
      fallback.temporal_focus ??
      raw.temporal_focus ??
      src.query_understanding?.temporal_focus ??
      fallback.query_understanding?.temporal_focus ??
      raw.query_understanding?.temporal_focus ??
      ''
  ).trim();
  const rawSuggestedAngles =
    (Array.isArray(src.suggested_angles) && src.suggested_angles.length > 0
      ? src.suggested_angles
      : null) ??
    (Array.isArray(fallback.suggested_angles) && fallback.suggested_angles.length > 0
      ? fallback.suggested_angles
      : null) ??
    (Array.isArray(raw.suggested_angles) ? raw.suggested_angles : []);
  const suggestedAngles = normalizeSuggestedAngles(rawSuggestedAngles);
  const freeformMode = Boolean(
    src.freeform_mode ??
      fallback.freeform_mode ??
      raw.freeform_mode ??
      resolutionSource === 'FREEFORM_PROMPT'
  );
  const deepReasoning = Boolean(
    src.deep_reasoning ?? fallback.deep_reasoning ?? raw.deep_reasoning ?? false
  );

  if (
    !resolutionSource &&
    !topicIntent &&
    resolvedFactsPreview.length === 0 &&
    suggestedAngles.length === 0 &&
    !freeformMode
  ) {
    return null;
  }

  return {
    topic_intent: topicIntent || 'TECHNIQUE_GUIDE',
    resolution_source: resolutionSource || 'LOCAL_OFFLINE_KB',
    resolved_facts_preview: resolvedFactsPreview,
    tactical_archetype: tacticalArchetype,
    turning_point: turningPoint,
    narrative_insight: narrativeInsight,
    matched_rag_count: matchedRagCount,
    allow_score_claims: allowScoreClaims,
    mandatory_points: mandatoryPoints,
    must_include: mustInclude,
    avoid_points: avoidPoints,
    dynamic_h2_outline: dynamicH2Outline,
    target_audience: targetAudience,
    sport_type: sportType,
    inferred_category: inferredCategory,
    editorial_angle: editorialAngle,
    temporal_focus: temporalFocus,
    freeform_mode: freeformMode,
    deep_reasoning: deepReasoning,
    suggested_angles: suggestedAngles,
    normalized_prompt: normalizedPrompt,
    effective_focus_keyword: effectiveFocusKeyword,
    elapsed_ms: elapsedMs,
    match_telemetry: matchTelemetry,
    match_facts: matchFacts,
    score_summary: scoreSummary,
    query_understanding: normalizeQueryUnderstanding({ context_summary: summary, context_packet: packet, ...(summary || packet ? {} : raw) }),
  };
}

export function buildStage3AuditContextFields({
  lockedFacts,
  contextSummary = null,
  topicIntent = '',
  allowScoreClaims,
  mandatoryPoints = [],
  matchFacts = null,
} = {}) {
  const baseLocked = parseLockedFactsToArray(lockedFacts);
  const seen = new Set(baseLocked.map((item) => item.toLowerCase()));
  const mergedLocked = [...baseLocked];

  const pushUniqueFact = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      mergedLocked.push(clean);
    }
  };

  const ctx = contextSummary && typeof contextSummary === 'object' ? contextSummary : null;
  if (ctx) {
    const srcUpper = String(ctx.resolution_source || '').toUpperCase();
    const isMatchSource =
      srcUpper === 'USER_INLINE_TIMELINE' || srcUpper === 'LIVE_MATCH_TELEMETRY';
    if (ctx.score_summary && ctx.allow_score_claims) {
      pushUniqueFact(ctx.score_summary);
    }
    if (isMatchSource && Array.isArray(ctx.resolved_facts_preview)) {
      for (const fact of ctx.resolved_facts_preview) {
        pushUniqueFact(fact);
      }
    }
  }

  const resolvedTopicIntent = String(ctx?.topic_intent || topicIntent || '').trim();
  const resolvedAllowScoreClaims =
    ctx && ctx.allow_score_claims !== undefined && ctx.allow_score_claims !== null
      ? Boolean(ctx.allow_score_claims)
      : typeof allowScoreClaims === 'boolean'
        ? allowScoreClaims
        : undefined;

  const rawMandatory = [
    ...(Array.isArray(ctx?.mandatory_points) ? ctx.mandatory_points : []),
    ...parseJsonStringArray(mandatoryPoints),
  ];
  const seenPts = new Set();
  const resolvedMandatoryPoints = [];
  for (const pt of rawMandatory) {
    const clean = String(pt || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seenPts.has(key)) {
      seenPts.add(key);
      resolvedMandatoryPoints.push(clean);
    }
  }

  const resolvedMatchFacts =
    (ctx?.match_facts && typeof ctx.match_facts === 'object' && ctx.match_facts) ||
    (ctx?.match_telemetry && typeof ctx.match_telemetry === 'object' && ctx.match_telemetry) ||
    (matchFacts && typeof matchFacts === 'object' && matchFacts) ||
    null;

  return {
    locked_facts: mergedLocked,
    topic_intent: resolvedTopicIntent || undefined,
    allow_score_claims: resolvedAllowScoreClaims,
    mandatory_points: resolvedMandatoryPoints,
    match_facts: resolvedMatchFacts || undefined,
  };
}

export function buildMatchTelemetryShortSummary(ctx) {
  if (!ctx) return '';
  const parts = [];
  const tel =
    ctx.match_telemetry && typeof ctx.match_telemetry === 'object' ? ctx.match_telemetry : null;

  if (ctx.score_summary) {
    parts.push(ctx.score_summary);
  } else if (tel) {
    const home = String(tel.home_team || tel.home || '').trim();
    const away = String(tel.away_team || tel.away || '').trim();
    const hScore = tel.home_score ?? tel.score_home;
    const aScore = tel.away_score ?? tel.score_away;
    const scoreStr =
      hScore !== undefined && hScore !== null && aScore !== undefined && aScore !== null
        ? `${hScore}-${aScore}`
        : String(tel.score || '').trim();
    const matchHead = [home, scoreStr, away].filter(Boolean).join(' ').trim();
    const events = Array.isArray(tel.goals)
      ? tel.goals
      : Array.isArray(tel.key_events)
        ? tel.key_events
        : Array.isArray(tel.events)
          ? tel.events
          : [];
    if (matchHead) {
      parts.push(events.length > 0 ? `${matchHead} (${events.length} mốc)` : matchHead);
    }
  }

  if (parts.length === 0 && ctx.resolved_facts_preview?.length > 0) {
    const firstFact = String(ctx.resolved_facts_preview[0] || '').trim();
    if (firstFact) {
      parts.push(firstFact.length > 56 ? `${firstFact.slice(0, 55).trim()}…` : firstFact);
    }
  }

  if (ctx.tactical_archetype) {
    const arch = String(ctx.tactical_archetype).trim();
    const compactArch = arch.length > 48 ? `${arch.slice(0, 47).trim()}…` : arch;
    parts.push(compactArch);
  }

  return parts.join(' • ') || 'Dữ kiện diễn biến trận đấu';
}

export function getContextGroundingBadgeInfo(ctx) {
  if (!ctx) return null;
  const source = String(ctx.resolution_source || '').toUpperCase();
  if (ctx.freeform_mode || source === 'FREEFORM_PROMPT') {
    return {
      tone: 'indigo',
      isMatchTelemetry: false,
      label: '✨ Chế độ Tự do (theo Prompt, 0 RAG)',
      buttonClass:
        'bg-indigo-500/15 hover:bg-indigo-500/20 text-indigo-200 asn-indigo border border-indigo-400/35',
    };
  }
  const isMatchTelemetry =
    source === 'LIVE_MATCH_TELEMETRY' || source === 'USER_INLINE_TIMELINE';

  if (isMatchTelemetry) {
    const summaryText = buildMatchTelemetryShortSummary(ctx);
    return {
      tone: 'emerald',
      isMatchTelemetry: true,
      label: `📊 Đã phân tích diễn biến thật: ${summaryText}`,
      buttonClass:
        'bg-emerald-500/15 hover:bg-emerald-500/20 text-emerald-300 asn-emerald border border-emerald-500/25',
    };
  }

  const ragCount =
    ctx.matched_rag_count > 0 ? ctx.matched_rag_count : ctx.resolved_facts_preview?.length || 0;
  return {
    tone: 'sky',
    isMatchTelemetry: false,
    label: `📚 Đã nạp ${ragCount} dữ kiện chuyên môn Local RAG (100% Offline Ready)`,
    buttonClass: 'bg-sky-500/10 hover:bg-sky-500/15 text-sky-300 asn-sky border border-sky-500/25',
  };
}

// =============================================================================
// Stage 4 — Query Understanding, NEEDS_INPUT gate, fixtures data & honest length
// =============================================================================

export const NEWSROOM_STAGE4_API = {
  resolveContext: '/api/admin/news/resolve-context',
  generateOutline: '/api/admin/news/generate-outline',
  generateFromPrompt: '/api/admin/news/generate-from-prompt',
  generateProgress: '/api/admin/news/generate-progress',
  rewriteSection: '/api/admin/news/rewrite-section',
  fixtures: '/api/admin/news/fixtures',
  fixturesSync: '/api/admin/news/fixtures/sync',
  fixturesStatus: '/api/admin/news/fixtures/status',
  fixturesImportCsv: '/api/admin/news/fixtures/import-csv',
};

export const QUERY_LOOKUP_INTENTS = [
  'NEXT_FIXTURE',
  'LAST_RESULT',
  'FIXTURE_LIST',
  'STANDINGS',
  'HEAD_TO_HEAD',
  'INJURY_NEWS',
  'TRANSFER_NEWS',
  'PLAYER_FORM',
];

export const QUERY_EDITORIAL_INTENTS = [
  'MATCH_RECAP',
  'TACTICAL_PREVIEW',
  'CLUB_STORY',
  'GENERAL_EDITORIAL',
  'DAILY_MATCHDAY',
  'TECHNIQUE_GUIDE',
  'GEAR_AND_HEALTH',
  'EVENT_PROMO',
];

export const QUERY_INTENT_OPTIONS = [...QUERY_LOOKUP_INTENTS, ...QUERY_EDITORIAL_INTENTS].map((id) => ({
  value: id,
  label: TOPIC_INTENT_LABELS[id] || id,
  group: QUERY_LOOKUP_INTENTS.includes(id) ? 'LOOKUP' : 'EDITORIAL',
}));

export const MISSING_FACT_LABELS = {
  team: 'Tên đội / CLB',
  opponent: 'Đối thủ',
  kickoff_vn: 'Ngày giờ thi đấu (giờ Việt Nam)',
  competition: 'Giải đấu',
  venue: 'Sân thi đấu',
  home_score: 'Tỉ số đội nhà',
  away_score: 'Tỉ số đội khách',
  score: 'Tỉ số trận đấu',
  fixtures: 'Danh sách trận đấu sắp tới',
  standings_rows: 'Bảng xếp hạng giải đấu',
  h2h_matches: 'Lịch sử đối đầu giữa hai đội',
  admin_supplied_facts: 'Dữ kiện do Ban biên tập cung cấp (chưa có nguồn số liệu tự động)',
};

export function describeMissingFact(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  return MISSING_FACT_LABELS[k] || k.replace(/_/g, ' ');
}

export const SUGGESTED_ACTION_IDS = ['SYNC_FIXTURES', 'MANUAL_FACTS', 'FALLBACK_TACTICAL'];

function pickFirstObject(...candidates) {
  for (const c of candidates) {
    if (c && typeof c === 'object' && !Array.isArray(c)) return c;
  }
  return null;
}

function pickFirstDefined(...candidates) {
  for (const c of candidates) {
    if (c !== undefined && c !== null) return c;
  }
  return undefined;
}

/**
 * Normalize the Stage 4 query understanding / answerability fields from any of:
 * resolve-context response, NEEDS_INPUT response, context_summary or context_packet.
 */
export function normalizeQueryUnderstanding(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const summary = pickFirstObject(raw.context_summary);
  const packet = pickFirstObject(raw.context_packet);
  const layers = [raw, summary, packet].filter(Boolean);
  const qu =
    pickFirstObject(
      raw.query_understanding,
      summary?.query_understanding,
      packet?.query_understanding
    ) || null;

  const fromLayers = (key) => pickFirstDefined(...layers.map((l) => l[key]));
  const slots = pickFirstObject(qu?.slots) || {};

  const intent = String(qu?.intent || fromLayers('topic_intent') || '').trim().toUpperCase();
  if (!qu && !intent) return null;

  const missingRaw = pickFirstDefined(qu?.missing_facts, fromLayers('missing_facts'));
  const requiredRaw = pickFirstDefined(qu?.required_facts, fromLayers('required_facts'));
  const actionsRaw = pickFirstDefined(qu?.suggested_actions, fromLayers('suggested_actions'));
  const freshness =
    pickFirstObject(qu?.data_freshness, ...layers.map((l) => l.data_freshness)) || {};
  const answerableRaw = pickFirstDefined(qu?.answerable, fromLayers('answerable'));
  const lsiRaw = pickFirstDefined(qu?.lsi_keywords, fromLayers('lsi_keywords'));
  const lookupFacts = pickFirstObject(qu?.lookup_facts, ...layers.map((l) => l.lookup_facts));
  const confidenceRaw = Number(pickFirstDefined(qu?.confidence, fromLayers('confidence')));

  return {
    intent,
    intent_group: String(
      qu?.intent_group || (QUERY_LOOKUP_INTENTS.includes(intent) ? 'LOOKUP' : 'EDITORIAL')
    ).toUpperCase(),
    team: String(slots.team ?? qu?.team ?? '').trim(),
    opponent: String(slots.opponent ?? qu?.opponent ?? '').trim(),
    competition: String(slots.competition ?? qu?.competition ?? '').trim(),
    time_scope: String(slots.time_scope ?? qu?.time_scope ?? '').trim(),
    temporal_focus: String(qu?.temporal_focus ?? fromLayers('temporal_focus') ?? '').trim(),
    asked_field: String(slots.asked_field ?? qu?.asked_field ?? '').trim(),
    is_question: Boolean(slots.is_question ?? qu?.is_question ?? false),
    seo_keyword: String(
      qu?.seo_keyword ?? fromLayers('effective_focus_keyword') ?? ''
    ).trim(),
    lsi_keywords: parseJsonStringArray(lsiRaw || []),
    confidence: Number.isFinite(confidenceRaw) ? confidenceRaw : null,
    required_facts: parseJsonStringArray(requiredRaw || []),
    missing_facts: parseJsonStringArray(missingRaw || []),
    answerable: answerableRaw === undefined ? null : Boolean(answerableRaw),
    data_freshness: {
      last_sync_at: freshness.last_sync_at || null,
      is_stale: Boolean(freshness.is_stale),
    },
    freshness_warning: String(fromLayers('freshness_warning') || qu?.freshness_warning || '').trim(),
    suggested_actions: parseJsonStringArray(actionsRaw || []),
    lookup_facts: lookupFacts,
  };
}

/** ✅ có dữ liệu / ❌ chưa có / ⚠️ cũ — honest data status for the "AI hiểu là…" card. */
export function getQueryDataStatus(qu) {
  if (!qu) return null;
  const syncedLabel = qu.data_freshness?.last_sync_at
    ? formatDateTime(qu.data_freshness.last_sync_at)
    : '';
  if (qu.answerable === false || qu.missing_facts.length > 0) {
    return {
      tone: 'red',
      icon: '❌',
      label: 'chưa có dữ liệu',
      detail: syncedLabel ? `Đồng bộ gần nhất: ${syncedLabel}` : 'Chưa từng đồng bộ',
      className: 'bg-rose-500/12 border-rose-500/30 text-rose-200 asn-rose',
    };
  }
  if (qu.data_freshness?.is_stale && qu.intent_group === 'LOOKUP') {
    return {
      tone: 'amber',
      icon: '⚠️',
      label: 'dữ liệu cũ',
      detail: syncedLabel ? `Đồng bộ gần nhất: ${syncedLabel}` : 'Chưa rõ thời điểm đồng bộ',
      className: 'bg-amber-500/12 border-amber-500/30 text-amber-200 asn-amber',
    };
  }
  return {
    tone: 'emerald',
    icon: '✅',
    label: 'có dữ liệu',
    detail: syncedLabel ? `Đồng bộ gần nhất: ${syncedLabel}` : '',
    className: 'bg-emerald-500/12 border-emerald-500/30 text-emerald-200 asn-emerald',
  };
}

export function generateNewsroomRequestId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `nr-${crypto.randomUUID()}`;
    }
  } catch {
    // fall through to timestamp id
  }
  return `nr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeGenerateProgress(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw.progress && typeof raw.progress === 'object' ? raw.progress : raw;
  const stage = String(p?.stage || '').trim().toUpperCase();
  if (!stage || stage === 'UNKNOWN') return null;

  const partialTitle = String(p?.partial_title ?? raw.partial_title ?? '').trim();
  const rawBullets = p?.partial_summary_bullets ?? raw.partial_summary_bullets ?? [];
  const partialSummaryBullets = Array.isArray(rawBullets)
    ? rawBullets.map((b) => String(b || '').trim()).filter(Boolean)
    : [];
  const rawSections = p?.partial_sections ?? raw.partial_sections ?? [];
  const partialSections = Array.isArray(rawSections)
    ? rawSections
        .map((sec) => {
          if (!sec || typeof sec !== 'object') return null;
          const heading = String(sec.heading || '').trim();
          const body = String(sec.body || '').trim();
          if (!heading && !body) return null;
          return { heading, body };
        })
        .filter(Boolean)
    : [];

  return {
    ...p,
    stage,
    section_index: Number(p?.section_index) || 0,
    total_sections: Number(p?.total_sections) || 0,
    partial_title: partialTitle,
    partial_summary_bullets: partialSummaryBullets,
    partial_sections: partialSections,
  };
}

/** Human Vietnamese label for GET /generate-progress/{request_id} payloads (contract C). */
export function formatGenerateProgressLabel(progress, elapsedSec = 0) {
  const p = progress && typeof progress === 'object' ? progress.progress || progress : null;
  const stage = String(p?.stage || '').toUpperCase();
  const total = Number(p?.total_sections) || 0;
  const rawIdx = Number(p?.section_index);
  const idx = Number.isFinite(rawIdx) ? rawIdx : 0;
  const elapsedTag = elapsedSec > 0 ? ` (${elapsedSec}s)` : '';
  if (stage === 'OUTLINE') return `Đang lập dàn ý…${elapsedTag}`;
  if (stage === 'SECTION') {
    const shown = total > 0 ? Math.min(total, Math.max(1, idx)) : Math.max(1, idx);
    return total > 0
      ? `Đang viết mục ${shown}/${total}…${elapsedTag}`
      : `Đang viết mục ${shown}…${elapsedTag}`;
  }
  if (stage === 'COURT_TIP') return `Đang viết mẹo ra sân…${elapsedTag}`;
  if (stage === 'AUDIT') return `Đang kiểm định…${elapsedTag}`;
  if (stage === 'DONE') return `Hoàn tất, đang hiển thị bản thảo…${elapsedTag}`;
  return `AI đang sinh bản thảo… ${elapsedSec}s`;
}

export const LENGTH_PRESET_MIN_WORDS = { short: 250, standard: 450, deep: 700 };
export const SECTION_MIN_WORDS = 90;
export const THIN_CONTENT_WORDS = 300;

function sectionBodyWords(section) {
  return countVietnameseWords(String(section?.body || ''));
}

export function countSectionBodiesWords(sections) {
  return (Array.isArray(sections) ? sections : []).reduce((sum, s) => sum + sectionBodyWords(s), 0);
}

/** 📏 {body_word_count}/{min_words} — honest length status (amber/red when short). */
export function computeLengthStatus(audit, draft, lengthPreset = 'standard') {
  const localBody = countSectionBodiesWords(draft?.sections);
  const bodyWords = audit?.body_word_count > 0 ? audit.body_word_count : localBody;
  const preset = String(audit?.length_preset || lengthPreset || 'standard');
  const minWords =
    audit?.min_words > 0 ? audit.min_words : LENGTH_PRESET_MIN_WORDS[preset] || LENGTH_PRESET_MIN_WORDS.standard;
  const pct = minWords > 0 ? Math.min(100, Math.round((bodyWords / minWords) * 100)) : 100;
  const tone = bodyWords >= minWords ? 'emerald' : bodyWords >= THIN_CONTENT_WORDS ? 'amber' : 'red';
  const shortSections = (Array.isArray(draft?.sections) ? draft.sections : [])
    .map((s, i) => ({ section_index: i, word_count: sectionBodyWords(s) }))
    .filter((s) => s.word_count < SECTION_MIN_WORDS);
  return {
    bodyWords,
    minWords,
    pct,
    tone,
    isShort: bodyWords < minWords,
    shortSectionCount: Math.max(shortSections.length, audit?.short_sections?.length || 0),
    barClass: tone === 'emerald' ? 'bg-emerald-500' : tone === 'amber' ? 'bg-amber-400' : 'bg-red-500',
    textClass:
      tone === 'emerald'
        ? 'text-emerald-300 asn-emerald'
        : tone === 'amber'
          ? 'text-amber-300 asn-amber'
          : 'text-red-300 asn-rose',
  };
}

export function normalizeShortSectionsList(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .map((item) => {
      if (typeof item === 'number') return { section_index: item, word_count: null };
      if (item && typeof item === 'object' && Number.isFinite(Number(item.section_index))) {
        return {
          section_index: Number(item.section_index),
          word_count: Number.isFinite(Number(item.word_count)) ? Number(item.word_count) : null,
          paragraph_count: Number(item.paragraph_count) || 0,
          sentence_count: Number(item.sentence_count) || 0,
        };
      }
      return null;
    })
    .filter(Boolean);
}

/**
 * Pick the shortest H2 sections to lengthen one by one (max 3 per click).
 * Never touches sapo / title / cover — only section bodies are returned as targets.
 */
export function pickSectionsToExtend(sections, { audit = null, minWords = 450, maxSections = 3 } = {}) {
  const list = (Array.isArray(sections) ? sections : [])
    .map((s, i) => ({
      index: i,
      words: sectionBodyWords(s),
      hasContent: Boolean(String(s?.heading || '').trim() || String(s?.body || '').trim()),
    }))
    .filter((s) => s.hasContent);
  if (list.length === 0) return [];
  const flagged = new Set((audit?.short_sections || []).map((s) => s.section_index));
  const sorted = [...list].sort((a, b) => {
    const fa = flagged.has(a.index) ? 0 : 1;
    const fb = flagged.has(b.index) ? 0 : 1;
    return fa - fb || a.words - b.words;
  });
  const total = list.reduce((sum, s) => sum + s.words, 0);
  const targetPerSection = 150;
  const picked = [];
  let projected = total;
  for (const s of sorted) {
    if (picked.length >= maxSections) break;
    const needsSectionFix = s.words < SECTION_MIN_WORDS || flagged.has(s.index);
    const needsTotal = projected < minWords && s.words < targetPerSection + 20;
    if (!needsSectionFix && !needsTotal) continue;
    picked.push(s.index);
    projected += Math.max(0, targetPerSection - s.words);
  }
  return picked;
}

export function buildExtendSectionInstruction(currentWords, targetWords = 150) {
  return (
    `Viết dài thêm riêng mục này lên khoảng ${targetWords} từ (120–170 từ), chia 2–3 đoạn rõ ràng. ` +
    `Hiện mục chỉ có ${currentWords} từ. Giữ nguyên dữ kiện đã khóa, không bịa tỉ số hay thành tích, ` +
    'không chép lại câu Sapo và không lặp ý của các mục khác.'
  );
}

export const STAGE4_ISSUE_META = {
  THIN_CONTENT_BODY: { label: 'Thân bài quá mỏng (dưới 300 từ)', tone: 'red', rewrite: true },
  BELOW_MIN_WORDS: { label: 'Chưa đạt độ dài tối thiểu', tone: 'amber', rewrite: true },
  SHORT_SECTION: { label: 'Mục H2 quá ngắn', tone: 'amber', rewrite: true },
  DUPLICATE_SENTENCE: { label: 'Câu trùng lặp', tone: 'amber', rewrite: false },
  WRONG_GOAL_ROLE: { label: 'Sai vai trò bàn thắng', tone: 'red', rewrite: false },
  POSSESSION_DIRECTION: { label: 'Sai chiều cầm bóng', tone: 'red', rewrite: false },
  FABRICATED_ACHIEVEMENT: { label: 'Thành tích không có trong dữ kiện', tone: 'amber', rewrite: false },
  LOOKUP_MISSING_ASKED_FIELD: { label: 'Bài chưa nêu thông tin được hỏi', tone: 'red', rewrite: true },
};

export function classifyStage4Issue(issue) {
  if (!issue) return '';
  const sub = String(issue.sub_type || '').trim().toUpperCase();
  if (STAGE4_ISSUE_META[sub]) return sub;
  if (/THIN/.test(sub)) return 'THIN_CONTENT_BODY';
  if (/MIN_WORDS/.test(sub)) return 'BELOW_MIN_WORDS';
  if (/SHORT_SECTION/.test(sub)) return 'SHORT_SECTION';
  if (/DUPLICATE/.test(sub)) return 'DUPLICATE_SENTENCE';
  if (/GOAL_ROLE/.test(sub)) return 'WRONG_GOAL_ROLE';
  if (/POSSESSION/.test(sub)) return 'POSSESSION_DIRECTION';
  if (/FABRICAT/.test(sub)) return 'FABRICATED_ACHIEVEMENT';
  if (/ASKED_FIELD/.test(sub)) return 'LOOKUP_MISSING_ASKED_FIELD';
  return '';
}

export function formatFixtureKickoff(value) {
  if (!value) return '—';
  return formatDateTime(value);
}

export const FIXTURES_CSV_COLUMNS = [
  'competition',
  'home_team',
  'away_team',
  'kickoff_vn',
  'home_score',
  'away_score',
  'venue',
];

/** Client-side sample CSV (no network) for the fixtures import form. */
export function buildSampleFixturesCsv() {
  const rows = [
    FIXTURES_CSV_COLUMNS.join(','),
    'Premier League,Liverpool,Chelsea,2026-12-20T22:00:00+07:00,,,Anfield',
    'V-League 1,Hà Nội FC,Hoàng Anh Gia Lai,2026-12-21T19:15:00+07:00,,,Sân Hàng Đẫy',
    'La Liga,Real Madrid,Barcelona,2026-12-14T03:00:00+07:00,2,1,Santiago Bernabéu',
  ];
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

export function downloadTextFile(filename, content, mime = 'text/csv;charset=utf-8') {
  try {
    const blob = new Blob([content], { type: mime });
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 1500);
    return true;
  } catch {
    return false;
  }
}

export function normalizeFixture(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: raw.id ?? `fx-${idx}`,
    competition: String(raw.competition || '').trim(),
    sport_type: String(raw.sport_type || 'Bóng đá').trim(),
    home_team: String(raw.home_team || '').trim(),
    away_team: String(raw.away_team || '').trim(),
    kickoff_vn: raw.kickoff_vn || null,
    status: String(raw.status || 'UPCOMING').toUpperCase(),
    home_score: raw.home_score ?? null,
    away_score: raw.away_score ?? null,
    venue: String(raw.venue || '').trim(),
    data_source: String(raw.data_source || '').toUpperCase(),
    synced_at: raw.synced_at || null,
    is_stale: Boolean(raw.is_stale),
  };
}

export const FIXTURE_DATA_SOURCE_LABELS = {
  SYNC_SCOREBOARD: 'Đồng bộ tự động',
  ADMIN_MANUAL: 'Nhập tay',
  ADMIN_CSV: 'Import CSV',
};

export function describeFixtureSyncError(lastError) {
  const e = String(lastError || '').trim();
  if (!e) return '';
  if (/403/.test(e)) return 'Nguồn đồng bộ đang từ chối truy cập (HTTP 403) — dùng nhập tay/CSV.';
  if (/OFFLINE/i.test(e)) return 'Đang ở chế độ offline — dữ liệu cũ vẫn được giữ nguyên, có thể nhập tay/CSV.';
  if (/TIMEOUT/i.test(e)) return 'Nguồn đồng bộ phản hồi quá chậm — dữ liệu cũ vẫn được giữ nguyên.';
  return `Lần đồng bộ gần nhất gặp lỗi: ${e}`;
}
