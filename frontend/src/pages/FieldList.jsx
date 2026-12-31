import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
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
  Check,
  CheckCircle2,
  LayoutGrid,
  Layers,
  X,
  SlidersHorizontal,
  Sparkles,
  TrendingDown,
  Flame,
  Gift,
  Clock,
  CalendarClock,
  ZoomIn,
  Trophy,
  Megaphone,
  Award,
  Coins,
  Users,
  Calendar,
  ExternalLink,
} from 'lucide-react';
import BookingModal from '../components/BookingModal';
import { API_BASE_URL } from '../utils/apiConfig';
import { recordBannerClick } from '../utils/attributionTracker';
import { resolveBannerVariant } from '../utils/abVariantResolver';
import { trackBannerClick, trackVoucherCopy } from '../utils/analyticsClient';
import { useBannerImpression } from '../hooks/useBannerImpression';
import {
  subscribePricingUpdates,
  subscribeMarketingUpdates,
  subscribeSlotUpdates,
  getLocalDateString,
  formatVNDate,
  formatVND,
  summarizeFieldDynamicPricing,
} from '../utils/pricingSocket';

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

const ImpressionObservedBox = ({ campaignCode, placement, variant, children, ...rest }) => {
  const ref = useBannerImpression({
    campaignCode,
    placement,
    variant,
    enabled: Boolean(campaignCode),
  });
  return (
    <div ref={ref} {...rest}>
      {children}
    </div>
  );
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

const stripDiacritics = (input) =>
  String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();

const normalizeSportKey = (raw) => {
  const s = stripDiacritics(raw);
  if (!s) return '';
  if (s === 'all' || s === 'tat ca' || s.includes('tat ca')) return 'all';
  if (s.includes('bong da') || s.includes('football') || s.includes('soccer') || s.includes('futsal') || s.includes('san bong')) {
    return 'football';
  }
  if (s.includes('cau long') || s.includes('badminton')) return 'badminton';
  if (s.includes('tennis') || s.includes('quan vot')) return 'tennis';
  if (s.includes('bong ro') || s.includes('basketball')) return 'basketball';
  return s;
};

const mapSportParamToCategoryId = (raw) => {
  const key = normalizeSportKey(raw);
  if (key === 'football') return 'soccer';
  if (key === 'badminton') return 'badminton';
  if (key === 'tennis') return 'tennis';
  if (key === 'basketball') return 'basketball';
  return null;
};

const parseCampaignTimestamp = (raw) => {
  if (!raw) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.getTime();
  const str = String(raw).trim();
  if (!str) return null;
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
};

const formatCampaignCountdown = (msRemaining) => {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const hhmmss = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return days > 0 ? `${days}d ${hhmmss}` : hhmmss;
};

const normalizeBonusPerks = (campaign) => {
  const raw = campaign?.bonusPerks ?? campaign?.bonus_perks ?? campaign?.bonus_perks_json;
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((item) => String(item).trim()).filter(Boolean);
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
    } catch {
      // fallback split
    }
  }
  return str
    .split(/[,;|]/)
    .map((item) => item.trim())
    .filter(Boolean);
};

const resolveCampaignImageUrl = (raw) => {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const clean = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${API_BASE_URL}${clean}`;
};

const parseCampaignEventMeta = (campaign) => {
  const raw =
    campaign?.eventMetadata ??
    campaign?.event_metadata ??
    campaign?.eventMetadataJson ??
    campaign?.event_metadata_json;
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const prizePool = String(obj.prize_pool ?? obj.prizePool ?? '').trim();
  const entryFee = String(obj.entry_fee ?? obj.entryFee ?? '').trim();
  const maxTeamsRaw = obj.max_teams ?? obj.maxTeams;
  const maxTeams =
    maxTeamsRaw !== null && maxTeamsRaw !== undefined && String(maxTeamsRaw).trim() !== ''
      ? String(maxTeamsRaw).trim()
      : '';
  const registrationDeadline = String(obj.registration_deadline ?? obj.registrationDeadline ?? '').trim();
  const sponsors = String(obj.sponsors ?? '').trim();
  if (!prizePool && !entryFee && !maxTeams && !registrationDeadline && !sponsors) return null;
  return { prizePool, entryFee, maxTeams, registrationDeadline, sponsors };
};

const resolveCampaignDisplayStatus = (campaign, nowMs) => {
  const startMs = parseCampaignTimestamp(campaign?.startAt || campaign?.start_at);
  const endMs = parseCampaignTimestamp(campaign?.endAt || campaign?.end_at);
  const serverStatus = String(campaign?.displayStatus || campaign?.display_status || '')
    .trim()
    .toUpperCase();
  const rem = campaign?.remainingCount ?? campaign?.remaining_count ?? null;

  if (startMs !== null && nowMs < startMs) return 'UPCOMING_TEASER';
  if (
    serverStatus === 'URGENT' ||
    (endMs !== null && endMs - nowMs <= 24 * 3600 * 1000) ||
    (rem !== null && Number(rem) > 0 && Number(rem) <= 3)
  ) {
    return 'URGENT';
  }
  return 'ACTIVE';
};

const isCampaignActiveNow = (campaign, nowMs) => {
  if (!campaign) return false;
  const lifecycle = String(campaign.lifecycleStatus || campaign.lifecycle_status || '')
    .trim()
    .toUpperCase();
  if (['EXPIRED', 'REVOKED', 'DRAFT', 'ARCHIVED'].includes(lifecycle)) return false;

  const endMs = parseCampaignTimestamp(campaign.endAt || campaign.end_at);
  if (endMs !== null && endMs <= nowMs) return false;

  const startMs = parseCampaignTimestamp(campaign.startAt || campaign.start_at);
  const teaserMs = parseCampaignTimestamp(campaign.teaserStartAt || campaign.teaser_start_at);
  const displayStatus = String(campaign.displayStatus || campaign.display_status || '')
    .trim()
    .toUpperCase();
  const displayMode = String(campaign.displayMode || campaign.display_mode || '')
    .trim()
    .toUpperCase();

  if (startMs !== null && startMs > nowMs) {
    const isTeaser =
      displayStatus === 'UPCOMING_TEASER' ||
      displayMode === 'UPCOMING_TEASER' ||
      (lifecycle === 'SCHEDULED' && teaserMs !== null);
    if (!isTeaser) return false;
    if (teaserMs !== null && teaserMs > nowMs) return false;
  }

  const usageLimit = Number(campaign.usageLimit ?? campaign.usage_limit ?? 0);
  const rem = campaign.remainingCount ?? campaign.remaining_count ?? null;
  if (usageLimit > 0 && rem !== null && Number(rem) <= 0) return false;

  return true;
};

const BRANCH_ID_NAME_FALLBACK = {
  1: 'SPORTY Quận 1',
  2: 'SPORTY Quận 7',
  3: 'SPORTY Thủ Đức',
};

const campaignMatchesField = (campaign, field, selectedDate, nowMs) => {
  if (!isCampaignActiveNow(campaign, nowMs)) return false;

  const campBranchId =
    campaign.branchId !== undefined && campaign.branchId !== null
      ? Number(campaign.branchId)
      : campaign.branch_id !== undefined && campaign.branch_id !== null
      ? Number(campaign.branch_id)
      : null;
  const fieldBranchId =
    field?.branch_id !== undefined && field?.branch_id !== null ? Number(field.branch_id) : null;
  if (campBranchId !== null && fieldBranchId !== null && campBranchId !== fieldBranchId) {
    return false;
  }

  const sports = Array.isArray(campaign.sportTypes) ? campaign.sportTypes.filter(Boolean) : [];
  if (sports.length > 0 && field?.type) {
    const fieldSportKey = normalizeSportKey(field.type);
    const campSportKeys = sports.map((s) => normalizeSportKey(s));
    if (fieldSportKey && !campSportKeys.includes('all') && !campSportKeys.includes(fieldSportKey)) {
      return false;
    }
  }

  if (selectedDate) {
    if (campaign.playDateFrom && selectedDate < String(campaign.playDateFrom).slice(0, 10)) return false;
    if (campaign.playDateTo && selectedDate > String(campaign.playDateTo).slice(0, 10)) return false;
  }

  return true;
};

const FieldList = () => {
  const { sport } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const courtGridRef = useRef(null);
  const appliedUrlKeyRef = useRef('');
  const scrolledUrlKeyRef = useRef('');

  const urlVoucherParam = (searchParams.get('voucher') || '').trim().toUpperCase();
  const urlCampaignParam = (searchParams.get('campaign') || '').trim();
  const urlBranchParam = (searchParams.get('branchId') || searchParams.get('branch') || '').trim();
  const urlSportParam = (searchParams.get('sport') || '').trim();
  const urlPhoneParam = (searchParams.get('phone') || '').trim();
  const urlParamsSignature = `${urlVoucherParam}|${urlCampaignParam}|${urlBranchParam}|${urlSportParam}|${urlPhoneParam}`;

  // Danh mục bộ môn đang chọn
  const [selectedCategory, setSelectedCategory] = useState(() => {
    if (sport && CATEGORY_CATALOG.some((c) => c.id === sport)) return sport;
    const mapped = mapSportParamToCategoryId(urlSportParam);
    if (mapped) return mapped;
    return 'all';
  });

  useEffect(() => {
    if (sport && CATEGORY_CATALOG.some((c) => c.id === sport)) {
      setSelectedCategory(sport);
    }
  }, [sport]);

  const [fields, setFields] = useState([]);
  const [activePromotions, setActivePromotions] = useState([]);
  const [activeCampaigns, setActiveCampaigns] = useState([]);
  const [campaignNowMs, setCampaignNowMs] = useState(() => Date.now());
  const [prefilledVoucher, setPrefilledVoucher] = useState(urlVoucherParam);
  const [prefilledCampaign, setPrefilledCampaign] = useState(urlCampaignParam);
  const [prefilledPhone, setPrefilledPhone] = useState(() => {
    if (urlPhoneParam) return urlPhoneParam;
    try {
      return (sessionStorage.getItem('sporty_campaign_phone') || '').trim();
    } catch {
      return '';
    }
  });
  const [copiedPromo, setCopiedPromo] = useState('');
  const [lightboxCampaign, setLightboxCampaign] = useState(null);
  const [failedBannerThumbs, setFailedBannerThumbs] = useState({});
  const [loading, setLoading] = useState(true);
  const [selectedField, setSelectedField] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [selectedDate, setSelectedDate] = useState(() => getLocalDateString());
  const [livePricingNotice, setLivePricingNotice] = useState(null);
  const [activeDynamicTotal, setActiveDynamicTotal] = useState(0);

  // Bộ lọc tìm kiếm đa tiêu chí
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [selectedBranchIdFilter, setSelectedBranchIdFilter] = useState(() => {
    const parsed = parseInt(urlBranchParam, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  });
  const [priceFilter, setPriceFilter] = useState('all'); // all | under100 | 100to200 | over200
  const [statusFilter, setStatusFilter] = useState('all'); // all | available
  const [sortBy, setSortBy] = useState('category'); // category | rating | priceAsc | priceDesc
  const [viewMode, setViewMode] = useState('grouped'); // grouped (Chia theo khu vực danh mục) | grid (Lưới chung)

  // Áp dụng các URL query params (?branchId=&sport=&voucher=&campaign=&phone=) khi mở từ Homepage Poster / QR
  useEffect(() => {
    if (!urlVoucherParam && !urlCampaignParam && !urlBranchParam && !urlSportParam && !urlPhoneParam) return;
    if (appliedUrlKeyRef.current === urlParamsSignature) return;
    appliedUrlKeyRef.current = urlParamsSignature;

    if (urlVoucherParam) setPrefilledVoucher(urlVoucherParam);
    if (urlCampaignParam) setPrefilledCampaign(urlCampaignParam);
    if (urlPhoneParam) {
      setPrefilledPhone(urlPhoneParam);
      try {
        sessionStorage.setItem('sporty_campaign_phone', urlPhoneParam);
      } catch {
        // ignore storage error
      }
    }

    const mappedCat = mapSportParamToCategoryId(urlSportParam);
    if (mappedCat) {
      setSelectedCategory(mappedCat);
    }

    if (urlBranchParam) {
      const numericBranch = parseInt(urlBranchParam, 10);
      if (Number.isFinite(numericBranch) && numericBranch > 0) {
        setSelectedBranchIdFilter(numericBranch);
      } else {
        setSelectedBranch(urlBranchParam);
        setSelectedBranchIdFilter(null);
      }
    }
  }, [urlParamsSignature, urlVoucherParam, urlCampaignParam, urlBranchParam, urlSportParam, urlPhoneParam]);

  // Đồng bộ tên chi nhánh tương ứng khi fields đã tải xong và có ?branchId=
  useEffect(() => {
    if (!selectedBranchIdFilter || fields.length === 0) return;
    const matched = fields.find((f) => Number(f.branch_id) === Number(selectedBranchIdFilter));
    if (matched?.branch_name) {
      setSelectedBranch(matched.branch_name);
    }
  }, [selectedBranchIdFilter, fields]);

  // Tự động cuộn mượt xuống lưới sân khi khách đến từ Homepage Banner CTA (?voucher=&campaign=&branchId=&sport=)
  useEffect(() => {
    const hasCampaignQuery = Boolean(urlVoucherParam || urlCampaignParam || urlBranchParam || urlSportParam);
    if (!hasCampaignQuery || loading) return;
    if (scrolledUrlKeyRef.current === urlParamsSignature) return;
    scrolledUrlKeyRef.current = urlParamsSignature;

    const timer = setTimeout(() => {
      if (courtGridRef.current && typeof courtGridRef.current.scrollIntoView === 'function') {
        courtGridRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [loading, urlParamsSignature, urlVoucherParam, urlCampaignParam, urlBranchParam, urlSportParam]);

  // Generate next 7 days
  const dates = useMemo(() => {
    const firstDate = new Date(`${getLocalDateString()}T00:00:00Z`);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(firstDate);
      d.setUTCDate(d.getUTCDate() + i);
      const dayNames = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
      return {
        full: d.toISOString().slice(0, 10),
        name: i === 0 ? 'Hôm nay' : i === 1 ? 'Ngày mai' : dayNames[d.getUTCDay()],
      };
    });
  }, []);

  const fetchFieldsAndPricing = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setLoading(true);
      try {
        const [fieldsRes, availRes, slotPricesRes, promoRes] = await Promise.all([
          axios.get(`${API_BASE_URL}/api/admin/fields`),
          axios
            .get(`${API_BASE_URL}/api/fields/availability?date=${selectedDate}`)
            .catch(() => ({ data: { data: [] } })),
          axios
            .get(`${API_BASE_URL}/api/bookings/slot-prices?date=${selectedDate}`)
            .catch(() => ({ data: { slots: [], activeDynamicCount: 0 } })),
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
        const allSlotPrices = Array.isArray(slotPricesRes.data?.slots) ? slotPricesRes.data.slots : [];

        // Nhóm bảng giá khung giờ công khai theo từng fieldId
        const slotsByField = {};
        allSlotPrices.forEach((s) => {
          const fid = Number(s.fieldId ?? s.field_id);
          if (!fid) return;
          if (!slotsByField[fid]) slotsByField[fid] = [];
          slotsByField[fid].push(s);
        });

        let dynamicSlotsTotal = Number(slotPricesRes.data?.activeDynamicCount || 0);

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
          const dynSummary = summarizeFieldDynamicPricing(
            priceNum,
            slotsByField[Number(f.id)] || [],
            avail
          );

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
            hasDynamicPricing: dynSummary.hasDynamicPricing,
            minEffectivePrice: dynSummary.minEffectivePrice,
            maxEffectivePrice: dynSummary.maxEffectivePrice,
            maxDiscountPercent: dynSummary.maxDiscountPercent,
            maxPeakPercent: dynSummary.maxPeakPercent,
            activeDynamicSlotsCount: dynSummary.activeDynamicSlotsCount,
            discountedSlotsCount: dynSummary.discountedSlotsCount,
            peakSlotsCount: dynSummary.peakSlotsCount,
          };
        });

        if (dynamicSlotsTotal === 0) {
          dynamicSlotsTotal = mergedFields.reduce(
            (acc, f) => acc + Number(f.activeDynamicSlotsCount || 0),
            0
          );
        }
        setActiveDynamicTotal(dynamicSlotsTotal);
        setFields(mergedFields);
        setSelectedField((prev) => {
          if (!prev) return null;
          return mergedFields.find((item) => Number(item.id) === Number(prev.id)) || prev;
        });
      } catch (error) {
        console.error('Lỗi khi tải danh sách sân:', error);
        if (!silent) {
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
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [selectedDate]
  );

  const fetchActiveCampaigns = useCallback(async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/api/promotions/active-banners`, {
        params: { placement: 'COURT_GRID' },
      });
      const rawList = Array.isArray(res.data?.banners)
        ? res.data.banners
        : Array.isArray(res.data?.data)
        ? res.data.data
        : [];
      const now = Date.now();
      setActiveCampaigns(rawList.filter((item) => isCampaignActiveNow(item, now)));
    } catch {
      // Giữ danh sách hiện tại nếu tạm mất kết nối
    }
  }, []);

  useEffect(() => {
    fetchFieldsAndPricing({ silent: false });
  }, [fetchFieldsAndPricing]);

  useEffect(() => {
    fetchActiveCampaigns();
  }, [fetchActiveCampaigns]);

  // Đăng ký Socket.io marketing updates -> tự động hiển thị / gỡ chiến dịch ưu đãi trên lưới sân real-time
  useEffect(() => {
    const unsubscribe = subscribeMarketingUpdates((evt) => {
      const eventName = String(evt?.eventName || '');
      const lifecycle = String(evt?.lifecycleStatus || evt?.lifecycle_status || '').toUpperCase();
      const action = String(evt?.action || '').toLowerCase();

      if (
        eventName === 'marketing:campaign_expired' ||
        lifecycle === 'EXPIRED' ||
        lifecycle === 'REVOKED' ||
        action === 'expire' ||
        action === 'revoke'
      ) {
        const targetCampaign = evt?.campaignCode || evt?.campaign_code || null;
        const targetVoucher = evt?.voucherCode || evt?.voucher_code || null;
        const targetId = evt?.promotionId ?? evt?.promotion_id ?? null;

        setActiveCampaigns((prev) =>
          prev.filter((c) => {
            if (targetId && Number(c.promotionId ?? c.id) === Number(targetId)) return false;
            if (targetCampaign && (c.campaignCode || c.campaign_code) === targetCampaign) return false;
            if (
              targetVoucher &&
              String(c.voucherCode || c.voucher_code || '').toUpperCase() ===
                String(targetVoucher).toUpperCase()
            ) {
              return false;
            }
            return true;
          })
        );
      }

      fetchActiveCampaigns();
      fetchFieldsAndPricing({ silent: true });
    });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [fetchActiveCampaigns, fetchFieldsAndPricing]);

  // Bộ đếm 1 giây tự động ẩn chiến dịch hết hạn trên Court Grid không cần F5
  useEffect(() => {
    if (activeCampaigns.length === 0) return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setCampaignNowMs(tick);
      let hadExpired = false;
      setActiveCampaigns((prev) => {
        const next = prev.filter((item) => {
          const endMs = parseCampaignTimestamp(item.endAt || item.end_at);
          if (endMs !== null && endMs <= tick) {
            hadExpired = true;
            return false;
          }
          return true;
        });
        return next.length !== prev.length ? next : prev;
      });
      if (hadExpired) {
        fetchActiveCampaigns();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeCampaigns.length, fetchActiveCampaigns]);

  // Đăng ký Socket.io 'pricing:updated' & 'dynamic_prices_updated' -> tự động cập nhật giá Live không cần reload
  useEffect(() => {
    let dismissTimer = null;
    const unsubscribe = subscribePricingUpdates((payload) => {
      const affectsCurrentDate = !payload.bookingDate || payload.bookingDate === selectedDate;
      if (!affectsCurrentDate) return;

      fetchFieldsAndPricing({ silent: true });

      const dateLabel = formatVNDate(payload.bookingDate || selectedDate);
      const text =
        payload.action === 'revoke'
          ? `Bảng giá ngày ${dateLabel} vừa được khôi phục về giá niêm yết.`
          : payload.updatedCount > 0
          ? `Bảng giá ưu đãi AI ngày ${dateLabel} vừa cập nhật trực tiếp (${payload.updatedCount} khung giờ)!`
          : `Bảng giá khung giờ ngày ${dateLabel} vừa được cập nhật trực tiếp!`;

      setLivePricingNotice({
        action: payload.action,
        text,
      });

      if (dismissTimer) clearTimeout(dismissTimer);
      dismissTimer = setTimeout(() => setLivePricingNotice(null), 6500);
    });

    let slotTimer = null;
    const unsubscribeSlots = subscribeSlotUpdates((payload) => {
      const affectsCurrentDate = !payload?.date || payload.date === selectedDate;
      if (!affectsCurrentDate) return;
      if (slotTimer) clearTimeout(slotTimer);
      slotTimer = setTimeout(() => {
        fetchFieldsAndPricing({ silent: true });
      }, 350);
    });

    return () => {
      if (dismissTimer) clearTimeout(dismissTimer);
      if (slotTimer) clearTimeout(slotTimer);
      unsubscribe();
      unsubscribeSlots();
    };
  }, [selectedDate, fetchFieldsAndPricing]);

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
      if (
        selectedBranch === 'all' &&
        selectedBranchIdFilter &&
        f.branch_id !== undefined &&
        f.branch_id !== null &&
        Number(f.branch_id) !== Number(selectedBranchIdFilter)
      ) {
        return false;
      }
      // 3. Lọc theo mức giá (ưu tiên mức giá hiệu lực thấp nhất ngày đang chọn)
      const p = Number(f.minEffectivePrice || f.price_per_hour || 0);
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
      return [...list].sort(
        (a, b) => Number(a.minEffectivePrice || a.price_per_hour || 0) - Number(b.minEffectivePrice || b.price_per_hour || 0)
      );
    }
    if (sortBy === 'priceDesc') {
      return [...list].sort(
        (a, b) => Number(b.minEffectivePrice || b.price_per_hour || 0) - Number(a.minEffectivePrice || a.price_per_hour || 0)
      );
    }
    return list;
  }, [fields, activeCategoryConfig, selectedBranch, selectedBranchIdFilter, priceFilter, statusFilter, searchTerm, sortBy]);

  // Đóng Lightbox poster khi bấm Escape
  useEffect(() => {
    if (!lightboxCampaign) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setLightboxCampaign(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxCampaign]);

  // Danh sách chiến dịch ưu đãi đang ACTIVE/TEASER tại lưới sân (ưu tiên chiến dịch trùng URL query param & priority)
  const visibleCampaigns = useMemo(() => {
    const alive = activeCampaigns.filter((c) => isCampaignActiveNow(c, campaignNowMs));
    return [...alive].sort((a, b) => {
      if (prefilledCampaign || prefilledVoucher) {
        const aMatch =
          (prefilledCampaign && (a.campaignCode || a.campaign_code) === prefilledCampaign) ||
          (prefilledVoucher &&
            String(a.voucherCode || a.voucher_code || '').toUpperCase() === prefilledVoucher);
        const bMatch =
          (prefilledCampaign && (b.campaignCode || b.campaign_code) === prefilledCampaign) ||
          (prefilledVoucher &&
            String(b.voucherCode || b.voucher_code || '').toUpperCase() === prefilledVoucher);
        if (aMatch !== bMatch) return Number(bMatch) - Number(aMatch);
      }
      const priDiff = Number(b.priority ?? 50) - Number(a.priority ?? 50);
      if (priDiff !== 0) return priDiff;
      const endA = parseCampaignTimestamp(a.endAt || a.end_at) ?? Number.MAX_SAFE_INTEGER;
      const endB = parseCampaignTimestamp(b.endAt || b.end_at) ?? Number.MAX_SAFE_INTEGER;
      return endA - endB;
    });
  }, [activeCampaigns, campaignNowMs, prefilledCampaign, prefilledVoucher]);

  // Chiến dịch hiển thị trên Compact Visual Banner Strip khớp với bộ lọc Chi nhánh & Bộ môn hiện tại
  const stripCampaigns = useMemo(() => {
    const activeSportKey = activeCategoryConfig?.type
      ? normalizeSportKey(activeCategoryConfig.type)
      : '';

    let activeBranchId = selectedBranchIdFilter ? Number(selectedBranchIdFilter) : null;
    if (!activeBranchId && selectedBranch !== 'all') {
      const foundField = fields.find((f) => f.branch_name === selectedBranch);
      if (foundField && foundField.branch_id !== undefined && foundField.branch_id !== null) {
        activeBranchId = Number(foundField.branch_id);
      }
    }

    return visibleCampaigns.filter((camp) => {
      // 1. Khớp bộ môn
      if (activeSportKey) {
        const rawSports = Array.isArray(camp.sportTypes)
          ? camp.sportTypes.filter(Boolean)
          : Array.isArray(camp.sport_types)
          ? camp.sport_types.filter(Boolean)
          : [];
        if (rawSports.length > 0) {
          const sportKeys = rawSports.map((s) => normalizeSportKey(s));
          if (!sportKeys.includes('all') && !sportKeys.includes(activeSportKey)) {
            return false;
          }
        }
      }

      // 2. Khớp chi nhánh (campaign toàn hệ thống branchId == null luôn khớp)
      const campBranchIdRaw = camp.branchId ?? camp.branch_id ?? null;
      const campBranchId =
        campBranchIdRaw !== null && campBranchIdRaw !== undefined && String(campBranchIdRaw).trim() !== ''
          ? Number(campBranchIdRaw)
          : null;
      if (campBranchId !== null) {
        if (activeBranchId !== null && campBranchId !== activeBranchId) {
          return false;
        }
        if (activeBranchId === null && selectedBranch !== 'all') {
          const campBranchName =
            String(camp.branchName || camp.branch_name || BRANCH_ID_NAME_FALLBACK[campBranchId] || '').trim();
          if (campBranchName && stripDiacritics(campBranchName) !== stripDiacritics(selectedBranch)) {
            return false;
          }
        }
      }

      return true;
    });
  }, [visibleCampaigns, activeCategoryConfig, selectedBranch, selectedBranchIdFilter, fields]);

  const handleCopyCampaignVoucher = (code, camp = null) => {
    if (!code) return;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(code).catch(() => {});
    }
    if (camp) {
      const resolvedCamp = camp.variantKey ? camp : resolveBannerVariant(camp);
      const campCode = String(resolvedCamp.campaignCode || resolvedCamp.campaign_code || '').trim();
      const variantKey = resolvedCamp.variantKey || 'SINGLE';
      if (campCode) {
        recordBannerClick({
          campaign_code: campCode,
          placement: 'COURT_GRID',
          variant: variantKey,
          utm_source: 'field_list_strip',
          voucher: code,
        });
        trackVoucherCopy({
          campaign_code: campCode,
          placement: 'COURT_GRID',
          variant: variantKey,
        });
      }
    }
    setCopiedPromo(code);
    setTimeout(() => setCopiedPromo(''), 2000);
  };

  const handleStripPrimaryAction = (rawCamp) => {
    const camp = rawCamp?.variantKey ? rawCamp : resolveBannerVariant(rawCamp);
    const campaignType = String(camp.campaignType || camp.campaign_type || 'PROMOTION')
      .trim()
      .toUpperCase();
    const isPromotion = campaignType === 'PROMOTION';
    const cCode = String(camp.voucherCode || camp.voucher_code || camp.code || '')
      .trim()
      .toUpperCase();
    const campCode = String(camp.campaignCode || camp.campaign_code || '').trim();
    const variantKey = camp.variantKey || 'SINGLE';
    const discountPct = Number(camp.discountPercent ?? camp.discount_percent ?? 0);

    recordBannerClick({
      campaign_code: campCode,
      placement: 'COURT_GRID',
      variant: variantKey,
      utm_source: 'field_list_strip',
      voucher: isPromotion || discountPct > 0 ? cCode : '',
    });
    trackBannerClick({
      campaign_code: campCode,
      placement: 'COURT_GRID',
      variant: variantKey,
    });

    if (isPromotion || (discountPct > 0 && cCode)) {
      if (cCode) setPrefilledVoucher(cCode);
      if (campCode) setPrefilledCampaign(campCode);
      if (courtGridRef.current && typeof courtGridRef.current.scrollIntoView === 'function') {
        courtGridRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    const rawCtaUrl = String(camp.ctaUrl || camp.cta_url || '').trim();
    if (rawCtaUrl) {
      if (/^https?:\/\//i.test(rawCtaUrl)) {
        window.open(rawCtaUrl, '_blank', 'noopener,noreferrer');
        return;
      }
      if (rawCtaUrl.startsWith('/')) {
        navigate(rawCtaUrl);
        return;
      }
    }

    setLightboxCampaign(camp);
  };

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
    setSelectedBranchIdFilter(null);
    setPriceFilter('all');
    setStatusFilter('all');
    setSearchTerm('');
    setSortBy('category');
  };

  const hasActiveFilter =
    selectedCategory !== 'all' ||
    selectedBranch !== 'all' ||
    Boolean(selectedBranchIdFilter) ||
    priceFilter !== 'all' ||
    statusFilter !== 'all' ||
    Boolean(searchTerm.trim());

  const renderFieldCard = (field) => {
    const st = getStatusStyle(field.status);
    const isBooked = field.status === 'Hết sân';
    const catMeta = getCategoryMeta(field.type);
    const features = catMeta.features || ['Đèn LED', 'Bãi xe', 'Phòng thay đồ'];
    const matchingCampaigns = visibleCampaigns.filter((c) =>
      campaignMatchesField(c, field, selectedDate, campaignNowMs)
    );
    const leadCampaign = matchingCampaigns[0] ? resolveBannerVariant(matchingCampaigns[0]) : null;
    const leadPerks = leadCampaign ? normalizeBonusPerks(leadCampaign) : [];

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
                background: 'rgba(0,0,0,0.78)',
                backdropFilter: 'blur(8px)',
                border: `1px solid ${field.hasDynamicPricing && field.maxDiscountPercent > 0 ? '#10b981' : catMeta.accent}`,
                borderRadius: '30px',
                padding: '5px 12px',
                color: '#2ecc71',
                fontWeight: 900,
                fontSize: '0.86rem',
                boxShadow: '0 4px 15px rgba(0,0,0,0.35)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              {field.hasDynamicPricing && field.maxDiscountPercent > 0 ? (
                <>
                  <span>Từ {formatVND(field.minEffectivePrice)}/h</span>
                  <span
                    style={{
                      background: 'rgba(16, 185, 129, 0.25)',
                      border: '1px solid rgba(52, 211, 153, 0.55)',
                      color: '#6ee7b7',
                      borderRadius: '14px',
                      padding: '1px 6px',
                      fontSize: '0.68rem',
                      fontWeight: 800,
                    }}
                  >
                    -{field.maxDiscountPercent}%
                  </span>
                </>
              ) : field.hasDynamicPricing && field.maxPeakPercent > 0 ? (
                <>
                  <span>{field.price}</span>
                  <span
                    style={{
                      background: 'rgba(249, 115, 22, 0.25)',
                      border: '1px solid rgba(251, 146, 60, 0.55)',
                      color: '#fdba74',
                      borderRadius: '14px',
                      padding: '1px 6px',
                      fontSize: '0.65rem',
                      fontWeight: 800,
                    }}
                  >
                    +{field.maxPeakPercent}% Giờ vàng
                  </span>
                </>
              ) : (
                field.price
              )}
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

            {/* Dynamic Live Pricing Highlight Strip (chỉ hiện khi sân có giá động AI trong ngày đang chọn) */}
            {field.hasDynamicPricing && (
              <div
                style={{
                  background: 'rgba(16, 185, 129, 0.1)',
                  border: '1px solid rgba(16, 185, 129, 0.32)',
                  borderRadius: '11px',
                  padding: '7px 10px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '6px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  {field.maxDiscountPercent > 0 ? (
                    <>
                      <TrendingDown size={13} color="#34d399" />
                      <span style={{ color: '#6ee7b7', fontSize: '0.76rem', fontWeight: 800 }}>
                        Từ {formatVND(field.minEffectivePrice)}/giờ (-{field.maxDiscountPercent}%)
                      </span>
                      <span
                        style={{
                          color: 'rgba(255,255,255,0.48)',
                          fontSize: '0.7rem',
                          textDecoration: 'line-through',
                          fontWeight: 600,
                        }}
                      >
                        {formatVND(field.price_per_hour)}
                      </span>
                    </>
                  ) : (
                    <>
                      <Sparkles size={13} color="#fb923c" />
                      <span style={{ color: '#fdba74', fontSize: '0.75rem', fontWeight: 800 }}>
                        {formatVND(field.minEffectivePrice)} - {formatVND(field.maxEffectivePrice)}/giờ
                      </span>
                    </>
                  )}
                </div>

                {field.maxPeakPercent > 0 && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      background: 'rgba(249, 115, 22, 0.18)',
                      border: '1px solid rgba(251, 146, 60, 0.45)',
                      color: '#fdba74',
                      borderRadius: '10px',
                      padding: '2px 7px',
                      fontSize: '0.65rem',
                      fontWeight: 800,
                    }}
                  >
                    <Flame size={10} /> +{field.maxPeakPercent}% Giờ vàng
                  </span>
                )}
              </div>
            )}

            {/* Campaign Promo & Bonus Perks Strip (COURT_GRID Real-Time Highlight) */}
            {leadCampaign && (() => {
              const leadType = String(leadCampaign.campaignType || leadCampaign.campaign_type || 'PROMOTION').toUpperCase();
              const leadDiscount = Number(leadCampaign.discountPercent ?? leadCampaign.discount_percent ?? 0);
              const isLeadPromo = leadType === 'PROMOTION' || leadDiscount > 0;
              return (
                <div
                  style={{
                    background: isLeadPromo
                      ? 'linear-gradient(135deg, rgba(245, 158, 11, 0.14), rgba(16, 185, 129, 0.12))'
                      : 'linear-gradient(135deg, rgba(56, 189, 248, 0.14), rgba(245, 158, 11, 0.12))',
                    border: isLeadPromo
                      ? '1px solid rgba(251, 191, 36, 0.42)'
                      : '1px solid rgba(56, 189, 248, 0.42)',
                    borderRadius: '11px',
                    padding: '8px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                  }}
                >
                  <div className="d-flex align-items-center justify-content-between gap-2 flex-wrap">
                    <span
                      style={{
                        color: isLeadPromo ? '#fcd34d' : '#bae6fd',
                        fontSize: '0.73rem',
                        fontWeight: 800,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                      }}
                    >
                      {isLeadPromo ? (
                        <>
                          <Gift size={13} color="#fbbf24" />
                          Ưu đãi -{leadDiscount}%
                          {leadPerks.length > 0 ? ` + ${leadPerks.join(', ')}` : ''}
                        </>
                      ) : (
                        <>
                          <Trophy size={13} color="#fbbf24" />
                          {leadCampaign.bannerHeadline || leadCampaign.campaignTitle || 'Sự kiện nổi bật'}
                        </>
                      )}
                    </span>
                    {isLeadPromo && leadCampaign.voucherCode ? (
                      <span
                        style={{
                          background: 'rgba(16, 185, 129, 0.22)',
                          border: '1px solid rgba(52, 211, 153, 0.48)',
                          color: '#6ee7b7',
                          borderRadius: '8px',
                          padding: '1px 7px',
                          fontSize: '0.66rem',
                          fontWeight: 800,
                        }}
                      >
                        {leadCampaign.voucherCode}
                      </span>
                    ) : (
                      <span
                        style={{
                          background: 'rgba(245, 158, 11, 0.2)',
                          border: '1px solid rgba(251, 191, 36, 0.48)',
                          color: '#fde68a',
                          borderRadius: '8px',
                          padding: '1px 7px',
                          fontSize: '0.65rem',
                          fontWeight: 800,
                        }}
                      >
                        {leadType === 'TOURNAMENT' || leadType === 'COMPETITION' ? 'GIẢI ĐẤU' : 'SỰ KIỆN'}
                      </span>
                    )}
                  </div>
                  {leadCampaign.applicableTimeWindow && (
                    <div style={{ color: 'rgba(255,255,255,0.72)', fontSize: '0.68rem', fontWeight: 600 }}>
                      ⏱ Khung giờ ưu đãi: <strong style={{ color: '#fde68a' }}>{leadCampaign.applicableTimeWindow}</strong>
                      {matchingCampaigns.length > 1 ? ` (+${matchingCampaigns.length - 1} chiến dịch khác)` : ''}
                    </div>
                  )}
                </div>
              );
            })()}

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
              {activeDynamicTotal > 0 && (
                <span
                  style={{
                    background: 'rgba(16, 185, 129, 0.16)',
                    border: '1px solid rgba(52, 211, 153, 0.45)',
                    color: '#6ee7b7',
                    padding: '4px 12px',
                    borderRadius: '30px',
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                  }}
                >
                  <Sparkles size={13} /> Đang áp dụng giá ưu đãi AI ({formatVNDate(selectedDate)})
                </span>
              )}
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

      {/* Subtle non-intrusive Live Dynamic Pricing Toast (Socket.io) */}
      {livePricingNotice && (
        <div className="container mb-3 px-3 px-sm-4">
          <div
            className="px-3 py-2 rounded-3 d-flex align-items-center justify-content-between gap-2"
            style={{
              background:
                livePricingNotice.action === 'revoke'
                  ? 'rgba(56, 189, 248, 0.15)'
                  : 'rgba(16, 185, 129, 0.18)',
              backdropFilter: 'blur(12px)',
              border:
                livePricingNotice.action === 'revoke'
                  ? '1px solid rgba(56, 189, 248, 0.42)'
                  : '1px solid rgba(52, 211, 153, 0.48)',
              color: livePricingNotice.action === 'revoke' ? '#bae6fd' : '#a7f3d0',
              fontSize: '0.82rem',
              fontWeight: 700,
            }}
          >
            <span className="d-flex align-items-center gap-2">
              <Sparkles size={15} />
              {livePricingNotice.text}
            </span>
            <button
              type="button"
              onClick={() => setLivePricingNotice(null)}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'rgba(255,255,255,0.7)',
                cursor: 'pointer',
                padding: 0,
              }}
              aria-label="Đóng thông báo giá"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      {/* Compact Visual Banner Strip (~100-115px) matching current branch & sport filters */}
      {(stripCampaigns.length > 0 || prefilledVoucher) && (
        <div className="container mb-3 px-3 px-sm-4 sporty-fieldlist-banner-strip">
          <div className="d-flex flex-column gap-2.5">
            {stripCampaigns.length > 0 ? (
              stripCampaigns.slice(0, 2).map((rawCamp) => {
                const camp = resolveBannerVariant(rawCamp);
                const campCode = String(camp.campaignCode || camp.campaign_code || '').trim();
                const variantKey = camp.variantKey || 'SINGLE';
                const cCode = String(camp.voucherCode || camp.voucher_code || camp.code || '')
                  .trim()
                  .toUpperCase();
                const campType = String(camp.campaignType || camp.campaign_type || 'PROMOTION')
                  .trim()
                  .toUpperCase();
                const discountPct = Math.max(
                  0,
                  Math.round(Number(camp.discountPercent ?? camp.discount_percent ?? 0))
                );
                const isPromo = campType === 'PROMOTION' || (discountPct > 0 && Boolean(cCode));
                const perks = normalizeBonusPerks(camp);
                const eventMeta = parseCampaignEventMeta(camp);
                const status = resolveCampaignDisplayStatus(camp, campaignNowMs);
                const startMs = parseCampaignTimestamp(camp.startAt || camp.start_at);
                const endMs = parseCampaignTimestamp(camp.endAt || camp.end_at);
                const remMs =
                  status === 'UPCOMING_TEASER' && startMs !== null
                    ? Math.max(0, startMs - campaignNowMs)
                    : endMs !== null
                    ? Math.max(0, endMs - campaignNowMs)
                    : null;
                const isSelectedVoucher = Boolean(isPromo && prefilledVoucher && prefilledVoucher === cCode);

                const thumbUrl = resolveCampaignImageUrl(
                  camp.bannerWideUrl ||
                    camp.banner_wide_url ||
                    camp.posterImageUrl ||
                    camp.poster_image_url ||
                    camp.poster_image_path
                );
                const thumbKey = `${camp.id || camp.campaignCode || cCode}_${thumbUrl || ''}`;
                const hasThumb = Boolean(thumbUrl && !failedBannerThumbs[thumbKey]);
                const headline = String(
                  camp.bannerHeadline || camp.banner_headline || camp.campaignTitle || camp.campaign_title || cCode
                ).trim();
                const ctaText =
                  String(camp.ctaLabel || camp.cta_label || '').trim() ||
                  (isPromo ? 'Áp mã ngay' : 'Xem chi tiết');

                return (
                  <ImpressionObservedBox
                    key={camp.id || camp.campaignCode || cCode}
                    campaignCode={campCode}
                    placement="COURT_GRID"
                    variant={variantKey}
                    className="rounded-4 p-2.5 px-sm-3 d-flex flex-column flex-md-row align-items-stretch align-items-md-center justify-content-between gap-3"
                    style={{
                      minHeight: '104px',
                      background:
                        status === 'URGENT'
                          ? 'linear-gradient(135deg, rgba(127, 29, 29, 0.72), rgba(15, 23, 42, 0.9))'
                          : status === 'UPCOMING_TEASER'
                          ? 'linear-gradient(135deg, rgba(120, 53, 15, 0.68), rgba(15, 23, 42, 0.9))'
                          : 'linear-gradient(135deg, rgba(6, 78, 59, 0.76), rgba(15, 23, 42, 0.9))',
                      backdropFilter: 'blur(16px)',
                      WebkitBackdropFilter: 'blur(16px)',
                      border:
                        status === 'URGENT'
                          ? '1.5px solid rgba(248, 113, 113, 0.62)'
                          : status === 'UPCOMING_TEASER'
                          ? '1.5px solid rgba(251, 191, 36, 0.55)'
                          : '1.5px solid rgba(52, 211, 153, 0.48)',
                      boxShadow: '0 14px 34px rgba(0, 0, 0, 0.36)',
                    }}
                  >
                    {/* Left: Clickable Poster/Banner Thumbnail (opens Full Lightbox Zoom Modal) */}
                    <div className="d-flex align-items-center gap-3 flex-grow-1" style={{ minWidth: 0 }}>
                      <button
                        type="button"
                        onClick={() => setLightboxCampaign(camp)}
                        title="Bấm để phóng to Poster / Banner chiến dịch"
                        aria-label={`Phóng to hình ảnh ${headline}`}
                        className="position-relative overflow-hidden border-0 p-0 shrink-0 sporty-strip-thumb-btn"
                        style={{
                          width: '112px',
                          height: '86px',
                          borderRadius: '14px',
                          background: 'rgba(2, 6, 23, 0.82)',
                          border: '1px solid rgba(255,255,255,0.18)',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {hasThumb ? (
                          <img
                            src={thumbUrl}
                            alt={headline}
                            onError={() =>
                              setFailedBannerThumbs((prev) => ({ ...prev, [thumbKey]: true }))
                            }
                            style={{
                              width: '100%',
                              height: '100%',
                              objectFit: 'cover',
                              display: 'block',
                            }}
                          />
                        ) : (
                          <div className="d-flex flex-column align-items-center justify-content-center p-2">
                            {isPromo ? (
                              <Sparkles size={22} color="#34d399" />
                            ) : (
                              <Trophy size={22} color="#fbbf24" />
                            )}
                            <span
                              className="sporty-strip-txt-white"
                              style={{ fontSize: '0.68rem', fontWeight: 900, marginTop: '3px' }}
                            >
                              {discountPct > 0 ? `-${discountPct}%` : campType}
                            </span>
                          </div>
                        )}
                        <span
                          className="position-absolute d-inline-flex align-items-center justify-content-center"
                          style={{
                            right: '5px',
                            bottom: '5px',
                            width: '22px',
                            height: '22px',
                            borderRadius: '50%',
                            background: 'rgba(2, 6, 23, 0.78)',
                            border: '1px solid rgba(255,255,255,0.28)',
                            color: '#ffffff',
                          }}
                        >
                          <ZoomIn size={12} color="#ffffff" />
                        </span>
                      </button>

                      {/* Center: Status + Title + Event/Promo Info + Countdown */}
                      <div className="d-flex flex-column gap-1 flex-grow-1" style={{ minWidth: 0 }}>
                        <div className="d-flex align-items-center flex-wrap gap-1.5">
                          <span
                            className="badge rounded-pill d-inline-flex align-items-center gap-1 sporty-strip-txt-white"
                            style={{
                              background:
                                status === 'URGENT'
                                  ? 'linear-gradient(135deg, #f97316, #ef4444)'
                                  : status === 'UPCOMING_TEASER'
                                  ? 'linear-gradient(135deg, #f59e0b, #d97706)'
                                  : isPromo
                                  ? 'linear-gradient(135deg, #10b981, #059669)'
                                  : 'linear-gradient(135deg, #0ea5e9, #2563eb)',
                              color: '#ffffff',
                              fontSize: '0.68rem',
                              fontWeight: 900,
                              padding: '3px 9px',
                            }}
                          >
                            {status === 'UPCOMING_TEASER' ? (
                              <>
                                <CalendarClock size={11} /> SẮP DIỄN RA
                              </>
                            ) : status === 'URGENT' ? (
                              <>
                                <Flame size={11} /> SẮP KẾT THÚC
                              </>
                            ) : isPromo && discountPct > 0 ? (
                              <>
                                <Sparkles size={11} /> ƯU ĐÃI -{discountPct}%
                              </>
                            ) : campType === 'TOURNAMENT' || campType === 'COMPETITION' ? (
                              <>
                                <Trophy size={11} /> GIẢI ĐẤU
                              </>
                            ) : (
                              <>
                                <Megaphone size={11} /> SỰ KIỆN
                              </>
                            )}
                          </span>

                          {remMs !== null && (
                            <span
                              className="badge rounded-pill d-inline-flex align-items-center gap-1 sporty-strip-txt-emerald"
                              style={{
                                background: 'rgba(0,0,0,0.45)',
                                border: '1px solid rgba(52, 211, 153, 0.38)',
                                color: '#a7f3d0',
                                fontSize: '0.68rem',
                                fontWeight: 800,
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              <CalendarClock size={11} />
                              {status === 'UPCOMING_TEASER' ? 'Mở sau ' : 'Còn '}
                              {formatCampaignCountdown(remMs)}
                            </span>
                          )}

                          {camp.applicableTimeWindow && (
                            <span
                              className="badge rounded-pill d-inline-flex align-items-center gap-1 sporty-strip-txt-amber"
                              style={{
                                background: 'rgba(245, 158, 11, 0.18)',
                                border: '1px solid rgba(251, 191, 36, 0.45)',
                                color: '#fde68a',
                                fontSize: '0.68rem',
                                fontWeight: 800,
                              }}
                            >
                              <Clock size={11} /> {camp.applicableTimeWindow}
                            </span>
                          )}
                        </div>

                        <strong
                          className="sporty-strip-txt-white"
                          style={{
                            color: '#ffffff',
                            fontSize: '0.96rem',
                            lineHeight: 1.25,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                          title={headline}
                        >
                          {headline}
                        </strong>

                        {/* Promo Perks OR Event Metadata compact line */}
                        {eventMeta ? (
                          <div className="d-flex flex-wrap align-items-center gap-2" style={{ fontSize: '0.73rem' }}>
                            {eventMeta.prizePool && (
                              <span className="d-inline-flex align-items-center gap-1 fw-bold sporty-strip-txt-amber">
                                <Award size={12} color="#fbbf24" /> {eventMeta.prizePool}
                              </span>
                            )}
                            {eventMeta.entryFee && (
                              <span className="d-inline-flex align-items-center gap-1 fw-bold sporty-strip-txt-emerald">
                                <Coins size={12} color="#34d399" /> {eventMeta.entryFee}
                              </span>
                            )}
                            {eventMeta.maxTeams && (
                              <span className="d-inline-flex align-items-center gap-1 fw-semibold sporty-strip-txt-muted">
                                <Users size={12} color="#38bdf8" /> {eventMeta.maxTeams} đội
                              </span>
                            )}
                            {eventMeta.registrationDeadline && (
                              <span className="d-inline-flex align-items-center gap-1 fw-semibold sporty-strip-txt-muted">
                                <Calendar size={12} color="#f472b6" /> Hạn ĐK: {eventMeta.registrationDeadline}
                              </span>
                            )}
                          </div>
                        ) : perks.length > 0 ? (
                          <div
                            className="d-flex align-items-center flex-wrap gap-1.5 sporty-strip-txt-amber"
                            style={{ color: '#fcd34d', fontSize: '0.74rem', fontWeight: 700 }}
                          >
                            <Gift size={12} color="#fbbf24" />
                            <span className="sporty-strip-txt-amber">
                              Tặng kèm check-in: {perks.join(' • ')}
                            </span>
                          </div>
                        ) : camp.bannerSubtext ? (
                          <div
                            className="sporty-strip-txt-muted"
                            style={{
                              fontSize: '0.74rem',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {camp.bannerSubtext}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    {/* Right: CTA Actions */}
                    <div className="d-flex align-items-center flex-wrap gap-2 ms-md-auto shrink-0">
                      {isPromo && cCode && (
                        <button
                          type="button"
                          onClick={() => handleCopyCampaignVoucher(cCode, camp)}
                          className="btn btn-sm d-inline-flex align-items-center gap-1.5"
                          style={{
                            background: 'rgba(2, 6, 23, 0.72)',
                            border: '1px dashed rgba(52, 211, 153, 0.65)',
                            color: '#34d399',
                            borderRadius: '10px',
                            fontWeight: 800,
                            fontSize: '0.75rem',
                            padding: '6px 11px',
                          }}
                        >
                          <Tag size={12} /> <span className="sporty-strip-txt-emerald">{cCode}</span>
                          {copiedPromo === cCode ? <Check size={12} /> : <Copy size={12} />}
                        </button>
                      )}

                      {isSelectedVoucher ? (
                        <span
                          className="badge rounded-pill d-inline-flex align-items-center gap-1.5 sporty-strip-txt-emerald"
                          style={{
                            background: 'rgba(16, 185, 129, 0.24)',
                            border: '1px solid rgba(52, 211, 153, 0.6)',
                            color: '#6ee7b7',
                            fontSize: '0.73rem',
                            fontWeight: 800,
                            padding: '7px 11px',
                          }}
                        >
                          <CheckCircle2 size={13} /> Đang áp sẵn
                          <button
                            type="button"
                            onClick={() => {
                              setPrefilledVoucher('');
                              setPrefilledCampaign('');
                            }}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#a7f3d0',
                              padding: 0,
                              marginLeft: '3px',
                              lineHeight: 1,
                              cursor: 'pointer',
                            }}
                            aria-label="Gỡ mã chọn sẵn"
                          >
                            <X size={12} />
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleStripPrimaryAction(camp)}
                          className="btn btn-sm d-inline-flex align-items-center gap-1.5"
                          style={{
                            background: isPromo
                              ? 'linear-gradient(135deg, #2ecc71, #10b981)'
                              : 'linear-gradient(135deg, #fbbf24, #f59e0b)',
                            color: '#052e16',
                            border: 'none',
                            borderRadius: '11px',
                            fontWeight: 900,
                            fontSize: '0.78rem',
                            padding: '7px 14px',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {isPromo ? <Zap size={13} fill="#052e16" /> : <ExternalLink size={13} />}
                          <span className="sporty-strip-txt-dark">{ctaText}</span>
                        </button>
                      )}
                    </div>
                  </ImpressionObservedBox>
                );
              })
            ) : (
              <div
                className="p-3 rounded-4 d-flex align-items-center justify-content-between flex-wrap gap-2"
                style={{
                  background: 'linear-gradient(135deg, rgba(6, 78, 59, 0.72), rgba(15, 23, 42, 0.86))',
                  backdropFilter: 'blur(16px)',
                  border: '1.5px solid rgba(52, 211, 153, 0.48)',
                }}
              >
                <div className="d-flex align-items-center gap-2 sporty-strip-txt-emerald" style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                  <Tag size={15} color="#34d399" />
                  <span className="sporty-strip-txt-emerald">
                    Mã ưu đãi đã chọn sẵn: <strong className="sporty-strip-txt-white">{prefilledVoucher}</strong> — Chọn sân bất kỳ bên dưới để áp dụng ngay!
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPrefilledVoucher('');
                    setPrefilledCampaign('');
                  }}
                  className="btn btn-sm"
                  style={{
                    background: 'rgba(255,255,255,0.1)',
                    border: '1px solid rgba(255,255,255,0.2)',
                    color: '#e2e8f0',
                    borderRadius: '10px',
                    fontSize: '0.73rem',
                    fontWeight: 700,
                  }}
                >
                  Bỏ mã
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* THANH DANH MỤC BỘ MÔN THỂ THAO (SPORT CATEGORY CARDS) */}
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
                    <span style={{ fontSize: '0.9rem', fontWeight: 900, lineHeight: 1.2 }}>{formatVNDate(d.full)}</span>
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
                onClick={() => {
                  setSelectedBranch('all');
                  setSelectedBranchIdFilter(null);
                }}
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
                  onClick={() => {
                    setSelectedBranch(bName);
                    setSelectedBranchIdFilter(null);
                  }}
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
      <div ref={courtGridRef} className="container px-3 px-sm-4" style={{ scrollMarginTop: '110px' }}>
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

      {/* Full Lightbox Zoom Modal for Campaign Poster / Banner */}
      {lightboxCampaign && (() => {
        const lbImg = resolveCampaignImageUrl(
          lightboxCampaign.posterImageUrl ||
            lightboxCampaign.poster_image_url ||
            lightboxCampaign.poster_image_path ||
            lightboxCampaign.bannerWideUrl ||
            lightboxCampaign.banner_wide_url
        );
        const lbTitle = String(
          lightboxCampaign.bannerHeadline ||
            lightboxCampaign.banner_headline ||
            lightboxCampaign.campaignTitle ||
            lightboxCampaign.campaign_title ||
            'Chi tiết chiến dịch'
        ).trim();
        const lbType = String(
          lightboxCampaign.campaignType || lightboxCampaign.campaign_type || 'PROMOTION'
        ).toUpperCase();
        const lbDiscount = Number(
          lightboxCampaign.discountPercent ?? lightboxCampaign.discount_percent ?? 0
        );
        const lbIsPromo = lbType === 'PROMOTION' || lbDiscount > 0;
        const lbMeta = parseCampaignEventMeta(lightboxCampaign);
        const lbPerks = normalizeBonusPerks(lightboxCampaign);
        const lbCode = String(
          lightboxCampaign.voucherCode || lightboxCampaign.voucher_code || lightboxCampaign.code || ''
        )
          .trim()
          .toUpperCase();

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Phóng to ${lbTitle}`}
            onClick={() => setLightboxCampaign(null)}
            className="sporty-lightbox-overlay"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1300,
              background: 'rgba(2, 6, 23, 0.86)',
              backdropFilter: 'blur(10px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '16px',
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="rounded-4 overflow-hidden position-relative sporty-fieldlist-banner-strip"
              style={{
                width: '100%',
                maxWidth: '640px',
                maxHeight: '92vh',
                overflowY: 'auto',
                background: '#0b131e',
                border: '1.5px solid rgba(52, 211, 153, 0.48)',
                boxShadow: '0 24px 70px rgba(0, 0, 0, 0.72)',
              }}
            >
              <button
                type="button"
                onClick={() => setLightboxCampaign(null)}
                aria-label="Đóng cửa sổ phóng to"
                style={{
                  position: 'absolute',
                  top: '12px',
                  right: '12px',
                  zIndex: 10,
                  width: '36px',
                  height: '36px',
                  borderRadius: '50%',
                  background: 'rgba(15, 23, 42, 0.85)',
                  border: '1px solid rgba(255,255,255,0.22)',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={18} />
              </button>

              {lbImg && (
                <div
                  className="d-flex align-items-center justify-content-center p-2"
                  style={{ background: '#020617', maxHeight: '62vh' }}
                >
                  <img
                    src={lbImg}
                    alt={lbTitle}
                    style={{
                      width: '100%',
                      maxHeight: '60vh',
                      objectFit: 'contain',
                      display: 'block',
                      borderRadius: '12px',
                    }}
                  />
                </div>
              )}

              <div className="p-4">
                <h4 className="fw-black mb-1.5 sporty-strip-txt-white" style={{ fontSize: '1.2rem' }}>
                  {lbTitle}
                </h4>
                {lightboxCampaign.bannerSubtext && (
                  <p className="mb-3 sporty-strip-txt-muted" style={{ fontSize: '0.86rem' }}>
                    {lightboxCampaign.bannerSubtext}
                  </p>
                )}

                {lbMeta && (
                  <div className="d-flex flex-wrap gap-2 mb-3">
                    {lbMeta.prizePool && (
                      <span
                        className="badge rounded-pill px-3 py-2 sporty-strip-txt-amber"
                        style={{ background: 'rgba(245,158,11,0.16)', border: '1px solid rgba(251,191,36,0.45)', fontSize: '0.76rem' }}
                      >
                        🏆 Giải thưởng: {lbMeta.prizePool}
                      </span>
                    )}
                    {lbMeta.entryFee && (
                      <span
                        className="badge rounded-pill px-3 py-2 sporty-strip-txt-emerald"
                        style={{ background: 'rgba(16,185,129,0.16)', border: '1px solid rgba(52,211,153,0.45)', fontSize: '0.76rem' }}
                      >
                        🎟️ Lệ phí: {lbMeta.entryFee}
                      </span>
                    )}
                    {lbMeta.maxTeams && (
                      <span
                        className="badge rounded-pill px-3 py-2 sporty-strip-txt-white"
                        style={{ background: 'rgba(56,189,248,0.16)', border: '1px solid rgba(56,189,248,0.45)', fontSize: '0.76rem' }}
                      >
                        👥 Tối đa {lbMeta.maxTeams} đội
                      </span>
                    )}
                    {lbMeta.registrationDeadline && (
                      <span
                        className="badge rounded-pill px-3 py-2 sporty-strip-txt-white"
                        style={{ background: 'rgba(244,114,182,0.16)', border: '1px solid rgba(244,114,182,0.45)', fontSize: '0.76rem' }}
                      >
                        📅 Hạn ĐK: {lbMeta.registrationDeadline}
                      </span>
                    )}
                  </div>
                )}

                {lbPerks.length > 0 && (
                  <div className="mb-3 sporty-strip-txt-amber" style={{ fontSize: '0.82rem', fontWeight: 700 }}>
                    🎁 Quà tặng kèm check-in: {lbPerks.join(' • ')}
                  </div>
                )}

                <div className="d-flex flex-wrap align-items-center justify-content-end gap-2 pt-2">
                  {lbIsPromo && lbCode && (
                    <button
                      type="button"
                      onClick={() => handleCopyCampaignVoucher(lbCode, lightboxCampaign)}
                      className="btn btn-sm d-inline-flex align-items-center gap-1.5"
                      style={{
                        background: 'rgba(2,6,23,0.8)',
                        border: '1px dashed rgba(52,211,153,0.65)',
                        color: '#6ee7b7',
                        borderRadius: '10px',
                        padding: '8px 14px',
                        fontWeight: 800,
                      }}
                    >
                      <Tag size={14} /> <span className="sporty-strip-txt-emerald">{lbCode}</span>
                      {copiedPromo === lbCode ? <Check size={14} /> : <Copy size={14} />}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      const targetCamp = lightboxCampaign;
                      setLightboxCampaign(null);
                      const hasExternalOrRoute = Boolean(
                        String(targetCamp.ctaUrl || targetCamp.cta_url || '').trim()
                      );
                      if (lbIsPromo || hasExternalOrRoute) {
                        handleStripPrimaryAction(targetCamp);
                      }
                    }}
                    className="btn btn-sm d-inline-flex align-items-center gap-1.5"
                    style={{
                      background: 'linear-gradient(135deg, #2ecc71, #10b981)',
                      color: '#052e16',
                      border: 'none',
                      borderRadius: '10px',
                      padding: '8px 18px',
                      fontWeight: 900,
                    }}
                  >
                    <Zap size={14} fill="#052e16" />
                    <span className="sporty-strip-txt-dark">
                      {lbIsPromo
                        ? 'Áp mã ngay'
                        : String(lightboxCampaign.ctaLabel || lightboxCampaign.cta_label || '').trim() || 'Đóng'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Booking Modal */}
      {showModal && selectedField && (
        <BookingModal
          field={selectedField}
          selectedDate={selectedDate}
          prefilledVoucher={prefilledVoucher}
          prefilledCampaign={prefilledCampaign}
          prefilledPhone={prefilledPhone}
          activeCampaigns={visibleCampaigns}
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
        .sporty-strip-thumb-btn:hover img {
          transform: scale(1.06);
          transition: transform 0.25s ease;
        }
        .light-mode .sporty-fieldlist-banner-strip .sporty-strip-txt-white {
          color: #ffffff !important;
        }
        .light-mode .sporty-fieldlist-banner-strip .sporty-strip-txt-emerald {
          color: #6ee7b7 !important;
        }
        .light-mode .sporty-fieldlist-banner-strip .sporty-strip-txt-amber {
          color: #fde68a !important;
        }
        .light-mode .sporty-fieldlist-banner-strip .sporty-strip-txt-muted {
          color: #cbd5e1 !important;
        }
        .light-mode .sporty-fieldlist-banner-strip .sporty-strip-txt-dark {
          color: #052e16 !important;
        }
      `}</style>
    </div>
  );
};

export default FieldList;
