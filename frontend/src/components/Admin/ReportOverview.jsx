import React, { useMemo } from 'react';
import * as XLSX from 'xlsx';
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis,
  CartesianGrid, Tooltip, BarChart, PieChart, Pie, Cell, Legend
} from 'recharts';
import { TrendingUp, Calendar, XCircle, LayoutGrid, Download } from 'lucide-react';

const COLORS = ['#2ecc71', '#3399ff', '#8b5cf6', '#f97316', '#f43f5e'];

const fmtM = v => {
  if (v >= 1000000) return `${(v / 1000000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(0)}K`;
  return String(v);
};

const Tip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[#1a1d27] border border-white/10 rounded-lg p-2.5 text-[11px] shadow-xl">
      <p className="text-gray-400 mb-1">{label}</p>
      {payload.map((p, i) => (
        <p key={i} style={{ color: p.color }} className="font-semibold m-0">
          {p.name}: {p.name.includes('Doanh') ? `${fmtM(p.value)}đ` : p.value}
        </p>
      ))}
    </div>
  );
};

export default function ReportOverview({ bookings, branches, fields }) {
  // ── Thống kê ──
  const totalRev = bookings.reduce((s, b) => s + Number(b.total_price || 0), 0);
  const totalBookings = bookings.length;
  const cancelledCount = bookings.filter(b => {
    const v = (b.status || b.booking_status || '').toLowerCase();
    return v.includes('huỷ') || v.includes('cancel');
  }).length;
  const cancelRate = totalBookings > 0 ? ((cancelledCount / totalBookings) * 100).toFixed(1) : 0;
  const activeFields = fields.filter(f => f.status === 'active').length;

  // ── Biểu đồ theo ngày ──
  const chartByDay = useMemo(() => {
    const map = {};
    bookings.forEach(bk => {
      const d = new Date(bk.booking_date);
      if (isNaN(d)) return;
      // Key dùng để sort: timestamp (ms)
      const ts = d.setHours(0, 0, 0, 0);
      const label = `${String(new Date(ts).getDate()).padStart(2,'0')}/${String(new Date(ts).getMonth()+1).padStart(2,'0')}`;
      if (!map[ts]) map[ts] = { name: label, luot: 0, doanhthu: 0, _ts: ts };
      map[ts].luot += 1;
      map[ts].doanhthu += Number(bk.total_price || 0);
    });
    // Sort tăng dần theo ngày thật, lấy 10 ngày gần nhất
    return Object.values(map)
      .sort((a, b) => a._ts - b._ts)
      .slice(-10);
  }, [bookings]);

  // ── Biểu đồ theo chi nhánh ──
  const chartByBranch = useMemo(() => {
    const map = {};
    branches.forEach(b => { map[b.id] = { name: b.name.replace('SPORTY ', ''), doanhthu: 0, luot: 0 }; });
    bookings.forEach(bk => {
      const field = fields.find(f => f.id === bk.field_id);
      const branchId = field?.branch_id;
      if (branchId && map[branchId]) {
        map[branchId].doanhthu += Number(bk.total_price || 0);
        map[branchId].luot += 1;
      }
    });
    return Object.values(map);
  }, [bookings, branches, fields]);

  // ── Xuất Excel ──
  const exportExcel = () => {
    const rows = [
      ['Báo cáo tổng quan - SPORTY'],
      [],
      ['Tổng doanh thu', totalRev + 'đ'],
      ['Tổng lượt đặt', totalBookings],
      ['Tỷ lệ huỷ', cancelRate + '%'],
      ['Sân hoạt động', activeFields],
      [],
      ['Ngày', 'Lượt đặt', 'Doanh thu (đ)'],
      ...chartByDay.map(r => [r.name, r.luot, r.doanhthu]),
      [],
      ['Chi nhánh', 'Lượt đặt', 'Doanh thu (đ)'],
      ...chartByBranch.map(r => [r.name, r.luot, r.doanhthu]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'TongQuan');
    XLSX.writeFile(wb, 'bao-cao-tong-quan.xlsx');
  };

  const stats = [
    { icon: TrendingUp, label: 'Tổng doanh thu', val: totalRev >= 1000000 ? `${(totalRev/1000000).toFixed(1)}Mđ` : `${totalRev.toLocaleString()}đ`, color: '#3399ff', bg: 'bg-[#3399ff]/15' },
    { icon: Calendar,   label: 'Tổng lượt đặt', val: totalBookings.toString(), color: '#2ecc71', bg: 'bg-[#2ecc71]/15' },
    { icon: XCircle,    label: 'Tỷ lệ huỷ', val: `${cancelRate}%`, sub: `${cancelledCount} lượt`, color: '#f43f5e', bg: 'bg-[#f43f5e]/15' },
    { icon: LayoutGrid, label: 'Sân hoạt động', val: `${activeFields}`, sub: `/ ${fields.length} sân`, color: '#8b5cf6', bg: 'bg-[#8b5cf6]/15' },
  ];

  return (
    <div className="flex flex-col gap-3 h-full overflow-hidden">

      {/* ── Header ── */}
      <div className="flex items-center justify-between shrink-0">
        <div>
          <h2 className="text-white font-bold text-lg leading-tight">Báo cáo tổng quan</h2>
          <p className="text-gray-500 text-[11px] mt-0.5">Thống kê hoạt động toàn hệ thống</p>
        </div>
        <button onClick={exportExcel}
          className="flex items-center gap-1.5 bg-[#2ecc71]/10 hover:bg-[#2ecc71]/20 border border-[#2ecc71]/30 text-[#2ecc71] text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors">
          <Download size={13} /> Xuất Excel
        </button>
      </div>

      {/* ── 4 Stat Cards ── */}
      <div className="grid grid-cols-4 gap-3 shrink-0">
        {stats.map(({ icon: Icon, label, val, sub, color, bg }) => (
          <div key={label} className={`${bg} border border-white/10 rounded-xl px-3 py-2.5 flex items-center gap-3`}>
            <div className="w-9 h-9 rounded-full flex items-center justify-center shrink-0" style={{ background: `${color}20` }}>
              <Icon size={16} style={{ color }} />
            </div>
            <div className="min-w-0">
              <p className="text-gray-400 text-[10px] leading-none mb-0.5 truncate">{label}</p>
              <p className="text-white font-bold text-[18px] leading-tight">{val}</p>
              {sub && <p className="text-gray-500 text-[10px] leading-none mt-0.5">{sub}</p>}
            </div>
          </div>
        ))}
      </div>

      {/* ── 2 Charts row ── */}
      <div className="flex gap-3 flex-1 min-h-0">

        {/* LEFT: Doanh thu & Lượt đặt theo ngày */}
        <div className="flex-1 bg-black/30 border border-white/10 rounded-xl p-3 flex flex-col min-w-0">
          <div className="flex items-center gap-3 mb-1.5 shrink-0">
            <p className="text-white font-semibold text-[12px]">Doanh thu & Lượt đặt theo ngày</p>
            <div className="flex items-center gap-2 text-[10px] text-gray-500 ml-auto">
              <span className="w-2 h-2 rounded-full bg-[#2ecc71] inline-block" />Lượt đặt
              <span className="w-2 h-2 rounded-full bg-[#3399ff] inline-block ml-1" />Doanh thu
            </div>
          </div>
          {chartByDay.length === 0
            ? <div className="flex-1 flex items-center justify-center text-gray-600 text-xs">Chưa có dữ liệu</div>
            : (
              <div className="flex-1 min-h-0">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartByDay} margin={{ top: 4, right: 44, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                    <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 9 }} />
                    <YAxis yAxisId="l" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 9 }} width={22} />
                    <YAxis yAxisId="r" orientation="right" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 9 }} tickFormatter={fmtM} width={34} />
                    <Tooltip content={<Tip />} />
                    <Bar yAxisId="l" dataKey="luot" name="Lượt đặt" fill="#2ecc71" fillOpacity={0.85} radius={[2,2,0,0]} maxBarSize={14} />
                    <Line yAxisId="r" type="monotone" dataKey="doanhthu" name="Doanh thu" stroke="#3399ff" strokeWidth={2} dot={{ fill: '#3399ff', r: 2, strokeWidth: 0 }} activeDot={{ r: 3.5 }} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )
          }
        </div>

        {/* RIGHT: Doanh thu theo chi nhánh */}
        <div className="w-[340px] shrink-0 bg-black/30 border border-white/10 rounded-xl p-3 flex flex-col">
          <p className="text-white font-semibold text-[12px] mb-1.5 shrink-0">Theo chi nhánh</p>
          {chartByBranch.length === 0
            ? <div className="flex-1 flex items-center justify-center text-gray-600 text-xs">Chưa có dữ liệu</div>
            : (
              <div className="flex flex-col gap-2 flex-1 min-h-0">
                {/* Bar chart chiều ngang */}
                <div className="flex-1 min-h-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartByBranch} layout="vertical" margin={{ top: 2, right: 40, left: 4, bottom: 2 }}>
                      <CartesianGrid horizontal={false} stroke="rgba(255,255,255,0.05)" />
                      <XAxis type="number" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 9 }} tickFormatter={fmtM} />
                      <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#9ca3af', fontSize: 9 }} width={60} />
                      <Tooltip content={<Tip />} />
                      <Bar dataKey="doanhthu" name="Doanh thu" radius={[0,4,4,0]} maxBarSize={20}>
                        {chartByBranch.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} fillOpacity={0.85} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {/* Mini legend + tỉ lệ */}
                <div className="shrink-0 border-t border-white/5 pt-2 flex flex-col gap-1">
                  {chartByBranch.map((b, i) => {
                    const total = chartByBranch.reduce((s, x) => s + x.doanhthu, 0);
                    const pct = total > 0 ? Math.round((b.doanhthu / total) * 100) : 0;
                    return (
                      <div key={b.name} className="flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: COLORS[i % COLORS.length] }} />
                        <span className="text-gray-400 text-[10px] truncate flex-1">{b.name}</span>
                        <span className="text-white text-[10px] font-semibold">{pct}%</span>
                        <span className="text-gray-500 text-[10px]">{fmtM(b.doanhthu)}đ</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )
          }
        </div>
      </div>
    </div>
  );
}
