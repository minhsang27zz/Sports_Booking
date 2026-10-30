import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { MapPin, Clock, CheckCircle, XCircle, Loader2, Copy, AlertCircle } from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';

const POLL_INTERVAL = 3000; // ms
const EXPIRE_SEC   = 300;   // 5 phút

const Payment = () => {
  const location  = useLocation();
  const navigate  = useNavigate();
  const { fieldName, time, price, address, bookingId, bookingCode: initCode } = location.state || {};

  const [status, setStatus]       = useState('waiting'); // waiting | paid | expired | cancelled
  const [qrData, setQrData]       = useState(null);
  const [error,  setError]        = useState(null);
  const [timeLeft, setTimeLeft]   = useState(EXPIRE_SEC);
  const [bookingCode, setCode]    = useState(initCode || null);
  const [copied, setCopied]       = useState(false);
  const pollRef = useRef(null);

  // Parse price → số nguyên
  const numericAmount = (() => {
    if (typeof price === 'number') return price;
    const raw = parseInt(String(price || '0').replace(/[^0-9]/g, ''), 10);
    return String(price || '').toLowerCase().includes('k') ? raw * 1000 : raw;
  })();
  const priceDisplay = numericAmount.toLocaleString('vi-VN') + 'đ';

  // 1. Tạo QR
  useEffect(() => {
    if (!bookingId) { setError('Không tìm thấy thông tin đặt sân.'); return; }
    const fetchQR = async () => {
      try {
        const res  = await fetch(`${API_BASE_URL}/api/payment/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId }),
        });
        const data = await res.json();
        if (data.success) {
          setQrData(data);
          setCode(data.bookingCode);
        } else {
          setError(data.message || 'Không thể tạo mã QR.');
        }
      } catch {
        setError('Lỗi kết nối server khi tạo QR.');
      }
    };
    fetchQR();
  }, [bookingId]);

  // 2. Poll trạng thái booking mỗi 3s
  useEffect(() => {
    if (!bookingId || status !== 'waiting') return;
    pollRef.current = setInterval(async () => {
      try {
        const res  = await fetch(`${API_BASE_URL}/api/bookings/${bookingId}/payment-status`);
        const data = await res.json();
        if (!data.success) return;
        if (data.payment_status === 'paid') {
          clearInterval(pollRef.current);
          setStatus('paid');
        } else if (data.payment_status === 'expired') {
          clearInterval(pollRef.current);
          setStatus('expired');
        }
      } catch { }
    }, POLL_INTERVAL);
    return () => clearInterval(pollRef.current);
  }, [bookingId, status]);

  // 3. Countdown
  useEffect(() => {
    if (status !== 'waiting' || timeLeft <= 0) {
      if (timeLeft <= 0 && status === 'waiting') setStatus('expired');
      return;
    }
    const t = setTimeout(() => setTimeLeft(s => s - 1), 1000);
    return () => clearTimeout(t);
  }, [timeLeft, status]);

  const handleCancel = async () => {
    clearInterval(pollRef.current);
    if (bookingId) {
      try {
        await fetch(`${API_BASE_URL}/api/payment/cancel-booking/${bookingId}`, { method: 'POST' });
      } catch { }
    }
    setStatus('cancelled');
  };

  const handleCopy = () => {
    if (bookingCode) {
      navigator.clipboard.writeText(bookingCode).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      });
    }
  };

  const fmtCountdown = s => `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;
  const progressPct  = ((EXPIRE_SEC - timeLeft) / EXPIRE_SEC) * 100;
  const isUrgent     = timeLeft < 60;

  // ── Màn hình thành công ──
  if (status === 'paid') return (
    <div style={{ minHeight: '100vh', paddingTop: '120px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div className="text-center px-4 auth-fade-in" style={{ maxWidth: 480 }}>
        <div className="mb-4 d-inline-flex p-4 rounded-circle" style={{ background: 'rgba(46,204,113,0.12)', border: '2px solid #2ecc71' }}>
          <CheckCircle size={64} color="#2ecc71" />
        </div>
        <h2 className="text-white fw-black mb-2" style={{ letterSpacing: '-1px' }}>THANH TOÁN THÀNH CÔNG! 🎉</h2>
        <p className="text-muted mb-1">Mã đặt sân: <span className="text-white fw-bold">{bookingCode}</span></p>
        <p className="text-muted mb-4 px-3">Đơn hàng đã được xác nhận. Chúc bạn thi đấu vui vẻ!</p>
        <button onClick={() => navigate('/profile')} className="btn w-100 py-3 fw-black mb-3"
          style={{ borderRadius: 30, background: '#2ecc71', color: '#000', fontSize: '1rem' }}>
          XEM LỊCH SỬ ĐẶT SÂN
        </button>
        <button onClick={() => navigate('/fields')} className="btn btn-outline-light w-100 py-3 fw-semibold"
          style={{ borderRadius: 30 }}>
          TIẾP TỤC ĐẶT SÂN
        </button>
      </div>
    </div>
  );

  // ── Màn hình hết hạn / huỷ ──
  if (status === 'expired' || status === 'cancelled') return (
    <div style={{ minHeight: '100vh', paddingTop: '120px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div className="text-center px-4 auth-fade-in" style={{ maxWidth: 480 }}>
        <div className="mb-4 d-inline-flex p-4 rounded-circle" style={{ background: 'rgba(229,0,42,0.1)', border: '2px solid #E5002A' }}>
          <XCircle size={64} color="#E5002A" />
        </div>
        <h2 className="text-white fw-black mb-2">
          {status === 'cancelled' ? 'ĐÃ HUỶ GIAO DỊCH' : 'GIAO DỊCH HẾT HẠN'}
        </h2>
        <p className="text-muted mb-5 px-3">
          {status === 'cancelled'
            ? 'Bạn đã huỷ giao dịch. Đơn hàng sẽ bị xoá tự động sau ít phút.'
            : 'Hết 5 phút thanh toán. Vui lòng đặt lại sân nếu bạn vẫn có nhu cầu.'}
        </p>
        <button onClick={() => navigate(-1)} className="btn btn-outline-light w-100 py-3 fw-bold"
          style={{ borderRadius: 30 }}>
          QUAY LẠI ĐẶT SÂN
        </button>
      </div>
    </div>
  );

  // ── Màn hình chờ thanh toán ──
  return (
    <div style={{ minHeight: '100vh', paddingTop: 'clamp(80px, 11vh, 120px)', paddingBottom: '40px', position: 'relative', zIndex: 10 }}>
      <div className="container d-flex justify-content-center px-3 px-sm-4">
        <div style={{ width: '100%', maxWidth: '480px' }} className="auth-fade-in">

          {/* Title */}
          <div className="text-center mb-4">
            <h2 className="text-white fw-black mb-1" style={{ fontSize: 'clamp(1.4rem, 4vw, 1.8rem)', letterSpacing: '-1px' }}>
              Thanh Toán QR
            </h2>
            <div style={{ width: 36, height: 3, background: '#2ecc71', borderRadius: 2, margin: '8px auto 10px' }} />
            <p className="text-muted small">Quét mã bằng ứng dụng ngân hàng để hoàn tất đặt sân</p>
            {error && (
              <div className="alert alert-danger py-2 small d-flex align-items-center gap-2">
                <AlertCircle size={14} /> {error}
              </div>
            )}
          </div>

          {/* Thông tin đặt sân */}
          <div className="mb-3 p-3 rounded-4" style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.08)' }}>
            {bookingCode && (
              <div className="d-flex justify-content-between align-items-center mb-2">
                <span className="text-muted small">Mã đặt sân</span>
                <div className="d-flex align-items-center gap-2">
                  <span className="fw-black" style={{ color: '#2ecc71', letterSpacing: 1 }}>{bookingCode}</span>
                  <button onClick={handleCopy} className="btn btn-sm p-0 text-muted" style={{ lineHeight: 1 }}>
                    <Copy size={12} />
                  </button>
                  {copied && <span className="text-success" style={{ fontSize: '0.7rem' }}>Đã copy!</span>}
                </div>
              </div>
            )}
            <div className="d-flex justify-content-between align-items-start mb-2">
              <span className="text-muted small">Sân</span>
              <span className="text-white fw-bold text-end ms-2" style={{ maxWidth: '65%', wordBreak: 'break-word' }}>{fieldName || '—'}</span>
            </div>
            {address && (
              <div className="d-flex justify-content-between align-items-start mb-2">
                <span className="text-muted small d-flex align-items-center gap-1"><MapPin size={11} />Địa chỉ</span>
                <span className="text-white small text-end ms-2" style={{ maxWidth: '65%', wordBreak: 'break-word' }}>{address}</span>
              </div>
            )}
            <div className="d-flex justify-content-between align-items-center mb-2">
              <span className="text-muted small d-flex align-items-center gap-1"><Clock size={11} />Thời gian</span>
              <span className="text-white fw-bold">{time || '—'}</span>
            </div>
            <hr style={{ borderColor: 'rgba(255,255,255,0.08)', margin: '10px 0' }} />
            <div className="d-flex justify-content-between align-items-center">
              <span className="text-muted fw-bold small">TỔNG TIỀN</span>
              <span className="fw-black" style={{ color: '#2ecc71', fontSize: '1.2rem' }}>{priceDisplay}</span>
            </div>
          </div>

          {/* QR Card */}
          <div className="mb-3" style={{
            background: '#fff', borderRadius: 20, overflow: 'hidden',
            boxShadow: '0 0 40px rgba(46,204,113,0.2), 0 20px 40px rgba(0,0,0,0.4)'
          }}>
            {/* Header */}
            <div className="d-flex align-items-center justify-content-between px-4 py-3" style={{ borderBottom: '1px solid #f0f0f0' }}>
              <span style={{ color: '#E5002A', fontStyle: 'italic', fontWeight: 900, fontSize: '1.3rem' }}>
                Viet<span style={{ color: '#0055A5' }}>QR</span>
              </span>
              <span style={{ color: '#0055A5', fontWeight: 900, fontSize: '1rem', letterSpacing: 1 }}>MB BANK</span>
            </div>

            {/* Tài khoản */}
            <div className="px-4 py-2 text-center" style={{ background: '#f8f9fa', borderBottom: '1px solid #eee' }}>
              <p className="m-0 fw-black text-dark" style={{ fontSize: '0.95rem', letterSpacing: 0.5 }}>TRUONG MINH SANG</p>
              <p className="m-0 text-secondary fw-bold" style={{ fontSize: '1rem', letterSpacing: 2 }}>270320057979</p>
            </div>

            {/* QR Image */}
            <div className="d-flex flex-column align-items-center px-4 py-4">
              {qrData ? (
                <img src={qrData.qrUrl} alt="VietQR" style={{ width: 210, height: 210, borderRadius: 12, display: 'block' }} />
              ) : (
                <div className="d-flex align-items-center justify-content-center"
                  style={{ width: 210, height: 210, background: '#f0f0f0', borderRadius: 12 }}>
                  <div className="spinner-border text-success" />
                </div>
              )}

              {/* Logo + Nội dung */}
              <div className="d-flex align-items-center justify-content-center gap-3 mt-3">
                <span style={{ fontSize: '0.8rem', color: '#0055A5', fontWeight: 700, fontStyle: 'italic' }}>
                  napas<span style={{ color: '#E5002A' }}>247</span>
                </span>
                <span style={{ color: '#ccc' }}>|</span>
                <span style={{ fontSize: '0.8rem', color: '#0055A5', fontWeight: 700 }}>✦ MB</span>
              </div>

              {bookingCode && (
                <div className="text-center mt-2">
                  <p className="m-0 text-secondary" style={{ fontSize: '0.75rem' }}>
                    Nội dung: <strong>{bookingCode}</strong>
                  </p>
                  <p className="m-0 text-secondary" style={{ fontSize: '0.75rem' }}>
                    Số tiền: <strong>{numericAmount.toLocaleString('vi-VN')} VND</strong>
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Countdown */}
          <div className="mb-3">
            <div className="mb-1" style={{ height: 4, background: 'rgba(255,255,255,0.08)', borderRadius: 2, overflow: 'hidden' }}>
              <div style={{
                height: '100%', width: `${progressPct}%`,
                background: isUrgent ? '#f39c12' : '#2ecc71',
                transition: 'width 1s linear, background 0.5s',
                borderRadius: 2
              }} />
            </div>
            <div className="d-flex align-items-center justify-content-between">
              <div className="d-flex align-items-center gap-2">
                <Loader2 size={13} color="#2ecc71" style={{ animation: 'spin 1.5s linear infinite' }} />
                <span className="text-white small">Đang chờ thanh toán</span>
              </div>
              <span className="fw-black" style={{ color: isUrgent ? '#f39c12' : '#2ecc71', fontVariantNumeric: 'tabular-nums', fontSize: '1rem' }}>
                {fmtCountdown(timeLeft)}
              </span>
            </div>
          </div>

          {/* Actions */}
          <div className="d-flex flex-column gap-2">
            <button onClick={handleCancel} className="btn btn-outline-secondary py-2 fw-semibold" style={{ borderRadius: 30 }}>
              Hủy giao dịch
            </button>

            {/* [DEV ONLY] Nút giả lập — CHỈ hiện khi development */}
            {import.meta.env.DEV && bookingCode && (
              <button
                onClick={() => fetch(`${API_BASE_URL}/api/payment/simulate-webhook/${bookingCode}`, { method: 'POST' })}
                className="btn py-1 fw-semibold"
                style={{ borderRadius: 30, fontSize: '0.7rem', opacity: 0.45, border: '1px dashed #555', color: '#888' }}
              >
                [DEV] Giả lập ngân hàng "Ting Ting" — {bookingCode}
              </button>
            )}
          </div>
        </div>
      </div>
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
};

export default Payment;
