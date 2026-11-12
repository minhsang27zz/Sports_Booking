import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Tag, X } from 'lucide-react';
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
  const [loading, setLoading] = useState(true);
  const [selectedSlot, setSelectedSlot] = useState(null);

  // State Mã giảm giá / Voucher ngay trong bước Đặt sân
  const basePrice = Number(field.price_per_hour || 160000);
  const [promoCode, setPromoCode] = useState('');
  const [appliedPromo, setAppliedPromo] = useState(null);
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoMessage, setPromoMessage] = useState(null);

  // Fetch already booked slots for this field and date
  useEffect(() => {
    const fetchBookedSlots = async () => {
      setLoading(true);
      try {
        const res = await axios.get(`${API_BASE_URL}/api/fields/${field.id}/booked-slots?date=${selectedDate}`);
        if (res.data.success) {
          setBookedSlots(res.data.bookedSlots);
        }
      } catch (error) {
        console.error('Lỗi khi tải lịch sân:', error);
      }
      setLoading(false);
    };

    fetchBookedSlots();
  }, [field.id, selectedDate]);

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

  const handleApplyPromo = async (codeOverride) => {
    const codeToUse = (codeOverride !== undefined ? codeOverride : promoCode).trim().toUpperCase();
    if (!codeToUse) {
      setPromoMessage({ type: 'error', text: 'Vui lòng nhập hoặc chọn mã giảm giá!' });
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
          discountAmount: Number(res.data.discountAmount),
          finalPrice: Number(res.data.finalPrice),
        });
        setPromoMessage({
          type: 'success',
          text:
            res.data.message ||
            `Áp dụng mã ${res.data.code} (-${res.data.discountPercentage}%): Giảm ${Number(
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

  const finalPrice = appliedPromo ? appliedPromo.finalPrice : basePrice;

  const handleBooking = async () => {
    if (selectedSlot) {
      const userStr = localStorage.getItem('user');
      const user = userStr ? JSON.parse(userStr) : null;

      if (!user || !user.id) {
        alert('Bạn cần đăng nhập để đặt sân!');
        return;
      }

      try {
        const res = await axios.post(`${API_BASE_URL}/api/booking/confirm`, {
          fieldId: field.id,
          userId: user.id,
          date: selectedDate,
          time: selectedSlot,
          price: basePrice,
          promoCode: appliedPromo ? appliedPromo.code : undefined,
        });

        if (res.data.success) {
          onConfirm(field.name, selectedSlot);
          navigate('/payment', {
            state: {
              fieldName: field.name,
              time: `${selectedSlot} - ${formatDateVN(selectedDate)}`,
              price: res.data.finalPrice !== undefined ? res.data.finalPrice : finalPrice,
              originalPrice: res.data.originalPrice !== undefined ? res.data.originalPrice : basePrice,
              discountAmount:
                res.data.discountAmount !== undefined
                  ? res.data.discountAmount
                  : appliedPromo
                  ? appliedPromo.discountAmount
                  : 0,
              promoCode: res.data.promoCode || (appliedPromo ? appliedPromo.code : null),
              address: field.address,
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
        alert('Có lỗi xảy ra khi đặt sân: ' + (error.response?.data?.message || error.message));
      }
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
        style={{ maxWidth: '800px', maxHeight: '92vh', overflowY: 'auto', border: '1px solid var(--primary-neon)' }}
      >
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

        <h5 className="text-white mb-3 mb-md-4" style={{ fontSize: 'clamp(0.95rem, 2.5vw, 1.25rem)' }}>
          1. Chọn khung giờ đặt sân (7:00 - 22:00)
        </h5>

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
                const isSelected = selectedSlot === hour;

                return (
                  <div key={hour} className="col-4 col-sm-3 col-md-2">
                    <button
                      disabled={isBooked}
                      onClick={() => setSelectedSlot(hour)}
                      className={`w-100 py-2 py-sm-3 px-1 rounded-3 rounded-sm-4 border transition-all ${
                        isBooked
                          ? 'bg-secondary opacity-50 border-0'
                          : isSelected
                          ? 'bg-success border-success text-white shadow-lg scale-105'
                          : 'bg-dark border-secondary text-white hover-neon'
                      }`}
                      style={{ fontSize: 'clamp(0.78rem, 2vw, 0.9rem)', fontWeight: 600 }}
                    >
                      {hour}
                      <div style={{ fontSize: '0.62rem', marginTop: '3px', opacity: 0.8 }}>
                        {isBooked ? 'ĐÃ ĐẶT' : isSelected ? 'CHỌN' : 'TRỐNG'}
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

        {/* KHUNG NHẬP MÃ GIẢM GIÁ / VOUCHER KHUYẾN MÃI (ĐỘ TƯƠNG PHẢN CAO, CHUẨN DỰ ÁN THỰC TẾ) */}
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
                Đã giảm -{Number(appliedPromo.discountAmount).toLocaleString('vi-VN')}đ ({appliedPromo.code})
              </span>
            )}
          </div>

          <div className="d-flex gap-2">
            <input
              type="text"
              value={promoCode}
              onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === 'Enter' && handleApplyPromo()}
              placeholder="Nhập mã giảm giá của bạn..."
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
                disabled={promoLoading}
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

        {/* TỔNG KẾT & XÁC NHẬN ĐẶT SÂN */}
        <div className="mt-4 d-flex flex-column flex-sm-row justify-content-between align-items-stretch align-items-sm-center gap-3 border-top border-secondary border-opacity-20 pt-3 pt-sm-4">
          <div className="text-white">
            {selectedSlot ? (
              <div>
                <p className="mb-1 small">
                  Khung giờ chọn: <span className="text-success fw-bold fs-6">{selectedSlot}</span>
                  <span className="text-white-50 ms-2">({formatDateVN(selectedDate)})</span>
                </p>
                <div className="d-flex align-items-center gap-2 flex-wrap">
                  <span className="text-muted small">Tạm tính:</span>
                  {appliedPromo && (
                    <span className="text-muted small text-decoration-line-through">
                      {basePrice.toLocaleString('vi-VN')}đ
                    </span>
                  )}
                  <span className="fw-black" style={{ color: 'var(--primary-neon)', fontSize: '1.15rem' }}>
                    {finalPrice.toLocaleString('vi-VN')}đ
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-muted mb-0 italic text-white small" style={{ opacity: 0.6 }}>
                Vui lòng chọn một khung giờ trống...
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
              disabled={!selectedSlot}
              onClick={handleBooking}
              className="btn btn-cta-primary flex-1 flex-sm-none px-3 px-sm-5"
              style={{
                borderRadius: '30px',
                background: 'var(--primary-neon)',
                border: 'none',
                color: '#000',
                fontWeight: 700,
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
