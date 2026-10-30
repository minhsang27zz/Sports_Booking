import React, { useState } from 'react';
import { Plus, Pencil, Trash2, X, Check, MapPin, Phone } from 'lucide-react';
import { API_BASE_URL as API } from '../../utils/apiConfig';

const emptyForm = { name: '', address: '', phone: '', mapEmbed: '', lat: '', lng: '' };

function BranchModal({ initial, onClose, onSaved }) {
  const [form, setForm] = useState(initial || emptyForm);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const isEdit = !!initial?.id;

  const save = async () => {
    if (!form.name || !form.address) { setErr('Vui lòng điền tên và địa chỉ!'); return; }
    setLoading(true); setErr('');
    try {
      const url = isEdit ? `${API}/api/admin/branches/${initial.id}` : `${API}/api/admin/branches`;
      const res = await fetch(url, { method: isEdit ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...form, lat: Number(form.lat) || null, lng: Number(form.lng) || null }) });
      const d = await res.json();
      if (!d.success) { setErr(d.message || 'Lỗi!'); } else { onSaved(d.data, isEdit); }
    } catch { setErr('Lỗi kết nối server!'); }
    setLoading(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-[#0f1523] border border-white/15 rounded-2xl p-5 md:p-6 w-full max-w-[480px] shadow-2xl max-h-[92vh] overflow-y-auto touch-scroll">
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-white font-bold text-lg">{isEdit ? 'Sửa chi nhánh' : 'Thêm chi nhánh'}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-white"><X size={18} /></button>
        </div>
        {err && <p className="text-rose-400 text-xs mb-3 bg-rose-400/10 px-3 py-2 rounded-lg">{err}</p>}
        {[
          { key: 'name', label: 'Tên chi nhánh *', placeholder: 'VD: Chi nhánh Quận 1' },
          { key: 'address', label: 'Địa chỉ *', placeholder: 'Số nhà, đường, quận/huyện...' },
          { key: 'phone', label: 'Số điện thoại', placeholder: '0901234567' },
          { key: 'mapEmbed', label: 'Link Google Maps embed', placeholder: 'https://maps.google.com/...' },
          { key: 'lat', label: 'Vĩ độ (lat)', placeholder: '10.762' },
          { key: 'lng', label: 'Kinh độ (lng)', placeholder: '106.660' },
        ].map(f => (
          <div key={f.key} className="mb-3">
            <label className="block text-gray-400 text-xs mb-1">{f.label}</label>
            <input value={form[f.key] || ''} onChange={e => setForm(p => ({ ...p, [f.key]: e.target.value }))}
              placeholder={f.placeholder}
              className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white text-sm outline-none focus:border-[#2ecc71]/50 placeholder-gray-600" />
          </div>
        ))}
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

export default function TabBranches({ branches, setBranches }) {
  const [modal, setModal] = useState(null);
  const [delId, setDelId] = useState(null);

  const handleSaved = (data, isEdit) => {
    if (isEdit) setBranches(prev => prev.map(b => b.id === data.id ? data : b));
    else setBranches(prev => [...prev, data]);
    setModal(null);
  };

  const handleDelete = async (id) => {
    try {
      await fetch(`${API}/api/admin/branches/${id}`, { method: 'DELETE' });
      setBranches(prev => prev.filter(b => b.id !== id));
    } catch { alert('Lỗi xoá!'); }
    setDelId(null);
  };

  return (
    <div className="flex flex-col h-full gap-4">
      {modal && <BranchModal initial={modal === 'new' ? null : modal} onClose={() => setModal(null)} onSaved={handleSaved} />}
      {delId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-[#0f1523] border border-white/15 rounded-2xl p-6 w-full max-w-[340px] shadow-2xl text-center">
            <p className="text-white font-semibold mb-1">Xác nhận xoá?</p>
            <p className="text-gray-400 text-sm mb-5">Chi nhánh này sẽ bị xoá vĩnh viễn.</p>
            <div className="flex gap-3 justify-center">
              <button onClick={() => setDelId(null)} className="px-4 py-2 text-sm border border-white/10 rounded-lg text-gray-300 hover:text-white">Huỷ</button>
              <button onClick={() => handleDelete(delId)} className="px-4 py-2 text-sm bg-rose-500 text-white font-bold rounded-lg hover:bg-rose-600">Xoá</button>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between shrink-0 flex-wrap gap-2">
        <div>
          <h2 className="text-white font-bold text-xl">Chi nhánh</h2>
          <p className="text-gray-400 text-xs mt-0.5">Tổng cộng {branches.length} chi nhánh</p>
        </div>
        <button onClick={() => setModal('new')}
          className="flex items-center gap-2 bg-[#2ecc71] text-black font-bold text-sm px-4 py-2 rounded-lg hover:bg-[#27ae60] transition-colors">
          <Plus size={15} /> Thêm chi nhánh
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto touch-scroll pr-1">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {branches.length === 0 && (
            <div className="col-span-2 text-center py-16 text-gray-500">Chưa có chi nhánh nào</div>
          )}
          {branches.map(b => (
            <div key={b.id} className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl p-4 flex flex-col gap-3 hover:border-[#2ecc71]/30 transition-all hover:-translate-y-0.5 shadow-lg">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="w-10 h-10 rounded-full bg-[#2ecc71]/10 flex items-center justify-center text-[#2ecc71] shrink-0 mt-0.5">
                    <MapPin size={18} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-white font-semibold text-sm sm:text-base leading-snug truncate">{b.name}</p>
                    <p className="text-gray-400 text-xs mt-1 line-clamp-2 leading-relaxed">{b.address}</p>
                  </div>
                </div>
                <div className="flex gap-1.5 shrink-0">
                  <button onClick={() => setModal(b)} title="Chỉnh sửa" className="w-8 h-8 rounded-lg bg-white/5 hover:bg-[#3399ff]/20 text-gray-400 hover:text-[#3399ff] flex items-center justify-center transition-colors">
                    <Pencil size={13} />
                  </button>
                  <button onClick={() => setDelId(b.id)} title="Xóa chi nhánh" className="w-8 h-8 rounded-lg bg-white/5 hover:bg-rose-500/20 text-gray-400 hover:text-rose-400 flex items-center justify-center transition-colors">
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/5 flex-wrap">
                {b.phone ? (
                  <a href={`tel:${b.phone}`} className="flex items-center gap-1.5 text-gray-300 hover:text-[#2ecc71] text-xs transition-colors">
                    <Phone size={12} className="text-[#2ecc71]" />
                    <span>{b.phone}</span>
                  </a>
                ) : (
                  <span className="text-gray-500 text-xs italic">Chưa có SĐT</span>
                )}

                {b.mapEmbed || (b.lat && b.lng) ? (
                  <button 
                    onClick={() => {
                      if (b.lat && b.lng) {
                        window.open(`https://www.google.com/maps/search/?api=1&query=${b.lat},${b.lng}`, '_blank');
                      } else if (b.address) {
                        window.open(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(b.address)}`, '_blank');
                      }
                    }}
                    className="text-[11px] text-[#2ecc71] hover:underline flex items-center gap-1 font-medium ml-auto"
                  >
                    <span>Xem bản đồ</span> ↗
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
