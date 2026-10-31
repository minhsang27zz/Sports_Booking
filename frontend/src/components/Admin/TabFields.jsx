import React, { useState } from 'react';
import {
  Search,
  Plus,
  Edit2,
  Trash2,
  X,
  Layers,
  CheckCircle2,
  Wrench,
  DollarSign,
  Power,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

export default function TabFields({ fields = [], setFields, branches = [] }) {
  const [q, setQ] = useState('');
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [modal, setModal] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [form, setForm] = useState({
    name: '',
    branch_id: '',
    type: 'Sân 5',
    price_per_hour: '',
    image: '',
    description: '',
    status: 'active',
  });

  const openAdd = () => {
    setEditItem(null);
    setForm({
      name: '',
      branch_id: branches[0]?.id || '',
      type: 'Sân 5',
      price_per_hour: '',
      image: '',
      description: '',
      status: 'active',
    });
    setModal(true);
  };
  const openEdit = (f) => {
    setEditItem(f);
    setForm({
      name: f.name || '',
      branch_id: f.branch_id || '',
      type: f.type || 'Sân 5',
      price_per_hour: f.price_per_hour || '',
      image: f.image || '',
      description: f.description || '',
      status: f.status || 'active',
    });
    setModal(true);
  };

  const save = async (e) => {
    e.preventDefault();
    const url = editItem ? `${API_BASE_URL}/api/admin/fields/${editItem.id}` : `${API_BASE_URL}/api/admin/fields`;
    const r = await fetch(url, {
      method: editItem ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    });
    if (r.ok) {
      const brName = branches.find((b) => String(b.id) === String(form.branch_id))?.name || '';
      if (editItem) {
        setFields(fields.map((f) => (f.id === editItem.id ? { ...f, ...form, branch_name: brName } : f)));
      } else {
        const d = await r.json();
        setFields([...fields, { ...(d.field || form), id: d.field?.id || Date.now(), branch_name: brName }]);
      }
      setModal(false);
    } else {
      const err = await r.json().catch(() => ({}));
      alert(err.error || err.message || 'Lỗi khi lưu sân!');
    }
  };

  const toggleMaintenance = async (f) => {
    const nextStatus = f.status === 'maintenance' ? 'active' : 'maintenance';
    const payload = { ...f, status: nextStatus };
    try {
      const r = await fetch(`${API_BASE_URL}/api/admin/fields/${f.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (r.ok) {
        setFields(fields.map((item) => (item.id === f.id ? { ...item, status: nextStatus } : item)));
      }
    } catch (e) {
      console.error(e);
    }
  };

  const del = async (id) => {
    if (!window.confirm('Xóa sân thể thao này khỏi hệ thống?')) return;
    const r = await fetch(`${API_BASE_URL}/api/admin/fields/${id}`, { method: 'DELETE' });
    if (r.ok) setFields(fields.filter((f) => f.id !== id));
    else alert('Không thể xóa sân này (có thể đang có lịch đặt sân)!');
  };

  const filtered = fields.filter((f) => {
    const matchQ =
      !q ||
      (f.name || '').toLowerCase().includes(q.toLowerCase()) ||
      (f.type || '').toLowerCase().includes(q.toLowerCase());
    const matchBr = branchFilter === 'ALL' || String(f.branch_id) === String(branchFilter);
    const matchType = typeFilter === 'ALL' || (f.type || '').toLowerCase() === typeFilter.toLowerCase();
    const matchSt =
      statusFilter === 'ALL' ||
      (statusFilter === 'maintenance' ? f.status === 'maintenance' : f.status !== 'maintenance');
    return matchQ && matchBr && matchType && matchSt;
  });

  const activeCount = fields.filter((f) => f.status !== 'maintenance').length;
  const maintCount = fields.filter((f) => f.status === 'maintenance').length;
  const avgPrice =
    fields.length > 0
      ? Math.round(fields.reduce((s, f) => s + Number(f.price_per_hour || 0), 0) / fields.length)
      : 0;

  return (
    <div className="flex-1 flex flex-col gap-4 min-h-0 overflow-hidden">
      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng số sân thể thao</div>
            <div className="text-white font-extrabold text-xl mt-0.5">{fields.length} sân</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Layers size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Đang mở hoạt động</div>
            <div className="text-emerald-400 font-extrabold text-xl mt-0.5">{activeCount} sân</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <CheckCircle2 size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Đang tạm ngưng bảo trì</div>
            <div className="text-amber-400 font-extrabold text-xl mt-0.5">{maintCount} sân</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Wrench size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Đơn giá niêm yết TB</div>
            <div className="text-purple-400 font-extrabold text-xl mt-0.5">{avgPrice.toLocaleString()}đ/h</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <DollarSign size={18} />
          </div>
        </div>
      </div>

      {/* Main Content Box */}
      <div className="flex-1 min-h-0 bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col">
        {/* Filter Bar */}
        <div className="flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3 mb-4 shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none"
            >
              <option value="ALL">Tất cả chi nhánh ({branches.length})</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none"
            >
              <option value="ALL">Tất cả loại sân</option>
              <option value="Sân 5">Sân 5 người</option>
              <option value="Sân 7">Sân 7 người</option>
              <option value="Sân 11">Sân 11 người</option>
              <option value="Cầu lông">Sân Cầu lông</option>
              <option value="Tennis">Sân Tennis</option>
              <option value="Bóng rổ">Sân Bóng rổ</option>
              <option value="Pickleball">Sân Pickleball</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none"
            >
              <option value="ALL">Mọi trạng thái</option>
              <option value="active">Đang hoạt động</option>
              <option value="maintenance">Đang bảo trì</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-56">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Tìm kiếm tên sân..."
                className="w-full bg-slate-900/90 border border-white/10 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
              />
            </div>
            <button
              onClick={openAdd}
              className="flex items-center gap-1.5 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 font-bold text-xs px-3.5 py-1.5 rounded-xl shadow-lg shadow-emerald-500/20 shrink-0 transition-all"
            >
              <Plus size={14} /> Thêm sân mới
            </button>
          </div>
        </div>

        {/* Fields Table */}
        <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-white/[0.07]">
          <table className="w-full text-left border-collapse min-w-[720px]">
            <thead>
              <tr className="text-slate-400 text-[11px] uppercase tracking-wider border-b border-white/10 bg-slate-900/90 sticky top-0 z-10">
                <th className="py-3 px-4 font-semibold">Mã</th>
                <th className="py-3 px-3 font-semibold">Tên sân thể thao</th>
                <th className="py-3 px-3 font-semibold">Chi nhánh trực thuộc</th>
                <th className="py-3 px-3 font-semibold">Phân loại</th>
                <th className="py-3 px-3 font-semibold">Giá niêm yết / giờ</th>
                <th className="py-3 px-3 font-semibold">Trạng thái vận hành</th>
                <th className="py-3 px-4 font-semibold text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500">
                    Không tìm thấy sân thể thao nào phù hợp bộ lọc.
                  </td>
                </tr>
              ) : (
                filtered.map((f) => {
                  const brName =
                    f.branch_name || branches.find((b) => String(b.id) === String(f.branch_id))?.name || 'Cơ sở chính';
                  const isMaint = f.status === 'maintenance';
                  return (
                    <tr key={f.id} className="hover:bg-white/[0.03] transition-colors">
                      <td className="py-3 px-4 text-slate-500 font-mono">#{f.id}</td>
                      <td className="py-3 px-3">
                        <div className="text-white font-semibold">{f.name}</div>
                        {f.description && (
                          <div className="text-[11px] text-slate-500 truncate max-w-[220px]">{f.description}</div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-slate-300">{brName}</td>
                      <td className="py-3 px-3">
                        <span className="bg-blue-500/15 text-blue-300 border border-blue-500/30 px-2.5 py-0.5 rounded-md text-[10px] font-bold">
                          {f.type}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-emerald-400 font-extrabold">
                        {Number(f.price_per_hour || 0).toLocaleString()}đ
                      </td>
                      <td className="py-3 px-3">
                        <button
                          onClick={() => toggleMaintenance(f)}
                          title="Nhấn để chuyển nhanh Hoạt động / Bảo trì"
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[10px] font-bold transition-all ${
                            isMaint
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/30 hover:bg-amber-500/25'
                              : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/25'
                          }`}
                        >
                          <Power size={11} />
                          {isMaint ? 'Đang bảo trì' : 'Đang hoạt động'}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => openEdit(f)}
                            className="p-1.5 bg-white/5 hover:bg-blue-500/20 rounded-lg text-blue-400 border border-white/10 transition-colors"
                            title="Chỉnh sửa sân"
                          >
                            <Edit2 size={13} />
                          </button>
                          <button
                            onClick={() => del(f.id)}
                            className="p-1.5 bg-white/5 hover:bg-rose-500/20 rounded-lg text-rose-400 border border-white/10 transition-colors"
                            title="Xoá sân"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Field Modal */}
      {modal && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#0f1628] border border-white/15 rounded-2xl w-full max-w-md p-5 relative max-h-[90vh] overflow-y-auto shadow-2xl">
            <button
              onClick={() => setModal(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X size={18} />
            </button>
            <h3 className="text-white font-bold text-base mb-4">
              {editItem ? 'Cập nhật Thông tin Sân' : 'Thêm Sân Thể thao Mới'}
            </h3>
            <form onSubmit={save} className="flex flex-col gap-3 text-xs">
              <div>
                <label className="text-slate-300 block mb-1">Tên sân *</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="VD: Sân bóng cỏ nhân tạo A1"
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-slate-300 block mb-1">Chi nhánh *</label>
                  <select
                    required
                    value={form.branch_id}
                    onChange={(e) => setForm({ ...form, branch_id: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  >
                    <option value="">-- Chọn chi nhánh --</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-slate-300 block mb-1">Loại sân</label>
                  <select
                    value={form.type}
                    onChange={(e) => setForm({ ...form, type: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  >
                    <option value="Sân 5">Sân 5</option>
                    <option value="Sân 7">Sân 7</option>
                    <option value="Sân 11">Sân 11</option>
                    <option value="Cầu lông">Sân Cầu lông</option>
                    <option value="Tennis">Sân Tennis</option>
                    <option value="Bóng rổ">Sân Bóng rổ</option>
                    <option value="Pickleball">Sân Pickleball</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-slate-300 block mb-1">Giá thuê / giờ (VNĐ) *</label>
                  <input
                    required
                    type="number"
                    value={form.price_per_hour}
                    onChange={(e) => setForm({ ...form, price_per_hour: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="text-slate-300 block mb-1">Trạng thái</label>
                  <select
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  >
                    <option value="active">Hoạt động</option>
                    <option value="maintenance">Đang bảo trì</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Link ảnh sân (URL)</label>
                <input
                  value={form.image}
                  onChange={(e) => setForm({ ...form, image: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Mô tả chi tiết</label>
                <textarea
                  rows={2}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div className="pt-3 border-t border-white/10 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModal(false)}
                  className="px-4 py-2 rounded-xl bg-white/5 text-slate-300"
                >
                  Huỷ
                </button>
                <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold">
                  Lưu thông tin
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
