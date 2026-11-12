import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { MapPin, Clock, CheckCircle, XCircle, Loader2, Copy, AlertCircle, Tag, X } from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';

const POLL_INTERVAL = 3000; // ms
const EXPIRE_SEC = 300; // 5 phút

const formatDateTimeVN = (str) => {
  if (!str) return '—';
  return String(str).replace(/(\d{4})-(\d{2})-(\d{2})/, '$3/$2/$1');
};

const Payment = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    fieldName,
    time,
    date,
    slots,
    totalHours: initTotalHours,
    slotDetails: initSlotDetails,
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
  const [bookingDate, setBookingDate] = useState(date || null);
  const [slotDetails, setSlotDetails] = useState(initSlotDetails || []);
  const [totalHours, setTotalHours] = useState(initTotalHours || (initSlotDetails ? initSlotDetails.length : 1));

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

  // 1. Tạo QR thanh toán
  useEffect(() => {
    if (!bookingId) {
      setError('Không tìm thấy thông tin đặt sân.');
      return;
    }
    refreshVietQR();
  }, [bookingId, refreshVietQR]);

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
        if (data.items && data.items.length > 0 && slotDetails.length === 0) {
          setSlotDetails(data.items.map((it) => ({
            slot: it.startTime,
            label: it.label || `${it.startTime} - ${it.endTime}`,
            price: Number(it.price),
          })));
          setTotalHours(data.items.length);
        }
        if (data.booking_date && !bookingDate) {
          setBookingDate(data.booking_date);
        }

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
            className="mb-3 p-3.5 rounded-4 shadow-lg"
            style={{
              background: 'rgba(11, 17, 30, 0.94)',
              backdropFilter: 'blur(20px)',
              WebkitBackdropFilter: 'blur(20px)',
              border: '1px solid rgba(255, 255, 255, 0.16)',
            }}
          >
            {bookingCode && (
              <div className="d-flex justify-content-between align-items-center mb-2">
                <span style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>Mã đặt sân</span>
                <div className="d-flex align-items-center gap-2">
                  <span className="fw-black" style={{ color: '#2ecc71', letterSpacing: 1 }}>
                    {bookingCode}
                  </span>
                  <button onClick={handleCopy} className="btn btn-sm p-0" style={{ lineHeight: 1, color: '#cbd5e1' }}>
                    <Copy size={13} />
                  </button>
                  {copied && (
                    <span className="text-success" style={{ fontSize: '0.72rem', fontWeight: 700 }}>
                      Đã copy!
                    </span>
                  )}
                </div>
              </div>
            )}
            <div className="d-flex justify-content-between align-items-start mb-2">
              <span style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>Sân</span>
              <span className="text-white fw-bold text-end ms-2" style={{ maxWidth: '65%', wordBreak: 'break-word' }}>
                {fieldName || '—'}
              </span>
            </div>
            {address && (
              <div className="d-flex justify-content-between align-items-start mb-2">
                <span className="d-flex align-items-center gap-1" style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>
                  <MapPin size={12} color="#2ecc71" />
                  Địa chỉ
                </span>
                <span className="text-white small text-end ms-2" style={{ maxWidth: '65%', wordBreak: 'break-word' }}>
                  {address}
                </span>
              </div>
            )}
            {/* Ngày đặt sân */}
            <div className="d-flex justify-content-between align-items-center mb-2">
              <span className="d-flex align-items-center gap-1" style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>
                📅 Ngày đặt
              </span>
              <span className="text-white fw-bold">
                {formatDateTimeVN(bookingDate || (time && time.includes('-') ? time.split('-').pop().trim() : 'Hôm nay'))}
              </span>
            </div>

            {/* Danh sách các khung giờ đã chọn và đơn giá từng khung giờ */}
            {slotDetails && slotDetails.length > 0 ? (
              <div className="mb-2 p-2.5 rounded-3" style={{ background: '#080d19', border: '1px solid rgba(46, 204, 113, 0.25)' }}>
                <div className="d-flex justify-content-between align-items-center mb-2">
                  <span className="text-white-50 small fw-bold d-flex align-items-center gap-1">
                    <Clock size={12} color="#2ecc71" /> Khung giờ đặt:
                  </span>
                  <span className="badge rounded-pill" style={{ background: 'rgba(46, 204, 113, 0.2)', color: '#4ade80', fontSize: '0.74rem', fontWeight: 800 }}>
                    Tổng cộng: {totalHours || slotDetails.length} giờ
                  </span>
                </div>
                <div className="d-flex flex-column gap-1.5">
                  {slotDetails.map((item, idx) => (
                    <div
                      key={idx}
                      className="d-flex justify-content-between align-items-center px-2.5 py-1.5 rounded-2"
                      style={{ background: 'rgba(255, 255, 255, 0.04)', border: '1px solid rgba(255, 255, 255, 0.06)' }}
                    >
                      <span className="text-white small fw-semibold d-flex align-items-center gap-1">
                        ⏱ {item.label || item.slot}
                        {item.isPeak && (
                          <span className="badge rounded-pill" style={{ background: 'rgba(245, 158, 11, 0.2)', color: '#fbbf24', fontSize: '0.62rem' }}>
                            Giờ vàng
                          </span>
                        )}
                      </span>
                      <span className="fw-bold small" style={{ color: '#2ecc71' }}>
                        {Number(item.price).toLocaleString('vi-VN')}đ
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="d-flex justify-content-between align-items-center mb-2">
                <span className="d-flex align-items-center gap-1" style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>
                  <Clock size={12} color="#2ecc71" />
                  Thời gian
                </span>
                <span className="text-white fw-bold">{formatDateTimeVN(time)}</span>
              </div>
            )}

            <hr style={{ borderColor: 'rgba(255,255,255,0.12)', margin: '12px 0' }} />

            {/* KHUNG NHẬP MÃ GIẢM GIÁ / VOUCHER CHUẨN THỰC TẾ (ĐỘ TƯƠNG PHẢN CAO, RÕ NÉT) */}
            <div
              className="p-3 rounded-3 mb-2"
              style={{
                background: '#0f172a',
                border: '1.5px solid rgba(46, 204, 113, 0.5)',
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)',
              }}
            >
              <div className="d-flex align-items-center justify-content-between mb-2">
                <span className="fw-bold d-flex align-items-center gap-1.5" style={{ color: '#ffffff', fontSize: '0.86rem' }}>
                  <Tag size={15} color="#2ecc71" /> Mã giảm giá / Voucher khuyến mãi
                </span>
                {appliedPromoCode && (
                  <span
                    className="badge rounded-pill d-inline-flex align-items-center gap-1"
                    style={{ background: '#2ecc71', color: '#052e16', fontSize: '0.72rem', fontWeight: 800 }}
                  >
                    Đã áp mã: {appliedPromoCode}
                  </span>
                )}
              </div>

              <div className="d-flex gap-2">
                <input
                  type="text"
                  value={promoInput}
                  onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => e.key === 'Enter' && handleApplyPromo()}
                  placeholder="Nhập mã giảm giá của bạn..."
                  disabled={applyingPromo}
                  className="promo-code-input flex-grow-1"
                  style={{
                    background: '#060a12',
                    color: '#ffffff',
                    border: '1.5px solid rgba(148, 163, 184, 0.4)',
                    borderRadius: 10,
                    padding: '9px 13px',
                    fontSize: '0.88rem',
                    fontWeight: 700,
                    letterSpacing: 0.6,
                    outline: 'none',
                  }}
                />
                {appliedPromoCode && appliedPromoCode === promoInput.trim().toUpperCase() ? (
                  <button
                    type="button"
                    onClick={handleRemovePromo}
                    disabled={applyingPromo}
                    className="btn btn-sm fw-bold d-flex align-items-center gap-1 shrink-0"
                    style={{
                      background: 'rgba(229,0,42,0.22)',
                      border: '1.5px solid #E5002A',
                      color: '#ff8a9b',
                      borderRadius: 10,
                      fontSize: '0.82rem',
                      padding: '0 14px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <X size={14} /> Bỏ mã
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleApplyPromo()}
                    disabled={applyingPromo}
                    className="btn btn-sm fw-black shrink-0"
                    style={{
                      background: '#2ecc71',
                      color: '#052e16',
                      borderRadius: 10,
                      fontSize: '0.84rem',
                      fontWeight: 800,
                      padding: '0 18px',
                      whiteSpace: 'nowrap',
                      boxShadow: '0 4px 12px rgba(46, 204, 113, 0.25)',
                    }}
                  >
                    {applyingPromo ? 'Đang kiểm tra...' : 'Áp dụng'}
                  </button>
                )}
              </div>

              {/* Thông báo kết quả áp mã */}
              {promoFeedback && (
                <div
                  className="mt-2.5 px-3 py-2 rounded-2 d-flex align-items-center justify-content-between"
                  style={{
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    background:
                      promoFeedback.type === 'success'
                        ? 'rgba(46,204,113,0.18)'
                        : promoFeedback.type === 'error'
                        ? 'rgba(229,0,42,0.2)'
                        : 'rgba(255,255,255,0.1)',
                    border:
                      promoFeedback.type === 'success'
                        ? '1px solid rgba(46,204,113,0.4)'
                        : promoFeedback.type === 'error'
                        ? '1px solid rgba(229,0,42,0.4)'
                        : '1px solid rgba(255,255,255,0.15)',
                    color:
                      promoFeedback.type === 'success'
                        ? '#4ade80'
                        : promoFeedback.type === 'error'
                        ? '#fda4af'
                        : '#e2e8f0',
                  }}
                >
                  <span>{promoFeedback.text}</span>
                </div>
              )}
            </div>

            {/* Chi tiết tổng tiền trước giảm giá, giảm giá bởi voucher và tổng thanh toán */}
            <div className="d-flex justify-content-between align-items-center mb-1">
              <span style={{ color: '#94a3b8', fontSize: '0.84rem' }}>Tổng tiền trước giảm giá:</span>
              <span className={`fw-semibold ${discountAmount > 0 ? 'text-decoration-line-through text-muted' : 'text-white'}`} style={{ fontSize: '0.86rem' }}>
                {Number(originalPrice).toLocaleString('vi-VN')}đ
              </span>
            </div>

            {discountAmount > 0 && (
              <div className="d-flex justify-content-between align-items-center mb-1">
                <span className="text-warning small fw-semibold">
                  Số tiền được giảm bởi voucher ({appliedPromoCode || 'Voucher'}):
                </span>
                <span className="text-warning fw-bold small">
                  -{Number(discountAmount).toLocaleString('vi-VN')}đ
                </span>
              </div>
            )}

            <div className="d-flex justify-content-between align-items-center mt-2 pt-2 border-top border-secondary border-opacity-25">
              <span className="fw-bold" style={{ color: '#cbd5e1', fontSize: '0.9rem' }}>TỔNG SỐ TIỀN CẦN THANH TOÁN</span>
              <span className="fw-black" style={{ color: '#2ecc71', fontSize: '1.3rem' }}>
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
              className="btn py-2.5 fw-bold"
              style={{
                borderRadius: 30,
                background: 'rgba(15, 23, 42, 0.85)',
                border: '1px solid rgba(255, 255, 255, 0.25)',
                color: '#f1f5f9',
              }}
            >
              Hủy giao dịch
            </button>
          </div>
        </div>
      </div>
      <style>{`
        @keyframes spin { to { transform: rotate(360deg); } }
        .promo-code-input::placeholder {
          color: #94a3b8 !important;
          opacity: 1 !important;
          font-weight: 500;
        }
        .promo-code-input:focus {
          border-color: #2ecc71 !important;
          box-shadow: 0 0 0 3px rgba(46, 204, 113, 0.2) !important;
        }
      `}</style>
    </div>
  );
};

export default Payment;
