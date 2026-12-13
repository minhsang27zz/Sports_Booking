import React from 'react';

/**
 * Safe, lightweight React Markdown renderer for SPORTY AI Concierge chat bubbles.
 * Supports headings (#, ##, ###), bold (**text**), inline code (`code`),
 * unordered bullet lists (•, -, *), and numbered lists (1., 2.).
 * Never uses dangerouslySetInnerHTML and strips stray unclosed `**` markers.
 */

function renderCodeSegments(text, keyPrefix, isUser) {
  const parts = String(text || '').split(/(`[^`\n]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      const code = part.slice(1, -1);
      return (
        <code
          key={`${keyPrefix}-c-${idx}`}
          className={
            isUser
              ? 'px-1.5 py-0.5 rounded bg-slate-950/20 text-slate-950 font-mono text-[11px] font-bold'
              : 'px-1.5 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-400/30 text-cyan-200 font-mono text-[11px]'
          }
        >
          {code}
        </code>
      );
    }
    // Strip any stray unmatched double asterisks so raw `**` never renders
    const clean = part.replace(/\*\*/g, '');
    return clean ? <React.Fragment key={`${keyPrefix}-t-${idx}`}>{clean}</React.Fragment> : null;
  });
}

function renderInlineMarkdown(line, keyPrefix, isUser) {
  const parts = String(line || '').split(/(\*\*[^*\n]+?\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      const inner = part.slice(2, -2);
      return (
        <strong
          key={`${keyPrefix}-b-${idx}`}
          className={isUser ? 'font-extrabold text-slate-950' : 'font-bold text-white'}
        >
          {renderCodeSegments(inner, `${keyPrefix}-bi-${idx}`, isUser)}
        </strong>
      );
    }
    return (
      <React.Fragment key={`${keyPrefix}-p-${idx}`}>
        {renderCodeSegments(part, `${keyPrefix}-pi-${idx}`, isUser)}
      </React.Fragment>
    );
  });
}

export default function ChatMarkdown({ text, isUser = false, className = '' }) {
  const raw = String(text ?? '');
  if (!raw.trim()) return null;

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Markdown heading: #, ##, ###
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = headingMatch[2];
      blocks.push(
        <div
          key={`h-${i}`}
          className={
            isUser
              ? 'font-extrabold text-slate-950 leading-snug'
              : level === 1
                ? 'text-[13px] font-extrabold text-emerald-300 leading-snug'
                : 'text-[12.5px] font-bold text-white leading-snug'
          }
        >
          {renderInlineMarkdown(content, `h-${i}`, isUser)}
        </div>
      );
      i += 1;
      continue;
    }

    // Unordered list block: •, -, *
    if (/^(?:[•●▪]|[-*])\s+/.test(trimmed)) {
      const items = [];
      const startIdx = i;
      while (i < lines.length && /^(?:[•●▪]|[-*])\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^(?:[•●▪]|[-*])\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${startIdx}`} className="space-y-1 my-0.5">
          {items.map((item, idx) => (
            <li key={`li-${startIdx}-${idx}`} className="flex items-start gap-1.5 leading-relaxed">
              <span
                aria-hidden="true"
                className={
                  isUser
                    ? 'text-slate-900 font-bold mt-[1px] shrink-0'
                    : 'text-emerald-400 font-bold mt-[1px] shrink-0'
                }
              >
                •
              </span>
              <span className="min-w-0 flex-1">
                {renderInlineMarkdown(item, `ul-${startIdx}-${idx}`, isUser)}
              </span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered numbered list block: 1. / 1)
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      const startIdx = i;
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        const m = lines[i].trim().match(/^(\d+)[.)]\s+(.+)$/);
        if (m) {
          items.push({ num: m[1], content: m[2] });
        }
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${startIdx}`} className="space-y-1 my-0.5">
          {items.map((item, idx) => (
            <li key={`oli-${startIdx}-${idx}`} className="flex items-start gap-1.5 leading-relaxed">
              <span
                className={
                  isUser
                    ? 'font-mono text-[11px] font-extrabold text-slate-950 shrink-0'
                    : 'font-mono text-[11px] font-bold text-cyan-300 shrink-0'
                }
              >
                {item.num}.
              </span>
              <span className="min-w-0 flex-1">
                {renderInlineMarkdown(item.content, `ol-${startIdx}-${idx}`, isUser)}
              </span>
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Regular paragraph lines grouped until blank line or list/heading
    const paraLines = [];
    const startIdx = i;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3})\s+/.test(lines[i].trim()) &&
      !/^(?:[•●▪]|[-*])\s+/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`p-${startIdx}`} className="leading-relaxed break-words">
        {paraLines.map((pl, pIdx) => (
          <React.Fragment key={`pl-${startIdx}-${pIdx}`}>
            {pIdx > 0 && <br />}
            {renderInlineMarkdown(pl, `p-${startIdx}-${pIdx}`, isUser)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return <div className={`space-y-1.5 ${className}`}>{blocks}</div>;
}
