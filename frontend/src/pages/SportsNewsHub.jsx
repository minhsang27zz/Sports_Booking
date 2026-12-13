import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import {
  Sparkles,
  Search,
  Clock,
  Eye,
  X,
  Newspaper,
  RefreshCw,
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';
import {
  DEFAULT_EDITORIAL_AUTHOR_LABEL,
  SPORT_FILTER_OPTIONS,
  EDITORIAL_CATEGORY_FILTERS,
  resolveNewsCoverFallback,
  resolveNewsThumbnailUrl,
  formatNewsRelativeTime,
  formatNewsDateTimeVN,
  readFavoriteSportsContext,
  parseSummaryBullets,
} from '../components/SportsNewsHomeSection';

const PAGE_SIZE = 24;

const SportsNewsHub = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [selectedSport, setSelectedSport] = useState(
    () => searchParams.get('sport') || 'ALL'
  );
  const [selectedCategory, setSelectedCategory] = useState(
    () => searchParams.get('category') || 'ALL'
  );
  const [searchInput, setSearchInput] = useState(() => searchParams.get('q') || '');
  const [debouncedQuery, setDebouncedQuery] = useState(() => (searchParams.get('q') || '').trim());

  const [articles, setArticles] = useState([]);
  const [total, setTotal] = useState(0);
  const [sportCounts, setSportCounts] = useState(null);
  const [categoryCounts, setCategoryCounts] = useState(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failedThumbs, setFailedThumbs] = useState({});
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const prev = document.title;
    document.title = 'Tạp Chí Thể Thao SPORTY';
    return () => {
      document.title = prev;
    };
  }, []);

  // Sync external route query changes (e.g., breadcrumb clicks from detail page)
  useEffect(() => {
    const urlSport = searchParams.get('sport') || 'ALL';
    const urlCategory = searchParams.get('category') || 'ALL';
    setSelectedSport((prev) => (prev === urlSport ? prev : urlSport));
    setSelectedCategory((prev) => (prev === urlCategory ? prev : urlCategory));
  }, [searchParams]);

  // 250ms debounced search input querying GET /api/news?q=...&sport=...&category=...
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const fetchArticles = useCallback(
    async ({ offset = 0, append = false } = {}) => {
      const seq = ++requestSeqRef.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const { token, favoriteSports } = readFavoriteSportsContext();
        const params = { limit: PAGE_SIZE, offset };
        if (selectedSport && selectedSport !== 'ALL') params.sport = selectedSport;
        if (selectedCategory && selectedCategory !== 'ALL') params.category = selectedCategory;
        if (debouncedQuery) params.q = debouncedQuery;
        if (favoriteSports) params.favoriteSports = favoriteSports;

        const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
        const res = await axios.get(`${API_BASE_URL}/api/news`, { params, headers });
        if (seq !== requestSeqRef.current) return;

        const list = Array.isArray(res.data?.items)
          ? res.data.items
          : Array.isArray(res.data?.data)
            ? res.data.data
            : [];
        setTotal(Number(res.data?.total ?? list.length));
        if (res.data?.sport_counts && typeof res.data.sport_counts === 'object') {
          setSportCounts(res.data.sport_counts);
        }
        if (res.data?.category_counts && typeof res.data.category_counts === 'object') {
          setCategoryCounts(res.data.category_counts);
        }
        setLastUpdatedAt(
          res.data?.last_published_at ||
            res.data?.last_synced_at ||
            list[0]?.published_at ||
            null
        );
        if (!append) setFailedThumbs({});
        setArticles((prev) => (append ? [...prev, ...list] : list));
      } catch {
        if (seq !== requestSeqRef.current) return;
        if (!append) {
          setArticles([]);
          setTotal(0);
        }
      } finally {
        if (seq === requestSeqRef.current) {
          if (append) setLoadingMore(false);
          else setLoading(false);
        }
      }
    },
    [selectedSport, selectedCategory, debouncedQuery]
  );

  useEffect(() => {
    fetchArticles({ offset: 0, append: false });
  }, [fetchArticles]);

  const handleSelectSport = (sportId) => {
    setSelectedSport(sportId);
    const next = new URLSearchParams(searchParams);
    if (sportId === 'ALL') next.delete('sport');
    else next.set('sport', sportId);
    setSearchParams(next, { replace: true });
  };

  const handleSelectCategory = (catId) => {
    setSelectedCategory(catId);
    const next = new URLSearchParams(searchParams);
    if (catId === 'ALL') next.delete('category');
    else next.set('category', catId);
    setSearchParams(next, { replace: true });
  };

  const totalAllSportsCount = useMemo(() => {
    if (!sportCounts) return null;
    return Object.values(sportCounts).reduce((sum, n) => sum + (Number(n) || 0), 0);
  }, [sportCounts]);

  const totalAllCategoriesCount = useMemo(() => {
    if (!categoryCounts) return null;
    return Object.values(categoryCounts).reduce((sum, n) => sum + (Number(n) || 0), 0);
  }, [categoryCounts]);

  const getCover = (art) => {
    const fallback = resolveNewsCoverFallback(art?.sport_type);
    const resolved = resolveNewsThumbnailUrl(art?.thumbnail_url);
    const key = `${art?.id || art?.slug}_${art?.thumbnail_url || ''}`;
    if (!resolved || failedThumbs[key]) return fallback;
    return resolved;
  };

  const hasMore = articles.length < total;
  const hasActiveFilters =
    selectedSport !== 'ALL' || selectedCategory !== 'ALL' || Boolean(searchInput.trim());

  return (
    <div className="min-h-screen bg-[#060b13] pt-28 pb-16 px-4 sm:px-6 lg:px-8 relative z-10 sporty-news-hub">
      <div className="max-w-7xl mx-auto space-y-7">
        {/* Magazine Header */}
        <div className="relative rounded-3xl overflow-hidden border border-white/10 bg-slate-950/85 backdrop-blur-xl p-6 sm:p-8 shadow-2xl">
          <div className="absolute -right-16 -top-16 w-72 h-72 bg-emerald-500/15 rounded-full blur-3xl pointer-events-none" />
          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
            <div className="space-y-2.5 max-w-3xl">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 backdrop-blur-md text-xs font-extrabold uppercase tracking-wider sporty-nh-emerald">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
                  <span>✨ TẠP CHÍ ĐỘC QUYỀN SPORTY</span>
                </span>
                {lastUpdatedAt && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-900/90 border border-white/15 text-xs font-bold sporty-nh-muted">
                    <Clock className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Cập nhật: {formatNewsDateTimeVN(lastUpdatedAt)}</span>
                  </span>
                )}
              </div>

              <h1 className="text-[26px] sm:text-[34px] lg:text-[38px] font-extrabold m-0 sporty-vi-heading sporty-nh-white">
                Tạp Chí Thể Thao <span className="sporty-nh-emerald">SPORTY</span>
              </h1>
              <p className="text-sm sm:text-base leading-relaxed m-0 sporty-nh-muted">
                Cẩm nang kỹ thuật, chiến thuật thi đấu, sự kiện giải phong trào và nhịp đập cộng đồng cho 5 bộ môn Bóng đá, Cầu lông, Pickleball, Tennis &amp; Bóng rổ.
              </p>
            </div>

            <button
              type="button"
              onClick={() => fetchArticles({ offset: 0, append: false })}
              className="self-start lg:self-center inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-white/15 text-xs font-bold cursor-pointer sporty-nh-white transition-colors"
            >
              <RefreshCw className={`w-4 h-4 text-emerald-400 ${loading ? 'animate-spin' : ''}`} />
              <span>Làm mới Tạp chí</span>
            </button>
          </div>
        </div>

        {/* Dual Filter Bar: Row 1 (5 Sports + counts + 250ms Search) + Row 2 (6 Magazine Categories + counts) */}
        <div className="rounded-3xl bg-slate-950/80 border border-white/10 p-4 sm:p-5 space-y-3.5">
          {/* Row 1: 5 Sports (with sport_counts) + Accent-Insensitive Search */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
            <div className="flex items-center gap-2 overflow-x-auto pb-1 lg:pb-0">
              {SPORT_FILTER_OPTIONS.map((sf) => {
                const active = selectedSport === sf.id;
                const count =
                  sf.id === 'ALL'
                    ? totalAllSportsCount
                    : sportCounts
                      ? Number(sportCounts[sf.id] ?? 0)
                      : null;
                return (
                  <button
                    key={sf.id}
                    type="button"
                    onClick={() => handleSelectSport(sf.id)}
                    className={`px-3.5 py-2 rounded-full text-xs sm:text-sm font-bold flex items-center gap-1.5 shrink-0 cursor-pointer border backdrop-blur-md transition-all ${
                      active
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50 shadow-md shadow-emerald-500/10 sporty-nh-emerald'
                        : 'bg-slate-900/80 border-white/10 hover:border-emerald-400/35 sporty-nh-muted'
                    }`}
                  >
                    <span>{sf.icon}</span>
                    <span>{sf.label}</span>
                    {count !== null && (
                      <span
                        className={`ml-0.5 px-1.5 py-0.5 rounded-full text-[10.5px] font-extrabold ${
                          active
                            ? 'bg-emerald-400/20 sporty-nh-emerald'
                            : 'bg-white/5 sporty-nh-muted'
                        }`}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="relative w-full lg:w-80 shrink-0">
              <Search className="w-4 h-4 text-emerald-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                aria-label="Tìm kiếm bài viết Tạp chí Thể thao SPORTY"
                placeholder="Tìm không dấu: pickleball, dink, giao bong..."
                className="w-full rounded-full bg-slate-900 border border-white/15 pl-10 pr-9 py-2.5 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-emerald-400/60"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  aria-label="Xóa tìm kiếm"
                  className="absolute right-3 top-1/2 -translate-y-1/2 bg-transparent border-0 text-slate-400 hover:text-white p-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Row 2: 6 Magazine Categories (with category_counts) */}
          <div className="flex items-center gap-2 overflow-x-auto pt-3 border-t border-white/10 pb-0.5">
            <button
              type="button"
              onClick={() => handleSelectCategory('ALL')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer border transition-all ${
                selectedCategory === 'ALL'
                  ? 'bg-cyan-500/15 border-cyan-400/50 sporty-nh-cyan'
                  : 'bg-slate-900/60 border-white/10 hover:border-cyan-400/35 sporty-nh-muted'
              }`}
            >
              <span>Tất cả chuyên mục</span>
              {totalAllCategoriesCount !== null && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                    selectedCategory === 'ALL'
                      ? 'bg-cyan-400/20 sporty-nh-cyan'
                      : 'bg-white/5 sporty-nh-muted'
                  }`}
                >
                  {totalAllCategoriesCount}
                </span>
              )}
            </button>
            {EDITORIAL_CATEGORY_FILTERS.map((cat) => {
              const active = selectedCategory === cat;
              const catCount = categoryCounts ? Number(categoryCounts[cat] ?? 0) : null;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => handleSelectCategory(cat)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer border transition-all ${
                    active
                      ? 'bg-cyan-500/15 border-cyan-400/50 sporty-nh-cyan'
                      : 'bg-slate-900/60 border-white/10 hover:border-cyan-400/35 sporty-nh-muted'
                  }`}
                >
                  <span>{cat}</span>
                  {catCount !== null && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                        active ? 'bg-cyan-400/20 sporty-nh-cyan' : 'bg-white/5 sporty-nh-muted'
                      }`}
                    >
                      {catCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Articles Grid */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div
                key={n}
                className="h-[360px] rounded-3xl bg-slate-900/70 border border-white/10 animate-pulse"
              />
            ))}
          </div>
        ) : articles.length === 0 ? (
          <div className="rounded-3xl bg-slate-950/80 border border-white/10 p-12 text-center space-y-3">
            <Newspaper className="w-12 h-12 text-slate-500 mx-auto" />
            <h3 className="text-lg font-extrabold m-0 sporty-vi-heading sporty-nh-white">
              Chưa tìm thấy bài viết phù hợp
            </h3>
            <p className="text-sm m-0 sporty-nh-muted">
              Hãy thử chọn lại bộ môn, chuyên mục khác hoặc xóa từ khóa tìm kiếm để xem toàn bộ Tạp chí SPORTY.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  handleSelectSport('ALL');
                  handleSelectCategory('ALL');
                  setSearchInput('');
                }}
                className="mt-2 px-5 py-2.5 rounded-full bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 font-extrabold text-xs cursor-pointer sporty-nh-emerald transition-colors"
              >
                Xem tất cả bài viết
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {articles.map((art) => {
                const bullet = parseSummaryBullets(art)[0] || '';
                const isLiveEvent = art.is_live_event === true;
                return (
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
                    className="group rounded-3xl overflow-hidden bg-slate-950/85 border border-white/10 hover:border-emerald-400/45 flex flex-col justify-between cursor-pointer transition-all duration-300 shadow-xl hover:-translate-y-1"
                  >
                    <div>
                      {/* Clean 16:9 WebP Cover */}
                      <div className="relative aspect-video overflow-hidden bg-slate-900">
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
                        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-transparent to-black/20" />

                        {/* Live Event badge ONLY when article.is_live_event === true */}
                        {isLiveEvent && (
                          <div className="absolute top-3 right-3">
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-400/50 backdrop-blur-md text-[10.5px] font-extrabold sporty-nh-amber shadow-lg">
                              🏆 Sự kiện đang diễn ra
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="p-5 space-y-2.5">
                        {/* Strictly max 2 primary frosted glass pills: Bộ môn + Chuyên mục */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 backdrop-blur-md text-[10.5px] font-extrabold uppercase sporty-nh-emerald">
                            {art.sport_type || 'Thể thao'}
                          </span>
                          <span className="px-2.5 py-0.5 rounded-full bg-slate-900/80 border border-white/15 backdrop-blur-md text-[10.5px] font-bold sporty-nh-white truncate max-w-[175px]">
                            {art.category || 'Cẩm nang kỹ thuật'}
                          </span>
                        </div>

                        <h2 className="text-base sm:text-[17px] font-extrabold leading-[1.36] line-clamp-2 py-0.5 m-0 sporty-vi-heading sporty-nh-white group-hover:text-emerald-300 transition-colors">
                          {art.title}
                        </h2>
                        {bullet && (
                          <p className="text-xs sm:text-[13px] leading-relaxed line-clamp-2 m-0 sporty-nh-muted">
                            {bullet}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="px-5 pb-4 pt-3 border-t border-white/5 flex items-center justify-between gap-2 text-[11.5px] font-semibold sporty-nh-muted">
                      <span className="truncate inline-flex items-center gap-1.5 min-w-0">
                        <span className="truncate font-extrabold sporty-nh-emerald">
                          ✨ {art.author_label || DEFAULT_EDITORIAL_AUTHOR_LABEL}
                        </span>
                        <span>•</span>
                        <span className="shrink-0">{formatNewsRelativeTime(art.published_at)}</span>
                      </span>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="inline-flex items-center gap-1 sporty-nh-emerald">
                          <Clock className="w-3 h-3" /> {art.reading_time_min || 2} phút
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Eye className="w-3 h-3" /> {art.view_count || 0}
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {hasMore && (
              <div className="text-center pt-4">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => fetchArticles({ offset: articles.length, append: true })}
                  className="px-7 py-3 rounded-full bg-slate-900 hover:bg-slate-800 border border-emerald-400/40 font-extrabold text-sm cursor-pointer sporty-nh-emerald transition-colors"
                >
                  {loadingMore
                    ? 'Đang tải thêm...'
                    : `Xem thêm bài viết (${articles.length}/${total})`}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      <style>{`
        .sporty-news-hub .sporty-vi-heading.line-clamp-2 {
          overflow: hidden;
          line-height: 1.36 !important;
          padding-top: 0.16rem;
          padding-bottom: 0.16rem;
        }
        .light-mode .sporty-news-hub .sporty-nh-white,
        .light-mode .sporty-news-hub .sporty-nh-white span:not([class*="sporty-nh-"]),
        .sporty-news-hub .sporty-nh-white { color: #ffffff !important; }
        .light-mode .sporty-news-hub .sporty-nh-muted,
        .light-mode .sporty-news-hub .sporty-nh-muted span:not([class*="sporty-nh-"]),
        .sporty-news-hub .sporty-nh-muted { color: #cbd5e1 !important; }
        .light-mode .sporty-news-hub .sporty-nh-emerald,
        .light-mode .sporty-news-hub .sporty-nh-emerald span:not([class*="sporty-nh-"]),
        .sporty-news-hub .sporty-nh-emerald { color: #6ee7b7 !important; }
        .light-mode .sporty-news-hub .sporty-nh-cyan,
        .light-mode .sporty-news-hub .sporty-nh-cyan span:not([class*="sporty-nh-"]),
        .sporty-news-hub .sporty-nh-cyan { color: #67e8f9 !important; }
        .light-mode .sporty-news-hub .sporty-nh-amber,
        .light-mode .sporty-news-hub .sporty-nh-amber span:not([class*="sporty-nh-"]),
        .sporty-news-hub .sporty-nh-amber { color: #fcd34d !important; }
        .light-mode .sporty-news-hub .sporty-nh-dark,
        .light-mode .sporty-news-hub .sporty-nh-dark span:not([class*="sporty-nh-"]),
        .sporty-news-hub .sporty-nh-dark { color: #020617 !important; }
      `}</style>
    </div>
  );
};

export default SportsNewsHub;
