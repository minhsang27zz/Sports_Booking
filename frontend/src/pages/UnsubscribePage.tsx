import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import {
  MailX,
  CheckCircle2,
  AlertTriangle,
  Home,
  Settings,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';

type UnsubStatus = 'loading' | 'success' | 'error' | 'manual';

interface UnsubResponse {
  success?: boolean;
  unsubscribed?: boolean;
  email?: string | null;
  phone?: string | null;
  message?: string | null;
}

const UnsubscribePage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const tokenParam = (searchParams.get('token') || '').trim();
  const emailParam = (searchParams.get('email') || '').trim();
  const phoneParam = (searchParams.get('phone') || '').trim();

  const [status, setStatus] = useState<UnsubStatus>(() =>
    tokenParam || emailParam || phoneParam ? 'loading' : 'manual'
  );
  const [confirmedEmail, setConfirmedEmail] = useState<string>(emailParam);
  const [confirmedPhone, setConfirmedPhone] = useState<string>(phoneParam);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');

  // Manual fallback form state (when navigating directly to /unsubscribe without query params)
  const [manualEmail, setManualEmail] = useState<string>('');
  const [manualPhone, setManualPhone] = useState<string>('');
  const [submittingManual, setSubmittingManual] = useState<boolean>(false);

  useEffect(() => {
    const prev = document.title;
    document.title = 'Hủy đăng ký nhận thông báo tiếp thị | SPORTY';
    return () => {
      document.title = prev;
    };
  }, []);

  const executeUnsubscribe = useCallback(
    async (payload: { token?: string; email?: string; phone?: string }) => {
      setStatus('loading');
      setErrorMessage('');
      try {
        const res = await axios.post<UnsubResponse>(
          `${API_BASE_URL}/api/marketing/unsubscribe`,
          payload
        );
        const data = res.data || {};
        if (data.success === false) {
          throw new Error(data.message || 'Liên kết hủy đăng ký không hợp lệ hoặc đã hết hạn.');
        }
        setConfirmedEmail(String(data.email || payload.email || '').trim());
        setConfirmedPhone(String(data.phone || payload.phone || '').trim());
        setStatusMessage(
          data.message ||
            'Bạn đã hủy đăng ký nhận email và tin tiếp thị từ SPORTY thành công.'
        );
        setStatus('success');

        // Sync local cached user preference if logged in
        try {
          const rawUser = localStorage.getItem('user');
          if (rawUser) {
            const parsed = JSON.parse(rawUser);
            if (parsed && typeof parsed === 'object') {
              parsed.email_notifications_enabled = false;
              localStorage.setItem('user', JSON.stringify(parsed));
              window.dispatchEvent(new Event('sporty:auth-changed'));
            }
          }
        } catch {
          // ignore local cache update error
        }
      } catch (err: any) {
        const msg =
          err?.response?.data?.detail ||
          err?.response?.data?.message ||
          err?.message ||
          'Liên kết hủy đăng ký không hợp lệ hoặc đã bị thay đổi. Vui lòng thử lại hoặc nhập Email bên dưới.';
        setErrorMessage(String(msg));
        setStatus('error');
      }
    },
    []
  );

  useEffect(() => {
    if (!tokenParam && !emailParam && !phoneParam) {
      setStatus('manual');
      return;
    }
    const payload: { token?: string; email?: string; phone?: string } = {};
    if (tokenParam) payload.token = tokenParam;
    if (emailParam) payload.email = emailParam;
    if (phoneParam) payload.phone = phoneParam;
    executeUnsubscribe(payload);
  }, [tokenParam, emailParam, phoneParam, executeUnsubscribe]);

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = manualEmail.trim();
    const cleanPhone = manualPhone.replace(/[\s.-]/g, '').trim();
    if (!cleanEmail && !cleanPhone) {
      setErrorMessage('Vui lòng nhập Email hoặc Số điện thoại muốn hủy đăng ký.');
      return;
    }
    setSubmittingManual(true);
    await executeUnsubscribe({
      ...(cleanEmail ? { email: cleanEmail } : {}),
      ...(cleanPhone ? { phone: cleanPhone } : {}),
    });
    setSubmittingManual(false);
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 pt-28 pb-16 relative z-10 sporty-unsub-page">
      <div className="w-full max-w-lg rounded-3xl bg-slate-950/90 backdrop-blur-xl border border-white/15 shadow-2xl p-6 sm:p-8 text-center">
        {status === 'loading' && (
          <div className="py-8 space-y-4">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center">
              <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
            </div>
            <h1 className="text-xl sm:text-2xl font-black sporty-unsub-white m-0">
              Đang xử lý yêu cầu hủy đăng ký...
            </h1>
            <p className="text-sm sporty-unsub-muted m-0">
              Hệ thống SPORTY đang xác thực liên kết và cập nhật tùy chọn bảo mật thông báo của bạn.
            </p>
          </div>
        )}

        {status === 'success' && (
          <div className="space-y-5">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-500/20 border border-emerald-400/50 flex items-center justify-center shadow-lg shadow-emerald-500/20">
              <CheckCircle2 className="w-9 h-9 text-emerald-400" />
            </div>
            <div className="space-y-2">
              <h1 className="text-xl sm:text-2xl font-black sporty-unsub-white m-0">
                Hủy đăng ký thành công
              </h1>
              <p className="text-sm leading-relaxed sporty-unsub-muted m-0">
                {statusMessage}
              </p>
            </div>

            {(confirmedEmail || confirmedPhone) && (
              <div className="rounded-2xl bg-slate-900/90 border border-emerald-400/30 px-4 py-3 text-xs sm:text-sm space-y-1">
                {confirmedEmail && (
                  <div className="sporty-unsub-emerald font-bold">
                    Email đã ngừng nhận tin tiếp thị: <span className="sporty-unsub-white">{confirmedEmail}</span>
                  </div>
                )}
                {confirmedPhone && (
                  <div className="sporty-unsub-emerald font-bold">
                    SĐT đã ngừng nhận tin tiếp thị: <span className="sporty-unsub-white">{confirmedPhone}</span>
                  </div>
                )}
              </div>
            )}

            <div className="rounded-2xl bg-slate-900/75 border border-white/10 p-3.5 text-left flex items-start gap-2.5 text-xs sporty-unsub-muted">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span className="sporty-unsub-muted">
                Lưu ý: Bạn sẽ không còn nhận email khuyến mãi, ưu đãi win-back hay bản tin sự kiện. Các thông báo giao dịch quan trọng (xác nhận đặt sân, mã QR check-in giải đấu) vẫn được đảm bảo khi bạn sử dụng dịch vụ.
              </span>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => navigate('/')}
                className="flex-1 py-3 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-sm flex items-center justify-center gap-2 border-0 cursor-pointer"
              >
                <Home className="w-4 h-4 text-slate-950" />
                <span className="sporty-unsub-dark">Quay về Trang chủ</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/profile')}
                className="py-3 px-4 rounded-2xl bg-slate-800 hover:bg-slate-700 border border-white/15 font-bold text-sm flex items-center justify-center gap-2 cursor-pointer sporty-unsub-white"
              >
                <Settings className="w-4 h-4" />
                <span className="sporty-unsub-white">Quản lý hồ sơ</span>
              </button>
            </div>
          </div>
        )}

        {status === 'error' && (
          <div className="space-y-5">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-rose-500/20 border border-rose-400/50 flex items-center justify-center">
              <AlertTriangle className="w-9 h-9 text-rose-400" />
            </div>
            <div className="space-y-2">
              <h1 className="text-xl sm:text-2xl font-black sporty-unsub-white m-0">
                Liên kết không hợp lệ hoặc đã hết hạn
              </h1>
              <p className="text-sm leading-relaxed sporty-unsub-rose m-0">
                {errorMessage}
              </p>
            </div>

            <form onSubmit={handleManualSubmit} className="space-y-3 text-left pt-1">
              <p className="text-xs sporty-unsub-muted m-0">
                Bạn vẫn có thể nhập trực tiếp Email hoặc Số điện thoại để ngừng nhận tin tiếp thị ngay lập tức:
              </p>
              <input
                type="email"
                value={manualEmail}
                onChange={(e) => setManualEmail(e.target.value)}
                placeholder="Nhập Email của bạn (VD: player@gmail.com)"
                className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-emerald-400"
              />
              <input
                type="tel"
                value={manualPhone}
                onChange={(e) => setManualPhone(e.target.value)}
                placeholder="Hoặc Số điện thoại (VD: 0912345678)"
                className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-emerald-400"
              />
              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={submittingManual}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-rose-500 hover:bg-rose-400 font-extrabold text-sm border-0 cursor-pointer sporty-unsub-white"
                >
                  {submittingManual ? 'Đang xử lý...' : 'Xác nhận hủy đăng ký'}
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/')}
                  className="py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 border border-white/15 font-bold text-sm cursor-pointer sporty-unsub-white"
                >
                  Về Trang chủ
                </button>
              </div>
            </form>
          </div>
        )}

        {status === 'manual' && (
          <div className="space-y-5">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-amber-500/20 border border-amber-400/45 flex items-center justify-center">
              <MailX className="w-8 h-8 text-amber-300" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-xl sm:text-2xl font-black sporty-unsub-white m-0">
                Hủy đăng ký nhận tin tiếp thị
              </h1>
              <p className="text-sm sporty-unsub-muted m-0">
                Nhập Email hoặc Số điện thoại của bạn để ngừng nhận email ưu đãi, khuyến mãi từ SPORTY.
              </p>
            </div>

            {errorMessage && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-400/40 px-3 py-2 text-xs font-semibold sporty-unsub-rose">
                {errorMessage}
              </div>
            )}

            <form onSubmit={handleManualSubmit} className="space-y-3 text-left">
              <input
                type="email"
                value={manualEmail}
                onChange={(e) => setManualEmail(e.target.value)}
                placeholder="Email của bạn (VD: player@gmail.com)"
                className="w-full rounded-xl bg-slate-900 border border-white/15 px-4 py-3 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-emerald-400"
              />
              <input
                type="tel"
                value={manualPhone}
                onChange={(e) => setManualPhone(e.target.value)}
                placeholder="Hoặc Số điện thoại (VD: 0912345678)"
                className="w-full rounded-xl bg-slate-900 border border-white/15 px-4 py-3 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-emerald-400"
              />
              <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
                <button
                  type="submit"
                  disabled={submittingManual}
                  className="flex-1 py-3 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-sm border-0 cursor-pointer"
                >
                  <span className="sporty-unsub-dark">
                    {submittingManual ? 'Đang cập nhật...' : 'Ngừng nhận tin tiếp thị'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/')}
                  className="py-3 px-4 rounded-2xl bg-slate-800 hover:bg-slate-700 border border-white/15 font-bold text-sm cursor-pointer sporty-unsub-white"
                >
                  Về Trang chủ
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      <style>{`
        .light-mode .sporty-unsub-page .sporty-unsub-white,
        .sporty-unsub-page .sporty-unsub-white { color: #ffffff !important; }
        .light-mode .sporty-unsub-page .sporty-unsub-muted,
        .sporty-unsub-page .sporty-unsub-muted { color: #cbd5e1 !important; }
        .light-mode .sporty-unsub-page .sporty-unsub-emerald,
        .sporty-unsub-page .sporty-unsub-emerald { color: #6ee7b7 !important; }
        .light-mode .sporty-unsub-page .sporty-unsub-rose,
        .sporty-unsub-page .sporty-unsub-rose { color: #fda4af !important; }
        .light-mode .sporty-unsub-page .sporty-unsub-dark,
        .sporty-unsub-page .sporty-unsub-dark { color: #052e16 !important; }
      `}</style>
    </div>
  );
};

export default UnsubscribePage;
