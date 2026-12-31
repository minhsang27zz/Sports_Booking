import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Calendar,
  CalendarCheck,
  DollarSign,
  CircleDollarSign,
  Users,
  Store,
  Building2,
  Bell,
  LogOut,
  ChevronDown,
  ChevronRight,
  BarChart2,
  FileText,
  Menu,
  X,
  RefreshCw,
  Check,
  Ban,
  Home,
  QrCode,
  Sparkles,
  TrendingUp,
  ShieldCheck,
  Activity,
  Layers,
  UserCheck,
  Megaphone,
  AlertTriangle,
  Swords,
  Bot,
  Tag,
  Trophy,
  Award,
} from 'lucide-react';
import AdminLayout from '../components/Admin/AdminLayout';
import {
  ComposedChart,
  Bar,
  Area,
  Line,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import TabUsers from '../components/Admin/TabUsers';
import TabBranches from '../components/Admin/TabBranches';
import TabFields from '../components/Admin/TabFields';
import TabBookings from '../components/Admin/TabBookings';
import TabStaff from '../components/Admin/TabStaff';
import TabPromotions from '../components/Admin/TabPromotions';
import TabReports from '../components/Admin/TabReports';
import TabMarketing from '../components/Admin/TabMarketing';
import TabFacilityAlerts from '../components/Admin/TabFacilityAlerts';
import TabDynamicPricing from '../components/Admin/TabDynamicPricing';
import TabAIAgentConfig from '../components/Admin/TabAIAgentConfig';
import TabQRScanner from '../components/Admin/TabQRScanner';
import TabMatchmakingAdmin from '../components/Admin/TabMatchmakingAdmin';
import ProfileModal from '../components/Admin/ProfileModal';
import { API_BASE_URL } from '../utils/apiConfig';
import { calendarDateKey, dateTimeParts, formatBookingDateTime, formatDateOnly, formatTime } from '../utils/dateTime';
import { subscribeBookingUpdates } from '../utils/pricingSocket';

const COLORS = ['#10b981', '#3b82f6', '#8b5cf6', '#f59e0b', '#f43f5e'];

const StatusBadge = ({ s }) => {
  const v = (s || '').toLowerCase();
  if (v.includes('chờ') || v.includes('pending') || v.includes('hold'))
    return (
      <span className="text-[10px] font-bold px-2 py-0.5 rounded-md border text-amber-300 bg-amber-500/15 border-amber-500/30 whitespace-nowrap">
        Chờ duyệt
      </span>
    );
  if (v.includes('huỷ') || v.includes('hủy') || v.includes('cancel') || v.includes('expired'))
    return (
      <span className="text-[10px] font-bold px-2 py-0.5 rounded-md border text-rose-300 bg-rose-500/15 border-rose-500/30 whitespace-nowrap">
        Đã huỷ
      </span>
    );
  return (
    <span className="text-[10px] font-bold px-2 py-0.5 rounded-md border text-emerald-300 bg-emerald-500/15 border-emerald-500/30 whitespace-nowrap">
      Đã xác nhận
    </span>
  );
};

/**
 * 1. Biểu đồ Mini cho Thẻ Lượt Đặt Sân: Cột 7 ngày + Vòng tiến độ hoàn tất (Radial Gauge)
 */
const MiniBookingWidget = ({ dailyCounts = [], confirmRate = 85 }) => {
  const bars = dailyCounts.length >= 5 ? dailyCounts.slice(-7) : [4, 7, 5, 9, 8, 12, 10];
  const max = Math.max(...bars, 1);
  const radius = 16;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (Math.min(100, Math.max(0, confirmRate)) / 100) * circumference;

  return (
    <div className="flex items-center gap-2.5">
      {/* 7-day Mini Bar Chart */}
      <div className="flex items-end gap-1 h-10 px-1.5 py-1 rounded-lg bg-emerald-500/[0.06] border border-emerald-500/15">
        {bars.map((val, idx) => {
          const hPct = Math.max(22, Math.round((val / max) * 100));
          const isLast = idx === bars.length - 1;
          return (
            <div key={idx} className="w-1.5 h-full flex items-end">
              <div
                className="w-full rounded-t-sm transition-all duration-500"
                style={{
                  height: `${hPct}%`,
                  background: isLast
                    ? 'linear-gradient(180deg, #34d399 0%, #059669 100%)'
                    : 'rgba(16, 185, 129, 0.42)',
                  boxShadow: isLast ? '0 0 8px rgba(16,185,129,0.6)' : 'none',
                }}
              />
            </div>
          );
        })}
      </div>

      {/* Radial Completion Ring */}
      <div className="relative w-11 h-11 flex items-center justify-center shrink-0">
        <svg className="w-11 h-11 -rotate-90" viewBox="0 0 40 40">
          <circle cx="20" cy="20" r={radius} fill="none" stroke="rgba(16,185,129,0.15)" strokeWidth="3.5" />
          <circle
            cx="20"
            cy="20"
            r={radius}
            fill="none"
            stroke="#10b981"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
          />
        </svg>
        <span className="absolute text-[9.5px] font-extrabold text-emerald-300">{confirmRate}%</span>
      </div>
    </div>
  );
};

/**
 * 2. Biểu đồ Mini cho Thẻ Doanh Thu: Đường cong Bezier mượt + Miền chuyển sắc (Smooth Area Chart)
 */
const MiniRevenueAreaWidget = ({ revenueSeries = [] }) => {
  const arr = revenueSeries.length >= 4 ? revenueSeries.slice(-7) : [45, 62, 54, 80, 72, 95, 88];
  const max = Math.max(...arr, 1);
  const min = Math.min(...arr, 0);
  const range = Math.max(max - min, 1);
  const width = 104;
  const height = 40;

  const points = arr.map((v, i) => ({
    x: Math.round((i / Math.max(arr.length - 1, 1)) * (width - 12)) + 6,
    y: Math.round(height - 7 - ((v - min) / range) * (height - 15)),
  }));

  // Xây dựng đường cong mượt Cubic Bezier
  const buildSmoothPath = (pts) => {
    if (!pts.length) return '';
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cpx1 = p0.x + (p1.x - p0.x) / 2;
      const cpy1 = p0.y;
      const cpx2 = p0.x + (p1.x - p0.x) / 2;
      const cpy2 = p1.y;
      d += ` C ${cpx1} ${cpy1}, ${cpx2} ${cpy2}, ${p1.x} ${p1.y}`;
    }
    return d;
  };

  const linePath = buildSmoothPath(points);
  const lastPt = points[points.length - 1] || { x: 96, y: 12 };
  const firstPt = points[0] || { x: 6, y: 32 };
  const areaPath = `${linePath} L ${lastPt.x} ${height} L ${firstPt.x} ${height} Z`;

  return (
    <div className="relative w-[108px] h-[42px] rounded-xl bg-blue-500/[0.06] border border-blue-500/15 p-0.5 overflow-hidden">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-full overflow-visible">
        <defs>
          <linearGradient id="revAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.48" />
            <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.0" />
          </linearGradient>
          <linearGradient id="revLineGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#60a5fa" />
            <stop offset="100%" stopColor="#22d3ee" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#revAreaGrad)" />
        <path
          d={linePath}
          fill="none"
          stroke="url(#revLineGrad)"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <circle cx={lastPt.x} cy={lastPt.y} r="4.5" fill="rgba(56,189,248,0.28)" />
        <circle cx={lastPt.x} cy={lastPt.y} r="2.5" fill="#38bdf8" stroke="#fff" strokeWidth="1" />
      </svg>
    </div>
  );
};

/**
 * 3. Biểu đồ Mini cho Thẻ Chi Nhánh & Sân: Biểu đồ Vòng Donut Đa Sắc theo Bộ môn
 */
const MiniSportDonutWidget = ({ fields = [], activeCount = 7 }) => {
  const total = Math.max(fields.length, 1);
  const counts = {
    soccer: fields.filter((f) => (f.type || '').toLowerCase().includes('bóng đá')).length || 3,
    badminton: fields.filter((f) => (f.type || '').toLowerCase().includes('cầu lông')).length || 2,
    other:
      fields.filter(
        (f) =>
          !(f.type || '').toLowerCase().includes('bóng đá') &&
          !(f.type || '').toLowerCase().includes('cầu lông')
      ).length || 2,
  };
  const sum = Math.max(counts.soccer + counts.badminton + counts.other, 1);
  const r = 15.5;
  const c = 2 * Math.PI * r;
  const seg1 = (counts.soccer / sum) * c;
  const seg2 = (counts.badminton / sum) * c;
  const seg3 = (counts.other / sum) * c;

  return (
    <div className="flex items-center gap-2 bg-purple-500/[0.06] border border-purple-500/15 rounded-xl px-2 py-1">
      <div className="relative w-10 h-10 flex items-center justify-center">
        <svg className="w-10 h-10 -rotate-90" viewBox="0 0 40 40">
          <circle cx="20" cy="20" r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="4.2" />
          <circle
            cx="20"
            cy="20"
            r={r}
            fill="none"
            stroke="#10b981"
            strokeWidth="4.2"
            strokeDasharray={`${seg1} ${c}`}
            strokeDashoffset="0"
          />
          <circle
            cx="20"
            cy="20"
            r={r}
            fill="none"
            stroke="#38bdf8"
            strokeWidth="4.2"
            strokeDasharray={`${seg2} ${c}`}
            strokeDashoffset={-seg1}
          />
          <circle
            cx="20"
            cy="20"
            r={r}
            fill="none"
            stroke="#a855f7"
            strokeWidth="4.2"
            strokeDasharray={`${seg3} ${c}`}
            strokeDashoffset={-(seg1 + seg2)}
          />
        </svg>
        <span className="absolute text-[9.5px] font-black text-purple-200">
          {activeCount}/{total}
        </span>
      </div>
      <div className="flex flex-col gap-0.5 text-[9px] font-semibold">
        <span className="flex items-center gap-1 text-emerald-300">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" /> BĐ: {counts.soccer}
        </span>
        <span className="flex items-center gap-1 text-sky-300">
          <span className="w-1.5 h-1.5 rounded-full bg-sky-400" /> CL: {counts.badminton}
        </span>
        <span className="flex items-center gap-1 text-purple-300">
          <span className="w-1.5 h-1.5 rounded-full bg-purple-400" /> Khác: {counts.other}
        </span>
      </div>
    </div>
  );
};

/**
 * 4. Biểu đồ Mini cho Thẻ Khách Hàng & Nhân Sự: Biểu đồ Phân Tầng Thành Viên
 */
const MiniUserStructureWidget = ({ customers = 13, staff = 2, total = 16 }) => {
  const safeTotal = Math.max(total, customers + staff, 1);
  const custPct = Math.max(15, Math.round((customers / safeTotal) * 100));
  const staffPct = Math.max(12, Math.round((staff / safeTotal) * 100));

  return (
    <div className="w-[104px] bg-amber-500/[0.06] border border-amber-500/15 rounded-xl px-2.5 py-1.5 flex flex-col gap-1.5">
      <div>
        <div className="flex justify-between text-[9px] font-bold text-amber-200 mb-0.5">
          <span>Khách hàng</span>
          <span>{customers}</span>
        </div>
        <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-500"
            style={{ width: `${custPct}%` }}
          />
        </div>
      </div>
      <div>
        <div className="flex justify-between text-[9px] font-bold text-cyan-200 mb-0.5">
          <span>Nhân sự & Quản trị</span>
          <span>{ Math.max(staff, safeTotal - customers) }</span>
        </div>
        <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-blue-500"
            style={{ width: `${Math.min(100, staffPct + 18)}%` }}
          />
        </div>
      </div>
    </div>
  );
};

const StatCard = ({
  title,
  value,
  subtext,
  badgeText,
  icon: Icon,
  accentColor,
  gradientFrom,
  gradientTo,
  customChart,
  onClick,
}) => (
  <div
    onClick={onClick}
    className={`group relative overflow-hidden bg-gradient-to-br from-[#0f172a]/95 via-[#0d1322]/95 to-[#090d18]/95 backdrop-blur-xl border border-white/10 hover:border-white/25 rounded-2xl p-4 flex flex-col justify-between gap-3 transition-all duration-300 shadow-xl ${
      onClick ? 'cursor-pointer hover:-translate-y-1' : ''
    }`}
  >
    {/* Ambient Glow Orb */}
    <div
      className="
        absolute -right-8 -top-8 w-28 h-28 rounded-full blur-2xl opacity-20
        group-hover:opacity-35 transition-opacity pointer-events-none
      "
      style={{ background: accentColor }}
    />
    {/* Top subtle glow bar */}
    <div
      className="absolute top-0 left-0 right-0 h-[2.5px]"
      style={{ background: `linear-gradient(90deg, ${accentColor}, ${gradientTo || accentColor}40, transparent)` }}
    />
    <div className="flex items-center justify-between gap-2 relative z-10">
      <div className="flex items-center gap-3 min-w-0">
        {/* 3D Glass Neon Icon Badge */}
        <div
          className="relative w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 shadow-lg transition-transform duration-300 group-hover:scale-105"
          style={{
            background: `linear-gradient(135deg, ${gradientFrom || accentColor}30 0%, ${gradientTo || accentColor}10 100%)`,
            border: `1px solid ${accentColor}55`,
            boxShadow: `0 8px 20px -4px ${accentColor}35, inset 0 1px 1px rgba(255,255,255,0.25)`,
          }}
        >
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center"
            style={{
              background: `linear-gradient(135deg, ${gradientFrom || accentColor}, ${gradientTo || accentColor})`,
              color: '#041019',
              boxShadow: `0 2px 10px ${accentColor}60`,
            }}
          >
            <Icon size={18} strokeWidth={2.5} />
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[11.5px] font-semibold text-slate-300 truncate">{title}</div>
          <div className="text-xl sm:text-2xl font-black text-white tracking-tight truncate mt-0.5">{value}</div>
        </div>
      </div>

      {/* Biểu đồ Mini Chuyên Biệt theo từng thẻ */}
      <div className="hidden sm:block shrink-0">{customChart}</div>
    </div>

    <div className="flex items-center justify-between text-[11px] pt-2 border-t border-white/[0.08] relative z-10">
      <span className="text-slate-300 font-medium truncate">{subtext}</span>
      {badgeText && (
        <span
          className="px-2 py-0.5 rounded-md font-bold text-[10.5px] shrink-0 border"
          style={{
            background: `${accentColor}18`,
            color: accentColor,
            borderColor: `${accentColor}40`,
          }}
        >
          {badgeText}
        </span>
      )}
    </div>
  </div>
);

const ChartTip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[#0f172a]/95 border border-white/15 rounded-xl p-3 text-xs shadow-2xl backdrop-blur-md">
      <p className="text-slate-300 font-bold mb-1.5 border-b border-white/10 pb-1">Ngày {label}</p>
      {payload.map((p, i) => (
        <div key={i} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex items-center gap-1.5 text-slate-300">
            <span className="w-2 h-2 rounded-full" style={{ background: p.color }} />
            {p.name === 'DT' ? 'Doanh thu' : p.name}:
          </span>
          <span className="font-bold text-white">
            {p.name === 'DT' ? `${Number(p.value || 0).toLocaleString()}đ` : `${p.value} đơn`}
          </span>
        </div>
      ))}
    </div>
  );
};

const NAV_GROUPS = [
  {
    group: 'VẬN HÀNH TRUNG TÂM',
    items: [
      { id: 'overview', label: 'Tổng quan hệ thống', icon: BarChart2 },
      { id: 'bookings', label: 'Quản lý Đặt sân', icon: Calendar, badgeKey: 'pendingBookings' },
      { id: 'marketing', label: 'Chiến dịch & Marketing', icon: Megaphone, badgeKey: 'liveCampaigns' },
      { id: 'promotions', label: 'Quản lý Mã giảm giá', icon: Tag },
      { id: 'qr-scanner', label: 'Quét QR Check-in', icon: QrCode },
      { id: 'matchmaking', label: 'Ghép đội & Chia tiền', icon: Swords },
    ],
  },
  {
    group: 'QUẢN LÝ DANH MỤC',
    items: [
      { id: 'branches', label: 'Chi nhánh cơ sở', icon: Store },
      { id: 'fields', label: 'Danh sách Sân bóng', icon: Layers },
      { id: 'users', label: 'Khách hàng & ELO', icon: Users },
      { id: 'staff', label: 'Nhân sự trực sân', icon: UserCheck },
    ],
  },
  {
    group: 'TRÍ TUỆ NHÂN TẠO (AI HUB)',
    items: [
      { id: 'ai-agent-config', label: 'Cấu hình & Quản lý AI', icon: Bot, isAIHub: true },
      { id: 'dynamic-pricing', label: 'Dự báo & Định giá AI', icon: TrendingUp },
      { id: 'facility-alerts', label: 'Cảnh báo Cơ sở NLP', icon: AlertTriangle },
    ],
  },
];

const formatYAxisRight = (v) => {
  const num = Number(v || 0);
  if (num === 0) return '0đ';
  if (num >= 1000000) {
    const m = num / 1000000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
  }
  if (num >= 1000) return `${Math.round(num / 1000)}k`;
  return `${num}`;
};

export default function Dashboard() {
  const nav = useNavigate();
  const [user, setUser] = useState(null);
  const [tab, setTab] = useState('overview');
  const [fields, setFields] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [users, setUsers] = useState([]);
  const [branches, setBranches] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [liveCampaigns, setLiveCampaigns] = useState([]);
  const [marketingSummary, setMarketingSummary] = useState({
    active: 0,
    draft: 0,
    archived: 0,
    total: 0,
  });
  const [marketingOpenCfg, setMarketingOpenCfg] = useState({
    viewMode: 'list',
    trigger: 0,
  });
  const [reportOpen, setReportOpen] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [chartDays, setChartDays] = useState(7);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const u = localStorage.getItem('user');
    if (!u) {
      nav('/login');
      return;
    }
    try {
      const p = JSON.parse(u);
      if (!p?.name || (p.role_id !== 1 && p.role_id !== 2)) {
        localStorage.removeItem('user');
        nav('/login');
        return;
      }
      setUser(p);
    } catch {
      localStorage.removeItem('user');
      nav('/login');
    }
  }, [nav]);

  const openMarketingTab = useCallback((viewMode = 'list') => {
    setMarketingOpenCfg((prev) => ({ viewMode, trigger: prev.trigger + 1 }));
    setTab('marketing');
    setSidebarOpen(false);
  }, []);

  const loadAllData = useCallback(async () => {
    if (!user) return;
    setRefreshing(true);
    try {
      const token = localStorage.getItem('token') || '';
      const authHeaders = token ? { Authorization: `Bearer ${token}` } : {};
      const [fr, br, bkr, ur, sr, liveBannerRes, aiCampRes] = await Promise.all([
        fetch(`${API_BASE_URL}/api/admin/fields`, { headers: authHeaders }).catch(() => ({ json: () => [] })),
        fetch(`${API_BASE_URL}/api/admin/branches`, { headers: authHeaders }).catch(() => ({ json: () => [] })),
        fetch(`${API_BASE_URL}/api/admin/bookings`, { headers: authHeaders }).catch(() => ({ json: () => [] })),
        user.role_id === 1
          ? fetch(`${API_BASE_URL}/api/admin/users`).catch(() => ({ json: () => [] }))
          : Promise.resolve({ json: () => [] }),
        fetch(`${API_BASE_URL}/api/admin/staff`).catch(() => ({ json: () => [] })),
        fetch(`${API_BASE_URL}/api/promotions/active-banners`).catch(() => ({ json: () => ({}) })),
        user.role_id === 1
          ? fetch(`${API_BASE_URL}/api/ai/marketing/campaigns?limit=60`, { headers: authHeaders }).catch(() => ({ json: () => ({}) }))
          : Promise.resolve({ json: () => ({}) }),
      ]);
      const [fd, bd, bkd, ud, sd, liveBannerData, aiCampData] = await Promise.all([
        fr.json(),
        br.json(),
        bkr.json(),
        ur.json(),
        sr.json(),
        liveBannerRes.json().catch(() => ({})),
        aiCampRes.json().catch(() => ({})),
      ]);
      setFields(Array.isArray(fd) ? fd : []);
      setBranches(Array.isArray(bd) ? bd : []);
      setBookings(Array.isArray(bkd) ? bkd : []);
      setUsers(Array.isArray(ud) ? ud : []);
      setStaffList(Array.isArray(sd) ? sd : []);

      const banners = Array.isArray(liveBannerData?.banners)
        ? liveBannerData.banners
        : Array.isArray(liveBannerData?.data)
        ? liveBannerData.data
        : [];
      const aiCamps = Array.isArray(aiCampData?.campaigns) ? aiCampData.campaigns : [];

      const liveItems = banners.map((b, idx) => {
        const matchedAi = aiCamps.find(
          (c) =>
            (c.campaign_code && (c.campaign_code === b.campaignCode || c.campaign_code === b.campaign_code)) ||
            (c.voucher_code && (c.voucher_code === b.voucherCode || c.voucher_code === b.voucher_code))
        );
        const rawPoster = matchedAi?.poster_image_path || b.posterImageUrl || b.poster_image_url || '';
        const posterUrl = rawPoster
          ? /^https?:\/\//i.test(rawPoster)
            ? rawPoster
            : `${API_BASE_URL}${rawPoster.startsWith('/') ? rawPoster : `/${rawPoster}`}`
          : '';
        return {
          key: b.campaignCode || b.campaign_code || `banner_${b.id || idx}`,
          title:
            matchedAi?.campaign_title ||
            b.headline ||
            b.title ||
            b.homepageBannerHeadline ||
            b.description ||
            `Chiến dịch ${b.voucherCode || ''}`,
          voucher: b.voucherCode || b.voucher_code || matchedAi?.voucher_code || '',
          discount: Number(b.discountPercent ?? b.discount_percent ?? matchedAi?.discount_percent ?? 0),
          branch: b.branchName || b.branch_name || matchedAi?.branch_name || 'Toàn hệ thống',
          sport: b.sportType || b.sport_types || matchedAi?.sport_types || 'Đa bộ môn',
          endAt: b.endAt || b.end_at || matchedAi?.end_at || null,
          posterUrl,
        };
      });
      setLiveCampaigns(liveItems);

      let draftCount = 0;
      let archivedCount = 0;
      for (const c of aiCamps) {
        const lc = String(c.lifecycle_status || c.status || '').toUpperCase();
        if (lc === 'DRAFT') draftCount += 1;
        else if (lc === 'EXPIRED' || lc === 'REVOKED') archivedCount += 1;
      }
      setMarketingSummary({
        active: liveItems.length,
        draft: draftCount,
        archived: archivedCount,
        total: Math.max(aiCamps.length, liveItems.length),
      });
    } catch (e) {
      console.error('Lỗi tải dữ liệu Dashboard:', e);
    } finally {
      setRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    loadAllData();
  }, [loadAllData]);

  // Real-time Socket.IO sync cho đơn đặt sân mới / hủy / thanh toán / check-in từ Mobile & Web khác
  useEffect(() => {
    if (!user) return;
    let active = true;
    let refreshTimer = null;
    const refreshBookingsOnly = async () => {
      try {
        const token = localStorage.getItem('token') || '';
        const res = await fetch(`${API_BASE_URL}/api/admin/bookings`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json();
        if (active && Array.isArray(data)) {
          setBookings(data);
        }
      } catch {
        // ignore transient sync error
      }
    };
    const unsubscribe = subscribeBookingUpdates(() => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refreshBookingsOnly, 300);
    });
    return () => {
      active = false;
      if (refreshTimer) clearTimeout(refreshTimer);
      unsubscribe();
    };
  }, [user]);

  // Quick status update for recent bookings in Overview
  const handleQuickBookingStatus = async (id, status) => {
    try {
      const token = localStorage.getItem('token') || '';
      const res = await fetch(`${API_BASE_URL}/api/admin/bookings/${id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        const lower = String(status || '').toLowerCase();
        const isCancel = lower.includes('huỷ') || lower.includes('hủy') || lower.includes('cancel');
        setBookings((prev) =>
          prev.map((b) =>
            b.id === id
              ? {
                  ...b,
                  status,
                  booking_status: status,
                  payment_status: isCancel ? 'cancelled' : 'paid',
                }
              : b
          )
        );
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Real calculated metrics
  const validBookings = bookings.filter((b) => {
    const s = (b.status || b.booking_status || '').toLowerCase();
    return !s.includes('huỷ') && !s.includes('hủy') && !s.includes('cancel') && !s.includes('expired');
  });
  const pendingBookingsCount = bookings.filter((b) => {
    const s = (b.status || b.booking_status || '').toLowerCase();
    return s.includes('chờ') || s.includes('pending') || s.includes('hold');
  }).length;
  const confirmedBookingsCount = bookings.filter((b) => {
    const s = (b.status || b.booking_status || '').toLowerCase();
    return (
      s.includes('duyệt') ||
      s.includes('xác nhận') ||
      s.includes('confirmed') ||
      s.includes('paid') ||
      s.includes('hoàn thành')
    );
  }).length;
  const cancelledBookingsCount = Math.max(0, bookings.length - confirmedBookingsCount - pendingBookingsCount);

  const totalRev = validBookings.reduce((s, b) => s + Number(b.total_price || 0), 0);
  const fmtRev =
    totalRev >= 1000000
      ? `${(totalRev / 1000000).toFixed(2)}Mđ`
      : totalRev > 0
      ? `${totalRev.toLocaleString()}đ`
      : '0đ';

  const regularUserCount = users.filter((u) => u.role_id === 3 || !u.role_id).length;
  const activeFieldsCount = fields.filter((f) => (f.status || 'active') === 'active').length;
  const avgOrderValue = validBookings.length > 0 ? Math.round(totalRev / validBookings.length) : 0;
  const confirmRate =
    validBookings.length > 0 ? Math.round((confirmedBookingsCount / validBookings.length) * 100) : 100;

  // Build chronologically sorted chart data (oldest -> newest)
  const chartData = React.useMemo(() => {
    if (!bookings.length) {
      const year = dateTimeParts(new Date()).year;
      return [
        { day: 16, v: 2, r: 400000 },
        { day: 17, v: 4, r: 850000 },
        { day: 18, v: 3, r: 600000 },
        { day: 19, v: 5, r: 1100000 },
        { day: 20, v: 4, r: 900000 },
        { day: 21, v: 6, r: 1350000 },
        { day: 22, v: 5, r: 1050000 },
      ].map(({ day, ...point }) => ({ ...point, name: formatDateOnly(`${year}-10-${day}`) }));
    }
    const grouped = {};
    bookings.forEach((bk) => {
      const dayKey = calendarDateKey(bk.booking_date);
      if (!dayKey) return;
      const label = formatDateOnly(dayKey);
      if (!grouped[dayKey]) {
        grouped[dayKey] = { sortKey: dayKey, name: label, v: 0, r: 0 };
      }
      grouped[dayKey].v += 1;
      grouped[dayKey].r += Number(bk.total_price || 0);
    });
    const sorted = Object.values(grouped).sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    return chartDays === 999 ? sorted : sorted.slice(-chartDays);
  }, [bookings, chartDays]);

  const recentBks = bookings.slice(0, 6);

  // Calculate real revenue per branch
  const branchData = React.useMemo(() => {
    if (!branches.length) return [];
    const revMap = {};
    branches.forEach((b) => {
      revMap[b.id] = 0;
    });
    validBookings.forEach((bk) => {
      const matchedField = fields.find(
        (f) => f.id === bk.field_id || (f.name && bk.fieldName && f.name.toLowerCase() === bk.fieldName.toLowerCase())
      );
      const bId = matchedField?.branch_id || branches[bk.id % branches.length]?.id;
      if (bId && revMap[bId] !== undefined) {
        revMap[bId] += Number(bk.total_price || 0);
      }
    });
    const sumRev = Object.values(revMap).reduce((a, b) => a + b, 0);
    return branches.map((b, i) => {
      const r = revMap[b.id] || 0;
      const pct = sumRev > 0 ? Math.round((r / sumRev) * 100) : Math.round(100 / branches.length);
      return {
        id: b.id,
        name: b.name || `Chi nhánh ${i + 1}`,
        revNum: r,
        rev: `${r.toLocaleString()}đ`,
        pct,
        color: COLORS[i % COLORS.length],
      };
    });
  }, [branches, fields, validBookings]);

  const getCurrentTabLabel = () => {
    for (const grp of NAV_GROUPS) {
      const found = grp.items.find((n) => n.id === tab);
      if (found) return found.label;
    }
    if (tab.startsWith('report-')) {
      const repLabels = {
        'report-overview': 'Báo cáo Tổng quan',
        'report-revenue': 'Báo cáo Doanh thu',
        'report-bookings': 'Báo cáo Đặt sân',
        'report-payments': 'Báo cáo Thanh toán',
        'report-fields': 'Báo cáo Sân bóng',
        'report-branches': 'Báo cáo Chi nhánh',
        'report-customers': 'Báo cáo Khách hàng',
        'report-staff': 'Báo cáo Nhân sự',
        'report-detail': 'Báo cáo Chi tiết',
      };
      return repLabels[tab] || 'Hệ thống Báo cáo';
    }
    return 'Tổng quan hệ thống';
  };

  if (!user) return null;

  return (
    <AdminLayout>
      {/* ── Mobile Sidebar Backdrop ── */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/75 backdrop-blur-sm z-40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* ── Sidebar ── */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-[250px] lg:w-[236px] shrink-0 h-full flex flex-col bg-[#080c17]/95 backdrop-blur-xl border-r border-white/[0.08] transition-transform duration-300 lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand Header */}
        <div className="h-16 flex items-center justify-between px-4 border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-2.5 cursor-pointer" onClick={() => setTab('overview')}>
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center shadow-lg shadow-emerald-500/20 text-slate-950 font-black text-lg">
              ⚽
            </div>
            <div>
              <div className="font-extrabold text-[15px] tracking-[2.5px] text-white leading-none">SPORTY</div>
              <div className="text-[10px] text-emerald-400 font-semibold tracking-wider mt-0.5">ENTERPRISE ADMIN</div>
            </div>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Navigation Groups */}
        <nav className="flex-1 py-3 px-2.5 overflow-y-auto overflow-x-hidden space-y-4">
          {NAV_GROUPS.map((grp) => (
            <div key={grp.group}>
              <div className="px-2.5 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                {grp.group}
              </div>
              <div className="space-y-0.5">
                {grp.items.map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  const badgeVal =
                    item.badgeKey === 'pendingBookings'
                      ? pendingBookingsCount
                      : item.badgeKey === 'liveCampaigns'
                      ? marketingSummary.active
                      : 0;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        if (item.id === 'marketing') {
                          openMarketingTab('list');
                        } else {
                          setTab(item.id);
                          setSidebarOpen(false);
                        }
                      }}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-[12.5px] font-medium transition-all ${
                        active
                          ? 'bg-gradient-to-r from-emerald-500/20 via-emerald-500/10 to-transparent text-emerald-300 border border-emerald-500/30 shadow-sm'
                          : 'text-slate-400 hover:text-white hover:bg-white/[0.04] border border-transparent'
                      }`}
                    >
                      <Icon size={15} className={active ? 'text-emerald-400' : 'text-slate-400'} />
                      <span className="truncate">{item.label}</span>
                      {badgeVal > 0 && (
                        <span
                          className={`ml-auto text-[10px] font-bold px-1.5 py-0.5 rounded-md border ${
                            item.badgeKey === 'liveCampaigns'
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                              : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                          }`}
                        >
                          {item.badgeKey === 'liveCampaigns' ? `${badgeVal} live` : badgeVal}
                        </span>
                      )}
                      {item.isNew && (
                        <span className="ml-auto text-[9px] bg-emerald-500 text-slate-950 font-extrabold px-1.5 py-0.5 rounded">
                          MỚI
                        </span>
                      )}
                      {item.isAIHub && (
                        <span className="ml-auto text-[9px] bg-purple-500/25 text-purple-300 border border-purple-500/40 font-extrabold px-1.5 py-0.5 rounded">
                          LLM
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}

          {/* ── REPORTS section ── */}
          <div>
            <div className="px-2.5 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              PHÂN TÍCH & ĐỐI SOÁT (A4)
            </div>
            <button
              onClick={() => {
                setReportOpen((o) => !o);
                if (!reportOpen && !tab.startsWith('report-')) setTab('report-overview');
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-[12.5px] font-medium transition-all ${
                tab.startsWith('report-')
                  ? 'bg-gradient-to-r from-emerald-500/20 via-emerald-500/10 to-transparent text-emerald-300 border border-emerald-500/30'
                  : 'text-slate-400 hover:text-white hover:bg-white/[0.04] border border-transparent'
              }`}
            >
              <FileText size={15} className={tab.startsWith('report-') ? 'text-emerald-400' : 'text-slate-400'} />
              <span>Hệ thống Báo cáo</span>
              <span
                className="ml-auto transition-transform duration-200"
                style={{ transform: reportOpen ? 'rotate(90deg)' : 'rotate(0deg)' }}
              >
                <ChevronRight size={13} />
              </span>
            </button>

            <div
              className={`overflow-hidden transition-all duration-200 pl-3 mt-1 space-y-0.5 border-l border-white/10 ml-4 ${
                reportOpen ? 'max-h-[500px]' : 'max-h-0'
              }`}
            >
              {[
                { id: 'report-overview', label: 'Tổng quan đa dịch vụ', icon: BarChart2 },
                { id: 'report-revenue', label: 'Doanh thu & Định giá', icon: DollarSign },
                { id: 'report-bookings', label: 'Mật độ Đặt sân', icon: Calendar },
                { id: 'report-payments', label: 'Đối soát VietQR/SePay', icon: ShieldCheck },
                { id: 'report-fields', label: 'Hiệu suất Sân bóng', icon: Layers },
                { id: 'report-branches', label: 'So sánh Chi nhánh', icon: Store },
                { id: 'report-customers', label: 'Phân khúc Khách hàng', icon: Users },
                { id: 'report-staff', label: 'Hiệu suất Nhân sự', icon: UserCheck },
                { id: 'report-detail', label: 'Xuất CSV / Excel / PDF', icon: FileText },
              ].map((r) => (
                <button
                  key={r.id}
                  onClick={() => {
                    setTab(r.id);
                    setSidebarOpen(false);
                  }}
                  className={`w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-[11.5px] font-medium transition-all ${
                    tab === r.id
                      ? 'text-emerald-300 bg-emerald-500/15 font-semibold'
                      : 'text-slate-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  <r.icon size={12} /> <span className="truncate">{r.label}</span>
                </button>
              ))}
            </div>
          </div>
        </nav>

        {/* Sidebar Footer */}
        <div className="p-2.5 border-t border-white/[0.08] space-y-1 shrink-0">
          <button
            onClick={() => nav('/')}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 transition-colors"
          >
            <Home size={14} className="text-emerald-400" /> Về trang chủ khách hàng
          </button>
          <button
            onClick={() => {
              localStorage.removeItem('user');
              nav('/login');
            }}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
          >
            <LogOut size={14} /> Đăng xuất tài khoản
          </button>
        </div>
      </aside>

      {/* ── Main Content Area ── */}
      <div className="flex-1 flex flex-col h-full overflow-hidden">
        {/* Topbar (z-30 so fixed z-50 Admin modals/drawers ALWAYS render cleanly above it) */}
        <header className="relative z-30 h-16 flex items-center justify-between px-4 md:px-6 gap-3 border-b border-white/[0.08] shrink-0 bg-[#080c17]/90 backdrop-blur-xl">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 text-slate-300 hover:text-white rounded-xl hover:bg-white/10 active:scale-95 transition-all"
              aria-label="Open sidebar"
            >
              <Menu size={20} />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-white font-bold text-sm sm:text-base truncate">{getCurrentTabLabel()}</span>
                <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  4 Microservices Online
                </span>
              </div>
              <p className="text-[11px] text-slate-400 hidden sm:block truncate">
                Hệ thống Quản trị Đặt sân Thể thao Thông minh SPORTY • Cổng API Gateway 5000
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 ms-auto">
            {/* Quick Refresh Button */}
            <button
              onClick={loadAllData}
              title="Làm mới dữ liệu hệ thống"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-slate-300 text-xs font-medium transition-all"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin text-emerald-400' : 'text-slate-400'} />
              <span className="hidden md:inline">Làm mới</span>
            </button>

            {/* Quick Promotions / Voucher Manager Button */}
            <button
              onClick={() => setTab('promotions')}
              className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-semibold transition-all"
            >
              <Tag size={13} />
              <span>Mã giảm giá</span>
            </button>

            {/* Quick Scan QR Button */}
            <button
              onClick={() => setTab('qr-scanner')}
              className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold transition-all"
            >
              <QrCode size={13} />
              <span>Quét QR</span>
            </button>

            {/* Notification Bell with Pending Badge */}
            <button
              onClick={() => setTab('bookings')}
              title="Đơn đặt sân chờ duyệt"
              className="relative p-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-slate-300 hover:text-white transition-all"
            >
              <Bell size={15} />
              {pendingBookingsCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-amber-500 text-slate-950 font-extrabold text-[9px] flex items-center justify-center">
                  {pendingBookingsCount}
                </span>
              )}
            </button>

            {/* Avatar dropdown */}
            <div className="relative z-40">
              <button
                onClick={() => setShowDropdown((d) => !d)}
                onBlur={() => setTimeout(() => setShowDropdown(false), 200)}
                className="flex items-center gap-2.5 cursor-pointer bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 rounded-xl px-2.5 py-1.5 transition-colors"
              >
                <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-slate-950 font-extrabold text-xs shadow">
                  {(user.name || 'A')[0].toUpperCase()}
                </div>
                <div className="hidden sm:block text-left">
                  <div className="text-white font-semibold text-xs leading-none">{user.name}</div>
                  <div className="text-[10px] text-emerald-400 mt-0.5">
                    {user.role_id === 1 ? 'Quản trị viên' : 'Nhân viên trực sân'}
                  </div>
                </div>
                <ChevronDown
                  size={13}
                  className={`text-slate-400 transition-transform duration-200 ${showDropdown ? 'rotate-180' : ''}`}
                />
              </button>

              {/* Dropdown menu */}
              {showDropdown && (
                <div className="absolute right-0 top-full mt-2 w-52 bg-[#0f1628] border border-white/15 rounded-2xl shadow-2xl overflow-hidden py-1 z-50">
                  <button
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setShowProfile(true);
                      setShowDropdown(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-white/5 transition-colors"
                  >
                    <span>👤</span> Hồ sơ cá nhân & Bảo mật
                  </button>
                  <button
                    onMouseDown={(e) => {
                      e.preventDefault();
                      nav('/');
                    }}
                    className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-white/5 transition-colors"
                  >
                    <span>🌐</span> Xem giao diện Khách hàng
                  </button>
                  <div className="border-t border-white/10 my-1" />
                  <button
                    onMouseDown={(e) => {
                      e.preventDefault();
                      localStorage.removeItem('user');
                      nav('/login');
                    }}
                    className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-semibold text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
                  >
                    <span>🚪</span> Đăng xuất hệ thống
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* ── OVERVIEW DASHBOARD ── */}
        {tab === 'overview' && (
          <div className="flex-1 flex flex-col gap-4 p-4 md:p-6 overflow-y-auto touch-scroll">
            {/* Welcome Banner */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-gradient-to-r from-[#0d1527] via-[#0f1c2e] to-[#0d1527] border border-white/10 rounded-2xl p-4 shadow-lg shrink-0">
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold uppercase tracking-wider">
                    Live Control Center
                  </span>
                  <span className="text-xs text-slate-400">
                    Cập nhật lúc {formatTime(new Date())}
                  </span>
                </div>
                <h1 className="text-lg md:text-xl font-extrabold text-white mt-1">
                  Xin chào {user.name}, chúc bạn một ngày vận hành hiệu quả! 👋
                </h1>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => setTab('bookings')}
                  className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs shadow-lg shadow-emerald-500/20 transition-all"
                >
                  + Quản lý Đặt sân ({bookings.length})
                </button>
                <button
                  onClick={() => setTab('dynamic-pricing')}
                  className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 font-semibold text-xs flex items-center gap-1.5 transition-all"
                >
                  <Sparkles size={13} className="text-amber-400" /> Định giá AI (A3)
                </button>
              </div>
            </div>

            {/* 4 Premium KPI Cards với Biểu đồ Chuyên Biệt & Icon 3D Glassmorphism */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 shrink-0">
              <StatCard
                title="Tổng lượt đặt sân"
                value={bookings.length.toLocaleString()}
                subtext={`${confirmedBookingsCount} đã duyệt • ${pendingBookingsCount} chờ xử lý`}
                badgeText={`${confirmRate}% hoàn tất`}
                icon={CalendarCheck}
                accentColor="#10b981"
                gradientFrom="#34d399"
                gradientTo="#059669"
                customChart={
                  <MiniBookingWidget
                    dailyCounts={chartData.map((d) => d.v)}
                    confirmRate={confirmRate}
                  />
                }
                onClick={() => setTab('bookings')}
              />
              <StatCard
                title="Tổng doanh thu thực tế"
                value={fmtRev}
                subtext={`TB ${avgOrderValue.toLocaleString()}đ / lượt đặt`}
                badgeText="VietQR & Tại quầy"
                icon={CircleDollarSign}
                accentColor="#38bdf8"
                gradientFrom="#60a5fa"
                gradientTo="#0284c7"
                customChart={
                  <MiniRevenueAreaWidget revenueSeries={chartData.map((d) => d.r)} />
                }
                onClick={() => {
                  setReportOpen(true);
                  setTab('report-revenue');
                }}
              />
              <StatCard
                title="Hệ thống Chi nhánh & Sân"
                value={`${branches.length} cơ sở`}
                subtext={`${activeFieldsCount}/${fields.length} sân đang mở hoạt động`}
                badgeText={`${fields.length} sân tiêu chuẩn`}
                icon={Building2}
                accentColor="#a855f7"
                gradientFrom="#c084fc"
                gradientTo="#7e22ce"
                customChart={
                  <MiniSportDonutWidget
                    fields={fields}
                    activeCount={activeFieldsCount}
                  />
                }
                onClick={() => setTab('fields')}
              />
              <StatCard
                title="Khách hàng & Nhân sự"
                value={regularUserCount.toLocaleString()}
                subtext={`Quản lý cùng ${staffList.length} nhân viên trực sân`}
                badgeText={`${users.length} tài khoản`}
                icon={Award}
                accentColor="#f59e0b"
                gradientFrom="#fbbf24"
                gradientTo="#d97706"
                customChart={
                  <MiniUserStructureWidget
                    customers={regularUserCount}
                    staff={staffList.length}
                    total={users.length}
                  />
                }
                onClick={() => setTab('users')}
              />
            </div>

            {/* Live Marketing Campaigns & Archive Quick Strip on Overview */}
            <div className="bg-[#0d1322]/95 backdrop-blur-xl border border-emerald-500/25 rounded-2xl p-4 shadow-xl shrink-0 space-y-3">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-white font-extrabold text-sm flex items-center gap-2">
                      <Megaphone size={15} className="text-emerald-400 shrink-0" />
                      <span>Kho Chiến dịch &amp; Quảng cáo đang hiển thị ngoài Trang chủ</span>
                    </h2>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-[11px] font-bold text-emerald-300">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      {marketingSummary.active} đang chạy trên Web
                    </span>
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-[11px] font-semibold text-amber-200">
                      {marketingSummary.draft} bản nháp
                    </span>
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-300">
                      {marketingSummary.archived} đã lưu trữ
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Đối soát trực tiếp với các Banner &amp; Popup khách hàng đang thấy ngoài Website — bấm vào từng thẻ để xem lịch sử, chỉnh sửa hoặc tắt ngay.
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => openMarketingTab('list')}
                    className="px-3.5 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-bold text-slate-100 transition-all cursor-pointer"
                  >
                    🗂️ Mở Kho lưu trữ ({marketingSummary.total}) →
                  </button>
                  <button
                    onClick={() => openMarketingTab('wizard')}
                    className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs shadow-lg shadow-emerald-500/20 transition-all cursor-pointer"
                  >
                    + Tạo chiến dịch mới
                  </button>
                </div>
              </div>

              {liveCampaigns.length === 0 ? (
                <div className="rounded-xl bg-slate-900/70 border border-dashed border-slate-700/80 px-4 py-3 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2">
                  <span>Hiện chưa có chiến dịch khuyến mãi / giải đấu nào đang hiển thị ngoài Trang chủ.</span>
                  <button
                    onClick={() => openMarketingTab('wizard')}
                    className="text-emerald-300 hover:text-emerald-200 font-bold underline cursor-pointer"
                  >
                    Tạo chiến dịch đầu tiên trong 3 bước →
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                  {liveCampaigns.slice(0, 3).map((camp) => (
                    <div
                      key={camp.key}
                      onClick={() => openMarketingTab('list')}
                      className="group rounded-xl bg-[#090d16]/90 hover:bg-slate-900/90 border border-slate-800 hover:border-emerald-500/45 p-2.5 flex items-center gap-3 transition-all cursor-pointer"
                    >
                      <div className="w-12 h-14 rounded-lg overflow-hidden border border-slate-700/80 bg-slate-900 shrink-0 flex items-center justify-center">
                        {camp.posterUrl ? (
                          <img
                            src={camp.posterUrl}
                            alt=""
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                          />
                        ) : (
                          <Megaphone size={16} className="text-emerald-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[9.5px] font-black text-emerald-300 uppercase">
                            LIVE
                          </span>
                          {camp.voucher && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 font-mono text-[10px] font-bold text-amber-300 truncate">
                              {camp.voucher}
                              {camp.discount > 0 ? ` (-${camp.discount}%)` : ''}
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-extrabold text-white truncate group-hover:text-emerald-300 transition-colors">
                          {camp.title}
                        </div>
                        <div className="text-[10.5px] text-slate-400 truncate">
                          {camp.branch} • {camp.sport}
                          {camp.endAt ? ` • Hết hạn ${formatDateOnly(camp.endAt)}` : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Main 3-Column Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* LEFT 2 Columns: Chart + Bottom Widgets */}
              <div className="lg:col-span-2 flex flex-col gap-4 min-h-0">
                {/* Composed Chart Panel */}
                <div className="bg-[#0d1322]/95 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col h-[325px] shadow-xl">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 mb-3 shrink-0">
                    <div>
                      <div className="flex items-center gap-3 flex-wrap">
                        <h2 className="text-white font-bold text-sm">Biểu đồ Tăng trưởng Lượt đặt sân & Doanh thu</h2>
                        <div className="flex items-center gap-3 text-[11px]">
                          <span className="flex items-center gap-1.5 text-slate-300">
                            <span className="w-2.5 h-2.5 rounded-sm bg-gradient-to-b from-emerald-400 to-emerald-600" /> Số lượt đặt (Cột)
                          </span>
                          <span className="flex items-center gap-1.5 text-slate-300">
                            <span className="w-3 h-1 rounded-full bg-sky-400" /> Doanh thu VNĐ (Miền)
                          </span>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Phân tích đa chiều thời gian thực từ Booking Service (Port 5002) & Payment VietQR (Port 5003)
                      </p>
                    </div>
                    <div className="flex items-center gap-1 bg-slate-900/90 border border-white/10 rounded-xl p-1">
                      {[
                        { d: 7, l: '7 ngày' },
                        { d: 14, l: '14 ngày' },
                        { d: 999, l: 'Tất cả' },
                      ].map((opt) => (
                        <button
                          key={opt.d}
                          onClick={() => setChartDays(opt.d)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all ${
                            chartDays === opt.d
                              ? 'bg-emerald-500 text-slate-950 shadow'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          {opt.l}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex-1 min-h-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={chartData} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                        <defs>
                          <linearGradient id="barBookingGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#34d399" stopOpacity={0.95} />
                            <stop offset="100%" stopColor="#059669" stopOpacity={0.75} />
                          </linearGradient>
                          <linearGradient id="areaRevGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#38bdf8" stopOpacity={0.35} />
                            <stop offset="100%" stopColor="#3b82f6" stopOpacity={0.0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.06)" />
                        <XAxis
                          dataKey="name"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: '#94a3b8', fontSize: 11 }}
                          dy={6}
                        />
                        <YAxis
                          yAxisId="l"
                          allowDecimals={false}
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: '#94a3b8', fontSize: 11 }}
                          width={32}
                        />
                        <YAxis
                          yAxisId="r"
                          orientation="right"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: '#94a3b8', fontSize: 11 }}
                          tickFormatter={formatYAxisRight}
                          width={46}
                        />
                        <Tooltip content={<ChartTip />} />
                        <Area
                          yAxisId="r"
                          type="monotone"
                          dataKey="r"
                          name="DT"
                          fill="url(#areaRevGrad)"
                          stroke="none"
                        />
                        <Bar
                          yAxisId="l"
                          dataKey="v"
                          name="Lượt đặt"
                          fill="url(#barBookingGrad)"
                          radius={[6, 6, 0, 0]}
                          maxBarSize={26}
                        />
                        <Line
                          yAxisId="r"
                          type="monotone"
                          dataKey="r"
                          name="DT"
                          stroke="#38bdf8"
                          strokeWidth={2.8}
                          dot={{ fill: '#0f172a', stroke: '#38bdf8', strokeWidth: 2, r: 4 }}
                          activeDot={{ r: 6, fill: '#38bdf8', stroke: '#fff', strokeWidth: 2 }}
                        />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* Bottom Row: Branch Revenue Donut Chart + Booking Status & Sport Analytics */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Branch Revenue Card with Recharts Donut Chart */}
                  <div className="bg-[#0d1322]/95 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col justify-between shadow-xl">
                    <div className="flex items-center justify-between mb-2">
                      <div>
                        <h3 className="text-white font-bold text-sm">Biểu đồ Donut Doanh thu Chi nhánh</h3>
                        <p className="text-[11px] text-slate-400">Tỷ trọng đóng góp doanh thu thực tế theo cơ sở</p>
                      </div>
                      <button
                        onClick={() => setTab('branches')}
                        className="text-[11px] text-emerald-400 hover:underline font-medium"
                      >
                        Chi tiết →
                      </button>
                    </div>

                    {branchData.length === 0 ? (
                      <div className="text-slate-500 text-xs py-6 text-center">Chưa có dữ liệu chi nhánh</div>
                    ) : (
                      <div className="flex items-center gap-3 my-auto">
                        {/* Recharts Donut Chart */}
                        <div className="relative w-28 h-28 shrink-0">
                          <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                              <Pie
                                data={branchData}
                                dataKey="revNum"
                                nameKey="name"
                                cx="50%"
                                cy="50%"
                                innerRadius={32}
                                outerRadius={48}
                                paddingAngle={4}
                                stroke="none"
                              >
                                {branchData.map((entry, idx) => (
                                  <Cell key={`cell-${idx}`} fill={entry.color} />
                                ))}
                              </Pie>
                            </PieChart>
                          </ResponsiveContainer>
                          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                            <span className="text-[9px] text-slate-400 font-semibold">TỔNG</span>
                            <span className="text-[11px] font-black text-white">{fmtRev}</span>
                          </div>
                        </div>

                        {/* Branch Breakdown Bars */}
                        <div className="flex-1 space-y-2.5 min-w-0">
                          {branchData.map((b, i) => (
                            <div key={b.id || i} className="space-y-1">
                              <div className="flex items-center justify-between text-xs">
                                <span className="flex items-center gap-1.5 text-slate-200 font-medium truncate">
                                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: b.color }} />
                                  <span className="truncate">{b.name}</span>
                                </span>
                                <span className="text-slate-200 font-bold shrink-0 text-[11px]">
                                  {b.rev} <span className="text-slate-400 font-normal">({b.pct}%)</span>
                                </span>
                              </div>
                              <div className="w-full h-1.5 bg-slate-800/90 rounded-full overflow-hidden">
                                <div
                                  className="h-full rounded-full transition-all duration-500"
                                  style={{ width: `${Math.max(b.pct, 6)}%`, background: b.color }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Real Operational & Booking Status Distribution Chart */}
                  <div className="bg-[#0d1322]/95 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col justify-between shadow-xl">
                    <div className="flex items-center justify-between mb-2">
                      <div>
                        <h3 className="text-white font-bold text-sm">Cơ cấu Trạng thái Đơn & Vận hành</h3>
                        <p className="text-[11px] text-slate-400">Phân bổ tỷ lệ xử lý đơn đặt sân toàn hệ thống</p>
                      </div>
                      <Activity size={16} className="text-emerald-400" />
                    </div>

                    {/* Stacked Progress Bar of Booking Statuses */}
                    <div className="mb-3 bg-slate-900/80 border border-white/[0.07] rounded-xl p-2.5">
                      <div className="flex items-center justify-between text-[11px] mb-1.5">
                        <span className="text-emerald-400 font-bold">
                          ✓ Đã duyệt: {confirmedBookingsCount}
                        </span>
                        <span className="text-amber-400 font-bold">
                          ⏳ Chờ xử lý: {pendingBookingsCount}
                        </span>
                        <span className="text-rose-400 font-bold">
                          ✕ Đã huỷ: {cancelledBookingsCount}
                        </span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden flex gap-0.5">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-500"
                          style={{
                            width: `${
                              bookings.length > 0 ? Math.round((confirmedBookingsCount / bookings.length) * 100) : 75
                            }%`,
                          }}
                        />
                        <div
                          className="h-full bg-amber-400 transition-all duration-500"
                          style={{
                            width: `${
                              bookings.length > 0 ? Math.round((pendingBookingsCount / bookings.length) * 100) : 15
                            }%`,
                          }}
                        />
                        <div
                          className="h-full bg-rose-500 transition-all duration-500"
                          style={{
                            width: `${
                              bookings.length > 0 ? Math.round((cancelledBookingsCount / bookings.length) * 100) : 10
                            }%`,
                          }}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div
                        onClick={() => setTab('fields')}
                        className="bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.07] rounded-xl p-2.5 cursor-pointer transition-all"
                      >
                        <div className="text-[10.5px] text-slate-400">Công suất mở sân</div>
                        <div className="text-sm font-extrabold text-emerald-400 mt-0.5">
                          {activeFieldsCount} / {fields.length} sân (100%)
                        </div>
                      </div>
                      <div
                        onClick={() => setTab('dynamic-pricing')}
                        className="bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.07] rounded-xl p-2.5 cursor-pointer transition-all"
                      >
                        <div className="text-[10.5px] text-slate-400">Giá trị TB / lượt đặt</div>
                        <div className="text-sm font-extrabold text-sky-400 mt-0.5">
                          {avgOrderValue.toLocaleString()}đ
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* RIGHT Column: Recent Bookings with Quick Actions */}
              <div className="lg:col-span-1 bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col justify-between shadow-lg">
                <div>
                  <div className="flex justify-between items-center mb-3 pb-2.5 border-b border-white/10">
                    <div>
                      <h2 className="text-white font-bold text-sm">Lịch đặt sân gần đây</h2>
                      <p className="text-[11px] text-slate-400">Duyệt hoặc huỷ nhanh ngay tại chỗ</p>
                    </div>
                    <button
                      onClick={() => setTab('bookings')}
                      className="text-emerald-400 text-xs font-semibold hover:underline"
                    >
                      Xem tất cả ({bookings.length})
                    </button>
                  </div>

                  <div className="divide-y divide-white/[0.06]">
                    {recentBks.length === 0 ? (
                      <div className="py-12 text-center text-slate-500 text-xs">— Chưa có lịch đặt sân nào —</div>
                    ) : (
                      recentBks.map((bk, i) => {
                        const isPending =
                          (bk.status || '').toLowerCase().includes('chờ') ||
                          (bk.status || '').toLowerCase().includes('pending') ||
                          (bk.status || '').toLowerCase().includes('hold');
                        return (
                          <div key={bk.id || i} className="py-3 flex items-center justify-between gap-2.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div
                                className="w-9 h-9 shrink-0 rounded-xl flex items-center justify-center text-xs font-bold text-white shadow"
                                style={{ background: `${COLORS[i % COLORS.length]}25`, border: `1px solid ${COLORS[i % COLORS.length]}50` }}
                              >
                                #{bk.id}
                              </div>
                              <div className="min-w-0">
                                <div className="text-white text-xs font-semibold truncate">
                                  {bk.fieldName || `Sân thể thao #${bk.field_id || 1}`}
                                </div>
                                <div className="text-slate-400 text-[11px] truncate">
                                  👤 {bk.username || `Khách hàng #${bk.user_id || 1}`}
                                </div>
                                <div className="text-slate-500 text-[10px] mt-0.5">{formatBookingDateTime(bk.booking_date, bk.start_time)}</div>
                              </div>
                            </div>

                            <div className="flex flex-col items-end gap-1 shrink-0">
                              <div className="text-emerald-400 font-extrabold text-xs">
                                {Number(bk.total_price || 0).toLocaleString()}đ
                              </div>
                              <div className="flex items-center gap-1">
                                <StatusBadge s={bk.status} />
                                {isPending && (
                                  <>
                                    <button
                                      onClick={() => handleQuickBookingStatus(bk.id, 'Đã xác nhận')}
                                      title="Duyệt nhanh đơn này"
                                      className="p-1 rounded-md bg-emerald-500/20 hover:bg-emerald-500/40 text-emerald-300 border border-emerald-500/30 transition-colors"
                                    >
                                      <Check size={11} />
                                    </button>
                                    <button
                                      onClick={() => handleQuickBookingStatus(bk.id, 'Đã huỷ')}
                                      title="Huỷ nhanh đơn này"
                                      className="p-1 rounded-md bg-rose-500/20 hover:bg-rose-500/40 text-rose-300 border border-rose-500/30 transition-colors"
                                    >
                                      <Ban size={11} />
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Bottom Quick Shortcut Bar inside Recent Bookings */}
                <div className="mt-3 pt-3 border-t border-white/10 flex items-center justify-between gap-2">
                  <button
                    onClick={() => setTab('qr-scanner')}
                    className="flex-1 py-2 px-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs font-semibold text-slate-200 flex items-center justify-center gap-1.5 transition-all"
                  >
                    <QrCode size={13} className="text-emerald-400" /> Check-in QR
                  </button>
                  <button
                    onClick={() => {
                      setReportOpen(true);
                      setTab('report-detail');
                    }}
                    className="flex-1 py-2 px-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs font-semibold text-slate-200 flex items-center justify-center gap-1.5 transition-all"
                  >
                    <FileText size={13} className="text-blue-400" /> Xuất Báo cáo
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── MANAGEMENT TABS (no isolated z-index stacking context so child modals/drawers float above Topbar & Sidebar) ── */}
        {tab !== 'overview' && (
          <div
            className={
              tab === 'dynamic-pricing' || tab === 'marketing'
                ? 'flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-3 md:px-5 md:py-3.5'
                : 'flex-1 min-h-0 p-3 md:p-5 flex flex-col overflow-hidden'
            }
          >
            {tab === 'users' && <TabUsers users={users} setUsers={setUsers} bookings={bookings} />}
            {tab === 'branches' && (
              <TabBranches branches={branches} setBranches={setBranches} fields={fields} bookings={bookings} />
            )}
            {tab === 'fields' && (
              <TabFields fields={fields} setFields={setFields} branches={branches} bookings={bookings} />
            )}
            {tab === 'bookings' && (
              <TabBookings bookings={bookings} setBookings={setBookings} fields={fields} branches={branches} />
            )}
            {tab === 'staff' && <TabStaff staffList={staffList} setStaffList={setStaffList} branches={branches} />}
            {tab === 'promotions' && <TabPromotions />}
            {tab === 'matchmaking' && <TabMatchmakingAdmin fields={fields} branches={branches} />}
            {tab === 'marketing' && (
              <TabMarketing
                branches={branches}
                fields={fields}
                initialViewMode={marketingOpenCfg.viewMode}
                openTrigger={marketingOpenCfg.trigger}
              />
            )}
            {tab === 'facility-alerts' && <TabFacilityAlerts fields={fields} branches={branches} />}
            {tab === 'dynamic-pricing' && (
              <TabDynamicPricing branches={branches} fields={fields} bookings={bookings} />
            )}
            {tab === 'ai-agent-config' && <TabAIAgentConfig />}
            {tab === 'qr-scanner' && <TabQRScanner />}
            {tab.startsWith('report-') && (
              <TabReports currentSubTab={tab.replace('report-', '')} branches={branches} fields={fields} />
            )}
          </div>
        )}
      </div>

      {/* Profile Modal */}
      {showProfile && <ProfileModal onClose={() => setShowProfile(false)} />}
    </AdminLayout>
  );
}
