import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Trophy,
  Crown,
  Shield,
  Flame,
  Award,
  CheckCircle2,
  Zap,
  Sparkles,
  Copy,
  Check,
  Medal,
  LogIn,
  RefreshCw,
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';

export interface LeaderboardPageProps {
  embedded?: boolean;
}

interface LeaderboardEntry {
  id?: number;
  user_id?: number;
  userId?: number;
  full_name?: string | null;
  fullName?: string | null;
  name?: string | null;
  username?: string | null;
  avatar?: string | null;
  favorite_sports?: string | string[] | null;
  favoriteSports?: string | string[] | null;
  elo_rating?: number | null;
  eloRating?: number | null;
  fair_play?: number | null;
  fairPlay?: number | null;
  fair_play_score?: number | null;
  loyalty_tier?: string | null;
  loyaltyTier?: string | null;
  checkins_count?: number | null;
  checkinsCount?: number | null;
  completed_checkins?: number | null;
  bookings_count?: number | null;
  bookingsCount?: number | null;
  sessions_count?: number | null;
  total_sessions?: number | null;
}

interface MonthlyChallengeStatus {
  year_month?: string;
  yearMonth?: string;
  completed_checkins?: number;
  completedCheckins?: number;
  current_checkins?: number;
  target_checkins?: number;
  targetCheckins?: number;
  target?: number;
  is_completed?: boolean;
  isCompleted?: boolean;
  claimed?: boolean;
  reward_voucher_code?: string | null;
  rewardVoucherCode?: string | null;
  bonus_perk_text?: string | null;
  bonusPerkText?: string | null;
}

const SPORT_OPTIONS = [
  { id: 'all', label: 'Tất cả bộ môn', icon: '🏟️' },
  { id: 'Bóng đá', label: 'Bóng đá', icon: '⚽' },
  { id: 'Cầu lông', label: 'Cầu lông', icon: '🏸' },
  { id: 'Pickleball', label: 'Pickleball', icon: '🏓' },
  { id: 'Tennis', label: 'Tennis', icon: '🎾' },
  { id: 'Bóng rổ', label: 'Bóng rổ', icon: '🏀' },
];

const TIER_STYLE_MAP: Record<
  string,
  { label: string; bg: string; border: string; color: string; icon: string }
> = {
  PRO: {
    label: 'PRO',
    bg: 'rgba(168, 85, 247, 0.22)',
    border: 'rgba(192, 132, 252, 0.6)',
    color: '#e9d5ff',
    icon: '💎',
  },
  GOLD: {
    label: 'VÀNG',
    bg: 'rgba(245, 158, 11, 0.22)',
    border: 'rgba(251, 191, 36, 0.6)',
    color: '#fde68a',
    icon: '👑',
  },
  SILVER: {
    label: 'BẠC',
    bg: 'rgba(148, 163, 184, 0.22)',
    border: 'rgba(203, 213, 225, 0.5)',
    color: '#e2e8f0',
    icon: '🥈',
  },
  BRONZE: {
    label: 'ĐỒNG',
    bg: 'rgba(180, 83, 9, 0.22)',
    border: 'rgba(217, 119, 6, 0.45)',
    color: '#fdba74',
    icon: '🥉',
  },
};

function getCurrentYearMonth(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function getAuthToken(): string {
  try {
    return (localStorage.getItem('token') || '').trim();
  } catch {
    return '';
  }
}

function getDisplayName(entry: LeaderboardEntry): string {
  const full = String(entry.full_name || entry.fullName || entry.name || '').trim();
  if (full) return full;
  const uname = String(entry.username || '').trim();
  return uname ? `@${uname}` : 'VĐV SPORTY';
}

function getTierMeta(rawTier?: string | null) {
  const key = String(rawTier || 'BRONZE').trim().toUpperCase();
  return TIER_STYLE_MAP[key] || TIER_STYLE_MAP.BRONZE;
}

function getActiveSessionsCount(entry: LeaderboardEntry): number {
  return Number(
    entry.checkins_count ??
      entry.checkinsCount ??
      entry.completed_checkins ??
      entry.bookings_count ??
      entry.bookingsCount ??
      entry.sessions_count ??
      entry.total_sessions ??
      0
  );
}

const LeaderboardPage: React.FC<LeaderboardPageProps> = ({ embedded = false }) => {
  const navigate = useNavigate();

  const [activeBoard, setActiveBoard] = useState<'elo' | 'fair_play' | 'active'>('elo');
  const [selectedSport, setSelectedSport] = useState<string>('all');
  const [month] = useState<string>(() => getCurrentYearMonth());
  const [loading, setLoading] = useState<boolean>(true);
  const [copiedCode, setCopiedCode] = useState<string>('');

  const [topElo, setTopElo] = useState<LeaderboardEntry[]>([]);
  const [topFairPlay, setTopFairPlay] = useState<LeaderboardEntry[]>([]);
  const [topActiveMonth, setTopActiveMonth] = useState<LeaderboardEntry[]>([]);
  const [myChallenge, setMyChallenge] = useState<MonthlyChallengeStatus | null>(null);

  const isLoggedIn = Boolean(getAuthToken());

  useEffect(() => {
    if (embedded) return;
    const prev = document.title;
    document.title = 'Bảng Phong Thần & Thử Thách Tháng | SPORTY';
    return () => {
      document.title = prev;
    };
  }, [embedded]);

  const fetchLeaderboardData = useCallback(async () => {
    setLoading(true);
    try {
      const token = getAuthToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
      const params: Record<string, any> = { month, limit: 10 };
      if (selectedSport !== 'all') params.sport = selectedSport;

      const [lbRes, chalRes] = await Promise.all([
        axios
          .get(`${API_BASE_URL}/api/leaderboard`, { params, headers })
          .catch(() => ({ data: {} })),
        token
          ? axios
              .get(`${API_BASE_URL}/api/challenges/monthly`, { headers })
              .catch(() => ({ data: null }))
          : Promise.resolve({ data: null }),
      ]);

      const payload = lbRes.data?.data && !Array.isArray(lbRes.data.data) ? lbRes.data.data : lbRes.data || {};
      setTopElo(Array.isArray(payload.top_elo) ? payload.top_elo : Array.isArray(payload.topElo) ? payload.topElo : []);
      setTopFairPlay(
        Array.isArray(payload.top_fair_play)
          ? payload.top_fair_play
          : Array.isArray(payload.topFairPlay)
          ? payload.topFairPlay
          : []
      );
      setTopActiveMonth(
        Array.isArray(payload.top_active_month)
          ? payload.top_active_month
          : Array.isArray(payload.topActiveMonth)
          ? payload.topActiveMonth
          : []
      );

      const challengeFromLb = payload.my_challenge || payload.myChallenge || null;
      const challengeFromApi = chalRes.data?.data || chalRes.data?.challenge || chalRes.data || null;
      const mergedChallenge = challengeFromApi?.year_month || challengeFromApi?.completed_checkins !== undefined
        ? challengeFromApi
        : challengeFromLb;
      setMyChallenge(mergedChallenge || null);
    } finally {
      setLoading(false);
    }
  }, [selectedSport, month]);

  useEffect(() => {
    fetchLeaderboardData();
  }, [fetchLeaderboardData]);

  const currentList = useMemo(() => {
    if (activeBoard === 'fair_play') return topFairPlay;
    if (activeBoard === 'active') return topActiveMonth;
    return topElo;
  }, [activeBoard, topElo, topFairPlay, topActiveMonth]);

  const completedCheckins = Math.max(
    0,
    Number(
      myChallenge?.completed_checkins ??
        myChallenge?.completedCheckins ??
        myChallenge?.current_checkins ??
        0
    )
  );
  const targetCheckins = Math.max(
    1,
    Number(myChallenge?.target_checkins ?? myChallenge?.targetCheckins ?? myChallenge?.target ?? 5)
  );
  const challengeCompleted = Boolean(
    myChallenge?.is_completed ||
      myChallenge?.isCompleted ||
      myChallenge?.claimed ||
      completedCheckins >= targetCheckins
  );
  const challengeVoucher = String(
    myChallenge?.reward_voucher_code || myChallenge?.rewardVoucherCode || ''
  )
    .trim()
    .toUpperCase();
  const challengePct = Math.min(100, Math.round((completedCheckins / targetCheckins) * 100));

  const formatMetric = (entry: LeaderboardEntry): { value: string; unit: string } => {
    if (activeBoard === 'fair_play') {
      return {
        value: `${Math.round(Number(entry.fair_play ?? entry.fairPlay ?? entry.fair_play_score ?? 100))}`,
        unit: '/100 Fair-Play',
      };
    }
    if (activeBoard === 'active') {
      return {
        value: `${getActiveSessionsCount(entry)}`,
        unit: 'buổi tháng này',
      };
    }
    return {
      value: `${Math.round(Number(entry.elo_rating ?? entry.eloRating ?? 1200))}`,
      unit: 'ELO',
    };
  };

  const handleCopyVoucher = (code: string) => {
    if (!code) return;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopiedCode(code);
    window.setTimeout(() => setCopiedCode(''), 2000);
  };

  const podiumTop3 = currentList.slice(0, 3);
  const restRows = currentList.slice(3);

  // Visual podium ordering: [#2 left, #1 center, #3 right]
  const podiumOrder =
    podiumTop3.length === 3
      ? [
          { entry: podiumTop3[1], rank: 2 },
          { entry: podiumTop3[0], rank: 1 },
          { entry: podiumTop3[2], rank: 3 },
        ]
      : podiumTop3.map((entry, idx) => ({ entry, rank: idx + 1 }));

  const wrapperClass = embedded
    ? 'space-y-6 sporty-lb-root'
    : 'min-h-screen pt-28 pb-16 px-4 sm:px-6 lg:px-8 relative z-10 sporty-lb-root';

  const content = (
    <div className={embedded ? 'space-y-6' : 'max-w-7xl mx-auto space-y-6'}>
      {/* Page Hero (only in standalone mode) */}
      {!embedded && (
        <div className="relative rounded-3xl overflow-hidden border border-white/15 bg-slate-950/75 backdrop-blur-xl p-6 sm:p-8 shadow-2xl">
          <div className="absolute -right-16 -top-16 w-72 h-72 bg-amber-500/15 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -left-16 -bottom-16 w-72 h-72 bg-emerald-500/15 rounded-full blur-3xl pointer-events-none" />
          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-2 max-w-3xl">
              <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-amber-500/20 border border-amber-400/45 text-xs font-extrabold uppercase tracking-wider sporty-lb-amber">
                <Trophy className="w-3.5 h-3.5" /> SPORTY Community Ranking • Tháng {month.split('-')[1]}/{month.split('-')[0]}
              </div>
              <h1 className="text-3xl sm:text-4xl font-black tracking-tight sporty-lb-white m-0">
                Bảng Phong Thần &{' '}
                <span className="sporty-lb-emerald">Thử Thách Check-in Tháng</span>
              </h1>
              <p className="text-sm sm:text-base sporty-lb-muted m-0">
                Vinh danh những vận động viên xuất sắc nhất theo điểm ELO, tinh thần Fair-Play và độ tích cực ra sân hàng tháng.
              </p>
            </div>

            <button
              type="button"
              onClick={fetchLeaderboardData}
              className="self-start lg:self-center inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-slate-900/90 hover:bg-slate-800 border border-white/15 text-xs font-bold cursor-pointer sporty-lb-white"
            >
              <RefreshCw className={`w-4 h-4 text-emerald-400 ${loading ? 'animate-spin' : ''}`} />
              <span>Làm mới BXH</span>
            </button>
          </div>
        </div>
      )}

      {/* LIVE MONTHLY CHECK-IN 5/5 CHALLENGE CARD */}
      <div
        className={`rounded-3xl p-5 sm:p-6 backdrop-blur-xl border shadow-xl ${
          challengeCompleted
            ? 'bg-gradient-to-r from-amber-950/80 via-slate-950/90 to-emerald-950/85 border-amber-400/60'
            : 'bg-gradient-to-r from-emerald-950/75 via-slate-950/90 to-cyan-950/80 border-emerald-400/45'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-2 flex-1 min-w-0">
            <div className="flex items-center flex-wrap gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/50 text-xs font-extrabold uppercase sporty-lb-amber">
                <Flame className="w-3.5 h-3.5" /> Thử Thách Check-in Tháng {month}
              </span>
              {challengeCompleted && (
                <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-emerald-500/25 border border-emerald-400/60 text-xs font-extrabold sporty-lb-emerald">
                  <CheckCircle2 className="w-3.5 h-3.5" /> ĐÃ HOÀN THÀNH 5/5!
                </span>
              )}
            </div>

            <h2 className="text-lg sm:text-xl font-black sporty-lb-white m-0">
              {challengeCompleted
                ? '🎉 Chúc mừng! Bạn đã mở khóa Quà Thử Thách Check-in 5/5 tháng này'
                : `Check-in đủ ${targetCheckins} buổi trong tháng — Nhận Voucher -15% + Miễn phí nước thể thao`}
            </h2>

            <p className="text-xs sm:text-sm sporty-lb-muted m-0">
              {isLoggedIn
                ? challengeCompleted
                  ? myChallenge?.bonus_perk_text ||
                    myChallenge?.bonusPerkText ||
                    '🥤 Quà Thử Thách 5/5: Voucher giảm 15% + Miễn phí 1 chai nước thể thao cho buổi đặt tiếp theo.'
                  : `Bạn đã check-in ${completedCheckins}/${targetCheckins} buổi trong tháng ${month}. Chỉ còn ${Math.max(
                      0,
                      targetCheckins - completedCheckins
                    )} buổi nữa để nhận thưởng tự động!`
                : 'Đăng nhập tài khoản SPORTY để tự động tích lũy số buổi check-in QR tại sân và nhận thưởng Voucher -15% mỗi tháng.'}
            </p>

            {/* Progress Bar */}
            {isLoggedIn && (
              <div className="pt-1 max-w-xl space-y-1.5">
                <div className="flex items-center justify-between text-xs font-extrabold">
                  <span className="sporty-lb-emerald">
                    Tiến độ của bạn: {Math.min(completedCheckins, targetCheckins)} / {targetCheckins} buổi
                  </span>
                  <span className="sporty-lb-amber">{challengePct}%</span>
                </div>
                <div className="w-full h-3 rounded-full bg-slate-900 border border-white/10 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${challengePct}%`,
                      background: challengeCompleted
                        ? 'linear-gradient(90deg, #fbbf24, #10b981)'
                        : 'linear-gradient(90deg, #10b981, #06b6d4)',
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center gap-2 shrink-0">
            {!isLoggedIn ? (
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="px-5 py-3 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-sm flex items-center justify-center gap-2 border-0 cursor-pointer"
              >
                <LogIn className="w-4 h-4 text-slate-950" />
                <span className="sporty-lb-dark">Đăng nhập tích điểm</span>
              </button>
            ) : challengeCompleted && challengeVoucher ? (
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyVoucher(challengeVoucher)}
                  className="px-4 py-2 rounded-xl bg-slate-900/90 border border-dashed border-emerald-400/70 font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span className="sporty-lb-emerald">{challengeVoucher}</span>
                  {copiedCode === challengeVoucher ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-emerald-300" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/fields?voucher=${encodeURIComponent(challengeVoucher)}`)}
                  className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 to-emerald-400 font-black text-xs flex items-center justify-center gap-1.5 border-0 cursor-pointer"
                >
                  <Zap className="w-3.5 h-3.5 text-slate-950 fill-current" />
                  <span className="sporty-lb-dark">Đặt sân dùng ngay</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => navigate('/fields')}
                className="px-5 py-3 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-sm flex items-center justify-center gap-2 border-0 cursor-pointer"
              >
                <Zap className="w-4 h-4 text-slate-950 fill-current" />
                <span className="sporty-lb-dark">Đặt sân tích buổi ngay</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* BOARD TABS + SPORT FILTER */}
      <div className="rounded-3xl bg-slate-950/75 backdrop-blur-xl border border-white/10 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {[
            {
              id: 'elo' as const,
              label: 'Top Điểm ELO theo Bộ môn',
              icon: <Trophy className="w-4 h-4" />,
            },
            {
              id: 'fair_play' as const,
              label: 'Top Tinh thần Fair-Play',
              icon: <Shield className="w-4 h-4" />,
            },
            {
              id: 'active' as const,
              label: 'Top VĐV Tích cực Nhất Tháng',
              icon: <Flame className="w-4 h-4" />,
            },
          ].map((tab) => {
            const active = activeBoard === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveBoard(tab.id)}
                className={`px-4 py-2.5 rounded-2xl font-extrabold text-xs sm:text-sm flex items-center gap-2 transition-all cursor-pointer border ${
                  active
                    ? 'bg-gradient-to-r from-emerald-500 to-teal-400 border-emerald-300 shadow-lg shadow-emerald-500/20'
                    : 'bg-slate-900/90 border-white/10 hover:border-emerald-400/45'
                }`}
              >
                <span className={active ? 'sporty-lb-dark' : 'sporty-lb-emerald'}>{tab.icon}</span>
                <span className={active ? 'sporty-lb-dark' : 'sporty-lb-white'}>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Sport filter pills */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {SPORT_OPTIONS.map((sp) => {
            const selected = selectedSport === sp.id;
            return (
              <button
                key={sp.id}
                type="button"
                onClick={() => setSelectedSport(sp.id)}
                className={`px-3.5 py-1.5 rounded-xl font-bold text-xs flex items-center gap-1.5 shrink-0 cursor-pointer border transition-all ${
                  selected
                    ? 'bg-amber-400/20 border-amber-400/70'
                    : 'bg-slate-900/80 border-white/10 hover:border-white/25'
                }`}
              >
                <span>{sp.icon}</span>
                <span className={selected ? 'sporty-lb-amber' : 'sporty-lb-muted'}>{sp.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* PODIUM & RANKED TABLE */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-52 rounded-3xl bg-slate-950/70 border border-white/10 animate-pulse"
            />
          ))}
        </div>
      ) : currentList.length === 0 ? (
        <div className="rounded-3xl bg-slate-950/75 border border-white/10 p-10 text-center space-y-2">
          <Medal className="w-12 h-12 text-slate-500 mx-auto" />
          <h3 className="text-lg font-black sporty-lb-white m-0">
            Chưa có dữ liệu bảng xếp hạng cho bộ môn này
          </h3>
          <p className="text-sm sporty-lb-muted m-0">
            Hãy là người đầu tiên đặt sân, check-in và ghi danh lên Bảng Phong Thần SPORTY tháng này!
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Top 3 Podium Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            {podiumOrder.map(({ entry, rank }) => {
              const name = getDisplayName(entry);
              const tier = getTierMeta(entry.loyalty_tier || entry.loyaltyTier);
              const metric = formatMetric(entry);
              const isFirst = rank === 1;
              const isSecond = rank === 2;
              const medalEmoji = isFirst ? '🥇' : isSecond ? '🥈' : '🥉';

              return (
                <div
                  key={`${activeBoard}-${entry.id ?? entry.user_id ?? entry.username ?? rank}`}
                  className={`rounded-3xl p-5 backdrop-blur-xl border text-center relative overflow-hidden transition-all ${
                    isFirst
                      ? 'bg-gradient-to-b from-amber-950/80 via-slate-950/90 to-slate-950/95 border-amber-400/75 shadow-2xl shadow-amber-500/20 md:-mt-4 md:py-7'
                      : isSecond
                      ? 'bg-gradient-to-b from-slate-800/80 via-slate-950/90 to-slate-950/95 border-slate-300/45 shadow-xl'
                      : 'bg-gradient-to-b from-orange-950/65 via-slate-950/90 to-slate-950/95 border-orange-400/45 shadow-xl'
                  }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xl">{medalEmoji}</span>
                    <span
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold"
                      style={{
                        background: tier.bg,
                        border: `1px solid ${tier.border}`,
                        color: tier.color,
                      }}
                    >
                      {tier.icon} {tier.label}
                    </span>
                  </div>

                  <div
                    className="w-16 h-16 mx-auto rounded-full flex items-center justify-center font-black text-2xl mb-3 shadow-lg"
                    style={{
                      background: isFirst
                        ? 'linear-gradient(135deg, #fbbf24, #f59e0b)'
                        : isSecond
                        ? 'linear-gradient(135deg, #cbd5e1, #64748b)'
                        : 'linear-gradient(135deg, #fb923c, #c2410c)',
                      color: '#090d16',
                      border: '3px solid rgba(255,255,255,0.25)',
                    }}
                  >
                    {name.replace(/^@/, '').charAt(0).toUpperCase() || 'S'}
                  </div>

                  <div className="text-xs font-extrabold uppercase tracking-wider sporty-lb-amber mb-0.5">
                    Hạng #{rank}
                  </div>
                  <h3 className="text-lg font-black sporty-lb-white truncate m-0">{name}</h3>
                  {entry.username && (
                    <div className="text-xs sporty-lb-muted truncate">@{entry.username}</div>
                  )}

                  <div className="mt-4 pt-3 border-t border-white/10">
                    <div className="text-2xl font-black sporty-lb-emerald leading-none">
                      {metric.value}
                    </div>
                    <div className="text-[11px] font-bold sporty-lb-muted mt-1">{metric.unit}</div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Remaining Ranked Rows (#4 - #10) */}
          {restRows.length > 0 && (
            <div className="rounded-3xl bg-slate-950/80 backdrop-blur-xl border border-white/10 overflow-hidden shadow-xl">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/10 bg-slate-900/80 text-[11px] uppercase tracking-wider sporty-lb-muted">
                      <th className="py-3.5 px-4">Hạng</th>
                      <th className="py-3.5 px-4">Vận động viên</th>
                      <th className="py-3.5 px-4">Hạng Loyalty</th>
                      <th className="py-3.5 px-4 text-right">Thành tích</th>
                    </tr>
                  </thead>
                  <tbody>
                    {restRows.map((entry, idx) => {
                      const rank = idx + 4;
                      const name = getDisplayName(entry);
                      const tier = getTierMeta(entry.loyalty_tier || entry.loyaltyTier);
                      const metric = formatMetric(entry);
                      return (
                        <tr
                          key={`${activeBoard}-row-${entry.id ?? entry.user_id ?? idx}`}
                          className="border-b border-white/5 hover:bg-white/5 transition-colors"
                        >
                          <td className="py-3.5 px-4 font-black text-sm sporty-lb-amber">#{rank}</td>
                          <td className="py-3.5 px-4">
                            <div className="flex items-center gap-3">
                              <div className="w-9 h-9 rounded-full bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center font-black text-sm sporty-lb-emerald shrink-0">
                                {name.replace(/^@/, '').charAt(0).toUpperCase() || 'S'}
                              </div>
                              <div className="min-w-0">
                                <div className="font-bold text-sm sporty-lb-white truncate">{name}</div>
                                {entry.username && (
                                  <div className="text-xs sporty-lb-muted truncate">@{entry.username}</div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-4">
                            <span
                              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold"
                              style={{
                                background: tier.bg,
                                border: `1px solid ${tier.border}`,
                                color: tier.color,
                              }}
                            >
                              {tier.icon} {tier.label}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <span className="font-black text-base sporty-lb-emerald">{metric.value}</span>{' '}
                            <span className="text-xs sporty-lb-muted">{metric.unit}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <style>{`
        .light-mode .sporty-lb-root .sporty-lb-white,
        .sporty-lb-root .sporty-lb-white { color: #ffffff !important; }
        .light-mode .sporty-lb-root .sporty-lb-muted,
        .sporty-lb-root .sporty-lb-muted { color: #cbd5e1 !important; }
        .light-mode .sporty-lb-root .sporty-lb-emerald,
        .sporty-lb-root .sporty-lb-emerald { color: #6ee7b7 !important; }
        .light-mode .sporty-lb-root .sporty-lb-amber,
        .sporty-lb-root .sporty-lb-amber { color: #fcd34d !important; }
        .light-mode .sporty-lb-root .sporty-lb-dark,
        .sporty-lb-root .sporty-lb-dark { color: #052e16 !important; }
      `}</style>
    </div>
  );

  return <div className={wrapperClass}>{content}</div>;
};

export default LeaderboardPage;
