import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Newspaper,
  Search,
  Filter,
  CheckCircle2,
  EyeOff,
  Pin,
  PinOff,
  Edit3,
  PenTool,
  Image as ImageIcon,
  Trash2,
  Eye,
  Clock,
  ShieldCheck,
  AlertTriangle,
  Loader2,
  Calendar,
  Sparkles,
} from 'lucide-react';
import { formatDateTime } from '../../../utils/dateTime';
import {
  SPORTS,
  EDITORIAL_CATEGORIES,
  SPORT_META,
  STATUS_META,
  ORIGIN_META,
  stripVietnameseAccents,
  resolveNewsCoverFallback,
  resolveNewsThumbnailUrl,
  formatRelativeTimeVN,
  parseApiTimestampMs,
} from './newsroomShared';

const STATUS_FILTER_ORDER = [
  'ALL',
  'PUBLISHED',
  'NEEDS_REVIEW',
  'SCHEDULED',
  'DRAFT',
  'ARCHIVED',
  'HIDDEN',
];

export default function NewsroomArticlesTab({
  articles = [],
  loading = false,
  statusFilter = 'ALL',
  onStatusFilterChange,
  busyArticleId = null,
  thumbVersionMap = {},
  onApprovePublish,
  onUnpublish,
  onTogglePin,
  onEditInWorkspace,
  onOpenEditor,
  onDeleteArticle,
  onRunBatchNow,
  runningBatch = false,
}) {
  const [sportFilter, setSportFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [originFilter, setOriginFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [failedThumbs, setFailedThumbs] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const confirmTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    };
  }, []);

  const statusCounts = useMemo(() => {
    const counts = {
      ALL: articles.length,
      PUBLISHED: 0,
      NEEDS_REVIEW: 0,
      SCHEDULED: 0,
      DRAFT: 0,
      ARCHIVED: 0,
      HIDDEN: 0,
    };
    for (const a of articles) {
      if (counts[a.status] !== undefined) counts[a.status] += 1;
    }
    return counts;
  }, [articles]);

  const filteredArticles = useMemo(() => {
    const q = stripVietnameseAccents(searchQuery);
    return articles
      .filter((a) => {
        if (statusFilter !== 'ALL' && a.status !== statusFilter) return false;
        if (sportFilter !== 'ALL' && a.sport_type !== sportFilter) return false;
        if (categoryFilter !== 'ALL' && a.category !== categoryFilter) return false;
        if (originFilter !== 'ALL' && a.origin_type !== originFilter) return false;
        if (q) {
          const hay = stripVietnameseAccents(
            `${a.title} ${a.sport_type} ${a.category} ${a.origin_type} ${a.author_label || ''} ${a.ai_model_used}`
          );
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
        return (parseApiTimestampMs(b.published_at) || 0) - (parseApiTimestampMs(a.published_at) || 0);
      });
  }, [articles, statusFilter, sportFilter, categoryFilter, originFilter, searchQuery]);

  const handleRequestDelete = (articleId) => {
    setConfirmDeleteId(articleId);
    if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteId((prev) => (prev === articleId ? null : prev));
    }, 5000);
  };

  return (
    <section className="rounded-2xl bg-[#0b121e] border border-slate-800/80 p-5 sm:p-6 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-100 sporty-vi-heading m-0 flex items-center gap-2">
            <Newspaper size={16} className="text-emerald-400 shrink-0" />
            <span>Bài viết tòa soạn ({filteredArticles.length})</span>
          </h3>
          <p className="text-xs text-slate-400 asn-muted mt-1 mb-0">
            Chọn bài để chỉnh sửa trực tiếp trong trình soạn thảo, đổi ảnh bìa 16:9, duyệt đăng hoặc gỡ ẩn.
          </p>
        </div>

        <div className="relative min-w-[260px]">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm tiêu đề, bộ môn, tác giả..."
            className="w-full rounded-lg bg-[#0f1726] border border-slate-800 focus:border-slate-600 pl-9 pr-3 py-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5 pt-3 border-t border-slate-800/80">
        <Filter size={13} className="text-slate-500 shrink-0 mr-1" />
        {STATUS_FILTER_ORDER.map((st) => {
          const active = statusFilter === st;
          const count = statusCounts[st] || 0;
          const label = st === 'ALL' ? 'Tất cả' : STATUS_META[st]?.label || st;
          return (
            <button
              key={st}
              type="button"
              onClick={() => onStatusFilterChange?.(st)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                active
                  ? st === 'NEEDS_REVIEW'
                    ? 'bg-amber-500/15 border-amber-500/35 text-amber-300 asn-amber'
                    : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300 asn-emerald'
                  : st === 'NEEDS_REVIEW' && count > 0
                    ? 'bg-amber-500/10 border-amber-500/25 text-amber-300 asn-amber'
                    : 'bg-[#0f1726] border-slate-800 text-slate-400 asn-muted hover:text-slate-200'
              }`}
            >
              {label} ({count})
            </button>
          );
        })}
      </div>

      {/* Sport + Category + Origin Dropdowns */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <select
          aria-label="Lọc theo bộ môn"
          value={sportFilter}
          onChange={(e) => setSportFilter(e.target.value)}
          className="rounded-lg bg-[#0f1726] border border-slate-800 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-slate-600"
        >
          <option value="ALL">🏅 Tất cả bộ môn</option>
          {SPORTS.map((sp) => (
            <option key={sp} value={sp}>{SPORT_META[sp]?.icon || '🏅'} {sp}</option>
          ))}
        </select>

        <select
          aria-label="Lọc theo chuyên mục"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded-lg bg-[#0f1726] border border-slate-800 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-slate-600"
        >
          <option value="ALL">📚 Tất cả chuyên mục</option>
          {EDITORIAL_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>{cat}</option>
          ))}
        </select>

        <select
          aria-label="Lọc theo nguồn sáng tác"
          value={originFilter}
          onChange={(e) => setOriginFilter(e.target.value)}
          className="rounded-lg bg-[#0f1726] border border-slate-800 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-slate-600"
        >
          <option value="ALL">✨ Tất cả nguồn sáng tác</option>
          {Object.entries(ORIGIN_META).map(([key, meta]) => (
            <option key={key} value={key}>{meta.label}</option>
          ))}
        </select>

        {(sportFilter !== 'ALL' || categoryFilter !== 'ALL' || originFilter !== 'ALL' || statusFilter !== 'ALL' || searchQuery) && (
          <button
            type="button"
            onClick={() => {
              setSportFilter('ALL');
              setCategoryFilter('ALL');
              setOriginFilter('ALL');
              onStatusFilterChange?.('ALL');
              setSearchQuery('');
            }}
            className="justify-self-start px-3 py-2 rounded-lg bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-xs font-medium text-slate-300 cursor-pointer"
          >
            Xóa bộ lọc
          </button>
        )}
      </div>

      {/* Articles List Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-800/80 bg-[#090f1a] [scrollbar-width:thin]">
        <table className="w-full text-left border-collapse min-w-[1040px] text-xs">
          <thead className="bg-[#0c1320] border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-400">
            <tr>
              <th className="py-3 px-3 w-[180px]">Bộ môn &amp; Chuyên mục</th>
              <th className="py-3 px-3">Bài viết, Ảnh bìa 16:9 &amp; Điểm QA</th>
              <th className="py-3 px-3 w-[135px]">Trạng thái</th>
              <th className="py-3 px-3 w-[95px]">Lượt đọc</th>
              <th className="py-3 px-3 w-[145px]">Thời gian</th>
              <th className="py-3 px-3 w-[320px] text-right">Thao tác</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {loading && articles.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-12 text-center text-[#94a3b8] asn-muted">
                  <Loader2 size={18} className="inline animate-spin text-emerald-400 mr-2" />
                  Đang tải danh sách bài viết Tòa soạn AI...
                </td>
              </tr>
            ) : filteredArticles.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-12 text-center space-y-3">
                  <div className="text-[#94a3b8] asn-muted">
                    {articles.length === 0 ? 'Chưa có bài viết nào trong hệ thống.' : 'Không có bài viết nào khớp bộ lọc.'}
                  </div>
                  {articles.length === 0 && (
                    <button
                      type="button"
                      disabled={runningBatch}
                      onClick={() => onRunBatchNow?.()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/55 text-emerald-200 asn-emerald text-xs font-extrabold cursor-pointer"
                    >
                      <Sparkles size={13} />
                      <span>⚡ AI Viết &amp; Tự Đăng Ngay</span>
                    </button>
                  )}
                </td>
              </tr>
            ) : (
              filteredArticles.map((article) => {
                const spMeta = SPORT_META[article.sport_type] || SPORT_META['Thể thao chung'];
                const stMeta = STATUS_META[article.status] || STATUS_META.PUBLISHED;
                const origMeta = ORIGIN_META[article.origin_type] || ORIGIN_META.AI_TOPIC;
                const isBusy = busyArticleId === article.id;
                const isConfirmingDel = confirmDeleteId === article.id;
                const isPublished = article.status === 'PUBLISHED';
                const canOpenPublic = isPublished || article.status === 'ARCHIVED';
                const thumbKey = `${article.id}_${article.thumbnail_url || ''}`;
                const thumbSrc = failedThumbs[thumbKey]
                  ? resolveNewsCoverFallback(article.sport_type)
                  : resolveNewsThumbnailUrl(article.thumbnail_url, article.sport_type, thumbVersionMap[article.id] || 0);

                return (
                  <tr
                    key={article.id}
                    className={`transition-colors ${
                      article.status === 'NEEDS_REVIEW'
                        ? 'bg-amber-500/[0.06] hover:bg-amber-500/[0.11]'
                        : article.is_pinned
                          ? 'bg-emerald-500/[0.04] hover:bg-emerald-500/[0.08]'
                          : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    {/* Max 2 primary pills: Sport + Category, plus pin marker */}
                    <td className="py-3 px-3 align-top">
                      <div className="flex flex-col items-start gap-1.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-bold ${spMeta.badge}`}>
                          <span>{spMeta.icon}</span>
                          <span>{article.sport_type}</span>
                        </span>
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700/90 text-[10px] font-bold text-slate-200">
                          {article.category}
                        </span>
                        {article.is_pinned && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/55 text-[10px] font-extrabold text-amber-300 asn-amber">
                            <ShieldCheck size={10} />
                            <span>📌 Đang ghim</span>
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Cover + Title + Origin + Quality + Highlighted Warnings when NEEDS_REVIEW */}
                    <td className="py-3 px-3 align-top">
                      <div className="flex items-start gap-3">
                        <img
                          key={`${article.thumbnail_url || article.id}_${thumbVersionMap[article.id] || 0}`}
                          src={thumbSrc}
                          alt={article.title}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={() => {
                            if (!article.thumbnail_url) return;
                            setFailedThumbs((prev) => (prev[thumbKey] ? prev : { ...prev, [thumbKey]: true }));
                          }}
                          className="w-24 aspect-video rounded-lg object-cover border border-slate-700/90 shrink-0 bg-slate-900"
                        />
                        <div className="min-w-0 space-y-1.5 flex-1">
                          <div className="font-extrabold text-[#f8fafc] sporty-vi-heading text-[13.5px] leading-snug line-clamp-2">
                            {canOpenPublic && article.slug ? (
                              <a
                                href={`/news/${encodeURIComponent(article.slug)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:text-emerald-300 transition-colors"
                              >
                                {article.title}
                              </a>
                            ) : (
                              <button
                                type="button"
                                onClick={() => (onEditInWorkspace ? onEditInWorkspace(article) : onOpenEditor?.(article))}
                                className="text-left hover:text-emerald-300 transition-colors cursor-pointer bg-transparent border-0 p-0 font-extrabold text-[#f8fafc] sporty-vi-heading"
                              >
                                {article.title}
                              </button>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                            <span className={`px-1.5 py-0.2 rounded border text-[10px] font-extrabold ${origMeta.badgeClass}`}>
                              {origMeta.label}
                            </span>
                            {article.quality_score !== null && (
                              <span className={`px-1.5 py-0.2 rounded font-mono text-[10px] font-extrabold border ${article.quality_score >= 85 ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-300 asn-emerald' : 'bg-amber-500/15 border-amber-400/45 text-amber-300 asn-amber'}`}>
                                🎯 {article.quality_score}/100
                              </span>
                            )}
                            {article.cover_template && (
                              <span className="font-mono text-[10px] text-slate-400 asn-muted">
                                • {article.cover_template}
                              </span>
                            )}
                          </div>

                          {/* Highlighted quality_warnings under title when NEEDS_REVIEW */}
                          {article.status === 'NEEDS_REVIEW' && article.quality_warnings?.length > 0 && (
                            <div className="rounded-lg bg-amber-500/12 border border-amber-400/45 px-2.5 py-1.5 space-y-0.5">
                              {article.quality_warnings.map((w, i) => (
                                <div key={i} className="flex items-start gap-1 text-[10.5px] text-amber-200 asn-amber">
                                  <AlertTriangle size={11} className="text-amber-400 shrink-0 mt-0.5" />
                                  <span>{w}</span>
                                </div>
                              ))}
                            </div>
                          )}

                          {(article.scheduled_publish_at || article.expires_at) && (
                            <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono">
                              {article.scheduled_publish_at && article.status === 'SCHEDULED' && (
                                <span className="inline-flex items-center gap-1 text-cyan-300 asn-cyan">
                                  <Calendar size={10} /> Hẹn đăng: {formatDateTime(article.scheduled_publish_at)}
                                </span>
                              )}
                              {article.expires_at && (
                                <span className="inline-flex items-center gap-1 text-amber-200/80 asn-amber">
                                  <Clock size={10} /> Hết hạn: {formatDateTime(article.expires_at)}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-3 align-top">
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10.5px] font-extrabold ${stMeta.badgeClass}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${stMeta.dotClass}`} />
                        <span>{stMeta.label}</span>
                      </span>
                    </td>

                    <td className="py-3 px-3 align-top">
                      <div className="inline-flex items-center gap-1 font-mono font-bold text-slate-200">
                        <Eye size={12} className="text-cyan-400" />
                        <span>{article.view_count.toLocaleString('vi-VN')}</span>
                      </div>
                      <div className="text-[10px] text-[#94a3b8] asn-muted mt-0.5">
                        {article.reading_time_min} phút đọc
                      </div>
                    </td>

                    <td className="py-3 px-3 align-top">
                      <div className="font-semibold text-slate-200" title={formatDateTime(article.published_at)}>
                        {formatRelativeTimeVN(article.published_at)}
                      </div>
                      <div className="text-[10px] font-mono text-[#94a3b8] asn-muted mt-0.5">
                        {formatDateTime(article.published_at)}
                      </div>
                    </td>

                    {/* 1-Click Actions */}
                    <td className="py-3 px-3 align-top text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {onEditInWorkspace && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onEditInWorkspace(article)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold border bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/55 text-emerald-200 asn-emerald cursor-pointer disabled:opacity-50"
                          >
                            <PenTool size={12} />
                            <span>✍️ Biên tập</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onOpenEditor?.(article)}
                          title="Mở cửa sổ sửa nhanh & đổi 6 mẫu bìa WebP"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border bg-indigo-500/15 hover:bg-indigo-500/25 border-indigo-400/50 text-indigo-200 asn-indigo cursor-pointer disabled:opacity-50"
                        >
                          {onEditInWorkspace ? <ImageIcon size={12} /> : <Edit3 size={12} />}
                          <span>{onEditInWorkspace ? '🖼️ Đổi bìa' : '✏️ Biên tập / Đổi bìa'}</span>
                        </button>

                        {!isPublished && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onApprovePublish?.(article)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold border bg-emerald-500/20 hover:bg-emerald-500/30 border-emerald-400/65 text-emerald-200 asn-emerald cursor-pointer disabled:opacity-50"
                          >
                            <CheckCircle2 size={12} />
                            <span>✅ Duyệt đăng ngay</span>
                          </button>
                        )}

                        {isPublished && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onUnpublish?.(article)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border bg-rose-500/15 hover:bg-rose-500/25 border-rose-400/50 text-rose-200 asn-rose cursor-pointer disabled:opacity-50"
                          >
                            <EyeOff size={12} />
                            <span>🙈 Gỡ nóng</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onTogglePin?.(article)}
                          className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer disabled:opacity-50 ${
                            article.is_pinned
                              ? 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-400/60 text-amber-200 asn-amber'
                              : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-200'
                          }`}
                        >
                          {article.is_pinned ? <PinOff size={12} /> : <Pin size={12} />}
                          <span>{article.is_pinned ? 'Bỏ ghim' : '📌 Ghim'}</span>
                        </button>

                        {isConfirmingDel ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                onDeleteArticle?.(article);
                              }}
                              className="px-2 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-[11px] font-extrabold cursor-pointer"
                            >
                              Xóa luôn
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-1.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-bold cursor-pointer"
                            >
                              Hủy
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleRequestDelete(article.id)}
                            title="Xóa bài viết"
                            className="inline-flex items-center px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-500/45 text-rose-300 asn-rose cursor-pointer disabled:opacity-50"
                          >
                            {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
