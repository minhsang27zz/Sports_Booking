import React from 'react';

export default function ReportStaff({ data }) {
  const { data: list = [] } = data;

  const total = list.length;
  const active = list.filter(x => !x.is_locked).length;
  const locked = list.filter(x => x.is_locked).length;

  return (
    <div className="flex flex-col gap-3 sm:gap-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4">
          <div className="text-gray-400 text-[11px] sm:text-xs mb-1">Tổng nhân sự</div>
          <div className="text-white text-xl sm:text-2xl font-bold">{total}</div>
        </div>
        <div className="bg-[#2ecc71]/10 border border-[#2ecc71]/20 rounded-xl p-3 sm:p-4">
          <div className="text-[#2ecc71] text-[11px] sm:text-xs mb-1">Đang hoạt động</div>
          <div className="text-[#2ecc71] text-xl sm:text-2xl font-bold">{active}</div>
        </div>
        <div className="bg-rose-500/10 border border-rose-500/20 rounded-xl p-3 sm:p-4">
          <div className="text-rose-500 text-[11px] sm:text-xs mb-1">Bị khóa</div>
          <div className="text-rose-500 text-xl sm:text-2xl font-bold">{locked}</div>
        </div>
      </div>

      <div className="bg-black/30 border border-white/10 rounded-xl p-3 sm:p-4 flex flex-col flex-1">
        <h3 className="text-white text-xs sm:text-sm font-semibold mb-3">Danh sách nhân sự</h3>

        {/* Mobile Card View (md:hidden) */}
        <div className="md:hidden space-y-2.5">
          {list.length === 0 ? (
            <div className="text-center py-8 text-gray-500 text-xs">Không có dữ liệu</div>
          ) : (
            list.map(r => (
              <div key={r.id} className="bg-[#1a1d27]/80 border border-white/5 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-xs text-white">{r.full_name}</span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${r.is_locked ? 'bg-rose-500/10 text-rose-500' : 'bg-[#2ecc71]/10 text-[#2ecc71]'}`}>
                    {r.is_locked ? 'Bị khóa' : 'Hoạt động'}
                  </span>
                </div>
                <div className="text-[11px] text-gray-400 flex items-center justify-between">
                  <span>@{r.username}</span>
                  <span className="text-gray-300">{r.phone || 'Chưa có SĐT'}</span>
                </div>
                <div className="text-[11px] text-[#3399ff] pt-1 border-t border-white/5">
                  {r.branch_name || 'Tất cả chi nhánh'}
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
                <th className="px-4 py-3">Họ tên</th>
                <th className="px-4 py-3">Tài khoản</th>
                <th className="px-4 py-3">Số điện thoại</th>
                <th className="px-4 py-3">Chi nhánh phụ trách</th>
                <th className="px-4 py-3 text-center">Trạng thái</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {list.map(r => (
                <tr key={r.id} className="hover:bg-white/5">
                  <td className="px-4 py-3 font-medium text-white">{r.full_name}</td>
                  <td className="px-4 py-3 text-gray-400">{r.username}</td>
                  <td className="px-4 py-3 text-gray-400">{r.phone}</td>
                  <td className="px-4 py-3 text-[#3399ff]">{r.branch_name || 'Tất cả chi nhánh'}</td>
                  <td className="px-4 py-3 text-center">
                    <span className={`px-2 py-1 rounded text-[10px] font-bold ${r.is_locked ? 'bg-rose-500/10 text-rose-500' : 'bg-[#2ecc71]/10 text-[#2ecc71]'}`}>
                      {r.is_locked ? 'Bị khóa' : 'Hoạt động'}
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
