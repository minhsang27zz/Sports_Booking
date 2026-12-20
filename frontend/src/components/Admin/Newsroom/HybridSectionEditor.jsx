import React, { useState, useRef, useMemo, useEffect, useLayoutEffect } from 'react';
import {
  ArrowUp,
  ArrowDown,
  Trash2,
  AlertTriangle,
  XCircle,
  Sparkles,
  Wrench,
  Edit3,
  Check,
  X,
  Info,
  EyeOff,
  ShieldCheck,
  Search,
  Wand2,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import {
  AUDIT_CATEGORY_META,
  AUDIT_CATEGORY_ORDER,
  STAGE4_ISSUE_META,
  resolveNewsThumbnailUrl,
  resolveIssueCategory,
  isIssueAutoFixable,
  isIssueSectionRewriteAction,
  getIssueSectionIndex,
  classifyStage4Issue,
  isLongSentenceIssue,
  computeLengthStatus,
  buildExtendSectionInstruction,
  countVietnameseWords,
} from './newsroomShared';

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const REWRITE_PRESET_CHIPS = [
  {
    id: 'emotional',
    label: '✨ Giàu cảm xúc hơn',
    instruction: 'Viết giàu cảm xúc hơn, truyền cảm hứng và nhấn mạnh tinh thần vượt khó',
  },
  {
    id: 'examples',
    label: '📋 Thêm ví dụ thực tế',
    instruction: 'Bổ sung ví dụ thực tế cụ thể và tình huống minh họa sinh động',
  },
  {
    id: 'concise',
    label: '✂️ Rút gọn súc tích',
    instruction: 'Rút gọn súc tích hơn, giữ lại các ý đắt giá và bỏ câu rườm rà',
  },
  {
    id: 'deep_analysis',
    label: '🔎 Phân tích chuyên sâu',
    instruction: 'Phân tích chuyên sâu nguyên nhân, diễn biến và góc nhìn đa chiều hơn',
  },
];

function getIssueTone(issue) {
  const cat = resolveIssueCategory(issue?.category, issue?.type);
  return AUDIT_CATEGORY_META[cat]?.tone || (issue?.severity === 'error' ? 'red' : 'amber');
}

function getInlineHighlightClass(issue) {
  const cat = resolveIssueCategory(issue?.category, issue?.type);
  return (
    AUDIT_CATEGORY_META[cat]?.highlightClass ||
    'bg-amber-500/15 border-b border-amber-400 text-amber-100 rounded-t px-0.5 cursor-pointer'
  );
}

function renderSafeInlineMarkdown(text) {
  const s = String(text || '');
  const imgMatch = s.trim().match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
  if (imgMatch) {
    const alt = imgMatch[1] || 'Hình ảnh minh họa SPORTY';
    const rawSrc = imgMatch[2].trim();
    const safeSrc = rawSrc.startsWith('/') ? resolveNewsThumbnailUrl(rawSrc) : '';
    if (safeSrc) {
      return (
        <span className="block my-2">
          <img
            src={safeSrc}
            alt={alt}
            referrerPolicy="no-referrer"
            className="max-h-48 rounded-lg border border-slate-700/80 object-cover"
          />
          <span className="block text-[10.5px] text-slate-400 asn-muted mt-1">{alt}</span>
        </span>
      );
    }
  }

  const tokens = s.split(/(\*\*[^*]+\*\*|\*[^*]+\*|__[^_]+__|~~[^~]+~~)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={i} className="font-bold text-slate-100">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
      return (
        <em key={i} className="italic text-slate-200">
          {tok.slice(1, -1)}
        </em>
      );
    }
    if (tok.startsWith('__') && tok.endsWith('__') && tok.length > 4) {
      return (
        <u key={i} className="underline underline-offset-2 text-slate-100">
          {tok.slice(2, -2)}
        </u>
      );
    }
    if (tok.startsWith('~~') && tok.endsWith('~~') && tok.length > 4) {
      return (
        <s key={i} className="line-through text-slate-400">
          {tok.slice(2, -2)}
        </s>
      );
    }
    return <React.Fragment key={i}>{tok}</React.Fragment>;
  });
}

function renderParagraphWithHighlights(paragraphText, spanIssues, onOpenPopover) {
  const text = String(paragraphText || '');
  const inlineCandidates = spanIssues.filter((iss) => {
    const t = String(iss.exact_text || '').trim();
    return t.length >= 2 && t.length <= 160;
  });

  if (!inlineCandidates.length) {
    return renderSafeInlineMarkdown(text);
  }

  const uniqueTerms = Array.from(
    new Set(inlineCandidates.map((iss) => String(iss.exact_text || '').trim()))
  ).sort((a, b) => b.length - a.length);

  const pattern = new RegExp(`(${uniqueTerms.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(pattern);

  return parts.map((part, idx) => {
    const matchedIssue = inlineCandidates.find(
      (iss) => iss.exact_text && iss.exact_text.trim().toLowerCase() === part.toLowerCase()
    );
    if (matchedIssue) {
      return (
        <span
          key={idx}
          role="button"
          tabIndex={0}
          title={`${matchedIssue.reason || matchedIssue.badge_label} (Bấm để xem gợi ý sửa)`}
          onClick={(e) => {
            e.stopPropagation();
            onOpenPopover?.(matchedIssue);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              onOpenPopover?.(matchedIssue);
            }
          }}
          className={getInlineHighlightClass(matchedIssue)}
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{renderSafeInlineMarkdown(part)}</React.Fragment>;
  });
}

function FloatingSuggestionPopover({ issue, onApplyFix, onIgnoreIssue, onManualEdit, onClose }) {
  if (!issue) return null;
  const cat = resolveIssueCategory(issue.category, issue.type);
  const meta = AUDIT_CATEGORY_META[cat] || AUDIT_CATEGORY_META.GOOGLE_NEWS_STYLE;
  const suggestion =
    String(issue.suggestion_text ?? issue.replacement ?? '') ||
    (issue.recommended_cta
      ? `${issue.recommended_cta.cta_label}${issue.recommended_cta.cta_url ? ` (${issue.recommended_cta.cta_url})` : ''}`.trim()
      : '');
  const canFix = isIssueAutoFixable(issue);

  return (
    <div
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      className="relative z-20 mt-1.5 rounded-xl bg-[#0c1320] border border-slate-700/90 p-3 shadow-2xl space-y-2.5 max-w-xl"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${meta.badgeClass}`}>
            {meta.shortLabel}
          </span>
          <span className="text-[11px] font-medium text-slate-400 asn-muted">
            Gợi ý kiểm định Google News
          </span>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose?.();
          }}
          aria-label="Đóng gợi ý"
          className="p-1 rounded hover:bg-white/10 text-slate-400 cursor-pointer bg-transparent border-0"
        >
          <X size={13} />
        </button>
      </div>

      <p className="text-xs text-slate-200 leading-relaxed m-0">
        {issue.reason || issue.message || issue.badge_label}
      </p>

      {(issue.exact_text || suggestion) && (
        <div className="rounded-lg bg-[#070c14] border border-slate-800 p-2 text-xs space-y-1">
          {issue.exact_text && (
            <div className="text-red-300/90 asn-rose line-through break-words line-clamp-2">
              {issue.exact_text}
            </div>
          )}
          {suggestion && (
            <div className="text-emerald-300 asn-emerald font-medium break-words whitespace-pre-line line-clamp-4">
              → {suggestion}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {canFix && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onApplyFix?.(issue);
              onClose?.();
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 asn-emerald text-xs font-semibold cursor-pointer"
          >
            <Check size={12} />
            <span>✓ Áp dụng sửa</span>
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onIgnoreIssue?.(issue);
            onClose?.();
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-medium cursor-pointer"
        >
          <EyeOff size={11} />
          <span>Bỏ qua</span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose?.();
            onManualEdit?.();
          }}
          className="ml-auto inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-transparent hover:bg-white/5 text-xs font-medium text-slate-300 cursor-pointer border-0"
        >
          <Edit3 size={11} />
          <span>Sửa tay</span>
        </button>
      </div>
    </div>
  );
}

/**
 * Zen Minimalist Soft Error Strip (rendered directly under section text, never overlapping typed text).
 */
export function ZenInlineIssueStrip({ issue, onApplyFix, onRewriteSection, rewriteBusy = false, sectionWordCount = 0 }) {
  if (!issue) return null;
  const cat = resolveIssueCategory(issue.category, issue.type);
  const canFix = isIssueAutoFixable(issue);
  const canRewrite = isIssueSectionRewriteAction(issue) && typeof onRewriteSection === 'function';
  const rewriteSecIdx = canRewrite ? getIssueSectionIndex(issue) : null;
  const stage4Kind = issue.stage4_kind || classifyStage4Issue(issue);
  const stage4Meta = stage4Kind ? STAGE4_ISSUE_META[stage4Kind] : null;
  const suggestion =
    String(issue.suggestion_text ?? issue.replacement ?? '') ||
    (issue.recommended_cta
      ? `${issue.recommended_cta.cta_label}${issue.recommended_cta.cta_url ? ` (${issue.recommended_cta.cta_url})` : ''}`.trim()
      : '');
  const isRed = cat === 'SPELLING' || cat === 'FACT_CHECK' || issue.severity === 'error';

  if (isRed) {
    const label =
      cat === 'SPELLING' && issue.exact_text && suggestion
        ? `Sai chính tả: '${issue.exact_text}' → '${suggestion}'`
        : issue.badge_label || issue.message || issue.reason;

    return (
      <div className="inline-flex flex-wrap items-center gap-2 bg-red-950/45 border border-red-500/25 text-red-300 asn-rose text-xs px-3 py-1.5 rounded-lg">
        {stage4Meta && (
          <span className="px-1.5 py-0.5 rounded bg-red-500/20 border border-red-400/35 text-[10px] font-bold text-red-200 asn-rose">
            {stage4Meta.label}
          </span>
        )}
        <span>✕ {label}</span>
        {canFix && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              onApplyFix?.(issue);
            }}
            className="bg-red-500/25 hover:bg-red-500/40 text-red-100 px-2 py-0.5 rounded font-semibold transition cursor-pointer border-0"
          >
            {issue.action_label || 'Sửa nhanh'}
          </button>
        )}
        {!canFix && canRewrite && rewriteSecIdx !== null && (
          <button
            type="button"
            disabled={rewriteBusy}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              void onRewriteSection(rewriteSecIdx, buildExtendSectionInstruction(sectionWordCount, 150));
            }}
            className="bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 asn-emerald border border-emerald-500/35 px-2 py-0.5 rounded font-semibold transition cursor-pointer disabled:opacity-50"
          >
            {issue.action_label || '✨ Viết lại mục'}
          </button>
        )}
      </div>
    );
  }

  const isReadability = cat === 'READABILITY';
  const longSentence = isReadability && isLongSentenceIssue(issue);
  const label = isReadability
    ? issue.badge_label ||
      issue.message ||
      issue.reason ||
      (longSentence
        ? 'Câu văn dài (> 35 từ). Google News khuyên tách thành 2 câu ngắn dễ đọc.'
        : 'Đoạn văn dài (> 120 từ). Google News khuyên tách thành 2 đoạn ngắn.')
    : issue.badge_label || issue.message || issue.reason;
  const actionBtnLabel = isReadability
    ? longSentence
      ? 'Tự ngắt câu'
      : 'Tự ngắt đoạn'
    : issue.action_label || 'Sửa nhanh';

  return (
    <div className="inline-flex flex-wrap items-center gap-2 bg-amber-950/45 border border-amber-500/25 text-amber-300 asn-amber text-xs px-3 py-1.5 rounded-lg">
      {stage4Meta && (
        <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/35 text-[10px] font-bold text-amber-200 asn-amber">
          {stage4Meta.label}
        </span>
      )}
      <span>⚠️ {label}</span>
      {canFix && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            onApplyFix?.(issue);
          }}
          className="bg-amber-500/25 hover:bg-amber-500/40 text-amber-100 px-2 py-0.5 rounded font-semibold transition cursor-pointer border-0"
        >
          {actionBtnLabel}
        </button>
      )}
      {!canFix && canRewrite && rewriteSecIdx !== null && (
        <button
          type="button"
          disabled={rewriteBusy}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            void onRewriteSection(rewriteSecIdx, buildExtendSectionInstruction(sectionWordCount, 150));
          }}
          className="bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 asn-emerald border border-emerald-500/35 px-2 py-0.5 rounded font-semibold transition cursor-pointer disabled:opacity-50"
        >
          {issue.action_label || '✨ Viết lại mục'}
        </button>
      )}
    </div>
  );
}

function InlineFixPill({
  issue,
  onApplyFix,
  onRewriteSection,
  rewriteBusy = false,
  sectionWordCount = 0,
  onIgnoreIssue,
  onInspect,
}) {
  const tone = getIssueTone(issue);
  const canFix = isIssueAutoFixable(issue);
  const canRewrite = isIssueSectionRewriteAction(issue) && typeof onRewriteSection === 'function';
  const rewriteSecIdx = canRewrite ? getIssueSectionIndex(issue) : null;
  const stage4Kind = issue.stage4_kind || classifyStage4Issue(issue);
  const stage4Meta = stage4Kind ? STAGE4_ISSUE_META[stage4Kind] : null;
  const suggestion =
    String(issue.suggestion_text ?? issue.replacement ?? '') ||
    (issue.recommended_cta
      ? `${issue.recommended_cta.cta_label}${issue.recommended_cta.cta_url ? ` (${issue.recommended_cta.cta_url})` : ''}`.trim()
      : '');
  const cat = resolveIssueCategory(issue.category, issue.type);

  const pillText =
    cat === 'SPELLING' && issue.exact_text && suggestion
      ? `Sai chính tả: '${issue.exact_text}' → '${suggestion}'`
      : issue.badge_label || issue.reason;

  const buttonLabel =
    cat === 'READABILITY'
      ? isLongSentenceIssue(issue)
        ? 'Tự ngắt câu'
        : 'Tự ngắt đoạn'
      : issue.action_label || 'Sửa nhanh';

  const containerTone =
    tone === 'red'
      ? 'bg-red-950/45 border-red-500/30 text-red-300 asn-rose'
      : tone === 'sky'
        ? 'bg-sky-950/45 border-sky-400/30 text-sky-200 asn-sky'
        : 'bg-amber-950/45 border-amber-500/30 text-amber-300 asn-amber';

  const btnTone =
    tone === 'red'
      ? 'bg-red-500/25 hover:bg-red-500/40 border-red-500/40 text-red-100'
      : tone === 'sky'
        ? 'bg-sky-500/20 hover:bg-sky-500/35 border-sky-400/40 text-sky-100'
        : 'bg-amber-500/25 hover:bg-amber-500/40 border-amber-500/40 text-amber-100';

  return (
    <div
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onInspect?.(issue);
      }}
      className={`inline-flex flex-wrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium border cursor-pointer ${containerTone}`}
    >
      {tone === 'red' ? (
        <XCircle size={12} className="text-red-400 shrink-0" />
      ) : tone === 'sky' ? (
        <Info size={12} className="text-sky-400 shrink-0" />
      ) : (
        <AlertTriangle size={12} className="text-amber-400 shrink-0" />
      )}
      {stage4Meta && (
        <span className="px-1.5 py-0.5 rounded bg-slate-900/70 border border-slate-700/80 text-[10px] font-bold">
          {stage4Meta.label}
        </span>
      )}
      <span className="leading-snug">{pillText}</span>
      {canFix && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            onApplyFix?.(issue);
          }}
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold border transition cursor-pointer shrink-0 ${btnTone}`}
        >
          {cat === 'READABILITY' ? <Sparkles size={10} /> : <Wrench size={10} />}
          <span>{buttonLabel}</span>
        </button>
      )}
      {!canFix && canRewrite && rewriteSecIdx !== null && (
        <button
          type="button"
          disabled={rewriteBusy}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            void onRewriteSection(rewriteSecIdx, buildExtendSectionInstruction(sectionWordCount, 150));
          }}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold border transition cursor-pointer shrink-0 bg-emerald-500/20 hover:bg-emerald-500/35 border-emerald-500/40 text-emerald-200 asn-emerald disabled:opacity-50"
        >
          <Sparkles size={10} />
          <span>{issue.action_label || '✨ Viết lại mục'}</span>
        </button>
      )}
      {onIgnoreIssue && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            onIgnoreIssue(issue);
          }}
          title="Bỏ qua gợi ý này trong phiên hiện tại"
          className="px-1.5 py-0.5 rounded text-[10px] font-medium text-slate-400 hover:text-slate-200 hover:bg-white/10 cursor-pointer bg-transparent border-0"
        >
          Bỏ qua
        </button>
      )}
    </div>
  );
}

export default function HybridSectionEditor({
  index,
  totalSections,
  section,
  issues = [],
  ignoredIssueIds = null,
  auditEnabled = true,
  isActive = false,
  flashField = '',
  variant = 'card',
  isRewriting = false,
  rewriteBusy = false,
  onFocusSection,
  onChangeHeading,
  onChangeBody,
  onMoveUp,
  onMoveDown,
  onRemove,
  onRewriteSection,
  onApplyFix,
  onIgnoreIssue,
  registerBodyRef,
}) {
  const [isBodyFocused, setIsBodyFocused] = useState(false);
  const [activePopoverIssue, setActivePopoverIssue] = useState(null);
  const [rewriteBarOpen, setRewriteBarOpen] = useState(false);
  const [rewriteInstruction, setRewriteInstruction] = useState('');
  const localBodyRef = useRef(null);
  const rewriteInputRef = useRef(null);

  const headingText = String(section?.heading || '');
  const bodyText = String(section?.body || '');
  const bodyWordCount = useMemo(() => countVietnameseWords(bodyText), [bodyText]);

  useEffect(() => {
    if (!rewriteBarOpen) return;
    window.requestAnimationFrame(() => {
      rewriteInputRef.current?.focus();
    });
  }, [rewriteBarOpen]);

  const handleSubmitRewrite = async () => {
    if (typeof onRewriteSection !== 'function' || isRewriting || rewriteBusy) return;
    const ok = await onRewriteSection(index, rewriteInstruction.trim());
    if (ok) {
      setRewriteInstruction('');
      setRewriteBarOpen(false);
    }
  };

  // Auto-resize borderless textarea smoothly for Zen Minimalist mode (0 inner scrollbars, Telex/VNI safe!)
  useLayoutEffect(() => {
    if (variant !== 'zen') return undefined;
    const adjust = () => {
      const el = localBodyRef.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.max(el.scrollHeight, 64)}px`;
    };
    adjust();
    window.addEventListener('resize', adjust);
    return () => window.removeEventListener('resize', adjust);
  }, [bodyText, variant]);

  useEffect(() => {
    if (!activePopoverIssue) return;
    const activeId = activePopoverIssue.issue_id || activePopoverIssue.id;
    const stillExists = issues.some((iss) => (iss.issue_id || iss.id) === activeId);
    const isIgnored = ignoredIssueIds?.has?.(activeId);
    if (!stillExists || isIgnored) setActivePopoverIssue(null);
  }, [issues, ignoredIssueIds, activePopoverIssue]);

  const { headingIssues, bodyIssues } = useMemo(() => {
    const hList = [];
    const bList = [];
    for (const iss of issues) {
      const id = iss.issue_id || iss.id;
      if (ignoredIssueIds?.has?.(id)) continue;
      const f = String(iss.target_field || iss.field || '');
      const secIdx =
        iss.section_index !== undefined && iss.section_index !== null
          ? Number(iss.section_index)
          : null;
      if (f === `section_${index}_heading`) {
        hList.push(iss);
      } else if (f === `section_${index}` || f === `section_${index}_body`) {
        bList.push(iss);
      } else if (secIdx === index) {
        bList.push(iss);
      } else if (!f && iss.exact_text) {
        if (bodyText.toLowerCase().includes(iss.exact_text.toLowerCase())) {
          bList.push(iss);
        } else if (headingText.toLowerCase().includes(iss.exact_text.toLowerCase())) {
          hList.push(iss);
        }
      }
    }
    return { headingIssues: hList, bodyIssues: bList };
  }, [issues, ignoredIssueIds, index, bodyText, headingText]);

  const isHeadingFlashed = flashField === `section_${index}_heading`;
  const isBodyFlashed =
    flashField === `section_${index}_body` || flashField === `section_${index}`;

  const renderRewriteTriggerButton = () => {
    if (typeof onRewriteSection !== 'function') return null;
    const isDisabled = isRewriting || rewriteBusy;
    return (
      <button
        type="button"
        disabled={isDisabled}
        onClick={(e) => {
          e.stopPropagation();
          onFocusSection?.(index);
          setRewriteBarOpen((v) => !v);
        }}
        title="Nhờ AI viết lại riêng mục H2 này (giữ nguyên các mục khác, Sapo và ảnh bìa)"
        aria-expanded={rewriteBarOpen}
        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer shrink-0 disabled:opacity-45 ${
          isRewriting
            ? 'opacity-100 bg-emerald-500/20 border-emerald-400/50 text-emerald-200 asn-emerald'
            : rewriteBarOpen
              ? 'opacity-100 bg-emerald-500/15 border-emerald-500/40 text-emerald-300 asn-emerald'
              : 'opacity-40 group-hover:opacity-100 focus:opacity-100 bg-[#0f1726]/90 hover:bg-emerald-500/15 border-slate-800 hover:border-emerald-500/35 text-slate-300 hover:text-emerald-300'
        }`}
      >
        {isRewriting && <Loader2 size={11} className="animate-spin text-emerald-400 shrink-0" />}
        <span>{isRewriting ? 'Đang viết lại...' : '✨ Viết lại mục'}</span>
      </button>
    );
  };

  const renderRewriteInlineBar = () => {
    if (!rewriteBarOpen || typeof onRewriteSection !== 'function') return null;
    const applyPresetInstruction = (presetText) => {
      setRewriteInstruction((prev) => {
        const cur = String(prev || '').trim();
        if (!cur) return presetText;
        if (cur.includes(presetText)) return cur;
        if (REWRITE_PRESET_CHIPS.some((c) => c.instruction === cur)) {
          return presetText;
        }
        return `${cur}; ${presetText}`;
      });
      window.requestAnimationFrame(() => {
        rewriteInputRef.current?.focus();
      });
    };

    return (
      <div
        data-testid={`nr-rewrite-inline-bar-${index}`}
        onClick={(e) => e.stopPropagation()}
        className="rounded-lg bg-[#090f1a] border border-emerald-500/30 px-2.5 py-2 space-y-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10.5px] font-medium text-slate-400 asn-muted mr-0.5">
            Gợi ý lệnh:
          </span>
          {REWRITE_PRESET_CHIPS.map((chip) => {
            const isSelected = rewriteInstruction.includes(chip.instruction);
            return (
              <button
                key={chip.id}
                type="button"
                disabled={isRewriting}
                onClick={() => applyPresetInstruction(chip.instruction)}
                className={`px-2 py-0.5 rounded-full border text-[11px] font-medium transition cursor-pointer disabled:opacity-50 ${
                  isSelected
                    ? 'bg-emerald-500/18 border-emerald-400/50 text-emerald-300 asn-emerald font-semibold'
                    : 'bg-[#0f1726] hover:bg-slate-800 border-slate-700/80 text-sky-200 asn-sky hover:border-sky-400/45'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
          <input
            ref={rewriteInputRef}
            type="text"
            disabled={isRewriting}
            value={rewriteInstruction}
            onChange={(e) => setRewriteInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleSubmitRewrite();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setRewriteBarOpen(false);
              }
            }}
            placeholder="VD: Viết giàu cảm xúc hơn, nhấn mạnh bản lĩnh thi đấu..."
            aria-label={`Ghi chú viết lại mục ${index + 1}`}
            className="flex-1 min-w-[180px] bg-transparent border-0 focus:outline-none text-xs text-slate-200 placeholder:text-slate-500 py-0.5 disabled:opacity-60"
          />
          <div className="inline-flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isRewriting || rewriteBusy}
              onClick={() => void handleSubmitRewrite()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 asn-dark-ink text-xs font-bold transition cursor-pointer border-0 disabled:opacity-50"
            >
              {isRewriting && (
                <Loader2 size={11} className="animate-spin text-slate-950 asn-dark-ink" />
              )}
              <span className="text-slate-950 asn-dark-ink">
                {isRewriting ? 'Đang chạy...' : 'Chạy'}
              </span>
            </button>
            <button
              type="button"
              disabled={isRewriting}
              onClick={() => setRewriteBarOpen(false)}
              className="px-2 py-1 rounded-md bg-transparent hover:bg-slate-800/70 text-xs font-medium text-slate-400 asn-muted hover:text-slate-200 transition cursor-pointer border-0 disabled:opacity-40"
            >
              Hủy
            </button>
          </div>
        </div>
      </div>
    );
  };

  // =========================================================================
  // ZEN MINIMALIST DOCUMENT VARIANT (borderless auto-resizing, Telex/VNI safe)
  // =========================================================================
  if (variant === 'zen') {
    const allSectionIssues = [...headingIssues, ...bodyIssues];
    return (
      <div
        data-audit-field={`section_${index}_body`}
        className={`group space-y-2 rounded-xl transition-all ${
          isRewriting
            ? 'p-2.5 -mx-2.5 bg-emerald-500/10 ring-1 ring-emerald-400/50'
            : isBodyFlashed || isHeadingFlashed
              ? 'p-2.5 -mx-2.5 bg-emerald-500/10 ring-1 ring-emerald-500/40'
              : ''
        }`}
      >
        <div
          data-audit-field={`section_${index}_heading`}
          className="flex items-center gap-2"
        >
          <span className="font-bold text-base sm:text-lg text-white sporty-vi-heading select-none shrink-0">
            {index + 1}.
          </span>
          <input
            type="text"
            disabled={isRewriting}
            value={headingText}
            onFocus={() => onFocusSection?.(index)}
            onChange={(e) => onChangeHeading?.(e.target.value)}
            placeholder={`Tiêu đề mục ${index + 1}...`}
            className="font-bold text-base sm:text-lg text-white sporty-vi-heading bg-transparent border-0 focus:outline-none w-full placeholder:text-slate-600 py-1 disabled:opacity-60"
          />
          {renderRewriteTriggerButton()}
          {totalSections > 1 && (
            <button
              type="button"
              disabled={isRewriting}
              onClick={() => onRemove?.()}
              title="Xóa mục nội dung này"
              aria-label={`Xóa mục ${index + 1}`}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-md text-slate-500 hover:text-red-300 hover:bg-red-500/10 transition cursor-pointer bg-transparent border-0 shrink-0 disabled:opacity-30"
            >
              <X size={15} />
            </button>
          )}
        </div>

        {renderRewriteInlineBar()}

        {isRewriting && (
          <div className="inline-flex items-center gap-2 rounded-lg bg-emerald-500/12 border border-emerald-500/30 px-2.5 py-1 text-[11px] font-medium text-emerald-300 asn-emerald animate-pulse">
            <Loader2 size={12} className="animate-spin text-emerald-400 shrink-0" />
            <span>AI đang viết lại mục {index + 1} (giữ nguyên các mục khác &amp; ảnh bìa)...</span>
          </div>
        )}

        <textarea
          ref={(el) => {
            localBodyRef.current = el;
            registerBodyRef?.(index, el);
          }}
          rows={2}
          disabled={isRewriting}
          value={bodyText}
          onFocus={() => onFocusSection?.(index)}
          onChange={(e) => onChangeBody?.(e.target.value)}
          placeholder="Nhập nội dung bài viết tại đây... (Nhấn Enter 2 lần để tách đoạn thoáng mắt)"
          className={`w-full bg-transparent border-0 focus:outline-none text-sm text-slate-300 leading-relaxed resize-none overflow-hidden placeholder:text-slate-600 ${
            isRewriting ? 'opacity-60 animate-pulse' : ''
          }`}
        />

        {auditEnabled && allSectionIssues.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {allSectionIssues.map((iss) => (
              <ZenInlineIssueStrip
                key={iss.issue_id || iss.id}
                issue={iss}
                onApplyFix={onApplyFix}
                onRewriteSection={onRewriteSection}
                rewriteBusy={isRewriting || rewriteBusy}
                sectionWordCount={bodyWordCount}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // MODAL CARD VARIANT (used inside NewsroomEditorModal quick editor)
  // =========================================================================
  const paragraphs = useMemo(() => {
    if (!bodyText.trim()) return [];
    return bodyText.split(/\n{2,}/);
  }, [bodyText]);

  const paragraphBlocks = useMemo(() => {
    const matchedIds = new Set();
    const blocks = paragraphs.map((para) => {
      const pLower = para.toLowerCase();
      const matched = bodyIssues.filter((iss) => {
        if (iss.exact_text && pLower.includes(iss.exact_text.toLowerCase().slice(0, 48))) {
          return true;
        }
        if (
          resolveIssueCategory(iss.category, iss.type) === 'READABILITY' &&
          !iss.exact_text &&
          para.trim().split(/\s+/).length >= 100
        ) {
          return true;
        }
        return false;
      });
      matched.forEach((m) => matchedIds.add(m.issue_id || m.id));
      const hasFullParaWarning = matched.some((m) => {
        const cat = resolveIssueCategory(m.category, m.type);
        return cat === 'READABILITY' && String(m.exact_text || '').length > 160;
      });
      const hasEeatBlock = matched.some(
        (m) =>
          resolveIssueCategory(m.category, m.type) === 'EEAT' &&
          (!m.exact_text || String(m.exact_text).length > 160)
      );
      return { para, matched, hasFullParaWarning, hasEeatBlock };
    });

    const unmatched = bodyIssues.filter((iss) => !matchedIds.has(iss.issue_id || iss.id));
    return { blocks, unmatched };
  }, [paragraphs, bodyIssues]);

  const estimatedRows = useMemo(() => {
    const newlineCount = (bodyText.match(/\n/g) || []).length;
    const wrappedLines = Math.ceil((bodyText.length + 1) / 86);
    return Math.max(3, Math.min(12, newlineCount + wrappedLines));
  }, [bodyText]);

  const focusBodyEditor = () => {
    setActivePopoverIssue(null);
    setIsBodyFocused(true);
    onFocusSection?.(index);
    window.requestAnimationFrame(() => {
      localBodyRef.current?.focus();
    });
  };

  const showInteractivePreview = !isBodyFocused && bodyText.trim().length > 0;

  return (
    <div
      data-audit-field={`section_${index}_body`}
      className={`group rounded-xl border transition-all p-3.5 space-y-2.5 ${
        isRewriting
          ? 'bg-emerald-950/30 border-emerald-400/70 ring-1 ring-emerald-400/60'
          : isBodyFlashed || isHeadingFlashed
            ? 'bg-emerald-950/30 border-emerald-400 ring-1 ring-emerald-400/70'
            : isActive
              ? 'bg-[#0c1320] border-slate-700'
              : 'bg-[#090f1a] border-slate-800/80 hover:border-slate-700/80'
      }`}
    >
      <div
        data-audit-field={`section_${index}_heading`}
        className="flex items-center gap-2"
      >
        <span className="text-[15px] font-bold text-emerald-400 asn-emerald shrink-0 select-none">
          {index + 1}.
        </span>
        <input
          type="text"
          disabled={isRewriting}
          value={headingText}
          onFocus={() => onFocusSection?.(index)}
          onChange={(e) => onChangeHeading?.(e.target.value)}
          placeholder={`Nhập tiêu đề mục H2 số ${index + 1}...`}
          className="flex-1 min-w-0 rounded-lg bg-transparent focus:bg-[#0f1726] border border-transparent focus:border-slate-700 px-2 py-1 text-[15px] font-bold text-slate-100 sporty-vi-heading placeholder:text-slate-500 focus:outline-none transition-colors disabled:opacity-60"
        />
        <div className="inline-flex items-center gap-1 shrink-0">
          {renderRewriteTriggerButton()}
          {showInteractivePreview && !isRewriting && (
            <button
              type="button"
              onClick={focusBodyEditor}
              title="Chỉnh sửa văn bản mục này"
              className="p-1.5 rounded-lg bg-[#0f1726] hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-emerald-300 cursor-pointer"
            >
              <Edit3 size={12} />
            </button>
          )}
          <button
            type="button"
            disabled={index === 0 || isRewriting}
            onClick={() => onMoveUp?.()}
            title="Di chuyển mục lên"
            className="p-1.5 rounded-lg bg-[#0f1726] hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-30 cursor-pointer"
          >
            <ArrowUp size={12} />
          </button>
          <button
            type="button"
            disabled={index === totalSections - 1 || isRewriting}
            onClick={() => onMoveDown?.()}
            title="Di chuyển mục xuống"
            className="p-1.5 rounded-lg bg-[#0f1726] hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-30 cursor-pointer"
          >
            <ArrowDown size={12} />
          </button>
          {totalSections > 1 && (
            <button
              type="button"
              disabled={isRewriting}
              onClick={() => onRemove?.()}
              title="Xóa mục H2 này"
              className="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 text-red-300 asn-rose cursor-pointer disabled:opacity-30"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      {renderRewriteInlineBar()}

      {isRewriting && (
        <div className="inline-flex items-center gap-2 rounded-lg bg-emerald-500/12 border border-emerald-500/30 px-2.5 py-1 text-[11px] font-medium text-emerald-300 asn-emerald animate-pulse">
          <Loader2 size={12} className="animate-spin text-emerald-400 shrink-0" />
          <span>AI đang viết lại mục {index + 1} (giữ nguyên các mục khác &amp; ảnh bìa)...</span>
        </div>
      )}

      {auditEnabled && headingIssues.length > 0 && (
        <div className="flex flex-wrap gap-2 pl-5">
          {headingIssues.map((iss) => (
            <InlineFixPill
              key={iss.issue_id || iss.id}
              issue={iss}
              onApplyFix={onApplyFix}
              onIgnoreIssue={onIgnoreIssue}
              onInspect={setActivePopoverIssue}
            />
          ))}
        </div>
      )}

      {showInteractivePreview ? (
        <div
          role="button"
          tabIndex={0}
          onClick={focusBodyEditor}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              focusBodyEditor();
            }
          }}
          className="space-y-2.5 px-1 py-1 rounded-lg cursor-text hover:bg-white/[0.02] transition-colors focus:outline-none focus:ring-1 focus:ring-slate-600"
        >
          {paragraphBlocks.blocks.map((blk, pIdx) => {
            const hasAmberBlock = auditEnabled && blk.hasFullParaWarning;
            const hasSkyBlock = auditEnabled && !hasAmberBlock && blk.hasEeatBlock;
            const spanList = auditEnabled ? blk.matched : [];
            const activePopId = activePopoverIssue?.issue_id || activePopoverIssue?.id;
            const showPopoverHere =
              activePopId && blk.matched.some((m) => (m.issue_id || m.id) === activePopId);

            return (
              <div key={pIdx} className="space-y-1.5">
                <div
                  className={`text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                    hasAmberBlock
                      ? 'bg-amber-500/10 border-l-2 border-amber-400 pl-3 pr-2 py-1.5 rounded-r-lg text-amber-100'
                      : hasSkyBlock
                        ? 'bg-sky-500/10 border-l-2 border-sky-400 pl-3 pr-2 py-1.5 rounded-r-lg text-sky-100'
                        : 'text-slate-300'
                  }`}
                >
                  {renderParagraphWithHighlights(blk.para, spanList, setActivePopoverIssue)}
                </div>

                {showPopoverHere && (
                  <FloatingSuggestionPopover
                    issue={activePopoverIssue}
                    onApplyFix={onApplyFix}
                    onIgnoreIssue={onIgnoreIssue}
                    onManualEdit={focusBodyEditor}
                    onClose={() => setActivePopoverIssue(null)}
                  />
                )}

                {auditEnabled && blk.matched.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {blk.matched.map((iss) => (
                      <InlineFixPill
                        key={iss.issue_id || iss.id}
                        issue={iss}
                        onApplyFix={onApplyFix}
                        onRewriteSection={onRewriteSection}
                        rewriteBusy={isRewriting || rewriteBusy}
                        sectionWordCount={bodyWordCount}
                        onIgnoreIssue={onIgnoreIssue}
                        onInspect={setActivePopoverIssue}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {auditEnabled && paragraphBlocks.unmatched.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {activePopoverIssue &&
                paragraphBlocks.unmatched.some(
                  (m) =>
                    (m.issue_id || m.id) ===
                    (activePopoverIssue.issue_id || activePopoverIssue.id)
                ) && (
                  <FloatingSuggestionPopover
                    issue={activePopoverIssue}
                    onApplyFix={onApplyFix}
                    onIgnoreIssue={onIgnoreIssue}
                    onManualEdit={focusBodyEditor}
                    onClose={() => setActivePopoverIssue(null)}
                  />
                )}
              <div className="flex flex-wrap gap-1.5">
                {paragraphBlocks.unmatched.map((iss) => (
                  <InlineFixPill
                    key={iss.issue_id || iss.id}
                    issue={iss}
                    onApplyFix={onApplyFix}
                    onRewriteSection={onRewriteSection}
                    rewriteBusy={isRewriting || rewriteBusy}
                    sectionWordCount={bodyWordCount}
                    onIgnoreIssue={onIgnoreIssue}
                    onInspect={setActivePopoverIssue}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <textarea
            ref={(el) => {
              localBodyRef.current = el;
              registerBodyRef?.(index, el);
            }}
            rows={estimatedRows}
            disabled={isRewriting}
            value={bodyText}
            onFocus={() => {
              setIsBodyFocused(true);
              onFocusSection?.(index);
            }}
            onBlur={() => setIsBodyFocused(false)}
            onChange={(e) => onChangeBody?.(e.target.value)}
            placeholder="Nhập nội dung chi tiết cho mục này... (Nhấn Enter 2 lần để tách đoạn thoáng mắt)"
            className={`w-full rounded-lg bg-[#070c14] border border-slate-800 focus:border-slate-600 px-3 py-2.5 text-[13px] text-slate-200 placeholder:text-slate-500 leading-relaxed focus:outline-none resize-y ${
              isRewriting ? 'opacity-60 animate-pulse' : ''
            }`}
          />

          {auditEnabled && bodyIssues.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {bodyIssues.map((iss) => (
                <InlineFixPill
                  key={iss.issue_id || iss.id}
                  issue={iss}
                  onApplyFix={onApplyFix}
                  onRewriteSection={onRewriteSection}
                  rewriteBusy={isRewriting || rewriteBusy}
                  sectionWordCount={bodyWordCount}
                  onIgnoreIssue={onIgnoreIssue}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const COMPONENT_BARS = [
  { key: 'spelling_and_facts', label: 'Chính tả & Số liệu' },
  { key: 'news_journalism_5w1h', label: 'Chuẩn báo chí 5W1H' },
  { key: 'google_seo_readability', label: 'Google SEO & Readability' },
  { key: 'eeat_and_originality', label: 'E-E-A-T & Độc quyền' },
];

export function GoogleAuditInspectorPanel({
  audit,
  draft = null,
  lengthPreset = 'standard',
  auditing = false,
  deepAuditing = false,
  optimizingAi = false,
  extendingArticle = false,
  extendProgressText = '',
  busy = false,
  ignoredIssueIds = new Set(),
  onSelectIssueField,
  onApplyFix,
  onApplyFixList,
  onRewriteSection,
  onExtendArticle,
  onIgnoreIssue,
  onRestoreIgnored,
  onRunFastCpu,
  onRunDeepAi,
  onRunAiOptimize,
  compact = false,
}) {
  const hasAudit = Boolean(audit);
  const readinessScore = hasAudit ? audit.google_readiness_score ?? audit.score ?? 0 : null;
  const activeIssues = useMemo(
    () =>
      (audit?.issues || []).filter((iss) => {
        const id = iss.issue_id || iss.id;
        return !(ignoredIssueIds && ignoredIssueIds.has(id));
      }),
    [audit?.issues, ignoredIssueIds]
  );

  const ignoredCount = ignoredIssueIds ? ignoredIssueIds.size : 0;

  const spellingIssues = useMemo(
    () => activeIssues.filter((iss) => resolveIssueCategory(iss.category, iss.type) === 'SPELLING'),
    [activeIssues]
  );
  const factCheckIssues = useMemo(
    () => activeIssues.filter((iss) => resolveIssueCategory(iss.category, iss.type) === 'FACT_CHECK'),
    [activeIssues]
  );
  const readabilityIssues = useMemo(
    () => activeIssues.filter((iss) => resolveIssueCategory(iss.category, iss.type) === 'READABILITY'),
    [activeIssues]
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
      activeIssues.filter((iss) => {
        const cat = resolveIssueCategory(iss.category, iss.type);
        const f = String(iss.target_field || iss.field || '');
        return (
          cat === 'GOOGLE_SEO' ||
          cat === 'GOOGLE_NEWS_STYLE' ||
          cat === 'EEAT' ||
          f === 'cta' ||
          f === 'cta_label' ||
          f === 'cta_url' ||
          f === 'court_tip'
        );
      }),
    [activeIssues]
  );

  const hasErrorIssues = useMemo(
    () => activeIssues.some((iss) => iss.severity === 'error'),
    [activeIssues]
  );
  const hasCriticalErrors =
    hasAudit &&
    (hasErrorIssues || (ignoredCount === 0 && Boolean(audit?.has_critical_errors)));

  const spellingErrorCount = !hasAudit
    ? 0
    : ignoredCount === 0
      ? Math.max(spellingIssues.length, Number(audit?.spelling_error_count ?? 0) || 0)
      : spellingIssues.length;
  const longSentenceCount = !hasAudit
    ? 0
    : ignoredCount === 0
      ? Math.max(longSentenceIssues.length, Number(audit?.long_sentence_count ?? 0) || 0)
      : longSentenceIssues.length;
  const longParagraphCount = !hasAudit
    ? 0
    : ignoredCount === 0
      ? Math.max(longParagraphIssues.length, Number(audit?.long_paragraph_count ?? 0) || 0)
      : longParagraphIssues.length;

  const passedGoogle =
    hasAudit &&
    readinessScore !== null &&
    readinessScore >= 85 &&
    !hasCriticalErrors &&
    audit.passed_google_standard !== false;
  const needsFixBeforePublish =
    hasAudit && readinessScore !== null && (hasCriticalErrors || readinessScore < 75);

  const gaugeRadius = 46;
  const gaugeCirc = 2 * Math.PI * gaugeRadius;
  const gaugePct = readinessScore !== null ? Math.min(100, Math.max(0, readinessScore)) : 0;
  const gaugeOffset = gaugeCirc * (1 - gaugePct / 100);
  const gaugeStroke =
    !hasAudit || readinessScore === null
      ? '#334155'
      : passedGoogle
        ? '#10b981'
        : hasCriticalErrors || readinessScore < 70
          ? '#ef4444'
          : '#f59e0b';
  const gaugeGlow =
    !hasAudit || readinessScore === null
      ? 'none'
      : passedGoogle
        ? 'drop-shadow(0 0 8px rgba(16,185,129,0.35))'
        : hasCriticalErrors || readinessScore < 70
          ? 'drop-shadow(0 0 8px rgba(239,68,68,0.3))'
          : 'drop-shadow(0 0 8px rgba(245,158,11,0.3))';

  const statusToneClass =
    !hasAudit || readinessScore === null
      ? 'bg-[#0f1726] border-slate-800 text-slate-400 asn-muted'
      : passedGoogle
        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300 asn-emerald'
        : hasCriticalErrors || readinessScore < 70
          ? 'bg-red-500/15 border-red-500/35 text-red-300 asn-rose'
          : 'bg-amber-500/15 border-amber-500/35 text-amber-300 asn-amber';

  const statusHeadline = !hasAudit || readinessScore === null
    ? 'CHỜ KIỂM ĐỊNH GOOGLE NEWS'
    : passedGoogle
      ? 'ĐẠT TIÊU CHUẨN GOOGLE NEWS'
      : needsFixBeforePublish
        ? 'CẦN SỬA LỖI TRƯỚC KHI ĐĂNG'
        : 'CẦN TỐI ƯU THÊM';

  const measuredKeyword =
    audit?.measured_focus_keyword ||
    audit?.effective_focus_keyword ||
    audit?.keyword_stats?.measured_focus_keyword ||
    audit?.keyword_stats?.focus_keyword ||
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

  const seoDensityTooHigh = measuredDensityPct !== null && measuredDensityPct > 2.8;
  const seoHasCritical = seoEeatIssues.some((iss) => iss.severity === 'error');
  const firstFixableSeoIssue = seoEeatIssues.find(isIssueAutoFixable) || null;
  const seoEeatNeedsWork =
    hasAudit &&
    (seoEeatIssues.length > 0 ||
      seoDensityTooHigh ||
      !audit.checklist?.seo_keywords?.ok ||
      !audit.checklist?.eeat?.ok);
  const copyrightNeedsWork = Boolean(
    hasAudit && audit.checklist?.copyright && !audit.checklist.copyright.ok
  );
  const readabilityChecklistWarn = Boolean(
    hasAudit &&
      longSentenceCount === 0 &&
      longParagraphCount === 0 &&
      audit.checklist?.readability &&
      !audit.checklist.readability.ok
  );

  const triggerFixGroup = (targetList, label) => {
    const fixable = (Array.isArray(targetList) ? targetList : []).filter(isIssueAutoFixable);
    if (fixable.length === 0) return;
    if (typeof onApplyFixList === 'function') {
      onApplyFixList(fixable, label);
    } else if (typeof onApplyFix === 'function') {
      onApplyFix(fixable[0]);
    }
  };

  const groupedIssues = useMemo(() => {
    const map = new Map();
    for (const cat of AUDIT_CATEGORY_ORDER) map.set(cat, []);
    for (const iss of activeIssues) {
      const cat = resolveIssueCategory(iss.category, iss.type);
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat).push(iss);
    }
    return Array.from(map.entries()).filter(([, list]) => list.length > 0);
  }, [activeIssues]);

  const controlsBusy = auditing || deepAuditing || optimizingAi || extendingArticle || busy;
  const lengthStatus = useMemo(
    () => computeLengthStatus(audit, draft, lengthPreset),
    [audit, draft, lengthPreset]
  );
  const duplicateIssues = useMemo(
    () => activeIssues.filter((iss) => (iss.stage4_kind || classifyStage4Issue(iss)) === 'DUPLICATE_SENTENCE'),
    [activeIssues]
  );
  const duplicateCount = Math.max(duplicateIssues.length, Number(audit?.duplicate_sentence_count || 0));

  return (
    <section
      className={`rounded-2xl bg-[#0b121e] border border-slate-800/80 space-y-3.5 ${
        compact ? 'p-3.5' : 'p-4'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 sporty-vi-heading m-0 inline-flex items-center gap-1.5">
          <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
          <span>KIỂM ĐỊNH GOOGLE NEWS</span>
        </h3>
        <div className="inline-flex items-center gap-1.5">
          {audit?.elapsed_ms > 0 && (
            <span className="font-mono text-[10px] text-slate-400 asn-muted">{audit.elapsed_ms}ms</span>
          )}
          {(auditing || deepAuditing) && (
            <Loader2 size={13} className="animate-spin text-emerald-400 shrink-0" />
          )}
        </div>
      </div>

      {/* Centered SVG Circular Progress Gauge + Honest Status Badge */}
      <div className="flex flex-col items-center gap-2">
        <div className="w-28 h-28 relative flex items-center justify-center">
          <svg viewBox="0 0 116 116" className="w-full h-full -rotate-90" aria-hidden="true">
            <circle cx="58" cy="58" r={gaugeRadius} fill="none" stroke="#1e293b" strokeWidth="8" />
            <circle
              cx="58"
              cy="58"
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
            <div className="text-xl font-extrabold text-white leading-none">
              {readinessScore !== null ? (
                <>
                  <span>{readinessScore}</span>
                  <span className="text-[11px] font-semibold text-slate-400 asn-muted">/100</span>
                </>
              ) : (
                <span className="text-slate-500 asn-muted text-base">--/100</span>
              )}
            </div>
            <div className="text-[8.5px] uppercase tracking-wider text-slate-400 asn-muted mt-1">
              GOOGLE NEWS
            </div>
          </div>
        </div>

        <div
          className={`w-full rounded-xl border px-3 py-1.5 text-center text-[11px] font-extrabold tracking-wide ${statusToneClass}`}
        >
          {statusHeadline}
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

      {/* Length Progress Bar (📏 body_word_count / min_words) + AI Extend Button */}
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
        {typeof onExtendArticle === 'function' &&
          (lengthStatus.isShort || lengthStatus.shortSectionCount > 0 || extendingArticle) && (
            <button
              type="button"
              disabled={controlsBusy}
              onClick={() => void onExtendArticle()}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 asn-amber text-[11px] font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {extendingArticle && <Loader2 size={12} className="animate-spin shrink-0" />}
              <span>{extendingArticle ? extendProgressText || 'Đang viết dài thêm…' : '✍️ AI viết dài thêm'}</span>
            </button>
          )}
      </div>

      {/* 4 Honest Status Rows (zero hardcoded green text) */}
      <div className="space-y-2 rounded-xl bg-[#090f1a] border border-slate-800/80 p-3 text-xs">
        {/* Row 1: Spelling & Compound Vocab */}
        <div className="flex items-center justify-between gap-2 min-h-[22px]">
          {!hasAudit ? (
            <span className="text-slate-500 asn-muted">• Chờ kiểm định chính tả &amp; từ ghép</span>
          ) : spellingErrorCount > 0 ? (
            <>
              <span className="text-red-300 asn-rose font-semibold leading-snug">
                🔴 {spellingErrorCount} lỗi chính tả / từ ghép
              </span>
              {[...spellingIssues, ...factCheckIssues].some(isIssueAutoFixable) && (
                <button
                  type="button"
                  disabled={controlsBusy}
                  onClick={() =>
                    triggerFixGroup(
                      [...spellingIssues, ...factCheckIssues],
                      `✓ Đã sửa nhanh ${spellingErrorCount} lỗi chính tả / từ ghép!`
                    )
                  }
                  className="bg-red-500/20 hover:bg-red-500/35 border border-red-500/40 text-red-100 text-[11px] font-semibold px-2 py-0.5 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                >
                  Sửa nhanh
                </button>
              )}
            </>
          ) : factCheckIssues.length > 0 ? (
            <>
              <span className="text-red-300 asn-rose font-semibold leading-snug">
                🔴 {factCheckIssues.length} lỗi số liệu cần đối chiếu
              </span>
              {factCheckIssues.some(isIssueAutoFixable) && (
                <button
                  type="button"
                  disabled={controlsBusy}
                  onClick={() =>
                    triggerFixGroup(factCheckIssues, '✓ Đã sửa nhanh lỗi số liệu!')
                  }
                  className="bg-red-500/20 hover:bg-red-500/35 border border-red-500/40 text-red-100 text-[11px] font-semibold px-2 py-0.5 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                >
                  Sửa nhanh
                </button>
              )}
            </>
          ) : (
            <span className="text-emerald-400 asn-emerald">✓ Chính tả tiếng Việt chuẩn</span>
          )}
        </div>

        {/* Row 2: Readability (Distinct Câu văn dài vs Đoạn văn dài) */}
        <div className="space-y-1.5">
          {!hasAudit ? (
            <div className="flex items-center min-h-[22px]">
              <span className="text-slate-500 asn-muted">• Chờ kiểm định độ dài câu &amp; đoạn</span>
            </div>
          ) : longSentenceCount > 0 || longParagraphCount > 0 ? (
            <>
              {longSentenceCount > 0 && (
                <div className="flex items-center justify-between gap-2 min-h-[22px]">
                  <span className="text-amber-300 asn-amber">
                    ⚠️ {longSentenceCount} câu văn dài
                  </span>
                  {longSentenceIssues.some(isIssueAutoFixable) && (
                    <button
                      type="button"
                      disabled={controlsBusy}
                      onClick={() =>
                        triggerFixGroup(
                          longSentenceIssues,
                          `✓ Đã tự ngắt ${longSentenceCount} câu văn dài!`
                        )
                      }
                      className="bg-[#131d2e] hover:bg-slate-800 border border-amber-500/35 text-amber-200 asn-amber text-[11px] font-medium px-2 py-0.5 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      Tự ngắt câu
                    </button>
                  )}
                </div>
              )}
              {longParagraphCount > 0 && (
                <div className="flex items-center justify-between gap-2 min-h-[22px]">
                  <span className="text-amber-300 asn-amber">
                    ⚠️ {longParagraphCount} đoạn văn dài
                  </span>
                  {longParagraphIssues.some(isIssueAutoFixable) && (
                    <button
                      type="button"
                      disabled={controlsBusy}
                      onClick={() =>
                        triggerFixGroup(
                          longParagraphIssues,
                          `✓ Đã tự ngắt ${longParagraphCount} đoạn văn dài!`
                        )
                      }
                      className="bg-[#131d2e] hover:bg-slate-800 border border-amber-500/35 text-amber-200 asn-amber text-[11px] font-medium px-2 py-0.5 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      Tự ngắt đoạn
                    </button>
                  )}
                </div>
              )}
            </>
          ) : readabilityChecklistWarn ? (
            <div className="flex items-center min-h-[22px]">
              <span className="text-amber-300 asn-amber">
                ⚠️ {audit.checklist?.readability?.message || 'Cần tối ưu độ dễ đọc trên Mobile'}
              </span>
            </div>
          ) : (
            <div className="flex items-center min-h-[22px]">
              <span className="text-emerald-400 asn-emerald">✓ Độ dài câu &amp; đoạn chuẩn Mobile</span>
            </div>
          )}
        </div>

        {/* Row 3: SEO & E-E-A-T + Measured Focus Keyword & Density */}
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 min-h-[22px]">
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
                    disabled={controlsBusy}
                    onClick={() =>
                      triggerFixGroup(
                        seoEeatIssues.length > 0 ? seoEeatIssues : [firstFixableSeoIssue],
                        '✓ Đã sửa nhanh lỗi SEO / CTA / Mẹo ra sân!'
                      )
                    }
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50 border ${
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
                      onClick={() => onSelectIssueField?.(seoEeatIssues[0].field, seoEeatIssues[0])}
                      className="bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-[11px] font-medium px-2 py-0.5 rounded-md transition cursor-pointer shrink-0"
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

          {hasAudit && measuredKeyword && (
            <div className="pl-1 text-[11px] text-slate-400 asn-muted flex items-center justify-between gap-2">
              <span className="truncate">
                🎯 Từ khóa: <strong className="text-slate-100">&ldquo;{measuredKeyword}&rdquo;</strong>
              </span>
              {measuredDensityPct !== null && (
                <span
                  className={`font-mono font-bold shrink-0 ${
                    seoDensityTooHigh
                      ? 'text-red-300 asn-rose'
                      : measuredDensityPct >= 0.8
                        ? 'text-emerald-300 asn-emerald'
                        : 'text-amber-300 asn-amber'
                  }`}
                >
                  {measuredDensityPct.toFixed(1)}%
                </span>
              )}
            </div>
          )}
        </div>

        {/* Row 4: Exclusivity / Originality & Duplicate Sentences */}
        <div className="flex items-center justify-between gap-2 min-h-[22px]">
          {!hasAudit ? (
            <span className="text-slate-500 asn-muted">• Chờ kiểm định bản quyền nội bộ</span>
          ) : duplicateCount > 0 ? (
            <>
              <span className="text-amber-300 asn-amber">⚠️ {duplicateCount} câu trùng lặp trong bài</span>
              {duplicateIssues.some(isIssueAutoFixable) && (
                <button
                  type="button"
                  disabled={controlsBusy}
                  onClick={() => triggerFixGroup(duplicateIssues, `✓ Đã xóa ${duplicateCount} câu trùng lặp!`)}
                  className="bg-[#131d2e] hover:bg-slate-800 border border-amber-500/35 text-amber-200 asn-amber text-[11px] font-medium px-2 py-0.5 rounded-md transition cursor-pointer shrink-0 disabled:opacity-50"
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

      <div className="grid grid-cols-1 gap-2 rounded-xl bg-[#090f1a] border border-slate-800/80 p-2.5">
        {COMPONENT_BARS.map(({ key, label }) => {
          const val = audit?.component_scores ? Number(audit.component_scores[key] ?? 0) : 0;
          const pct = Math.min(100, Math.max(0, Math.round((val / 25) * 100)));
          const barColor =
            !audit
              ? 'bg-slate-700'
              : val >= 21
                ? 'bg-emerald-400'
                : val >= 16
                  ? 'bg-amber-400'
                  : 'bg-red-400';
          return (
            <div key={key} className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-slate-300">{label}</span>
                <span className="font-mono font-bold text-slate-100">
                  {audit ? `${val}/25` : '—/25'}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                  style={{ width: `${audit ? pct : 0}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="font-semibold text-slate-300">
            {activeIssues.length > 0
              ? `Điểm cần rà soát (${activeIssues.length})`
              : audit
                ? '✓ Không có lỗi nổi bật'
                : 'Gợi ý chi tiết sẽ hiện khi soạn thảo'}
          </span>
          {ignoredCount > 0 && onRestoreIgnored && (
            <button
              type="button"
              onClick={onRestoreIgnored}
              className="inline-flex items-center gap-1 text-[10.5px] font-medium text-slate-400 asn-muted hover:text-slate-200 cursor-pointer bg-transparent border-0 p-0"
            >
              <RotateCcw size={10} />
              <span>Hiện lại ({ignoredCount})</span>
            </button>
          )}
        </div>

        {groupedIssues.length > 0 && (
          <div className="max-h-[240px] overflow-y-auto pr-1 space-y-2 [scrollbar-width:thin]">
            {groupedIssues.map(([cat, list]) => {
              const meta = AUDIT_CATEGORY_META[cat] || AUDIT_CATEGORY_META.GOOGLE_NEWS_STYLE;
              return (
                <div key={cat} className="space-y-1.5">
                  <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${meta.badgeClass}`}>
                    {meta.label} ({list.length})
                  </span>

                  {list.map((iss) => {
                    const id = iss.issue_id || iss.id;
                    const field = iss.target_field || iss.field || '';
                    const canFix = isIssueAutoFixable(iss);
                    const canRewrite =
                      isIssueSectionRewriteAction(iss) && typeof onRewriteSection === 'function';
                    const rewriteSecIdx = canRewrite ? getIssueSectionIndex(iss) : null;
                    const stage4Kind = iss.stage4_kind || classifyStage4Issue(iss);
                    const stage4Meta = stage4Kind ? STAGE4_ISSUE_META[stage4Kind] : null;
                    const isErr = iss.severity === 'error';
                    const isInfo = iss.severity === 'info';

                    return (
                      <div
                        key={id}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectIssueField?.(field, iss)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectIssueField?.(field, iss);
                          }
                        }}
                        className={`rounded-xl border p-2.5 space-y-1.5 transition cursor-pointer ${
                          isErr
                            ? 'bg-red-950/30 hover:bg-red-950/45 border-red-500/25'
                            : isInfo
                              ? 'bg-sky-950/25 hover:bg-sky-950/40 border-sky-400/25'
                              : 'bg-amber-950/25 hover:bg-amber-950/40 border-amber-500/25'
                        }`}
                      >
                        <div className="flex items-start gap-1.5 text-[11px] leading-snug">
                          {isErr ? (
                            <XCircle size={12} className="text-red-400 shrink-0 mt-0.5" />
                          ) : isInfo ? (
                            <Info size={12} className="text-sky-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle size={12} className="text-amber-400 shrink-0 mt-0.5" />
                          )}
                          <span className="text-slate-200 font-medium flex-1">
                            {stage4Meta && (
                              <span className="inline-block mr-1.5 px-1.5 py-0.5 rounded bg-slate-900/80 border border-slate-700 text-[9.5px] font-bold text-slate-200">
                                {stage4Meta.label}
                              </span>
                            )}
                            {iss.reason || iss.message || iss.badge_label}
                          </span>
                        </div>

                        {iss.exact_text && (
                          <div className="text-[10.5px] font-mono text-slate-400 asn-muted truncate pl-4">
                            &ldquo;{iss.exact_text}&rdquo;
                            {iss.suggestion_text ? ` → "${iss.suggestion_text.slice(0, 60)}"` : ''}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-1.5 pl-4">
                          {canFix && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onApplyFix?.(iss);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-[10.5px] font-semibold cursor-pointer"
                            >
                              <Check size={10} />
                              <span>
                                {cat === 'READABILITY'
                                  ? isLongSentenceIssue(iss)
                                    ? 'Tự ngắt câu'
                                    : 'Tự ngắt đoạn'
                                  : iss.action_label || 'Sửa nhanh'}
                              </span>
                            </button>
                          )}
                          {!canFix && canRewrite && rewriteSecIdx !== null && (
                            <button
                              type="button"
                              disabled={controlsBusy}
                              onClick={(e) => {
                                e.stopPropagation();
                                const secWords = countVietnameseWords(
                                  draft?.sections?.[rewriteSecIdx]?.body || ''
                                );
                                void onRewriteSection(
                                  rewriteSecIdx,
                                  buildExtendSectionInstruction(secWords, 150)
                                );
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/40 text-emerald-200 asn-emerald text-[10.5px] font-semibold cursor-pointer disabled:opacity-50"
                            >
                              <Sparkles size={10} />
                              <span>{iss.action_label || '✨ Viết lại mục'}</span>
                            </button>
                          )}
                          {onIgnoreIssue && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onIgnoreIssue(iss);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-transparent hover:bg-white/5 text-slate-400 asn-muted hover:text-slate-200 text-[10.5px] font-medium cursor-pointer border-0"
                            >
                              <EyeOff size={10} />
                              <span>Bỏ qua</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-2 pt-1">
        <button
          type="button"
          disabled={auditing || deepAuditing || optimizingAi || busy}
          onClick={() => onRunFastCpu?.()}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
        >
          {auditing ? (
            <Loader2 size={13} className="animate-spin text-emerald-400 shrink-0" />
          ) : (
            <Search size={13} className="text-slate-400 shrink-0" />
          )}
          <span>Quét nhanh (CPU)</span>
        </button>

        {onRunDeepAi && (
          <button
            type="button"
            disabled={auditing || deepAuditing || optimizingAi || busy}
            onClick={() => onRunDeepAi()}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
          >
            {deepAuditing ? (
              <Loader2 size={13} className="animate-spin shrink-0" />
            ) : (
              <Wand2 size={13} className="text-slate-400 shrink-0" />
            )}
            <span>
              {deepAuditing ? 'Ollama đang rà soát...' : 'AI Rà soát sâu (Ollama)'}
            </span>
          </button>
        )}

        {onRunAiOptimize && (
          <button
            type="button"
            disabled={auditing || deepAuditing || optimizingAi || busy}
            onClick={() => onRunAiOptimize()}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-[#131d2e] hover:bg-slate-800 border border-slate-700/80 text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-50"
          >
            {optimizingAi ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
            <span>{optimizingAi ? 'Đang tối ưu...' : '✨ AI Tự động tối ưu'}</span>
          </button>
        )}
      </div>
    </section>
  );
}
