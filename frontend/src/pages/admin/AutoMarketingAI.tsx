import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  Info,
  X,
  Trophy,
  BarChart3,
  ArrowLeft,
  Lightbulb,
  Megaphone,
  Bot,
  HelpCircle,
  Sliders,
  Check,
  ArrowRight,
} from 'lucide-react';
import apiClient from '../../services/apiClient';
import { subscribeMarketingUpdates, subscribePricingUpdates } from '../../utils/pricingSocket';
import TopMarketingHeader from './auto-marketing/TopMarketingHeader';
import McpPipelineTracker from './auto-marketing/McpPipelineTracker';
import IdeaComposerPanel, {
  type WinbackCycleSummary,
} from './auto-marketing/IdeaComposerPanel';
import CampaignStudioPanel, {
  type ManualEditPayload,
} from './auto-marketing/CampaignStudioPanel';
import CampaignSyncLogsTable from './auto-marketing/CampaignSyncLogsTable';
import TraceDebugDrawer from './auto-marketing/TraceDebugDrawer';
import TournamentsManagerPanel from './auto-marketing/TournamentsManagerPanel';
import EventDripTimelineModal, {
  type EventDripTarget,
} from './auto-marketing/EventDripTimelineModal';
import MarketingFunnelDashboard from './auto-marketing/MarketingFunnelDashboard';
import AutomationHubPanel, {
  type AutomationInnerTab,
} from './auto-marketing/AutomationHubPanel';
import {
  normalizeAdminTournament,
  type AdminTournament,
} from './auto-marketing/phase2Types';
import type {
  AbVariantsMap,
  ActiveLearningInsight,
  BranchWeatherItem,
  CatalogBranchLite,
  CatalogFieldLite,
  CreationMode,
  DatasetMeta,
  GuardrailsConfig,
  IdeaComposerFormState,
  MarketingCampaign,
  McpPipelineStep,
  MediaSlot,
  PosterSource,
  RecommendedTournamentPayload,
  RegenerateScope,
  VacantSlotItem,
} from './auto-marketing/types';
import {
  AVAILABLE_BRANCHES,
  CAMPAIGN_TYPE_META,
  DEFAULT_DATASET_META,
  cleanEventMetadataForApi,
  createInitialMcpSteps,
  formatVnd,
  getAdminAuthHeaders,
  getAdminDisplayName,
  getNextPosterTheme,
  normalizeActiveLearningInsight,
  normalizeCampaign,
  normalizeIsoForApi,
  normalizeLifecycleStatus,
  normalizeMcpStagesTrace,
  normalizeTimeWindowValue,
  normalizeVacantSlot,
  toDatetimeLocalValue,
} from './auto-marketing/types';

export type MarketingSubTab = 'campaigns' | 'tournaments' | 'automation' | 'funnel';
export type InitialMarketingSubTab = MarketingSubTab | 'studio' | 'leads' | 'news';
type CampaignsViewMode = 'list' | 'wizard';
type WizardStep = 1 | 2 | 3;

const ADVANCED_MODE_STORAGE_KEY = 'sporty_marketing_advanced_mode';

function readInitialAdvancedMode(): boolean {
  try {
    return localStorage.getItem(ADVANCED_MODE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function normalizeInitialSubTab(tab?: InitialMarketingSubTab): MarketingSubTab {
  if (tab === 'tournaments' || tab === 'automation' || tab === 'funnel' || tab === 'campaigns') {
    return tab;
  }
  if (tab === 'leads' || tab === 'news') {
    return 'automation';
  }
  return 'campaigns';
}

function resolveInitialAutomationTab(tab?: InitialMarketingSubTab): AutomationInnerTab {
  if (tab === 'leads') return 'leads';
  return 'news';
}

export interface AutoMarketingAIProps {
  branches?: CatalogBranchLite[];
  fields?: CatalogFieldLite[];
  initialSubTab?: InitialMarketingSubTab;
  initialViewMode?: CampaignsViewMode;
  openTrigger?: number;
}

interface ToastState {
  type: 'success' | 'error' | 'info';
  message: string;
}

const DEFAULT_SCAN_SECONDS = 525; // 08:45

function createDefaultForm(): IdeaComposerFormState {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const end = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
  return {
    campaign_type: 'PROMOTION',
    display_mode: 'LIVE',
    teaser_start_at: '',
    cta_label: 'Đặt sân áp mã ngay',
    cta_url: '/fields',
    priority: 50,
    event_metadata: {},
    admin_idea_prompt: '',
    start_at: toDatetimeLocalValue(now),
    end_at: toDatetimeLocalValue(end),
    branch_id: 1,
    branch_name: 'SPORTY Quận 1',
    sport_types: ['Bóng đá', 'Cầu lông'],
    applicable_time_window: '08:00-11:00',
    discount_percent: 25,
    bonus_perks: ['Miễn phí nước uống'],
    target_placements: ['HOMEPAGE_HERO', 'COURT_GRID'],
    price_floor_pct: 60,
    allow_floor_override: false,
    poster_theme: 'emerald_stadium',
    ab_test_enabled: false,
  };
}

function extractErrorMessage(err: unknown, fallback: string): string {
  const e = err as {
    response?: {
      status?: number;
      data?: { detail?: string; message?: string; error?: string; status?: string };
    };
    message?: string;
  };
  if (e?.response?.status === 403 || e?.response?.status === 401) {
    return 'Yêu cầu quyền Quản trị viên (Admin JWT - Role 1) để truy cập AI Auto Marketing Studio.';
  }
  if (e?.response?.status === 413) {
    return (
      e?.response?.data?.detail ||
      e?.response?.data?.message ||
      'Dung lượng ảnh tải lên vượt quá giới hạn tối đa 5MB. Vui lòng nén hoặc chọn ảnh nhỏ hơn.'
    );
  }
  return (
    e?.response?.data?.detail ||
    e?.response?.data?.message ||
    e?.response?.data?.error ||
    fallback
  );
}

export default function AutoMarketingAI({
  branches = [],
  fields = [],
  initialSubTab = 'campaigns',
  initialViewMode = 'list',
  openTrigger = 0,
}: AutoMarketingAIProps) {
  const [activeSubTab, setActiveSubTab] = useState<MarketingSubTab>(() =>
    normalizeInitialSubTab(initialSubTab)
  );
  const [automationInnerTab, setAutomationInnerTab] = useState<AutomationInnerTab>(() =>
    resolveInitialAutomationTab(initialSubTab)
  );
  const [viewMode, setViewMode] = useState<CampaignsViewMode>(initialViewMode);
  const [wizardStep, setWizardStep] = useState<WizardStep>(1);
  const [dismissedTodayTip, setDismissedTodayTip] = useState<boolean>(false);
  const [guideModalOpen, setGuideModalOpen] = useState<boolean>(false);
  const [advancedMode, setAdvancedMode] = useState<boolean>(() => readInitialAdvancedMode());
  const [approvingCode, setApprovingCode] = useState<string | null>(null);
  const [tournamentBadgeStats, setTournamentBadgeStats] = useState<{
    lowRegAlerts: number;
    bankRefundPending: number;
  }>({ lowRegAlerts: 0, bankRefundPending: 0 });
  const [newLeadsCount, setNewLeadsCount] = useState<number>(0);
  const [activeLearningInsight, setActiveLearningInsight] =
    useState<ActiveLearningInsight | null>(null);
  const [prefillTournamentRec, setPrefillTournamentRec] =
    useState<RecommendedTournamentPayload | null>(null);
  const [dripModalOpen, setDripModalOpen] = useState(false);
  const [dripTarget, setDripTarget] = useState<EventDripTarget | null>(null);
  const [generatingAbVariant, setGeneratingAbVariant] = useState<boolean>(false);
  const [runningWinback, setRunningWinback] = useState<boolean>(false);
  const [winbackResult, setWinbackResult] = useState<WinbackCycleSummary | null>(null);
  const [loadingChampion, setLoadingChampion] = useState<boolean>(false);

  const [creationMode, setCreationMode] = useState<CreationMode>('ADMIN_IDEA_COPILOT');
  const [countdownSeconds, setCountdownSeconds] = useState<number>(DEFAULT_SCAN_SECONDS);
  const [datasetsMeta, setDatasetsMeta] = useState<DatasetMeta>(DEFAULT_DATASET_META);
  const [weatherList, setWeatherList] = useState<BranchWeatherItem[]>([]);
  const [guardrails] = useState<GuardrailsConfig>({ floor_pct: 60, ceiling_pct: 110 });

  // MCP Pipeline & Layer 8 Trace state
  const [mcpSteps, setMcpSteps] = useState<McpPipelineStep[]>(() => createInitialMcpSteps());
  const [rawMcpStagesTrace, setRawMcpStagesTrace] = useState<Record<string, unknown> | null>(null);
  const [traceId, setTraceId] = useState<string | null>(null);
  const [cacheStatus, setCacheStatus] = useState<string>('BYPASS');

  // Data state
  const [vacantSlots, setVacantSlots] = useState<VacantSlotItem[]>([]);
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null);
  const [form, setForm] = useState<IdeaComposerFormState>(() => createDefaultForm());
  const [attachedPosterFile, setAttachedPosterFile] = useState<File | null>(null);
  const [campaigns, setCampaigns] = useState<MarketingCampaign[]>([]);
  const [activeCampaign, setActiveCampaign] = useState<MarketingCampaign | null>(null);

  // Loading states
  const [scanning, setScanning] = useState<boolean>(true);
  const [loadingCampaigns, setLoadingCampaigns] = useState<boolean>(false);
  const [generating, setGenerating] = useState<boolean>(false);
  const [regenerating, setRegenerating] = useState<boolean>(false);
  const [regeneratingScope, setRegeneratingScope] = useState<RegenerateScope | null>(null);
  const [cyclingPoster, setCyclingPoster] = useState<boolean>(false);
  const [uploadingSlot, setUploadingSlot] = useState<MediaSlot | null>(null);
  const [switchingPosterSource, setSwitchingPosterSource] = useState<boolean>(false);
  const [savingEdit, setSavingEdit] = useState<boolean>(false);
  const [publishing, setPublishing] = useState<boolean>(false);
  const [revokingCode, setRevokingCode] = useState<string | null>(null);

  // Drawer & Toast state
  const [traceDrawerOpen, setTraceDrawerOpen] = useState<boolean>(false);
  const [traceStepIndex, setTraceStepIndex] = useState<number>(0);
  const [toast, setToast] = useState<ToastState | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const socketRefreshTimerRef = useRef<number | null>(null);
  const composerSectionRef = useRef<HTMLElement | null>(null);

  const handleChangeAdvancedMode = useCallback((next: boolean) => {
    setAdvancedMode(next);
    try {
      localStorage.setItem(ADVANCED_MODE_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage quota errors
    }
    if (!next) {
      setTraceDrawerOpen(false);
    }
  }, []);

  // Close Quick-Guide modal on Escape
  useEffect(() => {
    if (!guideModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGuideModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [guideModalOpen]);

  const showToast = useCallback((type: ToastState['type'], message: string) => {
    setToast({ type, message });
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 5500);
  }, []);

  // 1. Fetch Live Branch Weather (graceful parallel fallback)
  const fetchWeather = useCallback(async () => {
    const targetBranches = AVAILABLE_BRANCHES.filter((b) => b.id !== null) as Array<{
      id: number;
      name: string;
      short: string;
    }>;
    try {
      const results = await Promise.all(
        targetBranches.map(async (b) => {
          try {
            const res = await apiClient.get('/api/ai/weather', {
              params: { branch_id: b.id },
              headers: getAdminAuthHeaders(),
              timeout: 8000,
            });
            const d = (res.data || {}) as Record<string, unknown>;
            const temp = Number(d.temperature_c ?? d.temperature ?? d.temp ?? 31.5);
            const rainRaw = d.rain_probability_num ?? d.rain_probability ?? d.rain_chance ?? 15;
            const rainNum =
              typeof rainRaw === 'number'
                ? Math.round(rainRaw)
                : Number(String(rainRaw).match(/\d+/)?.[0] ?? 15);
            const cond = String(d.condition ?? d.description ?? d.weather ?? 'Nắng nhẹ');
            return {
              branch_id: b.id,
              branch_name: b.name,
              short_name: b.short,
              temperature_c: Number.isFinite(temp) ? temp : 31.5,
              rain_probability_num: Number.isFinite(rainNum) ? rainNum : 15,
              rain_probability: `${Number.isFinite(rainNum) ? rainNum : 15}%`,
              condition: cond,
              is_raining: Boolean(d.is_raining ?? rainNum >= 50),
            } as BranchWeatherItem;
          } catch {
            return null;
          }
        })
      );
      const valid = results.filter((x): x is BranchWeatherItem => x !== null);
      if (valid.length > 0) {
        setWeatherList(valid);
      }
    } catch {
      // Keep graceful defaults in header
    }
  }, []);

  // Sync external Dashboard triggers (e.g. "+ Tạo chiến dịch mới" or "Mở Kho chiến dịch")
  useEffect(() => {
    if (!openTrigger) return;
    setActiveSubTab(normalizeInitialSubTab(initialSubTab));
    if (initialViewMode === 'wizard') {
      setForm(createDefaultForm());
      setActiveCampaign(null);
      setAttachedPosterFile(null);
      setViewMode('wizard');
      setWizardStep(1);
    } else {
      setViewMode('list');
      setWizardStep(1);
    }
  }, [openTrigger, initialSubTab, initialViewMode]);

  // 2. Fetch Unified Campaigns Repository: AI DB (/api/ai/marketing/campaigns) merged with Live Website Banners (/api/promotions/active-banners)
  const fetchCampaigns = useCallback(
    async (options?: {
      silent?: boolean;
      autoSelectFirst?: boolean;
      selectCampaignCode?: string;
    }) => {
      if (!options?.silent) setLoadingCampaigns(true);
      try {
        const headers = getAdminAuthHeaders();
        const [aiRes, liveRes] = await Promise.allSettled([
          apiClient.get('/api/ai/marketing/campaigns', {
            params: { limit: 100 },
            headers,
            timeout: 15000,
          }),
          apiClient.get('/api/promotions/active-banners', {
            headers,
            timeout: 10000,
          }),
        ]);

        const rawAiList: Record<string, unknown>[] =
          aiRes.status === 'fulfilled' && Array.isArray(aiRes.value.data?.campaigns)
            ? aiRes.value.data.campaigns
            : [];
        const rawLiveBanners: Record<string, unknown>[] =
          liveRes.status === 'fulfilled'
            ? Array.isArray(liveRes.value.data?.banners)
              ? liveRes.value.data.banners
              : Array.isArray(liveRes.value.data?.data)
                ? liveRes.value.data.data
                : []
            : [];

        // Build lookup map of banners currently verified LIVE on Customer Homepage
        const liveByCampaignCode = new Map<string, Record<string, unknown>>();
        const liveByVoucherCode = new Map<string, Record<string, unknown>>();
        for (const b of rawLiveBanners) {
          const cCode = String(b.campaignCode ?? b.campaign_code ?? '').trim();
          const vCode = String(b.voucherCode ?? b.voucher_code ?? b.code ?? '')
            .trim()
            .toUpperCase();
          if (cCode) liveByCampaignCode.set(cCode, b);
          if (vCode) liveByVoucherCode.set(vCode, b);
        }

        const matchedLiveIds = new Set<string>();
        const normalizedAi: MarketingCampaign[] = rawAiList.map((item) => {
          const camp = normalizeCampaign(item);
          const matchedLive =
            liveByCampaignCode.get(camp.campaign_code) ||
            (camp.voucher_code ? liveByVoucherCode.get(camp.voucher_code.toUpperCase()) : undefined);
          if (matchedLive) {
            const promoId = Number(matchedLive.promotionId ?? matchedLive.id ?? 0) || null;
            if (promoId) matchedLiveIds.add(String(promoId));
            const liveC = String(matchedLive.campaignCode ?? matchedLive.campaign_code ?? '').trim();
            if (liveC) matchedLiveIds.add(liveC);
            return {
              ...camp,
              origin_source: 'AI_STUDIO',
              is_live_on_web: true,
              booking_promotion_id: promoId,
              lifecycle_status:
                camp.lifecycle_status === 'DRAFT' ? 'ACTIVE' : camp.lifecycle_status,
            };
          }
          return {
            ...camp,
            origin_source: 'AI_STUDIO',
            is_live_on_web: false,
            booking_promotion_id: null,
          };
        });

        // Surface any banner currently LIVE on Website that only exists in booking-service (zero invisible banners!)
        const webOnlyCampaigns: MarketingCampaign[] = [];
        for (const b of rawLiveBanners) {
          const promoId = Number(b.promotionId ?? b.id ?? 0) || null;
          const liveCode = String(
            b.campaignCode ?? b.campaign_code ?? (promoId ? `WEB_PROMO_${promoId}` : '')
          ).trim();
          if (
            (promoId && matchedLiveIds.has(String(promoId))) ||
            (liveCode && matchedLiveIds.has(liveCode))
          ) {
            continue;
          }
          const synthetic = normalizeCampaign({
            id: promoId,
            campaign_code: liveCode || `WEB_PROMO_${Date.now()}`,
            campaign_type: b.campaignType ?? b.campaign_type ?? 'PROMOTION',
            display_mode: b.displayMode ?? b.display_mode ?? 'LIVE',
            campaign_title:
              b.headline ??
              b.title ??
              b.homepageBannerHeadline ??
              b.description ??
              `Khuyến mãi ${b.voucherCode ?? b.code ?? ''}`.trim(),
            homepage_banner_headline:
              b.headline ?? b.title ?? b.homepageBannerHeadline ?? '',
            homepage_banner_subtext:
              b.subtext ?? b.subtitle ?? b.description ?? '',
            social_post_content: b.description ?? b.subtext ?? '',
            voucher_code: b.voucherCode ?? b.voucher_code ?? b.code ?? '',
            discount_percent: Number(
              b.discountPercent ?? b.discount_percent ?? b.discount_percentage ?? 0
            ),
            branch_name: b.branchName ?? b.branch_name ?? 'Toàn hệ thống',
            sport_types: b.sportType ?? b.sport_types ?? 'Đa bộ môn',
            applicable_time_window: b.applicableTimeWindow ?? b.applicable_time_window ?? 'Cả ngày',
            start_at: b.startAt ?? b.start_at ?? b.startDate ?? null,
            end_at: b.endAt ?? b.end_at ?? b.endDate ?? null,
            poster_image_path: b.posterImageUrl ?? b.poster_image_url ?? '',
            banner_image_path: b.bannerWideUrl ?? b.banner_wide_url ?? '',
            target_placements: Array.isArray(b.displayPlacements ?? b.display_placements)
              ? b.displayPlacements ?? b.display_placements
              : ['HOMEPAGE_HERO'],
            status: 'SYNCED',
            sync_status: 'SYNCED_BOOKING_SERVICE',
            lifecycle_status: 'ACTIVE',
            used_count: Number(b.usedCount ?? b.used_count ?? 0),
            revenue_generated: 0,
            created_by: 'Booking Service',
          });
          webOnlyCampaigns.push({
            ...synthetic,
            origin_source: 'WEB_PROMOTION',
            is_live_on_web: true,
            booking_promotion_id: promoId,
          });
        }

        const merged = [...webOnlyCampaigns, ...normalizedAi];
        setCampaigns(merged);

        // Keep activeCampaign synchronized with freshest live metrics/status
        setActiveCampaign((prev) => {
          if (options?.selectCampaignCode) {
            const target = merged.find((c) => c.campaign_code === options.selectCampaignCode);
            if (target) return { ...target, poster_cache_ts: Date.now() };
          }
          if (!prev) {
            return options?.autoSelectFirst && merged.length > 0 ? merged[0] : null;
          }
          const fresh = merged.find((c) => c.campaign_code === prev.campaign_code);
          if (!fresh) return prev;
          return {
            ...prev,
            ...fresh,
            poster_cache_ts:
              fresh.version_no !== prev.version_no ? Date.now() : prev.poster_cache_ts,
          };
        });
      } catch (err) {
        if (!options?.silent) {
          console.error('[AutoMarketingAI] Lỗi tải danh sách chiến dịch:', err);
        }
      } finally {
        if (!options?.silent) setLoadingCampaigns(false);
      }
    },
    []
  );

  // Silent badge prefetch for Sub-tab 2 (Tournaments alerts/refunds), Sub-tab 3 (NEW Leads), & Phase 3 Active Learning Insights
  const fetchSubTabBadges = useCallback(async () => {
    const headers = getAdminAuthHeaders();
    const [tourRes, leadRes, insightRes] = await Promise.allSettled([
      apiClient.get('/api/admin/tournaments', { headers, timeout: 10000 }),
      apiClient.get('/api/admin/marketing/leads', {
        params: { limit: 1, offset: 0 },
        headers,
        timeout: 10000,
      }),
      apiClient.get('/api/ai/marketing/active-learning/insights', {
        headers,
        timeout: 10000,
      }),
    ]);

    if (tourRes.status === 'fulfilled') {
      const rawT = Array.isArray(tourRes.value.data)
        ? tourRes.value.data
        : Array.isArray(tourRes.value.data?.tournaments)
          ? tourRes.value.data.tournaments
          : Array.isArray(tourRes.value.data?.data)
            ? tourRes.value.data.data
            : [];
      const normalized = rawT.map((item: Record<string, unknown>) =>
        normalizeAdminTournament(item)
      );
      setTournamentBadgeStats({
        lowRegAlerts: normalized.filter((t) => t.low_registration_alert).length,
        bankRefundPending: normalized.reduce(
          (sum, t) => sum + Number(t.bank_refund_pending_count || 0),
          0
        ),
      });
    }

    if (leadRes.status === 'fulfilled') {
      const statsObj = (leadRes.value.data?.stats ?? {}) as Record<string, unknown>;
      const newCount = Number(statsObj.new ?? statsObj.NEW ?? 0);
      if (Number.isFinite(newCount)) {
        setNewLeadsCount(newCount);
      }
    }

    if (insightRes.status === 'fulfilled') {
      const insightObj =
        insightRes.value.data?.active_learning_insight ??
        insightRes.value.data?.insights ??
        insightRes.value.data;
      const normalizedInsight = normalizeActiveLearningInsight(insightObj);
      if (normalizedInsight) {
        setActiveLearningInsight(normalizedInsight);
      }
    }
  }, []);

  // 3. Fetch Low-Occupancy ML Opportunities (GET /api/ai/marketing/opportunities)
  const fetchOpportunities = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) setScanning(true);
      try {
        const res = await apiClient.get('/api/ai/marketing/opportunities', {
          params: { occupancy_threshold: 45 },
          headers: getAdminAuthHeaders(),
          timeout: 25000,
        });
        const data = (res.data || {}) as Record<string, unknown>;

        if (data.trace_id) setTraceId(String(data.trace_id));
        if (data.cache_status) setCacheStatus(String(data.cache_status));

        const stageTrace = data.mcp_stages_trace as Record<string, unknown> | undefined;
        if (stageTrace) {
          setRawMcpStagesTrace(stageTrace);
          setMcpSteps((prev) => normalizeMcpStagesTrace(stageTrace, prev, true));
        }

        const modelMetrics = (data.model_metrics ?? {}) as Record<string, unknown>;
        const rfMetrics = (modelMetrics.random_forest ?? modelMetrics) as Record<string, unknown>;
        setDatasetsMeta((prev) => ({
          ...prev,
          historical_rows: Number(data.historical_records_scanned ?? prev.historical_rows ?? 18360),
          rf_mae: Number(rfMetrics.MAE ?? rfMetrics.mae ?? prev.rf_mae ?? 0.0446),
          rf_wape: Number(rfMetrics.WAPE_percent ?? rfMetrics.wape ?? prev.rf_wape ?? 8.02),
        }));

        const rawOpps = (data.opportunities ?? []) as Array<Record<string, unknown>>;
        const normalizedSlots = Array.isArray(rawOpps)
          ? rawOpps.map((item, idx) => normalizeVacantSlot(item, idx))
          : [];
        setVacantSlots(normalizedSlots);
        setCountdownSeconds(DEFAULT_SCAN_SECONDS);
        return normalizedSlots;
      } catch (err) {
        if (!options?.silent) {
          showToast(
            'error',
            extractErrorMessage(
              err,
              'Không thể quét cơ hội giờ vắng từ AI Service (GET /api/ai/marketing/opportunities).'
            )
          );
        }
        return null;
      } finally {
        if (!options?.silent) setScanning(false);
      }
    },
    [showToast]
  );

  // Initial Load
  useEffect(() => {
    void fetchOpportunities();
    void fetchCampaigns({ autoSelectFirst: true });
    void fetchWeather();
    void fetchSubTabBadges();
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (socketRefreshTimerRef.current) window.clearTimeout(socketRefreshTimerRef.current);
    };
  }, [fetchOpportunities, fetchCampaigns, fetchWeather, fetchSubTabBadges]);

  // Countdown Auto-Rescan Timer
  useEffect(() => {
    const timer = window.setInterval(() => {
      setCountdownSeconds((prev) => {
        if (prev <= 1) {
          void fetchOpportunities({ silent: true });
          void fetchCampaigns({ silent: true });
          return DEFAULT_SCAN_SECONDS;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [fetchOpportunities, fetchCampaigns]);

  // Real-time Socket.io Subscriptions (Phase 2/3 lifecycle & metrics events)
  useEffect(() => {
    const scheduleCampaignsRefresh = () => {
      if (socketRefreshTimerRef.current) {
        window.clearTimeout(socketRefreshTimerRef.current);
      }
      socketRefreshTimerRef.current = window.setTimeout(() => {
        void fetchCampaigns({ silent: true });
      }, 350);
    };

    const unsubMarketing = subscribeMarketingUpdates((evt: Record<string, unknown>) => {
      const eventName = String(evt?.eventName || 'marketing:updated');
      const campCode = String(evt?.campaignCode || evt?.campaignId || '');
      const voucherCode = String(evt?.voucherCode || '');
      const lcRaw = evt?.lifecycleStatus ? String(evt.lifecycleStatus).toUpperCase() : null;

      if (eventName === 'marketing:metrics_updated') {
        const usedCount = evt?.usedCount !== undefined ? Number(evt.usedCount) : undefined;
        const revenueGenerated =
          evt?.revenueGenerated !== undefined ? Number(evt.revenueGenerated) : undefined;

        if (campCode || voucherCode) {
          setCampaigns((prev) =>
            prev.map((c) =>
              (campCode && c.campaign_code === campCode) ||
              (voucherCode && c.voucher_code === voucherCode)
                ? {
                    ...c,
                    used_count: usedCount !== undefined ? usedCount : c.used_count,
                    revenue_generated:
                      revenueGenerated !== undefined ? revenueGenerated : c.revenue_generated,
                  }
                : c
            )
          );
          setActiveCampaign((prev) =>
            prev &&
            ((campCode && prev.campaign_code === campCode) ||
              (voucherCode && prev.voucher_code === voucherCode))
              ? {
                  ...prev,
                  used_count: usedCount !== undefined ? usedCount : prev.used_count,
                  revenue_generated:
                    revenueGenerated !== undefined ? revenueGenerated : prev.revenue_generated,
                }
              : prev
          );
        }

        if (voucherCode && revenueGenerated !== undefined) {
          showToast(
            'info',
            `Socket.io Live: Voucher ${voucherCode} vừa ghi nhận đơn thanh toán! Tổng doanh thu kích cầu: ${formatVnd(revenueGenerated)}`
          );
        }
        scheduleCampaignsRefresh();
        return;
      }

      if (campCode && lcRaw) {
        const nextLc = normalizeLifecycleStatus(lcRaw);
        const nextSync = nextLc === 'REVOKED' ? 'REVOKED' : 'SYNCED_BOOKING_SERVICE';
        setCampaigns((prev) =>
          prev.map((c) =>
            c.campaign_code === campCode
              ? { ...c, lifecycle_status: nextLc, sync_status: nextSync }
              : c
          )
        );
        setActiveCampaign((prev) =>
          prev && prev.campaign_code === campCode
            ? { ...prev, lifecycle_status: nextLc, sync_status: nextSync }
            : prev
        );
      }

      if (eventName === 'marketing:campaign_activated' && (campCode || voucherCode)) {
        showToast(
          'success',
          `Socket.io Live: Chiến dịch ${campCode || voucherCode} đã kích hoạt Đang chạy Live!`
        );
      } else if (eventName === 'marketing:campaign_expired' && (campCode || voucherCode)) {
        showToast(
          'info',
          `Socket.io Live: Chiến dịch ${campCode || voucherCode} đã ${lcRaw === 'REVOKED' ? 'thu hồi' : 'hết hạn'} và tự động gỡ khỏi Trang chủ.`
        );
      }

      scheduleCampaignsRefresh();
    });

    const unsubPricing = subscribePricingUpdates(() => {
      void fetchOpportunities({ silent: true });
    });

    return () => {
      unsubMarketing();
      unsubPricing();
    };
  }, [fetchCampaigns, fetchOpportunities, showToast]);

  // Quick Scan Header CTA: [⚡ Quét Dataset & Gợi Ý Tự Động]
  const handleQuickScanDataset = useCallback(async () => {
    const slots = await fetchOpportunities();
    await Promise.all([fetchCampaigns({ silent: true }), fetchWeather()]);
    if (slots && slots.length > 0) {
      showToast(
        'success',
        `Đã quét xong Dataset ML: phát hiện ${slots.length} khung giờ vắng (<45%) & cập nhật dữ liệu Live!`
      );
    } else if (slots) {
      showToast('info', 'Đã quét xong Dataset ML — hiện chưa có khung giờ trống dưới 45%.');
    }
  }, [fetchOpportunities, fetchCampaigns, fetchWeather, showToast]);

  // Clicking a Radar Slot -> Auto-fill Idea Composer Form
  const handleSelectRadarSlot = useCallback(
    (slot: VacantSlotItem) => {
      setSelectedSlotId(slot.slot_id);
      const normWindow = normalizeTimeWindowValue(slot.applicable_time_window || slot.target_slot);
      setForm((prev) => ({
        ...prev,
        branch_id: slot.branch_id,
        branch_name: slot.branch_name,
        sport_types: [slot.sport_type],
        applicable_time_window: normWindow,
        discount_percent: slot.recommended_discount_pct,
        admin_idea_prompt:
          prev.admin_idea_prompt.trim() ||
          `Chiến dịch kích cầu khung giờ vắng ${normWindow} (${slot.occupancy_pct}% lấp đầy) môn ${slot.sport_type} tại ${slot.branch_name}, giảm ${slot.recommended_discount_pct}% kèm quà tặng nước uống miễn phí`,
      }));
      showToast(
        'info',
        `Đã điền sẵn ${slot.branch_name} • ${slot.sport_type} • ${normWindow} (-${slot.recommended_discount_pct}%) vào form!`
      );
    },
    [showToast]
  );

  // [📤 Upload Custom Media] -> POST /api/ai/marketing/campaigns/{code}/upload-media (multipart/form-data)
  const handleUploadMedia = useCallback(
    async (
      campaign: MarketingCampaign,
      file: File,
      slot: MediaSlot
    ): Promise<{ width?: number; height?: number; size_bytes?: number } | null> => {
      setUploadingSlot(slot);
      try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('media_slot', slot);

        const res = await apiClient.post(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/upload-media`,
          formData,
          {
            headers: {
              ...getAdminAuthHeaders(),
              'Content-Type': 'multipart/form-data',
            },
            timeout: 30000,
          }
        );

        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? {
          ...campaign,
          poster_source: data.poster_source ?? (slot === 'poster' ? 'CUSTOM_UPLOAD' : campaign.poster_source),
          poster_image_path: data.poster_image_path ?? data.posterImageUrl ?? campaign.poster_image_path,
          ai_poster_image_path: data.ai_poster_image_path ?? campaign.ai_poster_image_path,
          custom_poster_image_path: data.custom_poster_image_path ?? campaign.custom_poster_image_path,
          banner_image_path: data.banner_image_path ?? data.bannerImageUrl ?? campaign.banner_image_path,
          version_no: data.version_no ?? campaign.version_no + 1,
        }) as Record<string, unknown>;
        const updated = normalizeCampaign(rawCamp, data);
        updated.poster_cache_ts = Date.now();

        setActiveCampaign(updated);
        setCampaigns((prev) => {
          const exists = prev.some((c) => c.campaign_code === updated.campaign_code);
          return exists
            ? prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
            : [updated, ...prev];
        });

        const w = data.width !== undefined ? Number(data.width) : undefined;
        const h = data.height !== undefined ? Number(data.height) : undefined;
        const sizeBytes = data.size_bytes !== undefined ? Number(data.size_bytes) : undefined;
        const dimsInfo =
          w && h
            ? ` (${w}×${h}px${sizeBytes ? ` • ${Math.max(1, Math.round(sizeBytes / 1024))} KB` : ''})`
            : '';

        showToast(
          'success',
          slot === 'poster'
            ? `Đã tải ảnh Poster tự chọn lên thành công${dimsInfo} • v${updated.version_no}!`
            : `Đã tải ảnh Banner ngang Trang chủ thành công${dimsInfo} • v${updated.version_no}!`
        );
        return { width: w, height: h, size_bytes: sizeBytes };
      } catch (err) {
        showToast(
          'error',
          extractErrorMessage(
            err,
            slot === 'poster'
              ? 'Không thể tải ảnh Poster lên máy chủ. Vui lòng kiểm tra định dạng (PNG/JPG/WebP ≤ 5MB).'
              : 'Không thể tải ảnh Banner ngang lên máy chủ. Vui lòng kiểm tra định dạng (PNG/JPG/WebP ≤ 5MB).'
          )
        );
        return null;
      } finally {
        setUploadingSlot(null);
      }
    },
    [showToast]
  );

  // [✨/📁 Switch Poster Source] -> POST /api/ai/marketing/campaigns/{code}/switch-poster-source
  const handleSwitchPosterSource = useCallback(
    async (campaign: MarketingCampaign, targetSource: PosterSource) => {
      setSwitchingPosterSource(true);
      try {
        const res = await apiClient.post(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/switch-poster-source`,
          { poster_source: targetSource },
          {
            headers: getAdminAuthHeaders(),
            timeout: 15000,
          }
        );

        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? {
          ...campaign,
          poster_source: data.poster_source ?? targetSource,
          poster_image_path: data.poster_image_path ?? data.posterImageUrl ?? campaign.poster_image_path,
          ai_poster_image_path: data.ai_poster_image_path ?? campaign.ai_poster_image_path,
          custom_poster_image_path: data.custom_poster_image_path ?? campaign.custom_poster_image_path,
          banner_image_path: data.banner_image_path ?? data.bannerImageUrl ?? campaign.banner_image_path,
          version_no: data.version_no ?? campaign.version_no + 1,
        }) as Record<string, unknown>;
        const updated = normalizeCampaign(rawCamp, data);
        updated.poster_cache_ts = Date.now();

        setActiveCampaign(updated);
        setCampaigns((prev) =>
          prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
        );

        showToast(
          'success',
          targetSource === 'CUSTOM_UPLOAD'
            ? `Đã chuyển hiển thị sang 📁 Ảnh tự tải lên (v${updated.version_no})!`
            : `Đã chuyển hiển thị về ✨ Poster AI (v${updated.version_no}) — ảnh tự tải vẫn được giữ dự phòng!`
        );
      } catch (err) {
        showToast(
          'error',
          extractErrorMessage(err, 'Không thể chuyển nguồn ảnh Poster lúc này.')
        );
      } finally {
        setSwitchingPosterSource(false);
      }
    },
    [showToast]
  );

  // Execute POST /api/ai/marketing/campaigns/draft (+ optional immediate upload of pre-attached custom poster)
  const executeDraftCampaign = useCallback(
    async (overrideMode?: CreationMode, overrideForm?: IdeaComposerFormState) => {
      const targetForm = overrideForm || form;
      const effectiveMode = overrideMode || creationMode;
      const pendingCustomFile = overrideForm ? null : attachedPosterFile;

      setGenerating(true);
      setRegeneratingScope('FULL');
      try {
        const res = await apiClient.post(
          '/api/ai/marketing/campaigns/draft',
          {
            source_mode: effectiveMode,
            campaign_type: targetForm.campaign_type,
            display_mode: targetForm.display_mode,
            teaser_start_at:
              targetForm.display_mode === 'UPCOMING_TEASER' && targetForm.teaser_start_at
                ? normalizeIsoForApi(targetForm.teaser_start_at)
                : null,
            cta_label: targetForm.cta_label.trim() || null,
            cta_url: targetForm.cta_url.trim() || null,
            priority: Number(targetForm.priority ?? 50),
            event_metadata: cleanEventMetadataForApi(targetForm.event_metadata),
            admin_idea_prompt: targetForm.admin_idea_prompt.trim(),
            branch_id: targetForm.branch_id ?? 1,
            branch_name: targetForm.branch_name,
            sport_types: targetForm.sport_types.join(', '),
            applicable_time_window: targetForm.applicable_time_window,
            start_at: normalizeIsoForApi(targetForm.start_at),
            end_at: normalizeIsoForApi(targetForm.end_at),
            discount_percent: Number(targetForm.discount_percent),
            bonus_perks: targetForm.bonus_perks,
            price_floor_pct: Number(targetForm.price_floor_pct || 60),
            allow_floor_override: Boolean(targetForm.allow_floor_override),
            target_placements: targetForm.target_placements,
            poster_theme: targetForm.poster_theme,
            ab_test_enabled: Boolean(targetForm.ab_test_enabled),
          },
          {
            headers: getAdminAuthHeaders(),
            timeout: 90000,
          }
        );

        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? data) as Record<string, unknown>;
        const normalized = normalizeCampaign(rawCamp, data);
        if (normalized.active_learning_insight) {
          setActiveLearningInsight(normalized.active_learning_insight);
        }

        setActiveCampaign(normalized);
        setCampaigns((prev) => [
          normalized,
          ...prev.filter((c) => c.campaign_code !== normalized.campaign_code),
        ]);

        if (data.trace_id) setTraceId(String(data.trace_id));
        if (data.cache_status) setCacheStatus(String(data.cache_status));
        const stageTrace = data.mcp_stages_trace as Record<string, unknown> | undefined;
        if (stageTrace) {
          setRawMcpStagesTrace(stageTrace);
          setMcpSteps(normalizeMcpStagesTrace(stageTrace));
        }

        if (pendingCustomFile) {
          const uploaded = await handleUploadMedia(normalized, pendingCustomFile, 'poster');
          if (uploaded) {
            setAttachedPosterFile(null);
          }
        } else {
          showToast(
            'success',
            advancedMode
              ? `Đã hoàn tất MCP Stages 1→4: tạo bản nháp ${normalized.campaign_code} (v${normalized.version_no}) & Poster .PNG!`
              : '✨ AI đã tạo xong bài viết & Poster! Hãy xem trước và chỉnh sửa ở Bước 2.'
          );
        }
        setViewMode('wizard');
        setWizardStep(2);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (err) {
        showToast(
          'error',
          extractErrorMessage(
            err,
            'Không thể tạo bài viết tự động lúc này. Vui lòng kiểm tra lại thông tin hoặc thử lại sau.'
          )
        );
      } finally {
        setGenerating(false);
        setRegeneratingScope(null);
      }
    },
    [advancedMode, attachedPosterFile, creationMode, form, handleUploadMedia, showToast]
  );

  // Quick draft directly from a Radar slot in AUTO_DATASET mode
  const handleQuickDraftFromSlot = useCallback(
    (slot: VacantSlotItem) => {
      setSelectedSlotId(slot.slot_id);
      const normWindow = normalizeTimeWindowValue(slot.applicable_time_window || slot.target_slot);
      const nextForm: IdeaComposerFormState = {
        ...form,
        campaign_type: 'PROMOTION',
        display_mode: 'LIVE',
        branch_id: slot.branch_id,
        branch_name: slot.branch_name,
        sport_types: [slot.sport_type],
        applicable_time_window: normWindow,
        discount_percent: slot.recommended_discount_pct,
        admin_idea_prompt: `Chiến dịch tự động kích cầu khung giờ vắng ${normWindow} (${slot.occupancy_pct}% lấp đầy) môn ${slot.sport_type} tại ${slot.branch_name}, giảm ${slot.recommended_discount_pct}%`,
      };
      setForm(nextForm);
      void executeDraftCampaign('AUTO_DATASET', nextForm);
    },
    [form, executeDraftCampaign]
  );

  // [🎨 Đổi mẫu AI] -> POST /api/ai/marketing/campaigns/{code}/regenerate (POSTER_ONLY < 500ms)
  const handleCyclePosterTheme = useCallback(
    async (campaign: MarketingCampaign) => {
      const nextTheme = getNextPosterTheme(campaign.poster_theme, campaign.campaign_type);
      setCyclingPoster(true);
      setRegeneratingScope('POSTER_ONLY');
      try {
        const res = await apiClient.post(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/regenerate`,
          {
            regenerate_scope: 'POSTER_ONLY',
            poster_theme: nextTheme,
          },
          {
            headers: getAdminAuthHeaders(),
            timeout: 20000,
          }
        );

        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? data) as Record<string, unknown>;
        const updated = normalizeCampaign(rawCamp, data);
        updated.poster_cache_ts = Date.now();

        setActiveCampaign(updated);
        setCampaigns((prev) =>
          prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
        );

        if (data.trace_id) setTraceId(String(data.trace_id));
        const stageTrace = data.mcp_stages_trace as Record<string, unknown> | undefined;
        if (stageTrace) {
          setRawMcpStagesTrace(stageTrace);
          setMcpSteps((prev) => normalizeMcpStagesTrace(stageTrace, prev, true));
        }

        const stage4Ms = Number((stageTrace?.stage4_ms as number | undefined) ?? 0);
        showToast(
          'success',
          `Đã đổi mẫu Poster AI sang "${nextTheme}" (v${updated.version_no}${stage4Ms > 0 ? ` • ${stage4Ms.toFixed(0)}ms CPU` : ''})!`
        );
      } catch (err) {
        showToast(
          'error',
          extractErrorMessage(err, 'Không thể đổi mẫu Poster AI lúc này.')
        );
      } finally {
        setCyclingPoster(false);
        setRegeneratingScope(null);
      }
    },
    [showToast]
  );

  // [🔄 Tạo lại / Bổ sung ý tưởng] -> POST /api/ai/marketing/campaigns/{code}/regenerate (CONTENT_ONLY / FULL)
  const handleRegenerateCampaign = useCallback(
    async (
      campaign: MarketingCampaign,
      scope: RegenerateScope,
      revisionNote: string,
      options?: { preserve_custom_poster?: boolean }
    ) => {
      setRegenerating(true);
      setRegeneratingScope(scope);
      try {
        const body: Record<string, unknown> = {
          regenerate_scope: scope,
          revision_note:
            revisionNote ||
            'Tinh chỉnh nội dung cuốn hút, súc tích và rõ thông tin hơn cho khách hàng',
        };
        if (options?.preserve_custom_poster !== undefined) {
          body.preserve_custom_poster = options.preserve_custom_poster;
        }

        const res = await apiClient.post(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/regenerate`,
          body,
          {
            headers: getAdminAuthHeaders(),
            timeout: 90000,
          }
        );

        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? data) as Record<string, unknown>;
        const updated = normalizeCampaign(rawCamp, data);
        updated.poster_cache_ts = Date.now();

        setActiveCampaign(updated);
        setCampaigns((prev) =>
          prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
        );

        if (data.trace_id) setTraceId(String(data.trace_id));
        const stageTrace = data.mcp_stages_trace as Record<string, unknown> | undefined;
        if (stageTrace) {
          setRawMcpStagesTrace(stageTrace);
          setMcpSteps((prev) => normalizeMcpStagesTrace(stageTrace, prev, true));
        }

        showToast(
          'success',
          `Đã tái sinh chiến dịch ${updated.campaign_code} → v${updated.version_no} (${scope}) • Ragas ${updated.ragas_faithfulness.toFixed(2)}!`
        );
      } catch (err) {
        showToast(
          'error',
          extractErrorMessage(err, 'Không thể tái sinh nội dung chiến dịch lúc này.')
        );
      } finally {
        setRegenerating(false);
        setRegeneratingScope(null);
      }
    },
    [showToast]
  );

  // [✏️ Chỉnh sửa trực tiếp] -> PUT /api/ai/marketing/campaigns/{code}
  const handleSaveManualEdit = useCallback(
    async (
      campaignCode: string,
      payload: ManualEditPayload & { display_placements?: string[] }
    ) => {
      setSavingEdit(true);
      const isCustom =
        activeCampaign?.campaign_code === campaignCode &&
        activeCampaign?.poster_source === 'CUSTOM_UPLOAD';
      const placementsUpdate = Array.isArray(payload.display_placements)
        ? {
            display_placements: payload.display_placements,
            target_placements: payload.display_placements,
          }
        : {};
      try {
        const res = await apiClient.put(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaignCode)}`,
          {
            ...payload,
            ...placementsUpdate,
            rerender_poster: !isCustom,
          },
          {
            headers: getAdminAuthHeaders(),
            timeout: 30000,
          }
        );

        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? data) as Record<string, unknown>;
        const updated = normalizeCampaign(rawCamp, data);
        updated.poster_cache_ts = Date.now();

        setActiveCampaign(updated);
        setCampaigns((prev) =>
          prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
        );

        if (data.trace_id) setTraceId(String(data.trace_id));
        const stageTrace = data.mcp_stages_trace as Record<string, unknown> | undefined;
        if (stageTrace) {
          setRawMcpStagesTrace(stageTrace);
          setMcpSteps((prev) => normalizeMcpStagesTrace(stageTrace, prev, true));
        }

        showToast(
          'success',
          updated.poster_source === 'CUSTOM_UPLOAD'
            ? `Đã lưu chỉnh sửa trực tiếp (v${updated.version_no}) — giữ nguyên ảnh tự tải lên!`
            : `Đã lưu chỉnh sửa trực tiếp (v${updated.version_no}) & cập nhật lại Poster .PNG!`
        );
      } catch (err) {
        showToast(
          'error',
          extractErrorMessage(err, 'Không thể lưu chỉnh sửa chiến dịch lúc này.')
        );
      } finally {
        setSavingEdit(false);
      }
    },
    [activeCampaign?.campaign_code, activeCampaign?.poster_source, showToast]
  );

  // [✅ Duyệt & Phát Hành] -> POST /api/ai/marketing/campaigns/{code}/approve
  const handleApproveAndPublish = useCallback(
    async (campaign: MarketingCampaign) => {
      setPublishing(true);
      setApprovingCode(campaign.campaign_code);
      try {
        const res = await apiClient.post(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/approve`,
          { usage_limit: campaign.usage_limit || 50 },
          {
            headers: getAdminAuthHeaders(),
            timeout: 25000,
          }
        );

        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? data) as Record<string, unknown>;
        const updated = normalizeCampaign(rawCamp, data);

        setActiveCampaign(updated);
        setCampaigns((prev) => {
          const exists = prev.some((c) => c.campaign_code === updated.campaign_code);
          return exists
            ? prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
            : [updated, ...prev];
        });

        if (data.trace_id) setTraceId(String(data.trace_id));
        const stageTrace = data.mcp_stages_trace as Record<string, unknown> | undefined;
        if (stageTrace) {
          setRawMcpStagesTrace(stageTrace);
          setMcpSteps((prev) => normalizeMcpStagesTrace(stageTrace, prev, true));
        }

        const cTypeMeta = CAMPAIGN_TYPE_META[updated.campaign_type];
        showToast(
          'success',
          updated.campaign_type === 'PROMOTION' || updated.discount_percent > 0
            ? `🚀 Đã đăng chiến dịch khuyến mãi "${updated.voucher_code}" (-${updated.discount_percent}%) lên Website SPORTY!`
            : `🚀 Đã đăng ${cTypeMeta.emoji} ${cTypeMeta.label} "${updated.campaign_title}" lên Website SPORTY!`
        );
        void fetchCampaigns({ silent: true });
      } catch (err) {
        showToast(
          'error',
          extractErrorMessage(
            err,
            'Không thể đăng chiến dịch lên Website lúc này. Vui lòng thử lại.'
          )
        );
      } finally {
        setPublishing(false);
        setApprovingCode(null);
      }
    },
    [fetchCampaigns, showToast]
  );

  // [Thu hồi / Dừng sớm] -> POST /api/ai/marketing/campaigns/{code}/revoke (or PUT /api/admin/promotions/:id for web-only banners)
  const handleRevokeCampaign = useCallback(
    async (campaign: MarketingCampaign) => {
      setRevokingCode(campaign.campaign_code);
      try {
        if (campaign.origin_source === 'WEB_PROMOTION' && campaign.booking_promotion_id) {
          await apiClient.put(
            `/api/admin/promotions/${campaign.booking_promotion_id}`,
            { is_active: false },
            {
              headers: getAdminAuthHeaders(),
              timeout: 15000,
            }
          );
          setCampaigns((prev) =>
            prev.filter((c) => c.campaign_code !== campaign.campaign_code)
          );
          showToast(
            'success',
            `Đã tắt & gỡ ngay banner "${campaign.campaign_title}" khỏi Trang chủ!`
          );
          void fetchCampaigns({ silent: true });
          return;
        }

        const res = await apiClient.post(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/revoke`,
          {
            revoked_by: getAdminDisplayName(),
            reason: 'Admin dừng sớm chiến dịch từ AI Auto Marketing Studio',
          },
          {
            headers: getAdminAuthHeaders(),
            timeout: 20000,
          }
        );

        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? {
          ...campaign,
          status: 'REVOKED',
          sync_status: 'REVOKED',
          lifecycle_status: 'REVOKED',
        }) as Record<string, unknown>;
        const updated = {
          ...normalizeCampaign(rawCamp, data),
          is_live_on_web: false,
        };

        setCampaigns((prev) =>
          prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
        );
        setActiveCampaign((prev) =>
          prev && prev.campaign_code === updated.campaign_code ? updated : prev
        );

        showToast(
          'success',
          `Đã thu hồi chiến dịch ${updated.campaign_code}${updated.voucher_code ? ` (${updated.voucher_code})` : ''} & gỡ ngay khỏi Trang chủ!`
        );
        void fetchCampaigns({ silent: true });
      } catch (err) {
        showToast(
          'error',
          extractErrorMessage(err, 'Không thể thu hồi chiến dịch lúc này.')
        );
      } finally {
        setRevokingCode(null);
      }
    },
    [fetchCampaigns, showToast]
  );

  // Clone any active/archived campaign into Wizard Step 1 with fresh dates starting today
  const handleCloneCampaign = useCallback(
    (campaign: MarketingCampaign) => {
      const fresh = createDefaultForm();
      setActiveCampaign(null);
      setAttachedPosterFile(null);
      setSelectedSlotId(null);
      setForm({
        ...fresh,
        campaign_type: campaign.campaign_type || 'PROMOTION',
        display_mode: campaign.display_mode || 'LIVE',
        branch_id: campaign.branch_id ?? fresh.branch_id,
        branch_name: campaign.branch_name || fresh.branch_name,
        sport_types:
          campaign.sport_types_list && campaign.sport_types_list.length > 0
            ? campaign.sport_types_list
            : fresh.sport_types,
        applicable_time_window:
          campaign.applicable_time_window || fresh.applicable_time_window,
        discount_percent:
          campaign.campaign_type === 'PROMOTION'
            ? Number(campaign.discount_percent || 20)
            : Number(campaign.discount_percent || 0),
        bonus_perks:
          campaign.bonus_perks && campaign.bonus_perks.length > 0
            ? campaign.bonus_perks
            : fresh.bonus_perks,
        target_placements:
          campaign.target_placements && campaign.target_placements.length > 0
            ? campaign.target_placements
            : fresh.target_placements,
        cta_label: campaign.cta_label || fresh.cta_label,
        cta_url: campaign.cta_url || fresh.cta_url,
        event_metadata: campaign.event_metadata || {},
        poster_theme: campaign.poster_theme || fresh.poster_theme,
        admin_idea_prompt:
          campaign.admin_idea_prompt ||
          `${campaign.campaign_title}${campaign.homepage_banner_subtext ? ` — ${campaign.homepage_banner_subtext}` : ''}`,
      });
      setActiveSubTab('campaigns');
      setViewMode('wizard');
      setWizardStep(1);
      showToast(
        'info',
        `📋 Đã nhân bản nội dung từ "${campaign.campaign_title}" sang Bước 1 — hãy chọn thời gian mới và bấm Tạo!`
      );
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [showToast]
  );

  // Select row from Campaign Table -> Open Wizard Step 2 (Preview & Edit)
  const handleSelectCampaignRow = useCallback((campaign: MarketingCampaign) => {
    setActiveCampaign({ ...campaign, poster_cache_ts: Date.now() });
    setViewMode('wizard');
    setWizardStep(2);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // "Đăng Facebook" action in Campaign Table -> Open Wizard Step 3 directly on that campaign
  const handlePublishFacebookRow = useCallback((campaign: MarketingCampaign) => {
    setActiveCampaign({ ...campaign, poster_cache_ts: Date.now() });
    setViewMode('wizard');
    setWizardStep(3);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // "+ Tạo quảng cáo mới" -> Open clean Wizard Step 1
  const handleCreateNewCampaign = useCallback(() => {
    setForm(createDefaultForm());
    setActiveCampaign(null);
    setAttachedPosterFile(null);
    setSelectedSlotId(null);
    setActiveSubTab('campaigns');
    setViewMode('wizard');
    setWizardStep(1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // 1-Line Smart Tip CTA -> Open Wizard Step 1 pre-filled with that off-peak slot
  const handleCreateFromTodayTip = useCallback(
    (slot: VacantSlotItem) => {
      const fresh = createDefaultForm();
      const normWindow = normalizeTimeWindowValue(slot.applicable_time_window || slot.target_slot);
      setSelectedSlotId(slot.slot_id);
      setActiveCampaign(null);
      setAttachedPosterFile(null);
      setForm({
        ...fresh,
        campaign_type: 'PROMOTION',
        display_mode: 'LIVE',
        branch_id: slot.branch_id,
        branch_name: slot.branch_name,
        sport_types: [slot.sport_type],
        applicable_time_window: normWindow,
        discount_percent: slot.recommended_discount_pct,
        admin_idea_prompt: `Ưu đãi giờ vắng khung ${normWindow} môn ${slot.sport_type} tại ${slot.branch_name}: giảm ngay ${slot.recommended_discount_pct}% tiền sân kèm nước uống miễn phí khi check-in!`,
      });
      setActiveSubTab('campaigns');
      setViewMode('wizard');
      setWizardStep(1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    []
  );

  // [✨ AI tự sinh Biến thể B đối trọng] -> POST /api/ai/marketing/campaigns/{code}/generate-ab-variant
  const handleGenerateAbVariant = useCallback(
    async (campaign: MarketingCampaign) => {
      setGeneratingAbVariant(true);
      try {
        const res = await apiClient.post(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/generate-ab-variant`,
          {},
          {
            headers: getAdminAuthHeaders(),
            timeout: 45000,
          }
        );
        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? {
          ...campaign,
          ab_test_enabled: true,
          ab_variants: data.ab_variants ?? data.abVariants ?? campaign.ab_variants,
        }) as Record<string, unknown>;
        const updated = normalizeCampaign(rawCamp, data);
        updated.poster_cache_ts = Date.now();

        setActiveCampaign(updated);
        setCampaigns((prev) =>
          prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
        );
        showToast(
          'success',
          `🧪 Đã sinh Biến thể B đối trọng & bật A/B Testing 50/50 cho ${updated.campaign_code}!`
        );
      } catch (err) {
        showToast(
          'error',
          extractErrorMessage(err, 'Không thể sinh Biến thể B đối trọng lúc này.')
        );
      } finally {
        setGeneratingAbVariant(false);
      }
    },
    [showToast]
  );

  // Save A/B Testing config -> PUT /api/ai/marketing/campaigns/{code}
  const handleSaveAbConfig = useCallback(
    async (
      campaignCode: string,
      payload: { ab_test_enabled: boolean; ab_variants: AbVariantsMap }
    ) => {
      setSavingEdit(true);
      try {
        const res = await apiClient.put(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaignCode)}`,
          {
            ab_test_enabled: payload.ab_test_enabled,
            ab_variants: payload.ab_variants,
            rerender_poster: false,
          },
          {
            headers: getAdminAuthHeaders(),
            timeout: 25000,
          }
        );
        const data = (res.data || {}) as Record<string, unknown>;
        const rawCamp = (data.campaign ?? data) as Record<string, unknown>;
        const updated = normalizeCampaign(rawCamp, data);
        updated.poster_cache_ts = Date.now();
        setActiveCampaign(updated);
        setCampaigns((prev) =>
          prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
        );
        showToast(
          'success',
          payload.ab_test_enabled
            ? `Đã lưu cấu hình A/B Testing 50/50 cho ${campaignCode}!`
            : `Đã tắt A/B Testing cho ${campaignCode}.`
        );
      } catch (err) {
        showToast('error', extractErrorMessage(err, 'Không thể lưu cấu hình A/B Testing.'));
      } finally {
        setSavingEdit(false);
      }
    },
    [showToast]
  );

  // [🔄 Phase 4: Dormant Win-Back Cycle] -> POST /api/admin/marketing/run-winback-cycle
  const handleRunWinbackCycle = useCallback(async () => {
    setRunningWinback(true);
    try {
      const res = await apiClient.post(
        '/api/admin/marketing/run-winback-cycle',
        {},
        {
          headers: getAdminAuthHeaders(),
          timeout: 30000,
        }
      );
      const d = (res.data?.data ?? res.data ?? {}) as Record<string, unknown>;
      const summary: WinbackCycleSummary = {
        scanned: Number(
          d.scanned_users ?? d.users_scanned ?? d.usersScanned ?? d.scanned ?? d.total_scanned ?? 0
        ),
        eligible: Number(d.eligible_users ?? d.eligibleUsers ?? d.eligible ?? 0),
        issued: Number(d.vouchers_issued ?? d.vouchersIssued ?? d.issued ?? 0),
        skippedCooldown: Number(
          d.skipped_cooldown_30d ??
            d.skipped_cooldown ??
            d.skippedCooldown ??
            d.skipped_30d_cooldown ??
            0
        ),
        skippedUnsubscribed: Number(
          d.skipped_unsubscribed ?? d.skippedUnsubscribed ?? 0
        ),
        ranAt: new Date().toISOString(),
      };
      setWinbackResult(summary);
      showToast(
        'success',
        `🔄 Quét Win-Back xong: đã quét ${summary.scanned} khách, cấp ${summary.issued} voucher (bỏ qua ${summary.skippedCooldown} cooldown 30d & ${summary.skippedUnsubscribed} hủy nhận tin)!`
      );
    } catch (err) {
      showToast(
        'error',
        extractErrorMessage(
          err,
          'Không thể chạy chu kỳ Win-Back Khách Ngủ Đông lúc này (Booking Service).'
        )
      );
    } finally {
      setRunningWinback(false);
    }
  }, [showToast]);

  // [🏆 Phase 4: 1-Click Monthly Champion Banner] -> GET /api/leaderboard -> Prefill IdeaComposerPanel
  const handlePrefillChampionBanner = useCallback(async () => {
    setLoadingChampion(true);
    try {
      const res = await apiClient.get('/api/leaderboard', {
        params: { limit: 5 },
        headers: getAdminAuthHeaders(),
        timeout: 12000,
      });
      const data = (res.data?.data ?? res.data ?? {}) as Record<string, unknown>;
      const topActive = Array.isArray(data.top_active_month)
        ? (data.top_active_month as Array<Record<string, unknown>>)
        : [];
      const topElo = Array.isArray(data.top_elo)
        ? (data.top_elo as Array<Record<string, unknown>>)
        : [];
      const topFair = Array.isArray(data.top_fair_play)
        ? (data.top_fair_play as Array<Record<string, unknown>>)
        : [];

      const champ = topActive[0] || topElo[0] || topFair[0];
      const now = new Date();
      const monthLabel = `Tháng ${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
      const champName = champ
        ? String(champ.full_name || champ.fullName || champ.username || 'Nhà Vô Địch SPORTY')
        : 'Nhà Vô Địch Cộng Đồng SPORTY';
      const checkinsCount = Number(
        champ?.checked_in_count ??
          champ?.completed_checkins ??
          champ?.checkins_count ??
          champ?.bookings_count ??
          champ?.monthly_bookings ??
          0
      );
      const eloScore = Number(champ?.elo_rating ?? champ?.elo ?? 0);
      const tierLabel = String(champ?.loyalty_tier ?? champ?.loyaltyTier ?? '').toUpperCase();
      const champSports = String(champ?.favorite_sports ?? '').trim();

      const achievementParts: string[] = [];
      if (checkinsCount > 0) achievementParts.push(`${checkinsCount} buổi ra sân tích cực`);
      if (eloScore > 0) achievementParts.push(`ELO ${eloScore}`);
      if (tierLabel) achievementParts.push(`Hạng ${tierLabel}`);
      if (champSports) achievementParts.push(`Bộ môn ${champSports}`);
      const achText =
        achievementParts.length > 0
          ? achievementParts.join(' • ')
          : 'dẫn đầu Bảng Phong Thần cộng đồng SPORTY';

      const promptText = `🏆 VINH DANH NHÀ VÔ ĐỊCH ${monthLabel.toUpperCase()}: Chúc mừng ${champName} đã xuất sắc dẫn đầu Bảng Phong Thần SPORTY với thành tích ấn tượng (${achText})! Tạo bài đăng & Banner Trang chủ trang trọng tôn vinh tinh thần thể thao bền bỉ và truyền cảm hứng cho cộng đồng chinh phục Thử thách Check-in 5 buổi/tháng để nhận voucher -15% và nước uống miễn phí.`;

      const startDt = new Date();
      startDt.setMinutes(0, 0, 0);
      const endDt = new Date(startDt.getTime() + 7 * 24 * 60 * 60 * 1000);

      setForm((prev) => ({
        ...prev,
        campaign_type: 'ANNOUNCEMENT',
        display_mode: 'LIVE',
        discount_percent: 0,
        branch_id: null,
        branch_name: 'Toàn hệ thống SPORTY',
        poster_theme: 'event_announcement',
        target_placements: ['HOMEPAGE_HERO', 'HOMEPAGE_POPUP', 'TOP_TICKER'],
        cta_label: 'Xem Bảng Phong Thần',
        cta_url: '/leaderboard',
        priority: 92,
        start_at: toDatetimeLocalValue(startDt),
        end_at: toDatetimeLocalValue(endDt),
        admin_idea_prompt: promptText,
      }));
      setActiveSubTab('campaigns');
      setViewMode('wizard');
      setWizardStep(1);
      window.setTimeout(() => {
        composerSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
      showToast(
        'success',
        `🏆 Đã lấy Top 1 Bảng Xếp Hạng (${champName}) và điền sẵn vào Bước 1!`
      );
    } catch (err) {
      showToast(
        'error',
        extractErrorMessage(err, 'Không thể tải Bảng Xếp Hạng (/api/leaderboard) lúc này.')
      );
    } finally {
      setLoadingChampion(false);
    }
  }, [showToast]);

  // AI Tournament Recommender -> Jump to Tournaments sub-tab & prefill Create modal
  const handleLaunchRecommendedTournament = useCallback(
    (rec: RecommendedTournamentPayload) => {
      setPrefillTournamentRec(rec);
      setActiveSubTab('tournaments');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    []
  );

  const handleOpenDripForRecommendation = useCallback((rec: RecommendedTournamentPayload) => {
    setDripTarget({ recommendation: rec });
    setDripModalOpen(true);
  }, []);

  const handleOpenDripForTournament = useCallback((tournament: AdminTournament) => {
    setDripTarget({ tournament });
    setDripModalOpen(true);
  }, []);

  const handleDripCompleted = useCallback(
    (newStages: MarketingCampaign[]) => {
      if (newStages.length > 0) {
        setCampaigns((prev) => {
          const codes = new Set(newStages.map((s) => s.campaign_code));
          return [...newStages, ...prev.filter((c) => !codes.has(c.campaign_code))];
        });
      }
      void fetchCampaigns({ silent: true });
    },
    [fetchCampaigns]
  );

  // Jump straight from Tournaments / Automation / Funnel into Wizard Step 2 with campaign selected
  const handleJumpToStudioCampaign = useCallback(
    (campaignCode: string) => {
      setActiveSubTab('campaigns');
      setViewMode('wizard');
      setWizardStep(2);
      const existing = campaigns.find((c) => c.campaign_code === campaignCode);
      if (existing) {
        setActiveCampaign({ ...existing, poster_cache_ts: Date.now() });
      }
      void fetchCampaigns({ silent: true, selectCampaignCode: campaignCode });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [campaigns, fetchCampaigns]
  );

  const campaignCounts = useMemo(() => {
    let active = 0;
    let draft = 0;
    let ended = 0;
    for (const c of campaigns) {
      if (c.lifecycle_status === 'ACTIVE' || c.lifecycle_status === 'SCHEDULED') {
        active += 1;
      } else if (c.lifecycle_status === 'EXPIRED' || c.lifecycle_status === 'REVOKED') {
        ended += 1;
      } else {
        draft += 1;
      }
    }
    return { active, draft, ended };
  }, [campaigns]);

  const bestTodayTip = useMemo(() => vacantSlots[0] || null, [vacantSlots]);

  const handleOpenTrace = useCallback((stepIdx = 0) => {
    setTraceStepIndex(stepIdx);
    setTraceDrawerOpen(true);
  }, []);

  const tournamentAlertTotal =
    tournamentBadgeStats.lowRegAlerts + tournamentBadgeStats.bankRefundPending;

  return (
    <div
      className="min-h-screen w-full pb-12 relative rounded-2xl bg-[#090d16] text-[#f8fafc] overflow-x-hidden"
      style={{
        backgroundImage:
          'radial-gradient(rgba(148, 163, 184, 0.12) 1px, transparent 1px)',
        backgroundSize: '24px 24px',
      }}
    >
      {/* Subtle Ambient Emerald & Cyan Glows */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 -left-24 w-[420px] h-[420px] rounded-full opacity-20 blur-3xl"
        style={{
          background: 'radial-gradient(circle, rgba(16,185,129,0.65) 0%, transparent 70%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/3 -right-28 w-[460px] h-[460px] rounded-full opacity-20 blur-3xl"
        style={{
          background: 'radial-gradient(circle, rgba(6,182,212,0.6) 0%, transparent 70%)',
        }}
      />

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-xl border backdrop-blur-xl shadow-2xl text-xs font-semibold flex items-center gap-2.5 ${
            toast.type === 'success'
              ? 'bg-emerald-950/95 border-emerald-500/50 text-emerald-200'
              : toast.type === 'error'
                ? 'bg-rose-950/95 border-rose-500/50 text-rose-200'
                : 'bg-cyan-950/95 border-cyan-500/50 text-cyan-200'
          }`}
        >
          {toast.type === 'error' ? (
            <AlertCircle size={16} className="text-rose-400 shrink-0" />
          ) : toast.type === 'info' ? (
            <Info size={16} className="text-cyan-400 shrink-0" />
          ) : (
            <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
          )}
          <span className="flex-1 text-inherit">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Đóng thông báo"
            className="p-0.5 rounded hover:bg-white/10 text-slate-300 cursor-pointer"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Main Stacked Studio Content (Zero Viewport Clipping) */}
      <div className="relative z-10 w-full p-3 sm:p-4 md:p-5 space-y-4">
        {/* TOP SINGLE-BAR 4 CLEAN TABS + "? Hướng dẫn" BUTTON */}
        <nav
          aria-label="Phân khu Quản lý Marketing"
          className="bg-[#0f172a]/85 backdrop-blur-md border border-slate-800/90 rounded-2xl p-1.5 shadow-xl flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            onClick={() => {
              setActiveSubTab('campaigns');
              setViewMode('list');
            }}
            className={`flex-1 min-w-[185px] inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs sm:text-[13px] font-extrabold transition-all cursor-pointer ${
              activeSubTab === 'campaigns'
                ? 'bg-gradient-to-r from-emerald-500/25 via-teal-500/20 to-cyan-500/20 border border-emerald-400/60 text-emerald-100 shadow-[0_0_18px_rgba(16,185,129,0.22)]'
                : 'border border-transparent text-[#94a3b8] hover:text-white hover:bg-slate-800/70'
            }`}
          >
            <Megaphone
              size={15}
              className={
                activeSubTab === 'campaigns' ? 'text-emerald-300 shrink-0' : 'text-slate-400 shrink-0'
              }
            />
            <span>📢 Quảng cáo &amp; Khuyến mãi</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('tournaments')}
            title={
              tournamentAlertTotal > 0
                ? `${tournamentBadgeStats.lowRegAlerts} cảnh báo thiếu đội 48h • ${tournamentBadgeStats.bankRefundPending} yêu cầu hoàn tiền NH`
                : 'Quản lý Giải đấu, Sự kiện & Khóa cụm sân'
            }
            className={`flex-1 min-w-[140px] inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs sm:text-[13px] font-extrabold transition-all cursor-pointer ${
              activeSubTab === 'tournaments'
                ? 'bg-gradient-to-r from-amber-500/25 via-orange-500/20 to-amber-500/15 border border-amber-400/60 text-amber-100 shadow-[0_0_18px_rgba(245,158,11,0.22)]'
                : 'border border-transparent text-[#94a3b8] hover:text-white hover:bg-slate-800/70'
            }`}
          >
            <Trophy
              size={15}
              className={
                activeSubTab === 'tournaments' ? 'text-amber-300 shrink-0' : 'text-slate-400 shrink-0'
              }
            />
            <span>🏆 Giải đấu</span>
            {tournamentAlertTotal > 0 && (
              <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-rose-500 text-white font-mono text-[10.5px] font-black shadow-[0_0_12px_rgba(244,63,94,0.65)] animate-pulse">
                {tournamentAlertTotal}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('automation')}
            className={`flex-1 min-w-[205px] inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs sm:text-[13px] font-extrabold transition-all cursor-pointer ${
              activeSubTab === 'automation'
                ? 'bg-gradient-to-r from-cyan-500/25 via-teal-500/20 to-emerald-500/20 border border-cyan-400/60 text-cyan-100 shadow-[0_0_18px_rgba(6,182,212,0.22)]'
                : 'border border-transparent text-[#94a3b8] hover:text-white hover:bg-slate-800/70'
            }`}
          >
            <Bot
              size={15}
              className={
                activeSubTab === 'automation' ? 'text-cyan-300 shrink-0' : 'text-slate-400 shrink-0'
              }
            />
            <span>🤖 Tự động hóa &amp; Khách hàng</span>
            {newLeadsCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-amber-400 text-slate-950 font-mono text-[10.5px] font-black">
                {newLeadsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('funnel')}
            className={`flex-1 min-w-[185px] inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs sm:text-[13px] font-extrabold transition-all cursor-pointer ${
              activeSubTab === 'funnel'
                ? 'bg-gradient-to-r from-indigo-500/25 via-fuchsia-500/20 to-cyan-500/20 border border-indigo-400/65 text-indigo-100 shadow-[0_0_18px_rgba(99,102,241,0.24)]'
                : 'border border-transparent text-[#94a3b8] hover:text-white hover:bg-slate-800/70'
            }`}
          >
            <BarChart3
              size={15}
              className={
                activeSubTab === 'funnel' ? 'text-indigo-300 shrink-0' : 'text-slate-400 shrink-0'
              }
            />
            <span>📊 Hiệu quả &amp; Doanh thu</span>
          </button>

          <button
            type="button"
            onClick={() => setGuideModalOpen(true)}
            title="Mở hướng dẫn sử dụng nhanh & chế độ chuyên sâu"
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-xs font-bold text-slate-200 hover:text-white transition-all cursor-pointer shrink-0"
          >
            <HelpCircle size={14} className="text-cyan-400 shrink-0" />
            <span>Hướng dẫn</span>
            {advancedMode && (
              <span
                title="Đang bật Chế độ Chuyên sâu"
                className="w-2 h-2 rounded-full bg-cyan-400 shrink-0"
              />
            )}
          </button>
        </nav>

        {/* ====================================================================
            TAB 1: 📢 QUẢNG CÁO & KHUYẾN MÃI (LIST DEFAULT + FOCUSED 3-STEP WIZARD)
           ==================================================================== */}
        {activeSubTab === 'campaigns' && viewMode === 'list' && (
          <div className="space-y-4">
            {/* 1-Line Clean Action Bar */}
            <TopMarketingHeader
              activeCount={campaignCounts.active}
              draftCount={campaignCounts.draft}
              endedCount={campaignCounts.ended}
              onCreateNew={handleCreateNewCampaign}
              creationMode={creationMode}
              onChangeMode={setCreationMode}
              countdownSeconds={countdownSeconds}
              scanning={scanning}
              generating={generating}
              datasetsMeta={datasetsMeta}
              weatherList={weatherList}
              guardrails={guardrails}
              onScanDataset={handleQuickScanDataset}
              advancedMode={advancedMode}
              onChangeAdvancedMode={handleChangeAdvancedMode}
            />

            {/* Optional 1-Line Dismissible Smart Off-Peak Suggestion Bar */}
            {bestTodayTip && !dismissedTodayTip && (
              <div className="rounded-xl bg-amber-500/[0.08] border border-amber-400/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs shadow-md">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <Lightbulb size={15} className="text-amber-300 shrink-0" />
                  <span className="text-amber-100 leading-snug">
                    <strong className="text-amber-300">Gợi ý hôm nay:</strong>{' '}
                    <strong className="text-white">{bestTodayTip.branch_name}</strong> (
                    <span className="font-mono text-cyan-200">
                      {bestTodayTip.applicable_time_window}
                    </span>
                    ) đang trống{' '}
                    <strong className="text-amber-200">
                      {Math.max(0, Math.min(100, 100 - Math.round(bestTodayTip.occupancy_pct)))}%
                    </strong>{' '}
                    sân {bestTodayTip.sport_type}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCreateFromTodayTip(bestTodayTip)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-xs transition-colors cursor-pointer"
                  >
                    <span>
                      Tạo ưu đãi giảm {bestTodayTip.recommended_discount_pct}% ngay
                    </span>
                    <ArrowRight size={13} />
                  </button>

                  <button
                    type="button"
                    onClick={() => setDismissedTodayTip(true)}
                    aria-label="Ẩn gợi ý hôm nay"
                    className="p-1 rounded-lg hover:bg-white/10 text-amber-200/80 hover:text-white cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            )}

            {/* Main Screen: Unified Campaign Repository & Archive */}
            <CampaignSyncLogsTable
              campaigns={campaigns}
              activeCampaignCode={activeCampaign?.campaign_code}
              loading={loadingCampaigns}
              revokingCode={revokingCode}
              approvingCode={approvingCode}
              onRefresh={() => void fetchCampaigns()}
              onSelectCampaign={handleSelectCampaignRow}
              onCloneCampaign={handleCloneCampaign}
              onApproveCampaign={handleApproveAndPublish}
              onRevokeCampaign={handleRevokeCampaign}
              onPublishFacebook={handlePublishFacebookRow}
              onCreateNew={handleCreateNewCampaign}
              onToast={showToast}
              advancedMode={advancedMode}
            />
          </div>
        )}

        {/* FULLSCREEN FOCUSED 3-STEP WIZARD */}
        {activeSubTab === 'campaigns' && viewMode === 'wizard' && (
          <div className="space-y-4">
            {/* Clean Wizard Top Strip: Back to List + 3-Step Horizontal Bar */}
            <div className="bg-[#0f172a]/85 backdrop-blur-md border border-slate-800/90 rounded-2xl p-3 sm:p-3.5 shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setViewMode('list');
                  setWizardStep(1);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-extrabold text-slate-100 cursor-pointer shrink-0 self-start lg:self-auto"
              >
                <ArrowLeft size={14} className="text-emerald-400" />
                <span>← Về danh sách quảng cáo</span>
              </button>

              <ol
                aria-label="Các bước tạo quảng cáo"
                className="flex flex-wrap items-center gap-2 flex-1 lg:justify-end"
              >
                {(
                  [
                    [1, '1. Chọn loại & Nhập thông tin'],
                    [2, '2. Xem trước & Chỉnh sửa'],
                    [3, '3. Chọn nơi đăng & Xuất bản'],
                  ] as Array<[WizardStep, string]>
                ).map(([stepNum, label]) => {
                  const isCurrent = wizardStep === stepNum;
                  const isCompleted = wizardStep > stepNum;
                  const isClickable = stepNum === 1 || Boolean(activeCampaign);

                  return (
                    <li key={stepNum}>
                      <button
                        type="button"
                        disabled={!isClickable}
                        onClick={() => {
                          if (isClickable) setWizardStep(stepNum);
                        }}
                        className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-extrabold border transition-all ${
                          isCurrent
                            ? 'bg-emerald-500/20 border-emerald-400/70 text-emerald-100 shadow-[0_0_16px_rgba(16,185,129,0.2)]'
                            : isCompleted
                              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/15 cursor-pointer'
                              : isClickable
                                ? 'bg-[#090d16]/75 border-slate-800 text-[#94a3b8] hover:text-white cursor-pointer'
                                : 'bg-[#090d16]/50 border-slate-800/70 text-slate-500 cursor-not-allowed'
                        }`}
                      >
                        <span
                          className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-black shrink-0 ${
                            isCurrent
                              ? 'bg-emerald-400 text-slate-950'
                              : isCompleted
                                ? 'bg-emerald-500/30 text-emerald-200'
                                : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {isCompleted ? <Check size={12} className="stroke-[3]" /> : stepNum}
                        </span>
                        <span>{label}</span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>

            {/* Technical Pipeline Tracker — ONLY if Power User turned on Advanced Mode */}
            {advancedMode && (
              <McpPipelineTracker
                steps={mcpSteps}
                scanning={scanning}
                generating={generating || regenerating || cyclingPoster}
                regeneratingScope={regeneratingScope}
                publishing={publishing}
                traceId={traceId}
                onOpenTrace={handleOpenTrace}
              />
            )}

            {/* WIZARD STEP 1: Chọn loại & Nhập thông tin (Centered max-w-4xl) */}
            {wizardStep === 1 && (
              <div className="max-w-4xl mx-auto">
                <IdeaComposerPanel
                  creationMode={creationMode}
                  form={form}
                  onChange={setForm}
                  onSubmitDraft={() => void executeDraftCampaign()}
                  onCancel={() => {
                    setViewMode('list');
                    setWizardStep(1);
                  }}
                  generating={generating}
                  attachedPosterFile={attachedPosterFile}
                  onAttachedPosterFileChange={setAttachedPosterFile}
                  onToast={showToast}
                  backendDoubleDiscountWarning={activeCampaign?.double_discount_warning}
                  backendDoubleDiscountDetail={activeCampaign?.double_discount_detail}
                  activeLearningInsight={activeLearningInsight}
                  onLaunchRecommendedTournament={handleLaunchRecommendedTournament}
                  onGenerateDripForRecommendation={handleOpenDripForRecommendation}
                  onPrefillChampionBanner={handlePrefillChampionBanner}
                  loadingChampion={loadingChampion}
                  branches={branches}
                  fields={fields}
                  vacantSlots={vacantSlots}
                  selectedSlotId={selectedSlotId}
                  onSelectVacantSlot={handleSelectRadarSlot}
                  advancedMode={advancedMode}
                  formSectionRef={composerSectionRef}
                />
              </div>
            )}

            {/* WIZARD STEP 2 & STEP 3: Full-Width Preview/Edit + Publish Destinations */}
            {(wizardStep === 2 || wizardStep === 3) && (
              <CampaignStudioPanel
                campaign={activeCampaign}
                activeLearningInsight={activeLearningInsight}
                generating={generating}
                regenerating={regenerating}
                cyclingPoster={cyclingPoster}
                uploadingSlot={uploadingSlot}
                switchingPosterSource={switchingPosterSource}
                generatingAbVariant={generatingAbVariant}
                savingEdit={savingEdit}
                publishing={publishing}
                wizardMode={true}
                wizardStep={wizardStep}
                onWizardStepChange={(step: 1 | 2 | 3) => setWizardStep(step)}
                onFinishToList={() => {
                  setViewMode('list');
                  setWizardStep(1);
                  void fetchCampaigns();
                }}
                advancedMode={advancedMode}
                onBackToComposer={() => setWizardStep(1)}
                onSaveEdit={handleSaveManualEdit}
                onSaveAbConfig={handleSaveAbConfig}
                onGenerateAbVariant={handleGenerateAbVariant}
                onCyclePosterTheme={handleCyclePosterTheme}
                onUploadMedia={handleUploadMedia}
                onSwitchPosterSource={handleSwitchPosterSource}
                onRegenerate={handleRegenerateCampaign}
                onApproveAndPublish={handleApproveAndPublish}
                onToast={showToast}
              />
            )}
          </div>
        )}

        {/* ====================================================================
            TAB 2: 🏆 GIẢI ĐẤU
           ==================================================================== */}
        {activeSubTab === 'tournaments' && (
          <TournamentsManagerPanel
            branches={branches}
            fields={fields}
            prefillRecommendation={prefillTournamentRec}
            onConsumePrefill={() => setPrefillTournamentRec(null)}
            onOpenEventDripForTournament={handleOpenDripForTournament}
            onToast={showToast}
            onStatsUpdate={setTournamentBadgeStats}
            onJumpToStudioCampaign={handleJumpToStudioCampaign}
          />
        )}

        {/* ====================================================================
            TAB 3: 🤖 TỰ ĐỘNG HÓA & KHÁCH HÀNG (NEWS AI + WIN-BACK + LEADS)
           ==================================================================== */}
        {activeSubTab === 'automation' && (
          <AutomationHubPanel
            branches={branches}
            initialInnerTab={automationInnerTab}
            newLeadsCount={newLeadsCount}
            onNewLeadsCountChange={setNewLeadsCount}
            onRunWinbackCycle={handleRunWinbackCycle}
            runningWinback={runningWinback}
            winbackResult={winbackResult}
            onClearWinbackResult={() => setWinbackResult(null)}
            onJumpToStudioCampaign={handleJumpToStudioCampaign}
            onToast={showToast}
          />
        )}

        {/* ====================================================================
            TAB 4: 📊 HIỆU QUẢ & DOANH THU
           ==================================================================== */}
        {activeSubTab === 'funnel' && (
          <MarketingFunnelDashboard
            campaigns={campaigns}
            onToast={showToast}
            onOpenCampaignInStudio={handleJumpToStudioCampaign}
          />
        )}
      </div>

      {/* QUICK-GUIDE MODAL (? Hướng dẫn — 3 Real-World Playbooks + Advanced Mode Toggle) */}
      {guideModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setGuideModalOpen(false);
          }}
        >
          <div className="relative max-w-2xl w-full bg-[#0f172a] border border-slate-700/90 rounded-2xl p-5 sm:p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-800">
              <div>
                <h2 className="text-base sm:text-lg font-extrabold text-[#f8fafc] flex items-center gap-2">
                  <HelpCircle size={18} className="text-cyan-400 shrink-0" />
                  <span>Hướng dẫn sử dụng nhanh (3 quy trình thực tế)</span>
                </h2>
                <p className="text-xs text-[#94a3b8] mt-0.5">
                  Chọn đúng tab theo mục tiêu công việc — mọi bước đều có hướng dẫn trực quan.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGuideModalOpen(false)}
                aria-label="Đóng hướng dẫn"
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="space-y-3">
              <div className="rounded-xl bg-[#090d16]/85 border border-emerald-500/35 p-4 space-y-1.5">
                <div className="text-xs sm:text-sm font-extrabold text-emerald-300">
                  1. 🏷️ Bán sân giờ vắng (Mất chưa tới 2 phút)
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Vào tab <strong>📢 Quảng cáo &amp; Khuyến mãi</strong> → bấm <strong>+ Tạo quảng cáo mới</strong> (hoặc bấm trực tiếp thanh gợi ý giờ trống) → chọn <strong>Giảm giá đặt sân</strong> → AI tự viết bài &amp; vẽ Poster → kiểm tra ở Bước 2 → tích chọn Trang chủ / Popup / Facebook ở Bước 3 rồi bấm <strong>Đăng ngay</strong>.
                </p>
              </div>

              <div className="rounded-xl bg-[#090d16]/85 border border-amber-500/35 p-4 space-y-1.5">
                <div className="text-xs sm:text-sm font-extrabold text-amber-300">
                  2. 🏆 Tổ chức &amp; Quảng bá Giải đấu
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Tạo giải đấu và khóa lịch sân trong tab <strong>🏆 Giải đấu</strong>. Sau đó vào <strong>+ Tạo quảng cáo mới</strong> → chọn <strong>Quảng bá Giải đấu</strong> → chọn đúng tên giải đấu trong danh sách để tự động điền toàn bộ giải thưởng, lệ phí, số đội &amp; link đăng ký.
                </p>
              </div>

              <div className="rounded-xl bg-[#090d16]/85 border border-cyan-500/35 p-4 space-y-1.5">
                <div className="text-xs sm:text-sm font-extrabold text-cyan-300">
                  3. 🤖 Chạy tự động hằng ngày &amp; Chăm sóc khách
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Vào tab <strong>🤖 Tự động hóa &amp; Khách hàng</strong> để bật lịch <strong>Tin Thể Thao AI</strong> tự cập nhật mỗi ngày, chạy 1 chạm <strong>Mời khách cũ quay lại (&ge; 14 ngày)</strong>, và gọi chăm sóc danh sách <strong>Khách để lại SĐT</strong>. Theo dõi doanh thu tổng hợp tại tab <strong>📊 Hiệu quả &amp; Doanh thu</strong>.
                </p>
              </div>
            </div>

            {/* Subtle Power-User Toggle for Advanced Technical Panels */}
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Sliders size={15} className="text-cyan-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[#f8fafc]">
                    Chế độ Chuyên sâu (Dành cho quản trị kỹ thuật)
                  </div>
                  <div className="text-[11px] text-[#94a3b8]">
                    Hiển thị thêm thanh tiến trình MCP AI, nhật ký Trace JSON-RPC, mã chiến dịch &amp; thông số kỹ thuật.
                  </div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={advancedMode}
                onClick={() => handleChangeAdvancedMode(!advancedMode)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  advancedMode ? 'bg-cyan-400' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-slate-950 transition-transform ${
                    advancedMode ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setGuideModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs cursor-pointer"
              >
                Đã hiểu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3-Phase Event Drip Timeline Modal (T-14 -> T-7 -> T-2) */}
      <EventDripTimelineModal
        open={dripModalOpen}
        target={dripTarget}
        onClose={() => setDripModalOpen(false)}
        onToast={showToast}
        onDripCompleted={handleDripCompleted}
        onOpenStageInStudio={handleJumpToStudioCampaign}
      />

      {/* JSON-RPC 2.0 & 8-Layer Observability Drawer — Advanced Mode ONLY */}
      {advancedMode && (
        <TraceDebugDrawer
          open={traceDrawerOpen}
          onClose={() => setTraceDrawerOpen(false)}
          steps={mcpSteps}
          initialStepIndex={traceStepIndex}
          traceId={traceId}
          cacheStatus={cacheStatus}
          campaign={activeCampaign}
          rawMcpStagesTrace={rawMcpStagesTrace}
        />
      )}
    </div>
  );
}
