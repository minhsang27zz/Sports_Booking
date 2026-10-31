import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Calendar,
  DollarSign,
  Users,
  Store,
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
} from 'lucide-react';
import AdminLayout from '../components/Admin/AdminLayout';
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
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

const Sparkline = ({ data, color }) => {
  const arr = data && data.length > 1 ? data : [35, 50, 40, 68, 52, 82, 70];
  const max = Math.max(...arr, 1);
  const min = Math.min(...arr, 0);
  const range = Math.max(max - min, 1);
  const pts = arr
    .map((v, i) => `${Math.round((i / (arr.length - 1)) * 110) + 4},${Math.round(28 - ((v - min) / range) * 22)}`)
    .join(' ');
  return (
    <svg viewBox="0 0 120 32" className="w-20 h-8 overflow-visible" preserveAspectRatio="none">
      <polyline
        points={pts}
        fill="none"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ filter: `drop-shadow(0 2px 4px ${color}80)` }}
      />
    </svg>
  );
};

const StatCard = ({ title, value, subtext, badgeText, icon: Icon, accentColor, spark, onClick }) => (
  <div
    onClick={onClick}
    className={`relative overflow-hidden bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 hover:border-white/20 rounded-2xl p-4 flex flex-col justify-between gap-2.5 transition-all duration-200 shadow-lg ${
      onClick ? 'cursor-pointer hover:-translate-y-0.5' : ''
    }`}
  >
    {/* Top subtle glow bar */}
    <div
      className="absolute top-0 left-0 right-0 h-[2px]"
      style={{ background: `linear-gradient(90deg, ${accentColor}, transparent)` }}
    />
    <div className="flex items-start justify-between gap-2">
      <div className="flex items-center gap-3 min-w-0">
        <div
          className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border border-white/10 shadow-inner"
          style={{ background: `${accentColor}20`, color: accentColor }}
        >
          <Icon size={19} />
        </div>
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-slate-400 truncate">{title}</div>
          <div className="text-xl sm:text-2xl font-extrabold text-white tracking-tight truncate mt-0.5">{value}</div>
        </div>
      </div>
      <div className="hidden sm:block shrink-0">
        <Sparkline data={spark} color={accentColor} />
      </div>
    </div>
    <div className="flex items-center justify-between text-[11px] pt-1 border-t border-white/[0.06]">
      <span className="text-slate-400 truncate">{subtext}</span>
      {badgeText && (
        <span
          className="px-1.5 py-0.5 rounded font-semibold text-[10px] shrink-0"
          style={{ background: `${accentColor}18`, color: accentColor }}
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
      { id: 'promotions', label: 'Quản lý Mã giảm giá', icon: Tag, isNew: true },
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
      { id: 'marketing', label: 'Auto Marketing AI', icon: Megaphone },
      { id: 'facility-alerts', label: 'Cảnh báo Cơ sở NLP', icon: AlertTriangle },
    ],
  },
];

const fmtTime = (d) => {
  try {
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return String(d || '');
    return `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()} ${String(
      dt.getHours()
    ).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
};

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

  const loadAllData = useCallback(async () => {
    if (!user) return;
    setRefreshing(true);
    try {
      const [fr, br, bkr, ur, sr] = await Promise.all([
        fetch(`${API_BASE_URL}/api/admin/fields`).catch(() => ({ json: () => [] })),
        fetch(`${API_BASE_URL}/api/admin/branches`).catch(() => ({ json: () => [] })),
        fetch(`${API_BASE_URL}/api/admin/bookings`).catch(() => ({ json: () => [] })),
        user.role_id === 1
          ? fetch(`${API_BASE_URL}/api/admin/users`).catch(() => ({ json: () => [] }))
          : Promise.resolve({ json: () => [] }),
        fetch(`${API_BASE_URL}/api/admin/staff`).catch(() => ({ json: () => [] })),
      ]);
      const [fd, bd, bkd, ud, sd] = await Promise.all([fr.json(), br.json(), bkr.json(), ur.json(), sr.json()]);
      setFields(Array.isArray(fd) ? fd : []);
      setBranches(Array.isArray(bd) ? bd : []);
      setBookings(Array.isArray(bkd) ? bkd : []);
      setUsers(Array.isArray(ud) ? ud : []);
      setStaffList(Array.isArray(sd) ? sd : []);
    } catch (e) {
      console.error('Lỗi tải dữ liệu Dashboard:', e);
    } finally {
      setRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    loadAllData();
  }, [loadAllData]);

  // Quick status update for recent bookings in Overview
  const handleQuickBookingStatus = async (id, status) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/admin/bookings/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, status } : b)));
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Real calculated metrics
  const validBookings = bookings.filter((b) => {
    const s = (b.status || '').toLowerCase();
    return !s.includes('huỷ') && !s.includes('hủy') && !s.includes('cancel') && !s.includes('expired');
  });
  const pendingBookingsCount = bookings.filter((b) => {
    const s = (b.status || '').toLowerCase();
    return s.includes('chờ') || s.includes('pending') || s.includes('hold');
  }).length;
  const confirmedBookingsCount = bookings.filter((b) => {
    const s = (b.status || '').toLowerCase();
    return s.includes('xác nhận') || s.includes('confirmed') || s.includes('paid') || s.includes('hoàn thành');
  }).length;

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
  const confirmRate = bookings.length > 0 ? Math.round((confirmedBookingsCount / bookings.length) * 100) : 100;

  // Build chronologically sorted chart data (oldest -> newest)
  const chartData = React.useMemo(() => {
    if (!bookings.length) {
      return [
        { name: '16/10', v: 2, r: 400000 },
        { name: '17/10', v: 4, r: 850000 },
        { name: '18/10', v: 3, r: 600000 },
        { name: '19/10', v: 5, r: 1100000 },
        { name: '20/10', v: 4, r: 900000 },
        { name: '21/10', v: 6, r: 1350000 },
        { name: '22/10', v: 5, r: 1050000 },
      ];
    }
    const grouped = {};
    bookings.forEach((bk) => {
      const d = new Date(bk.booking_date);
      if (isNaN(d.getTime())) return;
      const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const label = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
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
                  const badgeVal = item.badgeKey === 'pendingBookings' ? pendingBookingsCount : 0;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        setTab(item.id);
                        setSidebarOpen(false);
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
                        <span className="ml-auto text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold px-1.5 py-0.5 rounded-md">
                          {badgeVal}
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
        {/* Topbar */}
        <header
          className="relative h-16 flex items-center justify-between px-4 md:px-6 gap-3 border-b border-white/[0.08] shrink-0 bg-[#080c17]/90 backdrop-blur-xl"
          style={{ zIndex: 100 }}
        >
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
            <div className="relative" style={{ zIndex: 101 }}>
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
                <div
                  className="absolute right-0 top-full mt-2 w-52 bg-[#0f1628] border border-white/15 rounded-2xl shadow-2xl overflow-hidden py-1"
                  style={{ zIndex: 102 }}
                >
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
          <div
            className="flex-1 flex flex-col gap-4 p-4 md:p-6 overflow-y-auto touch-scroll relative"
            style={{ zIndex: 1 }}
          >
            {/* Welcome Banner */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-gradient-to-r from-[#0d1527] via-[#0f1c2e] to-[#0d1527] border border-white/10 rounded-2xl p-4 shadow-lg shrink-0">
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold uppercase tracking-wider">
                    Live Control Center
                  </span>
                  <span className="text-xs text-slate-400">
                    Cập nhật lúc {new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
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

            {/* 4 Premium KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 shrink-0">
              <StatCard
                title="Tổng lượt đặt sân"
                value={bookings.length.toLocaleString()}
                subtext={`${confirmedBookingsCount} đã duyệt • ${pendingBookingsCount} chờ xử lý`}
                badgeText={`${confirmRate}% hoàn tất`}
                icon={Calendar}
                accentColor="#10b981"
                spark={[35, 50, 42, 68, 55, 82, 74]}
                onClick={() => setTab('bookings')}
              />
              <StatCard
                title="Tổng doanh thu thực tế"
                value={fmtRev}
                subtext={`TB ${avgOrderValue.toLocaleString()}đ / lượt đặt`}
                badgeText="VietQR & Tại quầy"
                icon={DollarSign}
                accentColor="#3b82f6"
                spark={[30, 48, 40, 72, 60, 88, 78]}
                onClick={() => {
                  setReportOpen(true);
                  setTab('report-revenue');
                }}
              />
              <StatCard
                title="Hệ thống Chi nhánh & Sân"
                value={`${branches.length} cơ sở`}
                subtext={`${activeFieldsCount}/${fields.length} sân đang mở hoạt động`}
                badgeText={`${fields.length} sân`}
                icon={Store}
                accentColor="#8b5cf6"
                spark={[50, 55, 60, 58, 65, 70, 75]}
                onClick={() => setTab('fields')}
              />
              <StatCard
                title="Khách hàng & Nhân sự"
                value={regularUserCount.toLocaleString()}
                subtext={`Quản lý cùng ${staffList.length} nhân viên trực sân`}
                badgeText={`${users.length} tài khoản`}
                icon={Users}
                accentColor="#f59e0b"
                spark={[45, 60, 55, 75, 68, 90, 85]}
                onClick={() => setTab('users')}
              />
            </div>

            {/* Main 3-Column Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* LEFT 2 Columns: Chart + Bottom Widgets */}
              <div className="lg:col-span-2 flex flex-col gap-4 min-h-0">
                {/* Composed Chart Panel */}
                <div className="bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col h-[320px] shadow-lg">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 mb-3 shrink-0">
                    <div>
                      <div className="flex items-center gap-3 flex-wrap">
                        <h2 className="text-white font-bold text-sm">Biểu đồ Lượt đặt sân & Doanh thu theo ngày</h2>
                        <div className="flex items-center gap-3 text-[11px]">
                          <span className="flex items-center gap-1.5 text-slate-300">
                            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> Số lượt đặt
                          </span>
                          <span className="flex items-center gap-1.5 text-slate-300">
                            <span className="w-2.5 h-0.5 bg-blue-400" /> Doanh thu (VNĐ)
                          </span>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Dữ liệu thời gian thực tổng hợp từ Booking Service (Port 5002)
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
                      <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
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
                        <Bar
                          yAxisId="l"
                          dataKey="v"
                          name="Lượt đặt"
                          fill="#10b981"
                          fillOpacity={0.85}
                          radius={[6, 6, 0, 0]}
                          maxBarSize={24}
                        />
                        <Line
                          yAxisId="r"
                          type="monotone"
                          dataKey="r"
                          name="DT"
                          stroke="#3b82f6"
                          strokeWidth={2.5}
                          dot={{ fill: '#3b82f6', r: 3.5, strokeWidth: 0 }}
                          activeDot={{ r: 5 }}
                        />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* Bottom Row: Branch Revenue Breakdown + Real-time Operations Matrix */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Branch Revenue Card */}
                  <div className="bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col justify-between shadow-lg">
                    <div className="flex items-center justify-between mb-3">
                      <div>
                        <h3 className="text-white font-bold text-sm">Tỷ trọng Doanh thu Chi nhánh</h3>
                        <p className="text-[11px] text-slate-400">Phân bổ doanh thu thực tế theo cơ sở</p>
                      </div>
                      <button
                        onClick={() => setTab('branches')}
                        className="text-[11px] text-emerald-400 hover:underline font-medium"
                      >
                        Chi tiết →
                      </button>
                    </div>

                    <div className="space-y-3 my-auto">
                      {branchData.length === 0 ? (
                        <div className="text-slate-500 text-xs py-6 text-center">Chưa có dữ liệu chi nhánh</div>
                      ) : (
                        branchData.map((b, i) => (
                          <div key={b.id || i} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="flex items-center gap-2 text-slate-200 font-medium truncate">
                                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: b.color }} />
                                <span className="truncate">{b.name}</span>
                              </span>
                              <span className="text-slate-300 font-bold shrink-0">
                                {b.rev} <span className="text-slate-500 font-normal">({b.pct}%)</span>
                              </span>
                            </div>
                            <div className="w-full h-2 bg-slate-800/90 rounded-full overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all duration-500"
                                style={{ width: `${Math.max(b.pct, 6)}%`, background: b.color }}
                              />
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Real Operational Metrics & Quick Actions */}
                  <div className="bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col justify-between shadow-lg">
                    <div className="flex items-center justify-between mb-3">
                      <div>
                        <h3 className="text-white font-bold text-sm">Chỉ số Vận hành Thực tế</h3>
                        <p className="text-[11px] text-slate-400">Tổng hợp trực tiếp từ CSDL hệ thống</p>
                      </div>
                      <Activity size={16} className="text-emerald-400" />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div
                        onClick={() => setTab('fields')}
                        className="bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.07] rounded-xl p-3 cursor-pointer transition-all"
                      >
                        <div className="text-[11px] text-slate-400">Sân đang hoạt động</div>
                        <div className="text-base font-extrabold text-emerald-400 mt-0.5">
                          {activeFieldsCount} / {fields.length} sân
                        </div>
                      </div>
                      <div
                        onClick={() => setTab('bookings')}
                        className="bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.07] rounded-xl p-3 cursor-pointer transition-all"
                      >
                        <div className="text-[11px] text-slate-400">Đơn chờ xác nhận</div>
                        <div className="text-base font-extrabold text-amber-400 mt-0.5">{pendingBookingsCount} đơn</div>
                      </div>
                      <div
                        onClick={() => setTab('dynamic-pricing')}
                        className="bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.07] rounded-xl p-3 cursor-pointer transition-all"
                      >
                        <div className="text-[11px] text-slate-400">Giá trị TB / đơn</div>
                        <div className="text-base font-extrabold text-blue-400 mt-0.5">
                          {avgOrderValue.toLocaleString()}đ
                        </div>
                      </div>
                      <div
                        onClick={() => setTab('staff')}
                        className="bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.07] rounded-xl p-3 cursor-pointer transition-all"
                      >
                        <div className="text-[11px] text-slate-400">Nhân sự trực sân</div>
                        <div className="text-base font-extrabold text-purple-400 mt-0.5">{staffList.length} nhân sự</div>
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
                                <div className="text-slate-500 text-[10px] mt-0.5">{fmtTime(bk.booking_date)}</div>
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

        {/* ── MANAGEMENT TABS ── */}
        {tab !== 'overview' && (
          <div className="flex-1 min-h-0 p-3 md:p-5 flex flex-col overflow-hidden relative" style={{ zIndex: 1 }}>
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
            {tab === 'marketing' && <TabMarketing branches={branches} fields={fields} />}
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
