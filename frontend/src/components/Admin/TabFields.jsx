import React, { useState } from 'react';
import { Plus, Pencil, Trash2, X, Check, Search } from 'lucide-react';
import { API_BASE_URL as API } from '../../utils/apiConfig';

const emptyForm = { branchId: '', name: '', type: '', price: '' };
const FIELD_TYPES = ['Sân cỏ nhân tạo', 'Sân cỏ tự nhiên', 'Sân 5 người', 'Sân 7 người', 'Sân 11 người'];

function FieldModal({ initial, branches, onClose, onSaved }) {
  const [form, setForm] = useState(initial ? { branchId: initial.branch_id, name: initial.name, type: initial.type, price: initial.price || initial.price_per_hour } : emptyForm);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const isEdit = !!initial?.id;

  const save = async () => {
    if (!form.branchId || !form.name || !form.price) { setErr('Vui lòng điền đầy đủ thông tin bắt buộc!'); return; }
    setLoading(true); setErr('');
    try {
      const url = isEdit ? `${API}/api/admin/fields/${initial.id}` : `${API}/api/admin/fields`;
      const res = await fetch(url, { method: isEdit ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ branchId: Number(form.branchId), name: form.name, type: form.type, price: Number(form.price) }) });
      const d = await res.json();
      if (!d.success) { setErr(d.message || 'Lỗi!'); } else { onSaved(d.data, isEdit); }
    } catch { setErr('Lỗi kết nối server!'); }
    setLoading(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-[#0f1523] border border-white/15 rounded-2xl p-5 md:p-6 w-full max-w-[440px] shadow-2xl max-h-[92vh] overflow-y-auto touch-scroll">
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-white font-bold text-lg">{isEdit ? 'Sửa sân bóng' : 'Thêm sân bóng'}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-white"><X size={18} /></button>
        </div>
        {err && <p className="text-rose-400 text-xs mb-3 bg-rose-400/10 px-3 py-2 rounded-lg">{err}</p>}
        <div className="mb-3">
          <label className="block text-gray-400 text-xs mb-1">Chi nhánh *</label>
          <select value={form.branchId} onChange={e => setForm(p => ({ ...p, branchId: e.target.value }))}
            className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white text-sm outline-none focus:border-[#2ecc71]/50">
            <option value="" className="bg-[#0f1523]">-- Chọn chi nhánh --</option>
            {branches.map(b => <option key={b.id} value={b.id} className="bg-[#0f1523]">{b.name}</option>)}
          </select>
        </div>
        <div className="mb-3">
          <label className="block text-gray-400 text-xs mb-1">Tên sân *</label>
          <input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
            placeholder="VD: Sân A1" className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white text-sm outline-none focus:border-[#2ecc71]/50 placeholder-gray-600" />
        </div>
        <div className="mb-3">
          <label className="block text-gray-400 text-xs mb-1">Loại sân</label>
          <select value={form.type} onChange={e => setForm(p => ({ ...p, type: e.target.value }))}
            className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white text-sm outline-none focus:border-[#2ecc71]/50">
            <option value="" className="bg-[#0f1523]">-- Chọn loại sân --</option>
            {FIELD_TYPES.map(t => <option key={t} value={t} className="bg-[#0f1523]">{t}</option>)}
          </select>
        </div>
        <div className="mb-3">
          <label className="block text-gray-400 text-xs mb-1">Giá/giờ (VNĐ) *</label>
          <input type="number" value={form.price} onChange={e => setForm(p => ({ ...p, price: e.target.value }))}
            placeholder="VD: 200000" className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white text-sm outline-none focus:border-[#2ecc71]/50 placeholder-gray-600" />
        </div>
        <div className="flex gap-3 mt-5 justify-end">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-400 hover:text-white border border-white/10 rounded-lg">Huỷ</button>
          <button onClick={save} disabled={loading}
            className="px-5 py-2 text-sm bg-[#2ecc71] text-black font-bold rounded-lg hover:bg-[#27ae60] disabled:opacity-50 flex items-center gap-2">
            {loading ? '...' : <><Check size={14} />{isEdit ? 'Cập nhật' : 'Thêm mới'}</>}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function TabFields({ fields, setFields, branches }) {
  const [modal, setModal] = useState(null);
  const [delId, setDelId] = useState(null);
  const [q, setQ] = useState('');

  const filtered = fields.filter(f =>
    (f.name || '').toLowerCase().includes(q.toLowerCase()) ||
    (f.type || '').toLowerCase().includes(q.toLowerCase())
  );

  const handleSaved = (data, isEdit) => {
    if (isEdit) setFields(prev => prev.map(f => f.id === data.id ? { ...f, ...data } : f));
    else setFields(prev => [...prev, data]);
    setModal(null);
  };

  const handleDelete = async (id) => {
    try {
      await fetch(`${API}/api/admin/fields/${id}`, { method: 'DELETE' });
      setFields(prev => prev.filter(f => f.id !== id));
    } catch { alert('Lỗi xoá!'); }
    setDelId(null);
  };

  const getBranchName = (id, fallback) => branches.find(b => b.id === id)?.name || fallback || '—';

  return (
    <div className="flex flex-col h-full gap-4">
      {modal && <FieldModal initial={modal === 'new' ? null : modal} branches={branches} onClose={() => setModal(null)} onSaved={handleSaved} />}
      {delId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-[#0f1523] border border-white/15 rounded-2xl p-6 w-full max-w-[340px] shadow-2xl text-center">
            <p className="text-white font-semibold mb-1">Xác nhận xoá?</p>
            <p className="text-gray-400 text-sm mb-5">Sân bóng này sẽ bị xoá vĩnh viễn.</p>
            <div className="flex gap-3 justify-center">
              <button onClick={() => setDelId(null)} className="px-4 py-2 text-sm border border-white/10 rounded-lg text-gray-300 hover:text-white">Huỷ</button>
              <button onClick={() => handleDelete(delId)} className="px-4 py-2 text-sm bg-rose-500 text-white font-bold rounded-lg hover:bg-rose-600">Xoá</button>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between shrink-0 flex-wrap gap-3">
        <div>
          <h2 className="text-white font-bold text-xl">Sân bóng</h2>
          <p className="text-gray-400 text-xs mt-0.5">Tổng cộng {fields.length} sân</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
          <div className="flex items-center gap-2 bg-black/30 border border-white/10 rounded-lg px-3 py-1.5 flex-1 sm:flex-initial">
            <Search size={13} className="text-gray-400 shrink-0" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Tìm kiếm..."
              className="bg-transparent text-sm text-white outline-none w-full sm:w-36 placeholder-gray-500" />
          </div>
          <button onClick={() => setModal('new')}
            className="flex items-center justify-center gap-2 bg-[#2ecc71] text-black font-bold text-sm px-4 py-2 rounded-lg hover:bg-[#27ae60] w-full sm:w-auto">
            <Plus size={15} /> Thêm sân
          </button>
        </div>
      </div>
      {/* ── Mobile Card View (md:hidden) ── */}
      <div className="md:hidden flex-1 min-h-0 overflow-y-auto touch-scroll flex flex-col gap-2.5 pr-1">
        {filtered.length === 0 && (
          <div className="text-center py-12 text-gray-500 bg-black/20 rounded-xl border border-white/10">Không có dữ liệu sân bóng</div>
        )}
        {filtered.map(f => (
          <div key={f.id} className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-3.5 flex flex-col gap-2.5 shadow-md">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 mb-1">
                  <span className="text-gray-400 text-[10px]">#{f.id}</span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-white/5 text-gray-300 border border-white/10 font-medium">{f.type || 'Sân bóng'}</span>
                </div>
                <h4 className="text-white font-semibold text-sm truncate">{f.name}</h4>
                <p className="text-gray-400 text-xs mt-1 flex items-center gap-1 truncate">
                  <span className="text-[#2ecc71]">📍</span> {getBranchName(f.branch_id, f.branch_name)}
                </p>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded border shrink-0 whitespace-nowrap ${f.status === 'active' ? 'text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20' : 'text-gray-400 bg-white/5 border-white/10'}`}>
                {f.status === 'active' ? 'Hoạt động' : f.status || 'N/A'}
              </span>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-white/5">
              <div>
                <span className="text-[10px] text-gray-400">Giá thuê: </span>
                <span className="text-[#2ecc71] font-bold text-xs">{Number(f.price || f.price_per_hour || 0).toLocaleString()}đ/h</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button onClick={() => setModal(f)} title="Sửa" className="w-8 h-8 rounded-lg bg-white/5 hover:bg-[#3399ff]/20 text-gray-400 hover:text-[#3399ff] flex items-center justify-center transition-colors">
                  <Pencil size={13} />
                </button>
                <button onClick={() => setDelId(f.id)} title="Xóa" className="w-8 h-8 rounded-lg bg-white/5 hover:bg-rose-500/20 text-gray-400 hover:text-rose-400 flex items-center justify-center transition-colors">
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* ── Desktop Table View (hidden md:block) ── */}
      <div className="hidden md:flex flex-1 min-h-0 overflow-auto rounded-xl border border-white/10 bg-black/20 backdrop-blur-md touch-scroll">
        <table className="w-full min-w-[700px] text-sm">
          <thead>
            <tr className="border-b border-white/10 text-gray-400 text-xs sticky top-0 bg-[#0a0e18]/95 backdrop-blur-md z-10 whitespace-nowrap">
              <th className="text-left px-4 py-3">ID</th>
              <th className="text-left px-4 py-3">Tên sân</th>
              <th className="text-left px-4 py-3">Loại sân</th>
              <th className="text-left px-4 py-3">Chi nhánh</th>
              <th className="text-left px-4 py-3">Giá/giờ</th>
              <th className="text-left px-4 py-3 min-w-[110px]">Trạng thái</th>
              <th className="text-right px-4 py-3">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr><td colSpan={7} className="text-center py-10 text-gray-500">Không có dữ liệu</td></tr>
            )}
            {filtered.map((f, i) => (
              <tr key={f.id} className={`border-b border-white/5 hover:bg-white/5 transition-colors whitespace-nowrap ${i % 2 === 0 ? '' : 'bg-white/[0.02]'}`}>
                <td className="px-4 py-3 text-gray-400 text-xs">#{f.id}</td>
                <td className="px-4 py-3 text-white font-medium">{f.name}</td>
                <td className="px-4 py-3 text-gray-300 text-xs">{f.type || '—'}</td>
                <td className="px-4 py-3 text-gray-300 text-xs">{getBranchName(f.branch_id, f.branch_name)}</td>
                <td className="px-4 py-3 text-[#2ecc71] font-semibold text-xs">{Number(f.price || f.price_per_hour || 0).toLocaleString()}đ</td>
                <td className="px-4 py-3 whitespace-nowrap min-w-[110px]">
                  <span className={`inline-block text-[10px] font-bold px-2.5 py-0.5 rounded border whitespace-nowrap ${f.status === 'active' ? 'text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20' : 'text-gray-400 bg-white/5 border-white/10'}`}>
                    {f.status === 'active' ? 'Hoạt động' : f.status || 'N/A'}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-1.5">
                    <button onClick={() => setModal(f)} className="w-7 h-7 rounded-lg bg-white/5 hover:bg-[#3399ff]/20 text-gray-400 hover:text-[#3399ff] flex items-center justify-center transition-colors">
                      <Pencil size={12} />
                    </button>
                    <button onClick={() => setDelId(f.id)} className="w-7 h-7 rounded-lg bg-white/5 hover:bg-rose-500/20 text-gray-400 hover:text-rose-400 flex items-center justify-center transition-colors">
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
