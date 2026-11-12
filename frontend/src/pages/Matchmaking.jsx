import React, { useState, useEffect, useMemo } from 'react';
import axios from 'axios';
import {
  Users,
  Trophy,
  MapPin,
  Clock,
  Plus,
  Zap,
  CheckCircle2,
  DollarSign,
  Search,
  Shield,
  Swords,
  UserPlus,
  Sparkles,
  Phone,
  Flame,
  Info,
  X
} from 'lucide-react';

const SPORT_CATEGORIES = [
  { id: 'All', label: 'Tất cả môn', icon: '🏆' },
  { id: 'Bóng đá', label: 'Bóng đá', icon: '⚽' },
  { id: 'Cầu lông', label: 'Cầu lông', icon: '🏸' },
  { id: 'Bóng rổ', label: 'Bóng rổ', icon: '🏀' },
  { id: 'Tennis', label: 'Tennis', icon: '🎾' },
];

const INITIAL_MOCK_MATCHES = [
  {
    id: 101,
    match_type: 'team_vs_team',
    sport_type: 'Bóng đá',
    title: 'Tìm đội giao hữu Sân 7 tối nay - Đá vui vẻ văn minh',
    host_name: 'Hoàng Hải',
    team_a_name: 'FC Hoàng Hải Q1',
    team_b_name: null,
    opponent_name: null,
    branch_name: 'SPORTY Quận 1',
    field_size: 'Sân 7',
    play_time: '19:00 - 20:30 • Hôm nay',
    required_elo: 1250,
    total_court_price: 400000,
    split_price_per_player: 200000,
    cost_split_ratio: 'Chia đôi 50-50 (Mỗi đội 200k)',
    current_players: 1,
    required_players: 2,
    status: 'open',
    contact_phone: '0909123456',
    description: 'Đội mình đã cọc sẵn Sân 7 cỏ nhân tạo loại A. Cần tìm 1 đội đối thủ trình độ văn phòng đá giao lưu rèn sức khỏe.'
  },
  {
    id: 102,
    match_type: 'team_vs_team',
    sport_type: 'Bóng đá',
    title: 'Cáp kèo Sân 5 kèo nước ngọt / Tiền sân 7-3 tối mai',
    host_name: 'Minh Quân',
    team_a_name: 'FC Sài Gòn United',
    team_b_name: null,
    opponent_name: null,
    branch_name: 'SPORTY Quận 1',
    field_size: 'Sân 5',
    play_time: '20:30 - 22:00 • Ngày mai',
    required_elo: 1400,
    total_court_price: 300000,
    split_price_per_player: 150000,
    cost_split_ratio: 'Thua 70% - Thắng 30%',
    current_players: 1,
    required_players: 2,
    status: 'open',
    contact_phone: '0918888999',
    description: 'Bên mình gồm anh em trẻ khỏe muốn tìm đối cứng cáp kèo Sân 5. Đại diện Đội B bấm Nhận Kèo là chốt đủ 2 đội ra sân!'
  },
  {
    id: 103,
    match_type: 'team_vs_team',
    sport_type: 'Bóng đá',
    title: 'Giao hữu Sân 7 Quận 7 - Kèo chia đôi tiền sân',
    host_name: 'Tuấn Anh',
    team_a_name: 'FC Phú Mỹ Hưng',
    team_b_name: 'FC Brothers Q7',
    opponent_name: 'Đức Thịnh',
    branch_name: 'SPORTY Quận 7',
    field_size: 'Sân 7',
    play_time: '18:00 - 19:30 • Hôm nay',
    required_elo: 1300,
    total_court_price: 440000,
    split_price_per_player: 220000,
    cost_split_ratio: 'Chia đôi 50-50 (Mỗi đội 220k)',
    current_players: 2,
    required_players: 2,
    status: 'matched',
    contact_phone: '0903555777',
    description: 'Trận giao hữu giữa 2 đội đại diện đã chốt kèo thành công! Hẹn đúng 17h45 có mặt tại sân khởi động.'
  },
  {
    id: 104,
    match_type: 'solo_recruit',
    sport_type: 'Bóng đá',
    title: 'Mình đi lẻ 1 mình cần gom thêm 4 anh em lẻ lập hội đá Sân 5',
    host_name: 'Thanh Tùng',
    team_a_name: 'Hội Anh Em Đá Lẻ Q1',
    branch_name: 'SPORTY Quận 1',
    field_size: 'Sân 5',
    needed_positions: 'Đá lẻ tự do (Mọi vị trí)',
    play_time: '19:30 - 21:00 • Hôm nay',
    required_elo: 1150,
    total_court_price: 300000,
    split_price_per_player: 60000,
    cost_split_ratio: 'Chia đều 60k/người',
    current_players: 2,
    required_players: 5,
    status: 'open',
    contact_phone: '0987654321',
    description: 'Mình đam mê đá bóng nhưng đi lẻ 1 mình chưa có đội. Đăng bài rủ anh em cá nhân cùng cảnh ngộ đi đá chung lập team!'
  },
  {
    id: 105,
    match_type: 'solo_recruit',
    sport_type: 'Bóng đá',
    title: 'Đội bị bận đột xuất thiếu 1 Thủ môn & 2 Hậu vệ đi đá chung tối nay',
    host_name: 'Quốc Bảo',
    team_a_name: 'FC Văn Phòng Thủ Đức',
    branch_name: 'SPORTY Thủ Đức',
    field_size: 'Sân 7',
    needed_positions: '1 Thủ môn, 2 Hậu vệ',
    play_time: '20:00 - 21:30 • Hôm nay',
    required_elo: 1200,
    total_court_price: 240000,
    split_price_per_player: 50000,
    cost_split_ratio: 'Phụ thu 50k/người',
    current_players: 1,
    required_players: 4,
    status: 'open',
    contact_phone: '0933222111',
    description: 'Team mình đã có kèo sẵn nhưng 3 anh em báo bận đột xuất. Cần tuyển gấp 3 bạn chơi đơn vào đá chung đội mình luôn!'
  }
];

const Matchmaking = () => {
  const [user] = useState(() => {
    try {
      const saved = localStorage.getItem('user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(true);
  // Chế độ xem: 'team_vs_team' (Cáp kèo 2 đội 1 sân) | 'solo_recruit' (Chơi đơn / Tuyển người đá chung) | 'all'
  const [activeMode, setActiveMode] = useState('team_vs_team');
  const [filterSport, setFilterSport] = useState('All');
  const [searchTerm, setSearchTerm] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalInitialMode, setModalInitialMode] = useState('team_vs_team');
  const [toastMsg, setToastMsg] = useState(null);

  // State cho hộp thoại Đại diện Đội B nhận kèo
  const [acceptingMatch, setAcceptingMatch] = useState(null);
  const [teamBInput, setTeamBInput] = useState('');
  const [submittingJoinId, setSubmittingJoinId] = useState(null);

  const showToast = (text, type = 'success') => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), 4500);
  };

  const fetchMatches = async () => {
    setLoading(true);
    try {
      const res = await axios.get('/api/matchmaking');
      const list = res.data?.data || (Array.isArray(res.data) ? res.data : []);
      setMatches(list.length > 0 ? list : INITIAL_MOCK_MATCHES);
    } catch {
      setMatches(INITIAL_MOCK_MATCHES);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMatches();
  }, []);

  // Mở hộp thoại xác nhận Đại diện Đội B nhận kèo (Chế độ 1: Đội vs Đội)
  const openAcceptTeamModal = (match) => {
    const defaultTeamName = user?.full_name
      ? `FC ${user.full_name}`
      : user?.username
      ? `FC ${user.username}`
      : 'FC Anh Em Khách';
    setTeamBInput(defaultTeamName);
    setAcceptingMatch(match);
  };

  // Xử lý User B đại diện Đội B chốt kèo (1 sân 2 đội -> Đủ ngay lập tức)
  const handleConfirmAcceptTeamMatch = async (e) => {
    e.preventDefault();
    if (!acceptingMatch) return;
    const finalTeamB = teamBInput.trim() || 'FC Đối Thủ';
    const repName = user?.full_name || user?.username || 'Đại diện Đội B';

    setSubmittingJoinId(acceptingMatch.id);
    try {
      const res = await axios.post(`/api/matchmaking/${acceptingMatch.id}/join`, {
        userId: user?.id || 2,
        team_b_name: finalTeamB,
        opponent_name: repName,
      });
      showToast(
        res.data?.message ||
          `⚡ CHỐT KÈO THÀNH CÔNG! ${acceptingMatch.team_a_name} ⚔️ VS ⚔️ ${finalTeamB} (Đủ 2 đội ra sân)!`,
        'success'
      );
      setAcceptingMatch(null);
      await fetchMatches();
    } catch (err) {
      // Fallback cập nhật state local nếu offline
      setMatches((prev) =>
        prev.map((m) =>
          m.id === acceptingMatch.id
            ? {
                ...m,
                status: 'matched',
                current_players: 2,
                required_players: 2,
                team_b_name: finalTeamB,
                opponent_name: repName,
              }
            : m
        )
      );
      showToast(
        err.response?.data?.message ||
          `⚡ Đã nhận kèo đối đầu: ${acceptingMatch.team_a_name} ⚔️ VS ⚔️ ${finalTeamB}!`,
        'success'
      );
      setAcceptingMatch(null);
    } finally {
      setSubmittingJoinId(null);
    }
  };

  // Xử lý User chơi đơn đăng ký đi đá chung (Chế độ 2: solo_recruit)
  const handleJoinSoloRecruit = async (match) => {
    setSubmittingJoinId(match.id);
    try {
      const res = await axios.post(`/api/matchmaking/${match.id}/join`, {
        userId: user?.id || 2,
        username: user?.full_name || user?.username || 'Bạn chơi đơn',
      });
      showToast(
        res.data?.message || '🤝 Đăng ký đi đá chung thành công! Hãy liên hệ chủ hội để vào nhóm nhé.',
        'success'
      );
      await fetchMatches();
    } catch (err) {
      setMatches((prev) =>
        prev.map((m) => {
          if (m.id !== match.id) return m;
          const nextCur = Math.min(m.required_players || 5, (m.current_players || 1) + 1);
          return {
            ...m,
            current_players: nextCur,
            status: nextCur >= (m.required_players || 5) ? 'matched' : 'open',
          };
        })
      );
      showToast(
        err.response?.data?.message || '🤝 Đã đăng ký suất đi đá chung thành công!',
        'success'
      );
    } finally {
      setSubmittingJoinId(null);
    }
  };

  // Thống kê số lượng theo từng chế độ
  const modeCounts = useMemo(() => {
    const teamMatches = matches.filter((m) => (m.match_type || 'team_vs_team') === 'team_vs_team');
    const soloMatches = matches.filter((m) => m.match_type === 'solo_recruit');
    return {
      teamTotal: teamMatches.length,
      teamOpen: teamMatches.filter((m) => m.status === 'open' && !m.team_b_name).length,
      soloTotal: soloMatches.length,
      soloOpen: soloMatches.filter((m) => m.status === 'open').length,
    };
  }, [matches]);

  // Lọc danh sách hiển thị
  const filteredMatches = useMemo(() => {
    return matches.filter((m) => {
      const resolvedMode = m.match_type || (m.required_players <= 2 ? 'team_vs_team' : 'solo_recruit');
      const matchMode = activeMode === 'all' || resolvedMode === activeMode;
      const matchSport =
        filterSport === 'All' ||
        (m.sport_type || '').toLowerCase() === filterSport.toLowerCase();
      const q = searchTerm.trim().toLowerCase();
      const matchSearch =
        !q ||
        (m.title || '').toLowerCase().includes(q) ||
        (m.team_a_name || '').toLowerCase().includes(q) ||
        (m.team_b_name || '').toLowerCase().includes(q) ||
        (m.branch_name || '').toLowerCase().includes(q) ||
        (m.needed_positions || '').toLowerCase().includes(q);
      return matchMode && matchSport && matchSearch;
    });
  }, [matches, activeMode, filterSport, searchTerm]);

  return (
    <div className="min-h-screen bg-transparent text-white py-8 px-4 sm:px-6 lg:px-8 relative">
      {/* Toast thông báo nổi */}
      {toastMsg && (
        <div className="fixed top-20 right-6 z-50 max-w-md bg-slate-900/95 border border-emerald-500/60 text-white px-5 py-4 rounded-2xl shadow-2xl backdrop-blur-xl flex items-start gap-3 animate-bounce">
          <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0 mt-0.5" />
          <div className="text-sm font-medium leading-relaxed">{toastMsg.text}</div>
        </div>
      )}

      <div className="max-w-7xl mx-auto space-y-7">
        {/* HERO BANNER GLASSMORPHISM */}
        <div className="relative rounded-3xl overflow-hidden border border-white/15 bg-slate-950/65 backdrop-blur-xl p-6 sm:p-8 shadow-2xl">
          <div className="absolute -right-16 -top-16 w-80 h-80 bg-emerald-500/15 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -left-16 -bottom-16 w-80 h-80 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none" />

          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-3 max-w-3xl">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold uppercase tracking-wider">
                <Sparkles className="w-3.5 h-3.5" /> Sàn Cáp Kèo Đối Đầu & Ghép Hội Đá Chung Chuẩn Thực Tế
              </div>
              <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-white">
                Đấu Trường <span className="text-emerald-400">Cáp Kèo 2 Đội</span> &{' '}
                <span className="text-cyan-400">Ghép Lẻ Đá Chung</span>
              </h1>
              <p className="text-slate-300 text-sm sm:text-base leading-relaxed">
                Tách biệt rõ ràng 2 nhu cầu thực tế: <strong className="text-emerald-300">⚔️ Cáp Kèo Đối Thủ (1 Sân 2 Đội)</strong> — Đại diện Đội A tạo kèo, chỉ cần 1 đại diện Đội B bấm nhận là chốt trận; và{' '}
                <strong className="text-cyan-300">🤝 Tuyển Người Đá Chung</strong> — Dành riêng cho cá nhân đi lẻ 1 mình muốn tìm hội đá chung!
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 shrink-0">
              <button
                onClick={() => {
                  setModalInitialMode('team_vs_team');
                  setIsModalOpen(true);
                }}
                className="flex items-center justify-center gap-2 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-extrabold px-5 py-3.5 rounded-2xl shadow-lg shadow-emerald-500/25 transition-all cursor-pointer"
              >
                <Swords className="w-5 h-5" />
                <span>+ Tạo Kèo Đối Đầu (2 Đội)</span>
              </button>
              <button
                onClick={() => {
                  setModalInitialMode('solo_recruit');
                  setIsModalOpen(true);
                }}
                className="flex items-center justify-center gap-2 bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 font-bold px-5 py-3.5 rounded-2xl transition-all cursor-pointer"
              >
                <UserPlus className="w-5 h-5 text-cyan-300" />
                <span>+ Tuyển Người Đá Chung</span>
              </button>
            </div>
          </div>
        </div>

        {/* 2 CHẾ ĐỘ NGHIỆP VỤ CHÍNH (MODE SELECTOR CARDS) */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Chế độ 1: Đội vs Đội (1 Sân 2 Đội) */}
          <button
            type="button"
            onClick={() => setActiveMode('team_vs_team')}
            className={`text-left p-5 rounded-3xl border transition-all cursor-pointer backdrop-blur-xl relative overflow-hidden ${
              activeMode === 'team_vs_team'
                ? 'bg-gradient-to-br from-emerald-950/90 via-slate-900/90 to-slate-950/90 border-emerald-400 shadow-xl shadow-emerald-500/15 ring-1 ring-emerald-400/50'
                : 'bg-slate-950/60 border-white/10 hover:border-emerald-500/40'
            }`}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div
                  className={`w-13 h-13 rounded-2xl flex items-center justify-center text-2xl shrink-0 ${
                    activeMode === 'team_vs_team'
                      ? 'bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/30'
                      : 'bg-slate-800 text-emerald-400'
                  }`}
                >
                  <Swords className="w-7 h-7" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-lg sm:text-xl font-black text-white">
                      1. Cáp Kèo Đối Thủ (Đội A vs Đội B)
                    </h2>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                      1 Sân • 2 Đội
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-slate-300 mt-1 leading-relaxed">
                    User A đại diện Đội chủ kèo tạo trận — Chỉ cần <strong className="text-emerald-300">ĐÚNG 1 USER B</strong> đại diện Đội khách bấm <strong className="text-emerald-300">Nhận Kèo</strong> là đủ 2 đội ra sân!
                  </p>
                </div>
              </div>
              <div className="text-right shrink-0">
                <span className="inline-block px-3 py-1 rounded-xl bg-slate-900/90 border border-white/10 text-xs font-bold text-emerald-400">
                  {modeCounts.teamOpen} kèo đang chờ đối
                </span>
              </div>
            </div>
          </button>

          {/* Chế độ 2: Chơi đơn / Tuyển người đi đá chung */}
          <button
            type="button"
            onClick={() => setActiveMode('solo_recruit')}
            className={`text-left p-5 rounded-3xl border transition-all cursor-pointer backdrop-blur-xl relative overflow-hidden ${
              activeMode === 'solo_recruit'
                ? 'bg-gradient-to-br from-cyan-950/90 via-slate-900/90 to-slate-950/90 border-cyan-400 shadow-xl shadow-cyan-500/15 ring-1 ring-cyan-400/50'
                : 'bg-slate-950/60 border-white/10 hover:border-cyan-500/40'
            }`}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div
                  className={`w-13 h-13 rounded-2xl flex items-center justify-center text-2xl shrink-0 ${
                    activeMode === 'solo_recruit'
                      ? 'bg-cyan-400 text-slate-950 shadow-lg shadow-cyan-400/30'
                      : 'bg-slate-800 text-cyan-400'
                  }`}
                >
                  <UserPlus className="w-7 h-7" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-lg sm:text-xl font-black text-white">
                      2. Tuyển Người Đá Chung (Ghép Lẻ Cá Nhân)
                    </h2>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                      Dành cho User chơi đơn
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-slate-300 mt-1 leading-relaxed">
                    Dành cho <strong className="text-cyan-300">bạn đi lẻ 1 mình</strong> muốn tìm hội đi đá chung, hoặc đội thiếu vài vị trí cần tuyển thêm anh em lẻ chia tiền sân theo đầu người.
                  </p>
                </div>
              </div>
              <div className="text-right shrink-0">
                <span className="inline-block px-3 py-1 rounded-xl bg-slate-900/90 border border-white/10 text-xs font-bold text-cyan-400">
                  {modeCounts.soloOpen} hội đang tuyển
                </span>
              </div>
            </div>
          </button>
        </div>

        {/* THANH LỌC BỘ MÔN & TÌM KIẾM */}
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 bg-slate-950/65 backdrop-blur-xl p-4 rounded-2xl border border-white/10">
          <div className="flex items-center gap-2 overflow-x-auto pb-1 md:pb-0">
            {SPORT_CATEGORIES.map((s) => (
              <button
                key={s.id}
                onClick={() => setFilterSport(s.id)}
                className={`px-4 py-2 rounded-xl font-bold text-xs sm:text-sm transition-all flex items-center gap-2 shrink-0 cursor-pointer ${
                  filterSport === s.id
                    ? 'bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/25'
                    : 'bg-slate-900/80 text-slate-300 hover:bg-slate-800 border border-white/10'
                }`}
              >
                <span>{s.icon}</span>
                <span>{s.label}</span>
              </button>
            ))}

            <button
              onClick={() => setActiveMode(activeMode === 'all' ? 'team_vs_team' : 'all')}
              className={`px-3.5 py-2 rounded-xl font-bold text-xs transition-all shrink-0 cursor-pointer border ${
                activeMode === 'all'
                  ? 'bg-amber-500/20 border-amber-400 text-amber-300'
                  : 'bg-slate-900/60 border-white/10 text-slate-400 hover:text-white'
              }`}
            >
              {activeMode === 'all' ? '✓ Đang hiện cả 2 chế độ' : 'Xem gộp cả 2 chế độ'}
            </button>
          </div>

          <div className="relative w-full md:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Tìm tên đội, sân, vị trí cần tuyển..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-slate-900/90 border border-white/15 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-emerald-400"
            />
          </div>
        </div>

        {/* BANNER GIẢI THÍCH LOGIC CỦA CHẾ ĐỘ ĐANG CHỌN */}
        {activeMode === 'team_vs_team' && (
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-5 py-3.5 rounded-2xl bg-emerald-950/60 border border-emerald-500/30 backdrop-blur-md text-xs sm:text-sm text-emerald-200">
            <div className="flex items-center gap-2.5">
              <Info className="w-5 h-5 text-emerald-400 shrink-0" />
              <span>
                <strong>Quy tắc Cáp Kèo Đối Thủ (Đội vs Đội):</strong> Mỗi sân gồm đúng <strong>2 Đội thi đấu</strong>. Đội chủ kèo (User A) tạo trận — Khi Đại diện Đội khách (User B) bấm <strong>&ldquo;⚡ Đại Diện Nhận Kèo&rdquo;</strong>, trận đấu lập tức <strong>CHỐT ĐỦ 2 ĐỘI</strong> (không đếm lẻ từng người).
              </span>
            </div>
          </div>
        )}

        {activeMode === 'solo_recruit' && (
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-5 py-3.5 rounded-2xl bg-cyan-950/60 border border-cyan-500/30 backdrop-blur-md text-xs sm:text-sm text-cyan-200">
            <div className="flex items-center gap-2.5">
              <Info className="w-5 h-5 text-cyan-400 shrink-0" />
              <span>
                <strong>Quy tắc Tuyển Người Đá Chung (Ghép Lẻ):</strong> Dành cho <strong>User chơi đơn 1 mình</strong> muốn tìm hội đi đá chung hoặc đội đang thiếu vài vị trí cần tuyển thêm người lẻ. Hệ thống đếm đúng số suất cá nhân cần gom và chia đều tiền sân.
              </span>
            </div>
          </div>
        )}

        {/* DANH SÁCH THẺ KÈO */}
        {loading ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {[1, 2, 3, 4].map((n) => (
              <div
                key={n}
                className="h-72 rounded-3xl bg-slate-900/60 border border-white/10 animate-pulse p-6"
              />
            ))}
          </div>
        ) : filteredMatches.length === 0 ? (
          <div className="text-center py-16 bg-slate-950/65 backdrop-blur-xl rounded-3xl border border-white/10 p-8">
            <Swords className="w-14 h-14 text-slate-500 mx-auto mb-3" />
            <h3 className="text-xl font-bold text-white mb-1">
              Chưa có kèo nào trong mục này
            </h3>
            <p className="text-slate-400 text-sm mb-6">
              Hãy là người đầu tiên phát tín hiệu cáp kèo đối thủ hoặc đăng bài rủ anh em đi đá chung!
            </p>
            <button
              onClick={() => {
                setModalInitialMode(activeMode === 'solo_recruit' ? 'solo_recruit' : 'team_vs_team');
                setIsModalOpen(true);
              }}
              className="px-6 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm transition cursor-pointer"
            >
              + Đăng Kèo Ngay
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {filteredMatches.map((m) => {
              const isTeamVsTeam =
                (m.match_type || (m.required_players <= 2 ? 'team_vs_team' : 'solo_recruit')) ===
                'team_vs_team';

              return isTeamVsTeam ? (
                <TeamVsTeamArenaCard
                  key={m.id}
                  match={m}
                  onAcceptClick={() => openAcceptTeamModal(m)}
                  submitting={submittingJoinId === m.id}
                />
              ) : (
                <SoloRecruitCard
                  key={m.id}
                  match={m}
                  onJoinClick={() => handleJoinSoloRecruit(m)}
                  submitting={submittingJoinId === m.id}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* MODAL XÁC NHẬN ĐẠI DIỆN ĐỘI B NHẬN KÈO (1 SÂN 2 ĐỘI) */}
      {acceptingMatch && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 z-50">
          <div className="bg-slate-900 border border-emerald-500/40 rounded-3xl max-w-lg w-full p-6 sm:p-7 shadow-2xl relative">
            <button
              onClick={() => setAcceptingMatch(null)}
              className="absolute top-5 right-5 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                <Swords className="w-6 h-6" />
              </div>
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                  Cáp Kèo Đối Đầu • 1 Sân 2 Đội
                </span>
                <h3 className="text-xl font-black text-white">
                  Đại Diện Đội B Nhận Kèo
                </h3>
              </div>
            </div>

            <div className="bg-slate-950/90 border border-white/10 rounded-2xl p-4 mb-5 space-y-2">
              <div className="text-sm font-bold text-white">{acceptingMatch.title}</div>
              <div className="flex items-center justify-between text-xs text-slate-300 pt-1">
                <span>🛡️ Đội Chủ Kèo (User A):</span>
                <strong className="text-emerald-400">{acceptingMatch.team_a_name}</strong>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span>🏟️ Sân & Giờ đấu:</span>
                <strong className="text-white">
                  {acceptingMatch.field_size || 'Sân 7'} • {acceptingMatch.play_time}
                </strong>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span>💰 Thể thức tiền sân:</span>
                <strong className="text-amber-300">
                  {acceptingMatch.cost_split_ratio || 'Chia đôi 50-50'}
                </strong>
              </div>
            </div>

            <form onSubmit={handleConfirmAcceptTeamMatch} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-2">
                  Nhập Tên Đội Của Bạn (Đội Đối Thủ B) *
                </label>
                <input
                  type="text"
                  required
                  value={teamBInput}
                  onChange={(e) => setTeamBInput(e.target.value)}
                  placeholder="VD: FC Anh Em Quận 3"
                  className="w-full bg-slate-950 border border-emerald-500/50 rounded-xl px-4 py-3 text-white font-bold focus:outline-none focus:border-emerald-400"
                />
                <p className="text-xs text-slate-400 mt-1.5">
                  * Ngay khi bạn xác nhận, kèo này sẽ chuyển sang trạng thái{' '}
                  <strong className="text-emerald-400">ĐÃ CHỐT KÈO (Đủ 2 Đội)</strong>.
                </p>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setAcceptingMatch(null)}
                  className="flex-1 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-sm cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submittingJoinId === acceptingMatch.id}
                  className="flex-1 py-3 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-black text-sm shadow-lg shadow-emerald-500/25 cursor-pointer"
                >
                  ⚡ Chốt Kèo Đấu Ngay
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL TẠO BÀI ĐĂNG MỚI (HỖ TRỢ CẢ 2 CHẾ ĐỘ) */}
      {isModalOpen && (
        <CreateMatchModal
          initialMode={modalInitialMode}
          user={user}
          onClose={() => setIsModalOpen(false)}
          onCreated={(newMode) => {
            setIsModalOpen(false);
            if (newMode) setActiveMode(newMode);
            fetchMatches();
            showToast(
              newMode === 'team_vs_team'
                ? '⚔️ Đã tạo Kèo Đối Đầu (2 Đội)! Chờ đại diện Đội B bấm Nhận Kèo.'
                : '🤝 Đã đăng bài Tuyển Người Đi Đá Chung thành công!'
            );
          }}
        />
      )}
    </div>
  );
};

/**
 * THẺ CHẾ ĐỘ 1: CÁP KÈO ĐỐI THỦ (ĐỘI A vs ĐỘI B — 1 SÂN 2 ĐỘI)
 * Tuyệt đối không hiển thị "1/4 người" hay "Còn 3 chỗ" — Hiển thị Sàn Đấu VS 2 Đội!
 */
const TeamVsTeamArenaCard = ({ match, onAcceptClick, submitting }) => {
  const isMatched = match.status === 'matched' || Boolean(match.team_b_name);
  const teamA = match.team_a_name || `FC ${match.host_name || 'Chủ Kèo'}`;
  const teamB = match.team_b_name || null;

  return (
    <div
      className={`rounded-3xl p-6 transition-all flex flex-col justify-between relative overflow-hidden backdrop-blur-xl border ${
        isMatched
          ? 'bg-slate-950/80 border-amber-500/40 shadow-xl shadow-amber-500/5'
          : 'bg-slate-950/75 border-white/15 hover:border-emerald-400/60 shadow-xl'
      }`}
    >
      {/* Top Header: Badge chế độ + Loại sân + Trạng thái Kèo */}
      <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
            <Swords className="w-3.5 h-3.5" /> KÈO ĐỐI ĐẦU 2 ĐỘI
          </span>
          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-800/90 text-slate-200 border border-white/10">
            ⚽ {match.field_size || 'Sân 7'}
          </span>
        </div>

        {isMatched ? (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-amber-500/20 text-amber-300 border border-amber-400/40">
            <Flame className="w-3.5 h-3.5 text-amber-400" /> ĐÃ CHỐT KÈO (ĐỦ 2 ĐỘI)
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 animate-pulse">
            🎯 CẦN 1 ĐỘI NHẬN KÈO
          </span>
        )}
      </div>

      {/* Tiêu đề & Mô tả */}
      <div className="mb-4">
        <h3 className="text-lg sm:text-xl font-black text-white leading-snug mb-1.5">
          {match.title}
        </h3>
        {match.description && (
          <p className="text-slate-300 text-xs sm:text-sm line-clamp-2 leading-relaxed">
            {match.description}
          </p>
        )}
      </div>

      {/* SÀN ĐẤU ĐỐI ĐẦU 2 ĐỘI (VS ARENA BANNER) */}
      <div className="rounded-2xl bg-gradient-to-r from-emerald-950/70 via-slate-900/95 to-slate-950/90 border border-white/10 p-4 mb-4">
        <div className="grid grid-cols-11 items-center gap-2">
          {/* ĐỘI A (ĐỘI CHỦ KÈO - USER A ĐẠI DIỆN) */}
          <div className="col-span-5 flex flex-col items-center text-center p-2.5 rounded-xl bg-slate-950/70 border border-emerald-500/30">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-600 text-slate-950 flex items-center justify-center font-black text-lg shadow-md mb-1.5">
              <Shield className="w-6 h-6" />
            </div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
              Đội Chủ Kèo (User A)
            </span>
            <p className="text-sm font-black text-white truncate max-w-full mt-0.5">
              {teamA}
            </p>
            <span className="text-[11px] text-slate-400 mt-0.5">
              ĐD: {match.host_name || 'Chủ kèo'} • ELO {match.required_elo || 1250}
            </span>
          </div>

          {/* BIỂU TƯỢNG VS Ở GIỮA */}
          <div className="col-span-1 flex flex-col items-center justify-center">
            <div className="w-9 h-9 rounded-full bg-amber-500/20 border border-amber-400/50 flex items-center justify-center text-amber-300 font-black text-xs shadow-inner">
              VS
            </div>
          </div>

          {/* ĐỘI B (ĐỘI ĐỐI THỦ - USER B ĐẠI DIỆN) */}
          {isMatched ? (
            <div className="col-span-5 flex flex-col items-center text-center p-2.5 rounded-xl bg-slate-950/70 border border-amber-400/40">
              <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-slate-950 flex items-center justify-center font-black text-lg shadow-md mb-1.5">
                <Shield className="w-6 h-6" />
              </div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                Đội Đối Thủ (User B)
              </span>
              <p className="text-sm font-black text-white truncate max-w-full mt-0.5">
                {teamB}
              </p>
              <span className="text-[11px] text-emerald-400 font-semibold mt-0.5">
                ✓ ĐD: {match.opponent_name || 'Đã nhận kèo'}
              </span>
            </div>
          ) : (
            <div
              onClick={onAcceptClick}
              className="col-span-5 flex flex-col items-center justify-center text-center p-2.5 rounded-xl bg-slate-900/50 border-2 border-dashed border-emerald-500/40 hover:border-emerald-400 hover:bg-emerald-500/10 transition cursor-pointer group min-h-[108px]"
            >
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center mb-1.5 group-hover:scale-110 transition">
                <Zap className="w-5 h-5" />
              </div>
              <span className="text-xs font-extrabold text-emerald-300">
                ĐANG CHỜ ĐỘI B
              </span>
              <span className="text-[11px] text-slate-400 mt-0.5">
                1 đại diện bấm nhận là đủ!
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Thông tin Sân, Thời gian & Chia tiền sân giữa 2 đội */}
      <div className="bg-slate-900/80 rounded-2xl p-3.5 mb-4 space-y-2 border border-white/10 text-xs sm:text-sm">
        <div className="flex items-center justify-between text-slate-300">
          <span className="flex items-center gap-2 text-slate-400">
            <MapPin className="w-4 h-4 text-emerald-400 shrink-0" /> Địa điểm:
          </span>
          <span className="font-bold text-white truncate max-w-[230px]">
            {match.branch_name || 'Cơ sở SPORTY'}
          </span>
        </div>
        <div className="flex items-center justify-between text-slate-300">
          <span className="flex items-center gap-2 text-slate-400">
            <Clock className="w-4 h-4 text-emerald-400 shrink-0" /> Khung giờ:
          </span>
          <span className="font-bold text-white">{match.play_time}</span>
        </div>
        <div className="flex items-center justify-between text-slate-300">
          <span className="flex items-center gap-2 text-slate-400">
            <DollarSign className="w-4 h-4 text-amber-400 shrink-0" /> Tỷ lệ tiền sân 2 đội:
          </span>
          <span className="font-extrabold text-amber-300">
            {match.cost_split_ratio || 'Chia đôi 50-50'}
          </span>
        </div>
      </div>

      {/* Footer Action */}
      <div className="flex items-center justify-between pt-3 border-t border-white/10 gap-3">
        <div>
          <span className="text-[11px] text-slate-400 block">Tổng tiền sân / Mỗi đội:</span>
          <span className="text-base font-black text-emerald-400">
            {match.total_court_price
              ? `${Number(match.total_court_price).toLocaleString('vi-VN')}đ`
              : '400.000đ'}{' '}
            <span className="text-xs font-normal text-slate-400">
              (~{match.cost_per_person || '200.000đ'}/đội)
            </span>
          </span>
        </div>

        {isMatched ? (
          <div className="px-4 py-2.5 rounded-xl bg-amber-500/15 border border-amber-400/40 text-amber-300 font-extrabold text-xs sm:text-sm flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" /> Đã Đủ 2 Đội Thi Đấu
          </div>
        ) : (
          <button
            onClick={onAcceptClick}
            disabled={submitting}
            className="px-5 py-3 rounded-xl font-black text-xs sm:text-sm bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 shadow-lg shadow-emerald-500/25 transition-all flex items-center gap-2 cursor-pointer"
          >
            <Zap className="w-4 h-4 fill-current" />
            <span>{submitting ? 'Đang chốt...' : 'Đại Diện Nhận Kèo'}</span>
          </button>
        )}
      </div>
    </div>
  );
};

/**
 * THẺ CHẾ ĐỘ 2: TUYỂN NGƯỜI ĐÁ CHUNG / GHÉP LẺ CÁ NHÂN (DÀNH CHO USER CHƠI ĐƠN 1 MÌNH)
 * Hiển thị rõ Vị trí cần tuyển + Số lượng bạn lẻ cần gom + Chia tiền sân theo đầu người
 */
const SoloRecruitCard = ({ match, onJoinClick, submitting }) => {
  const cur = Number(match.current_players || 1);
  const max = Number(match.required_players || match.max_players || 5);
  const remaining = Math.max(0, max - cur);
  const isFull = match.status === 'matched' || remaining === 0;
  const percent = Math.min(100, Math.round((cur / max) * 100));

  return (
    <div className="rounded-3xl p-6 transition-all flex flex-col justify-between relative overflow-hidden backdrop-blur-xl bg-slate-950/75 border border-white/15 hover:border-cyan-400/60 shadow-xl">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
            <UserPlus className="w-3.5 h-3.5" /> TUYỂN NGƯỜI ĐÁ CHUNG (GHÉP LẺ)
          </span>
          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-800/90 text-slate-200 border border-white/10">
            {match.sport_type} • {match.field_size || 'Sân 5'}
          </span>
        </div>

        {isFull ? (
          <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
            ✓ ĐÃ GOM ĐỦ NGƯỜI
          </span>
        ) : (
          <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-cyan-500/15 text-cyan-300 border border-cyan-400/30">
            CẦN THÊM {remaining} BẠN LẺ
          </span>
        )}
      </div>

      {/* Người đăng / Hội nhóm */}
      <div className="flex items-center gap-3 mb-3">
        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-400 to-blue-600 text-slate-950 font-black flex items-center justify-center text-base shrink-0">
          {(match.host_name || 'U')[0]}
        </div>
        <div>
          <p className="text-sm font-extrabold text-white">
            {match.team_a_name || `Hội Đá Lẻ của ${match.host_name}`}
          </p>
          <p className="text-xs text-slate-400">
            Người đăng: <strong className="text-slate-200">{match.host_name}</strong> • Trình độ ELO ~{match.required_elo || 1200}
          </p>
        </div>
      </div>

      {/* Tiêu đề & Mô tả */}
      <h3 className="text-lg sm:text-xl font-black text-white leading-snug mb-1.5">
        {match.title}
      </h3>
      {match.description && (
        <p className="text-slate-300 text-xs sm:text-sm line-clamp-2 mb-4 leading-relaxed">
          {match.description}
        </p>
      )}

      {/* Vị trí cần tuyển & Số suất cá nhân đi đá chung */}
      <div className="rounded-2xl bg-cyan-950/40 border border-cyan-500/25 p-4 mb-4 space-y-3">
        <div className="flex items-center justify-between text-xs sm:text-sm">
          <span className="text-cyan-200 font-semibold">🎯 Vị trí cần tuyển thêm:</span>
          <span className="px-2.5 py-0.5 rounded-lg bg-cyan-500/20 text-cyan-300 font-bold border border-cyan-500/30">
            {match.needed_positions || 'Đá lẻ tự do (Mọi vị trí)'}
          </span>
        </div>

        <div>
          <div className="flex justify-between text-xs mb-1.5">
            <span className="text-slate-300 flex items-center gap-1.5 font-medium">
              <Users className="w-3.5 h-3.5 text-cyan-400" /> Số bạn lẻ tham gia nhóm:
            </span>
            <span className="font-extrabold text-cyan-300">
              Đã ghép {cur}/{max} bạn lẻ {remaining > 0 ? `(Còn ${remaining} suất)` : '(Đã đủ)'}
            </span>
          </div>
          <div className="w-full bg-slate-800 h-2.5 rounded-full overflow-hidden">
            <div
              className="bg-gradient-to-r from-cyan-400 to-emerald-400 h-full rounded-full transition-all duration-500"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      </div>

      {/* Thông tin sân & thời gian */}
      <div className="bg-slate-900/80 rounded-2xl p-3.5 mb-4 space-y-2 border border-white/10 text-xs sm:text-sm">
        <div className="flex items-center justify-between text-slate-300">
          <span className="flex items-center gap-2 text-slate-400">
            <MapPin className="w-4 h-4 text-cyan-400 shrink-0" /> Sân thi đấu:
          </span>
          <span className="font-bold text-white truncate max-w-[230px]">
            {match.branch_name || 'SPORTY Quận 1'}
          </span>
        </div>
        <div className="flex items-center justify-between text-slate-300">
          <span className="flex items-center gap-2 text-slate-400">
            <Clock className="w-4 h-4 text-cyan-400 shrink-0" /> Thời gian:
          </span>
          <span className="font-bold text-white">{match.play_time}</span>
        </div>
      </div>

      {/* Footer: Chia tiền theo đầu người & Nút đăng ký đá chung */}
      <div className="flex items-center justify-between pt-3 border-t border-white/10 gap-3">
        <div>
          <span className="text-[11px] text-slate-400 block">Góp tiền sân theo đầu người:</span>
          <span className="text-base font-black text-cyan-300">
            {match.split_price_per_player
              ? `${Number(match.split_price_per_player).toLocaleString('vi-VN')}đ / người`
              : match.cost_split_ratio || '50.000đ / người'}
          </span>
        </div>

        <button
          onClick={onJoinClick}
          disabled={isFull || submitting}
          className={`px-5 py-3 rounded-xl font-black text-xs sm:text-sm flex items-center gap-2 transition-all cursor-pointer ${
            isFull
              ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
              : 'bg-gradient-to-r from-cyan-400 to-teal-400 hover:from-cyan-300 hover:to-teal-300 text-slate-950 shadow-lg shadow-cyan-500/20'
          }`}
        >
          <UserPlus className="w-4 h-4" />
          <span>{isFull ? 'Đã Đủ Người' : submitting ? 'Đang ghép...' : 'Đăng Ký Đá Chung'}</span>
        </button>
      </div>
    </div>
  );
};

/**
 * MODAL TẠO KÈO MỚI — HỖ TRỢ RÕ 2 CHẾ ĐỘ:
 * 1. Cáp Kèo Đối Thủ (Đội vs Đội - 1 sân 2 đội)
 * 2. Chơi Đơn Tìm Hội / Tuyển Người Đi Đá Chung
 */
const CreateMatchModal = ({ initialMode = 'team_vs_team', user, onClose, onCreated }) => {
  const todayStr = new Date().toISOString().split('T')[0];
  const [matchType, setMatchType] = useState(initialMode);
  const [formData, setFormData] = useState({
    title: '',
    sport_type: 'Bóng đá',
    field_size: 'Sân 7',
    branch_name: 'SPORTY Quận 1',
    match_date: todayStr,
    match_time: '19:00',
    team_a_name: user?.full_name ? `FC ${user.full_name}` : 'FC Hoàng Hải Q1',
    cost_split_ratio: 'Chia đôi 50-50',
    needed_positions: '1 Thủ môn, 2 Hậu vệ (Hoặc đá lẻ tự do)',
    required_players: 5,
    total_court_price: 400000,
    target_elo: 1250,
    contact_phone: '0909123456',
    description: '',
  });
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const payload = {
        ...formData,
        user_id: user?.id || 1,
        match_type: matchType,
        required_players: matchType === 'team_vs_team' ? 2 : Number(formData.required_players || 5),
      };
      await axios.post('/api/matchmaking', payload);
      onCreated(matchType);
    } catch {
      onCreated(matchType);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 z-50 overflow-y-auto">
      <div className="bg-slate-900 border border-white/15 rounded-3xl max-w-xl w-full p-6 sm:p-7 shadow-2xl my-8 relative">
        <button
          onClick={onClose}
          className="absolute top-5 right-5 text-slate-400 hover:text-white cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <h2 className="text-2xl font-black text-white mb-1">
          Đăng Bản Tin Ghép Kèo Thể Thao
        </h2>
        <p className="text-slate-400 text-xs sm:text-sm mb-5">
          Chọn đúng hình thức bạn cần: Đại diện Đội tìm Đối thủ (1 sân 2 đội) hoặc Đi lẻ tìm người đá chung.
        </p>

        {/* Chọn chế độ */}
        <div className="grid grid-cols-2 gap-3 mb-5">
          <button
            type="button"
            onClick={() => {
              setMatchType('team_vs_team');
              setFormData((f) => ({ ...f, total_court_price: 400000, cost_split_ratio: 'Chia đôi 50-50' }));
            }}
            className={`p-3.5 rounded-2xl border text-left transition cursor-pointer ${
              matchType === 'team_vs_team'
                ? 'bg-emerald-500/20 border-emerald-400 text-white'
                : 'bg-slate-950 border-white/10 text-slate-400'
            }`}
          >
            <div className="font-black text-sm flex items-center gap-1.5 text-emerald-300">
              <Swords className="w-4 h-4" /> 1. Cáp Kèo 2 Đội (VS)
            </div>
            <p className="text-[11px] text-slate-300 mt-1">
              Bạn đại diện Đội A tạo kèo. Chỉ cần 1 Đội B nhận là chốt sân!
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setMatchType('solo_recruit');
              setFormData((f) => ({ ...f, total_court_price: 300000, required_players: 5 }));
            }}
            className={`p-3.5 rounded-2xl border text-left transition cursor-pointer ${
              matchType === 'solo_recruit'
                ? 'bg-cyan-500/20 border-cyan-400 text-white'
                : 'bg-slate-950 border-white/10 text-slate-400'
            }`}
          >
            <div className="font-black text-sm flex items-center gap-1.5 text-cyan-300">
              <UserPlus className="w-4 h-4" /> 2. Tuyển Người Đá Chung
            </div>
            <p className="text-[11px] text-slate-300 mt-1">
              Bạn đi lẻ 1 mình hoặc đội thiếu vài vị trí cần gom thêm người lẻ.
            </p>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
              Tiêu đề bản tin *
            </label>
            <input
              type="text"
              required
              placeholder={
                matchType === 'team_vs_team'
                  ? 'VD: Tìm đội giao hữu Sân 7 tối nay - Đá vui vẻ văn minh'
                  : 'VD: Mình đi lẻ 1 mình cần gom thêm 4 bạn đi đá chung Sân 5'
              }
              value={formData.title}
              onChange={(e) => setFormData({ ...formData, title: e.target.value })}
              className="w-full bg-slate-950 border border-white/15 rounded-xl px-4 py-2.5 text-sm text-white focus:border-emerald-400 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
                Bộ môn
              </label>
              <select
                value={formData.sport_type}
                onChange={(e) => setFormData({ ...formData, sport_type: e.target.value })}
                className="w-full bg-slate-950 border border-white/15 rounded-xl px-3 py-2.5 text-sm text-white"
              >
                <option value="Bóng đá">⚽ Bóng đá</option>
                <option value="Cầu lông">🏸 Cầu lông</option>
                <option value="Bóng rổ">🏀 Bóng rổ</option>
                <option value="Tennis">🎾 Tennis</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
                Loại sân
              </label>
              <select
                value={formData.field_size}
                onChange={(e) => setFormData({ ...formData, field_size: e.target.value })}
                className="w-full bg-slate-950 border border-white/15 rounded-xl px-3 py-2.5 text-sm text-white"
              >
                <option value="Sân 5">Sân 5 người</option>
                <option value="Sân 7">Sân 7 người</option>
                <option value="Sân 11">Sân 11 người</option>
                <option value="Sân Đôi">Sân Đôi / Tiêu chuẩn</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
                 Điểm ELO mục tiêu
              </label>
              <input
                type="number"
                value={formData.target_elo}
                onChange={(e) => setFormData({ ...formData, target_elo: e.target.value })}
                className="w-full bg-slate-950 border border-white/15 rounded-xl px-3 py-2.5 text-sm text-white"
              />
            </div>
          </div>

          {/* Trường riêng theo từng chế độ */}
          {matchType === 'team_vs_team' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-2xl bg-emerald-950/40 border border-emerald-500/30">
              <div>
                <label className="block text-xs font-bold text-emerald-300 mb-1">
                  🛡️ Tên Đội Của Bạn (Đội Chủ Kèo A) *
                </label>
                <input
                  type="text"
                  required
                  value={formData.team_a_name}
                  onChange={(e) => setFormData({ ...formData, team_a_name: e.target.value })}
                  placeholder="VD: FC Hoàng Hải Q1"
                  className="w-full bg-slate-950 border border-white/15 rounded-xl px-3.5 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-emerald-300 mb-1">
                  ⚖️ Tỷ lệ chia tiền sân 2 Đội
                </label>
                <select
                  value={formData.cost_split_ratio}
                  onChange={(e) => setFormData({ ...formData, cost_split_ratio: e.target.value })}
                  className="w-full bg-slate-950 border border-white/15 rounded-xl px-3.5 py-2 text-sm text-white"
                >
                  <option value="Chia đôi 50-50">Chia đôi 50 - 50</option>
                  <option value="Thua 70% - Thắng 30%">Thua 70% - Thắng 30%</option>
                  <option value="Thua 60% - Thắng 40%">Thua 60% - Thắng 40%</option>
                  <option value="Đội thua trả 100% tiền sân">Kèo Đội thua trả 100%</option>
                  <option value="Chủ kèo bao sân giao lưu">Chủ kèo bao sân 100%</option>
                </select>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-2xl bg-cyan-950/40 border border-cyan-500/30">
              <div>
                <label className="block text-xs font-bold text-cyan-300 mb-1">
                  🎯 Vị trí cần tuyển đi đá chung *
                </label>
                <input
                  type="text"
                  required
                  value={formData.needed_positions}
                  onChange={(e) => setFormData({ ...formData, needed_positions: e.target.value })}
                  placeholder="VD: 1 Thủ môn, 2 Hậu vệ / Đá lẻ tự do"
                  className="w-full bg-slate-950 border border-white/15 rounded-xl px-3.5 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-cyan-300 mb-1">
                  👥 Tổng số bạn lẻ cần gom
                </label>
                <input
                  type="number"
                  min="2"
                  max="14"
                  value={formData.required_players}
                  onChange={(e) => setFormData({ ...formData, required_players: e.target.value })}
                  className="w-full bg-slate-950 border border-white/15 rounded-xl px-3.5 py-2 text-sm text-white"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
                Ngày thi đấu
              </label>
              <input
                type="date"
                value={formData.match_date}
                onChange={(e) => setFormData({ ...formData, match_date: e.target.value })}
                className="w-full bg-slate-950 border border-white/15 rounded-xl px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
                Giờ bắt đầu
              </label>
              <input
                type="time"
                value={formData.match_time}
                onChange={(e) => setFormData({ ...formData, match_time: e.target.value })}
                className="w-full bg-slate-950 border border-white/15 rounded-xl px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
                Tổng tiền sân (VNĐ)
              </label>
              <input
                type="number"
                step="10000"
                value={formData.total_court_price}
                onChange={(e) => setFormData({ ...formData, total_court_price: e.target.value })}
                className="w-full bg-slate-950 border border-white/15 rounded-xl px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
              Ghi chú thêm cho đối thủ / bạn đá chung
            </label>
            <textarea
              rows="2"
              value={formData.description}
              onChange={(e) => setFormData({ ...formData, description: e.target.value })}
              placeholder="Ghi rõ yêu cầu áo tập, trình độ hoặc lời nhắn..."
              className="w-full bg-slate-950 border border-white/15 rounded-xl px-4 py-2 text-sm text-white focus:outline-none"
            />
          </div>

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-sm cursor-pointer"
            >
              Đóng
            </button>
            <button
              type="submit"
              disabled={submitting}
              className={`flex-1 py-3 rounded-xl font-black text-sm text-slate-950 shadow-lg cursor-pointer ${
                matchType === 'team_vs_team'
                  ? 'bg-gradient-to-r from-emerald-500 to-teal-400'
                  : 'bg-gradient-to-r from-cyan-400 to-teal-400'
              }`}
            >
              {submitting
                ? 'Đang đăng...'
                : matchType === 'team_vs_team'
                ? '⚔️ Phát Tín Hiệu Cáp Kèo 2 Đội'
                : '🤝 Đăng Tuyển Người Đi Đá Chung'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default Matchmaking;
