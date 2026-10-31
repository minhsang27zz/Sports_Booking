import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { MapPin, Clock, CheckCircle, XCircle, Loader2, Copy, AlertCircle, Tag, Sparkles, X } from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';

const POLL_INTERVAL = 3000; // ms
const EXPIRE_SEC = 300; // 5 phút

const Payment = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    fieldName,
    time,
    price,
    address,
    bookingId,
    bookingCode: initCode,
    originalPrice: initOriginalPrice,
    discountAmount: initDiscountAmount,
    promoCode: initPromoCode,
  } = location.state || {};

  // Parse price → số nguyên
  const parsedInitAmount = (() => {
    if (typeof price === 'number') return price;
    const raw = parseInt(String(price || '0').replace(/[^0-9]/g, ''), 10);
    return String(price || '').toLowerCase().includes('k') ? raw * 1000 : raw;
  })();

  const [status, setStatus] = useState('waiting'); // waiting | paid | expired | cancelled
  const [qrData, setQrData] = useState(null);
  const [error, setError] = useState(null);
  const [timeLeft, setTimeLeft] = useState(EXPIRE_SEC);
  const [bookingCode, setCode] = useState(initCode || null);
  const [copied, setCopied] = useState(false);

  // State Quản lý Mã Giảm Giá / Voucher ngay tại màn hình Thanh Toán Giao Dịch
  const [originalPrice, setOriginalPrice] = useState(
    initOriginalPrice ? Number(initOriginalPrice) : parsedInitAmount
  );
  const [discountAmount, setDiscountAmount] = useState(
    initDiscountAmount ? Number(initDiscountAmount) : 0
  );
  const [finalAmount, setFinalAmount] = useState(parsedInitAmount);
  const [appliedPromoCode, setAppliedPromoCode] = useState(initPromoCode || '');
  const [promoInput, setPromoInput] = useState(initPromoCode || '');
  const [activePromotions, setActivePromotions] = useState([]);
  const [applyingPromo, setApplyingPromo] = useState(false);
  const [promoFeedback, setPromoFeedback] = useState(
    initPromoCode && initDiscountAmount > 0
      ? {
          type: 'success',
          text: `Đã áp dụng mã ${initPromoCode} (-${Number(initDiscountAmount).toLocaleString('vi-VN')}đ)`,
        }
      : null
  );

  const pollRef = useRef(null);

  const fetchActivePromotions = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/promotions`);
      if (res.ok) {
        const json = await res.json();
        setActivePromotions(json.data || []);
      }
    } catch {
      // Bỏ qua nếu lỗi mạng tạm thời
    }
  }, []);

  const refreshVietQR = useCallback(
    async (customAmount, customCode) => {
      if (!bookingId) return;
      try {
        const res = await fetch(`${API_BASE_URL}/api/payment/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bookingId,
            amount: customAmount !== undefined ? customAmount : undefined,
            bookingCode: customCode || bookingCode || undefined,
          }),
        });
        const data = await res.json();
        if (data.success) {
          setQrData(data);
          setCode(data.bookingCode);
          if (data.amount) {
            setFinalAmount(Number(data.amount));
          }
        } else {
          setError(data.message || 'Không thể tạo mã QR.');
        }
      } catch {
        setError('Lỗi kết nối server khi tạo QR.');
      }
    },
    [bookingId, bookingCode]
  );

  // 1. Tạo QR & Tải danh sách Voucher đang phát hành
  useEffect(() => {
    if (!bookingId) {
      setError('Không tìm thấy thông tin đặt sân.');
      return;
    }
    refreshVietQR();
    fetchActivePromotions();
  }, [bookingId, refreshVietQR, fetchActivePromotions]);

  // 2. Poll trạng thái booking mỗi 3s
  useEffect(() => {
    if (!bookingId || status !== 'waiting') return;
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/bookings/${bookingId}/payment-status`);
        const data = await res.json();
        if (!data.success) return;
        if (data.original_price) setOriginalPrice(Number(data.original_price));
        if (data.discount_amount !== undefined) setDiscountAmount(Number(data.discount_amount));
        if (data.promo_code !== undefined) setAppliedPromoCode(data.promo_code || '');
        if (data.total_price) setFinalAmount(Number(data.total_price));

        if (data.payment_status === 'paid') {
          clearInterval(pollRef.current);
          setStatus('paid');
        } else if (data.payment_status === 'expired') {
          clearInterval(pollRef.current);
          setStatus('expired');
        }
      } catch {}
    }, POLL_INTERVAL);
    return () => clearInterval(pollRef.current);
  }, [bookingId, status]);

  // 3. Countdown
  useEffect(() => {
    if (status !== 'waiting' || timeLeft <= 0) {
      if (timeLeft <= 0 && status === 'waiting') setStatus('expired');
      return;
    }
    const t = setTimeout(() => setTimeLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [timeLeft, status]);

  // Áp dụng mã giảm giá trực tiếp tại trang Thanh toán giao dịch
  const handleApplyPromo = async (codeOverride) => {
    const codeToUse = (codeOverride !== undefined ? codeOverride : promoInput).trim().toUpperCase();
    if (!codeToUse) {
      setPromoFeedback({ type: 'error', text: 'Vui lòng nhập hoặc chọn một mã giảm giá!' });
      return;
    }
    if (!bookingId) return;

    setApplyingPromo(true);
    setPromoFeedback(null);
    try {
      const res = await fetch(`${API_BASE_URL}/api/bookings/${bookingId}/apply-promotion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: codeToUse }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setPromoInput(data.promoCode);
        setAppliedPromoCode(data.promoCode);
        setOriginalPrice(Number(data.originalPrice));
        setDiscountAmount(Number(data.discountAmount));
        setFinalAmount(Number(data.finalPrice));
        setPromoFeedback({
          type: 'success',
          text:
            data.message ||
            `Áp dụng mã ${data.promoCode} thành công! Đã giảm ${Number(data.discountAmount).toLocaleString('vi-VN')}đ`,
        });
        // Cập nhật lại mã VietQR theo số tiền mới sau khi trừ khuyến mãi
        await refreshVietQR(Number(data.finalPrice), data.bookingCode || bookingCode);
        fetchActivePromotions();
      } else {
        setPromoFeedback({
          type: 'error',
          text: data.message || `Không thể áp dụng mã "${codeToUse}"!`,
        });
      }
    } catch {
      setPromoFeedback({
        type: 'error',
        text: 'Lỗi kết nối khi kiểm tra mã giảm giá.',
      });
    } finally {
      setApplyingPromo(false);
    }
  };

  // Gỡ mã giảm giá khỏi đơn hàng
  const handleRemovePromo = async () => {
    if (!bookingId) return;
    setApplyingPromo(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/bookings/${bookingId}/remove-promotion`, {
        method: 'POST',
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setAppliedPromoCode('');
        setPromoInput('');
        setOriginalPrice(Number(data.originalPrice));
        setDiscountAmount(0);
        setFinalAmount(Number(data.finalPrice));
        setPromoFeedback({
          type: 'info',
          text: 'Đã gỡ mã giảm giá, khôi phục giá thanh toán gốc.',
        });
        await refreshVietQR(Number(data.finalPrice), data.bookingCode || bookingCode);
        fetchActivePromotions();
      }
    } catch {
      setPromoFeedback({ type: 'error', text: 'Không thể gỡ mã giảm giá lúc này.' });
    } finally {
      setApplyingPromo(false);
    }
  };

  const handleCancel = async () => {
    clearInterval(pollRef.current);
    if (bookingId) {
      try {
        await fetch(`${API_BASE_URL}/api/payment/cancel-booking/${bookingId}`, { method: 'POST' });
      } catch {}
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

  const fmtCountdown = (s) =>
    `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;
  const progressPct = ((EXPIRE_SEC - timeLeft) / EXPIRE_SEC) * 100;
  const isUrgent = timeLeft < 60;
  const priceDisplay = Number(finalAmount || 0).toLocaleString('vi-VN') + 'đ';

  // ── Màn hình thành công ──
  if (status === 'paid')
    return (
      <div
        style={{
          minHeight: '100vh',
          paddingTop: '120px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div className="text-center px-4 auth-fade-in" style={{ maxWidth: 480 }}>
          <div
            className="mb-4 d-inline-flex p-4 rounded-circle"
            style={{ background: 'rgba(46,204,113,0.12)', border: '2px solid #2ecc71' }}
          >
            <CheckCircle size={64} color="#2ecc71" />
          </div>
          <h2 className="text-white fw-black mb-2" style={{ letterSpacing: '-1px' }}>
            THANH TOÁN THÀNH CÔNG! 🎉
          </h2>
          <p className="text-muted mb-1">
            Mã đặt sân: <span className="text-white fw-bold">{bookingCode}</span>
          </p>
          {appliedPromoCode && discountAmount > 0 && (
            <p className="text-success small fw-bold mb-1">
              Đã áp dụng Voucher {appliedPromoCode}: Tiết kiệm {Number(discountAmount).toLocaleString('vi-VN')}đ
            </p>
          )}
          <p className="text-muted mb-4 px-3">Đơn hàng đã được xác nhận. Chúc bạn thi đấu vui vẻ!</p>
          <button
            onClick={() => navigate('/profile')}
            className="btn w-100 py-3 fw-black mb-3"
            style={{ borderRadius: 30, background: '#2ecc71', color: '#000', fontSize: '1rem' }}
          >
            XEM LỊCH SỬ ĐẶT SÂN
          </button>
          <button
            onClick={() => navigate('/fields')}
            className="btn btn-outline-light w-100 py-3 fw-semibold"
            style={{ borderRadius: 30 }}
          >
            TIẾP TỤC ĐẶT SÂN
          </button>
        </div>
      </div>
    );

  // ── Màn hình hết hạn / huỷ ──
  if (status === 'expired' || status === 'cancelled')
    return (
      <div
        style={{
          minHeight: '100vh',
          paddingTop: '120px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div className="text-center px-4 auth-fade-in" style={{ maxWidth: 480 }}>
          <div
            className="mb-4 d-inline-flex p-4 rounded-circle"
            style={{ background: 'rgba(229,0,42,0.1)', border: '2px solid #E5002A' }}
          >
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
          <button
            onClick={() => navigate(-1)}
            className="btn btn-outline-light w-100 py-3 fw-bold"
            style={{ borderRadius: 30 }}
          >
            QUAY LẠI ĐẶT SÂN
          </button>
        </div>
      </div>
    );

  // ── Màn hình chờ thanh toán ──
  return (
    <div
      style={{
        minHeight: '100vh',
        paddingTop: 'clamp(80px, 11vh, 120px)',
        paddingBottom: '40px',
        position: 'relative',
        zIndex: 10,
      }}
    >
      <div className="container d-flex justify-content-center px-3 px-sm-4">
        <div style={{ width: '100%', maxWidth: '500px' }} className="auth-fade-in">
          {/* Title */}
          <div className="text-center mb-4">
            <h2
              className="text-white fw-black mb-1"
              style={{ fontSize: 'clamp(1.4rem, 4vw, 1.8rem)', letterSpacing: '-1px' }}
            >
              Thanh Toán Giao Dịch QR
            </h2>
            <div style={{ width: 36, height: 3, background: '#2ecc71', borderRadius: 2, margin: '8px auto 10px' }} />
            <p className="text-muted small">Áp dụng mã giảm giá (nếu có) và quét mã VietQR để hoàn tất đặt sân</p>
            {error && (
              <div className="alert alert-danger py-2 small d-flex align-items-center gap-2">
                <AlertCircle size={14} /> {error}
              </div>
            )}
          </div>

          {/* Thông tin đặt sân */}
          <div
            className="mb-3 p-3 rounded-4"
            style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.08)' }}
          >
            {bookingCode && (
              <div className="d-flex justify-content-between align-items-center mb-2">
                <span className="text-muted small">Mã đặt sân</span>
                <div className="d-flex align-items-center gap-2">
                  <span className="fw-black" style={{ color: '#2ecc71', letterSpacing: 1 }}>
                    {bookingCode}
                  </span>
                  <button onClick={handleCopy} className="btn btn-sm p-0 text-muted" style={{ lineHeight: 1 }}>
                    <Copy size={12} />
                  </button>
                  {copied && (
                    <span className="text-success" style={{ fontSize: '0.7rem' }}>
                      Đã copy!
                    </span>
                  )}
                </div>
              </div>
            )}
            <div className="d-flex justify-content-between align-items-start mb-2">
              <span className="text-muted small">Sân</span>
              <span className="text-white fw-bold text-end ms-2" style={{ maxWidth: '65%', wordBreak: 'break-word' }}>
                {fieldName || '—'}
              </span>
            </div>
            {address && (
              <div className="d-flex justify-content-between align-items-start mb-2">
                <span className="text-muted small d-flex align-items-center gap-1">
                  <MapPin size={11} />
                  Địa chỉ
                </span>
                <span className="text-white small text-end ms-2" style={{ maxWidth: '65%', wordBreak: 'break-word' }}>
                  {address}
                </span>
              </div>
            )}
            <div className="d-flex justify-content-between align-items-center mb-2">
              <span className="text-muted small d-flex align-items-center gap-1">
                <Clock size={11} />
                Thời gian
              </span>
              <span className="text-white fw-bold">{time || '—'}</span>
            </div>

            <hr style={{ borderColor: 'rgba(255,255,255,0.08)', margin: '10px 0' }} />

            {/* KHUNG NHẬP & CHỌN MÃ GIẢM GIÁ / VOUCHER TRỰC TIẾP */}
            <div
              className="p-2.5 rounded-3 mb-2"
              style={{
                background: 'rgba(46, 204, 113, 0.06)',
                border: '1px dashed rgba(46, 204, 113, 0.35)',
              }}
            >
              <div className="d-flex align-items-center justify-content-between mb-2">
                <span className="text-white fw-bold d-flex align-items-center gap-1" style={{ fontSize: '0.8rem' }}>
                  <Tag size={13} color="#2ecc71" /> Mã giảm giá / Voucher khuyến mãi
                </span>
                {appliedPromoCode && (
                  <span
                    className="badge rounded-pill d-inline-flex align-items-center gap-1"
                    style={{ background: '#2ecc71', color: '#000', fontSize: '0.7rem', fontWeight: 800 }}
                  >
                    Đang áp dụng: {appliedPromoCode}
                  </span>
                )}
              </div>

              <div className="d-flex gap-2">
                <input
                  type="text"
                  value={promoInput}
                  onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => e.key === 'Enter' && handleApplyPromo()}
                  placeholder="Nhập mã giảm giá (VD: WELCOME2026)..."
                  disabled={applyingPromo}
                  className="form-control form-control-sm text-white fw-bold"
                  style={{
                    background: 'rgba(0,0,0,0.45)',
                    border: '1px solid rgba(255,255,255,0.18)',
                    borderRadius: 10,
                    fontSize: '0.82rem',
                    letterSpacing: 0.5,
                  }}
                />
                {appliedPromoCode && appliedPromoCode === promoInput.trim().toUpperCase() ? (
                  <button
                    type="button"
                    onClick={handleRemovePromo}
                    disabled={applyingPromo}
                    className="btn btn-sm fw-bold d-flex align-items-center gap-1 shrink-0"
                    style={{
                      background: 'rgba(229,0,42,0.2)',
                      border: '1px solid #E5002A',
                      color: '#ff6b81',
                      borderRadius: 10,
                      fontSize: '0.78rem',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <X size={13} /> Bỏ mã
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleApplyPromo()}
                    disabled={applyingPromo}
                    className="btn btn-sm fw-black shrink-0"
                    style={{
                      background: '#2ecc71',
                      color: '#000',
                      borderRadius: 10,
                      fontSize: '0.78rem',
                      padding: '0 14px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {applyingPromo ? 'Đang tính...' : 'Áp dụng'}
                  </button>
                )}
              </div>

              {/* Thông báo kết quả áp mã */}
              {promoFeedback && (
                <div
                  className="mt-2 px-2.5 py-1.5 rounded-2 d-flex align-items-center justify-content-between"
                  style={{
                    fontSize: '0.74rem',
                    fontWeight: 600,
                    background:
                      promoFeedback.type === 'success'
                        ? 'rgba(46,204,113,0.16)'
                        : promoFeedback.type === 'error'
                        ? 'rgba(229,0,42,0.16)'
                        : 'rgba(255,255,255,0.08)',
                    color:
                      promoFeedback.type === 'success'
                        ? '#2ecc71'
                        : promoFeedback.type === 'error'
                        ? '#ff6b81'
                        : '#ddd',
                  }}
                >
                  <span>{promoFeedback.text}</span>
                </div>
              )}

              {/* Danh sách các Voucher đang phát hành có thể chọn nhanh 1 chạm */}
              {activePromotions.length > 0 && (
                <div className="mt-2 pt-2" style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                  <div className="text-muted mb-1.5 d-flex align-items-center gap-1" style={{ fontSize: '0.7rem' }}>
                    <Sparkles size={11} color="#f1c40f" /> Chọn nhanh Voucher đang phát hành:
                  </div>
                  <div className="d-flex flex-wrap gap-1.5">
                    {activePromotions.slice(0, 5).map((p) => {
                      const isSelected = appliedPromoCode === p.code;
                      const remText =
                        p.usage_limit && Number(p.usage_limit) > 0
                          ? `Còn ${p.remaining_count ?? Math.max(0, p.usage_limit - (p.used_count || 0))}/${p.usage_limit}`
                          : 'K.giới hạn';
                      return (
                        <button
                          key={p.id || p.code}
                          type="button"
                          disabled={applyingPromo}
                          onClick={() => {
                            setPromoInput(p.code);
                            handleApplyPromo(p.code);
                          }}
                          className="btn btn-sm py-1 px-2 text-start"
                          style={{
                            borderRadius: 8,
                            fontSize: '0.68rem',
                            background: isSelected ? '#2ecc71' : 'rgba(255,255,255,0.07)',
                            color: isSelected ? '#000' : '#fff',
                            border: isSelected ? '1px solid #2ecc71' : '1px solid rgba(255,255,255,0.14)',
                            fontWeight: 700,
                          }}
                          title={p.description || p.code}
                        >
                          <span className="fw-black">{p.code}</span>{' '}
                          <span style={{ color: isSelected ? '#000' : '#f1c40f' }}>-{p.discount_percentage}%</span>{' '}
                          <span style={{ opacity: 0.75, fontSize: '0.62rem' }}>({remText})</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Chi tiết giá gốc, giảm giá và tổng thanh toán */}
            {discountAmount > 0 && (
              <>
                <div className="d-flex justify-content-between align-items-center mb-1">
                  <span className="text-muted small">Giá thuê sân gốc</span>
                  <span className="text-muted small text-decoration-line-through">
                    {Number(originalPrice).toLocaleString('vi-VN')}đ
                  </span>
                </div>
                <div className="d-flex justify-content-between align-items-center mb-1">
                  <span className="text-warning small fw-semibold">
                    Ưu đãi Voucher ({appliedPromoCode})
                  </span>
                  <span className="text-warning fw-bold small">
                    -{Number(discountAmount).toLocaleString('vi-VN')}đ
                  </span>
                </div>
              </>
            )}

            <div className="d-flex justify-content-between align-items-center mt-1">
              <span className="text-muted fw-bold small">TỔNG THANH TOÁN</span>
              <span className="fw-black" style={{ color: '#2ecc71', fontSize: '1.25rem' }}>
                {priceDisplay}
              </span>
            </div>
          </div>

          {/* QR Card */}
          <div
            className="mb-3"
            style={{
              background: '#fff',
              borderRadius: 20,
              overflow: 'hidden',
              boxShadow: '0 0 40px rgba(46,204,113,0.2), 0 20px 40px rgba(0,0,0,0.4)',
            }}
          >
            {/* Header */}
            <div
              className="d-flex align-items-center justify-content-between px-4 py-3"
              style={{ borderBottom: '1px solid #f0f0f0' }}
            >
              <span style={{ color: '#E5002A', fontStyle: 'italic', fontWeight: 900, fontSize: '1.3rem' }}>
                Viet<span style={{ color: '#0055A5' }}>QR</span>
              </span>
              <span style={{ color: '#0055A5', fontWeight: 900, fontSize: '1rem', letterSpacing: 1 }}>MB BANK</span>
            </div>

            {/* Tài khoản */}
            <div className="px-4 py-2 text-center" style={{ background: '#f8f9fa', borderBottom: '1px solid #eee' }}>
              <p className="m-0 fw-black text-dark" style={{ fontSize: '0.95rem', letterSpacing: 0.5 }}>
                TRUONG MINH SANG
              </p>
              <p className="m-0 text-secondary fw-bold" style={{ fontSize: '1rem', letterSpacing: 2 }}>
                270320057979
              </p>
            </div>

            {/* QR Image */}
            <div className="d-flex flex-column align-items-center px-4 py-4">
              {qrData ? (
                <img
                  src={qrData.qrUrl}
                  alt="VietQR"
                  style={{ width: 210, height: 210, borderRadius: 12, display: 'block' }}
                />
              ) : (
                <div
                  className="d-flex align-items-center justify-content-center"
                  style={{ width: 210, height: 210, background: '#f0f0f0', borderRadius: 12 }}
                >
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
                    Số tiền: <strong>{Number(finalAmount || 0).toLocaleString('vi-VN')} VND</strong>
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Countdown */}
          <div className="mb-3">
            <div
              className="mb-1"
              style={{ height: 4, background: 'rgba(255,255,255,0.08)', borderRadius: 2, overflow: 'hidden' }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${progressPct}%`,
                  background: isUrgent ? '#f39c12' : '#2ecc71',
                  transition: 'width 1s linear, background 0.5s',
                  borderRadius: 2,
                }}
              />
            </div>
            <div className="d-flex align-items-center justify-content-between">
              <div className="d-flex align-items-center gap-2">
                <Loader2 size={13} color="#2ecc71" style={{ animation: 'spin 1.5s linear infinite' }} />
                <span className="text-white small">Đang chờ thanh toán</span>
              </div>
              <span
                className="fw-black"
                style={{
                  color: isUrgent ? '#f39c12' : '#2ecc71',
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: '1rem',
                }}
              >
                {fmtCountdown(timeLeft)}
              </span>
            </div>
          </div>

          {/* Actions */}
          <div className="d-flex flex-column gap-2">
            <button
              onClick={handleCancel}
              className="btn btn-outline-secondary py-2 fw-semibold"
              style={{ borderRadius: 30 }}
            >
              Hủy giao dịch
            </button>

            {/* [DEV ONLY] Nút giả lập — CHỈ hiện khi development */}
            {import.meta.env.DEV && bookingCode && (
              <button
                onClick={() => fetch(`${API_BASE_URL}/api/payment/simulate-webhook/${bookingCode}`, { method: 'POST' })}
                className="btn py-1 fw-semibold"
                style={{ borderRadius: 30, fontSize: '0.7rem', opacity: 0.45, border: '1px dashed #555', color: '#888' }}
              >
                [DEV] Giả lập ngân hàng "Ting Ting" — {bookingCode} ({Number(finalAmount || 0).toLocaleString('vi-VN')}đ)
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
