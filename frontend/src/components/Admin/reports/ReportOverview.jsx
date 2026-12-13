import React from 'react';
import { formatDateOnly } from '../../../utils/dateTime';
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
import { DollarSign, Calendar, FileText, CheckCircle, XCircle, Store, Users } from 'lucide-react';

const COLORS = ['#2ecc71', '#3399ff', '#8b5cf6', '#f97316', '#f43f5e'];

const StatCard = ({ title, value, icon: Icon, colorClass, bgClass }) => (
  <div className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-2.5 sm:p-4 flex flex-col justify-between">
    <div className="flex items-center gap-2 sm:gap-3">
      <div className={`w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl flex items-center justify-center shrink-0 ${bgClass}`}>
        <Icon size={16} className={`sm:w-5 sm:h-5 ${colorClass.replace('bg-', 'text-').replace('/20', '')}`} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[10px] sm:text-[11px] text-gray-400 font-medium truncate">{title}</div>
        <div className={`text-sm sm:text-lg lg:text-xl font-bold truncate ${colorClass.replace('bg-', 'text-').replace('/20', '')}`}>{value}</div>
      </div>
    </div>
  </div>
);

export default function ReportOverview({ data }) {
  const { stats = {}, charts = {} } = data || {};
  const revenueByDate = charts?.revenueByDate || [];

  const pieData = [
    { name: 'Đã thanh toán', value: stats.paid_bookings || 0, color: '#2ecc71' },
    { name: 'Chờ thanh toán', value: stats.pending_bookings || 0, color: '#f97316' },
    { name: 'Đã hủy', value: stats.cancelled_bookings || 0, color: '#f43f5e' },
  ];

  const fmtCurrency = (val) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val || 0);

  return (
    <div className="flex flex-col gap-3 sm:gap-4">
      {/* Overview Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 sm:gap-4">
        <StatCard title="Tổng doanh thu" value={fmtCurrency(stats.total_revenue)} icon={DollarSign} bgClass="bg-[#2ecc71]/20" colorClass="text-[#2ecc71]" />
        <StatCard title="Doanh thu hôm nay" value={fmtCurrency(stats.revenue_today)} icon={DollarSign} bgClass="bg-[#3399ff]/20" colorClass="text-[#3399ff]" />
        <StatCard title="Tổng lượt đặt sân" value={stats.total_bookings?.toLocaleString()} icon={Calendar} bgClass="bg-[#8b5cf6]/20" colorClass="text-[#8b5cf6]" />
        <StatCard title="Tỷ lệ hủy đơn" value={`${stats.total_bookings ? ((stats.cancelled_bookings / stats.total_bookings) * 100).toFixed(1) : 0}%`} icon={XCircle} bgClass="bg-[#f43f5e]/20" colorClass="text-[#f43f5e]" />
        
        <StatCard title="Số đơn chờ TT" value={stats.pending_bookings?.toLocaleString()} icon={FileText} bgClass="bg-[#f97316]/20" colorClass="text-[#f97316]" />
        <StatCard title="Khách hàng" value={stats.total_customers?.toLocaleString()} icon={Users} bgClass="bg-white/10" colorClass="text-white" />
        <StatCard title="Sân hoạt động" value={stats.active_fields?.toLocaleString()} icon={CheckCircle} bgClass="bg-[#2ecc71]/20" colorClass="text-[#2ecc71]" />
        <StatCard title="Tổng chi nhánh" value={stats.total_branches?.toLocaleString()} icon={Store} bgClass="bg-[#3399ff]/20" colorClass="text-[#3399ff]" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-4">
        {/* Doanh thu theo ngày */}
        <div className="lg:col-span-2 bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-3 sm:p-4 flex flex-col min-h-[260px] sm:min-h-[320px]">
          <h2 className="text-white font-semibold text-xs sm:text-sm mb-3">Doanh thu & Lượt đặt theo ngày</h2>
          <div className="flex-1 min-h-0">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={revenueByDate} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 10 }} dy={5} tickFormatter={formatDateOnly} />
                <YAxis yAxisId="l" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 10 }} width={30} />
                <YAxis yAxisId="r" orientation="right" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 10 }} width={35} tickFormatter={v => `${(v / 1000000).toFixed(0)}M`} />
                <Tooltip labelFormatter={formatDateOnly} contentStyle={{ backgroundColor: '#1a1d27', borderColor: 'rgba(255,255,255,0.1)', fontSize: '12px' }} itemStyle={{ color: '#fff' }} />
                <Bar yAxisId="l" dataKey="bookings" name="Lượt đặt" fill="#3399ff" radius={[4, 4, 0, 0]} maxBarSize={30} />
                <Line yAxisId="r" type="monotone" dataKey="revenue" name="Doanh thu" stroke="#2ecc71" strokeWidth={3} dot={{ fill: '#2ecc71', r: 3 }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Trạng thái đơn */}
        <div className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-3 sm:p-4 flex flex-col min-h-[240px]">
          <h2 className="text-white font-semibold text-xs sm:text-sm mb-3">Tỷ lệ trạng thái đặt sân</h2>
          <div className="flex-1 min-h-0 min-h-[140px]">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={pieData} cx="50%" cy="50%" innerRadius={45} outerRadius={65} paddingAngle={5} dataKey="value">
                  {pieData.map((entry, index) => <Cell key={`cell-${index}`} fill={entry.color} />)}
                </Pie>
                <Tooltip contentStyle={{ backgroundColor: '#1a1d27', borderColor: 'rgba(255,255,255,0.1)', fontSize: '12px' }} itemStyle={{ color: '#fff' }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="flex flex-col gap-1.5 mt-2">
            {pieData.map(d => (
              <div key={d.name} className="flex items-center justify-between text-[11px] sm:text-xs">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: d.color }} />
                  <span className="text-gray-300">{d.name}</span>
                </div>
                <span className="text-white font-bold">{d.value}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
