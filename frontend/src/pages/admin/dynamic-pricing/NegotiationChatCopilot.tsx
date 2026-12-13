import React, { useState, useRef, useEffect } from 'react';
import {
  Bot,
  Send,
  Sparkles,
  Zap,
  ThumbsUp,
  ThumbsDown,
  Cpu,
  User,
  Check,
  ShieldCheck,
  ShieldAlert,
} from 'lucide-react';
import type { NegotiationMessage } from './types';
import { formatVnd } from './types';

interface NegotiationChatCopilotProps {
  proposalId?: string;
  currentVersion: number;
  messages: NegotiationMessage[];
  negotiating: boolean;
  onSendMessage: (msg: string) => Promise<void>;
  onCompareVersion: (version: number) => void;
  onSubmitFeedback: (message: NegotiationMessage, rating: 'thumbs_up' | 'thumbs_down') => Promise<void>;
  feedbackMap: Record<number, 'thumbs_up' | 'thumbs_down'>;
}

const QUICK_CHIPS = [
  'Chỉ tăng tối đa +5% giờ cao điểm',
  'Giữ giá buổi sáng tối thiểu 150k',
  'Tăng giờ vàng từ 10% lên 20% (kiểm tra rào chắn 110%)',
  'Giải thích lý do giảm giá sân Mini C buổi sáng',
  'So sánh doanh thu nếu không giảm ngày mưa',
];

function renderFormattedText(text: string) {
  const lines = text.split('\n');
  return lines.map((line, lineIdx) => {
    // Parse inline **bold** và `code`
    const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
    return (
      <div key={lineIdx} className={line.trim() === '' ? 'h-1.5' : 'leading-relaxed'}>
        {tokens.map((tok, i) => {
          if (tok.startsWith('**') && tok.endsWith('**')) {
            return (
              <strong key={i} className="font-bold text-white">
                {tok.slice(2, -2)}
              </strong>
            );
          }
          if (tok.startsWith('`') && tok.endsWith('`')) {
            return (
              <code
                key={i}
                className="px-1 py-0.2 rounded bg-cyan-500/15 text-cyan-300 font-mono text-[10.5px]"
              >
                {tok.slice(1, -1)}
              </code>
            );
          }
          if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
            return (
              <em key={i} className="italic text-slate-300">
                {tok.slice(1, -1)}
              </em>
            );
          }
          return <React.Fragment key={i}>{tok}</React.Fragment>;
        })}
      </div>
    );
  });
}

export default function NegotiationChatCopilot({
  proposalId,
  currentVersion,
  messages,
  negotiating,
  onSendMessage,
  onCompareVersion,
  onSubmitFeedback,
  feedbackMap,
}: NegotiationChatCopilotProps) {
  const [input, setInput] = useState('');
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, [messages.length, negotiating]);

  const handleSend = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || negotiating || !proposalId) return;
    if (!textOverride) setInput('');
    await onSendMessage(content);
  };

  return (
    <div className="bg-[#0d1424]/92 border border-cyan-500/25 rounded-2xl backdrop-blur-xl shadow-2xl xl:sticky xl:top-2 h-[calc(100vh-115px)] min-h-[480px] max-h-[650px] flex flex-col overflow-hidden">
      {/* 1. Header Khung Chat Co-Pilot (shrink-0) */}
      <div className="shrink-0 p-3 border-b border-white/10 bg-gradient-to-r from-[#090d16] via-[#0d182d] to-[#090d16]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="relative p-2 rounded-xl bg-gradient-to-br from-emerald-500/25 to-cyan-500/25 border border-emerald-400/40 text-emerald-300 shrink-0">
              <Bot size={17} />
              <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 border-2 border-[#0d1424]" />
            </div>
            <div className="min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold text-white flex items-center gap-1.5 flex-wrap">
                <span className="truncate">SPORTY AI Pricing Co-Pilot</span>
                <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-[9.5px] font-mono text-cyan-300 shrink-0">
                  Qwen2.5 + RAG
                </span>
              </h3>
              <p className="text-[10.5px] text-slate-400 truncate">
                Giải đáp số liệu thật &amp; sửa bảng dự kiến nhiều vòng (v{currentVersion})
              </p>
            </div>
          </div>

          <span
            title="Mọi phép tính tiền chạy 100% qua rule_engine.py, khóa cứng Sàn 60% – Trần 110%"
            className="p-1.5 rounded-lg bg-orange-500/10 border border-orange-500/30 text-orange-300 shrink-0"
          >
            <ShieldCheck size={14} />
          </span>
        </div>
      </div>

      {/* 2. Luồng tin nhắn đàm phán (flex-1 min-h-0 overflow-y-auto với scrollbar mảnh) */}
      <div
        ref={messagesContainerRef}
        className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3 text-xs [scrollbar-width:thin] [scrollbar-color:rgba(6,182,212,0.35)_transparent]"
      >
        {messages.length === 0 && !negotiating && (
          <div className="p-4 rounded-xl bg-slate-900/80 border border-white/10 text-slate-400 text-center">
            Đang chờ SPORTY AI hoàn tất quét 4 công cụ MCP...
          </div>
        )}

        {messages.map((msg) => {
          const isAssistant = msg.role === 'assistant';
          const meta = (msg.metadata || {}) as Record<string, unknown>;
          const changedCount = Number(
            msg.changed_slots_count ?? meta.changed_slots_count ?? msg.changed_count ?? 0
          );
          const versionCreated =
            msg.version_created !== undefined
              ? Boolean(msg.version_created)
              : meta.version_created !== undefined
                ? Boolean(meta.version_created)
                : msg.action_type === 'REVISE_DRAFT' && changedCount > 0;
          const isGuardrailClamped =
            Boolean(msg.guardrail_clamped) ||
            Boolean(meta.guardrail_clamped) ||
            msg.action_type === 'GUARDRAIL_CLAMPED' ||
            (Array.isArray(meta.guardrail_warnings) && meta.guardrail_warnings.length > 0);
          const revDelta = Number(
            msg.revenue_delta ??
              msg.revenue_diff_vs_prev ??
              meta.revenue_delta ??
              meta.revenue_diff_vs_prev ??
              0
          );

          // Chỉ hiện nút đối chiếu phiên bản mới khi THỰC SỰ sinh phiên bản mới (version_created && changedCount > 0)
          const isReviseCard =
            isAssistant &&
            msg.action_type === 'REVISE_DRAFT' &&
            versionCreated &&
            changedCount > 0 &&
            msg.version_ref > 1;
          const showGuardrailNoChangeBadge =
            isAssistant && isGuardrailClamped && (!versionCreated || changedCount === 0);
          const givenRating = feedbackMap[msg.id];

          const actionLabel = (() => {
            if (msg.action_type === 'AUTO_SCAN') return 'MCP Auto-Scan';
            if (msg.action_type === 'EXPLAIN') return 'Giải đáp';
            if (showGuardrailNoChangeBadge) return `Kẹp rào chắn (v${msg.version_ref})`;
            if (msg.action_type === 'REVISE_DRAFT') {
              return versionCreated && changedCount > 0
                ? `Sửa bảng → v${msg.version_ref}`
                : `Giữ nguyên v${msg.version_ref}`;
            }
            if (msg.action_type === 'APPROVE') return 'Đã duyệt Live';
            if (msg.action_type === 'REVOKED' || msg.action_type === 'REVOKE') {
              return 'Khôi phục giá gốc';
            }
            if (msg.action_type === 'REJECT') return 'Đã từ chối';
            return `v${msg.version_ref}`;
          })();

          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isAssistant ? 'items-start' : 'items-end'}`}
            >
              <div
                className={`max-w-[95%] rounded-2xl p-3 border ${
                  isAssistant
                    ? 'bg-slate-950/90 border-white/10 text-slate-200 rounded-tl-sm'
                    : 'bg-gradient-to-br from-cyan-600/30 to-emerald-600/25 border-cyan-400/40 text-white rounded-tr-sm'
                }`}
              >
                {/* Meta header của tin nhắn */}
                <div className="flex items-center justify-between gap-2 mb-1.5 text-[10px]">
                  <span className="font-bold flex items-center gap-1">
                    {isAssistant ? (
                      <>
                        <Sparkles size={11} className="text-emerald-400" />
                        <span className="text-emerald-300">SPORTY AI</span>
                      </>
                    ) : (
                      <>
                        <User size={11} className="text-cyan-300" />
                        <span className="text-cyan-200">Quản trị viên (Admin)</span>
                      </>
                    )}
                  </span>

                  <span
                    className={`font-mono ${
                      showGuardrailNoChangeBadge ? 'text-amber-300 font-bold' : 'text-slate-500'
                    }`}
                  >
                    {actionLabel}
                  </span>
                </div>

                {/* Nội dung tin nhắn */}
                <div className="space-y-1 text-[11.5px]">
                  {renderFormattedText(msg.content)}
                </div>

                {/* Huy hiệu Cảnh báo Rào chắn Guardrails khi yêu cầu bị kẹp (0 khung giờ đổi, KHÔNG tạo v2 ảo) */}
                {showGuardrailNoChangeBadge && (
                  <div className="mt-2.5 w-full flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-400/45 text-[11px] font-bold text-amber-200">
                    <ShieldAlert size={14} className="text-amber-400 shrink-0" />
                    <span>
                      Kẹp rào chắn 60%–110% • {changedCount} khung giờ đổi • Chênh lệch:{' '}
                      {revDelta > 0 ? '+' : ''}
                      {formatVnd(revDelta)}
                    </span>
                  </div>
                )}

                {/* Thẻ xác nhận cập nhật phiên bản v2, v3... (chỉ hiển thị khi có slot thực sự thay đổi) */}
                {isReviseCard && (
                  <div className="mt-2.5 space-y-1.5">
                    {isGuardrailClamped && (
                      <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-400/40 text-[10.5px] font-bold text-amber-200">
                        <ShieldAlert size={12} className="text-amber-400 shrink-0" />
                        <span>Đã kẹp an toàn trong rào chắn 60%–110%</span>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => onCompareVersion(msg.version_ref)}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-gradient-to-r from-cyan-500/20 to-emerald-500/20 hover:from-cyan-500/30 hover:to-emerald-500/30 border border-cyan-400/50 text-left transition-all"
                    >
                      <span className="flex items-center gap-1.5 text-[11px] font-bold text-cyan-200">
                        <Zap size={13} className="text-amber-400 shrink-0" />
                        <span>
                          Đã cập nhật {changedCount} khung giờ sang Bản dự kiến v{msg.version_ref} — Bấm để đối chiếu
                        </span>
                      </span>
                    </button>
                  </div>
                )}

                {/* Nút phản hồi 👍 / 👎 nối với POST /api/ai/feedback */}
                {isAssistant && (
                  <div className="mt-2 pt-2 border-t border-white/5 flex items-center justify-between text-[10px] text-slate-500">
                    <span className="font-mono truncate max-w-[140px]">
                      {msg.trace_id || `v${msg.version_ref}`}
                    </span>

                    <div className="flex items-center gap-1.5">
                      {givenRating ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                          <Check size={11} /> Đã gửi phản hồi Active Learning
                        </span>
                      ) : (
                        <>
                          <span className="text-slate-500">Hữu ích?</span>
                          <button
                            type="button"
                            onClick={() => onSubmitFeedback(msg, 'thumbs_up')}
                            title="Đánh giá câu trả lời chính xác (POST /api/ai/feedback)"
                            className="p-1 rounded hover:bg-emerald-500/20 text-slate-400 hover:text-emerald-300 transition-colors"
                          >
                            <ThumbsUp size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => onSubmitFeedback(msg, 'thumbs_down')}
                            title="Báo cáo câu trả lời cần hiệu chỉnh (Active Learning)"
                            className="p-1 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition-colors"
                          >
                            <ThumbsDown size={12} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {/* Hiệu ứng AI đang trích xuất & tính lại qua Rule Engine */}
        {negotiating && (
          <div className="flex items-start">
            <div className="p-3 rounded-2xl rounded-tl-sm bg-cyan-500/10 border border-cyan-500/35 text-cyan-200 text-[11.5px] flex items-center gap-2.5 max-w-[92%]">
              <Cpu size={16} className="text-cyan-400 animate-spin shrink-0" />
              <div>
                <div className="font-bold text-white">
                  AI đang phân tích &amp; chạy lại Rule Engine Python...
                </div>
                <div className="text-[10.5px] text-cyan-300/80">
                  Trích xuất ràng buộc JSON • Kiểm tra rào chắn 60%–110% • Tính lại doanh thu dự kiến
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 3. Dải Quick Chips gợi ý + Ô nhập tin nhắn & nút Gửi (shrink-0 luôn hiển thị 100%) */}
      <div className="shrink-0 border-t border-white/10 bg-[#090d16]">
        <div className="px-3.5 pt-2 pb-1.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
            Gợi ý hỏi đáp &amp; lệnh chỉnh bảng nhanh
          </div>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={negotiating || !proposalId}
                onClick={() => handleSend(chip)}
                className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-cyan-500/20 border border-white/10 hover:border-cyan-400/50 text-[10.5px] text-slate-200 hover:text-cyan-200 transition-all text-left disabled:opacity-40"
              >
                {chip}
              </button>
            ))}
          </div>
        </div>

        <div className="px-3.5 pb-3 pt-1.5 border-t border-white/5">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              disabled={negotiating || !proposalId}
              placeholder="Hỏi lý do hoặc yêu cầu AI sửa bảng (VD: Giữ giá buổi sáng tối thiểu 150k)..."
              className="flex-1 min-w-0 bg-slate-900/95 border border-white/15 focus:border-cyan-400/60 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="button"
              disabled={negotiating || !input.trim() || !proposalId}
              onClick={() => handleSend()}
              className="p-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 font-bold shadow-lg shadow-emerald-500/20 transition-all disabled:opacity-40 shrink-0"
              title="Gửi yêu cầu tới SPORTY AI"
            >
              <Send size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
