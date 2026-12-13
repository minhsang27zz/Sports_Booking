import React, { useState, useEffect } from 'react';
import DateInput from '../DateInput';
import { formatMatchSchedule, vietnamDateKey } from '../../utils/dateTime';
import { Users, Plus, Search, RefreshCw, DollarSign, Trophy, MapPin, Calendar, Clock, Eye, CheckCircle2, X } from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

const TabMatchmakingAdmin = ({ fields = [], branches = [] }) => {
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sportFilter, setSportFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [selectedSplit, setSelectedSplit] = useState(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [form, setForm] = useState({
    title: '',
    sportType: 'Bóng đá',
    fieldName: '',
    matchDate: vietnamDateKey(),
    timeSlot: '18:00 - 19:30',
    maxPlayers: 10,
    currentPlayers: 5,
    minElo: 1100,
    maxElo: 1600,
    estimatedCost: 400000,
    note: '',
  });

  const fetchPosts = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/matchmaking`);
      const data = await res.json();
      setPosts(Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : []);
    } catch (e) {
      console.error('Lỗi tải danh sách ghép đội:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPosts();
  }, []);

  const handleViewSplitBill = async (post) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/matchmaking/${post.id}/split-bill`);
      const data = await res.json();
      setSelectedSplit({ post, split: data });
    } catch (e) {
      console.error(e);
    }
  };

  const handleCreatePost = async (e) => {
    e.preventDefault();
    try {
      const isTeamMode = (form.matchType || 'team_vs_team') === 'team_vs_team';
      const res = await fetch(`${API_BASE_URL}/api/matchmaking`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: 1,
          title: form.title,
          sport_type: form.sportType,
          match_type: form.matchType || 'team_vs_team',
          team_a_name: form.teamAName || 'FC Chủ Sân SPORTY',
          cost_split_ratio: isTeamMode ? 'Chia đôi 50-50' : 'Chia đều đầu người',
          needed_positions: isTeamMode ? null : 'Đá lẻ tự do (Mọi vị trí)',
          match_date: form.matchDate,
          play_time: form.timeSlot,
          required_players: isTeamMode ? 2 : Number(form.maxPlayers || 5),
          total_court_price: Number(form.estimatedCost || 400000),
          target_elo: Number(form.minElo || 1250),
        }),
      });
      if (res.ok) {
        setShowCreateModal(false);
        fetchPosts();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const filtered = posts.filter((p) => {
    const matchSport = sportFilter === 'ALL' || (p.sportType || p.sport_type || '').toLowerCase().includes(sportFilter.toLowerCase());
    const q = search.toLowerCase();
    const matchSearch =
      !q ||
      (p.title || '').toLowerCase().includes(q) ||
      (p.hostName || p.host_name || '').toLowerCase().includes(q) ||
      (p.team_a_name || '').toLowerCase().includes(q) ||
      (p.fieldName || p.field_name || '').toLowerCase().includes(q);
    return matchSport && matchSearch;
  });

  const totalCostPool = posts.reduce((s, p) => s + Number(p.total_court_price || p.estimatedCost || p.estimated_cost || 300000), 0);
  const openCount = posts.filter((p) => (p.status || 'open').toLowerCase() === 'open').length;

  return (
    <div className="flex-1 flex flex-col gap-4 min-h-0 overflow-y-auto pr-1">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-[#0d1322]/90 border border-white/10 rounded-2xl p-4 shadow-lg">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold uppercase tracking-wider">
              AI Matchmaking B1
            </span>
            <h2 className="text-white font-bold text-lg">Quản lý Kèo Ghép Đội & Chia Tiền Sân</h2>
          </div>
          <p className="text-slate-400 text-xs mt-1">
            Giám sát các phòng ghép trận theo chỉ số ELO Rating, khoảng cách Haversine và chia hóa đơn tự động (Split-Bill)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={fetchPosts}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-xs font-medium transition-all"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin text-emerald-400' : ''} /> Làm mới
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 font-bold text-xs shadow-lg shadow-emerald-500/20 transition-all"
          >
            <Plus size={15} /> Tạo kèo giao lưu mới
          </button>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng số kèo ghép đội</div>
            <div className="text-white font-bold text-xl mt-0.5">{posts.length}</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Users size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Kèo đang mở tuyển</div>
            <div className="text-emerald-400 font-bold text-xl mt-0.5">{openCount}</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <CheckCircle2 size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Dải ELO trung bình</div>
            <div className="text-amber-400 font-bold text-xl mt-0.5">1150 – 1550</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Trophy size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng quỹ chia tiền sân</div>
            <div className="text-purple-400 font-bold text-xl mt-0.5">{totalCostPool.toLocaleString()}đ</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <DollarSign size={18} />
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 bg-[#0d1322]/80 border border-white/10 rounded-xl p-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          {['ALL', 'Bóng đá', 'Cầu lông', 'Tennis', 'Bóng rổ', 'Pickleball'].map((sp) => (
            <button
              key={sp}
              onClick={() => setSportFilter(sp)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                sportFilter === sp
                  ? 'bg-emerald-500 text-slate-950 font-bold shadow'
                  : 'bg-white/5 text-slate-400 hover:text-white hover:bg-white/10'
              }`}
            >
              {sp === 'ALL' ? 'Tất cả môn' : sp}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm tên kèo, chủ phòng, sân..."
            className="w-full bg-slate-900/90 border border-white/10 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
          />
        </div>
      </div>

      {/* Table of Matchmaking Posts */}
      <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl overflow-hidden flex-1 flex flex-col min-h-[280px]">
        <div className="overflow-x-auto flex-1">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/10 bg-white/[0.02] text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-3 px-4">Mã & Tên kèo giao lưu</th>
                <th className="py-3 px-3">Môn & Sân thi đấu</th>
                <th className="py-3 px-3">Thời gian</th>
                <th className="py-3 px-3">Quân số</th>
                <th className="py-3 px-3">Yêu cầu ELO</th>
                <th className="py-3 px-3">Chi phí / Chia tiền</th>
                <th className="py-3 px-4 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500">
                    Chưa có bài đăng ghép đội nào khớp bộ lọc.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const isTeamVsTeam = (p.match_type || (p.required_players <= 2 ? 'team_vs_team' : 'solo_recruit')) === 'team_vs_team';
                  const cur = Number(p.currentPlayers || p.current_players || 1);
                  const max = Number(p.required_players || p.maxPlayers || p.max_players || (isTeamVsTeam ? 2 : 5));
                  const cost = Number(p.total_court_price || p.estimatedCost || p.estimated_cost || 300000);
                  const perShare = Number(p.split_price_per_player || Math.round(cost / Math.max(max, 1)));
                  const isMatched = p.status === 'matched' || Boolean(p.team_b_name) || cur >= max;
                  return (
                    <tr key={p.id} className="hover:bg-white/[0.03] transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 mb-1">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                              isTeamVsTeam
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                            }`}
                          >
                            {isTeamVsTeam ? '⚔️ Cáp Kèo 2 Đội (1v1)' : '🤝 Tuyển Người Đá Chung'}
                          </span>
                          <span className="text-[10px] text-slate-400">{p.field_size || 'Sân 7'}</span>
                        </div>
                        <div className="font-semibold text-white">{p.title || `Kèo thể thao #${p.id}`}</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Chủ kèo: <span className="text-emerald-400">{p.team_a_name || p.hostName || p.host_name || 'Chủ kèo'}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <span className="inline-block px-2 py-0.5 rounded bg-blue-500/15 text-blue-400 border border-blue-500/30 text-[10px] font-bold mb-1">
                          {p.sportType || p.sport_type || 'Bóng đá'}
                        </span>
                        <div className="text-slate-300 text-[11px] flex items-center gap-1">
                          <MapPin size={11} className="text-slate-500 shrink-0" />
                          <span className="truncate max-w-[160px]">{p.branch_name || p.fieldName || p.field_name || 'SPORTY Quận 1'}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-300">
                        <div className="flex items-center gap-1 text-[11px]">
                          <Clock size={11} className="text-emerald-400" />
                          <span>{formatMatchSchedule(p)}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        {isTeamVsTeam ? (
                          <div className="space-y-1">
                            <span
                              className={`inline-block text-[10px] px-2 py-0.5 rounded font-bold border ${
                                isMatched
                                  ? 'bg-amber-500/20 text-amber-300 border-amber-400/40'
                                : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                              }`}
                            >
                              {isMatched ? `🔥 Đủ 2 Đội (${p.team_a_name} vs ${p.team_b_name})` : '🎯 Chờ 1 Đội B nhận kèo'}
                            </span>
                          </div>
                        ) : (
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-white font-bold">
                                {cur}/{max} bạn lẻ
                              </span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                                {cur >= max ? 'Đủ nhóm' : `Cần +${max - cur} người`}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              {p.needed_positions || 'Đá lẻ tự do'}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <span className="px-2 py-1 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-300 font-semibold text-[11px]">
                          ⚡ ELO ~{p.required_elo || p.target_elo || 1250}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-emerald-400 font-bold">{cost.toLocaleString('vi-VN')}đ</div>
                        <div className="text-[10px] text-slate-400">
                          {p.cost_split_ratio || `~${perShare.toLocaleString('vi-VN')}đ`}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          onClick={() => handleViewSplitBill(p)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 text-[11px] font-medium transition-all"
                        >
                          <Eye size={12} /> Chia tiền (Split-Bill)
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Split Bill Modal */}
      {selectedSplit && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0f1628] border border-white/15 rounded-2xl max-w-md w-full p-5 shadow-2xl">
            <div className="flex justify-between items-center pb-3 border-b border-white/10">
              <div>
                <h3 className="text-white font-bold text-base">Chi tiết Chia Tiền Sân (Split-Bill B1)</h3>
                <p className="text-slate-400 text-xs">{selectedSplit.post.title}</p>
              </div>
              <button onClick={() => setSelectedSplit(null)} className="text-slate-400 hover:text-white p-1">
                <X size={18} />
              </button>
            </div>
            <div className="py-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2.5 bg-slate-900/90 border border-white/10 rounded-xl p-3">
                <div>
                  <div className="text-slate-400">Tổng tiền sân dự kiến</div>
                  <div className="text-emerald-400 font-bold text-base mt-0.5">
                    {Number(selectedSplit.split?.totalAmount || selectedSplit.post?.estimatedCost || 300000).toLocaleString()}đ
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Mỗi thành viên đóng</div>
                  <div className="text-amber-400 font-bold text-base mt-0.5">
                    {Number(selectedSplit.split?.amountPerPlayer || 60000).toLocaleString()}đ / người
                  </div>
                </div>
              </div>
              <div className="text-slate-300 font-semibold">Danh sách thành viên chia tiền:</div>
              <div className="max-h-48 overflow-y-auto space-y-1.5">
                {(selectedSplit.split?.participants || []).map((pt, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between bg-white/5 border border-white/5 rounded-lg px-3 py-2"
                  >
                    <div>
                      <div className="text-white font-medium">{pt.name || `Thành viên #${idx + 1}`}</div>
                      <div className="text-[10px] text-slate-400">Vai trò: {pt.role || 'Member'}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-emerald-400 font-bold">{Number(pt.shareAmount || 60000).toLocaleString()}đ</div>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                        {pt.paymentStatus || 'PAID'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="pt-3 border-t border-white/10 flex justify-end">
              <button
                onClick={() => setSelectedSplit(null)}
                className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Official Matchmaking Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreatePost}
            className="bg-[#0f1628] border border-white/15 rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-3 text-xs"
          >
            <div className="flex justify-between items-center pb-2 border-b border-white/10">
              <h3 className="text-white font-bold text-base">Tạo Kèo Giao Lưu Chính Thức Của Sân</h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="text-slate-400 hover:text-white">
                <X size={18} />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="text-slate-300 block mb-1">Tiêu đề kèo giao lưu *</label>
                <input
                  required
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="VD: Giao lưu bóng đá 7 người tối thứ 6 - Trình độ vui vẻ"
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Môn thể thao</label>
                <select
                  value={form.sportType}
                  onChange={(e) => setForm({ ...form, sportType: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                >
                  <option>Bóng đá</option>
                  <option>Cầu lông</option>
                  <option>Tennis</option>
                  <option>Bóng rổ</option>
                  <option>Pickleball</option>
                </select>
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Sân thi đấu</label>
                <input
                  value={form.fieldName}
                  onChange={(e) => setForm({ ...form, fieldName: e.target.value })}
                  placeholder={fields[0]?.name || 'Sân bóng cỏ nhân tạo A'}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="matchmaking-event-date" className="text-slate-300 block mb-1">Ngày thi đấu</label>
                <DateInput
                  id="matchmaking-event-date"
                  value={form.matchDate}
                  onChange={(e) => setForm({ ...form, matchDate: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Khung giờ</label>
                <input
                  value={form.timeSlot}
                  onChange={(e) => setForm({ ...form, timeSlot: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Tổng số người tối đa</label>
                <input
                  type="number"
                  value={form.maxPlayers}
                  onChange={(e) => setForm({ ...form, maxPlayers: Number(e.target.value) })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Tổng chi phí sân (VNĐ)</label>
                <input
                  type="number"
                  value={form.estimatedCost}
                  onChange={(e) => setForm({ ...form, estimatedCost: Number(e.target.value) })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
            </div>
            <div className="pt-3 border-t border-white/10 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 rounded-xl bg-white/5 text-slate-300"
              >
                Huỷ
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold">
                Đăng kèo ngay
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default TabMatchmakingAdmin;

