import React, { useState } from 'react';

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
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 md:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-4">
          <div className="text-gray-400 text-xs mb-1">Tổng tiền đã nhận</div>
          <div className="text-[#2ecc71] text-2xl font-bold">{fmtCurrency(totalAmount)}</div>
        </div>
        <div className="bg-black/30 border border-white/10 rounded-xl p-4">
          <div className="text-gray-400 text-xs mb-1">Tổng số giao dịch</div>
          <div className="text-white text-2xl font-bold">{total}</div>
        </div>
        <div className="bg-black/30 border border-white/10 rounded-xl p-4">
          <div className="text-gray-400 text-xs mb-1">Giao dịch thành công</div>
          <div className="text-[#3399ff] text-2xl font-bold">{success}</div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-black/30 border border-white/10 rounded-xl p-4 flex flex-col min-h-[400px]">
        <h3 className="text-white text-sm font-semibold mb-4">Lịch sử giao dịch</h3>
        <div className="flex-1 overflow-auto rounded-lg border border-white/5 touch-scroll">
          <table className="w-full text-left text-[13px] text-gray-300" style={{ minWidth: '650px' }}>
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
                    <td className="px-4 py-3">{new Date(r.created_at).toLocaleString('vi-VN')}</td>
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
