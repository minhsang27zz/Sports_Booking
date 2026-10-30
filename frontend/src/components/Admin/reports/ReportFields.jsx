import React from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

export default function ReportFields({ data }) {
  const { data: list = [] } = data;
  const fmtCurrency = (val) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val || 0);

  const active = list.filter(f => f.status === 'active').length;
  const maintenance = list.filter(f => f.status === 'maintenance').length;
  
  // Sort by revenue descending for chart
  const chartData = [...list].sort((a, b) => b.total_revenue - a.total_revenue).slice(0, 10);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-4">
          <div className="text-gray-400 text-xs mb-1">Tổng số sân</div>
          <div className="text-white text-2xl font-bold">{list.length}</div>
        </div>
        <div className="bg-[#2ecc71]/10 border border-[#2ecc71]/20 rounded-xl p-4">
          <div className="text-[#2ecc71] text-xs mb-1">Đang hoạt động</div>
          <div className="text-[#2ecc71] text-2xl font-bold">{active}</div>
        </div>
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-4">
          <div className="text-amber-500 text-xs mb-1">Bảo trì</div>
          <div className="text-amber-500 text-2xl font-bold">{maintenance}</div>
        </div>
        <div className="bg-black/30 border border-white/10 rounded-xl p-4">
          <div className="text-gray-400 text-xs mb-1">Sân doanh thu cao nhất</div>
          <div className="text-[#3399ff] text-[15px] font-bold mt-1 truncate">{chartData[0]?.name || '-'}</div>
        </div>
      </div>

      <div className="bg-black/30 border border-white/10 rounded-xl p-4 h-[300px] flex flex-col">
        <h3 className="text-white text-sm font-semibold mb-4">Top sân bóng theo doanh thu</h3>
        <div className="flex-1 min-h-0">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} layout="vertical" margin={{ top: 0, right: 30, left: 60, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke="rgba(255,255,255,0.05)" />
              <XAxis type="number" tickFormatter={v => `${(v/1000000).toFixed(1)}M`} tick={{ fill: '#6b7280', fontSize: 11 }} />
              <YAxis type="category" dataKey="name" tick={{ fill: '#6b7280', fontSize: 11 }} axisLine={false} tickLine={false} />
              <Tooltip formatter={(value) => fmtCurrency(value)} contentStyle={{ backgroundColor: '#1a1d27', borderColor: 'rgba(255,255,255,0.1)' }} itemStyle={{ color: '#fff' }} />
              <Bar dataKey="total_revenue" name="Doanh thu" fill="#2ecc71" radius={[0, 4, 4, 0]} barSize={20} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="bg-black/30 border border-white/10 rounded-xl p-4 flex flex-col">
        <h3 className="text-white text-sm font-semibold mb-4">Hiệu suất từng sân</h3>
        <div className="overflow-auto rounded-lg border border-white/5 touch-scroll">
          <table className="w-full text-left text-[13px] text-gray-300" style={{ minWidth: '650px' }}>
            <thead className="bg-[#1a1d27] text-[11px] uppercase text-gray-500 font-semibold">
              <tr>
                <th className="px-4 py-3">Tên sân</th>
                <th className="px-4 py-3">Loại sân</th>
                <th className="px-4 py-3">Chi nhánh</th>
                <th className="px-4 py-3 text-right">Lượt đặt</th>
                <th className="px-4 py-3 text-right">Doanh thu</th>
                <th className="px-4 py-3 text-center">Trạng thái</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {list.map(r => (
                <tr key={r.id} className="hover:bg-white/5">
                  <td className="px-4 py-3 font-medium text-white">{r.name}</td>
                  <td className="px-4 py-3">{r.type}</td>
                  <td className="px-4 py-3 text-gray-400">{r.branch}</td>
                  <td className="px-4 py-3 text-right font-bold text-[#3399ff]">{r.total_bookings}</td>
                  <td className="px-4 py-3 text-right font-bold text-[#2ecc71]">{fmtCurrency(r.total_revenue)}</td>
                  <td className="px-4 py-3 text-center">
                    <span className={`px-2 py-1 rounded text-[10px] font-bold ${r.status==='active'?'bg-[#2ecc71]/10 text-[#2ecc71]': r.status==='maintenance'?'bg-amber-500/10 text-amber-500':'bg-rose-500/10 text-rose-500'}`}>
                      {r.status === 'active' ? 'Hoạt động' : r.status === 'maintenance' ? 'Bảo trì' : r.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
