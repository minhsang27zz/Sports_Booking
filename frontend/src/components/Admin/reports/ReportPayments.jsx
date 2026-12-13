import React, { useState } from 'react';
import { formatWallDateTime } from '../../../utils/dateTime';

export default function ReportPayments({ data }) {
  const { data: list = [] } = data;
  const [page, setPage] = useState(1);
  const rowsPerPage = 10;
  
  const total = list.length;
  const totalAmount = list.reduce((s, x) => s + (x.status === 'Thành công' ? Number(x.amount) : 0), 0);
  const success = list.filter(x => x.status === 'Thành công').length;
  const fmtCurrency = (val) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val || 0);

  const totalPages = Math.ceil(total / rowsPerPage) || 1;
  const displayed = list.slice((page - 1) * rowsPerPage, page * rowsPerPage);

  return (
    <div className="flex flex-col gap-4">
      {/* Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Tổng tiền đã nhận</div>
          <div className="text-[#2ecc71] text-xl sm:text-2xl font-bold truncate">{fmtCurrency(totalAmount)}</div>
        </div>
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Tổng số giao dịch</div>
          <div className="text-white text-xl sm:text-2xl font-bold">{total}</div>
        </div>
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Giao dịch thành công</div>
          <div className="text-[#3399ff] text-xl sm:text-2xl font-bold">{success}</div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4 flex flex-col">
        <h3 className="text-white text-xs sm:text-sm font-semibold mb-3">Lịch sử giao dịch</h3>

        {/* Mobile Card View (md:hidden) */}
        <div className="md:hidden space-y-2.5">
          {displayed.length === 0 ? (
            <div className="text-center py-8 text-gray-500 text-xs">Không có dữ liệu</div>
          ) : (
            displayed.map(r => (
              <div key={r.id} className="bg-[#1a1d27]/80 border border-white/5 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-xs text-white">{r.transaction_code}</span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${r.status==='Thành công'?'bg-[#2ecc71]/10 text-[#2ecc71]': r.status==='Thất bại'?'bg-rose-500/10 text-rose-500' : 'bg-amber-500/10 text-amber-500'}`}>
                    {r.status}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#3399ff]">{r.booking_code}</span>
                  <span className="font-bold text-[#2ecc71] text-sm">{fmtCurrency(r.amount)}</span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-gray-400">
                  <span>{r.customer}</span>
                  <span className="text-gray-500">{r.payment_method}</span>
                </div>
                <div className="text-[11px] text-gray-500 pt-1 border-t border-white/5">
                  {formatWallDateTime(r.created_at)}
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
                <th className="px-4 py-3">Mã GD</th>
                <th className="px-4 py-3">Mã Đơn</th>
                <th className="px-4 py-3">Khách hàng</th>
                <th className="px-4 py-3 text-right">Số tiền</th>
                <th className="px-4 py-3">Phương thức</th>
                <th className="px-4 py-3">Thời gian</th>
                <th className="px-4 py-3 text-center">Trạng thái</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {displayed.length === 0 ? (
                <tr><td colSpan="7" className="text-center py-8 text-gray-500">Không có dữ liệu</td></tr>
              ) : (
                displayed.map(r => (
                  <tr key={r.id} className="hover:bg-white/5 transition-colors">
                    <td className="px-4 py-3 font-medium text-white">{r.transaction_code}</td>
                    <td className="px-4 py-3 text-[#3399ff]">{r.booking_code}</td>
                    <td className="px-4 py-3">{r.customer}</td>
                    <td className="px-4 py-3 text-right font-bold text-[#2ecc71]">{fmtCurrency(r.amount)}</td>
                    <td className="px-4 py-3">{r.payment_method}</td>
                    <td className="px-4 py-3">{formatWallDateTime(r.created_at)}</td>
                    <td className="px-4 py-3 text-center">
                      <span className={`px-2 py-1 rounded text-[10px] font-bold ${r.status==='Thành công'?'bg-[#2ecc71]/10 text-[#2ecc71]': r.status==='Thất bại'?'bg-rose-500/10 text-rose-500' : 'bg-amber-500/10 text-amber-500'}`}>
                        {r.status}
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
