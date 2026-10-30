import React, { useState } from 'react';
import { Plus, Pencil, Trash2, X, Check, Search, Eye, Lock, Unlock, UserCheck, Phone, Mail } from 'lucide-react';
import { API_BASE_URL as API } from '../../utils/apiConfig';

const emptyForm = { fullname: '', email: '', phone: '', password: '', branch_id: '' };

const fmtDate = d => {
  if (!d) return '—';
  try {
    const dt = new Date(d);
    return `${String(dt.getDate()).padStart(2,'0')}/${String(dt.getMonth()+1).padStart(2,'0')}/${dt.getFullYear()}`;
  } catch { return '—'; }
};

/* ── Modal Thêm/Sửa Nhân sự ── */
function StaffModal({ initial, branches, onClose, onSaved }) {
  const [form, setForm] = useState(
    initial
      ? { fullname: initial.fullname || initial.username || '', email: initial.email || '', phone: initial.phone || '', password: '', branch_id: initial.branch_id || '' }
      : emptyForm
  );
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const isEdit = !!initial?.id;

  const save = async () => {
    if (!form.fullname || !form.phone) { setErr('Vui lòng điền họ tên và số điện thoại!'); return; }
    if (!isEdit && !form.password) { setErr('Vui lòng nhập mật khẩu cho nhân sự mới!'); return; }
    setLoading(true); setErr('');
    try {
      const url = isEdit ? `${API}/api/admin/staff/${initial.id}` : `${API}/api/admin/staff`;
      const body = { fullname: form.fullname, email: form.email, phone: form.phone, branch_id: form.branch_id ? Number(form.branch_id) : null };
      if (!isEdit) body.password = form.password;
      const res = await fetch(url, { method: isEdit ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await res.json();
      if (!d.success) { setErr(d.message || 'Lỗi!'); } else { onSaved(d.data, isEdit); }
    } catch { setErr('Lỗi kết nối server!'); }
    setLoading(false);
  };

  const fields = [
    { key: 'fullname', label: 'Họ tên *', placeholder: 'Nguyễn Văn A' },
    { key: 'email', label: 'Email', placeholder: 'nhansu@sporty.vn', type: 'email' },
    { key: 'phone', label: 'Số điện thoại *', placeholder: '0901234567' },
    ...(!isEdit ? [{ key: 'password', label: 'Mật khẩu *', placeholder: '••••••••', type: 'password' }] : []),
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-[#0f1523] border border-white/15 rounded-2xl p-5 md:p-6 w-full max-w-[460px] shadow-2xl max-h-[92vh] overflow-y-auto touch-scroll">
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-white font-bold text-lg flex items-center gap-2">
            <UserCheck size={18} className="text-[#2ecc71]" />
            {isEdit ? 'Sửa thông tin nhân sự' : 'Thêm nhân sự mới'}
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-white transition-colors"><X size={18} /></button>
        </div>
        {err && <p className="text-rose-400 text-xs mb-3 bg-rose-400/10 px-3 py-2 rounded-lg border border-rose-400/20">{err}</p>}

        {fields.map(f => (
          <div key={f.key} className="mb-3">
            <label className="block text-gray-400 text-xs mb-1">{f.label}</label>
            <input
              type={f.type || 'text'}
              value={form[f.key] || ''}
              onChange={e => setForm(p => ({ ...p, [f.key]: e.target.value }))}
              placeholder={f.placeholder}
              className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white text-sm outline-none focus:border-[#2ecc71]/50 placeholder-gray-600 transition-colors"
            />
          </div>
        ))}

        <div className="mb-3">
          <label className="block text-gray-400 text-xs mb-1">Chi nhánh</label>
          <select
            value={form.branch_id || ''}
            onChange={e => setForm(p => ({ ...p, branch_id: e.target.value }))}
            className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white text-sm outline-none focus:border-[#2ecc71]/50 transition-colors"
          >
            <option value="" className="bg-[#0f1523]">-- Chưa phân công --</option>
            {branches.map(b => (
              <option key={b.id} value={b.id} className="bg-[#0f1523]">{b.name}</option>
            ))}
          </select>
        </div>

        {isEdit && (
          <p className="text-gray-600 text-[11px] mb-3 italic">* Để trống mật khẩu nếu không muốn thay đổi</p>
        )}

        <div className="flex gap-3 mt-5 justify-end">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-400 hover:text-white border border-white/10 rounded-lg transition-colors">Huỷ</button>
          <button onClick={save} disabled={loading}
            className="px-5 py-2 text-sm bg-[#2ecc71] text-black font-bold rounded-lg hover:bg-[#27ae60] disabled:opacity-50 flex items-center gap-2 transition-colors">
            {loading ? 'Đang lưu...' : <><Check size={14} />{isEdit ? 'Cập nhật' : 'Thêm mới'}</>}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Modal Xem chi tiết ── */
function ViewModal({ staff, branches, onClose }) {
  const branchName = branches.find(b => b.id === staff.branch_id)?.name || staff.branch_name || '—';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-[#0f1523] border border-white/15 rounded-2xl p-5 md:p-6 w-full max-w-[420px] shadow-2xl max-h-[92vh] overflow-y-auto touch-scroll">
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-white font-bold text-lg">Chi tiết nhân sự</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-white"><X size={18} /></button>
        </div>
        <div className="flex flex-col items-center mb-5">
          <div className="w-16 h-16 rounded-full bg-[#2ecc71]/20 flex items-center justify-center text-[#2ecc71] font-bold text-2xl mb-2">
            {(staff.fullname || staff.username || 'S')[0].toUpperCase()}
          </div>
          <p className="text-white font-semibold text-lg">{staff.fullname || staff.username}</p>
          <span className="text-[11px] font-bold px-2 py-0.5 rounded border mt-1 text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20">Staff</span>
        </div>
        {[
          { label: 'Email', val: staff.email || '—' },
          { label: 'Số điện thoại', val: staff.phone || '—' },
          { label: 'Chi nhánh', val: branchName },
          { label: 'Trạng thái', val: staff.is_locked ? 'Đã khoá' : 'Đang hoạt động' },
          { label: 'Ngày tạo', val: fmtDate(staff.created_at) },
        ].map(row => (
          <div key={row.label} className="flex justify-between py-2 border-b border-white/5 text-sm">
            <span className="text-gray-400">{row.label}</span>
            <span className="text-white font-medium">{row.val}</span>
          </div>
        ))}
        <button onClick={onClose} className="w-full mt-5 py-2 text-sm border border-white/10 rounded-lg text-gray-300 hover:text-white transition-colors">Đóng</button>
      </div>
    </div>
  );
}

/* ── Main Component ── */
export default function TabStaff({ staffList, setStaffList, branches }) {
  const [modal, setModal] = useState(null);   // null | 'new' | staffObj
  const [viewItem, setViewItem] = useState(null);
  const [delId, setDelId] = useState(null);
  const [q, setQ] = useState('');

  const filtered = staffList.filter(s =>
    (s.fullname || s.username || '').toLowerCase().includes(q.toLowerCase()) ||
    (s.email || '').toLowerCase().includes(q.toLowerCase()) ||
    (s.phone || '').includes(q)
  );

  const getBranchName = (id, fallback) => branches.find(b => b.id === id)?.name || fallback || '—';

  const handleSaved = (data, isEdit) => {
    if (isEdit) setStaffList(prev => prev.map(s => s.id === data.id ? { ...s, ...data } : s));
    else setStaffList(prev => [...prev, data]);
    setModal(null);
  };

  const handleToggleLock = async (s) => {
    try {
      const res = await fetch(`${API}/api/admin/staff/${s.id}/toggle-lock`, { method: 'POST' });
      const d = await res.json();
      if (d.success) setStaffList(prev => prev.map(x => x.id === s.id ? { ...x, is_locked: !x.is_locked } : x));
    } catch { alert('Lỗi!'); }
  };

  const handleDelete = async (id) => {
    try {
      await fetch(`${API}/api/admin/staff/${id}`, { method: 'DELETE' });
      setStaffList(prev => prev.filter(s => s.id !== id));
    } catch { alert('Lỗi xoá!'); }
    setDelId(null);
  };

  return (
    <div className="flex flex-col h-full gap-4">
      {/* Modals */}
      {modal && <StaffModal initial={modal === 'new' ? null : modal} branches={branches} onClose={() => setModal(null)} onSaved={handleSaved} />}
      {viewItem && <ViewModal staff={viewItem} branches={branches} onClose={() => setViewItem(null)} />}
      {delId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-[#0f1523] border border-white/15 rounded-2xl p-6 w-full max-w-[340px] shadow-2xl text-center">
            <p className="text-white font-semibold mb-1">Xác nhận xoá?</p>
            <p className="text-gray-400 text-sm mb-5">Tài khoản nhân sự này sẽ bị xoá vĩnh viễn.</p>
            <div className="flex gap-3 justify-center">
              <button onClick={() => setDelId(null)} className="px-4 py-2 text-sm border border-white/10 rounded-lg text-gray-300 hover:text-white">Huỷ</button>
              <button onClick={() => handleDelete(delId)} className="px-4 py-2 text-sm bg-rose-500 text-white font-bold rounded-lg hover:bg-rose-600">Xoá</button>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between shrink-0 flex-wrap gap-3">
        <div>
          <h2 className="text-white font-bold text-xl">Nhân sự</h2>
          <p className="text-gray-400 text-xs mt-0.5">Tổng cộng {staffList.length} nhân sự (role: staff)</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
          <div className="flex items-center gap-2 bg-black/30 border border-white/10 rounded-lg px-3 py-1.5 flex-1 sm:flex-initial">
            <Search size={13} className="text-gray-400 shrink-0" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Tìm theo tên, email, SĐT..."
              className="bg-transparent text-sm text-white outline-none w-full sm:w-48 placeholder-gray-500" />
          </div>
          <button onClick={() => setModal('new')}
            className="flex items-center justify-center gap-2 bg-[#2ecc71] text-black font-bold text-sm px-4 py-2 rounded-lg hover:bg-[#27ae60] transition-colors w-full sm:w-auto">
            <Plus size={15} /> Thêm nhân sự
          </button>
        </div>
      </div>

      {/* ── Mobile Card View (md:hidden) ── */}
      <div className="md:hidden flex-1 min-h-0 overflow-y-auto touch-scroll flex flex-col gap-2.5 pr-1">
        {filtered.length === 0 && (
          <div className="text-center py-12 text-gray-500 bg-black/20 rounded-xl border border-white/10">
            Chưa có nhân sự nào
          </div>
        )}
        {filtered.map(s => (
          <div key={s.id} className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-3.5 flex flex-col gap-2.5 shadow-md">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-9 h-9 rounded-full bg-[#2ecc71]/10 flex items-center justify-center text-[#2ecc71] font-bold text-xs shrink-0">
                  {(s.fullname || s.username || 'S')[0].toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <h4 className="text-white font-semibold text-sm truncate">{s.fullname || s.username}</h4>
                  <p className="text-gray-400 text-xs mt-0.5 truncate">📍 {getBranchName(s.branch_id, s.branch_name)}</p>
                </div>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded border shrink-0 whitespace-nowrap ${!s.is_locked ? 'text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20' : 'text-rose-400 bg-rose-500/10 border-rose-500/20'}`}>
                {!s.is_locked ? 'Hoạt động' : 'Đã khoá'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-1 text-xs text-gray-300 pt-2 border-t border-white/5">
              {s.phone && (
                <div className="flex items-center gap-2 text-gray-300">
                  <Phone size={12} className="text-gray-500 shrink-0" />
                  <a href={`tel:${s.phone}`} className="hover:text-[#2ecc71]">{s.phone}</a>
                </div>
              )}
              {s.email && (
                <div className="flex items-center gap-2 text-gray-300 truncate">
                  <Mail size={12} className="text-gray-500 shrink-0" />
                  <span className="truncate">{s.email}</span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-white/5">
              <button onClick={() => setViewItem(s)} title="Xem"
                className="w-8 h-8 rounded-lg bg-white/5 hover:bg-[#8b5cf6]/20 text-gray-400 hover:text-[#8b5cf6] flex items-center justify-center transition-colors">
                <Eye size={13} />
              </button>
              <button onClick={() => setModal(s)} title="Sửa"
                className="w-8 h-8 rounded-lg bg-white/5 hover:bg-[#3399ff]/20 text-gray-400 hover:text-[#3399ff] flex items-center justify-center transition-colors">
                <Pencil size={13} />
              </button>
              <button onClick={() => handleToggleLock(s)} title={s.is_locked ? 'Mở khoá' : 'Khoá'}
                className={`w-8 h-8 rounded-lg bg-white/5 flex items-center justify-center transition-colors ${s.is_locked ? 'hover:bg-[#2ecc71]/20 text-gray-400 hover:text-[#2ecc71]' : 'hover:bg-amber-400/20 text-gray-400 hover:text-amber-400'}`}>
                {s.is_locked ? <Unlock size={13} /> : <Lock size={13} />}
              </button>
              <button onClick={() => setDelId(s.id)} title="Xoá"
                className="w-8 h-8 rounded-lg bg-white/5 hover:bg-rose-500/20 text-gray-400 hover:text-rose-400 flex items-center justify-center transition-colors">
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* ── Desktop Table View (hidden md:block) ── */}
      <div className="hidden md:flex flex-1 min-h-0 overflow-auto rounded-xl border border-white/10 bg-black/20 backdrop-blur-md touch-scroll">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-white/10 text-gray-400 text-xs sticky top-0 bg-[#0a0e18]/95 backdrop-blur-md z-10 whitespace-nowrap">
              <th className="text-left px-4 py-3">Họ tên</th>
              <th className="text-left px-4 py-3">Email</th>
              <th className="text-left px-4 py-3">Số điện thoại</th>
              <th className="text-left px-4 py-3">Vai trò</th>
              <th className="text-left px-4 py-3">Chi nhánh</th>
              <th className="text-left px-4 py-3">Trạng thái</th>
              <th className="text-left px-4 py-3">Ngày tạo</th>
              <th className="text-right px-4 py-3">Hành động</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className="text-center py-16 text-gray-500">
                  <div className="flex flex-col items-center gap-2">
                    <UserCheck size={32} className="opacity-30" />
                    <p>Chưa có nhân sự nào</p>
                  </div>
                </td>
              </tr>
            )}
            {filtered.map((s, i) => (
              <tr key={s.id} className={`border-b border-white/5 hover:bg-white/5 transition-colors whitespace-nowrap ${i % 2 === 0 ? '' : 'bg-white/[0.02]'}`}>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-[#2ecc71]/10 flex items-center justify-center text-[#2ecc71] font-bold text-xs shrink-0">
                      {(s.fullname || s.username || 'S')[0].toUpperCase()}
                    </div>
                    <span className="text-white font-medium">{s.fullname || s.username || '—'}</span>
                  </div>
                </td>
                <td className="px-4 py-3 text-gray-300 text-xs">{s.email || <span className="text-gray-600 italic">Chưa có</span>}</td>
                <td className="px-4 py-3 text-gray-300 text-xs">{s.phone || <span className="text-gray-600 italic">Chưa có</span>}</td>
                <td className="px-4 py-3">
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-amber-400 bg-amber-400/10 border-amber-400/20">
                    Staff
                  </span>
                </td>
                <td className="px-4 py-3 text-gray-300 text-xs">{getBranchName(s.branch_id, s.branch_name)}</td>
                <td className="px-4 py-3">
                  {s.is_locked
                    ? <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-rose-400 bg-rose-400/10 border-rose-400/20">Đã khoá</span>
                    : <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20">Hoạt động</span>
                  }
                </td>
                <td className="px-4 py-3 text-gray-400 text-xs">{fmtDate(s.created_at)}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-1.5">
                    <button onClick={() => setViewItem(s)} title="Xem chi tiết"
                      className="w-7 h-7 rounded-lg bg-white/5 hover:bg-[#8b5cf6]/20 text-gray-400 hover:text-[#8b5cf6] flex items-center justify-center transition-colors">
                      <Eye size={12} />
                    </button>
                    <button onClick={() => setModal(s)} title="Sửa"
                      className="w-7 h-7 rounded-lg bg-white/5 hover:bg-[#3399ff]/20 text-gray-400 hover:text-[#3399ff] flex items-center justify-center transition-colors">
                      <Pencil size={12} />
                    </button>
                    <button onClick={() => handleToggleLock(s)} title={s.is_locked ? 'Mở khoá' : 'Khoá'}
                      className={`w-7 h-7 rounded-lg bg-white/5 flex items-center justify-center transition-colors ${s.is_locked ? 'hover:bg-[#2ecc71]/20 text-gray-400 hover:text-[#2ecc71]' : 'hover:bg-amber-400/20 text-gray-400 hover:text-amber-400'}`}>
                      {s.is_locked ? <Unlock size={12} /> : <Lock size={12} />}
                    </button>
                    <button onClick={() => setDelId(s.id)} title="Xoá"
                      className="w-7 h-7 rounded-lg bg-white/5 hover:bg-rose-500/20 text-gray-400 hover:text-rose-400 flex items-center justify-center transition-colors">
                      <Trash2 size={12} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
