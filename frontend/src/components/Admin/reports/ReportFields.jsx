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
    <div className="flex flex-col gap-3 sm:gap-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Tổng số sân</div>
          <div className="text-white text-xl sm:text-2xl font-bold">{list.length}</div>
        </div>
        <div className="bg-[#2ecc71]/10 border border-[#2ecc71]/20 rounded-xl p-3 sm:p-4">
          <div className="text-[#2ecc71] text-[11px] sm:text-xs mb-1">Đang hoạt động</div>
          <div className="text-[#2ecc71] text-xl sm:text-2xl font-bold">{active}</div>
        </div>
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-3 sm:p-4">
          <div className="text-amber-500 text-[11px] sm:text-xs mb-1">Bảo trì</div>
          <div className="text-amber-500 text-xl sm:text-2xl font-bold">{maintenance}</div>
        </div>
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Doanh thu cao nhất</div>
          <div className="text-[#3399ff] text-sm sm:text-base font-bold mt-1 truncate">{chartData[0]?.name || '-'}</div>
        </div>
      </div>

      <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4 h-[240px] sm:h-[300px] flex flex-col">
        <h3 className="text-white text-xs sm:text-sm font-semibold mb-2 sm:mb-4">Top sân bóng theo doanh thu</h3>
        <div className="flex-1 min-h-0">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} layout="vertical" margin={{ top: 0, right: 20, left: 30, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke="rgba(255,255,255,0.05)" />
              <XAxis type="number" tickFormatter={v => `${(v/1000000).toFixed(1)}M`} tick={{ fill: '#6b7280', fontSize: 10 }} />
              <YAxis type="category" dataKey="name" tick={{ fill: '#6b7280', fontSize: 10 }} axisLine={false} tickLine={false} width={80} />
              <Tooltip formatter={(value) => fmtCurrency(value)} contentStyle={{ backgroundColor: '#1a1d27', borderColor: 'rgba(255,255,255,0.1)', fontSize: '12px' }} itemStyle={{ color: '#fff' }} />
              <Bar dataKey="total_revenue" name="Doanh thu" fill="#2ecc71" radius={[0, 4, 4, 0]} barSize={18} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4 flex flex-col">
        <h3 className="text-white text-xs sm:text-sm font-semibold mb-3">Hiệu suất từng sân</h3>
        
        {/* Mobile Card View (md:hidden) */}
        <div className="md:hidden space-y-2.5">
          {list.length === 0 ? (
            <div className="text-center py-8 text-gray-500 text-xs">Không có dữ liệu</div>
          ) : (
            list.map(r => (
              <div key={r.id} className="bg-[#1a1d27]/80 border border-white/5 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-xs text-white">{r.name}</span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${r.status==='active'?'bg-[#2ecc71]/10 text-[#2ecc71]': r.status==='maintenance'?'bg-amber-500/10 text-amber-500':'bg-rose-500/10 text-rose-500'}`}>
                    {r.status === 'active' ? 'Hoạt động' : r.status === 'maintenance' ? 'Bảo trì' : r.status}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-gray-400">
                  <span>{r.type}</span>
                  <span className="text-gray-500">{r.branch}</span>
                </div>
                <div className="flex items-center justify-between text-xs pt-1 border-t border-white/5">
                  <span className="text-gray-400">{r.total_bookings} lượt đặt</span>
                  <span className="font-bold text-[#2ecc71]">{fmtCurrency(r.total_revenue)}</span>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Desktop Table View (hidden md:block) */}
        <div className="hidden md:block overflow-x-auto rounded-lg border border-white/5 touch-scroll">
          <table className="w-full text-left text-[13px] text-gray-300">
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
