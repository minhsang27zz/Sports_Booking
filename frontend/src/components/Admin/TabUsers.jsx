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
      {/* ── Mobile Card View (md:hidden) ── */}
      <div className="md:hidden flex-1 min-h-0 overflow-y-auto touch-scroll flex flex-col gap-2.5 pr-1">
        {filtered.length === 0 && (
          <div className="text-center py-12 text-gray-500 bg-black/20 rounded-xl border border-white/10">
            {q ? 'Không tìm thấy kết quả' : 'Chưa có người dùng nào'}
          </div>
        )}
        {filtered.map(u => (
          <div key={u.id} className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-3.5 flex flex-col gap-2 shadow-md">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-9 h-9 rounded-full bg-[#f97316]/10 flex items-center justify-center text-[#f97316] font-bold text-xs shrink-0">
                  {(u.fullname || u.username || 'U')[0].toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-white font-medium text-sm truncate">{u.fullname || u.username}</div>
                  <div className="text-gray-500 text-[10px]">#{u.id} • @{u.username}</div>
                </div>
              </div>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-[#f97316] bg-[#f97316]/10 border-[#f97316]/20 shrink-0">
                Người dùng
              </span>
            </div>

            <div className="grid grid-cols-1 gap-1 text-xs text-gray-300 pt-2 border-t border-white/5">
              {u.phone && (
                <div className="flex items-center gap-2 text-gray-300">
                  <Phone size={12} className="text-gray-500 shrink-0" />
                  <a href={`tel:${u.phone}`} className="hover:text-[#2ecc71]">{u.phone}</a>
                </div>
              )}
              {u.email && (
                <div className="flex items-center gap-2 text-gray-300 truncate">
                  <Mail size={12} className="text-gray-500 shrink-0" />
                  <span className="truncate">{u.email}</span>
                </div>
              )}
              <div className="text-gray-500 text-[10px] mt-1">
                Ngày tham gia: {fmtDate(u.created_at)}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* ── Desktop Table View (hidden md:block) ── */}
      <div className="hidden md:flex flex-1 min-h-0 overflow-auto rounded-xl border border-white/10 bg-black/20 backdrop-blur-md touch-scroll">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-white/10 text-gray-400 text-xs sticky top-0 bg-[#0a0e18]/95 backdrop-blur-md z-10 whitespace-nowrap">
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
              <tr key={u.id} className={`border-b border-white/5 hover:bg-white/5 transition-colors whitespace-nowrap ${i % 2 === 0 ? '' : 'bg-white/[0.02]'}`}>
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
