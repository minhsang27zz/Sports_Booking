import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Calendar, DollarSign, Users, Store, Bell, Moon, Mail, LogOut, ChevronDown, ChevronRight, BarChart2, FileText, Menu, X } from 'lucide-react';
import AdminLayout from '../components/Admin/AdminLayout';
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import TabUsers from '../components/Admin/TabUsers';
import TabBranches from '../components/Admin/TabBranches';
import TabFields from '../components/Admin/TabFields';
import TabBookings from '../components/Admin/TabBookings';
import TabStaff from '../components/Admin/TabStaff';
import TabReports from '../components/Admin/TabReports';
import TabMarketing from '../components/Admin/TabMarketing';
import TabFacilityAlerts from '../components/Admin/TabFacilityAlerts';
import TabDynamicPricing from '../components/Admin/TabDynamicPricing';
import TabQRScanner from '../components/Admin/TabQRScanner';
import ProfileModal from '../components/Admin/ProfileModal';
import { API_BASE_URL } from '../utils/apiConfig';

const COLORS = ['#2ecc71', '#3399ff', '#8b5cf6', '#f97316', '#f43f5e'];

const StatusBadge = ({ s }) => {
  const v = (s || '').toLowerCase();
  if (v.includes('chờ') || v.includes('pending')) return <span className="text-[9px] font-bold px-1.5 py-0.5 rounded border text-amber-400 bg-amber-400/10 border-amber-400/20 whitespace-nowrap">Chờ XN</span>;
  if (v.includes('huỷ') || v.includes('cancel')) return <span className="text-[9px] font-bold px-1.5 py-0.5 rounded border text-rose-400 bg-rose-400/10 border-rose-400/20 whitespace-nowrap">Đã huỷ</span>;
  return <span className="text-[9px] font-bold px-1.5 py-0.5 rounded border text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20 whitespace-nowrap">Đã XN</span>;
};

const Sparkline = ({ data, color }) => {
  const pts = (data || [40, 55, 30, 70, 50, 80, 60]).map((v, i) => `${i * 20},${28 - v * 0.26}`).join(' ');
  return (
    <svg viewBox="0 0 120 30" className="w-20 h-7" preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ filter: `drop-shadow(0 1px 3px ${color}60)` }} />
    </svg>
  );
};

const StatCard = ({ title, value, pct, pos, icon: Icon, iconBg, color, spark }) => (
  <div className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl px-3 sm:px-4 py-3 flex flex-col gap-2 flex-1 min-w-0">
    <div className="flex items-center justify-between gap-1">
      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
        <div className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center shrink-0 ${iconBg}`}>
          <Icon size={16} className="text-white" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[10px] text-gray-400 leading-none mb-1 truncate">{title}</div>
          <div className="text-[15px] sm:text-[18px] font-bold text-white leading-tight truncate">{value}</div>
        </div>
      </div>
      <div className="hidden sm:block shrink-0">
        <Sparkline data={spark} color={color} />
      </div>
    </div>
    {pct != null && (
      <div className="text-[10px] text-gray-500">
        <span className={pos ? 'text-emerald-400' : 'text-rose-400'}>{pos ? '↑' : '↓'} {pct}%</span> so với tháng trước
      </div>
    )}
  </div>
);

const ChartTip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[#1a1d27] border border-white/10 rounded-lg p-2.5 text-[11px] shadow-xl">
      <p className="text-gray-400 mb-1">{label}</p>
      {payload.map((p, i) => (
        <p key={i} style={{ color: p.color }} className="font-semibold">
          {p.name}: {p.name === 'DT' ? `${(p.value / 1000000).toFixed(1)}M` : p.value}
        </p>
      ))}
    </div>
  );
};

const DEMO_CHART = [
  { name: '01/05', v: 0, r: 0 }, { name: '06/05', v: 0, r: 0 },
  { name: '11/05', v: 0, r: 0 }, { name: '16/05', v: 0, r: 0 },
  { name: '21/05', v: 0, r: 0 }, { name: '26/05', v: 0, r: 0 },
  { name: '31/05', v: 0, r: 0 },
];

const NAV = [
  { id: 'overview', label: 'Dashboard', emoji: '⊞' },
  { id: 'users', label: 'Người dùng', emoji: '👤' },
  { id: 'branches', label: 'Chi nhánh', emoji: '📍' },
  { id: 'fields', label: 'Sân bóng', emoji: '🏟️' },
  { id: 'bookings', label: 'Đặt sân', emoji: '📅' },
  { id: 'staff', label: 'Nhân sự', emoji: '🧑‍💼' },
  { id: 'marketing', label: 'Auto Marketing AI', emoji: '📢' },
  { id: 'facility-alerts', label: 'Cơ sở & Đánh giá', emoji: '🚨' },
  { id: 'dynamic-pricing', label: 'Dự báo & Định giá', emoji: '📈' },
  { id: 'qr-scanner', label: 'Quét QR Check-in', emoji: '📱' },
];

const fmtTime = d => {
  try {
    const dt = new Date(d);
    return `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  } catch { return ''; }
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

  useEffect(() => {
    const u = localStorage.getItem('user');
    if (!u) { nav('/login'); return; }
    try {
      const p = JSON.parse(u);
      if (!p?.name || (p.role_id !== 1 && p.role_id !== 2)) { localStorage.removeItem('user'); nav('/login'); return; }
      setUser(p);
    } catch { localStorage.removeItem('user'); nav('/login'); }
  }, [nav]);

  useEffect(() => {
    if (!user) return;
    const load = async () => {
      try {
        const [fr, br, bkr, ur, sr] = await Promise.all([
          fetch(`${API_BASE_URL}/api/admin/fields`),
          fetch(`${API_BASE_URL}/api/admin/branches`),
          fetch(`${API_BASE_URL}/api/admin/bookings`),
          user.role_id === 1 ? fetch(`${API_BASE_URL}/api/admin/users`).catch(() => ({ json: () => [] })) : Promise.resolve({ json: () => [] }),
          fetch(`${API_BASE_URL}/api/admin/staff`).catch(() => ({ json: () => [] })),
        ]);
        const [fd, bd, bkd, ud, sd] = await Promise.all([fr.json(), br.json(), bkr.json(), ur.json(), sr.json()]);
        setFields(Array.isArray(fd) ? fd : []);
        setBranches(Array.isArray(bd) ? bd : []);
        setBookings(Array.isArray(bkd) ? bkd : []);
        setUsers(Array.isArray(ud) ? ud : []);
        setStaffList(Array.isArray(sd) ? sd : []);
      } catch (e) { console.error(e); }
    };
    load();
  }, [user]);

  const totalRev = bookings.reduce((s, b) => s + Number(b.total_price || 0), 0);
  const fmtRev = totalRev >= 1000000 ? `${(totalRev / 1000000).toFixed(1)}Mđ` : totalRev > 0 ? `${totalRev.toLocaleString()}đ` : '0đ';

  // Số lượng user thường (role_id=3)
  const regularUserCount = users.filter(u => u.role_id === 3).length;

  const chartData = bookings.length > 0
    ? Object.values(bookings.reduce((acc, bk) => {
      const d = new Date(bk.booking_date);
      const k = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!acc[k]) acc[k] = { name: k, v: 0, r: 0 };
      acc[k].v += 1; acc[k].r += Number(bk.total_price || 0);
      return acc;
    }, {})).slice(-7)
    : DEMO_CHART;

  const recentBks = bookings.slice(0, 5);
  const branchData = branches.map((b, i) => ({
    name: b.name || `Chi nhánh ${String.fromCharCode(65 + i)}`,
    pct: branches.length > 0 ? Math.round(100 / branches.length) : 0,
    rev: ''
  }));

  const getCurrentTabLabel = () => {
    const found = NAV.find(n => n.id === tab);
    if (found) return `${found.emoji} ${found.label}`;
    if (tab.startsWith('report-')) {
      const repLabels = {
        'report-overview': '📊 Báo cáo Tổng quan',
        'report-revenue': '💰 Báo cáo Doanh thu',
        'report-bookings': '📅 Báo cáo Đặt sân',
        'report-payments': '💳 Báo cáo Thanh toán',
        'report-fields': '🏟️ Báo cáo Sân',
        'report-branches': '📍 Báo cáo Chi nhánh',
        'report-customers': '👥 Báo cáo Khách hàng',
        'report-staff': '🧑‍💼 Báo cáo Nhân sự',
        'report-detail': '📑 Báo cáo Chi tiết'
      };
      return repLabels[tab] || '📊 Báo cáo';
    }
    return 'Dashboard';
  };

  if (!user) return null;

  return (
    <AdminLayout>
      {/* ── Mobile Sidebar Backdrop ── */}
      {sidebarOpen && (
        <div 
          className="fixed inset-0 bg-black/70 backdrop-blur-sm z-40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* ── Sidebar ── */}
      <aside className={`fixed inset-y-0 left-0 z-50 w-[260px] sm:w-[240px] lg:w-[200px] shrink-0 h-full flex flex-col bg-[#0a0e18]/95 backdrop-blur-md border-r border-white/5 transition-transform duration-300 lg:static lg:translate-x-0 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="h-14 flex items-center justify-between px-4 border-b border-white/5 shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-lg">⚽</span>
            <span className="font-bold text-[16px] tracking-[3px] text-white">SPORTY</span>
          </div>
          <button onClick={() => setSidebarOpen(false)} className="lg:hidden text-gray-400 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-colors">
            <X size={18} />
          </button>
        </div>
        <nav className="flex-1 py-1 overflow-y-auto overflow-x-hidden touch-scroll">
          {NAV.map(item => (
            <button key={item.id} onClick={() => { setTab(item.id); setSidebarOpen(false); }}
              className={`w-full flex items-center gap-2.5 px-4 py-2.5 text-[12.5px] font-medium transition-all
                ${tab === item.id
                  ? 'bg-gradient-to-r from-[#2ecc71]/20 to-transparent border-l-[3px] border-[#2ecc71] text-white'
                  : 'border-l-[3px] border-transparent text-gray-400 hover:text-white hover:bg-white/5'}`}>
              <span className="text-sm">{item.emoji}</span>
              {item.label}
              {item.isNew && <span className="ml-auto text-[8px] bg-[#2ecc71] text-black font-bold px-1 py-0.5 rounded">NEW</span>}
            </button>
          ))}

          {/* ── REPORTS section ── */}
          <div className="mt-1 px-4 pt-3 pb-1 text-[9px] font-semibold uppercase tracking-widest text-gray-600">REPORTS</div>

          {/* Menu cha: Báo cáo */}
          <button
            onClick={() => { setReportOpen(o => !o); if (!reportOpen) setTab('report-overview'); }}
            className={`w-full flex items-center gap-2.5 px-4 py-2.5 text-[12.5px] font-medium transition-all
              ${ tab.startsWith('report-')
                ? 'bg-gradient-to-r from-[#2ecc71]/20 to-transparent border-l-[3px] border-[#2ecc71] text-white'
                : 'border-l-[3px] border-transparent text-gray-400 hover:text-white hover:bg-white/5'}`}>
            <BarChart2 size={14} className="shrink-0" />
            <span>Báo cáo</span>
            <span className="ml-auto transition-transform duration-200" style={{ transform: reportOpen ? 'rotate(90deg)' : 'rotate(0deg)' }}>
              <ChevronRight size={12} />
            </span>
          </button>

          {/* Submenu */}
          <div className={`overflow-hidden transition-all duration-200 ${reportOpen ? 'max-h-[500px]' : 'max-h-0'}`}>
            {[
              { id: 'report-overview', label: 'Tổng quan', icon: BarChart2 },
              { id: 'report-revenue', label: 'Doanh thu', icon: DollarSign },
              { id: 'report-bookings', label: 'Lượt đặt sân', icon: Calendar },
              { id: 'report-payments', label: 'Thanh toán', icon: FileText },
              { id: 'report-fields', label: 'Sân bóng', icon: Store },
              { id: 'report-branches', label: 'Chi nhánh', icon: Store },
              { id: 'report-customers', label: 'Khách hàng', icon: Users },
              { id: 'report-staff', label: 'Nhân sự', icon: Users },
              { id: 'report-detail', label: 'Báo cáo chi tiết', icon: FileText }
            ].map(r => (
               <button key={r.id} onClick={() => { setTab(r.id); setSidebarOpen(false); }}
                 className={`w-full flex items-center gap-2 pl-10 pr-4 py-2 text-[12px] font-medium transition-all
                   ${tab === r.id
                     ? 'text-[#2ecc71] bg-[#2ecc71]/10 border-l-[3px] border-[#2ecc71]'
                     : 'border-l-[3px] border-transparent text-gray-400 hover:text-white hover:bg-white/5'}`}>
                 <r.icon size={12} /> {r.label}
               </button>
            ))}
          </div>
        </nav>
        <button onClick={() => { localStorage.removeItem('user'); nav('/login'); }}
          className="flex items-center gap-2.5 px-4 py-3 text-[12px] text-gray-400 hover:text-white border-t border-white/5 shrink-0">
          <LogOut size={13} /> Đăng xuất
        </button>
      </aside>

      {/* ── Main ── */}
      <div className="flex-1 flex flex-col h-full overflow-hidden">
        {/* Topbar */}
        <div className="relative h-14 flex items-center justify-between px-3 md:px-5 gap-3 border-b border-white/5 shrink-0 bg-[#0a0e18]" style={{ zIndex: 100 }}>
          <div className="flex items-center gap-2.5">
            <button 
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 text-gray-300 hover:text-white rounded-lg hover:bg-white/10 active:scale-95 transition-all"
              aria-label="Open sidebar"
            >
              <Menu size={20} />
            </button>
            <div className="flex items-center gap-2">
              <span className="lg:hidden text-lg">⚽</span>
              <div className="flex items-center gap-1.5 font-bold text-sm tracking-wider text-white">
                <span className="hidden sm:inline">SPORTY</span>
                <span className="lg:hidden text-gray-500 font-normal">/</span>
                <span className="lg:hidden text-emerald-400 font-medium text-xs sm:text-sm">{getCurrentTabLabel()}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 ms-auto">
            <Bell size={16} className="text-gray-400 cursor-pointer hover:text-white hidden sm:block" />
            <Mail size={16} className="text-gray-400 cursor-pointer hover:text-white hidden sm:block" />
            <Moon size={16} className="text-gray-400 cursor-pointer hover:text-white hidden sm:block" />

            {/* Avatar dropdown */}
            <div className="relative" style={{ zIndex: 101 }}>
              <button
                onClick={() => setShowDropdown(d => !d)}
                onBlur={() => setTimeout(() => setShowDropdown(false), 200)}
                className="flex items-center gap-2 cursor-pointer hover:bg-white/5 rounded-xl px-2 py-1 transition-colors">
                <div className="w-7 h-7 rounded-full bg-[#2ecc71] flex items-center justify-center text-black font-bold text-xs">
                  {(user.name || 'A')[0].toUpperCase()}
                </div>
                <span className="text-white text-sm hidden sm:inline">{user.name}</span>
                <ChevronDown size={12} className={`text-gray-500 transition-transform duration-200 ${showDropdown ? 'rotate-180' : ''}`} />
              </button>

              {/* Dropdown menu */}
              {showDropdown && (
                <div className="absolute right-0 top-full mt-2 w-48 bg-[#0f1523] border border-white/15 rounded-xl shadow-2xl overflow-hidden" style={{ zIndex: 102 }}>
                  <button
                    onMouseDown={(e) => { e.preventDefault(); setShowProfile(true); setShowDropdown(false); }}
                    className="w-full flex items-center gap-2.5 px-4 py-3 text-sm text-gray-300 hover:text-white hover:bg-white/5 transition-colors">
                    <span className="text-base">👤</span> Hồ sơ cá nhân
                  </button>
                  <div className="border-t border-white/10" />
                  <button
                    onMouseDown={(e) => { e.preventDefault(); localStorage.removeItem('user'); nav('/login'); }}
                    className="w-full flex items-center gap-2.5 px-4 py-3 text-sm text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors">
                    <span className="text-base">🚪</span> Đăng xuất
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Dashboard Content */}
        {tab === 'overview' && (
          <div className="flex-1 flex flex-col gap-3 p-3 md:p-4 overflow-y-auto touch-scroll relative" style={{ zIndex: 1 }}>

            {/* Header row */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 shrink-0">
              <div>
                <h1 className="text-[20px] md:text-[22px] font-bold text-white leading-tight">Dashboard</h1>
                <p className="text-gray-400 text-xs mt-0.5">Chào mừng bạn trở lại, {user.name}! 👋</p>
              </div>
              <div className="flex items-center gap-1.5 bg-black/30 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-gray-300 cursor-pointer">
                <Calendar size={12} className="text-gray-400" />
                01/05/2025 - 31/05/2025
                <ChevronDown size={10} className="ml-0.5 text-gray-500" />
              </div>
            </div>

            {/* 4 Stat Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 md:gap-3 shrink-0">
              <StatCard title="Lượt đặt sân" value={bookings.length.toLocaleString()} pct={null} icon={Calendar} iconBg="bg-[#2ecc71]/20" color="#2ecc71" spark={[40, 55, 35, 70, 50, 80, 65]} />
              <StatCard title="Doanh thu" value={fmtRev} pct={null} icon={DollarSign} iconBg="bg-[#3399ff]/20" color="#3399ff" spark={[30, 50, 40, 75, 55, 85, 70]} />
              <StatCard title="Chi nhánh" value={branches.length} pct={null} icon={Store} iconBg="bg-[#8b5cf6]/20" color="#8b5cf6" spark={[50, 45, 60, 40, 65, 50, 55]} />
              <StatCard title="Khách hàng" value={regularUserCount.toLocaleString()} pct={null} icon={Users} iconBg="bg-[#f97316]/20" color="#f97316" spark={[60, 70, 55, 80, 65, 90, 75]} />
            </div>

            {/* 2-col responsive grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">

              {/* LEFT column */}
              <div className="lg:col-span-2 flex flex-col gap-3 min-h-0">
                {/* Chart panel */}
                <div className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-3 md:p-4 flex flex-col h-[280px]">
                  <div className="flex justify-between items-center mb-1 shrink-0">
                    <div className="flex items-center gap-2 md:gap-3 flex-wrap">
                      <h2 className="text-white font-semibold text-[12px]">Thống kê lượt đặt sân</h2>
                      {[{ c: '#2ecc71', l: 'Lượt đặt' }, { c: '#3399ff', l: 'Doanh thu (VNĐ)' }].map(x => (
                        <div key={x.l} className="flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full" style={{ background: x.c }} />
                          <span className="text-gray-400 text-[9px]">{x.l}</span>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center gap-1 bg-[#1a1d27] border border-white/10 rounded px-2 py-0.5 text-[10px] text-gray-300 cursor-pointer">
                      7 ngày qua <ChevronDown size={9} className="ml-1" />
                    </div>
                  </div>
                  <div className="flex-1 min-h-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={chartData} margin={{ top: 5, right: 25, left: -18, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                        <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 10 }} dy={5} />
                        <YAxis yAxisId="l" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 10 }} width={28} />
                        <YAxis yAxisId="r" orientation="right" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 10 }} tickFormatter={v => `${(v / 1000000).toFixed(0)}M`} width={32} />
                        <Tooltip content={<ChartTip />} />
                        <Bar yAxisId="l" dataKey="v" name="Lượt đặt" fill="#2ecc71" fillOpacity={0.85} radius={[2, 2, 0, 0]} maxBarSize={14} />
                        <Line yAxisId="r" type="monotone" dataKey="r" name="DT" stroke="#3399ff" strokeWidth={2} dot={{ fill: '#3399ff', r: 2.5, strokeWidth: 0 }} activeDot={{ r: 4 }} />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* Bottom: Donut + Quick Stats */}
                <div className="flex flex-col sm:flex-row gap-3">
                  <div className="flex-1 bg-black/30 backdrop-blur-md border border-white/10 rounded-xl px-4 py-3 flex flex-col">
                    <h3 className="text-white font-semibold text-[12px] mb-2 shrink-0">Doanh thu theo chi nhánh</h3>
                    <div className="flex items-center gap-4 flex-1 min-h-0">
                      <div className="relative shrink-0 w-[80px] h-[80px]">
                        <div style={{ width: 80, height: 80, borderRadius: '50%', background: 'conic-gradient(#2ecc71 0% 35%,#3399ff 35% 60%,#f97316 60% 82%,#8b5cf6 82% 94%,#f43f5e 94% 100%)' }} />
                        <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', width: 44, height: 44, borderRadius: '50%', background: 'rgba(10,14,24,0.95)' }} />
                      </div>
                      <div className="flex flex-col gap-1 flex-1">
                        {branchData.slice(0, 5).map((b, i) => (
                          <div key={i} className="flex items-center gap-1.5 text-[10px]">
                            <span className="w-2 h-2 rounded-full shrink-0" style={{ background: COLORS[i] }} />
                            <span className="text-gray-300 truncate">{b.name}</span>
                            {b.rev && <span className="text-gray-500 ml-auto pl-1 shrink-0">{b.rev} ({b.pct}%)</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="flex-1 bg-black/30 backdrop-blur-md border border-white/10 rounded-xl px-4 py-3 flex flex-col">
                    <h3 className="text-white font-semibold text-[12px] mb-2 shrink-0">Tổng quan nhanh</h3>
                    <div className="grid grid-cols-2 gap-2 flex-1">
                      {[
                        { emoji: '🏟️', label: 'Sân hoạt động', val: fields.length || 12, color: 'text-[#2ecc71]' },
                        { emoji: '📅', label: 'Đặt sân hôm nay', val: 24, color: 'text-[#3399ff]' },
                        { emoji: '💰', label: 'Doanh thu hôm nay', val: '5,200,000đ', color: 'text-[#f97316]' },
                        { emoji: '👥', label: 'Khách hàng mới', val: 18, color: 'text-[#8b5cf6]' },
                      ].map((s, i) => (
                        <div key={i} className="bg-white/5 rounded-lg px-2.5 py-2 flex items-center gap-2">
                          <span className="text-sm">{s.emoji}</span>
                          <div>
                            <div className="text-gray-500 text-[9px] leading-none mb-0.5">{s.label}</div>
                            <div className={`font-bold text-[13px] ${s.color}`}>{s.val}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* RIGHT column: Recent Bookings */}
              <div className="lg:col-span-1 bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-3 md:p-4 flex flex-col min-h-[300px]">
                <div className="flex justify-between items-center mb-3 shrink-0">
                  <h2 className="text-white font-semibold text-[13px]">Đặt sân gần đây</h2>
                  <span onClick={() => setTab('bookings')} className="text-[#2ecc71] text-[10px] cursor-pointer hover:underline">Xem tất cả</span>
                </div>
                <div className="flex flex-col flex-1 overflow-hidden">
                  {recentBks.length === 0 ? (
                    <div className="flex-1 flex items-center justify-center py-6">
                      <p className="text-gray-500 text-sm">— Chưa có lịch đặt sân —</p>
                    </div>
                  ) : (
                    recentBks.map((bk, i) => (
                      <div key={i} className="flex items-center gap-2.5 py-2.5 border-b border-white/5 last:border-0">
                        <div className="w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-xs" style={{ background: COLORS[i % 4] }}>⚽</div>
                        <div className="flex-1 min-w-0">
                          <div className="text-white text-[11px] font-medium truncate">{bk.fieldName || 'Sân bóng'}</div>
                          <div className="text-gray-500 text-[10px] truncate">{bk.username}</div>
                        </div>
                        <div className="flex flex-col items-end gap-0.5 shrink-0">
                          <div className="text-gray-500 text-[9px]">{fmtTime(bk.booking_date)}</div>
                          <div className="text-[#2ecc71] font-bold text-[10px]">{Number(bk.total_price || 0).toLocaleString()}đ</div>
                          <StatusBadge s={bk.status} />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

            </div>

          </div>
        )}

        {tab !== 'overview' && (
          <div className="flex-1 min-h-0 p-3 md:p-5 flex flex-col overflow-hidden relative" style={{ zIndex: 1 }}>
            {tab === 'users' && <TabUsers users={users} />}
            {tab === 'branches' && <TabBranches branches={branches} setBranches={setBranches} />}
            {tab === 'fields' && <TabFields fields={fields} setFields={setFields} branches={branches} />}
            {tab === 'bookings' && <TabBookings bookings={bookings} setBookings={setBookings} />}
            {tab === 'staff' && <TabStaff staffList={staffList} setStaffList={setStaffList} branches={branches} />}
            {tab === 'marketing' && <TabMarketing />}
            {tab === 'facility-alerts' && <TabFacilityAlerts />}
            {tab === 'dynamic-pricing' && <TabDynamicPricing />}
            {tab === 'qr-scanner' && <TabQRScanner />}
            {tab.startsWith('report-') && <TabReports currentSubTab={tab.replace('report-', '')} branches={branches} fields={fields} />}
          </div>
        )}
      </div>

      {/* Profile Modal */}
      {showProfile && <ProfileModal onClose={() => setShowProfile(false)} />}
    </AdminLayout>
  );
}

