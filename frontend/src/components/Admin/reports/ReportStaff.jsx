import React from 'react';

export default function ReportStaff({ data }) {
  const { data: list = [] } = data;

  const total = list.length;
  const active = list.filter(x => !x.is_locked).length;
  const locked = list.filter(x => x.is_locked).length;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 md:gap-4">
        <div className="bg-black/30 border border-white/10 rounded-xl p-4">
          <div className="text-gray-400 text-xs mb-1">Tổng nhân sự</div>
          <div className="text-white text-2xl font-bold">{total}</div>
        </div>
        <div className="bg-[#2ecc71]/10 border border-[#2ecc71]/20 rounded-xl p-4">
          <div className="text-[#2ecc71] text-xs mb-1">Đang hoạt động</div>
          <div className="text-[#2ecc71] text-2xl font-bold">{active}</div>
        </div>
        <div className="bg-rose-500/10 border border-rose-500/20 rounded-xl p-4">
          <div className="text-rose-500 text-xs mb-1">Bị khóa</div>
          <div className="text-rose-500 text-2xl font-bold">{locked}</div>
        </div>
      </div>

      <div className="bg-black/30 border border-white/10 rounded-xl p-4 flex flex-col flex-1">
        <h3 className="text-white text-sm font-semibold mb-4">Danh sách nhân sự</h3>
        <div className="flex-1 overflow-auto rounded-lg border border-white/5 touch-scroll">
          <table className="w-full text-left text-[13px] text-gray-300" style={{ minWidth: '600px' }}>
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
