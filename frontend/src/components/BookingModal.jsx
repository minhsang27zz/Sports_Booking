import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Tag, X, Clock, AlertTriangle } from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';

const formatDateVN = (dateStr) => {
  if (!dateStr) return '';
  const parts = String(dateStr).split('T')[0].split('-');
  if (parts.length === 3) {
    const [year, month, day] = parts;
    return `${day}/${month}/${year}`;
  }
  return dateStr;
};

const BookingModal = ({ field, selectedDate, onClose, onConfirm }) => {
  const navigate = useNavigate();
  const [bookedSlots, setBookedSlots] = useState([]);
  const [slotPrices, setSlotPrices] = useState({});
  const [peakHours, setPeakHours] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedSlots, setSelectedSlots] = useState([]); // Mảng nhiều khung giờ được chọn

  // State Mã giảm giá / Voucher ngay trong bước Đặt sân
  const [promoCode, setPromoCode] = useState('');
  const [appliedPromo, setAppliedPromo] = useState(null);
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoMessage, setPromoMessage] = useState(null);

  // 1. Tải danh sách các khung giờ đã được đặt & bảng giá thực tế từng khung giờ từ hệ thống
  useEffect(() => {
    const fetchBookedSlots = async () => {
      setLoading(true);
      try {
        const res = await axios.get(`${API_BASE_URL}/api/fields/${field.id}/booked-slots?date=${selectedDate}`);
        if (res.data.success) {
          setBookedSlots(res.data.bookedSlots || []);
          if (res.data.slotPrices) {
            setSlotPrices(res.data.slotPrices);
          }
          if (res.data.peakHours) {
            setPeakHours(res.data.peakHours);
          }
        }
      } catch (error) {
        console.error('Lỗi khi tải lịch sân:', error);
      }
      setLoading(false);
    };

    fetchBookedSlots();
  }, [field.id, selectedDate]);

  // Sinh danh sách 16 khung giờ trong ngày (07:00 - 22:00)
  const today = new Date();
  const todayStr = today.toISOString().split('T')[0];
  const currentHour = today.getHours();

  const hours = [];
  for (let i = 7; i <= 22; i++) {
    if (selectedDate === todayStr) {
      if (i > currentHour) {
        hours.push(`${i < 10 ? '0' + i : i}:00`);
      }
    } else {
      hours.push(`${i < 10 ? '0' + i : i}:00`);
    }
  }

  // Lấy đơn giá thực tế của một khung giờ từ dữ liệu hệ thống (hỗ trợ khung giờ có giá khác nhau)
  const getSlotPrice = (hourStr) => {
    if (slotPrices[hourStr]) return Number(slotPrices[hourStr]);
    const base = Number(field.price_per_hour || 180000);
    const hourNum = parseInt(hourStr.split(':')[0], 10);
    if (hourNum >= 17 && hourNum <= 21) {
      return Math.round((base * 1.2) / 10000) * 10000;
    }
    return base;
  };

  // 2. Tính tiền tự động: Tổng tiền sân = Tổng đơn giá của tất cả khung giờ đã chọn
  const basePrice = useMemo(() => {
    return selectedSlots.reduce((sum, h) => sum + getSlotPrice(h), 0);
  }, [selectedSlots, slotPrices, field.price_per_hour]);

  // Tự động tính số tiền được giảm bởi voucher phản ứng theo basePrice
  const discountAmount = useMemo(() => {
    if (!appliedPromo || basePrice <= 0) return 0;
    const pct = Number(appliedPromo.discountPercentage || 0);
    let disc = Math.round((basePrice * pct) / 100);
    const max = Number(appliedPromo.maxDiscount || 0);
    if (max > 0 && disc > max) {
      disc = max;
    }
    return Math.min(disc, basePrice);
  }, [appliedPromo, basePrice]);

  const finalPrice = Math.max(0, basePrice - discountAmount);

  // Xử lý bật/tắt chọn một khung giờ (Click lần 1: Chọn, Click lần 2: Bỏ chọn)
  const handleToggleSlot = (hour) => {
    if (bookedSlots.includes(hour)) return;
    setSelectedSlots((prev) => {
      if (prev.includes(hour)) {
        return prev.filter((h) => h !== hour);
      } else {
        return [...prev, hour].sort();
      }
    });
  };

  // Áp dụng mã giảm giá
  const handleApplyPromo = async (codeOverride) => {
    const codeToUse = (codeOverride !== undefined ? codeOverride : promoCode).trim().toUpperCase();
    if (!codeToUse) {
      setPromoMessage({ type: 'error', text: 'Vui lòng nhập mã giảm giá!' });
      return;
    }
    if (basePrice <= 0) {
      setPromoMessage({ type: 'error', text: 'Vui lòng chọn ít nhất một khung giờ trước khi áp dụng voucher!' });
      return;
    }

    setPromoLoading(true);
    setPromoMessage(null);
    try {
      const res = await axios.post(`${API_BASE_URL}/api/promotions/apply`, {
        code: codeToUse,
        originalPrice: basePrice,
      });
      if (res.data?.valid) {
        setPromoCode(res.data.code);
        setAppliedPromo({
          code: res.data.code,
          discountPercentage: res.data.discountPercentage,
          maxDiscount: res.data.maxDiscount,
          discountAmount: Number(res.data.discountAmount),
          finalPrice: Number(res.data.finalPrice),
        });
        setPromoMessage({
          type: 'success',
          text: `Áp dụng mã ${res.data.code} (-${res.data.discountPercentage}%): Giảm ${Number(
            res.data.discountAmount
          ).toLocaleString('vi-VN')}đ!`,
        });
      }
    } catch (err) {
      setAppliedPromo(null);
      setPromoMessage({
        type: 'error',
        text: err.response?.data?.message || `Mã khuyến mãi "${codeToUse}" không hợp lệ hoặc đã hết lượt!`,
      });
    } finally {
      setPromoLoading(false);
    }
  };

  const handleClearPromo = () => {
    setPromoCode('');
    setAppliedPromo(null);
    setPromoMessage(null);
  };

  // Xác nhận đặt các khung giờ đã chọn và chuyển sang trang thanh toán
  const handleBooking = async () => {
    if (selectedSlots.length === 0) {
      alert('Vui lòng chọn ít nhất một khung giờ còn trống!');
      return;
    }

    const userStr = localStorage.getItem('user');
    const user = userStr ? JSON.parse(userStr) : null;

    if (!user || !user.id) {
      alert('Bạn cần đăng nhập để tiến hành đặt sân!');
      navigate('/login');
      return;
    }

    try {
      const res = await axios.post(`${API_BASE_URL}/api/booking/confirm`, {
        fieldId: field.id,
        userId: user.id,
        date: selectedDate,
        slots: selectedSlots,
        time: selectedSlots.join(', '),
        price: finalPrice,
        promoCode: appliedPromo ? appliedPromo.code : undefined,
      });

      if (res.data.success) {
        onConfirm && onConfirm(field.name, selectedSlots.join(', '));
        const slotDetails = selectedSlots.map((h) => {
          const endH = parseInt(h.split(':')[0], 10) + 1;
          return {
            slot: h,
            label: `${h} - ${endH < 10 ? '0' + endH : endH}:00`,
            price: getSlotPrice(h),
            isPeak: peakHours.includes(h),
          };
        });

        navigate('/payment', {
          state: {
            fieldName: field.name,
            address: field.address,
            date: selectedDate,
            slots: selectedSlots,
            totalHours: selectedSlots.length,
            slotDetails,
            time: `${selectedSlots.join(', ')} - ${formatDateVN(selectedDate)}`,
            price: res.data.finalPrice !== undefined ? res.data.finalPrice : finalPrice,
            originalPrice: res.data.originalPrice !== undefined ? res.data.originalPrice : basePrice,
            discountAmount:
              res.data.discountAmount !== undefined
                ? res.data.discountAmount
                : discountAmount,
            promoCode: res.data.promoCode || (appliedPromo ? appliedPromo.code : null),
            bookingId: res.data.bookingId,
            bookingCode: res.data.bookingCode,
          },
        });
        onClose();
      } else {
        alert('Lỗi từ máy chủ: ' + (res.data.message || 'Không xác định'));
      }
    } catch (error) {
      console.error('Đặt sân thất bại:', error.response?.data || error.message);
      alert(error.response?.data?.message || 'Có lỗi xảy ra khi xác nhận đặt sân. Vui lòng thử lại!');
    }
  };

  return (
    <div
      className="modal-overlay"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        background: 'rgba(0,0,0,0.85)',
        backdropFilter: 'blur(10px)',
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '12px',
      }}
    >
      <div
        className="glass-card p-3 p-sm-4 p-md-5 w-100 touch-scroll"
        style={{ maxWidth: '820px', maxHeight: '92vh', overflowY: 'auto', border: '1px solid var(--primary-neon)' }}
      >
        {/* Tiêu đề & Thông tin sân */}
        <div className="d-flex flex-column flex-sm-row justify-content-between align-items-start gap-3 mb-3 mb-md-4">
          <div className="flex-grow-1">
            <h2 className="text-white fw-bold mb-1" style={{ fontSize: 'clamp(1.2rem, 3.5vw, 1.75rem)' }}>
              {field.name}
            </h2>
            <p className="text-muted small mb-0">📍 {field.address}</p>
          </div>
          <div className="d-flex align-items-center justify-content-between w-100 w-sm-auto gap-2">
            <span className="badge bg-success px-3 py-2 rounded-pill" style={{ fontSize: '0.85rem' }}>
              Lịch: {formatDateVN(selectedDate)}
            </span>
            <button onClick={onClose} className="btn-close btn-close-white ms-auto"></button>
          </div>
        </div>

        {/* Chú thích trạng thái */}
        <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-3">
          <h5 className="text-white mb-0" style={{ fontSize: 'clamp(0.95rem, 2.5vw, 1.2rem)' }}>
            1. Chọn các khung giờ đặt sân (7:00 - 22:00)
          </h5>
          <div className="d-flex align-items-center gap-3 small text-white-50">
            <span className="d-flex align-items-center gap-1">
              <span className="d-inline-block rounded-circle" style={{ width: 10, height: 10, background: '#2ecc71' }}></span>
              Đang chọn
            </span>
            <span className="d-flex align-items-center gap-1">
              <span className="d-inline-block rounded-circle" style={{ width: 10, height: 10, background: '#1e293b', border: '1px solid #475569' }}></span>
              Trống
            </span>
            <span className="d-flex align-items-center gap-1">
              <span className="d-inline-block rounded-circle" style={{ width: 10, height: 10, background: '#64748b' }}></span>
              Đã đặt
            </span>
          </div>
        </div>

        {loading ? (
          <div className="text-center py-5">
            <div className="spinner-border text-success" role="status"></div>
            <p className="text-white mt-3">Đang cập nhật lịch trống...</p>
          </div>
        ) : (
          <div className="row g-2 g-sm-3">
            {hours.length > 0 ? (
              hours.map((hour) => {
                const isBooked = bookedSlots.includes(hour);
                const isSelected = selectedSlots.includes(hour);
                const price = getSlotPrice(hour);
                const hourNum = parseInt(hour.split(':')[0], 10);
                const isPeak = hourNum >= 17 && hourNum <= 21;

                return (
                  <div key={hour} className="col-4 col-sm-3 col-md-2">
                    <button
                      type="button"
                      disabled={isBooked}
                      onClick={() => handleToggleSlot(hour)}
                      className={`w-100 py-2 py-sm-2.5 px-1 rounded-3 rounded-sm-4 border transition-all ${
                        isBooked
                          ? 'bg-secondary opacity-50 border-0 cursor-not-allowed'
                          : isSelected
                          ? 'bg-success border-success text-white shadow-lg scale-105'
                          : 'bg-dark border-secondary text-white hover-neon'
                      }`}
                      style={{ fontSize: 'clamp(0.78rem, 2vw, 0.9rem)', fontWeight: 600 }}
                    >
                      <div className="d-flex align-items-center justify-content-center gap-1">
                        <span>{hour}</span>
                        {isPeak && !isBooked && !isSelected && (
                          <span title="Giờ cao điểm" style={{ fontSize: '0.62rem', color: '#f59e0b' }}>
                            ⚡
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: '0.62rem', marginTop: '3px', fontWeight: 700, opacity: isBooked ? 0.7 : 0.95 }}>
                        {isBooked
                          ? 'ĐÃ ĐẶT'
                          : isSelected
                          ? 'CHỌN'
                          : `${Number(price).toLocaleString('vi-VN')}đ`}
                      </div>
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="col-12 text-center py-4">
                <p
                  className="text-warning mb-0 border border-warning border-opacity-25 rounded-3 py-3"
                  style={{ background: 'rgba(241,196,15,0.05)' }}
                >
                  ⚠️ Hiện tại đã hết khung giờ có thể đặt cho ngày này. Vui lòng chọn ngày khác!
                </p>
              </div>
            )}
          </div>
        )}

        {/* Khung chi tiết các giờ đã chọn nếu chọn nhiều giờ */}
        {selectedSlots.length > 0 && (
          <div
            className="mt-3 p-2.5 rounded-3 d-flex align-items-center justify-content-between flex-wrap gap-2"
            style={{ background: 'rgba(46, 204, 113, 0.08)', border: '1px solid rgba(46, 204, 113, 0.25)' }}
          >
            <div className="d-flex align-items-center gap-2 flex-wrap">
              <span className="badge bg-success text-dark fw-bold px-2.5 py-1">
                {selectedSlots.length} giờ đã chọn
              </span>
              <div className="d-flex align-items-center gap-1.5 flex-wrap">
                {selectedSlots.map((s) => (
                  <span
                    key={s}
                    className="badge rounded-pill d-inline-flex align-items-center gap-1"
                    style={{ background: 'rgba(255,255,255,0.1)', color: '#fff', border: '1px solid rgba(255,255,255,0.15)', fontSize: '0.75rem' }}
                  >
                    {s} ({Number(getSlotPrice(s)).toLocaleString('vi-VN')}đ)
                    <X
                      size={12}
                      style={{ cursor: 'pointer' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleSlot(s);
                      }}
                    />
                  </span>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedSlots([])}
              className="btn btn-sm text-danger p-0 fw-semibold text-decoration-underline"
              style={{ fontSize: '0.78rem' }}
            >
              Bỏ chọn tất cả
            </button>
          </div>
        )}

        {/* 2. KHUNG NHẬP MÃ GIẢM GIÁ / VOUCHER KHUYẾN MÃI */}
        <div
          className="mt-4 p-3.5 rounded-4"
          style={{
            background: '#0f172a',
            border: '1.5px solid rgba(46, 204, 113, 0.5)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)',
          }}
        >
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2.5">
            <span className="text-white fw-bold d-flex align-items-center gap-1.5" style={{ fontSize: '0.92rem' }}>
              <Tag size={16} color="#2ecc71" /> 2. Áp dụng Mã giảm giá / Voucher (Tùy chọn)
            </span>
            {appliedPromo && (
              <span
                className="badge rounded-pill"
                style={{ background: '#2ecc71', color: '#052e16', fontWeight: 800, fontSize: '0.78rem' }}
              >
                Đã giảm -{Number(discountAmount).toLocaleString('vi-VN')}đ ({appliedPromo.code})
              </span>
            )}
          </div>

          <div className="d-flex gap-2">
            <input
              type="text"
              value={promoCode}
              onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === 'Enter' && handleApplyPromo()}
              placeholder="Nhập mã giảm giá của bạn (VD: WELCOME2026)..."
              className="booking-promo-input flex-grow-1"
              style={{
                background: '#060a12',
                color: '#ffffff',
                border: '1.5px solid rgba(148, 163, 184, 0.4)',
                borderRadius: 12,
                padding: '10px 14px',
                fontSize: '0.9rem',
                fontWeight: 700,
                letterSpacing: 0.5,
                outline: 'none',
              }}
            />
            {appliedPromo ? (
              <button
                type="button"
                onClick={handleClearPromo}
                className="btn fw-bold d-flex align-items-center gap-1 shrink-0"
                style={{
                  background: 'rgba(229,0,42,0.22)',
                  border: '1.5px solid #E5002A',
                  color: '#ff8a9b',
                  borderRadius: 12,
                  fontSize: '0.86rem',
                }}
              >
                <X size={15} /> Bỏ mã
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleApplyPromo()}
                disabled={promoLoading || selectedSlots.length === 0}
                className="btn fw-bold shrink-0 px-4"
                style={{
                  background: 'var(--primary-neon)',
                  color: '#052e16',
                  borderRadius: 12,
                  fontSize: '0.88rem',
                  fontWeight: 800,
                  boxShadow: '0 4px 12px rgba(46, 204, 113, 0.25)',
                }}
              >
                {promoLoading ? 'Đang kiểm tra...' : 'Áp dụng'}
              </button>
            )}
          </div>

          {promoMessage && (
            <div
              className="mt-2.5 px-3 py-2 rounded-3 small fw-bold"
              style={{
                background:
                  promoMessage.type === 'success' ? 'rgba(46,204,113,0.18)' : 'rgba(229,0,42,0.2)',
                border:
                  promoMessage.type === 'success'
                    ? '1px solid rgba(46,204,113,0.4)'
                    : '1px solid rgba(229,0,42,0.4)',
                color: promoMessage.type === 'success' ? '#4ade80' : '#fda4af',
              }}
            >
              {promoMessage.text}
            </div>
          )}
        </div>

        {/* 3. TỔNG KẾT & XÁC NHẬN ĐẶT SÂN */}
        <div className="mt-4 d-flex flex-column flex-sm-row justify-content-between align-items-stretch align-items-sm-center gap-3 border-top border-secondary border-opacity-20 pt-3 pt-sm-4">
          <div className="text-white">
            {selectedSlots.length > 0 ? (
              <div>
                <p className="mb-1 small">
                  Khung giờ chọn: <span className="text-success fw-bold fs-6">{selectedSlots.join(', ')}</span>
                  <span className="text-white-50 ms-2">({selectedSlots.length} giờ • {formatDateVN(selectedDate)})</span>
                </p>
                <div className="d-flex align-items-center gap-2 flex-wrap">
                  <span className="text-muted small">Tạm tính:</span>
                  {appliedPromo && discountAmount > 0 && (
                    <span className="text-muted small text-decoration-line-through">
                      {basePrice.toLocaleString('vi-VN')}đ
                    </span>
                  )}
                  <span className="fw-black" style={{ color: 'var(--primary-neon)', fontSize: '1.25rem' }}>
                    {finalPrice.toLocaleString('vi-VN')}đ
                  </span>
                  {appliedPromo && discountAmount > 0 && (
                    <span
                      className="badge rounded-pill small"
                      style={{ background: 'rgba(46,204,113,0.2)', color: '#4ade80', border: '1px solid rgba(46,204,113,0.4)' }}
                    >
                      Tiết kiệm {discountAmount.toLocaleString('vi-VN')}đ
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-muted mb-0 italic text-white small" style={{ opacity: 0.6 }}>
                Vui lòng chọn ít nhất một khung giờ trống...
              </p>
            )}
          </div>
          <div className="d-flex gap-2 gap-sm-3 justify-content-end">
            <button
              onClick={onClose}
              className="btn flex-1 flex-sm-none px-4 text-white"
              style={{ background: 'rgba(255,255,255,0.1)', borderRadius: '30px' }}
            >
              HỦY
            </button>
            <button
              disabled={selectedSlots.length === 0}
              onClick={handleBooking}
              className="btn btn-cta-primary flex-1 flex-sm-none px-3 px-sm-5"
              style={{
                borderRadius: '30px',
                background: selectedSlots.length > 0 ? 'var(--primary-neon)' : 'rgba(255,255,255,0.15)',
                border: 'none',
                color: selectedSlots.length > 0 ? '#000' : 'rgba(255,255,255,0.4)',
                fontWeight: 700,
                cursor: selectedSlots.length > 0 ? 'pointer' : 'not-allowed',
                boxShadow: selectedSlots.length > 0 ? '0 4px 15px rgba(46,204,113,0.35)' : 'none',
              }}
            >
              XÁC NHẬN ĐẶT & THANH TOÁN
            </button>
          </div>
        </div>
      </div>

      <style>{`
        .hover-neon:hover {
          border-color: var(--primary-neon) !important;
          color: var(--primary-neon) !important;
          transform: translateY(-3px);
          box-shadow: 0 5px 15px rgba(46, 204, 113, 0.2);
        }
        .scale-105 { transform: scale(1.05); }
        .cursor-not-allowed { cursor: not-allowed !important; }
        .booking-promo-input::placeholder {
          color: #94a3b8 !important;
          opacity: 1 !important;
          font-weight: 500;
        }
        .booking-promo-input:focus {
          border-color: #2ecc71 !important;
          box-shadow: 0 0 0 3px rgba(46, 204, 113, 0.2) !important;
        }
      `}</style>
    </div>
  );
};

export default BookingModal;
