import React from 'react';
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from 'recharts';

const COLORS = ['#2ecc71', '#3399ff', '#f97316', '#8b5cf6', '#f43f5e'];

export default function ReportBranches({ data }) {
  const { data: list = [] } = data;
  const fmtCurrency = (val) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val || 0);

  const totalRev = list.reduce((s, x) => s + Number(x.total_revenue), 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Pie Chart */}
        <div className="bg-black/30 border border-white/10 rounded-xl p-4 flex flex-col min-h-[280px]">
          <h3 className="text-white text-sm font-semibold mb-2">Tỷ trọng doanh thu theo chi nhánh</h3>
          <div className="flex-1 min-h-0 flex items-center">
            <ResponsiveContainer width="50%" height="100%">
              <PieChart>
                <Pie data={list} cx="50%" cy="50%" innerRadius={50} outerRadius={80} paddingAngle={2} dataKey="total_revenue" nameKey="name">
                  {list.map((entry, index) => <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />)}
                </Pie>
                <Tooltip formatter={(value) => fmtCurrency(value)} contentStyle={{ backgroundColor: '#1a1d27', borderColor: 'rgba(255,255,255,0.1)' }} itemStyle={{ color: '#fff' }} />
              </PieChart>
            </ResponsiveContainer>
            <div className="flex-1 flex flex-col gap-2 pl-4">
              {list.map((d, i) => (
                <div key={d.id} className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-full shrink-0" style={{ background: COLORS[i % COLORS.length] }} />
                    <span className="text-gray-300 truncate w-[100px]" title={d.name}>{d.name}</span>
                  </div>
                  <span className="text-white font-bold">{totalRev ? Math.round(d.total_revenue/totalRev*100) : 0}%</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 gap-4">
          <div className="bg-black/30 border border-white/10 rounded-xl p-4 flex flex-col justify-center items-center text-center">
            <div className="text-gray-400 text-xs mb-1">Tổng chi nhánh</div>
            <div className="text-white text-3xl font-bold">{list.length}</div>
          </div>
          <div className="bg-[#2ecc71]/10 border border-[#2ecc71]/20 rounded-xl p-4 flex flex-col justify-center items-center text-center">
            <div className="text-[#2ecc71] text-xs mb-1">Chi nhánh dẫn đầu</div>
            <div className="text-[#2ecc71] text-lg font-bold truncate w-full">{[...list].sort((a,b)=>b.total_revenue-a.total_revenue)[0]?.name || '-'}</div>
          </div>
        </div>
      </div>

      <div className="bg-black/30 border border-white/10 rounded-xl p-4 flex flex-col">
        <h3 className="text-white text-sm font-semibold mb-4">Chi tiết từng chi nhánh</h3>
        <div className="overflow-auto rounded-lg border border-white/5 touch-scroll">
          <table className="w-full text-left text-[13px] text-gray-300" style={{ minWidth: '600px' }}>
            <thead className="bg-[#1a1d27] text-[11px] uppercase text-gray-500 font-semibold">
              <tr>
                <th className="px-4 py-3">Chi nhánh</th>
                <th className="px-4 py-3">Địa chỉ</th>
                <th className="px-4 py-3 text-center">Số sân</th>
                <th className="px-4 py-3 text-right">Lượt đặt</th>
                <th className="px-4 py-3 text-right">Doanh thu</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {list.map(r => (
                <tr key={r.id} className="hover:bg-white/5">
                  <td className="px-4 py-3 font-medium text-white">{r.name}</td>
                  <td className="px-4 py-3 text-gray-400 max-w-[200px] truncate" title={r.address}>{r.address}</td>
                  <td className="px-4 py-3 text-center font-bold">{r.total_fields}</td>
                  <td className="px-4 py-3 text-right font-bold text-[#3399ff]">{r.total_bookings}</td>
                  <td className="px-4 py-3 text-right font-bold text-[#2ecc71]">{fmtCurrency(r.total_revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
