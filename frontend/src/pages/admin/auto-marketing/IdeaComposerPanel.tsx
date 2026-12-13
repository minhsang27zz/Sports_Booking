import React, { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import DateInputRaw from '../../../components/DateInput';

const DateInput = DateInputRaw as unknown as React.ComponentType<
  React.InputHTMLAttributes<HTMLInputElement>
>;
import {
  Calendar,
  Gift,
  Sparkles,
  Plus,
  X,
  AlertTriangle,
  ShieldCheck,
  Loader2,
  Check,
  Trophy,
  Upload,
  Palette,
  Clock,
  Link2,
  Image as ImageIcon,
  FlaskConical,
  ChevronDown,
  ChevronUp,
  Sliders,
  Tag,
  Megaphone,
  Award,
  CloudRain,
  CloudSun,
  Sun,
  Zap,
  MapPin,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import {
  resolveSupportedBranches,
  resolveSupportedSports,
} from '../../../components/marketing/quickSuggestionsData';
import { normalizeAdminTournament, type AdminTournament } from './phase2Types';
import type {
  ActiveLearningInsight,
  CampaignType,
  CatalogBranchLite,
  CatalogFieldLite,
  CreationMode,
  IdeaComposerFormState,
  MediaFileInspection,
  PosterThemeId,
  RecommendedTournamentPayload,
  VacantSlotItem,
} from './types';
import {
  AVAILABLE_BRANCHES,
  AVAILABLE_SPORTS,
  AVAILABLE_TIME_WINDOWS,
  CAMPAIGN_TYPE_META,
  EVENT_POSTER_THEMES,
  POSTER_THEME_META,
  PRESET_BONUS_PERKS,
  PROMO_POSTER_THEMES,
  formatVnd,
  getAdminAuthHeaders,
  inspectLocalImageFile,
  normalizeTimeWindowValue,
  toDatetimeLocalValue,
} from './types';

export interface WinbackCycleSummary {
  scanned: number;
  eligible: number;
  issued: number;
  skippedCooldown: number;
  skippedUnsubscribed: number;
  ranAt: string;
}

interface IdeaComposerPanelProps {
  creationMode: CreationMode;
  form: IdeaComposerFormState;
  onChange: (updater: (prev: IdeaComposerFormState) => IdeaComposerFormState) => void;
  onSubmitDraft: () => void;
  onCancel?: () => void;
  generating: boolean;
  attachedPosterFile: File | null;
  onAttachedPosterFileChange: (file: File | null) => void;
  onToast?: (type: 'success' | 'error' | 'info', message: string) => void;
  backendDoubleDiscountWarning?: boolean;
  backendDoubleDiscountDetail?: string | null;
  activeLearningInsight?: ActiveLearningInsight | null;
  onLaunchRecommendedTournament?: (rec: RecommendedTournamentPayload) => void;
  onGenerateDripForRecommendation?: (rec: RecommendedTournamentPayload) => void;
  onRunWinbackCycle?: () => Promise<void>;
  runningWinback?: boolean;
  winbackResult?: WinbackCycleSummary | null;
  onClearWinbackResult?: () => void;
  onPrefillChampionBanner?: () => Promise<void>;
  loadingChampion?: boolean;
  branches?: CatalogBranchLite[];
  fields?: CatalogFieldLite[];
  vacantSlots?: VacantSlotItem[];
  selectedSlotId?: string | null;
  onSelectVacantSlot?: (slot: VacantSlotItem) => void;
  advancedMode?: boolean;
  formSectionRef?: React.RefObject<HTMLElement | null>;
}

type PrimaryGoalType = 'PROMOTION' | 'TOURNAMENT' | 'ANNOUNCEMENT';

const THREE_GOAL_CARDS: Array<{
  id: PrimaryGoalType;
  emoji: string;
  title: string;
  desc: string;
  activeClass: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'PROMOTION',
    emoji: '🏷️',
    title: 'Giảm giá đặt sân',
    desc: 'Tạo mã giảm giá kéo khách đặt khung giờ vắng hoặc ngày lễ',
    activeClass:
      'bg-emerald-500/15 border-emerald-400/75 text-emerald-100 shadow-[0_0_20px_rgba(16,185,129,0.2)]',
    icon: <Tag size={18} className="text-emerald-400 shrink-0" />,
  },
  {
    id: 'TOURNAMENT',
    emoji: '🏆',
    title: 'Quảng bá Giải đấu',
    desc: 'Chọn giải đấu có sẵn để tự điền giải thưởng, lệ phí & mở đăng ký',
    activeClass:
      'bg-amber-500/15 border-amber-400/75 text-amber-100 shadow-[0_0_20px_rgba(245,158,11,0.2)]',
    icon: <Trophy size={18} className="text-amber-400 shrink-0" />,
  },
  {
    id: 'ANNOUNCEMENT',
    emoji: '📣',
    title: 'Thông báo / Vinh danh',
    desc: 'Vinh danh Top 1 Bảng xếp hạng, mở sân mới hoặc thông báo chung',
    activeClass:
      'bg-cyan-500/15 border-cyan-400/75 text-cyan-100 shadow-[0_0_20px_rgba(6,182,212,0.2)]',
    icon: <Megaphone size={18} className="text-cyan-400 shrink-0" />,
  },
];

const STARTER_EXAMPLES_BY_GOAL: Record<
  PrimaryGoalType,
  Array<{ id: string; label: string; prompt: string; discount?: number; window?: string }>
> = {
  PROMOTION: [
    {
      id: 'offpeak',
      label: '⚡ Giảm 20% giờ trưa vắng',
      discount: 20,
      window: '11:00-14:00',
      prompt:
        'Giảm 20% tiền thuê sân khung giờ trưa 11:00–14:00 cho nhóm bạn đặt sân sớm, tặng kèm nước suối mát lạnh khi check-in.',
    },
    {
      id: 'student',
      label: '🎓 Ưu đãi sinh viên -25%',
      discount: 25,
      window: '08:00-11:00',
      prompt:
        'Ưu đãi dành riêng cho học sinh – sinh viên: giảm ngay 25% tiền sân buổi sáng 08:00–11:00, kèm miễn phí nước uống.',
    },
    {
      id: 'rainy',
      label: '🌧️ Ưu đãi ngày mưa có mái che',
      discount: 15,
      window: '14:00-17:00',
      prompt:
        'Trời mưa vẫn ra sân hết mình! Giảm 15% khung giờ chiều 14:00–17:00 tại sân có mái che, tặng trà chanh mát lạnh cho cả đội.',
    },
  ],
  TOURNAMENT: [
    {
      id: 'cup-weekend',
      label: '⚽ Giải Bóng đá Phủi 16 đội',
      prompt:
        'Mở đăng ký Giải Bóng Đá Phủi SPORTY Cup cuối tuần dành cho 16 đội phong trào — tổng giải thưởng 15 triệu đồng + Cúp Vô Địch & áo đấu.',
    },
    {
      id: 'badminton-open',
      label: '🏸 Giải Cầu lông Mở rộng',
      prompt:
        'Khai mạc Giải Cầu Lông Cộng Đồng SPORTY Open (Đôi Nam / Đôi Nam Nữ) — giao lưu đỉnh cao, tổng thưởng hấp dẫn, đăng ký giữ suất sớm ngay!',
    },
    {
      id: 'pickleball-fun',
      label: '🏓 Giải Pickleball Phong trào',
      prompt:
        'Chào đón Giải Pickleball SPORTY Friendly Cup cuối tuần! Phù hợp mọi trình độ, tặng bóng thi đấu & nước uống điện giải miễn phí.',
    },
  ],
  ANNOUNCEMENT: [
    {
      id: 'new-court',
      label: '🏟️ Khai trương cụm sân mới',
      prompt:
        'Thông báo khai trương cụm sân mới chuẩn thi đấu tại SPORTY với hệ thống đèn LED chống chói và mặt sân êm ái — đặt lịch trải nghiệm ngay hôm nay!',
    },
    {
      id: 'holiday-hours',
      label: '📅 Lịch mở cửa dịp Lễ',
      prompt:
        'Thông báo SPORTY mở cửa xuyên lễ từ 05:30 đến 23:00 mỗi ngày, giữ nguyên bảng giá niêm yết để phục vụ các đội thể thao ra sân sum vầy.',
    },
    {
      id: 'community-challenge',
      label: '🔥 Thử thách Check-in tháng',
      prompt:
        'Phát động Thử thách Check-in 5 buổi trong tháng cùng cộng đồng SPORTY — hoàn thành nhận ngay huy hiệu VIP và quà tặng thể thao hấp dẫn!',
    },
  ],
};

function mapCampaignTypeToPrimaryGoal(t: CampaignType): PrimaryGoalType {
  if (t === 'PROMOTION') return 'PROMOTION';
  if (t === 'TOURNAMENT' || t === 'COMPETITION') return 'TOURNAMENT';
  return 'ANNOUNCEMENT';
}

export default function IdeaComposerPanel({
  creationMode,
  form,
  onChange,
  onSubmitDraft,
  onCancel,
  generating,
  attachedPosterFile,
  onAttachedPosterFileChange,
  onToast,
  backendDoubleDiscountWarning = false,
  backendDoubleDiscountDetail = null,
  onPrefillChampionBanner,
  loadingChampion = false,
  branches = [],
  fields = [],
  vacantSlots = [],
  selectedSlotId = null,
  onSelectVacantSlot,
  advancedMode = false,
  formSectionRef,
}: IdeaComposerPanelProps) {
  const [customPerkInput, setCustomPerkInput] = useState('');
  const [promptHighlighted, setPromptHighlighted] = useState(false);
  const [extraOptionsOpen, setExtraOptionsOpen] = useState<boolean>(advancedMode);

  // Active tournaments dropdown for "Quảng bá Giải đấu"
  const [tournaments, setTournaments] = useState<AdminTournament[]>([]);
  const [loadingTournaments, setLoadingTournaments] = useState(false);
  const [selectedTournamentId, setSelectedTournamentId] = useState<string>('');

  // Pre-attach custom image state
  const [attachedMeta, setAttachedMeta] = useState<MediaFileInspection | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [isDraggingAttach, setIsDraggingAttach] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const attachPreviewUrlRef = useRef<string | null>(null);

  const primaryGoal = mapCampaignTypeToPrimaryGoal(form.campaign_type);
  const isPromotion = primaryGoal === 'PROMOTION';
  const isTeaser = form.display_mode === 'UPCOMING_TEASER';
  const typeMeta = CAMPAIGN_TYPE_META[form.campaign_type] || CAMPAIGN_TYPE_META.PROMOTION;

  useEffect(() => {
    setExtraOptionsOpen(advancedMode);
  }, [advancedMode]);

  // Fetch existing tournaments when user selects "🏆 Quảng bá Giải đấu"
  useEffect(() => {
    if (primaryGoal !== 'TOURNAMENT' || tournaments.length > 0) return;
    let cancelled = false;

    const loadTournaments = async () => {
      setLoadingTournaments(true);
      try {
        let rawList: Array<Record<string, unknown>> = [];
        try {
          const res = await apiClient.get('/api/admin/tournaments', {
            headers: getAdminAuthHeaders(),
            timeout: 10000,
          });
          rawList = Array.isArray(res.data)
            ? res.data
            : Array.isArray(res.data?.tournaments)
              ? res.data.tournaments
              : Array.isArray(res.data?.data)
                ? res.data.data
                : [];
        } catch {
          const pubRes = await apiClient.get('/api/tournaments', { timeout: 10000 });
          rawList = Array.isArray(pubRes.data)
            ? pubRes.data
            : Array.isArray(pubRes.data?.tournaments)
              ? pubRes.data.tournaments
              : Array.isArray(pubRes.data?.items)
                ? pubRes.data.items
                : [];
        }

        if (!cancelled && rawList.length > 0) {
          const normalized = rawList
            .map((item) => normalizeAdminTournament(item))
            .filter((t) => t.status !== 'CANCELLED' && t.status !== 'COMPLETED');
          setTournaments(normalized);
        }
      } catch {
        // Silent graceful fallback: manual input still works
      } finally {
        if (!cancelled) setLoadingTournaments(false);
      }
    };

    void loadTournaments();
    return () => {
      cancelled = true;
    };
  }, [primaryGoal, tournaments.length]);

  useEffect(() => {
    if (!attachedPosterFile && attachPreviewUrlRef.current) {
      URL.revokeObjectURL(attachPreviewUrlRef.current);
      attachPreviewUrlRef.current = null;
      setAttachedMeta(null);
      setAttachError(null);
    }
  }, [attachedPosterFile]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      if (attachPreviewUrlRef.current) {
        URL.revokeObjectURL(attachPreviewUrlRef.current);
        attachPreviewUrlRef.current = null;
      }
    };
  }, []);

  const sportOptions = useMemo(() => {
    const resolved = resolveSupportedSports({ fields, vacantSlots });
    const base = resolved.length > 0 ? resolved : AVAILABLE_SPORTS;
    const merged = [...base];
    for (const s of form.sport_types) {
      if (s && !merged.includes(s)) merged.push(s);
    }
    return merged;
  }, [fields, vacantSlots, form.sport_types]);

  const branchOptions = useMemo(() => {
    const resolved = resolveSupportedBranches({ branches, vacantSlots });
    const base = resolved.length > 0 ? resolved : AVAILABLE_BRANCHES;
    if (
      form.branch_id !== null &&
      !base.some((b) => b.id === form.branch_id) &&
      form.branch_name
    ) {
      return [...base, { id: form.branch_id, name: form.branch_name }];
    }
    return base;
  }, [branches, vacantSlots, form.branch_id, form.branch_name]);

  const topVacantSlots = useMemo(() => vacantSlots.slice(0, 3), [vacantSlots]);

  const startMs = form.start_at ? new Date(form.start_at).getTime() : NaN;
  const endMs = form.end_at ? new Date(form.end_at).getTime() : NaN;
  const teaserMs = form.teaser_start_at ? new Date(form.teaser_start_at).getTime() : NaN;
  const isTimeRangeValid = !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs;
  const isTeaserTimeValid =
    !isTeaser || (!Number.isNaN(teaserMs) && !Number.isNaN(startMs) && teaserMs < startMs);

  const minAllowedDiscount = isPromotion ? 5 : 0;
  const maxAllowedDiscount = isPromotion ? (form.allow_floor_override ? 60 : 40) : 60;
  const isDiscountValid =
    Number.isFinite(form.discount_percent) &&
    form.discount_percent >= minAllowedDiscount &&
    form.discount_percent <= maxAllowedDiscount;

  const isOffPeakWindow = AVAILABLE_TIME_WINDOWS.find(
    (w) => w.value === form.applicable_time_window
  )?.isOffPeak;
  const showDoubleDiscountWarning =
    isPromotion &&
    (backendDoubleDiscountWarning || (Boolean(isOffPeakWindow) && form.discount_percent >= 20));

  const canSubmit =
    !generating &&
    isTimeRangeValid &&
    isTeaserTimeValid &&
    isDiscountValid &&
    form.sport_types.length > 0 &&
    (creationMode === 'AUTO_DATASET' || form.admin_idea_prompt.trim().length >= 5);

  const suggestedThemes: PosterThemeId[] = useMemo(
    () => (isPromotion ? PROMO_POSTER_THEMES.slice(0, 3) : EVENT_POSTER_THEMES),
    [isPromotion]
  );

  const flashPromptBox = useCallback(() => {
    setPromptHighlighted(true);
    if (highlightTimerRef.current) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setPromptHighlighted(false);
    }, 1100);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const handleSelectGoal = (goal: PrimaryGoalType) => {
    if (goal === primaryGoal) return;
    const nextMeta = CAMPAIGN_TYPE_META[goal];
    setSelectedTournamentId('');

    onChange((prev) => {
      const nextIsPromo = goal === 'PROMOTION';
      const nextDiscount = nextIsPromo
        ? prev.discount_percent >= 5
          ? Math.min(prev.allow_floor_override ? 60 : 40, prev.discount_percent)
          : 20
        : 0;
      const nextTheme: PosterThemeId = nextIsPromo
        ? 'emerald_stadium'
        : goal === 'TOURNAMENT'
          ? 'tournament_championship'
          : 'event_announcement';

      return {
        ...prev,
        campaign_type: goal,
        discount_percent: nextDiscount,
        poster_theme: nextTheme,
        cta_label: nextMeta.defaultCtaLabel,
        cta_url: nextMeta.defaultCtaUrl,
        display_mode: nextIsPromo ? 'LIVE' : prev.display_mode,
        target_placements:
          prev.target_placements.length > 0
            ? prev.target_placements
            : ['HOMEPAGE_HERO', 'HOMEPAGE_POPUP'],
      };
    });
  };

  const handlePickExistingTournament = (tournamentIdStr: string) => {
    setSelectedTournamentId(tournamentIdStr);
    if (!tournamentIdStr) return;
    const found = tournaments.find((t) => String(t.id) === tournamentIdStr);
    if (!found) return;

    const feeText = found.entry_fee > 0 ? `${formatVnd(found.entry_fee)} / đội` : 'Miễn phí';
    const prizeText = found.prize_pool_text || 'Cúp vô địch & Giải thưởng hấp dẫn';
    const deadlineDate = found.registration_deadline
      ? String(found.registration_deadline).slice(0, 10)
      : '';
    const branchMatch = branchOptions.find((b) => b.id === found.branch_id);

    const promptText = `🏆 MỞ ĐĂNG KÝ GIẢI ĐẤU "${found.title}" (${found.sport_type}) tại ${branchMatch?.name || found.branch_name || 'SPORTY'}: Tổng giải thưởng ${prizeText}, lệ phí ${feeText}, giới hạn ${found.max_participants} suất tham gia${deadlineDate ? `, hạn đăng ký ${deadlineDate}` : ''}. Mời các đội và vận động viên đăng ký sớm để giữ suất thi đấu!`;

    onChange((prev) => ({
      ...prev,
      campaign_type: 'TOURNAMENT',
      discount_percent: 0,
      branch_id: found.branch_id ?? prev.branch_id,
      branch_name: branchMatch?.name || found.branch_name || prev.branch_name,
      sport_types: found.sport_type ? [found.sport_type] : prev.sport_types,
      poster_theme: 'tournament_championship',
      cta_label: 'Đăng ký giải đấu ngay',
      cta_url: found.slug ? `/events/${found.slug}` : '/events',
      event_metadata: {
        ...prev.event_metadata,
        prize_pool: prizeText,
        entry_fee: feeText,
        max_teams: found.max_participants || null,
        registration_deadline: deadlineDate,
        event_slug: found.slug || undefined,
      },
      admin_idea_prompt: promptText,
    }));

    onToast?.('success', `🏆 Đã tự động điền thông tin giải "${found.title}"!`);
    flashPromptBox();
  };

  const handleSelectInlineSlot = (slot: VacantSlotItem) => {
    if (onSelectVacantSlot) {
      onSelectVacantSlot(slot);
    } else {
      const normWindow = normalizeTimeWindowValue(slot.applicable_time_window || slot.target_slot);
      onChange((prev) => ({
        ...prev,
        campaign_type: 'PROMOTION',
        branch_id: slot.branch_id,
        branch_name: slot.branch_name,
        sport_types: [slot.sport_type],
        applicable_time_window: normWindow,
        discount_percent: slot.recommended_discount_pct,
        admin_idea_prompt: `Ưu đãi giờ vắng khung ${normWindow} môn ${slot.sport_type} tại ${slot.branch_name}: giảm ngay ${slot.recommended_discount_pct}% tiền sân kèm nước uống miễn phí!`,
      }));
    }
    flashPromptBox();
  };

  const handleApplyStarterExample = (ex: {
    prompt: string;
    discount?: number;
    window?: string;
  }) => {
    onChange((prev) => ({
      ...prev,
      admin_idea_prompt: ex.prompt,
      discount_percent:
        isPromotion && ex.discount !== undefined ? ex.discount : prev.discount_percent,
      applicable_time_window: ex.window || prev.applicable_time_window,
    }));
    flashPromptBox();
  };

  const applyQuickDuration = (days: number) => {
    const baseStart = !Number.isNaN(startMs) ? new Date(startMs) : new Date();
    const nextEnd = new Date(baseStart.getTime() + days * 24 * 60 * 60 * 1000);
    onChange((prev) => ({
      ...prev,
      start_at: toDatetimeLocalValue(baseStart),
      end_at: toDatetimeLocalValue(nextEnd),
    }));
  };

  const toggleSport = (sport: string) => {
    onChange((prev) => {
      const exists = prev.sport_types.includes(sport);
      if (exists && prev.sport_types.length === 1) return prev;
      return {
        ...prev,
        sport_types: exists
          ? prev.sport_types.filter((s) => s !== sport)
          : [...prev.sport_types, sport],
      };
    });
  };

  const togglePerk = (perk: string) => {
    onChange((prev) => ({
      ...prev,
      bonus_perks: prev.bonus_perks.includes(perk)
        ? prev.bonus_perks.filter((p) => p !== perk)
        : [...prev.bonus_perks, perk],
    }));
  };

  const handleAddCustomPerk = () => {
    const trimmed = customPerkInput.trim();
    if (!trimmed) return;
    onChange((prev) => ({
      ...prev,
      bonus_perks: prev.bonus_perks.includes(trimmed)
        ? prev.bonus_perks
        : [...prev.bonus_perks, trimmed],
    }));
    setCustomPerkInput('');
  };

  const handleToggleTeaserMode = () => {
    onChange((prev) => {
      const nextMode = prev.display_mode === 'UPCOMING_TEASER' ? 'LIVE' : 'UPCOMING_TEASER';
      if (nextMode === 'LIVE') return { ...prev, display_mode: 'LIVE' };

      const now = new Date();
      now.setMinutes(0, 0, 0);
      const nextTeaserStartAt = prev.teaser_start_at || toDatetimeLocalValue(now);
      const teaserTime = new Date(nextTeaserStartAt).getTime();
      const currentStartMs = prev.start_at ? new Date(prev.start_at).getTime() : NaN;
      const currentEndMs = prev.end_at ? new Date(prev.end_at).getTime() : NaN;

      let nextStartAt = prev.start_at;
      let nextEndAt = prev.end_at;
      if (Number.isNaN(currentStartMs) || currentStartMs <= teaserTime) {
        const bumpedStart = new Date(teaserTime + 2 * 24 * 60 * 60 * 1000);
        const bumpedEnd = new Date(bumpedStart.getTime() + 5 * 24 * 60 * 60 * 1000);
        nextStartAt = toDatetimeLocalValue(bumpedStart);
        if (Number.isNaN(currentEndMs) || currentEndMs <= bumpedStart.getTime()) {
          nextEndAt = toDatetimeLocalValue(bumpedEnd);
        }
      }

      return {
        ...prev,
        display_mode: 'UPCOMING_TEASER',
        teaser_start_at: nextTeaserStartAt,
        start_at: nextStartAt,
        end_at: nextEndAt,
      };
    });
  };

  const handleAttachFile = useCallback(
    async (file: File | null) => {
      if (!file) {
        if (attachPreviewUrlRef.current) {
          URL.revokeObjectURL(attachPreviewUrlRef.current);
          attachPreviewUrlRef.current = null;
        }
        setAttachedMeta(null);
        setAttachError(null);
        onAttachedPosterFileChange(null);
        return;
      }

      const inspection = await inspectLocalImageFile(file, 'poster');
      if (!inspection.valid) {
        setAttachError(inspection.error || 'Tệp ảnh không hợp lệ.');
        onToast?.('error', inspection.error || 'Tệp ảnh không hợp lệ.');
        return;
      }

      if (attachPreviewUrlRef.current) {
        URL.revokeObjectURL(attachPreviewUrlRef.current);
      }
      attachPreviewUrlRef.current = inspection.previewUrl || null;
      setAttachedMeta(inspection);
      setAttachError(null);
      onAttachedPosterFileChange(file);
    },
    [onAttachedPosterFileChange, onToast]
  );

  const handleToggleFloorGuard = () => {
    onChange((prev) => {
      const nextAllowOverride = !prev.allow_floor_override;
      const nextDiscount =
        prev.campaign_type === 'PROMOTION' && !nextAllowOverride && prev.discount_percent > 40
          ? 40
          : prev.discount_percent;
      return {
        ...prev,
        allow_floor_override: nextAllowOverride,
        discount_percent: nextDiscount,
      };
    });
  };

  const customPerks = form.bonus_perks.filter((p) => !PRESET_BONUS_PERKS.includes(p));
  const starterExamples = STARTER_EXAMPLES_BY_GOAL[primaryGoal];

  return (
    <section
      ref={formSectionRef}
      className="bg-[#0f172a]/85 backdrop-blur-md border border-slate-800/90 rounded-2xl p-4 sm:p-6 shadow-xl space-y-6"
    >
      {/* 1-Sentence Guidance Callout */}
      <div className="rounded-xl bg-emerald-500/[0.08] border border-emerald-500/35 px-4 py-3 text-xs sm:text-[13px] text-emerald-100 leading-relaxed flex items-start gap-2.5">
        <Sparkles size={16} className="text-emerald-400 shrink-0 mt-0.5" />
        <span>
          <strong className="text-emerald-300">Bước 1/3:</strong> Chọn loại chương trình bạn muốn quảng bá và nhập vài thông tin cơ bản. AI sẽ tự động viết bài đăng và thiết kế Poster cho bạn.
        </span>
      </div>

      {/* CHOOSE 1 OF 3 BIG CLEAR TYPES */}
      <div className="space-y-3">
        <div className="text-xs sm:text-sm font-extrabold text-[#f8fafc]">
          Bạn muốn tạo loại quảng cáo nào?
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {THREE_GOAL_CARDS.map((card) => {
            const active = primaryGoal === card.id;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => handleSelectGoal(card.id)}
                className={`text-left rounded-2xl p-4 border transition-all cursor-pointer space-y-2 ${
                  active
                    ? card.activeClass
                    : 'bg-[#090d16]/80 border-slate-800 hover:border-slate-700 text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {card.icon}
                    <span className="text-sm font-extrabold">
                      {card.emoji} {card.title}
                    </span>
                  </div>
                  {active && (
                    <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-400 text-slate-950 shrink-0">
                      <Check size={12} className="stroke-[3]" />
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#94a3b8] leading-relaxed">{card.desc}</p>
              </button>
            );
          })}
        </div>

        {/* CONTEXTUAL HELPER RIGHT BELOW THE 3 TYPES */}
        {/* A) PROMOTION -> Compact Inline Quick-Pick Top 3 Off-Peak Slots (with Weather Badge) */}
        {primaryGoal === 'PROMOTION' && topVacantSlots.length > 0 && (
          <div className="rounded-xl bg-[#090d16]/80 border border-slate-800/90 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-amber-200 flex items-center gap-1.5">
                <Zap size={13} className="text-amber-400" />
                <span>Gợi ý 3 khung giờ đang trống sân nhất hôm nay (bấm để điền nhanh)</span>
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {topVacantSlots.map((slot) => {
                const isPicked = selectedSlotId === slot.slot_id;
                const vacancyPct = Math.max(0, Math.min(100, 100 - Math.round(slot.occupancy_pct)));
                const WeatherIcon = slot.is_raining
                  ? CloudRain
                  : slot.rain_probability_num >= 30
                    ? CloudSun
                    : Sun;

                return (
                  <button
                    key={slot.slot_id}
                    type="button"
                    onClick={() => handleSelectInlineSlot(slot)}
                    className={`text-left rounded-xl border p-3 transition-all cursor-pointer space-y-1.5 ${
                      isPicked
                        ? 'bg-emerald-500/15 border-emerald-400/70'
                        : 'bg-slate-900/75 border-slate-800 hover:border-emerald-500/45'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1 text-xs font-extrabold text-[#f8fafc] truncate">
                        <MapPin size={11} className="text-emerald-400 shrink-0" />
                        <span className="truncate">{slot.branch_name.replace(/^SPORTY\s+/i, '')}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950/80 border border-slate-800 text-[10px] text-slate-300 shrink-0">
                        <WeatherIcon
                          size={10}
                          className={slot.is_raining ? 'text-cyan-400' : 'text-amber-400'}
                        />
                        <span>{slot.weather_label}</span>
                      </span>
                    </div>

                    <div className="text-[11.5px] text-slate-200">
                      <strong className="font-mono">{slot.applicable_time_window}</strong> •{' '}
                      <span className="text-cyan-300">{slot.sport_type}</span>
                    </div>

                    <div className="flex items-center justify-between gap-1 text-[11px] pt-1 border-t border-slate-800/80">
                      <span className="text-amber-300 font-semibold">Trống {vacancyPct}% sân</span>
                      <span className="font-extrabold text-emerald-300">
                        Giảm {slot.recommended_discount_pct}% →
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* B) TOURNAMENT -> Clean Existing Tournament Dropdown Selector */}
        {primaryGoal === 'TOURNAMENT' && (
          <div className="rounded-xl bg-amber-500/[0.07] border border-amber-500/35 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="wizard-tournament-picker"
                className="text-xs font-extrabold text-amber-200 flex items-center gap-1.5"
              >
                <Trophy size={14} className="text-amber-400" />
                <span>Chọn nhanh Giải đấu có sẵn để tự động điền toàn bộ thông tin</span>
              </label>
              {loadingTournaments && (
                <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                  <Loader2 size={12} className="animate-spin" />
                  <span>Đang tải danh sách giải...</span>
                </span>
              )}
            </div>

            <select
              id="wizard-tournament-picker"
              value={selectedTournamentId}
              onChange={(e) => handlePickExistingTournament(e.target.value)}
              className="w-full rounded-xl bg-[#090d16]/95 border border-amber-500/45 focus:border-amber-400 px-3 py-2.5 text-xs font-semibold text-[#f8fafc] focus:outline-none"
            >
              <option value="">
                {tournaments.length > 0
                  ? '-- Chọn giải đấu có sẵn (hoặc tự nhập thủ công bên dưới) --'
                  : '-- Chưa có giải đấu đang mở (bạn có thể nhập mô tả giải ngay bên dưới) --'}
              </option>
              {tournaments.map((t) => (
                <option key={t.id} value={String(t.id)}>
                  🏆 {t.title} • {t.sport_type} ({t.branch_name || 'SPORTY'}) — {t.max_participants} suất
                </option>
              ))}
            </select>

            {(form.event_metadata.prize_pool ||
              form.event_metadata.entry_fee ||
              form.event_metadata.max_teams) && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-amber-100">
                {form.event_metadata.prize_pool && (
                  <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/35">
                    🏅 Thưởng: <strong>{form.event_metadata.prize_pool}</strong>
                  </span>
                )}
                {form.event_metadata.entry_fee && (
                  <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/35">
                    🎟️ Lệ phí: <strong>{form.event_metadata.entry_fee}</strong>
                  </span>
                )}
                {form.event_metadata.max_teams && (
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/35">
                    👥 Tối đa: <strong>{form.event_metadata.max_teams} đội</strong>
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* C) ANNOUNCEMENT -> 1-Click Monthly Leaderboard Champion Prefill */}
        {primaryGoal === 'ANNOUNCEMENT' && onPrefillChampionBanner && (
          <div className="rounded-xl bg-cyan-500/[0.07] border border-cyan-500/35 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-extrabold text-cyan-100">
                Muốn vinh danh khách hàng tích cực nhất tháng này?
              </div>
              <p className="text-[11.5px] text-[#94a3b8]">
                Hệ thống tự lấy tên &amp; thành tích Top 1 Bảng xếp hạng SPORTY để viết bài vinh danh trang trọng.
              </p>
            </div>

            <button
              type="button"
              disabled={loadingChampion || generating}
              onClick={() => void onPrefillChampionBanner()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/55 text-xs font-extrabold text-amber-100 disabled:opacity-50 cursor-pointer shrink-0 transition-colors"
            >
              {loadingChampion ? (
                <Loader2 size={14} className="animate-spin text-amber-300" />
              ) : (
                <Award size={14} className="text-amber-300" />
              )}
              <span>
                {loadingChampion
                  ? 'Đang lấy Top 1...'
                  : '🏅 Tự điền Top 1 Bảng xếp hạng tháng này'}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* ONLY 4 ESSENTIAL FIELDS VISIBLE BY DEFAULT */}
      <div className="space-y-5 pt-4 border-t border-slate-800/80">
        {/* Essential Field 1: Chi nhánh & Bộ môn */}
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className={isPromotion ? 'sm:col-span-6' : 'sm:col-span-12'}>
              <label className="block text-xs font-bold text-slate-200 mb-1.5">
                1. Chi nhánh áp dụng
              </label>
              <select
                value={form.branch_id === null ? 'ALL' : String(form.branch_id)}
                onChange={(e) => {
                  const val = e.target.value;
                  const found = branchOptions.find((b) =>
                    val === 'ALL' ? b.id === null : String(b.id) === val
                  );
                  onChange((prev) => ({
                    ...prev,
                    branch_id: found ? found.id : 1,
                    branch_name: found ? found.name : 'SPORTY Quận 1',
                  }));
                }}
                className="w-full rounded-xl bg-[#090d16]/90 border border-slate-700/90 focus:border-emerald-400 px-3 py-2.5 text-xs font-semibold text-[#f8fafc] focus:outline-none"
              >
                {branchOptions.map((b) => (
                  <option
                    key={`${b.id ?? 'ALL'}_${b.name}`}
                    value={b.id === null ? 'ALL' : String(b.id)}
                  >
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            {isPromotion && (
              <div className="sm:col-span-6">
                <label className="block text-xs font-bold text-slate-200 mb-1.5">
                  Khung giờ áp dụng mã giảm giá
                </label>
                <select
                  value={form.applicable_time_window}
                  onChange={(e) =>
                    onChange((prev) => ({ ...prev, applicable_time_window: e.target.value }))
                  }
                  className="w-full rounded-xl bg-[#090d16]/90 border border-slate-700/90 focus:border-emerald-400 px-3 py-2.5 text-xs font-mono font-semibold text-cyan-200 focus:outline-none"
                >
                  {AVAILABLE_TIME_WINDOWS.map((w) => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-200 mb-1.5">
              Bộ môn thể thao
            </label>
            <div className="flex flex-wrap gap-2">
              {sportOptions.map((sport) => {
                const active = form.sport_types.includes(sport);
                return (
                  <button
                    key={sport}
                    type="button"
                    onClick={() => toggleSport(sport)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      active
                        ? 'bg-emerald-500/20 border-emerald-400/65 text-emerald-200'
                        : 'bg-[#090d16]/80 border-slate-800 text-[#94a3b8] hover:text-white'
                    }`}
                  >
                    {active && <Check size={12} className="text-emerald-400 shrink-0" />}
                    <span>{sport}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Essential Field 2: Thời gian chạy */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
              <Calendar size={13} className="text-cyan-400" />
              <span>2. Thời gian chạy quảng cáo</span>
            </span>
            <div className="flex items-center gap-1.5">
              {[2, 3, 7].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => applyQuickDuration(d)}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-[11px] font-bold text-slate-300 cursor-pointer"
                >
                  Chạy {d} ngày
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="campaign-start_at"
                className="block text-[11px] text-[#94a3b8] mb-1 font-semibold"
              >
                Bắt đầu từ
              </label>
              <DateInput
                id="campaign-start_at"
                type="datetime-local"
                value={form.start_at}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                  onChange((prev) => ({ ...prev, start_at: e.target.value }))
                }
                className="w-full rounded-xl bg-[#090d16]/90 border border-slate-700/90 focus:border-cyan-400 px-3 py-2 text-xs font-mono text-[#f8fafc] focus:outline-none [color-scheme:dark]"
              />
            </div>

            <div>
              <label
                htmlFor="campaign-end_at"
                className="block text-[11px] text-[#94a3b8] mb-1 font-semibold"
              >
                Tự động dừng vào
              </label>
              <DateInput
                id="campaign-end_at"
                type="datetime-local"
                value={form.end_at}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                  onChange((prev) => ({ ...prev, end_at: e.target.value }))
                }
                className={`w-full rounded-xl bg-[#090d16]/90 border px-3 py-2 text-xs font-mono text-[#f8fafc] focus:outline-none [color-scheme:dark] ${
                  isTimeRangeValid
                    ? 'border-slate-700/90 focus:border-cyan-400'
                    : 'border-rose-500/80 focus:border-rose-400'
                }`}
              />
            </div>
          </div>

          {!isTimeRangeValid && (
            <div className="px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/45 text-xs font-semibold text-rose-200 flex items-center gap-2">
              <AlertTriangle size={14} className="text-rose-400 shrink-0" />
              <span>Thời gian kết thúc phải sau thời gian bắt đầu.</span>
            </div>
          )}
        </div>

        {/* Essential Field 3: Mức giảm giá (ONLY when PROMOTION) */}
        {isPromotion && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="wizard-discount-input"
                className="text-xs font-bold text-slate-200"
              >
                3. Mức giảm giá (%)
              </label>
              <span className="text-[11px] text-[#94a3b8]">
                Khuyên dùng 10% – 30% (giới hạn an toàn tối đa {maxAllowedDiscount}%)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-32">
                <input
                  id="wizard-discount-input"
                  type="number"
                  min={minAllowedDiscount}
                  max={maxAllowedDiscount}
                  value={form.discount_percent}
                  onChange={(e) =>
                    onChange((prev) => ({
                      ...prev,
                      discount_percent: Number(e.target.value),
                    }))
                  }
                  className={`w-full rounded-xl bg-[#090d16]/90 border px-3 py-2 pr-8 text-sm font-mono font-black focus:outline-none ${
                    isDiscountValid
                      ? 'text-emerald-300 border-emerald-500/45 focus:border-emerald-400'
                      : 'text-rose-300 border-rose-500/80'
                  }`}
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-slate-400">
                  %
                </span>
              </div>

              {[10, 15, 20, 25, 30].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => onChange((prev) => ({ ...prev, discount_percent: pct }))}
                  className={`px-3 py-2 rounded-xl text-xs font-mono font-extrabold border transition-all cursor-pointer ${
                    form.discount_percent === pct
                      ? 'bg-emerald-500/20 border-emerald-400/65 text-emerald-200'
                      : 'bg-[#090d16]/80 border-slate-800 text-[#94a3b8] hover:text-white'
                  }`}
                >
                  -{pct}%
                </button>
              ))}
            </div>

            {showDoubleDiscountWarning && (
              <div className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2">
                <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
                <span>
                  {backendDoubleDiscountDetail ||
                    `Khung giờ ${form.applicable_time_window} có thể đang có giá thấp điểm — hệ thống tự giữ giá cuối không thấp hơn 60% giá gốc để bảo vệ doanh thu.`}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Essential Field 4: Mô tả ngắn + 3 Starter Example Pills */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="admin-idea-prompt-textarea"
              className="text-xs font-bold text-slate-200"
            >
              {isPromotion ? '4.' : '3.'} Mô tả ngắn điều bạn muốn nhấn mạnh với khách hàng
            </label>
            <span className="text-[11px] font-mono text-[#94a3b8]">
              {form.admin_idea_prompt.length} ký tự
            </span>
          </div>

          <textarea
            ref={textareaRef}
            id="admin-idea-prompt-textarea"
            rows={4}
            value={form.admin_idea_prompt}
            onChange={(e) =>
              onChange((prev) => ({ ...prev, admin_idea_prompt: e.target.value }))
            }
            placeholder={
              isPromotion
                ? 'VD: Giảm 20% tiền sân khung 14h–17h tại Quận 1 cho nhóm bạn đặt sân cuối tuần, tặng thêm 2 chai nước mát...'
                : primaryGoal === 'TOURNAMENT'
                  ? 'VD: Giải bóng đá phong trào 16 đội, tổng giải thưởng 15 triệu đồng, mở đăng ký đến thứ 6...'
                  : 'VD: Thông báo khai trương sân mới hoặc vinh danh nhà vô địch tháng này...'
            }
            className={`w-full rounded-xl bg-[#090d16]/90 border px-3.5 py-3 text-sm text-[#f8fafc] placeholder:text-slate-500 leading-relaxed focus:outline-none transition-all ${
              promptHighlighted
                ? 'border-emerald-400 ring-2 ring-emerald-400/35'
                : 'border-slate-700/90 focus:border-emerald-400'
            }`}
          />

          {/* 3 Clean One-Click Starter Example Pills */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold text-[#94a3b8]">Chọn nhanh mẫu:</span>
            {starterExamples.map((ex) => (
              <button
                key={ex.id}
                type="button"
                onClick={() => handleApplyStarterExample(ex)}
                className="px-2.5 py-1.5 rounded-lg bg-[#090d16]/85 hover:bg-emerald-500/15 border border-slate-800 hover:border-emerald-400/50 text-[11.5px] font-semibold text-slate-200 hover:text-emerald-200 transition-all cursor-pointer"
              >
                {ex.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* COLLAPSED EXTRA OPTIONS DRAWER */}
      <div className="rounded-xl border border-slate-800/90 bg-[#090d16]/65 overflow-hidden">
        <button
          type="button"
          onClick={() => setExtraOptionsOpen((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-900/60 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2 text-xs font-extrabold text-slate-200">
            <Sliders size={14} className="text-cyan-400 shrink-0" />
            <span>⚙️ Tùy chọn thêm (Quà tặng đi kèm, ảnh thiết kế sẵn, chi tiết giải đấu)</span>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#94a3b8] shrink-0">
            <span>{extraOptionsOpen ? 'Thu gọn' : 'Mở rộng'}</span>
            {extraOptionsOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </span>
        </button>

        {extraOptionsOpen && (
          <div className="p-4 pt-3 border-t border-slate-800/80 space-y-4">
            {/* Bonus Perks */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                <Gift size={13} className="text-amber-400" />
                <span>Quà tặng đi kèm khi check-in tại sân</span>
              </label>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_BONUS_PERKS.map((perk) => {
                  const active = form.bonus_perks.includes(perk);
                  return (
                    <button
                      key={perk}
                      type="button"
                      onClick={() => togglePerk(perk)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                        active
                          ? 'bg-amber-500/20 border-amber-400/55 text-amber-200'
                          : 'bg-slate-900/80 border-slate-800 text-[#94a3b8] hover:text-white'
                      }`}
                    >
                      🎁 {perk}
                    </button>
                  );
                })}
                {customPerks.map((perk) => (
                  <span
                    key={perk}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/20 border border-cyan-400/50 text-[11px] font-bold text-cyan-200"
                  >
                    <span>🎁 {perk}</span>
                    <button
                      type="button"
                      onClick={() => togglePerk(perk)}
                      className="hover:text-white cursor-pointer"
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={customPerkInput}
                  onChange={(e) => setCustomPerkInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomPerk();
                    }
                  }}
                  placeholder="Thêm quà tặng khác..."
                  className="flex-1 rounded-xl bg-slate-900/90 border border-slate-700/80 focus:border-amber-400 px-3 py-1.5 text-xs text-[#f8fafc] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddCustomPerk}
                  disabled={!customPerkInput.trim()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-amber-200 disabled:opacity-45 cursor-pointer"
                >
                  <Plus size={12} />
                  <span>Thêm</span>
                </button>
              </div>
            </div>

            {/* Pre-Attach Custom Image */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                  <ImageIcon size={13} className="text-cyan-400" />
                  <span>Đính kèm sẵn ảnh thiết kế riêng (không bắt buộc — có thể tải ở Bước 2)</span>
                </span>
              </div>
              <input
                ref={attachInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  if (f) void handleAttachFile(f);
                  e.target.value = '';
                }}
              />
              {attachedPosterFile && attachedMeta?.previewUrl ? (
                <div className="rounded-xl bg-slate-900/90 border border-cyan-500/45 p-2.5 flex items-center gap-3">
                  <img
                    src={attachedMeta.previewUrl}
                    alt=""
                    className="w-11 h-14 rounded-lg object-cover border border-slate-700 shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-[#f8fafc] truncate">
                      {attachedPosterFile.name}
                    </div>
                    <div className="text-[10.5px] font-mono text-cyan-300">
                      {attachedMeta.width}×{attachedMeta.height}px • {attachedMeta.sizeKb} KB
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleAttachFile(null)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-300 cursor-pointer"
                  >
                    <X size={13} />
                  </button>
                </div>
              ) : (
                <div
                  onClick={() => attachInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDraggingAttach(true);
                  }}
                  onDragLeave={() => setIsDraggingAttach(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingAttach(false);
                    const f = e.dataTransfer.files?.[0] || null;
                    if (f) void handleAttachFile(f);
                  }}
                  className={`rounded-xl border border-dashed px-3.5 py-2.5 flex items-center justify-between gap-2 cursor-pointer ${
                    isDraggingAttach
                      ? 'bg-cyan-500/15 border-cyan-400 text-cyan-100'
                      : 'bg-slate-900/70 border-slate-700/90 hover:border-cyan-500/50 text-[#94a3b8]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 text-xs truncate">
                    <Upload size={13} className="text-cyan-400 shrink-0" />
                    <span>Kéo thả ảnh PNG/JPG/WebP ≤ 5MB hoặc bấm chọn tệp</span>
                  </span>
                  <span className="px-2 py-0.5 rounded-lg bg-slate-800 text-[11px] font-bold text-cyan-200 shrink-0">
                    Chọn ảnh
                  </span>
                </div>
              )}
              {attachError && (
                <div className="text-xs text-rose-300 font-semibold">{attachError}</div>
              )}
            </div>

            {/* Non-Promo Details (Prize, Fee, Max Teams, Deadline, CTA, Teaser, Theme) */}
            {!isPromotion && (
              <div className="space-y-3 pt-3 border-t border-slate-800/80">
                <div className="text-xs font-bold text-amber-200">
                  Chi tiết {typeMeta.label} &amp; Nút bấm
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[#94a3b8] mb-1">Giải thưởng</label>
                    <input
                      type="text"
                      value={form.event_metadata.prize_pool || ''}
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          event_metadata: { ...prev.event_metadata, prize_pool: e.target.value },
                        }))
                      }
                      placeholder="VD: 15.000.000đ + Cúp"
                      className="w-full rounded-xl bg-slate-900/90 border border-slate-700/90 px-3 py-2 text-xs text-[#f8fafc] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#94a3b8] mb-1">Lệ phí tham gia</label>
                    <input
                      type="text"
                      value={form.event_metadata.entry_fee || ''}
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          event_metadata: { ...prev.event_metadata, entry_fee: e.target.value },
                        }))
                      }
                      placeholder="VD: 500.000đ / đội"
                      className="w-full rounded-xl bg-slate-900/90 border border-slate-700/90 px-3 py-2 text-xs text-[#f8fafc] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#94a3b8] mb-1">Số đội tối đa</label>
                    <input
                      type="number"
                      min={1}
                      max={256}
                      value={form.event_metadata.max_teams ?? ''}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        onChange((prev) => ({
                          ...prev,
                          event_metadata: {
                            ...prev.event_metadata,
                            max_teams: val === '' ? null : Math.max(1, Number(val)),
                          },
                        }));
                      }}
                      placeholder="VD: 16"
                      className="w-full rounded-xl bg-slate-900/90 border border-slate-700/90 px-3 py-2 text-xs font-mono text-[#f8fafc] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#94a3b8] mb-1">Hạn đăng ký</label>
                    <DateInput
                      type="date"
                      value={form.event_metadata.registration_deadline || ''}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        onChange((prev) => ({
                          ...prev,
                          event_metadata: {
                            ...prev.event_metadata,
                            registration_deadline: e.target.value,
                          },
                        }))
                      }
                      className="w-full rounded-xl bg-slate-900/90 border border-slate-700/90 px-3 py-2 text-xs font-mono text-[#f8fafc] focus:outline-none [color-scheme:dark]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#94a3b8] mb-1">Chữ trên nút bấm</label>
                    <input
                      type="text"
                      value={form.cta_label}
                      onChange={(e) => onChange((prev) => ({ ...prev, cta_label: e.target.value }))}
                      className="w-full rounded-xl bg-slate-900/90 border border-slate-700/90 px-3 py-2 text-xs text-[#f8fafc] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#94a3b8] mb-1 flex items-center gap-1">
                      <Link2 size={10} className="text-cyan-400" />
                      <span>Đường dẫn khi khách bấm</span>
                    </label>
                    <input
                      type="text"
                      value={form.cta_url}
                      onChange={(e) => onChange((prev) => ({ ...prev, cta_url: e.target.value }))}
                      className="w-full rounded-xl bg-slate-900/90 border border-slate-700/90 px-3 py-2 text-xs font-mono text-cyan-200 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Teaser countdown */}
                <div className="rounded-xl bg-slate-900/70 border border-slate-800 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
                      <Clock size={13} className="text-amber-400" />
                      <span>Quảng bá sớm kèm đồng hồ đếm ngược</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isTeaser}
                      onClick={handleToggleTeaserMode}
                      className={`relative inline-flex h-5 w-10 items-center rounded-full cursor-pointer ${
                        isTeaser ? 'bg-amber-400' : 'bg-slate-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-slate-950 transition-transform ${
                          isTeaser ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                  {isTeaser && (
                    <DateInput
                      type="datetime-local"
                      value={form.teaser_start_at}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        onChange((prev) => ({ ...prev, teaser_start_at: e.target.value }))
                      }
                      className="w-full rounded-xl bg-[#090d16] border border-amber-500/45 px-3 py-1.5 text-xs font-mono text-[#f8fafc] [color-scheme:dark]"
                    />
                  )}
                </div>

                {/* Theme Picker */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold text-amber-200 flex items-center gap-1">
                    <Palette size={11} />
                    <span>Phong cách màu Poster AI:</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {suggestedThemes.map((themeId) => {
                      const tMeta = POSTER_THEME_META[themeId];
                      const active = form.poster_theme === themeId;
                      return (
                        <button
                          key={themeId}
                          type="button"
                          onClick={() => onChange((prev) => ({ ...prev, poster_theme: themeId }))}
                          className={`px-2 py-1.5 rounded-lg border text-xs font-bold cursor-pointer bg-gradient-to-br ${tMeta.previewGradient} ${
                            active ? 'border-amber-400 text-white' : 'border-slate-700 text-slate-300'
                          }`}
                        >
                          {tMeta.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Floor Guard + A/B Testing Toggles */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-2 border-t border-slate-800/80">
              {isPromotion && (
                <div className="rounded-xl bg-slate-900/75 border border-slate-800 p-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
                    <div className="text-xs font-bold text-slate-200 truncate">
                      Giữ giá sàn an toàn ≥ 60%
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={!form.allow_floor_override}
                    onClick={handleToggleFloorGuard}
                    className={`relative inline-flex h-5 w-10 shrink-0 items-center rounded-full cursor-pointer ${
                      !form.allow_floor_override ? 'bg-emerald-500' : 'bg-amber-500/50'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-slate-950 transition-transform ${
                        !form.allow_floor_override ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              )}

              <div className="rounded-xl bg-slate-900/75 border border-slate-800 p-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FlaskConical size={14} className="text-cyan-400 shrink-0" />
                  <div className="text-xs font-bold text-slate-200 truncate">
                    So sánh 2 mẫu quảng cáo (A/B)
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(form.ab_test_enabled)}
                  onClick={() =>
                    onChange((prev) => ({ ...prev, ab_test_enabled: !prev.ab_test_enabled }))
                  }
                  className={`relative inline-flex h-5 w-10 shrink-0 items-center rounded-full cursor-pointer ${
                    form.ab_test_enabled ? 'bg-cyan-400' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-slate-950 transition-transform ${
                      form.ab_test_enabled ? 'translate-x-5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* CLEAN WIZARD STEP 1 FOOTER: Hủy | ✨ Để AI tạo Bài viết & Poster → */}
      <div className="pt-4 border-t border-slate-800/80 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3">
        {onCancel ? (
          <button
            type="button"
            disabled={generating}
            onClick={onCancel}
            className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs sm:text-sm font-bold text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
          >
            Hủy
          </button>
        ) : (
          <span />
        )}

        <button
          type="button"
          disabled={!canSubmit}
          onClick={onSubmitDraft}
          className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 hover:from-emerald-400 hover:via-teal-300 hover:to-cyan-300 text-slate-950 font-black text-sm shadow-[0_0_26px_rgba(16,185,129,0.4)] hover:shadow-[0_0_34px_rgba(6,182,212,0.52)] transition-all disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
        >
          {generating ? (
            <>
              <Loader2 size={17} className="animate-spin text-slate-950 shrink-0" />
              <span className="text-slate-950">Đang tạo Bài viết &amp; Poster tự động...</span>
            </>
          ) : (
            <>
              <Sparkles size={17} className="text-slate-950 shrink-0" />
              <span className="text-slate-950">✨ Để AI tạo Bài viết &amp; Poster →</span>
            </>
          )}
        </button>
      </div>
    </section>
  );
}
