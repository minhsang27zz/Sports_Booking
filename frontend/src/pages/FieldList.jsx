import React, { useState, useEffect, useMemo } from 'react';
import { useParams } from 'react-router-dom';
import axios from 'axios';
import {
  Search,
  MapPin,
  Star,
  Zap,
  ChevronRight,
  Filter,
  Tag,
  Copy,
  CheckCircle2,
  LayoutGrid,
  Layers,
  X,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import BookingModal from '../components/BookingModal';
import { API_BASE_URL } from '../utils/apiConfig';

// Cấu hình chi tiết từng Danh mục Bộ môn Thể thao
const CATEGORY_CATALOG = [
  {
    id: 'all',
    type: '',
    label: 'Tất Cả Bộ Môn',
    shortDesc: 'Toàn bộ hệ thống sân',
    emoji: '🏟️',
    accent: '#2ecc71',
    bgGlow: 'rgba(46, 204, 113, 0.16)',
    border: 'rgba(46, 204, 113, 0.45)',
    image: '/soccer_bg.png',
  },
  {
    id: 'soccer',
    type: 'Bóng Đá',
    label: 'Sân Bóng Đá',
    shortDesc: 'Sân 5 & Sân 7 cỏ FIFA',
    emoji: '⚽',
    accent: '#2ecc71',
    bgGlow: 'rgba(46, 204, 113, 0.16)',
    border: 'rgba(46, 204, 113, 0.45)',
    image: '/soccer_bg.png',
    features: ['Cỏ FIFA chuẩn', 'Đèn LED chống chói', 'Phòng thay đồ', 'Bãi xe rộng'],
  },
  {
    id: 'badminton',
    type: 'Cầu Lông',
    label: 'Sân Cầu Lông',
    shortDesc: 'Thảm PVC chuẩn BWF',
    emoji: '🏸',
    accent: '#00d2d3',
    bgGlow: 'rgba(0, 210, 211, 0.16)',
    border: 'rgba(0, 210, 211, 0.45)',
    image: '/badminton_bg.png',
    features: ['Thảm Yonex BWF', 'Trần cao 10m', 'Đèn chống lóa', 'Cho thuê vợt'],
  },
  {
    id: 'tennis',
    type: 'Tennis',
    label: 'Sân Tennis',
    shortDesc: 'Mặt sân cứng US Open',
    emoji: '🎾',
    accent: '#f1c40f',
    bgGlow: 'rgba(241, 196, 15, 0.16)',
    border: 'rgba(241, 196, 15, 0.45)',
    image: '/tennis_bg.png',
    features: ['Mặt sân US Open', 'Lưới chắn gió', 'Khu vực nghỉ VIP', 'Đèn đêm'],
  },
  {
    id: 'basketball',
    type: 'Bóng Rổ',
    label: 'Sân Bóng Rổ',
    shortDesc: 'Sân tiêu chuẩn FIBA',
    emoji: '🏀',
    accent: '#ff9f43',
    bgGlow: 'rgba(255, 159, 67, 0.16)',
    border: 'rgba(255, 159, 67, 0.45)',
    image: '/basketball_bg.png',
    features: ['Rổ kính cường lực', 'Sàn giảm chấn', 'Bảng điểm điện tử', 'Khán đài'],
  },
];

const FALLBACK_IMAGES = {
  'Bóng Đá': '/soccer_bg.png',
  'Cầu Lông': '/badminton_bg.png',
  Tennis: '/tennis_bg.png',
  'Bóng Rổ': '/basketball_bg.png',
};

const getCategoryMeta = (type) => {
  return CATEGORY_CATALOG.find((c) => c.type === type) || CATEGORY_CATALOG[1];
};

const getStatusStyle = (status) => {
  switch (status) {
    case 'Còn sân':
      return { bg: 'rgba(46,204,113,0.16)', color: '#2ecc71', dot: '#2ecc71' };
    case 'Đã có lịch':
      return { bg: 'rgba(241,196,15,0.16)', color: '#f1c40f', dot: '#f1c40f' };
    case 'Hết sân':
      return { bg: 'rgba(231,76,60,0.16)', color: '#e74c3c', dot: '#e74c3c' };
    default:
      return { bg: 'rgba(46,204,113,0.16)', color: '#2ecc71', dot: '#2ecc71' };
  }
};

const FieldList = () => {
  const { sport } = useParams();

  // Danh mục bộ môn đang chọn
  const [selectedCategory, setSelectedCategory] = useState(() => {
    if (sport && CATEGORY_CATALOG.some((c) => c.id === sport)) return sport;
    return 'all';
  });

  useEffect(() => {
    if (sport && CATEGORY_CATALOG.some((c) => c.id === sport)) {
      setSelectedCategory(sport);
    }
  }, [sport]);

  const [fields, setFields] = useState([]);
  const [activePromotions, setActivePromotions] = useState([]);
  const [copiedPromo, setCopiedPromo] = useState('');
  const [loading, setLoading] = useState(true);
  const [selectedField, setSelectedField] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);

  // Bộ lọc tìm kiếm đa tiêu chí
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [priceFilter, setPriceFilter] = useState('all'); // all | under100 | 100to200 | over200
  const [statusFilter, setStatusFilter] = useState('all'); // all | available
  const [sortBy, setSortBy] = useState('category'); // category | rating | priceAsc | priceDesc
  const [viewMode, setViewMode] = useState('grouped'); // grouped (Chia theo khu vực danh mục) | grid (Lưới chung)

  // Generate next 7 days
  const dates = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() + i);
      const dayNames = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
      return {
        full: d.toISOString().split('T')[0],
        day: d.getDate(),
        month: d.getMonth() + 1,
        name: i === 0 ? 'Hôm nay' : i === 1 ? 'Ngày mai' : dayNames[d.getDay()],
      };
    });
  }, []);

  useEffect(() => {
    const fetchData = async () => {
      setLoading(true);
      try {
        const [fieldsRes, availRes, promoRes] = await Promise.all([
          axios.get(`${API_BASE_URL}/api/admin/fields`),
          axios
            .get(`${API_BASE_URL}/api/fields/availability?date=${selectedDate}`)
            .catch(() => ({ data: { data: [] } })),
          axios.get(`${API_BASE_URL}/api/promotions`).catch(() => ({ data: { data: [] } })),
        ]);

        if (promoRes.data?.data) {
          setActivePromotions(promoRes.data.data);
        }

        const rawData = Array.isArray(fieldsRes.data)
          ? fieldsRes.data
          : Array.isArray(fieldsRes.data?.value)
          ? fieldsRes.data.value
          : Array.isArray(fieldsRes.data?.data)
          ? fieldsRes.data.data
          : [];

        const availData = availRes.data?.data || [];
        const mergedFields = rawData.map((f, idx) => {
          const avail = availData.find((a) => Number(a.fieldId) === Number(f.id));
          const fallbackImg = FALLBACK_IMAGES[f.type] || '/soccer_bg.png';
          const image =
            f.image_url && f.image_url !== '/soccer_bg.png'
              ? f.image_url
              : fallbackImg;
          const priceNum = Number(f.price_per_hour || f.price || 150000);
          const priceDisplay = priceNum ? `${(priceNum / 1000).toFixed(0)}k/h` : 'Liên hệ';
          const ratings = [4.9, 4.8, 4.7, 4.9, 4.8, 4.6, 4.8];
          return {
            ...f,
            image,
            price: priceDisplay,
            price_per_hour: priceNum,
            rating: f.rating || ratings[idx % ratings.length],
            status: avail ? avail.status : 'Còn sân',
            availableCount: avail ? avail.availableCount : 16,
            totalSlots: avail ? avail.totalSlots : 16,
            branch_name: f.branch_name || 'Cơ sở Trung tâm',
            address: f.address || 'TP. Hồ Chí Minh',
            description:
              f.description ||
              `Sân ${f.type} chất lượng cao đạt tiêu chuẩn thi đấu, trang bị đèn LED và tiện ích đầy đủ.`,
          };
        });

        setFields(mergedFields);
      } catch (error) {
        console.error('Lỗi khi tải danh sách sân:', error);
        const mock = [
          {
            id: 1,
            name: 'Sân bóng cỏ nhân tạo A',
            type: 'Bóng Đá',
            price: '200k/h',
            price_per_hour: 200000,
            image: '/soccer_bg.png',
            branch_name: 'SPORTY Quận 1',
            address: '123 Lê Lợi, Q.1, TP. HCM',
            description: 'Sân 7 người, cỏ nhân tạo đạt chuẩn FIFA, hệ thống chiếu sáng LED hiện đại.',
            rating: 4.9,
            status: 'Còn sân',
            availableCount: 15,
            totalSlots: 16,
          },
          {
            id: 2,
            name: 'Sân bóng cỏ nhân tạo B',
            type: 'Bóng Đá',
            price: '220k/h',
            price_per_hour: 220000,
            image: '/soccer_bg.png',
            branch_name: 'SPORTY Quận 1',
            address: '123 Lê Lợi, Q.1, TP. HCM',
            description: 'Sân 7 người cao cấp có khán đài và khu vực khởi động riêng.',
            rating: 4.8,
            status: 'Đã có lịch',
            availableCount: 12,
            totalSlots: 16,
          },
          {
            id: 7,
            name: 'Sân bóng đá Mini C',
            type: 'Bóng Đá',
            price: '180k/h',
            price_per_hour: 180000,
            image: '/soccer_bg.png',
            branch_name: 'SPORTY Quận 7',
            address: '56 Nguyễn Lương Bằng, Q.7, TP. HCM',
            description: 'Sân bóng mini 5 người phù hợp luyện tập tốc độ và kỹ thuật.',
            rating: 4.7,
            status: 'Còn sân',
            availableCount: 16,
            totalSlots: 16,
          },
          {
            id: 3,
            name: 'Sân cầu lông Sky (Sân 1)',
            type: 'Cầu Lông',
            price: '50k/h',
            price_per_hour: 50000,
            image: '/badminton_bg.png',
            branch_name: 'SPORTY Thủ Đức',
            address: '280 Võ Văn Ngân, TP. Thủ Đức',
            description: 'Thảm thi đấu Yonex đạt chuẩn BWF, trần cao 10m thông thoáng.',
            rating: 4.9,
            status: 'Còn sân',
            availableCount: 14,
            totalSlots: 16,
          },
          {
            id: 4,
            name: 'Sân cầu lông Sky (Sân 2)',
            type: 'Cầu Lông',
            price: '50k/h',
            price_per_hour: 50000,
            image: '/badminton_bg.png',
            branch_name: 'SPORTY Thủ Đức',
            address: '280 Võ Văn Ngân, TP. Thủ Đức',
            description: 'Thảm chuẩn thi đấu, ánh sáng chống chói mắt chuyên dụng.',
            rating: 4.8,
            status: 'Còn sân',
            availableCount: 16,
            totalSlots: 16,
          },
          {
            id: 5,
            name: 'Sân Tennis Riverside',
            type: 'Tennis',
            price: '150k/h',
            price_per_hour: 150000,
            image: '/tennis_bg.png',
            branch_name: 'SPORTY Quận 1',
            address: '123 Lê Lợi, Q.1, TP. HCM',
            description: 'Mặt sân cứng US Open, có lưới chắn gió và đèn ban đêm.',
            rating: 4.8,
            status: 'Còn sân',
            availableCount: 15,
            totalSlots: 16,
          },
          {
            id: 6,
            name: 'Sân bóng rổ Đa Năng',
            type: 'Bóng Rổ',
            price: '80k/h',
            price_per_hour: 80000,
            image: '/basketball_bg.png',
            branch_name: 'SPORTY Quận 7',
            address: '56 Nguyễn Lương Bằng, Q.7, TP. HCM',
            description: 'Sân bóng rổ tiêu chuẩn FIBA, rổ kính cường lực có đệm chống sốc.',
            rating: 4.7,
            status: 'Còn sân',
            availableCount: 16,
            totalSlots: 16,
          },
        ];
        setFields(mock);
      }
      setLoading(false);
    };
    fetchData();
  }, [selectedDate]);

  // Danh sách chi nhánh duy nhất để lọc
  const branchesList = useMemo(() => {
    const set = new Set();
    fields.forEach((f) => {
      if (f.branch_name) set.add(f.branch_name);
    });
    return Array.from(set);
  }, [fields]);

  // Đếm số lượng sân theo từng danh mục bộ môn
  const categoryCounts = useMemo(() => {
    const counts = { all: fields.length };
    CATEGORY_CATALOG.forEach((c) => {
      if (c.type) {
        counts[c.id] = fields.filter((f) => f.type === c.type).length;
      }
    });
    return counts;
  }, [fields]);

  const activeCategoryConfig = useMemo(() => {
    return CATEGORY_CATALOG.find((c) => c.id === selectedCategory) || CATEGORY_CATALOG[0];
  }, [selectedCategory]);

  // Lọc và sắp xếp danh sách sân
  const filteredFields = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = fields.filter((f) => {
      // 1. Lọc theo danh mục bộ môn
      if (activeCategoryConfig.type && f.type !== activeCategoryConfig.type) {
        return false;
      }
      // 2. Lọc theo chi nhánh / khu vực
      if (selectedBranch !== 'all' && f.branch_name !== selectedBranch) {
        return false;
      }
      // 3. Lọc theo mức giá
      const p = Number(f.price_per_hour || 0);
      if (priceFilter === 'under100' && p >= 100000) return false;
      if (priceFilter === '100to200' && (p < 100000 || p > 200000)) return false;
      if (priceFilter === 'over200' && p <= 200000) return false;
      // 4. Lọc theo trạng thái
      if (statusFilter === 'available' && f.status === 'Hết sân') return false;
      // 5. Tìm kiếm từ khóa
      if (q) {
        const matchName = (f.name || '').toLowerCase().includes(q);
        const matchAddr = (f.address || '').toLowerCase().includes(q);
        const matchBranch = (f.branch_name || '').toLowerCase().includes(q);
        const matchType = (f.type || '').toLowerCase().includes(q);
        const matchDesc = (f.description || '').toLowerCase().includes(q);
        if (!matchName && !matchAddr && !matchBranch && !matchType && !matchDesc) return false;
      }
      return true;
    });

    if (sortBy === 'rating') {
      return [...list].sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0));
    }
    if (sortBy === 'priceAsc') {
      return [...list].sort((a, b) => Number(a.price_per_hour || 0) - Number(b.price_per_hour || 0));
    }
    if (sortBy === 'priceDesc') {
      return [...list].sort((a, b) => Number(b.price_per_hour || 0) - Number(a.price_per_hour || 0));
    }
    return list;
  }, [fields, activeCategoryConfig, selectedBranch, priceFilter, statusFilter, searchTerm, sortBy]);

  // Nhóm các sân theo từng bộ môn khi ở chế độ Xem Phân Mục (Grouped View)
  const groupedSections = useMemo(() => {
    const sportCats = CATEGORY_CATALOG.filter((c) => c.type);
    return sportCats
      .map((cat) => ({
        ...cat,
        items: filteredFields.filter((f) => f.type === cat.type),
      }))
      .filter((sec) => sec.items.length > 0);
  }, [filteredFields]);

  const handleResetFilters = () => {
    setSelectedCategory('all');
    setSelectedBranch('all');
    setPriceFilter('all');
    setStatusFilter('all');
    setSearchTerm('');
    setSortBy('category');
  };

  const hasActiveFilter =
    selectedCategory !== 'all' ||
    selectedBranch !== 'all' ||
    priceFilter !== 'all' ||
    statusFilter !== 'all' ||
    Boolean(searchTerm.trim());

  const renderFieldCard = (field) => {
    const st = getStatusStyle(field.status);
    const isBooked = field.status === 'Hết sân';
    const catMeta = getCategoryMeta(field.type);
    const features = catMeta.features || ['Đèn LED', 'Bãi xe', 'Phòng thay đồ'];

    return (
      <div className="col-md-6 col-lg-4" key={field.id}>
        <div
          className="h-100 field-card-glass"
          style={{
            background: 'rgba(10, 18, 28, 0.62)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: '22px',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            transition: 'all 0.3s ease',
            position: 'relative',
          }}
        >
          {/* Image */}
          <div style={{ height: '195px', overflow: 'hidden', position: 'relative' }}>
            <img
              src={field.image}
              alt={field.name}
              style={{ width: '100%', height: '100%', objectFit: 'cover', transition: 'transform 0.5s ease' }}
              className="field-card-img"
              onError={(e) => {
                e.target.src = '/soccer_bg.png';
              }}
            />
            {/* Gradient overlay */}
            <div
              style={{
                position: 'absolute',
                bottom: 0,
                left: 0,
                right: 0,
                height: '95px',
                background: 'linear-gradient(transparent, rgba(8,14,22,0.92))',
              }}
            />

            {/* Branch Badge Top Left */}
            <div
              style={{
                position: 'absolute',
                top: '12px',
                left: '12px',
                background: 'rgba(0,0,0,0.68)',
                backdropFilter: 'blur(8px)',
                border: '1px solid rgba(255,255,255,0.18)',
                borderRadius: '30px',
                padding: '4px 11px',
                color: '#fff',
                fontSize: '0.72rem',
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
              }}
            >
              <span style={{ color: catMeta.accent }}>📍</span> {field.branch_name}
            </div>

            {/* Price tag Top Right */}
            <div
              style={{
                position: 'absolute',
                top: '12px',
                right: '12px',
                background: 'rgba(0,0,0,0.75)',
                backdropFilter: 'blur(8px)',
                border: `1px solid ${catMeta.accent}`,
                borderRadius: '30px',
                padding: '5px 14px',
                color: '#2ecc71',
                fontWeight: 900,
                fontSize: '0.92rem',
                boxShadow: '0 4px 15px rgba(0,0,0,0.35)',
              }}
            >
              {field.price}
            </div>

            {/* Sport Category Badge Bottom Left */}
            <div
              style={{
                position: 'absolute',
                bottom: '12px',
                left: '14px',
                background: catMeta.bgGlow,
                backdropFilter: 'blur(8px)',
                border: `1px solid ${catMeta.border}`,
                borderRadius: '10px',
                padding: '4px 11px',
                color: '#fff',
                fontSize: '0.75rem',
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
              }}
            >
              <span>{catMeta.emoji}</span>
              <span>{field.type}</span>
            </div>

            {/* Available slots count Bottom Right */}
            <div
              style={{
                position: 'absolute',
                bottom: '12px',
                right: '14px',
                background: 'rgba(0,0,0,0.65)',
                borderRadius: '8px',
                padding: '3px 9px',
                color: 'rgba(255,255,255,0.85)',
                fontSize: '0.7rem',
                fontWeight: 600,
              }}
            >
              Trống {field.availableCount ?? 15}/{field.totalSlots ?? 16} ca
            </div>
          </div>

          {/* Content */}
          <div style={{ padding: '18px 20px 20px', flexGrow: 1, display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {/* Status & Rating */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: st.bg,
                  border: `1px solid ${st.color}40`,
                  borderRadius: '30px',
                  padding: '4px 12px',
                }}
              >
                <div
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: st.dot,
                    boxShadow: `0 0 6px ${st.dot}`,
                  }}
                />
                <span style={{ color: st.color, fontSize: '0.74rem', fontWeight: 800 }}>{field.status}</span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#f1c40f' }}>
                <Star size={14} fill="#f1c40f" />
                <span style={{ fontSize: '0.86rem', fontWeight: 800, color: '#fff' }}>{field.rating}</span>
              </div>
            </div>

            {/* Name */}
            <h4 style={{ fontWeight: 800, fontSize: '1.12rem', color: '#fff', margin: 0, lineHeight: 1.3 }}>
              {field.name}
            </h4>

            {/* Short Description */}
            <p
              style={{
                margin: 0,
                fontSize: '0.78rem',
                color: 'rgba(255,255,255,0.62)',
                lineHeight: 1.45,
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {field.description}
            </p>

            {/* Address */}
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '7px',
                color: 'rgba(255,255,255,0.72)',
              }}
            >
              <MapPin size={14} style={{ marginTop: '2px', flexShrink: 0, color: '#2ecc71' }} />
              <span style={{ fontSize: '0.8rem', lineHeight: 1.4 }}>{field.address}</span>
            </div>

            {/* Features */}
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '2px' }}>
              {features.slice(0, 3).map((feat) => (
                <span
                  key={feat}
                  style={{
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    borderRadius: '7px',
                    padding: '3px 9px',
                    fontSize: '0.7rem',
                    color: 'rgba(255,255,255,0.75)',
                    fontWeight: 600,
                  }}
                >
                  {feat}
                </span>
              ))}
            </div>

            {/* CTA Button */}
            <button
              disabled={isBooked}
              onClick={() => {
                setSelectedField(field);
                setShowModal(true);
              }}
              style={{
                marginTop: 'auto',
                paddingTop: '12px',
                paddingBottom: '12px',
                width: '100%',
                borderRadius: '13px',
                border: 'none',
                background: isBooked ? 'rgba(255,255,255,0.06)' : 'linear-gradient(135deg, #2ecc71, #27ae60)',
                color: isBooked ? 'rgba(255,255,255,0.3)' : '#000',
                fontWeight: 800,
                fontSize: '0.9rem',
                cursor: isBooked ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                transition: 'all 0.2s ease',
                boxShadow: isBooked ? 'none' : '0 4px 16px rgba(46,204,113,0.3)',
              }}
            >
              {isBooked ? (
                'Hết Lịch Hôm Nay'
              ) : (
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
  };

  return (
    <div
      style={{
        paddingTop: 'clamp(88px, 11vh, 125px)',
        paddingBottom: '70px',
        minHeight: '100vh',
        position: 'relative',
        zIndex: 5,
      }}
    >
      {/* 1. HERO HEADER & THANH TÌM KIẾM NHANH */}
      <div className="container mb-4 px-3 px-sm-4">
        <div className="d-flex flex-column flex-lg-row justify-content-between align-items-start align-items-lg-end gap-3">
          <div>
            <div className="d-flex align-items-center flex-wrap gap-2 mb-2">
              <span
                style={{
                  background: 'rgba(46,204,113,0.15)',
                  border: '1px solid rgba(46,204,113,0.4)',
                  color: '#2ecc71',
                  padding: '4px 14px',
                  borderRadius: '30px',
                  fontSize: '0.73rem',
                  fontWeight: 800,
                  letterSpacing: '1px',
                }}
              >
                KHÁM PHÁ & ĐẶT SÂN TRỰC TUYẾN
              </span>
              <span
                style={{
                  background: 'rgba(0,0,0,0.45)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  color: 'rgba(255,255,255,0.85)',
                  padding: '4px 12px',
                  borderRadius: '30px',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                }}
              >
                🏟️ {filteredFields.length} / {fields.length} sân sẵn sàng phục vụ
              </span>
            </div>
            <h1
              style={{
                fontWeight: 900,
                fontSize: 'clamp(1.75rem, 4.5vw, 3.1rem)',
                letterSpacing: '-1.2px',
                lineHeight: 1.15,
                margin: 0,
                color: '#fff',
              }}
            >
              HỆ THỐNG SÂN{' '}
              <span
                style={{
                  background: 'linear-gradient(135deg, #2ecc71, #27ae60)',
                  WebkitBackgroundClip: 'text',
                  WebkitTextFillColor: 'transparent',
                }}
              >
                {activeCategoryConfig.emoji} {activeCategoryConfig.label.toUpperCase()}
              </span>
            </h1>
          </div>

          {/* Ô Tìm kiếm thông minh */}
          <div style={{ position: 'relative', width: '100%', maxWidth: '400px' }}>
            <Search
              size={17}
              style={{
                position: 'absolute',
                left: '16px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#2ecc71',
              }}
            />
            <input
              type="text"
              placeholder="Tìm tên sân, bộ môn, quận (Q.1, Q.7, Thủ Đức)..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{
                width: '100%',
                background: 'rgba(10, 18, 28, 0.7)',
                backdropFilter: 'blur(12px)',
                border: '1px solid rgba(46, 204, 113, 0.35)',
                color: 'white',
                borderRadius: '50px',
                padding: '12px 40px 12px 44px',
                outline: 'none',
                fontSize: '0.88rem',
                fontWeight: 600,
                boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
              }}
            />
            {searchTerm && (
              <button
                onClick={() => setSearchTerm('')}
                style={{
                  position: 'absolute',
                  right: '14px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: 'rgba(255,255,255,0.6)',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                <X size={16} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 2. DẢI MÃ GIẢM GIÁ / VOUCHER ĐANG PHÁT HÀNH (CLICK ĐỂ COPY) */}
      {activePromotions.length > 0 && (
        <div className="container mb-3 px-3 px-sm-4">
          <div
            className="d-flex align-items-center gap-2 overflow-x-auto touch-scroll py-2 px-3 rounded-4"
            style={{
              background: 'rgba(10, 18, 28, 0.62)',
              backdropFilter: 'blur(12px)',
              border: '1px solid rgba(46, 204, 113, 0.28)',
              scrollbarWidth: 'none',
            }}
          >
            <span
              className="d-inline-flex align-items-center gap-1.5 fw-bold shrink-0"
              style={{ color: '#2ecc71', fontSize: '0.78rem', whiteSpace: 'nowrap' }}
            >
              <Sparkles size={14} color="#f1c40f" /> Ưu đãi đặt sân hôm nay:
            </span>
            {activePromotions.map((p) => {
              const isCopied = copiedPromo === p.code;
              const remText =
                p.usage_limit && Number(p.usage_limit) > 0
                  ? `Còn ${p.remaining_count ?? Math.max(0, p.usage_limit - (p.used_count || 0))} mã`
                  : 'Đang mở';
              return (
                <button
                  key={p.id || p.code}
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(p.code);
                    setCopiedPromo(p.code);
                    setTimeout(() => setCopiedPromo(''), 2000);
                  }}
                  className="btn btn-sm d-inline-flex align-items-center gap-1.5 shrink-0"
                  style={{
                    background: isCopied ? '#2ecc71' : 'rgba(255,255,255,0.07)',
                    color: isCopied ? '#000' : '#fff',
                    border: '1px dashed rgba(46,204,113,0.45)',
                    borderRadius: '30px',
                    padding: '4px 12px',
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                  }}
                  title={p.description || 'Nhấn để sao chép mã giảm giá'}
                >
                  <Tag size={12} color={isCopied ? '#000' : '#2ecc71'} />
                  <span className="fw-black">{p.code}</span>
                  <span style={{ color: isCopied ? '#000' : '#f1c40f' }}>Giảm {p.discount_percentage}%</span>
                  <span style={{ opacity: 0.7, fontSize: '0.68rem' }}>({remText})</span>
                  {isCopied ? <CheckCircle2 size={12} /> : <Copy size={11} style={{ opacity: 0.7 }} />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. THANH DANH MỤC BỘ MÔN THỂ THAO (SPORT CATEGORY CARDS) */}
      <div className="container mb-3 px-3 px-sm-4">
        <div
          className="touch-scroll"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(5, minmax(155px, 1fr))',
            gap: '12px',
            overflowX: 'auto',
            paddingBottom: '4px',
            scrollbarWidth: 'none',
          }}
        >
          {CATEGORY_CATALOG.map((cat) => {
            const isSelected = selectedCategory === cat.id;
            const count = categoryCounts[cat.id] ?? 0;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(cat.id)}
                style={{
                  padding: '13px 16px',
                  borderRadius: '18px',
                  textAlign: 'left',
                  cursor: 'pointer',
                  transition: 'all 0.25s ease',
                  background: isSelected
                    ? 'linear-gradient(135deg, rgba(46,204,113,0.28), rgba(16,185,129,0.14))'
                    : 'rgba(10, 18, 28, 0.58)',
                  backdropFilter: 'blur(12px)',
                  border: isSelected ? `2px solid ${cat.accent}` : '1px solid rgba(255,255,255,0.12)',
                  boxShadow: isSelected ? `0 8px 25px ${cat.bgGlow}` : 'none',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                }}
              >
                <div
                  style={{
                    width: '44px',
                    height: '44px',
                    borderRadius: '14px',
                    background: isSelected ? cat.accent : 'rgba(255,255,255,0.08)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '1.45rem',
                    flexShrink: 0,
                  }}
                >
                  {cat.emoji}
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="d-flex align-items-center justify-content-between gap-1">
                    <span
                      style={{
                        color: '#fff',
                        fontWeight: 800,
                        fontSize: '0.9rem',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {cat.label}
                    </span>
                    <span
                      style={{
                        background: isSelected ? cat.accent : 'rgba(255,255,255,0.12)',
                        color: isSelected ? '#000' : '#fff',
                        borderRadius: '20px',
                        padding: '1px 8px',
                        fontSize: '0.7rem',
                        fontWeight: 800,
                      }}
                    >
                      {count}
                    </span>
                  </div>
                  <div
                    style={{
                      color: isSelected ? '#a8f0c6' : 'rgba(255,255,255,0.55)',
                      fontSize: '0.72rem',
                      marginTop: '2px',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {cat.shortDesc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4. KHUNG CHỌN NGÀY + BỘ LỌC KHU VỰC / MỨC GIÁ / TRẠNG THÁI */}
      <div className="container mb-4 px-3 px-sm-4">
        <div
          className="p-3 rounded-4"
          style={{
            background: 'rgba(10, 18, 28, 0.62)',
            backdropFilter: 'blur(14px)',
            border: '1px solid rgba(255,255,255,0.12)',
          }}
        >
          {/* Hàng 1: Chọn Ngày Đặt Sân (7 ngày tới) */}
          <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-3">
            <div
              className="touch-scroll d-flex align-items-center gap-2"
              style={{ overflowX: 'auto', scrollbarWidth: 'none', paddingBottom: '2px' }}
            >
              {dates.map((d) => {
                const isActive = selectedDate === d.full;
                return (
                  <button
                    key={d.full}
                    type="button"
                    onClick={() => setSelectedDate(d.full)}
                    style={{
                      minWidth: '78px',
                      flexShrink: 0,
                      padding: '8px 12px',
                      borderRadius: '14px',
                      border: isActive ? 'none' : '1px solid rgba(255,255,255,0.12)',
                      background: isActive ? '#2ecc71' : 'rgba(255,255,255,0.05)',
                      color: isActive ? '#000' : 'rgba(255,255,255,0.8)',
                      cursor: 'pointer',
                      transition: 'all 0.2s ease',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '2px',
                      boxShadow: isActive ? '0 6px 20px rgba(46,204,113,0.35)' : 'none',
                    }}
                  >
                    <span
                      style={{
                        fontSize: '0.66rem',
                        fontWeight: isActive ? 800 : 500,
                        textTransform: 'uppercase',
                      }}
                    >
                      {d.name}
                    </span>
                    <span style={{ fontSize: '1.15rem', fontWeight: 900, lineHeight: 1.1 }}>{d.day}</span>
                    <span style={{ fontSize: '0.65rem', opacity: 0.85 }}>Tháng {d.month}</span>
                  </button>
                );
              })}
            </div>

            {/* Chế độ hiển thị: Chia theo danh mục vs Xem lưới */}
            {selectedCategory === 'all' && (
              <div
                className="d-flex align-items-center gap-1 p-1 rounded-3 ms-auto"
                style={{ background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)' }}
              >
                <button
                  type="button"
                  onClick={() => setViewMode('grouped')}
                  className="btn btn-sm d-flex align-items-center gap-1"
                  style={{
                    background: viewMode === 'grouped' ? '#2ecc71' : 'transparent',
                    color: viewMode === 'grouped' ? '#000' : 'rgba(255,255,255,0.75)',
                    fontWeight: 700,
                    fontSize: '0.74rem',
                    borderRadius: '8px',
                    padding: '5px 10px',
                  }}
                >
                  <Layers size={13} /> Chia theo Bộ môn
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  className="btn btn-sm d-flex align-items-center gap-1"
                  style={{
                    background: viewMode === 'grid' ? '#2ecc71' : 'transparent',
                    color: viewMode === 'grid' ? '#000' : 'rgba(255,255,255,0.75)',
                    fontWeight: 700,
                    fontSize: '0.74rem',
                    borderRadius: '8px',
                    padding: '5px 10px',
                  }}
                >
                  <LayoutGrid size={13} /> Xem tất cả
                </button>
              </div>
            )}
          </div>

          {/* Hàng 2: Lọc theo Khu vực / Chi nhánh + Mức giá + Trạng thái + Sắp xếp */}
          <div
            className="pt-2.5 d-flex flex-wrap align-items-center justify-content-between gap-2"
            style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}
          >
            {/* Lọc Chi nhánh / Khu vực */}
            <div className="d-flex align-items-center flex-wrap gap-1.5">
              <span
                className="d-inline-flex align-items-center gap-1 text-muted me-1"
                style={{ fontSize: '0.75rem', fontWeight: 700 }}
              >
                <Filter size={12} color="#2ecc71" /> Khu vực:
              </span>
              <button
                type="button"
                onClick={() => setSelectedBranch('all')}
                style={{
                  background: selectedBranch === 'all' ? 'rgba(46,204,113,0.22)' : 'rgba(255,255,255,0.05)',
                  border:
                    selectedBranch === 'all' ? '1px solid #2ecc71' : '1px solid rgba(255,255,255,0.1)',
                  color: selectedBranch === 'all' ? '#2ecc71' : 'rgba(255,255,255,0.75)',
                  borderRadius: '30px',
                  padding: '4px 12px',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                }}
              >
                Tất cả cơ sở
              </button>
              {branchesList.map((bName) => (
                <button
                  key={bName}
                  type="button"
                  onClick={() => setSelectedBranch(bName)}
                  style={{
                    background: selectedBranch === bName ? 'rgba(46,204,113,0.22)' : 'rgba(255,255,255,0.05)',
                    border:
                      selectedBranch === bName ? '1px solid #2ecc71' : '1px solid rgba(255,255,255,0.1)',
                    color: selectedBranch === bName ? '#2ecc71' : 'rgba(255,255,255,0.75)',
                    borderRadius: '30px',
                    padding: '4px 12px',
                    fontSize: '0.74rem',
                    fontWeight: 700,
                  }}
                >
                  📍 {bName}
                </button>
              ))}
            </div>

            {/* Dropdown Mức giá, Trạng thái & Sắp xếp */}
            <div className="d-flex align-items-center flex-wrap gap-2 ms-auto">
              <div className="d-flex align-items-center gap-1">
                <SlidersHorizontal size={12} color="#2ecc71" />
                <select
                  value={priceFilter}
                  onChange={(e) => setPriceFilter(e.target.value)}
                  style={{
                    background: 'rgba(0,0,0,0.55)',
                    border: '1px solid rgba(255,255,255,0.15)',
                    color: '#fff',
                    borderRadius: '10px',
                    padding: '5px 10px',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    outline: 'none',
                  }}
                >
                  <option value="all">💰 Mọi mức giá</option>
                  <option value="under100">Dưới 100.000đ/h</option>
                  <option value="100to200">Từ 100.000đ - 200.000đ/h</option>
                  <option value="over200">Trên 200.000đ/h</option>
                </select>
              </div>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                style={{
                  background: 'rgba(0,0,0,0.55)',
                  border: '1px solid rgba(255,255,255,0.15)',
                  color: '#fff',
                  borderRadius: '10px',
                  padding: '5px 10px',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  outline: 'none',
                }}
              >
                <option value="all">🟢 Tất cả trạng thái</option>
                <option value="available">Chỉ hiện sân còn trống</option>
              </select>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                style={{
                  background: 'rgba(0,0,0,0.55)',
                  border: '1px solid rgba(255,255,255,0.15)',
                  color: '#fff',
                  borderRadius: '10px',
                  padding: '5px 10px',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  outline: 'none',
                }}
              >
                <option value="category">⚡ Sắp xếp mặc định</option>
                <option value="rating">⭐ Đánh giá cao nhất</option>
                <option value="priceAsc">📉 Giá: Thấp đến Cao</option>
                <option value="priceDesc">📈 Giá: Cao đến Thấp</option>
              </select>

              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="btn btn-sm"
                  style={{
                    background: 'rgba(231, 76, 60, 0.18)',
                    border: '1px solid rgba(231, 76, 60, 0.4)',
                    color: '#ff6b6b',
                    borderRadius: '10px',
                    padding: '4px 10px',
                    fontSize: '0.73rem',
                    fontWeight: 700,
                  }}
                >
                  Đặt lại bộ lọc
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 5. DANH SÁCH SÂN (CHIA THEO KHU VỰC DANH MỤC HOẶC LƯỚI) */}
      <div className="container px-3 px-sm-4">
        {loading ? (
          <div style={{ textAlign: 'center', padding: '80px 0' }}>
            <div
              style={{
                width: '50px',
                height: '50px',
                border: '3px solid rgba(46,204,113,0.3)',
                borderTopColor: '#2ecc71',
                borderRadius: '50%',
                margin: '0 auto 20px',
                animation: 'spin 1s linear infinite',
              }}
            />
            <p style={{ color: 'rgba(255,255,255,0.7)', marginTop: '16px', fontWeight: 600 }}>
              Đang tải danh sách sân thể thao...
            </p>
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
          </div>
        ) : filteredFields.length === 0 ? (
          <div
            style={{
              textAlign: 'center',
              padding: '65px 20px',
              background: 'rgba(10, 18, 28, 0.62)',
              backdropFilter: 'blur(12px)',
              borderRadius: '24px',
              border: '1px solid rgba(255,255,255,0.1)',
            }}
          >
            <div style={{ fontSize: '3.5rem', marginBottom: '12px' }}>🏟️</div>
            <h4 style={{ color: '#fff', fontWeight: 800 }}>Không tìm thấy sân phù hợp với bộ lọc</h4>
            <p style={{ color: 'rgba(255,255,255,0.55)', fontSize: '0.9rem', marginBottom: '20px' }}>
              Hãy thử chuyển sang danh mục bộ môn khác hoặc xóa bộ lọc tìm kiếm hiện tại.
            </p>
            <button
              type="button"
              onClick={handleResetFilters}
              style={{
                background: 'linear-gradient(135deg, #2ecc71, #27ae60)',
                color: '#000',
                border: 'none',
                borderRadius: '30px',
                padding: '10px 24px',
                fontWeight: 800,
                fontSize: '0.88rem',
              }}
            >
              Xem toàn bộ {fields.length} sân
            </button>
          </div>
        ) : selectedCategory === 'all' && viewMode === 'grouped' && sortBy === 'category' ? (
          /* HIỂN THỊ CHIA TÁCH THEO TỪNG DANH MỤC BỘ MÔN RÕ RÀNG */
          <div className="d-flex flex-column gap-5">
            {groupedSections.map((sec) => (
              <div key={sec.id}>
                {/* Header của từng Khu vực Danh mục */}
                <div
                  className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3 p-3 rounded-4"
                  style={{
                    background: 'rgba(10, 18, 28, 0.68)',
                    backdropFilter: 'blur(12px)',
                    borderLeft: `5px solid ${sec.accent}`,
                    borderTop: '1px solid rgba(255,255,255,0.1)',
                    borderRight: '1px solid rgba(255,255,255,0.1)',
                    borderBottom: '1px solid rgba(255,255,255,0.1)',
                  }}
                >
                  <div className="d-flex align-items-center gap-3">
                    <div
                      style={{
                        width: '42px',
                        height: '42px',
                        borderRadius: '12px',
                        background: sec.bgGlow,
                        border: `1px solid ${sec.border}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '1.4rem',
                      }}
                    >
                      {sec.emoji}
                    </div>
                    <div>
                      <div className="d-flex align-items-center gap-2">
                        <h3 style={{ margin: 0, color: '#fff', fontWeight: 900, fontSize: '1.2rem' }}>
                          DANH MỤC {sec.label.toUpperCase()}
                        </h3>
                        <span
                          style={{
                            background: sec.bgGlow,
                            border: `1px solid ${sec.border}`,
                            color: '#fff',
                            borderRadius: '20px',
                            padding: '2px 10px',
                            fontSize: '0.72rem',
                            fontWeight: 800,
                          }}
                        >
                          {sec.items.length} sân
                        </span>
                      </div>
                      <p style={{ margin: 0, color: 'rgba(255,255,255,0.6)', fontSize: '0.78rem' }}>
                        {sec.shortDesc} • Tiện ích: {(sec.features || []).join(' • ')}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setSelectedCategory(sec.id)}
                    className="btn btn-sm d-inline-flex align-items-center gap-1"
                    style={{
                      background: 'rgba(255,255,255,0.08)',
                      border: '1px solid rgba(255,255,255,0.15)',
                      color: '#2ecc71',
                      borderRadius: '30px',
                      padding: '6px 14px',
                      fontSize: '0.76rem',
                      fontWeight: 700,
                    }}
                  >
                    Chỉ xem {sec.label} <ChevronRight size={14} />
                  </button>
                </div>

                {/* Lưới các sân thuộc danh mục này */}
                <div className="row g-4">{sec.items.map((field) => renderFieldCard(field))}</div>
              </div>
            ))}
          </div>
        ) : (
          /* HIỂN THỊ DẠNG LƯỚI KHI CHỌN 1 DANH MỤC CỤ THỂ HOẶC SẮP XẾP THEO GIÁ/ĐÁNH GIÁ */
          <div className="row g-4">{filteredFields.map((field) => renderFieldCard(field))}</div>
        )}
      </div>

      {/* Booking Modal */}
      {showModal && selectedField && (
        <BookingModal
          field={selectedField}
          selectedDate={selectedDate}
          onClose={() => {
            setShowModal(false);
            setSelectedField(null);
          }}
          onConfirm={() => {
            setShowModal(false);
            setSelectedField(null);
          }}
        />
      )}

      <style>{`
        .field-card-glass:hover {
          transform: translateY(-6px);
          box-shadow: 0 20px 50px rgba(0,0,0,0.45);
          border-color: rgba(46, 204, 113, 0.45) !important;
        }
        .field-card-glass:hover .field-card-img {
          transform: scale(1.07);
        }
      `}</style>
    </div>
  );
};

export default FieldList;
