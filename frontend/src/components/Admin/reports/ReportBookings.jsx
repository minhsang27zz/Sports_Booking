import React, { useState } from 'react';
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

export default function ReportBookings({ data }) {
  const { data: list = [] } = data;
  const [page, setPage] = useState(1);
  const rowsPerPage = 10;
  
  const total = list.length;
  const success = list.filter(x => x.booking_status === 'Đã duyệt' || x.booking_status === 'Đã đặt sân' || x.booking_status === 'Đã hoàn thành').length;
  const cancelled = list.filter(x => x.booking_status === 'Đã huỷ').length;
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
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-4">
          <div className="text-gray-400 text-xs mb-1">Tổng lượt đặt</div>
          <div className="text-white text-2xl font-bold">{total}</div>
        </div>
        <div className="bg-[#2ecc71]/10 border border-[#2ecc71]/20 rounded-xl p-4">
          <div className="text-[#2ecc71] text-xs mb-1">Thành công</div>
          <div className="text-[#2ecc71] text-2xl font-bold">{success} <span className="text-xs font-normal opacity-70">({total?Math.round(success/total*100):0}%)</span></div>
        </div>
        <div className="bg-rose-500/10 border border-rose-500/20 rounded-xl p-4">
          <div className="text-rose-400 text-xs mb-1">Đã hủy</div>
          <div className="text-rose-500 text-2xl font-bold">{cancelled} <span className="text-xs font-normal opacity-70">({total?Math.round(cancelled/total*100):0}%)</span></div>
        </div>
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-4">
          <div className="text-amber-400 text-xs mb-1">Chờ xử lý</div>
          <div className="text-amber-500 text-2xl font-bold">{pending}</div>
        </div>
      </div>

      {/* Chart */}
      <div className="bg-black/30 border border-white/10 rounded-xl p-4 h-[300px] flex flex-col">
        <h3 className="text-white text-sm font-semibold mb-4">Lượt đặt sân theo ngày</h3>
        <div className="flex-1 min-h-0">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={bookingsByDate} margin={{ top: 0, right: 10, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
              <XAxis dataKey="name" tick={{ fill: '#6b7280', fontSize: 11 }} axisLine={false} tickLine={false} dy={5} />
              <YAxis tick={{ fill: '#6b7280', fontSize: 11 }} axisLine={false} tickLine={false} width={40} />
              <Tooltip contentStyle={{ backgroundColor: '#1a1d27', borderColor: 'rgba(255,255,255,0.1)' }} itemStyle={{ color: '#fff' }} />
              <Line type="monotone" dataKey="count" name="Số đơn" stroke="#8b5cf6" strokeWidth={3} dot={{ fill: '#8b5cf6', r: 4 }} activeDot={{ r: 6 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Table */}
      <div className="bg-black/30 border border-white/10 rounded-xl p-4 flex flex-col min-h-[400px]">
        <h3 className="text-white text-sm font-semibold mb-4">Chi tiết lượt đặt</h3>
        <div className="flex-1 overflow-auto rounded-lg border border-white/5 touch-scroll">
          <table className="w-full text-left text-[13px] text-gray-300" style={{ minWidth: '600px' }}>
            <thead className="bg-[#1a1d27] sticky top-0 z-10 text-[11px] uppercase text-gray-500 font-semibold">
              <tr>
                <th className="px-4 py-3">Mã đơn</th>
                <th className="px-4 py-3">Khách hàng</th>
                <th className="px-4 py-3">Sân bóng</th>
                <th className="px-4 py-3">Thời gian đặt</th>
                <th className="px-4 py-3 text-center">Trạng thái</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {displayed.length === 0 ? (
                <tr><td colSpan="5" className="text-center py-8 text-gray-500">Không có dữ liệu</td></tr>
              ) : (
                displayed.map(r => (
                  <tr key={r.id} className="hover:bg-white/5 transition-colors">
                    <td className="px-4 py-3 font-medium text-[#8b5cf6]">{r.booking_code}</td>
                    <td className="px-4 py-3">{r.customer}</td>
                    <td className="px-4 py-3">{r.field} <br/><span className="text-gray-500 text-[10px]">{r.branch}</span></td>
                    <td className="px-4 py-3">{new Date(r.booking_date).toLocaleDateString('vi-VN')} <br/><span className="text-gray-500 text-[10px]">{r.start_time?.slice(0,5)} - {r.end_time?.slice(0,5)}</span></td>
                    <td className="px-4 py-3 text-center">
                      <span className={`px-2 py-1 rounded text-[10px] font-bold ${r.booking_status?.includes('huỷ')?'bg-rose-500/10 text-rose-500': 'bg-[#2ecc71]/10 text-[#2ecc71]'}`}>
                        {r.booking_status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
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
