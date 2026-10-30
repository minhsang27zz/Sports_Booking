import React, { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import axios from 'axios';
import { Search, MapPin, Star, Clock, Zap, ChevronRight, Users } from 'lucide-react';
import BookingModal from '../components/BookingModal';
import { API_BASE_URL } from '../utils/apiConfig';

const SPORT_CONFIG = {
  soccer: {
    label: 'Bóng Đá', emoji: '⚽', type: 'Bóng Đá',
    gradient: 'linear-gradient(135deg, #1a9e52, #0d6b38)',
    image: '/soccer_bg.png'
  },
  basketball: {
    label: 'Bóng Rổ', emoji: '🏀', type: 'Bóng Rổ',
    gradient: 'linear-gradient(135deg, #e07b00, #a85a00)',
    image: '/basketball_bg.png'
  },
  tennis: {
    label: 'Tennis', emoji: '🎾', type: 'Tennis',
    gradient: 'linear-gradient(135deg, #5a9e00, #3a6b00)',
    image: '/tennis_bg.png'
  },
  default: {
    label: 'Thể Thao', emoji: '🏟️', type: '',
    gradient: 'linear-gradient(135deg, #2ecc71, #27ae60)',
    image: '/soccer_bg.png'
  }
};

const FALLBACK_IMAGES = {
  'Bóng Đá': '/soccer_bg.png',
  'Bóng Rổ': '/basketball_bg.png',
  'Tennis': '/tennis_bg.png',
  'Cầu Lông': '/soccer_bg.png',
};

const getStatusStyle = (status) => {
  switch (status) {
    case 'Còn sân': return { bg: 'rgba(46,204,113,0.15)', color: '#2ecc71', dot: '#2ecc71' };
    case 'Đã có lịch': return { bg: 'rgba(241,196,15,0.15)', color: '#f1c40f', dot: '#f1c40f' };
    case 'Hết sân': return { bg: 'rgba(231,76,60,0.15)', color: '#e74c3c', dot: '#e74c3c' };
    default: return { bg: 'rgba(46,204,113,0.15)', color: '#2ecc71', dot: '#2ecc71' };
  }
};

const FieldList = () => {
  const { sport } = useParams();
  const config = SPORT_CONFIG[sport] || SPORT_CONFIG.default;

  const [fields, setFields] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [selectedField, setSelectedField] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);

  // Generate next 7 days
  const dates = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() + i);
    const dayNames = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
    return {
      full: d.toISOString().split('T')[0],
      day: d.getDate(),
      month: d.getMonth() + 1,
      name: i === 0 ? 'Hôm nay' : i === 1 ? 'Ngày mai' : dayNames[d.getDay()]
    };
  });

  useEffect(() => {
    const fetchData = async () => {
      setLoading(true);
      try {
        const [fieldsRes, availRes] = await Promise.all([
          axios.get(`${API_BASE_URL}/api/admin/fields`),
          axios.get(`${API_BASE_URL}/api/fields/availability?date=${selectedDate}`)
        ]);

        let data = Array.isArray(fieldsRes.data) ? fieldsRes.data : [];

        // Filter by sport type
        if (config.type) {
          data = data.filter(f => f.type === config.type);
        }

        // Merge availability
        const availData = availRes.data?.data || [];
        const mergedFields = data.map(f => {
          const avail = availData.find(a => a.fieldId === f.id);
          const image = f.image_url || f.image || FALLBACK_IMAGES[f.type] || '/soccer_bg.png';
          const priceNum = Number(f.price_per_hour || f.price || 0);
          const priceDisplay = priceNum ? `${(priceNum / 1000).toFixed(0)}k/h` : 'Liên hệ';
          return {
            ...f,
            image,
            price: priceDisplay,          // chuỗi để hiển thị UI
            price_per_hour: priceNum,     // số để gửi lên backend
            rating: f.rating || 4.5,
            status: avail ? avail.status : 'Còn sân',
            address: f.address || 'Xem chi tiết',
          };
        });

        setFields(mergedFields);
      } catch (error) {
        console.error("Lỗi khi tải danh sách sân:", error);
        // Fallback mock data
        const mock = [
          { id: 1, name: 'Sân bóng cỏ nhân tạo A', type: 'Bóng Đá', price: '200k/h', image: '/soccer_bg.png', address: '123 Lê Lợi, Q.1', rating: 4.8, status: 'Còn sân' },
          { id: 2, name: 'Sân bóng cỏ nhân tạo B', type: 'Bóng Đá', price: '220k/h', image: '/soccer_bg.png', address: '456 Nguyễn Văn Linh, Q.7', rating: 4.5, status: 'Đã có lịch' },
          { id: 3, name: 'Sân cầu lông Sky', type: 'Cầu Lông', price: '50k/h', image: '/soccer_bg.png', address: '789 Lê Văn Việt, TP. Thủ Đức', rating: 4.9, status: 'Còn sân' },
          { id: 4, name: 'Sân Tennis Riverside', type: 'Tennis', price: '150k/h', image: '/tennis_bg.png', address: '101 Bến Vân Đồn, Q.4', rating: 4.7, status: 'Còn sân' },
          { id: 5, name: 'Sân bóng rổ Đa Năng', type: 'Bóng Rổ', price: '80k/h', image: '/basketball_bg.png', address: '202 Hoàng Diệu, Q.4', rating: 4.6, status: 'Hết sân' },
        ];
        const filtered = config.type ? mock.filter(f => f.type === config.type) : mock;
        setFields(filtered);
      }
      setLoading(false);
    };
    fetchData();
  }, [sport, selectedDate]);

  const filteredFields = fields.filter(f =>
    f.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    (f.address || '').toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div style={{ paddingTop: 'clamp(90px, 12vh, 130px)', paddingBottom: '60px', minHeight: '100vh', position: 'relative', zIndex: 5 }}>
      {/* Hero Section */}
      <div className="container mb-4 mb-md-5 px-3 px-sm-4">
        <div className="d-flex flex-column flex-md-row justify-content-between align-items-start align-items-md-center gap-3 gap-md-4">
          <div>
            <div className="d-flex align-items-center gap-2 mb-2 mb-md-3">
              <span style={{
                background: 'rgba(46,204,113,0.1)',
                border: '1px solid rgba(46,204,113,0.3)',
                color: '#2ecc71',
                padding: '4px 14px',
                borderRadius: '30px',
                fontSize: '0.75rem',
                fontWeight: 700,
                letterSpacing: '1px'
              }}>KHÁM PHÁ TRẢI NGHIỆM</span>
              <span style={{ color: 'rgba(255,255,255,0.4)', fontSize: '0.85rem' }}>{fields.length} sân có sẵn</span>
            </div>
            <h1 style={{ fontWeight: 900, fontSize: 'clamp(1.8rem, 5vw, 3.5rem)', letterSpacing: '-1.5px', lineHeight: 1.15 }}>
              DANH SÁCH{' '}
              <span style={{
                background: 'linear-gradient(135deg, #2ecc71, #27ae60)',
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent'
              }}>
                {config.emoji} {config.label.toUpperCase()}
              </span>
            </h1>
          </div>

          {/* Search */}
          <div style={{ position: 'relative', width: '100%', maxWidth: '340px' }}>
            <Search size={16} style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', color: 'rgba(255,255,255,0.4)' }} />
            <input
              type="text"
              placeholder="Tìm kiếm sân..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{
                width: '100%',
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.1)',
                color: 'white',
                borderRadius: '50px',
                padding: '12px 20px 12px 42px',
                outline: 'none',
                fontSize: '0.9rem'
              }}
            />
          </div>
        </div>
      </div>

      {/* Date Selector */}
      <div className="container mb-4 mb-md-5 px-3 px-sm-4">
        <div className="touch-scroll" style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '8px', scrollbarWidth: 'none' }}>
          {dates.map((d) => {
            const isActive = selectedDate === d.full;
            return (
              <button
                key={d.full}
                onClick={() => setSelectedDate(d.full)}
                style={{
                  minWidth: '85px',
                  flexShrink: 0,
                  padding: '10px 14px',
                  borderRadius: '16px',
                  border: isActive ? 'none' : '1px solid rgba(255,255,255,0.1)',
                  background: isActive ? '#2ecc71' : 'rgba(255,255,255,0.05)',
                  color: isActive ? '#000' : 'rgba(255,255,255,0.7)',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '4px',
                  boxShadow: isActive ? '0 8px 24px rgba(46,204,113,0.35)' : 'none',
                }}
              >
                <span style={{ fontSize: '0.7rem', fontWeight: isActive ? 700 : 400, letterSpacing: '0.5px', textTransform: 'uppercase' }}>{d.name}</span>
                <span style={{ fontSize: '1.25rem', fontWeight: 800, lineHeight: 1 }}>{d.day}</span>
                <span style={{ fontSize: '0.7rem', opacity: 0.8 }}>Tháng {d.month}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Fields Grid */}
      <div className="container px-3 px-sm-4">
        {loading ? (
          <div style={{ textAlign: 'center', padding: '80px 0' }}>
            <div style={{
              width: '50px', height: '50px', border: '3px solid rgba(46,204,113,0.3)',
              borderTopColor: '#2ecc71', borderRadius: '50%', margin: '0 auto 20px',
              animation: 'spin 1s linear infinite'
            }} />
            <p style={{ color: 'rgba(255,255,255,0.5)', marginTop: '16px' }}>Đang tải danh sách sân...</p>
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
          </div>
        ) : filteredFields.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '80px 0' }}>
            <div style={{ fontSize: '4rem', marginBottom: '16px' }}>🏟️</div>
            <h4 style={{ color: 'rgba(255,255,255,0.7)', fontWeight: 600 }}>Không tìm thấy sân phù hợp</h4>
            <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: '0.9rem' }}>Hãy thử tìm kiếm với từ khóa khác hoặc chọn ngày khác</p>
          </div>
        ) : (
          <div className="row g-4">
            {filteredFields.map(field => {
              const st = getStatusStyle(field.status);
              const isBooked = field.status === 'Hết sân';
              return (
                <div className="col-md-6 col-lg-4" key={field.id}>
                  <div
                    className="h-100"
                    style={{
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      borderRadius: '20px',
                      overflow: 'hidden',
                      display: 'flex',
                      flexDirection: 'column',
                      transition: 'transform 0.3s ease, box-shadow 0.3s ease',
                      position: 'relative',
                    }}
                    onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-6px)'; e.currentTarget.style.boxShadow = '0 20px 50px rgba(0,0,0,0.4)'; }}
                    onMouseLeave={e => { e.currentTarget.style.transform = 'translateY(0)'; e.currentTarget.style.boxShadow = 'none'; }}
                  >
                    {/* Image */}
                    <div style={{ height: '200px', overflow: 'hidden', position: 'relative' }}>
                      <img
                        src={field.image}
                        alt={field.name}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', transition: 'transform 0.5s ease' }}
                        onMouseEnter={e => e.target.style.transform = 'scale(1.08)'}
                        onMouseLeave={e => e.target.style.transform = 'scale(1)'}
                        onError={e => { e.target.src = '/soccer_bg.png'; }}
                      />
                      {/* Gradient overlay */}
                      <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '80px', background: 'linear-gradient(transparent, rgba(0,0,0,0.7))' }} />
                      {/* Price tag */}
                      <div style={{
                        position: 'absolute', top: '14px', right: '14px',
                        background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(8px)',
                        border: '1px solid rgba(46,204,113,0.4)',
                        borderRadius: '30px', padding: '5px 14px',
                        color: '#2ecc71', fontWeight: 800, fontSize: '0.9rem'
                      }}>
                        {field.price}
                      </div>
                      {/* Type badge */}
                      <div style={{
                        position: 'absolute', bottom: '14px', left: '14px',
                        background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(8px)',
                        borderRadius: '8px', padding: '4px 10px',
                        color: 'rgba(255,255,255,0.9)', fontSize: '0.75rem', fontWeight: 600
                      }}>
                        {field.type}
                      </div>
                    </div>

                    {/* Content */}
                    <div style={{ padding: '20px', flexGrow: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      {/* Status */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{
                          display: 'inline-flex', alignItems: 'center', gap: '6px',
                          background: st.bg, border: `1px solid ${st.color}30`,
                          borderRadius: '30px', padding: '4px 12px'
                        }}>
                          <div style={{ width: 7, height: 7, borderRadius: '50%', background: st.dot, boxShadow: `0 0 6px ${st.dot}` }} />
                          <span style={{ color: st.color, fontSize: '0.75rem', fontWeight: 700 }}>{field.status}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#f1c40f' }}>
                          <Star size={13} fill="#f1c40f" />
                          <span style={{ fontSize: '0.85rem', fontWeight: 700, color: 'rgba(255,255,255,0.9)' }}>{field.rating}</span>
                        </div>
                      </div>

                      {/* Name */}
                      <h4 style={{ fontWeight: 800, fontSize: '1.1rem', color: '#fff', margin: 0, lineHeight: 1.3 }}>{field.name}</h4>

                      {/* Address */}
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', color: 'rgba(255,255,255,0.5)' }}>
                        <MapPin size={14} style={{ marginTop: '2px', flexShrink: 0, color: '#2ecc71' }} />
                        <span style={{ fontSize: '0.82rem', lineHeight: 1.4 }}>{field.address}</span>
                      </div>

                      {/* Features */}
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        {['Đèn LED', 'Bãi xe', 'Phòng thay đồ'].map(feat => (
                          <span key={feat} style={{
                            background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)',
                            borderRadius: '6px', padding: '3px 10px', fontSize: '0.72rem', color: 'rgba(255,255,255,0.6)'
                          }}>{feat}</span>
                        ))}
                      </div>

                      {/* CTA Button */}
                      <button
                        disabled={isBooked}
                        onClick={() => { setSelectedField(field); setShowModal(true); }}
                        style={{
                          marginTop: 'auto',
                          width: '100%', padding: '12px',
                          borderRadius: '12px', border: 'none',
                          background: isBooked ? 'rgba(255,255,255,0.06)' : 'linear-gradient(135deg, #2ecc71, #27ae60)',
                          color: isBooked ? 'rgba(255,255,255,0.3)' : '#000',
                          fontWeight: 700, fontSize: '0.9rem',
                          cursor: isBooked ? 'not-allowed' : 'pointer',
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                          transition: 'all 0.2s ease',
                          boxShadow: isBooked ? 'none' : '0 4px 16px rgba(46,204,113,0.3)'
                        }}
                      >
                        {isBooked ? 'Hết Lịch Hôm Nay' : (
                          <>
                            <Zap size={16} fill="#000" />
                            ĐẶT SÂN NGAY
                            <ChevronRight size={16} />
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Booking Modal */}
      {showModal && selectedField && (
        <BookingModal
          field={selectedField}
          selectedDate={selectedDate}
          onClose={() => { setShowModal(false); setSelectedField(null); }}
          onConfirm={() => {
            setShowModal(false);
            setSelectedField(null);
          }}
        />
      )}
    </div>
  );
};

export default FieldList;
