import React, { useState } from 'react';
import { Search, Phone, Mail } from 'lucide-react';

const fmtDate = d => {
  if (!d) return '—';
  try {
    const dt = new Date(d);
    return `${String(dt.getDate()).padStart(2,'0')}/${String(dt.getMonth()+1).padStart(2,'0')}/${dt.getFullYear()}`;
  } catch { return '—'; }
};

// Chỉ hiển thị user thường (role_id = 3)
export default function TabUsers({ users }) {
  const [q, setQ] = useState('');

  const regularUsers = users.filter(u => u.role_id === 3);
  const filtered = regularUsers.filter(u =>
    (u.fullname || u.username || '').toLowerCase().includes(q.toLowerCase()) ||
    (u.phone || '').includes(q) ||
    (u.email || '').toLowerCase().includes(q.toLowerCase())
  );

  return (
    <div className="flex flex-col h-full gap-4">
      <div className="flex items-center justify-between shrink-0 flex-wrap gap-2">
        <div>
          <h2 className="text-white font-bold text-xl">Người dùng</h2>
          <p className="text-gray-400 text-xs mt-0.5">Tổng cộng {regularUsers.length} tài khoản người dùng thường</p>
        </div>
        <div className="flex items-center gap-2 bg-black/30 border border-white/10 rounded-lg px-3 py-1.5 w-full sm:w-auto">
          <Search size={13} className="text-gray-400 shrink-0" />
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="Tìm tên, SĐT, email..."
            className="bg-transparent text-sm text-white outline-none w-full sm:w-48 placeholder-gray-500"
          />
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-white/10 bg-black/20 backdrop-blur-md touch-scroll">
        <table className="w-full text-sm" style={{ minWidth: '600px' }}>
          <thead>
            <tr className="border-b border-white/10 text-gray-400 text-xs sticky top-0 bg-[#0a0e18]/90 backdrop-blur-md">
              <th className="text-left px-4 py-3">ID</th>
              <th className="text-left px-4 py-3">Tên / Tài khoản</th>
              <th className="text-left px-4 py-3">Email</th>
              <th className="text-left px-4 py-3">Số điện thoại</th>
              <th className="text-left px-4 py-3">Ngày tạo</th>
              <th className="text-left px-4 py-3">Vai trò</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={6} className="text-center py-14 text-gray-500">
                  {q ? 'Không tìm thấy kết quả' : 'Chưa có người dùng nào'}
                </td>
              </tr>
            )}
            {filtered.map((u, i) => (
              <tr key={u.id} className={`border-b border-white/5 hover:bg-white/5 transition-colors ${i % 2 === 0 ? '' : 'bg-white/[0.02]'}`}>
                <td className="px-4 py-3 text-gray-400 text-xs">#{u.id}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-[#f97316]/10 flex items-center justify-center text-[#f97316] font-bold text-xs shrink-0">
                      {(u.fullname || u.username || 'U')[0].toUpperCase()}
                    </div>
                    <div>
                      <div className="text-white font-medium text-xs">{u.fullname || u.username}</div>
                      {u.fullname && u.username !== u.fullname && (
                        <div className="text-gray-500 text-[10px]">@{u.username}</div>
                      )}
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3 text-gray-300 text-xs">
                  {u.email
                    ? <div className="flex items-center gap-1.5"><Mail size={10} className="text-gray-500" />{u.email}</div>
                    : <span className="text-gray-600 italic">Chưa có</span>
                  }
                </td>
                <td className="px-4 py-3 text-gray-300 text-xs">
                  {u.phone
                    ? <div className="flex items-center gap-1.5"><Phone size={10} className="text-gray-500" />{u.phone}</div>
                    : <span className="text-gray-600 italic">Chưa có</span>
                  }
                </td>
                <td className="px-4 py-3 text-gray-400 text-xs">{fmtDate(u.created_at)}</td>
                <td className="px-4 py-3">
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-[#f97316] bg-[#f97316]/10 border-[#f97316]/20">
                    Người dùng
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
