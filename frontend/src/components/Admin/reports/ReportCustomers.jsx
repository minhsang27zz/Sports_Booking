import React, { useState } from 'react';

export default function ReportCustomers({ data }) {
  const { data: list = [] } = data;
  const [page, setPage] = useState(1);
  const rowsPerPage = 10;
  
  const total = list.length;
  const totalSpent = list.reduce((s, x) => s + Number(x.total_spent), 0);
  const totalBookings = list.reduce((s, x) => s + Number(x.total_bookings), 0);
  
  const fmtCurrency = (val) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val || 0);

  const totalPages = Math.ceil(total / rowsPerPage) || 1;
  // Sort by total_spent descending before pagination
  const sorted = [...list].sort((a,b) => b.total_spent - a.total_spent);
  const displayed = sorted.slice((page - 1) * rowsPerPage, page * rowsPerPage);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-4">
          <div className="text-gray-400 text-xs mb-1">Tổng khách hàng</div>
          <div className="text-white text-2xl font-bold">{total}</div>
        </div>
        <div className="bg-[#2ecc71]/10 border border-[#2ecc71]/20 rounded-xl p-4">
          <div className="text-[#2ecc71] text-xs mb-1">Khách từng đặt sân</div>
          <div className="text-[#2ecc71] text-2xl font-bold">{list.filter(x => x.total_bookings > 0).length}</div>
        </div>
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-4">
          <div className="text-amber-500 text-xs mb-1">Trung bình chi tiêu / KH</div>
          <div className="text-amber-500 text-2xl font-bold">{fmtCurrency(total ? totalSpent/total : 0)}</div>
        </div>
        <div className="bg-[#3399ff]/10 border border-[#3399ff]/20 rounded-xl p-4">
          <div className="text-[#3399ff] text-xs mb-1">Tổng lượt đặt</div>
          <div className="text-[#3399ff] text-2xl font-bold">{totalBookings}</div>
        </div>
      </div>

      <div className="bg-black/30 border border-white/10 rounded-xl p-4 flex flex-col min-h-[400px]">
        <h3 className="text-white text-sm font-semibold mb-4">Chi tiết khách hàng (Top chi tiêu)</h3>
        <div className="flex-1 overflow-auto rounded-lg border border-white/5 touch-scroll">
          <table className="w-full text-left text-[13px] text-gray-300" style={{ minWidth: '600px' }}>
            <thead className="bg-[#1a1d27] sticky top-0 z-10 text-[11px] uppercase text-gray-500 font-semibold">
              <tr>
                <th className="px-4 py-3">Khách hàng</th>
                <th className="px-4 py-3">Số điện thoại</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3 text-center">Số lượt đặt</th>
                <th className="px-4 py-3 text-right">Tổng tiền chi tiêu</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {displayed.map(r => (
                <tr key={r.id} className="hover:bg-white/5 transition-colors">
                  <td className="px-4 py-3 font-medium text-white">{r.full_name} <br/><span className="text-gray-500 text-[10px]">{r.username}</span></td>
                  <td className="px-4 py-3 text-gray-400">{r.phone}</td>
                  <td className="px-4 py-3 text-gray-400">{r.email || '-'}</td>
                  <td className="px-4 py-3 text-center font-bold text-[#3399ff]">{r.total_bookings}</td>
                  <td className="px-4 py-3 text-right font-bold text-[#2ecc71]">{fmtCurrency(r.total_spent)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex justify-between items-center mt-4">
          <span className="text-xs text-gray-500">Trang {page} / {totalPages}</span>
          <div className="flex gap-2">
            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page===1} className="px-3 py-1 bg-white/5 border border-white/10 rounded text-xs hover:bg-white/10 disabled:opacity-50">Trước</button>
            <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page===totalPages} className="px-3 py-1 bg-white/5 border border-white/10 rounded text-xs hover:bg-white/10 disabled:opacity-50">Sau</button>
          </div>
        </div>
      </div>
    </div>
  );
}
