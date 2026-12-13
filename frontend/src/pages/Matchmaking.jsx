import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import axios from 'axios';
import DateInput from '../components/DateInput';
import { formatMatchSchedule, vietnamDateKey } from '../utils/dateTime';
import { API_BASE_URL } from '../utils/apiConfig';
import {
  subscribeMarketingUpdates,
  subscribeTournamentUpdates,
  formatVND,
} from '../utils/pricingSocket';
import { recordBannerClick } from '../utils/attributionTracker';
import { resolveBannerVariant } from '../utils/abVariantResolver';
import { trackBannerClick } from '../utils/analyticsClient';
import { useBannerImpression } from '../hooks/useBannerImpression';
import { buildReferralShareUrl, getCurrentUserReferralCode } from '../utils/referralTracker';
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
  X,
  CalendarClock,
  Award,
  Coins,
  Calendar,
  Megaphone,
  ExternalLink,
  ZoomIn,
  Gift,
} from 'lucide-react';

const stripDiacritics = (input) =>
  String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();

const normalizeSportKey = (raw) => {
  const s = stripDiacritics(raw);
  if (!s) return '';
  if (s === 'all' || s === 'tat ca' || s.includes('tat ca')) return 'all';
  if (s.includes('bong da') || s.includes('football') || s.includes('soccer') || s.includes('futsal')) {
    return 'football';
  }
  if (s.includes('cau long') || s.includes('badminton')) return 'badminton';
  if (s.includes('tennis') || s.includes('quan vot')) return 'tennis';
  if (s.includes('bong ro') || s.includes('basketball')) return 'basketball';
  return s;
};

const mapSportQueryToTab = (raw) => {
  const key = normalizeSportKey(raw);
  if (key === 'football') return 'Bóng đá';
  if (key === 'badminton') return 'Cầu lông';
  if (key === 'basketball') return 'Bóng rổ';
  if (key === 'tennis') return 'Tennis';
  return 'All';
};

const parseBannerMs = (raw) => {
  if (!raw) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.getTime();
  const str = String(raw).trim();
  if (!str) return null;
  const ms = new Date(str).getTime();
  return Number.isNaN(ms) ? null : ms;
};

const formatBannerCountdown = (msRemaining) => {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const hhmmss = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return days > 0 ? `${days}d ${hhmmss}` : hhmmss;
};

const resolveBannerMediaUrl = (raw) => {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const clean = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${API_BASE_URL}${clean}`;
};

const MatchmakingImpressionCard = ({ campaignCode, placement, variant, className, children }) => {
  const ref = useBannerImpression({
    campaignCode,
    placement,
    variant,
    enabled: Boolean(campaignCode),
  });
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
};

const parseBannerEventMeta = (banner) => {
  const raw =
    banner?.eventMetadata ??
    banner?.event_metadata ??
    banner?.eventMetadataJson ??
    banner?.event_metadata_json;
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const prizePool = String(obj.prize_pool ?? obj.prizePool ?? '').trim();
  const entryFee = String(obj.entry_fee ?? obj.entryFee ?? '').trim();
  const rawTeams = obj.max_teams ?? obj.maxTeams;
  const maxTeams =
    rawTeams !== null && rawTeams !== undefined && String(rawTeams).trim() !== ''
      ? String(rawTeams).trim()
      : '';
  const registrationDeadline = String(obj.registration_deadline ?? obj.registrationDeadline ?? '').trim();
  const sponsors = String(obj.sponsors ?? '').trim();
  if (!prizePool && !entryFee && !maxTeams && !registrationDeadline && !sponsors) return null;
  return { prizePool, entryFee, maxTeams, registrationDeadline, sponsors };
};

const normalizeBannerListField = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      // fallback split
    }
  }
  return str
    .split(/[,;|]/)
    .map((x) => x.trim())
    .filter(Boolean);
};

const isMatchmakingBannerVisible = (banner, nowMs) => {
  if (!banner) return false;
  const lifecycle = String(banner.lifecycleStatus || banner.lifecycle_status || '').trim().toUpperCase();
  if (['EXPIRED', 'REVOKED', 'DRAFT', 'ARCHIVED'].includes(lifecycle)) return false;

  const endMs = parseBannerMs(banner.endAt || banner.end_at);
  if (endMs !== null && endMs <= nowMs) return false;

  const startMs = parseBannerMs(banner.startAt || banner.start_at);
  const teaserMs = parseBannerMs(banner.teaserStartAt || banner.teaser_start_at);
  const displayStatus = String(banner.displayStatus || banner.display_status || '').trim().toUpperCase();
  const displayMode = String(banner.displayMode || banner.display_mode || '').trim().toUpperCase();

  if (startMs !== null && startMs > nowMs) {
    const isTeaser =
      displayStatus === 'UPCOMING_TEASER' ||
      displayMode === 'UPCOMING_TEASER' ||
      (lifecycle === 'SCHEDULED' && teaserMs !== null);
    if (!isTeaser) return false;
    if (teaserMs !== null && teaserMs > nowMs) return false;
  }

  const usageLimit = Number(banner.usageLimit ?? banner.usage_limit ?? 0);
  const rem = banner.remainingCount ?? banner.remaining_count ?? null;
  if (usageLimit > 0 && rem !== null && Number(rem) <= 0) return false;

  return true;
};

const resolveBannerStatus = (banner, nowMs) => {
  const startMs = parseBannerMs(banner?.startAt || banner?.start_at);
  const endMs = parseBannerMs(banner?.endAt || banner?.end_at);
  const serverStatus = String(banner?.displayStatus || banner?.display_status || '').trim().toUpperCase();
  const rem = banner?.remainingCount ?? banner?.remaining_count ?? null;
  if (startMs !== null && nowMs < startMs) return 'UPCOMING_TEASER';
  if (
    serverStatus === 'URGENT' ||
    (endMs !== null && endMs - nowMs <= 24 * 3600 * 1000) ||
    (rem !== null && Number(rem) > 0 && Number(rem) <= 3)
  ) {
    return 'URGENT';
  }
  return 'ACTIVE';
};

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

const BRANCH_ID_NAME_MAP = {
  1: 'SPORTY Quận 1',
  2: 'SPORTY Quận 7',
  3: 'SPORTY Thủ Đức',
};

const mapSportToSelectValue = (raw) => {
  const key = normalizeSportKey(raw);
  if (key === 'badminton') return 'Cầu lông';
  if (key === 'basketball') return 'Bóng rổ';
  if (key === 'tennis') return 'Tennis';
  return 'Bóng đá';
};

const Matchmaking = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const autoOpenedRecruitRef = useRef('');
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
  const [filterSport, setFilterSport] = useState(() =>
    mapSportQueryToTab(searchParams.get('sport') || '')
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalInitialMode, setModalInitialMode] = useState('team_vs_team');
  const [modalPrefill, setModalPrefill] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);

  // Contextual Matchmaking Banners (live Tournaments + placement=MATCHMAKING_BANNER)
  const [liveTournaments, setLiveTournaments] = useState([]);
  const [matchBanners, setMatchBanners] = useState([]);
  const [bannerNowMs, setBannerNowMs] = useState(() => Date.now());
  const [failedBannerThumbs, setFailedBannerThumbs] = useState({});
  const [lightboxBanner, setLightboxBanner] = useState(null);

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

  const fetchMatchmakingBanners = useCallback(async () => {
    try {
      // PUBLIC endpoints — NO Authorization header
      const [bannersRes, tournamentsRes] = await Promise.all([
        axios
          .get(`${API_BASE_URL}/api/promotions/active-banners`, {
            params: { placement: 'MATCHMAKING_BANNER' },
          })
          .catch(() => ({ data: { banners: [] } })),
        axios
          .get(`${API_BASE_URL}/api/tournaments`)
          .catch(() => ({ data: { tournaments: [] } })),
      ]);

      const rawList = Array.isArray(bannersRes.data?.banners)
        ? bannersRes.data.banners
        : Array.isArray(bannersRes.data?.data)
        ? bannersRes.data.data
        : [];
      const rawTournaments = Array.isArray(tournamentsRes.data?.tournaments)
        ? tournamentsRes.data.tournaments
        : Array.isArray(tournamentsRes.data?.data)
        ? tournamentsRes.data.data
        : Array.isArray(tournamentsRes.data)
        ? tournamentsRes.data
        : [];

      const tick = Date.now();
      setMatchBanners(rawList.filter((item) => isMatchmakingBannerVisible(item, tick)));
      setLiveTournaments(
        rawTournaments.filter((t) => {
          const st = String(t.status || '').toUpperCase();
          return st === 'REGISTRATION_OPEN' || st === 'UPCOMING';
        })
      );
      setBannerNowMs(tick);
    } catch {
      // Keep current list on transient network error
    }
  }, []);

  useEffect(() => {
    fetchMatches();
    fetchMatchmakingBanners();
  }, [fetchMatchmakingBanners]);

  // Auto-open CreateMatchModal prefilled when arriving from TournamentDetail ("Tìm thêm đồng đội cho giải này")
  const openRecruitForTournament = useCallback((info) => {
    if (!info) return;
    const sportSelect = mapSportToSelectValue(info.sport_type || info.sportType || 'Bóng đá');
    const branchId = info.branch_id ?? info.branchId ?? null;
    const branchName =
      info.branch_name ||
      info.branchName ||
      (branchId && BRANCH_ID_NAME_MAP[Number(branchId)]) ||
      'SPORTY Quận 1';
    const titleStr = String(info.title || info.slug || 'Giải đấu SPORTY').trim();

    setFilterSport(mapSportQueryToTab(sportSelect));
    setActiveMode('solo_recruit');
    setModalInitialMode('solo_recruit');
    setModalPrefill({
      title: `[Tuyển quân ${titleStr}] Tìm đồng đội cùng thi đấu`,
      sport_type: sportSelect,
      branch_name: branchName,
      required_players: Math.max(2, Number(info.team_size ?? info.teamSize ?? 5)),
      description: `Đội mình chuẩn bị đăng ký giải "${titleStr}" tại ${branchName}. Cần tuyển thêm anh em đam mê vào đội hình cùng tham gia thi đấu!`,
    });
    setIsModalOpen(true);
  }, []);

  useEffect(() => {
    const stateInfo = location.state?.recruitTournament || null;
    const querySlug = (searchParams.get('recruitTournament') || '').trim();
    const queryTitle = (searchParams.get('title') || '').trim();
    const querySport = (searchParams.get('sport') || '').trim();
    const queryBranch = (searchParams.get('branch') || '').trim();

    const sig = stateInfo
      ? `state:${stateInfo.slug || stateInfo.title}`
      : querySlug
      ? `query:${querySlug}:${queryTitle}`
      : '';
    if (!sig || autoOpenedRecruitRef.current === sig) return;
    autoOpenedRecruitRef.current = sig;

    if (stateInfo) {
      openRecruitForTournament(stateInfo);
    } else if (querySlug) {
      openRecruitForTournament({
        slug: querySlug,
        title: queryTitle || querySlug,
        sport_type: querySport || 'Bóng đá',
        branch_name: queryBranch || 'SPORTY Quận 1',
      });
    }
  }, [location.state, searchParams, openRecruitForTournament]);

  // Real-time Socket.io updates for MATCHMAKING_BANNER & Live Tournaments
  useEffect(() => {
    const unsubscribe = subscribeMarketingUpdates((evt) => {
      const eventName = String(evt?.eventName || '');
      const lifecycle = String(evt?.lifecycleStatus || evt?.lifecycle_status || '').toUpperCase();
      const action = String(evt?.action || '').toLowerCase();

      if (
        eventName === 'marketing:campaign_expired' ||
        lifecycle === 'EXPIRED' ||
        lifecycle === 'REVOKED' ||
        action === 'expire' ||
        action === 'revoke'
      ) {
        const targetCampaign = evt?.campaignCode || evt?.campaign_code || null;
        const targetVoucher = evt?.voucherCode || evt?.voucher_code || null;
        const targetId = evt?.promotionId ?? evt?.promotion_id ?? null;

        setMatchBanners((prev) =>
          prev.filter((b) => {
            if (targetId && Number(b.promotionId ?? b.id) === Number(targetId)) return false;
            if (targetCampaign && (b.campaignCode || b.campaign_code) === targetCampaign) return false;
            if (
              targetVoucher &&
              String(b.voucherCode || b.voucher_code || '').toUpperCase() ===
                String(targetVoucher).toUpperCase()
            ) {
              return false;
            }
            return true;
          })
        );
      }

      if (eventName === 'marketing:campaign_updated' || eventName === 'marketing:campaign_activated') {
        setFailedBannerThumbs({});
      }

      fetchMatchmakingBanners();
    });

    const unsubTournament = subscribeTournamentUpdates(() => {
      fetchMatchmakingBanners();
    });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
      if (typeof unsubTournament === 'function') unsubTournament();
    };
  }, [fetchMatchmakingBanners]);

  // Live 1-second timer for countdown & instant auto-expiry removal without F5
  useEffect(() => {
    if (matchBanners.length === 0 && liveTournaments.length === 0) return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setBannerNowMs(tick);
      let hadExpired = false;
      setMatchBanners((prev) => {
        const alive = prev.filter((item) => {
          const endMs = parseBannerMs(item.endAt || item.end_at);
          if (endMs !== null && endMs <= tick) {
            hadExpired = true;
            return false;
          }
          return true;
        });
        return alive.length !== prev.length ? alive : prev;
      });
      if (hadExpired) {
        fetchMatchmakingBanners();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [matchBanners.length, liveTournaments.length, fetchMatchmakingBanners]);

  // Đóng Lightbox banner khi bấm Escape
  useEffect(() => {
    if (!lightboxBanner) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setLightboxBanner(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxBanner]);

  // Lọc giải đấu sống khớp với tab filterSport hiện tại (ưu tiên REGISTRATION_OPEN lên đầu)
  const contextualTournaments = useMemo(() => {
    const selectedSportKey = filterSport === 'All' ? '' : normalizeSportKey(filterSport);
    const filtered = liveTournaments.filter((t) => {
      const st = String(t.status || '').toUpperCase();
      if (st !== 'REGISTRATION_OPEN' && st !== 'UPCOMING') return false;
      if (!selectedSportKey) return true;
      const tSportKey = normalizeSportKey(t.sport_type || t.sportType || '');
      return !tSportKey || tSportKey === 'all' || tSportKey === selectedSportKey;
    });
    return [...filtered].sort((a, b) => {
      const aOpen = String(a.status || '').toUpperCase() === 'REGISTRATION_OPEN' ? 1 : 0;
      const bOpen = String(b.status || '').toUpperCase() === 'REGISTRATION_OPEN' ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      const aDead = parseBannerMs(a.registration_deadline) ?? Number.MAX_SAFE_INTEGER;
      const bDead = parseBannerMs(b.registration_deadline) ?? Number.MAX_SAFE_INTEGER;
      return aDead - bDead;
    });
  }, [liveTournaments, filterSport]);

  // Lọc banner ngữ cảnh tự động theo tab filterSport hiện tại (tránh lặp các giải đấu đã hiển thị)
  const contextualBanners = useMemo(() => {
    const shownCampaignCodes = new Set(
      contextualTournaments
        .map((t) => String(t.linked_campaign_code || t.linkedCampaignCode || '').trim())
        .filter(Boolean)
    );
    const selectedSportKey = filterSport === 'All' ? '' : normalizeSportKey(filterSport);
    const filtered = matchBanners.filter((b) => {
      if (!isMatchmakingBannerVisible(b, bannerNowMs)) return false;
      const bCode = String(b.campaignCode || b.campaign_code || '').trim();
      if (bCode && shownCampaignCodes.has(bCode)) return false;
      if (!selectedSportKey) return true;
      const sports = normalizeBannerListField(b.sportTypes ?? b.sport_types);
      if (sports.length === 0) return true;
      const sportKeys = sports.map((s) => normalizeSportKey(s));
      return sportKeys.includes('all') || sportKeys.includes(selectedSportKey);
    });

    return [...filtered].sort((a, b) => {
      const priDiff = Number(b.priority ?? 50) - Number(a.priority ?? 50);
      if (priDiff !== 0) return priDiff;
      const endA = parseBannerMs(a.endAt || a.end_at) ?? Number.MAX_SAFE_INTEGER;
      const endB = parseBannerMs(b.endAt || b.end_at) ?? Number.MAX_SAFE_INTEGER;
      return endA - endB;
    });
  }, [matchBanners, contextualTournaments, bannerNowMs, filterSport]);

  const handleBannerCtaClick = (rawBanner) => {
    const banner = rawBanner?.variantKey ? rawBanner : resolveBannerVariant(rawBanner);
    const campaignType = String(banner.campaignType || banner.campaign_type || 'PROMOTION')
      .trim()
      .toUpperCase();
    const isPromotion = campaignType === 'PROMOTION';
    const campaignCode = String(banner.campaignCode || banner.campaign_code || '').trim();
    const variantKey = banner.variantKey || 'SINGLE';
    const voucherCode = String(banner.voucherCode || banner.voucher_code || banner.code || '')
      .trim()
      .toUpperCase();
    const discountPct = Number(banner.discountPercent ?? banner.discount_percent ?? 0);

    recordBannerClick({
      campaign_code: campaignCode,
      placement: 'MATCHMAKING_BANNER',
      variant: variantKey,
      utm_source: 'matchmaking_banner',
      voucher: isPromotion || discountPct > 0 ? voucherCode : '',
    });
    trackBannerClick({
      campaign_code: campaignCode,
      placement: 'MATCHMAKING_BANNER',
      variant: variantKey,
    });

    const rawCtaUrl = String(banner.ctaUrl || banner.cta_url || '').trim();
    if (rawCtaUrl) {
      if (/^https?:\/\//i.test(rawCtaUrl)) {
        window.open(rawCtaUrl, '_blank', 'noopener,noreferrer');
        return;
      }
      if (rawCtaUrl.startsWith('/')) {
        navigate(rawCtaUrl);
        return;
      }
    }

    if (isPromotion || (discountPct > 0 && voucherCode)) {
      const params = new URLSearchParams();
      if (voucherCode) params.set('voucher', voucherCode);
      if (campaignCode) params.set('campaign', campaignCode);
      const branchId = banner.branchId ?? banner.branch_id ?? '';
      if (branchId !== '' && branchId !== null && branchId !== undefined) {
        params.set('branchId', String(branchId));
      }
      if (filterSport !== 'All') params.set('sport', filterSport);
      params.set('utm_source', 'matchmaking_banner');
      navigate(`/fields?${params.toString()}`);
      return;
    }

    setLightboxBanner(banner);
  };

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
    <div className="min-h-screen bg-transparent text-white pt-28 pb-12 px-4 sm:px-6 lg:px-8 relative">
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

          <div className="relative z-10 flex flex-col gap-5">
            <div className="space-y-3 max-w-4xl">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold uppercase tracking-wider">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>Sàn Cáp Kèo Đối Đầu &amp; Ghép Hội Đá Chung Chuẩn Thực Tế</span>
              </div>
              <h1 className="text-[28px] sm:text-[36px] font-extrabold sporty-vi-heading text-white m-0">
                Đấu Trường <span className="text-emerald-400">Cáp Kèo 2 Đội</span> &amp;{' '}
                <span className="text-cyan-400">Ghép Lẻ Đá Chung</span>
              </h1>
              <p className="text-slate-300 text-sm sm:text-base leading-relaxed m-0 max-w-3xl">
                Tách biệt rõ ràng 2 nhu cầu thực tế:{' '}
                <strong className="text-emerald-300">⚔️ Cáp Kèo Đối Thủ (1 Sân 2 Đội)</strong> — Đại diện Đội A tạo kèo, chỉ cần 1 đại diện Đội B bấm nhận là chốt trận; và{' '}
                <strong className="text-cyan-300">🤝 Tuyển Người Đá Chung</strong> — Dành riêng cho cá nhân đi lẻ 1 mình muốn tìm hội đá chung!
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setModalPrefill(null);
                  setModalInitialMode('team_vs_team');
                  setIsModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-2 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-extrabold text-sm px-5 py-3 rounded-2xl shadow-lg shadow-emerald-500/25 transition-all cursor-pointer whitespace-nowrap"
              >
                <Swords className="w-4 h-4 shrink-0" />
                <span>+ Tạo Kèo Đối Đầu (2 Đội)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setModalPrefill(null);
                  setModalInitialMode('solo_recruit');
                  setIsModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-2 bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 font-bold text-sm px-5 py-3 rounded-2xl transition-all cursor-pointer whitespace-nowrap"
              >
                <UserPlus className="w-4 h-4 text-cyan-300 shrink-0" />
                <span>+ Tuyển Người Đá Chung</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const refUrl = buildReferralShareUrl('/matchmaking');
                  const myCode = getCurrentUserReferralCode();
                  if (navigator?.clipboard?.writeText) {
                    navigator.clipboard.writeText(refUrl).catch(() => {});
                  }
                  showToast(
                    myCode
                      ? `🤝 Đã sao chép link mời đồng đội kèm mã giới thiệu ${myCode}! Cả 2 cùng nhận thưởng sau đơn đầu tiên.`
                      : '🤝 Đã sao chép link chia sẻ Sàn Ghép Đội SPORTY! Đăng nhập để đính kèm mã giới thiệu nhận thưởng đôi.',
                    'success'
                  );
                }}
                className="inline-flex items-center justify-center gap-2 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/45 text-amber-200 font-bold text-sm px-4 py-3 rounded-2xl transition-all cursor-pointer whitespace-nowrap"
              >
                <Gift className="w-4 h-4 text-amber-300 shrink-0" />
                <span>Chia sẻ kèm mã giới thiệu</span>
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

        {/* CONTEXTUAL MARKETING & TOURNAMENT BANNER STRIP (Prioritizing Live Tournaments matching filterSport) */}
        {(contextualTournaments.length > 0 || contextualBanners.length > 0) && (
          <div className="space-y-3 sporty-mm-banner-strip">
            {contextualTournaments.slice(0, 2).map((t) => {
              const tStatus = String(t.status || 'UPCOMING').toUpperCase();
              const isOpen = tStatus === 'REGISTRATION_OPEN';
              const sportLabel = t.sport_type || t.sportType || 'Thể thao';
              const bId = t.branch_id ?? t.branchId ?? null;
              const branchLabel =
                t.branch_name || t.branchName || (bId && BRANCH_ID_NAME_MAP[Number(bId)]) || 'Hệ thống SPORTY';
              const confirmed = Number(t.confirmed_count ?? t.confirmedCount ?? 0);
              const maxP = Math.max(1, Number(t.max_participants ?? t.maxParticipants ?? 16));
              const remaining = Math.max(0, Number(t.remaining_slots ?? t.remainingSlots ?? maxP - confirmed));
              const effectiveFee = Number(t.effective_entry_fee ?? t.effectiveEntryFee ?? t.entry_fee ?? 0);
              const targetMs = isOpen
                ? parseBannerMs(t.registration_deadline)
                : parseBannerMs(t.registration_open_at);
              const remMs = targetMs !== null ? Math.max(0, targetMs - bannerNowMs) : null;
              const thumbUrl = resolveBannerMediaUrl(
                t.banner_wide_url || t.bannerWideUrl || t.poster_vertical_url || t.posterVerticalUrl
              );
              const thumbKey = `tour_${t.id}_${thumbUrl || ''}`;
              const hasThumb = Boolean(thumbUrl && !failedBannerThumbs[thumbKey]);
              const tourCampaignCode = String(
                t.linked_campaign_code || t.linkedCampaignCode || t.slug || ''
              ).trim();

              return (
                <MatchmakingImpressionCard
                  key={`tour-${t.id || t.slug}`}
                  campaignCode={tourCampaignCode}
                  placement="MATCHMAKING_BANNER"
                  variant="SINGLE"
                  className={`rounded-3xl p-3.5 sm:p-4 backdrop-blur-xl border shadow-xl flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 transition-all ${
                    isOpen
                      ? 'bg-gradient-to-r from-amber-950/75 via-slate-900/90 to-emerald-950/80 border-amber-400/55 shadow-amber-500/15'
                      : 'bg-gradient-to-r from-slate-900/90 via-slate-950/90 to-cyan-950/80 border-cyan-400/45 shadow-cyan-500/10'
                  }`}
                >
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => {
                        recordBannerClick({
                          campaign_code: tourCampaignCode,
                          placement: 'MATCHMAKING_BANNER',
                          variant: 'SINGLE',
                          utm_source: 'matchmaking_banner',
                          voucher: '',
                        });
                        trackBannerClick({
                          campaign_code: tourCampaignCode,
                          placement: 'MATCHMAKING_BANNER',
                          variant: 'SINGLE',
                        });
                        navigate(`/events/${encodeURIComponent(t.slug)}`);
                      }}
                      className="relative w-24 sm:w-28 h-20 sm:h-22 rounded-2xl overflow-hidden bg-slate-950 border border-white/15 shrink-0 flex items-center justify-center cursor-pointer group p-0"
                    >
                      {hasThumb ? (
                        <img
                          src={thumbUrl}
                          alt={t.title}
                          onError={() =>
                            setFailedBannerThumbs((prev) => ({ ...prev, [thumbKey]: true }))
                          }
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="flex flex-col items-center justify-center p-2">
                          <Trophy className="w-6 h-6 text-amber-400" />
                          <span className="text-[10px] font-black mt-1 sporty-mm-txt-amber">
                            GIẢI ĐẤU
                          </span>
                        </div>
                      )}
                    </button>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold uppercase tracking-wide ${
                            isOpen
                              ? 'bg-emerald-500/25 border border-emerald-400/60 text-emerald-200'
                              : 'bg-amber-500/25 border border-amber-400/60 text-amber-200'
                          }`}
                        >
                          <Trophy className="w-3 h-3" />
                          {isOpen ? 'Giải đấu đang mở đăng ký' : 'Giải đấu sắp khởi tranh'}
                        </span>

                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-950/80 border border-white/15 sporty-mm-txt-white">
                          🏟️ {sportLabel} • {branchLabel}
                        </span>

                        {remMs !== null && remMs > 0 && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-950/80 border border-emerald-400/35 tabular-nums sporty-mm-txt-emerald">
                            <CalendarClock className="w-3 h-3 text-emerald-400" />
                            {isOpen ? 'Còn ' : 'Mở sau '}
                            {formatBannerCountdown(remMs)}
                          </span>
                        )}
                      </div>

                      <h3 className="text-base sm:text-lg font-black leading-snug truncate sporty-mm-txt-white m-0">
                        {t.title}
                      </h3>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        {t.prize_pool_text && (
                          <span className="inline-flex items-center gap-1 font-bold sporty-mm-txt-amber">
                            <Award className="w-3.5 h-3.5 text-amber-400" /> {t.prize_pool_text}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 font-bold sporty-mm-txt-emerald">
                          <Coins className="w-3.5 h-3.5 text-emerald-400" />{' '}
                          {effectiveFee <= 0 ? 'Miễn phí' : formatVND(effectiveFee)}
                        </span>
                        <span className="inline-flex items-center gap-1 font-semibold sporty-mm-txt-muted">
                          <Users className="w-3.5 h-3.5 text-sky-400" /> Đã chốt {confirmed}/{maxP} đội (Còn {remaining} suất)
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 2 Direct Action Buttons: Đăng ký đội + Đăng bài tuyển quân đá giải */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        recordBannerClick({
                          campaign_code: tourCampaignCode,
                          placement: 'MATCHMAKING_BANNER',
                          variant: 'SINGLE',
                          utm_source: 'matchmaking_banner',
                          voucher: '',
                        });
                        trackBannerClick({
                          campaign_code: tourCampaignCode,
                          placement: 'MATCHMAKING_BANNER',
                          variant: 'SINGLE',
                        });
                        navigate(`/events/${encodeURIComponent(t.slug)}`);
                      }}
                      className="px-4 py-2.5 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-400 hover:from-amber-300 hover:to-orange-300 font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-lg cursor-pointer border-0 whitespace-nowrap"
                    >
                      <Trophy className="w-4 h-4 text-slate-950" />
                      <span className="sporty-mm-txt-dark">Đăng ký đội</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openRecruitForTournament(t)}
                      className="px-4 py-2.5 rounded-2xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 font-extrabold text-xs sm:text-sm flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <UserPlus className="w-4 h-4 text-cyan-300" />
                      <span className="sporty-mm-txt-white">Đăng bài tuyển quân đá giải</span>
                    </button>
                  </div>
                </MatchmakingImpressionCard>
              );
            })}

            {contextualBanners.slice(0, 2).map((rawBanner) => {
              const banner = resolveBannerVariant(rawBanner);
              const bannerCode = String(banner.campaignCode || banner.campaign_code || '').trim();
              const variantKey = banner.variantKey || 'SINGLE';
              const status = resolveBannerStatus(banner, bannerNowMs);
              const campType = String(banner.campaignType || banner.campaign_type || 'PROMOTION')
                .trim()
                .toUpperCase();
              const discountPct = Math.max(
                0,
                Math.round(Number(banner.discountPercent ?? banner.discount_percent ?? 0))
              );
              const isPromo = campType === 'PROMOTION' || discountPct > 0;
              const eventMeta = parseBannerEventMeta(banner);
              const perks = normalizeBannerListField(
                banner.bonusPerks ?? banner.bonus_perks ?? banner.bonus_perks_json
              );
              const startMs = parseBannerMs(banner.startAt || banner.start_at);
              const endMs = parseBannerMs(banner.endAt || banner.end_at);
              const remMs =
                status === 'UPCOMING_TEASER' && startMs !== null
                  ? Math.max(0, startMs - bannerNowMs)
                  : endMs !== null
                  ? Math.max(0, endMs - bannerNowMs)
                  : null;
              const headline = String(
                banner.bannerHeadline ||
                  banner.banner_headline ||
                  banner.campaignTitle ||
                  banner.campaign_title ||
                  'Giải đấu & Sự kiện SPORTY'
              ).trim();
              const thumbUrl = resolveBannerMediaUrl(
                banner.bannerWideUrl ||
                  banner.banner_wide_url ||
                  banner.posterImageUrl ||
                  banner.poster_image_url ||
                  banner.poster_image_path
              );
              const thumbKey = `${banner.id || banner.campaignCode || headline}_${thumbUrl || ''}`;
              const hasThumb = Boolean(thumbUrl && !failedBannerThumbs[thumbKey]);
              const ctaText =
                String(banner.ctaLabel || banner.cta_label || '').trim() ||
                (campType === 'TOURNAMENT' || campType === 'COMPETITION'
                  ? '🏆 Đăng ký giải ngay'
                  : isPromo
                  ? '⚡ Áp ưu đãi đặt sân'
                  : 'Xem chi tiết');

              return (
                <MatchmakingImpressionCard
                  key={banner.id || banner.campaignCode || headline}
                  campaignCode={bannerCode}
                  placement="MATCHMAKING_BANNER"
                  variant={variantKey}
                  className={`rounded-3xl p-3.5 sm:p-4 backdrop-blur-xl border shadow-xl flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 transition-all ${
                    status === 'URGENT'
                      ? 'bg-gradient-to-r from-rose-950/85 via-slate-900/90 to-slate-950/90 border-rose-400/65 shadow-rose-500/15'
                      : status === 'UPCOMING_TEASER'
                      ? 'bg-gradient-to-r from-amber-950/80 via-slate-900/90 to-slate-950/90 border-amber-400/55 shadow-amber-500/10'
                      : 'bg-gradient-to-r from-emerald-950/80 via-slate-900/90 to-cyan-950/85 border-emerald-400/45 shadow-emerald-500/10'
                  }`}
                >
                  {/* Left: Thumbnail + Info */}
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => setLightboxBanner(banner)}
                      title="Bấm để xem Poster kích thước đầy đủ"
                      aria-label={`Phóng to hình ảnh ${headline}`}
                      className="relative w-24 sm:w-28 h-20 sm:h-22 rounded-2xl overflow-hidden bg-slate-950 border border-white/15 shrink-0 flex items-center justify-center cursor-pointer group p-0"
                    >
                      {hasThumb ? (
                        <img
                          src={thumbUrl}
                          alt={headline}
                          onError={() =>
                            setFailedBannerThumbs((prev) => ({ ...prev, [thumbKey]: true }))
                          }
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="flex flex-col items-center justify-center p-2">
                          {isPromo ? (
                            <Sparkles className="w-6 h-6 text-emerald-400" />
                          ) : (
                            <Trophy className="w-6 h-6 text-amber-400" />
                          )}
                          <span className="text-[10px] font-black mt-1 sporty-mm-txt-white">
                            {discountPct > 0 ? `-${discountPct}%` : campType}
                          </span>
                        </div>
                      )}
                      <span className="absolute right-1.5 bottom-1.5 w-6 h-6 rounded-full bg-slate-950/80 border border-white/25 flex items-center justify-center">
                        <ZoomIn className="w-3.5 h-3.5 text-white" />
                      </span>
                    </button>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold uppercase tracking-wide ${
                            status === 'URGENT'
                              ? 'bg-rose-500/25 border border-rose-400/60 text-rose-200 animate-pulse'
                              : status === 'UPCOMING_TEASER'
                              ? 'bg-amber-500/25 border border-amber-400/60 text-amber-200'
                              : 'bg-emerald-500/25 border border-emerald-400/55 text-emerald-200'
                          }`}
                        >
                          {status === 'UPCOMING_TEASER' ? (
                            <>
                              <CalendarClock className="w-3 h-3" /> Sắp diễn ra
                            </>
                          ) : status === 'URGENT' ? (
                            <>
                              <Flame className="w-3 h-3" /> Sắp kết thúc
                            </>
                          ) : campType === 'TOURNAMENT' || campType === 'COMPETITION' ? (
                            <>
                              <Trophy className="w-3 h-3" /> Giải đấu đang mở
                            </>
                          ) : campType === 'EVENT' || campType === 'ANNOUNCEMENT' ? (
                            <>
                              <Megaphone className="w-3 h-3" /> Sự kiện
                            </>
                          ) : (
                            <>
                              <Sparkles className="w-3 h-3" /> Ưu đãi -{discountPct}%
                            </>
                          )}
                        </span>

                        {remMs !== null && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-950/80 border border-white/15 tabular-nums sporty-mm-txt-emerald">
                            <CalendarClock className="w-3 h-3 text-emerald-400" />
                            {status === 'UPCOMING_TEASER' ? 'Mở sau ' : 'Còn '}
                            {formatBannerCountdown(remMs)}
                          </span>
                        )}

                        {filterSport !== 'All' && (
                          <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-cyan-500/15 border border-cyan-400/35 text-cyan-200">
                            {filterSport}
                          </span>
                        )}
                      </div>

                      <h3 className="text-base sm:text-lg font-black leading-snug truncate sporty-mm-txt-white">
                        {headline}
                      </h3>

                      {eventMeta ? (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                          {eventMeta.prizePool && (
                            <span className="inline-flex items-center gap-1 font-bold sporty-mm-txt-amber">
                              <Award className="w-3.5 h-3.5 text-amber-400" /> {eventMeta.prizePool}
                            </span>
                          )}
                          {eventMeta.entryFee && (
                            <span className="inline-flex items-center gap-1 font-bold sporty-mm-txt-emerald">
                              <Coins className="w-3.5 h-3.5 text-emerald-400" /> {eventMeta.entryFee}
                            </span>
                          )}
                          {eventMeta.maxTeams && (
                            <span className="inline-flex items-center gap-1 font-semibold sporty-mm-txt-muted">
                              <Users className="w-3.5 h-3.5 text-sky-400" /> Tối đa {eventMeta.maxTeams} đội
                            </span>
                          )}
                          {eventMeta.registrationDeadline && (
                            <span className="inline-flex items-center gap-1 font-semibold sporty-mm-txt-muted">
                              <Calendar className="w-3.5 h-3.5 text-pink-400" /> Hạn ĐK: {eventMeta.registrationDeadline}
                            </span>
                          )}
                        </div>
                      ) : perks.length > 0 ? (
                        <div className="flex items-center gap-1.5 text-xs font-bold sporty-mm-txt-amber">
                          <Gift className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="truncate sporty-mm-txt-amber">
                            Tặng kèm: {perks.join(' • ')}
                          </span>
                        </div>
                      ) : banner.bannerSubtext ? (
                        <p className="text-xs truncate m-0 sporty-mm-txt-muted">
                          {banner.bannerSubtext}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  {/* Right: CTA Action */}
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleBannerCtaClick(banner)}
                      className={`w-full md:w-auto px-4 py-2.5 rounded-2xl font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-lg transition-all cursor-pointer border-0 whitespace-nowrap ${
                        status === 'URGENT'
                          ? 'bg-gradient-to-r from-orange-500 to-rose-500 hover:from-orange-400 hover:to-rose-400 text-white'
                          : isPromo
                          ? 'bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950'
                          : 'bg-gradient-to-r from-amber-400 to-orange-400 hover:from-amber-300 hover:to-orange-300 text-slate-950'
                      }`}
                    >
                      {isPromo ? (
                        <Zap className="w-4 h-4 fill-current" />
                      ) : (
                        <ExternalLink className="w-4 h-4" />
                      )}
                      <span className={status === 'URGENT' ? 'sporty-mm-txt-white' : 'sporty-mm-txt-dark'}>
                        {ctaText}
                      </span>
                    </button>
                  </div>
                </MatchmakingImpressionCard>
              );
            })}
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
                  {acceptingMatch.field_size || 'Sân 7'} • {formatMatchSchedule(acceptingMatch)}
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

      {/* MODAL TẠO BÀI ĐĂNG MỚI (HỖ TRỢ CẢ 2 CHẾ ĐỘ + TUYỂN QUÂN ĐÁ GIẢI) */}
      {isModalOpen && (
        <CreateMatchModal
          initialMode={modalInitialMode}
          initialPrefill={modalPrefill}
          user={user}
          onClose={() => {
            setIsModalOpen(false);
            setModalPrefill(null);
          }}
          onCreated={(newMode) => {
            setIsModalOpen(false);
            setModalPrefill(null);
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

      {/* LIGHTBOX PHÓNG TO POSTER / BANNER GIẢI ĐẤU */}
      {lightboxBanner && (() => {
        const lbImg = resolveBannerMediaUrl(
          lightboxBanner.posterImageUrl ||
            lightboxBanner.poster_image_url ||
            lightboxBanner.poster_image_path ||
            lightboxBanner.bannerWideUrl ||
            lightboxBanner.banner_wide_url
        );
        const lbTitle = String(
          lightboxBanner.bannerHeadline ||
            lightboxBanner.banner_headline ||
            lightboxBanner.campaignTitle ||
            lightboxBanner.campaign_title ||
            'Chi tiết giải đấu & sự kiện'
        ).trim();
        const lbMeta = parseBannerEventMeta(lightboxBanner);
        const lbPerks = normalizeBannerListField(
          lightboxBanner.bonusPerks ?? lightboxBanner.bonus_perks ?? lightboxBanner.bonus_perks_json
        );
        const hasExternalOrRoute = Boolean(
          String(lightboxBanner.ctaUrl || lightboxBanner.cta_url || '').trim()
        );
        const lbType = String(
          lightboxBanner.campaignType || lightboxBanner.campaign_type || 'PROMOTION'
        ).toUpperCase();
        const lbIsPromo = lbType === 'PROMOTION' || Number(lightboxBanner.discountPercent ?? lightboxBanner.discount_percent ?? 0) > 0;

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Chi tiết ${lbTitle}`}
            onClick={() => setLightboxBanner(null)}
            className="fixed inset-0 bg-black/85 backdrop-blur-md flex items-center justify-center p-4 sporty-mm-banner-strip"
            style={{ zIndex: 1300 }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-3xl bg-slate-950 border border-emerald-400/45 shadow-2xl"
            >
              <button
                type="button"
                onClick={() => setLightboxBanner(null)}
                aria-label="Đóng cửa sổ chi tiết"
                className="absolute top-3 right-3 z-10 w-9 h-9 rounded-full bg-slate-900/90 border border-white/20 text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>

              {lbImg && (
                <div className="bg-black/80 p-2 flex items-center justify-center">
                  <img
                    src={lbImg}
                    alt={lbTitle}
                    className="w-full max-h-[58vh] object-contain rounded-2xl"
                  />
                </div>
              )}

              <div className="p-5 sm:p-6 space-y-3">
                <h3 className="text-xl font-black sporty-mm-txt-white">{lbTitle}</h3>
                {lightboxBanner.bannerSubtext && (
                  <p className="text-sm sporty-mm-txt-muted">{lightboxBanner.bannerSubtext}</p>
                )}

                {lbMeta && (
                  <div className="flex flex-wrap gap-2">
                    {lbMeta.prizePool && (
                      <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-amber-500/15 border border-amber-400/40 sporty-mm-txt-amber">
                        🏆 Giải thưởng: {lbMeta.prizePool}
                      </span>
                    )}
                    {lbMeta.entryFee && (
                      <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-emerald-500/15 border border-emerald-400/40 sporty-mm-txt-emerald">
                        🎟️ Lệ phí: {lbMeta.entryFee}
                      </span>
                    )}
                    {lbMeta.maxTeams && (
                      <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-sky-500/15 border border-sky-400/40 sporty-mm-txt-white">
                        👥 Tối đa {lbMeta.maxTeams} đội
                      </span>
                    )}
                    {lbMeta.registrationDeadline && (
                      <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-pink-500/15 border border-pink-400/40 sporty-mm-txt-white">
                        📅 Hạn ĐK: {lbMeta.registrationDeadline}
                      </span>
                    )}
                    {lbMeta.sponsors && (
                      <span className="px-3 py-1.5 rounded-full text-xs font-semibold bg-white/10 border border-white/15 sporty-mm-txt-muted">
                        🤝 Tài trợ: {lbMeta.sponsors}
                      </span>
                    )}
                  </div>
                )}

                {lbPerks.length > 0 && (
                  <div className="text-xs font-bold sporty-mm-txt-amber">
                    🎁 Quà tặng kèm: {lbPerks.join(' • ')}
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setLightboxBanner(null)}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold cursor-pointer border-0 sporty-mm-txt-white"
                  >
                    Đóng
                  </button>
                  {(hasExternalOrRoute || lbIsPromo) && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = lightboxBanner;
                        setLightboxBanner(null);
                        handleBannerCtaClick(target);
                      }}
                      className="px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 text-xs font-black cursor-pointer border-0 sporty-mm-txt-dark"
                    >
                      {String(lightboxBanner.ctaLabel || lightboxBanner.cta_label || '').trim() ||
                        (lbIsPromo ? '⚡ Áp ưu đãi đặt sân' : 'Tiếp tục')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      <style>{`
        .light-mode .sporty-mm-banner-strip .sporty-mm-txt-white {
          color: #ffffff !important;
        }
        .light-mode .sporty-mm-banner-strip .sporty-mm-txt-emerald {
          color: #6ee7b7 !important;
        }
        .light-mode .sporty-mm-banner-strip .sporty-mm-txt-amber {
          color: #fde68a !important;
        }
        .light-mode .sporty-mm-banner-strip .sporty-mm-txt-muted {
          color: #cbd5e1 !important;
        }
        .light-mode .sporty-mm-banner-strip .sporty-mm-txt-dark {
          color: #052e16 !important;
        }
      `}</style>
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
          <span className="font-bold text-white">{formatMatchSchedule(match)}</span>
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
          <span className="font-bold text-white">{formatMatchSchedule(match)}</span>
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
const CreateMatchModal = ({ initialMode = 'team_vs_team', initialPrefill = null, user, onClose, onCreated }) => {
  const todayStr = vietnamDateKey();
  const [matchType, setMatchType] = useState(initialMode);
  const [formData, setFormData] = useState({
    title: initialPrefill?.title || '',
    sport_type: initialPrefill?.sport_type || 'Bóng đá',
    field_size: 'Sân 7',
    branch_name: initialPrefill?.branch_name || 'SPORTY Quận 1',
    match_date: todayStr,
    match_time: '19:00',
    team_a_name: user?.full_name ? `FC ${user.full_name}` : 'FC Hoàng Hải Q1',
    cost_split_ratio: 'Chia đôi 50-50',
    needed_positions: '1 Thủ môn, 2 Hậu vệ (Hoặc đá lẻ tự do)',
    required_players: initialPrefill?.required_players || 5,
    total_court_price: 400000,
    target_elo: 1250,
    contact_phone: user?.phone || user?.phone_number || '0909123456',
    description: initialPrefill?.description || '',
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
    <div className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto" style={{ zIndex: 1200 }}>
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
                Cơ sở SPORTY
              </label>
              <select
                value={formData.branch_name}
                onChange={(e) => setFormData({ ...formData, branch_name: e.target.value })}
                className="w-full bg-slate-950 border border-white/15 rounded-xl px-3 py-2.5 text-sm text-white"
              >
                <option value="SPORTY Quận 1">📍 SPORTY Quận 1</option>
                <option value="SPORTY Quận 7">📍 SPORTY Quận 7</option>
                <option value="SPORTY Thủ Đức">📍 SPORTY Thủ Đức</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
            <div>
              <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
                 SĐT liên hệ
              </label>
              <input
                type="tel"
                value={formData.contact_phone}
                onChange={(e) => setFormData({ ...formData, contact_phone: e.target.value })}
                placeholder="0909123456"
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
              <DateInput
                aria-label="Ngày thi đấu"
                value={formData.match_date}
                onChange={(e) => setFormData({ ...formData, match_date: e.target.value })}
                className="w-full bg-slate-950 border border-white/15 rounded-xl px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase text-slate-300 mb-1">
                Giờ bắt đầu
              </label>
              <DateInput
                type="time"
                aria-label="Giờ thi đấu"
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
