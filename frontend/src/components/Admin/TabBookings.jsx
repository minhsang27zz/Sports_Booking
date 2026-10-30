import React, { useState } from 'react';
import { Search, Check, X, Trash2, ChevronDown } from 'lucide-react';
import { API_BASE_URL as API } from '../../utils/apiConfig';

const fmtTime = d => {
  try {
    const dt = new Date(d);
    return `${String(dt.getDate()).padStart(2,'0')}/${String(dt.getMonth()+1).padStart(2,'0')}/${dt.getFullYear()} ${String(dt.getHours()).padStart(2,'0')}:${String(dt.getMinutes()).padStart(2,'0')}`;
  } catch { return ''; }
};

const StatusBadge = ({ s, ps }) => {
  const v  = (s  || '').toLowerCase();
  const pv = (ps || '').toLowerCase();
  // payment_status mới
  if (pv === 'paid')            return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20">Đã thanh toán</span>;
  if (pv === 'expired')         return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-gray-400 bg-gray-400/10 border-gray-400/20">Hết hạn</span>;
  if (pv === 'pending_payment') return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-amber-400 bg-amber-400/10 border-amber-400/20">Chờ TT</span>;
  // booking_status cũ
  if (v.includes('đặt sân'))   return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20">Đã đặt sân</span>;
  if (v.includes('duyệt'))     return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-[#3399ff] bg-[#3399ff]/10 border-[#3399ff]/20">Đã duyệt</span>;
  if (v.includes('huỷ') || v.includes('cancel')) return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-rose-400 bg-rose-400/10 border-rose-400/20">Đã huỷ</span>;
  if (v.includes('hết hạn'))   return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-gray-400 bg-gray-400/10 border-gray-400/20">Hết hạn</span>;
  if (v.includes('chờ'))       return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-amber-400 bg-amber-400/10 border-amber-400/20">Chờ TT</span>;
  return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-gray-500 bg-gray-500/10 border-gray-500/20">{s || '—'}</span>;
};

export default function TabBookings({ bookings, setBookings }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [delId, setDelId] = useState(null);

  const filtered = bookings.filter(b => {
    const matchQ = (b.fieldName || '').toLowerCase().includes(q.toLowerCase()) || (b.username || '').toLowerCase().includes(q.toLowerCase());
    if (filter === 'all') return matchQ;
    const v  = (b.status || b.booking_status || '').toLowerCase();
    const pv = (b.payment_status || '').toLowerCase();
    if (filter === 'pending')   return matchQ && (pv === 'pending_payment' || v.includes('chờ'));
    if (filter === 'paid')      return matchQ && (pv === 'paid' || v.includes('đặt sân'));
    if (filter === 'approved')  return matchQ && v.includes('duyệt');
    if (filter === 'cancelled') return matchQ && (v.includes('huỷ') || pv === 'expired' || v.includes('hết hạn'));
    return matchQ;
  });

  const approve = async (id) => {
    try {
      await fetch(`${API}/api/admin/bookings/${id}/approve`, { method: 'POST' });
      setBookings(prev => prev.map(b => b.id === id ? { ...b, status: 'Đã duyệt', booking_status: 'Đã duyệt' } : b));
    } catch { alert('Lỗi!'); }
  };

  const cancel = async (id) => {
    try {
      await fetch(`${API}/api/admin/bookings/${id}/cancel`, { method: 'POST' });
      setBookings(prev => prev.map(b => b.id === id ? { ...b, status: 'Đã huỷ', booking_status: 'Đã huỷ' } : b));
    } catch { alert('Lỗi!'); }
  };

  const handleDelete = async (id) => {
    try {
      await fetch(`${API}/api/admin/bookings/${id}`, { method: 'DELETE' });
      setBookings(prev => prev.filter(b => b.id !== id));
    } catch { alert('Lỗi xoá!'); }
    setDelId(null);
  };

  const FILTERS = [
    { k: 'all',       l: 'Tất cả' },
    { k: 'pending',   l: 'Chờ thanh toán' },
    { k: 'paid',      l: 'Đã thanh toán' },
    { k: 'approved',  l: 'Đã duyệt' },
    { k: 'cancelled', l: 'Hết hạn / Huỷ' },
  ];

  return (
    <div className="flex flex-col h-full gap-4">
      {delId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-[#0f1523] border border-white/15 rounded-2xl p-6 w-full max-w-[340px] shadow-2xl text-center">
            <p className="text-white font-semibold mb-1">Xác nhận xoá?</p>
            <p className="text-gray-400 text-sm mb-5">Lịch đặt sân này sẽ bị xoá vĩnh viễn.</p>
            <div className="flex gap-3 justify-center">
              <button onClick={() => setDelId(null)} className="px-4 py-2 text-sm border border-white/10 rounded-lg text-gray-300 hover:text-white">Huỷ</button>
              <button onClick={() => handleDelete(delId)} className="px-4 py-2 text-sm bg-rose-500 text-white font-bold rounded-lg hover:bg-rose-600">Xoá</button>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between shrink-0 flex-wrap gap-3">
        <div>
          <h2 className="text-white font-bold text-xl">Đặt sân</h2>
          <p className="text-gray-400 text-xs mt-0.5">Tổng cộng {bookings.length} lịch đặt</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
          <div className="flex bg-black/30 border border-white/10 rounded-lg overflow-x-auto touch-scroll max-w-full">
            {FILTERS.map(f => (
              <button key={f.k} onClick={() => setFilter(f.k)}
                className={`px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${filter === f.k ? 'bg-[#2ecc71] text-black' : 'text-gray-400 hover:text-white'}`}>
                {f.l}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 bg-black/30 border border-white/10 rounded-lg px-3 py-1.5 flex-1 sm:flex-initial">
            <Search size={13} className="text-gray-400 shrink-0" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Tìm kiếm..."
              className="bg-transparent text-sm text-white outline-none w-full sm:w-36 placeholder-gray-500" />
          </div>
        </div>
      </div>
      {/* ── Mobile Card View (md:hidden) ── */}
      <div className="md:hidden flex-1 min-h-0 overflow-y-auto touch-scroll flex flex-col gap-2.5 pr-1">
        {filtered.length === 0 && (
          <div className="text-center py-12 text-gray-500 bg-black/20 rounded-xl border border-white/10">Không có dữ liệu đặt sân</div>
        )}
        {filtered.map(bk => {
          const st = (bk.status || bk.booking_status || '').toLowerCase();
          const isPending = st.includes('chờ');
          return (
            <div key={bk.id} className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-3.5 flex flex-col gap-2.5 shadow-md">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 mb-1">
                    <span className="text-gray-400 text-[10px]">#{bk.id}</span>
                    {bk.booking_code && (
                      <span className="text-[10px] font-mono text-[#2ecc71] bg-[#2ecc71]/10 px-1.5 py-0.5 rounded border border-[#2ecc71]/20 font-bold">{bk.booking_code}</span>
                    )}
                  </div>
                  <h4 className="text-white font-semibold text-sm truncate">{bk.fieldName || 'Sân bóng'}</h4>
                  <p className="text-gray-400 text-xs mt-0.5 truncate">👤 {bk.username || 'Khách vãng lai'}</p>
                </div>
                <div className="shrink-0 flex flex-col items-end gap-1">
                  <StatusBadge s={bk.status || bk.booking_status} ps={bk.payment_status} />
                </div>
              </div>

              <div className="flex items-center justify-between text-xs text-gray-400 pt-2 border-t border-white/5">
                <div>
                  <span className="text-[10px] text-gray-500">Lịch: </span>
                  <span className="text-gray-300 font-medium">{fmtTime(bk.booking_date)}</span>
                </div>
                <div className="text-[#2ecc71] font-bold text-sm">
                  {Number(bk.total_price || 0).toLocaleString()}đ
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/5">
                {(isPending || (bk.payment_status === 'pending_payment')) && (
                  <>
                    <button onClick={() => approve(bk.id)} className="px-3 py-1.5 rounded-lg bg-[#2ecc71]/15 hover:bg-[#2ecc71]/30 text-[#2ecc71] text-xs font-semibold flex items-center gap-1 transition-colors">
                      <Check size={13} /> Duyệt
                    </button>
                    <button onClick={() => cancel(bk.id)} className="px-3 py-1.5 rounded-lg bg-amber-400/15 hover:bg-amber-400/30 text-amber-400 text-xs font-semibold flex items-center gap-1 transition-colors">
                      <X size={13} /> Huỷ
                    </button>
                  </>
                )}
                <button onClick={() => setDelId(bk.id)} className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-gray-400 hover:text-rose-400 text-xs font-semibold flex items-center gap-1 transition-colors">
                  <Trash2 size={13} /> Xóa
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Desktop Table View (hidden md:block) ── */}
      <div className="hidden md:flex flex-1 min-h-0 overflow-auto rounded-xl border border-white/10 bg-black/20 backdrop-blur-md touch-scroll">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-white/10 text-gray-400 text-xs sticky top-0 bg-[#0a0e18]/95 backdrop-blur-md z-10 whitespace-nowrap">
              <th className="text-left px-4 py-3">ID</th>
              <th className="text-left px-4 py-3">Sân</th>
              <th className="text-left px-4 py-3">Khách hàng</th>
              <th className="text-left px-4 py-3">Thời gian đặt</th>
              <th className="text-left px-4 py-3">Tổng tiền</th>
              <th className="text-left px-4 py-3">Trạng thái</th>
              <th className="text-right px-4 py-3">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr><td colSpan={7} className="text-center py-10 text-gray-500">Không có dữ liệu</td></tr>
            )}
            {filtered.map((bk, i) => {
              const st = (bk.status || bk.booking_status || '').toLowerCase();
              const isPending = st.includes('chờ');
              const isCancelled = st.includes('huỷ');
              return (
                <tr key={bk.id} className={`border-b border-white/5 hover:bg-white/5 transition-colors whitespace-nowrap ${i % 2 === 0 ? '' : 'bg-white/[0.02]'}`}>
                  <td className="px-4 py-3 text-gray-400 text-[10px]">#{bk.id}{bk.booking_code && <span className="ml-1.5 text-[#2ecc71]/70">{bk.booking_code}</span>}</td>
                  <td className="px-4 py-3 text-white font-medium text-xs">{bk.fieldName || '—'}</td>
                  <td className="px-4 py-3 text-gray-300 text-xs">{bk.username || '—'}</td>
                  <td className="px-4 py-3 text-gray-400 text-xs">{fmtTime(bk.booking_date)}</td>
                  <td className="px-4 py-3 text-[#2ecc71] font-semibold text-xs">{Number(bk.total_price || 0).toLocaleString()}đ</td>
                  <td className="px-4 py-3"><StatusBadge s={bk.status || bk.booking_status} ps={bk.payment_status} /></td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-1.5">
                      {(isPending || (bk.payment_status === 'pending_payment')) && (
                        <>
                          <button onClick={() => approve(bk.id)} title="Duyệt"
                            className="w-7 h-7 rounded-lg bg-[#2ecc71]/10 hover:bg-[#2ecc71]/30 text-[#2ecc71] flex items-center justify-center transition-colors">
                            <Check size={12} />
                          </button>
                          <button onClick={() => cancel(bk.id)} title="Huỷ"
                            className="w-7 h-7 rounded-lg bg-amber-400/10 hover:bg-amber-400/20 text-amber-400 flex items-center justify-center transition-colors">
                            <X size={12} />
                          </button>
                        </>
                      )}
                      <button onClick={() => setDelId(bk.id)} title="Xoá"
                        className="w-7 h-7 rounded-lg bg-white/5 hover:bg-rose-500/20 text-gray-400 hover:text-rose-400 flex items-center justify-center transition-colors">
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
