import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Search,
  Newspaper,
  Globe,
  Clock,
  Lightbulb,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  Sparkles,
  User,
  Monitor,
  Smartphone,
} from 'lucide-react';
import {
  SPORT_META,
  DEFAULT_AUTHOR_LABEL,
  resolveNewsThumbnailUrl,
  resolveNewsCoverFallback,
  slugifyVietnamese,
  countDraftWords,
} from './newsroomShared';

function renderSafeInlineTokens(text) {
  const tokens = String(text || '').split(/(\*\*[^*]+\*\*|\*[^*]+\*|__[^_]+__|~~[^~]+~~|\[[^\]]+\]\(\/[^)]+\))/g);
  return tokens.map((tok, idx) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return <strong key={idx} className="font-bold text-[#f8fafc]">{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
      return <em key={idx} className="italic text-slate-200">{tok.slice(1, -1)}</em>;
    }
    if (tok.startsWith('__') && tok.endsWith('__') && tok.length > 4) {
      return <u key={idx} className="underline underline-offset-2">{tok.slice(2, -2)}</u>;
    }
    if (tok.startsWith('~~') && tok.endsWith('~~') && tok.length > 4) {
      return <s key={idx} className="line-through text-slate-400">{tok.slice(2, -2)}</s>;
    }
    const linkM = tok.match(/^\[([^\]]+)\]\((\/[^)]+)\)$/);
    if (linkM) {
      return (
        <span key={idx} className="text-emerald-300 asn-emerald underline underline-offset-2 font-semibold">
          {linkM[1]}
        </span>
      );
    }
    return <React.Fragment key={idx}>{tok}</React.Fragment>;
  });
}

function renderRichSectionBody(bodyText) {
  const raw = String(bodyText || '').trim();
  if (!raw) return null;
  const blocks = raw.split(/\n{2,}/);

  return blocks.map((block, bIdx) => {
    const trimmed = block.trim();
    if (!trimmed) return null;

    // Image block
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const alt = imgMatch[1] || 'Hình ảnh minh họa SPORTY';
      const src = imgMatch[2].trim();
      if (src.startsWith('/')) {
        return (
          <figure key={bIdx} className="my-3 rounded-xl overflow-hidden border border-slate-800 bg-slate-950/70">
            <img
              src={resolveNewsThumbnailUrl(src)}
              alt={alt}
              referrerPolicy="no-referrer"
              className="w-full max-h-80 object-cover"
            />
            <figcaption className="px-3 py-2 text-[11px] text-[#94a3b8] asn-muted italic">
              {alt}
            </figcaption>
          </figure>
        );
      }
    }

    // H3 subheading
    if (trimmed.startsWith('### ')) {
      return (
        <h4 key={bIdx} className="text-sm font-extrabold text-emerald-300 asn-emerald sporty-vi-heading mt-3 mb-1">
          {trimmed.replace(/^###\s+/, '')}
        </h4>
      );
    }

    // Blockquote
    if (trimmed.startsWith('> ')) {
      return (
        <blockquote
          key={bIdx}
          className="my-2 border-l-3 border-emerald-400 bg-emerald-500/10 rounded-r-xl px-4 py-2.5 text-sm italic text-slate-200"
        >
          {renderSafeInlineTokens(trimmed.replace(/^>\s?/gm, ''))}
        </blockquote>
      );
    }

    // Bullet list
    const lines = trimmed.split(/\r?\n/);
    if (lines.every((l) => /^[-*•]\s+/.test(l.trim()))) {
      return (
        <ul key={bIdx} className="my-2 pl-5 space-y-1.5 text-sm text-slate-200 list-disc">
          {lines.map((l, lIdx) => (
            <li key={lIdx} className="leading-relaxed">
              {renderSafeInlineTokens(l.trim().replace(/^[-*•]\s+/, ''))}
            </li>
          ))}
        </ul>
      );
    }

    // Simple markdown table
    if (lines.length >= 2 && lines[0].includes('|') && lines[1].includes('---')) {
      const parseRow = (r) =>
        r
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(lines[0]);
      const dataRows = lines.slice(2).map(parseRow);
      return (
        <div key={bIdx} className="my-3 overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-900/90 text-emerald-300 asn-emerald">
              <tr>
                {headers.map((h, i) => (
                  <th key={i} className="px-3 py-2 font-extrabold border-b border-slate-800">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {dataRows.map((row, rIdx) => (
                <tr key={rIdx} className="bg-[#090f1d]/70">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-3 py-2 text-slate-200">
                      {renderSafeInlineTokens(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    return (
      <p key={bIdx} className="text-[14px] leading-7 text-slate-200 whitespace-pre-line m-0">
        {renderSafeInlineTokens(trimmed)}
      </p>
    );
  });
}

export default function NewsroomPreviewModal({
  open,
  draft,
  audit,
  coverCacheBust = 0,
  onClose,
}) {
  const [activeView, setActiveView] = useState('serp');
  const [serpDevice, setSerpDevice] = useState('desktop'); // 'desktop' | 'mobile'
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [draft?.thumbnail_url, coverCacheBust]);

  useEffect(() => {
    if (!open) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const wordCount = useMemo(() => countDraftWords(draft), [draft]);
  const readingMinutes = Math.max(1, Math.round(wordCount / 210));

  if (!open || !draft || typeof document === 'undefined') return null;

  const spMeta = SPORT_META[draft.sport_type] || SPORT_META['Thể thao chung'];
  const coverSrc = imgError
    ? resolveNewsCoverFallback(draft.sport_type)
    : resolveNewsThumbnailUrl(draft.thumbnail_url, draft.sport_type, coverCacheBust);

  const cleanBullets = (draft.summary_bullets || []).map((b) => String(b || '').trim()).filter(Boolean);
  const cleanSections = (draft.sections || []).filter(
    (s) => String(s?.heading || '').trim() || String(s?.body || '').trim()
  );

  const fallbackSlug = slugifyVietnamese(draft.title || 'bai-viet-sporty') || 'bai-viet-sporty';
  const rawTitle = draft.title?.trim() || '(Chưa nhập tiêu đề bài báo)';
  const serpTitle = audit?.serp_preview?.title || rawTitle;
  const serpSlugUrl =
    audit?.serp_preview?.slug_url ||
    audit?.serp_preview?.url ||
    `https://sporty.vn/news/${fallbackSlug}`;
  const serpMetaDesc =
    audit?.serp_preview?.meta_description ||
    audit?.serp_preview?.description ||
    cleanBullets[0] ||
    cleanSections[0]?.body?.slice(0, 158) ||
    'Cập nhật tin tức, sự kiện và cẩm nang thể thao độc quyền từ Ban Biên Tập SPORTY.';

  const titleLen = audit?.serp_preview?.title_length ?? rawTitle.length;
  const metaLen = audit?.serp_preview?.meta_length ?? serpMetaDesc.length;
  const isTitleTruncated =
    audit?.serp_preview?.is_title_truncated !== undefined
      ? Boolean(audit.serp_preview.is_title_truncated)
      : titleLen > 68;
  const readinessScore = audit ? audit.google_readiness_score ?? audit.score : null;

  return createPortal(
    <div
      className="admin-sports-news-panel fixed inset-0 z-[9999] bg-slate-950/82 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Xem trước bài báo và mô phỏng Google SERP"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="w-full max-w-5xl max-h-[90vh] rounded-2xl bg-[#0b121e] border border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Top Modal Header + 2-Tab Switcher */}
        <div className="px-4 sm:px-5 py-3.5 bg-[#0c1320] border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Sparkles size={16} className="text-emerald-400 shrink-0" />
            <h2 className="text-sm sm:text-base font-extrabold text-[#f8fafc] sporty-vi-heading m-0">
              Xem Trước Xuất Bản &amp; Mô Phỏng Google News
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex items-center p-1 rounded-xl bg-[#070b14] border border-slate-700/80 gap-1">
              <button
                type="button"
                onClick={() => setActiveView('serp')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                  activeView === 'serp'
                    ? 'bg-emerald-500/20 border border-emerald-400/60 text-emerald-200 asn-emerald'
                    : 'bg-transparent border border-transparent text-[#94a3b8] asn-muted hover:text-white'
                }`}
              >
                <Search size={13} />
                <span>🔍 Mô phỏng Google SERP</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveView('magazine')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                  activeView === 'magazine'
                    ? 'bg-emerald-500/20 border border-emerald-400/60 text-emerald-200 asn-emerald'
                    : 'bg-transparent border border-transparent text-[#94a3b8] asn-muted hover:text-white'
                }`}
              >
                <Newspaper size={13} />
                <span>📰 Giao diện Tạp chí SPORTY</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng cửa sổ xem trước"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 [scrollbar-width:thin]">
          {activeView === 'serp' ? (
            <div className="max-w-3xl mx-auto space-y-5">
              {/* Mobile / Desktop SERP Viewport Toggle + Truncation Status */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="inline-flex items-center p-1 rounded-xl bg-[#070b14] border border-slate-800 gap-1">
                  <button
                    type="button"
                    onClick={() => setSerpDevice('desktop')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold cursor-pointer transition-all ${
                      serpDevice === 'desktop'
                        ? 'bg-sky-500/20 border border-sky-400/60 text-sky-200 asn-sky'
                        : 'border border-transparent text-[#94a3b8] asn-muted hover:text-white'
                    }`}
                  >
                    <Monitor size={13} />
                    <span>🖥️ Desktop</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSerpDevice('mobile')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold cursor-pointer transition-all ${
                      serpDevice === 'mobile'
                        ? 'bg-sky-500/20 border border-sky-400/60 text-sky-200 asn-sky'
                        : 'border border-transparent text-[#94a3b8] asn-muted hover:text-white'
                    }`}
                  >
                    <Smartphone size={13} />
                    <span>📱 Mobile (375px)</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {isTitleTruncated ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/18 border border-amber-400/55 text-[11px] font-extrabold text-amber-200 asn-amber">
                      <AlertTriangle size={12} />
                      <span>Tiêu đề bị Google cắt gọn ({titleLen} &gt; 68 ký tự)</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/50 text-[11px] font-extrabold text-emerald-200 asn-emerald">
                      <CheckCircle2 size={12} />
                      <span>Không bị cắt tiêu đề ({titleLen} ký tự)</span>
                    </span>
                  )}
                  <span className="font-mono text-[11px] text-[#94a3b8] asn-muted">
                    {wordCount} từ • {readingMinutes} phút đọc
                  </span>
                </div>
              </div>

              {/* Google Search Result Preview (Responsive Desktop vs Mobile Frame) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-[#94a3b8] asn-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <Globe size={13} className="text-sky-400" />
                    Hiển thị trên Google Tìm kiếm ({serpDevice === 'mobile' ? 'Di động 375px' : 'Máy tính Desktop'})
                  </span>
                </div>

                <div className={serpDevice === 'mobile' ? 'max-w-[375px] mx-auto' : 'w-full'}>
                  <div
                    className={`asn-serp-surface rounded-2xl bg-white border border-slate-200 shadow-lg space-y-2 ${
                      serpDevice === 'mobile' ? 'p-4' : 'p-5'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="asn-serp-badge w-7 h-7 rounded-full bg-emerald-600 text-white font-black text-xs flex items-center justify-center shrink-0">
                        S
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900">SPORTY • Tạp Chí Thể Thao</div>
                        <div className="asn-serp-url text-[11.5px] font-mono text-emerald-800 truncate">
                          {serpSlugUrl}
                        </div>
                      </div>
                    </div>

                    <div className={serpDevice === 'mobile' ? 'flex items-start gap-3' : 'space-y-1.5'}>
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <h3
                          className={`asn-serp-link font-bold text-[#1a0dab] sporty-vi-heading m-0 hover:underline cursor-pointer ${
                            serpDevice === 'mobile' ? 'text-[15.5px]' : 'text-lg'
                          }`}
                        >
                          {serpTitle}
                        </h3>

                        <p className="text-[12.5px] leading-relaxed text-slate-700 m-0">
                          <span className="text-slate-500 font-medium">Vừa cập nhật — </span>
                          {serpMetaDesc}
                        </p>
                      </div>

                      {serpDevice === 'mobile' && (
                        <img
                          src={coverSrc}
                          alt={serpTitle}
                          referrerPolicy="no-referrer"
                          onError={() => setImgError(true)}
                          className="w-20 h-20 rounded-xl object-cover border border-slate-200 shrink-0"
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Google News / Discover Card Preview */}
              <div className="space-y-2">
                <div className="text-xs font-bold text-[#94a3b8] asn-muted">
                  Thẻ bài nổi bật trên Google News / Google Discover (16:9 WebP)
                </div>

                <div className={serpDevice === 'mobile' ? 'max-w-[375px] mx-auto' : 'w-full'}>
                  <div
                    className={`rounded-2xl bg-[#0f172a] border border-slate-700/90 p-4 gap-4 items-center ${
                      serpDevice === 'mobile' ? 'flex flex-col' : 'grid grid-cols-1 sm:grid-cols-12'
                    }`}
                  >
                    <div
                      className={`${
                        serpDevice === 'mobile' ? 'w-full' : 'sm:col-span-5'
                      } aspect-video rounded-xl overflow-hidden border border-slate-700 bg-slate-950`}
                    >
                      <img
                        src={coverSrc}
                        alt={serpTitle}
                        referrerPolicy="no-referrer"
                        onError={() => setImgError(true)}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className={`${serpDevice === 'mobile' ? 'w-full' : 'sm:col-span-7'} space-y-2`}>
                      <div className="flex items-center gap-2 text-[11px] font-bold">
                        <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/45 text-emerald-300 asn-emerald">
                          SPORTY Newsroom
                        </span>
                        <span className="text-[#94a3b8] asn-muted">• {draft.sport_type} • Vừa xong</span>
                      </div>
                      <h4 className="text-base font-extrabold text-[#f8fafc] sporty-vi-heading m-0">
                        {serpTitle}
                      </h4>
                      <p className="text-xs text-slate-300 leading-relaxed m-0 line-clamp-2">
                        {serpMetaDesc}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* SEO Meters */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl bg-[#0f172a]/90 border border-slate-800 p-3.5 space-y-1">
                  <div className="text-[11px] font-bold text-[#94a3b8] asn-muted">Độ dài tiêu đề SEO</div>
                  <div
                    className={`text-lg font-mono font-black ${
                      titleLen >= 45 && titleLen <= 68
                        ? 'text-emerald-300 asn-emerald'
                        : 'text-amber-300 asn-amber'
                    }`}
                  >
                    {titleLen} ký tự
                  </div>
                  <div className="text-[10.5px] text-[#94a3b8] asn-muted">
                    {isTitleTruncated ? '⚠️ Vượt 68 ký tự (có thể bị cắt)' : 'Khuyến nghị Google: 45–68 ký tự'}
                  </div>
                </div>

                <div className="rounded-xl bg-[#0f172a]/90 border border-slate-800 p-3.5 space-y-1">
                  <div className="text-[11px] font-bold text-[#94a3b8] asn-muted">Độ dài mô tả Meta</div>
                  <div
                    className={`text-lg font-mono font-black ${
                      metaLen >= 120 && metaLen <= 160
                        ? 'text-emerald-300 asn-emerald'
                        : 'text-amber-300 asn-amber'
                    }`}
                  >
                    {metaLen} ký tự
                  </div>
                  <div className="text-[10.5px] text-[#94a3b8] asn-muted">Khuyến nghị Google: 120–160 ký tự</div>
                </div>

                <div className="rounded-xl bg-[#0f172a]/90 border border-slate-800 p-3.5 space-y-1">
                  <div className="text-[11px] font-bold text-[#94a3b8] asn-muted">Điểm chuẩn Google News</div>
                  <div
                    className={`text-lg font-mono font-black inline-flex items-center gap-1.5 ${
                      readinessScore === null
                        ? 'text-slate-400 asn-muted'
                        : readinessScore >= 85 && !audit?.has_critical_errors
                          ? 'text-emerald-300 asn-emerald'
                          : audit?.has_critical_errors || readinessScore < 70
                            ? 'text-red-300 asn-rose'
                            : 'text-amber-300 asn-amber'
                    }`}
                  >
                    <ShieldCheck size={16} />
                    <span>{readinessScore !== null ? `${readinessScore}/100` : 'Chưa quét'}</span>
                  </div>
                  <div className="text-[10.5px] text-[#94a3b8] asn-muted">
                    {audit?.status_label || 'Bấm Quét nhanh (CPU) để chấm điểm'}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* SPORTY MAGAZINE PREVIEW */
            <article className="max-w-3xl mx-auto space-y-5">
              {/* Meta Chips */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border font-extrabold ${spMeta.badge}`}>
                  <span>{spMeta.icon}</span>
                  <span>{draft.sport_type}</span>
                </span>
                <span className="px-2.5 py-1 rounded-full bg-slate-900 border border-slate-700 font-bold text-slate-200">
                  {draft.category}
                </span>
                <span className="inline-flex items-center gap-1 text-[#94a3b8] asn-muted">
                  <User size={12} /> {draft.author_label || DEFAULT_AUTHOR_LABEL}
                </span>
                <span className="inline-flex items-center gap-1 text-[#94a3b8] asn-muted">
                  <Clock size={12} /> {readingMinutes} phút đọc ({wordCount} từ)
                </span>
              </div>

              {/* Headline */}
              <h1 className="text-2xl font-black text-[#f8fafc] sporty-vi-heading m-0">
                {draft.title?.trim() || '(Chưa nhập tiêu đề bài báo)'}
              </h1>

              {/* 16:9 Cover */}
              <div className="aspect-video rounded-2xl overflow-hidden border border-slate-700/85 bg-slate-950 shadow-xl">
                <img
                  src={coverSrc}
                  alt={draft.title || 'Ảnh bìa SPORTY'}
                  referrerPolicy="no-referrer"
                  onError={() => setImgError(true)}
                  className="w-full h-full object-cover"
                />
              </div>

              {/* 30s Quick Summary */}
              {cleanBullets.length > 0 && (
                <div className="rounded-2xl bg-emerald-950/35 border border-emerald-500/40 p-4 space-y-2.5">
                  <div className="text-xs font-black uppercase tracking-wide text-emerald-300 asn-emerald">
                    ⚡ Tóm tắt nhanh 30 giây
                  </div>
                  <ul className="m-0 pl-0 space-y-2 list-none">
                    {cleanBullets.map((b, i) => (
                      <li key={i} className="flex items-start gap-2 text-sm text-slate-100 leading-relaxed">
                        <CheckCircle2 size={15} className="text-emerald-400 shrink-0 mt-1" />
                        <span>{b}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* H2 Editorial Sections */}
              <div className="space-y-5">
                {cleanSections.map((sec, idx) => (
                  <section key={idx} className="space-y-2.5">
                    {sec.heading && (
                      <h2 className="text-lg font-extrabold text-[#f8fafc] sporty-vi-heading m-0 border-l-4 border-emerald-400 pl-3">
                        {sec.heading}
                      </h2>
                    )}
                    <div className="space-y-3">{renderRichSectionBody(sec.body)}</div>
                  </section>
                ))}
              </div>

              {/* Court Tip Callout */}
              {draft.court_tip?.trim() && (
                <div className="rounded-2xl bg-emerald-950/40 border border-emerald-400/45 p-4 flex items-start gap-3">
                  <Lightbulb size={18} className="text-emerald-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="text-xs font-extrabold text-emerald-300 asn-emerald">
                      Mẹo ra sân từ chuyên gia SPORTY
                    </div>
                    <p className="text-sm text-slate-100 leading-relaxed m-0">
                      {draft.court_tip.trim()}
                    </p>
                  </div>
                </div>
              )}

              {/* Internal CTA Card */}
              {(draft.cta_label?.trim() || draft.cta_url?.trim()) && (
                <div className="rounded-2xl bg-gradient-to-r from-emerald-500/15 via-teal-500/15 to-cyan-500/15 border border-emerald-400/45 p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold text-emerald-300 asn-emerald">
                      Trải nghiệm ngay cùng SPORTY
                    </div>
                    <div className="text-xs font-mono text-[#94a3b8] asn-muted mt-0.5">
                      {draft.cta_url?.trim() || '/fields'}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-400 text-slate-950 asn-dark-ink text-xs font-black">
                    <span className="text-slate-950 asn-dark-ink">{draft.cta_label?.trim() || 'Đặt sân ngay hôm nay'}</span>
                    <ArrowRight size={14} className="text-slate-950 asn-dark-ink" />
                  </span>
                </div>
              )}
            </article>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
