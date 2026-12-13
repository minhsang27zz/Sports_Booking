import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Sparkles, Clock, ArrowRight, Newspaper } from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';

export const DEFAULT_EDITORIAL_AUTHOR_LABEL = 'Ban Biên Tập SPORTY';

export const SPORT_FILTER_OPTIONS = [
  { id: 'ALL', label: 'Tất cả', icon: '🏟️' },
  { id: 'Bóng đá', label: 'Bóng đá', icon: '⚽' },
  { id: 'Cầu lông', label: 'Cầu lông', icon: '🏸' },
  { id: 'Pickleball', label: 'Pickleball', icon: '🏓' },
  { id: 'Tennis', label: 'Tennis', icon: '🎾' },
  { id: 'Bóng rổ', label: 'Bóng rổ', icon: '🏀' },
];

export const EDITORIAL_CATEGORY_FILTERS = [
  'Sự kiện SPORTY',
  'Cẩm nang kỹ thuật',
  'Chiến thuật & Luật chơi',
  'Dụng cụ & Sân bãi',
  'Dinh dưỡng & Thể lực',
  'Nhịp đập cộng đồng',
];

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

/**
 * Resolve internal magazine cover URL strictly through API_BASE_URL / local assets.
 * Rejects external domains and unsafe URI schemes (0% external domains).
 */
export function resolveNewsThumbnailUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return null;
  if (/^(https?:)?\/\//i.test(url) || /^(data|javascript|vbscript):/i.test(url)) {
    return null;
  }
  if (url.startsWith('/api/') || url.startsWith('/uploads/')) {
    return `${API_BASE_URL}${url}`;
  }
  if (url.startsWith('/')) {
    return url;
  }
  return `${API_BASE_URL}/${url}`;
}

/**
 * Sanitize CTA target strictly to internal SPA routes (leading `/`, never external URLs).
 */
export function resolveSafeInternalCtaUrl(rawUrl, fallback = '/fields') {
  const url = String(rawUrl || '').trim();
  if (!url || !url.startsWith('/') || url.startsWith('//')) {
    return fallback;
  }
  return url;
}

export function isEventArticleActive(article) {
  if (typeof article?.is_live_event === 'boolean') {
    return article.is_live_event === true;
  }
  const origin = String(article?.origin_type || '').trim().toUpperCase();
  if (origin !== 'AI_EVENT' && origin !== 'AI_EVENT_BRIEF') return false;
  if (String(article?.status || 'PUBLISHED').trim().toUpperCase() !== 'PUBLISHED') return false;
  if (!article?.expires_at) return true;
  const text = String(article.expires_at).trim().replace(' ', 'T');
  const candidate = /(Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}+07:00`;
  const ms = Date.parse(candidate);
  return Number.isNaN(ms) ? true : ms > Date.now();
}

export function formatNewsRelativeTime(raw) {
  if (!raw) return 'Vừa xuất bản';
  const text = String(raw).trim().replace(' ', 'T');
  const candidate = /(Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}+07:00`;
  const ms = Date.parse(candidate);
  if (Number.isNaN(ms)) return 'Mới đây';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Vừa xong';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} phút trước`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} giờ trước`;
  const days = Math.floor(diffSec / 86400);
  if (days <= 7) return `${days} ngày trước`;
  return new Date(ms).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

export function formatNewsDateTimeVN(raw, { includeYear = false } = {}) {
  if (!raw) return '';
  const text = String(raw).trim().replace(' ', 'T');
  const candidate = /(Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}+07:00`;
  const d = new Date(candidate);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    ...(includeYear ? { year: 'numeric' } : {}),
  });
}

export function readFavoriteSportsContext() {
  try {
    const token = (localStorage.getItem('token') || '').trim();
    const rawUser = localStorage.getItem('user');
    const user = rawUser ? JSON.parse(rawUser) : null;
    const rawFav = user?.favorite_sports ?? user?.favoriteSports ?? '';
    const favoriteSports = Array.isArray(rawFav)
      ? rawFav.map((s) => String(s).trim()).filter(Boolean).join(',')
      : String(rawFav || '').trim();
    return { token, favoriteSports };
  } catch {
    return { token: '', favoriteSports: '' };
  }
}

export function parseSummaryBullets(article) {
  const raw = article?.summary_bullets ?? article?.summaryBullets ?? article?.summary_bullets_json;
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      // ignore malformed JSON
    }
  }
  return [];
}

function parseTimestampMs(raw) {
  if (!raw) return 0;
  const text = String(raw).trim().replace(' ', 'T');
  const candidate = /(Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}+07:00`;
  const ms = Date.parse(candidate);
  return Number.isNaN(ms) ? 0 : ms;
}

const SportsNewsHomeSection = () => {
  const navigate = useNavigate();
  const [selectedSport, setSelectedSport] = useState('ALL');
  const [articles, setArticles] = useState([]);
  const [hasAnyNews, setHasAnyNews] = useState(true);
  const [loading, setLoading] = useState(true);
  const [failedThumbs, setFailedThumbs] = useState({});

  const fetchNews = useCallback(async (sportFilter) => {
    setLoading(true);
    try {
      const { token, favoriteSports } = readFavoriteSportsContext();
      const params = { limit: 4 };
      if (sportFilter && sportFilter !== 'ALL') {
        params.sport = sportFilter;
      }
      if (favoriteSports) {
        params.favoriteSports = favoriteSports;
      }
      const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
      const res = await axios.get(`${API_BASE_URL}/api/news`, { params, headers });
      const items = Array.isArray(res.data?.items)
        ? res.data.items
        : Array.isArray(res.data?.data)
          ? res.data.data
          : [];
      const publishedItems = items.filter(
        (it) => !it?.status || String(it.status).toUpperCase() === 'PUBLISHED'
      );
      setArticles(publishedItems);
      setFailedThumbs({});
      if (sportFilter === 'ALL') {
        const totalCount = Number(res.data?.total ?? publishedItems.length);
        setHasAnyNews(publishedItems.length > 0 && totalCount > 0);
      }
    } catch {
      if (sportFilter === 'ALL') {
        setHasAnyNews(false);
      }
      setArticles([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchNews(selectedSport);
  }, [selectedSport, fetchNews]);

  useEffect(() => {
    const onRefresh = () => fetchNews(selectedSport);
    window.addEventListener('sporty:auth-changed', onRefresh);
    window.addEventListener('sporty:preferences-updated', onRefresh);
    return () => {
      window.removeEventListener('sporty:auth-changed', onRefresh);
      window.removeEventListener('sporty:preferences-updated', onRefresh);
    };
  }, [selectedSport, fetchNews]);

  // Prioritize latest pinned article for the large featured card on the left
  const { featured, sideArticles } = useMemo(() => {
    if (!articles.length) return { featured: null, sideArticles: [] };
    const pinnedCandidates = articles.filter((a) => Boolean(a?.is_pinned));
    let lead = articles[0];
    if (pinnedCandidates.length > 0) {
      lead = [...pinnedCandidates].sort(
        (a, b) => parseTimestampMs(b.published_at) - parseTimestampMs(a.published_at)
      )[0];
    }
    const rest = articles.filter((a) => a !== lead).slice(0, 3);
    return { featured: lead, sideArticles: rest };
  }, [articles]);

  if (!loading && selectedSport === 'ALL' && !hasAnyNews && articles.length === 0) {
    return null;
  }

  const getCover = (art) => {
    const fallback = resolveNewsCoverFallback(art?.sport_type);
    const resolved = resolveNewsThumbnailUrl(art?.thumbnail_url);
    const key = `${art?.id || art?.slug}_${art?.thumbnail_url || ''}`;
    if (!resolved || failedThumbs[key]) return fallback;
    return resolved;
  };

  const featuredBullet = featured ? parseSummaryBullets(featured)[0] : '';

  return (
    <section
      aria-label="Tạp Chí và Tin Tức Thể Thao SPORTY"
      className="w-full bg-[#060b13] border-t border-white/5 sporty-news-scope"
    >
      <div className="max-w-7xl mx-auto px-6 py-16">
        {/* Section Header */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-5 mb-7">
          <div className="space-y-2.5">
            <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 backdrop-blur-md text-xs font-extrabold uppercase tracking-wider sporty-news-emerald">
              <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
              <span>✨ TẠP CHÍ ĐỘC QUYỀN SPORTY</span>
            </span>
            <h2 className="text-[24px] sm:text-[30px] lg:text-[36px] font-extrabold m-0 sporty-vi-heading sporty-news-white">
              Tạp Chí &amp; Tin Tức <span className="sporty-news-emerald">Thể Thao</span>
            </h2>
          </div>

          <Link
            to="/news"
            className="inline-flex items-center gap-1.5 text-sm font-extrabold no-underline self-start lg:self-end sporty-news-emerald hover:underline"
          >
            <span>Xem toàn bộ Tạp chí</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>

        {/* Sport Quick Filter Pills (Tất cả + 5 sports) */}
        <div className="flex items-center gap-2 overflow-x-auto pb-2 mb-7">
          {SPORT_FILTER_OPTIONS.map((tab) => {
            const active = selectedSport === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSelectedSport(tab.id)}
                className={`px-4 py-2 rounded-full text-xs sm:text-sm font-bold shrink-0 cursor-pointer border backdrop-blur-md transition-all ${
                  active
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/45 shadow-lg shadow-emerald-500/10 sporty-news-emerald'
                    : 'bg-slate-900/75 border-white/10 hover:border-emerald-400/35 sporty-news-muted'
                }`}
              >
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Asymmetric Magazine Layout: 1 Large Featured Left + 3 Compact Horizontal Right */}
        {loading ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 aspect-video min-h-[380px] rounded-3xl bg-slate-900/70 border border-white/10 animate-pulse" />
            <div className="lg:col-span-5 flex flex-col gap-4">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-[124px] rounded-2xl bg-slate-900/70 border border-white/10 animate-pulse"
                />
              ))}
            </div>
          </div>
        ) : !featured ? (
          <div className="rounded-3xl bg-slate-900/60 border border-white/10 p-10 text-center space-y-2">
            <Newspaper className="w-10 h-10 text-slate-500 mx-auto" />
            <p className="text-sm m-0 sporty-news-muted">
              Chưa có bài viết mới cho bộ môn <strong className="sporty-news-white">{selectedSport}</strong>. Hãy chọn Tất cả hoặc ghé Tạp Chí Thể Thao SPORTY!
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            {/* Left Large Featured Spotlight Card (Prioritizing latest is_pinned) */}
            <article
              onClick={() => navigate(`/news/${encodeURIComponent(featured.slug)}`)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  navigate(`/news/${encodeURIComponent(featured.slug)}`);
                }
              }}
              className="lg:col-span-7 group relative rounded-3xl overflow-hidden border border-white/10 hover:border-emerald-400/45 bg-slate-950 aspect-video lg:aspect-auto min-h-[370px] sm:min-h-[430px] flex flex-col justify-end cursor-pointer transition-all duration-300 shadow-2xl"
            >
              <img
                key={featured.thumbnail_url || featured.id || featured.slug}
                src={getCover(featured)}
                alt={featured.title}
                onError={() => {
                  if (!featured.thumbnail_url) return;
                  const k = `${featured.id || featured.slug}_${featured.thumbnail_url}`;
                  setFailedThumbs((prev) => (prev[k] ? prev : { ...prev, [k]: true }));
                }}
                className="absolute inset-0 w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-700"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/80 to-slate-950/20" />

              <div className="relative z-10 p-6 sm:p-7 space-y-3">
                {/* Strictly max 2 frosted glass pills: Bộ môn + Chuyên mục */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 backdrop-blur-md text-[11px] font-extrabold uppercase sporty-news-emerald">
                    {featured.sport_type || 'Thể thao'}
                  </span>
                  <span className="px-3 py-1 rounded-full bg-slate-900/70 text-slate-200 border border-white/15 backdrop-blur-md text-[11px] font-bold sporty-news-white">
                    {featured.category || 'Cẩm nang kỹ thuật'}
                  </span>
                </div>

                <h3 className="text-[20px] sm:text-[24px] lg:text-[26px] font-extrabold leading-[1.36] line-clamp-2 py-0.5 m-0 sporty-vi-heading sporty-news-white group-hover:text-emerald-300 transition-colors">
                  {featured.title}
                </h3>

                {featuredBullet && (
                  <p className="text-xs sm:text-sm leading-relaxed line-clamp-2 m-0 sporty-news-muted">
                    {featuredBullet}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2.5 text-xs font-semibold pt-1 sporty-news-muted">
                  <span className="font-extrabold sporty-news-emerald">
                    ✨ {featured.author_label || DEFAULT_EDITORIAL_AUTHOR_LABEL}
                  </span>
                  <span>•</span>
                  <span>{formatNewsRelativeTime(featured.published_at)}</span>
                  <span>•</span>
                  <span className="inline-flex items-center gap-1 sporty-news-emerald">
                    <Clock className="w-3.5 h-3.5" /> {featured.reading_time_min || 2} phút đọc
                  </span>
                </div>
              </div>
            </article>

            {/* Right Stack: 3 Compact Horizontal Cards (16:9 WebP + max 2 frosted pills) */}
            <div className="lg:col-span-5 flex flex-col gap-4">
              {sideArticles.map((art) => (
                <article
                  key={art.id || art.slug}
                  onClick={() => navigate(`/news/${encodeURIComponent(art.slug)}`)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(`/news/${encodeURIComponent(art.slug)}`);
                    }
                  }}
                  className="group flex-1 rounded-2xl overflow-hidden bg-slate-900/75 hover:bg-slate-900 border border-white/10 hover:border-emerald-400/45 p-3.5 flex items-center gap-3.5 cursor-pointer transition-all duration-200 shadow-lg"
                >
                  <div className="w-32 sm:w-40 aspect-video rounded-xl overflow-hidden bg-slate-950 shrink-0 border border-white/5">
                    <img
                      key={art.thumbnail_url || art.id || art.slug}
                      src={getCover(art)}
                      alt={art.title}
                      loading="lazy"
                      onError={() => {
                        if (!art.thumbnail_url) return;
                        const k = `${art.id || art.slug}_${art.thumbnail_url}`;
                        setFailedThumbs((prev) => (prev[k] ? prev : { ...prev, [k]: true }));
                      }}
                      className="w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-500"
                    />
                  </div>

                  <div className="flex-1 min-w-0 space-y-1.5">
                    {/* Strictly max 2 frosted glass pills: Bộ môn + Chuyên mục */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 backdrop-blur-md text-[10.5px] font-extrabold uppercase sporty-news-emerald">
                        {art.sport_type || 'Thể thao'}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-950/70 border border-white/15 backdrop-blur-md text-[10px] font-semibold sporty-news-muted truncate max-w-[140px]">
                        {art.category || 'Cẩm nang kỹ thuật'}
                      </span>
                    </div>

                    <h3 className="text-sm sm:text-[15px] font-extrabold leading-[1.36] line-clamp-2 py-0.5 m-0 sporty-vi-heading sporty-news-white group-hover:text-emerald-300 transition-colors">
                      {art.title}
                    </h3>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold sporty-news-muted">
                      <span className="font-bold sporty-news-emerald truncate max-w-[145px]">
                        ✨ {art.author_label || DEFAULT_EDITORIAL_AUTHOR_LABEL}
                      </span>
                      <span>•</span>
                      <span className="shrink-0">{formatNewsRelativeTime(art.published_at)}</span>
                      <span>•</span>
                      <span className="shrink-0 sporty-news-emerald">
                        {art.reading_time_min || 2} phút đọc
                      </span>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}
      </div>

      <style>{`
        .sporty-news-scope .sporty-vi-heading.line-clamp-2 {
          overflow: hidden;
          line-height: 1.36 !important;
          padding-top: 0.16rem;
          padding-bottom: 0.16rem;
        }
        .light-mode .sporty-news-scope .sporty-news-white,
        .light-mode .sporty-news-scope .sporty-news-white span:not([class*="sporty-news-"]),
        .sporty-news-scope .sporty-news-white { color: #ffffff !important; }
        .light-mode .sporty-news-scope .sporty-news-muted,
        .light-mode .sporty-news-scope .sporty-news-muted span:not([class*="sporty-news-"]),
        .sporty-news-scope .sporty-news-muted { color: #cbd5e1 !important; }
        .light-mode .sporty-news-scope .sporty-news-emerald,
        .light-mode .sporty-news-scope .sporty-news-emerald span:not([class*="sporty-news-"]),
        .sporty-news-scope .sporty-news-emerald { color: #6ee7b7 !important; }
        .light-mode .sporty-news-scope .sporty-news-amber,
        .light-mode .sporty-news-scope .sporty-news-amber span:not([class*="sporty-news-"]),
        .sporty-news-scope .sporty-news-amber { color: #fcd34d !important; }
        .light-mode .sporty-news-scope .sporty-news-dark,
        .light-mode .sporty-news-scope .sporty-news-dark span:not([class*="sporty-news-"]),
        .sporty-news-scope .sporty-news-dark { color: #020617 !important; }
      `}</style>
    </section>
  );
};

export default SportsNewsHomeSection;
