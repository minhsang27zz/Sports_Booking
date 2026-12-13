import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import axios from 'axios';
import {
  ArrowLeft,
  Sparkles,
  Clock,
  Eye,
  Trophy,
  Zap,
  Users,
  Newspaper,
  CheckCircle2,
  ArrowRight,
  Lightbulb,
  Share2,
  Check,
  Archive,
  ChevronRight,
  AlertCircle,
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';
import { recordBannerClick } from '../utils/attributionTracker';
import {
  DEFAULT_EDITORIAL_AUTHOR_LABEL,
  resolveNewsCoverFallback,
  resolveNewsThumbnailUrl,
  resolveSafeInternalCtaUrl,
  formatNewsRelativeTime,
  formatNewsDateTimeVN,
  parseSummaryBullets,
} from '../components/SportsNewsHomeSection';

const CLOSED_EVENT_DEFAULT_CTA_LABEL =
  'Sự kiện đã khép lại — Xem lịch sân trống & giải đấu mới';

function parseStructuredSections(article) {
  const raw = article?.sections ?? article?.sections_json;
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  const normalized = list
    .map((sec) => {
      const heading = String(sec?.heading || sec?.title || '').trim();
      const bodyText = String(sec?.body || sec?.content || '').trim();
      const paragraphs = bodyText
        .split(/\n{2,}|\r?\n/)
        .map((p) => p.trim())
        .filter(Boolean);
      return { heading, paragraphs };
    })
    .filter((sec) => sec.heading || sec.paragraphs.length > 0);

  if (normalized.length > 0) {
    return normalized;
  }

  // Safe React fallback parser for `## ` / `### ` headings inside digest_content (pure JSX elements)
  const rawDigest = String(article?.digest_content || '').trim();
  if (!rawDigest) return [];

  const parsedBlocks = [];
  let currentBlock = { heading: '', paragraphs: [] };
  const lines = rawDigest.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const headingMatch = line.match(/^#{2,3}\s+(.+)$/);
    if (headingMatch) {
      if (currentBlock.heading || currentBlock.paragraphs.length > 0) {
        parsedBlocks.push(currentBlock);
      }
      currentBlock = {
        heading: headingMatch[1].replace(/\*\*/g, '').trim(),
        paragraphs: [],
      };
    } else {
      currentBlock.paragraphs.push(line);
    }
  }
  if (currentBlock.heading || currentBlock.paragraphs.length > 0) {
    parsedBlocks.push(currentBlock);
  }
  return parsedBlocks;
}

/**
 * Pure React inline bold renderer for **text** spans (strictly safe, no HTML injection).
 */
function renderSafeParagraphText(text) {
  const cleaned = String(text || '').replace(/^[-*•]\s+/, '').trim();
  const parts = cleaned.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-bold sporty-nd-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const SportsNewsDetail = () => {
  const { slug } = useParams();
  const navigate = useNavigate();

  const [article, setArticle] = useState(null);
  const [related, setRelated] = useState([]);
  const [matchingTournament, setMatchingTournament] = useState(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [failedRelThumbs, setFailedRelThumbs] = useState({});
  const [copiedLink, setCopiedLink] = useState(false);

  const fetchDetail = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setNotFound(false);
    setCoverFailed(false);
    setFailedRelThumbs({});
    setMatchingTournament(null);

    try {
      const res = await axios.get(`${API_BASE_URL}/api/news/${encodeURIComponent(slug)}`);
      const art = res.data?.article || res.data?.data || (res.data?.slug ? res.data : null);
      if (!art) {
        setNotFound(true);
        setArticle(null);
        return;
      }

      const linkedStatus = res.data?.linked_entity_status ?? art.linked_entity_status ?? null;
      const rawEntityActive =
        res.data?.is_entity_active ??
        art.is_entity_active ??
        linkedStatus?.is_entity_active ??
        linkedStatus?.active;
      const isEntityActive = rawEntityActive === undefined ? true : Boolean(rawEntityActive);

      const enriched = {
        ...art,
        is_archived: Boolean(
          res.data?.is_archived ??
            art.is_archived ??
            String(art.status || '').toUpperCase() === 'ARCHIVED'
        ),
        is_entity_active: isEntityActive,
        effective_cta_label:
          res.data?.effective_cta_label ?? art.effective_cta_label ?? art.cta_label ?? null,
        effective_cta_url:
          res.data?.effective_cta_url ?? art.effective_cta_url ?? art.cta_url ?? null,
        linked_entity_status: linkedStatus,
      };
      setArticle(enriched);

      const relList = Array.isArray(res.data?.related_articles)
        ? res.data.related_articles
        : Array.isArray(art.related_articles)
          ? art.related_articles
          : [];
      setRelated(relList.slice(0, 3));

      // Lightweight open tournament suggestion for active editorial & manual articles
      const sport = String(art.sport_type || '').trim();
      const origin = String(art.origin_type || '').trim().toUpperCase();
      const supportsTourSuggestion =
        !origin ||
        origin === 'ADMIN_MANUAL' ||
        origin === 'AI_TOPIC' ||
        origin === 'AI_COMMUNITY_DIGEST';
      if (isEntityActive && sport && sport !== 'Thể thao chung' && supportsTourSuggestion) {
        axios
          .get(`${API_BASE_URL}/api/tournaments`, { params: { sport } })
          .then((tRes) => {
            const list = Array.isArray(tRes.data?.tournaments)
              ? tRes.data.tournaments
              : Array.isArray(tRes.data?.data)
                ? tRes.data.data
                : Array.isArray(tRes.data)
                  ? tRes.data
                  : [];
            const activeTour =
              list.find((t) => String(t.status || '').toUpperCase() === 'REGISTRATION_OPEN') ||
              list.find((t) => String(t.status || '').toUpperCase() === 'UPCOMING') ||
              null;
            setMatchingTournament(activeTour);
          })
          .catch(() => {
            // Silent graceful fallback
          });
      }
    } catch {
      setNotFound(true);
      setArticle(null);
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    fetchDetail();
  }, [fetchDetail]);

  useEffect(() => {
    const prev = document.title;
    if (article?.title) {
      document.title = `${article.title} | Tạp Chí SPORTY`;
    }
    return () => {
      document.title = prev;
    };
  }, [article?.title]);

  useEffect(() => {
    setCoverFailed(false);
  }, [article?.thumbnail_url, slug]);

  const sections = useMemo(() => parseStructuredSections(article), [article]);
  const bullets = useMemo(() => parseSummaryBullets(article), [article]);

  // MANDATORY Attribution on EVERY CTA click inside the conversion block
  const trackNewsroomAttribution = useCallback(() => {
    if (!article) return;
    recordBannerClick({
      campaign_code: 'AI_NEWSROOM',
      placement: 'SPORTS_NEWS',
      variant: article.origin_type || 'AI_TOPIC',
      utm_source: 'ai_newsroom',
      voucher: '',
    });
  }, [article]);

  const handleNavigateCta = useCallback(
    (targetUrl, fallbackPath = '/fields') => {
      trackNewsroomAttribution();
      const safePath = resolveSafeInternalCtaUrl(targetUrl, fallbackPath);
      navigate(safePath);
    },
    [navigate, trackNewsroomAttribution]
  );

  const handleCopyShareLink = async () => {
    const shareUrl = typeof window !== 'undefined' ? window.location.href : '';
    if (!shareUrl) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      } else {
        const input = document.createElement('input');
        input.value = shareUrl;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2600);
    } catch {
      setCopiedLink(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#060b13] pt-28 pb-16 px-4 sm:px-6 sporty-news-detail">
        <div className="max-w-4xl mx-auto space-y-6">
          <div className="h-8 w-64 rounded-full bg-slate-900 animate-pulse" />
          <div className="h-14 w-full rounded-2xl bg-slate-900 animate-pulse" />
          <div className="aspect-video w-full rounded-3xl bg-slate-900 animate-pulse" />
        </div>
      </div>
    );
  }

  if (notFound || !article) {
    return (
      <div className="min-h-screen bg-[#060b13] pt-32 pb-16 px-4 sporty-news-detail">
        <div className="max-w-lg mx-auto rounded-3xl bg-slate-950/90 border border-white/10 p-8 text-center space-y-4">
          <Newspaper className="w-14 h-14 text-slate-500 mx-auto" />
          <h1 className="text-2xl font-extrabold m-0 sporty-vi-heading sporty-nd-white">
            Không tìm thấy bài viết
          </h1>
          <p className="text-sm m-0 sporty-nd-muted">
            Bài viết này chưa được xuất bản công khai hoặc đường dẫn không tồn tại trên Tạp chí SPORTY.
          </p>
          <Link
            to="/news"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-full bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 font-extrabold text-sm no-underline sporty-nd-emerald transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Quay lại Tạp Chí Thể Thao SPORTY</span>
          </Link>
        </div>
      </div>
    );
  }

  const sportType = String(article.sport_type || 'Thể thao').trim();
  const categoryName = String(article.category || 'Cẩm nang kỹ thuật').trim();
  const isSpecificSport =
    Boolean(sportType) && sportType !== 'Thể thao chung' && sportType !== 'Thể thao';
  const isArchived = Boolean(
    article.is_archived || String(article.status || '').toUpperCase() === 'ARCHIVED'
  );
  const isEntityClosed = article.is_entity_active === false;

  const courtTip = String(article.court_tip || article.practical_tip || '').trim();
  const effectiveCtaLabel = String(
    article.effective_cta_label || article.cta_label || ''
  ).trim();
  const effectiveCtaUrl = String(
    article.effective_cta_url || article.cta_url || ''
  ).trim();
  const closedReason = String(article.linked_entity_status?.reason || '').trim();

  const coverFallback = resolveNewsCoverFallback(sportType);
  const resolvedCover = resolveNewsThumbnailUrl(article.thumbnail_url);
  const coverSrc = !coverFailed && resolvedCover ? resolvedCover : coverFallback;

  const bookingCtaPath = isSpecificSport
    ? `/fields?sport=${encodeURIComponent(sportType)}`
    : '/fields';
  const matchmakingCtaPath = isSpecificSport
    ? `/matchmaking?sport=${encodeURIComponent(sportType)}`
    : '/matchmaking';

  const remainingTourSlots = matchingTournament
    ? Math.max(
        0,
        Number(
          matchingTournament.remaining_slots ??
            matchingTournament.remainingSlots ??
            Number(matchingTournament.max_participants ?? 16) -
              Number(matchingTournament.confirmed_count ?? 0)
        )
      )
    : 0;

  return (
    <article className="min-h-screen bg-[#060b13] pt-28 pb-20 px-4 sm:px-6 relative z-10 sporty-news-detail">
      <div className="max-w-4xl mx-auto space-y-7">
        {/* Top Breadcrumb */}
        <nav
          aria-label="Breadcrumb"
          className="flex flex-wrap items-center gap-1.5 text-xs font-bold sporty-nd-muted"
        >
          <Link to="/" className="no-underline sporty-nd-muted hover:underline">
            Trang chủ
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
          <Link to="/news" className="no-underline sporty-nd-muted hover:underline">
            Tin thể thao
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
          <Link
            to={`/news?sport=${encodeURIComponent(sportType)}`}
            className="no-underline sporty-nd-emerald hover:underline"
          >
            {sportType}
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
          <Link
            to={`/news?category=${encodeURIComponent(categoryName)}`}
            className="no-underline sporty-nd-white hover:underline"
          >
            {categoryName}
          </Link>
        </nav>

        {/* Archived Permalink Preservation Banner (HTTP 200) */}
        {isArchived && (
          <div className="rounded-2xl bg-amber-500/10 border border-amber-400/40 px-4 py-3 flex items-start gap-2.5">
            <Archive className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-[13px] leading-relaxed sporty-nd-amber">
              <strong className="sporty-nd-white">📦 Lưu trữ tạp chí:</strong> Bài viết này đã được chuyển vào kho lưu trữ của Tạp chí SPORTY (một số ưu đãi hoặc mốc thời gian sự kiện có thể đã khép lại). Liên kết chia sẻ vẫn được bảo toàn nguyên vẹn.
            </div>
          </div>
        )}

        {/* Magazine Header */}
        <header className="space-y-4">
          {/* 2 Primary Frosted Glass Pills (Bộ môn + Chuyên mục) + Polite Archived Badge */}
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
            <span className="px-3.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 backdrop-blur-md uppercase tracking-wide sporty-nd-emerald">
              {sportType}
            </span>
            <span className="px-3.5 py-1 rounded-full bg-slate-900/80 border border-white/15 backdrop-blur-md sporty-nd-white">
              {categoryName}
            </span>
            {isArchived && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 backdrop-blur-md sporty-nd-amber">
                📦 Lưu trữ tạp chí
              </span>
            )}
          </div>

          <h1 className="text-[24px] sm:text-[34px] lg:text-[38px] font-extrabold m-0 sporty-vi-heading sporty-nd-white">
            {article.title}
          </h1>

          {/* Metadata Strip + Copy Share Link */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 pb-2 border-b border-white/10">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs sm:text-[13px] font-semibold sporty-nd-muted">
              <span className="font-extrabold sporty-nd-emerald">
                ✨ {article.author_label || DEFAULT_EDITORIAL_AUTHOR_LABEL}
              </span>
              {article.published_at && (
                <>
                  <span>•</span>
                  <span title={formatNewsDateTimeVN(article.published_at, { includeYear: true })}>
                    {formatNewsDateTimeVN(article.published_at, { includeYear: true })}
                  </span>
                </>
              )}
              <span>•</span>
              <span className="inline-flex items-center gap-1 sporty-nd-emerald">
                <Clock className="w-3.5 h-3.5" /> {article.reading_time_min || 2} phút đọc
              </span>
              <span>•</span>
              <span className="inline-flex items-center gap-1">
                <Eye className="w-3.5 h-3.5" /> {article.view_count || 1} lượt xem
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyShareLink()}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border text-xs font-extrabold cursor-pointer transition-all ${
                copiedLink
                  ? 'bg-emerald-500/20 border-emerald-400/50 sporty-nd-emerald'
                  : 'bg-slate-900/90 hover:bg-slate-800 border-white/15 sporty-nd-white'
              }`}
            >
              {copiedLink ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Đã sao chép liên kết!</span>
                </>
              ) : (
                <>
                  <Share2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>🔗 Sao chép liên kết chia sẻ</span>
                </>
              )}
            </button>
          </div>
        </header>

        {/* Full-Width 16:9 WebP Hero Cover (Internal fallback only, 0% external domains) */}
        <div className="aspect-video rounded-3xl overflow-hidden border border-white/10 bg-slate-950 shadow-2xl">
          <img
            key={article.thumbnail_url || article.slug}
            src={coverSrc}
            alt={article.title}
            onError={() => {
              if (article.thumbnail_url && !coverFailed) setCoverFailed(true);
            }}
            className="w-full h-full object-cover object-center block"
          />
        </div>

        {/* 30-Second Quick Summary Emerald Glass Card */}
        {bullets.length > 0 && (
          <div className="rounded-3xl bg-emerald-950/35 border border-emerald-400/35 backdrop-blur-md p-5 sm:p-6 space-y-3 shadow-xl">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-black uppercase tracking-wider sporty-nd-emerald">
              <Sparkles className="w-4 h-4 text-emerald-300 shrink-0" />
              <span>⚡ Tóm tắt nhanh 30 giây (3 điểm chính)</span>
            </div>
            <ul className="space-y-2.5 m-0 p-0 list-none">
              {bullets.slice(0, 3).map((b, idx) => (
                <li
                  key={idx}
                  className="flex items-start gap-2.5 text-sm sm:text-[15px] leading-relaxed sporty-nd-white"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-1" />
                  <span>{renderSafeParagraphText(b)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Safe Structured Magazine Body (sections or parsed ## headings as pure React elements) */}
        <div className="rounded-3xl bg-slate-950/75 border border-white/10 p-6 sm:p-8 space-y-6">
          <div>
            {sections.map((sec, idx) => (
              <section key={idx}>
                {sec.heading && (
                  <h2
                    className={`sporty-vi-heading text-xl sm:text-2xl font-bold text-white ${
                      idx === 0 ? 'mt-0' : 'mt-8'
                    } mb-3 sporty-nd-white`}
                  >
                    {sec.heading}
                  </h2>
                )}
                <div className="space-y-3.5">
                  {sec.paragraphs.map((para, pIdx) => (
                    <p
                      key={pIdx}
                      className="text-[15px] sm:text-base leading-8 m-0 sporty-nd-body"
                    >
                      {renderSafeParagraphText(para)}
                    </p>
                  ))}
                </div>
              </section>
            ))}
          </div>

          {/* 💡 Mẹo ra sân SPORTY Callout Card (court_tip || practical_tip) */}
          {courtTip && (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-400/35 p-5 space-y-2">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-black uppercase tracking-wider sporty-nd-amber">
                <Lightbulb className="w-4 h-4 text-amber-300 shrink-0" />
                <span>💡 Mẹo ra sân SPORTY</span>
              </div>
              <p className="text-sm sm:text-[15px] leading-relaxed m-0 sporty-nd-white">
                {renderSafeParagraphText(courtTip)}
              </p>
            </div>
          )}

          {/* Pure Internal Editorial Signature + Share Button */}
          <div className="pt-5 border-t border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm sporty-nd-muted">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                Nội dung độc quyền biên tập bởi{' '}
                <strong className="sporty-nd-white">
                  {article.author_label || DEFAULT_EDITORIAL_AUTHOR_LABEL}
                </strong>
                {article.published_at &&
                  ` • ${formatNewsDateTimeVN(article.published_at, { includeYear: true })}`}
              </span>
            </span>

            <button
              type="button"
              onClick={() => void handleCopyShareLink()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/5 hover:bg-white/10 border border-white/15 text-xs font-bold cursor-pointer sporty-nd-white transition-colors"
            >
              {copiedLink ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Share2 className="w-3.5 h-3.5 text-emerald-400" />
              )}
              <span>{copiedLink ? 'Đã sao chép liên kết!' : '🔗 Sao chép liên kết chia sẻ'}</span>
            </button>
          </div>
        </div>

        {/* DYNAMIC LIVE CTA CONVERSION BLOCK + MANDATORY ATTRIBUTION */}
        <section
          aria-label="Hành động ngay cùng SPORTY"
          className="rounded-3xl bg-gradient-to-br from-emerald-950/65 via-slate-950/95 to-slate-900/90 border border-emerald-400/35 p-6 sm:p-7 space-y-5 shadow-2xl"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 text-[11px] font-extrabold uppercase sporty-nd-emerald">
              🔥 CẢM HỨNG RA SÂN NGAY
            </span>
            <h2 className="text-xl sm:text-2xl font-extrabold m-0 sporty-vi-heading sporty-nd-white">
              Đọc xong thấy ngứa chân? Ra sân{' '}
              <span className="sporty-nd-emerald">{isSpecificSport ? sportType : 'thể thao'}</span>{' '}
              ngay hôm nay!
            </h2>
          </div>

          {/* Closed / Expired Entity Notice when is_entity_active === false */}
          {isEntityClosed && (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-400/40 px-4 py-3.5 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <div className="space-y-1 text-xs sm:text-sm leading-relaxed sporty-nd-amber">
                <div className="font-bold sporty-nd-white">
                  Thông báo: Sự kiện đề cập trong bài viết đã khép lại
                </div>
                {closedReason && <p className="m-0 text-xs sporty-nd-muted">{closedReason}</p>}
              </div>
            </div>
          )}

          {/* Optional Live Open Tournament Suggestion for active editorial & manual articles */}
          {matchingTournament && !isEntityClosed && (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-400/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-400/15 border border-amber-400/40 flex items-center justify-center shrink-0">
                  <Trophy className="w-5 h-5 text-amber-300" />
                </div>
                <div>
                  <div className="text-[11px] font-extrabold uppercase sporty-nd-amber">
                    GIẢI ĐẤU {sportType.toUpperCase()} ĐANG MỞ ĐĂNG KÝ
                  </div>
                  <div className="text-sm sm:text-base font-extrabold sporty-nd-white">
                    🏆 Giải {matchingTournament.title} đang mở đăng ký (Còn {remainingTourSlots} suất)
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  handleNavigateCta(
                    `/events/${encodeURIComponent(matchingTournament.slug)}`,
                    '/events'
                  )
                }
                className="px-5 py-2.5 rounded-full bg-amber-400 hover:bg-amber-300 font-black text-xs sm:text-sm border-0 cursor-pointer shrink-0 inline-flex items-center justify-center gap-1.5 sporty-nd-dark transition-colors"
              >
                <span>Đăng ký giải ngay</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Primary Dynamic CTA + Secondary Conversion Buttons (100% Attribution Tracked) */}
          <div className="flex flex-wrap items-center gap-3">
            {isEntityClosed ? (
              <button
                type="button"
                onClick={() => handleNavigateCta(effectiveCtaUrl || '/events', '/events')}
                className="px-6 py-3.5 rounded-full bg-amber-400 hover:bg-amber-300 font-black text-sm border-0 cursor-pointer shadow-lg shadow-amber-400/20 inline-flex items-center gap-2 sporty-nd-dark transition-all"
              >
                <Zap className="w-4 h-4 fill-current" />
                <span>{effectiveCtaLabel || CLOSED_EVENT_DEFAULT_CTA_LABEL}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              effectiveCtaLabel && (
                <button
                  type="button"
                  onClick={() => handleNavigateCta(effectiveCtaUrl || bookingCtaPath, bookingCtaPath)}
                  className="px-6 py-3.5 rounded-full bg-emerald-500 hover:bg-emerald-400 font-black text-sm border-0 cursor-pointer shadow-lg shadow-emerald-500/25 inline-flex items-center gap-2 sporty-nd-dark transition-all"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>{effectiveCtaLabel}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )
            )}

            <button
              type="button"
              onClick={() => handleNavigateCta(bookingCtaPath, '/fields')}
              className="px-5 py-3.5 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/40 font-extrabold text-sm cursor-pointer inline-flex items-center gap-2 sporty-nd-emerald transition-all"
            >
              <Zap className="w-4 h-4" />
              <span>🏟️ Đặt sân {isSpecificSport ? sportType : 'thể thao'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleNavigateCta(matchmakingCtaPath, '/matchmaking')}
              className="px-5 py-3.5 rounded-full bg-white/10 hover:bg-white/15 border border-white/20 font-bold text-sm cursor-pointer inline-flex items-center gap-2 sporty-nd-white transition-all"
            >
              <Users className="w-4 h-4 text-emerald-300" />
              <span>🤝 Tìm kèo giao lưu {isSpecificSport ? sportType : ''}</span>
            </button>
          </div>
        </section>

        {/* Bottom 3 Related Articles Grid */}
        {related.length > 0 && (
          <section className="space-y-4 pt-4">
            <h3 className="text-lg sm:text-xl font-extrabold m-0 sporty-vi-heading sporty-nd-white">
              Bài viết cùng môn <span className="sporty-nd-emerald">{sportType}</span>
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {related.slice(0, 3).map((rel) => {
                const relKey = `${rel.id || rel.slug}_${rel.thumbnail_url || ''}`;
                const relResolved = resolveNewsThumbnailUrl(rel.thumbnail_url);
                const relCover =
                  !failedRelThumbs[relKey] && relResolved
                    ? relResolved
                    : resolveNewsCoverFallback(rel.sport_type);
                return (
                  <article
                    key={rel.id || rel.slug}
                    onClick={() => navigate(`/news/${encodeURIComponent(rel.slug)}`)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        navigate(`/news/${encodeURIComponent(rel.slug)}`);
                      }
                    }}
                    className="group rounded-2xl overflow-hidden bg-slate-950/85 border border-white/10 hover:border-emerald-400/45 cursor-pointer transition-all flex flex-col justify-between"
                  >
                    <div>
                      <div className="aspect-video overflow-hidden bg-slate-900">
                        <img
                          key={rel.thumbnail_url || rel.id || rel.slug}
                          src={relCover}
                          alt={rel.title}
                          loading="lazy"
                          onError={() => {
                            if (!rel.thumbnail_url) return;
                            setFailedRelThumbs((prev) =>
                              prev[relKey] ? prev : { ...prev, [relKey]: true }
                            );
                          }}
                          className="w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-500"
                        />
                      </div>
                      <div className="p-4 space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 text-[10px] font-extrabold uppercase sporty-nd-emerald">
                            {rel.sport_type || sportType}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-slate-900/80 border border-white/15 text-[10px] font-semibold sporty-nd-muted truncate max-w-[130px]">
                            {rel.category || 'Tạp chí SPORTY'}
                          </span>
                        </div>
                        <h4 className="text-sm font-extrabold leading-[1.36] line-clamp-2 py-0.5 m-0 sporty-vi-heading sporty-nd-white group-hover:text-emerald-300 transition-colors">
                          {rel.title}
                        </h4>
                      </div>
                    </div>
                    <div className="px-4 pb-3.5 text-[11px] font-semibold sporty-nd-muted truncate">
                      <span>{formatNewsRelativeTime(rel.published_at)}</span>
                      <span> • </span>
                      <span className="sporty-nd-emerald">{rel.reading_time_min || 2} phút đọc</span>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <style>{`
        .sporty-news-detail .sporty-vi-heading.line-clamp-2 {
          overflow: hidden;
          line-height: 1.36 !important;
          padding-top: 0.16rem;
          padding-bottom: 0.16rem;
        }
        .light-mode .sporty-news-detail .sporty-nd-white,
        .light-mode .sporty-news-detail .sporty-nd-white span:not([class*="sporty-nd-"]),
        .sporty-news-detail .sporty-nd-white { color: #ffffff !important; }
        .light-mode .sporty-news-detail .sporty-nd-body,
        .sporty-news-detail .sporty-nd-body { color: #e2e8f0 !important; }
        .light-mode .sporty-news-detail .sporty-nd-muted,
        .light-mode .sporty-news-detail .sporty-nd-muted span:not([class*="sporty-nd-"]),
        .sporty-news-detail .sporty-nd-muted { color: #cbd5e1 !important; }
        .light-mode .sporty-news-detail .sporty-nd-emerald,
        .light-mode .sporty-news-detail .sporty-nd-emerald span:not([class*="sporty-nd-"]),
        .sporty-news-detail .sporty-nd-emerald { color: #6ee7b7 !important; }
        .light-mode .sporty-news-detail .sporty-nd-amber,
        .light-mode .sporty-news-detail .sporty-nd-amber span:not([class*="sporty-nd-"]),
        .sporty-news-detail .sporty-nd-amber { color: #fcd34d !important; }
        .light-mode .sporty-news-detail .sporty-nd-indigo,
        .light-mode .sporty-news-detail .sporty-nd-indigo span:not([class*="sporty-nd-"]),
        .sporty-news-detail .sporty-nd-indigo { color: #a5b4fc !important; }
        .light-mode .sporty-news-detail .sporty-nd-dark,
        .light-mode .sporty-news-detail .sporty-nd-dark span:not([class*="sporty-nd-"]),
        .sporty-news-detail .sporty-nd-dark { color: #020617 !important; }
      `}</style>
    </article>
  );
};

export default SportsNewsDetail;
