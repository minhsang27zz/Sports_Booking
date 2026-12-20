import React, { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Database,
  Link2,
  Image as ImageIcon,
  Upload,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  X,
  Search,
  Trophy,
  BookOpen,
  Flame,
  Calendar,
  ExternalLink,
  Check,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import {
  AI_GENERATION_TIMEOUT_MS,
  DEFAULT_AUTHOR_LABEL,
  CORE_FIVE_SPORTS,
  EDITORIAL_CATEGORIES,
  EDITORIAL_ANGLE_OPTIONS,
  COVER_TEMPLATES,
  SPORT_META,
  EVENT_TYPE_META,
  STATUS_META,
  ORIGIN_META,
  NEWSROOM_DRAFT_STORAGE_KEY,
  getAdminAuthHeaders,
  extractApiError,
  stripVietnameseAccents,
  resolveNewsCoverFallback,
  resolveNewsThumbnailUrl,
  normalizeArticle,
  parseSectionsFromMarkdown,
  parseLockedFactsToArray,
  formatLockedFactsToText,
  summarizeLockedFactsPill,
  summaryBulletsToSapoText,
  sapoTextToSummaryBullets,
  countDraftWords,
  isValidInternalUrl,
  getDefaultCtaForSport,
  normalizeTypoCorrections,
  applyTypoCorrectionsToText,
  isLongSentenceIssue,
  normalizeAuditResult,
  recomputeAuditSummaryAfterLocalFilter,
  resolveIssueCategory,
  applyAuditIssueFix,
  applyBulkClearFixes,
  isIssueAutoFixable,
  toDatetimeLocalValue,
  fromDatetimeLocalValue,
  TOPIC_INTENT_LABELS,
  RESOLUTION_SOURCE_META,
  NEWSROOM_STAGE4_API,
  QUERY_INTENT_OPTIONS,
  FIXTURE_LEAGUE_SUGGESTIONS,
  STAGE4_ISSUE_META,
  normalizeContextSummary,
  normalizeQueryUnderstanding,
  getQueryDataStatus,
  describeMissingFact,
  generateNewsroomRequestId,
  normalizeGenerateProgress,
  formatGenerateProgressLabel,
  computeLengthStatus,
  pickSectionsToExtend,
  buildExtendSectionInstruction,
  classifyStage4Issue,
  getIssueSectionIndex,
  countVietnameseWords,
  toVietnamIsoOffset,
  describeFixtureSyncError,
  getContextGroundingBadgeInfo,
  buildStage3AuditContextFields,
} from './newsroomShared';
import HybridSectionEditor, { ZenInlineIssueStrip } from './HybridSectionEditor';
import NewsroomPreviewModal from './NewsroomPreviewModal';

const MAX_COVER_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_UNDO_STACK = 25;

const QUICK_SUGGESTIONS = [
  {
    id: 'match_recap',
    label: '⚽ Tóm tắt diễn biến trận đấu',
    highlightChip: true,
    sport_type: 'Bóng đá',
    category: 'Chiến thuật & Luật chơi',
    tone: 'magazine',
    prompt:
      "Tóm tắt diễn biến Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', Chelsea cầm bóng 57% | nhấn mạnh khả năng thoát pressing",
  },
  {
    id: 'football_today',
    label: '📅 Bóng đá hôm nay',
    highlightChip: true,
    sport_type: 'Bóng đá',
    category: 'Sự kiện SPORTY',
    tone: 'magazine',
    prompt: 'Bóng đá hôm nay',
  },
  {
    id: 'tactical_preview',
    label: '🎯 Nhận định đại chiến',
    highlightChip: true,
    sport_type: 'Bóng đá',
    category: 'Chiến thuật & Luật chơi',
    tone: 'magazine',
    prompt:
      'Nhận định chiến thuật Arsenal vs Manchester City: so sánh cách thoát pressing, khai thác hành lang trong (Half-Space) và điểm nóng trung tuyến',
  },
  {
    id: 'pickleball_guide',
    label: '🏓 Luật & Kỹ thuật Pickleball',
    highlightChip: true,
    sport_type: 'Pickleball',
    category: 'Cẩm nang kỹ thuật',
    tone: 'beginner',
    prompt:
      'Luật Kitchen 2.13m Pickleball, quy tắc hai nhịp nảy và chiến thuật Third Shot Drop cho người mới ra sân',
  },
  {
    id: 'badminton_gear',
    label: '🏸 Chọn vợt Cầu lông',
    highlightChip: true,
    sport_type: 'Cầu lông',
    category: 'Dụng cụ & Sân bãi',
    tone: 'beginner',
    prompt:
      'Cách chọn vợt Cầu lông 4U/5U, mức căng cước 9.0–11.5kg và giày bám thảm PVC BWF cho người chơi phong trào',
  },
  {
    id: 'tennis_health',
    label: '🎾 Tennis & Chống chấn thương',
    highlightChip: true,
    sport_type: 'Tennis',
    category: 'Dinh dưỡng & Thể lực',
    tone: 'magazine',
    prompt:
      'Phòng tránh hội chứng Tennis Elbow, chọn dây Multifilament êm tay và khởi động khớp vai trên sân cứng Acrylic',
  },
  {
    id: 'basketball_3x3',
    label: '🏀 Bóng rổ 3x3 FIBA',
    highlightChip: true,
    sport_type: 'Bóng rổ',
    category: 'Chiến thuật & Luật chơi',
    tone: 'magazine',
    prompt:
      'Luật Bóng rổ 3x3 FIBA: đồng hồ 12 giây, chiến thuật Pick and Roll và kỹ thuật tiếp đất an toàn bảo vệ cổ chân',
  },
  {
    id: 'dtvn_2027',
    label: '🇻🇳 ĐTVN hướng tới 2027',
    highlightChip: true,
    sport_type: 'Bóng đá',
    category: 'Nhịp đập cộng đồng',
    tone: 'magazine',
    prompt:
      'Đội tuyển Việt Nam hướng tới 2027: lộ trình phát triển, thế hệ cầu thủ trẻ kế cận và kỳ vọng người hâm mộ',
  },
  {
    id: 'club_story_identity',
    label: '🔴 Câu chuyện & Bản sắc CLB',
    highlightChip: true,
    sport_type: 'Bóng đá',
    category: 'Nhịp đập cộng đồng',
    tone: 'magazine',
    prompt:
      'Hành trình và bản sắc của Manchester United: ký ức Old Trafford, truyền thống Quỷ Đỏ và niềm tự hào người hâm mộ',
  },
  {
    id: 'football_7v7_tactics',
    label: '⚡ Chiến thuật sân 7 phủi',
    highlightChip: true,
    sport_type: 'Bóng đá',
    category: 'Chiến thuật & Luật chơi',
    tone: 'magazine',
    prompt:
      'Chiến thuật bóng đá sân 7 phủi: vận hành sơ đồ 2-3-1, thoát pressing tầm cao và chuyển trạng thái phản công nhanh',
  },
  {
    id: 'pickleball_doubles',
    label: '🏓 Đánh đôi Pickleball hiệu quả',
    highlightChip: true,
    sport_type: 'Pickleball',
    category: 'Chiến thuật & Luật chơi',
    tone: 'beginner',
    prompt:
      'Chiến thuật đánh đôi Pickleball hiệu quả: chiếm lĩnh vạch Kitchen, phối hợp bọc lót giữa sân và cú Dink kiên nhẫn',
  },
  {
    id: 'badminton_footwork_smash',
    label: '🏸 Bộ pháp & Đập cầu Cầu lông',
    highlightChip: true,
    sport_type: 'Cầu lông',
    category: 'Cẩm nang kỹ thuật',
    tone: 'beginner',
    prompt:
      'Bộ pháp di chuyển 4 góc sân và kỹ thuật đập cầu uy lực trong Cầu lông cho người chơi phong trào',
  },
  {
    id: 'warmup_cramp_prevention',
    label: '🏃 Khởi động & Chống chuột rút',
    highlightChip: true,
    sport_type: 'Thể thao chung',
    category: 'Dinh dưỡng & Thể lực',
    tone: 'beginner',
    prompt:
      'Quy trình khởi động 10 phút trước khi ra sân, bù nước điện giải và cách phòng tránh chuột rút khi vận động cường độ cao',
  },
  {
    id: 'tournament',
    label: 'Giải đấu / Sự kiện',
    category: 'Sự kiện SPORTY',
    tone: 'hype',
    prompt:
      'Viết bài tin tức chuẩn Google News giới thiệu giải đấu phong trào SPORTY sắp khởi tranh, nêu rõ 5W1H (thời gian, địa điểm, thể thức, cơ cấu giải thưởng, cách đăng ký) và giữ nguyên dữ kiện thật khóa từ DB.',
  },
  {
    id: 'opening',
    label: 'Khai trương / Ưu đãi',
    category: 'Sự kiện SPORTY',
    tone: 'magazine',
    prompt:
      'Viết bài tin tức chuẩn Google News giới thiệu lễ khai trương cụm sân thể thao có mái che chuẩn thi đấu mới tại SPORTY, nhấn mạnh cơ sở vật chất mặt sân, ưu đãi giờ vàng và giải giao lưu đôi nam nữ.',
  },
  {
    id: 'technique',
    label: 'Cẩm nang kỹ thuật',
    category: 'Cẩm nang kỹ thuật',
    tone: 'beginner',
    prompt:
      'Viết bài cẩm nang kỹ thuật thể thao chuẩn Google News dễ áp dụng ngay trên sân cho người chơi phong trào, phân tích 3 lỗi thường gặp, cách khắc phục theo từng bước và mẹo khởi động phòng tránh chấn thương.',
  },
  {
    id: 'gear_court',
    label: 'Dụng cụ & Sân bãi',
    category: 'Dụng cụ & Sân bãi',
    tone: 'beginner',
    prompt:
      'Chọn dụng cụ và sân bãi: so sánh thông số giảm chấn, độ bám đế phù hợp mặt sân phong trào và mẹo bảo quản bền bỉ',
  },
  {
    id: 'nutrition_fitness',
    label: 'Dinh dưỡng & Thể lực',
    category: 'Dinh dưỡng & Thể lực',
    tone: 'beginner',
    prompt:
      'Dinh dưỡng trước giờ ra sân, bù điện giải chống chuột rút và quy trình khởi động 10 phút phòng tránh chấn thương cho người chơi phong trào',
  },
  {
    id: 'community_pulse',
    label: 'Nhịp đập cộng đồng',
    category: 'Nhịp đập cộng đồng',
    tone: 'hype',
    prompt:
      'Nhịp đập cộng đồng SPORTY: tổng kết sàn cáp kèo cuối tuần, giải giao lưu câu lạc bộ và sự kiện nổi bật trên sân',
  },
];

const HIGHLIGHT_QUICK_SUGGESTIONS = QUICK_SUGGESTIONS.filter((item) => item.highlightChip);
const CATEGORY_QUICK_SUGGESTIONS = QUICK_SUGGESTIONS.filter((item) => !item.highlightChip);
const INITIAL_VISIBLE_HIGHLIGHT_CHIPS = 7;

const COVER_POPOVER_OPTIONS = [
  { id: 'AUTO', label: '🔄 Tự xoay vòng', desc: 'Tự động luân phiên 6 mẫu Pillow CPU' },
  ...COVER_TEMPLATES.map((t) => ({ id: t.id, label: t.label, desc: t.desc })),
];

const INITIAL_DRAFT = {
  prompt: '',
  focus_keyword: '',
  tone: 'magazine',
  length_preset: 'standard',
  title: '',
  sport_type: 'Pickleball',
  category: 'Sự kiện SPORTY',
  author_label: DEFAULT_AUTHOR_LABEL,
  linked_entity_ref: '',
  locked_facts_text: '',
  topic_intent: '',
  editorial_angle: '',
  freeform_mode: false,
  deep_reasoning: false,
  allow_score_claims: undefined,
  mandatory_points: [],
  must_include: '',
  avoid_points: '',
  match_facts: null,
  sapo_text: '',
  summary_bullets: [],
  sections: [
    { heading: '', body: '' },
    { heading: '', body: '' },
  ],
  court_tip: '',
  cta_label: '',
  cta_url: '',
  thumbnail_url: '',
  cover_mode: 'pillow',
  cover_template: 'AUTO',
  origin_type: 'ADMIN_MANUAL',
  ai_model_used: '',
  is_pinned: false,
  expires_at_local: '',
  publish_action: 'PUBLISH_NOW',
  scheduled_at_local: '',
};

function buildDraftFromArticle(article) {
  const bullets = Array.isArray(article.summary_bullets)
    ? article.summary_bullets.map((b) => String(b || '').trim()).filter(Boolean)
    : [];
  const sapoText = article.sapo
    ? String(article.sapo).trim()
    : summaryBulletsToSapoText(bullets);

  let sections = Array.isArray(article.sections) ? article.sections.map((s) => ({ ...s })) : [];
  if (sections.length === 0 && article.digest_content) {
    sections = parseSectionsFromMarkdown(article.digest_content);
  }
  if (sections.length === 0) {
    sections = [{ heading: '', body: '' }];
  }

  const tpl = String(article.cover_template || '').trim();
  const isCustomUpload = tpl === 'custom_upload';

  return {
    ...INITIAL_DRAFT,
    title: article.title || '',
    focus_keyword: article.focus_keyword || '',
    sport_type: article.sport_type || 'Pickleball',
    category: article.category || 'Sự kiện SPORTY',
    author_label: article.author_label || DEFAULT_AUTHOR_LABEL,
    linked_entity_ref: article.linked_entity_ref || '',
    locked_facts_text: formatLockedFactsToText(article.fact_brief),
    topic_intent: article.topic_intent || '',
    editorial_angle: article.editorial_angle || '',
    freeform_mode: Boolean(article.freeform_mode),
    deep_reasoning: Boolean(article.deep_reasoning),
    allow_score_claims: article.allow_score_claims,
    mandatory_points: Array.isArray(article.mandatory_points) ? article.mandatory_points : [],
    match_facts: article.match_facts || null,
    sapo_text: sapoText,
    summary_bullets: bullets.length > 0 ? bullets : sapoTextToSummaryBullets(sapoText),
    sections,
    court_tip: article.court_tip || article.practical_tip || '',
    cta_label: article.cta_label || '',
    cta_url: article.cta_url || '',
    thumbnail_url: article.thumbnail_url || '',
    cover_mode: isCustomUpload ? 'upload' : 'pillow',
    cover_template: tpl && !isCustomUpload ? tpl : 'AUTO',
    origin_type: article.origin_type || 'ADMIN_MANUAL',
    ai_model_used: article.ai_model_used || '',
    is_pinned: Boolean(article.is_pinned),
    expires_at_local: toDatetimeLocalValue(article.expires_at),
    publish_action:
      article.status === 'SCHEDULED'
        ? 'SCHEDULE'
        : article.status === 'DRAFT'
          ? 'SAVE_DRAFT'
          : 'PUBLISH_NOW',
    scheduled_at_local: toDatetimeLocalValue(article.scheduled_publish_at),
  };
}

function loadSavedDraftFromStorage() {
  try {
    const raw = localStorage.getItem(NEWSROOM_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const bullets = Array.isArray(parsed.summary_bullets)
      ? parsed.summary_bullets.map((b) => String(b || '').trim()).filter(Boolean)
      : [];
    const sapoText =
      typeof parsed.sapo_text === 'string'
        ? parsed.sapo_text
        : summaryBulletsToSapoText(bullets);
    const sections =
      Array.isArray(parsed.sections) && parsed.sections.length > 0
        ? parsed.sections.map((s) => ({ heading: String(s?.heading || ''), body: String(s?.body || '') }))
        : [{ heading: '', body: '' }, { heading: '', body: '' }];
    return {
      ...INITIAL_DRAFT,
      ...parsed,
      freeform_mode: Boolean(parsed.freeform_mode),
      deep_reasoning: Boolean(parsed.deep_reasoning),
      sapo_text: sapoText,
      summary_bullets: sapoText ? sapoTextToSummaryBullets(sapoText) : bullets,
      sections,
    };
  } catch {
    return null;
  }
}

function normalizeOutlineDraftFromResponse(data, fallbackDraft) {
  const rawOutline = Array.isArray(data?.outline) ? data.outline : [];
  const normalizedOutline = rawOutline
    .map((item) => {
      if (typeof item === 'string') {
        const heading = item.trim();
        return heading ? { heading, key_points: [] } : null;
      }
      if (!item || typeof item !== 'object') return null;
      const heading = String(item.heading || item.title || '').trim();
      const rawPoints = Array.isArray(item.key_points)
        ? item.key_points
        : Array.isArray(item.keyPoints)
          ? item.keyPoints
          : [];
      const keyPoints = rawPoints.map((p) => String(p || '').trim()).filter(Boolean);
      if (!heading && keyPoints.length === 0) return null;
      return { heading, key_points: keyPoints };
    })
    .filter(Boolean)
    .slice(0, 6);

  while (normalizedOutline.length < 2) {
    normalizedOutline.push({ heading: '', key_points: [] });
  }

  const rawBullets = Array.isArray(data?.summary_bullets) ? data.summary_bullets : [];
  const bullets = rawBullets.map((b) => String(b || '').trim()).filter(Boolean).slice(0, 3);
  while (bullets.length < 3) {
    bullets.push('');
  }

  const aiModelUsed = String(data?.ai_model_used || '').trim();
  return {
    title: String(data?.title || fallbackDraft?.title || '').trim(),
    summary_bullets: bullets,
    outline: normalizedOutline,
    ai_model_used: aiModelUsed,
    used_fallback: Boolean(data?.used_fallback || aiModelUsed === 'deterministic-editorial-fallback'),
    sport_type: String(data?.sport_type || fallbackDraft?.sport_type || '').trim(),
    category: String(data?.category || fallbackDraft?.category || '').trim(),
    topic_intent: String(data?.topic_intent || fallbackDraft?.topic_intent || '').trim(),
    focus_keyword: String(
      data?.effective_focus_keyword || data?.focus_keyword || fallbackDraft?.focus_keyword || ''
    ).trim(),
    elapsed_ms: Number(data?.elapsed_ms) || 0,
  };
}

function ContextPickerModal({
  open,
  events = [],
  weeklyDigest = null,
  topics = [],
  loading = false,
  onRefresh,
  onPickEvent,
  onPickTopic,
  onClose,
}) {
  const [tab, setTab] = useState('events');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  const qNorm = stripVietnameseAccents(query);

  const allEvents = useMemo(() => {
    const list = [...events];
    if (weeklyDigest) list.push(weeklyDigest);
    if (!qNorm) return list;
    return list.filter((ev) =>
      stripVietnameseAccents(
        `${ev.title} ${ev.sport_type} ${ev.category} ${ev.subtitle} ${(ev.fact_bullets || []).join(' ')}`
      ).includes(qNorm)
    );
  }, [events, weeklyDigest, qNorm]);

  const filteredTopics = useMemo(() => {
    if (!qNorm) return topics;
    return topics.filter((t) =>
      stripVietnameseAccents(
        `${t.topic_title} ${t.sport_type} ${t.category} ${t.verified_facts}`
      ).includes(qNorm)
    );
  }, [topics, qNorm]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="admin-sports-news-panel fixed inset-0 z-[9999] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Nạp dữ liệu thật từ CSDL SPORTY"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="w-full max-w-4xl max-h-[86vh] rounded-2xl bg-[#0b121e] border border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 bg-[#0c1320] border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Database size={16} className="text-amber-400 shrink-0" />
            <h2 className="text-sm sm:text-base font-bold text-slate-100 sporty-vi-heading m-0">
              Dữ liệu thật từ CSDL SPORTY
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => onRefresh?.()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin text-emerald-400' : 'text-slate-400'} />
              <span>Làm mới DB</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer border-0"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="px-5 py-3 bg-[#090f1a] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="inline-flex items-center gap-1.5 p-1 rounded-xl bg-[#070c14] border border-slate-800">
            <button
              type="button"
              onClick={() => setTab('events')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                tab === 'events'
                  ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 asn-emerald'
                  : 'border border-transparent text-slate-400 asn-muted hover:text-slate-200 bg-transparent'
              }`}
            >
              <Trophy size={13} />
              <span>Sự kiện &amp; Giải đấu ({events.length + (weeklyDigest ? 1 : 0)})</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('topics')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                tab === 'topics'
                  ? 'bg-slate-800 border border-slate-700 text-slate-100'
                  : 'border border-transparent text-slate-400 asn-muted hover:text-slate-200 bg-transparent'
              }`}
            >
              <BookOpen size={13} />
              <span>Chủ đề ({topics.length})</span>
            </button>
          </div>

          <div className="relative min-w-[230px] flex-1 sm:flex-initial">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Tìm giải đấu, ưu đãi, chủ đề..."
              className="w-full rounded-lg bg-[#0f1726] border border-slate-800 focus:border-slate-600 pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-2.5 [scrollbar-width:thin]">
          {loading ? (
            <div className="py-12 text-center text-xs text-slate-400 asn-muted">
              <Loader2 size={18} className="inline animate-spin text-emerald-400 mr-2" />
              Đang nạp dữ kiện sống từ CSDL SPORTY...
            </div>
          ) : tab === 'events' ? (
            allEvents.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400 asn-muted">
                Không tìm thấy sự kiện nội bộ nào khớp từ khóa.
              </div>
            ) : (
              allEvents.map((ev) => {
                const etMeta = EVENT_TYPE_META[ev.event_type] || EVENT_TYPE_META.TOURNAMENT;
                const spMeta = SPORT_META[ev.sport_type] || SPORT_META['Thể thao chung'];
                return (
                  <div
                    key={ev.event_key}
                    className="rounded-xl bg-[#0f1726] border border-slate-800 hover:border-slate-700 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${etMeta.badgeClass}`}>
                          {etMeta.label}
                        </span>
                        <span className={`px-2 py-0.5 rounded-md border text-[10px] font-medium ${spMeta.badge}`}>
                          {spMeta.icon} {ev.sport_type}
                        </span>
                        {ev.cta_url && (
                          <span className="font-mono text-[10px] text-slate-400 asn-muted">{ev.cta_url}</span>
                        )}
                      </div>
                      <div className="text-sm font-bold text-slate-100 sporty-vi-heading">{ev.title}</div>
                      {ev.fact_bullets?.length > 0 && (
                        <div className="text-xs text-amber-300/90 asn-amber line-clamp-2">
                          🔒 {ev.fact_bullets.join(' • ')}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onPickEvent?.(ev);
                        onClose?.();
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 asn-dark-ink text-xs font-bold shadow-md shadow-amber-500/20 transition shrink-0 cursor-pointer border-0"
                    >
                      <Check size={13} className="text-slate-950 asn-dark-ink" />
                      <span className="text-slate-950 asn-dark-ink">Khóa dữ liệu</span>
                    </button>
                  </div>
                );
              })
            )
          ) : filteredTopics.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400 asn-muted">
              Không tìm thấy chủ đề nào khớp từ khóa.
            </div>
          ) : (
            filteredTopics.map((topic) => {
              const spMeta = SPORT_META[topic.sport_type] || SPORT_META['Thể thao chung'];
              return (
                <div
                  key={topic.id}
                  className="rounded-xl bg-[#0f1726] border border-slate-800 hover:border-slate-700 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`px-2 py-0.5 rounded-md border text-[10px] font-medium ${spMeta.badge}`}>
                        {spMeta.icon} {topic.sport_type}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-[10px] font-medium text-slate-300">
                        {topic.category}
                      </span>
                    </div>
                    <div className="text-sm font-bold text-slate-100 sporty-vi-heading">
                      {topic.topic_title}
                    </div>
                    {topic.verified_facts && (
                      <div className="text-xs text-amber-300/90 asn-amber line-clamp-2 whitespace-pre-line">
                        🔒 {topic.verified_facts}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onPickTopic?.(topic);
                      onClose?.();
                    }}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#131d2e] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    <Flame size={13} className="text-emerald-400" />
                    <span>Nạp chủ đề</span>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

function PrePublishErrorGuardModal({
  open,
  redErrors = [],
  onFixAllRed,
  onForcePublish,
  onClose,
}) {
  useEffect(() => {
    if (!open) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const hasAutoFixableRed = redErrors.some(isIssueAutoFixable);

  return createPortal(
    <div
      className="admin-sports-news-panel fixed inset-0 z-[9999] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Cảnh báo lỗi trước khi xuất bản"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-[#0b121e] border border-red-500/35 shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 bg-red-950/35 border-b border-red-500/25 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} className="text-red-400 shrink-0" />
            <h3 className="text-sm font-bold text-slate-100 sporty-vi-heading m-0">
              Còn {redErrors.length} lỗi chính tả / số liệu trước khi đăng
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="p-1 rounded-lg hover:bg-white/10 text-slate-400 cursor-pointer bg-transparent border-0"
          >
            <X size={15} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-slate-300 leading-relaxed m-0">
            Hệ thống kiểm định Google News phát hiện lỗi chính tả hoặc sai lệch số liệu. Bạn có muốn sửa nhanh tự động trước khi xuất bản không?
          </p>

          <div className="max-h-48 overflow-y-auto space-y-2 pr-1 [scrollbar-width:thin]">
            {redErrors.map((err) => (
              <div
                key={err.issue_id || err.id}
                className="rounded-lg bg-red-950/35 border border-red-500/25 px-3 py-2 text-xs text-red-200 asn-rose space-y-0.5"
              >
                <div className="font-medium flex items-start gap-1.5">
                  <XCircle size={13} className="text-red-400 shrink-0 mt-0.5" />
                  <span>{err.reason || err.message || err.badge_label}</span>
                </div>
                {err.exact_text && err.suggestion_text && (
                  <div className="text-[11px] font-mono text-emerald-300 asn-emerald pl-5">
                    &ldquo;{err.exact_text}&rdquo; → &ldquo;{err.suggestion_text}&rdquo;
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 rounded-lg bg-[#131d2e] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-300 cursor-pointer"
            >
              Quay lại
            </button>
            <button
              type="button"
              onClick={onForcePublish}
              className="px-3.5 py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 asn-amber text-xs font-semibold cursor-pointer"
            >
              Vẫn đăng bài
            </button>
            {hasAutoFixableRed && (
              <button
                type="button"
                onClick={onFixAllRed}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 asn-dark-ink text-xs font-bold shadow-md shadow-emerald-500/20 transition cursor-pointer border-0"
              >
                <span className="text-slate-950 asn-dark-ink">Sửa nhanh tất cả</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default function NewsroomComposerTab({
  internalEvents = [],
  weeklyDigest = null,
  topics = [],
  loadingEvents = false,
  onRefreshEvents,
  defaultModel = 'sporty-editorial-writer:latest',
  editingArticle = null,
  onCancelEditing,
  prefillDraft = null,
  onClearPrefill,
  onArticleCreated,
  onCoverUpdated,
  notify,
}) {
  const [draft, setDraft] = useState(() => loadSavedDraftFromStorage() || INITIAL_DRAFT);
  const [undoStack, setUndoStack] = useState([]);
  const [audit, setAudit] = useState(null);
  const [typoCorrections, setTypoCorrections] = useState([]);
  const [editorialMode, setEditorialMode] = useState('');
  const [internalTodayContext, setInternalTodayContext] = useState(null);
  const [contextSummary, setContextSummary] = useState(null);
  const [contextDrawerOpen, setContextDrawerOpen] = useState(false);
  const [resolvingContext, setResolvingContext] = useState(false);
  const [queryUnderstanding, setQueryUnderstanding] = useState(null);
  const [queryOverrides, setQueryOverrides] = useState({ intent: '', team: '', keyword: '' });
  const [needsInputState, setNeedsInputState] = useState(null);
  const [quickFactsOpen, setQuickFactsOpen] = useState(false);
  const [syncingQuickFixtures, setSyncingQuickFixtures] = useState(false);
  const [manualFactsForm, setManualFactsForm] = useState({
    opponent: '',
    kickoff_local: '',
    competition: '',
    notes: '',
  });
  const [generateProgress, setGenerateProgress] = useState(null);
  const [generateElapsedSec, setGenerateElapsedSec] = useState(0);
  const [extendingArticle, setExtendingArticle] = useState(false);
  const [extendProgressText, setExtendProgressText] = useState('');
  const [flashField, setFlashField] = useState('');

  const [auditing, setAuditing] = useState(false);
  const [optimizingAi, setOptimizingAi] = useState(false);
  const [generatingAi, setGeneratingAi] = useState(false);
  const [generatingOutline, setGeneratingOutline] = useState(false);
  const [outlineDraft, setOutlineDraft] = useState(null);
  const [constraintsOpen, setConstraintsOpen] = useState(() =>
    Boolean(draft?.must_include?.trim() || draft?.avoid_points?.trim())
  );
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);
  const [rewritingSectionIdx, setRewritingSectionIdx] = useState(null);
  const [submittingAction, setSubmittingAction] = useState('');
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverCacheBust, setCoverCacheBust] = useState(0);
  const [coverImgError, setCoverImgError] = useState(false);
  const [pendingUploadFile, setPendingUploadFile] = useState(null);
  const [activeSectionIdx, setActiveSectionIdx] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastSavedArticle, setLastSavedArticle] = useState(null);
  const [draftSavedLabel, setDraftSavedLabel] = useState('Đã lưu nháp');
  const [fallbackNoticeDismissed, setFallbackNoticeDismissed] = useState(false);

  // Popovers & Portals
  const [factsPopoverOpen, setFactsPopoverOpen] = useState(false);
  const [coverPopoverOpen, setCoverPopoverOpen] = useState(false);
  const [contextModalOpen, setContextModalOpen] = useState(false);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [prePublishGuardAction, setPrePublishGuardAction] = useState(null);
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkTextInput, setLinkTextInput] = useState('');
  const [linkUrlInput, setLinkUrlInput] = useState('/fields');
  const [linkError, setLinkError] = useState('');
  const [mediaPopoverOpen, setMediaPopoverOpen] = useState(false);
  const [mediaCaptionInput, setMediaCaptionInput] = useState('');
  const [mediaUrlInput, setMediaUrlInput] = useState('');
  const [uploadingInlineImage, setUploadingInlineImage] = useState(false);

  const coverFileInputRef = useRef(null);
  const inlineImgInputRef = useRef(null);
  const sapoTextareaRef = useRef(null);
  const factsPopoverRef = useRef(null);
  const coverPopoverRef = useRef(null);
  const sectionTextareaRefs = useRef({});
  const auditSeqRef = useRef(0);
  const resolveSeqRef = useRef(0);
  const isPromptComposingRef = useRef(false);
  const progressPollTimerRef = useRef(null);
  const elapsedTimerRef = useRef(null);
  const skipNextAutoAuditRef = useRef(false);
  const focusKeywordTouchedRef = useRef(false);
  const categoryTouchedRef = useRef(false);
  const flashTimerRef = useRef(null);

  const stopGenerateProgressPolling = useCallback(() => {
    if (progressPollTimerRef.current) {
      window.clearInterval(progressPollTimerRef.current);
      progressPollTimerRef.current = null;
    }
    if (elapsedTimerRef.current) {
      window.clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
  }, []);

  const pushUndoSnapshot = useCallback((snapshotDraft, snapshotAudit, label = '') => {
    setUndoStack((prev) => {
      const next = [...prev, { draft: snapshotDraft, audit: snapshotAudit, label }];
      return next.length > MAX_UNDO_STACK ? next.slice(next.length - MAX_UNDO_STACK) : next;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      stopGenerateProgressPolling();
    };
  }, [stopGenerateProgressPolling]);

  // Auto-resize unified Sapo textarea cleanly (no inner scrollbars, Telex/VNI safe)
  useLayoutEffect(() => {
    const adjust = () => {
      const el = sapoTextareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.max(el.scrollHeight, 52)}px`;
    };
    adjust();
    window.addEventListener('resize', adjust);
    return () => window.removeEventListener('resize', adjust);
  }, [draft.sapo_text]);

  // Close popovers on outside click / Escape
  useEffect(() => {
    if (!factsPopoverOpen && !coverPopoverOpen) return undefined;
    const onMouseDown = (e) => {
      if (factsPopoverOpen && factsPopoverRef.current && !factsPopoverRef.current.contains(e.target)) {
        setFactsPopoverOpen(false);
      }
      if (coverPopoverOpen && coverPopoverRef.current && !coverPopoverRef.current.contains(e.target)) {
        setCoverPopoverOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setFactsPopoverOpen(false);
        setCoverPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [factsPopoverOpen, coverPopoverOpen]);

  // Hydrate when editing an existing article from Tab 2
  useEffect(() => {
    if (!editingArticle) return;
    focusKeywordTouchedRef.current = Boolean(String(editingArticle.focus_keyword || '').trim());
    categoryTouchedRef.current = Boolean(String(editingArticle.category || '').trim());
    setDraft(buildDraftFromArticle(editingArticle));
    setUndoStack([]);
    setPendingUploadFile(null);
    setCoverCacheBust(Date.now());
    setCoverImgError(false);
    setErrorMsg('');
    setLastSavedArticle(null);
    setFallbackNoticeDismissed(false);
    setAudit(null);
    setTypoCorrections([]);
    setEditorialMode('');
    setInternalTodayContext(null);
    setContextSummary(null);
    setContextDrawerOpen(false);
    setQueryUnderstanding(null);
    setQueryOverrides({ intent: '', team: '', keyword: '' });
    setNeedsInputState(null);
    setQuickFactsOpen(false);
    setOutlineDraft(null);
    setGeneratingOutline(false);
    setRewritingSectionIdx(null);
    setExtendingArticle(false);
    setExtendProgressText('');
  }, [editingArticle]);

  // Prefill from Topic Bank in Tab 3
  useEffect(() => {
    if (!prefillDraft) return;
    onCancelEditing?.();
    const factsStr = formatLockedFactsToText(prefillDraft.verified_facts);
    focusKeywordTouchedRef.current = false;
    setDraft((prev) => {
      const nextSport = prefillDraft.sport_type || prev.sport_type;
      const syncedCta = getDefaultCtaForSport(nextSport);
      return {
        ...prev,
        prompt: `Viết bài chuyên đề chuẩn Google News: ${prefillDraft.topic_title || ''}${
          prefillDraft.editorial_angle ? `. Góc tiếp cận: ${prefillDraft.editorial_angle}` : ''
        }`,
        focus_keyword: '',
        sport_type: nextSport,
        category: prefillDraft.category || prev.category,
        tone: prefillDraft.target_tone || prev.tone,
        locked_facts_text: factsStr || prev.locked_facts_text,
        cta_label: prev.linked_entity_ref ? prev.cta_label : syncedCta.cta_label,
        cta_url: prev.linked_entity_ref ? prev.cta_url : syncedCta.cta_url,
      };
    });
    onClearPrefill?.();
  }, [prefillDraft, onClearPrefill, onCancelEditing]);

  // Autosave draft to localStorage
  useEffect(() => {
    if (editingArticle) return undefined;
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(NEWSROOM_DRAFT_STORAGE_KEY, JSON.stringify(draft));
        setDraftSavedLabel('Đã lưu nháp');
      } catch {
        // Ignore storage quota errors
      }
    }, 450);
    setDraftSavedLabel('Đang lưu...');
    return () => window.clearTimeout(t);
  }, [draft, editingArticle]);

  const wordCount = useMemo(() => countDraftWords(draft), [draft]);
  const titleLen = draft.title.trim().length;
  const ctaUrlInvalid = useMemo(
    () => Boolean(draft.cta_url.trim()) && !isValidInternalUrl(draft.cta_url),
    [draft.cta_url]
  );

  const handleJumpToField = useCallback((field) => {
    if (!field) return;
    const normalizedField =
      field === 'cta_label' || field === 'cta_url'
        ? 'cta'
        : /^section_\d+$/.test(field)
          ? `${field}_body`
          : field;
    const secM = normalizedField.match(/^section_(\d+)/);
    if (secM) setActiveSectionIdx(Number(secM[1]));

    const el =
      document.querySelector(`[data-audit-field="${normalizedField}"]`) ||
      document.querySelector(`[data-audit-field="${field}"]`) ||
      (normalizedField === 'cta' ? document.querySelector('[data-audit-field="cta_url"]') : null);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setFlashField(normalizedField);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlashField(''), 1600);
  }, []);

  const autoRerenderPillowCoverForTitle = useCallback(
    async (nextDraft) => {
      if (!nextDraft) return;
      const keepCustomCover =
        nextDraft.cover_mode === 'upload' || nextDraft.cover_template === 'custom_upload';
      if (keepCustomCover) return;
      const cleanTitle = String(nextDraft.title || '').trim();
      if (cleanTitle.length < 4) return;

      setCoverBusy(true);
      try {
        const res = await apiClient.post(
          '/api/admin/news/rerender-cover',
          {
            title: cleanTitle,
            sport_type: nextDraft.sport_type,
            category: nextDraft.category,
            cover_template:
              nextDraft.cover_template && nextDraft.cover_template !== 'custom_upload'
                ? nextDraft.cover_template
                : 'AUTO',
            current_template:
              nextDraft.cover_template &&
              nextDraft.cover_template !== 'AUTO' &&
              nextDraft.cover_template !== 'custom_upload'
                ? nextDraft.cover_template
                : undefined,
            article_id: editingArticle?.id || undefined,
          },
          { headers: getAdminAuthHeaders(), timeout: 25000 }
        );
        const nextUrl = res.data?.thumbnail_url || res.data?.article?.thumbnail_url;
        const nextTpl = res.data?.cover_template || res.data?.article?.cover_template;
        const ver = Date.now();
        if (nextUrl) {
          setDraft((prev) => ({
            ...prev,
            thumbnail_url: nextUrl,
            cover_template: nextTpl || prev.cover_template,
          }));
          if (editingArticle?.id) {
            onCoverUpdated?.(editingArticle.id, nextUrl, nextTpl || nextDraft.cover_template, ver);
          }
        }
        setCoverCacheBust(ver);
        setCoverImgError(false);
      } catch {
        // Keep existing cover preview quietly if rerender-cover temporarily fails
      } finally {
        setCoverBusy(false);
      }
    },
    [editingArticle?.id, onCoverUpdated]
  );

  const buildAuditPayload = useCallback(
    (targetDraft, mode = 'FAST_CPU') => {
      const cleanSapo = String(targetDraft.sapo_text || '').trim();
      const derivedBullets = cleanSapo
        ? sapoTextToSummaryBullets(cleanSapo)
        : (targetDraft.summary_bullets || []).map((b) => String(b || '').trim()).filter(Boolean);
      const cleanPrompt = String(targetDraft.prompt || '').trim();
      const cleanTitle = String(targetDraft.title || '').trim();
      const cleanFocusKw = String(targetDraft.focus_keyword || '').trim();
      const focusIsOnlySport =
        cleanFocusKw &&
        stripVietnameseAccents(cleanFocusKw) === stripVietnameseAccents(targetDraft.sport_type);
      const outgoingFocusKw =
        cleanFocusKw && !(focusIsOnlySport && (cleanPrompt || cleanTitle))
          ? cleanFocusKw
          : undefined;
      const stage3Ctx = buildStage3AuditContextFields({
        lockedFacts: targetDraft.locked_facts_text,
        contextSummary,
        topicIntent: queryOverrides.intent || queryUnderstanding?.intent || targetDraft.topic_intent,
        allowScoreClaims: targetDraft.allow_score_claims,
        mandatoryPoints: targetDraft.mandatory_points,
        matchFacts: targetDraft.match_facts,
      });
      const overrideKw = String(queryOverrides.keyword || '').trim();
      const effectiveOutgoingKw = overrideKw || outgoingFocusKw || queryUnderstanding?.seo_keyword || undefined;
      return {
        title: targetDraft.title,
        sport_type: targetDraft.sport_type,
        category: targetDraft.category,
        prompt: cleanPrompt || undefined,
        topic_prompt: cleanPrompt || undefined,
        focus_keyword: effectiveOutgoingKw,
        sapo: cleanSapo || undefined,
        summary_bullets: derivedBullets,
        sections: targetDraft.sections.map((s) => ({
          heading: String(s?.heading || '').trim(),
          body: String(s?.body || '').trim(),
        })),
        court_tip: targetDraft.court_tip,
        cta_label: targetDraft.cta_label,
        cta_url: targetDraft.cta_url,
        ...stage3Ctx,
        length: targetDraft.length_preset || 'standard',
        mode,
        exclude_slug: editingArticle?.slug || undefined,
      };
    },
    [contextSummary, editingArticle?.slug, queryOverrides.intent, queryOverrides.keyword, queryUnderstanding?.intent, queryUnderstanding?.seo_keyword]
  );

  const runContentAudit = useCallback(
    async (targetDraft, mode = 'FAST_CPU', { silent = true } = {}) => {
      const hasBody =
        String(targetDraft.title || '').trim().length >= 4 ||
        String(targetDraft.sapo_text || '').trim().length >= 12 ||
        (targetDraft.sections || []).some((s) => String(s?.body || '').trim().length >= 12);
      if (!hasBody) {
        if (!silent) notify?.('info', 'Hãy nhập tiêu đề hoặc nội dung bài viết trước khi kiểm định.');
        return null;
      }

      const seq = ++auditSeqRef.current;
      if (mode === 'AI_OPTIMIZE') setOptimizingAi(true);
      else setAuditing(true);

      try {
        const res = await apiClient.post(
          '/api/admin/news/audit-content',
          buildAuditPayload(targetDraft, mode),
          {
            headers: getAdminAuthHeaders(),
            timeout: mode === 'FAST_CPU' ? 20000 : AI_GENERATION_TIMEOUT_MS,
          }
        );

        if (seq !== auditSeqRef.current && mode === 'FAST_CPU') return null;

        const normalized = normalizeAuditResult(res.data, targetDraft);
        if (normalized) {
          setAudit(normalized);
          if (normalized.typo_corrections?.length > 0) {
            setTypoCorrections(normalized.typo_corrections);
          }
          if (normalized.editorial_mode) {
            setEditorialMode(normalized.editorial_mode);
          }
          const syncedKw = normalized.effective_focus_keyword || normalized.measured_focus_keyword;
          const syncedIsOnlySport =
            syncedKw &&
            stripVietnameseAccents(syncedKw) === stripVietnameseAccents(targetDraft.sport_type);
          const hasTopicText =
            Boolean(String(targetDraft.prompt || '').trim()) ||
            Boolean(String(targetDraft.title || '').trim());
          if (
            mode === 'FAST_CPU' &&
            syncedKw &&
            !(syncedIsOnlySport && hasTopicText) &&
            !focusKeywordTouchedRef.current &&
            syncedKw !== String(targetDraft.focus_keyword || '').trim()
          ) {
            skipNextAutoAuditRef.current = true;
            setDraft((prev) =>
              focusKeywordTouchedRef.current ? prev : { ...prev, focus_keyword: syncedKw }
            );
          }
        }

        if (mode === 'AI_OPTIMIZE' && res.data?.optimized_draft) {
          const opt = res.data.optimized_draft;
          pushUndoSnapshot(targetDraft, audit, 'AI Tự động tối ưu');
          skipNextAutoAuditRef.current = true;
          const nextBullets = Array.isArray(opt.summary_bullets)
            ? opt.summary_bullets.map((b) => String(b || '').trim()).filter(Boolean)
            : targetDraft.summary_bullets;
          const nextSapo =
            typeof opt.sapo === 'string' && opt.sapo.trim()
              ? opt.sapo.trim()
              : summaryBulletsToSapoText(nextBullets);
          const nextSections =
            Array.isArray(opt.sections) && opt.sections.length > 0
              ? opt.sections.map((s) => ({ heading: String(s?.heading || ''), body: String(s?.body || '') }))
              : targetDraft.sections;
          const nextTitle = opt.title ?? targetDraft.title;
          const optFocusKw = String(
            opt.effective_focus_keyword ||
              opt.focus_keyword ||
              normalized?.effective_focus_keyword ||
              normalized?.measured_focus_keyword ||
              targetDraft.focus_keyword ||
              ''
          ).trim();
          const optimizedDraft = {
            ...targetDraft,
            title: nextTitle,
            focus_keyword: focusKeywordTouchedRef.current
              ? targetDraft.focus_keyword
              : optFocusKw || targetDraft.focus_keyword,
            sapo_text: nextSapo || targetDraft.sapo_text,
            summary_bullets: nextBullets.length > 0 ? nextBullets : sapoTextToSummaryBullets(nextSapo),
            sections: nextSections,
            court_tip: opt.court_tip ?? targetDraft.court_tip,
            cta_label: opt.cta_label ?? targetDraft.cta_label,
            cta_url: opt.cta_url && isValidInternalUrl(opt.cta_url) ? opt.cta_url : targetDraft.cta_url,
          };

          setDraft(optimizedDraft);
          if (String(nextTitle || '').trim() !== String(targetDraft.title || '').trim()) {
            void autoRerenderPillowCoverForTitle(optimizedDraft);
          }
          notify?.(
            'success',
            `✨ AI đã tự động tối ưu bài viết đạt ${normalized?.google_readiness_score ?? 90}/100 chuẩn Google News!`
          );
        }
        return normalized;
      } catch (err) {
        if (!silent) {
          notify?.(
            'error',
            extractApiError(
              err,
              mode === 'FAST_CPU'
                ? 'Không thể quét kiểm định chuẩn Google News lúc này.'
                : 'Không thể gọi Local Ollama lúc này. Kiểm tra dịch vụ Ollama.'
            )
          );
        }
        return null;
      } finally {
        if (mode === 'AI_OPTIMIZE') setOptimizingAi(false);
        else setAuditing(false);
      }
    },
    [audit, autoRerenderPillowCoverForTitle, buildAuditPayload, notify, pushUndoSnapshot]
  );

  // Debounced 450ms FAST_CPU live audit (0% GPU VRAM)
  const auditFingerprint = useMemo(
    () =>
      JSON.stringify({
        t: draft.title,
        pr: draft.prompt,
        fk: draft.focus_keyword,
        sp: draft.sport_type,
        c: draft.category,
        sapo: draft.sapo_text,
        s: draft.sections,
        tip: draft.court_tip,
        ctal: draft.cta_label,
        cta: draft.cta_url,
        lf: draft.locked_facts_text,
        lp: draft.length_preset,
        ti: queryOverrides.intent || contextSummary?.topic_intent || draft.topic_intent || '',
        asc:
          contextSummary?.allow_score_claims !== undefined
            ? Boolean(contextSummary.allow_score_claims)
            : draft.allow_score_claims,
        mp: contextSummary?.mandatory_points || draft.mandatory_points || [],
      }),
    [
      draft.title,
      draft.prompt,
      draft.focus_keyword,
      draft.sport_type,
      draft.category,
      draft.sapo_text,
      draft.sections,
      draft.court_tip,
      draft.cta_label,
      draft.cta_url,
      draft.locked_facts_text,
      draft.length_preset,
      draft.topic_intent,
      draft.allow_score_claims,
      draft.mandatory_points,
      queryOverrides.intent,
      contextSummary?.topic_intent,
      contextSummary?.allow_score_claims,
      contextSummary?.mandatory_points,
    ]
  );

  useEffect(() => {
    if (skipNextAutoAuditRef.current) {
      skipNextAutoAuditRef.current = false;
      return undefined;
    }
    const hasEnoughText =
      draft.title.trim().length >= 5 ||
      draft.sapo_text.trim().length >= 15 ||
      draft.sections.some((s) => String(s?.body || '').trim().length >= 15);
    if (!hasEnoughText) return undefined;

    const timer = window.setTimeout(() => {
      void runContentAudit(draft, 'FAST_CPU', { silent: true });
    }, 450);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditFingerprint]);

  const handleApplyIssueFix = useCallback(
    (issue) => {
      if (!issue) return;
      const { changed, nextDraft } = applyAuditIssueFix(draft, issue);
      if (!changed) {
        notify?.('info', 'Nội dung này đã được chỉnh sửa thủ công.');
        return;
      }
      const titleModified = String(nextDraft.title || '').trim() !== String(draft.title || '').trim();
      pushUndoSnapshot(draft, audit, `Sửa nhanh: ${issue.badge_label || issue.reason}`);
      skipNextAutoAuditRef.current = true;
      setDraft(nextDraft);
      const targetId = issue.issue_id || issue.id;
      const fixedField = String(issue.target_field || issue.field || '');
      const clearedAllCta =
        fixedField === 'cta' ||
        ((fixedField === 'cta_label' || fixedField === 'cta_url') && Boolean(issue.recommended_cta));
      setAudit((prev) =>
        prev
          ? recomputeAuditSummaryAfterLocalFilter(
              prev,
              prev.issues.filter((i) => {
                if ((i.issue_id || i.id) === targetId) return false;
                if (clearedAllCta) {
                  const f = String(i.target_field || i.field || '');
                  if (f === 'cta' || f === 'cta_label' || f === 'cta_url') return false;
                }
                return true;
              })
            )
          : prev
      );
      if (titleModified) {
        void autoRerenderPillowCoverForTitle(nextDraft);
      }
      void runContentAudit(nextDraft, 'FAST_CPU', { silent: true });
    },
    [draft, audit, autoRerenderPillowCoverForTitle, pushUndoSnapshot, notify, runContentAudit]
  );

  const handleFixIssueList = useCallback(
    (targetIssues, successLabel = '') => {
      const fixable = (Array.isArray(targetIssues) ? targetIssues : []).filter(isIssueAutoFixable);
      if (fixable.length === 0) return;

      let working = draft;
      let count = 0;
      for (const iss of fixable) {
        const res = applyAuditIssueFix(working, iss);
        if (res.changed) {
          working = res.nextDraft;
          count += 1;
        }
      }
      if (count === 0) return;
      const titleModified = String(working.title || '').trim() !== String(draft.title || '').trim();
      pushUndoSnapshot(draft, audit, successLabel || 'Sửa nhanh nhóm lỗi');
      skipNextAutoAuditRef.current = true;
      setDraft(working);
      notify?.('success', successLabel || `✓ Đã tự động sửa ${count} điểm kiểm định!`);
      if (titleModified) {
        void autoRerenderPillowCoverForTitle(working);
      }
      void runContentAudit(working, 'FAST_CPU', { silent: true });
    },
    [audit, autoRerenderPillowCoverForTitle, draft, pushUndoSnapshot, notify, runContentAudit]
  );

  const handleFixCategoryIssues = useCallback(
    (categories) => {
      const targetIssues = (audit?.issues || []).filter((iss) => {
        const cat = resolveIssueCategory(iss.category, iss.type);
        return categories.includes(cat) && isIssueAutoFixable(iss);
      });
      handleFixIssueList(targetIssues);
    },
    [audit, handleFixIssueList]
  );

  const handleBulkFixRedErrors = useCallback(() => {
    const { appliedCount, nextDraft } = applyBulkClearFixes(
      draft,
      audit?.issues || [],
      new Set(),
      { errorsOnly: true }
    );
    if (appliedCount === 0) return;
    const titleModified = String(nextDraft.title || '').trim() !== String(draft.title || '').trim();
    pushUndoSnapshot(draft, audit, 'Sửa nhanh lỗi đỏ');
    skipNextAutoAuditRef.current = true;
    setDraft(nextDraft);
    notify?.('success', `✓ Đã tự động sửa ${appliedCount} lỗi chính tả / số liệu!`);
    if (titleModified) {
      void autoRerenderPillowCoverForTitle(nextDraft);
    }
    void runContentAudit(nextDraft, 'FAST_CPU', { silent: true });
  }, [draft, audit, autoRerenderPillowCoverForTitle, pushUndoSnapshot, notify, runContentAudit]);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const latest = undoStack[undoStack.length - 1];
    skipNextAutoAuditRef.current = true;
    setDraft(latest.draft);
    if (latest.audit !== undefined) setAudit(latest.audit);
    setUndoStack((prev) => prev.slice(0, -1));
    notify?.('info', '↩️ Đã hoàn tác bản trước.');
  }, [undoStack, notify]);

  const applyEventContext = useCallback(
    (ev) => {
      if (!ev) return;
      const factsText = formatLockedFactsToText(ev.fact_bullets);
      categoryTouchedRef.current = true;
      setDraft((prev) => ({
        ...prev,
        sport_type: CORE_FIVE_SPORTS.includes(ev.sport_type) ? ev.sport_type : prev.sport_type,
        category: EDITORIAL_CATEGORIES.includes(ev.category) ? ev.category : 'Sự kiện SPORTY',
        linked_entity_ref: ev.linked_entity_ref || ev.event_key || '',
        locked_facts_text: factsText || prev.locked_facts_text,
        cta_label: ev.cta_label || prev.cta_label || `Đăng ký ngay: ${ev.title.slice(0, 32)}`,
        cta_url: ev.cta_url && isValidInternalUrl(ev.cta_url) ? ev.cta_url : prev.cta_url,
        expires_at_local: ev.expires_at ? toDatetimeLocalValue(ev.expires_at) : prev.expires_at_local,
        prompt:
          prev.prompt.trim() ||
          `Viết bài tin tức chuẩn Google News về "${ev.title}", giữ nguyên toàn bộ số liệu khóa từ DB SPORTY.`,
      }));
      notify?.('success', `🔒 Đã khóa dữ liệu DB từ "${ev.title.slice(0, 48)}"!`);
    },
    [notify]
  );

  const applyTopicContext = useCallback(
    (topic) => {
      if (!topic) return;
      const factsText = formatLockedFactsToText(topic.verified_facts);
      focusKeywordTouchedRef.current = false;
      categoryTouchedRef.current = Boolean(
        EDITORIAL_CATEGORIES.includes(topic.category) ? topic.category : ''
      );
      setDraft((prev) => {
        const nextSport = CORE_FIVE_SPORTS.includes(topic.sport_type) ? topic.sport_type : prev.sport_type;
        const syncedCta = getDefaultCtaForSport(nextSport);
        return {
          ...prev,
          focus_keyword: '',
          sport_type: nextSport,
          category: EDITORIAL_CATEGORIES.includes(topic.category) ? topic.category : prev.category,
          tone: topic.target_tone || prev.tone,
          locked_facts_text: factsText || prev.locked_facts_text,
          cta_label: prev.linked_entity_ref ? prev.cta_label : syncedCta.cta_label,
          cta_url: prev.linked_entity_ref ? prev.cta_url : syncedCta.cta_url,
          prompt: `Viết bài cẩm nang chuyên sâu chuẩn Google News về chủ đề: ${topic.topic_title}${
            topic.editorial_angle ? ` (${topic.editorial_angle})` : ''
          }`,
        };
      });
      notify?.('success', `📖 Đã nạp chủ đề "${topic.topic_title.slice(0, 48)}"!`);
    },
    [notify]
  );

  const handleApplyQuickSuggestion = useCallback((item) => {
    if (!item) return;
    focusKeywordTouchedRef.current = false;
    categoryTouchedRef.current = Boolean(item.category);
    setTypoCorrections([]);
    setEditorialMode('');
    setInternalTodayContext(null);
    setContextSummary(null);
    setContextDrawerOpen(false);
    setNeedsInputState(null);
    setQuickFactsOpen(false);
    setOutlineDraft(null);
    setQueryOverrides({ intent: '', team: '', keyword: '' });
    setDraft((p) => {
      const nextSport = item.sport_type || p.sport_type;
      const hasLinked = Boolean(String(p.linked_entity_ref || '').trim());
      const syncedCta = getDefaultCtaForSport(nextSport);
      return {
        ...p,
        prompt: item.prompt,
        focus_keyword: '',
        editorial_angle: '',
        sport_type: nextSport,
        category: item.category,
        tone: item.tone,
        ...(item.sport_type && !hasLinked
          ? { cta_label: syncedCta.cta_label, cta_url: syncedCta.cta_url }
          : {}),
      };
    });
  }, []);

  const handleApplySmartAngle = useCallback((chip) => {
    if (!chip) return;
    const nextCategory =
      chip.category && EDITORIAL_CATEGORIES.includes(chip.category) ? chip.category : '';
    const nextAngle = String(chip.angle_note || chip.label || '').trim();
    const nextSeoKw = String(chip.seo_keyword || '').trim();
    const nextIntent = String(chip.intent || '').trim();

    categoryTouchedRef.current = false;
    focusKeywordTouchedRef.current = Boolean(nextSeoKw);
    setNeedsInputState(null);
    setQuickFactsOpen(false);
    setOutlineDraft(null);
    setQueryOverrides((prev) => ({
      ...prev,
      intent: nextIntent,
      keyword: nextSeoKw,
    }));
    setDraft((p) => ({
      ...p,
      prompt: chip.expanded_prompt,
      ...(nextCategory ? { category: nextCategory } : {}),
      editorial_angle: nextAngle,
      focus_keyword: nextSeoKw || '',
      ...(nextIntent ? { topic_intent: nextIntent } : {}),
    }));
  }, []);

  const applyNeedsInputResponse = useCallback(
    (resData) => {
      const qu = normalizeQueryUnderstanding(resData);
      if (qu) setQueryUnderstanding(qu);
      const ctxSum = resData?.context_summary
        ? normalizeContextSummary({ context_summary: resData.context_summary })
        : null;
      if (ctxSum) setContextSummary(ctxSum);
      const missing = Array.isArray(resData?.missing_facts)
        ? resData.missing_facts
        : qu?.missing_facts || [];
      setNeedsInputState({
        query_understanding: qu,
        missing_facts: missing,
        data_freshness:
          resData?.data_freshness || qu?.data_freshness || { last_sync_at: null, is_stale: true },
        freshness_warning: String(resData?.freshness_warning || qu?.freshness_warning || '').trim(),
        suggested_actions: Array.isArray(resData?.suggested_actions)
          ? resData.suggested_actions
          : ['SYNC_FIXTURES', 'MANUAL_FACTS', 'FALLBACK_TACTICAL'],
      });
      setManualFactsForm((prev) => ({
        opponent: prev.opponent || qu?.opponent || '',
        kickoff_local: prev.kickoff_local || '',
        competition: prev.competition || qu?.competition || '',
        notes: prev.notes || '',
      }));
      if (missing.includes('admin_supplied_facts')) {
        setQuickFactsOpen(true);
      }
      notify?.(
        'info',
        '⚠️ Chưa đủ dữ kiện thật để viết bài. Hãy đồng bộ lịch đấu, nhập nhanh hoặc chọn bài chiến thuật thay thế.'
      );
    },
    [notify]
  );

  const buildGenerationBasePayload = useCallback(
    ({
      requestId,
      cleanPrompt,
      manualFacts = null,
      forceFallbackTactical = false,
    } = {}) => {
      const effectiveIntent = String(
        queryOverrides.intent || queryUnderstanding?.intent || draft.topic_intent || ''
      ).trim();
      const effectiveTeam = String(queryOverrides.team || '').trim();
      const effectiveKw = String(
        queryOverrides.keyword ||
          (focusKeywordTouchedRef.current ? draft.focus_keyword : '') ||
          queryUnderstanding?.seo_keyword ||
          ''
      ).trim();

      return {
        effectiveIntent,
        effectiveKw,
        payload: {
          request_id: requestId,
          prompt: cleanPrompt,
          topic_prompt: cleanPrompt,
          focus_keyword: effectiveKw || undefined,
          topic_intent: effectiveIntent || undefined,
          intent_override: queryOverrides.intent || undefined,
          team_override: effectiveTeam || undefined,
          manual_facts: manualFacts || undefined,
          force_fallback_tactical: forceFallbackTactical ? true : undefined,
          sport_type: draft.sport_type,
          category: categoryTouchedRef.current ? draft.category : undefined,
          editorial_angle: draft.editorial_angle.trim() || undefined,
          freeform_mode: Boolean(draft.freeform_mode),
          deep_reasoning: Boolean(draft.deep_reasoning),
          tone: draft.tone,
          length_preset: draft.length_preset,
          target_scope: 'FULL_ARTICLE',
          author_label: draft.author_label.trim() || DEFAULT_AUTHOR_LABEL,
          linked_entity_ref: draft.linked_entity_ref || undefined,
          locked_facts: parseLockedFactsToArray(draft.locked_facts_text),
          must_include: draft.must_include.trim() || undefined,
          avoid_points: draft.avoid_points.trim() || undefined,
        },
      };
    },
    [
      draft.author_label,
      draft.avoid_points,
      draft.category,
      draft.editorial_angle,
      draft.freeform_mode,
      draft.deep_reasoning,
      draft.focus_keyword,
      draft.length_preset,
      draft.linked_entity_ref,
      draft.locked_facts_text,
      draft.must_include,
      draft.sport_type,
      draft.tone,
      draft.topic_intent,
      queryOverrides.intent,
      queryOverrides.keyword,
      queryOverrides.team,
      queryUnderstanding?.intent,
      queryUnderstanding?.seo_keyword,
    ]
  );

  const handleGenerateOutline = useCallback(async () => {
    setErrorMsg('');
    const cleanPrompt = draft.prompt.trim() || draft.title.trim();
    if (cleanPrompt.length < 5) {
      const m = 'Vui lòng nhập chủ đề (tối thiểu 5 ký tự) hoặc chọn một gợi ý nhanh trước khi lập dàn ý.';
      setErrorMsg(m);
      notify?.('error', m);
      return;
    }

    const requestId = generateNewsroomRequestId();
    setGeneratingOutline(true);
    try {
      const { payload } = buildGenerationBasePayload({ requestId, cleanPrompt });
      const res = await apiClient.post(NEWSROOM_STAGE4_API.generateOutline, payload, {
        headers: getAdminAuthHeaders(),
        timeout: AI_GENERATION_TIMEOUT_MS,
      });

      if (String(res.data?.status || '').toUpperCase() === 'NEEDS_INPUT') {
        applyNeedsInputResponse(res.data);
        return;
      }

      setNeedsInputState(null);
      setQuickFactsOpen(false);

      const nextOutline = normalizeOutlineDraftFromResponse(res.data, draft);
      setOutlineDraft(nextOutline);

      const nextQu = normalizeQueryUnderstanding(res.data);
      if (nextQu) setQueryUnderstanding(nextQu);
      const nextCtx = normalizeContextSummary(res.data);
      if (nextCtx) setContextSummary(nextCtx);
      const nextTypos = normalizeTypoCorrections(res.data?.typo_corrections || []);
      if (nextTypos.length > 0) setTypoCorrections(nextTypos);

      const nextSport =
        nextOutline.sport_type && CORE_FIVE_SPORTS.includes(nextOutline.sport_type)
          ? nextOutline.sport_type
          : '';
      const rawOutlineCat = String(res.data?.inferred_category || nextOutline.category || '').trim();
      const nextCategory =
        !categoryTouchedRef.current &&
        rawOutlineCat &&
        EDITORIAL_CATEGORIES.includes(rawOutlineCat)
          ? rawOutlineCat
          : '';
      const nextKw = nextOutline.focus_keyword;
      if (
        (nextSport && nextSport !== draft.sport_type) ||
        (nextCategory && nextCategory !== draft.category) ||
        (nextKw && !focusKeywordTouchedRef.current && nextKw !== draft.focus_keyword.trim())
      ) {
        setDraft((p) => {
          const hasLinked = Boolean(String(p.linked_entity_ref || '').trim());
          const resolvedSport = nextSport || p.sport_type;
          const sportChanged = resolvedSport !== p.sport_type;
          const syncedCta = getDefaultCtaForSport(resolvedSport);
          return {
            ...p,
            sport_type: resolvedSport,
            category: nextCategory || p.category,
            topic_intent: nextOutline.topic_intent || p.topic_intent,
            focus_keyword:
              !focusKeywordTouchedRef.current && nextKw ? nextKw : p.focus_keyword,
            ...(sportChanged && !hasLinked
              ? { cta_label: syncedCta.cta_label, cta_url: syncedCta.cta_url }
              : {}),
          };
        });
      }

      if (nextOutline.used_fallback) {
        notify?.(
          'info',
          '⚠️ Ollama chưa phản hồi — dàn ý đang dùng mẫu dự phòng, bạn có thể chỉnh sửa trước khi viết bài.'
        );
      } else {
        notify?.(
          'success',
          `📋 Đã lập dàn ý (${nextOutline.outline.length} mục H2)! Hãy rà soát hoặc chỉnh sửa rồi bấm "✍️ Viết bài theo dàn ý này".`
        );
      }
    } catch (err) {
      const msg = extractApiError(
        err,
        'Không thể lập dàn ý lúc này (POST /api/admin/news/generate-outline). Kiểm tra Ollama.'
      );
      setErrorMsg(msg);
      notify?.('error', msg);
    } finally {
      setGeneratingOutline(false);
    }
  }, [applyNeedsInputResponse, buildGenerationBasePayload, draft, notify]);

  const handleGenerateFromPrompt = useCallback(
    async ({ manualFacts = null, forceFallbackTactical = false, customOutlineDraft = null } = {}) => {
      setErrorMsg('');
      const cleanPrompt = draft.prompt.trim() || draft.title.trim();
      if (cleanPrompt.length < 5) {
        const m = 'Vui lòng nhập chủ đề (tối thiểu 5 ký tự) hoặc chọn một gợi ý nhanh trước khi gọi AI.';
        setErrorMsg(m);
        notify?.('error', m);
        return;
      }

      const requestId = generateNewsroomRequestId();
      setGeneratingAi(true);
      setGenerateProgress(null);
      setGenerateElapsedSec(0);
      stopGenerateProgressPolling();

      const startedAt = Date.now();
      elapsedTimerRef.current = window.setInterval(() => {
        setGenerateElapsedSec(Math.max(1, Math.floor((Date.now() - startedAt) / 1000)));
      }, 1000);
      progressPollTimerRef.current = window.setInterval(async () => {
        try {
          const pRes = await apiClient.get(
            `${NEWSROOM_STAGE4_API.generateProgress}/${encodeURIComponent(requestId)}`,
            { headers: getAdminAuthHeaders(), timeout: 3000 }
          );
          const pData = normalizeGenerateProgress(pRes.data);
          if (pData) {
            setGenerateProgress(pData);
          }
        } catch {
          // Silently fall back to elapsed seconds indicator if progress endpoint returns nothing
        }
      }, 1000);

      try {
        const hasLinked = Boolean(String(draft.linked_entity_ref || '').trim());
        const { payload: basePayload, effectiveIntent, effectiveKw } = buildGenerationBasePayload({
          requestId,
          cleanPrompt,
          manualFacts,
          forceFallbackTactical,
        });

        const cleanCustomOutline = customOutlineDraft
          ? (Array.isArray(customOutlineDraft.outline) ? customOutlineDraft.outline : [])
              .map((item) => ({
                heading: String(item?.heading || '').trim(),
                key_points: (Array.isArray(item?.key_points) ? item.key_points : [])
                  .map((kp) => String(kp || '').trim())
                  .filter(Boolean),
              }))
              .filter((item) => item.heading)
          : [];
        const cleanCustomTitle = customOutlineDraft
          ? String(customOutlineDraft.title || '').trim()
          : '';
        const cleanCustomBullets = customOutlineDraft
          ? (Array.isArray(customOutlineDraft.summary_bullets)
              ? customOutlineDraft.summary_bullets
              : []
            )
              .map((b) => String(b || '').trim())
              .filter(Boolean)
          : [];

        const payload = {
          ...basePayload,
          cover_template: draft.cover_template === 'AUTO' ? undefined : draft.cover_template,
          keep_custom_cover: draft.cover_mode === 'upload' && Boolean(draft.thumbnail_url),
          current_thumbnail_url: draft.thumbnail_url || undefined,
          cta_label: hasLinked && draft.cta_label.trim() ? draft.cta_label.trim() : undefined,
          cta_url:
            hasLinked && draft.cta_url.trim() && isValidInternalUrl(draft.cta_url)
              ? draft.cta_url.trim()
              : undefined,
          ...(cleanCustomOutline.length >= 2 ? { custom_outline: cleanCustomOutline } : {}),
          ...(cleanCustomTitle ? { custom_title: cleanCustomTitle } : {}),
          ...(cleanCustomBullets.length > 0 ? { custom_summary_bullets: cleanCustomBullets } : {}),
        };
        const res = await apiClient.post(NEWSROOM_STAGE4_API.generateFromPrompt, payload, {
          headers: getAdminAuthHeaders(),
          timeout: AI_GENERATION_TIMEOUT_MS,
        });

        // Stage 4 Answerability Gate: NEEDS_INPUT (0 Ollama calls, ask admin cleanly)
        if (String(res.data?.status || '').toUpperCase() === 'NEEDS_INPUT') {
          applyNeedsInputResponse(res.data);
          return;
        }

        pushUndoSnapshot(draft, audit, 'AI sinh bản thảo');
        setNeedsInputState(null);
        setQuickFactsOpen(false);
        setOutlineDraft(null);

        const gen = res.data?.draft || res.data?.article || res.data || {};
        const bullets = Array.isArray(gen.summary_bullets)
          ? gen.summary_bullets.map((b) => String(b || '').trim()).filter(Boolean)
          : [];
        const nextSapo =
          typeof gen.sapo === 'string' && gen.sapo.trim()
            ? gen.sapo.trim()
            : summaryBulletsToSapoText(bullets);
        const secs =
          Array.isArray(gen.sections) && gen.sections.length > 0
            ? gen.sections.map((s) => ({ heading: String(s?.heading || ''), body: String(s?.body || '') }))
            : draft.sections;

        const resolvedSport = String(
          res.data?.inferred_sport_type || gen.inferred_sport_type || gen.sport_type || draft.sport_type
        ).trim();
        const resolvedLinked = String(gen.linked_entity_ref ?? draft.linked_entity_ref ?? '').trim();
        const defaultSportCta = getDefaultCtaForSport(resolvedSport);
        const sportChangedByAi =
          stripVietnameseAccents(resolvedSport) !== stripVietnameseAccents(draft.sport_type);
        const genCtaUrl = gen.cta_url && isValidInternalUrl(gen.cta_url) ? gen.cta_url : '';
        const genCtaMatchesSport =
          !genCtaUrl ||
          !resolvedSport ||
          stripVietnameseAccents(genCtaUrl).includes(
            stripVietnameseAccents(defaultSportCta.cta_url.split('=').pop() || '')
          ) ||
          defaultSportCta.cta_url === '/fields';
        const nextCtaLabel = resolvedLinked
          ? String(gen.cta_label || draft.cta_label || defaultSportCta.cta_label)
          : !sportChangedByAi || genCtaMatchesSport
            ? String(gen.cta_label || defaultSportCta.cta_label)
            : defaultSportCta.cta_label;
        const nextCtaUrl = resolvedLinked
          ? genCtaUrl || draft.cta_url || defaultSportCta.cta_url
          : !sportChangedByAi || genCtaMatchesSport
            ? genCtaUrl || defaultSportCta.cta_url
            : defaultSportCta.cta_url;

        const resolvedFocusKw = String(
          res.data?.effective_focus_keyword ||
            gen.effective_focus_keyword ||
            res.data?.measured_focus_keyword ||
            gen.measured_focus_keyword ||
            gen.focus_keyword ||
            res.data?.audit?.measured_focus_keyword ||
            effectiveKw ||
            draft.focus_keyword ||
            ''
        ).trim();

        const nextTypos = normalizeTypoCorrections(
          res.data?.typo_corrections || gen.typo_corrections || res.data?.audit?.typo_corrections || []
        );
        const nextEditorialMode = String(
          res.data?.editorial_mode || gen.editorial_mode || res.data?.audit?.editorial_mode || ''
        ).trim();
        const nextTodayCtx = res.data?.internal_today_context || gen.internal_today_context || null;
        const rawCtxSummary = res.data?.context_summary || gen.context_summary || null;
        const rawCtxPacket = res.data?.context_packet || gen.context_packet || null;
        const nextContextSummary =
          rawCtxSummary || rawCtxPacket || res.data?.suggested_angles
            ? normalizeContextSummary({
                ...res.data,
                context_summary: rawCtxSummary,
                context_packet: rawCtxPacket,
              })
            : null;
        const nextQu = normalizeQueryUnderstanding({
          ...res.data,
          context_summary: rawCtxSummary,
          context_packet: rawCtxPacket,
        });
        if (nextQu) setQueryUnderstanding(nextQu);

        const serverNormalizedPrompt = String(
          res.data?.normalized_prompt || gen.normalized_prompt || ''
        ).trim();
        const nextPromptText =
          nextTypos.length > 0
            ? serverNormalizedPrompt || applyTypoCorrectionsToText(draft.prompt, nextTypos)
            : draft.prompt;
        const nextTitleText =
          nextTypos.length > 0
            ? applyTypoCorrectionsToText(String(gen.title || draft.title || ''), nextTypos)
            : String(gen.title || draft.title || '');

        const resolvedCategory = String(
          (!categoryTouchedRef.current
            ? res.data?.inferred_category ||
              nextContextSummary?.inferred_category ||
              gen.inferred_category ||
              gen.category
            : draft.category) ||
            gen.category ||
            draft.category
        ).trim();
        const usedFallbackFlag = Boolean(gen.used_fallback ?? res.data?.used_fallback);
        const nextDraft = {
          ...draft,
          prompt: nextPromptText,
          title: nextTitleText,
          focus_keyword: resolvedFocusKw,
          sport_type: resolvedSport || draft.sport_type,
          category: EDITORIAL_CATEGORIES.includes(resolvedCategory)
            ? resolvedCategory
            : gen.category || draft.category,
          author_label: gen.author_label || draft.author_label || DEFAULT_AUTHOR_LABEL,
          topic_intent: nextContextSummary?.topic_intent || effectiveIntent || draft.topic_intent,
          sapo_text: nextSapo,
          summary_bullets: bullets.length > 0 ? bullets : sapoTextToSummaryBullets(nextSapo),
          sections: secs,
          court_tip: String(gen.court_tip ?? gen.practical_tip ?? draft.court_tip ?? ''),
          cta_label: nextCtaLabel,
          cta_url: nextCtaUrl,
          linked_entity_ref: resolvedLinked,
          locked_facts_text:
            gen.locked_facts !== undefined
              ? formatLockedFactsToText(gen.locked_facts)
              : draft.locked_facts_text,
          thumbnail_url: gen.thumbnail_url || draft.thumbnail_url,
          cover_template:
            draft.cover_mode === 'upload' && draft.thumbnail_url
              ? 'custom_upload'
              : gen.cover_template || draft.cover_template,
          origin_type: gen.origin_type || (resolvedLinked ? 'AI_EVENT' : 'AI_TOPIC'),
          ai_model_used: usedFallbackFlag
            ? 'deterministic-editorial-fallback'
            : gen.ai_model_used || defaultModel,
        };

        const isFallback =
          nextDraft.ai_model_used === 'deterministic-editorial-fallback' ||
          Boolean(gen.used_fallback);

        focusKeywordTouchedRef.current = false;
        skipNextAutoAuditRef.current = true;
        setDraft(nextDraft);
        setFallbackNoticeDismissed(false);
        setTypoCorrections(nextTypos);
        setEditorialMode(nextEditorialMode);
        setInternalTodayContext(nextTodayCtx);
        setContextSummary(nextContextSummary);
        setContextDrawerOpen(false);
        setCoverCacheBust(Date.now());
        setCoverImgError(false);

        if (res.data?.audit) {
          setAudit(normalizeAuditResult(res.data.audit, nextDraft));
        } else {
          void runContentAudit(nextDraft, 'FAST_CPU', { silent: true });
        }

        if (isFallback) {
          notify?.(
            'info',
            '⚠️ Ollama chưa phản hồi — bản thảo đang dùng mẫu dự phòng, chưa do AI viết.'
          );
        } else {
          notify?.('success', `⚡ AI Local (${nextDraft.ai_model_used || 'Ollama'}) đã sinh xong bản thảo!`);
        }
      } catch (err) {
        const msg = extractApiError(
          err,
          'Không thể gọi AI sinh bản thảo (POST /api/admin/news/generate-from-prompt). Kiểm tra Ollama.'
        );
        setErrorMsg(msg);
        notify?.('error', msg);
      } finally {
        stopGenerateProgressPolling();
        setGeneratingAi(false);
        setGenerateProgress(null);
      }
    },
    [
      applyNeedsInputResponse,
      audit,
      buildGenerationBasePayload,
      defaultModel,
      draft,
      notify,
      pushUndoSnapshot,
      runContentAudit,
      stopGenerateProgressPolling,
    ]
  );

  const handleResolveContext = useCallback(
    async ({
      openDrawer = true,
      silent = false,
      intentOverride = undefined,
      teamOverride = undefined,
    } = {}) => {
      const cleanPrompt = draft.prompt.trim() || draft.title.trim();
      if (cleanPrompt.length < 3) {
        if (!silent) {
          notify?.('info', 'Hãy nhập chủ đề (tối thiểu 3 ký tự) trước khi nạp dữ kiện ngữ cảnh.');
        }
        return null;
      }
      const seq = ++resolveSeqRef.current;
      setResolvingContext(true);
      try {
        const activeIntent = intentOverride !== undefined ? intentOverride : queryOverrides.intent;
        const activeTeam = teamOverride !== undefined ? teamOverride : queryOverrides.team;
        const res = await apiClient.post(
          NEWSROOM_STAGE4_API.resolveContext,
          {
            prompt: cleanPrompt,
            topic_prompt: cleanPrompt,
            sport_type: draft.sport_type,
            category: categoryTouchedRef.current ? draft.category : undefined,
            editorial_angle: draft.editorial_angle.trim() || undefined,
            freeform_mode: Boolean(draft.freeform_mode),
            focus_keyword:
              focusKeywordTouchedRef.current && draft.focus_keyword.trim()
                ? draft.focus_keyword.trim()
                : undefined,
            intent_override: activeIntent || undefined,
            team_override: activeTeam || undefined,
            locked_facts: parseLockedFactsToArray(draft.locked_facts_text),
            must_include: draft.must_include.trim() || undefined,
            avoid_points: draft.avoid_points.trim() || undefined,
          },
          {
            headers: getAdminAuthHeaders(),
            timeout: 20000,
          }
        );
        if (seq !== resolveSeqRef.current) return null;

        const nextCtx = normalizeContextSummary({
          ...res.data,
          context_summary: res.data?.context_summary || null,
          context_packet: res.data?.context_packet || null,
        });
        if (nextCtx) {
          setContextSummary(nextCtx);
          if (openDrawer) setContextDrawerOpen(true);
        }
        const nextQu = normalizeQueryUnderstanding(res.data);
        if (nextQu) {
          setQueryUnderstanding(nextQu);
        }

        const packet = res.data?.context_packet || {};
        const nextTypos = normalizeTypoCorrections(
          res.data?.typo_corrections || packet.typo_corrections || []
        );
        if (nextTypos.length > 0) setTypoCorrections(nextTypos);
        const inferredSport = String(
          nextCtx?.sport_type ||
            packet.inferred_sport_type ||
            packet.sport_type ||
            res.data?.inferred_sport_type ||
            ''
        ).trim();
        const inferredCategory = String(
          res.data?.inferred_category ||
            nextCtx?.inferred_category ||
            packet.inferred_category ||
            res.data?.category ||
            ''
        ).trim();
        const resolvedKw = String(
          nextQu?.seo_keyword ||
            nextCtx?.effective_focus_keyword ||
            packet.effective_focus_keyword ||
            ''
        ).trim();
        const focusInputActive =
          typeof document !== 'undefined' && document.activeElement?.id === 'nr-focus-keyword';
        if (
          (inferredSport &&
            CORE_FIVE_SPORTS.includes(inferredSport) &&
            inferredSport !== draft.sport_type) ||
          (!categoryTouchedRef.current &&
            inferredCategory &&
            EDITORIAL_CATEGORIES.includes(inferredCategory) &&
            inferredCategory !== draft.category) ||
          (resolvedKw &&
            !focusKeywordTouchedRef.current &&
            !focusInputActive &&
            !queryOverrides.keyword &&
            resolvedKw !== draft.focus_keyword.trim())
        ) {
          setDraft((p) => {
            if (p.prompt.trim() !== cleanPrompt && p.title.trim() !== cleanPrompt) return p;
            const hasLinked = Boolean(String(p.linked_entity_ref || '').trim());
            const nextSport =
              inferredSport && CORE_FIVE_SPORTS.includes(inferredSport)
                ? inferredSport
                : p.sport_type;
            const nextCat =
              !categoryTouchedRef.current &&
              inferredCategory &&
              EDITORIAL_CATEGORIES.includes(inferredCategory)
                ? inferredCategory
                : p.category;
            const sportSwitched = nextSport !== p.sport_type;
            const syncedCta = getDefaultCtaForSport(nextSport);
            return {
              ...p,
              sport_type: nextSport,
              category: nextCat,
              focus_keyword:
                !focusKeywordTouchedRef.current && !queryOverrides.keyword && resolvedKw
                  ? resolvedKw
                  : p.focus_keyword,
              ...(sportSwitched && !hasLinked
                ? { cta_label: syncedCta.cta_label, cta_url: syncedCta.cta_url }
                : {}),
            };
          });
        }
        return nextQu;
      } catch (err) {
        if (!silent) {
          notify?.(
            'error',
            extractApiError(err, 'Không thể nạp ngữ cảnh dữ kiện từ bộ phân giải Local RAG.')
          );
        }
        return null;
      } finally {
        if (seq === resolveSeqRef.current) {
          setResolvingContext(false);
        }
      }
    },
    [
      draft.prompt,
      draft.title,
      draft.sport_type,
      draft.category,
      draft.focus_keyword,
      draft.locked_facts_text,
      draft.must_include,
      draft.avoid_points,
      draft.editorial_angle,
      draft.freeform_mode,
      queryOverrides.intent,
      queryOverrides.team,
      queryOverrides.keyword,
      notify,
    ]
  );

  // Stage 4: Debounce 500ms after typing in Prompt -> resolve-context for "🧠 AI hiểu là…" card
  // Strictly Telex/VNI IME safe: never mutates draft.prompt and skips active composition.
  useEffect(() => {
    const cleanPrompt = draft.prompt.trim();
    if (cleanPrompt.length < 4 || generatingAi || generatingOutline) {
      if (cleanPrompt.length < 4) {
        setQueryUnderstanding(null);
        setNeedsInputState(null);
      }
      return undefined;
    }
    const timer = window.setTimeout(() => {
      if (isPromptComposingRef.current) return;
      void handleResolveContext({ openDrawer: false, silent: true });
    }, 500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    draft.prompt,
    queryOverrides.intent,
    queryOverrides.team,
    draft.must_include,
    draft.avoid_points,
    draft.editorial_angle,
    draft.freeform_mode,
  ]);

  const handleQuickSyncFixtures = useCallback(async () => {
    setSyncingQuickFixtures(true);
    try {
      const res = await apiClient.post(
        NEWSROOM_STAGE4_API.fixturesSync,
        {},
        { headers: getAdminAuthHeaders(), timeout: 60000 }
      );
      const syncErr = res.data?.error || res.data?.status?.last_error || '';
      const updatedQu = await handleResolveContext({ openDrawer: false, silent: true });
      if (updatedQu && updatedQu.answerable === true) {
        setNeedsInputState(null);
        notify?.('success', '✅ Đã đồng bộ lịch thi đấu! Dữ liệu đã sẵn sàng để sinh bài.');
      } else if (syncErr) {
        notify?.('info', describeFixtureSyncError(syncErr));
      } else {
        notify?.(
          'info',
          '🔄 Đã đồng bộ xong nhưng chưa tìm thấy trận khớp prompt. Bạn có thể bấm "✍️ Nhập nhanh".'
        );
      }
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể đồng bộ lịch thi đấu lúc này.'));
    } finally {
      setSyncingQuickFixtures(false);
    }
  }, [handleResolveContext, notify]);

  const handleSubmitQuickManualFacts = useCallback(
    async (e) => {
      e.preventDefault();
      const opponent = manualFactsForm.opponent.trim();
      const kickoffVn = toVietnamIsoOffset(manualFactsForm.kickoff_local);
      const competition = manualFactsForm.competition.trim();
      const notes = manualFactsForm.notes.trim();
      if (!opponent && !kickoffVn && !competition && !notes) {
        notify?.('error', 'Hãy nhập ít nhất một thông tin (đối thủ, ngày giờ, giải đấu hoặc ghi chú).');
        return;
      }
      const manualFacts = {
        ...(opponent ? { opponent } : {}),
        ...(kickoffVn ? { kickoff_vn: kickoffVn } : {}),
        ...(competition ? { competition } : {}),
        ...(notes ? { notes, admin_supplied_facts: notes } : {}),
      };
      await handleGenerateFromPrompt({ manualFacts });
    },
    [handleGenerateFromPrompt, manualFactsForm, notify]
  );

  const handleRewriteSection = useCallback(
    async (sectionIdx, editorialInstruction = '') => {
      if (
        rewritingSectionIdx !== null ||
        generatingAi ||
        generatingOutline ||
        optimizingAi ||
        Boolean(submittingAction)
      ) {
        return false;
      }
      const targetSec = draft.sections[sectionIdx];
      if (!targetSec) return false;

      setErrorMsg('');
      setRewritingSectionIdx(sectionIdx);
      try {
        const cleanSapo = String(draft.sapo_text || '').trim();
        const derivedBullets = cleanSapo
          ? sapoTextToSummaryBullets(cleanSapo)
          : (draft.summary_bullets || []).map((b) => String(b || '').trim()).filter(Boolean);
        const stage3Ctx = buildStage3AuditContextFields({
          lockedFacts: draft.locked_facts_text,
          contextSummary,
          topicIntent: draft.topic_intent,
          allowScoreClaims: draft.allow_score_claims,
          mandatoryPoints: draft.mandatory_points,
          matchFacts: draft.match_facts,
        });

        const payload = {
          article_title: draft.title,
          sport_type: draft.sport_type,
          category: draft.category,
          section_index: sectionIdx,
          current_heading: String(targetSec.heading || ''),
          current_body: String(targetSec.body || ''),
          editorial_instruction: String(editorialInstruction || '').trim() || undefined,
          length: draft.length_preset || 'standard',
          focus_keyword: String(draft.focus_keyword || '').trim() || undefined,
          summary_bullets: derivedBullets,
          sections: draft.sections.map((s) => ({
            heading: String(s?.heading || '').trim(),
            body: String(s?.body || '').trim(),
          })),
          court_tip: draft.court_tip,
          cta_label: draft.cta_label,
          cta_url: draft.cta_url,
          freeform_mode: Boolean(draft.freeform_mode),
          deep_reasoning: Boolean(draft.deep_reasoning),
          exclude_slug: editingArticle?.slug || undefined,
          ...stage3Ctx,
        };

        const res = await apiClient.post('/api/admin/news/rewrite-section', payload, {
          headers: getAdminAuthHeaders(),
          timeout: AI_GENERATION_TIMEOUT_MS,
        });

        const data = res.data || {};
        const rawHeading = data.heading ?? data.section?.heading;
        const rawBody = data.body ?? data.section?.body;
        const nextHeading =
          rawHeading !== undefined && rawHeading !== null && String(rawHeading).trim()
            ? String(rawHeading).trim()
            : String(targetSec.heading || '');
        const nextBody =
          rawBody !== undefined && rawBody !== null && String(rawBody).trim()
            ? String(rawBody).trim()
            : String(targetSec.body || '');

        pushUndoSnapshot(draft, audit, `Viết lại mục ${sectionIdx + 1}`);
        const nextSections = draft.sections.map((sec, i) =>
          i === sectionIdx ? { ...sec, heading: nextHeading, body: nextBody } : sec
        );
        const nextDraft = {
          ...draft,
          sections: nextSections,
        };

        skipNextAutoAuditRef.current = true;
        setDraft(nextDraft);

        if (data.audit) {
          setAudit(normalizeAuditResult(data.audit, nextDraft));
        } else {
          void runContentAudit(nextDraft, 'FAST_CPU', { silent: true });
        }

        setFlashField(`section_${sectionIdx}_body`);
        if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = window.setTimeout(() => setFlashField(''), 1600);

        notify?.('success', `✨ Đã viết lại mục ${sectionIdx + 1} (dùng ↩️ Hoàn tác để khôi phục nếu cần).`);
        return true;
      } catch (err) {
        const msg = extractApiError(
          err,
          'Không thể viết lại mục nội dung lúc này (POST /api/admin/news/rewrite-section).'
        );
        setErrorMsg(msg);
        notify?.('error', msg);
        return false;
      } finally {
        setRewritingSectionIdx(null);
      }
    },
    [
      audit,
      contextSummary,
      draft,
      editingArticle?.slug,
      generatingAi,
      generatingOutline,
      notify,
      optimizingAi,
      pushUndoSnapshot,
      rewritingSectionIdx,
      runContentAudit,
      submittingAction,
    ]
  );

  // Stage 4: "✍️ AI viết dài thêm" — pushes undo snapshot first, rewrites shortest sections one by one,
  // keeping other sections, Sapo, title, court_tip, CTA, and custom cover completely untouched.
  const handleExtendArticle = useCallback(async () => {
    if (
      extendingArticle ||
      rewritingSectionIdx !== null ||
      generatingAi ||
      generatingOutline ||
      optimizingAi ||
      Boolean(submittingAction)
    ) {
      return;
    }
    const lenInfo = computeLengthStatus(audit, draft, draft.length_preset);
    const targetIndices = pickSectionsToExtend(draft.sections, {
      audit,
      minWords: lenInfo.minWords,
      maxSections: 3,
    });
    if (targetIndices.length === 0) {
      notify?.('info', 'Các mục nội dung đã đủ độ dài khuyến nghị.');
      return;
    }

    setErrorMsg('');
    pushUndoSnapshot(draft, audit, 'AI viết dài thêm');
    setExtendingArticle(true);

    let workingDraft = {
      ...draft,
      sections: draft.sections.map((s) => ({ ...s })),
    };
    let rewrittenCount = 0;
    let lastAudit = null;

    try {
      const cleanSapo = String(workingDraft.sapo_text || '').trim();
      const derivedBullets = cleanSapo
        ? sapoTextToSummaryBullets(cleanSapo)
        : (workingDraft.summary_bullets || []).map((b) => String(b || '').trim()).filter(Boolean);
      const stage3Ctx = buildStage3AuditContextFields({
        lockedFacts: workingDraft.locked_facts_text,
        contextSummary,
        topicIntent: queryOverrides.intent || queryUnderstanding?.intent || workingDraft.topic_intent,
        allowScoreClaims: workingDraft.allow_score_claims,
        mandatoryPoints: workingDraft.mandatory_points,
        matchFacts: workingDraft.match_facts,
      });

      for (let step = 0; step < targetIndices.length; step += 1) {
        const secIdx = targetIndices[step];
        const targetSec = workingDraft.sections[secIdx];
        if (!targetSec) continue;
        setRewritingSectionIdx(secIdx);
        setExtendProgressText(`Đang viết dài mục ${step + 1}/${targetIndices.length}…`);
        const curWords = countVietnameseWords(targetSec.body);
        const payload = {
          article_title: workingDraft.title,
          sport_type: workingDraft.sport_type,
          category: workingDraft.category,
          section_index: secIdx,
          current_heading: String(targetSec.heading || ''),
          current_body: String(targetSec.body || ''),
          editorial_instruction: buildExtendSectionInstruction(curWords, 150),
          target_words: 150,
          length: workingDraft.length_preset || 'standard',
          focus_keyword: String(workingDraft.focus_keyword || '').trim() || undefined,
          summary_bullets: derivedBullets,
          sections: workingDraft.sections.map((s) => ({
            heading: String(s?.heading || '').trim(),
            body: String(s?.body || '').trim(),
          })),
          court_tip: workingDraft.court_tip,
          cta_label: workingDraft.cta_label,
          cta_url: workingDraft.cta_url,
          exclude_slug: editingArticle?.slug || undefined,
          ...stage3Ctx,
        };
        const res = await apiClient.post('/api/admin/news/rewrite-section', payload, {
          headers: getAdminAuthHeaders(),
          timeout: AI_GENERATION_TIMEOUT_MS,
        });
        const data = res.data || {};
        const rawHeading = data.heading ?? data.section?.heading;
        const rawBody = data.body ?? data.section?.body;
        const nextHeading =
          rawHeading !== undefined && rawHeading !== null && String(rawHeading).trim()
            ? String(rawHeading).trim()
            : String(targetSec.heading || '');
        const nextBody =
          rawBody !== undefined && rawBody !== null && String(rawBody).trim()
            ? String(rawBody).trim()
            : String(targetSec.body || '');

        workingDraft = {
          ...workingDraft,
          sections: workingDraft.sections.map((sec, i) =>
            i === secIdx ? { ...sec, heading: nextHeading, body: nextBody } : sec
          ),
        };
        rewrittenCount += 1;
        skipNextAutoAuditRef.current = true;
        setDraft(workingDraft);
        if (data.audit) {
          lastAudit = normalizeAuditResult(data.audit, workingDraft);
          setAudit(lastAudit);
        }
      }

      if (rewrittenCount > 0) {
        if (!lastAudit) {
          void runContentAudit(workingDraft, 'FAST_CPU', { silent: true });
        }
        notify?.(
          'success',
          `✍️ Đã viết dài thêm ${rewrittenCount} mục ngắn nhất (giữ nguyên Sapo, các mục khác & ảnh bìa; dùng ↩️ Hoàn tác để khôi phục).`
        );
      }
    } catch (err) {
      const msg = extractApiError(
        err,
        'Không thể viết dài thêm bài viết lúc này (POST /api/admin/news/rewrite-section).'
      );
      setErrorMsg(msg);
      notify?.('error', msg);
    } finally {
      setRewritingSectionIdx(null);
      setExtendingArticle(false);
      setExtendProgressText('');
    }
  }, [
    audit,
    contextSummary,
    draft,
    editingArticle?.slug,
    extendingArticle,
    generatingAi,
    generatingOutline,
    notify,
    optimizingAi,
    pushUndoSnapshot,
    queryOverrides.intent,
    queryUnderstanding?.intent,
    rewritingSectionIdx,
    runContentAudit,
    submittingAction,
  ]);

  // Cover Handlers
  const handleSelectCoverTemplate = useCallback(
    async (templateId) => {
      setCoverPopoverOpen(false);
      setDraft((prev) => ({
        ...prev,
        cover_mode: 'pillow',
        cover_template: templateId,
      }));
      setPendingUploadFile(null);
      setCoverBusy(true);
      try {
        if (editingArticle?.id) {
          const resolvedTpl =
            templateId === 'AUTO'
              ? COVER_TEMPLATES[
                  (COVER_TEMPLATES.findIndex((t) => t.id === draft.cover_template) + 1) %
                    COVER_TEMPLATES.length
                ].id
              : templateId;
          const res = await apiClient.post(
            `/api/admin/news/articles/${editingArticle.id}/rerender-cover`,
            { cover_template: resolvedTpl },
            { headers: getAdminAuthHeaders(), timeout: 25000 }
          );
          const nextUrl = res.data?.thumbnail_url || res.data?.article?.thumbnail_url || draft.thumbnail_url;
          const nextTpl = res.data?.cover_template || resolvedTpl;
          const ver = Date.now();
          setDraft((prev) => ({ ...prev, thumbnail_url: nextUrl, cover_template: nextTpl }));
          setCoverCacheBust(ver);
          setCoverImgError(false);
          onCoverUpdated?.(editingArticle.id, nextUrl, nextTpl, ver);
        } else {
          const res = await apiClient.post(
            '/api/admin/news/preview-cover',
            {
              title: draft.title.trim() || draft.prompt.trim().slice(0, 75) || `Bản tin ${draft.sport_type} SPORTY`,
              sport_type: draft.sport_type,
              category: draft.category,
              cover_template: templateId === 'AUTO' ? 'AUTO' : templateId,
              current_template:
                draft.cover_template && draft.cover_template !== 'AUTO' && draft.cover_template !== 'custom_upload'
                  ? draft.cover_template
                  : undefined,
            },
            { headers: getAdminAuthHeaders(), timeout: 25000 }
          );
          const nextUrl = res.data?.thumbnail_url || draft.thumbnail_url;
          const nextTpl = res.data?.cover_template || templateId;
          setDraft((prev) => ({ ...prev, thumbnail_url: nextUrl, cover_template: nextTpl }));
          setCoverCacheBust(Date.now());
          setCoverImgError(false);
        }
        notify?.(
          'success',
          `🎨 Đã đổi ảnh bìa 16:9 (${
            COVER_POPOVER_OPTIONS.find((o) => o.id === templateId)?.label || templateId
          })!`
        );
      } catch (err) {
        notify?.('error', extractApiError(err, 'Không thể kết xuất mẫu bìa Pillow WebP lúc này.'));
      } finally {
        setCoverBusy(false);
      }
    },
    [
      editingArticle?.id,
      draft.title,
      draft.prompt,
      draft.sport_type,
      draft.category,
      draft.thumbnail_url,
      draft.cover_template,
      onCoverUpdated,
      notify,
    ]
  );

  const handleUploadCoverFile = useCallback(
    async (file) => {
      if (!file) return;
      if (file.size > MAX_COVER_UPLOAD_BYTES) {
        notify?.('error', 'Ảnh bìa vượt quá giới hạn 5MB. Vui lòng chọn ảnh PNG/JPG/WEBP ≤ 5MB.');
        if (coverFileInputRef.current) coverFileInputRef.current.value = '';
        return;
      }
      setCoverBusy(true);
      try {
        const fd = new FormData();
        fd.append('file', file);
        if (draft.title.trim()) fd.append('title', draft.title.trim());

        const endpoint = editingArticle?.id
          ? `/api/admin/news/articles/${editingArticle.id}/upload-cover`
          : '/api/admin/news/upload-draft-cover';

        const res = await apiClient.post(endpoint, fd, {
          headers: { ...getAdminAuthHeaders(), 'Content-Type': 'multipart/form-data' },
          timeout: 30000,
        });
        const nextUrl = res.data?.thumbnail_url || res.data?.article?.thumbnail_url || '';
        const ver = Date.now();
        setDraft((prev) => ({
          ...prev,
          cover_mode: 'upload',
          cover_template: 'custom_upload',
          thumbnail_url: nextUrl || prev.thumbnail_url,
        }));
        setPendingUploadFile(file);
        setCoverCacheBust(ver);
        setCoverImgError(false);
        if (editingArticle?.id && nextUrl) {
          onCoverUpdated?.(editingArticle.id, nextUrl, 'custom_upload', ver);
        }
        notify?.('success', '📁 Đã tải lên & chuẩn hóa ảnh bìa 1200×630 WebP!');
      } catch (err) {
        notify?.('error', extractApiError(err, 'Không thể tải ảnh bìa (hỗ trợ PNG/JPG/WEBP ≤ 5MB).'));
      } finally {
        setCoverBusy(false);
        if (coverFileInputRef.current) coverFileInputRef.current.value = '';
      }
    },
    [draft.title, editingArticle?.id, onCoverUpdated, notify]
  );

  // Thin 7-action toolbar formatting helpers
  const applyMarkdownToActiveSection = useCallback(
    (transformFn) => {
      const idx = Math.min(Math.max(0, activeSectionIdx), Math.max(0, draft.sections.length - 1));
      const textarea = sectionTextareaRefs.current[idx];
      setDraft((prev) => {
        const nextSections = prev.sections.map((s, i) => {
          if (i !== idx) return s;
          const body = String(s.body || '');
          if (textarea && typeof textarea.selectionStart === 'number') {
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            const selected = body.slice(start, end);
            const inserted = transformFn(selected);
            return { ...s, body: body.slice(0, start) + inserted + body.slice(end) };
          }
          const inserted = transformFn('');
          const sep = body.trim() ? '\n\n' : '';
          return { ...s, body: `${body}${sep}${inserted}` };
        });
        return { ...prev, sections: nextSections };
      });
    },
    [activeSectionIdx, draft.sections.length]
  );

  const handleInsertInternalLink = () => {
    const cleanUrl = linkUrlInput.trim();
    const cleanLabel = linkTextInput.trim() || 'Xem chi tiết tại SPORTY';
    if (!cleanUrl || !isValidInternalUrl(cleanUrl)) {
      setLinkError('Chỉ chấp nhận liên kết nội bộ SPORTY bắt đầu bằng "/" (VD: /fields, /events).');
      return;
    }
    setLinkError('');
    applyMarkdownToActiveSection((sel) => `[${sel || cleanLabel}](${cleanUrl})`);
    setLinkPopoverOpen(false);
    setLinkTextInput('');
  };

  const handleUploadInlineImage = async (file) => {
    if (!file) return;
    if (file.size > MAX_COVER_UPLOAD_BYTES) {
      notify?.('error', 'Ảnh chèn bài viết vượt quá giới hạn 5MB.');
      if (inlineImgInputRef.current) inlineImgInputRef.current.value = '';
      return;
    }
    setUploadingInlineImage(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (draft.title.trim()) fd.append('title', draft.title.trim());
      const res = await apiClient.post('/api/admin/news/upload-draft-cover', fd, {
        headers: { ...getAdminAuthHeaders(), 'Content-Type': 'multipart/form-data' },
        timeout: 30000,
      });
      const url = res.data?.thumbnail_url;
      if (url) {
        const caption = mediaCaptionInput.trim() || file.name.replace(/\.[^.]+$/, '') || 'Hình ảnh thực tế SPORTY';
        applyMarkdownToActiveSection(() => `![${caption}](${url})`);
        notify?.('success', '🖼️ Đã chèn ảnh nội bộ vào bài viết!');
        setMediaPopoverOpen(false);
        setMediaCaptionInput('');
      }
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể tải ảnh chèn vào bài viết.'));
    } finally {
      setUploadingInlineImage(false);
      if (inlineImgInputRef.current) inlineImgInputRef.current.value = '';
    }
  };

  const handleInsertMediaByInternalPath = () => {
    const url = mediaUrlInput.trim();
    if (!url || !isValidInternalUrl(url)) {
      notify?.('error', 'Chỉ cho phép đường dẫn hình ảnh nội bộ bắt đầu bằng "/".');
      return;
    }
    const caption = mediaCaptionInput.trim() || 'Hình ảnh minh họa SPORTY';
    applyMarkdownToActiveSection(() => `![${caption}](${url})`);
    setMediaPopoverOpen(false);
    setMediaUrlInput('');
    setMediaCaptionInput('');
  };

  // Audit breakdown for right-column card & inline strips
  const allIssues = useMemo(() => audit?.issues || [], [audit]);

  const titleIssues = useMemo(
    () => allIssues.filter((iss) => (iss.target_field || iss.field) === 'title'),
    [allIssues]
  );

  const sapoIssues = useMemo(
    () =>
      allIssues.filter((iss) =>
        /^summary(?:_bullets)?_\d+$|^sapo$/.test(String(iss.target_field || iss.field || ''))
      ),
    [allIssues]
  );

  const courtTipIssues = useMemo(
    () => allIssues.filter((iss) => (iss.target_field || iss.field) === 'court_tip'),
    [allIssues]
  );

  const ctaIssues = useMemo(() => {
    const matched = allIssues.filter((iss) => {
      const f = String(iss.target_field || iss.field || '');
      return f === 'cta_label' || f === 'cta_url' || f === 'cta';
    });
    const hasPrimaryCta = matched.some((iss) => (iss.target_field || iss.field) === 'cta');
    return hasPrimaryCta
      ? matched.filter((iss) => {
          const f = String(iss.target_field || iss.field || '');
          return f === 'cta' || !iss.recommended_cta;
        })
      : matched;
  }, [allIssues]);

  const spellingOnlyIssues = useMemo(
    () => allIssues.filter((iss) => resolveIssueCategory(iss.category, iss.type) === 'SPELLING'),
    [allIssues]
  );

  const factCheckIssues = useMemo(
    () => allIssues.filter((iss) => resolveIssueCategory(iss.category, iss.type) === 'FACT_CHECK'),
    [allIssues]
  );

  const readabilityIssues = useMemo(
    () => allIssues.filter((iss) => resolveIssueCategory(iss.category, iss.type) === 'READABILITY'),
    [allIssues]
  );

  const longSentenceIssues = useMemo(
    () => readabilityIssues.filter(isLongSentenceIssue),
    [readabilityIssues]
  );

  const longParagraphIssues = useMemo(
    () => readabilityIssues.filter((iss) => !isLongSentenceIssue(iss)),
    [readabilityIssues]
  );

  const seoEeatIssues = useMemo(
    () =>
      allIssues.filter((iss) => {
        const cat = resolveIssueCategory(iss.category, iss.type);
        const f = String(iss.target_field || iss.field || '');
        return (
          cat === 'GOOGLE_SEO' ||
          cat === 'GOOGLE_NEWS_STYLE' ||
          cat === 'EEAT' ||
          f === 'cta_label' ||
          f === 'cta_url' ||
          f === 'cta' ||
          f === 'court_tip'
        );
      }),
    [allIssues]
  );

  const remainingRedErrors = useMemo(
    () => allIssues.filter((iss) => iss.severity === 'error'),
    [allIssues]
  );

  // Persist / Publish / Schedule / Draft
  const executePersistArticle = useCallback(
    async (action) => {
      setErrorMsg('');
      const cleanTitle = draft.title.trim();
      if (cleanTitle.length < 5) {
        const m = 'Tiêu đề bài báo cần tối thiểu 5 ký tự.';
        setErrorMsg(m);
        notify?.('error', m);
        return;
      }

      const cleanSections = draft.sections
        .map((s) => ({ heading: String(s?.heading || '').trim(), body: String(s?.body || '').trim() }))
        .filter((s) => s.heading || s.body);
      if (cleanSections.length === 0 || !cleanSections.some((s) => s.body.length >= 10)) {
        const m = 'Vui lòng nhập ít nhất 1 mục nội dung chi tiết (≥ 10 ký tự).';
        setErrorMsg(m);
        notify?.('error', m);
        return;
      }

      const cleanCtaUrl = draft.cta_url.trim();
      if (cleanCtaUrl && !isValidInternalUrl(cleanCtaUrl)) {
        const m = 'Liên kết CTA chỉ chấp nhận đường dẫn nội bộ SPORTY bắt đầu bằng "/".';
        setErrorMsg(m);
        notify?.('error', m);
        return;
      }

      if (action === 'SCHEDULE' && !draft.scheduled_at_local) {
        const m = 'Vui lòng chọn ngày giờ hẹn đăng (Giờ Việt Nam) trước khi lên lịch.';
        setErrorMsg(m);
        notify?.('error', m);
        return;
      }

      const cleanSapo = draft.sapo_text.trim();
      const derivedBullets = cleanSapo
        ? sapoTextToSummaryBullets(cleanSapo)
        : [cleanTitle];
      const digestContent = cleanSections
        .map((s) => (s.heading ? `## ${s.heading}\n${s.body}` : s.body))
        .join('\n\n');
      const cleanTip = draft.court_tip.trim();
      const factBrief = parseLockedFactsToArray(draft.locked_facts_text);

      setSubmittingAction(action);
      const headers = getAdminAuthHeaders();
      try {
        let savedRaw = null;
        const readinessScore = audit ? audit.google_readiness_score ?? audit.score : undefined;

        if (editingArticle?.id) {
          const putPayload = {
            title: cleanTitle,
            sport_type: draft.sport_type,
            category: draft.category,
            author_label: draft.author_label.trim() || DEFAULT_AUTHOR_LABEL,
            sapo: cleanSapo || undefined,
            summary_bullets: derivedBullets,
            sections: cleanSections,
            digest_content: digestContent,
            court_tip: cleanTip,
            practical_tip: cleanTip,
            cta_label: draft.cta_label.trim(),
            cta_url: cleanCtaUrl,
            linked_entity_ref: draft.linked_entity_ref || undefined,
            fact_brief: factBrief.length > 0 ? factBrief : undefined,
            thumbnail_url: draft.thumbnail_url || undefined,
            cover_template: draft.cover_template === 'AUTO' ? undefined : draft.cover_template,
            quality_score: readinessScore,
            is_pinned: Boolean(draft.is_pinned),
            expires_at: fromDatetimeLocalValue(draft.expires_at_local),
            status: action === 'SAVE_DRAFT' ? 'DRAFT' : undefined,
            scheduled_publish_at:
              action === 'SCHEDULE' ? fromDatetimeLocalValue(draft.scheduled_at_local) : undefined,
          };

          const putRes = await apiClient.put(`/api/admin/news/articles/${editingArticle.id}`, putPayload, {
            headers,
            timeout: 25000,
          });
          savedRaw = putRes.data?.article ?? putRes.data?.data ?? putRes.data;

          if (action === 'PUBLISH_NOW') {
            const pubRes = await apiClient.post(
              `/api/admin/news/articles/${editingArticle.id}/publish`,
              {},
              { headers, timeout: 15000 }
            );
            savedRaw = pubRes.data?.article ?? savedRaw;
          } else if (action === 'SCHEDULE') {
            const schRes = await apiClient.post(
              `/api/admin/news/articles/${editingArticle.id}/schedule`,
              { scheduled_publish_at: fromDatetimeLocalValue(draft.scheduled_at_local) },
              { headers, timeout: 15000 }
            );
            savedRaw = schRes.data?.article ?? savedRaw;
          }
        } else {
          const createPayload = {
            title: cleanTitle,
            sport_type: draft.sport_type,
            category: draft.category,
            author_label: draft.author_label.trim() || DEFAULT_AUTHOR_LABEL,
            sapo: cleanSapo || undefined,
            summary_bullets: derivedBullets,
            sections: cleanSections,
            digest_content: digestContent,
            court_tip: cleanTip,
            practical_tip: cleanTip,
            cta_label: draft.cta_label.trim() || undefined,
            cta_url: cleanCtaUrl || undefined,
            linked_entity_ref: draft.linked_entity_ref || undefined,
            fact_brief: factBrief.length > 0 ? factBrief : undefined,
            origin_type: draft.origin_type || 'ADMIN_MANUAL',
            ai_model_used:
              draft.origin_type === 'ADMIN_MANUAL' ? undefined : draft.ai_model_used || defaultModel,
            thumbnail_url: draft.thumbnail_url || undefined,
            cover_template:
              draft.cover_mode === 'upload'
                ? 'custom_upload'
                : draft.cover_template !== 'AUTO'
                  ? draft.cover_template
                  : undefined,
            quality_score: readinessScore,
            is_pinned: Boolean(draft.is_pinned),
            expires_at: fromDatetimeLocalValue(draft.expires_at_local),
            publish_action: action,
            scheduled_publish_at:
              action === 'SCHEDULE' ? fromDatetimeLocalValue(draft.scheduled_at_local) : undefined,
          };

          const createRes = await apiClient.post('/api/admin/news/articles/manual', createPayload, {
            headers,
            timeout: 25000,
          });
          savedRaw = createRes.data?.article ?? createRes.data?.data ?? createRes.data;

          if (
            draft.cover_mode === 'upload' &&
            pendingUploadFile &&
            savedRaw?.id &&
            savedRaw.cover_template !== 'custom_upload'
          ) {
            const fd = new FormData();
            fd.append('file', pendingUploadFile);
            const upRes = await apiClient.post(
              `/api/admin/news/articles/${savedRaw.id}/upload-cover`,
              fd,
              { headers: { ...headers, 'Content-Type': 'multipart/form-data' }, timeout: 30000 }
            );
            if (upRes.data?.article?.id) savedRaw = upRes.data.article;
          }
        }

        const saved = normalizeArticle(savedRaw?.id ? savedRaw : { ...editingArticle, title: cleanTitle });
        setLastSavedArticle(saved);
        notify?.(
          'success',
          action === 'PUBLISH_NOW'
            ? `🚀 Đã duyệt & xuất bản "${saved.title.slice(0, 52)}" lên Website!`
            : action === 'SCHEDULE'
              ? `📅 Đã lên lịch tự động đăng "${saved.title.slice(0, 52)}"!`
              : `💾 Đã lưu bản nháp "${saved.title.slice(0, 52)}"!`
        );

        if (editingArticle) {
          onCancelEditing?.();
        } else {
          try {
            localStorage.removeItem(NEWSROOM_DRAFT_STORAGE_KEY);
          } catch {
            // ignore
          }
          setDraft(INITIAL_DRAFT);
          setFallbackNoticeDismissed(false);
          setAudit(null);
          setTypoCorrections([]);
          setEditorialMode('');
          setInternalTodayContext(null);
          setContextSummary(null);
          setContextDrawerOpen(false);
          setQueryUnderstanding(null);
          setQueryOverrides({ intent: '', team: '', keyword: '' });
          setNeedsInputState(null);
          setQuickFactsOpen(false);
          setOutlineDraft(null);
          focusKeywordTouchedRef.current = false;
          categoryTouchedRef.current = false;
          setUndoStack([]);
          setPendingUploadFile(null);
        }
        await onArticleCreated?.(saved);
      } catch (err) {
        const msg = extractApiError(err, 'Không thể lưu hoặc xuất bản bài viết lúc này.');
        setErrorMsg(msg);
        notify?.('error', msg);
      } finally {
        setSubmittingAction('');
      }
    },
    [draft, editingArticle, audit, defaultModel, pendingUploadFile, notify, onCancelEditing, onArticleCreated]
  );

  const handleRequestPersistArticle = useCallback(
    (overrideAction = null) => {
      const action = overrideAction || draft.publish_action;
      if ((action === 'PUBLISH_NOW' || action === 'SCHEDULE') && remainingRedErrors.length > 0) {
        setPrePublishGuardAction(action);
        return;
      }
      void executePersistArticle(action);
    },
    [draft.publish_action, remainingRedErrors.length, executePersistArticle]
  );

  const coverPreviewSrc = coverImgError
    ? resolveNewsCoverFallback(draft.sport_type)
    : resolveNewsThumbnailUrl(draft.thumbnail_url, draft.sport_type, coverCacheBust);

  const busyAny =
    generatingAi ||
    generatingOutline ||
    optimizingAi ||
    extendingArticle ||
    syncingQuickFixtures ||
    rewritingSectionIdx !== null ||
    Boolean(submittingAction);

  const lengthStatus = useMemo(
    () => computeLengthStatus(audit, draft, draft.length_preset),
    [audit, draft]
  );
  const duplicateIssues = useMemo(
    () => allIssues.filter((iss) => (iss.stage4_kind || classifyStage4Issue(iss)) === 'DUPLICATE_SENTENCE'),
    [allIssues]
  );
  const duplicateCount = Math.max(duplicateIssues.length, Number(audit?.duplicate_sentence_count || 0));
  const shortSectionIssues = useMemo(
    () => allIssues.filter((iss) => (iss.stage4_kind || classifyStage4Issue(iss)) === 'SHORT_SECTION'),
    [allIssues]
  );
  const stage4FactHighlights = useMemo(
    () =>
      allIssues.filter((iss) => {
        const k = iss.stage4_kind || classifyStage4Issue(iss);
        return (
          k === 'WRONG_GOAL_ROLE' ||
          k === 'POSSESSION_DIRECTION' ||
          k === 'FABRICATED_ACHIEVEMENT' ||
          k === 'LOOKUP_MISSING_ASKED_FIELD'
        );
      }),
    [allIssues]
  );
  const effectiveQueryUnderstanding = useMemo(() => {
    if (!queryUnderstanding) return null;
    return {
      ...queryUnderstanding,
      intent: queryOverrides.intent || queryUnderstanding.intent,
      team: queryOverrides.team !== '' ? queryOverrides.team : queryUnderstanding.team,
      seo_keyword:
        queryOverrides.keyword !== ''
          ? queryOverrides.keyword
          : focusKeywordTouchedRef.current && draft.focus_keyword.trim()
            ? draft.focus_keyword.trim()
            : queryUnderstanding.seo_keyword,
    };
  }, [queryUnderstanding, queryOverrides.intent, queryOverrides.team, queryOverrides.keyword, draft.focus_keyword]);
  const queryDataStatus = useMemo(
    () => getQueryDataStatus(effectiveQueryUnderstanding),
    [effectiveQueryUnderstanding]
  );
  const generateProgressLabel = useMemo(
    () => formatGenerateProgressLabel(generateProgress, generateElapsedSec),
    [generateProgress, generateElapsedSec]
  );

  // SVG circular gauge geometry (100% honest scoring: Emerald ONLY when score >= 85 && !has_critical_errors)
  const hasAudit = Boolean(audit);
  const score = hasAudit ? audit.google_readiness_score ?? audit.score ?? 0 : null;
  const hasCriticalErrors =
    hasAudit && (Boolean(audit?.has_critical_errors) || remainingRedErrors.length > 0);
  const passedGoogleStandard =
    hasAudit &&
    score !== null &&
    score >= 85 &&
    !hasCriticalErrors &&
    audit.passed_google_standard !== false;
  const needsFixBeforePublish =
    hasAudit && score !== null && (hasCriticalErrors || score < 75);
  const gaugeRadius = 48;
  const gaugeCirc = 2 * Math.PI * gaugeRadius;
  const gaugePct = score !== null ? Math.min(100, Math.max(0, score)) : 0;
  const gaugeOffset = gaugeCirc * (1 - gaugePct / 100);
  const gaugeStroke =
    !hasAudit || score === null
      ? '#334155'
      : passedGoogleStandard
        ? '#10b981'
        : hasCriticalErrors || score < 70
          ? '#ef4444'
          : '#f59e0b';
  const gaugeGlow =
    !hasAudit || score === null
      ? 'none'
      : passedGoogleStandard
        ? 'drop-shadow(0 0 8px rgba(16,185,129,0.35))'
        : hasCriticalErrors || score < 70
          ? 'drop-shadow(0 0 8px rgba(239,68,68,0.3))'
          : 'drop-shadow(0 0 8px rgba(245,158,11,0.3))';
  const auditStatusToneClass =
    !hasAudit || score === null
      ? 'bg-[#0f1726] border-slate-800 text-slate-400 asn-muted'
      : passedGoogleStandard
        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300 asn-emerald'
        : hasCriticalErrors || score < 70
          ? 'bg-red-500/15 border-red-500/35 text-red-300 asn-rose'
          : 'bg-amber-500/15 border-amber-500/35 text-amber-300 asn-amber';
  const auditStatusHeadline =
    !hasAudit || score === null
      ? 'CHỜ KIỂM ĐỊNH GOOGLE NEWS'
      : passedGoogleStandard
        ? 'ĐẠT TIÊU CHUẨN GOOGLE NEWS'
        : needsFixBeforePublish
          ? 'CẦN SỬA LỖI TRƯỚC KHI ĐĂNG'
          : 'CẦN TỐI ƯU THÊM';

  const activeTypoCorrections = useMemo(
    () => (typoCorrections.length > 0 ? typoCorrections : audit?.typo_corrections || []),
    [typoCorrections, audit?.typo_corrections]
  );
  const activeEditorialMode = editorialMode || audit?.editorial_mode || '';
  const contextBadgeInfo = useMemo(
    () => getContextGroundingBadgeInfo(contextSummary),
    [contextSummary]
  );

  const measuredFocusKeyword =
    audit?.measured_focus_keyword ||
    audit?.effective_focus_keyword ||
    audit?.keyword_stats?.measured_focus_keyword ||
    audit?.keyword_stats?.focus_keyword ||
    draft.focus_keyword.trim() ||
    '';
  const rawMeasuredDensity =
    audit?.keyword_density_pct ??
    audit?.keyword_stats?.keyword_density_pct ??
    audit?.keyword_stats?.density_pct ??
    audit?.keyword_stats?.density_percent ??
    audit?.keyword_stats?.density ??
    null;
  const measuredDensityPct =
    rawMeasuredDensity !== null && rawMeasuredDensity !== '' && Number.isFinite(Number(rawMeasuredDensity))
      ? Number(rawMeasuredDensity)
      : null;

  const firstTitleIssue = titleIssues[0] || null;
  const firstFixableTitleIssue = titleIssues.find(isIssueAutoFixable) || null;
  const titleRedIssues = useMemo(
    () => titleIssues.filter((iss) => iss.severity === 'error'),
    [titleIssues]
  );
  const isTitleSerpValid = titleLen >= 45 && titleLen <= 68 && titleIssues.length === 0;

  const firstFixableSeoIssue =
    seoEeatIssues.find(isIssueAutoFixable) ||
    titleIssues.find(isIssueAutoFixable) ||
    null;
  const seoDensityTooHigh = measuredDensityPct !== null && measuredDensityPct > 2.8;
  const seoHasCritical = seoEeatIssues.some((iss) => iss.severity === 'error');
  const seoEeatNeedsWork =
    hasAudit &&
    (seoEeatIssues.length > 0 ||
      seoDensityTooHigh ||
      !audit.checklist?.seo_keywords?.ok ||
      !audit.checklist?.eeat?.ok);
  const copyrightNeedsWork = Boolean(hasAudit && audit.checklist?.copyright && !audit.checklist.copyright.ok);
  const spellingErrorCount = !hasAudit
    ? 0
    : Math.max(
        spellingOnlyIssues.length,
        Number(audit?.spelling_error_count ?? 0) || 0,
        audit.checklist?.spelling && !audit.checklist.spelling.ok
          ? Number(audit.checklist.spelling.count || 0)
          : 0
      );
  const spellingHasIssues = spellingErrorCount > 0;
  const longSentenceCount = !hasAudit
    ? 0
    : Math.max(longSentenceIssues.length, Number(audit?.long_sentence_count ?? 0) || 0);
  const longParagraphCount = !hasAudit
    ? 0
    : Math.max(longParagraphIssues.length, Number(audit?.long_paragraph_count ?? 0) || 0);
  const readabilityChecklistWarn = Boolean(
    hasAudit &&
      longSentenceCount === 0 &&
      longParagraphCount === 0 &&
      audit.checklist?.readability &&
      !audit.checklist.readability.ok
  );

  const sportSelectOptions = useMemo(() => {
    const base = [...CORE_FIVE_SPORTS];
    if (draft.sport_type && !base.includes(draft.sport_type)) base.push(draft.sport_type);
    return base;
  }, [draft.sport_type]);

  const editorialAngleOptions = useMemo(() => {
    const current = String(draft.editorial_angle || '').trim();
    if (!current || EDITORIAL_ANGLE_OPTIONS.some((opt) => opt.value === current)) {
      return EDITORIAL_ANGLE_OPTIONS;
    }
    return [...EDITORIAL_ANGLE_OPTIONS, { value: current, label: `✨ ${current}` }];
  }, [draft.editorial_angle]);

  const visibleHighlightSuggestions = useMemo(
    () =>
      showAllSuggestions
        ? HIGHLIGHT_QUICK_SUGGESTIONS
        : HIGHLIGHT_QUICK_SUGGESTIONS.slice(0, INITIAL_VISIBLE_HIGHLIGHT_CHIPS),
    [showAllSuggestions]
  );

  const previewDraftForModal = useMemo(
    () => ({
      ...draft,
      summary_bullets: draft.sapo_text.trim()
        ? sapoTextToSummaryBullets(draft.sapo_text)
        : draft.summary_bullets,
    }),
    [draft]
  );

  const isScheduleAction = draft.publish_action === 'SCHEDULE';
  const isSaveDraftAction = draft.publish_action === 'SAVE_DRAFT';
  const publishButtonThemeClass = isScheduleAction
    ? 'bg-sky-500 hover:bg-sky-400 text-slate-950 asn-dark-ink shadow-lg shadow-sky-500/20'
    : isSaveDraftAction
      ? 'bg-indigo-500 hover:bg-indigo-400 text-white asn-white-ink shadow-lg shadow-indigo-500/20'
      : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 asn-dark-ink shadow-lg shadow-emerald-500/20';
  const publishButtonInkClass = isSaveDraftAction
    ? 'text-white asn-white-ink'
    : 'text-slate-950 asn-dark-ink';

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start mt-5">
      {/* ===================================================================== */}
      {/* LEFT COLUMN (8 COLS): ZEN MINIMALIST DOCUMENT & AI PROMPT SURFACE     */}
      {/* ===================================================================== */}
      <div className="xl:col-span-8 rounded-2xl border border-slate-800/80 bg-[#0b121e] p-5 sm:p-6 space-y-5">
        {/* Active Editing Banner (shown only when editing an existing DB article) */}
        {editingArticle && (
          <div className="rounded-xl bg-[#0f1726] border border-slate-700/80 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="font-semibold text-emerald-300 asn-emerald">
                Đang chỉnh sửa #{editingArticle.id}:
              </span>
              <span className="font-medium text-slate-100 truncate py-1 max-w-[340px]">
                {editingArticle.title}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full border text-[10.5px] font-medium ${
                  (STATUS_META[editingArticle.status] || STATUS_META.DRAFT).badgeClass
                }`}
              >
                {(STATUS_META[editingArticle.status] || STATUS_META.DRAFT).label}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                onCancelEditing?.();
                focusKeywordTouchedRef.current = false;
                categoryTouchedRef.current = false;
                setDraft(loadSavedDraftFromStorage() || INITIAL_DRAFT);
                setFallbackNoticeDismissed(false);
                setAudit(null);
                setTypoCorrections([]);
                setEditorialMode('');
                setInternalTodayContext(null);
                setContextSummary(null);
                setNeedsInputState(null);
                setQuickFactsOpen(false);
                setOutlineDraft(null);
                setContextDrawerOpen(false);
                setUndoStack([]);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-medium text-slate-200 cursor-pointer shrink-0"
            >
              <RotateCcw size={11} />
              <span>Tạo bài mới</span>
            </button>
          </div>
        )}

        {/* Saved / Published Slim Confirmation */}
        {lastSavedArticle && !editingArticle && (
          <div className="rounded-xl bg-emerald-950/35 border border-emerald-500/25 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
              <span className="font-semibold text-emerald-300 asn-emerald">Đã lưu:</span>
              <span className="font-medium text-slate-100 truncate py-1 max-w-[320px]">
                {lastSavedArticle.title}
              </span>
              <span
                className={`px-2 py-0.5 rounded border text-[10px] font-medium ${
                  (ORIGIN_META[lastSavedArticle.origin_type] || ORIGIN_META.ADMIN_MANUAL).badgeClass
                }`}
              >
                {(ORIGIN_META[lastSavedArticle.origin_type] || ORIGIN_META.ADMIN_MANUAL).shortLabel}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {lastSavedArticle.status === 'PUBLISHED' && lastSavedArticle.slug && (
                <a
                  href={`/news/${encodeURIComponent(lastSavedArticle.slug)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 asn-emerald text-[11px] font-semibold no-underline"
                >
                  <ExternalLink size={11} />
                  <span>Xem trên Tạp chí</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => setLastSavedArticle(null)}
                aria-label="Đóng thông báo"
                className="p-1 rounded hover:bg-white/10 text-slate-400 cursor-pointer bg-transparent border-0"
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {/* Error Strip */}
        {errorMsg && (
          <div className="rounded-xl bg-red-950/45 border border-red-500/25 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-red-300 asn-rose">
            <span className="inline-flex items-center gap-2">
              <AlertTriangle size={14} className="text-red-400 shrink-0" />
              {errorMsg}
            </span>
            <button
              type="button"
              onClick={() => setErrorMsg('')}
              aria-label="Đóng lỗi"
              className="p-1 rounded hover:bg-white/10 text-slate-400 cursor-pointer bg-transparent border-0"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {/* ================================================================= */}
        {/* 1. PROMPT AI BOX                                                  */}
        {/* ================================================================= */}
        <section className="rounded-xl border border-slate-800/90 bg-[#0f1726]/90 p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-100">
            ✨ Bạn muốn AI viết về chủ đề gì?
          </div>

          <textarea
            id="nr-prompt-input"
            rows={2}
            value={draft.prompt}
            onCompositionStart={() => {
              isPromptComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isPromptComposingRef.current = false;
            }}
            onChange={(e) => {
              const nextVal = e.target.value;
              categoryTouchedRef.current = false;
              setContextSummary(null);
              setContextDrawerOpen(false);
              setNeedsInputState(null);
              setQueryOverrides({ intent: '', team: '', keyword: '' });
              if (!focusKeywordTouchedRef.current) {
                setTypoCorrections([]);
                setEditorialMode('');
                setInternalTodayContext(null);
              }
              setDraft((p) => ({
                ...p,
                prompt: nextVal,
                focus_keyword: focusKeywordTouchedRef.current ? p.focus_keyword : '',
              }));
            }}
            placeholder="Nhập ý tưởng, chủ đề hoặc để trống để tự soạn bài thủ công ngay bên dưới..."
            className="w-full rounded-lg bg-[#090f1a] border border-slate-800 focus:border-slate-600 focus:outline-none p-3 text-sm text-slate-200 leading-relaxed resize-none placeholder:text-slate-500"
          />

          {/* Stage 4: "🧠 AI hiểu là…" Card (debounced 500ms resolve-context, inline editable) */}
          {draft.prompt.trim().length >= 4 && (effectiveQueryUnderstanding || resolvingContext) && (
            <div
              data-testid="nr-ai-understands-card"
              className="rounded-xl bg-[#090f1a]/95 border border-slate-800/95 px-3 py-2.5 space-y-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                  <span>🧠 AI hiểu là…</span>
                  {resolvingContext && <Loader2 size={12} className="animate-spin text-sky-400 shrink-0" />}
                </div>
                {queryDataStatus && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold ${queryDataStatus.className}`}
                    >
                      <span>{queryDataStatus.icon}</span>
                      <span>{queryDataStatus.label}</span>
                    </span>
                    {queryDataStatus.detail && (
                      <span className="text-[10.5px] text-slate-400 asn-muted">
                        {queryDataStatus.detail}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {effectiveQueryUnderstanding && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400 asn-muted">
                      Ý định
                    </span>
                    <select
                      aria-label="Chỉnh ý định bài viết"
                      value={effectiveQueryUnderstanding.intent || 'TACTICAL_PREVIEW'}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQueryOverrides((prev) => ({ ...prev, intent: val }));
                        setDraft((p) => ({ ...p, topic_intent: val }));
                      }}
                      className="rounded-lg bg-[#0f1726] border border-slate-700/90 focus:border-emerald-500/50 focus:outline-none px-2 py-1 text-[11.5px] font-medium text-slate-100"
                    >
                      <optgroup label="Tra cứu thời sự">
                        {QUERY_INTENT_OPTIONS.filter((o) => o.group === 'LOOKUP').map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Biên tập chuyên đề">
                        {QUERY_INTENT_OPTIONS.filter((o) => o.group === 'EDITORIAL').map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </label>

                  <label className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400 asn-muted">
                      Đội / Đối thủ
                    </span>
                    <div className="flex items-center gap-1 rounded-lg bg-[#0f1726] border border-slate-700/90 focus-within:border-emerald-500/50 px-2 py-1">
                      <input
                        type="text"
                        aria-label="Chỉnh tên đội bóng"
                        value={
                          queryOverrides.team !== ''
                            ? queryOverrides.team
                            : effectiveQueryUnderstanding.team || ''
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          setQueryOverrides((prev) => ({ ...prev, team: val }));
                        }}
                        placeholder="Không chỉ định CLB"
                        className="flex-1 min-w-0 bg-transparent border-0 focus:outline-none text-[11.5px] font-medium text-slate-100 placeholder:text-slate-500"
                      />
                      {effectiveQueryUnderstanding.opponent && (
                        <span className="shrink-0 px-1.5 py-0.2 rounded bg-sky-500/15 border border-sky-500/30 text-[10px] font-semibold text-sky-300 asn-sky">
                          vs {effectiveQueryUnderstanding.opponent}
                        </span>
                      )}
                    </div>
                  </label>

                  <label className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400 asn-muted">
                      Từ khóa SEO viết lại
                    </span>
                    <input
                      type="text"
                      aria-label="Chỉnh từ khóa SEO"
                      value={
                        queryOverrides.keyword !== ''
                          ? queryOverrides.keyword
                          : effectiveQueryUnderstanding.seo_keyword || ''
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        focusKeywordTouchedRef.current = Boolean(val.trim());
                        setQueryOverrides((prev) => ({ ...prev, keyword: val }));
                        setDraft((p) => ({ ...p, focus_keyword: val }));
                      }}
                      placeholder="Cụm danh từ SEO..."
                      className="rounded-lg bg-[#0f1726] border border-slate-700/90 focus:border-emerald-500/50 focus:outline-none px-2 py-1 text-[11.5px] font-medium text-emerald-300 asn-emerald placeholder:text-slate-500"
                    />
                  </label>
                </div>
              )}

              {effectiveQueryUnderstanding?.freshness_warning && (
                <div className="text-[11px] text-amber-300 asn-amber flex items-center gap-1.5">
                  <AlertTriangle size={12} className="shrink-0" />
                  <span>{effectiveQueryUnderstanding.freshness_warning}</span>
                </div>
              )}
            </div>
          )}

          {/* Round 3: Smart Angle Expander Chips */}
          {contextSummary?.suggested_angles?.length > 0 && (
            <div
              data-testid="nr-smart-angles-bar"
              className="rounded-xl bg-[#090f1a]/90 border border-sky-500/25 px-3 py-2.5 space-y-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-sky-300 asn-sky">
                  💡 Gợi ý góc viết cho chủ đề này:
                </span>
                <span className="text-[10.5px] text-slate-400 asn-muted">
                  Chọn nhanh 1 góc để mở rộng chủ đề
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {contextSummary.suggested_angles.map((chip) => {
                  const isSelected =
                    draft.prompt.trim() === chip.expanded_prompt.trim() ||
                    (chip.angle_note && draft.editorial_angle === chip.angle_note);
                  return (
                    <button
                      key={chip.id || chip.label}
                      type="button"
                      title={chip.angle_note || chip.expanded_prompt}
                      onClick={() => handleApplySmartAngle(chip)}
                      className={`px-2.5 py-1 rounded-full border text-[11px] font-medium transition cursor-pointer ${
                        isSelected
                          ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-300 asn-emerald font-semibold'
                          : 'bg-[#131d2e] hover:bg-slate-800 border-slate-700/80 text-slate-200 hover:text-sky-300'
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Stage 4: NEEDS_INPUT Card (missing facts gate + 3 actionable buttons) */}
          {needsInputState && (
            <div
              data-testid="nr-needs-input-card"
              className="rounded-xl bg-amber-950/35 border border-amber-500/40 p-3.5 space-y-3 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="font-bold text-amber-200 asn-amber flex items-center gap-1.5">
                    <AlertTriangle size={14} className="text-amber-400 shrink-0" />
                    <span>Thiếu dữ kiện thật để viết bài chính xác (chưa gọi Ollama)</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-300">
                    <span className="text-slate-400 asn-muted">Còn thiếu:</span>
                    {(needsInputState.missing_facts || []).map((mf) => (
                      <span
                        key={mf}
                        className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/35 text-amber-200 asn-amber font-semibold"
                      >
                        {describeMissingFact(mf)}
                      </span>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setNeedsInputState(null);
                    setQuickFactsOpen(false);
                  }}
                  aria-label="Đóng thẻ thiếu dữ kiện"
                  className="p-1 rounded hover:bg-white/10 text-slate-400 cursor-pointer bg-transparent border-0"
                >
                  <X size={13} />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAny}
                  onClick={() => void handleQuickSyncFixtures()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/50 text-sky-200 asn-sky text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                >
                  {syncingQuickFixtures && <Loader2 size={12} className="animate-spin shrink-0" />}
                  <span>{syncingQuickFixtures ? 'Đang đồng bộ…' : '🔄 Đồng bộ lịch đấu'}</span>
                </button>

                <button
                  type="button"
                  disabled={busyAny}
                  onClick={() => setQuickFactsOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-emerald-200 asn-emerald text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                >
                  <span>✍️ Nhập nhanh</span>
                </button>

                <button
                  type="button"
                  disabled={busyAny}
                  onClick={() => void handleGenerateFromPrompt({ forceFallbackTactical: true })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/50 text-indigo-200 asn-indigo text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                >
                  <span>📝 Viết bài chiến thuật thay thế</span>
                </button>
              </div>

              {quickFactsOpen && (
                <form
                  onSubmit={(e) => void handleSubmitQuickManualFacts(e)}
                  className="rounded-lg bg-[#090f1a] border border-slate-800 p-3 space-y-2.5"
                >
                  <datalist id="nr-quick-leagues">
                    {FIXTURE_LEAGUE_SUGGESTIONS.map((lg) => (
                      <option key={lg} value={lg} />
                    ))}
                  </datalist>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={manualFactsForm.opponent}
                      onChange={(e) =>
                        setManualFactsForm((p) => ({ ...p, opponent: e.target.value }))
                      }
                      placeholder="Đối thủ (VD: Chelsea)"
                      aria-label="Đối thủ"
                      className="rounded-lg bg-[#0f1726] border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/50"
                    />
                    <input
                      type="datetime-local"
                      value={manualFactsForm.kickoff_local}
                      onChange={(e) =>
                        setManualFactsForm((p) => ({ ...p, kickoff_local: e.target.value }))
                      }
                      aria-label="Ngày giờ thi đấu"
                      className="rounded-lg bg-[#0f1726] border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-emerald-500/50"
                    />
                    <input
                      type="text"
                      list="nr-quick-leagues"
                      value={manualFactsForm.competition}
                      onChange={(e) =>
                        setManualFactsForm((p) => ({ ...p, competition: e.target.value }))
                      }
                      placeholder="Giải đấu (VD: Premier League)"
                      aria-label="Giải đấu"
                      className="rounded-lg bg-[#0f1726] border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/50"
                    />
                  </div>
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <input
                      type="text"
                      value={manualFactsForm.notes}
                      onChange={(e) =>
                        setManualFactsForm((p) => ({ ...p, notes: e.target.value }))
                      }
                      placeholder="Ghi chú dữ kiện thật (VD: sân Anfield, tình trạng chấn thương, tin chuyển nhượng...)"
                      aria-label="Ghi chú dữ kiện"
                      className="flex-1 rounded-lg bg-[#0f1726] border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/50"
                    />
                    <button
                      type="submit"
                      disabled={busyAny}
                      className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 asn-dark-ink font-bold text-xs cursor-pointer border-0 disabled:opacity-50 shrink-0"
                    >
                      ⚡ Gửi dữ kiện &amp; Sinh bài
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* Compact Inline Target SEO Keyword Input */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[#090f1a]/85 border border-slate-800/90 px-3 py-1.5">
            <label
              htmlFor="nr-focus-keyword"
              className="text-[11px] font-semibold text-emerald-300 asn-emerald shrink-0"
            >
              🎯 Từ khóa SEO:
            </label>
            <input
              id="nr-focus-keyword"
              type="text"
              value={draft.focus_keyword}
              onChange={(e) => {
                const val = e.target.value;
                focusKeywordTouchedRef.current = Boolean(val.trim());
                setDraft((p) => ({ ...p, focus_keyword: val }));
              }}
              placeholder={
                measuredFocusKeyword ||
                'Tự động đồng bộ từ chủ đề (VD: Liverpool vs Chelsea, Dink Pickleball...)'
              }
              className="flex-1 min-w-[180px] bg-transparent border-0 focus:outline-none text-xs font-medium text-slate-100 placeholder:text-slate-500"
            />
            {draft.focus_keyword.trim() && (
              <button
                type="button"
                title="Xóa để tự động trích xuất từ chủ đề"
                onClick={() => {
                  focusKeywordTouchedRef.current = false;
                  setDraft((p) => ({ ...p, focus_keyword: '' }));
                }}
                className="p-0.5 rounded text-slate-500 hover:text-slate-200 cursor-pointer bg-transparent border-0"
              >
                <X size={12} />
              </button>
            )}
          </div>

          {/* Compact Inline Góc viết Selector + Toggleable Editorial Constraints */}
          <div className="rounded-lg bg-[#090f1a]/75 border border-slate-800/90 px-3 py-2 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <label
                  htmlFor="nr-editorial-angle"
                  className="text-[11px] font-semibold text-sky-300 asn-sky shrink-0"
                >
                  🧭 Góc viết:
                </label>
                <select
                  id="nr-editorial-angle"
                  aria-label="Góc viết bài báo"
                  value={draft.editorial_angle}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, editorial_angle: e.target.value }))
                  }
                  className="rounded-md bg-[#0f1726] border border-slate-700/90 focus:border-sky-500/50 focus:outline-none px-2 py-1 text-[11.5px] font-medium text-slate-100 max-w-[230px]"
                >
                  {editorialAngleOptions.map((opt) => (
                    <option key={opt.value || 'auto'} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="nr-freeform-toggle"
                  aria-pressed={Boolean(draft.freeform_mode)}
                  disabled={busyAny}
                  onClick={() =>
                    setDraft((p) => ({ ...p, freeform_mode: !p.freeform_mode }))
                  }
                  title="Bật để AI viết hoàn toàn theo chủ đề & góc viết bạn nhập, không chèn dữ liệu nền Local RAG"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium transition cursor-pointer disabled:opacity-50 ${
                    draft.freeform_mode
                      ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200 asn-indigo font-semibold'
                      : 'bg-[#0f1726] hover:bg-slate-800 border-slate-700/80 text-slate-400 asn-muted hover:text-slate-200'
                  }`}
                >
                  <span>✨ Viết tự do (Không nhồi RAG)</span>
                </button>
                <button
                  type="button"
                  data-testid="nr-deep-reasoning-toggle"
                  aria-pressed={Boolean(draft.deep_reasoning)}
                  disabled={busyAny}
                  onClick={() =>
                    setDraft((p) => ({ ...p, deep_reasoning: !p.deep_reasoning }))
                  }
                  title="Bật để AI suy nghĩ sâu bước hiểu ý định & lập dàn ý H2; tắt để sinh nhanh"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium transition cursor-pointer disabled:opacity-50 ${
                    draft.deep_reasoning
                      ? 'bg-sky-500/20 border-sky-400/50 text-sky-200 asn-sky font-semibold'
                      : 'bg-[#0f1726] hover:bg-slate-800 border-slate-700/80 text-slate-400 asn-muted hover:text-slate-200'
                  }`}
                >
                  <span>🧠 Suy luận sâu</span>
                </button>
                {draft.must_include.trim() && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-500/30 text-emerald-300 asn-emerald text-[10.5px] font-medium">
                    ✅ Có ý bắt buộc
                  </span>
                )}
                {draft.avoid_points.trim() && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/12 border border-amber-500/30 text-amber-300 asn-amber text-[10.5px] font-medium">
                    🚫 Có mục tránh
                  </span>
                )}
                <button
                  type="button"
                  data-testid="nr-constraints-toggle"
                  onClick={() => setConstraintsOpen((v) => !v)}
                  aria-expanded={constraintsOpen}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-emerald-300 transition cursor-pointer bg-transparent border-0 p-0"
                >
                  {constraintsOpen ? (
                    <ChevronUp size={13} className="text-slate-400 shrink-0" />
                  ) : (
                    <ChevronDown size={13} className="text-slate-400 shrink-0" />
                  )}
                  <span>
                    🎛️ Ràng buộc ({draft.must_include.trim() || draft.avoid_points.trim() ? 'đã nhập' : 'tùy chọn'})
                  </span>
                </button>
              </div>
            </div>

            {constraintsOpen && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 border-t border-slate-800/80">
                <label htmlFor="nr-must-include" className="flex flex-col gap-1 min-w-0">
                  <span className="text-[11px] font-semibold text-emerald-300 asn-emerald">
                    ✅ Ý bắt buộc có
                  </span>
                  <textarea
                    id="nr-must-include"
                    rows={2}
                    value={draft.must_include}
                    onCompositionStart={() => {
                      isPromptComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      isPromptComposingRef.current = false;
                    }}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, must_include: e.target.value }))
                    }
                    placeholder="VD: Sân Old Trafford; Bản sắc Quỷ Đỏ (cách nhau bằng xuống dòng hoặc ;)"
                    className="w-full rounded-lg bg-[#0f1726] border border-slate-800 focus:border-emerald-500/45 focus:outline-none p-2 text-xs text-slate-200 leading-relaxed resize-none placeholder:text-slate-500"
                  />
                </label>

                <label htmlFor="nr-avoid-points" className="flex flex-col gap-1 min-w-0">
                  <span className="text-[11px] font-semibold text-amber-300 asn-amber">
                    🚫 Tránh nhắc tới
                  </span>
                  <textarea
                    id="nr-avoid-points"
                    rows={2}
                    value={draft.avoid_points}
                    onCompositionStart={() => {
                      isPromptComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      isPromptComposingRef.current = false;
                    }}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, avoid_points: e.target.value }))
                    }
                    placeholder="VD: Tỉ số giả định; Tin đồn chuyển nhượng (cách nhau bằng xuống dòng hoặc ;)"
                    className="w-full rounded-lg bg-[#0f1726] border border-slate-800 focus:border-amber-500/45 focus:outline-none p-2 text-xs text-slate-200 leading-relaxed resize-none placeholder:text-slate-500"
                  />
                </label>
              </div>
            )}
          </div>

          {/* Prompt Auto-Normalization Emerald Pill */}
          {activeTypoCorrections.length > 0 && (
            <div className="inline-flex flex-wrap items-center gap-1.5 rounded-full bg-emerald-500/12 border border-emerald-400/35 px-3 py-1 text-[11px] text-emerald-200 asn-emerald">
              <span className="font-semibold">✨ Đã tự chuẩn hóa:</span>
              {activeTypoCorrections.map((pair, idx) => (
                <span
                  key={`${pair.original || pair.from}-${pair.corrected || pair.to}-${idx}`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-950/70 border border-emerald-400/30 font-mono text-[10.5px]"
                >
                  <span className="line-through opacity-75">{pair.original || pair.from}</span>
                  <span>→</span>
                  <span className="font-bold text-emerald-300 asn-emerald">
                    {pair.corrected || pair.to}
                  </span>
                </span>
              ))}
            </div>
          )}

          <div className="space-y-1.5 text-xs text-slate-400 asn-muted">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span>💡 Gợi ý nhanh:</span>
              {visibleHighlightSuggestions.map((item) => {
                const isActive = draft.prompt.trim() === item.prompt.trim();
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={`${item.sport_type} • ${item.category}`}
                    onClick={() => handleApplyQuickSuggestion(item)}
                    className={`px-2.5 py-0.5 rounded-full border transition cursor-pointer text-[11px] font-medium ${
                      isActive
                        ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-300 asn-emerald'
                        : 'bg-[#131d2e] hover:bg-slate-800 border-slate-700/80 text-slate-200 hover:text-emerald-300'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
              {HIGHLIGHT_QUICK_SUGGESTIONS.length > INITIAL_VISIBLE_HIGHLIGHT_CHIPS && (
                <button
                  type="button"
                  data-testid="nr-toggle-more-suggestions"
                  onClick={() => setShowAllSuggestions((v) => !v)}
                  className="px-2.5 py-0.5 rounded-full border border-indigo-400/35 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 asn-indigo transition cursor-pointer text-[11px] font-medium"
                >
                  {showAllSuggestions
                    ? 'Thu gọn'
                    : `+ Xem thêm (${HIGHLIGHT_QUICK_SUGGESTIONS.length - INITIAL_VISIBLE_HIGHLIGHT_CHIPS})`}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-slate-500 asn-muted">Chuyên mục:</span>
              {CATEGORY_QUICK_SUGGESTIONS.map((item, idx) => {
                const isActive = draft.prompt.trim() === item.prompt.trim();
                return (
                  <React.Fragment key={item.id}>
                    {idx > 0 && <span className="text-slate-600">•</span>}
                    <button
                      type="button"
                      title={`Chuyên mục: ${item.category}`}
                      onClick={() => handleApplyQuickSuggestion(item)}
                      className={`transition cursor-pointer bg-transparent border-0 p-0 text-xs ${
                        isActive
                          ? 'text-emerald-300 asn-emerald font-semibold'
                          : 'text-slate-400 asn-muted hover:text-slate-100'
                      }`}
                    >
                      {item.label}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
            <button
              type="button"
              disabled={busyAny}
              onClick={() => void handleGenerateFromPrompt()}
              className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 asn-dark-ink font-bold text-xs sm:text-sm px-4 py-2 rounded-lg shadow-md shadow-emerald-500/20 transition inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 border-0"
            >
              {generatingAi && <Loader2 size={14} className="animate-spin text-slate-950 asn-dark-ink" />}
              <span className="text-slate-950 asn-dark-ink">
                {generatingAi ? generateProgressLabel : '⚡ AI sinh bản thảo (Ollama)'}
              </span>
            </button>

            <button
              type="button"
              data-testid="nr-generate-outline-btn"
              disabled={busyAny}
              onClick={() => void handleGenerateOutline()}
              className="bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 asn-indigo border border-indigo-400/40 font-semibold text-xs sm:text-sm px-3.5 py-2 rounded-lg transition inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {generatingOutline && <Loader2 size={14} className="animate-spin text-indigo-300 shrink-0" />}
              <span>{generatingOutline ? 'Đang lập dàn ý…' : '📋 Lập dàn ý trước'}</span>
            </button>

            {undoStack.length > 0 && (
              <button
                type="button"
                disabled={busyAny}
                onClick={handleUndo}
                className="text-xs font-medium text-slate-400 asn-muted hover:text-slate-100 px-2.5 py-2 rounded-lg hover:bg-slate-800/70 transition inline-flex items-center gap-1 cursor-pointer bg-transparent border-0 disabled:opacity-50"
              >
                <span>↩️ Hoàn tác</span>
              </button>
            )}

            {/* Soft Amber DB Fact-Lock Pill + Compact Popover */}
            <div ref={factsPopoverRef} className="relative">
              <button
                type="button"
                onClick={() => setFactsPopoverOpen((v) => !v)}
                className="bg-amber-500/10 hover:bg-amber-500/15 text-amber-300 asn-amber border border-amber-500/25 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer transition inline-flex items-center gap-1.5"
              >
                <span>🔒 Dữ liệu DB: {summarizeLockedFactsPill(draft.locked_facts_text)}</span>
              </button>

              {factsPopoverOpen && (
                <div className="absolute left-0 top-full mt-2 z-30 w-[320px] sm:w-[400px] rounded-xl bg-[#0c1320] border border-slate-700/90 shadow-2xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-300 asn-amber">
                      🔒 Dữ kiện khóa từ DB (chống bịa số liệu)
                    </span>
                    <button
                      type="button"
                      onClick={() => setFactsPopoverOpen(false)}
                      aria-label="Đóng"
                      className="p-1 rounded text-slate-400 hover:text-slate-100 cursor-pointer bg-transparent border-0"
                    >
                      <X size={13} />
                    </button>
                  </div>

                  <textarea
                    rows={3}
                    aria-label="Dữ liệu khóa từ DB"
                    value={draft.locked_facts_text}
                    onChange={(e) => setDraft((p) => ({ ...p, locked_facts_text: e.target.value }))}
                    placeholder="VD: Giải thưởng 15.000.000đ • Khởi tranh 20/12/2026 • Ưu đãi 20% giờ vàng"
                    className="w-full rounded-lg bg-[#090f1a] border border-slate-800 focus:border-amber-500/40 focus:outline-none p-2.5 text-xs text-slate-200 leading-relaxed resize-none placeholder:text-slate-500"
                  />

                  {internalEvents.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] text-slate-400 asn-muted">Nạp nhanh từ sự kiện SPORTY:</div>
                      <div className="max-h-32 overflow-y-auto space-y-1 [scrollbar-width:thin]">
                        {internalEvents.slice(0, 4).map((ev) => (
                          <button
                            key={ev.event_key}
                            type="button"
                            onClick={() => {
                              applyEventContext(ev);
                              setFactsPopoverOpen(false);
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg bg-[#090f1a] hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 truncate py-1 transition cursor-pointer"
                          >
                            {ev.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setFactsPopoverOpen(false);
                        setContextModalOpen(true);
                      }}
                      className="text-xs font-medium text-emerald-400 asn-emerald hover:text-emerald-300 cursor-pointer bg-transparent border-0 p-0"
                    >
                      Chọn từ kho DB ({internalEvents.length + topics.length})
                    </button>
                    <div className="flex items-center gap-2">
                      {draft.locked_facts_text.trim() && (
                        <button
                          type="button"
                          onClick={() => setDraft((p) => ({ ...p, locked_facts_text: '' }))}
                          className="text-xs text-slate-400 asn-muted hover:text-red-300 cursor-pointer bg-transparent border-0 p-0"
                        >
                          Xóa
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setFactsPopoverOpen(false)}
                        className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer border-0"
                      >
                        Xong
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Optional On-Demand Local RAG / Match Context Preview Button */}
            <button
              type="button"
              disabled={
                busyAny ||
                resolvingContext ||
                (draft.prompt.trim().length < 3 && draft.title.trim().length < 3)
              }
              onClick={() => void handleResolveContext({ openDrawer: true })}
              className="bg-sky-500/10 hover:bg-sky-500/15 text-sky-300 asn-sky border border-sky-500/25 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer transition inline-flex items-center gap-1.5 disabled:opacity-45"
            >
              {resolvingContext ? (
                <Loader2 size={13} className="animate-spin text-sky-300" />
              ) : (
                <BookOpen size={13} className="text-sky-300" />
              )}
              <span>{resolvingContext ? 'Đang nạp dữ kiện...' : '📚 Nạp dữ kiện RAG'}</span>
            </button>
          </div>

          {/* Fallback Warning Banner when Ollama did not respond */}
          {!generatingAi &&
            draft.ai_model_used === 'deterministic-editorial-fallback' &&
            !fallbackNoticeDismissed && (
              <div
                role="status"
                data-testid="nr-fallback-warning-banner"
                className="rounded-lg bg-amber-500/12 border border-amber-500/35 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-200 asn-amber"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle size={14} className="text-amber-400 shrink-0" />
                  <span className="leading-snug">
                    <strong className="font-semibold">Mẫu dự phòng (chưa do AI viết):</strong>{' '}
                    Ollama chưa phản hồi nên bản thảo đang dùng khung mẫu nội bộ. Hãy kiểm tra Ollama rồi bấm{' '}
                    <span className="font-semibold">⚡ AI sinh bản thảo</span> lại hoặc chỉnh sửa trực tiếp bên dưới.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setFallbackNoticeDismissed(true)}
                  aria-label="Đóng cảnh báo mẫu dự phòng"
                  className="p-1 rounded hover:bg-white/10 text-amber-300 asn-amber cursor-pointer bg-transparent border-0 shrink-0"
                >
                  <X size={13} />
                </button>
              </div>
            )}

          {/* Stage 4: Live Section-by-Section Generation Progress Strip */}
          {generatingAi && (
            <div className="rounded-lg bg-emerald-950/30 border border-emerald-500/30 px-3 py-2 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2 text-emerald-200 asn-emerald font-medium">
                <span className="inline-flex items-center gap-2">
                  <Loader2 size={13} className="animate-spin text-emerald-400 shrink-0" />
                  <span>{generateProgressLabel}</span>
                </span>
                <span className="font-mono text-[11px] text-emerald-300/80 asn-emerald">
                  {generateElapsedSec}s
                </span>
              </div>
              {Number(generateProgress?.total_sections) > 0 && (
                <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(
                          12,
                          Math.round(
                            ((Number(generateProgress?.section_index) || 0) /
                              Number(generateProgress.total_sections)) *
                              100
                          )
                        )
                      )}%`,
                    }}
                  />
                </div>
              )}

              {(generateProgress?.partial_title ||
                (generateProgress?.partial_summary_bullets || []).length > 0 ||
                (generateProgress?.partial_sections || []).length > 0) && (
                <div
                  data-testid="nr-live-progress-preview"
                  className="mt-2 rounded-lg bg-[#090f1a]/95 border border-sky-500/25 p-3 space-y-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-800/80">
                    <span className="font-semibold text-sky-300 asn-sky inline-flex items-center gap-1.5">
                      <span>✍️ Bản nháp AI đang hình thành trực tiếp</span>
                    </span>
                    <span className="font-mono text-[10.5px] text-emerald-300 asn-emerald">
                      {(generateProgress?.partial_sections || []).length}
                      {Number(generateProgress?.total_sections) > 0
                        ? `/${Number(generateProgress.total_sections)} mục H2`
                        : ' mục H2'}
                    </span>
                  </div>

                  {generateProgress?.partial_title && (
                    <div className="text-sm font-bold text-slate-100 sporty-vi-heading leading-snug">
                      {generateProgress.partial_title}
                    </div>
                  )}

                  {(generateProgress?.partial_summary_bullets || []).length > 0 && (
                    <ul className="m-0 pl-4 space-y-1 text-[11.5px] text-slate-300 leading-relaxed list-disc">
                      {generateProgress.partial_summary_bullets.map((b, bIdx) => (
                        <li key={bIdx}>{b}</li>
                      ))}
                    </ul>
                  )}

                  {(generateProgress?.partial_sections || []).length > 0 && (
                    <div className="space-y-2 pt-1 max-h-64 overflow-y-auto pr-1 [scrollbar-width:thin]">
                      {generateProgress.partial_sections.map((sec, sIdx) => (
                        <div
                          key={sIdx}
                          className="rounded-md bg-[#0f1726] border border-slate-800/90 px-2.5 py-2 space-y-1"
                        >
                          <div className="text-[11.5px] font-bold text-emerald-300 asn-emerald">
                            {sIdx + 1}. {sec.heading || `Mục ${sIdx + 1}`}
                          </div>
                          {sec.body && (
                            <p className="m-0 text-[11.5px] text-slate-300 leading-relaxed whitespace-pre-line line-clamp-4">
                              {sec.body}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Inline Outline Editor Card (after 📋 Lập dàn ý trước) */}
          {outlineDraft && (
            <div
              data-testid="nr-outline-editor-card"
              className="rounded-xl bg-[#090f1a]/95 border border-indigo-500/35 p-3.5 space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="font-bold text-indigo-200 asn-indigo">
                    📋 Dàn ý bài viết ({outlineDraft.outline.length}/6 mục H2)
                  </span>
                  {outlineDraft.used_fallback ? (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[10.5px] font-semibold text-amber-200 asn-amber">
                      ⚠️ Mẫu dự phòng
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-500/30 text-[10.5px] font-semibold text-emerald-300 asn-emerald">
                      ⚡ {outlineDraft.ai_model_used || 'AI Local'}
                    </span>
                  )}
                  {outlineDraft.elapsed_ms > 0 && (
                    <span className="font-mono text-[10.5px] text-slate-400 asn-muted">
                      {(outlineDraft.elapsed_ms / 1000).toFixed(1)}s
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="nr-cancel-outline-btn"
                  disabled={busyAny}
                  onClick={() => setOutlineDraft(null)}
                  aria-label="Đóng dàn ý"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-white/10 text-slate-400 asn-muted hover:text-slate-200 cursor-pointer bg-transparent border-0 disabled:opacity-50"
                >
                  <X size={13} />
                  <span>Hủy</span>
                </button>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="nr-outline-title" className="text-[11px] font-semibold text-slate-300">
                    Tiêu đề dự kiến
                  </label>
                  <span className="text-[10.5px] font-mono text-slate-400 asn-muted">
                    {outlineDraft.title.trim().length}/68 ký tự
                  </span>
                </div>
                <input
                  id="nr-outline-title"
                  type="text"
                  aria-label="Tiêu đề dàn ý"
                  value={outlineDraft.title}
                  onChange={(e) =>
                    setOutlineDraft((prev) => (prev ? { ...prev, title: e.target.value } : prev))
                  }
                  placeholder="Nhập tiêu đề bài báo..."
                  className="w-full rounded-lg bg-[#0f1726] border border-slate-700/90 focus:border-emerald-500/50 focus:outline-none px-2.5 py-1.5 text-xs font-semibold text-slate-100 placeholder:text-slate-500"
                />
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-300">
                  3 ý tóm tắt Sapo dự kiến
                </div>
                <div className="space-y-1.5">
                  {outlineDraft.summary_bullets.map((bullet, bIdx) => (
                    <input
                      key={bIdx}
                      type="text"
                      aria-label={`Ý tóm tắt Sapo ${bIdx + 1}`}
                      value={bullet}
                      onChange={(e) => {
                        const val = e.target.value;
                        setOutlineDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                summary_bullets: prev.summary_bullets.map((it, i) =>
                                  i === bIdx ? val : it
                                ),
                              }
                            : prev
                        );
                      }}
                      placeholder={`Ý tóm tắt Sapo ${bIdx + 1}...`}
                      className="w-full rounded-lg bg-[#0f1726] border border-slate-800 focus:border-sky-500/45 focus:outline-none px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500"
                    />
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-300">
                    Các mục H2 ({outlineDraft.outline.length}/6 • tối thiểu 2)
                  </span>
                  {outlineDraft.outline.length < 6 && (
                    <button
                      type="button"
                      disabled={busyAny}
                      onClick={() =>
                        setOutlineDraft((prev) =>
                          prev && prev.outline.length < 6
                            ? {
                                ...prev,
                                outline: [...prev.outline, { heading: '', key_points: [] }],
                              }
                            : prev
                        )
                      }
                      className="px-2.5 py-1 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 asn-sky text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      + Thêm mục H2
                    </button>
                  )}
                </div>

                <div className="space-y-2">
                  {outlineDraft.outline.map((sec, sIdx) => (
                    <div
                      key={sIdx}
                      className="rounded-lg bg-[#0f1726] border border-slate-800 p-2.5 space-y-1.5"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[10.5px] font-mono font-semibold text-sky-300 asn-sky shrink-0">
                          H2 #{sIdx + 1}
                        </span>
                        <input
                          type="text"
                          aria-label={`Tiêu đề mục H2 ${sIdx + 1}`}
                          value={sec.heading}
                          onChange={(e) => {
                            const val = e.target.value;
                            setOutlineDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    outline: prev.outline.map((it, i) =>
                                      i === sIdx ? { ...it, heading: val } : it
                                    ),
                                  }
                                : prev
                            );
                          }}
                          placeholder={`Tiêu đề mục H2 #${sIdx + 1}...`}
                          className="flex-1 min-w-0 rounded-md bg-[#090f1a] border border-slate-700/80 focus:border-emerald-500/50 focus:outline-none px-2 py-1 text-xs font-semibold text-slate-100 placeholder:text-slate-500"
                        />
                        <button
                          type="button"
                          disabled={busyAny || outlineDraft.outline.length <= 2}
                          title={
                            outlineDraft.outline.length <= 2
                              ? 'Cần tối thiểu 2 mục H2'
                              : `Xóa mục H2 #${sIdx + 1}`
                          }
                          aria-label={`Xóa mục H2 ${sIdx + 1}`}
                          onClick={() =>
                            setOutlineDraft((prev) =>
                              prev && prev.outline.length > 2
                                ? {
                                    ...prev,
                                    outline: prev.outline.filter((_, i) => i !== sIdx),
                                  }
                                : prev
                            )
                          }
                          className="px-2 py-1 rounded-md bg-slate-800/80 hover:bg-red-500/20 border border-slate-700 text-[11px] text-slate-300 hover:text-red-200 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                        >
                          Xóa
                        </button>
                      </div>

                      <textarea
                        rows={2}
                        aria-label={`Ý chính mục H2 ${sIdx + 1}`}
                        value={sec.key_points.join('\n')}
                        onChange={(e) => {
                          const lines = e.target.value.split(/\r?\n/);
                          setOutlineDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  outline: prev.outline.map((it, i) =>
                                    i === sIdx ? { ...it, key_points: lines } : it
                                  ),
                                }
                              : prev
                          );
                        }}
                        placeholder="Mỗi dòng một ý chính cần triển khai trong mục này..."
                        className="w-full rounded-md bg-[#090f1a] border border-slate-800 focus:border-sky-500/45 focus:outline-none p-2 text-[11.5px] text-slate-200 leading-relaxed resize-y placeholder:text-slate-500"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                <span className="text-[11px] text-slate-400 asn-muted">
                  AI sẽ viết chi tiết từng mục theo đúng dàn ý và ràng buộc bạn đã chọn.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAny}
                    onClick={() => setOutlineDraft(null)}
                    className="px-3 py-1.5 rounded-lg bg-[#131d2e] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-300 cursor-pointer disabled:opacity-50"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    data-testid="nr-write-from-outline-btn"
                    disabled={busyAny}
                    onClick={() => {
                      const validHeadings = outlineDraft.outline.filter((s) =>
                        String(s?.heading || '').trim()
                      );
                      if (validHeadings.length < 2) {
                        notify?.('error', 'Vui lòng giữ ít nhất 2 tiêu đề mục H2 trước khi viết bài.');
                        return;
                      }
                      void handleGenerateFromPrompt({ customOutlineDraft: outlineDraft });
                    }}
                    className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 asn-dark-ink font-bold text-xs shadow-md shadow-emerald-500/20 transition inline-flex items-center gap-1.5 cursor-pointer border-0 disabled:opacity-50"
                  >
                    {generatingAi && (
                      <Loader2 size={13} className="animate-spin text-slate-950 asn-dark-ink shrink-0" />
                    )}
                    <span className="text-slate-950 asn-dark-ink">
                      ✍️ Viết bài theo dàn ý này
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Transparent Context & Local RAG Grounding Badge + Collapsible Drawer */}
          {contextBadgeInfo && contextSummary && (
            <div className="space-y-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setContextDrawerOpen((v) => !v)}
                  aria-expanded={contextDrawerOpen}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition cursor-pointer max-w-full text-left ${contextBadgeInfo.buttonClass}`}
                >
                  <span className="truncate">{contextBadgeInfo.label}</span>
                  {contextDrawerOpen ? (
                    <ChevronUp size={13} className="shrink-0 opacity-80" />
                  ) : (
                    <ChevronDown size={13} className="shrink-0 opacity-80" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={busyAny || resolvingContext}
                  onClick={() => void handleResolveContext({ openDrawer: true })}
                  title="Làm mới nguồn dữ kiện từ bộ phân giải ngữ cảnh"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-[11px] font-medium text-slate-300 transition cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    size={11}
                    className={resolvingContext ? 'animate-spin text-sky-400' : 'text-slate-400'}
                  />
                  <span>Làm mới</span>
                </button>
              </div>

              {contextDrawerOpen && (
                <div className="rounded-xl bg-[#090f1a] border border-slate-800 p-3.5 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-md bg-slate-800/90 border border-slate-700/80 text-[11px] font-semibold text-slate-200">
                        {TOPIC_INTENT_LABELS[contextSummary.topic_intent] ||
                          contextSummary.topic_intent}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono text-[10px] text-slate-400 asn-muted">
                        {contextSummary.topic_intent}
                      </span>
                      <span
                        title={
                          RESOLUTION_SOURCE_META[contextSummary.resolution_source]?.label ||
                          contextSummary.resolution_source
                        }
                        className={`px-2 py-0.5 rounded-md border font-mono text-[10.5px] font-semibold ${
                          contextBadgeInfo.isMatchTelemetry
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 asn-emerald'
                            : contextSummary.freeform_mode ||
                                contextSummary.resolution_source === 'FREEFORM_PROMPT'
                              ? 'bg-indigo-500/15 border-indigo-400/35 text-indigo-200 asn-indigo'
                              : 'bg-sky-500/10 border-sky-500/30 text-sky-300 asn-sky'
                        }`}
                      >
                        {contextSummary.resolution_source}
                      </span>
                      {contextSummary.elapsed_ms > 0 && (
                        <span className="font-mono text-[10.5px] text-slate-500 asn-muted">
                          {Math.round(contextSummary.elapsed_ms)} ms
                        </span>
                      )}
                    </div>

                    {contextSummary.allow_score_claims ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-medium text-emerald-300 asn-emerald">
                        <ShieldCheck size={12} className="shrink-0" />
                        <span>Cho phép nêu tỉ số đã xác thực</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/12 border border-amber-500/30 text-[11px] font-medium text-amber-300 asn-amber">
                        <ShieldCheck size={12} className="shrink-0" />
                        <span>Chế độ phân tích chiến thuật — không bịa tỉ số</span>
                      </span>
                    )}
                  </div>

                  {contextSummary.temporal_focus && (
                    <div
                      data-testid="nr-temporal-focus-pill"
                      className="rounded-lg bg-[#0f1726] border border-sky-500/25 px-2.5 py-1.5 flex items-center gap-2 text-xs"
                    >
                      <Calendar size={12} className="text-sky-300 shrink-0" />
                      <span className="text-[11px] font-semibold text-sky-300 asn-sky shrink-0">
                        Bối cảnh thời gian:
                      </span>
                      <span className="text-[11.5px] text-slate-300 asn-muted leading-snug">
                        {contextSummary.temporal_focus}
                      </span>
                    </div>
                  )}

                  {(contextSummary.tactical_archetype || contextSummary.turning_point) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {contextSummary.tactical_archetype && (
                        <div className="rounded-lg bg-[#0f1726] border border-emerald-500/20 px-2.5 py-2 space-y-0.5">
                          <div className="text-[10.5px] font-semibold uppercase tracking-wide text-emerald-400 asn-emerald">
                            Kịch bản chiến thuật
                          </div>
                          <div className="text-xs font-semibold text-slate-100 leading-snug">
                            {contextSummary.tactical_archetype}
                          </div>
                        </div>
                      )}
                      {contextSummary.turning_point && (
                        <div className="rounded-lg bg-[#0f1726] border border-amber-500/20 px-2.5 py-2 space-y-0.5">
                          <div className="text-[10.5px] font-semibold uppercase tracking-wide text-amber-300 asn-amber">
                            Bước ngoặt trận đấu
                          </div>
                          <div className="text-xs text-slate-200 leading-snug">
                            {contextSummary.turning_point}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {contextSummary.mandatory_points?.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-slate-400 asn-muted">
                        Trọng tâm bắt buộc:
                      </span>
                      {contextSummary.mandatory_points.map((pt, idx) => (
                        <span
                          key={`${pt}-${idx}`}
                          className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-[11px] text-indigo-200 asn-indigo"
                        >
                          {pt}
                        </span>
                      ))}
                    </div>
                  )}

                  {contextSummary.avoid_points?.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-slate-400 asn-muted">
                        Tránh nhắc tới:
                      </span>
                      {contextSummary.avoid_points.map((pt, idx) => (
                        <span
                          key={`${pt}-${idx}`}
                          className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/30 text-[11px] text-amber-200 asn-amber"
                        >
                          {pt}
                        </span>
                      ))}
                    </div>
                  )}

                  {contextSummary.resolved_facts_preview?.length > 0 ? (
                    <div className="space-y-1">
                      <div className="text-[11px] font-semibold text-slate-300">
                        Dữ kiện AI đã căn cứ ({contextSummary.resolved_facts_preview.length}):
                      </div>
                      <ul className="m-0 pl-4 space-y-1 text-[11.5px] text-slate-300 leading-relaxed list-disc">
                        {contextSummary.resolved_facts_preview.map((fact, idx) => (
                          <li key={idx}>{fact}</li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-400 asn-muted">
                      {contextSummary.freeform_mode ||
                      contextSummary.resolution_source === 'FREEFORM_PROMPT'
                        ? 'Đang bật chế độ Tự do — AI viết trực tiếp theo Prompt & ràng buộc của bạn (không chèn dữ liệu RAG nền).'
                        : 'Đã kích hoạt bộ khung tri thức nội bộ SPORTY (100% Offline Ready).'}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Internal Matchday Today Offline DB Strip */}
          {activeEditorialMode === 'INTERNAL_MATCHDAY_TODAY' && (
            <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 text-xs text-emerald-300 asn-emerald flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                🔒 Dữ liệu nội bộ hôm nay (100% Local): Đã kết nối dữ liệu sân &amp; giải đấu SPORTY
              </span>
              {internalTodayContext?.date_vn && (
                <span className="font-mono text-[10.5px] text-emerald-200/90 asn-emerald">
                  {internalTodayContext.date_vn}
                </span>
              )}
            </div>
          )}
        </section>

        {/* ================================================================= */}
        {/* 2. 4-COLUMN METADATA ROW                                          */}
        {/* ================================================================= */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label htmlFor="nr-sport" className="block text-[11px] text-slate-400 asn-muted mb-1">
              Bộ môn:
            </label>
            <select
              id="nr-sport"
              value={draft.sport_type}
              onChange={(e) => {
                const nextSport = e.target.value;
                setDraft((p) => {
                  const hasLinked = Boolean(String(p.linked_entity_ref || '').trim());
                  if (hasLinked) return { ...p, sport_type: nextSport };
                  const syncedCta = getDefaultCtaForSport(nextSport);
                  return {
                    ...p,
                    sport_type: nextSport,
                    cta_label: syncedCta.cta_label,
                    cta_url: syncedCta.cta_url,
                  };
                });
              }}
              className="w-full bg-[#0f1726] border border-slate-800 focus:border-slate-600 focus:outline-none rounded-lg px-3 py-2 text-xs sm:text-sm text-slate-200"
            >
              {sportSelectOptions.map((sp) => (
                <option key={sp} value={sp}>
                  {SPORT_META[sp]?.icon || '🏅'} {sp}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="nr-category" className="block text-[11px] text-slate-400 asn-muted mb-1">
              Chuyên mục:
            </label>
            <select
              id="nr-category"
              value={draft.category}
              onChange={(e) => {
                categoryTouchedRef.current = true;
                setDraft((p) => ({ ...p, category: e.target.value }));
              }}
              className="w-full bg-[#0f1726] border border-slate-800 focus:border-slate-600 focus:outline-none rounded-lg px-3 py-2 text-xs sm:text-sm text-slate-200"
            >
              {EDITORIAL_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="nr-author" className="block text-[11px] text-slate-400 asn-muted mb-1">
              Tác giả:
            </label>
            <input
              id="nr-author"
              type="text"
              value={draft.author_label}
              onChange={(e) => setDraft((p) => ({ ...p, author_label: e.target.value }))}
              placeholder={DEFAULT_AUTHOR_LABEL}
              className="w-full bg-[#0f1726] border border-slate-800 focus:border-slate-600 focus:outline-none rounded-lg px-3 py-2 text-xs sm:text-sm text-slate-200 placeholder:text-slate-500"
            />
          </div>

          <div>
            <label htmlFor="nr-linked-event" className="block text-[11px] text-slate-400 asn-muted mb-1">
              Liên kết:
            </label>
            <select
              id="nr-linked-event"
              value={draft.linked_entity_ref}
              onChange={(e) => {
                const val = e.target.value;
                if (!val) {
                  setDraft((p) => {
                    const syncedCta = getDefaultCtaForSport(p.sport_type);
                    return {
                      ...p,
                      linked_entity_ref: '',
                      cta_label: syncedCta.cta_label,
                      cta_url: syncedCta.cta_url,
                    };
                  });
                  return;
                }
                const allEvs = [...internalEvents, ...(weeklyDigest ? [weeklyDigest] : [])];
                const found = allEvs.find(
                  (ev) => ev.linked_entity_ref === val || ev.event_key === val
                );
                if (found) applyEventContext(found);
                else setDraft((p) => ({ ...p, linked_entity_ref: val }));
              }}
              className="w-full bg-[#0f1726] border border-slate-800 focus:border-slate-600 focus:outline-none rounded-lg px-3 py-2 text-xs sm:text-sm text-slate-200"
            >
              <option value="">Không liên kết</option>
              {internalEvents.map((ev) => {
                const refVal = ev.linked_entity_ref || ev.event_key;
                return (
                  <option key={ev.event_key} value={refVal}>
                    {ev.title}
                  </option>
                );
              })}
              {weeklyDigest && (
                <option value={weeklyDigest.linked_entity_ref || weeklyDigest.event_key}>
                  {weeklyDigest.title}
                </option>
              )}
            </select>
          </div>
        </div>

        {/* ================================================================= */}
        {/* 3. THIN 1-LINE EDITOR TOOLBAR (7 ACTIONS + AUTOSAVE WORD COUNT)   */}
        {/* ================================================================= */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-slate-800/80 py-2 text-xs text-slate-400 asn-muted">
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                title="In đậm (**văn bản**)"
                onClick={() => applyMarkdownToActiveSection((sel) => `**${sel || 'chữ đậm'}**`)}
                className="font-bold text-slate-300 hover:text-white transition cursor-pointer bg-transparent border-0 p-0"
              >
                B
              </button>
              <button
                type="button"
                title="In nghiêng (*văn bản*)"
                onClick={() => applyMarkdownToActiveSection((sel) => `*${sel || 'chữ nghiêng'}*`)}
                className="italic font-serif text-slate-300 hover:text-white transition cursor-pointer bg-transparent border-0 p-0"
              >
                I
              </button>
              <button
                type="button"
                title="Gạch chân (__văn bản__)"
                onClick={() => applyMarkdownToActiveSection((sel) => `__${sel || 'gạch chân'}__`)}
                className="underline underline-offset-2 text-slate-300 hover:text-white transition cursor-pointer bg-transparent border-0 p-0"
              >
                U
              </button>

              <span className="h-3.5 w-px bg-slate-800" />

              <button
                type="button"
                title="Thêm mục H2 mới"
                onClick={() => {
                  setDraft((p) => ({ ...p, sections: [...p.sections, { heading: '', body: '' }] }));
                  setActiveSectionIdx(draft.sections.length);
                }}
                className="font-semibold text-slate-300 hover:text-white transition cursor-pointer bg-transparent border-0 p-0"
              >
                H2
              </button>
              <button
                type="button"
                title="Chèn tiểu mục H3"
                onClick={() => applyMarkdownToActiveSection((sel) => `### ${sel || 'Tiêu đề phụ H3'}`)}
                className="font-semibold text-slate-300 hover:text-white transition cursor-pointer bg-transparent border-0 p-0"
              >
                H3
              </button>

              <span className="h-3.5 w-px bg-slate-800" />

              <button
                type="button"
                title="Chèn liên kết nội bộ SPORTY (/...)"
                onClick={() => {
                  setLinkPopoverOpen((v) => !v);
                  setMediaPopoverOpen(false);
                  setLinkError('');
                }}
                className={`inline-flex items-center gap-1 transition cursor-pointer bg-transparent border-0 p-0 ${
                  linkPopoverOpen ? 'text-emerald-300 asn-emerald' : 'text-slate-300 hover:text-white'
                }`}
              >
                <Link2 size={13} />
                <span>Link</span>
              </button>

              <input
                ref={inlineImgInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadInlineImage(f);
                }}
              />
              <button
                type="button"
                disabled={uploadingInlineImage}
                title="Chèn ảnh nội bộ vào bài viết"
                onClick={() => {
                  setMediaPopoverOpen((v) => !v);
                  setLinkPopoverOpen(false);
                }}
                className={`inline-flex items-center gap-1 transition cursor-pointer bg-transparent border-0 p-0 disabled:opacity-50 ${
                  mediaPopoverOpen ? 'text-emerald-300 asn-emerald' : 'text-slate-300 hover:text-white'
                }`}
              >
                {uploadingInlineImage ? (
                  <Loader2 size={13} className="animate-spin text-emerald-400" />
                ) : (
                  <ImageIcon size={13} />
                )}
                <span>Ảnh</span>
              </button>
            </div>

            <div className="text-xs text-slate-400 asn-muted">
              {wordCount} từ • {draftSavedLabel}
            </div>
          </div>

          {/* Inline Internal Link Inserter */}
          {linkPopoverOpen && (
            <div className="rounded-xl bg-[#0f1726] border border-slate-800 p-3 flex flex-wrap items-end gap-2">
              <div className="flex-1 min-w-[150px]">
                <label className="block text-[11px] text-slate-400 asn-muted mb-1">Chữ hiển thị</label>
                <input
                  type="text"
                  value={linkTextInput}
                  onChange={(e) => setLinkTextInput(e.target.value)}
                  placeholder="VD: Đặt sân Pickleball Thủ Đức"
                  className="w-full rounded-lg bg-[#090f1a] border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-slate-600"
                />
              </div>
              <div className="flex-1 min-w-[170px]">
                <label className="block text-[11px] text-slate-400 asn-muted mb-1">Đường dẫn nội bộ (/...)</label>
                <input
                  type="text"
                  value={linkUrlInput}
                  onChange={(e) => {
                    setLinkUrlInput(e.target.value);
                    setLinkError('');
                  }}
                  placeholder="/fields?sport=pickleball"
                  className="w-full rounded-lg bg-[#090f1a] border border-slate-800 px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-slate-600"
                />
              </div>
              <button
                type="button"
                onClick={handleInsertInternalLink}
                className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 asn-dark-ink text-xs font-bold shadow-sm shadow-emerald-500/20 transition cursor-pointer border-0"
              >
                <span className="text-slate-950 asn-dark-ink">Chèn link</span>
              </button>
              <button
                type="button"
                onClick={() => setLinkPopoverOpen(false)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer border-0"
              >
                Đóng
              </button>
              {linkError && <div className="w-full text-xs text-red-300 asn-rose">{linkError}</div>}
            </div>
          )}

          {/* Inline Internal Image Inserter */}
          {mediaPopoverOpen && (
            <div className="rounded-xl bg-[#0f1726] border border-slate-800 p-3 flex flex-wrap items-end gap-2">
              <div className="flex-1 min-w-[150px]">
                <label className="block text-[11px] text-slate-400 asn-muted mb-1">Chú thích ảnh</label>
                <input
                  type="text"
                  value={mediaCaptionInput}
                  onChange={(e) => setMediaCaptionInput(e.target.value)}
                  placeholder="VD: Cụm sân mái che SPORTY Thủ Đức"
                  className="w-full rounded-lg bg-[#090f1a] border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-slate-600"
                />
              </div>
              <div className="flex-1 min-w-[170px]">
                <label className="block text-[11px] text-slate-400 asn-muted mb-1">Hoặc đường dẫn nội bộ (/...)</label>
                <input
                  type="text"
                  value={mediaUrlInput}
                  onChange={(e) => setMediaUrlInput(e.target.value)}
                  placeholder="/api/news/covers/..."
                  className="w-full rounded-lg bg-[#090f1a] border border-slate-800 px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-slate-600"
                />
              </div>
              <button
                type="button"
                disabled={uploadingInlineImage}
                onClick={() => inlineImgInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 asn-dark-ink text-xs font-bold shadow-sm shadow-emerald-500/20 transition cursor-pointer border-0 disabled:opacity-50"
              >
                <Upload size={12} className="text-slate-950 asn-dark-ink" />
                <span className="text-slate-950 asn-dark-ink">Tải ảnh</span>
              </button>
              {mediaUrlInput.trim() && (
                <button
                  type="button"
                  onClick={handleInsertMediaByInternalPath}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/35 text-emerald-300 asn-emerald text-xs font-semibold cursor-pointer"
                >
                  Chèn
                </button>
              )}
              <button
                type="button"
                onClick={() => setMediaPopoverOpen(false)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer border-0"
              >
                Đóng
              </button>
            </div>
          )}
        </div>

        {/* ================================================================= */}
        {/* 4. ZEN DOCUMENT SURFACE (H1 + SERP + SAPO + SECTIONS + FOOTER)    */}
        {/* ================================================================= */}
        <div className="space-y-5">
          {/* Borderless H1 Title + Compact Google SERP Badge */}
          <div
            data-audit-field="title"
            className={`space-y-2 rounded-xl transition-all ${
              flashField === 'title' ? 'p-2.5 -mx-2.5 bg-emerald-500/10 ring-1 ring-emerald-500/40' : ''
            }`}
          >
            <input
              id="nr-article-title"
              type="text"
              aria-label="Tiêu đề bài báo"
              value={draft.title}
              onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
              placeholder="Nhập tiêu đề bài báo..."
              className="w-full bg-transparent border-0 focus:outline-none text-xl sm:text-2xl font-extrabold text-white sporty-vi-heading leading-[1.34] placeholder:text-slate-600 py-1"
            />

            {titleLen === 0 ? (
              <div className="text-xs text-slate-500 asn-muted">
                0/68 ký tự • Khuyến nghị 45–68 ký tự đạt chuẩn Google SERP
              </div>
            ) : isTitleSerpValid ? (
              <span className="inline-block bg-emerald-500/10 text-emerald-400 asn-emerald text-xs px-2.5 py-1 rounded-md">
                ✓ {titleLen}/68 ký tự • Đạt chuẩn Google SERP
              </span>
            ) : titleRedIssues.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {titleRedIssues.map((iss) => (
                  <ZenInlineIssueStrip
                    key={iss.issue_id || iss.id}
                    issue={iss}
                    onApplyFix={handleApplyIssueFix}
                  />
                ))}
              </div>
            ) : (
              <div className="inline-flex flex-wrap items-center gap-2 bg-amber-500/10 border border-amber-500/25 text-amber-300 asn-amber text-xs px-2.5 py-1 rounded-md">
                <span>
                  ⚠️ {titleLen}/68 ký tự •{' '}
                  {firstTitleIssue?.message ||
                    firstTitleIssue?.reason ||
                    (titleLen < 45
                      ? 'Tiêu đề hơi ngắn (nên 45–68 ký tự)'
                      : 'Tiêu đề vượt 68 ký tự, Google SERP có thể cắt')}
                </span>
                {firstFixableTitleIssue && (
                  <button
                    type="button"
                    onClick={() => handleApplyIssueFix(firstFixableTitleIssue)}
                    className="bg-amber-500/25 hover:bg-amber-500/40 text-amber-100 px-2 py-0.5 rounded font-semibold transition cursor-pointer border-0"
                  >
                    {firstFixableTitleIssue.action_label || 'Sửa nhanh'}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Unified Sapo Box (bidirectionally synced with summary_bullets) */}
          <div
            data-audit-field="summary_0"
            className={`space-y-2 rounded-xl transition-all ${
              flashField.startsWith('summary') ? 'ring-1 ring-emerald-500/40' : ''
            }`}
          >
            <div className="border-l-2 border-slate-500 bg-[#101929] rounded-r-xl p-3.5 space-y-1.5">
              <label htmlFor="nr-sapo-input" className="block text-xs font-bold text-slate-200">
                Tóm tắt (Sapo / Meta Description)
              </label>
              <textarea
                ref={sapoTextareaRef}
                id="nr-sapo-input"
                rows={2}
                value={draft.sapo_text}
                onChange={(e) => {
                  const val = e.target.value;
                  setDraft((p) => ({
                    ...p,
                    sapo_text: val,
                    summary_bullets: sapoTextToSummaryBullets(val),
                  }));
                }}
                placeholder="Tóm tắt súc tích 1–3 câu chuẩn 5W1H (tự động đồng bộ với đoạn Sapo & Meta Description Google)..."
                className="w-full bg-transparent border-0 focus:outline-none text-sm text-slate-300 leading-relaxed resize-none overflow-hidden placeholder:text-slate-600"
              />
            </div>

            {sapoIssues.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {sapoIssues.map((iss) => (
                  <ZenInlineIssueStrip
                    key={iss.issue_id || iss.id}
                    issue={iss}
                    onApplyFix={handleApplyIssueFix}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Auto-Numbered Content Sections */}
          <div className="space-y-5">
            {draft.sections.map((sec, idx) => (
              <HybridSectionEditor
                key={idx}
                variant="zen"
                index={idx}
                totalSections={draft.sections.length}
                section={sec}
                issues={allIssues}
                auditEnabled
                isActive={activeSectionIdx === idx}
                flashField={flashField}
                isRewriting={rewritingSectionIdx === idx}
                rewriteBusy={busyAny}
                onFocusSection={setActiveSectionIdx}
                registerBodyRef={(i, el) => {
                  sectionTextareaRefs.current[i] = el;
                }}
                onChangeHeading={(val) =>
                  setDraft((p) => ({
                    ...p,
                    sections: p.sections.map((it, i) => (i === idx ? { ...it, heading: val } : it)),
                  }))
                }
                onChangeBody={(val) =>
                  setDraft((p) => ({
                    ...p,
                    sections: p.sections.map((it, i) => (i === idx ? { ...it, body: val } : it)),
                  }))
                }
                onRemove={() =>
                  setDraft((p) => ({
                    ...p,
                    sections: p.sections.filter((_, i) => i !== idx),
                  }))
                }
                onRewriteSection={handleRewriteSection}
                onApplyFix={handleApplyIssueFix}
              />
            ))}

            <button
              type="button"
              onClick={() => {
                setDraft((p) => ({ ...p, sections: [...p.sections, { heading: '', body: '' }] }));
                setActiveSectionIdx(draft.sections.length);
              }}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 asn-muted hover:text-emerald-300 transition cursor-pointer bg-transparent border-0 p-0"
            >
              <span>+ Thêm mục nội dung</span>
            </button>
          </div>

          {/* 2-Line Minimal Footer (Mẹo ra sân + CTA) */}
          <div className="border-t border-slate-800/80 pt-3.5 space-y-2 text-xs sm:text-sm">
            <div
              data-audit-field="court_tip"
              className={`space-y-1.5 rounded-lg transition-all ${
                flashField === 'court_tip' ? 'p-1.5 -mx-1.5 bg-emerald-500/10 ring-1 ring-emerald-500/40' : ''
              }`}
            >
              <div className="flex items-center gap-2">
                <label htmlFor="nr-court-tip" className="text-slate-200 font-medium shrink-0">
                  💡 Mẹo ra sân:
                </label>
                <input
                  id="nr-court-tip"
                  type="text"
                  value={draft.court_tip}
                  onChange={(e) => setDraft((p) => ({ ...p, court_tip: e.target.value }))}
                  placeholder="Nên mang giày chuyên dụng, khởi động kỹ cổ tay và khớp gối 10 phút trước khi vào sân."
                  className="flex-1 min-w-0 bg-transparent border-0 focus:outline-none text-slate-300 placeholder:text-slate-600"
                />
              </div>

              {courtTipIssues.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {courtTipIssues.map((iss) => (
                    <ZenInlineIssueStrip
                      key={iss.issue_id || iss.id}
                      issue={iss}
                      onApplyFix={handleApplyIssueFix}
                    />
                  ))}
                </div>
              )}
            </div>

            <div
              data-audit-field="cta"
              className={`space-y-1 rounded-lg transition-all ${
                flashField === 'cta' || flashField === 'cta_url' || flashField === 'cta_label'
                  ? 'p-1.5 -mx-1.5 bg-emerald-500/10 ring-1 ring-emerald-500/40'
                  : ''
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-200 font-medium shrink-0">🎯 CTA:</span>
                <input
                  id="nr-cta-label"
                  type="text"
                  aria-label="Nhãn nút CTA"
                  value={draft.cta_label}
                  onChange={(e) => setDraft((p) => ({ ...p, cta_label: e.target.value }))}
                  placeholder="Đặt sân ngay tại SPORTY Thủ Đức"
                  className="min-w-[170px] flex-1 bg-transparent border-0 focus:outline-none text-slate-300 placeholder:text-slate-600"
                />
                <span className="text-slate-500 shrink-0">→</span>
                <input
                  id="nr-cta-url"
                  type="text"
                  aria-label="Đường dẫn nội bộ CTA"
                  value={draft.cta_url}
                  onChange={(e) => setDraft((p) => ({ ...p, cta_url: e.target.value }))}
                  placeholder="/fields?branch=thu-duc&sport=pickleball"
                  className={`min-w-[180px] flex-1 bg-transparent border-0 focus:outline-none font-mono text-xs placeholder:text-slate-600 ${
                    ctaUrlInvalid ? 'text-red-300 asn-rose' : 'text-slate-400 asn-muted'
                  }`}
                />
              </div>
              {ctaUrlInvalid && (
                <div className="text-xs text-red-300 asn-rose">
                  ✕ Chỉ chấp nhận đường dẫn nội bộ SPORTY bắt đầu bằng &quot;/&quot; (không dùng http:// hay https://).
                </div>
              )}
              {ctaIssues.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {ctaIssues.map((iss) => (
                    <ZenInlineIssueStrip
                      key={iss.issue_id || iss.id}
                      issue={iss}
                      onApplyFix={handleApplyIssueFix}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* RIGHT COLUMN (4 COLS STICKY): EXACTLY 3 MINIMAL CARDS                 */}
      {/* ===================================================================== */}
      <aside className="xl:col-span-4 xl:sticky xl:top-6 space-y-5">
        {/* CARD 1: ẢNH BÌA BÀI BÁO (16:9) */}
        <section className="rounded-2xl border border-slate-800/80 bg-[#0b121e] p-4 space-y-3.5">
          <h3 className="text-xs font-bold tracking-wider text-slate-300 uppercase sporty-vi-heading m-0">
            ẢNH BÌA BÀI BÁO (16:9)
          </h3>

          <div className="aspect-video w-full rounded-xl overflow-hidden border border-slate-800 bg-slate-950 relative">
            <img
              key={`${draft.thumbnail_url || draft.sport_type}_${coverCacheBust}`}
              src={coverPreviewSrc}
              alt={draft.title || 'Ảnh bìa bài báo SPORTY'}
              referrerPolicy="no-referrer"
              onError={() => {
                if (draft.thumbnail_url && !coverImgError) setCoverImgError(true);
              }}
              className="w-full h-full object-cover"
            />
            {coverBusy && (
              <div className="absolute inset-0 bg-slate-950/75 flex items-center justify-center gap-2 text-xs font-semibold text-emerald-300 asn-emerald">
                <Loader2 size={15} className="animate-spin" />
                <span>Đang tạo ảnh bìa...</span>
              </div>
            )}
          </div>

          <input
            ref={coverFileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUploadCoverFile(f);
            }}
          />

          <div ref={coverPopoverRef} className="relative grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={coverBusy}
              onClick={() => coverFileInputRef.current?.click()}
              className="py-2 px-3 rounded-lg bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-xs font-medium text-slate-200 transition inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <span>📁 Tải ảnh từ máy</span>
            </button>

            <button
              type="button"
              disabled={coverBusy}
              onClick={() => setCoverPopoverOpen((v) => !v)}
              className="py-2 px-3 rounded-lg bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-xs font-medium text-slate-200 transition inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <span>🎨 Chọn mẫu bìa</span>
            </button>

            {coverPopoverOpen && (
              <div className="absolute right-0 top-full mt-2 z-30 w-full rounded-xl bg-[#0c1320] border border-slate-700/90 shadow-2xl p-2 space-y-1">
                {COVER_POPOVER_OPTIONS.map((opt) => {
                  const isSelected =
                    draft.cover_mode === 'pillow' &&
                    (draft.cover_template === opt.id || (!draft.cover_template && opt.id === 'AUTO'));
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={coverBusy}
                      onClick={() => void handleSelectCoverTemplate(opt.id)}
                      className={`w-full text-left px-3 py-2 rounded-lg text-xs transition flex items-center justify-between gap-2 cursor-pointer border ${
                        isSelected
                          ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 asn-emerald font-semibold'
                          : 'bg-transparent hover:bg-slate-800/80 border-transparent text-slate-200 font-medium'
                      }`}
                    >
                      <span className="truncate py-1">{opt.label}</span>
                      {isSelected && <Check size={13} className="text-emerald-400 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* CARD 2: KIỂM ĐỊNH GOOGLE NEWS (SVG GAUGE + 4 ROWS + AI OPTIMIZE) */}
        <section className="rounded-2xl border border-slate-800/80 bg-[#0b121e] p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold tracking-wider text-slate-300 uppercase sporty-vi-heading m-0">
              KIỂM ĐỊNH GOOGLE NEWS
            </h3>
            {auditing && <Loader2 size={13} className="animate-spin text-emerald-400 shrink-0" />}
          </div>

          {/* Centered SVG Circular Progress Gauge + Honest Status Badge */}
          <div className="flex flex-col items-center gap-2.5">
            <div className="w-32 h-32 mx-auto relative flex items-center justify-center">
              <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90" aria-hidden="true">
                <circle
                  cx="60"
                  cy="60"
                  r={gaugeRadius}
                  fill="none"
                  stroke="#1e293b"
                  strokeWidth="8"
                />
                <circle
                  cx="60"
                  cy="60"
                  r={gaugeRadius}
                  fill="none"
                  stroke={gaugeStroke}
                  strokeWidth="8"
                  strokeLinecap="round"
                  strokeDasharray={gaugeCirc}
                  strokeDashoffset={gaugeOffset}
                  style={{
                    filter: gaugeGlow,
                    transition: 'stroke-dashoffset 0.45s ease, stroke 0.3s ease',
                  }}
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-2">
                <div className="text-2xl font-extrabold text-white leading-none">
                  {score !== null ? (
                    <>
                      <span>{score}</span>
                      <span className="text-xs font-semibold text-slate-400 asn-muted">/100</span>
                    </>
                  ) : (
                    <span className="text-slate-500 asn-muted text-lg">--/100</span>
                  )}
                </div>
                <div className="text-[9px] uppercase tracking-wider text-slate-400 asn-muted text-center leading-tight mt-1.5">
                  GOOGLE NEWS
                </div>
              </div>
            </div>

            <div
              className={`w-full rounded-xl border px-3 py-1.5 text-center text-[11px] font-extrabold tracking-wide ${auditStatusToneClass}`}
            >
              {auditStatusHeadline}
            </div>

            {hasAudit &&
              (audit?.duplicate_penalty > 0 || Boolean(audit?.duplicate_match_slug)) && (
                <div
                  data-testid="nr-db-duplicate-indicator"
                  className="w-full rounded-xl bg-amber-500/12 border border-amber-500/35 px-3 py-2 space-y-1 text-[11px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5 font-semibold text-amber-200 asn-amber">
                    <span>
                      ⚠️ Trùng chủ đề với bài đã lưu
                      {audit.duplicate_penalty > 0 ? ` (-${audit.duplicate_penalty}đ)` : ''}
                    </span>
                    {audit.duplicate_similarity_pct > 0 && (
                      <span className="font-mono text-[10.5px] text-amber-300 asn-amber">
                        {audit.duplicate_similarity_pct}% giống
                      </span>
                    )}
                  </div>
                  {audit.duplicate_match_slug && (
                    <div className="font-mono text-[10.5px] text-slate-400 asn-muted truncate">
                      #{audit.duplicate_match_slug}
                    </div>
                  )}
                  {Number.isFinite(Number(audit.writing_quality_score)) && (
                    <div className="text-[11px] font-medium text-sky-300 asn-sky">
                      ✍️ Chất lượng câu chữ riêng đạt{' '}
                      <strong className="font-bold">{audit.writing_quality_score}/100</strong>
                    </div>
                  )}
                </div>
              )}
          </div>

          {/* Stage 4: Length Meter (📏 body_word_count / min_words) + "✍️ AI viết dài thêm" */}
          <div className="rounded-xl bg-[#090f1a] border border-slate-800/80 p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className={`font-semibold ${lengthStatus.textClass}`}>
                📏 {lengthStatus.bodyWords}/{lengthStatus.minWords} từ
              </span>
              <span className="text-[10.5px] font-mono text-slate-400 asn-muted">
                {lengthStatus.pct}%
                {lengthStatus.shortSectionCount > 0 ? ` • ${lengthStatus.shortSectionCount} mục ngắn` : ''}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${lengthStatus.barClass}`}
                style={{ width: `${lengthStatus.pct}%` }}
              />
            </div>
            {(lengthStatus.isShort || lengthStatus.shortSectionCount > 0 || extendingArticle) && (
              <button
                type="button"
                disabled={busyAny}
                onClick={() => void handleExtendArticle()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 asn-amber text-[11px] font-semibold transition cursor-pointer disabled:opacity-50"
              >
                {extendingArticle && <Loader2 size={12} className="animate-spin shrink-0" />}
                <span>{extendingArticle ? extendProgressText || 'Đang viết dài thêm…' : '✍️ AI viết dài thêm'}</span>
              </button>
            )}
          </div>

          {/* 4 Honest Audit Rows */}
          <div className="space-y-2.5 text-xs">
            {/* Row 1: Spelling & Compound Vocab */}
            <div className="flex items-center justify-between gap-2 min-h-[24px]">
              {!hasAudit ? (
                <span className="text-slate-500 asn-muted">• Chờ kiểm định chính tả &amp; từ ghép</span>
              ) : spellingHasIssues ? (
                <>
                  <span className="text-red-300 asn-rose font-semibold leading-snug">
                    🔴 {spellingErrorCount} lỗi chính tả / từ ghép
                  </span>
                  <button
                    type="button"
                    disabled={busyAny}
                    onClick={() => handleFixCategoryIssues(['SPELLING', 'FACT_CHECK'])}
                    className="bg-red-500/20 hover:bg-red-500/35 border border-red-500/40 text-red-100 text-[11px] font-semibold px-2.5 py-1 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    Sửa nhanh
                  </button>
                </>
              ) : factCheckIssues.length > 0 ? (
                <>
                  <span className="text-red-300 asn-rose font-semibold leading-snug">
                    🔴 {factCheckIssues.length} lỗi số liệu cần đối chiếu
                  </span>
                  <button
                    type="button"
                    disabled={busyAny}
                    onClick={() => handleFixCategoryIssues(['FACT_CHECK'])}
                    className="bg-red-500/20 hover:bg-red-500/35 border border-red-500/40 text-red-100 text-[11px] font-semibold px-2.5 py-1 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    Sửa nhanh
                  </button>
                </>
              ) : (
                <span className="text-emerald-400 asn-emerald">✓ Chính tả tiếng Việt chuẩn</span>
              )}
            </div>

            {/* Row 2: Readability (Distinct Câu văn dài vs Đoạn văn dài) */}
            <div className="space-y-1.5">
              {!hasAudit ? (
                <div className="flex items-center min-h-[24px]">
                  <span className="text-slate-500 asn-muted">• Chờ kiểm định độ dài câu &amp; đoạn</span>
                </div>
              ) : longSentenceCount > 0 || longParagraphCount > 0 ? (
                <>
                  {longSentenceCount > 0 && (
                    <div className="flex items-center justify-between gap-2 min-h-[24px]">
                      <span className="text-amber-300 asn-amber">
                        ⚠️ {longSentenceCount} câu văn dài
                      </span>
                      <button
                        type="button"
                        disabled={busyAny}
                        onClick={() =>
                          handleFixIssueList(
                            longSentenceIssues.length > 0 ? longSentenceIssues : readabilityIssues,
                            `✓ Đã tự ngắt ${longSentenceCount} câu văn dài!`
                          )
                        }
                        className="bg-[#131d2e] hover:bg-slate-800 border border-amber-500/35 text-amber-200 asn-amber text-[11px] font-medium px-2.5 py-1 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        Tự ngắt câu
                      </button>
                    </div>
                  )}
                  {longParagraphCount > 0 && (
                    <div className="flex items-center justify-between gap-2 min-h-[24px]">
                      <span className="text-amber-300 asn-amber">
                        ⚠️ {longParagraphCount} đoạn văn dài
                      </span>
                      <button
                        type="button"
                        disabled={busyAny}
                        onClick={() =>
                          handleFixIssueList(
                            longParagraphIssues.length > 0 ? longParagraphIssues : readabilityIssues,
                            `✓ Đã tự ngắt ${longParagraphCount} đoạn văn dài!`
                          )
                        }
                        className="bg-[#131d2e] hover:bg-slate-800 border border-amber-500/35 text-amber-200 asn-amber text-[11px] font-medium px-2.5 py-1 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        Tự ngắt đoạn
                      </button>
                    </div>
                  )}
                </>
              ) : readabilityChecklistWarn ? (
                <div className="flex items-center min-h-[24px]">
                  <span className="text-amber-300 asn-amber">
                    ⚠️ {audit.checklist?.readability?.message || 'Cần tối ưu độ dễ đọc trên Mobile'}
                  </span>
                </div>
              ) : (
                <div className="flex items-center min-h-[24px]">
                  <span className="text-emerald-400 asn-emerald">✓ Độ dài câu &amp; đoạn chuẩn Mobile</span>
                </div>
              )}
            </div>

            {/* Row 3: SEO & E-E-A-T + Measured Focus Keyword & Density */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 min-h-[24px]">
                {!hasAudit ? (
                  <span className="text-slate-500 asn-muted">• Chờ kiểm định SEO &amp; E-E-A-T</span>
                ) : seoEeatNeedsWork ? (
                  <>
                    <span
                      className={
                        seoHasCritical
                          ? 'text-red-300 asn-rose font-semibold leading-snug'
                          : 'text-amber-300 asn-amber leading-snug'
                      }
                    >
                      {seoDensityTooHigh
                        ? `⚠️ Từ khóa vượt ngưỡng (${measuredDensityPct.toFixed(1)}% > 2.8%)`
                        : seoHasCritical
                          ? '🔴 Lỗi CTA / Mẹo ra sân / SEO cần sửa'
                          : '⚠️ Cần tối ưu SEO, CTA & E-E-A-T'}
                    </span>
                    {firstFixableSeoIssue ? (
                      <button
                        type="button"
                        disabled={busyAny}
                        onClick={() =>
                          handleFixIssueList(
                            seoEeatIssues.length > 0 ? seoEeatIssues : [firstFixableSeoIssue],
                            '✓ Đã sửa nhanh lỗi SEO / CTA / Mẹo ra sân!'
                          )
                        }
                        className={`text-[11px] font-semibold px-2.5 py-1 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50 border ${
                          seoHasCritical
                            ? 'bg-red-500/20 hover:bg-red-500/35 border-red-500/40 text-red-100'
                            : 'bg-[#131d2e] hover:bg-slate-800 border-slate-700/80 text-slate-200'
                        }`}
                      >
                        Sửa nhanh
                      </button>
                    ) : (
                      seoEeatIssues[0]?.field && (
                        <button
                          type="button"
                          onClick={() => handleJumpToField(seoEeatIssues[0].field)}
                          className="bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-[11px] font-medium px-2.5 py-1 rounded-md transition cursor-pointer shrink-0"
                        >
                          Xem
                        </button>
                      )
                    )}
                  </>
                ) : (
                  <span className="text-emerald-400 asn-emerald">✓ Đạt chuẩn SEO &amp; E-E-A-T</span>
                )}
              </div>

              {hasAudit && measuredFocusKeyword && (
                <div className="pl-1 text-[11px] text-slate-400 asn-muted flex items-center justify-between gap-2">
                  <span className="truncate">
                    🎯 Từ khóa:{' '}
                    <strong className="text-slate-200">&ldquo;{measuredFocusKeyword}&rdquo;</strong>
                    {measuredDensityPct !== null ? (
                      <span
                        className={`ml-1 font-mono font-semibold ${
                          seoDensityTooHigh
                            ? 'text-red-300 asn-rose'
                            : measuredDensityPct >= 0.8
                              ? 'text-emerald-400 asn-emerald'
                              : 'text-amber-300 asn-amber'
                        }`}
                      >
                        • {measuredDensityPct.toFixed(1)}%
                      </span>
                    ) : null}
                  </span>
                </div>
              )}
            </div>

            {/* Stage 4 Fact-Check Details (goal-role, possession-direction, fabricated achievement, missing asked field) */}
            {hasAudit && stage4FactHighlights.length > 0 && (
              <div className="space-y-1.5 pl-1 border-l-2 border-red-500/35">
                {stage4FactHighlights.slice(0, 4).map((iss) => {
                  const k = iss.stage4_kind || classifyStage4Issue(iss);
                  const meta = k ? STAGE4_ISSUE_META[k] : null;
                  const canFix = isIssueAutoFixable(iss);
                  return (
                    <div
                      key={iss.issue_id || iss.id}
                      className="flex items-center justify-between gap-2 pl-2 text-[11px]"
                    >
                      <span
                        className={
                          iss.severity === 'error'
                            ? 'text-red-300 asn-rose leading-snug'
                            : 'text-amber-300 asn-amber leading-snug'
                        }
                      >
                        {meta?.label || iss.reason || iss.badge_label}
                      </span>
                      {canFix ? (
                        <button
                          type="button"
                          disabled={busyAny}
                          onClick={() => handleApplyIssueFix(iss)}
                          className="bg-red-500/20 hover:bg-red-500/35 border border-red-500/40 text-red-100 text-[10.5px] font-semibold px-2 py-0.5 rounded transition cursor-pointer shrink-0 disabled:opacity-50"
                        >
                          {iss.action_label || 'Sửa nhanh'}
                        </button>
                      ) : iss.field ? (
                        <button
                          type="button"
                          onClick={() => handleJumpToField(iss.field)}
                          className="bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-[10.5px] font-medium px-2 py-0.5 rounded transition cursor-pointer shrink-0"
                        >
                          Xem
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Stage 4 Short Section Quick Action */}
            {hasAudit && shortSectionIssues.length > 0 && (
              <div className="flex items-center justify-between gap-2 min-h-[24px]">
                <span className="text-amber-300 asn-amber">
                  ⚠️ {shortSectionIssues.length} mục H2 quá ngắn (&lt; 90 từ)
                </span>
                <button
                  type="button"
                  disabled={busyAny}
                  onClick={() => {
                    const secIdx = getIssueSectionIndex(shortSectionIssues[0]);
                    if (secIdx !== null && draft.sections[secIdx]) {
                      const curW = countVietnameseWords(draft.sections[secIdx].body);
                      void handleRewriteSection(secIdx, buildExtendSectionInstruction(curW, 150));
                    } else {
                      void handleExtendArticle();
                    }
                  }}
                  className="bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 asn-emerald text-[11px] font-semibold px-2.5 py-1 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                >
                  ✨ Viết lại mục
                </button>
              </div>
            )}

            {/* Row 4: Exclusivity & Duplicate Sentences */}
            <div className="flex items-center justify-between gap-2 min-h-[24px]">
              {!hasAudit ? (
                <span className="text-slate-500 asn-muted">• Chờ kiểm định bản quyền nội bộ</span>
              ) : duplicateCount > 0 ? (
                <>
                  <span className="text-amber-300 asn-amber">
                    ⚠️ {duplicateCount} câu trùng lặp trong bài
                  </span>
                  {duplicateIssues.some(isIssueAutoFixable) && (
                    <button
                      type="button"
                      disabled={busyAny}
                      onClick={() =>
                        handleFixIssueList(
                          duplicateIssues,
                          `✓ Đã xóa ${duplicateCount} câu trùng lặp!`
                        )
                      }
                      className="bg-[#131d2e] hover:bg-slate-800 border border-amber-500/35 text-amber-200 asn-amber text-[11px] font-medium px-2.5 py-1 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      Xóa trùng
                    </button>
                  )}
                </>
              ) : copyrightNeedsWork ? (
                <span className="text-amber-300 asn-amber">⚠️ Phát hiện nội dung trùng lặp / tương tự</span>
              ) : (
                <span className="text-emerald-400 asn-emerald">✓ Nội dung độc quyền 100%</span>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={busyAny}
            onClick={() => void runContentAudit(draft, 'AI_OPTIMIZE', { silent: false })}
            className="w-full py-2.5 rounded-xl bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-xs font-semibold text-slate-200 transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {optimizingAi && <Loader2 size={13} className="animate-spin text-emerald-400" />}
            <span>{optimizingAi ? 'AI đang tối ưu bài viết...' : '✨ AI Tự động tối ưu'}</span>
          </button>
        </section>

        {/* CARD 3: XUẤT BẢN */}
        <section className="rounded-2xl border border-slate-800/80 bg-[#0b121e] p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold tracking-wider text-slate-300 uppercase sporty-vi-heading m-0">
              XUẤT BẢN
            </h3>
            <button
              type="button"
              disabled={busyAny}
              onClick={() => setPreviewModalOpen(true)}
              className="text-xs text-slate-400 asn-muted hover:text-emerald-300 transition cursor-pointer bg-transparent border-0 p-0 disabled:opacity-50"
            >
              Xem trước
            </button>
          </div>

          <div className="space-y-2 text-xs sm:text-sm text-slate-300">
            {[
              { id: 'PUBLISH_NOW', label: 'Đăng ngay' },
              { id: 'SCHEDULE', label: 'Hẹn giờ' },
              { id: 'SAVE_DRAFT', label: 'Lưu nháp' },
            ].map((opt) => {
              const checked = draft.publish_action === opt.id;
              return (
                <label
                  key={opt.id}
                  className={`flex items-center gap-2.5 cursor-pointer select-none transition ${
                    checked ? 'text-slate-100 font-medium' : 'text-slate-400 asn-muted hover:text-slate-200'
                  }`}
                >
                  <input
                    type="radio"
                    name="nr-publish-action"
                    value={opt.id}
                    checked={checked}
                    onChange={() => setDraft((p) => ({ ...p, publish_action: opt.id }))}
                    className="accent-emerald-400 cursor-pointer"
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>

          {draft.publish_action === 'SCHEDULE' && (
            <div className="rounded-xl bg-[#0f1726] border border-slate-800 p-3 space-y-1.5">
              <label
                htmlFor="nr-schedule-at"
                className="text-[11px] font-medium text-slate-300 inline-flex items-center gap-1.5"
              >
                <Calendar size={12} className="text-emerald-400" />
                <span>Giờ xuất bản (Asia/Ho_Chi_Minh)</span>
              </label>
              <input
                id="nr-schedule-at"
                type="datetime-local"
                value={draft.scheduled_at_local}
                onChange={(e) => setDraft((p) => ({ ...p, scheduled_at_local: e.target.value }))}
                className="w-full rounded-lg bg-[#090f1a] border border-slate-800 focus:border-slate-600 px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none"
              />
            </div>
          )}

          <button
            type="button"
            disabled={busyAny || ctaUrlInvalid}
            onClick={() => handleRequestPersistArticle()}
            className={`w-full py-3 rounded-xl font-extrabold text-xs sm:text-sm tracking-wide transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 border-0 ${publishButtonThemeClass}`}
          >
            {submittingAction ? (
              <Loader2 size={14} className={`animate-spin shrink-0 ${publishButtonInkClass}`} />
            ) : null}
            <span className={publishButtonInkClass}>
              {isScheduleAction
                ? '📅 LÊN LỊCH ĐĂNG BÀI'
                : isSaveDraftAction
                  ? '💾 LƯU BẢN NHÁP'
                  : '🚀 DUYỆT & ĐĂNG BÀI'}
            </span>
          </button>
        </section>
      </aside>

      {/* Portal Modals (createPortal(..., document.body) with z-[9999]) */}
      <ContextPickerModal
        open={contextModalOpen}
        events={internalEvents}
        weeklyDigest={weeklyDigest}
        topics={topics}
        loading={loadingEvents}
        onRefresh={onRefreshEvents}
        onPickEvent={applyEventContext}
        onPickTopic={applyTopicContext}
        onClose={() => setContextModalOpen(false)}
      />

      <NewsroomPreviewModal
        open={previewModalOpen}
        draft={previewDraftForModal}
        audit={audit}
        coverCacheBust={coverCacheBust}
        onClose={() => setPreviewModalOpen(false)}
      />

      <PrePublishErrorGuardModal
        open={Boolean(prePublishGuardAction)}
        redErrors={remainingRedErrors}
        onFixAllRed={() => {
          handleBulkFixRedErrors();
          setPrePublishGuardAction(null);
        }}
        onForcePublish={() => {
          const act = prePublishGuardAction;
          setPrePublishGuardAction(null);
          if (act) void executePersistArticle(act);
        }}
        onClose={() => setPrePublishGuardAction(null)}
      />
    </div>
  );
}
