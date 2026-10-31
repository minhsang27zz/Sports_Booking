import React, { useState, useEffect } from 'react';
import { 
  Users, Plus, Search, Filter, Calendar, MapPin, Trophy, DollarSign, 
  CheckCircle, AlertCircle, ArrowRight, Shield, Award, Clock, Share2, Sparkles, X
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';

const SPORTS = [
  { id: 'all', name: 'Tất cả', icon: '🏆' },
  { id: 'Bóng đá', name: 'Bóng đá', icon: '⚽' },
  { id: 'Cầu lông', name: 'Cầu lông', icon: '🏸' },
  { id: 'Bóng rổ', name: 'Bóng rổ', icon: '🏀' },
  { id: 'Tennis', name: 'Tennis', icon: '🎾' },
];

export default function Matchmaking() {
  const [matches, setMatches] = useState([]);
  const [recommendations, setRecommendations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedSport, setSelectedSport] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [user, setUser] = useState(null);
  
  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showSplitBillModal, setShowSplitBillModal] = useState(false);
  const [selectedSplitBill, setSelectedSplitBill] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('user');
      if (stored) {
        setUser(JSON.parse(stored));
      }
    } catch (e) {
      console.error(e);
    }
  }, []);

  const fetchMatches = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/matchmaking`);
      if (res.ok) {
        const data = await res.json();
        setMatches(Array.isArray(data) ? data : (data.data || []));
      }
    } catch (err) {
      console.error('Lỗi tải danh sách kèo ghép đội:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchRecommendations = async (userId) => {
    if (!userId) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/matchmaking/recommendations/${userId}`);
      if (res.ok) {
        const data = await res.json();
        setRecommendations(data.recommendations || (Array.isArray(data) ? data : []));
      }
    } catch (err) {
      console.error('Lỗi tải gợi ý ghép đội:', err);
    }
  };

  useEffect(() => {
    fetchMatches();
  }, []);

  useEffect(() => {
    if (user?.id) {
      fetchRecommendations(user.id);
    }
  }, [user]);

  const handleJoinMatch = async (matchId) => {
    if (!user) {
      setActionMsg({ type: 'error', text: 'Vui lòng đăng nhập để tham gia kèo giao lưu!' });
      return;
    }
    try {
      const res = await fetch(`${API_BASE_URL}/api/matchmaking/${matchId}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.id, username: user.name || user.username }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setActionMsg({ type: 'success', text: '🎉 Chúc mừng! Bạn đã tham gia kèo thành công.' });
        fetchMatches();
        if (user?.id) fetchRecommendations(user.id);
      } else {
        setActionMsg({ type: 'error', text: data.message || 'Không thể tham gia kèo lúc này!' });
      }
    } catch (err) {
      setActionMsg({ type: 'error', text: 'Lỗi kết nối máy chủ!' });
    }
    setTimeout(() => setActionMsg(null), 4000);
  };

  const handleViewSplitBill = async (matchId) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/matchmaking/${matchId}/split-bill`);
      if (res.ok) {
        const data = await res.json();
        setSelectedSplitBill(data.splitBill || data);
        setShowSplitBillModal(true);
      } else {
        setActionMsg({ type: 'error', text: 'Chưa có thông tin chia tiền cho kèo này.' });
        setTimeout(() => setActionMsg(null), 3000);
      }
    } catch (err) {
      console.error('Lỗi xem bảng chia tiền:', err);
    }
  };

  const filteredMatches = matches.filter(m => {
    const matchSport = selectedSport === 'all' || (m.sport_type || m.sport || '').toLowerCase() === selectedSport.toLowerCase();
    const q = searchQuery.toLowerCase();
    const matchText = !q || (m.title || '').toLowerCase().includes(q) || (m.branch_name || '').toLowerCase().includes(q) || (m.field_name || '').toLowerCase().includes(q);
    return matchSport && matchText;
  });

  return (
    <div className="min-h-screen text-gray-200 pb-20 pt-28 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      {/* Header Banner */}
      <div className="relative rounded-3xl p-6 sm:p-10 mb-8 overflow-hidden bg-gradient-to-r from-slate-900/90 via-emerald-950/40 to-slate-900/90 border border-white/10 shadow-2xl backdrop-blur-xl">
        <div className="absolute -right-10 -bottom-10 w-64 h-64 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center md:justify-between gap-6">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-500/30 text-emerald-400 text-xs font-semibold uppercase tracking-wider mb-3">
              <Sparkles size={14} /> Phân hệ Ghép đội Thông minh B1
            </div>
            <h1 className="text-3xl sm:text-4xl font-black text-white tracking-tight leading-tight">
              Ghép Đội & Tìm Bạn Giao Lưu Thể Thao
            </h1>
            <p className="mt-2 text-sm sm:text-base text-gray-400 leading-relaxed">
              Tự động gợi ý đối thủ tương thích theo điểm <strong>ELO Rating</strong>, khoảng cách địa lý và hỗ trợ <strong>tự động chia đều tiền sân</strong> (Split Bill) minh bạch, sòng phẳng!
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              onClick={() => setShowCreateModal(true)}
              className="flex items-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-white font-bold text-sm shadow-lg shadow-emerald-500/25 transition-all transform hover:-translate-y-0.5 active:translate-y-0"
            >
              <Plus size={18} /> Đăng Kèo Giao Lưu
            </button>
          </div>
        </div>
      </div>

      {/* Thông báo thao tác */}
      {actionMsg && (
        <div className={`mb-6 p-4 rounded-xl flex items-center gap-3 text-sm font-medium transition-all ${
          actionMsg.type === 'success' 
            ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300' 
            : 'bg-rose-500/20 border border-rose-500/40 text-rose-300'
        }`}>
          {actionMsg.type === 'success' ? <CheckCircle size={18} /> : <AlertCircle size={18} />}
          <span>{actionMsg.text}</span>
        </div>
      )}

      {/* AI Recommendation Section (Nếu có) */}
      {recommendations.length > 0 && (
        <div className="mb-10">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-amber-400/20 text-amber-400 border border-amber-400/30">
                <Trophy size={16} />
              </div>
              <h2 className="text-lg font-bold text-white">Gợi Ý Kèo Phù Hợp Nhất Cho Bạn (AI Matching)</h2>
            </div>
            <span className="text-xs text-amber-400/90 font-medium">Khớp ELO & Vị Trí</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {recommendations.slice(0, 3).map((rec, i) => (
              <div key={i} className="relative rounded-2xl p-5 bg-gradient-to-b from-amber-500/10 via-slate-900/60 to-slate-900/90 border border-amber-500/30 shadow-xl hover:border-amber-500/60 transition-all group">
                <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-amber-400/20 border border-amber-400/30 text-amber-300 text-xs font-bold flex items-center gap-1">
                  <Sparkles size={12} /> {rec.compatibility_score || 95}% Phù Hợp
                </div>
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-xl">{rec.sport === 'Cầu lông' ? '🏸' : rec.sport === 'Bóng rổ' ? '🏀' : rec.sport === 'Tennis' ? '🎾' : '⚽'}</span>
                  <h3 className="font-bold text-white text-base group-hover:text-amber-300 transition-colors truncate max-w-[180px]">
                    {rec.title}
                  </h3>
                </div>
                <div className="space-y-1.5 text-xs text-gray-300 mb-4">
                  <div className="flex items-center gap-2 text-gray-400">
                    <MapPin size={13} className="text-emerald-400 shrink-0" />
                    <span className="truncate">{rec.branch_name || 'Chi nhánh trung tâm'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-gray-400">
                    <Calendar size={13} className="text-blue-400 shrink-0" />
                    <span>{rec.play_time || '18:00 - 20:00 hôm nay'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-gray-400">
                    <Award size={13} className="text-amber-400 shrink-0" />
                    <span>Trình độ ELO: <strong>{rec.required_elo || '1200 - 1400'}</strong></span>
                  </div>
                </div>
                <div className="flex items-center justify-between pt-3 border-t border-white/10">
                  <span className="text-xs text-emerald-400 font-semibold">
                    {rec.cost_per_person ? `${Number(rec.cost_per_person).toLocaleString()}đ/người` : 'Miễn phí'}
                  </span>
                  <button
                    onClick={() => handleJoinMatch(rec.id)}
                    className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1 transition-all"
                  >
                    Ghép Kèo <ArrowRight size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Bộ lọc & Tìm kiếm */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 mb-6">
        {/* Tab Sports */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
          {SPORTS.map(s => (
            <button
              key={s.id}
              onClick={() => setSelectedSport(s.id)}
              className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all whitespace-nowrap ${
                selectedSport === s.id
                  ? 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/25'
                  : 'bg-slate-900/60 text-gray-400 hover:text-white hover:bg-slate-800 border border-white/5'
              }`}
            >
              <span>{s.icon}</span>
              <span>{s.name}</span>
            </button>
          ))}
        </div>

        {/* Thanh tìm kiếm */}
        <div className="relative min-w-[260px] md:max-w-xs">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm theo sân, địa chỉ, tiêu đề..."
            className="w-full bg-slate-900/80 border border-white/10 rounded-xl pl-9 pr-4 py-2 text-xs sm:text-sm text-white placeholder-gray-500 focus:outline-none focus:border-emerald-500 transition-colors"
          />
        </div>
      </div>

      {/* Danh sách các kèo giao lưu */}
      {loading ? (
        <div className="py-20 text-center text-gray-400 text-sm flex flex-col items-center justify-center gap-3">
          <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
          <span>Đang kết nối hệ thống Ghép đội...</span>
        </div>
      ) : filteredMatches.length === 0 ? (
        <div className="py-16 text-center bg-slate-900/40 rounded-3xl border border-white/5 p-8">
          <Users size={40} className="mx-auto text-gray-600 mb-3" />
          <h3 className="text-base font-bold text-gray-300">Chưa có bài đăng ghép đội nào</h3>
          <p className="text-xs text-gray-500 mt-1 max-w-sm mx-auto">
            Hãy là người tiên phong tạo kèo đầu tiên để mời bạn bè và đối thủ trong khu vực cùng tham gia!
          </p>
          <button
            onClick={() => setShowCreateModal(true)}
            className="mt-4 px-4 py-2 rounded-xl bg-emerald-500 text-white text-xs font-bold hover:bg-emerald-400 transition-all inline-flex items-center gap-1.5"
          >
            <Plus size={14} /> Tạo Kèo Ngay
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredMatches.map((m) => {
            const currentPlayers = m.current_players || 1;
            const maxPlayers = m.max_players || 4;
            const isFull = currentPlayers >= maxPlayers;
            const pct = Math.min(100, Math.round((currentPlayers / maxPlayers) * 100));

            return (
              <div 
                key={m.id} 
                className="bg-slate-900/70 border border-white/10 rounded-2xl p-5 hover:border-emerald-500/50 transition-all flex flex-col justify-between group shadow-lg"
              >
                <div>
                  {/* Header thẻ */}
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-slate-950 font-black text-sm shadow-md">
                        {(m.host_name || m.username || 'U')[0].toUpperCase()}
                      </div>
                      <div>
                        <h4 className="text-xs font-bold text-white leading-none">{m.host_name || m.username || 'Chủ kèo'}</h4>
                        <span className="text-[10px] text-gray-400">Đăng lúc {m.created_at ? new Date(m.created_at).toLocaleDateString('vi-VN') : 'gần đây'}</span>
                      </div>
                    </div>
                    <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                      isFull 
                        ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30' 
                        : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                    }`}>
                      {isFull ? 'Đã đủ slot' : `Còn ${maxPlayers - currentPlayers} chỗ`}
                    </span>
                  </div>

                  {/* Tiêu đề & mô tả */}
                  <h3 className="text-base font-bold text-white group-hover:text-emerald-400 transition-colors line-clamp-1 mb-1">
                    {m.title || 'Kèo giao lưu thể thao'}
                  </h3>
                  <p className="text-xs text-gray-400 line-clamp-2 mb-4 leading-relaxed">
                    {m.description || 'Tìm bạn chơi giao lưu nâng cao kỹ năng, vui vẻ, fair-play!'}
                  </p>

                  {/* Thông số trận */}
                  <div className="bg-black/30 rounded-xl p-3 border border-white/5 space-y-2 mb-4 text-xs">
                    <div className="flex items-center justify-between text-gray-300">
                      <span className="text-gray-500 flex items-center gap-1.5"><MapPin size={12} className="text-emerald-400" /> Sân thi đấu:</span>
                      <span className="font-semibold text-white truncate max-w-[170px]">{m.field_name || m.branch_name || 'Sân tiêu chuẩn'}</span>
                    </div>
                    <div className="flex items-center justify-between text-gray-300">
                      <span className="text-gray-500 flex items-center gap-1.5"><Calendar size={12} className="text-blue-400" /> Thời gian:</span>
                      <span className="font-semibold text-white">{m.play_time || '18:00 - 20:00'}</span>
                    </div>
                    <div className="flex items-center justify-between text-gray-300">
                      <span className="text-gray-500 flex items-center gap-1.5"><Trophy size={12} className="text-amber-400" /> ELO yêu cầu:</span>
                      <span className="font-semibold text-amber-400">{m.required_elo || '1000 - 1500'}</span>
                    </div>
                  </div>

                  {/* Thanh tiến độ số lượng người */}
                  <div className="mb-4">
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-gray-400 flex items-center gap-1"><Users size={12} /> Thành viên tham gia:</span>
                      <span className="font-bold text-emerald-400">{currentPlayers}/{maxPlayers} người</span>
                    </div>
                    <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
                      <div 
                        className={`h-full rounded-full transition-all duration-500 ${isFull ? 'bg-rose-500' : 'bg-emerald-500'}`} 
                        style={{ width: `${pct}%` }} 
                      />
                    </div>
                  </div>
                </div>

                {/* Footer & Nút thao tác */}
                <div className="pt-3 border-t border-white/5 flex items-center justify-between gap-2">
                  <div>
                    <span className="text-[10px] text-gray-500 block leading-tight">Chia tiền sân:</span>
                    <span className="text-sm font-black text-emerald-400">
                      {m.cost_per_person ? `${Number(m.cost_per_person).toLocaleString()}đ/người` : 'Thoả thuận'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {m.split_bill_enabled && (
                      <button
                        onClick={() => handleViewSplitBill(m.id)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-gray-300 hover:text-white text-xs font-semibold border border-white/10 transition-colors"
                        title="Xem chi tiết chia tiền sân"
                      >
                        Bảng Tiền
                      </button>
                    )}
                    <button
                      disabled={isFull}
                      onClick={() => handleJoinMatch(m.id)}
                      className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${
                        isFull
                          ? 'bg-slate-800 text-gray-500 cursor-not-allowed'
                          : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md shadow-emerald-500/20'
                      }`}
                    >
                      {isFull ? 'Đã Đầy' : 'Tham Gia'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* MODAL 1: TẠO KÈO GIAO LƯU */}
      {showCreateModal && (
        <CreateMatchModal
          user={user}
          onClose={() => setShowCreateModal(false)}
          onSuccess={() => {
            setShowCreateModal(false);
            fetchMatches();
            setActionMsg({ type: 'success', text: '✅ Đã tạo kèo giao lưu thành công!' });
            setTimeout(() => setActionMsg(null), 3000);
          }}
        />
      )}

      {/* MODAL 2: XEM BẢNG CHIA TIỀN SÂN (SPLIT BILL) */}
      {showSplitBillModal && selectedSplitBill && (
        <SplitBillModal
          splitBill={selectedSplitBill}
          onClose={() => setShowSplitBillModal(false)}
        />
      )}
    </div>
  );
}

// Sub-component: Modal tạo kèo mới
function CreateMatchModal({ user, onClose, onSuccess }) {
  const [formData, setFormData] = useState({
    title: '',
    sport_type: 'Bóng đá',
    branch_name: 'Chi nhánh Quận 7',
    field_name: 'Sân bóng số 1',
    play_time: '18:00 - 20:00',
    max_players: 4,
    total_cost: 320000,
    split_bill_enabled: true,
    required_elo: '1200 - 1500',
    description: '',
  });
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const costPerPerson = formData.split_bill_enabled && formData.max_players > 0
    ? Math.round(formData.total_cost / formData.max_players)
    : 0;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.title.trim()) {
      setErr('Vui lòng nhập tiêu đề kèo!');
      return;
    }
    setLoading(true);
    setErr('');
    try {
      const res = await fetch(`${API_BASE_URL}/api/matchmaking`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...formData,
          userId: user?.id || 1,
          host_name: user?.name || user?.username || 'Chủ kèo',
          cost_per_person: costPerPerson,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        onSuccess();
      } else {
        setErr(data.message || 'Lỗi khi tạo kèo ghép đội!');
      }
    } catch (e) {
      setErr('Lỗi kết nối máy chủ!');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="bg-[#0f1523] border border-white/15 rounded-3xl w-full max-w-lg p-6 shadow-2xl relative max-h-[90vh] overflow-y-auto">
        <button 
          onClick={onClose}
          className="absolute right-5 top-5 text-gray-400 hover:text-white p-1 rounded-lg hover:bg-white/5"
        >
          <X size={18} />
        </button>

        <h3 className="text-xl font-bold text-white mb-1 flex items-center gap-2">
          <span>⚽</span> Đăng Kèo Giao Lưu Thể Thao
        </h3>
        <p className="text-xs text-gray-400 mb-5">Hệ thống sẽ tự động ghép người chơi và chia đều tiền sân.</p>

        {err && (
          <div className="mb-4 p-3 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-300 text-xs font-semibold">
            {err}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="text-xs text-gray-300 font-semibold block mb-1">Tiêu đề kèo giao lưu *</label>
            <input
              type="text"
              required
              value={formData.title}
              onChange={e => setFormData({ ...formData, title: e.target.value })}
              placeholder="VD: Tìm 2 bạn giao lưu bóng đá sân 7 vui vẻ"
              className="w-full bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-gray-300 font-semibold block mb-1">Môn thể thao</label>
              <select
                value={formData.sport_type}
                onChange={e => setFormData({ ...formData, sport_type: e.target.value })}
                className="w-full bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="Bóng đá">⚽ Bóng đá</option>
                <option value="Cầu lông">🏸 Cầu lông</option>
                <option value="Bóng rổ">🏀 Bóng rổ</option>
                <option value="Tennis">🎾 Tennis</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-gray-300 font-semibold block mb-1">Khung giờ đá</label>
              <input
                type="text"
                value={formData.play_time}
                onChange={e => setFormData({ ...formData, play_time: e.target.value })}
                placeholder="VD: 18:00 - 20:00"
                className="w-full bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-emerald-500"
              >
              </input>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-gray-300 font-semibold block mb-1">Chi nhánh</label>
              <input
                type="text"
                value={formData.branch_name}
                onChange={e => setFormData({ ...formData, branch_name: e.target.value })}
                className="w-full bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="text-xs text-gray-300 font-semibold block mb-1">Mức ELO mong muốn</label>
              <input
                type="text"
                value={formData.required_elo}
                onChange={e => setFormData({ ...formData, required_elo: e.target.value })}
                placeholder="VD: 1200 - 1400"
                className="w-full bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Chia tiền sân */}
          <div className="bg-slate-900/90 rounded-2xl p-4 border border-white/10 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs font-bold text-white block">Tự động chia đều tiền sân (Split Bill)</span>
                <span className="text-[11px] text-gray-400">Hệ thống tự chia đều chi phí cho từng thành viên</span>
              </div>
              <input
                type="checkbox"
                checked={formData.split_bill_enabled}
                onChange={e => setFormData({ ...formData, split_bill_enabled: e.target.checked })}
                className="w-4 h-4 accent-emerald-500 rounded"
              />
            </div>

            {formData.split_bill_enabled && (
              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-white/5">
                <div>
                  <label className="text-[11px] text-gray-400 block mb-1">Tổng tiền sân (VNĐ)</label>
                  <input
                    type="number"
                    value={formData.total_cost}
                    onChange={e => setFormData({ ...formData, total_cost: Number(e.target.value) })}
                    className="w-full bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-gray-400 block mb-1">Số người tối đa</label>
                  <input
                    type="number"
                    min="2"
                    max="30"
                    value={formData.max_players}
                    onChange={e => setFormData({ ...formData, max_players: Number(e.target.value) })}
                    className="w-full bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div className="col-span-2 bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-2.5 text-center">
                  <span className="text-xs text-gray-300">Mỗi người cần đóng dự kiến: </span>
                  <strong className="text-emerald-400 text-sm">{costPerPerson.toLocaleString()} đ</strong>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="text-xs text-gray-300 font-semibold block mb-1">Mô tả thêm / Lời nhắn</label>
            <textarea
              rows="2"
              value={formData.description}
              onChange={e => setFormData({ ...formData, description: e.target.value })}
              placeholder="VD: Cần người đá vị trí tiền vệ, anh em đá vui vẻ không cay cú..."
              className="w-full bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-400 hover:text-white bg-slate-800 hover:bg-slate-700"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2 rounded-xl text-xs font-bold text-slate-950 bg-emerald-500 hover:bg-emerald-400 shadow-lg shadow-emerald-500/20"
            >
              {loading ? 'Đang tạo...' : 'Xác Nhận Đăng Kèo'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Sub-component: Modal xem bảng chia tiền
function SplitBillModal({ splitBill, onClose }) {
  const participants = splitBill.participants || [
    { name: 'Chủ kèo', amount: splitBill.cost_per_person || 80000, status: 'Đã thanh toán' },
  ];

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="bg-[#0f1523] border border-white/15 rounded-3xl w-full max-w-md p-6 shadow-2xl relative">
        <button 
          onClick={onClose}
          className="absolute right-5 top-5 text-gray-400 hover:text-white p-1 rounded-lg hover:bg-white/5"
        >
          <X size={18} />
        </button>

        <div className="text-center mb-5">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center mx-auto mb-2 text-xl">
            💳
          </div>
          <h3 className="text-lg font-bold text-white">Bảng Phân Bổ Tiền Sân (Split Bill)</h3>
          <p className="text-xs text-gray-400">Chia đều chi phí tự động theo thuật toán Giai đoạn 9</p>
        </div>

        <div className="bg-slate-900/90 rounded-2xl p-4 border border-white/10 mb-4 space-y-2">
          <div className="flex justify-between text-xs text-gray-400">
            <span>Tổng tiền sân:</span>
            <span className="font-bold text-white">{Number(splitBill.total_cost || 320000).toLocaleString()} đ</span>
          </div>
          <div className="flex justify-between text-xs text-gray-400">
            <span>Số người chia:</span>
            <span className="font-bold text-white">{splitBill.total_players || 4} người</span>
          </div>
          <div className="pt-2 border-t border-white/10 flex justify-between text-sm">
            <span className="font-bold text-gray-200">Mỗi người đóng:</span>
            <span className="font-black text-emerald-400">{Number(splitBill.cost_per_person || 80000).toLocaleString()} đ</span>
          </div>
        </div>

        <h4 className="text-xs font-bold text-gray-300 uppercase tracking-wider mb-2">Danh sách thành viên</h4>
        <div className="space-y-2 mb-6 max-h-48 overflow-y-auto pr-1">
          {participants.map((p, idx) => (
            <div key={idx} className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900 border border-white/5 text-xs">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-400 font-bold flex items-center justify-center text-[10px]">
                  {idx + 1}
                </div>
                <span className="text-white font-medium">{p.name || p.username || `Thành viên #${idx + 1}`}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-gray-300 font-semibold">{Number(p.amount || splitBill.cost_per_person || 80000).toLocaleString()} đ</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                  {p.status || 'Đã xác nhận'}
                </span>
              </div>
            </div>
          ))}
        </div>

        <button
          onClick={onClose}
          className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold transition-all border border-white/10"
        >
          Đóng
        </button>
      </div>
    </div>
  );
}

