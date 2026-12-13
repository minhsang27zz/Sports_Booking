import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  X,
  Send,
  Bot,
  Mic,
  CheckCircle,
  RotateCcw,
  LogIn,
  Sparkles,
  ThumbsUp,
  ThumbsDown,
  CloudRain,
  AlertTriangle,
  Tag,
  Users,
  ShieldCheck,
  Star,
  Calendar,
  Clock,
  ArrowRight,
  Ban,
  BookOpen,
} from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { API_BASE_URL } from '../utils/apiConfig';
import { formatDateOnly, formatDateTime, formatTime, formatTimeRange } from '../utils/dateTime';
import ChatMarkdown from './ChatMarkdown';
import VoiceBookingModal from './VoiceBookingModal';

function readStoredUser() {
  try {
    const raw = localStorage.getItem('user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.id) {
      return {
        ...parsed,
        displayName: parsed.name || parsed.full_name || parsed.fullName || parsed.username || 'Bạn',
      };
    }
    return null;
  } catch {
    return null;
  }
}

const buildWelcomeMsg = (userName) => ({
  id: 1,
  sender: 'ai',
  text: `Xin chào **${userName || 'bạn'}**! Tôi là **Trợ lý AI Đặt sân SPORTY**.\nTôi có thể tư vấn trực tiếp cho bạn:\n• Gợi ý sân trống phù hợp theo **môn thể thao, chi nhánh, khung giờ & ngân sách**\n• Kiểm tra **giá động trực tiếp, mã ưu đãi** và **thời tiết / sân có mái che**\n• Tìm **kèo ghép đội** đang mở và giữ chỗ nhanh 10 phút sau khi bạn xác nhận.`,
  time: 'Vừa xong',
  suggestions: [
    'Tối nay muốn đá banh ở Quận 7',
    'Sân cầu lông có mái che cuối tuần tầm 150k',
    'Hôm nay có mã giảm giá nào không?',
    'Chính sách hủy sân và hoàn tiền',
  ],
});

const TOP_QUICK_PROMPTS = [
  { label: '⚽ Đá banh Q7 tối nay', query: 'Tối nay muốn đá banh ở Quận 7' },
  { label: '🌧️ Xem thời tiết & sân mái che', query: 'Kiểm tra thời tiết hôm nay và gợi ý sân có mái che' },
  { label: '🎟️ Mã giảm giá hôm nay', query: 'Hôm nay có mã giảm giá hay ưu đãi đặt sân nào không?' },
  { label: '🤝 Tìm kèo ghép đội', query: 'Tìm kèo ghép đội đang mở' },
];

function getBadgeClasses(badgeText) {
  const low = String(badgeText || '').toLowerCase();
  if (low.includes('khuyên chọn') || low.includes('đề xuất')) {
    return 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200 shadow-[0_0_10px_rgba(16,185,129,0.2)]';
  }
  if (low.includes('ưu đãi') || low.includes('giảm') || low.includes('%')) {
    return 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200';
  }
  if (low.includes('mái che') || low.includes('trong nhà')) {
    return 'bg-sky-500/15 border-sky-400/45 text-sky-200';
  }
  if (low.includes('đánh giá') || low.includes('★')) {
    return 'bg-amber-500/15 border-amber-400/40 text-amber-200';
  }
  if (low.includes('bảo trì') || low.includes('sự cố')) {
    return 'bg-rose-500/15 border-rose-400/45 text-rose-200';
  }
  if (low.includes('thời tiết') || low.includes('mưa')) {
    return 'bg-amber-500/15 border-amber-400/45 text-amber-200';
  }
  return 'bg-slate-800/90 border-slate-700 text-slate-200';
}

function deriveCardBadges(quote) {
  const out = [];
  const seen = new Set();
  const pushBadge = (label) => {
    const clean = String(label || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  };

  if (Array.isArray(quote?.badges)) {
    for (const b of quote.badges) pushBadge(b);
  }
  if (quote?.recommended && !out.some((b) => b.toLowerCase().includes('khuyên chọn'))) {
    out.unshift('Khuyên chọn');
  }
  if (
    Number(quote?.discount_percent) > 0 &&
    !out.some((b) => b.includes('%') || b.toLowerCase().includes('ưu đãi'))
  ) {
    pushBadge(`Giá ưu đãi -${Math.round(Number(quote.discount_percent))}%`);
  }
  if (quote?.is_indoor && !out.some((b) => b.toLowerCase().includes('mái che'))) {
    pushBadge('Có mái che');
  }
  return out;
}

export default function FloatingChatWidget() {
  const navigate = useNavigate();
  const location = useLocation();
  const [isOpen, setIsOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState(() => readStoredUser());
  const [sessionId, setSessionId] = useState(null);
  const [messages, setMessages] = useState(() => [buildWelcomeMsg(readStoredUser()?.displayName)]);
  const [inputVal, setInputVal] = useState('');
  const [loading, setLoading] = useState(false);
  const [cancellingHoldId, setCancellingHoldId] = useState(null);
  const [showVoiceModal, setShowVoiceModal] = useState(false);
  const [notice, setNotice] = useState('');

  const messagesEndRef = useRef(null);
  const requestRef = useRef(null);
  const accountRef = useRef(currentUser?.id ?? null);
  const prevAccountIdRef = useRef(currentUser?.id ?? null);

  // Sync auth across page navigation, localStorage storage events, and Auth.jsx custom event
  useEffect(() => {
    const syncAuth = () => {
      setCurrentUser(readStoredUser());
    };
    syncAuth();
    window.addEventListener('storage', syncAuth);
    window.addEventListener('sporty:auth-changed', syncAuth);
    return () => {
      window.removeEventListener('storage', syncAuth);
      window.removeEventListener('sporty:auth-changed', syncAuth);
    };
  }, [location.pathname]);

  const handleResetChat = useCallback((overrideName) => {
    requestRef.current?.abort();
    requestRef.current = null;
    setSessionId(null);
    setMessages([buildWelcomeMsg(overrideName ?? readStoredUser()?.displayName)]);
    setInputVal('');
    setNotice('');
    setLoading(false);
    setCancellingHoldId(null);
  }, []);

  // Preserve guest conversation when logging in; reset only on logout or switching between two different accounts
  useEffect(() => {
    const prevId = prevAccountIdRef.current;
    const nextId = currentUser?.id ?? null;
    accountRef.current = nextId;

    if (prevId === nextId) return;
    prevAccountIdRef.current = nextId;
    setShowVoiceModal(false);

    if (prevId !== null) {
      // Logged out or switched user account -> reset for privacy
      handleResetChat(currentUser?.displayName || '');
    } else if (nextId !== null) {
      // Transitioned from Guest -> Logged-in User: keep existing conversation!
      setMessages((prev) => {
        if (prev.length === 1 && prev[0].id === 1) {
          return [buildWelcomeMsg(currentUser?.displayName)];
        }
        return prev;
      });
      setNotice('');
    }
  }, [currentUser?.id, currentUser?.displayName, handleResetChat]);

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen, loading]);

  const formatPrice = (amount) => {
    const num = Number(amount);
    if (!Number.isFinite(num)) return '0 đ';
    return `${Math.round(num).toLocaleString('vi-VN')} đ`;
  };

  const isStaffOrAdmin =
    currentUser && (Number(currentUser.role_id) === 1 || Number(currentUser.role_id) === 2);

  const requestAI = async (path, body, message) => {
    if (requestRef.current) return;

    const isTransactional =
      path === 'agent/confirm-hold' ||
      path === 'agent/checkout' ||
      path === 'agent/cancel-hold';

    const token = localStorage.getItem('token');
    if (isTransactional && (!currentUser?.id || !token)) {
      setNotice('Vui lòng đăng nhập tài khoản khách hàng SPORTY để giữ chỗ hoặc thanh toán.');
      return;
    }

    const controller = new AbortController();
    requestRef.current = controller;
    const timeout = setTimeout(() => controller.abort('timeout'), 70000);
    const owner = currentUser?.id ?? null;
    const tokenSnapshot = token || null;

    setLoading(true);
    setNotice('');

    const time = formatTime(new Date());
    if (message) {
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), sender: 'user', text: message, time },
      ]);
      setInputVal('');
    }

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (tokenSnapshot) {
        headers.Authorization = `Bearer ${tokenSnapshot}`;
      }

      const res = await fetch(`${API_BASE_URL}/api/ai/${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...body, session_id: sessionId }),
        signal: controller.signal,
      });

      const data = await res.json().catch(() => ({}));
      if (
        controller.signal.aborted ||
        owner !== (accountRef.current ?? null) ||
        tokenSnapshot !== (localStorage.getItem('token') || null)
      ) {
        return;
      }

      if (!res.ok) {
        if (data.detail?.code === 'SESSION_UNAVAILABLE') {
          handleResetChat(currentUser?.displayName);
        }
        const detail =
          typeof data.detail === 'string'
            ? data.detail
            : data.detail?.message || data.message || data.error;
        setNotice(detail || 'Chưa nhận được kết quả từ SPORTY.');
        return;
      }

      if (path === 'agent/checkout') {
        if (
          data.paymentPath !== '/payment' ||
          !Number.isSafeInteger(data.bookingId) ||
          data.bookingId <= 0 ||
          !data.proposal
        ) {
          setNotice('SPORTY chưa trả về thông tin thanh toán hợp lệ.');
          return;
        }
        const proposal = data.proposal;
        const slots = (proposal.slotBreakdown || []).map((slot) => slot.startTime);
        setIsOpen(false);
        navigate(data.paymentPath, {
          state: {
            bookingId: data.bookingId,
            bookingCode: data.bookingCode,
            fieldName: proposal.fieldName,
            address: proposal.branchName,
            date: proposal.date,
            time: `${proposal.startTime}–${proposal.endTime}`,
            slots,
            totalHours: slots.length,
            slotDetails:
              data.slotDetails ||
              (proposal.slotBreakdown || []).map((slot) => ({
                ...slot,
                slot: slot.startTime,
                price: slot.finalSlotPrice ?? slot.effectivePrice,
              })),
            price: data.finalPrice,
            originalPrice: data.originalPrice,
            discountAmount: data.discountAmount,
            appliedVoucherCode: data.appliedVoucherCode,
            isPriceLocked: true,
            checkoutSource: 'chat',
          },
        });
        return;
      }

      if (!data.session_id || typeof data.reply_message !== 'string') {
        setNotice('SPORTY trả về phản hồi không đầy đủ.');
        return;
      }

      setSessionId(data.session_id);
      setMessages((prev) => [
        ...prev.slice(-29),
        {
          id: crypto.randomUUID(),
          sender: 'ai',
          text: data.reply_message,
          time,
          source: data.source,
          route: data.route,
          trace_id: data.trace_id || null,
          proposal: data.proposal || null,
          options: Array.isArray(data.options) ? data.options : null,
          hold: data.hold || null,
          holdCancelled: false,
          citations: Array.isArray(data.citations) ? data.citations : null,
          suggestions: Array.isArray(data.suggestions) ? data.suggestions : [],
          weather_advisory: data.weather_advisory || null,
          promotions: Array.isArray(data.promotions) ? data.promotions : null,
          matchmaking: Array.isArray(data.matchmaking) ? data.matchmaking : null,
          guardrail_blocked: Boolean(data.guardrail_blocked),
          feedback: null,
        },
      ]);
    } catch {
      if (!controller.signal.aborted || controller.signal.reason === 'timeout') {
        setNotice('Chưa kết nối được trợ lý SPORTY. Bạn có thể thử lại.');
      }
    } finally {
      clearTimeout(timeout);
      if (requestRef.current === controller) {
        requestRef.current = null;
        setLoading(false);
      }
    }
  };

  const handleCancelHold = async (messageId, proposalId) => {
    const token = localStorage.getItem('token');
    if (!currentUser?.id || !token) {
      setNotice('Bạn cần đăng nhập để hủy giữ chỗ.');
      return;
    }
    if (cancellingHoldId || loading) return;

    setCancellingHoldId(messageId);
    setNotice('');
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/agent/cancel-hold`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          session_id: sessionId,
          proposal_id: proposalId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail =
          typeof data.detail === 'string'
            ? data.detail
            : data.detail?.message || data.message || 'Không thể hủy giữ chỗ lúc này.';
        setNotice(detail);
        return;
      }

      if (data.session_id) setSessionId(data.session_id);

      const time = formatTime(new Date());
      setMessages((prev) => {
        const updated = prev.map((msg) =>
          msg.id === messageId ? { ...msg, holdCancelled: true } : msg
        );
        if (typeof data.reply_message === 'string' && data.reply_message.trim()) {
          return [
            ...updated.slice(-29),
            {
              id: crypto.randomUUID(),
              sender: 'ai',
              text: data.reply_message,
              time,
              trace_id: data.trace_id || null,
              suggestions: Array.isArray(data.suggestions)
                ? data.suggestions
                : ['Tìm khung giờ khác', 'Xem sân có mái che', 'Xem mã giảm giá hôm nay'],
              feedback: null,
            },
          ];
        }
        return updated;
      });
    } catch {
      setNotice('Không thể kết nối máy chủ để hủy giữ chỗ. Vui lòng thử lại.');
    } finally {
      setCancellingHoldId(null);
    }
  };

  const handleFeedback = async (msg, msgIndex, rating) => {
    if (msg.feedback) return;

    let prevUserMsg = '';
    for (let k = msgIndex - 1; k >= 0; k -= 1) {
      if (messages[k]?.sender === 'user') {
        prevUserMsg = messages[k].text;
        break;
      }
    }

    setMessages((prev) =>
      prev.map((item) => (item.id === msg.id ? { ...item, feedback: rating } : item))
    );

    try {
      const headers = { 'Content-Type': 'application/json' };
      const token = localStorage.getItem('token');
      if (token) headers.Authorization = `Bearer ${token}`;

      await fetch(`${API_BASE_URL}/api/ai/feedback`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          trace_id: msg.trace_id || null,
          session_id: sessionId || null,
          rating,
          user_query: prevUserMsg,
          ai_response: msg.text,
        }),
      });
    } catch {
      // Keep optimistic acknowledgement gracefully without disrupting chat
    }
  };

  const handleSendMessage = (textToSend) => {
    const query = (textToSend ?? inputVal).trim();
    if (!query || loading) return;
    const latest = messages.at(-1);
    requestAI('chat', { message: query, proposal_id: latest?.proposal?.id }, query);
  };

  const latestAiIndex = (() => {
    for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
      if (messages[idx].sender === 'ai') return idx;
    }
    return -1;
  })();

  const renderQuoteDetails = (quote) => {
    const badges = deriveCardBadges(quote);
    const hasDiscount =
      Number(quote.base_total) > 0 && Number(quote.base_total) > Number(quote.total);
    const ratingVal = Number(quote.rating);
    const hasRating = Number.isFinite(ratingVal) && ratingVal > 0;
    const slots = Array.isArray(quote.slotBreakdown) ? quote.slotBreakdown : [];

    return (
      <div className="space-y-1.5">
        {/* Field Name + Real Rating */}
        <div className="flex items-start justify-between gap-2">
          <div className="font-bold text-[12px] text-white leading-snug">{quote.fieldName}</div>
          {hasRating && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/40 text-amber-300 text-[10px] font-bold shrink-0">
              <Star size={10} className="fill-amber-300 text-amber-300" />
              <span>{ratingVal.toFixed(1)}</span>
            </span>
          )}
        </div>

        {/* Advisor Badges */}
        {badges.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {badges.map((badge, bIdx) => (
              <span
                key={`${badge}-${bIdx}`}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[9.5px] font-bold ${getBadgeClasses(badge)}`}
              >
                {badge.toLowerCase().includes('khuyên chọn') && (
                  <Sparkles size={9} className="text-emerald-300 shrink-0" />
                )}
                <span>{badge}</span>
              </span>
            ))}
          </div>
        )}

        {/* Location & Schedule */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-slate-300">
          <span className="font-medium text-cyan-200">{quote.branchName}</span>
          <span className="text-slate-600">•</span>
          <span className="inline-flex items-center gap-1">
            <Calendar size={10} className="text-slate-400" />
            {formatDateOnly(quote.date)}
          </span>
          <span className="inline-flex items-center gap-1 font-mono text-slate-200">
            <Clock size={10} className="text-slate-400" />
            {formatTimeRange(quote.startTime, quote.endTime)}
          </span>
        </div>

        {/* Slot Breakdown */}
        {slots.length > 0 && (
          <div className="rounded-lg bg-[#090d16]/80 border border-white/5 px-2 py-1.5 space-y-0.5 text-[10.5px]">
            {slots.map((slot) => {
              const effPrice = Number(slot.finalSlotPrice ?? slot.effectivePrice ?? 0);
              const basePrice = Number(slot.basePrice ?? 0);
              const slotDiscounted = basePrice > 0 && basePrice > effPrice;
              return (
                <div
                  key={`${slot.startTime}-${slot.endTime}`}
                  className="flex items-center justify-between gap-2 text-slate-300"
                >
                  <span className="font-mono text-slate-400">
                    {formatTimeRange(slot.startTime, slot.endTime)}
                  </span>
                  <span className="flex items-center gap-1.5">
                    {slotDiscounted && (
                      <span className="line-through text-slate-500 text-[10px]">
                        {formatPrice(basePrice)}
                      </span>
                    )}
                    <span className="font-semibold text-slate-100">{formatPrice(effPrice)}/giờ</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* Price Summary */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[10.5px] text-slate-400 font-medium">Tổng tạm tính</span>
          <div className="flex items-center gap-1.5">
            {hasDiscount && (
              <span className="line-through text-slate-500 text-[11px] font-mono">
                {formatPrice(quote.base_total)}
              </span>
            )}
            <span className="font-extrabold text-[12.5px] text-emerald-400 font-mono">
              {formatPrice(quote.total)}
            </span>
          </div>
        </div>

        {/* Concise Advisor Reason */}
        {quote.advisor_reason && (
          <div className="flex items-start gap-1.5 text-[10.5px] text-cyan-200/90 bg-cyan-500/10 border border-cyan-500/20 rounded-lg px-2 py-1 leading-snug">
            <Sparkles size={11} className="text-cyan-400 shrink-0 mt-0.5" />
            <span>{quote.advisor_reason}</span>
          </div>
        )}

        {/* Real Weather Warning */}
        {quote.weather_warning && (
          <div className="flex items-start gap-1.5 text-[10.5px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2 py-1 leading-snug">
            <CloudRain size={11} className="text-amber-400 shrink-0 mt-0.5" />
            <span>{quote.weather_warning}</span>
          </div>
        )}

        {/* Real Facility Alert Warning */}
        {quote.facility_warning && (
          <div
            className={`flex items-start gap-1.5 text-[10.5px] rounded-lg px-2 py-1 leading-snug border ${
              String(quote.facility_alert_severity || '').toUpperCase() === 'CRITICAL_ALERT'
                ? 'text-rose-200 bg-rose-500/15 border-rose-500/40'
                : 'text-amber-200 bg-amber-500/10 border-amber-500/30'
            }`}
          >
            <AlertTriangle
              size={11}
              className={
                String(quote.facility_alert_severity || '').toUpperCase() === 'CRITICAL_ALERT'
                  ? 'text-rose-400 shrink-0 mt-0.5'
                  : 'text-amber-400 shrink-0 mt-0.5'
              }
            />
            <span>{quote.facility_warning}</span>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {/* Floating Action Button */}
      <div className="fixed bottom-5 right-4 sm:bottom-6 sm:right-6 z-[150] flex flex-col items-end">
        {!isOpen && (
          <button
            type="button"
            onClick={() => setIsOpen(true)}
            className="group relative flex items-center gap-2.5 px-4 py-3 rounded-full bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 hover:from-emerald-400 hover:via-teal-300 hover:to-cyan-300 text-slate-950 font-bold text-sm shadow-[0_10px_35px_rgba(16,185,129,0.45)] transition-all transform hover:scale-105 active:scale-95 cursor-pointer"
            aria-label="Mở Trợ lý AI Đặt Sân"
          >
            <div className="relative">
              <Bot size={22} className="text-slate-950" />
              <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-emerald-200 animate-ping" />
              <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-white shadow" />
            </div>
            <span className="hidden sm:inline font-black tracking-wide">Trợ Lý AI SPORTY</span>
          </button>
        )}

        {/* Chat Window Panel (Guest-Open + Logged-In Concierge) */}
        {isOpen && (
          <div className="w-[94vw] max-w-[420px] sm:w-[410px] h-[580px] max-h-[85vh] bg-[#090d16]/95 border border-emerald-500/20 rounded-3xl shadow-[0_24px_70px_rgba(0,0,0,0.8)] flex flex-col overflow-hidden backdrop-blur-2xl">
            {/* Header */}
            <div className="bg-gradient-to-r from-emerald-950/90 via-[#0f172a] to-[#090d16] px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-emerald-500 via-teal-400 to-cyan-400 flex items-center justify-center text-slate-950 font-bold shadow-md shadow-emerald-500/30 shrink-0">
                  <Bot size={20} />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <h4 className="text-sm font-extrabold text-white leading-tight truncate">
                      SPORTY AI Concierge
                    </h4>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/35 text-emerald-300 text-[9px] font-bold uppercase shrink-0">
                      Live
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-300 flex items-center gap-1.5 mt-0.5 truncate">
                    {currentUser ? (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                        <span className="truncate">Xin chào, {currentUser.displayName}</span>
                      </>
                    ) : (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse shrink-0" />
                        <span className="truncate text-cyan-200/90">Chế độ khách • Tư vấn mở</span>
                        <button
                          type="button"
                          onClick={() => {
                            setIsOpen(false);
                            navigate('/login');
                          }}
                          className="ml-0.5 inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-300 hover:text-emerald-200 underline underline-offset-2 shrink-0 cursor-pointer"
                        >
                          Đăng nhập
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => handleResetChat(currentUser?.displayName)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                  title="Làm mới phiên hội thoại"
                  aria-label="Làm mới phiên hội thoại"
                >
                  <RotateCcw size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => setShowVoiceModal(true)}
                  className="p-1.5 rounded-lg text-emerald-400 hover:text-emerald-200 hover:bg-emerald-500/15 transition-colors cursor-pointer"
                  title="Đặt sân bằng giọng nói (Whisper STT)"
                  aria-label="Đặt sân bằng giọng nói"
                >
                  <Mic size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                  aria-label="Đóng khung chat"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Top Open-Ended Quick Prompts Bar */}
            <div className="bg-[#0b1120]/95 px-3 py-2 border-b border-white/5 flex gap-1.5 overflow-x-auto scrollbar-none text-[11px] shrink-0">
              {TOP_QUICK_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  disabled={loading}
                  onClick={() => handleSendMessage(item.query)}
                  className="px-2.5 py-1 rounded-full bg-slate-900/90 hover:bg-emerald-500/15 text-slate-300 hover:text-emerald-200 border border-slate-700/80 hover:border-emerald-500/40 whitespace-nowrap transition-all disabled:opacity-50 cursor-pointer"
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Messages Scroll Area */}
            <div className="flex-1 overflow-y-auto px-3.5 py-3.5 space-y-3.5 text-xs touch-scroll">
              {messages.map((m, index) => {
                const isLatestMsg = index === messages.length - 1;
                const isLatestAi = index === latestAiIndex;

                return (
                  <div
                    key={m.id}
                    className={`flex flex-col ${m.sender === 'user' ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 shadow-md ${
                        m.sender === 'user'
                          ? 'bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 font-semibold rounded-br-sm'
                          : 'bg-[#0f172a]/95 border border-slate-800/90 text-slate-200 rounded-bl-sm'
                      }`}
                    >
                      {/* Guardrail Protection Pill */}
                      {m.guardrail_blocked && (
                        <div className="mb-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-200 text-[10px] font-bold">
                          <ShieldCheck size={11} className="text-amber-300" />
                          <span>Bảo vệ an toàn SPORTY</span>
                        </div>
                      )}

                      {/* Safe Markdown Text */}
                      <ChatMarkdown text={m.text} isUser={m.sender === 'user'} />

                      {/* Weather Advisory Strip */}
                      {m.weather_advisory?.warning_text && (
                        <div
                          className={`mt-2 flex items-start gap-1.5 rounded-xl px-2.5 py-2 text-[11px] border ${
                            m.weather_advisory.is_rain_risk
                              ? 'bg-amber-500/10 border-amber-400/35 text-amber-200'
                              : 'bg-cyan-500/10 border-cyan-400/30 text-cyan-200'
                          }`}
                        >
                          <CloudRain
                            size={13}
                            className={
                              m.weather_advisory.is_rain_risk
                                ? 'text-amber-400 shrink-0 mt-0.5'
                                : 'text-cyan-400 shrink-0 mt-0.5'
                            }
                          />
                          <span className="leading-snug">{m.weather_advisory.warning_text}</span>
                        </div>
                      )}

                      {/* Policy RAG Citations */}
                      {Array.isArray(m.citations) && m.citations.length > 0 && (
                        <div className="mt-2 pt-1.5 border-t border-white/5 flex flex-wrap gap-1">
                          {m.citations.map((citation, cIdx) => (
                            <span
                              key={citation.id || cIdx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950/70 border border-slate-700/80 text-[10px] text-slate-300"
                            >
                              <BookOpen size={10} className="text-cyan-400 shrink-0" />
                              <span>Nguồn · {citation.title}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Consultative Promotions Mini-Cards */}
                      {Array.isArray(m.promotions) && m.promotions.length > 0 && (
                        <div className="mt-2.5 space-y-1.5">
                          {m.promotions.slice(0, 4).map((promo, pIdx) => {
                            const discountBadge =
                              Number(promo.discount_percent) > 0
                                ? `-${Math.round(Number(promo.discount_percent))}%`
                                : Number(promo.discount_amount) > 0
                                  ? `-${formatPrice(promo.discount_amount)}`
                                  : null;
                            return (
                              <div
                                key={`${promo.code || 'promo'}-${pIdx}`}
                                className="rounded-xl bg-[#090d16]/90 border border-emerald-500/25 p-2.5 flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 font-mono text-[10.5px] font-extrabold text-emerald-300">
                                      <Tag size={10} />
                                      {promo.code}
                                    </span>
                                    {discountBadge && (
                                      <span className="text-[10.5px] font-bold text-cyan-300">
                                        {discountBadge}
                                      </span>
                                    )}
                                  </div>
                                  {promo.title && (
                                    <div className="text-[11px] font-semibold text-white mt-1 truncate">
                                      {promo.title}
                                    </div>
                                  )}
                                  {(promo.branch_name || promo.time_window) && (
                                    <div className="text-[10px] text-slate-400 mt-0.5 truncate">
                                      {[promo.branch_name, promo.time_window]
                                        .filter(Boolean)
                                        .join(' • ')}
                                    </div>
                                  )}
                                </div>
                                {promo.code && (
                                  <button
                                    type="button"
                                    disabled={loading}
                                    onClick={() =>
                                      handleSendMessage(`Áp mã giảm giá ${promo.code}`)
                                    }
                                    className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/45 text-[10.5px] font-bold text-emerald-200 whitespace-nowrap transition-all disabled:opacity-50 cursor-pointer shrink-0"
                                  >
                                    Áp mã {promo.code}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Matchmaking Mini-Cards */}
                      {Array.isArray(m.matchmaking) && m.matchmaking.length > 0 && (
                        <div className="mt-2.5 space-y-1.5">
                          {m.matchmaking.slice(0, 4).map((match, mkIdx) => (
                            <div
                              key={match.id || mkIdx}
                              className="rounded-xl bg-[#090d16]/90 border border-cyan-500/25 p-2.5 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/35 text-[9.5px] font-bold text-cyan-200">
                                    <Users size={10} />
                                    {match.sport_type || 'Ghép đội'}
                                  </span>
                                  {match.current_players !== undefined &&
                                    match.required_players !== undefined && (
                                      <span className="text-[10px] font-mono text-emerald-300">
                                        {match.current_players}/{match.required_players} người
                                      </span>
                                    )}
                                </div>
                                <div className="text-[11px] font-bold text-white mt-1 truncate">
                                  {match.title || match.field_name || 'Kèo giao lưu SPORTY'}
                                </div>
                                <div className="text-[10px] text-slate-400 mt-0.5 truncate">
                                  {[match.branch_name || match.field_name, formatDateOnly(match.match_date), formatTimeRange(match.time_slot)]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setIsOpen(false);
                                  navigate('/matchmaking');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/45 text-[10.5px] font-bold text-cyan-200 whitespace-nowrap transition-all cursor-pointer shrink-0"
                              >
                                <span>Xem kèo</span>
                                <ArrowRight size={11} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Consultative Options Cards */}
                      {Array.isArray(m.options) && m.options.length > 0 && (
                        <div className="mt-2.5 space-y-2">
                          {m.options.map((quote, optionIdx) => (
                            <div
                              key={`${quote.fieldId}-${quote.startTime}-${optionIdx}`}
                              className={`rounded-xl border p-2.5 transition-all ${
                                quote.recommended
                                  ? 'bg-emerald-950/25 border-emerald-500/45 shadow-[0_0_16px_rgba(16,185,129,0.12)]'
                                  : 'bg-[#090d16]/75 border-slate-800/95'
                              }`}
                            >
                              {renderQuoteDetails(quote)}

                              {isLatestMsg && (
                                <div className="mt-2 pt-2 border-t border-white/5 flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    disabled={loading}
                                    onClick={() => handleSendMessage(`Chọn sân ${optionIdx + 1}`)}
                                    className="w-full py-1.5 px-3 rounded-lg bg-gradient-to-r from-emerald-500/90 to-teal-400/90 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-extrabold text-[11px] flex items-center justify-center gap-1.5 transition-all disabled:opacity-50 cursor-pointer"
                                  >
                                    <CheckCircle size={12} />
                                    <span>Chọn sân {optionIdx + 1}</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}

                          {isLatestMsg && (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                              {m.options.length > 1 && (
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() => handleSendMessage('So sánh các sân vừa gợi ý')}
                                  className="flex-1 py-1.5 px-2.5 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/35 text-cyan-200 text-[10.5px] font-bold transition-all disabled:opacity-50 cursor-pointer"
                                >
                                  So sánh các sân
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() =>
                                  handleSendMessage('Thử sân khác hoặc đổi khung giờ')
                                }
                                className="flex-1 py-1.5 px-2.5 rounded-lg bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700 text-slate-200 text-[10.5px] font-semibold transition-all disabled:opacity-50 cursor-pointer"
                              >
                                Thử điều kiện khác
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Active Proposal & Hold Lifecycle Card */}
                      {m.proposal && (
                        <div className="mt-2.5 rounded-xl border border-emerald-500/35 bg-[#090d16]/85 p-3 space-y-2.5">
                          {renderQuoteDetails(m.proposal)}

                          {m.hold ? (
                            m.holdCancelled ? (
                              <div className="pt-2 border-t border-white/10 flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
                                <Ban size={13} className="text-rose-400 shrink-0" />
                                <span>
                                  Đã hủy giữ chỗ{' '}
                                  <code className="font-mono text-slate-300">
                                    {m.hold.holdToken}
                                  </code>
                                </span>
                              </div>
                            ) : (
                              <div className="pt-2 border-t border-emerald-500/25 space-y-2">
                                <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 p-2 space-y-1 text-[10.5px]">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-emerald-300 font-semibold">
                                      Mã giữ chỗ
                                    </span>
                                    <code className="font-mono font-bold text-white bg-slate-950/70 px-1.5 py-0.5 rounded">
                                      {m.hold.holdToken}
                                    </code>
                                  </div>
                                  {m.hold.expiresAt && (
                                    <div className="flex items-center justify-between gap-2 text-slate-300">
                                      <span>Hết hạn</span>
                                      <span className="font-mono text-amber-300">
                                        {formatDateTime(m.hold.expiresAt)}
                                      </span>
                                    </div>
                                  )}
                                </div>

                                {!currentUser ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setIsOpen(false);
                                      navigate('/login');
                                    }}
                                    className="w-full py-2 px-3 rounded-lg bg-gradient-to-r from-emerald-500 to-cyan-400 text-slate-950 font-extrabold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                                  >
                                    <LogIn size={13} />
                                    <span>Đăng nhập để tiếp tục thanh toán</span>
                                  </button>
                                ) : (
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={loading || cancellingHoldId === m.id}
                                      onClick={() =>
                                        requestAI('agent/checkout', {
                                          proposal_id: m.proposal.id,
                                        })
                                      }
                                      className="flex-1 py-2 px-3 rounded-lg bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-extrabold text-[11px] flex items-center justify-center gap-1 shadow-md shadow-emerald-500/20 transition-all disabled:opacity-50 cursor-pointer"
                                    >
                                      <span>Tiếp tục thanh toán</span>
                                      <ArrowRight size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={loading || cancellingHoldId === m.id}
                                      onClick={() => handleCancelHold(m.id, m.proposal.id)}
                                      className="py-2 px-2.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/40 text-rose-200 font-bold text-[11px] transition-all disabled:opacity-50 cursor-pointer"
                                    >
                                      {cancellingHoldId === m.id ? 'Đang hủy...' : 'Hủy giữ chỗ'}
                                    </button>
                                  </div>
                                )}
                              </div>
                            )
                          ) : (
                            isLatestMsg && (
                              <div className="pt-2 border-t border-white/10 space-y-2">
                                {!currentUser ? (
                                  <div className="space-y-1.5">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setIsOpen(false);
                                        navigate('/login');
                                      }}
                                      className="w-full py-2 px-3 rounded-lg bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 hover:from-emerald-400 hover:to-cyan-300 text-slate-950 font-extrabold text-[11px] flex items-center justify-center gap-1.5 shadow-md shadow-emerald-500/20 transition-all cursor-pointer"
                                    >
                                      <LogIn size={13} />
                                      <span>Đăng nhập để giữ chỗ</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={loading}
                                      onClick={() =>
                                        handleSendMessage('Thử sân khác hoặc đổi khung giờ')
                                      }
                                      className="w-full py-1.5 px-3 rounded-lg bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700 text-slate-200 font-semibold text-[10.5px] transition-all disabled:opacity-50 cursor-pointer"
                                    >
                                      Thử điều kiện khác
                                    </button>
                                  </div>
                                ) : (
                                  <div className="space-y-1.5">
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        disabled={loading || Boolean(isStaffOrAdmin)}
                                        title={
                                          isStaffOrAdmin
                                            ? 'Chỉ tài khoản khách hàng mới giữ chỗ qua chat'
                                            : 'Xác nhận giữ chỗ 10 phút với mức giá đã khóa'
                                        }
                                        onClick={() =>
                                          requestAI('agent/confirm-hold', {
                                            proposal_id: m.proposal.id,
                                          })
                                        }
                                        className="flex-1 py-2 px-3 rounded-lg bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-extrabold text-[11px] flex items-center justify-center gap-1.5 transition-all disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                                      >
                                        <CheckCircle size={13} />
                                        <span>Xác nhận giữ chỗ</span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={loading}
                                        onClick={() =>
                                          handleSendMessage('Thử sân khác hoặc đổi khung giờ')
                                        }
                                        className="py-2 px-2.5 rounded-lg bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700 text-slate-200 font-semibold text-[10.5px] transition-all disabled:opacity-50 cursor-pointer"
                                      >
                                        Thử điều kiện khác
                                      </button>
                                    </div>
                                    {isStaffOrAdmin && (
                                      <p className="text-[10px] text-amber-300/90">
                                        Chỉ tài khoản khách hàng mới giữ chỗ qua chat.
                                      </p>
                                    )}
                                  </div>
                                )}
                              </div>
                            )
                          )}
                        </div>
                      )}
                    </div>

                    {/* Contextual Follow-up Suggestions underneath ONLY the latest AI message */}
                    {isLatestAi && Array.isArray(m.suggestions) && m.suggestions.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2 max-w-[96%]">
                        {m.suggestions.map((sug, idx) => (
                          <button
                            key={`${sug}-${idx}`}
                            type="button"
                            disabled={loading}
                            onClick={() => handleSendMessage(sug)}
                            className="px-2.5 py-1 rounded-full bg-emerald-500/10 hover:bg-cyan-500/20 border border-emerald-500/35 hover:border-cyan-400/55 text-emerald-200 hover:text-cyan-100 text-[10.5px] font-semibold transition-all disabled:opacity-50 cursor-pointer"
                          >
                            {sug}
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Timestamp + 👍/👎 Feedback Row */}
                    <div className="flex items-center gap-2 mt-1 px-1">
                      <span className="text-[9.5px] text-slate-500">{m.time}</span>

                      {m.sender === 'ai' && m.id !== 1 && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleFeedback(m, index, 'thumbs_up')}
                            disabled={Boolean(m.feedback)}
                            aria-label="Phản hồi hữu ích"
                            title="Hữu ích"
                            className={`p-1 rounded-md transition-colors cursor-pointer disabled:cursor-default ${
                              m.feedback === 'thumbs_up'
                                ? 'text-emerald-400 bg-emerald-500/15'
                                : 'text-slate-500 hover:text-emerald-300 hover:bg-white/5'
                            }`}
                          >
                            <ThumbsUp size={11} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleFeedback(m, index, 'thumbs_down')}
                            disabled={Boolean(m.feedback)}
                            aria-label="Phản hồi chưa hữu ích"
                            title="Chưa hữu ích"
                            className={`p-1 rounded-md transition-colors cursor-pointer disabled:cursor-default ${
                              m.feedback === 'thumbs_down'
                                ? 'text-rose-400 bg-rose-500/15'
                                : 'text-slate-500 hover:text-rose-300 hover:bg-white/5'
                            }`}
                          >
                            <ThumbsDown size={11} />
                          </button>
                          {m.feedback && (
                            <span className="text-[9.5px] text-emerald-400/90 font-medium ml-0.5">
                              Đã ghi nhận
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {notice && (
                <div
                  role="alert"
                  className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2"
                >
                  <AlertTriangle size={13} className="text-amber-400 shrink-0 mt-0.5" />
                  <span>{notice}</span>
                </div>
              )}

              {loading && (
                <div className="flex items-center gap-2 text-xs text-cyan-200 bg-[#0f172a] px-3 py-2 rounded-2xl w-fit border border-emerald-500/25">
                  <div className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                  <span>SPORTY AI đang tư vấn...</span>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Input Bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage();
              }}
              className="p-3 bg-[#070b13]/95 border-t border-white/10 flex items-center gap-2 shrink-0"
            >
              <button
                type="button"
                onClick={() => setShowVoiceModal(true)}
                className="p-2 rounded-xl text-slate-400 hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors cursor-pointer"
                title="Đặt sân bằng giọng nói Whisper"
                aria-label="Nhập bằng giọng nói"
              >
                <Mic size={17} />
              </button>

              <input
                type="text"
                value={inputVal}
                onChange={(e) => setInputVal(e.target.value)}
                placeholder="Hỏi sân trống, giá ưu đãi, thời tiết..."
                className="flex-1 bg-[#0f172a] border border-slate-700/90 rounded-xl px-3.5 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400 transition-colors"
              />

              <button
                type="submit"
                disabled={!inputVal.trim() || loading}
                aria-label="Gửi tin nhắn"
                className="p-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-400 hover:from-emerald-400 hover:to-cyan-300 text-slate-950 font-bold transition-all disabled:opacity-40 cursor-pointer"
              >
                <Send size={15} />
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Voice Booking Modal (Dark Mode + Guest-Friendly Hint if no token) */}
      <VoiceBookingModal
        isOpen={showVoiceModal}
        onClose={() => setShowVoiceModal(false)}
        onTranscript={(text) => {
          setInputVal(text);
          setShowVoiceModal(false);
        }}
      />
    </>
  );
}
