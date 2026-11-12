import React, { useState } from 'react';
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

export default function ReportBookings({ data }) {
  const { data: list = [] } = data;
  const [page, setPage] = useState(1);
  const rowsPerPage = 10;
  
  const total = list.length;
  const success = list.filter(x => x.booking_status === 'Đã duyệt' || x.booking_status === 'Đã đặt sân' || x.booking_status === 'Đã hoàn thành' || x.booking_status === 'Đã thanh toán').length;
  const cancelled = list.filter(x => x.booking_status === 'Đã huỷ' || x.booking_status === 'Đã hủy').length;
  const pending = list.filter(x => x.booking_status === 'Chờ duyệt' || x.booking_status === 'Chờ thanh toán').length;

  const totalPages = Math.ceil(total / rowsPerPage) || 1;
  const displayed = list.slice((page - 1) * rowsPerPage, page * rowsPerPage);

  const bookingsByDate = Object.values(list.reduce((acc, x) => {
    const d = new Date(x.booking_date).toLocaleDateString('vi-VN');
    if (!acc[d]) acc[d] = { name: d, count: 0 };
    acc[d].count += 1;
    return acc;
  }, {})).slice(-14);

  return (
    <div className="flex flex-col gap-4">
      {/* Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Tổng lượt đặt</div>
          <div className="text-white text-xl sm:text-2xl font-bold">{total}</div>
        </div>
        <div className="bg-[#2ecc71]/10 border border-[#2ecc71]/20 rounded-xl p-3 sm:p-4">
          <div className="text-[#2ecc71] text-[11px] sm:text-xs mb-1">Thành công</div>
          <div className="text-[#2ecc71] text-xl sm:text-2xl font-bold">
            {success} <span className="text-[11px] sm:text-xs font-normal opacity-70">({total ? Math.round(success/total*100) : 0}%)</span>
          </div>
        </div>
        <div className="bg-rose-500/10 border border-rose-500/20 rounded-xl p-3 sm:p-4">
          <div className="text-rose-400 text-[11px] sm:text-xs mb-1">Đã hủy</div>
          <div className="text-rose-500 text-xl sm:text-2xl font-bold">
            {cancelled} <span className="text-[11px] sm:text-xs font-normal opacity-70">({total ? Math.round(cancelled/total*100) : 0}%)</span>
          </div>
        </div>
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-3 sm:p-4">
          <div className="text-amber-400 text-[11px] sm:text-xs mb-1">Chờ xử lý</div>
          <div className="text-amber-500 text-xl sm:text-2xl font-bold">{pending}</div>
        </div>
      </div>

      {/* Chart */}
      <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4 h-[240px] sm:h-[300px] flex flex-col">
        <h3 className="text-white text-xs sm:text-sm font-semibold mb-2 sm:mb-4">Lượt đặt sân theo ngày</h3>
        <div className="flex-1 min-h-0">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={bookingsByDate} margin={{ top: 0, right: 10, left: -20, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
              <XAxis dataKey="name" tick={{ fill: '#6b7280', fontSize: 10 }} axisLine={false} tickLine={false} dy={5} />
              <YAxis tick={{ fill: '#6b7280', fontSize: 10 }} axisLine={false} tickLine={false} width={35} />
              <Tooltip contentStyle={{ backgroundColor: '#1a1d27', borderColor: 'rgba(255,255,255,0.1)', fontSize: '12px' }} itemStyle={{ color: '#fff' }} />
              <Line type="monotone" dataKey="count" name="Số đơn" stroke="#8b5cf6" strokeWidth={3} dot={{ fill: '#8b5cf6', r: 3 }} activeDot={{ r: 5 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Bookings List / Table */}
      <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4 flex flex-col">
        <h3 className="text-white text-xs sm:text-sm font-semibold mb-3">Chi tiết lượt đặt</h3>
        
        {/* Mobile Card View (md:hidden) */}
        <div className="md:hidden space-y-2.5">
          {displayed.length === 0 ? (
            <div className="text-center py-8 text-gray-500 text-xs">Không có dữ liệu</div>
          ) : (
            displayed.map(r => (
              <div key={r.id} className="bg-[#1a1d27]/80 border border-white/5 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-xs text-[#8b5cf6]">{r.booking_code}</span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${r.booking_status?.includes('huỷ') ? 'bg-rose-500/10 text-rose-500' : 'bg-[#2ecc71]/10 text-[#2ecc71]'}`}>
                    {r.booking_status}
                  </span>
                </div>
                <div className="text-xs text-white font-medium">{r.customer}</div>
                <div className="text-[11px] text-gray-400 flex items-center justify-between">
                  <span>{r.field}</span>
                  <span className="text-gray-500">{r.branch}</span>
                </div>
                <div className="text-[11px] text-gray-400 flex items-center justify-between pt-1 border-t border-white/5">
                  <span>{new Date(r.booking_date).toLocaleDateString('vi-VN')} ({r.start_time?.slice(0,5)} - {r.end_time?.slice(0,5)})</span>
                  <span className="font-bold text-[#2ecc71]">{Number(r.total_price || 0).toLocaleString()}đ</span>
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
                <th className="px-4 py-3">Thời gian đặt</th>
                <th className="px-4 py-3 text-right">Tổng tiền</th>
                <th className="px-4 py-3 text-center">Trạng thái</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {displayed.length === 0 ? (
                <tr><td colSpan="6" className="text-center py-8 text-gray-500">Không có dữ liệu</td></tr>
              ) : (
                displayed.map(r => (
                  <tr key={r.id} className="hover:bg-white/5 transition-colors">
                    <td className="px-4 py-3 font-medium text-[#8b5cf6]">{r.booking_code}</td>
                    <td className="px-4 py-3">{r.customer}</td>
                    <td className="px-4 py-3">{r.field} <br/><span className="text-gray-500 text-[10px]">{r.branch}</span></td>
                    <td className="px-4 py-3">{new Date(r.booking_date).toLocaleDateString('vi-VN')} <br/><span className="text-gray-500 text-[10px]">{r.start_time?.slice(0,5)} - {r.end_time?.slice(0,5)}</span></td>
                    <td className="px-4 py-3 text-right font-bold text-[#2ecc71]">{Number(r.total_price || 0).toLocaleString()}đ</td>
                    <td className="px-4 py-3 text-center">
                      <span className={`px-2 py-1 rounded text-[10px] font-bold ${r.booking_status?.includes('huỷ') ? 'bg-rose-500/10 text-rose-500' : 'bg-[#2ecc71]/10 text-[#2ecc71]'}`}>
                        {r.booking_status}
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
