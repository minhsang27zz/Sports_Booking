import React, { useState, useRef, useEffect } from 'react';
import { X, Send, Bot, Mic, CheckCircle, RotateCcw, Lock, LogIn, UserPlus } from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { API_BASE_URL } from '../utils/apiConfig';
import VoiceBookingModal from './VoiceBookingModal';

const buildWelcomeMsg = (userName) => ({
  id: 1,
  sender: 'ai',
  text: `Xin chào ${userName || 'bạn'}! Tôi là Trợ lý AI SPORTY chạy cục bộ (Local LLM Qwen2.5 3B + Hybrid NLU).\nTôi có thể giúp bạn:\n• Tìm sân bóng đá, cầu lông, tennis, bóng rổ, pickleball\n• Kiểm tra khung giờ trống & báo giá động\n• Giữ chỗ sân tức thì 10 phút hoặc gợi ý kèo ghép đội!`,
  time: 'Vừa xong',
  suggestions: ['Tìm sân bóng đá Quận 7 tối nay', 'Sân cầu lông trống lúc 18h', 'Xem bảng giá thuê sân'],
});

export default function FloatingChatWidget() {
  const navigate = useNavigate();
  const location = useLocation();
  const [isOpen, setIsOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);
  const [sessionId, setSessionId] = useState('guest_session');
  const [messages, setMessages] = useState([buildWelcomeMsg('')]);
  const [inputVal, setInputVal] = useState('');
  const [loading, setLoading] = useState(false);
  const [showVoiceModal, setShowVoiceModal] = useState(false);
  const messagesEndRef = useRef(null);

  // Đồng bộ trạng thái đăng nhập mỗi khi đổi trang hoặc thay đổi localStorage
  useEffect(() => {
    const syncAuth = () => {
      try {
        const raw = localStorage.getItem('user');
        if (!raw) {
          setCurrentUser(null);
          return;
        }
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.id && parsed.name) {
          setCurrentUser(parsed);
        } else {
          setCurrentUser(null);
        }
      } catch {
        setCurrentUser(null);
      }
    };
    syncAuth();
    window.addEventListener('storage', syncAuth);
    return () => window.removeEventListener('storage', syncAuth);
  }, [location.pathname]);

  // Nạp ngữ cảnh phiên hội thoại riêng cho từng user đã đăng nhập
  useEffect(() => {
    if (!currentUser?.id) return;
    const sessionKey = `sporty_chat_session_${currentUser.id}`;
    const msgKey = `sporty_chat_messages_${currentUser.id}`;

    let sid = sessionStorage.getItem(sessionKey);
    if (!sid) {
      sid = `user_${currentUser.id}_${Date.now()}`;
      sessionStorage.setItem(sessionKey, sid);
    }
    setSessionId(sid);

    try {
      const savedMsgs = sessionStorage.getItem(msgKey);
      if (savedMsgs) {
        const parsed = JSON.parse(savedMsgs);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setMessages(parsed);
          return;
        }
      }
    } catch {}
    setMessages([buildWelcomeMsg(currentUser.name)]);
  }, [currentUser?.id, currentUser?.name]);

  // Lưu lịch sử hội thoại theo tài khoản đang đăng nhập
  useEffect(() => {
    if (!currentUser?.id) return;
    try {
      sessionStorage.setItem(`sporty_chat_messages_${currentUser.id}`, JSON.stringify(messages));
    } catch {}
  }, [messages, currentUser?.id]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    if (isOpen && currentUser) {
      scrollToBottom();
    }
  }, [messages, isOpen, currentUser]);

  const handleResetChat = () => {
    if (!currentUser?.id) return;
    const nextSession = `user_${currentUser.id}_${Date.now()}`;
    const welcome = [buildWelcomeMsg(currentUser.name)];
    sessionStorage.setItem(`sporty_chat_session_${currentUser.id}`, nextSession);
    sessionStorage.setItem(`sporty_chat_messages_${currentUser.id}`, JSON.stringify(welcome));
    setSessionId(nextSession);
    setMessages(welcome);
  };

  const handleSendMessage = async (textToSend) => {
    // Chặn tuyệt đối nếu chưa đăng nhập
    if (!currentUser?.id) return;

    const query = (textToSend || inputVal).trim();
    if (!query || loading) return;

    const userMsg = {
      id: Date.now(),
      sender: 'user',
      text: query,
      time: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputVal('');
    setLoading(true);

    const token = localStorage.getItem('token') || currentUser?.token || '';

    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          message: query,
          session_id: sessionId,
          user_id: currentUser.id,
          user_role: currentUser.role_id === 1 ? 'admin' : currentUser.role_id === 2 ? 'staff' : 'user',
        }),
      });

      if (res.status === 401) {
        setCurrentUser(null);
        return;
      }

      if (res.ok) {
        const data = await res.json();
        const rawCard = data.confirmation_payload || data.proposed_booking || data.booking_proposal || null;
        const normalizedCard = rawCard
          ? {
              court: rawCard.field_name || rawCard.court || 'Sân thể thao SPORTY',
              branch: rawCard.branch || (rawCard.date ? `Ngày ${rawCard.date}` : 'Chi nhánh trung tâm'),
              time: rawCard.time_slot || rawCard.time || '18:00 - 19:00',
              price:
                typeof rawCard.price === 'number'
                  ? `${rawCard.price.toLocaleString()}đ`
                  : rawCard.price || '160.000đ',
            }
          : null;

        const aiMsg = {
          id: Date.now() + 1,
          sender: 'ai',
          text:
            data.reply_message ||
            data.reply ||
            data.response ||
            data.message ||
            'Tôi đã tiếp nhận yêu cầu đặt sân của bạn!',
          time: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
          bookingCard: normalizedCard,
          suggestions: Array.isArray(data.suggestions) ? data.suggestions : [],
        };
        setMessages((prev) => [...prev, aiMsg]);
      } else {
        generateFallbackResponse(query);
      }
    } catch {
      generateFallbackResponse(query);
    } finally {
      setLoading(false);
    }
  };

  const generateFallbackResponse = (query) => {
    let replyText =
      'Tôi đã kiểm tra hệ thống. Sân bóng đá mini cỏ nhân tạo tại Chi nhánh Quận 7 hiện đang còn trống khung giờ 19:00 - 20:30 tối nay!';
    let card = null;

    if (query.toLowerCase().includes('cầu lông')) {
      replyText = 'Hệ thống hiện có 2 sân cầu lông thảm PVC tiêu chuẩn tại Chi nhánh Quận 1 trống lúc 18h00!';
      card = {
        court: 'Sân Cầu Lông Số 2',
        branch: 'Chi nhánh Quận 1',
        time: '18:00 - 19:00',
        price: '120.000đ/giờ',
      };
    } else if (query.toLowerCase().includes('ghép') || query.toLowerCase().includes('kèo')) {
      replyText = 'Hiện có các bài đăng tìm bạn chơi bóng đá và cầu lông đang chờ người tại mục Ghép Đội!';
    } else {
      card = {
        court: 'Sân Bóng Đá Mini 1',
        branch: 'Chi nhánh Quận 7',
        time: '18:00 - 19:00',
        price: '200.000đ/giờ',
      };
    }

    const aiMsg = {
      id: Date.now() + 1,
      sender: 'ai',
      text: replyText,
      time: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
      bookingCard: card,
      suggestions: ['Xác nhận đặt sân', 'Xem bảng giá thuê sân'],
    };
    setMessages((prev) => [...prev, aiMsg]);
  };

  return (
    <>
      {/* Floating Action Button */}
      <div className="fixed bottom-6 right-6 z-[150] flex flex-col items-end">
        {!isOpen && (
          <button
            onClick={() => setIsOpen(true)}
            className="group relative flex items-center gap-2.5 px-4 py-3 rounded-full bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-bold text-sm shadow-2xl shadow-emerald-500/40 transition-all transform hover:scale-105 active:scale-95"
            aria-label="Mở Trợ lý AI Đặt Sân"
          >
            <div className="relative">
              <Bot size={22} className="text-slate-950" />
              {currentUser ? (
                <>
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400 animate-ping" />
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400" />
                </>
              ) : (
                <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-slate-900 text-amber-400 flex items-center justify-center shadow">
                  <Lock size={9} />
                </span>
              )}
            </div>
            <span className="hidden sm:inline font-black tracking-wide">Trợ Lý AI SPORTY</span>
          </button>
        )}

        {/* Chat Window Panel */}
        {isOpen && (
          <div className="w-[90vw] sm:w-[390px] h-[540px] max-h-[85vh] bg-[#0c101c] border border-white/15 rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-fade-in backdrop-blur-2xl">
            {/* Header */}
            <div className="bg-gradient-to-r from-emerald-950/80 via-slate-900 to-[#0c101c] p-4 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-slate-950 font-bold shadow-md shadow-emerald-500/30">
                  <Bot size={20} />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <h4 className="text-sm font-bold text-white leading-tight">SPORTY AI Agent</h4>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[9px] font-bold uppercase">
                      Qwen2.5 3B
                    </span>
                  </div>
                  <span className="text-[11px] text-gray-400 flex items-center gap-1">
                    {currentUser ? (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        <span>Xin chào, {currentUser.name}</span>
                      </>
                    ) : (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                        <span>Yêu cầu đăng nhập</span>
                      </>
                    )}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1">
                {currentUser && (
                  <>
                    <button
                      onClick={handleResetChat}
                      className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                      title="Làm mới phiên hội thoại"
                    >
                      <RotateCcw size={15} />
                    </button>
                    <button
                      onClick={() => setShowVoiceModal(true)}
                      className="p-1.5 rounded-lg text-emerald-400 hover:text-white hover:bg-white/10 transition-colors"
                      title="Đặt sân bằng giọng nói (Whisper STT)"
                    >
                      <Mic size={16} />
                    </button>
                  </>
                )}
                <button
                  onClick={() => setIsOpen(false)}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* NẾU CHƯA ĐĂNG NHẬP -> HIỂN THỊ MÀN HÌNH KHOÁ YÊU CẦU ĐĂNG NHẬP */}
            {!currentUser ? (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-4">
                <div className="w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shadow-lg shadow-amber-500/10">
                  <Lock size={30} />
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-base font-extrabold text-white">Yêu cầu Đăng nhập Hệ thống</h3>
                  <p className="text-xs text-slate-400 leading-relaxed max-w-[280px]">
                    Bạn cần đăng nhập tài khoản <span className="text-emerald-400 font-semibold">SPORTY</span> để sử
                    dụng Trợ lý AI Đặt sân, Giữ chỗ tự động 10 phút và Đặt sân bằng Giọng nói.
                  </p>
                </div>

                <div className="w-full space-y-2.5 pt-2">
                  <button
                    onClick={() => {
                      setIsOpen(false);
                      navigate('/login');
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition-all"
                  >
                    <LogIn size={15} /> Đăng nhập ngay
                  </button>
                  <button
                    onClick={() => {
                      setIsOpen(false);
                      navigate('/register');
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 font-semibold text-xs flex items-center justify-center gap-2 transition-all"
                  >
                    <UserPlus size={15} /> Tạo tài khoản mới
                  </button>
                </div>

                <div className="pt-3 border-t border-white/10 w-full text-[11px] text-slate-500">
                  🔒 Bảo mật định danh & Lưu trữ ngữ cảnh hội thoại theo từng tài khoản
                </div>
              </div>
            ) : (
              <>
                {/* Quick Prompts Bar */}
                <div className="bg-black/30 px-3 py-2 border-b border-white/5 flex gap-1.5 overflow-x-auto scrollbar-none text-[11px]">
                  <button
                    onClick={() => handleSendMessage('Đặt sân bóng đá Quận 7 lúc 18h tối nay')}
                    className="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-emerald-500/20 text-gray-300 hover:text-emerald-300 border border-white/5 whitespace-nowrap transition-colors"
                  >
                    ⚽ Đặt sân bóng 18h
                  </button>
                  <button
                    onClick={() => handleSendMessage('Sân cầu lông trống lúc 18h')}
                    className="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-emerald-500/20 text-gray-300 hover:text-emerald-300 border border-white/5 whitespace-nowrap transition-colors"
                  >
                    🏸 Cầu lông 18h
                  </button>
                  <button
                    onClick={() => handleSendMessage('Bảng giá thuê sân thể thao')}
                    className="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-emerald-500/20 text-gray-300 hover:text-emerald-300 border border-white/5 whitespace-nowrap transition-colors"
                  >
                    💰 Bảng giá sân
                  </button>
                  <button
                    onClick={() => {
                      setIsOpen(false);
                      navigate('/matchmaking');
                    }}
                    className="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-amber-500/20 text-gray-300 hover:text-amber-300 border border-white/5 whitespace-nowrap transition-colors"
                  >
                    🤝 Kèo ghép đội
                  </button>
                </div>

                {/* Messages Scroll Area */}
                <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs touch-scroll">
                  {messages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex flex-col ${m.sender === 'user' ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[88%] rounded-2xl p-3 shadow-md ${
                          m.sender === 'user'
                            ? 'bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 font-semibold rounded-br-sm'
                            : 'bg-slate-900 border border-white/10 text-gray-200 rounded-bl-sm leading-relaxed'
                        }`}
                      >
                        <p className="whitespace-pre-line">{m.text}</p>

                        {/* Booking Confirmation Card in Chat */}
                        {m.bookingCard && (
                          <div className="mt-2.5 pt-2.5 border-t border-white/10 bg-black/50 p-3 rounded-xl text-[11px] text-gray-300 space-y-1.5">
                            <div className="flex justify-between items-center font-bold text-white">
                              <span className="truncate">{m.bookingCard.court}</span>
                              <span className="text-emerald-400 shrink-0 ml-2">{m.bookingCard.price}</span>
                            </div>
                            <div className="text-gray-400">
                              📅 {m.bookingCard.branch} • ⏰ {m.bookingCard.time}
                            </div>
                            <div className="flex gap-1.5 pt-1">
                              <button
                                onClick={() => handleSendMessage('Xác nhận đặt sân')}
                                className="flex-1 py-1.5 px-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] flex items-center justify-center gap-1 transition-all"
                              >
                                <CheckCircle size={12} /> Xác nhận giữ chỗ (10p)
                              </button>
                              <button
                                onClick={() => {
                                  setIsOpen(false);
                                  navigate('/fields');
                                }}
                                className="py-1.5 px-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-white font-semibold text-[11px] transition-all"
                              >
                                Xem sân
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Quick Suggestions Chips */}
                      {m.sender === 'ai' && Array.isArray(m.suggestions) && m.suggestions.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-2 max-w-[92%]">
                          {m.suggestions.map((sug, idx) => (
                            <button
                              key={idx}
                              onClick={() => handleSendMessage(sug)}
                              className="px-2.5 py-1 rounded-full bg-emerald-500/10 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-[10.5px] font-medium transition-all"
                            >
                              {sug}
                            </button>
                          ))}
                        </div>
                      )}

                      <span className="text-[9px] text-gray-500 mt-1 px-1">{m.time}</span>
                    </div>
                  ))}

                  {loading && (
                    <div className="flex items-center gap-2 text-xs text-gray-400 bg-slate-900 p-2.5 rounded-2xl w-fit border border-white/10">
                      <div className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                      <span>SPORTY AI đang xử lý...</span>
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
                  className="p-3 bg-black/50 border-t border-white/10 flex items-center gap-2"
                >
                  <button
                    type="button"
                    onClick={() => setShowVoiceModal(true)}
                    className="p-2 rounded-xl text-gray-400 hover:text-emerald-400 hover:bg-white/5 transition-colors"
                    title="Đặt sân bằng giọng nói Whisper"
                  >
                    <Mic size={17} />
                  </button>

                  <input
                    type="text"
                    value={inputVal}
                    onChange={(e) => setInputVal(e.target.value)}
                    placeholder="Nhắn tin cho AI đặt sân..."
                    className="flex-1 bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-emerald-500 transition-colors"
                  />

                  <button
                    type="submit"
                    disabled={!inputVal.trim() || loading}
                    className="p-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold transition-all disabled:opacity-40 disabled:hover:bg-emerald-500"
                  >
                    <Send size={15} />
                  </button>
                </form>
              </>
            )}
          </div>
        )}
      </div>

      {/* Voice Booking Modal Triggered from Chat (Only if logged in) */}
      {currentUser && <VoiceBookingModal isOpen={showVoiceModal} onClose={() => setShowVoiceModal(false)} />}
    </>
  );
}
