import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  Trophy,
  Plus,
  RefreshCw,
  Search,
  AlertTriangle,
  Zap,
  Sparkles,
  Users,
  Edit3,
  Ban,
  Download,
  CheckCircle2,
  X,
  Calendar,
  MapPin,
  Clock,
  Loader2,
  Copy,
  Check,
  Trash2,
  ExternalLink,
  ShieldAlert,
  Tag,
  Banknote,
  Rocket,
  Crown,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import DateInputRaw from '../../../components/DateInput';
import type {
  CatalogBranchLite,
  CatalogFieldLite,
  RecommendedTournamentPayload,
} from './types';
import {
  AVAILABLE_BRANCHES,
  AVAILABLE_SPORTS,
  formatTimestampVN,
  formatVnd,
  getAdminAuthHeaders,
  normalizeIsoForApi,
  toDatetimeLocalValue,
} from './types';
import type {
  AdminTournament,
  AdminTournamentRegistration,
  TournamentCourtBlock,
  TournamentEventType,
  TournamentFormat,
  TournamentSponsorItem,
  TournamentStatus,
} from './phase2Types';
import {
  TOURNAMENT_EVENT_TYPE_META,
  TOURNAMENT_FORMAT_LABELS,
  TOURNAMENT_STATUS_META,
  normalizeAdminTournament,
  normalizeTournamentRegistration,
  slugifyVietnamese,
} from './phase2Types';

const DateInput = DateInputRaw as unknown as React.ComponentType<
  React.InputHTMLAttributes<HTMLInputElement>
>;

interface TournamentsManagerPanelProps {
  branches?: CatalogBranchLite[];
  fields?: CatalogFieldLite[];
  prefillRecommendation?: RecommendedTournamentPayload | null;
  onConsumePrefill?: () => void;
  onOpenEventDripForTournament?: (tournament: AdminTournament) => void;
  onToast: (type: 'success' | 'error' | 'info', message: string) => void;
  onStatsUpdate?: (stats: { lowRegAlerts: number; bankRefundPending: number }) => void;
  onJumpToStudioCampaign?: (campaignCode: string) => void;
}

interface TournamentFormState {
  title: string;
  subtitle: string;
  slug: string;
  event_type: TournamentEventType;
  sport_type: string;
  branch_id: number;
  format: TournamentFormat;
  prize_pool_text: string;
  entry_fee: number;
  early_bird_fee: string;
  early_bird_deadline: string;
  min_participants: number;
  max_participants: number;
  team_size: number;
  vip_early_access_hours: number;
  teaser_start_at: string;
  registration_open_at: string;
  registration_deadline: string;
  event_start_at: string;
  event_end_at: string;
  rules_markdown: string;
  schedule_summary: string;
  sponsors: TournamentSponsorItem[];
  status: TournamentStatus;
  court_blocks: TournamentCourtBlock[];
}

interface CancelResultSummary {
  tournamentTitle: string;
  unlockedCourtBlocks: number;
  creditedTeams: Array<{
    registration_code: string;
    team_name: string;
    credit_code: string;
    credit_amount?: number;
  }>;
  cancelledHolds: number;
}

function extractApiError(err: unknown, fallback: string): string {
  const e = err as {
    response?: { data?: { message?: string; detail?: string; error?: string } };
  };
  return (
    e?.response?.data?.message ||
    e?.response?.data?.detail ||
    e?.response?.data?.error ||
    fallback
  );
}

function createEmptyTournamentForm(defaultBranchId: number): TournamentFormState {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const regDeadline = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const eventStart = new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000);
  const eventEnd = new Date(eventStart.getTime() + 8 * 60 * 60 * 1000);

  return {
    title: '',
    subtitle: '',
    slug: '',
    event_type: 'TOURNAMENT',
    sport_type: 'Bóng đá',
    branch_id: defaultBranchId,
    format: 'KNOCKOUT',
    prize_pool_text: '10.000.000đ + Cúp Vô Địch',
    entry_fee: 300000,
    early_bird_fee: '',
    early_bird_deadline: '',
    min_participants: 4,
    max_participants: 16,
    team_size: 5,
    vip_early_access_hours: 24,
    teaser_start_at: '',
    registration_open_at: toDatetimeLocalValue(now),
    registration_deadline: toDatetimeLocalValue(regDeadline),
    event_start_at: toDatetimeLocalValue(eventStart),
    event_end_at: toDatetimeLocalValue(eventEnd),
    rules_markdown:
      '- Thi đấu đúng giờ theo lịch Ban Tổ Chức.\n- Mỗi đội đăng ký tối đa danh sách thành viên trước hạn.\n- Áp dụng luật thi đấu chuẩn SPORTY Fair-Play.',
    schedule_summary: '08:00 Check-in & Khai mạc • 08:30 Vòng bảng • 14:00 Tứ kết / Chung kết & Trao giải',
    sponsors: [],
    status: 'REGISTRATION_OPEN',
    court_blocks: [],
  };
}

function tournamentToFormState(t: AdminTournament): TournamentFormState {
  return {
    title: t.title,
    subtitle: t.subtitle,
    slug: t.slug,
    event_type: t.event_type,
    sport_type: t.sport_type,
    branch_id: t.branch_id,
    format: t.format,
    prize_pool_text: t.prize_pool_text,
    entry_fee: t.entry_fee,
    early_bird_fee: t.early_bird_fee !== null ? String(t.early_bird_fee) : '',
    early_bird_deadline: t.early_bird_deadline ? toDatetimeLocalValue(t.early_bird_deadline) : '',
    min_participants: t.min_participants,
    max_participants: t.max_participants,
    team_size: t.team_size,
    vip_early_access_hours: t.vip_early_access_hours ?? 24,
    teaser_start_at: t.teaser_start_at ? toDatetimeLocalValue(t.teaser_start_at) : '',
    registration_open_at: t.registration_open_at ? toDatetimeLocalValue(t.registration_open_at) : '',
    registration_deadline: t.registration_deadline ? toDatetimeLocalValue(t.registration_deadline) : '',
    event_start_at: t.event_start_at ? toDatetimeLocalValue(t.event_start_at) : '',
    event_end_at: t.event_end_at ? toDatetimeLocalValue(t.event_end_at) : '',
    rules_markdown: t.rules_markdown,
    schedule_summary: t.schedule_summary,
    sponsors: t.sponsors.map((s) => ({ ...s })),
    status: t.status,
    court_blocks: t.court_blocks.map((b) => ({ ...b })),
  };
}

const PRESET_CANCEL_REASONS = [
  'Không đủ số đội tối thiểu trước hạn đăng ký',
  'Thời tiết xấu / Cảnh báo mưa bão không đảm bảo an toàn',
  'Bảo trì khẩn cấp cụm sân thi đấu',
];

export default function TournamentsManagerPanel({
  branches = [],
  fields = [],
  prefillRecommendation = null,
  onConsumePrefill,
  onOpenEventDripForTournament,
  onToast,
  onStatsUpdate,
  onJumpToStudioCampaign,
}: TournamentsManagerPanelProps) {
  const [tournaments, setTournaments] = useState<AdminTournament[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [overlapWarnings, setOverlapWarnings] = useState<string[]>([]);
  const [generatingId, setGeneratingId] = useState<number | null>(null);
  const [lastCallLoadingId, setLastCallLoadingId] = useState<number | null>(null);
  const [lastGeneratedBanner, setLastGeneratedBanner] = useState<{
    tournamentTitle: string;
    campaignCode: string;
    mode: 'NORMAL' | 'LAST_CALL';
  } | null>(null);

  // Create / Edit Modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTournament, setEditingTournament] = useState<AdminTournament | null>(null);
  const [slugLocked, setSlugLocked] = useState(false);
  const [savingForm, setSavingForm] = useState(false);
  const [sponsorInput, setSponsorInput] = useState('');
  const [sponsorTierInput, setSponsorTierInput] = useState('');

  const branchOptions = useMemo(() => {
    const active = branches
      .filter((b) => b && b.id !== undefined && b.id !== null)
      .map((b) => ({
        id: Number(b.id),
        name: String(b.name || `SPORTY Chi nhánh #${b.id}`),
      }));
    if (active.length > 0) return active;
    return AVAILABLE_BRANCHES.filter((b) => b.id !== null).map((b) => ({
      id: Number(b.id),
      name: b.name,
    }));
  }, [branches]);

  const defaultBranchId = branchOptions[0]?.id ?? 1;
  const [form, setForm] = useState<TournamentFormState>(() =>
    createEmptyTournamentForm(defaultBranchId)
  );

  // Registrations Drawer state
  const [regModalTournament, setRegModalTournament] = useState<AdminTournament | null>(null);
  const [registrations, setRegistrations] = useState<AdminTournamentRegistration[]>([]);
  const [loadingRegs, setLoadingRegs] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [settlingRegId, setSettlingRegId] = useState<number | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);

  // Cancel Modal state
  const [cancelTarget, setCancelTarget] = useState<AdminTournament | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelSummary, setCancelSummary] = useState<CancelResultSummary | null>(null);

  const sportOptions = useMemo(() => {
    const base = new Set<string>([...AVAILABLE_SPORTS, 'Pickleball']);
    for (const f of fields) {
      const s = String(f.sport_type || f.sportType || f.type || '').trim();
      if (s) base.add(s);
    }
    return Array.from(base);
  }, [fields]);

  const courtsForSelectedBranch = useMemo(() => {
    const branchFiltered = fields.filter(
      (f) => f && f.id !== undefined && Number(f.branch_id) === Number(form.branch_id)
    );
    const list = branchFiltered.length > 0 ? branchFiltered : fields.filter((f) => f && f.id !== undefined);
    return list.map((f) => ({
      id: Number(f.id),
      name: String(f.name || `Sân #${f.id}`),
      sport: String(f.sport_type || f.sportType || f.type || ''),
      branchId: f.branch_id,
    }));
  }, [fields, form.branch_id]);

  const fetchTournaments = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await apiClient.get('/api/admin/tournaments', {
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        });
        const rawList = Array.isArray(res.data)
          ? res.data
          : Array.isArray(res.data?.tournaments)
            ? res.data.tournaments
            : Array.isArray(res.data?.data)
              ? res.data.data
              : [];
        const normalized = rawList.map((item: Record<string, unknown>) =>
          normalizeAdminTournament(item, branchOptions)
        );
        setTournaments(normalized);

        const lowRegAlerts = normalized.filter((t) => t.low_registration_alert).length;
        const bankRefundPending = normalized.reduce(
          (sum, t) => sum + Number(t.bank_refund_pending_count || 0),
          0
        );
        onStatsUpdate?.({ lowRegAlerts, bankRefundPending });
      } catch (err) {
        if (!silent) {
          onToast('error', extractApiError(err, 'Không thể tải danh sách giải đấu từ Booking Service.'));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [branchOptions, onStatsUpdate, onToast]
  );

  useEffect(() => {
    void fetchTournaments();
  }, [fetchTournaments]);

  // Auto-open pre-filled Create Tournament Modal when triggered from AI Tournament Recommender
  useEffect(() => {
    if (!prefillRecommendation) return;
    const base = createEmptyTournamentForm(
      prefillRecommendation.branch_id ?? defaultBranchId
    );
    const ebDeadline = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
    setEditingTournament(null);
    setSlugLocked(false);
    setSponsorInput('');
    setSponsorTierInput('');
    setForm({
      ...base,
      title: prefillRecommendation.title,
      subtitle: prefillRecommendation.rationale || base.subtitle,
      slug: slugifyVietnamese(prefillRecommendation.title),
      event_type: 'TOURNAMENT',
      sport_type: prefillRecommendation.sport_type || base.sport_type,
      branch_id: prefillRecommendation.branch_id ?? defaultBranchId,
      format: prefillRecommendation.format || 'KNOCKOUT',
      prize_pool_text: prefillRecommendation.prize_pool_text || base.prize_pool_text,
      entry_fee: prefillRecommendation.entry_fee ?? base.entry_fee,
      early_bird_fee:
        prefillRecommendation.early_bird_fee !== undefined &&
        prefillRecommendation.early_bird_fee !== null
          ? String(prefillRecommendation.early_bird_fee)
          : '',
      early_bird_deadline:
        prefillRecommendation.early_bird_fee !== undefined &&
        prefillRecommendation.early_bird_fee !== null
          ? toDatetimeLocalValue(ebDeadline)
          : '',
      min_participants: prefillRecommendation.min_participants || base.min_participants,
      max_participants: prefillRecommendation.max_participants || base.max_participants,
      team_size: prefillRecommendation.team_size || base.team_size,
      status: 'REGISTRATION_OPEN',
    });
    setEditorOpen(true);
    onConsumePrefill?.();
  }, [prefillRecommendation, defaultBranchId, onConsumePrefill]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editorOpen && !savingForm) setEditorOpen(false);
        if (regModalTournament) setRegModalTournament(null);
        if (cancelTarget && !cancelling) {
          setCancelTarget(null);
          setCancelSummary(null);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editorOpen, savingForm, regModalTournament, cancelTarget, cancelling]);

  const lowRegTournaments = useMemo(
    () => tournaments.filter((t) => t.low_registration_alert),
    [tournaments]
  );

  const refundPendingTournaments = useMemo(
    () => tournaments.filter((t) => t.bank_refund_pending_count > 0),
    [tournaments]
  );

  const filteredTournaments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tournaments.filter((t) => {
      if (statusFilter !== 'ALL' && t.status !== statusFilter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q) ||
        t.sport_type.toLowerCase().includes(q) ||
        t.branch_name.toLowerCase().includes(q) ||
        (t.linked_campaign_code || '').toLowerCase().includes(q)
      );
    });
  }, [tournaments, statusFilter, searchQuery]);

  const totalConfirmedTeams = useMemo(
    () => tournaments.reduce((sum, t) => sum + t.confirmed_count, 0),
    [tournaments]
  );
  const openCount = useMemo(
    () => tournaments.filter((t) => t.status === 'REGISTRATION_OPEN').length,
    [tournaments]
  );
  const totalRefundPending = useMemo(
    () => tournaments.reduce((sum, t) => sum + t.bank_refund_pending_count, 0),
    [tournaments]
  );

  const handleCopy = (text: string, label = 'mã') => {
    if (!text) return;
    navigator.clipboard?.writeText(text);
    setCopiedText(text);
    onToast('success', `Đã sao chép ${label}: ${text}`);
    window.setTimeout(() => setCopiedText(null), 1800);
  };

  // Open Create Modal
  const handleOpenCreate = () => {
    setEditingTournament(null);
    setSlugLocked(false);
    setSponsorInput('');
    setSponsorTierInput('');
    setForm(createEmptyTournamentForm(defaultBranchId));
    setEditorOpen(true);
  };

  // Open Edit Modal
  const handleOpenEdit = (t: AdminTournament) => {
    setEditingTournament(t);
    setSlugLocked(true);
    setSponsorInput('');
    setSponsorTierInput('');
    setForm(tournamentToFormState(t));
    setEditorOpen(true);
  };

  // Add Court Block Row
  const handleAddCourtBlock = () => {
    const defaultCourtId = courtsForSelectedBranch[0]?.id ?? 1;
    const defaultDate = form.event_start_at
      ? form.event_start_at.slice(0, 10)
      : new Date().toISOString().slice(0, 10);
    setForm((prev) => ({
      ...prev,
      court_blocks: [
        ...prev.court_blocks,
        {
          court_id: defaultCourtId,
          block_date: defaultDate,
          start_time: '08:00',
          end_time: '12:00',
          notes: `Phục vụ ${prev.title || 'Giải đấu'}`,
        },
      ],
    }));
  };

  const handleUpdateCourtBlock = (
    idx: number,
    patch: Partial<TournamentCourtBlock>
  ) => {
    setForm((prev) => ({
      ...prev,
      court_blocks: prev.court_blocks.map((b, i) => (i === idx ? { ...b, ...patch } : b)),
    }));
  };

  const handleRemoveCourtBlock = (idx: number) => {
    setForm((prev) => ({
      ...prev,
      court_blocks: prev.court_blocks.filter((_, i) => i !== idx),
    }));
  };

  const handleAddSponsor = () => {
    const name = sponsorInput.trim();
    if (!name) return;
    setForm((prev) => ({
      ...prev,
      sponsors: [
        ...prev.sponsors,
        { name, tier: sponsorTierInput.trim() || undefined },
      ],
    }));
    setSponsorInput('');
    setSponsorTierInput('');
  };

  // Save Create / Edit Tournament
  const handleSaveTournament = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) {
      onToast('error', 'Vui lòng nhập Tên giải đấu / sự kiện.');
      return;
    }
    const cleanSlug = (form.slug.trim() || slugifyVietnamese(form.title)).trim();
    if (!cleanSlug) {
      onToast('error', 'Vui lòng nhập đường dẫn slug hợp lệ.');
      return;
    }
    if (!form.registration_open_at || !form.registration_deadline || !form.event_start_at || !form.event_end_at) {
      onToast('error', 'Vui lòng điền đủ thời gian mở đăng ký, hạn đăng ký và thời gian diễn ra sự kiện.');
      return;
    }

    setSavingForm(true);
    try {
      const payload = {
        title: form.title.trim(),
        subtitle: form.subtitle.trim() || null,
        slug: cleanSlug,
        event_type: form.event_type,
        sport_type: form.sport_type,
        branch_id: Number(form.branch_id),
        format: form.format,
        prize_pool_text: form.prize_pool_text.trim() || null,
        entry_fee: Math.max(0, Number(form.entry_fee) || 0),
        early_bird_fee:
          form.early_bird_fee.trim() !== '' ? Math.max(0, Number(form.early_bird_fee)) : null,
        early_bird_deadline: form.early_bird_deadline
          ? normalizeIsoForApi(form.early_bird_deadline)
          : null,
        min_participants: Math.max(2, Number(form.min_participants) || 4),
        max_participants: Math.max(
          Math.max(2, Number(form.min_participants) || 4),
          Number(form.max_participants) || 16
        ),
        team_size: Math.max(1, Number(form.team_size) || 1),
        vip_early_access_hours: Math.max(0, Math.min(168, Math.round(Number(form.vip_early_access_hours) || 0))),
        teaser_start_at: form.teaser_start_at ? normalizeIsoForApi(form.teaser_start_at) : null,
        registration_open_at: normalizeIsoForApi(form.registration_open_at),
        registration_deadline: normalizeIsoForApi(form.registration_deadline),
        event_start_at: normalizeIsoForApi(form.event_start_at),
        event_end_at: normalizeIsoForApi(form.event_end_at),
        rules_markdown: form.rules_markdown.trim() || null,
        schedule_summary: form.schedule_summary.trim() || null,
        sponsors: form.sponsors,
        sponsors_json: JSON.stringify(form.sponsors),
        status: form.status,
        court_blocks: form.court_blocks
          .filter((b) => Number(b.court_id) > 0 && b.block_date && b.start_time && b.end_time)
          .map((b) => ({
            court_id: Number(b.court_id),
            block_date: b.block_date,
            start_time: b.start_time,
            end_time: b.end_time,
            notes: b.notes?.trim() || null,
          })),
      };

      const res = editingTournament
        ? await apiClient.put(`/api/admin/tournaments/${editingTournament.id}`, payload, {
            headers: getAdminAuthHeaders(),
            timeout: 20000,
          })
        : await apiClient.post('/api/admin/tournaments', payload, {
            headers: getAdminAuthHeaders(),
            timeout: 20000,
          });

      const data = (res.data || {}) as Record<string, unknown>;
      const rawWarnings =
        data.booking_overlap_warnings ??
        data.bookingOverlapWarnings ??
        data.warnings ??
        data.overlap_warnings ??
        data.overlapWarnings ??
        data.overlapping_bookings ??
        data.overlappingBookings ??
        [];
      if (Array.isArray(rawWarnings) && rawWarnings.length > 0) {
        const formatted = rawWarnings.map((w: unknown) => {
          if (typeof w === 'string') return w;
          if (w && typeof w === 'object') {
            const o = w as Record<string, unknown>;
            if (o.message) return String(o.message);
            return `Sân #${o.court_id ?? o.field_id ?? '?'} ngày ${o.block_date ?? o.booking_date ?? ''} (${o.start_time ?? ''}-${o.end_time ?? ''}) đang trùng đơn #${o.booking_id ?? o.booking_code ?? ''}`;
          }
          return String(w);
        });
        setOverlapWarnings(formatted);
        onToast(
          'info',
          `Đã lưu giải đấu, lưu ý có ${formatted.length} cảnh báo trùng lịch đặt sân vãng lai!`
        );
      } else {
        onToast(
          'success',
          editingTournament
            ? `Đã cập nhật giải đấu "${form.title}" & đồng bộ khung sân giữ chỗ!`
            : `Đã tạo giải đấu mới "${form.title}" (/events/${cleanSlug})!`
        );
      }

      setEditorOpen(false);
      await fetchTournaments(true);
    } catch (err) {
      onToast('error', extractApiError(err, 'Không thể lưu thông tin giải đấu.'));
    } finally {
      setSavingForm(false);
    }
  };

  // 1-Click Generate AI Campaign (NORMAL or LAST_CALL)
  const handleGenerateAiCampaign = async (
    tournament: AdminTournament,
    mode: 'NORMAL' | 'LAST_CALL',
    autoApprove: boolean
  ) => {
    if (mode === 'LAST_CALL') {
      setLastCallLoadingId(tournament.id);
    } else {
      setGeneratingId(tournament.id);
    }

    try {
      const res = await apiClient.post(
        `/api/admin/tournaments/${tournament.id}/generate-ai-campaign`,
        { mode, auto_approve: autoApprove },
        {
          headers: getAdminAuthHeaders(),
          timeout: 90000,
        }
      );
      const data = (res.data || {}) as Record<string, unknown>;
      const campCode = String(
        data.campaign_code ??
          data.campaignCode ??
          data.linked_campaign_code ??
          (data.campaign as Record<string, unknown> | undefined)?.campaign_code ??
          ''
      );

      await fetchTournaments(true);

      if (mode === 'LAST_CALL') {
        onToast(
          'success',
          `⚡ Đã kích hoạt Chiến dịch LAST CALL (Priority 99 • Top Ticker + Popup + Hero) cho "${tournament.title}"${campCode ? ` (${campCode})` : ''}!`
        );
        if (campCode) {
          setLastGeneratedBanner({
            tournamentTitle: tournament.title,
            campaignCode: campCode,
            mode: 'LAST_CALL',
          });
        }
      } else {
        onToast(
          'success',
          `✨ Đã tạo Banner & Chiến dịch AI${campCode ? ` (${campCode})` : ''} cho "${tournament.title}" — đang mở trong AI Marketing Studio!`
        );
        if (campCode) {
          setLastGeneratedBanner({
            tournamentTitle: tournament.title,
            campaignCode: campCode,
            mode: 'NORMAL',
          });
          onJumpToStudioCampaign?.(campCode);
        }
      }
    } catch (err) {
      onToast(
        'error',
        extractApiError(
          err,
          'Không thể tạo Banner & Chiến dịch AI cho giải đấu lúc này.'
        )
      );
    } finally {
      setGeneratingId(null);
      setLastCallLoadingId(null);
    }
  };

  // Registrations Drawer Loader
  const handleOpenRegistrations = async (tournament: AdminTournament) => {
    setRegModalTournament(tournament);
    setLoadingRegs(true);
    try {
      const res = await apiClient.get(`/api/admin/tournaments/${tournament.id}/registrations`, {
        headers: getAdminAuthHeaders(),
        timeout: 15000,
      });
      const rawList = Array.isArray(res.data)
        ? res.data
        : Array.isArray(res.data?.registrations)
          ? res.data.registrations
          : Array.isArray(res.data?.data)
            ? res.data.data
            : [];
      setRegistrations(
        rawList.map((r: Record<string, unknown>) => normalizeTournamentRegistration(r))
      );
    } catch (err) {
      onToast('error', extractApiError(err, 'Không thể tải danh sách đội đăng ký.'));
      setRegistrations([]);
    } finally {
      setLoadingRegs(false);
    }
  };

  // Export Registrations CSV
  const handleExportRegistrationsCsv = async () => {
    if (!regModalTournament) return;
    setExportingCsv(true);
    try {
      const res = await apiClient.get(
        `/api/admin/tournaments/${regModalTournament.id}/registrations/export-csv`,
        {
          headers: getAdminAuthHeaders(),
          responseType: 'blob',
          timeout: 20000,
        }
      );
      const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `SPORTY_registrations_${regModalTournament.slug || regModalTournament.id}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      onToast('success', `Đã xuất file CSV danh sách đội "${regModalTournament.title}"!`);
    } catch (err) {
      onToast('error', extractApiError(err, 'Không thể xuất file CSV danh sách đăng ký.'));
    } finally {
      setExportingCsv(false);
    }
  };

  // Confirm Bank Refund Settled
  const handleSettleBankRefund = async (reg: AdminTournamentRegistration) => {
    if (!regModalTournament) return;
    setSettlingRegId(reg.id);
    try {
      await apiClient.patch(
        `/api/admin/tournaments/registrations/${reg.id}/refund-settled`,
        {},
        {
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        }
      );
      setRegistrations((prev) =>
        prev.map((r) => (r.id === reg.id ? { ...r, payment_status: 'BANK_REFUNDED' } : r))
      );
      onToast(
        'success',
        `Đã xác nhận hoàn tiền ngân hàng cho đội "${reg.team_name}" (${reg.registration_code})!`
      );
      void fetchTournaments(true);
    } catch (err) {
      onToast('error', extractApiError(err, 'Không thể cập nhật trạng thái hoàn tiền ngân hàng.'));
    } finally {
      setSettlingRegId(null);
    }
  };

  // Cancel Tournament (0ms Court Unlock + Bulk 105% Credit)
  const handleConfirmCancelTournament = async () => {
    if (!cancelTarget) return;
    if (!cancelReason.trim()) {
      onToast('error', 'Vui lòng nhập lý do hủy giải đấu.');
      return;
    }

    setCancelling(true);
    try {
      const res = await apiClient.post(
        `/api/admin/tournaments/${cancelTarget.id}/cancel`,
        { cancel_reason: cancelReason.trim(), reason: cancelReason.trim() },
        {
          headers: getAdminAuthHeaders(),
          timeout: 25000,
        }
      );
      const data = (res.data || {}) as Record<string, unknown>;
      const rawCredits =
        data.issued_credits ??
        data.issuedCredits ??
        data.credited_registrations ??
        data.creditedRegistrations ??
        [];
      const creditedTeams = Array.isArray(rawCredits)
        ? rawCredits.map((c: Record<string, unknown>) => ({
            registration_code: String(c.registration_code ?? c.registrationCode ?? ''),
            team_name: String(c.team_name ?? c.teamName ?? 'Đội tham dự'),
            credit_code: String(
              c.issued_credit_code ?? c.issuedCreditCode ?? c.credit_code ?? c.creditCode ?? ''
            ),
            credit_amount:
              c.credit_amount !== undefined || c.fixed_discount_amount !== undefined
                ? Number(c.credit_amount ?? c.fixed_discount_amount)
                : undefined,
          }))
        : [];

      setCancelSummary({
        tournamentTitle: cancelTarget.title,
        unlockedCourtBlocks: Number(
          data.unlocked_courts_count ??
            data.unlockedCourtsCount ??
            data.unlocked_court_blocks ??
            data.unlockedCourtBlocks ??
            cancelTarget.court_blocks.length
        ),
        creditedTeams,
        cancelledHolds: Number(
          data.cancelled_holds_count ??
            data.cancelledHoldsCount ??
            data.cancelled_holds ??
            data.cancelledHolds ??
            0
        ),
      });

      onToast(
        'success',
        `Đã hủy giải "${cancelTarget.title}" — mở khóa sân 0ms & cấp ${creditedTeams.length} mã tín dụng đặt sân 105%!`
      );
      await fetchTournaments(true);
    } catch (err) {
      onToast('error', extractApiError(err, 'Không thể hủy giải đấu lúc này.'));
    } finally {
      setCancelling(false);
    }
  };

  const renderRegStatusBadge = (st: AdminTournamentRegistration['status']) => {
    const map: Record<string, string> = {
      CONFIRMED: 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300',
      PENDING_PAYMENT: 'bg-amber-500/15 border-amber-500/45 text-amber-300',
      WAITLIST: 'bg-cyan-500/15 border-cyan-500/45 text-cyan-200',
      OVERBOOKED_CREDITED: 'bg-orange-500/15 border-orange-500/45 text-orange-200',
      CANCELLED: 'bg-rose-500/15 border-rose-500/45 text-rose-300',
    };
    const labels: Record<string, string> = {
      CONFIRMED: 'Đã xác nhận',
      PENDING_PAYMENT: 'Giữ chỗ 10p',
      WAITLIST: 'Danh sách chờ',
      OVERBOOKED_CREDITED: 'Quá chỗ (Credit 105%)',
      CANCELLED: 'Đã hủy',
    };
    return (
      <span
        className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold whitespace-nowrap ${
          map[st] || 'bg-slate-800 border-slate-700 text-slate-300'
        }`}
      >
        {labels[st] || st}
      </span>
    );
  };

  const renderPayStatusBadge = (ps: AdminTournamentRegistration['payment_status']) => {
    const map: Record<string, string> = {
      PAID: 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300',
      FREE: 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200',
      UNPAID: 'bg-slate-800 border-slate-700 text-slate-300',
      CREDITED_105: 'bg-amber-500/15 border-amber-500/45 text-amber-200',
      BANK_REFUND_PENDING: 'bg-rose-500/20 border-rose-500/60 text-rose-200 animate-pulse',
      BANK_REFUNDED: 'bg-indigo-500/15 border-indigo-400/45 text-indigo-200',
    };
    const labels: Record<string, string> = {
      PAID: 'Đã thanh toán',
      FREE: 'Miễn phí',
      UNPAID: 'Chưa thanh toán',
      CREDITED_105: 'Đã cấp Credit 105%',
      BANK_REFUND_PENDING: 'Chờ hoàn tiền NH',
      BANK_REFUNDED: 'Đã hoàn tiền NH',
    };
    return (
      <span
        className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold whitespace-nowrap ${
          map[ps] || 'bg-slate-800 border-slate-700 text-slate-300'
        }`}
      >
        {labels[ps] || ps}
      </span>
    );
  };

  return (
    <div className="space-y-5">
      {/* RED 48H LOW-REGISTRATION ALERT BANNER */}
      {lowRegTournaments.length > 0 && (
        <div className="rounded-2xl bg-gradient-to-r from-rose-950/90 via-rose-900/50 to-amber-950/75 border border-rose-500/60 p-4 shadow-[0_0_28px_rgba(244,63,94,0.22)] space-y-3">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-xl bg-rose-500/25 border border-rose-400/50 text-rose-200 shrink-0 animate-pulse">
              <ShieldAlert size={18} />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold text-rose-100">
                🚨 CẢNH BÁO 48H THIẾU ĐỘI ĐĂNG KÝ ({lowRegTournaments.length} giải đấu)
              </h3>
              <p className="text-xs text-rose-200/85 mt-0.5">
                Các giải dưới đây còn ≤ 48 giờ tới hạn chốt sổ nhưng chưa đạt số đội tối thiểu. Kích hoạt ngay chiến dịch Last Call (Priority 99 • Top Ticker + Popup + Hero + Matchmaking) để lấp đầy suất!
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {lowRegTournaments.map((t) => {
              const deadlineMs = t.registration_deadline
                ? new Date(t.registration_deadline).getTime()
                : NaN;
              const hoursLeft = !Number.isNaN(deadlineMs)
                ? Math.max(1, Math.round((deadlineMs - Date.now()) / (1000 * 60 * 60)))
                : null;
              const isLoadingLC = lastCallLoadingId === t.id;

              return (
                <div
                  key={t.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl bg-[#090d16]/80 border border-rose-500/40"
                >
                  <div className="min-w-0">
                    <div className="text-xs sm:text-[13px] font-extrabold text-white truncate">
                      {t.title}{' '}
                      <span className="font-mono text-[11px] font-semibold text-cyan-300">
                        ({t.sport_type} • {t.branch_name})
                      </span>
                    </div>
                    <div className="text-[11.5px] font-bold text-rose-300 mt-0.5">
                      Mới chốt {t.confirmed_count}/{t.min_participants} đội tối thiểu (tối đa{' '}
                      {t.max_participants} đội)
                      {hoursLeft !== null ? ` — còn ${hoursLeft} giờ trước hạn đăng ký` : ''}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={isLoadingLC}
                    onClick={() => void handleGenerateAiCampaign(t, 'LAST_CALL', true)}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-rose-500 via-orange-500 to-amber-500 hover:from-rose-400 hover:to-amber-400 text-slate-950 font-extrabold text-xs shadow-lg disabled:opacity-50 whitespace-nowrap cursor-pointer shrink-0"
                  >
                    {isLoadingLC ? (
                      <Loader2 size={14} className="animate-spin text-slate-950" />
                    ) : (
                      <Zap size={14} className="fill-slate-950 text-slate-950" />
                    )}
                    <span>
                      {isLoadingLC
                        ? 'Đang kích hoạt Last Call...'
                        : '⚡ 1-Click Đẩy Chiến Dịch Last Call'}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Bank Refund Pending Alert Strip */}
      {refundPendingTournaments.length > 0 && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/45 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-amber-200">
            <Banknote size={16} className="text-amber-400 shrink-0" />
            <span>
              Đang có <strong className="text-amber-100">{totalRefundPending}</strong> yêu cầu hoàn tiền ngân hàng cần Admin đối soát &amp; xác nhận.
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {refundPendingTournaments.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => void handleOpenRegistrations(t)}
                className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-[11px] font-bold text-amber-100 cursor-pointer"
              >
                Mở {t.title} ({t.bank_refund_pending_count})
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Retail Booking Overlap Warnings (from Create/Edit court_blocks) */}
      {overlapWarnings.length > 0 && (
        <div className="rounded-xl bg-amber-950/70 border border-amber-500/55 p-3.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
              <AlertTriangle size={14} />
              <span>Cảnh báo trùng lịch đặt sân vãng lai khi khóa cụm sân Giải đấu:</span>
            </span>
            <button
              type="button"
              onClick={() => setOverlapWarnings([])}
              className="p-1 rounded hover:bg-white/10 text-amber-200 cursor-pointer"
            >
              <X size={13} />
            </button>
          </div>
          <ul className="list-disc pl-5 text-[11.5px] text-amber-100 space-y-0.5">
            {overlapWarnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Quick Jump Banner right after generating AI campaign */}
      {lastGeneratedBanner && onJumpToStudioCampaign && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/45 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-emerald-200 flex items-center gap-2">
            <Sparkles size={14} className="text-emerald-400 shrink-0" />
            <span>
              Chiến dịch <strong className="font-mono text-emerald-300">{lastGeneratedBanner.campaignCode}</strong> ({lastGeneratedBanner.mode}) cho{' '}
              <strong>{lastGeneratedBanner.tournamentTitle}</strong> đã sẵn sàng trong AI Marketing Studio.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onJumpToStudioCampaign(lastGeneratedBanner.campaignCode)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs cursor-pointer"
            >
              <span>Mở trong AI Marketing Studio</span>
              <ExternalLink size={12} />
            </button>
            <button
              type="button"
              onClick={() => setLastGeneratedBanner(null)}
              className="p-1 rounded hover:bg-white/10 text-slate-400 cursor-pointer"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-[#0f172a]/75 border border-slate-800/80 p-3.5">
          <div className="text-[11px] font-semibold text-[#94a3b8]">Tổng Giải đấu &amp; Sự kiện</div>
          <div className="text-xl font-mono font-black text-[#f8fafc] mt-1">{tournaments.length}</div>
        </div>
        <div className="rounded-2xl bg-[#0f172a]/75 border border-emerald-500/30 p-3.5">
          <div className="text-[11px] font-semibold text-emerald-300">Đang mở đăng ký</div>
          <div className="text-xl font-mono font-black text-emerald-300 mt-1">{openCount}</div>
        </div>
        <div className="rounded-2xl bg-[#0f172a]/75 border border-cyan-500/30 p-3.5">
          <div className="text-[11px] font-semibold text-cyan-300">Tổng đội đã chốt (PAID/FREE)</div>
          <div className="text-xl font-mono font-black text-cyan-200 mt-1">{totalConfirmedTeams}</div>
        </div>
        <div
          className={`rounded-2xl bg-[#0f172a]/75 border p-3.5 ${
            lowRegTournaments.length > 0 || totalRefundPending > 0
              ? 'border-rose-500/50 bg-rose-950/20'
              : 'border-slate-800/80'
          }`}
        >
          <div className="text-[11px] font-semibold text-amber-300">Cảnh báo 48h / Hoàn tiền NH</div>
          <div className="text-xl font-mono font-black text-rose-300 mt-1">
            {lowRegTournaments.length} <span className="text-slate-600">/</span> {totalRefundPending}
          </div>
        </div>
      </div>

      {/* Main Card: Toolbar + Tournament List */}
      <section className="bg-[#0f172a]/75 backdrop-blur-md border border-slate-800/80 rounded-2xl p-4 md:p-5 shadow-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-400 shrink-0">
              <Trophy size={17} />
            </div>
            <div>
              <h2 className="text-sm sm:text-[15px] font-extrabold text-[#f8fafc]">
                Quản Lý Giải Đấu, Sự Kiện &amp; Khóa Cụm Sân Thi Đấu (Dynamic 0ms Block)
              </h2>
              <p className="text-[11px] text-[#94a3b8] mt-0.5">
                Tạo giải đấu, khóa cụm sân theo khung giờ, theo dõi đăng ký VietQR thời gian thực, đẩy chiến dịch AI 1-click &amp; xử lý hoàn tín dụng 105%.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void fetchTournaments()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw size={13} className={`text-cyan-400 ${loading ? 'animate-spin' : ''}`} />
              <span>Làm mới</span>
            </button>

            <button
              type="button"
              onClick={handleOpenCreate}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-extrabold text-xs shadow-[0_0_20px_rgba(16,185,129,0.35)] cursor-pointer"
            >
              <Plus size={15} className="text-slate-950" />
              <span>Tạo Giải Đấu / Sự Kiện Mới</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['ALL', 'Tất cả'],
                ['REGISTRATION_OPEN', 'Đang mở ĐK'],
                ['UPCOMING', 'Sắp mở'],
                ['FULL', 'Đã đủ đội'],
                ['DRAFT', 'Nháp'],
                ['ONGOING', 'Đang đấu'],
                ['COMPLETED', 'Kết thúc'],
                ['CANCELLED', 'Đã hủy'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                  statusFilter === val
                    ? 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200'
                    : 'bg-[#090d16]/80 border-slate-800 text-[#94a3b8] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[230px]">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm tên giải, slug, môn, chi nhánh..."
              className="w-full rounded-xl bg-[#090d16]/90 border border-slate-700/90 focus:border-cyan-400 pl-8 pr-3 py-1.5 text-xs text-[#f8fafc] placeholder:text-slate-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Tournament List */}
        {loading && tournaments.length === 0 ? (
          <div className="py-12 flex flex-col items-center justify-center gap-2 text-[#94a3b8]">
            <Loader2 size={24} className="animate-spin text-emerald-400" />
            <span className="text-xs">Đang tải danh sách giải đấu từ Booking Service...</span>
          </div>
        ) : filteredTournaments.length === 0 ? (
          <div className="py-12 rounded-xl bg-[#090d16]/70 border border-slate-800 text-center space-y-2">
            <Trophy size={26} className="mx-auto text-slate-500" />
            <div className="text-sm font-bold text-slate-200">
              Chưa có giải đấu / sự kiện nào phù hợp bộ lọc
            </div>
            <p className="text-xs text-[#94a3b8]">
              Bấm &quot;+ Tạo Giải Đấu / Sự Kiện Mới&quot; để khởi tạo giải đầu tiên, khóa cụm sân &amp; liên kết AI Marketing.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredTournaments.map((t) => {
              const evMeta = TOURNAMENT_EVENT_TYPE_META[t.event_type] || TOURNAMENT_EVENT_TYPE_META.TOURNAMENT;
              const stMeta = TOURNAMENT_STATUS_META[t.status] || TOURNAMENT_STATUS_META.DRAFT;
              const pct =
                t.max_participants > 0
                  ? Math.min(100, Math.round((t.confirmed_count / t.max_participants) * 100))
                  : 0;
              const isGen = generatingId === t.id;
              const canCancel = t.status !== 'CANCELLED' && t.status !== 'COMPLETED';

              return (
                <div
                  key={t.id}
                  className={`rounded-2xl bg-[#090d16]/85 border p-4 transition-all space-y-3 ${
                    t.low_registration_alert
                      ? 'border-rose-500/55 shadow-[0_0_18px_rgba(244,63,94,0.12)]'
                      : 'border-slate-800/90 hover:border-slate-700'
                  }`}
                >
                  {/* Top row */}
                  <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1.5 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold ${evMeta.badgeClass}`}
                        >
                          <span>{evMeta.emoji}</span>
                          <span>{evMeta.label}</span>
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${stMeta.badgeClass}`}
                        >
                          {stMeta.dotClass && (
                            <span className={`w-1.5 h-1.5 rounded-full ${stMeta.dotClass}`} />
                          )}
                          <span>{stMeta.label}</span>
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/30 text-[10px] font-bold text-cyan-200">
                          {t.sport_type}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-[10px] font-semibold text-slate-300">
                          {TOURNAMENT_FORMAT_LABELS[t.format] || t.format} • {t.team_size} người/đội
                        </span>
                        {t.vip_early_access_hours > 0 && (
                          <span
                            title={`Thành viên Hạng Vàng / Pro được mở cổng đăng ký sớm ${t.vip_early_access_hours} giờ trước công chúng`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-yellow-500/15 border border-yellow-400/50 text-[10px] font-extrabold text-yellow-200"
                          >
                            <Crown size={10} className="text-yellow-300 shrink-0" />
                            <span>VIP Early Access {t.vip_early_access_hours}h</span>
                          </span>
                        )}
                        {t.linked_campaign_code && (
                          <button
                            type="button"
                            onClick={() => onJumpToStudioCampaign?.(t.linked_campaign_code!)}
                            title="Mở chiến dịch AI này trong Studio"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 font-mono text-[10px] font-bold text-emerald-300 cursor-pointer"
                          >
                            <Sparkles size={10} />
                            <span>{t.linked_campaign_code}</span>
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-baseline gap-2">
                        <h3 className="text-sm sm:text-[15px] font-extrabold text-[#f8fafc] leading-snug">
                          {t.title}
                        </h3>
                        <span className="font-mono text-[11px] text-cyan-300/90">
                          /events/{t.slug}
                        </span>
                      </div>

                      {t.subtitle && (
                        <p className="text-xs text-[#94a3b8] line-clamp-2">{t.subtitle}</p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-300 pt-0.5">
                        <span className="inline-flex items-center gap-1">
                          <MapPin size={12} className="text-emerald-400 shrink-0" />
                          <span>{t.branch_name}</span>
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono text-cyan-200">
                          <Calendar size={12} className="text-cyan-400 shrink-0" />
                          <span>
                            Hạn ĐK: {formatTimestampVN(t.registration_deadline)}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono text-slate-300">
                          <Clock size={12} className="text-amber-400 shrink-0" />
                          <span>
                            Thi đấu: {formatTimestampVN(t.event_start_at)}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1 text-amber-200 font-semibold">
                          <span>🏟️ Khóa {t.court_blocks.length} khung sân</span>
                        </span>
                      </div>
                    </div>

                    {/* Right Metrics: Prize, Entry Fee, Progress Bar */}
                    <div className="xl:w-[310px] shrink-0 rounded-xl bg-slate-900/75 border border-slate-800 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-[#94a3b8]">Lệ phí:</span>
                        <div className="flex items-center gap-1.5 font-mono font-bold">
                          {t.is_early_bird_active && t.early_bird_fee !== null ? (
                            <>
                              <span className="line-through text-[10.5px] text-slate-500">
                                {formatVnd(t.entry_fee)}
                              </span>
                              <span className="text-emerald-300">
                                {t.early_bird_fee === 0 ? 'Miễn phí' : formatVnd(t.early_bird_fee)}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/45 text-[9.5px] font-sans font-extrabold text-amber-200">
                                Early Bird
                              </span>
                            </>
                          ) : (
                            <span className="text-emerald-300">
                              {t.entry_fee === 0 ? 'Miễn phí' : formatVnd(t.entry_fee)}
                            </span>
                          )}
                        </div>
                      </div>

                      {t.prize_pool_text && (
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-[#94a3b8] shrink-0">Giải thưởng:</span>
                          <span className="font-bold text-amber-300 truncate" title={t.prize_pool_text}>
                            🏆 {t.prize_pool_text}
                          </span>
                        </div>
                      )}

                      {/* Progress bar */}
                      <div className="space-y-1 pt-0.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-bold text-white">
                            Đã chốt{' '}
                            <span className="font-mono text-emerald-300">
                              {t.confirmed_count}/{t.max_participants}
                            </span>{' '}
                            đội
                          </span>
                          <span className="font-mono text-[10.5px] text-cyan-300">
                            {t.holding_count > 0
                              ? `+${t.holding_count} giữ chỗ 10p`
                              : `Còn ${t.remaining_slots} suất`}
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${
                              t.low_registration_alert
                                ? 'bg-gradient-to-r from-rose-500 to-amber-400'
                                : pct >= 100
                                  ? 'bg-cyan-400'
                                  : pct >= 75
                                    ? 'bg-gradient-to-r from-amber-400 to-emerald-400'
                                    : 'bg-gradient-to-r from-emerald-500 to-cyan-400'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {t.status === 'CANCELLED' && t.cancel_reason && (
                    <div className="px-3 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/35 text-[11px] text-rose-200">
                      <strong>Lý do hủy giải:</strong> {t.cancel_reason}
                    </div>
                  )}

                  {/* Action Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-800/80">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isGen || t.status === 'CANCELLED'}
                        onClick={() => void handleGenerateAiCampaign(t, 'NORMAL', false)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/45 text-xs font-extrabold text-emerald-200 disabled:opacity-40 cursor-pointer"
                      >
                        {isGen ? (
                          <Loader2 size={13} className="animate-spin text-emerald-300" />
                        ) : (
                          <Sparkles size={13} className="text-emerald-300" />
                        )}
                        <span>
                          {isGen
                            ? 'Đang tạo Banner & AI...'
                            : '✨ Tạo Banner & Chiến dịch AI'}
                        </span>
                      </button>

                      {onOpenEventDripForTournament && (
                        <button
                          type="button"
                          disabled={t.status === 'CANCELLED'}
                          onClick={() => onOpenEventDripForTournament(t)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-xs font-extrabold text-amber-200 disabled:opacity-40 cursor-pointer"
                        >
                          <Rocket size={13} className="text-amber-300" />
                          <span>🚀 Chuỗi 3 Chặng (T-14/T-7/T-2)</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleOpenRegistrations(t)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-xs font-bold text-cyan-200 cursor-pointer"
                      >
                        <Users size={13} className="text-cyan-300" />
                        <span>👥 Đội đăng ký ({t.confirmed_count})</span>
                        {t.bank_refund_pending_count > 0 && (
                          <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white font-mono text-[9.5px] font-black">
                            {t.bank_refund_pending_count} hoàn NH
                          </span>
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(t)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
                      >
                        <Edit3 size={12} className="text-cyan-400" />
                        <span>Sửa</span>
                      </button>

                      <button
                        type="button"
                        disabled={!canCancel}
                        onClick={() => {
                          setCancelTarget(t);
                          setCancelReason('');
                          setCancelSummary(null);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-xs font-bold text-rose-200 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Ban size={12} className="text-rose-400" />
                        <span>🚫 Hủy giải (Mở sân 0ms + Hoàn Credit 105%)</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* CREATE / EDIT TOURNAMENT MODAL (Portal above Admin Topbar) */}
      {editorOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4"
            style={{ zIndex: 1200 }}
            onClick={(e) => {
              if (e.target === e.currentTarget && !savingForm) setEditorOpen(false);
            }}
          >
          <form
            onSubmit={handleSaveTournament}
            className="w-full max-w-4xl max-h-[92vh] bg-[#0f172a] border border-slate-700/90 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-b border-slate-800 bg-[#090d16]/90 shrink-0">
              <div className="flex items-center gap-2">
                <Trophy size={17} className="text-amber-400" />
                <h3 className="text-sm font-extrabold text-white">
                  {editingTournament
                    ? `Chỉnh sửa Giải đấu — ${editingTournament.title}`
                    : 'Tạo Giải Đấu / Sự Kiện Mới'}
                </h3>
              </div>
              <button
                type="button"
                disabled={savingForm}
                onClick={() => setEditorOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X size={15} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* Section 1: Core info */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-7">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Tên giải đấu / sự kiện *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.title}
                    onChange={(e) => {
                      const nextTitle = e.target.value;
                      setForm((prev) => ({
                        ...prev,
                        title: nextTitle,
                        slug: slugLocked ? prev.slug : slugifyVietnamese(nextTitle),
                      }));
                    }}
                    placeholder="VD: Giải Bóng Đá Phủi SPORTY Cup Mùa Hè 2026"
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 focus:border-emerald-400 px-3 py-2 text-xs text-white focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-5">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Đường dẫn Slug (/events/...) *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.slug}
                    onChange={(e) => {
                      setSlugLocked(true);
                      setForm((prev) => ({ ...prev, slug: slugifyVietnamese(e.target.value) }));
                    }}
                    placeholder="sporty-cup-mua-he-2026"
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 focus:border-cyan-400 px-3 py-2 font-mono text-xs text-cyan-300 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-12">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Mô tả ngắn (subtitle)
                  </label>
                  <input
                    type="text"
                    value={form.subtitle}
                    onChange={(e) => setForm((prev) => ({ ...prev, subtitle: e.target.value }))}
                    placeholder="Sân chơi kết nối cộng đồng thể thao — tổng giải thưởng hấp dẫn..."
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 focus:border-emerald-400 px-3 py-2 text-xs text-white focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Loại sự kiện
                  </label>
                  <select
                    value={form.event_type}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        event_type: e.target.value as TournamentEventType,
                      }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 text-xs text-white focus:outline-none focus:border-emerald-400"
                  >
                    <option value="TOURNAMENT">🏆 Giải đấu (TOURNAMENT)</option>
                    <option value="COMPETITION">🥇 Cuộc thi (COMPETITION)</option>
                    <option value="COMMUNITY_EVENT">🎉 Sự kiện cộng đồng</option>
                  </select>
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Bộ môn thể thao
                  </label>
                  <select
                    value={form.sport_type}
                    onChange={(e) => setForm((prev) => ({ ...prev, sport_type: e.target.value }))}
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 text-xs text-white focus:outline-none focus:border-emerald-400"
                  >
                    {sportOptions.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Chi nhánh tổ chức
                  </label>
                  <select
                    value={form.branch_id}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, branch_id: Number(e.target.value) }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 text-xs text-white focus:outline-none focus:border-emerald-400"
                  >
                    {branchOptions.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Thể thức thi đấu
                  </label>
                  <select
                    value={form.format}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, format: e.target.value as TournamentFormat }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 text-xs text-white focus:outline-none focus:border-emerald-400"
                  >
                    <option value="KNOCKOUT">Loại trực tiếp (KNOCKOUT)</option>
                    <option value="ROUND_ROBIN">Vòng tròn (ROUND_ROBIN)</option>
                    <option value="LEAGUE">Giải đấu (LEAGUE)</option>
                    <option value="CHALLENGE">Thử thách (CHALLENGE)</option>
                  </select>
                </div>
              </div>

              {/* Section 2: Prize, Fees, Early Bird, Capacity, Status */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-3 border-t border-slate-800">
                <div className="sm:col-span-5">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Cơ cấu giải thưởng (prize_pool_text)
                  </label>
                  <input
                    type="text"
                    value={form.prize_pool_text}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, prize_pool_text: e.target.value }))
                    }
                    placeholder="VD: 20.000.000đ + Cúp Vô Địch"
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-3 py-2 text-xs text-amber-200 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Lệ phí tiêu chuẩn (VNĐ)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={10000}
                    value={form.entry_fee}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, entry_fee: Number(e.target.value) }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-3 py-2 font-mono text-xs text-emerald-300 focus:outline-none focus:border-emerald-400"
                  />
                </div>

                <div className="sm:col-span-4">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Trạng thái hiển thị
                  </label>
                  <select
                    value={form.status}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, status: e.target.value as TournamentStatus }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 text-xs font-bold text-white focus:outline-none focus:border-emerald-400"
                  >
                    <option value="DRAFT">DRAFT (Bản nháp nội bộ)</option>
                    <option value="UPCOMING">UPCOMING (Sắp khởi tranh / Teaser)</option>
                    <option value="REGISTRATION_OPEN">REGISTRATION_OPEN (Đang mở đăng ký)</option>
                    {editingTournament && (
                      <>
                        <option value="FULL">FULL (Đã đủ đội)</option>
                        <option value="ONGOING">ONGOING (Đang thi đấu)</option>
                        <option value="COMPLETED">COMPLETED (Đã kết thúc)</option>
                      </>
                    )}
                  </select>
                </div>

                <div className="sm:col-span-4">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Giá ưu đãi Early Bird (VNĐ — tùy chọn)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={10000}
                    value={form.early_bird_fee}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, early_bird_fee: e.target.value }))
                    }
                    placeholder="Để trống nếu không áp dụng"
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-3 py-2 font-mono text-xs text-amber-200 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div className="sm:col-span-4">
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Hạn Early Bird (early_bird_deadline)
                  </label>
                  <DateInput
                    type="datetime-local"
                    value={form.early_bird_deadline}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, early_bird_deadline: e.target.value }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 font-mono text-xs text-white [color-scheme:dark]"
                  />
                </div>

                <div className="sm:col-span-4 grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-[#94a3b8] mb-1">
                      Tối thiểu
                    </label>
                    <input
                      type="number"
                      min={2}
                      value={form.min_participants}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, min_participants: Number(e.target.value) }))
                      }
                      className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2 py-2 font-mono text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-[#94a3b8] mb-1">
                      Tối đa
                    </label>
                    <input
                      type="number"
                      min={2}
                      value={form.max_participants}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, max_participants: Number(e.target.value) }))
                      }
                      className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2 py-2 font-mono text-xs text-emerald-300"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-[#94a3b8] mb-1">
                      Người/đội
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={form.team_size}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, team_size: Number(e.target.value) }))
                      }
                      className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2 py-2 font-mono text-xs text-cyan-200"
                    />
                  </div>
                </div>
              </div>

              {/* Section 3: Timeline */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-3 border-t border-slate-800">
                <div>
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Mở Teaser sớm (teaser_start_at)
                  </label>
                  <DateInput
                    type="datetime-local"
                    value={form.teaser_start_at}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, teaser_start_at: e.target.value }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 font-mono text-xs text-white [color-scheme:dark]"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Mở đăng ký (registration_open_at) *
                  </label>
                  <DateInput
                    type="datetime-local"
                    value={form.registration_open_at}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, registration_open_at: e.target.value }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 font-mono text-xs text-white [color-scheme:dark]"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Hạn chót đăng ký (registration_deadline) *
                  </label>
                  <DateInput
                    type="datetime-local"
                    value={form.registration_deadline}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, registration_deadline: e.target.value }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 font-mono text-xs text-amber-200 [color-scheme:dark]"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Khai mạc thi đấu (event_start_at) *
                  </label>
                  <DateInput
                    type="datetime-local"
                    value={form.event_start_at}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, event_start_at: e.target.value }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 font-mono text-xs text-emerald-200 [color-scheme:dark]"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Bế mạc giải đấu (event_end_at) *
                  </label>
                  <DateInput
                    type="datetime-local"
                    value={form.event_end_at}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, event_end_at: e.target.value }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 font-mono text-xs text-emerald-200 [color-scheme:dark]"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-bold text-yellow-300 mb-1 flex items-center gap-1">
                    <Crown size={11} className="text-yellow-300 shrink-0" />
                    <span>👑 Giờ Mở Sớm VIP Vàng/Pro (giờ)</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={168}
                    value={form.vip_early_access_hours}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        vip_early_access_hours: Math.max(0, Number(e.target.value)),
                      }))
                    }
                    placeholder="24 (0 = tắt)"
                    className="w-full rounded-xl bg-[#090d16] border border-yellow-500/45 focus:border-yellow-400 px-3 py-2 font-mono text-xs font-bold text-yellow-200 focus:outline-none"
                  />
                </div>
              </div>

              {/* Section 4: Court Blocks Editor */}
              <div className="rounded-xl bg-[#090d16]/85 border border-cyan-500/35 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-extrabold text-cyan-300">
                      🏟️ Khóa Cụm Sân Phục Vụ Giải Đấu (Dynamic State Court Blocks)
                    </div>
                    <p className="text-[10.5px] text-[#94a3b8]">
                      Sân bị khóa tự động chặn khách lẻ đặt trùng khi giải đang mở/diễn ra và tự mở khóa 0ms nếu hủy giải.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddCourtBlock}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-[11px] font-extrabold text-cyan-200 cursor-pointer"
                  >
                    <Plus size={12} />
                    <span>Thêm khung sân khóa</span>
                  </button>
                </div>

                {form.court_blocks.length === 0 ? (
                  <div className="text-[11px] text-slate-500 italic py-2">
                    Chưa thêm khung giờ khóa sân nào. Bấm &quot;+ Thêm khung sân khóa&quot; để giữ cụm sân cho giải đấu.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {form.court_blocks.map((blk, idx) => (
                      <div
                        key={idx}
                        className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-2 rounded-xl bg-slate-900/90 border border-slate-800"
                      >
                        <div className="sm:col-span-4">
                          {courtsForSelectedBranch.length > 0 ? (
                            <select
                              value={blk.court_id}
                              onChange={(e) =>
                                handleUpdateCourtBlock(idx, { court_id: Number(e.target.value) })
                              }
                              className="w-full rounded-lg bg-[#090d16] border border-slate-700 px-2 py-1.5 text-[11px] text-white"
                            >
                              {courtsForSelectedBranch.map((c) => (
                                <option key={c.id} value={c.id}>
                                  #{c.id} — {c.name} {c.sport ? `(${c.sport})` : ''}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="number"
                              min={1}
                              value={blk.court_id}
                              onChange={(e) =>
                                handleUpdateCourtBlock(idx, { court_id: Number(e.target.value) })
                              }
                              placeholder="Court ID"
                              className="w-full rounded-lg bg-[#090d16] border border-slate-700 px-2 py-1.5 font-mono text-[11px] text-white"
                            />
                          )}
                        </div>
                        <div className="sm:col-span-3">
                          <DateInput
                            type="date"
                            value={blk.block_date}
                            onChange={(e) =>
                              handleUpdateCourtBlock(idx, { block_date: e.target.value })
                            }
                            className="w-full rounded-lg bg-[#090d16] border border-slate-700 px-2 py-1.5 font-mono text-[11px] text-white [color-scheme:dark]"
                          />
                        </div>
                        <div className="sm:col-span-2 flex items-center gap-1">
                          <input
                            type="time"
                            value={blk.start_time}
                            onChange={(e) =>
                              handleUpdateCourtBlock(idx, { start_time: e.target.value })
                            }
                            className="w-full rounded-lg bg-[#090d16] border border-slate-700 px-1.5 py-1.5 font-mono text-[11px] text-cyan-200 [color-scheme:dark]"
                          />
                        </div>
                        <div className="sm:col-span-2 flex items-center gap-1">
                          <input
                            type="time"
                            value={blk.end_time}
                            onChange={(e) =>
                              handleUpdateCourtBlock(idx, { end_time: e.target.value })
                            }
                            className="w-full rounded-lg bg-[#090d16] border border-slate-700 px-1.5 py-1.5 font-mono text-[11px] text-cyan-200 [color-scheme:dark]"
                          />
                        </div>
                        <div className="sm:col-span-1 flex justify-end">
                          <button
                            type="button"
                            onClick={() => handleRemoveCourtBlock(idx)}
                            aria-label="Xóa khung khóa sân"
                            className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                        <div className="sm:col-span-12">
                          <input
                            type="text"
                            value={blk.notes || ''}
                            onChange={(e) =>
                              handleUpdateCourtBlock(idx, { notes: e.target.value })
                            }
                            placeholder="Ghi chú khung khóa sân (VD: Vòng bảng bảng A-B)..."
                            className="w-full rounded-lg bg-[#090d16] border border-slate-800 px-2.5 py-1 text-[11px] text-slate-300 placeholder:text-slate-600 focus:outline-none focus:border-cyan-500"
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Section 5: Rules, Schedule & Sponsors */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-800">
                <div>
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Thể lệ chi tiết (rules_markdown)
                  </label>
                  <textarea
                    rows={4}
                    value={form.rules_markdown}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, rules_markdown: e.target.value }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 p-2.5 text-xs text-white leading-relaxed focus:outline-none focus:border-emerald-400"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-bold text-[#94a3b8] mb-1">
                    Lịch trình thi đấu tóm tắt (schedule_summary)
                  </label>
                  <textarea
                    rows={4}
                    value={form.schedule_summary}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, schedule_summary: e.target.value }))
                    }
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 p-2.5 text-xs text-white leading-relaxed focus:outline-none focus:border-emerald-400"
                  />
                </div>
              </div>

              {/* Sponsors editor */}
              <div className="space-y-2 pt-2 border-t border-slate-800">
                <label className="block text-[10.5px] font-bold text-[#94a3b8]">
                  Danh sách Nhà tài trợ / Đồng hành (sponsors)
                </label>
                {form.sponsors.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {form.sponsors.map((sp, i) => (
                      <span
                        key={`${sp.name}-${i}`}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/40 text-[11px] font-bold text-amber-200"
                      >
                        <span>
                          {sp.name}
                          {sp.tier ? ` (${sp.tier})` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              sponsors: prev.sponsors.filter((_, idx) => idx !== i),
                            }))
                          }
                          className="hover:text-white cursor-pointer"
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={sponsorInput}
                    onChange={(e) => setSponsorInput(e.target.value)}
                    placeholder="Tên nhà tài trợ (VD: RedBull VN)..."
                    className="flex-1 min-w-[160px] rounded-xl bg-[#090d16] border border-slate-700 px-3 py-1.5 text-xs text-white focus:outline-none focus:border-amber-400"
                  />
                  <input
                    type="text"
                    value={sponsorTierInput}
                    onChange={(e) => setSponsorTierInput(e.target.value)}
                    placeholder="Hạng (VD: Tài trợ Vàng)"
                    className="w-40 rounded-xl bg-[#090d16] border border-slate-700 px-3 py-1.5 text-xs text-white focus:outline-none focus:border-amber-400"
                  />
                  <button
                    type="button"
                    onClick={handleAddSponsor}
                    disabled={!sponsorInput.trim()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-amber-200 disabled:opacity-40 cursor-pointer"
                  >
                    <Plus size={13} />
                    <span>Thêm</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-800 bg-[#090d16]/90 shrink-0">
              <button
                type="button"
                disabled={savingForm}
                onClick={() => setEditorOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={savingForm}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-extrabold text-xs disabled:opacity-50 cursor-pointer"
              >
                {savingForm && <Loader2 size={14} className="animate-spin text-slate-950" />}
                <span>
                  {savingForm
                    ? 'Đang lưu...'
                    : editingTournament
                      ? 'Lưu thay đổi Giải đấu'
                      : 'Tạo Giải Đấu Mới'}
                </span>
              </button>
            </div>
          </form>
        </div>,
          document.body
        )}

      {/* REGISTRATIONS DRAWER / MODAL (Portal above Admin Topbar + Full-Width Responsive Table) */}
      {regModalTournament &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 flex justify-end bg-black/80 backdrop-blur-sm"
            style={{ zIndex: 1200 }}
            onClick={(e) => {
              if (e.target === e.currentTarget) setRegModalTournament(null);
            }}
          >
            <div className="w-full max-w-6xl bg-[#090d16] border-l border-cyan-500/35 h-full flex flex-col shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 border-b border-slate-800 bg-[#0f172a] shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                  <Users size={16} className="text-cyan-400 shrink-0" />
                  <span className="truncate">
                    Danh sách Đội đăng ký — {regModalTournament.title}
                  </span>
                </h3>
                <p className="text-[11px] font-mono text-[#94a3b8] mt-0.5">
                  Đã chốt {regModalTournament.confirmed_count}/{regModalTournament.max_participants} đội •{' '}
                  {registrations.length} hồ sơ đăng ký (Full Admin View)
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={exportingCsv}
                  onClick={() => void handleExportRegistrationsCsv()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs disabled:opacity-50 cursor-pointer"
                >
                  {exportingCsv ? (
                    <Loader2 size={13} className="animate-spin text-slate-950" />
                  ) : (
                    <Download size={13} className="text-slate-950" />
                  )}
                  <span>📥 Xuất CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRegModalTournament(null)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto p-4">
              {loadingRegs ? (
                <div className="py-12 flex flex-col items-center justify-center gap-2 text-[#94a3b8]">
                  <Loader2 size={24} className="animate-spin text-cyan-400" />
                  <span className="text-xs">Đang tải danh sách đội đăng ký...</span>
                </div>
              ) : registrations.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#94a3b8]">
                  Chưa có đội nào đăng ký giải đấu này.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#0f172a]/70">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-900 border-b border-slate-800 text-[10.5px] uppercase tracking-wider text-[#94a3b8]">
                      <tr>
                        <th className="py-2.5 px-3">Mã ĐK</th>
                        <th className="py-2.5 px-3">Đội &amp; Đội trưởng</th>
                        <th className="py-2.5 px-3">Liên hệ (Admin)</th>
                        <th className="py-2.5 px-3">Lệ phí</th>
                        <th className="py-2.5 px-3">Trạng thái ĐK</th>
                        <th className="py-2.5 px-3">Thanh toán &amp; Credit 105%</th>
                        <th className="py-2.5 px-3">Attribution</th>
                        <th className="py-2.5 px-3 text-right">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {registrations.map((reg) => {
                        const isSettling = settlingRegId === reg.id;
                        return (
                          <tr key={reg.id} className="hover:bg-white/[0.03]">
                            <td className="py-2.5 px-3 align-top font-mono text-[11px] font-bold text-cyan-300 whitespace-nowrap">
                              {reg.registration_code}
                              <div className="text-[9.5px] font-normal text-[#94a3b8] mt-0.5">
                                {formatTimestampVN(reg.created_at)}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 align-top">
                              <div className="font-bold text-white">{reg.team_name}</div>
                              <div className="text-[11px] text-slate-300">
                                Đội trưởng: {reg.captain_name}
                                {reg.elo_avg ? ` • ELO ${reg.elo_avg}` : ''}
                              </div>
                              {reg.members.length > 0 && (
                                <div className="text-[10px] text-[#94a3b8] mt-0.5 line-clamp-2">
                                  Thành viên: {reg.members.join(', ')}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 align-top whitespace-nowrap">
                              <div className="font-mono text-emerald-300 font-bold">
                                {reg.contact_phone}
                              </div>
                              {reg.contact_email && (
                                <div className="text-[10.5px] text-[#94a3b8]">
                                  {reg.contact_email}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 align-top font-mono font-bold text-amber-300 whitespace-nowrap">
                              {reg.entry_fee_charged === 0
                                ? 'Miễn phí'
                                : formatVnd(reg.entry_fee_charged)}
                            </td>
                            <td className="py-2.5 px-3 align-top whitespace-nowrap">
                              {renderRegStatusBadge(reg.status)}
                            </td>
                            <td className="py-2.5 px-3 align-top space-y-1">
                              <div>{renderPayStatusBadge(reg.payment_status)}</div>
                              {reg.issued_credit_code && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopy(reg.issued_credit_code!, 'mã Credit 105%')
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 font-mono text-[10px] font-black text-amber-200 cursor-pointer"
                                >
                                  <Tag size={9} />
                                  <span>{reg.issued_credit_code}</span>
                                  {copiedText === reg.issued_credit_code ? (
                                    <Check size={9} className="text-emerald-400" />
                                  ) : (
                                    <Copy size={9} />
                                  )}
                                </button>
                              )}
                            </td>
                            <td className="py-2.5 px-3 align-top text-[10.5px] font-mono text-slate-300">
                              {reg.attribution_campaign_code || reg.attribution_placement ? (
                                <div className="space-y-0.5">
                                  {reg.attribution_campaign_code && (
                                    <div className="text-cyan-300">
                                      {reg.attribution_campaign_code}
                                    </div>
                                  )}
                                  {reg.attribution_placement && (
                                    <div className="text-[#94a3b8]">
                                      {reg.attribution_placement}
                                      {reg.attribution_variant
                                        ? ` (${reg.attribution_variant})`
                                        : ''}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="text-slate-600">Direct</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 align-top text-right whitespace-nowrap">
                              {reg.payment_status === 'BANK_REFUND_PENDING' ? (
                                <button
                                  type="button"
                                  disabled={isSettling}
                                  onClick={() => void handleSettleBankRefund(reg)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-[11px] disabled:opacity-50 cursor-pointer"
                                >
                                  {isSettling ? (
                                    <Loader2 size={11} className="animate-spin text-slate-950" />
                                  ) : (
                                    <CheckCircle2 size={11} className="text-slate-950" />
                                  )}
                                  <span>✅ Xác nhận đã hoàn tiền ngân hàng</span>
                                </button>
                              ) : (
                                <span className="text-[10.5px] text-slate-500">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>,
          document.body
        )}

      {/* CANCEL TOURNAMENT CONFIRMATION & SUMMARY MODAL (Portal above Admin Topbar) */}
      {cancelTarget &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
            style={{ zIndex: 1250 }}
            onClick={(e) => {
              if (e.target === e.currentTarget && !cancelling) {
                setCancelTarget(null);
                setCancelSummary(null);
              }
            }}
          >
          <div className="max-w-lg w-full bg-[#0f172a] border border-rose-500/55 rounded-2xl p-5 shadow-2xl space-y-4">
            {!cancelSummary ? (
              <>
                <div className="flex items-start gap-3">
                  <div className="p-2 rounded-xl bg-rose-500/20 border border-rose-500/45 text-rose-300 shrink-0">
                    <AlertTriangle size={20} />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-sm font-extrabold text-white">
                      Xác nhận Hủy Giải Đấu — {cancelTarget.title}
                    </h3>
                    <p className="text-xs text-[#94a3b8] leading-relaxed">
                      Thao tác này không thể hoàn tác và sẽ thực thi đồng bộ ngay lập tức:
                    </p>
                  </div>
                </div>

                <ul className="rounded-xl bg-[#090d16] border border-slate-800 p-3 text-xs text-slate-200 space-y-1.5 list-disc pl-6">
                  <li>
                    <strong className="text-emerald-300">Mở khóa cụm sân 0ms</strong>: Toàn bộ{' '}
                    <strong>{cancelTarget.court_blocks.length}</strong> khung khóa sân sẽ tự động mở cho khách vãng lai đặt ngay.
                  </li>
                  <li>
                    <strong className="text-cyan-300">Gỡ banner quảng bá</strong> khỏi Trang chủ / Ticker qua Socket.io.
                  </li>
                  <li>
                    <strong className="text-amber-300">Cấp tự động Mã Tín Dụng Đặt Sân 105% (CREDITED_105)</strong> cho toàn bộ{' '}
                    <strong>{cancelTarget.confirmed_count}</strong> đội đã thanh toán (miễn trừ sàn 60%, dùng mọi khung giờ).
                  </li>
                </ul>

                <div className="space-y-2">
                  <label className="block text-[11px] font-bold text-rose-200">
                    Lý do hủy giải đấu (bắt buộc) *
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {PRESET_CANCEL_REASONS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setCancelReason(r)}
                        className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[10.5px] text-slate-300 cursor-pointer"
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                  <textarea
                    rows={3}
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Nhập lý do hủy giải để lưu nhật ký và thông báo các đội..."
                    className="w-full rounded-xl bg-[#090d16] border border-slate-700 focus:border-rose-400 p-2.5 text-xs text-white focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={() => setCancelTarget(null)}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
                  >
                    Đóng
                  </button>
                  <button
                    type="button"
                    disabled={cancelling || !cancelReason.trim()}
                    onClick={() => void handleConfirmCancelTournament()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-extrabold text-xs disabled:opacity-45 cursor-pointer"
                  >
                    {cancelling && <Loader2 size={13} className="animate-spin" />}
                    <span>
                      {cancelling ? 'Đang hủy & cấp Credit 105%...' : 'Xác nhận Hủy giải ngay'}
                    </span>
                  </button>
                </div>
              </>
            ) : (
              /* Cancel Result Summary with issued 105% COURT_CREDIT codes */
              <div className="space-y-3.5">
                <div className="flex items-center gap-2.5 text-emerald-300">
                  <CheckCircle2 size={20} className="shrink-0" />
                  <h3 className="text-sm font-extrabold text-white">
                    Đã hủy giải &amp; hoàn tất Mở sân 0ms + Cấp Credit 105%
                  </h3>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-2.5 rounded-xl bg-[#090d16] border border-emerald-500/35">
                    <div className="text-[10px] text-[#94a3b8]">Khung sân mở khóa</div>
                    <div className="text-base font-mono font-black text-emerald-300">
                      {cancelSummary.unlockedCourtBlocks}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[#090d16] border border-amber-500/35">
                    <div className="text-[10px] text-[#94a3b8]">Mã Credit 105% đã cấp</div>
                    <div className="text-base font-mono font-black text-amber-300">
                      {cancelSummary.creditedTeams.length}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[#090d16] border border-slate-700">
                    <div className="text-[10px] text-[#94a3b8]">Holds hủy</div>
                    <div className="text-base font-mono font-black text-slate-300">
                      {cancelSummary.cancelledHolds}
                    </div>
                  </div>
                </div>

                {cancelSummary.creditedTeams.length > 0 && (
                  <div className="space-y-1.5 max-h-52 overflow-y-auto">
                    <div className="text-[11px] font-bold text-amber-300">
                      Danh sách mã tín dụng đặt sân 105% vừa phát hành:
                    </div>
                    {cancelSummary.creditedTeams.map((c, idx) => (
                      <div
                        key={`${c.credit_code}-${idx}`}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#090d16] border border-amber-500/35 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-white truncate">{c.team_name}</div>
                          <div className="text-[10px] font-mono text-[#94a3b8]">
                            {c.registration_code}
                            {c.credit_amount ? ` • ${formatVnd(c.credit_amount)}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(c.credit_code, 'mã Credit 105%')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 font-mono text-xs font-black text-amber-200 cursor-pointer shrink-0"
                        >
                          <span>{c.credit_code}</span>
                          {copiedText === c.credit_code ? (
                            <Check size={12} className="text-emerald-400" />
                          ) : (
                            <Copy size={12} />
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCancelTarget(null);
                      setCancelSummary(null);
                    }}
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs cursor-pointer"
                  >
                    Hoàn tất
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>,
          document.body
        )}
    </div>
  );
}
