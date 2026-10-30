import React, { useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

export default function ReportRevenue({ data }) {
  const { data: list = [] } = data;
  const [page, setPage] = useState(1);
  const rowsPerPage = 10;
  
  const totalRevenue = list.reduce((s, x) => s + (x.payment_status === 'paid' ? Number(x.total_price) : 0), 0);
  const totalRefund = list.reduce((s, x) => s + (x.payment_status === 'refunded' ? Number(x.total_price) : 0), 0);
  const fmtCurrency = (val) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val || 0);

  const getPaymentStatusText = (status) => {
    switch(status) {
      case 'paid': return 'Đã thanh toán';
      case 'pending_payment': return 'Chờ thanh toán';
      case 'refunded': return 'Đã hoàn tiền';
      case 'expired': return 'Đã hết hạn';
      default: return status || 'Không rõ';
    }
  };

  // Pagination
  const totalPages = Math.ceil(list.length / rowsPerPage) || 1;
  const displayed = list.slice((page - 1) * rowsPerPage, page * rowsPerPage);

  // Group branch revenue
  const branchRev = Object.values(list.reduce((acc, x) => {
    if (x.payment_status === 'paid') {
      if (!acc[x.branch]) acc[x.branch] = { name: x.branch || 'Unknown', revenue: 0 };
      acc[x.branch].revenue += Number(x.total_price);
    }
    return acc;
  }, {}));

  return (
    <div className="flex flex-col gap-4">
      {/* Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Tổng doanh thu thực tế</div>
          <div className="text-[#2ecc71] text-xl sm:text-2xl font-bold truncate">{fmtCurrency(totalRevenue)}</div>
        </div>
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Doanh thu TB / đơn</div>
          <div className="text-[#3399ff] text-xl sm:text-2xl font-bold truncate">{fmtCurrency(list.length ? totalRevenue / list.length : 0)}</div>
        </div>
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Doanh thu hoàn / hủy</div>
          <div className="text-[#f43f5e] text-xl sm:text-2xl font-bold truncate">{fmtCurrency(totalRefund)}</div>
        </div>
      </div>

      {/* Chart */}
      <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4 h-[240px] sm:h-[300px] flex flex-col">
        <h3 className="text-white text-xs sm:text-sm font-semibold mb-2 sm:mb-4">Doanh thu theo chi nhánh</h3>
        <div className="flex-1 min-h-0">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={branchRev} layout="vertical" margin={{ top: 0, right: 20, left: 20, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke="rgba(255,255,255,0.05)" />
              <XAxis type="number" tickFormatter={v => `${(v/1000000).toFixed(1)}M`} tick={{ fill: '#6b7280', fontSize: 10 }} />
              <YAxis type="category" dataKey="name" tick={{ fill: '#6b7280', fontSize: 10 }} axisLine={false} tickLine={false} width={80} />
              <Tooltip formatter={(value) => fmtCurrency(value)} contentStyle={{ backgroundColor: '#1a1d27', borderColor: 'rgba(255,255,255,0.1)', fontSize: '12px' }} itemStyle={{ color: '#fff' }} />
              <Bar dataKey="revenue" fill="#3399ff" radius={[0, 4, 4, 0]} barSize={18} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Table */}
      <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4 flex flex-col">
        <h3 className="text-white text-xs sm:text-sm font-semibold mb-3">Chi tiết doanh thu</h3>
        
        {/* Mobile Card View (md:hidden) */}
        <div className="md:hidden space-y-2.5">
          {displayed.length === 0 ? (
            <div className="text-center py-8 text-gray-500 text-xs">Không có dữ liệu</div>
          ) : (
            displayed.map(r => (
              <div key={r.id} className="bg-[#1a1d27]/80 border border-white/5 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-xs text-[#3399ff]">{r.booking_code}</span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${r.payment_status==='paid'?'bg-[#2ecc71]/10 text-[#2ecc71]': r.payment_status==='refunded'?'bg-rose-500/10 text-rose-500' : r.payment_status==='expired'?'bg-gray-500/10 text-gray-400' : 'bg-amber-500/10 text-amber-500'}`}>
                    {getPaymentStatusText(r.payment_status)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-white font-medium">{r.customer}</span>
                  <span className="font-bold text-[#2ecc71] text-sm">{fmtCurrency(r.total_price)}</span>
                </div>
                <div className="text-[11px] text-gray-400 flex items-center justify-between">
                  <span>{r.field}</span>
                  <span className="text-gray-500">{r.branch}</span>
                </div>
                <div className="text-[11px] text-gray-500 pt-1 border-t border-white/5">
                  {new Date(r.booking_date).toLocaleDateString('vi-VN')} {r.start_time?.slice(0,5)}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Desktop Table View (hidden md:block) */}
        <div className="hidden md:block overflow-x-auto rounded-lg border border-white/5 touch-scroll">
          <table className="w-full text-left text-[13px] text-gray-300">
            <thead className="bg-[#1a1d27] sticky top-0 z-10 text-[11px] uppercase text-gray-500 font-semibold">
              <tr>
                <th className="px-4 py-3">Mã đơn</th>
                <th className="px-4 py-3">Khách hàng</th>
                <th className="px-4 py-3">Sân bóng</th>
                <th className="px-4 py-3">Chi nhánh</th>
                <th className="px-4 py-3">Ngày đặt</th>
                <th className="px-4 py-3 text-right">Tổng tiền</th>
                <th className="px-4 py-3 text-center">TT Thanh toán</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {displayed.length === 0 ? (
                <tr><td colSpan="7" className="text-center py-8 text-gray-500">Không có dữ liệu</td></tr>
              ) : (
                displayed.map(r => (
                  <tr key={r.id} className="hover:bg-white/5 transition-colors">
                    <td className="px-4 py-3 font-medium text-[#3399ff]">{r.booking_code}</td>
                    <td className="px-4 py-3">{r.customer} <br/><span className="text-gray-500 text-[10px]">{r.phone}</span></td>
                    <td className="px-4 py-3">{r.field}</td>
                    <td className="px-4 py-3">{r.branch}</td>
                    <td className="px-4 py-3">{new Date(r.booking_date).toLocaleDateString('vi-VN')} <br/><span className="text-gray-500 text-[10px]">{r.start_time?.slice(0,5)}</span></td>
                    <td className="px-4 py-3 text-right font-bold text-[#2ecc71]">{fmtCurrency(r.total_price)}</td>
                    <td className="px-4 py-3 text-center">
                      <span className={`px-2 py-1 rounded text-[10px] font-bold ${r.payment_status==='paid'?'bg-[#2ecc71]/10 text-[#2ecc71]': r.payment_status==='refunded'?'bg-rose-500/10 text-rose-500' : r.payment_status==='expired'?'bg-gray-500/10 text-gray-400' : 'bg-amber-500/10 text-amber-500'}`}>
                        {getPaymentStatusText(r.payment_status)}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        
        {/* Pagination */}
        <div className="flex justify-between items-center mt-3 pt-2">
          <span className="text-xs text-gray-500">Trang {page} / {totalPages}</span>
          <div className="flex gap-2">
            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page===1} className="px-3 py-1 bg-white/5 border border-white/10 rounded text-xs text-gray-300 hover:bg-white/10 disabled:opacity-40">Trước</button>
            <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page===totalPages} className="px-3 py-1 bg-white/5 border border-white/10 rounded text-xs text-gray-300 hover:bg-white/10 disabled:opacity-40">Sau</button>
          </div>
        </div>
      </div>
    </div>
  );
}
