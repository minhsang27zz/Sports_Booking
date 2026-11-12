import React, { useState } from 'react';
import {
  Search,
  Plus,
  Edit2,
  Trash2,
  Lock,
  Unlock,
  X,
  UserCheck,
  Store,
  CheckCircle2,
  Ban,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

export default function TabStaff({ staffList = [], setStaffList, branches = [] }) {
  const [q, setQ] = useState('');
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [modal, setModal] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '', branch_id: '' });

  const openAdd = () => {
    setEditItem(null);
    setForm({ name: '', email: '', phone: '', password: 'Password123!', branch_id: branches[0]?.id || '' });
    setModal(true);
  };
  const openEdit = (s) => {
    setEditItem(s);
    setForm({
      name: s.name || '',
      email: s.email || '',
      phone: s.phone || '',
      password: '',
      branch_id: s.branch_id || '',
    });
    setModal(true);
  };

  const save = async (e) => {
    e.preventDefault();
    const url = editItem ? `${API_BASE_URL}/api/admin/staff/${editItem.id}` : `${API_BASE_URL}/api/admin/staff`;
    const r = await fetch(url, {
      method: editItem ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    });
    if (r.ok) {
      const brName = branches.find((b) => String(b.id) === String(form.branch_id))?.name || null;
      if (editItem) {
        setStaffList(staffList.map((s) => (s.id === editItem.id ? { ...s, ...form, branch_name: brName } : s)));
      } else {
        const d = await r.json();
        setStaffList([
          ...staffList,
          { id: d.id || Date.now(), ...form, branch_name: brName, is_locked: false },
        ]);
      }
      setModal(false);
    } else {
      const d = await r.json().catch(() => ({}));
      alert(d.error || d.message || 'Lỗi khi lưu nhân sự!');
    }
  };

  const toggleLock = async (s) => {
    const r = await fetch(`${API_BASE_URL}/api/admin/staff/${s.id}/toggle-lock`, { method: 'POST' });
    if (r.ok) {
      const d = await r.json();
      setStaffList(staffList.map((x) => (x.id === s.id ? { ...x, is_locked: d.is_locked ?? !x.is_locked } : x)));
    }
  };

  const del = async (id) => {
    if (!window.confirm('Xóa tài khoản nhân viên này?')) return;
    const r = await fetch(`${API_BASE_URL}/api/admin/staff/${id}`, { method: 'DELETE' });
    if (r.ok) setStaffList(staffList.filter((s) => s.id !== id));
  };

  const filtered = staffList.filter((s) => {
    const kw = q.toLowerCase();
    const matchQ =
      !kw ||
      (s.name || '').toLowerCase().includes(kw) ||
      (s.email || '').toLowerCase().includes(kw) ||
      (s.phone || '').toLowerCase().includes(kw);
    const matchBr = branchFilter === 'ALL' || String(s.branch_id) === String(branchFilter);
    const matchSt =
      statusFilter === 'ALL' || (statusFilter === 'LOCKED' ? Boolean(s.is_locked) : !s.is_locked);
    return matchQ && matchBr && matchSt;
  });

  const activeCount = staffList.filter((s) => !s.is_locked).length;
  const assignedCount = staffList.filter((s) => s.branch_id || s.branch_name).length;
  const lockedCount = staffList.filter((s) => s.is_locked).length;

  return (
    <div className="flex-1 flex flex-col gap-4 min-h-0 overflow-hidden">
      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng số nhân sự</div>
            <div className="text-white font-extrabold text-xl mt-0.5">{staffList.length} nhân sự</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <UserCheck size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Đang trực hoạt động</div>
            <div className="text-emerald-400 font-extrabold text-xl mt-0.5">{activeCount} nhân sự</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <CheckCircle2 size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Đã phân công chi nhánh</div>
            <div className="text-purple-400 font-extrabold text-xl mt-0.5">{assignedCount} nhân sự</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <Store size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tài khoản tạm khoá</div>
            <div className="text-rose-400 font-extrabold text-xl mt-0.5">{lockedCount} nhân sự</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
            <Lock size={18} />
          </div>
        </div>
      </div>

      {/* Main Content Box */}
      <div className="flex-1 min-h-0 bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col">
        {/* Filter & Action Bar */}
        <div className="flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3 mb-4 shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none"
            >
              <option value="ALL">Tất cả chi nhánh</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none"
            >
              <option value="ALL">Mọi trạng thái</option>
              <option value="ACTIVE">Đang hoạt động</option>
              <option value="LOCKED">Đã bị khoá</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-60">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Tìm tên, email, SĐT nhân viên..."
                className="w-full bg-slate-900/90 border border-white/10 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
              />
            </div>
            <button
              onClick={openAdd}
              className="flex items-center gap-1.5 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 font-bold text-xs px-3.5 py-1.5 rounded-xl shadow-lg shadow-emerald-500/20 shrink-0 transition-all"
            >
              <Plus size={14} /> Thêm nhân viên
            </button>
          </div>
        </div>

        {/* Staff Table */}
        <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-white/[0.07]">
          <table className="w-full text-left border-collapse min-w-[740px]">
            <thead>
              <tr className="text-slate-400 text-[11px] uppercase tracking-wider border-b border-white/10 bg-slate-900/90 sticky top-0 z-10">
                <th className="py-3 px-4 font-semibold">Mã NV</th>
                <th className="py-3 px-3 font-semibold">Họ và tên nhân viên</th>
                <th className="py-3 px-3 font-semibold">Thông tin liên hệ</th>
                <th className="py-3 px-3 font-semibold">Chi nhánh phụ trách</th>
                <th className="py-3 px-3 font-semibold">Trạng thái</th>
                <th className="py-3 px-4 font-semibold text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    Chưa có nhân viên trực sân nào khớp bộ lọc.
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const brName =
                    s.branch_name ||
                    branches.find((b) => String(b.id) === String(s.branch_id))?.name ||
                    'Chưa phân công';
                  return (
                    <tr key={s.id} className="hover:bg-white/[0.03] transition-colors">
                      <td className="py-3 px-4 text-slate-500 font-mono">#{s.id}</td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-xl bg-blue-500/20 border border-blue-500/30 flex items-center justify-center text-blue-300 font-bold text-xs">
                            {(s.name || 'S')[0].toUpperCase()}
                          </div>
                          <div>
                            <div className="text-white font-semibold">{s.name}</div>
                            <div className="text-[10px] text-blue-400">Nhân viên trực sân & Quét QR</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-200">{s.email}</div>
                        <div className="text-[11px] text-slate-400">{s.phone || '—'}</div>
                      </td>
                      <td className="py-3 px-3">
                        <span className="px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-slate-200 text-[11px] font-medium">
                          📍 {brName}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                            s.is_locked
                              ? 'text-rose-300 bg-rose-500/15 border-rose-500/30'
                              : 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
                          }`}
                        >
                          {s.is_locked ? <Ban size={10} /> : <CheckCircle2 size={10} />}
                          {s.is_locked ? 'Đã khoá' : 'Hoạt động'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => toggleLock(s)}
                            title={s.is_locked ? 'Mở khoá' : 'Khoá tài khoản'}
                            className="p-1.5 bg-white/5 hover:bg-amber-500/20 rounded-lg text-amber-400 border border-white/10 transition-colors"
                          >
                            {s.is_locked ? <Unlock size={13} /> : <Lock size={13} />}
                          </button>
                          <button
                            onClick={() => openEdit(s)}
                            title="Sửa thông tin"
                            className="p-1.5 bg-white/5 hover:bg-blue-500/20 rounded-lg text-blue-400 border border-white/10 transition-colors"
                          >
                            <Edit2 size={13} />
                          </button>
                          <button
                            onClick={() => del(s.id)}
                            title="Xoá nhân viên"
                            className="p-1.5 bg-white/5 hover:bg-rose-500/20 rounded-lg text-rose-400 border border-white/10 transition-colors"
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

      {/* Add / Edit Staff Modal */}
      {modal && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#0f1628] border border-white/15 rounded-2xl w-full max-w-md p-5 relative shadow-2xl">
            <button
              onClick={() => setModal(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X size={18} />
            </button>
            <h3 className="text-white font-bold text-base mb-4">
              {editItem ? 'Cập nhật Thông tin Nhân sự' : 'Thêm Nhân viên Trực sân Mới'}
            </h3>
            <form onSubmit={save} className="flex flex-col gap-3 text-xs">
              <div>
                <label className="text-slate-300 block mb-1">Họ và tên *</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Email đăng nhập *</label>
                <input
                  required
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Số điện thoại</label>
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">
                  Mật khẩu {editItem && '(Để trống nếu không đổi)'}
                </label>
                <input
                  type="password"
                  required={!editItem}
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Chi nhánh làm việc</label>
                <select
                  value={form.branch_id}
                  onChange={(e) => setForm({ ...form, branch_id: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                >
                  <option value="">-- Chưa phân công --</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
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
                  Lưu nhân sự
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
