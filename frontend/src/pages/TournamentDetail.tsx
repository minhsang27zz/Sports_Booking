import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import axios from 'axios';
import {
  Trophy,
  ArrowLeft,
  Share2,
  Copy,
  Check,
  MapPin,
  Clock,
  CalendarClock,
  Users,
  Award,
  Coins,
  Zap,
  ShieldCheck,
  Bell,
  X,
  AlertCircle,
  CheckCircle2,
  Download,
  Printer,
  RefreshCw,
  Handshake,
  FileText,
  Calendar,
  Building2,
  CreditCard,
  AlertTriangle,
  Sparkles,
  Crown,
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';
import {
  subscribeTournamentUpdates,
  formatVND,
} from '../utils/pricingSocket';
import {
  getActiveAttributionToken,
  recordBannerClick,
} from '../utils/attributionTracker';
import {
  buildReferralShareUrl,
  getCurrentUserReferralCode,
} from '../utils/referralTracker';

interface CourtBlock {
  id?: number;
  court_id?: number;
  courtId?: number;
  court_name?: string | null;
  courtName?: string | null;
  block_date?: string;
  blockDate?: string;
  start_time?: string;
  startTime?: string;
  end_time?: string;
  endTime?: string;
  notes?: string | null;
}

interface PublicConfirmedTeam {
  team_name?: string;
  teamName?: string;
  elo_avg?: number | null;
  eloAvg?: number | null;
  created_at?: string | null;
  createdAt?: string | null;
}

interface TournamentDetailData {
  id: number;
  slug: string;
  title: string;
  subtitle?: string | null;
  event_type?: string | null;
  sport_type?: string | null;
  sportType?: string | null;
  branch_id?: number | null;
  branchId?: number | null;
  branch_name?: string | null;
  branchName?: string | null;
  format?: string | null;
  prize_pool_text?: string | null;
  prizePoolText?: string | null;
  entry_fee?: number | null;
  entryFee?: number | null;
  early_bird_fee?: number | null;
  earlyBirdFee?: number | null;
  early_bird_deadline?: string | null;
  earlyBirdDeadline?: string | null;
  effective_entry_fee?: number | null;
  effectiveEntryFee?: number | null;
  is_early_bird_active?: boolean | null;
  isEarlyBirdActive?: boolean | null;
  min_participants?: number | null;
  max_participants?: number | null;
  maxParticipants?: number | null;
  team_size?: number | null;
  teamSize?: number | null;
  confirmed_count?: number | null;
  confirmedCount?: number | null;
  holding_count?: number | null;
  holdingCount?: number | null;
  occupied_slots?: number | null;
  remaining_slots?: number | null;
  remainingSlots?: number | null;
  registration_open_at?: string | null;
  registration_deadline?: string | null;
  event_start_at?: string | null;
  event_end_at?: string | null;
  rules_markdown?: string | null;
  schedule_summary?: string | null;
  sponsors?: unknown;
  sponsors_json?: string | null;
  banner_wide_url?: string | null;
  poster_vertical_url?: string | null;
  linked_campaign_code?: string | null;
  status?: string | null;
  cancel_reason?: string | null;
  court_blocks?: CourtBlock[];
  courtBlocks?: CourtBlock[];
  confirmed_teams?: PublicConfirmedTeam[];
  confirmedTeams?: PublicConfirmedTeam[];
  vip_early_access_hours?: number | null;
  vipEarlyAccessHours?: number | null;
  vip_early_access_start_at?: string | null;
  vipEarlyAccessStartAt?: string | null;
  is_vip_early_access_window?: boolean | null;
  isVipEarlyAccessWindow?: boolean | null;
}

interface QrPaymentInfo {
  qrUrl?: string | null;
  qrImageUrl?: string | null;
  qrCode?: string | null;
  bankCode?: string | null;
  bank?: string | null;
  accountNumber?: string | null;
  accountNo?: string | null;
  accountName?: string | null;
  amount?: number | null;
  transferContent?: string | null;
  registrationCode?: string | null;
  expiresAt?: string | null;
}

interface ActiveRegistrationState {
  registrationCode: string;
  teamName: string;
  captainName: string;
  contactPhone: string;
  entryFeeCharged: number;
  status: string;
  paymentStatus: string;
  holdExpiresAt: string | null;
  remainingHoldSeconds: number | null;
  issuedCreditCode: string | null;
  creditAmount: number | null;
  qrPayment: QrPaymentInfo | null;
}

const BRANCH_NAME_MAP: Record<number, string> = {
  1: 'SPORTY Quận 1',
  2: 'SPORTY Quận 7',
  3: 'SPORTY Thủ Đức',
};

const FORMAT_LABEL_MAP: Record<string, string> = {
  KNOCKOUT: 'Loại trực tiếp (Knockout)',
  ROUND_ROBIN: 'Vòng tròn tính điểm',
  LEAGUE: 'Giải đấu League',
  CHALLENGE: 'Thử thách đối kháng',
};

const VN_PHONE_REGEX = /^(0|\+84|84)[35789]\d{8}$/;

function resolveMediaUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const clean = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${API_BASE_URL}${clean}`;
}

function resolveSportFallback(sport?: string | null): string {
  const s = String(sport || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .toLowerCase();
  if (s.includes('cau long') || s.includes('badminton')) return '/badminton_bg.png';
  if (s.includes('tennis')) return '/tennis_bg.png';
  if (s.includes('bong ro') || s.includes('basketball')) return '/basketball_bg.png';
  return '/soccer_bg.png';
}

function parseMs(raw?: string | null): number | null {
  if (!raw) return null;
  const ms = new Date(String(raw).trim()).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function formatDateTimeVN(raw?: string | null): string {
  if (!raw) return 'Đang cập nhật';
  const d = new Date(String(raw).trim());
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDateOnlyVN(raw?: string | null): string {
  if (!raw) return '';
  const str = String(raw).slice(0, 10);
  const parts = str.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  return str;
}

function formatTimeShort(raw?: string | null): string {
  if (!raw) return '';
  const match = String(raw).match(/(\d{2}:\d{2})/);
  return match ? match[1] : String(raw).slice(0, 5);
}

function formatCountdownLong(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const hhmmss = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return days > 0 ? `${days} ngày ${hhmmss}` : hhmmss;
}

function formatMmSs(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function readStoredUser(): Record<string, any> | null {
  try {
    const raw = localStorage.getItem('user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function getOptionalAuthHeaders(): Record<string, string> {
  try {
    const token = localStorage.getItem('token');
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

function parseSponsorsList(
  sponsorsRaw: unknown,
  sponsorsJson?: string | null
): Array<{ name: string; tier?: string; description?: string; logo?: string }> {
  let raw = sponsorsRaw;
  if (!raw && sponsorsJson) {
    try {
      raw = JSON.parse(sponsorsJson);
    } catch {
      raw = sponsorsJson;
    }
  }
  if (!raw) return [];
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        raw = JSON.parse(trimmed);
      } catch {
        return trimmed
          .split(/[,;\n|]/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((name) => ({ name }));
      }
    } else {
      return trimmed
        .split(/[,;\n|]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ name }));
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === 'string') {
        return { name: item.trim() };
      }
      if (item && typeof item === 'object') {
        const obj = item as Record<string, any>;
        return {
          name: String(obj.name || obj.title || '').trim(),
          tier: obj.tier ? String(obj.tier).trim() : undefined,
          description: obj.description ? String(obj.description).trim() : undefined,
          logo: obj.logo || obj.logo_url ? String(obj.logo || obj.logo_url).trim() : undefined,
        };
      }
      return { name: '' };
    })
    .filter((s) => Boolean(s.name));
}

function renderFormattedInline(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-extrabold sporty-td-txt-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function renderMarkdownRules(markdown?: string | null): React.ReactNode {
  const raw = String(markdown || '').trim();
  if (!raw) {
    return (
      <p className="text-sm sporty-td-txt-muted m-0">
        Thể lệ chi tiết đang được Ban tổ chức cập nhật. Vui lòng liên hệ cơ sở SPORTY để biết thêm thông tin.
      </p>
    );
  }

  const lines = raw.split(/\r?\n/);
  return (
    <div className="space-y-2.5 text-sm leading-relaxed">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        if (trimmed.startsWith('### ')) {
          return (
            <h4 key={i} className="text-base font-black pt-2 m-0 sporty-td-txt-emerald">
              {renderFormattedInline(trimmed.slice(4))}
            </h4>
          );
        }
        if (trimmed.startsWith('## ')) {
          return (
            <h3 key={i} className="text-lg font-black pt-3 m-0 sporty-td-txt-amber">
              {renderFormattedInline(trimmed.slice(3))}
            </h3>
          );
        }
        if (trimmed.startsWith('# ')) {
          return (
            <h2 key={i} className="text-xl font-black pt-3 m-0 sporty-td-txt-white">
              {renderFormattedInline(trimmed.slice(2))}
            </h2>
          );
        }
        if (/^[-*•]\s+/.test(trimmed)) {
          return (
            <div key={i} className="flex items-start gap-2 pl-2 sporty-td-txt-muted">
              <span className="text-emerald-400 font-black mt-0.5">•</span>
              <span className="sporty-td-txt-muted">
                {renderFormattedInline(trimmed.replace(/^[-*•]\s+/, ''))}
              </span>
            </div>
          );
        }
        if (/^\d+\.\s+/.test(trimmed)) {
          const numMatch = trimmed.match(/^(\d+\.)\s+(.*)$/);
          return (
            <div key={i} className="flex items-start gap-2 pl-2 sporty-td-txt-muted">
              <span className="font-extrabold sporty-td-txt-amber shrink-0">{numMatch?.[1]}</span>
              <span className="sporty-td-txt-muted">
                {renderFormattedInline(numMatch?.[2] || trimmed)}
              </span>
            </div>
          );
        }
        return (
          <p key={i} className="m-0 sporty-td-txt-muted">
            {renderFormattedInline(trimmed)}
          </p>
        );
      })}
    </div>
  );
}

function buildCheckinTicketCanvas(
  tournament: TournamentDetailData,
  reg: ActiveRegistrationState,
  branchLabel: string
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 540;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  // Background gradient
  const grad = ctx.createLinearGradient(0, 0, 960, 540);
  grad.addColorStop(0, '#061523');
  grad.addColorStop(0.55, '#072d25');
  grad.addColorStop(1, '#0b1322');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 960, 540);

  // Outer accent border
  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 4;
  ctx.strokeRect(18, 18, 924, 504);

  // Top Header
  ctx.fillStyle = '#34d399';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('SPORTY • THẺ XÁC NHẬN CHECK-IN GIẢI ĐẤU', 48, 68);

  ctx.fillStyle = '#fbbf24';
  ctx.font = 'bold 34px sans-serif';
  const titleText =
    tournament.title.length > 42 ? `${tournament.title.slice(0, 40)}...` : tournament.title;
  ctx.fillText(titleText, 48, 118);

  // Divider
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(48, 142);
  ctx.lineTo(912, 142);
  ctx.stroke();

  // Team Info Column
  const rows: Array<[string, string]> = [
    ['MÃ ĐĂNG KÝ:', reg.registrationCode],
    ['TÊN ĐỘI:', reg.teamName],
    ['ĐỘI TRƯỞNG:', reg.captainName],
    ['CƠ SỞ THI ĐẤU:', branchLabel],
    ['KHỞI TRANH:', formatDateTimeVN(tournament.event_start_at)],
    [
      'TRẠNG THÁI:',
      reg.entryFeeCharged <= 0 ? 'ĐÃ XÁC NHẬN (MIỄN PHÍ)' : 'ĐÃ THANH TOÁN & XÁC NHẬN',
    ],
  ];

  let y = 195;
  rows.forEach(([label, val], idx) => {
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText(label, 48, y);

    ctx.fillStyle = idx === 0 ? '#6ee7b7' : idx === 5 ? '#34d399' : '#ffffff';
    ctx.font = idx === 0 || idx === 1 ? 'bold 24px sans-serif' : 'bold 20px sans-serif';
    ctx.fillText(val, 225, y);
    y += 48;
  });

  // Right visual badge box (Check-in Verification Code)
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(685, 175, 210, 210);

  // Deterministic high-contrast matrix graphic representing registrationCode
  const seed = reg.registrationCode || 'SPORTY';
  const cells = 11;
  const cellSize = 14;
  const offsetX = 713;
  const offsetY = 203;
  ctx.fillStyle = '#061523';
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const isCorner =
        (r < 3 && c < 3) || (r < 3 && c >= cells - 3) || (r >= cells - 3 && c < 3);
      const hashBit = (seed.charCodeAt((r * cells + c) % seed.length) + r * 7 + c * 13) % 2 === 0;
      if (isCorner || hashBit) {
        ctx.fillRect(offsetX + c * cellSize, offsetY + r * cellSize, cellSize - 1, cellSize - 1);
      }
    }
  }

  ctx.fillStyle = '#a7f3d0';
  ctx.font = 'bold 16px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(reg.registrationCode, 790, 418);
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '14px sans-serif';
  ctx.fillText('Xuất trình tại bàn BTC', 790, 444);
  ctx.textAlign = 'left';

  // Footer
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.font = '14px sans-serif';
  ctx.fillText('SPORTY Sports Booking • Xác nhận tự động qua hệ thống VietQR & SePay', 48, 496);

  return canvas;
}

const TournamentDetail: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();

  const [tournament, setTournament] = useState<TournamentDetailData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [notFoundError, setNotFoundError] = useState<string>('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [activeTab, setActiveTab] = useState<'rules' | 'schedule' | 'teams' | 'sponsors'>('rules');
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [heroImgFailed, setHeroImgFailed] = useState<boolean>(false);

  // Registration & Payment Modal State
  const [isRegModalOpen, setIsRegModalOpen] = useState<boolean>(false);
  const [waitlistMode, setWaitlistMode] = useState<boolean>(false);
  const [teamName, setTeamName] = useState<string>('');
  const [captainName, setCaptainName] = useState<string>('');
  const [contactPhone, setContactPhone] = useState<string>('');
  const [contactEmail, setContactEmail] = useState<string>('');
  const [membersText, setMembersText] = useState<string>('');
  const [eloAvg, setEloAvg] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [regSubmitting, setRegSubmitting] = useState<boolean>(false);
  const [regError, setRegError] = useState<string>('');
  const [regErrorStatus, setRegErrorStatus] = useState<number | null>(null);

  // Active registration workflow: form -> pending_payment -> confirmed | overbooked_credited | waitlist | bank_refund_pending
  const [activeReg, setActiveReg] = useState<ActiveRegistrationState | null>(null);
  const [holdSecLeft, setHoldSecLeft] = useState<number>(600);
  const [showRefundConfirm, setShowRefundConfirm] = useState<boolean>(false);
  const [refundSubmitting, setRefundSubmitting] = useState<boolean>(false);
  const [refundError, setRefundError] = useState<string>('');

  // Notify Lead Modal (for UPCOMING status)
  const [isNotifyOpen, setIsNotifyOpen] = useState<boolean>(false);
  const [notifyName, setNotifyName] = useState<string>('');
  const [notifyPhone, setNotifyPhone] = useState<string>('');
  const [notifyEmail, setNotifyEmail] = useState<string>('');
  const [notifyConsent, setNotifyConsent] = useState<boolean>(true);
  const [notifySubmitting, setNotifySubmitting] = useState<boolean>(false);
  const [notifyError, setNotifyError] = useState<string>('');
  const [notifySuccess, setNotifySuccess] = useState<string>('');

  const activeRegRef = useRef<ActiveRegistrationState | null>(null);
  activeRegRef.current = activeReg;

  const fetchTournamentDetail = useCallback(
    async (silent = false) => {
      if (!slug) return;
      if (!silent) setLoading(true);
      try {
        const res = await axios.get(
          `${API_BASE_URL}/api/tournaments/${encodeURIComponent(slug)}`
        );
        const item: TournamentDetailData | null =
          res.data?.tournament || res.data?.data || (res.data?.id ? res.data : null);
        if (!item) {
          setNotFoundError('Không tìm thấy giải đấu hoặc sự kiện này.');
          setTournament(null);
        } else {
          setTournament(item);
          setNotFoundError('');
        }
      } catch (err: any) {
        if (!silent) {
          setNotFoundError(
            err?.response?.data?.message || 'Không tìm thấy giải đấu hoặc sự kiện này.'
          );
          setTournament(null);
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [slug]
  );

  useEffect(() => {
    setHeroImgFailed(false);
    fetchTournamentDetail(false);
  }, [fetchTournamentDetail]);

  // Dynamic document.title
  useEffect(() => {
    const prev = document.title;
    if (tournament?.title) {
      document.title = `${tournament.title} | SPORTY`;
    }
    return () => {
      document.title = prev;
    };
  }, [tournament?.title]);

  // Live 1-second timer for page countdown & 10-minute VietQR hold countdown
  useEffect(() => {
    const timer = window.setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);

      const cur = activeRegRef.current;
      if (cur && cur.status === 'PENDING_PAYMENT') {
        if (cur.holdExpiresAt) {
          const expMs = parseMs(cur.holdExpiresAt);
          if (expMs !== null) {
            setHoldSecLeft(Math.max(0, Math.floor((expMs - tick) / 1000)));
            return;
          }
        }
        setHoldSecLeft((prev) => Math.max(0, prev - 1));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Real-time Socket.io: tournament:slots_updated & tournament:registration_paid
  useEffect(() => {
    const unsubscribe = subscribeTournamentUpdates((evt: Record<string, any>) => {
      const evtName = String(evt?.eventName || '');
      const evtTournamentId = evt?.tournamentId ?? evt?.tournament_id ?? null;
      const evtSlug = evt?.slug || null;

      if (
        !tournament ||
        (evtTournamentId && Number(evtTournamentId) === Number(tournament.id)) ||
        (evtSlug && evtSlug === tournament.slug)
      ) {
        fetchTournamentDetail(true);
      }

      const cur = activeRegRef.current;
      if (
        cur &&
        evtName === 'tournament:registration_paid' &&
        evt?.registrationCode &&
        String(evt.registrationCode).toUpperCase() === cur.registrationCode.toUpperCase()
      ) {
        const nextStatus = String(evt.status || 'CONFIRMED').toUpperCase();
        const nextPaymentStatus = String(
          evt.paymentStatus || evt.payment_status || (nextStatus === 'OVERBOOKED_CREDITED' ? 'CREDITED_105' : 'PAID')
        ).toUpperCase();
        const creditCode = evt.issuedCreditCode || evt.issued_credit_code || cur.issuedCreditCode;

        setActiveReg((prev) =>
          prev
            ? {
                ...prev,
                status: nextStatus,
                paymentStatus: nextPaymentStatus,
                holdExpiresAt: null,
                issuedCreditCode: creditCode || null,
                creditAmount:
                  prev.creditAmount || Math.round(Number(prev.entryFeeCharged || 0) * 1.05),
              }
            : prev
        );
        fetchTournamentDetail(true);
      }
    });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [tournament, fetchTournamentDetail]);

  // Light 3-second polling fallback while waiting for VietQR payment
  useEffect(() => {
    if (!activeReg || activeReg.status !== 'PENDING_PAYMENT' || !activeReg.registrationCode) {
      return;
    }

    let cancelled = false;
    const pollStatus = async () => {
      try {
        const res = await axios.get(
          `${API_BASE_URL}/api/tournaments/registrations/${encodeURIComponent(
            activeReg.registrationCode
          )}/status`,
          {
            params: { phone: activeReg.contactPhone },
            headers: getOptionalAuthHeaders(),
          }
        );
        if (cancelled) return;
        const data = res.data?.registration || res.data?.data || res.data;
        if (!data) return;

        const nextStatus = String(data.status || '').toUpperCase();
        const nextPayStatus = String(data.payment_status || data.paymentStatus || '').toUpperCase();
        const nextCredit = data.issued_credit_code || data.issuedCreditCode || null;
        const nextExp = data.hold_expires_at || data.holdExpiresAt || null;
        const remSec =
          data.remaining_hold_seconds ?? data.remainingHoldSeconds ?? null;

        if (remSec !== null && remSec !== undefined) {
          setHoldSecLeft(Math.max(0, Number(remSec)));
        }

        if (nextStatus && nextStatus !== 'PENDING_PAYMENT') {
          setActiveReg((prev) =>
            prev
              ? {
                  ...prev,
                  status: nextStatus,
                  paymentStatus: nextPayStatus || prev.paymentStatus,
                  holdExpiresAt: nextExp,
                  issuedCreditCode: nextCredit || prev.issuedCreditCode,
                  creditAmount: Math.round(
                    Number(data.entry_fee_charged ?? prev.entryFeeCharged ?? 0) * 1.05
                  ),
                }
              : prev
          );
          fetchTournamentDetail(true);
        }
      } catch {
        // Ignore transient poll errors
      }
    };

    const interval = window.setInterval(pollStatus, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeReg?.registrationCode, activeReg?.status, activeReg?.contactPhone, fetchTournamentDetail]);

  const copyText = (key: string, value: string) => {
    if (!value) return;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(''), 2200);
  };

  const shareUrl = useMemo(() => {
    if (typeof window === 'undefined' || !slug) return '';
    return `${window.location.origin}/events/${encodeURIComponent(slug)}?utm_source=share&utm_campaign=${encodeURIComponent(slug)}`;
  }, [slug]);

  const referralShareUrl = useMemo(() => {
    if (!slug) return '';
    return buildReferralShareUrl(`/events/${encodeURIComponent(slug)}`);
  }, [slug]);

  const myReferralCode = getCurrentUserReferralCode();

  const openRegistrationModal = (asWaitlist = false) => {
    const storedUser = readStoredUser();
    let storedPhone = '';
    try {
      storedPhone =
        localStorage.getItem('sporty_campaign_phone') ||
        sessionStorage.getItem('sporty_campaign_phone') ||
        '';
    } catch {
      // ignore
    }
    const defaultName = String(storedUser?.name || storedUser?.full_name || '').trim();
    setCaptainName(defaultName);
    setTeamName((prev) => prev || (defaultName ? `FC ${defaultName}` : ''));
    setContactPhone(
      String(
        storedUser?.phone || storedUser?.phone_number || storedUser?.phoneNumber || storedPhone || ''
      ).trim()
    );
    setContactEmail(String(storedUser?.email || '').trim());
    setWaitlistMode(asWaitlist);
    setRegError('');
    setRegErrorStatus(null);
    setRefundError('');
    setShowRefundConfirm(false);
    setActiveReg(null);
    setIsRegModalOpen(true);
  };

  const openNotifyModal = () => {
    const storedUser = readStoredUser();
    let storedPhone = '';
    try {
      storedPhone =
        localStorage.getItem('sporty_campaign_phone') ||
        sessionStorage.getItem('sporty_campaign_phone') ||
        '';
    } catch {
      // ignore
    }
    setNotifyName(String(storedUser?.name || storedUser?.full_name || '').trim());
    setNotifyPhone(
      String(
        storedUser?.phone || storedUser?.phone_number || storedUser?.phoneNumber || storedPhone || ''
      ).trim()
    );
    setNotifyEmail(String(storedUser?.email || '').trim());
    setNotifyConsent(true);
    setNotifyError('');
    setNotifySuccess('');
    setIsNotifyOpen(true);
  };

  const handleRecruitTeammates = () => {
    if (!tournament) return;
    const sport = tournament.sport_type || tournament.sportType || 'Bóng đá';
    const bId = tournament.branch_id ?? tournament.branchId ?? null;
    const bName =
      tournament.branch_name ||
      tournament.branchName ||
      (bId && BRANCH_NAME_MAP[Number(bId)]) ||
      'SPORTY Quận 1';

    recordBannerClick({
      campaign_code: tournament.linked_campaign_code || tournament.slug,
      placement: 'TOURNAMENT_DETAIL',
      variant: 'recruit_teammates',
      utm_source: 'tournament_detail',
      voucher: '',
    });

    const params = new URLSearchParams({
      recruitTournament: tournament.slug,
      sport,
      branch: bName,
      title: tournament.title,
    });

    navigate(`/matchmaking?${params.toString()}`, {
      state: {
        recruitTournament: {
          slug: tournament.slug,
          title: tournament.title,
          sport_type: sport,
          branch_id: bId,
          branch_name: bName,
          team_size: tournament.team_size ?? tournament.teamSize ?? 5,
        },
      },
    });
  };

  const handleSubmitRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tournament) return;

    const cleanPhone = contactPhone.replace(/[\s.-]/g, '').trim();
    if (!teamName.trim()) {
      setRegError('Vui lòng nhập Tên đội / Tên người tham gia.');
      return;
    }
    if (!captainName.trim()) {
      setRegError('Vui lòng nhập Họ tên đội trưởng / người liên hệ.');
      return;
    }
    if (!VN_PHONE_REGEX.test(cleanPhone)) {
      setRegError('Số điện thoại không hợp lệ (VD: 0912345678 hoặc +84912345678).');
      return;
    }

    const members = membersText
      .split(/[\n,;]+/)
      .map((m) => m.trim())
      .filter(Boolean);

    const attr = getActiveAttributionToken();

    setRegSubmitting(true);
    setRegError('');
    setRegErrorStatus(null);
    try {
      const res = await axios.post(
        `${API_BASE_URL}/api/tournaments/${tournament.id}/register`,
        {
          team_name: teamName.trim(),
          captain_name: captainName.trim(),
          contact_phone: cleanPhone,
          contact_email: contactEmail.trim() || undefined,
          members: members.length > 0 ? members : undefined,
          members_json: members.length > 0 ? JSON.stringify(members) : undefined,
          elo_avg: eloAvg.trim() ? Number(eloAvg) : undefined,
          notes: notes.trim() || undefined,
          join_waitlist: waitlistMode,
          attribution_campaign_code: attr?.campaign_code || tournament.linked_campaign_code || undefined,
          attribution_placement: attr?.placement || 'TOURNAMENT_DETAIL',
          attribution_variant: attr?.variant || 'register_modal',
          attribution: attr || undefined,
        },
        { headers: getOptionalAuthHeaders() }
      );

      try {
        localStorage.setItem('sporty_campaign_phone', cleanPhone);
        sessionStorage.setItem('sporty_campaign_phone', cleanPhone);
      } catch {
        // ignore
      }

      const regObj = res.data?.registration || res.data?.data || res.data || {};
      const qrRaw: QrPaymentInfo | null =
        res.data?.qr_payment ||
        res.data?.qrPayment ||
        regObj?.qr_payment ||
        regObj?.qrPayment ||
        (res.data?.qrUrl || res.data?.qrImageUrl ? res.data : null);

      const regCode = String(
        regObj.registration_code ||
          regObj.registrationCode ||
          res.data?.registration_code ||
          res.data?.registrationCode ||
          qrRaw?.registrationCode ||
          ''
      ).trim();

      const status = String(
        regObj.status || res.data?.status || (waitlistMode ? 'WAITLIST' : 'PENDING_PAYMENT')
      ).toUpperCase();
      const paymentStatus = String(
        regObj.payment_status ||
          regObj.paymentStatus ||
          res.data?.payment_status ||
          res.data?.paymentStatus ||
          'UNPAID'
      ).toUpperCase();
      const feeCharged = Number(
        regObj.entry_fee_charged ??
          regObj.entryFeeCharged ??
          res.data?.entry_fee_charged ??
          res.data?.entryFeeCharged ??
          qrRaw?.amount ??
          0
      );
      const holdExp =
        regObj.hold_expires_at ||
        regObj.holdExpiresAt ||
        res.data?.hold_expires_at ||
        res.data?.holdExpiresAt ||
        qrRaw?.expiresAt ||
        null;
      const remSecRaw =
        regObj.remaining_hold_seconds ??
        res.data?.remaining_hold_seconds ??
        res.data?.remainingHoldSeconds ??
        null;

      if (remSecRaw !== null && remSecRaw !== undefined) {
        setHoldSecLeft(Math.max(0, Number(remSecRaw)));
      } else if (holdExp) {
        const expMs = parseMs(holdExp);
        setHoldSecLeft(expMs !== null ? Math.max(0, Math.floor((expMs - Date.now()) / 1000)) : 600);
      } else {
        setHoldSecLeft(600);
      }

      setActiveReg({
        registrationCode: regCode,
        teamName: String(regObj.team_name || regObj.teamName || teamName.trim()),
        captainName: String(regObj.captain_name || regObj.captainName || captainName.trim()),
        contactPhone: cleanPhone,
        entryFeeCharged: feeCharged,
        status: feeCharged === 0 && status !== 'WAITLIST' ? 'CONFIRMED' : status,
        paymentStatus: feeCharged === 0 && status !== 'WAITLIST' ? 'FREE' : paymentStatus,
        holdExpiresAt: holdExp,
        remainingHoldSeconds: remSecRaw !== null ? Number(remSecRaw) : null,
        issuedCreditCode: regObj.issued_credit_code || regObj.issuedCreditCode || null,
        creditAmount: feeCharged > 0 ? Math.round(feeCharged * 1.05) : null,
        qrPayment: qrRaw,
      });

      fetchTournamentDetail(true);
    } catch (err: any) {
      setRegErrorStatus(err?.response?.status ?? null);
      setRegError(
        err?.response?.data?.message ||
          err?.response?.data?.detail ||
          'Không thể gửi đăng ký. Vui lòng kiểm tra lại thông tin và thử lại!'
      );
    } finally {
      setRegSubmitting(false);
    }
  };

  const handleRequestBankRefund = async () => {
    if (!activeReg) return;
    setRefundSubmitting(true);
    setRefundError('');
    try {
      await axios.post(
        `${API_BASE_URL}/api/tournaments/registrations/${encodeURIComponent(
          activeReg.registrationCode
        )}/request-bank-refund`,
        { phone: activeReg.contactPhone },
        { headers: getOptionalAuthHeaders() }
      );
      setActiveReg((prev) =>
        prev
          ? {
              ...prev,
              paymentStatus: 'BANK_REFUND_PENDING',
            }
          : prev
      );
      setShowRefundConfirm(false);
    } catch (err: any) {
      setRefundError(
        err?.response?.data?.message ||
          'Không thể gửi yêu cầu hoàn tiền ngân hàng. Vui lòng liên hệ hỗ trợ SPORTY!'
      );
    } finally {
      setRefundSubmitting(false);
    }
  };

  const handleDownloadTicketPng = () => {
    if (!tournament || !activeReg) return;
    const bId = tournament.branch_id ?? tournament.branchId ?? null;
    const bLabel =
      tournament.branch_name ||
      tournament.branchName ||
      (bId && BRANCH_NAME_MAP[Number(bId)]) ||
      'Hệ thống SPORTY';
    const canvas = buildCheckinTicketCanvas(tournament, activeReg, bLabel);
    const link = document.createElement('a');
    link.download = `SPORTY_Checkin_${activeReg.registrationCode}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const handleSubmitNotifyLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tournament) return;
    const cleanPhone = notifyPhone.replace(/[\s.-]/g, '').trim();
    if (!VN_PHONE_REGEX.test(cleanPhone)) {
      setNotifyError('Vui lòng nhập số điện thoại Việt Nam hợp lệ (VD: 0912345678).');
      return;
    }

    setNotifySubmitting(true);
    setNotifyError('');
    try {
      const storedUser = readStoredUser();
      const attr = getActiveAttributionToken();
      await axios.post(`${API_BASE_URL}/api/marketing/leads`, {
        source_type: 'TOURNAMENT_NOTIFY',
        tournament_slug: tournament.slug,
        campaign_code: tournament.linked_campaign_code || undefined,
        user_id: storedUser?.id ? Number(storedUser.id) : undefined,
        full_name: notifyName.trim() || undefined,
        phone: cleanPhone,
        email: notifyEmail.trim() || undefined,
        interested_sport: tournament.sport_type || tournament.sportType || undefined,
        branch_id: tournament.branch_id ?? tournament.branchId ?? undefined,
        consent_marketing: notifyConsent,
        attribution_placement: attr?.placement || 'TOURNAMENT_DETAIL',
        attribution_variant: attr?.variant || 'notify_modal',
      });
      setNotifySuccess('Đã đăng ký nhắc lịch thành công! SPORTY sẽ thông báo ngay khi cổng đăng ký mở.');
    } catch (err: any) {
      setNotifyError(
        err?.response?.data?.detail ||
          err?.response?.data?.message ||
          'Không thể gửi đăng ký nhắc lịch. Vui lòng thử lại!'
      );
    } finally {
      setNotifySubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-transparent pt-28 pb-16 px-4 sm:px-6 lg:px-8 sporty-td-root">
        <div className="max-w-6xl mx-auto space-y-6">
          <div className="h-72 rounded-3xl bg-slate-900/65 border border-white/10 animate-pulse" />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-28 rounded-2xl bg-slate-900/65 border border-white/10 animate-pulse" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (!tournament || notFoundError) {
    return (
      <div className="min-h-screen bg-transparent pt-32 pb-16 px-4 sporty-td-root">
        <div className="max-w-xl mx-auto rounded-3xl bg-slate-950/80 border border-white/15 p-8 text-center backdrop-blur-xl shadow-2xl">
          <Trophy className="w-14 h-14 text-slate-500 mx-auto mb-3" />
          <h2 className="text-2xl font-black mb-2 sporty-td-txt-white">
            Không tìm thấy giải đấu
          </h2>
          <p className="text-sm mb-6 sporty-td-txt-muted">
            {notFoundError || 'Giải đấu này có thể đã kết thúc hoặc đường dẫn không tồn tại.'}
          </p>
          <Link
            to="/events"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-emerald-500 font-black text-sm no-underline sporty-td-txt-dark"
          >
            <ArrowLeft className="w-4 h-4" /> Quay lại Trung tâm Giải đấu
          </Link>
        </div>
      </div>
    );
  }

  const status = String(tournament.status || 'UPCOMING').toUpperCase();
  const isCancelled = status === 'CANCELLED';
  const isUpcoming = status === 'UPCOMING';
  const isFull = status === 'FULL';
  const isCompleted = status === 'COMPLETED';
  const canRegister = status === 'REGISTRATION_OPEN' || status === 'FULL';

  const sportName = tournament.sport_type || tournament.sportType || 'Thể thao';
  const branchId = tournament.branch_id ?? tournament.branchId ?? null;
  const branchLabel =
    tournament.branch_name ||
    tournament.branchName ||
    (branchId && BRANCH_NAME_MAP[Number(branchId)]) ||
    'Hệ thống SPORTY';
  const formatLabel =
    FORMAT_LABEL_MAP[String(tournament.format || 'KNOCKOUT').toUpperCase()] ||
    tournament.format ||
    'Loại trực tiếp';
  const teamSize = Number(tournament.team_size ?? tournament.teamSize ?? 1);

  const maxTeams = Math.max(1, Number(tournament.max_participants ?? tournament.maxParticipants ?? 16));
  const confirmedCount = Math.max(0, Number(tournament.confirmed_count ?? tournament.confirmedCount ?? 0));
  const holdingCount = Math.max(0, Number(tournament.holding_count ?? tournament.holdingCount ?? 0));
  const remainingSlots = Math.max(
    0,
    Number(tournament.remaining_slots ?? tournament.remainingSlots ?? maxTeams - confirmedCount - holdingCount)
  );
  const confirmedPct = Math.min(100, Math.round((confirmedCount / maxTeams) * 100));
  const holdingPct = Math.min(100 - confirmedPct, Math.round((holdingCount / maxTeams) * 100));

  const entryFee = Number(tournament.entry_fee ?? tournament.entryFee ?? 0);
  const earlyBirdFee =
    tournament.early_bird_fee !== null && tournament.early_bird_fee !== undefined
      ? Number(tournament.early_bird_fee)
      : tournament.earlyBirdFee !== null && tournament.earlyBirdFee !== undefined
      ? Number(tournament.earlyBirdFee)
      : null;
  const isEarlyBird = Boolean(
    (tournament.is_early_bird_active ?? tournament.isEarlyBirdActive) &&
      earlyBirdFee !== null &&
      earlyBirdFee < entryFee
  );
  const effectiveFee = Number(
    tournament.effective_entry_fee ??
      tournament.effectiveEntryFee ??
      (isEarlyBird && earlyBirdFee !== null ? earlyBirdFee : entryFee)
  );

  const deadlineMs = parseMs(tournament.registration_deadline);
  const openMs = parseMs(tournament.registration_open_at);
  const vipEarlyAccessHours = Number(
    tournament.vipEarlyAccessHours ?? tournament.vip_early_access_hours ?? 24
  );
  const serverVipWindow = tournament.isVipEarlyAccessWindow ?? tournament.is_vip_early_access_window;
  const isVipEarlyAccessWindow =
    !isCancelled &&
    !isCompleted &&
    (serverVipWindow !== undefined && serverVipWindow !== null
      ? Boolean(serverVipWindow)
      : Boolean(
          isUpcoming &&
            openMs !== null &&
            vipEarlyAccessHours > 0 &&
            nowMs < openMs &&
            nowMs >= openMs - vipEarlyAccessHours * 3600 * 1000
        ));
  const countdownTarget = isUpcoming ? openMs : deadlineMs;
  const countdownMs = countdownTarget !== null ? Math.max(0, countdownTarget - nowMs) : null;

  const courtBlocks: CourtBlock[] = tournament.court_blocks || tournament.courtBlocks || [];
  const confirmedTeams: PublicConfirmedTeam[] =
    tournament.confirmed_teams || tournament.confirmedTeams || [];
  const sponsors = parseSponsorsList(tournament.sponsors, tournament.sponsors_json);

  const heroRawUrl = resolveMediaUrl(
    tournament.banner_wide_url || tournament.poster_vertical_url
  );
  const heroImgSrc =
    heroRawUrl && !heroImgFailed ? heroRawUrl : resolveSportFallback(sportName);

  return (
    <div className="min-h-screen bg-transparent pt-28 pb-16 px-4 sm:px-6 lg:px-8 relative sporty-td-root">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Top Breadcrumb + Share Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => navigate('/events')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-slate-950/75 hover:bg-slate-900 border border-white/15 text-xs sm:text-sm font-bold cursor-pointer sporty-td-txt-white"
          >
            <ArrowLeft className="w-4 h-4 text-emerald-400" />
            <span className="sporty-td-txt-white">Tất cả Giải đấu & Ưu đãi</span>
          </button>

          <div className="flex items-center flex-wrap gap-2">
            <button
              type="button"
              onClick={() => copyText('ref_invite_link', referralShareUrl || shareUrl)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-gradient-to-r from-amber-500/25 to-pink-500/25 hover:from-amber-500/35 hover:to-pink-500/35 border border-amber-400/55 text-xs font-extrabold cursor-pointer sporty-td-txt-amber"
              title={myReferralCode ? `Chia sẻ kèm mã giới thiệu ${myReferralCode}` : 'Mời đồng đội tham gia giải đấu'}
            >
              {copiedKey === 'ref_invite_link' ? (
                <>
                  <Check className="w-3.5 h-3.5" /> Đã copy link mời!
                </>
              ) : (
                <>
                  <Handshake className="w-3.5 h-3.5" /> 🤝 Mời đồng đội {myReferralCode ? `(${myReferralCode})` : ''}
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => copyText('share_link', shareUrl)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-slate-950/80 hover:bg-slate-900 border border-emerald-400/40 text-xs font-bold cursor-pointer sporty-td-txt-emerald"
            >
              {copiedKey === 'share_link' ? (
                <>
                  <Check className="w-3.5 h-3.5" /> Đã sao chép link!
                </>
              ) : (
                <>
                  <Share2 className="w-3.5 h-3.5" /> Sao chép link
                </>
              )}
            </button>

            <a
              href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-blue-600/25 hover:bg-blue-600/40 border border-blue-400/45 text-xs font-bold no-underline sporty-td-txt-white"
            >
              Facebook
            </a>

            <button
              type="button"
              onClick={() => {
                copyText('zalo_link', shareUrl);
                window.open(
                  `https://zalo.me/share?url=${encodeURIComponent(shareUrl)}`,
                  '_blank',
                  'noopener,noreferrer'
                );
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-sky-500/25 hover:bg-sky-500/40 border border-sky-400/45 text-xs font-bold cursor-pointer sporty-td-txt-sky"
            >
              {copiedKey === 'zalo_link' ? '✓ Đã mở Zalo' : 'Chia sẻ Zalo'}
            </button>
          </div>
        </div>

        {/* VIP 24h Early Access Golden Banner */}
        {isVipEarlyAccessWindow && (
          <div className="rounded-3xl bg-gradient-to-r from-amber-950/90 via-yellow-950/80 to-slate-950/90 border-2 border-amber-400/75 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-2xl shadow-amber-500/20">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-amber-400/20 border border-amber-300/60 flex items-center justify-center shrink-0">
                <Crown className="w-6 h-6 text-amber-300" />
              </div>
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-400 text-[10.5px] font-black uppercase tracking-wide sporty-td-txt-dark mb-1">
                  👑 ĐẶC QUYỀN EARLY ACCESS HẠNG VÀNG / PRO
                </div>
                <h3 className="text-base sm:text-lg font-black m-0 sporty-td-txt-amber">
                  Cổng đăng ký sớm {vipEarlyAccessHours}h đang mở riêng cho thành viên VIP Vàng & Pro!
                </h3>
                <p className="text-xs sm:text-sm mt-1 mb-0 sporty-td-txt-muted">
                  Thành viên Hạng Vàng / Pro có thể đăng ký giữ suất ngay bây giờ.
                  {countdownMs !== null && countdownMs > 0 && (
                    <>
                      {' '}Mở đăng ký công khai sau:{' '}
                      <strong className="sporty-td-txt-white tabular-nums">
                        {formatCountdownLong(countdownMs)}
                      </strong>
                    </>
                  )}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => openRegistrationModal(false)}
              className="px-5 py-3 rounded-2xl bg-gradient-to-r from-amber-400 to-yellow-300 hover:from-amber-300 hover:to-yellow-200 font-black text-xs sm:text-sm flex items-center justify-center gap-2 shrink-0 cursor-pointer border-0 shadow-lg"
            >
              <Crown className="w-4 h-4 text-slate-950" />
              <span className="sporty-td-txt-dark">Đăng ký sớm VIP ngay</span>
            </button>
          </div>
        )}

        {/* Cancelled Notice Banner */}
        {isCancelled && (
          <div className="rounded-3xl bg-rose-950/80 border border-rose-400/60 p-5 flex items-start gap-3 shadow-xl">
            <AlertTriangle className="w-6 h-6 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-base font-black m-0 sporty-td-txt-rose">
                Giải đấu này đã bị hủy bởi Ban Tổ Chức
              </h3>
              <p className="text-xs sm:text-sm mt-1 mb-0 sporty-td-txt-muted">
                Lý do: <strong className="sporty-td-txt-white">{tournament.cancel_reason || 'Thay đổi lịch tổ chức'}</strong>. Toàn bộ đội đã thanh toán lệ phí đã được tự động cấp Mã Tín Dụng Đặt Sân 105% (COURT_CREDIT).
              </p>
            </div>
          </div>
        )}

        {/* Hero Banner Card */}
        <div className="rounded-3xl overflow-hidden bg-slate-950/85 border border-white/15 shadow-2xl backdrop-blur-xl">
          <div className="relative h-64 sm:h-80 lg:h-96 overflow-hidden bg-slate-900">
            <img
              src={heroImgSrc}
              alt={tournament.title}
              onError={() => setHeroImgFailed(true)}
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/45 to-black/35" />

            {/* Top Badges */}
            <div className="absolute top-4 left-4 right-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-black uppercase tracking-wide border backdrop-blur-md ${
                    isCancelled
                      ? 'bg-rose-500/30 border-rose-400/70 sporty-td-txt-rose'
                      : isFull
                      ? 'bg-amber-500/25 border-amber-400/60 sporty-td-txt-amber'
                      : isUpcoming
                      ? 'bg-amber-500/20 border-amber-400/55 sporty-td-txt-amber'
                      : 'bg-emerald-500/25 border-emerald-400/60 sporty-td-txt-emerald'
                  }`}
                >
                  <Trophy className="w-3.5 h-3.5" />
                  {isCancelled
                    ? 'Đã hủy'
                    : isCompleted
                    ? 'Đã kết thúc'
                    : isFull
                    ? 'Đã đủ suất • Nhận chờ'
                    : isUpcoming
                    ? 'Sắp mở đăng ký'
                    : 'Đang mở đăng ký'}
                </span>

                <span className="px-3 py-1.5 rounded-full bg-slate-950/80 border border-white/20 text-xs font-extrabold sporty-td-txt-white">
                  🏟️ {sportName}
                </span>
                <span className="px-3 py-1.5 rounded-full bg-slate-950/80 border border-white/20 text-xs font-bold sporty-td-txt-muted">
                  📍 {branchLabel}
                </span>
              </div>

              {countdownMs !== null && countdownMs > 0 && !isCancelled && !isCompleted && (
                <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-slate-950/85 border border-emerald-400/45 text-xs font-extrabold tabular-nums sporty-td-txt-emerald">
                  <CalendarClock className="w-4 h-4" />
                  {isUpcoming ? 'Mở đăng ký sau: ' : 'Hạn đăng ký còn: '}
                  {formatCountdownLong(countdownMs)}
                </span>
              )}
            </div>

            {/* Bottom Title Overlay */}
            <div className="absolute bottom-5 left-5 right-5">
              <h1 className="text-[24px] sm:text-[36px] font-extrabold m-0 drop-shadow-lg sporty-vi-heading sporty-td-txt-white">
                {tournament.title}
              </h1>
              {tournament.subtitle && (
                <p className="text-sm sm:text-base mt-2 mb-0 max-w-3xl sporty-td-txt-muted">
                  {tournament.subtitle}
                </p>
              )}
            </div>
          </div>

          {/* Summary Grid + Progress + Action Bar */}
          <div className="p-5 sm:p-7 space-y-6">
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="rounded-2xl bg-slate-900/80 border border-white/10 p-3.5">
                <div className="text-[11px] font-bold uppercase flex items-center gap-1 sporty-td-txt-muted">
                  <Calendar className="w-3.5 h-3.5 text-emerald-400" /> Thời gian thi đấu
                </div>
                <div className="text-xs sm:text-sm font-black mt-1 sporty-td-txt-white">
                  {formatDateTimeVN(tournament.event_start_at)}
                </div>
              </div>

              <div className="rounded-2xl bg-slate-900/80 border border-white/10 p-3.5">
                <div className="text-[11px] font-bold uppercase flex items-center gap-1 sporty-td-txt-muted">
                  <MapPin className="w-3.5 h-3.5 text-emerald-400" /> Địa điểm
                </div>
                <div className="text-xs sm:text-sm font-black mt-1 sporty-td-txt-white">
                  {branchLabel}
                </div>
              </div>

              <div className="rounded-2xl bg-slate-900/80 border border-white/10 p-3.5">
                <div className="text-[11px] font-bold uppercase flex items-center gap-1 sporty-td-txt-muted">
                  <Trophy className="w-3.5 h-3.5 text-amber-400" /> Thể thức
                </div>
                <div className="text-xs sm:text-sm font-black mt-1 sporty-td-txt-white">
                  {formatLabel}
                </div>
              </div>

              <div className="rounded-2xl bg-slate-900/80 border border-white/10 p-3.5">
                <div className="text-[11px] font-bold uppercase flex items-center gap-1 sporty-td-txt-muted">
                  <Users className="w-3.5 h-3.5 text-sky-400" /> Quy mô đội
                </div>
                <div className="text-xs sm:text-sm font-black mt-1 sporty-td-txt-white">
                  {teamSize > 1 ? `${teamSize} người/đội` : 'Cá nhân (1 người)'}
                </div>
              </div>

              <div className="rounded-2xl bg-amber-500/10 border border-amber-400/35 p-3.5">
                <div className="text-[11px] font-bold uppercase flex items-center gap-1 sporty-td-txt-amber">
                  <Award className="w-3.5 h-3.5" /> Giải thưởng
                </div>
                <div className="text-xs sm:text-sm font-black mt-1 sporty-td-txt-white">
                  {tournament.prize_pool_text || tournament.prizePoolText || 'Cúp & Huy chương'}
                </div>
              </div>

              <div className="rounded-2xl bg-emerald-500/10 border border-emerald-400/35 p-3.5">
                <div className="text-[11px] font-bold uppercase flex items-center justify-between gap-1 sporty-td-txt-emerald">
                  <span className="inline-flex items-center gap-1 sporty-td-txt-emerald">
                    <Coins className="w-3.5 h-3.5" /> Lệ phí
                  </span>
                  {isEarlyBird && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-400 text-[9px] font-black sporty-td-txt-dark">
                      EARLY BIRD
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-baseline gap-1.5 flex-wrap">
                  {effectiveFee <= 0 ? (
                    <span className="text-sm font-black sporty-td-txt-emerald">Miễn phí</span>
                  ) : (
                    <>
                      <span className="text-sm font-black sporty-td-txt-white">
                        {formatVND(effectiveFee)}
                      </span>
                      {isEarlyBird && (
                        <span className="text-[11px] line-through sporty-td-txt-muted">
                          {formatVND(entryFee)}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Live Progress Bar + Action Buttons */}
            <div className="rounded-2xl bg-slate-900/90 border border-white/10 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
              <div className="flex-1 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
                  <span className="font-black flex items-center gap-2 sporty-td-txt-white">
                    <Users className="w-4 h-4 text-emerald-400" />
                    Tiến độ đăng ký trực tiếp: {confirmedCount}/{maxTeams} đội đã chốt
                  </span>
                  <div className="flex items-center gap-2">
                    {holdingCount > 0 && (
                      <span className="px-2.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/45 text-[11px] font-bold sporty-td-txt-amber">
                        +{holdingCount} đang giữ chỗ thanh toán (10p)
                      </span>
                    )}
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/45 text-[11px] font-extrabold sporty-td-txt-emerald">
                      Còn {remainingSlots} suất
                    </span>
                  </div>
                </div>

                <div className="w-full h-3 rounded-full bg-slate-800 overflow-hidden flex">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-500"
                    style={{ width: `${confirmedPct}%` }}
                  />
                  {holdingPct > 0 && (
                    <div
                      className="h-full bg-amber-400/85 transition-all duration-500"
                      style={{ width: `${holdingPct}%` }}
                    />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[11.5px] sporty-td-txt-muted">
                  <span>
                    ⏰ Hạn đăng ký:{' '}
                    <strong className="sporty-td-txt-white">
                      {formatDateTimeVN(tournament.registration_deadline)}
                    </strong>
                  </span>
                  {isEarlyBird && tournament.early_bird_deadline && (
                    <span className="sporty-td-txt-amber">
                      ⚡ Ưu đãi Early Bird đến: {formatDateTimeVN(tournament.early_bird_deadline)}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5 shrink-0">
                {canRegister && (
                  <button
                    type="button"
                    onClick={() => openRegistrationModal(isFull || remainingSlots === 0)}
                    className="px-6 py-3.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 transition-all cursor-pointer border-0"
                  >
                    <Zap className="w-4 h-4 text-slate-950 fill-current" />
                    <span className="sporty-td-txt-dark">
                      {isFull || remainingSlots === 0
                        ? 'Đăng ký danh sách chờ'
                        : 'Đăng ký tham gia ngay'}
                    </span>
                  </button>
                )}

                {isUpcoming && isVipEarlyAccessWindow && (
                  <button
                    type="button"
                    onClick={() => openRegistrationModal(false)}
                    className="px-6 py-3.5 rounded-2xl bg-gradient-to-r from-amber-400 to-yellow-300 hover:from-amber-300 hover:to-yellow-200 font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-amber-500/25 cursor-pointer border-0"
                  >
                    <Crown className="w-4 h-4 text-slate-950" />
                    <span className="sporty-td-txt-dark">Đăng ký sớm VIP Vàng/Pro</span>
                  </button>
                )}

                {isUpcoming && (
                  <button
                    type="button"
                    onClick={openNotifyModal}
                    className="px-6 py-3.5 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-400 hover:from-amber-300 hover:to-orange-300 font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20 cursor-pointer border-0"
                  >
                    <Bell className="w-4 h-4 text-slate-950" />
                    <span className="sporty-td-txt-dark">Nhắc tôi khi mở đăng ký</span>
                  </button>
                )}

                {!isCancelled && !isCompleted && (
                  <button
                    type="button"
                    onClick={handleRecruitTeammates}
                    className="px-5 py-3.5 rounded-2xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 font-extrabold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer sporty-td-txt-sky"
                  >
                    <Handshake className="w-4 h-4" />
                    <span className="sporty-td-txt-sky">Tìm thêm đồng đội cho giải này</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 4 Detail Tabs */}
        <div className="rounded-3xl bg-slate-950/80 border border-white/15 backdrop-blur-xl shadow-2xl overflow-hidden">
          <div className="flex items-center gap-1.5 overflow-x-auto p-3 border-b border-white/10 bg-slate-900/60">
            {[
              { id: 'rules', label: 'Thể lệ chi tiết', icon: <FileText className="w-4 h-4" /> },
              {
                id: 'schedule',
                label: `Lịch trình & Cụm sân (${courtBlocks.length})`,
                icon: <Calendar className="w-4 h-4" />,
              },
              {
                id: 'teams',
                label: `Danh sách đội tham dự (${confirmedTeams.length})`,
                icon: <Users className="w-4 h-4" />,
              },
              {
                id: 'sponsors',
                label: `Nhà tài trợ (${sponsors.length})`,
                icon: <Building2 className="w-4 h-4" />,
              },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as any)}
                className={`px-4 py-2.5 rounded-2xl font-extrabold text-xs sm:text-sm flex items-center gap-2 shrink-0 cursor-pointer border transition-all ${
                  activeTab === tab.id
                    ? 'bg-emerald-500 border-emerald-400 shadow-lg shadow-emerald-500/20'
                    : 'bg-slate-900/70 border-white/10 hover:border-white/25'
                }`}
              >
                <span className={activeTab === tab.id ? 'sporty-td-txt-dark' : 'sporty-td-txt-muted'}>
                  {tab.icon}
                </span>
                <span className={activeTab === tab.id ? 'sporty-td-txt-dark' : 'sporty-td-txt-muted'}>
                  {tab.label}
                </span>
              </button>
            ))}
          </div>

          <div className="p-5 sm:p-7">
            {/* Tab 1: Thể lệ chi tiết */}
            {activeTab === 'rules' && (
              <div className="space-y-4">
                {renderMarkdownRules(tournament.rules_markdown)}
              </div>
            )}

            {/* Tab 2: Lịch trình & Cụm sân */}
            {activeTab === 'schedule' && (
              <div className="space-y-6">
                {tournament.schedule_summary && (
                  <div className="rounded-2xl bg-slate-900/80 border border-white/10 p-4">
                    <h4 className="text-sm font-black uppercase tracking-wider mb-2 sporty-td-txt-emerald">
                      Lịch trình dự kiến
                    </h4>
                    {renderMarkdownRules(tournament.schedule_summary)}
                  </div>
                )}

                <div>
                  <h4 className="text-sm font-black uppercase tracking-wider mb-3 sporty-td-txt-amber">
                    Cụm sân & Khung giờ thi đấu đã giữ lịch
                  </h4>
                  {courtBlocks.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {courtBlocks.map((blk, idx) => (
                        <div
                          key={blk.id || idx}
                          className="rounded-2xl bg-slate-900/85 border border-emerald-400/25 p-4 flex items-center justify-between gap-3"
                        >
                          <div className="space-y-1">
                            <div className="text-sm font-black sporty-td-txt-white">
                              🏟️ {blk.court_name || blk.courtName || `Sân số #${blk.court_id ?? blk.courtId}`}
                            </div>
                            <div className="text-xs font-semibold sporty-td-txt-muted">
                              📅 Ngày {formatDateOnlyVN(blk.block_date || blk.blockDate)} • ⏰{' '}
                              <strong className="sporty-td-txt-emerald">
                                {formatTimeShort(blk.start_time || blk.startTime)} -{' '}
                                {formatTimeShort(blk.end_time || blk.endTime)}
                              </strong>
                            </div>
                            {blk.notes && (
                              <div className="text-xs sporty-td-txt-amber">{blk.notes}</div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm sporty-td-txt-muted m-0">
                      Ban tổ chức sẽ công bố danh sách cụm sân thi đấu cụ thể trước ngày khai mạc.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Tab 3: Danh sách đội tham dự (STRICTLY PII-FREE: ONLY team_name, elo_avg, created_at) */}
            {activeTab === 'teams' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="text-xs font-semibold sporty-td-txt-muted">
                    Hiển thị công khai danh sách các đội đã xác nhận (thông tin liên hệ cá nhân được bảo mật tuyệt đối).
                  </div>
                  <span className="px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-xs font-extrabold sporty-td-txt-emerald">
                    {confirmedTeams.length}/{maxTeams} đội chính thức
                  </span>
                </div>

                {confirmedTeams.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {confirmedTeams.map((team, idx) => (
                      <div
                        key={idx}
                        className="rounded-2xl bg-slate-900/85 border border-white/10 p-4 flex items-center gap-3"
                      >
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center font-black text-sm shrink-0 sporty-td-txt-dark">
                          #{idx + 1}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-black truncate sporty-td-txt-white">
                            {team.team_name || team.teamName || `Đội #${idx + 1}`}
                          </div>
                          <div className="text-[11px] flex items-center gap-2 mt-0.5 sporty-td-txt-muted">
                            {(team.elo_avg ?? team.eloAvg) ? (
                              <span className="sporty-td-txt-amber font-bold">
                                ELO {team.elo_avg ?? team.eloAvg}
                              </span>
                            ) : (
                              <span>Đội chính thức</span>
                            )}
                            {(team.created_at || team.createdAt) && (
                              <span>• {formatDateOnlyVN(team.created_at || team.createdAt)}</span>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-10 rounded-2xl bg-slate-900/50 border border-white/10">
                    <Users className="w-10 h-10 text-slate-500 mx-auto mb-2" />
                    <p className="text-sm m-0 sporty-td-txt-muted">
                      Chưa có đội nào hoàn tất đăng ký. Hãy là đội đầu tiên ghi danh!
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Tab 4: Nhà tài trợ */}
            {activeTab === 'sponsors' && (
              <div>
                {sponsors.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {sponsors.map((sp, idx) => (
                      <div
                        key={idx}
                        className="rounded-2xl bg-slate-900/85 border border-amber-400/25 p-4 flex items-center gap-3.5"
                      >
                        {sp.logo ? (
                          <img
                            src={resolveMediaUrl(sp.logo) || sp.logo}
                            alt={sp.name}
                            className="w-12 h-12 rounded-xl object-contain bg-white p-1 shrink-0"
                          />
                        ) : (
                          <div className="w-12 h-12 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center shrink-0">
                            <Award className="w-6 h-6 text-amber-400" />
                          </div>
                        )}
                        <div className="min-w-0">
                          {sp.tier && (
                            <span className="text-[10px] font-extrabold uppercase tracking-wider sporty-td-txt-amber">
                              {sp.tier}
                            </span>
                          )}
                          <div className="text-sm font-black sporty-td-txt-white">{sp.name}</div>
                          {sp.description && (
                            <div className="text-xs mt-0.5 sporty-td-txt-muted">{sp.description}</div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm sporty-td-txt-muted m-0">
                    Đang mở tài trợ đồng hành cùng giải đấu. Liên hệ Ban tổ chức SPORTY để hợp tác!
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ==================== REGISTRATION & 10-MINUTE VIETQR PAYMENT MODAL ==================== */}
      {isRegModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Đăng ký tham gia giải đấu"
          className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto sporty-td-root"
          style={{ zIndex: 1300 }}
        >
          <div className="w-full max-w-xl rounded-3xl bg-slate-950 border border-emerald-400/50 shadow-2xl relative my-auto max-h-[92vh] overflow-y-auto p-6 sm:p-7">
            <button
              type="button"
              onClick={() => setIsRegModalOpen(false)}
              aria-label="Đóng cửa sổ đăng ký"
              className="absolute top-4 right-4 w-9 h-9 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center cursor-pointer border-0"
            >
              <X className="w-4 h-4" />
            </button>

            {/* STATE 1: REGISTRATION FORM */}
            {!activeReg && (
              <div>
                <div className="flex items-center gap-3 mb-4 pr-8">
                  <div className="w-11 h-11 rounded-2xl bg-emerald-500/20 border border-emerald-400/50 flex items-center justify-center shrink-0">
                    <Trophy className="w-5 h-5 text-emerald-400" />
                  </div>
                  <div>
                    <div className="text-[11px] font-extrabold uppercase tracking-wider sporty-td-txt-emerald">
                      {waitlistMode ? 'Đăng ký danh sách chờ (Waitlist)' : 'Đăng ký đội thi đấu'}
                    </div>
                    <h3 className="text-lg font-black m-0 sporty-td-txt-white leading-snug">
                      {tournament.title}
                    </h3>
                  </div>
                </div>

                {/* Fee Notice */}
                <div className="rounded-2xl bg-slate-900/90 border border-white/10 p-3.5 mb-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-bold sporty-td-txt-muted">
                      Lệ phí giải đấu (Tách biệt với voucher đặt sân)
                    </div>
                    <div className="text-base font-black sporty-td-txt-emerald">
                      {effectiveFee <= 0 ? 'Miễn phí tham gia (Xác nhận ngay)' : formatVND(effectiveFee)}
                    </div>
                  </div>
                  {effectiveFee > 0 && !waitlistMode && (
                    <span className="px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/45 text-[11px] font-bold sporty-td-txt-amber">
                      Giữ chỗ VietQR 10 phút
                    </span>
                  )}
                </div>

                <form onSubmit={handleSubmitRegistration} className="space-y-3.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold mb-1 sporty-td-txt-muted">
                        Tên đội / Tên VĐV *
                      </label>
                      <input
                        type="text"
                        required
                        value={teamName}
                        onChange={(e) => setTeamName(e.target.value)}
                        placeholder="VD: FC Sài Gòn United"
                        className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold mb-1 sporty-td-txt-muted">
                        Đội trưởng / Người đại diện *
                      </label>
                      <input
                        type="text"
                        required
                        value={captainName}
                        onChange={(e) => setCaptainName(e.target.value)}
                        placeholder="Họ và tên đội trưởng"
                        className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold mb-1 sporty-td-txt-muted">
                        Số điện thoại liên hệ *
                      </label>
                      <input
                        type="tel"
                        required
                        value={contactPhone}
                        onChange={(e) => {
                          setContactPhone(e.target.value);
                          if (regError) setRegError('');
                        }}
                        placeholder="VD: 0912345678"
                        className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold mb-1 sporty-td-txt-muted">
                        Email (Tùy chọn)
                      </label>
                      <input
                        type="email"
                        value={contactEmail}
                        onChange={(e) => setContactEmail(e.target.value)}
                        placeholder="captain@example.com"
                        className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-bold mb-1 sporty-td-txt-muted">
                        Danh sách thành viên (cách nhau bởi dấu phẩy hoặc xuống dòng)
                      </label>
                      <textarea
                        rows={2}
                        value={membersText}
                        onChange={(e) => setMembersText(e.target.value)}
                        placeholder="Nguyễn Văn A, Trần Văn B, Lê Văn C..."
                        className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold mb-1 sporty-td-txt-muted">
                        ELO ước tính
                      </label>
                      <input
                        type="number"
                        min={500}
                        max={3000}
                        value={eloAvg}
                        onChange={(e) => setEloAvg(e.target.value)}
                        placeholder="VD: 1250"
                        className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold mb-1 sporty-td-txt-muted">
                      Ghi chú thêm cho Ban Tổ Chức
                    </label>
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="VD: Màu áo thi đấu, yêu cầu giờ đá..."
                      className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                    />
                  </div>

                  {(isFull || remainingSlots === 0) && (
                    <label className="flex items-center gap-2 text-xs p-3 rounded-xl bg-amber-500/15 border border-amber-400/40 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={waitlistMode}
                        onChange={(e) => setWaitlistMode(e.target.checked)}
                        className="w-4 h-4 accent-amber-400 cursor-pointer"
                      />
                      <span className="sporty-td-txt-amber font-bold">
                        Giải hiện đã hết suất chính thức — Đăng ký vào danh sách chờ (Waitlist)
                      </span>
                    </label>
                  )}

                  {regError && (
                    <div
                      className={`p-3.5 rounded-xl border space-y-2 text-xs font-bold ${
                        regErrorStatus === 403
                          ? 'bg-amber-500/15 border-amber-400/60'
                          : 'bg-rose-500/15 border-rose-400/45'
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        {regErrorStatus === 403 ? (
                          <Crown className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
                        )}
                        <span className={regErrorStatus === 403 ? 'sporty-td-txt-amber' : 'sporty-td-txt-rose'}>
                          {regError}
                        </span>
                      </div>
                      {regErrorStatus === 403 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-amber-400/25">
                          <span className="sporty-td-txt-muted font-medium">
                            Tích đủ 1.000 điểm Loyalty (Hạng Vàng) để mở khóa quyền đăng ký sớm 24h & mượn dụng cụ miễn phí!
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setIsRegModalOpen(false);
                              navigate('/profile?tab=wallet');
                            }}
                            className="px-3 py-1.5 rounded-xl bg-amber-400 font-black text-[11px] cursor-pointer border-0 sporty-td-txt-dark"
                          >
                            👑 Xem Hạng Thành Viên
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setIsRegModalOpen(false)}
                      className="flex-1 py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 font-bold text-sm cursor-pointer border-0 sporty-td-txt-white"
                    >
                      Hủy
                    </button>
                    <button
                      type="submit"
                      disabled={regSubmitting}
                      className="flex-1 py-3 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-sm shadow-lg shadow-emerald-500/25 cursor-pointer border-0 sporty-td-txt-dark"
                    >
                      {regSubmitting
                        ? 'Đang xử lý...'
                        : waitlistMode
                        ? 'Ghi danh Danh sách chờ'
                        : effectiveFee <= 0
                        ? '⚡ Xác nhận Đăng ký Miễn phí'
                        : '⚡ Tiếp tục Thanh toán VietQR'}
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* STATE 2: PENDING_PAYMENT (10-MINUTE VIETQR LIVE COUNTDOWN) */}
            {activeReg && activeReg.status === 'PENDING_PAYMENT' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 pr-10">
                  <div>
                    <div className="text-[11px] font-extrabold uppercase tracking-wider sporty-td-txt-amber">
                      Đang giữ chỗ • Thanh toán VietQR
                    </div>
                    <h3 className="text-lg font-black m-0 sporty-td-txt-white">
                      Quét mã để hoàn tất đăng ký đội
                    </h3>
                  </div>
                  <span
                    className={`px-3 py-1.5 rounded-full font-black text-sm tabular-nums border ${
                      holdSecLeft <= 120
                        ? 'bg-rose-500/25 border-rose-400/70 animate-pulse sporty-td-txt-rose'
                        : 'bg-amber-500/20 border-amber-400/55 sporty-td-txt-amber'
                    }`}
                  >
                    ⏱ {formatMmSs(holdSecLeft)}
                  </span>
                </div>

                {holdSecLeft === 0 && (
                  <div className="p-3 rounded-2xl bg-rose-500/20 border border-rose-400/60 text-xs font-semibold sporty-td-txt-rose">
                    Thời gian giữ chỗ 10 phút đã hết. Nếu bạn vừa chuyển khoản xong, hệ thống vẫn tự động xác nhận (hoặc cấp Tín dụng 105% nếu hết suất).
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                  {/* VietQR Image */}
                  <div className="rounded-2xl bg-white p-3 flex flex-col items-center justify-center shadow-lg">
                    {activeReg.qrPayment?.qrUrl || activeReg.qrPayment?.qrImageUrl ? (
                      <img
                        src={String(
                          activeReg.qrPayment.qrUrl || activeReg.qrPayment.qrImageUrl
                        )}
                        alt={`VietQR ${activeReg.registrationCode}`}
                        className="w-full max-w-[220px] h-auto rounded-lg block"
                      />
                    ) : (
                      <div className="py-10 px-4 text-center text-slate-700 text-xs font-bold">
                        Chuyển khoản đúng nội dung <br />
                        <span className="text-base font-black text-emerald-700">
                          {activeReg.registrationCode}
                        </span>
                      </div>
                    )}
                    <div className="mt-2 text-[11px] font-bold text-slate-700">
                      Quét bằng App Ngân hàng / MoMo
                    </div>
                  </div>

                  {/* Bank Transfer Details */}
                  <div className="space-y-2.5 text-xs">
                    <div className="rounded-xl bg-slate-900 border border-white/10 p-3">
                      <div className="sporty-td-txt-muted">Ngân hàng</div>
                      <div className="text-sm font-black mt-0.5 sporty-td-txt-white">
                        {activeReg.qrPayment?.bankCode || activeReg.qrPayment?.bank || 'MB Bank (MB)'}
                      </div>
                    </div>

                    <div className="rounded-xl bg-slate-900 border border-white/10 p-3 flex items-center justify-between gap-2">
                      <div>
                        <div className="sporty-td-txt-muted">Số tài khoản</div>
                        <div className="text-sm font-black mt-0.5 sporty-td-txt-white">
                          {activeReg.qrPayment?.accountNumber ||
                            activeReg.qrPayment?.accountNo ||
                            'Đang cập nhật'}
                        </div>
                        {activeReg.qrPayment?.accountName && (
                          <div className="text-[11px] sporty-td-txt-muted">
                            {activeReg.qrPayment.accountName}
                          </div>
                        )}
                      </div>
                      {(activeReg.qrPayment?.accountNumber || activeReg.qrPayment?.accountNo) && (
                        <button
                          type="button"
                          onClick={() =>
                            copyText(
                              'acc_no',
                              String(
                                activeReg.qrPayment?.accountNumber ||
                                  activeReg.qrPayment?.accountNo ||
                                  ''
                              )
                            )
                          }
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/15 cursor-pointer sporty-td-txt-emerald"
                        >
                          {copiedKey === 'acc_no' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      )}
                    </div>

                    <div className="rounded-xl bg-slate-900 border border-white/10 p-3">
                      <div className="sporty-td-txt-muted">Số tiền chính xác</div>
                      <div className="text-base font-black mt-0.5 sporty-td-txt-emerald">
                        {formatVND(activeReg.qrPayment?.amount ?? activeReg.entryFeeCharged)}
                      </div>
                    </div>

                    <div className="rounded-xl bg-emerald-950/60 border border-dashed border-emerald-400/65 p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="sporty-td-txt-emerald font-bold">
                          Nội dung chuyển khoản (Bắt buộc)
                        </div>
                        <div className="text-sm font-black tracking-wide truncate mt-0.5 sporty-td-txt-white">
                          {activeReg.qrPayment?.transferContent || activeReg.registrationCode}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          copyText(
                            'transfer_content',
                            String(
                              activeReg.qrPayment?.transferContent || activeReg.registrationCode
                            )
                          )
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-400/50 cursor-pointer shrink-0 sporty-td-txt-emerald"
                      >
                        {copiedKey === 'transfer_content' ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl bg-slate-900/80 border border-white/10 p-3 flex items-center justify-center gap-2 text-xs sporty-td-txt-muted">
                  <RefreshCw className="w-3.5 h-3.5 text-emerald-400 animate-spin" />
                  <span>Hệ thống đang tự động lắng nghe xác nhận giao dịch SePay theo thời gian thực...</span>
                </div>
              </div>
            )}

            {/* STATE 3: CONFIRMED (FREE OR PAID) -> TEAM QR CHECK-IN TICKET */}
            {activeReg && activeReg.status === 'CONFIRMED' && (
              <div className="space-y-5 text-center">
                <div className="w-16 h-16 rounded-full bg-emerald-500/20 border border-emerald-400/60 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-9 h-9 text-emerald-400" />
                </div>
                <div>
                  <div className="text-xs font-extrabold uppercase tracking-wider sporty-td-txt-emerald">
                    Đăng ký hoàn tất • Đã chốt suất chính thức
                  </div>
                  <h3 className="text-2xl font-black mt-1 mb-1 sporty-td-txt-white">
                    🎉 Chúc mừng Đăng ký Thành công!
                  </h3>
                  <p className="text-xs sm:text-sm m-0 sporty-td-txt-muted">
                    Đội <strong className="sporty-td-txt-white">{activeReg.teamName}</strong> đã chính thức có tên trong danh sách thi đấu.
                  </p>
                </div>

                {/* Team QR Check-in Ticket Preview Card */}
                <div className="rounded-2xl bg-gradient-to-br from-emerald-950/90 via-slate-900 to-slate-950 border-2 border-emerald-400/60 p-5 text-left space-y-3 shadow-xl">
                  <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-white/10">
                    <span className="text-xs font-black uppercase tracking-wider sporty-td-txt-emerald">
                      🎫 THẺ CHECK-IN ĐỘI THI ĐẤU
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/50 text-xs font-black sporty-td-txt-emerald">
                      {activeReg.registrationCode}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <div className="sporty-td-txt-muted">Giải đấu</div>
                      <div className="font-black mt-0.5 sporty-td-txt-white">{tournament.title}</div>
                    </div>
                    <div>
                      <div className="sporty-td-txt-muted">Tên đội</div>
                      <div className="font-black mt-0.5 sporty-td-txt-amber">{activeReg.teamName}</div>
                    </div>
                    <div>
                      <div className="sporty-td-txt-muted">Đội trưởng</div>
                      <div className="font-bold mt-0.5 sporty-td-txt-white">{activeReg.captainName}</div>
                    </div>
                    <div>
                      <div className="sporty-td-txt-muted">Cơ sở & Khởi tranh</div>
                      <div className="font-bold mt-0.5 sporty-td-txt-white">
                        {branchLabel} • {formatDateTimeVN(tournament.event_start_at)}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="button"
                    onClick={handleDownloadTicketPng}
                    className="flex-1 py-3 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer border-0 sporty-td-txt-dark"
                  >
                    <Download className="w-4 h-4 text-slate-950" />
                    <span className="sporty-td-txt-dark">Tải Thẻ Check-in (.PNG)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="py-3 px-4 rounded-2xl bg-slate-800 hover:bg-slate-700 border border-white/15 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer sporty-td-txt-white"
                  >
                    <Printer className="w-4 h-4" /> In thẻ
                  </button>
                </div>
              </div>
            )}

            {/* STATE 4: OVERBOOKED_CREDITED -> 105% COURT_CREDIT OR BANK REFUND */}
            {activeReg && activeReg.status === 'OVERBOOKED_CREDITED' && (
              <div className="space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-400/55 flex items-center justify-center shrink-0">
                    <Sparkles className="w-6 h-6 text-amber-400" />
                  </div>
                  <div>
                    <div className="text-xs font-extrabold uppercase tracking-wider sporty-td-txt-amber">
                      Bảo vệ quyền lợi thanh toán • Tín dụng 105%
                    </div>
                    <h3 className="text-lg font-black m-0 sporty-td-txt-white">
                      Suất cuối vừa được chốt ngay trước khi giao dịch hoàn tất
                    </h3>
                  </div>
                </div>

                <p className="text-xs sm:text-sm leading-relaxed m-0 sporty-td-txt-muted">
                  SPORTY đã nhận đủ{' '}
                  <strong className="sporty-td-txt-white">{formatVND(activeReg.entryFeeCharged)}</strong>{' '}
                  cho mã đăng ký <strong>{activeReg.registrationCode}</strong>. Để bù đắp sự bất tiện, hệ thống đã tự động cấp ngay cho bạn{' '}
                  <strong className="sporty-td-txt-emerald">
                    Mã Tín Dụng Đặt Sân 105% ({formatVND(activeReg.creditAmount || Math.round(activeReg.entryFeeCharged * 1.05))})
                  </strong>{' '}
                  áp dụng toàn bộ khung giờ (kể cả giờ vàng, không bị chặn sàn 60%).
                </p>

                {activeReg.paymentStatus === 'BANK_REFUND_PENDING' ? (
                  <div className="rounded-2xl bg-sky-500/15 border border-sky-400/45 p-4 space-y-1.5">
                    <div className="flex items-center gap-2 text-sm font-black sporty-td-txt-sky">
                      <ShieldCheck className="w-5 h-5" /> Đã tiếp nhận yêu cầu hoàn tiền về ngân hàng
                    </div>
                    <p className="text-xs m-0 sporty-td-txt-muted">
                      Mã tín dụng 105% đã được thu hồi tự động để đảm bảo minh bạch. Bộ phận kế toán SPORTY sẽ chuyển khoản hoàn trả{' '}
                      <strong className="sporty-td-txt-white">{formatVND(activeReg.entryFeeCharged)}</strong> trong 1-3 ngày làm việc.
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Prominent 105% Credit Code Box */}
                    {activeReg.issuedCreditCode && (
                      <div className="rounded-2xl bg-emerald-950/70 border-2 border-dashed border-emerald-400/70 p-4 flex items-center justify-between gap-3">
                        <div>
                          <div className="text-[11px] font-bold uppercase sporty-td-txt-emerald">
                            Mã Tín Dụng Đặt Sân 105% (Hạn 90 ngày)
                          </div>
                          <div className="text-xl font-black tracking-wider mt-0.5 sporty-td-txt-white">
                            {activeReg.issuedCreditCode}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => copyText('credit_code', activeReg.issuedCreditCode || '')}
                          className="px-3.5 py-2 rounded-xl bg-emerald-500/25 border border-emerald-400/60 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer sporty-td-txt-emerald"
                        >
                          {copiedKey === 'credit_code' ? (
                            <>
                              <Check className="w-4 h-4" /> Đã sao chép
                            </>
                          ) : (
                            <>
                              <Copy className="w-4 h-4" /> Sao chép mã
                            </>
                          )}
                        </button>
                      </div>
                    )}

                    {/* Primary CTA: Use Credit Now */}
                    <button
                      type="button"
                      onClick={() => {
                        setIsRegModalOpen(false);
                        navigate(
                          `/fields?voucher=${encodeURIComponent(activeReg.issuedCreditCode || '')}`
                        );
                      }}
                      className="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 font-black text-sm flex items-center justify-center gap-2 shadow-lg cursor-pointer border-0 sporty-td-txt-dark"
                    >
                      <Zap className="w-4 h-4 text-slate-950 fill-current" />
                      <span className="sporty-td-txt-dark">⚡ Đặt sân dùng ngay tín dụng này</span>
                    </button>

                    {/* Secondary Action: Bank Refund Request */}
                    {!showRefundConfirm ? (
                      <button
                        type="button"
                        onClick={() => setShowRefundConfirm(true)}
                        className="w-full py-2.5 px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-white/15 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer sporty-td-txt-muted"
                      >
                        <CreditCard className="w-4 h-4" />
                        <span>Yêu cầu hoàn tiền về tài khoản ngân hàng</span>
                      </button>
                    ) : (
                      <div className="rounded-2xl bg-rose-950/60 border border-rose-400/50 p-4 space-y-3">
                        <div className="text-xs font-semibold sporty-td-txt-rose">
                          ⚠️ Xác nhận: Khi chọn hoàn tiền về ngân hàng, mã tín dụng 105%{' '}
                          <strong>{activeReg.issuedCreditCode}</strong> sẽ bị <strong>thu hồi ngay lập tức</strong> để tránh trùng lặp giao dịch. Bạn vẫn muốn tiếp tục?
                        </div>
                        {refundError && (
                          <div className="text-xs font-bold sporty-td-txt-rose">{refundError}</div>
                        )}
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setShowRefundConfirm(false)}
                            className="flex-1 py-2 rounded-xl bg-slate-800 font-bold text-xs cursor-pointer border-0 sporty-td-txt-white"
                          >
                            Giữ mã tín dụng 105%
                          </button>
                          <button
                            type="button"
                            disabled={refundSubmitting}
                            onClick={handleRequestBankRefund}
                            className="flex-1 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 font-black text-xs cursor-pointer border-0 sporty-td-txt-white"
                          >
                            {refundSubmitting ? 'Đang gửi...' : 'Xác nhận hoàn ngân hàng'}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* STATE 5: WAITLIST */}
            {activeReg && activeReg.status === 'WAITLIST' && (
              <div className="space-y-4 text-center py-2">
                <div className="w-14 h-14 rounded-full bg-amber-500/20 border border-amber-400/55 flex items-center justify-center mx-auto">
                  <Clock className="w-7 h-7 text-amber-400" />
                </div>
                <h3 className="text-xl font-black m-0 sporty-td-txt-white">
                  Đã ghi danh vào Danh sách chờ!
                </h3>
                <p className="text-xs sm:text-sm m-0 sporty-td-txt-muted">
                  Mã ghi danh: <strong className="sporty-td-txt-amber">{activeReg.registrationCode}</strong>. Ban tổ chức sẽ ưu tiên liên hệ qua số{' '}
                  <strong className="sporty-td-txt-white">{activeReg.contactPhone}</strong> ngay khi có đội rút lui hoặc giải mở thêm bảng.
                </p>
                <button
                  type="button"
                  onClick={() => setIsRegModalOpen(false)}
                  className="w-full py-3 rounded-2xl bg-emerald-500 font-black text-sm cursor-pointer border-0 sporty-td-txt-dark"
                >
                  Đóng
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== NOTIFY LEAD MODAL (FOR UPCOMING TOURNAMENTS) ==================== */}
      {isNotifyOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setIsNotifyOpen(false)}
          className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 sporty-td-root"
          style={{ zIndex: 1300 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-slate-950 border border-amber-400/50 p-6 shadow-2xl relative"
          >
            <button
              type="button"
              onClick={() => setIsNotifyOpen(false)}
              aria-label="Đóng"
              className="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-800 text-slate-300 flex items-center justify-center cursor-pointer border-0"
            >
              <X className="w-4 h-4" />
            </button>

            <h3 className="text-lg font-black mb-1 sporty-td-txt-white">
              🔔 Nhắc tôi khi mở đăng ký
            </h3>
            <p className="text-xs mb-4 sporty-td-txt-muted">{tournament.title}</p>

            {notifySuccess ? (
              <div className="space-y-4 text-center py-2">
                <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
                <p className="text-sm font-semibold m-0 sporty-td-txt-emerald">{notifySuccess}</p>
                <button
                  type="button"
                  onClick={() => setIsNotifyOpen(false)}
                  className="w-full py-2.5 rounded-xl bg-emerald-500 font-black text-sm cursor-pointer border-0 sporty-td-txt-dark"
                >
                  Đóng
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitNotifyLead} className="space-y-3">
                <input
                  type="text"
                  value={notifyName}
                  onChange={(e) => setNotifyName(e.target.value)}
                  placeholder="Họ và tên / Tên đội dự kiến"
                  className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500"
                />
                <input
                  type="tel"
                  required
                  value={notifyPhone}
                  onChange={(e) => setNotifyPhone(e.target.value)}
                  placeholder="Số điện thoại nhận thông báo *"
                  className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500"
                />
                <input
                  type="email"
                  value={notifyEmail}
                  onChange={(e) => setNotifyEmail(e.target.value)}
                  placeholder="Email (Tùy chọn)"
                  className="w-full rounded-xl bg-slate-900 border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder-slate-500"
                />
                <label className="flex items-start gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifyConsent}
                    onChange={(e) => setNotifyConsent(e.target.checked)}
                    className="mt-0.5 accent-amber-400"
                  />
                  <span className="sporty-td-txt-muted">
                    Đồng ý nhận thông báo mở đăng ký giải đấu và ưu đãi từ SPORTY.
                  </span>
                </label>
                {notifyError && (
                  <div className="text-xs font-bold sporty-td-txt-rose">{notifyError}</div>
                )}
                <button
                  type="submit"
                  disabled={notifySubmitting}
                  className="w-full py-2.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-400 font-black text-sm cursor-pointer border-0 sporty-td-txt-dark"
                >
                  {notifySubmitting ? 'Đang gửi...' : 'Đăng ký nhắc lịch'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      <style>{`
        .light-mode .sporty-td-root .sporty-td-txt-white,
        .sporty-td-root .sporty-td-txt-white { color: #ffffff !important; }
        .light-mode .sporty-td-root .sporty-td-txt-emerald,
        .sporty-td-root .sporty-td-txt-emerald { color: #6ee7b7 !important; }
        .light-mode .sporty-td-root .sporty-td-txt-amber,
        .sporty-td-root .sporty-td-txt-amber { color: #fcd34d !important; }
        .light-mode .sporty-td-root .sporty-td-txt-sky,
        .sporty-td-root .sporty-td-txt-sky { color: #7dd3fc !important; }
        .light-mode .sporty-td-root .sporty-td-txt-rose,
        .sporty-td-root .sporty-td-txt-rose { color: #fda4af !important; }
        .light-mode .sporty-td-root .sporty-td-txt-muted,
        .sporty-td-root .sporty-td-txt-muted { color: #cbd5e1 !important; }
        .light-mode .sporty-td-root .sporty-td-txt-dark,
        .sporty-td-root .sporty-td-txt-dark { color: #052e16 !important; }
      `}</style>
    </div>
  );
};

export default TournamentDetail;
