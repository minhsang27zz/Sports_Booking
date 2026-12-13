import React, { useState } from 'react';
import { formatDateOnly } from '../../utils/dateTime';
import {
  Search,
  Users,
  Shield,
  Lock,
  Unlock,
  Trophy,
  Plus,
  Eye,
  X,
  CheckCircle2,
  Ban,
  UserCog,
  Calendar,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

const ROLE_LABELS = {
  1: { label: 'Quản trị viên', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/30' },
  2: { label: 'Nhân viên sân', cls: 'bg-blue-500/15 text-blue-300 border-blue-500/30' },
  3: { label: 'Khách hàng', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
};

export default function TabUsers({ users = [], setUsers, bookings = [] }) {
  const [q, setQ] = useState('');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [selectedUser, setSelectedUser] = useState(null);
  const [sportProfile, setSportProfile] = useState(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newForm, setNewForm] = useState({
    name: '',
    email: '',
    phone: '',
    password: 'Password123!',
    role_id: 3,
  });
  const [toast, setToast] = useState('');

  const notify = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3000);
  };

  const handleToggleLock = async (u) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/admin/users/${u.id}/toggle-lock`, { method: 'POST' });
      const data = await res.json();
      if (setUsers) {
        setUsers((prev) =>
          prev.map((item) => (item.id === u.id ? { ...item, is_locked: data?.is_locked ?? !item.is_locked } : item))
        );
      }
      notify(`Đã ${u.is_locked ? 'mở khoá' : 'khoá'} tài khoản ${u.name}`);
    } catch (e) {
      console.error(e);
    }
  };

  const handleChangeRole = async (u, newRoleId) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/admin/users/${u.id}/role`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roleId: Number(newRoleId), role_id: Number(newRoleId) }),
      });
      if (res.ok && setUsers) {
        setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, role_id: Number(newRoleId) } : item)));
        notify(`Đã cập nhật quyền của ${u.name}`);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleInspectUser = async (u) => {
    setSelectedUser(u);
    setLoadingProfile(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/users/${u.id}/sport-profile`);
      const data = await res.json();
      setSportProfile({
        elo_rating: data?.elo_rating || data?.eloRating || 1200,
        fair_play_score: data?.fair_play_score || data?.fairPlayScore || 100,
        favorite_sport: data?.favorite_sport || data?.favoriteSport || 'Bóng đá',
        preferred_position: data?.preferred_position || data?.preferredPosition || 'Tiền vệ',
      });
    } catch {
      setSportProfile({
        elo_rating: 1200,
        fair_play_score: 100,
        favorite_sport: 'Bóng đá',
        preferred_position: 'Đa năng',
      });
    } finally {
      setLoadingProfile(false);
    }
  };

  const handleSaveSportProfile = async (e) => {
    e.preventDefault();
    if (!selectedUser || !sportProfile) return;
    try {
      await fetch(`${API_BASE_URL}/api/users/${selectedUser.id}/sport-profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sportProfile),
      });
      notify(`Đã lưu hồ sơ ELO & Fair-play của ${selectedUser.name}`);
      setSelectedUser(null);
    } catch (err) {
      console.error(err);
    }
  };

  const handleCreateUser = async (e) => {
    e.preventDefault();
    try {
      const endpoint =
        Number(newForm.role_id) === 2 ? `${API_BASE_URL}/api/admin/staff` : `${API_BASE_URL}/api/auth/register`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newForm),
      });
      const data = await res.json();
      if (res.ok) {
        const created = data?.user || {
          id: Date.now(),
          ...newForm,
          is_locked: false,
        };
        if (setUsers) setUsers((prev) => [created, ...prev]);
        setShowAddModal(false);
        setNewForm({ name: '', email: '', phone: '', password: 'Password123!', role_id: 3 });
        notify(`Đã tạo tài khoản ${created.name} thành công!`);
      } else {
        alert(data?.message || data?.error || 'Không thể tạo tài khoản');
      }
    } catch (err) {
      console.error(err);
    }
  };

  const filtered = users.filter((u) => {
    const matchRole = roleFilter === 'ALL' || Number(u.role_id || 3) === Number(roleFilter);
    const matchStatus =
      statusFilter === 'ALL' || (statusFilter === 'LOCKED' ? Boolean(u.is_locked) : !u.is_locked);
    const kw = q.toLowerCase();
    const matchQ =
      !kw ||
      (u.name || '').toLowerCase().includes(kw) ||
      (u.email || '').toLowerCase().includes(kw) ||
      (u.phone || '').toLowerCase().includes(kw);
    return matchRole && matchStatus && matchQ;
  });

  const customerCount = users.filter((u) => Number(u.role_id || 3) === 3).length;
  const staffAndAdminCount = users.filter((u) => Number(u.role_id) === 1 || Number(u.role_id) === 2).length;
  const lockedCount = users.filter((u) => u.is_locked).length;

  const userBookings = selectedUser
    ? bookings.filter(
        (b) =>
          b.user_id === selectedUser.id ||
          (b.username && selectedUser.name && b.username.toLowerCase() === selectedUser.name.toLowerCase())
      )
    : [];

  return (
    <div className="flex-1 flex flex-col gap-4 min-h-0 overflow-hidden">
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 bg-emerald-500 text-slate-950 font-bold text-xs px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2">
          <CheckCircle2 size={15} /> {toast}
        </div>
      )}

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng tài khoản hệ thống</div>
            <div className="text-white font-extrabold text-xl mt-0.5">{users.length}</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Users size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Khách hàng đặt sân</div>
            <div className="text-emerald-400 font-extrabold text-xl mt-0.5">{customerCount}</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <Trophy size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Quản trị & Nhân sự</div>
            <div className="text-purple-400 font-extrabold text-xl mt-0.5">{staffAndAdminCount}</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <Shield size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tài khoản đang khoá</div>
            <div className="text-rose-400 font-extrabold text-xl mt-0.5">{lockedCount}</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
            <Lock size={18} />
          </div>
        </div>
      </div>

      {/* Main Panel */}
      <div className="flex-1 min-h-0 bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col">
        {/* Filter & Action Bar */}
        <div className="flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3 mb-4 shrink-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            {[
              { id: 'ALL', label: `Tất cả (${users.length})` },
              { id: '3', label: `Khách hàng (${customerCount})` },
              { id: '2', label: 'Nhân sự' },
              { id: '1', label: 'Quản trị viên' },
            ].map((tabItem) => (
              <button
                key={tabItem.id}
                onClick={() => setRoleFilter(tabItem.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                  roleFilter === tabItem.id
                    ? 'bg-emerald-500 text-slate-950 shadow'
                    : 'bg-white/5 text-slate-400 hover:text-white hover:bg-white/10'
                }`}
              >
                {tabItem.label}
              </button>
            ))}

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-300 focus:outline-none"
            >
              <option value="ALL">Mọi trạng thái</option>
              <option value="ACTIVE">Đang hoạt động</option>
              <option value="LOCKED">Đã bị khoá</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-64">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Tìm tên, email, số điện thoại..."
                className="w-full bg-slate-900/90 border border-white/10 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
              />
            </div>
            <button
              onClick={() => setShowAddModal(true)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 font-bold text-xs shadow-lg shadow-emerald-500/20 shrink-0 transition-all"
            >
              <Plus size={14} /> Thêm tài khoản
            </button>
          </div>
        </div>

        {/* Users Table */}
        <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-white/[0.07]">
          <table className="w-full text-left border-collapse min-w-[760px]">
            <thead>
              <tr className="text-slate-400 text-[11px] uppercase tracking-wider border-b border-white/10 bg-slate-900/90 sticky top-0 z-10">
                <th className="py-3 px-4 font-semibold">ID</th>
                <th className="py-3 px-3 font-semibold">Người dùng</th>
                <th className="py-3 px-3 font-semibold">Liên hệ</th>
                <th className="py-3 px-3 font-semibold">Phân quyền (RBAC)</th>
                <th className="py-3 px-3 font-semibold">Trạng thái</th>
                <th className="py-3 px-4 font-semibold text-right">Thao tác quản trị</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    Không tìm thấy người dùng nào phù hợp.
                  </td>
                </tr>
              ) : (
                filtered.map((u) => {
                  const roleInfo = ROLE_LABELS[u.role_id || 3] || ROLE_LABELS[3];
                  return (
                    <tr key={u.id} className="hover:bg-white/[0.03] transition-colors">
                      <td className="py-3 px-4 text-slate-500 font-mono">#{u.id}</td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500/25 to-teal-500/25 border border-emerald-500/30 flex items-center justify-center text-emerald-300 font-extrabold text-xs shrink-0">
                            {(u.name || 'U')[0].toUpperCase()}
                          </div>
                          <div>
                            <div className="text-white font-semibold">{u.name}</div>
                            <div className="text-[10px] text-slate-500">Thành viên SPORTY</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-200">{u.email || '—'}</div>
                        <div className="text-[11px] text-slate-400">{u.phone || 'Chưa cập nhật SĐT'}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2">
                          <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${roleInfo.cls}`}>
                            {roleInfo.label}
                          </span>
                          <select
                            value={u.role_id || 3}
                            onChange={(e) => handleChangeRole(u, e.target.value)}
                            className="bg-slate-900 border border-white/10 rounded-lg px-2 py-0.5 text-[11px] text-slate-300 focus:outline-none"
                            title="Đổi vai trò người dùng"
                          >
                            <option value={3}>Khách hàng</option>
                            <option value={2}>Nhân sự</option>
                            <option value={1}>Admin</option>
                          </select>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        {u.is_locked ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[10px] font-bold">
                            <Ban size={10} /> Đã khoá
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                            <CheckCircle2 size={10} /> Hoạt động
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => handleInspectUser(u)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 text-[11px] font-semibold transition-all"
                          >
                            <Eye size={12} /> ELO & Lịch sử
                          </button>
                          <button
                            onClick={() => handleToggleLock(u)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-all ${
                              u.is_locked
                                ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-500/30'
                                : 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border-amber-500/30'
                            }`}
                          >
                            {u.is_locked ? <Unlock size={12} /> : <Lock size={12} />}
                            {u.is_locked ? 'Mở khoá' : 'Khoá'}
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

      {/* Inspect User ELO & Booking History Modal */}
      {selectedUser && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0f1628] border border-white/15 rounded-2xl max-w-xl w-full p-5 shadow-2xl space-y-4 text-xs max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center pb-3 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400 font-bold text-base">
                  {(selectedUser.name || 'U')[0].toUpperCase()}
                </div>
                <div>
                  <h3 className="text-white font-bold text-base">{selectedUser.name}</h3>
                  <p className="text-slate-400 text-xs">
                    {selectedUser.email} • {selectedUser.phone || 'Chưa có SĐT'}
                  </p>
                </div>
              </div>
              <button onClick={() => setSelectedUser(null)} className="text-slate-400 hover:text-white p-1">
                <X size={18} />
              </button>
            </div>

            {/* Sport Profile Editor */}
            {loadingProfile ? (
              <div className="py-6 text-center text-slate-400">Đang tải hồ sơ thể thao...</div>
            ) : (
              sportProfile && (
                <form onSubmit={handleSaveSportProfile} className="space-y-3 bg-slate-900/80 border border-white/10 rounded-xl p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-emerald-400 flex items-center gap-1.5">
                      <Trophy size={14} /> Hồ sơ Thể thao & Chỉ số Ghép đội (ELO / Fair-play)
                    </span>
                    <button
                      type="submit"
                      className="px-3 py-1 rounded-lg bg-emerald-500 text-slate-950 font-bold text-[11px]"
                    >
                      Lưu chỉ số
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div>
                      <label className="text-slate-400 text-[11px] block mb-1">Điểm ELO Rating</label>
                      <input
                        type="number"
                        value={sportProfile.elo_rating}
                        onChange={(e) => setSportProfile({ ...sportProfile, elo_rating: Number(e.target.value) })}
                        className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-amber-400 font-bold"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 text-[11px] block mb-1">Điểm Fair-play</label>
                      <input
                        type="number"
                        max={100}
                        value={sportProfile.fair_play_score}
                        onChange={(e) => setSportProfile({ ...sportProfile, fair_play_score: Number(e.target.value) })}
                        className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-emerald-400 font-bold"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 text-[11px] block mb-1">Môn sở trường</label>
                      <input
                        value={sportProfile.favorite_sport}
                        onChange={(e) => setSportProfile({ ...sportProfile, favorite_sport: e.target.value })}
                        className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 text-[11px] block mb-1">Vị trí thi đấu</label>
                      <input
                        value={sportProfile.preferred_position}
                        onChange={(e) => setSportProfile({ ...sportProfile, preferred_position: e.target.value })}
                        className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                      />
                    </div>
                  </div>
                </form>
              )
            )}

            {/* User's Booking History */}
            <div>
              <div className="text-slate-300 font-bold mb-2 flex items-center gap-1.5">
                <Calendar size={14} className="text-blue-400" /> Lịch sử đặt sân của người dùng ({userBookings.length} đơn)
              </div>
              <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                {userBookings.length === 0 ? (
                  <div className="py-6 text-center text-slate-500 bg-white/[0.02] rounded-xl border border-white/5">
                    Người dùng này chưa có đơn đặt sân nào.
                  </div>
                ) : (
                  userBookings.map((bk) => (
                    <div
                      key={bk.id}
                      className="flex items-center justify-between bg-white/[0.03] border border-white/10 rounded-xl px-3 py-2"
                    >
                      <div>
                        <div className="text-white font-semibold">
                          #{bk.id} • {bk.fieldName || `Sân bóng #${bk.field_id || 1}`}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Ngày đặt: {formatDateOnly(bk.booking_date)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-emerald-400 font-bold">{Number(bk.total_price || 0).toLocaleString()}đ</div>
                        <div className="text-[10px] text-slate-400">{bk.status}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add User Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateUser}
            className="bg-[#0f1628] border border-white/15 rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-3 text-xs"
          >
            <div className="flex justify-between items-center pb-2 border-b border-white/10">
              <h3 className="text-white font-bold text-base flex items-center gap-2">
                <UserCog size={18} className="text-emerald-400" /> Tạo Tài Khoản Người Dùng Mới
              </h3>
              <button type="button" onClick={() => setShowAddModal(false)} className="text-slate-400 hover:text-white">
                <X size={18} />
              </button>
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Họ và tên *</label>
              <input
                required
                value={newForm.name}
                onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
                placeholder="Nguyễn Văn A"
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Địa chỉ Email *</label>
              <input
                required
                type="email"
                value={newForm.email}
                onChange={(e) => setNewForm({ ...newForm, email: e.target.value })}
                placeholder="khachhang@sporty.vn"
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-300 block mb-1">Số điện thoại</label>
                <input
                  value={newForm.phone}
                  onChange={(e) => setNewForm({ ...newForm, phone: e.target.value })}
                  placeholder="0901234567"
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Vai trò hệ thống</label>
                <select
                  value={newForm.role_id}
                  onChange={(e) => setNewForm({ ...newForm, role_id: Number(e.target.value) })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                >
                  <option value={3}>Khách hàng</option>
                  <option value={2}>Nhân viên sân</option>
                  <option value={1}>Quản trị viên</option>
                </select>
              </div>
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Mật khẩu khởi tạo *</label>
              <input
                required
                type="text"
                value={newForm.password}
                onChange={(e) => setNewForm({ ...newForm, password: e.target.value })}
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div className="pt-3 border-t border-white/10 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="px-4 py-2 rounded-xl bg-white/5 text-slate-300"
              >
                Huỷ
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold">
                Tạo tài khoản
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
