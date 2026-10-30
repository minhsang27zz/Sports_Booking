import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { API_BASE_URL } from '../utils/apiConfig';

const BookingModal = ({ field, selectedDate, onClose, onConfirm }) => {
  const navigate = useNavigate();
  const [bookedSlots, setBookedSlots] = useState([]); 
  const [loading, setLoading] = useState(true);
  const [selectedSlot, setSelectedSlot] = useState(null);

  // Fetch already booked slots for this field and date
  useEffect(() => {
    const fetchBookedSlots = async () => {
      setLoading(true);
      try {
        const res = await axios.get(`${API_BASE_URL}/api/fields/${field.id}/booked-slots?date=${selectedDate}`);
        if(res.data.success) {
          setBookedSlots(res.data.bookedSlots);
        }
      } catch (error) {
        console.error("Lỗi khi tải lịch sân:", error);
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
    // Nếu là hôm nay, chỉ hiện các giờ trong tương lai (h > currentHour)
    if (selectedDate === todayStr) {
      if (i > currentHour) {
        hours.push(`${i < 10 ? '0' + i : i}:00`);
      }
    } else {
      hours.push(`${i < 10 ? '0' + i : i}:00`);
    }
  }

  const handleBooking = async () => {
    if (selectedSlot) {
      const userStr = localStorage.getItem('user');
      const user = userStr ? JSON.parse(userStr) : null;

      if (!user || !user.id) {
        alert('Bạn cần đăng nhập để đặt sân!');
        return;
      }

      // price_per_hour là số thực (đồng), được set trong FieldList.jsx
      const priceToSend = field.price_per_hour || 0;

      try {
        const res = await axios.post(`${API_BASE_URL}/api/booking/confirm`, {
          fieldId: field.id,
          userId: user.id,
          date: selectedDate,
          time: selectedSlot,
          price: priceToSend
        });

        if (res.data.success) {
          onConfirm(field.name, selectedSlot);
          navigate('/payment', { 
            state: { 
              fieldName: field.name, 
              time: `${selectedDate} ${selectedSlot}`, 
              price: field.price,
              address: field.address,
              bookingId: res.data.bookingId,
              bookingCode: res.data.bookingCode,
            } 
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
    <div className="modal-overlay" style={{
      position: 'fixed', top: 0, left: 0, width: '100%', height: '100%',
      background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(10px)',
      zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '12px'
    }}>
      <div className="glass-card p-3 p-sm-4 p-md-5 w-100 touch-scroll" style={{ maxWidth: '800px', maxHeight: '92vh', overflowY: 'auto', border: '1px solid var(--primary-neon)' }}>
        <div className="d-flex flex-column flex-sm-row justify-content-between align-items-start gap-3 mb-3 mb-md-4">
          <div className="flex-grow-1">
            <h2 className="text-white fw-bold mb-1" style={{ fontSize: 'clamp(1.2rem, 3.5vw, 1.75rem)' }}>{field.name}</h2>
            <p className="text-muted small mb-0">📍 {field.address}</p>
          </div>
          <div className="d-flex align-items-center justify-content-between w-100 w-sm-auto gap-2">
            <span className="badge bg-success px-3 py-2 rounded-pill" style={{fontSize: '0.85rem'}}>Lịch: {selectedDate}</span>
            <button onClick={onClose} className="btn-close btn-close-white ms-auto"></button>
          </div>
        </div>

        <h5 className="text-white mb-3 mb-md-4" style={{ fontSize: 'clamp(0.95rem, 2.5vw, 1.25rem)' }}>Sơ đồ lịch sân (7:00 - 22:00)</h5>
        
        {loading ? (
          <div className="text-center py-5">
            <div className="spinner-border text-success" role="status"></div>
            <p className="text-white mt-3">Đang cập nhật lịch trống...</p>
          </div>
        ) : (
          <div className="row g-2 g-sm-3">
            {hours.length > 0 ? (
              hours.map(hour => {
                const isBooked = bookedSlots.includes(hour);
                const isSelected = selectedSlot === hour;
                
                return (
                  <div key={hour} className="col-4 col-sm-3 col-md-2">
                    <button 
                      disabled={isBooked}
                      onClick={() => setSelectedSlot(hour)}
                      className={`w-100 py-2 py-sm-3 px-1 rounded-3 rounded-sm-4 border transition-all ${
                        isBooked ? 'bg-secondary opacity-50 border-0' : 
                        isSelected ? 'bg-success border-success text-white shadow-lg scale-105' : 
                        'bg-dark border-secondary text-white hover-neon'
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
                <p className="text-warning mb-0 border border-warning border-opacity-25 rounded-3 py-3" style={{background: 'rgba(241,196,15,0.05)'}}>
                  ⚠️ Hiện tại đã hết khung giờ có thể đặt cho ngày này. Vui lòng chọn ngày khác!
                </p>
              </div>
            )}
          </div>
        )}

        <div className="mt-4 mt-sm-5 d-flex flex-column flex-sm-row justify-content-between align-items-stretch align-items-sm-center gap-3 border-top border-secondary border-opacity-20 pt-3 pt-sm-4">
          <div className="text-white">
            {selectedSlot ? (
              <p className="mb-0 small sm:text-base">Đang chọn: <span className="text-success fw-bold fs-6 fs-sm-5">{selectedSlot}</span></p>
            ) : (
              <p className="text-muted mb-0 italic text-white small" style={{opacity: 0.6}}>Vui lòng chọn một khung giờ trống...</p>
            )}
          </div>
          <div className="d-flex gap-2 gap-sm-3 justify-content-end">
            <button onClick={onClose} className="btn flex-1 flex-sm-none px-4 text-white" style={{ background: 'rgba(255,255,255,0.1)', borderRadius: '30px' }}>HỦY</button>
            <button 
              disabled={!selectedSlot}
              onClick={handleBooking}
              className="btn btn-cta-primary flex-1 flex-sm-none px-3 px-sm-5" 
              style={{ borderRadius: '30px', background: 'var(--primary-neon)', border: 'none', color: '#000', fontWeight: 700 }}
            >
              XÁC NHẬN ĐẶT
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
      `}</style>
    </div>
  );
};

export default BookingModal;
