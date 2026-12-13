import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Sparkles,
  Download,
  Maximize2,
  Palette,
  Check,
  Edit3,
  Save,
  X,
  ShieldCheck,
  CheckCircle2,
  Clock,
  AlertCircle,
  AlertTriangle,
  Database,
  Loader2,
  Image as ImageIcon,
  Send,
  RefreshCw,
  Share2,
  Monitor,
  Smartphone,
  Gift,
  CalendarClock,
  Ban,
  Upload,
  RotateCcw,
  ExternalLink,
  Layers,
  Flame,
  Brain,
  Rocket,
  KeyRound,
  MessageSquare,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Film,
  VolumeX,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import { API_BASE_URL } from '../../../utils/apiConfig';
import type {
  AbVariantContent,
  AbVariantsMap,
  ActiveLearningInsight,
  EventMetadata,
  MarketingCampaign,
  MediaFileInspection,
  MediaSlot,
  PosterSource,
  PosterThemeId,
  RegenerateScope,
} from './types';
import {
  CAMPAIGN_TYPE_META,
  POSTER_THEME_META,
  buildPosterImgSrc,
  cleanEventMetadataForApi,
  computeLiveDisplayStatus,
  formatPlacementLabel,
  formatShortRangeVN,
  formatTimestampVN,
  getAdminAuthHeaders,
  getNextPosterTheme,
  inspectLocalImageFile,
  normalizePosterTheme,
} from './types';

export interface ManualEditPayload {
  campaign_title: string;
  social_post_content: string;
  homepage_banner_headline: string;
  homepage_banner_subtext: string;
  hashtags: string[];
  voucher_code: string;
  discount_percent: number;
  cta_label?: string | null;
  cta_url?: string | null;
  priority?: number;
  event_metadata?: EventMetadata | null;
  ab_test_enabled?: boolean;
  ab_variants?: AbVariantsMap | null;
  display_placements?: string[];
}

interface CampaignStudioPanelProps {
  campaign: MarketingCampaign | null;
  activeLearningInsight?: ActiveLearningInsight | null;
  generating: boolean;
  regenerating: boolean;
  cyclingPoster: boolean;
  uploadingSlot: MediaSlot | null;
  switchingPosterSource: boolean;
  generatingAbVariant: boolean;
  savingEdit: boolean;
  publishing: boolean;
  wizardMode?: boolean;
  wizardStep?: 2 | 3;
  onWizardStepChange?: (step: 1 | 2 | 3) => void;
  onFinishToList?: () => void;
  advancedMode?: boolean;
  onBackToComposer?: () => void;
  onSaveEdit: (campaignCode: string, payload: ManualEditPayload) => Promise<void>;
  onSaveAbConfig: (
    campaignCode: string,
    payload: { ab_test_enabled: boolean; ab_variants: AbVariantsMap }
  ) => Promise<void>;
  onGenerateAbVariant: (campaign: MarketingCampaign) => Promise<void>;
  onCyclePosterTheme: (campaign: MarketingCampaign) => Promise<void>;
  onUploadMedia: (
    campaign: MarketingCampaign,
    file: File,
    slot: MediaSlot
  ) => Promise<{ width?: number; height?: number; size_bytes?: number } | null>;
  onSwitchPosterSource: (campaign: MarketingCampaign, source: PosterSource) => Promise<void>;
  onRegenerate: (
    campaign: MarketingCampaign,
    scope: RegenerateScope,
    revisionNote: string,
    options?: { preserve_custom_poster?: boolean }
  ) => Promise<void>;
  onApproveAndPublish: (campaign: MarketingCampaign) => Promise<void>;
  onToast: (type: 'success' | 'error' | 'info', message: string) => void;
}

interface LocalPreviewState {
  url: string;
  width?: number;
  height?: number;
  sizeKb: number;
  warning?: string | null;
}

interface SocialWebhookLogEntry {
  id?: number | null;
  campaign_code: string;
  target_channel?: string;
  delivery_status: 'DELIVERED' | 'SCHEDULED' | 'DRY_RUN_LOGGED' | 'FAILED' | string;
  signature_hmac: string;
  http_status?: number | null;
  webhook_url?: string | null;
  created_at?: string | null;
  fb_post_id?: string | null;
  fb_post_url?: string | null;
  fb_comment_id?: string | null;
  first_comment_status?: string | null;
  scheduled_publish_at?: string | null;
  image_mode?: string | null;
  first_comment_preview?: string | null;
}

interface FacebookPageStatusInfo {
  configured: boolean;
  page_id_masked?: string | null;
  graph_api_version?: string;
  public_frontend_url?: string;
  mode?: string;
  token_valid?: boolean | null;
  page_name?: string | null;
  page_link?: string | null;
  fan_count?: number | null;
  status_message?: string;
}

interface DuplicateFacebookPrompt {
  previous_post_id?: string | null;
  previous_post_url?: string | null;
  previous_published_at?: string | null;
  message: string;
}

interface PublishSuccessSummary {
  websitePublished: boolean;
  placements: string[];
  facebookRequested: boolean;
  facebookStatus?: string | null;
  facebookPostUrl?: string | null;
  facebookScheduledAt?: string | null;
  facebookFirstCommentPosted?: boolean;
  facebookMessage?: string | null;
  facebookDuplicate?: DuplicateFacebookPrompt | null;
}

interface ReusableVideoFile {
  filename: string;
  public_url: string;
  size_bytes?: number;
  size_mb?: number;
  updated_at?: string | null;
  used_by_count?: number;
  used_by_labels?: string[];
}

const FRIENDLY_PLACEMENT_LABELS: Record<string, string> = {
  HOMEPAGE_HERO: 'Trang chủ Website',
  HOMEPAGE_BANNER: 'Trang chủ Website',
  HOMEPAGE_POPUP: 'Cửa sổ nổi (Popup)',
  TOP_TICKER: 'Thanh chữ chạy đỉnh trang',
  COURT_GRID: 'Trang danh sách đặt sân',
  MATCHMAKING_BANNER: 'Trang ghép kèo / Tìm đối',
};

const EXTRA_PLACEMENTS = [
  {
    id: 'TOP_TICKER',
    title: 'Thanh chữ chạy đỉnh trang',
    description: 'Dải thông báo gọn nằm ngay dưới thanh điều hướng trên toàn Website.',
  },
  {
    id: 'COURT_GRID',
    title: 'Trang danh sách đặt sân',
    description: 'Hiển thị nổi bật ngay tại trang khách đang tìm sân trống để đặt.',
  },
  {
    id: 'MATCHMAKING_BANNER',
    title: 'Trang ghép kèo / Tìm đối',
    description: 'Hiển thị theo bộ môn tại khu vực cộng đồng tìm đội giao lưu.',
  },
] as const;

const QUICK_REFINE_CHIPS = [
  'Viết ngắn gọn hơn',
  'Giọng hào hứng hơn',
  'Nhấn mạnh ưu đãi & quà tặng',
] as const;

function formatFriendlyPlacement(placement: string): string {
  const key = String(placement || '').trim().toUpperCase();
  return FRIENDLY_PLACEMENT_LABELS[key] || formatPlacementLabel(placement);
}

function formatFriendlyDeliveryStatus(status: string): string {
  const upper = String(status || '').toUpperCase();
  if (upper === 'DELIVERED') return 'Đã đăng thành công';
  if (upper === 'SCHEDULED') return 'Đã hẹn giờ đăng';
  if (upper === 'DRY_RUN_LOGGED') return 'Chế độ chạy thử';
  if (upper === 'FAILED') return 'Gửi chưa thành công';
  return upper;
}

function normalizePlacementList(list?: string[] | null): string[] {
  const out: string[] = [];
  for (const raw of list || []) {
    const upper = String(raw || '').trim().toUpperCase();
    const canonical = upper === 'HOMEPAGE_BANNER' ? 'HOMEPAGE_HERO' : upper;
    if (canonical && !out.includes(canonical)) {
      out.push(canonical);
    }
  }
  return out;
}

function arePlacementListsEqual(a: string[], b: string[]): boolean {
  const na = [...normalizePlacementList(a)].sort();
  const nb = [...normalizePlacementList(b)].sort();
  if (na.length !== nb.length) return false;
  return na.every((val, idx) => val === nb[idx]);
}

export default function CampaignStudioPanel({
  campaign,
  activeLearningInsight = null,
  generating,
  regenerating,
  cyclingPoster,
  uploadingSlot,
  switchingPosterSource,
  generatingAbVariant,
  savingEdit,
  publishing,
  wizardMode = false,
  wizardStep = 2,
  onWizardStepChange,
  onFinishToList,
  advancedMode = false,
  onBackToComposer,
  onSaveEdit,
  onSaveAbConfig,
  onGenerateAbVariant,
  onCyclePosterTheme,
  onUploadMedia,
  onSwitchPosterSource,
  onRegenerate,
  onApproveAndPublish,
  onToast,
}: CampaignStudioPanelProps) {
  const [contentTab, setContentTab] = useState<'social' | 'banner'>('social');
  const [previewSurface, setPreviewSurface] = useState<'hero' | 'popup'>('hero');
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [isEditing, setIsEditing] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [copiedCopy, setCopiedCopy] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [bannerImgError, setBannerImgError] = useState(false);

  // Progressive disclosure accordions
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(advancedMode);
  const [wideBannerOpen, setWideBannerOpen] = useState<boolean>(false);
  const [step3ExtrasOpen, setStep3ExtrasOpen] = useState<boolean>(advancedMode);

  // Per-campaign Backdrop Video + Homepage default fallback + Reusable Video Library Picker state
  const [uploadingBgVideo, setUploadingBgVideo] = useState<boolean>(false);
  const [bgUploadPercent, setBgUploadPercent] = useState<number>(0);
  const [deletingBgVideo, setDeletingBgVideo] = useState<boolean>(false);
  const [assigningLibraryUrl, setAssigningLibraryUrl] = useState<string | null>(null);
  const [campaignVideoUrl, setCampaignVideoUrl] = useState<string | null>(null);
  const [defaultHeroBgUrl, setDefaultHeroBgUrl] = useState<string | null>(null);
  const [heroDefaultEnabled, setHeroDefaultEnabled] = useState<boolean>(true);
  const [heroApplyToPromotions, setHeroApplyToPromotions] = useState<boolean>(true);
  const [videoLibraryModalOpen, setVideoLibraryModalOpen] = useState<boolean>(false);
  const [loadingVideoLibrary, setLoadingVideoLibrary] = useState<boolean>(false);
  const [reusableVideos, setReusableVideos] = useState<ReusableVideoFile[]>([]);
  const bgVideoInputRef = useRef<HTMLInputElement | null>(null);

  // Wizard Step 3 destination picker & success confirmation state
  const [selectedPlacements, setSelectedPlacements] = useState<string[]>([
    'HOMEPAGE_HERO',
    'HOMEPAGE_POPUP',
  ]);
  const [publishToFacebook, setPublishToFacebook] = useState<boolean>(false);
  const [step2Advancing, setStep2Advancing] = useState<boolean>(false);
  const [step3Submitting, setStep3Submitting] = useState<boolean>(false);
  const [publishedSuccess, setPublishedSuccess] = useState<boolean>(false);
  const [publishSummary, setPublishSummary] = useState<PublishSuccessSummary | null>(null);

  // Drag & drop + instant client preview state for Slot 1 (poster) & Slot 2 (banner)
  const [isDraggingPoster, setIsDraggingPoster] = useState(false);
  const [isDraggingBanner, setIsDraggingBanner] = useState(false);
  const [localPosterPreview, setLocalPosterPreview] = useState<LocalPreviewState | null>(null);
  const [localBannerPreview, setLocalBannerPreview] = useState<LocalPreviewState | null>(null);
  const [uploadedSlotMeta, setUploadedSlotMeta] = useState<{
    poster?: { width?: number; height?: number; sizeKb: number; warning?: string | null };
    banner?: { width?: number; height?: number; sizeKb: number; warning?: string | null };
  }>({});
  const [loadedPosterDims, setLoadedPosterDims] = useState<{ w: number; h: number } | null>(null);
  const [loadedBannerDims, setLoadedBannerDims] = useState<{ w: number; h: number } | null>(null);

  // Confirmation modal when overwriting/switching away from CUSTOM_UPLOAD
  const [confirmOverwriteModal, setConfirmOverwriteModal] = useState<
    null | { mode: 'FULL_REGEN' | 'CYCLE_AI_THEME' }
  >(null);

  // Inline / Direct editable fields
  const [titleDraft, setTitleDraft] = useState('');
  const [socialDraft, setSocialDraft] = useState('');
  const [headlineDraft, setHeadlineDraft] = useState('');
  const [subtextDraft, setSubtextDraft] = useState('');
  const [hashtagsDraft, setHashtagsDraft] = useState('');
  const [voucherDraft, setVoucherDraft] = useState('');
  const [discountDraft, setDiscountDraft] = useState<number>(25);
  const [ctaLabelDraft, setCtaLabelDraft] = useState('');
  const [ctaUrlDraft, setCtaUrlDraft] = useState('');
  const [priorityDraft, setPriorityDraft] = useState<number>(50);
  const [prizePoolDraft, setPrizePoolDraft] = useState('');
  const [entryFeeDraft, setEntryFeeDraft] = useState('');
  const [maxTeamsDraft, setMaxTeamsDraft] = useState('');
  const [regDeadlineDraft, setRegDeadlineDraft] = useState('');

  // Multi-round refinement state
  const [revisionNote, setRevisionNote] = useState('');
  const [regenScope, setRegenScope] = useState<'CONTENT_ONLY' | 'FULL'>('CONTENT_ONLY');

  // Phase 3 A/B Testing Studio state
  const [abEnabledDraft, setAbEnabledDraft] = useState(false);
  const [abActiveTab, setAbActiveTab] = useState<'A' | 'B'>('A');
  const [variantADraft, setVariantADraft] = useState<AbVariantContent>({});
  const [variantBDraft, setVariantBDraft] = useState<AbVariantContent>({});
  const [abDirty, setAbDirty] = useState(false);

  // Phase 4 / Cách A Social & Direct Facebook Page Graph API state
  const [dispatchingWebhook, setDispatchingWebhook] = useState(false);
  const [latestWebhookLog, setLatestWebhookLog] = useState<SocialWebhookLogEntry | null>(null);
  const [fbModalOpen, setFbModalOpen] = useState(false);
  const [fbStatus, setFbStatus] = useState<FacebookPageStatusInfo | null>(null);
  const [fbStatusLoading, setFbStatusLoading] = useState(false);
  const [fbImageMode, setFbImageMode] = useState<'OG_SOCIAL' | 'POSTER' | 'BANNER'>('OG_SOCIAL');
  const [fbAutoFirstComment, setFbAutoFirstComment] = useState(true);
  const [fbScheduleEnabled, setFbScheduleEnabled] = useState(false);
  const [fbScheduledLocal, setFbScheduledLocal] = useState('');
  const [fbPublishing, setFbPublishing] = useState(false);
  const [fbDuplicatePrompt, setFbDuplicatePrompt] = useState<DuplicateFacebookPrompt | null>(null);

  const posterFileInputRef = useRef<HTMLInputElement | null>(null);
  const bannerFileInputRef = useRef<HTMLInputElement | null>(null);
  const revisionInputRef = useRef<HTMLInputElement | null>(null);
  const localPosterUrlRef = useRef<string | null>(null);
  const localBannerUrlRef = useRef<string | null>(null);

  // Sync accordion default expansion whenever global advancedMode changes
  useEffect(() => {
    setAdvancedOpen(advancedMode);
    setStep3ExtrasOpen(advancedMode);
  }, [advancedMode]);

  const clearLocalPreview = useCallback((slot: MediaSlot) => {
    if (slot === 'poster') {
      if (localPosterUrlRef.current) {
        URL.revokeObjectURL(localPosterUrlRef.current);
        localPosterUrlRef.current = null;
      }
      setLocalPosterPreview(null);
    } else {
      if (localBannerUrlRef.current) {
        URL.revokeObjectURL(localBannerUrlRef.current);
        localBannerUrlRef.current = null;
      }
      setLocalBannerPreview(null);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (localPosterUrlRef.current) URL.revokeObjectURL(localPosterUrlRef.current);
      if (localBannerUrlRef.current) URL.revokeObjectURL(localBannerUrlRef.current);
    };
  }, []);

  // Fetch Homepage default background video once for WYSIWYG fallback preview
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiClient.get('/api/ai/marketing/hero-media', {
          headers: getAdminAuthHeaders(),
          timeout: 8000,
        });
        if (cancelled) return;
        const raw = (res.data?.settings ?? res.data ?? {}) as Record<string, unknown>;
        const bgUrl = raw.default_background_video_url
          ? String(raw.default_background_video_url).trim()
          : null;
        setDefaultHeroBgUrl(bgUrl || null);
        setHeroDefaultEnabled(raw.enabled !== false);
        setHeroApplyToPromotions(raw.apply_to_promotions !== false);
      } catch {
        // Silent fallback if hero-media settings not available
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Reset Step 3 confirmation & default destination selections on campaign switch
  useEffect(() => {
    setPublishedSuccess(false);
    setPublishSummary(null);
    setStep3Submitting(false);
    setPublishToFacebook(false);
    setFbDuplicatePrompt(null);
    if (!campaign) return;

    const currentPlacements = normalizePlacementList(campaign.target_placements);
    if (campaign.lifecycle_status === 'DRAFT') {
      // Fresh draft defaults: HOMEPAGE_HERO + HOMEPAGE_POPUP checked by default
      const defaults = new Set<string>(['HOMEPAGE_HERO', 'HOMEPAGE_POPUP']);
      for (const p of currentPlacements) {
        if (p === 'TOP_TICKER' || p === 'MATCHMAKING_BANNER') {
          defaults.add(p);
        }
      }
      setSelectedPlacements(Array.from(defaults));
    } else {
      setSelectedPlacements(
        currentPlacements.length > 0 ? currentPlacements : ['HOMEPAGE_HERO', 'HOMEPAGE_POPUP']
      );
    }
    setFbImageMode(campaign.poster_source === 'CUSTOM_UPLOAD' ? 'POSTER' : 'OG_SOCIAL');
  }, [campaign?.campaign_code]);

  // Reset publishedSuccess whenever navigating into Step 3 or back to Step 2
  useEffect(() => {
    setPublishedSuccess(false);
    setPublishSummary(null);
    setStep3Submitting(false);
  }, [wizardStep, wizardMode]);

  useEffect(() => {
    setUploadedSlotMeta({});
    setLatestWebhookLog(null);
    if (!campaign?.campaign_code) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiClient.get(
          `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/webhook-logs`,
          {
            headers: getAdminAuthHeaders(),
            timeout: 10000,
          }
        );
        if (cancelled) return;
        const data = (res.data || {}) as Record<string, unknown>;
        const latest =
          (data.latest_dispatch as Record<string, unknown> | undefined) ||
          (Array.isArray(data.logs) && data.logs.length > 0
            ? (data.logs[0] as Record<string, unknown>)
            : undefined);
        if (latest) {
          setLatestWebhookLog({
            id: latest.id !== undefined ? Number(latest.id) : null,
            campaign_code: String(latest.campaign_code ?? campaign.campaign_code),
            target_channel: latest.target_channel ? String(latest.target_channel) : 'SOCIAL_WEBHOOK',
            delivery_status: String(latest.delivery_status ?? 'DRY_RUN_LOGGED').toUpperCase(),
            signature_hmac: String(latest.signature_hmac ?? ''),
            http_status: latest.http_status !== undefined ? Number(latest.http_status) : null,
            webhook_url: latest.webhook_url ? String(latest.webhook_url) : null,
            created_at: latest.created_at ? String(latest.created_at) : null,
            fb_post_id: latest.fb_post_id ? String(latest.fb_post_id) : null,
            fb_post_url: latest.fb_post_url ? String(latest.fb_post_url) : null,
            fb_comment_id: latest.fb_comment_id ? String(latest.fb_comment_id) : null,
            first_comment_status: latest.first_comment_status
              ? String(latest.first_comment_status)
              : null,
            scheduled_publish_at: latest.scheduled_publish_at
              ? String(latest.scheduled_publish_at)
              : null,
            image_mode: latest.image_mode ? String(latest.image_mode) : null,
            first_comment_preview: latest.first_comment_preview
              ? String(latest.first_comment_preview)
              : null,
          });
        }
      } catch {
        // Silent fallback if no logs yet
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [campaign?.campaign_code]);

  useEffect(() => {
    if (!campaign) return;
    setTitleDraft(campaign.campaign_title);
    setSocialDraft(campaign.social_post_content);
    setHeadlineDraft(campaign.homepage_banner_headline);
    setSubtextDraft(campaign.homepage_banner_subtext);
    setHashtagsDraft(campaign.hashtags.join(' '));
    setVoucherDraft(campaign.voucher_code);
    setDiscountDraft(campaign.discount_percent);
    setCtaLabelDraft(campaign.cta_label || '');
    setCtaUrlDraft(campaign.cta_url || '');
    setPriorityDraft(campaign.priority ?? 50);
    setPrizePoolDraft(campaign.event_metadata?.prize_pool || '');
    setEntryFeeDraft(campaign.event_metadata?.entry_fee || '');
    setCampaignVideoUrl(campaign.event_metadata?.video_url || null);
    setMaxTeamsDraft(
      campaign.event_metadata?.max_teams ? String(campaign.event_metadata.max_teams) : ''
    );
    setRegDeadlineDraft(campaign.event_metadata?.registration_deadline || '');
    setAbEnabledDraft(Boolean(campaign.ab_test_enabled));
    setVariantADraft({
      headline: campaign.ab_variants?.A?.headline ?? campaign.homepage_banner_headline,
      subheadline: campaign.ab_variants?.A?.subheadline ?? campaign.homepage_banner_subtext,
      cta_label: campaign.ab_variants?.A?.cta_label ?? (campaign.cta_label || ''),
      poster_theme: campaign.ab_variants?.A?.poster_theme ?? campaign.poster_theme,
      poster_image_url: campaign.ab_variants?.A?.poster_image_url ?? campaign.poster_image_path,
      banner_wide_url: campaign.ab_variants?.A?.banner_wide_url ?? campaign.banner_image_path,
    });
    setVariantBDraft({
      headline: campaign.ab_variants?.B?.headline ?? '',
      subheadline: campaign.ab_variants?.B?.subheadline ?? '',
      cta_label: campaign.ab_variants?.B?.cta_label ?? '',
      poster_theme:
        campaign.ab_variants?.B?.poster_theme ??
        getNextPosterTheme(campaign.poster_theme, campaign.campaign_type),
      poster_image_url: campaign.ab_variants?.B?.poster_image_url ?? '',
      banner_wide_url: campaign.ab_variants?.B?.banner_wide_url ?? '',
    });
    setAbDirty(false);
    setIsEditing(false);
    setImgError(false);
    setBannerImgError(false);
    setLoadedPosterDims(null);
    setLoadedBannerDims(null);
    setWideBannerOpen(Boolean(campaign.banner_image_path));
    clearLocalPreview('poster');
    clearLocalPreview('banner');
  }, [
    campaign?.campaign_code,
    campaign?.version_no,
    campaign?.poster_cache_ts,
    campaign?.poster_source,
    campaign?.poster_image_path,
    campaign?.banner_image_path,
    campaign?.voucher_code,
    campaign?.social_post_content,
    campaign?.homepage_banner_headline,
    campaign?.ab_test_enabled,
    campaign?.ab_winner_variant,
    campaign?.ab_variants,
    clearLocalPreview,
  ]);

  useEffect(() => {
    if (!lightboxOpen && !confirmOverwriteModal && !fbModalOpen && !videoLibraryModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxOpen(false);
        setConfirmOverwriteModal(null);
        setVideoLibraryModalOpen(false);
        if (!fbPublishing) setFbModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxOpen, confirmOverwriteModal, fbModalOpen, fbPublishing, videoLibraryModalOpen]);

  const serverPosterSrc = campaign
    ? buildPosterImgSrc(campaign.poster_image_path, campaign.version_no, campaign.poster_cache_ts)
    : null;
  const posterSrc = localPosterPreview?.url || serverPosterSrc;

  const serverBannerSrc = campaign?.banner_image_path
    ? buildPosterImgSrc(campaign.banner_image_path, campaign.version_no, campaign.poster_cache_ts)
    : null;
  const bannerSrc = localBannerPreview?.url || serverBannerSrc;

  const isCustomPoster = campaign?.poster_source === 'CUSTOM_UPLOAD';
  const isPromotion = !campaign || campaign.campaign_type === 'PROMOTION';
  const typeMeta = CAMPAIGN_TYPE_META[campaign?.campaign_type || 'PROMOTION'];
  const themeMeta =
    POSTER_THEME_META[campaign?.poster_theme || 'emerald_stadium'] ||
    POSTER_THEME_META.emerald_stadium;
  const nextThemeMeta =
    POSTER_THEME_META[
      getNextPosterTheme(campaign?.poster_theme || 'emerald_stadium', campaign?.campaign_type)
    ];

  const isBusy =
    generating ||
    regenerating ||
    cyclingPoster ||
    uploadingSlot !== null ||
    switchingPosterSource ||
    generatingAbVariant ||
    dispatchingWebhook ||
    fbPublishing ||
    savingEdit ||
    publishing ||
    uploadingBgVideo ||
    deletingBgVideo ||
    Boolean(assigningLibraryUrl) ||
    step2Advancing ||
    step3Submitting;

  const loadFacebookStatus = useCallback(async (verifyLive = false) => {
    setFbStatusLoading(true);
    try {
      const res = await apiClient.get('/api/ai/marketing/social/facebook-status', {
        params: { verify_live: verifyLive },
        headers: getAdminAuthHeaders(),
        timeout: 10000,
      });
      const d = (res.data || {}) as FacebookPageStatusInfo;
      setFbStatus(d);
    } catch {
      setFbStatus({
        configured: false,
        status_message: 'Không thể kiểm tra trạng thái Fanpage Facebook lúc này.',
      });
    } finally {
      setFbStatusLoading(false);
    }
  }, []);

  // Automatically check Facebook connection status when user enables Facebook in Step 3
  useEffect(() => {
    if (wizardMode && wizardStep === 3 && publishToFacebook && !fbStatus && !fbStatusLoading) {
      void loadFacebookStatus(true);
    }
  }, [wizardMode, wizardStep, publishToFacebook, fbStatus, fbStatusLoading, loadFacebookStatus]);

  const handleOpenFacebookModal = () => {
    if (!campaign) return;
    setFbDuplicatePrompt(null);
    setFbImageMode(campaign.poster_source === 'CUSTOM_UPLOAD' ? 'POSTER' : 'OG_SOCIAL');
    setFbModalOpen(true);
    void loadFacebookStatus(true);
  };

  const executePublishFacebook = async (
    allowRepost = false,
    options?: { closeModal?: boolean; silentToast?: boolean }
  ): Promise<{
    ok: boolean;
    status: string;
    log?: SocialWebhookLogEntry;
    duplicate?: DuplicateFacebookPrompt;
    message?: string;
  }> => {
    if (!campaign) return { ok: false, status: 'FAILED' };
    setFbPublishing(true);
    setFbDuplicatePrompt(null);
    try {
      const scheduledIso =
        fbScheduleEnabled && fbScheduledLocal
          ? `${fbScheduledLocal.length === 16 ? `${fbScheduledLocal}:00` : fbScheduledLocal}+07:00`
          : undefined;
      const res = await apiClient.post(
        `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/publish-facebook`,
        {
          target_channel: 'FACEBOOK_PAGE',
          image_mode: fbImageMode,
          auto_first_comment: fbAutoFirstComment,
          scheduled_publish_at: scheduledIso,
          allow_repost: allowRepost,
          caption_override:
            (isEditing || wizardMode) && socialDraft.trim() ? socialDraft.trim() : undefined,
        },
        {
          headers: getAdminAuthHeaders(),
          timeout: 25000,
        }
      );
      const data = (res.data || {}) as Record<string, unknown>;
      const statusStr = String(data.delivery_status ?? 'DRY_RUN_LOGGED').toUpperCase();
      const entry: SocialWebhookLogEntry = {
        id: data.log_id !== undefined ? Number(data.log_id) : null,
        campaign_code: campaign.campaign_code,
        target_channel: 'FACEBOOK_PAGE',
        delivery_status: statusStr,
        signature_hmac: String(data.signature_hmac ?? ''),
        http_status: data.http_status !== undefined ? Number(data.http_status) : 200,
        webhook_url: data.webhook_url ? String(data.webhook_url) : null,
        created_at: data.created_at ? String(data.created_at) : new Date().toISOString(),
        fb_post_id: data.fb_post_id ? String(data.fb_post_id) : null,
        fb_post_url: data.fb_post_url ? String(data.fb_post_url) : null,
        fb_comment_id: data.fb_comment_id ? String(data.fb_comment_id) : null,
        first_comment_status: data.first_comment_status ? String(data.first_comment_status) : null,
        scheduled_publish_at: data.scheduled_publish_at ? String(data.scheduled_publish_at) : null,
        image_mode: data.image_mode ? String(data.image_mode) : fbImageMode,
        first_comment_preview: data.first_comment_preview
          ? String(data.first_comment_preview)
          : null,
      };
      setLatestWebhookLog(entry);
      const msg = String(
        data.message ||
          (statusStr === 'DELIVERED'
            ? '📘 Đã đăng bài lên Fanpage Facebook thành công!'
            : statusStr === 'SCHEDULED'
              ? '🕒 Đã hẹn giờ đăng bài lên Fanpage Facebook thành công!'
              : statusStr === 'DRY_RUN_LOGGED'
                ? '📘 Đã kiểm tra ảnh & chạy thử thành công (chưa kết nối Fanpage thật trong cấu hình).'
                : 'Đăng bài lên Fanpage Facebook chưa thành công.')
      );
      if (!options?.silentToast) {
        onToast(statusStr === 'FAILED' ? 'error' : 'success', msg);
      }
      if (options?.closeModal && statusStr !== 'FAILED') {
        setFbModalOpen(false);
      }
      return { ok: statusStr !== 'FAILED', status: statusStr, log: entry, message: msg };
    } catch (err) {
      const e = err as {
        response?: { status?: number; data?: Record<string, unknown> };
      };
      if (e?.response?.status === 409 && e.response.data?.duplicate_detected) {
        const d = e.response.data;
        const dup: DuplicateFacebookPrompt = {
          previous_post_id: d.previous_post_id ? String(d.previous_post_id) : null,
          previous_post_url: d.previous_post_url ? String(d.previous_post_url) : null,
          previous_published_at: d.previous_published_at ? String(d.previous_published_at) : null,
          message: String(
            d.message || 'Chiến dịch này đã từng được đăng lên Fanpage Facebook trước đó.'
          ),
        };
        setFbDuplicatePrompt(dup);
        return { ok: false, status: 'DUPLICATE', duplicate: dup, message: dup.message };
      }
      const errMsg = String(
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          'Không thể đăng bài lên Fanpage Facebook lúc này.'
      );
      if (!options?.silentToast) {
        onToast('error', errMsg);
      }
      return { ok: false, status: 'FAILED', message: errMsg };
    } finally {
      setFbPublishing(false);
    }
  };

  const handlePublishFacebook = async (allowRepost = false) => {
    if (!campaign || fbPublishing) return;
    await executePublishFacebook(allowRepost, { closeModal: true });
  };

  const handleDispatchSocialWebhook = async () => {
    if (!campaign || dispatchingWebhook) return;
    setDispatchingWebhook(true);
    try {
      const res = await apiClient.post(
        `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/dispatch-social-webhook`,
        { target_channel: 'SOCIAL_WEBHOOK' },
        {
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        }
      );
      const data = (res.data || {}) as Record<string, unknown>;
      const statusStr = String(data.delivery_status ?? 'DRY_RUN_LOGGED').toUpperCase();
      const sigStr = String(data.signature_hmac ?? '');
      setLatestWebhookLog({
        id: data.log_id !== undefined ? Number(data.log_id) : null,
        campaign_code: campaign.campaign_code,
        target_channel: 'SOCIAL_WEBHOOK',
        delivery_status: statusStr,
        signature_hmac: sigStr,
        http_status: data.http_status !== undefined ? Number(data.http_status) : 200,
        webhook_url: data.webhook_url ? String(data.webhook_url) : null,
        created_at: data.created_at ? String(data.created_at) : new Date().toISOString(),
      });
      onToast(
        statusStr === 'FAILED' ? 'error' : 'success',
        statusStr === 'DELIVERED'
          ? `🚀 Đã gửi bài tự động sang Zalo OA / Webhook thành công (HTTP ${data.http_status ?? 200})!`
          : statusStr === 'DRY_RUN_LOGGED'
            ? '🚀 Đã đóng gói & ghi nhận chế độ chạy thử Webhook Zalo OA / n8n!'
            : `Gửi Webhook Zalo OA / n8n chưa thành công (HTTP ${data.http_status ?? 'ERR'}).`
      );
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          'Không thể gửi tự động sang Zalo OA / Webhook lúc này.'
      );
    } finally {
      setDispatchingWebhook(false);
    }
  };

  const handleSelectUploadFile = useCallback(
    async (file: File | null, slot: MediaSlot) => {
      if (!campaign || !file) return;
      const inspection: MediaFileInspection = await inspectLocalImageFile(file, slot);
      if (!inspection.valid) {
        onToast('error', inspection.error || 'Tệp ảnh không hợp lệ.');
        return;
      }

      if (slot === 'poster') {
        if (localPosterUrlRef.current) URL.revokeObjectURL(localPosterUrlRef.current);
        localPosterUrlRef.current = inspection.previewUrl || null;
        setLocalPosterPreview({
          url: inspection.previewUrl || '',
          width: inspection.width,
          height: inspection.height,
          sizeKb: inspection.sizeKb,
          warning: inspection.warning,
        });
        setImgError(false);
      } else {
        if (localBannerUrlRef.current) URL.revokeObjectURL(localBannerUrlRef.current);
        localBannerUrlRef.current = inspection.previewUrl || null;
        setLocalBannerPreview({
          url: inspection.previewUrl || '',
          width: inspection.width,
          height: inspection.height,
          sizeKb: inspection.sizeKb,
          warning: inspection.warning,
        });
        setBannerImgError(false);
        setWideBannerOpen(true);
      }

      if (inspection.warning) {
        onToast('info', inspection.warning);
      }

      const uploaded = await onUploadMedia(campaign, file, slot);
      if (!uploaded) {
        clearLocalPreview(slot);
      } else {
        setUploadedSlotMeta((prev) => ({
          ...prev,
          [slot]: {
            width: uploaded.width || inspection.width,
            height: uploaded.height || inspection.height,
            sizeKb: uploaded.size_bytes
              ? Math.max(1, Math.round(uploaded.size_bytes / 1024))
              : inspection.sizeKb,
            warning: inspection.warning,
          },
        }));
      }
    },
    [campaign, clearLocalPreview, onToast, onUploadMedia]
  );

  const handleCopyContent = () => {
    if (!campaign) return;
    const text =
      contentTab === 'social'
        ? [
            titleDraft || campaign.campaign_title,
            '',
            socialDraft || campaign.social_post_content,
            '',
            discountDraft > 0 && (voucherDraft || campaign.voucher_code)
              ? `🎁 Mã giảm giá: ${voucherDraft || campaign.voucher_code} (Giảm -${discountDraft}%)`
              : '',
            campaign.event_metadata?.prize_pool
              ? `🏆 Tổng giải thưởng: ${campaign.event_metadata.prize_pool}`
              : '',
            campaign.event_metadata?.entry_fee
              ? `🎟️ Lệ phí: ${campaign.event_metadata.entry_fee}`
              : '',
            campaign.bonus_perks.length > 0
              ? `🎉 Quà tặng: ${campaign.bonus_perks.join(', ')}`
              : '',
            `📍 ${campaign.branch_name} • Khung giờ: ${campaign.applicable_time_window}`,
            hashtagsDraft || campaign.hashtags.join(' '),
          ]
            .filter(Boolean)
            .join('\n')
        : [
            headlineDraft || campaign.homepage_banner_headline,
            subtextDraft || campaign.homepage_banner_subtext,
            discountDraft > 0
              ? `Mã giảm giá: ${voucherDraft || campaign.voucher_code} (-${discountDraft}%)`
              : `Nút bấm: ${ctaLabelDraft || campaign.cta_label || typeMeta.defaultCtaLabel} (${ctaUrlDraft || campaign.cta_url || typeMeta.defaultCtaUrl})`,
          ].join('\n');

    navigator.clipboard?.writeText(text);
    setCopiedCopy(true);
    onToast(
      'success',
      contentTab === 'social'
        ? 'Đã chép toàn bộ bài đăng kèm hashtag!'
        : 'Đã chép nội dung hiển thị trên Trang chủ!'
    );
    window.setTimeout(() => setCopiedCopy(false), 2200);
  };

  const handleDownloadPoster = async () => {
    if (!campaign || !posterSrc) {
      onToast('error', 'Chưa có ảnh Poster để tải về.');
      return;
    }
    const cleanPath = (campaign.poster_image_path || '').split('?')[0].toLowerCase();
    const ext = cleanPath.endsWith('.webp')
      ? 'webp'
      : cleanPath.endsWith('.jpg') || cleanPath.endsWith('.jpeg')
        ? 'jpg'
        : 'png';
    const filename = `SPORTY_${(voucherDraft || campaign.voucher_code || campaign.campaign_code).replace(/[^A-Z0-9_-]/gi, '')}_v${campaign.version_no}.${ext}`;
    try {
      const response = await fetch(posterSrc);
      if (!response.ok) throw new Error('HTTP error');
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(blobUrl);
      onToast('success', `Đã tải ảnh Poster (${filename}) về máy!`);
    } catch {
      const link = document.createElement('a');
      link.href = posterSrc;
      link.download = filename;
      link.target = '_blank';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };

  const loadReusableVideoLibrary = useCallback(async () => {
    setLoadingVideoLibrary(true);
    try {
      const res = await apiClient.get('/api/ai/marketing/hero-media/library', {
        headers: getAdminAuthHeaders(),
        timeout: 12000,
      });
      const data = (res.data || {}) as Record<string, unknown>;
      if (Array.isArray(data.reusable_files)) {
        const list = (data.reusable_files as Array<Record<string, unknown>>)
          .filter((f) => Boolean(f?.public_url))
          .map((f) => ({
            filename: String(f.filename || ''),
            public_url: String(f.public_url || ''),
            size_bytes: f.size_bytes !== undefined ? Number(f.size_bytes) : undefined,
            size_mb:
              f.size_mb !== undefined
                ? Number(f.size_mb)
                : f.size_bytes !== undefined
                  ? Number((Number(f.size_bytes) / (1024 * 1024)).toFixed(1))
                  : undefined,
            updated_at: f.updated_at ? String(f.updated_at) : null,
            used_by_count: f.used_by_count !== undefined ? Number(f.used_by_count) : 0,
            used_by_labels: Array.isArray(f.used_by_labels)
              ? f.used_by_labels.map((x) => String(x))
              : [],
          }));
        setReusableVideos(list);
      } else if (Array.isArray(data.items)) {
        const seen = new Set<string>();
        const deduped: ReusableVideoFile[] = [];
        for (const item of data.items as Array<Record<string, unknown>>) {
          const pub = String(item.public_url || item.video_url || '').trim();
          if (!pub || seen.has(pub)) continue;
          seen.add(pub);
          const fn = String(item.filename || pub.split('/').pop() || pub);
          deduped.push({
            filename: fn,
            public_url: pub,
            size_mb: item.size_mb !== undefined ? Number(item.size_mb) : undefined,
            updated_at: item.updated_at ? String(item.updated_at) : null,
            used_by_count: item.used_by_count !== undefined ? Number(item.used_by_count) : 1,
            used_by_labels: item.label ? [String(item.label)] : [],
          });
        }
        setReusableVideos(deduped);
      } else {
        setReusableVideos([]);
      }
    } catch {
      setReusableVideos([]);
      onToast('error', 'Không thể tải Kho Video lúc này.');
    } finally {
      setLoadingVideoLibrary(false);
    }
  }, [onToast]);

  const handleOpenVideoLibraryModal = () => {
    setVideoLibraryModalOpen(true);
    void loadReusableVideoLibrary();
  };

  const handleAssignVideoFromLibrary = async (file: ReusableVideoFile) => {
    if (!campaign || assigningLibraryUrl) return;
    setAssigningLibraryUrl(file.public_url);
    try {
      const res = await apiClient.post(
        `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/assign-video`,
        {
          video_url: file.public_url,
          video_slot: 'background',
        },
        {
          headers: getAdminAuthHeaders(),
          timeout: 20000,
        }
      );
      const d = (res.data || {}) as Record<string, unknown>;
      const assignedUrl = d.video_url ? String(d.video_url) : file.public_url;
      setCampaignVideoUrl(assignedUrl);
      setVideoLibraryModalOpen(false);
      onToast(
        'success',
        `🎬 Đã gắn video "${file.filename}" từ Kho Video làm Video nền chiến dịch!`
      );
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          'Không thể gắn video từ Kho Video lúc này.'
      );
    } finally {
      setAssigningLibraryUrl(null);
    }
  };

  const handleUploadCampaignBgVideo = async (file: File | null) => {
    if (!campaign || !file) return;
    if (file.size > 300 * 1024 * 1024) {
      onToast(
        'error',
        `Dung lượng video (${(file.size / 1048576).toFixed(1)}MB) vượt quá giới hạn 300MB. Vui lòng nén nhẹ hơn.`
      );
      return;
    }
    setUploadingBgVideo(true);
    setBgUploadPercent(0);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('video_slot', 'background');
      const res = await apiClient.post(
        `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/upload-video`,
        fd,
        {
          headers: {
            ...getAdminAuthHeaders(),
            'Content-Type': 'multipart/form-data',
          },
          timeout: 600000,
          onUploadProgress: (progressEvent) => {
            if (progressEvent.total && progressEvent.total > 0) {
              setBgUploadPercent(
                Math.min(100, Math.round((progressEvent.loaded * 100) / progressEvent.total))
              );
            }
          },
        }
      );
      const d = (res.data || {}) as Record<string, unknown>;
      if (d.video_url !== undefined) {
        setCampaignVideoUrl(d.video_url ? String(d.video_url) : null);
      }
      onToast('success', '🎬 Đã tải Video nền chiến dịch từ máy tính lên thành công!');
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          'Tải video thất bại. Chỉ hỗ trợ tệp .mp4, .webm hoặc .mov (≤ 300MB).'
      );
    } finally {
      setUploadingBgVideo(false);
      setBgUploadPercent(0);
      if (bgVideoInputRef.current) bgVideoInputRef.current.value = '';
    }
  };

  const handleDeleteCampaignBgVideo = async () => {
    if (!campaign) return;
    setDeletingBgVideo(true);
    try {
      await apiClient.delete(
        `/api/ai/marketing/campaigns/${encodeURIComponent(campaign.campaign_code)}/video`,
        {
          params: { video_slot: 'background' },
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        }
      );
      setCampaignVideoUrl(null);
      onToast('success', 'Đã gỡ video riêng — chiến dịch sẽ dùng lại Video nền mặc định Trang chủ.');
    } catch {
      onToast('error', 'Không thể gỡ video nền lúc này.');
    } finally {
      setDeletingBgVideo(false);
    }
  };

  const resolveCampaignVideoSrc = (raw?: string | null): string | null => {
    if (!raw) return null;
    const s = String(raw).trim();
    if (!s) return null;
    if (/^https?:\/\//i.test(s)) return s;
    return `${API_BASE_URL}${s.startsWith('/') ? s : `/${s}`}`;
  };

  const handleConfirmSaveEdit = async (placementsOverride?: string[]) => {
    if (!campaign) return;
    const minDisc = campaign.campaign_type === 'PROMOTION' ? 5 : 0;
    const maxDisc =
      campaign.campaign_type === 'PROMOTION' ? (campaign.allow_floor_override ? 60 : 40) : 60;
    const clampedDiscount = Math.min(
      maxDisc,
      Math.max(
        minDisc,
        Number.isFinite(Number(discountDraft)) ? Number(discountDraft) : campaign.discount_percent
      )
    );
    const cleanCode = (voucherDraft || campaign.voucher_code || '').trim().toUpperCase();
    const parsedTags = hashtagsDraft
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => (t.startsWith('#') ? t : `#${t}`));

    const nextEventMeta = cleanEventMetadataForApi({
      ...campaign.event_metadata,
      ...(!isPromotion
        ? {
            prize_pool: prizePoolDraft,
            entry_fee: entryFeeDraft,
            max_teams: maxTeamsDraft.trim() ? Number(maxTeamsDraft) : null,
            registration_deadline: regDeadlineDraft,
          }
        : {}),
      video_url: campaignVideoUrl ?? campaign.event_metadata?.video_url ?? null,
    });

    await onSaveEdit(campaign.campaign_code, {
      campaign_title: titleDraft.trim() || campaign.campaign_title,
      social_post_content: socialDraft.trim() || campaign.social_post_content,
      homepage_banner_headline: headlineDraft.trim() || campaign.homepage_banner_headline,
      homepage_banner_subtext: subtextDraft.trim() || campaign.homepage_banner_subtext,
      hashtags: parsedTags.length > 0 ? parsedTags : campaign.hashtags,
      voucher_code: cleanCode,
      discount_percent: clampedDiscount,
      cta_label: ctaLabelDraft.trim() || null,
      cta_url: ctaUrlDraft.trim() || null,
      priority: Math.min(100, Math.max(0, Math.round(Number(priorityDraft) || 50))),
      event_metadata: nextEventMeta,
      ...(placementsOverride ? { display_placements: placementsOverride } : {}),
    });
    setIsEditing(false);
  };

  const handleRegenerateClick = async (noteOverride?: string) => {
    if (!campaign) return;
    const activeNote = (noteOverride ?? revisionNote).trim();
    if (campaign.poster_source === 'CUSTOM_UPLOAD' && regenScope === 'FULL') {
      if (noteOverride !== undefined) setRevisionNote(noteOverride);
      setConfirmOverwriteModal({ mode: 'FULL_REGEN' });
      return;
    }
    await onRegenerate(campaign, regenScope, activeNote);
    setRevisionNote('');
  };

  const handleQuickRefineChip = (chipText: string) => {
    if (isBusy) return;
    setRevisionNote(chipText);
    revisionInputRef.current?.focus();
    void handleRegenerateClick(chipText);
  };

  const handleCycleAiThemeClick = async () => {
    if (!campaign) return;
    if (campaign.poster_source === 'CUSTOM_UPLOAD') {
      setConfirmOverwriteModal({ mode: 'CYCLE_AI_THEME' });
      return;
    }
    await onCyclePosterTheme(campaign);
  };

  const handleApproveClick = async () => {
    if (!campaign) return;
    const voucherChanged =
      voucherDraft.trim().toUpperCase() !== (campaign.voucher_code || '').trim().toUpperCase();
    if (voucherChanged && (voucherDraft.trim().length >= 3 || !isPromotion)) {
      await handleConfirmSaveEdit();
    }
    await onApproveAndPublish(campaign);
  };

  const togglePlacement = (placementId: string) => {
    setSelectedPlacements((prev) =>
      prev.includes(placementId) ? prev.filter((p) => p !== placementId) : [...prev, placementId]
    );
  };

  const renderStatusPill = (c: MarketingCampaign) => {
    if (c.lifecycle_status === 'REVOKED' || c.status === 'REVOKED') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-500/20 border border-rose-500/50 text-xs font-bold text-rose-200 whitespace-nowrap">
          <Ban size={13} className="text-rose-400 shrink-0" />
          <span>Đã tạm dừng</span>
        </span>
      );
    }
    if (c.lifecycle_status === 'EXPIRED') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-700/60 border border-slate-600 text-xs font-bold text-slate-300 whitespace-nowrap">
          <Clock size={13} className="text-slate-400 shrink-0" />
          <span>Đã kết thúc</span>
        </span>
      );
    }
    if (c.sync_status === 'SYNCED_BOOKING_SERVICE' && c.lifecycle_status === 'SCHEDULED') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/55 text-xs font-bold text-amber-200 whitespace-nowrap">
          <CalendarClock size={13} className="text-amber-300 shrink-0" />
          <span>{c.display_mode === 'UPCOMING_TEASER' ? 'Sắp diễn ra' : 'Đã lên lịch chạy'}</span>
        </span>
      );
    }
    if (c.sync_status === 'SYNCED_BOOKING_SERVICE' || c.lifecycle_status === 'ACTIVE') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/60 text-xs font-bold text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.28)] whitespace-nowrap">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
          </span>
          <span>Đang chạy trên Website</span>
        </span>
      );
    }
    if (c.sync_status === 'SYNC_FAILED') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-500/20 border border-rose-500/50 text-xs font-bold text-rose-200 whitespace-nowrap">
          <AlertCircle size={13} className="text-rose-400 shrink-0" />
          <span>Cần kiểm tra đồng bộ</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-400/50 text-xs font-bold text-amber-200 whitespace-nowrap">
        <Clock size={13} className="text-amber-400 shrink-0" />
        <span>Bản nháp chưa đăng</span>
      </span>
    );
  };

  // Friendly Empty / Generating State
  if (!campaign) {
    const backAction = onWizardStepChange ? () => onWizardStepChange(1) : onBackToComposer;
    return (
      <section className="bg-[#0f172a]/80 backdrop-blur-md border border-slate-800/80 rounded-2xl p-8 md:p-12 shadow-xl flex flex-col items-center justify-center min-h-[460px] text-center space-y-4">
        {generating ? (
          <>
            <div className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-400/35 shadow-[0_0_24px_rgba(16,185,129,0.2)]">
              <Loader2 size={36} className="animate-spin text-emerald-400" />
            </div>
            <div className="text-lg font-extrabold text-[#f8fafc]">
              AI đang thiết kế bài viết &amp; Poster cho bạn...
            </div>
            <p className="text-sm text-slate-300 max-w-lg leading-relaxed">
              Hệ thống đang tổng hợp thông tin sân, viết bài quảng cáo thu hút và tạo ảnh Poster hoàn
              chỉnh. Quá trình này chỉ mất vài giây!
            </p>
            {advancedMode && (
              <p className="text-[11px] font-mono text-slate-500 max-w-lg">
                Context → ChromaDB RAG &amp; Weather → Copywriter + Ragas Audit → Pillow Poster PNG
              </p>
            )}
          </>
        ) : (
          <>
            <div className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-400 shadow-[0_0_24px_rgba(16,185,129,0.16)]">
              <Sparkles size={32} />
            </div>
            <h2 className="text-lg sm:text-xl font-extrabold text-[#f8fafc]">
              Chưa có bản nháp nào đang mở
            </h2>
            <p className="text-sm text-slate-300 max-w-md leading-relaxed">
              Chưa có bản nháp nào đang mở — hãy chọn mục tiêu ở Bước 1 để AI tạo bài viết &amp;
              Poster trong vài giây!
            </p>
            {backAction && (
              <button
                type="button"
                onClick={backAction}
                className="mt-2 inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-extrabold text-sm shadow-[0_0_22px_rgba(16,185,129,0.35)] transition-all cursor-pointer"
              >
                <ArrowLeft size={16} />
                <span>Quay lại Bước 1 để tạo chiến dịch</span>
              </button>
            )}
          </>
        )}
      </section>
    );
  }

  const safetyPass = String(campaign.guardrail_status || 'PASS').toUpperCase() === 'PASS';
  const faithfulnessPct = Math.round(
    Math.min(
      1,
      Math.max(0, Number.isFinite(campaign.ragas_faithfulness) ? campaign.ragas_faithfulness : 0.95)
    ) * 100
  );
  const isVoucherDirty =
    voucherDraft.trim().toUpperCase() !== (campaign.voucher_code || '').trim().toUpperCase();

  const hasUnsavedContentEdits =
    titleDraft.trim() !== (campaign.campaign_title || '').trim() ||
    socialDraft.trim() !== (campaign.social_post_content || '').trim() ||
    headlineDraft.trim() !== (campaign.homepage_banner_headline || '').trim() ||
    subtextDraft.trim() !== (campaign.homepage_banner_subtext || '').trim() ||
    isVoucherDirty ||
    Number(discountDraft) !== Number(campaign.discount_percent) ||
    hashtagsDraft.trim() !== (campaign.hashtags || []).join(' ').trim() ||
    ctaLabelDraft.trim() !== (campaign.cta_label || '').trim() ||
    ctaUrlDraft.trim() !== (campaign.cta_url || '').trim() ||
    Number(priorityDraft) !== Number(campaign.priority ?? 50) ||
    (!isPromotion &&
      (prizePoolDraft.trim() !== (campaign.event_metadata?.prize_pool || '').trim() ||
        entryFeeDraft.trim() !== (campaign.event_metadata?.entry_fee || '').trim() ||
        maxTeamsDraft.trim() !==
          (campaign.event_metadata?.max_teams ? String(campaign.event_metadata.max_teams) : '') ||
        regDeadlineDraft.trim() !== (campaign.event_metadata?.registration_deadline || '').trim()));

  const friendlyPlacementSummary =
    campaign.target_placements.length > 0
      ? campaign.target_placements.map(formatFriendlyPlacement).join(' + ')
      : 'Trang chủ Website';
  const requiresVoucher = campaign.campaign_type === 'PROMOTION';
  const canSwitchToAi = Boolean(campaign.ai_poster_image_path);
  const canSwitchToCustom = Boolean(campaign.custom_poster_image_path);
  const isAlreadyLive =
    campaign.sync_status === 'SYNCED_BOOKING_SERVICE' ||
    campaign.lifecycle_status === 'ACTIVE' ||
    campaign.lifecycle_status === 'SCHEDULED';
  const isRevoked = campaign.lifecycle_status === 'REVOKED' || campaign.status === 'REVOKED';

  // Adaptive Banner Detection for Live Preview (matches Customer Hero Banner spec)
  const posterAspectRatio =
    localPosterPreview?.width && localPosterPreview?.height
      ? localPosterPreview.width / localPosterPreview.height
      : loadedPosterDims && loadedPosterDims.h > 0
        ? loadedPosterDims.w / loadedPosterDims.h
        : 720 / 1040;
  const hasWideBanner = Boolean(bannerSrc && !bannerImgError);
  const isAdaptiveFullBleed = hasWideBanner || posterAspectRatio >= 1.6;
  const heroVisualSrc = hasWideBanner ? bannerSrc : posterSrc;

  const liveStatus = computeLiveDisplayStatus(campaign);
  const effectiveCtaLabel = ctaLabelDraft.trim() || campaign.cta_label || typeMeta.defaultCtaLabel;
  const effectiveHeadline =
    headlineDraft.trim() || campaign.homepage_banner_headline || campaign.campaign_title;
  const effectiveSubtext =
    subtextDraft.trim() ||
    campaign.homepage_banner_subtext ||
    (isPromotion
      ? 'Đặt sân ngay khung giờ ưu đãi để nhận mã giảm giá trực tiếp & quà tặng hấp dẫn tại sân.'
      : 'Đăng ký tham gia ngay để không bỏ lỡ không khí thể thao sôi động cùng cộng đồng SPORTY.');

  const activePosterDims =
    localPosterPreview?.width && localPosterPreview?.height
      ? { w: localPosterPreview.width, h: localPosterPreview.height, kb: localPosterPreview.sizeKb }
      : isCustomPoster && uploadedSlotMeta.poster?.width && uploadedSlotMeta.poster?.height
        ? {
            w: uploadedSlotMeta.poster.width,
            h: uploadedSlotMeta.poster.height,
            kb: uploadedSlotMeta.poster.sizeKb,
          }
        : loadedPosterDims
          ? {
              w: loadedPosterDims.w,
              h: loadedPosterDims.h,
              kb: isCustomPoster ? uploadedSlotMeta.poster?.sizeKb ?? null : null,
            }
          : null;

  const activePosterWarning =
    localPosterPreview?.warning || (isCustomPoster ? uploadedSlotMeta.poster?.warning : null) || null;

  const activeBannerDims =
    localBannerPreview?.width && localBannerPreview?.height
      ? { w: localBannerPreview.width, h: localBannerPreview.height, kb: localBannerPreview.sizeKb }
      : uploadedSlotMeta.banner?.width && uploadedSlotMeta.banner?.height
        ? {
            w: uploadedSlotMeta.banner.width,
            h: uploadedSlotMeta.banner.height,
            kb: uploadedSlotMeta.banner.sizeKb,
          }
        : loadedBannerDims
          ? {
              w: loadedBannerDims.w,
              h: loadedBannerDims.h,
              kb: uploadedSlotMeta.banner?.sizeKb ?? null,
            }
          : null;

  const activeBannerWarning =
    localBannerPreview?.warning || uploadedSlotMeta.banner?.warning || null;

  const effectiveInsight = campaign.active_learning_insight || activeLearningInsight;

  const handleSaveAbDraft = async () => {
    await onSaveAbConfig(campaign.campaign_code, {
      ab_test_enabled: abEnabledDraft,
      ab_variants: {
        A: variantADraft,
        B: variantBDraft,
      },
    });
    setAbDirty(false);
  };

  const handleProceedToStep3 = async () => {
    if (step2Advancing) return;
    setStep2Advancing(true);
    try {
      if (hasUnsavedContentEdits) {
        await handleConfirmSaveEdit();
      }
      if (abDirty) {
        await handleSaveAbDraft();
      }
      onWizardStepChange?.(3);
    } finally {
      setStep2Advancing(false);
    }
  };

  const handleWizardStep3Publish = async () => {
    if (step3Submitting) return;
    const normalizedSelected = normalizePlacementList(selectedPlacements);
    const wantsWebsite = normalizedSelected.length > 0;

    if (!wantsWebsite && !publishToFacebook) {
      onToast('error', 'Vui lòng tích chọn ít nhất 1 nơi hiển thị trước khi đăng.');
      return;
    }
    if (wantsWebsite && requiresVoucher && !voucherDraft.trim()) {
      onToast(
        'error',
        'Vui lòng quay lại Bước 2 nhập Mã giảm giá (Voucher) cho chương trình khuyến mãi.'
      );
      return;
    }
    if (publishToFacebook && fbScheduleEnabled && !fbScheduledLocal) {
      onToast('error', 'Vui lòng chọn ngày giờ hẹn đăng cho Fanpage Facebook.');
      return;
    }

    setStep3Submitting(true);
    try {
      let websitePublished = false;
      if (wantsWebsite) {
        const placementsChanged = !arePlacementListsEqual(
          normalizedSelected,
          campaign.target_placements
        );
        if (placementsChanged || hasUnsavedContentEdits) {
          await handleConfirmSaveEdit(normalizedSelected);
        }
        await onApproveAndPublish(campaign);
        websitePublished = true;
      }

      if (publishToFacebook) {
        const fbRes = await executePublishFacebook(false, {
          closeModal: false,
          silentToast: wantsWebsite,
        });
        // If ONLY Facebook was checked and duplicate detected (409), stay on Step 3 so user can confirm repost
        if (!wantsWebsite && fbRes.status === 'DUPLICATE') {
          return;
        }
        if (!wantsWebsite && !fbRes.ok) {
          return;
        }
        setPublishSummary({
          websitePublished,
          placements: normalizedSelected,
          facebookRequested: true,
          facebookStatus: fbRes.status,
          facebookPostUrl: fbRes.log?.fb_post_url || null,
          facebookScheduledAt: fbRes.log?.scheduled_publish_at || null,
          facebookFirstCommentPosted: fbRes.log?.first_comment_status === 'POSTED',
          facebookMessage: fbRes.message || null,
          facebookDuplicate: fbRes.duplicate || null,
        });
      } else {
        setPublishSummary({
          websitePublished,
          placements: normalizedSelected,
          facebookRequested: false,
        });
      }

      setPublishedSuccess(true);
    } finally {
      setStep3Submitting(false);
    }
  };

  const handleVisualSourceTabClick = (target: PosterSource) => {
    if (isBusy) return;
    if (target === 'AI_GENERATED') {
      if (!isCustomPoster) return;
      if (canSwitchToAi) {
        void onSwitchPosterSource(campaign, 'AI_GENERATED');
      } else {
        void handleCycleAiThemeClick();
      }
      return;
    }
    if (isCustomPoster) {
      posterFileInputRef.current?.click();
      return;
    }
    if (canSwitchToCustom) {
      void onSwitchPosterSource(campaign, 'CUSTOM_UPLOAD');
    } else {
      posterFileInputRef.current?.click();
    }
  };

  const renderLiveStatusBadge = () => {
    if (liveStatus === 'UPCOMING_TEASER') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/25 border border-amber-400/60 text-[10px] font-extrabold text-amber-200 backdrop-blur-sm">
          <span>🟡</span>
          <span>Sắp diễn ra</span>
        </span>
      );
    }
    if (liveStatus === 'URGENT') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/30 border border-rose-400/70 text-[10px] font-extrabold text-rose-100 animate-pulse backdrop-blur-sm">
          <Flame size={10} className="text-rose-300" />
          <span>Sắp kết thúc</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/60 text-[10px] font-extrabold text-emerald-200 backdrop-blur-sm">
        <span>🟢</span>
        <span>{isPromotion ? 'Đang diễn ra' : 'Đang mở đăng ký'}</span>
      </span>
    );
  };

  const renderSafetyPill = () => (
    <span
      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-bold whitespace-nowrap ${
        safetyPass
          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
          : 'bg-amber-500/15 border-amber-500/45 text-amber-200'
      }`}
    >
      <span>
        {safetyPass
          ? `✅ Đã kiểm duyệt an toàn (Độ chuẩn xác ${faithfulnessPct}%)`
          : `⚠️ Cần xem kỹ lại nội dung (Độ chuẩn xác ${faithfulnessPct}%)`}
      </span>
    </span>
  );

  // Shared Left-5-Cols Visual Studio: Clean 2-Tab Poster Card + ALWAYS-OPEN Backdrop Video Card
  const renderVisualStudioCard = (isWizardStep2: boolean) => {
    const activeFallbackHeroBgUrl =
      heroDefaultEnabled && (!isPromotion || heroApplyToPromotions) ? defaultHeroBgUrl : null;
    const activeBackdropUrl = campaignVideoUrl || activeFallbackHeroBgUrl;
    const activeBackdropSrc = resolveCampaignVideoSrc(activeBackdropUrl);
    const usingOwnCampaignVideo = Boolean(campaignVideoUrl);

    return (
      <div className="space-y-4">
        {/* Hidden local PC backdrop video file picker */}
        <input
          ref={bgVideoInputRef}
          type="file"
          accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
          className="hidden"
          onChange={(e) => void handleUploadCampaignBgVideo(e.target.files?.[0] || null)}
        />

        {/* CARD 1: CLEAN 2-TAB POSTER STUDIO (✨ Ảnh AI vẽ | 📤 Ảnh từ máy tính) */}
        <div className="rounded-2xl bg-[#090d16]/70 border border-slate-800/90 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-extrabold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
              <ImageIcon size={14} className="text-cyan-400 shrink-0" />
              <span>Hình ảnh Poster quảng cáo</span>
            </span>
            <span
              className={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${
                isCustomPoster
                  ? 'text-cyan-200 border-cyan-400/50 bg-cyan-500/15'
                  : themeMeta.accentClass
              }`}
            >
              {isCustomPoster ? 'Ảnh bạn tải lên' : `Mẫu: ${themeMeta.shortLabel}`}
            </span>
          </div>

          {/* 2 Clean Tabs: ✨ Ảnh AI vẽ | 📤 Ảnh từ máy tính */}
          <div className="grid grid-cols-2 gap-2 p-1.5 rounded-xl bg-slate-950/90 border border-slate-800/90">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => handleVisualSourceTabClick('AI_GENERATED')}
              className={`inline-flex items-center justify-center gap-1.5 py-2.5 px-2.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer disabled:opacity-50 ${
                !isCustomPoster
                  ? 'bg-emerald-500/20 border border-emerald-400/60 text-emerald-100 shadow-sm'
                  : 'border border-transparent text-slate-400 hover:text-white hover:bg-slate-800/70'
              }`}
            >
              {switchingPosterSource && isCustomPoster ? (
                <Loader2 size={14} className="animate-spin shrink-0" />
              ) : (
                <span>✨</span>
              )}
              <span>Ảnh AI vẽ</span>
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={() => handleVisualSourceTabClick('CUSTOM_UPLOAD')}
              className={`inline-flex items-center justify-center gap-1.5 py-2.5 px-2.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer disabled:opacity-50 ${
                isCustomPoster
                  ? 'bg-cyan-500/20 border border-cyan-400/60 text-cyan-100 shadow-sm'
                  : 'border border-transparent text-slate-400 hover:text-white hover:bg-slate-800/70'
              }`}
            >
              {switchingPosterSource && !isCustomPoster ? (
                <Loader2 size={14} className="animate-spin shrink-0" />
              ) : (
                <span>📤</span>
              )}
              <span>Ảnh từ máy tính</span>
            </button>
          </div>

          {/* Crisp Interactive Poster Preview with Drag & Drop */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isBusy) setIsDraggingPoster(true);
            }}
            onDragLeave={() => setIsDraggingPoster(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingPoster(false);
              if (isBusy) return;
              const f = e.dataTransfer.files?.[0] || null;
              if (f) void handleSelectUploadFile(f, 'poster');
            }}
            className={`relative w-full aspect-[720/1040] max-h-[440px] mx-auto rounded-xl overflow-hidden border bg-[#060a13] shadow-2xl flex items-center justify-center group transition-all ${
              isDraggingPoster
                ? 'border-cyan-400 ring-2 ring-cyan-400/50 scale-[1.01]'
                : 'border-slate-700/80'
            }`}
          >
            {posterSrc && !imgError && !generating && !cyclingPoster ? (
              <img
                key={`${posterSrc}`}
                src={posterSrc}
                alt={`Poster ${campaign.campaign_title}`}
                onLoad={(e) => {
                  const el = e.currentTarget;
                  if (el.naturalWidth && el.naturalHeight) {
                    setLoadedPosterDims({ w: el.naturalWidth, h: el.naturalHeight });
                  }
                }}
                onError={() => setImgError(true)}
                className="w-full h-full object-contain bg-[#060a13] transition-transform duration-300 group-hover:scale-[1.015]"
              />
            ) : (
              <div
                className={`w-full h-full bg-gradient-to-br ${themeMeta.previewGradient} p-6 flex flex-col items-center justify-center text-center space-y-3`}
              >
                {generating || cyclingPoster ? (
                  <>
                    <Loader2 size={32} className="animate-spin text-emerald-400" />
                    <div className="text-sm font-bold text-[#f8fafc]">
                      {cyclingPoster
                        ? 'Đang đổi sang mẫu ảnh mới...'
                        : 'Đang thiết kế ảnh Poster...'}
                    </div>
                  </>
                ) : (
                  <>
                    <span className="px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-xs font-bold text-emerald-300">
                      {typeMeta.emoji} SPORTY {typeMeta.shortLabel}
                    </span>
                    {discountDraft > 0 ? (
                      <div className="text-4xl font-black text-emerald-400">-{discountDraft}%</div>
                    ) : (
                      <div className="text-lg font-black text-amber-300 px-2">
                        {campaign.event_metadata?.prize_pool || campaign.campaign_title}
                      </div>
                    )}
                    <div className="text-sm font-bold text-white">{campaign.branch_name}</div>
                    <div className="text-xs text-cyan-300">{campaign.applicable_time_window}</div>
                    {(voucherDraft || campaign.voucher_code) && (
                      <div className="px-3.5 py-1.5 rounded-lg bg-black/50 border border-emerald-500/40 font-mono text-sm font-black text-amber-300">
                        {voucherDraft || campaign.voucher_code}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Uploading Overlay */}
            {uploadingSlot === 'poster' && (
              <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm flex flex-col items-center justify-center gap-2.5 p-5 text-center z-20">
                <Loader2 size={30} className="animate-spin text-cyan-400" />
                <div className="text-sm font-extrabold text-cyan-100">
                  Đang tải ảnh lên &amp; tối ưu độ nét...
                </div>
                <div className="text-xs text-slate-400">Chỉ mất khoảng 1–2 giây</div>
              </div>
            )}

            {/* Drag-Over Overlay */}
            {isDraggingPoster && (
              <div className="absolute inset-0 bg-cyan-950/85 backdrop-blur-sm border-2 border-dashed border-cyan-400 rounded-xl flex flex-col items-center justify-center gap-2.5 p-5 text-center z-20">
                <Upload size={30} className="text-cyan-300 animate-bounce" />
                <div className="text-sm font-extrabold text-white">Thả ảnh vào đây để dùng ngay</div>
                <div className="text-xs text-cyan-200">Hỗ trợ PNG, JPG, WebP (tối đa 5MB)</div>
              </div>
            )}

            {/* Subtle Dimensions Pill */}
            {activePosterDims && !generating && !cyclingPoster && (
              <span className="absolute bottom-2.5 left-2.5 px-2.5 py-1 rounded-lg bg-black/75 border border-white/15 font-mono text-[11px] text-slate-200 backdrop-blur-sm">
                {activePosterDims.w}×{activePosterDims.h} px
                {activePosterDims.kb ? ` • ${activePosterDims.kb} KB` : ''}
              </span>
            )}

            {/* Hover Lightbox Trigger */}
            {posterSrc && !imgError && !generating && !cyclingPoster && (
              <button
                type="button"
                onClick={() => setLightboxOpen(true)}
                aria-label="Phóng to ảnh Poster"
                className="absolute top-3 right-3 p-2 rounded-lg bg-black/70 hover:bg-black/90 border border-white/20 text-slate-100 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
              >
                <Maximize2 size={15} />
              </button>
            )}
          </div>

          {/* Resolution / Aspect Soft Warning */}
          {activePosterWarning && (
            <div className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2 leading-relaxed">
              <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
              <span>{activePosterWarning}</span>
            </div>
          )}

          {/* Contextual Upload / Replace Bar */}
          {isCustomPoster ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => posterFileInputRef.current?.click()}
                className="flex-1 min-w-[140px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-xs font-extrabold text-cyan-100 transition-all disabled:opacity-45 cursor-pointer"
              >
                <Upload size={14} className="text-cyan-300 shrink-0" />
                <span>Chọn ảnh khác</span>
              </button>
              {canSwitchToAi && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void onSwitchPosterSource(campaign, 'AI_GENERATED')}
                  className="flex-1 min-w-[140px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-emerald-200 transition-all disabled:opacity-45 cursor-pointer"
                >
                  <RotateCcw size={14} className="text-emerald-400 shrink-0" />
                  <span>Dùng lại ảnh AI</span>
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => posterFileInputRef.current?.click()}
              className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-slate-900/90 hover:bg-slate-800/90 border border-dashed border-cyan-500/50 hover:border-cyan-400 text-xs font-bold text-cyan-200 transition-all disabled:opacity-45 cursor-pointer"
            >
              <Upload size={14} className="text-cyan-400 shrink-0" />
              <span>Tải ảnh thiết kế riêng từ máy tính (hoặc kéo thả vào ảnh)</span>
            </button>
          )}

          {/* 3 Neat Action Buttons */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => void handleCycleAiThemeClick()}
              disabled={isBusy}
              title={
                isCustomPoster
                  ? `Chuyển sang ảnh AI mẫu ${nextThemeMeta.label}`
                  : `Đổi nhanh sang mẫu màu: ${nextThemeMeta.label}`
              }
              className="flex items-center justify-center gap-1.5 px-2 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-xs font-bold text-amber-200 transition-all disabled:opacity-45 cursor-pointer"
            >
              <Palette
                size={14}
                className={`text-amber-300 shrink-0 ${cyclingPoster ? 'animate-spin' : ''}`}
              />
              <span>{isWizardStep2 ? 'Đổi mẫu ảnh khác' : 'Đổi mẫu ảnh'}</span>
            </button>

            <button
              type="button"
              onClick={() => setLightboxOpen(true)}
              disabled={!posterSrc || imgError || generating || cyclingPoster}
              className="flex items-center justify-center gap-1.5 px-2 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700/90 text-xs font-bold text-slate-200 transition-all disabled:opacity-45 cursor-pointer"
            >
              <Maximize2 size={14} className="text-cyan-400 shrink-0" />
              <span>Phóng to</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadPoster}
              disabled={generating || cyclingPoster || !posterSrc}
              className="flex items-center justify-center gap-1.5 px-2 py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-xs font-bold text-emerald-200 transition-all disabled:opacity-45 cursor-pointer"
            >
              <Download size={14} className="text-emerald-300 shrink-0" />
              <span>{isWizardStep2 ? 'Tải về' : 'Tải ảnh về'}</span>
            </button>
          </div>

          {/* Optional Collapsible Wide Banner Upload (Slot 2) */}
          <div className="pt-2 border-t border-slate-800/80">
            <button
              type="button"
              onClick={() => setWideBannerOpen((prev) => !prev)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-900/70 hover:bg-slate-800/80 border border-slate-800 text-xs font-bold text-slate-300 transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Monitor size={14} className="text-cyan-400 shrink-0" />
                <span className="truncate">
                  {hasWideBanner
                    ? 'Ảnh Banner ngang Trang chủ (Đã có)'
                    : 'Thêm ảnh Banner ngang riêng (Tùy chọn)'}
                </span>
              </span>
              {wideBannerOpen ? (
                <ChevronUp size={15} className="text-slate-400 shrink-0" />
              ) : (
                <ChevronDown size={15} className="text-slate-400 shrink-0" />
              )}
            </button>

            {wideBannerOpen && (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!isBusy) setIsDraggingBanner(true);
                }}
                onDragLeave={() => setIsDraggingBanner(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingBanner(false);
                  if (isBusy) return;
                  const f = e.dataTransfer.files?.[0] || null;
                  if (f) void handleSelectUploadFile(f, 'banner');
                }}
                className={`mt-2.5 rounded-xl border border-dashed p-3.5 space-y-3 transition-all ${
                  isDraggingBanner
                    ? 'bg-cyan-500/15 border-cyan-400'
                    : 'bg-slate-950/70 border-slate-700/90 hover:border-cyan-500/50'
                }`}
              >
                <p className="text-xs text-slate-400 leading-relaxed">
                  Khuyến nghị khổ ngang <strong className="text-slate-200">1600×600 px</strong>.
                  Nếu bỏ qua, Website vẫn tự hiển thị ảnh Poster dọc rất đẹp và không bị cắt chữ.
                </p>

                {hasWideBanner && bannerSrc && (
                  <div className="flex items-center gap-3">
                    <img
                      src={bannerSrc}
                      alt="Banner ngang hiện tại"
                      className="h-14 w-32 rounded-lg object-cover border border-cyan-500/40 bg-slate-950 shrink-0"
                    />
                    <div className="text-xs text-emerald-300 font-semibold space-y-0.5 min-w-0">
                      <div className="flex items-center gap-1">
                        <CheckCircle2 size={13} className="shrink-0" />
                        <span>Đang dùng Banner ngang toàn màn hình</span>
                      </div>
                      {activeBannerDims && (
                        <div className="font-mono text-[11px] text-cyan-300">
                          {activeBannerDims.w}×{activeBannerDims.h} px
                          {activeBannerDims.kb ? ` • ${activeBannerDims.kb} KB` : ''}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {activeBannerWarning && (
                  <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-1.5">
                    <AlertTriangle size={13} className="text-amber-400 shrink-0 mt-0.5" />
                    <span>{activeBannerWarning}</span>
                  </div>
                )}

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => bannerFileInputRef.current?.click()}
                  className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-xs font-extrabold text-cyan-100 disabled:opacity-45 cursor-pointer"
                >
                  {uploadingSlot === 'banner' ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Upload size={14} />
                  )}
                  <span>
                    {uploadingSlot === 'banner'
                      ? 'Đang tải ảnh Banner...'
                      : hasWideBanner
                        ? 'Thay ảnh Banner ngang khác'
                        : 'Chọn ảnh Banner ngang từ máy tính'}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* CARD 2: ALWAYS-OPEN DEDICATED CAMPAIGN BACKDROP VIDEO CARD */}
        <div className="rounded-2xl bg-[#090d16]/75 border border-amber-500/35 p-4 space-y-3.5 shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-extrabold uppercase tracking-wider text-amber-300">
              🎬 Video nền chạy Trang chủ (Backdrop)
            </span>

            {usingOwnCampaignVideo ? (
              <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-[10.5px] font-extrabold text-emerald-200">
                ✓ Video riêng của chiến dịch
              </span>
            ) : activeFallbackHeroBgUrl ? (
              <span className="px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-600/80 text-[10.5px] font-bold text-slate-200">
                Đang dùng Video nền mặc định Trang chủ
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full bg-slate-900 border border-slate-700 text-[10.5px] font-semibold text-slate-400">
                Chưa gắn Video nền
              </span>
            )}
          </div>

          <p className="text-[11.5px] text-slate-300 leading-relaxed">
            Phát toàn màn hình phía sau nội dung chiến dịch trên Trang chủ (khách có thể tự bật tiếng
            ngay trên Banner). Hỗ trợ <strong className="text-white">.mp4 / .webm / .mov</strong>.
          </p>

          {/* 16:9 Live Backdrop Video Preview */}
          <div className="relative rounded-xl overflow-hidden border border-slate-800 bg-black aspect-video flex items-center justify-center">
            {activeBackdropSrc ? (
              <>
                <video
                  key={activeBackdropSrc}
                  src={activeBackdropSrc}
                  muted
                  loop
                  autoPlay
                  playsInline
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-bold text-slate-100 truncate">
                    {usingOwnCampaignVideo
                      ? '🎬 Đang phát Video riêng của chiến dịch'
                      : '🏟️ Đang phát Video nền mặc định Trang chủ'}
                  </span>
                  <span className="text-[10px] font-mono text-slate-300 shrink-0">16:9 Live</span>
                </div>
              </>
            ) : (
              <div className="text-center px-4 py-6 text-slate-500 space-y-1.5">
                <Film size={26} className="mx-auto opacity-50" />
                <div className="text-xs font-bold text-slate-300">Chưa có Video nền đang chạy</div>
                <div className="text-[11px] text-slate-400">
                  Tải video từ máy tính hoặc chọn từ Kho Video bên dưới
                </div>
              </div>
            )}
          </div>

          {/* Live Upload Progress Bar */}
          {uploadingBgVideo && (
            <div className="rounded-xl bg-slate-950/90 border border-emerald-500/35 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="inline-flex items-center gap-1.5 text-emerald-300">
                  <Loader2 size={13} className="animate-spin shrink-0" />
                  <span>
                    {bgUploadPercent >= 100
                      ? 'Đang hoàn tất lưu tệp trên máy chủ...'
                      : 'Đang tải video nền lên máy chủ...'}
                  </span>
                </span>
                <span className="font-mono text-emerald-200">{bgUploadPercent}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-200"
                  style={{ width: `${Math.max(4, bgUploadPercent)}%` }}
                />
              </div>
            </div>
          )}

          {/* 2 Clear Primary Video Buttons + Conditional Remove Button */}
          <div className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={uploadingBgVideo || deletingBgVideo || Boolean(assigningLibraryUrl)}
                onClick={() => bgVideoInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs transition-all disabled:opacity-45 cursor-pointer"
              >
                {uploadingBgVideo && <Loader2 size={14} className="animate-spin shrink-0" />}
                <span>
                  {uploadingBgVideo
                    ? `Đang tải (${bgUploadPercent}%)...`
                    : '📤 Tải video mới từ máy tính (≤ 300MB)'}
                </span>
              </button>

              <button
                type="button"
                disabled={uploadingBgVideo || deletingBgVideo || Boolean(assigningLibraryUrl)}
                onClick={handleOpenVideoLibraryModal}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/55 text-amber-100 font-extrabold text-xs transition-all disabled:opacity-45 cursor-pointer"
              >
                <span>📚 Chọn từ Kho Video</span>
              </button>
            </div>

            {usingOwnCampaignVideo && (
              <button
                type="button"
                disabled={deletingBgVideo || uploadingBgVideo}
                onClick={() => void handleDeleteCampaignBgVideo()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-rose-200 font-bold text-xs transition-all disabled:opacity-45 cursor-pointer"
              >
                {deletingBgVideo && <Loader2 size={13} className="animate-spin shrink-0" />}
                <span>🗑️ Gỡ video riêng</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  // Shared Real Website Live Preview (WYSIWYG Hero Video Backdrop + Popup | Desktop + Mobile)
  const renderWebsiteLivePreview = () => {
    const activeFallbackHeroBgUrl =
      heroDefaultEnabled && (!isPromotion || heroApplyToPromotions) ? defaultHeroBgUrl : null;
    const wysiwygHeroVideoUrl = campaignVideoUrl || activeFallbackHeroBgUrl;
    const wysiwygHeroVideoSrc = resolveCampaignVideoSrc(wysiwygHeroVideoUrl);

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-slate-950 border border-slate-800/90">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-900 border border-slate-800">
            <button
              type="button"
              onClick={() => setPreviewSurface('hero')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-all cursor-pointer ${
                previewSurface === 'hero'
                  ? 'bg-cyan-500/20 border border-cyan-400/50 text-cyan-200'
                  : 'border border-transparent text-slate-400 hover:text-white'
              }`}
            >
              <Monitor size={13} />
              <span>Banner Trang chủ</span>
            </button>
            <button
              type="button"
              onClick={() => setPreviewSurface('popup')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-all cursor-pointer ${
                previewSurface === 'popup'
                  ? 'bg-amber-500/20 border border-amber-400/50 text-amber-200'
                  : 'border border-transparent text-slate-400 hover:text-white'
              }`}
            >
              <Layers size={13} />
              <span>Cửa sổ nổi (Popup)</span>
            </button>
          </div>

          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-900 border border-slate-800">
            <button
              type="button"
              onClick={() => setPreviewViewport('desktop')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-bold transition-all cursor-pointer ${
                previewViewport === 'desktop'
                  ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200'
                  : 'border border-transparent text-slate-400 hover:text-white'
              }`}
            >
              <Monitor size={12} />
              <span>Máy tính</span>
            </button>
            <button
              type="button"
              onClick={() => setPreviewViewport('mobile')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-bold transition-all cursor-pointer ${
                previewViewport === 'mobile'
                  ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200'
                  : 'border border-transparent text-slate-400 hover:text-white'
              }`}
            >
              <Smartphone size={12} />
              <span>Điện thoại</span>
            </button>
          </div>
        </div>

        <div className="rounded-2xl bg-[#070b14] border border-slate-800/90 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-cyan-300">
              {previewSurface === 'hero'
                ? wysiwygHeroVideoSrc
                  ? campaignVideoUrl
                    ? '🎬 Xem trước WYSIWYG: Video nền riêng đang phát phía sau nội dung Trang chủ'
                    : '🎬 Xem trước WYSIWYG: Video nền mặc định Trang chủ đang phát phía sau nội dung'
                  : isAdaptiveFullBleed
                    ? 'Bố cục Banner ngang toàn màn hình trên Trang chủ'
                    : 'Bố cục 2 cột — giữ nguyên vẹn ảnh Poster dọc, không cắt chữ'
                : 'Cửa sổ nổi khi khách truy cập Website (tự ẩn sau 24 giờ)'}
            </span>
            {!wizardMode && (
              <span className="text-slate-400">Hiển thị tại: {friendlyPlacementSummary}</span>
            )}
          </div>

          {previewSurface === 'hero' ? (
            <div
              className={`mx-auto transition-all duration-200 ${
                previewViewport === 'mobile'
                  ? 'max-w-[330px] rounded-[22px] border-2 border-slate-700/90 p-2 bg-[#090d16]'
                  : 'w-full'
              }`}
            >
              {wysiwygHeroVideoSrc ? (
                /* WYSIWYG FULL-BLEED VIDEO BACKDROP HERO (Matches Real Customer Homepage 1:1) */
                <div
                  className={`relative rounded-2xl overflow-hidden border shadow-2xl bg-[#020617] ${
                    liveStatus === 'URGENT'
                      ? 'border-rose-500/70'
                      : liveStatus === 'UPCOMING_TEASER'
                        ? 'border-amber-400/60'
                        : 'border-emerald-500/45'
                  } ${previewViewport === 'mobile' ? 'min-h-[250px]' : 'min-h-[280px]'}`}
                >
                  <video
                    key={wysiwygHeroVideoSrc}
                    src={wysiwygHeroVideoSrc}
                    muted
                    loop
                    autoPlay
                    playsInline
                    className="absolute inset-0 w-full h-full object-cover pointer-events-none"
                  />
                  {/* Exact left-side dark contrast vignette matching Customer Homepage HeroMediaBackground */}
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background:
                        'linear-gradient(90deg, rgba(2,6,23,0.92) 0%, rgba(2,6,23,0.68) 30%, rgba(2,6,23,0.22) 54%, rgba(2,6,23,0) 76%)',
                    }}
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#020617]/75 via-transparent to-[#020617]/25 pointer-events-none" />

                  <div
                    className={`relative z-10 p-4 sm:p-5 h-full flex flex-col justify-between gap-4 ${
                      previewViewport === 'mobile' ? 'min-h-[250px]' : 'min-h-[280px]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {renderLiveStatusBadge()}
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-bold backdrop-blur-sm ${typeMeta.badgeClass}`}
                        >
                          {typeMeta.emoji} {typeMeta.shortLabel}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/65 border border-white/15 text-[10px] font-bold text-slate-200 backdrop-blur-md">
                          <VolumeX size={10} className="text-slate-300" />
                          <span>Bật tiếng</span>
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-black/65 border border-white/15 font-mono text-[10px] text-cyan-200 backdrop-blur-sm">
                          {formatShortRangeVN(campaign.start_at, campaign.end_at)}
                        </span>
                      </div>
                    </div>

                    <div
                      className={`space-y-2.5 ${previewViewport === 'mobile' ? 'w-full' : 'max-w-[78%]'}`}
                    >
                      <div
                        className={`font-black text-white leading-[1.32] pt-1 pb-0.5 drop-shadow-[0_2px_10px_rgba(0,0,0,0.65)] ${
                          previewViewport === 'mobile' ? 'text-base' : 'text-lg sm:text-xl'
                        }`}
                      >
                        {effectiveHeadline}
                      </div>
                      <p className="text-xs text-slate-200/95 line-clamp-2 leading-relaxed drop-shadow">
                        {effectiveSubtext}
                      </p>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {discountDraft > 0 && (
                          <span className="px-2.5 py-0.5 rounded-lg bg-emerald-500 text-slate-950 font-mono text-xs font-black shadow">
                            GIẢM -{discountDraft}%
                          </span>
                        )}
                        {discountDraft > 0 && (voucherDraft || campaign.voucher_code) && (
                          <span className="px-2.5 py-0.5 rounded-lg bg-black/75 border border-emerald-400/55 font-mono text-[11px] font-bold text-emerald-300 backdrop-blur-sm">
                            Mã: {voucherDraft || campaign.voucher_code}
                          </span>
                        )}
                        {!isPromotion && (prizePoolDraft || campaign.event_metadata?.prize_pool) && (
                          <span className="px-2.5 py-0.5 rounded-lg bg-amber-500/25 border border-amber-400/55 text-[11px] font-bold text-amber-200 backdrop-blur-sm">
                            🏆 {prizePoolDraft || campaign.event_metadata?.prize_pool}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 font-extrabold text-xs shadow-lg">
                          <span>{effectiveCtaLabel}</span>
                          <ExternalLink size={12} />
                        </span>
                        <span className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white/10 border border-white/25 text-white font-bold text-xs backdrop-blur-md">
                          <span>MÃ QR</span>
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              ) : isAdaptiveFullBleed && heroVisualSrc && !imgError ? (
                <div
                  className={`relative rounded-2xl overflow-hidden border shadow-xl ${
                    liveStatus === 'URGENT'
                      ? 'border-rose-500/70'
                      : liveStatus === 'UPCOMING_TEASER'
                        ? 'border-amber-400/60'
                        : 'border-emerald-500/45'
                  } ${previewViewport === 'mobile' ? 'min-h-[210px]' : 'min-h-[230px]'}`}
                >
                  <img
                    src={heroVisualSrc}
                    alt="Xem trước Banner ngang"
                    onLoad={(e) => {
                      if (hasWideBanner && e.currentTarget.naturalWidth) {
                        setLoadedBannerDims({
                          w: e.currentTarget.naturalWidth,
                          h: e.currentTarget.naturalHeight,
                        });
                      }
                    }}
                    onError={() => {
                      if (hasWideBanner) setBannerImgError(true);
                      else setImgError(true);
                    }}
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#050914] via-[#050914]/65 to-[#050914]/25" />

                  <div className="relative z-10 p-4 h-full min-h-[220px] flex flex-col justify-between gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {renderLiveStatusBadge()}
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-bold backdrop-blur-sm ${typeMeta.badgeClass}`}
                        >
                          {typeMeta.emoji} {typeMeta.shortLabel}
                        </span>
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-black/65 border border-white/15 font-mono text-[10px] text-cyan-200 backdrop-blur-sm">
                        {formatShortRangeVN(campaign.start_at, campaign.end_at)}
                      </span>
                    </div>

                    <div className="space-y-2">
                      <div
                        className={`font-black text-white leading-snug drop-shadow ${
                          previewViewport === 'mobile' ? 'text-sm' : 'text-base'
                        }`}
                      >
                        {effectiveHeadline}
                      </div>
                      <p className="text-xs text-slate-200/95 line-clamp-2 leading-relaxed">
                        {effectiveSubtext}
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {discountDraft > 0 && (
                            <span className="px-2 py-0.5 rounded-lg bg-emerald-500 text-slate-950 font-mono text-xs font-black">
                              -{discountDraft}%
                            </span>
                          )}
                          {discountDraft > 0 && (voucherDraft || campaign.voucher_code) && (
                            <span className="px-2 py-0.5 rounded-lg bg-black/70 border border-emerald-400/50 font-mono text-[11px] font-bold text-emerald-300">
                              {voucherDraft || campaign.voucher_code}
                            </span>
                          )}
                          {!isPromotion &&
                            (prizePoolDraft || campaign.event_metadata?.prize_pool) && (
                              <span className="px-2 py-0.5 rounded-lg bg-amber-500/25 border border-amber-400/55 text-[11px] font-bold text-amber-200">
                                🏆 {prizePoolDraft || campaign.event_metadata?.prize_pool}
                              </span>
                            )}
                        </div>
                        <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 font-extrabold text-xs shadow-lg">
                          <span>{effectiveCtaLabel}</span>
                          <ExternalLink size={12} />
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className={`rounded-2xl overflow-hidden border bg-gradient-to-br from-emerald-950/55 via-[#0b1326] to-cyan-950/55 p-3.5 shadow-xl grid gap-3.5 items-center ${
                    liveStatus === 'URGENT'
                      ? 'border-rose-500/70'
                      : liveStatus === 'UPCOMING_TEASER'
                        ? 'border-amber-400/60'
                        : 'border-cyan-500/40'
                  } ${previewViewport === 'mobile' ? 'grid-cols-1' : 'grid-cols-12'}`}
                >
                  <div
                    className={`${
                      previewViewport === 'mobile' ? 'w-full max-h-[210px]' : 'col-span-5'
                    } rounded-xl bg-[#090d16] border border-slate-700/80 overflow-hidden flex items-center justify-center p-1`}
                  >
                    {posterSrc && !imgError ? (
                      <img
                        src={posterSrc}
                        alt="Poster dọc nguyên khung"
                        className={`w-full object-contain rounded-lg ${
                          previewViewport === 'mobile' ? 'max-h-[195px]' : 'max-h-[240px]'
                        }`}
                      />
                    ) : (
                      <div className="py-10 text-center text-xs text-slate-400">Ảnh Poster dọc</div>
                    )}
                  </div>

                  <div
                    className={`${previewViewport === 'mobile' ? '' : 'col-span-7'} space-y-2.5 min-w-0`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {renderLiveStatusBadge()}
                      <span
                        className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${typeMeta.badgeClass}`}
                      >
                        {typeMeta.emoji} {typeMeta.shortLabel}
                      </span>
                    </div>

                    <div className="text-sm sm:text-base font-black text-white leading-snug">
                      {effectiveHeadline}
                    </div>

                    <p className="text-xs text-slate-200 leading-relaxed line-clamp-3">
                      {effectiveSubtext}
                    </p>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {discountDraft > 0 && (
                        <span className="px-2 py-0.5 rounded-lg bg-emerald-500 text-slate-950 font-mono text-xs font-black">
                          GIẢM -{discountDraft}%
                        </span>
                      )}
                      {discountDraft > 0 && (voucherDraft || campaign.voucher_code) && (
                        <span className="px-2 py-0.5 rounded-lg bg-[#090d16]/90 border border-emerald-400/45 font-mono text-[11px] font-bold text-emerald-300">
                          Mã: {voucherDraft || campaign.voucher_code}
                        </span>
                      )}
                      {!isPromotion && (prizePoolDraft || campaign.event_metadata?.prize_pool) && (
                        <span className="px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-400/45 text-[11px] font-bold text-amber-200">
                          🏆 {prizePoolDraft || campaign.event_metadata?.prize_pool}
                        </span>
                      )}
                      {!isPromotion && (entryFeeDraft || campaign.event_metadata?.entry_fee) && (
                        <span className="px-2 py-0.5 rounded-lg bg-cyan-500/15 border border-cyan-400/40 text-[11px] font-bold text-cyan-200">
                          🎟️ {entryFeeDraft || campaign.event_metadata?.entry_fee}
                        </span>
                      )}
                      {!isPromotion && (maxTeamsDraft || campaign.event_metadata?.max_teams) && (
                        <span className="px-2 py-0.5 rounded-lg bg-slate-800 border border-slate-700 text-[11px] font-bold text-slate-200">
                          👥 {maxTeamsDraft || campaign.event_metadata?.max_teams} đội
                        </span>
                      )}
                    </div>

                    <div className="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-cyan-300">
                        {campaign.branch_name} • {campaign.applicable_time_window}
                      </span>
                      <span
                        className={`inline-flex items-center justify-center gap-1 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 font-extrabold text-xs shadow-md ${
                          previewViewport === 'mobile' ? 'w-full' : ''
                        }`}
                      >
                        <span>{effectiveCtaLabel}</span>
                        <ExternalLink size={12} />
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="py-2 flex items-center justify-center">
              <div
                className={`w-full rounded-2xl bg-[#0f172a] border border-slate-700/90 shadow-2xl overflow-hidden ${
                  previewViewport === 'mobile' ? 'max-w-[295px]' : 'max-w-[390px]'
                }`}
              >
                <div className="relative bg-[#090d16] p-2 flex items-center justify-center">
                  {posterSrc && !imgError ? (
                    <img
                      src={posterSrc}
                      alt="Xem trước cửa sổ nổi"
                      className={`w-full object-contain rounded-xl ${
                        previewViewport === 'mobile' ? 'max-h-[210px]' : 'max-h-[250px]'
                      }`}
                    />
                  ) : (
                    <div className="py-12 text-xs text-slate-400">Chưa có ảnh Poster</div>
                  )}
                  <div className="absolute top-3 left-3">{renderLiveStatusBadge()}</div>
                  <span className="absolute top-3 right-3 p-1 rounded-full bg-black/70 border border-white/15 text-slate-300">
                    <X size={12} />
                  </span>
                </div>
                <div className="p-3.5 space-y-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${typeMeta.badgeClass}`}
                    >
                      {typeMeta.emoji} {typeMeta.shortLabel}
                    </span>
                    <span className="text-[11px] text-cyan-300 truncate">{campaign.branch_name}</span>
                  </div>
                  <div className="text-sm font-black text-white leading-snug">
                    {effectiveHeadline}
                  </div>
                  <p className="text-xs text-slate-300 line-clamp-2">{effectiveSubtext}</p>
                  <div className="w-full py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 font-extrabold text-xs text-center">
                    {effectiveCtaLabel}
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-400 pt-0.5">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-3 h-3 rounded border border-slate-600 inline-block" />
                      <span>Không hiện lại hôm nay</span>
                    </span>
                    <span>Đóng</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  // Shared AI Multi-turn Rewrite Card (used inside Step 2 & Standalone Advanced Drawer)
  const renderAiRefineCard = () => (
    <div className="rounded-xl bg-slate-950/75 border border-slate-800/90 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor="admin-revision-note-input"
          className="text-sm font-extrabold text-amber-200 flex items-center gap-1.5"
        >
          <span>💬 Nhờ AI chỉnh sửa thêm</span>
        </label>

        <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-900 border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => setRegenScope('CONTENT_ONLY')}
            className={`px-2.5 py-1 rounded-md font-bold transition-all cursor-pointer ${
              regenScope === 'CONTENT_ONLY'
                ? 'bg-amber-500/20 text-amber-200 border border-amber-500/45'
                : 'text-slate-400 hover:text-white border border-transparent'
            }`}
          >
            Chỉ sửa bài viết
          </button>
          <button
            type="button"
            onClick={() => setRegenScope('FULL')}
            className={`px-2.5 py-1 rounded-md font-bold transition-all cursor-pointer ${
              regenScope === 'FULL'
                ? 'bg-amber-500/20 text-amber-200 border border-amber-500/45'
                : 'text-slate-400 hover:text-white border border-transparent'
            }`}
          >
            Làm mới cả bài &amp; ảnh AI
          </button>
        </div>
      </div>

      {/* 3 Friendly 1-Click Quick-Edit Chips */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-slate-400">Gợi ý nhanh 1 chạm:</span>
        {QUICK_REFINE_CHIPS.map((chip) => (
          <button
            key={chip}
            type="button"
            disabled={isBusy}
            onClick={() => handleQuickRefineChip(chip)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-amber-500/10 hover:bg-amber-500/20 border border-amber-400/40 text-xs font-bold text-amber-200 transition-all disabled:opacity-45 cursor-pointer"
          >
            <Sparkles size={11} className="text-amber-300 shrink-0" />
            <span>{chip}</span>
          </button>
        ))}
      </div>

      {campaign.latest_revision_note && (
        <div className="text-xs text-slate-400 bg-slate-900/75 border border-slate-800 rounded-lg px-3 py-2">
          Yêu cầu chỉnh gần nhất (Phiên bản {campaign.version_no}):{' '}
          <span className="text-cyan-200 italic">&quot;{campaign.latest_revision_note}&quot;</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
        <input
          ref={revisionInputRef}
          id="admin-revision-note-input"
          type="text"
          value={revisionNote}
          onChange={(e) => setRevisionNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isBusy) {
              e.preventDefault();
              void handleRegenerateClick();
            }
          }}
          placeholder="Nhập điều bạn muốn AI sửa (VD: Thêm thông tin gửi xe miễn phí, giọng thân thiện hơn)..."
          className="w-full min-w-0 flex-1 rounded-xl bg-slate-900 border border-slate-700/90 focus:border-amber-400 px-3.5 py-2.5 text-xs sm:text-sm text-[#f8fafc] placeholder:text-slate-500 focus:outline-none"
        />

        <button
          type="button"
          disabled={isBusy}
          onClick={() => void handleRegenerateClick()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/55 text-amber-100 font-extrabold text-xs sm:text-sm transition-all disabled:opacity-45 cursor-pointer shrink-0"
        >
          {regenerating ? (
            <>
              <Loader2 size={15} className="animate-spin text-amber-300 shrink-0" />
              <span>Đang tạo bản {campaign.version_no + 1}...</span>
            </>
          ) : (
            <>
              <RefreshCw size={15} className="text-amber-300 shrink-0" />
              <span>Nhờ AI viết lại</span>
            </>
          )}
        </button>
      </div>
    </div>
  );

  // Shared A/B Testing 50/50 Card
  const renderAbTestingCard = () => (
    <div
      className={`rounded-xl border p-4 space-y-3.5 transition-colors ${
        campaign.ab_winner_variant
          ? 'bg-amber-500/[0.07] border-amber-400/50'
          : abEnabledDraft
            ? 'bg-cyan-500/[0.06] border-cyan-500/40'
            : 'bg-slate-950/75 border-slate-800/90'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-extrabold text-white">
              🧪 So sánh 2 mẫu quảng cáo (A/B)
            </span>
            {campaign.ab_winner_variant && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-400 text-slate-950 font-extrabold text-[11px] shadow-md">
                <span>🏆 Đã chọn mẫu hiệu quả hơn: Mẫu {campaign.ab_winner_variant}</span>
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400">
            Hệ thống tự chia đều khách xem 2 mẫu để tìm ra mẫu thu hút nhiều lượt đặt sân hơn.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              setAbEnabledDraft(true);
              setAbActiveTab('B');
              void onGenerateAbVariant(campaign);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-r from-cyan-500/25 to-emerald-500/25 hover:from-cyan-500/35 hover:to-emerald-500/35 border border-cyan-400/55 text-xs font-extrabold text-cyan-100 disabled:opacity-45 cursor-pointer"
          >
            {generatingAbVariant ? (
              <Loader2 size={13} className="animate-spin text-cyan-300" />
            ) : (
              <Sparkles size={13} className="text-emerald-300" />
            )}
            <span>{generatingAbVariant ? 'Đang tạo Mẫu B...' : '✨ AI tự tạo Mẫu B'}</span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={abEnabledDraft}
            aria-label="Bật hoặc tắt so sánh 2 mẫu quảng cáo A/B"
            onClick={() => {
              setAbEnabledDraft((prev) => !prev);
              setAbDirty(true);
            }}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
              abEnabledDraft ? 'bg-cyan-400' : 'bg-slate-700'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-slate-950 transition-transform ${
                abEnabledDraft ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>

      {abEnabledDraft && (
        <div className="space-y-3 pt-3 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-900 border border-slate-800">
              <button
                type="button"
                onClick={() => setAbActiveTab('A')}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                  abActiveTab === 'A'
                    ? 'bg-cyan-500/25 border border-cyan-400/60 text-cyan-100'
                    : 'border border-transparent text-slate-400 hover:text-white'
                }`}
              >
                Mẫu A (Bản gốc)
              </button>
              <button
                type="button"
                onClick={() => setAbActiveTab('B')}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                  abActiveTab === 'B'
                    ? 'bg-fuchsia-500/25 border border-fuchsia-400/60 text-fuchsia-100'
                    : 'border border-transparent text-slate-400 hover:text-white'
                }`}
              >
                Mẫu B (Thử nghiệm)
              </button>
            </div>

            {abDirty && (
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => void handleSaveAbDraft()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold text-xs disabled:opacity-45 cursor-pointer"
              >
                {savingEdit ? (
                  <Loader2 size={13} className="animate-spin text-slate-950" />
                ) : (
                  <Save size={13} className="text-slate-950" />
                )}
                <span>Lưu cấu hình A/B</span>
              </button>
            )}
          </div>

          {(() => {
            const activeVar = abActiveTab === 'A' ? variantADraft : variantBDraft;
            const patchActiveVar = (patch: Partial<AbVariantContent>) => {
              if (abActiveTab === 'A') {
                setVariantADraft((prev) => ({ ...prev, ...patch }));
              } else {
                setVariantBDraft((prev) => ({ ...prev, ...patch }));
              }
              setAbDirty(true);
            };
            const variantPosterSrc = activeVar.poster_image_url
              ? buildPosterImgSrc(
                  activeVar.poster_image_url,
                  campaign.version_no,
                  campaign.poster_cache_ts
                )
              : null;

            return (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
                <div className="sm:col-span-6 min-w-0">
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Tiêu đề Banner (Mẫu {abActiveTab})
                  </label>
                  <input
                    type="text"
                    value={activeVar.headline || ''}
                    onChange={(e) => patchActiveVar({ headline: e.target.value })}
                    placeholder={`Nhập tiêu đề cho Mẫu ${abActiveTab}...`}
                    className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                  />
                </div>

                <div className="sm:col-span-3 min-w-0">
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Chữ trên nút bấm
                  </label>
                  <input
                    type="text"
                    value={activeVar.cta_label || ''}
                    onChange={(e) => patchActiveVar({ cta_label: e.target.value })}
                    placeholder="Đặt sân ngay"
                    className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-emerald-200 focus:outline-none focus:border-cyan-400"
                  />
                </div>

                <div className="sm:col-span-3 min-w-0">
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Mẫu màu Poster
                  </label>
                  <select
                    value={normalizePosterTheme(activeVar.poster_theme || campaign.poster_theme)}
                    onChange={(e) =>
                      patchActiveVar({ poster_theme: e.target.value as PosterThemeId })
                    }
                    className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-2 text-xs text-amber-200 focus:outline-none focus:border-cyan-400"
                  >
                    {Object.values(POSTER_THEME_META).map((tm) => (
                      <option key={tm.id} value={tm.id}>
                        {tm.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-8 min-w-0">
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Mô tả ngắn
                  </label>
                  <input
                    type="text"
                    value={activeVar.subheadline || ''}
                    onChange={(e) => patchActiveVar({ subheadline: e.target.value })}
                    placeholder="Mô tả ngắn hấp dẫn..."
                    className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                  />
                </div>

                <div className="sm:col-span-4 flex items-end gap-2 min-w-0">
                  {variantPosterSrc && (
                    <img
                      src={variantPosterSrc}
                      alt={`Poster Mẫu ${abActiveTab}`}
                      className="w-10 h-12 rounded-lg object-cover border border-slate-700 shrink-0 bg-slate-950"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Link ảnh riêng (tùy chọn)
                    </label>
                    <input
                      type="text"
                      value={activeVar.poster_image_url || ''}
                      onChange={(e) => patchActiveVar({ poster_image_url: e.target.value })}
                      placeholder="/api/ai/marketing/posters/..."
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-2 font-mono text-[11px] text-cyan-300 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );

  // Shared Webhook Zalo / Make / n8n Card
  const renderWebhookCard = () => (
    <div className="rounded-xl bg-slate-950/75 border border-slate-800/90 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm font-extrabold text-cyan-200">
            🚀 Kết nối Webhook Zalo OA / Make / n8n
          </div>
          <p className="text-xs text-slate-400">
            Đóng gói bài đăng, ảnh chuẩn chia sẻ &amp; link theo dõi hiệu quả, ký bảo mật HMAC-SHA256
            và gửi sang Zalo OA / Make / n8n.
          </p>
        </div>

        <button
          type="button"
          disabled={isBusy}
          onClick={() => void handleDispatchSocialWebhook()}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-500/25 to-cyan-500/25 hover:from-indigo-500/35 hover:to-cyan-500/35 border border-cyan-400/50 text-xs font-extrabold text-cyan-100 transition-all disabled:opacity-45 cursor-pointer shrink-0"
        >
          {dispatchingWebhook ? (
            <Loader2 size={14} className="animate-spin text-cyan-300 shrink-0" />
          ) : (
            <Rocket size={14} className="text-cyan-300 shrink-0" />
          )}
          <span>{dispatchingWebhook ? 'Đang gửi Webhook...' : 'Gửi Webhook Zalo / n8n'}</span>
        </button>
      </div>

      {latestWebhookLog && (
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/80 text-[11px] font-mono text-slate-300">
          <span className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700">
            Kênh: {latestWebhookLog.target_channel || 'SOCIAL_WEBHOOK'}
          </span>
          <span className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700">
            Status: {latestWebhookLog.delivery_status}
            {latestWebhookLog.http_status ? ` (HTTP ${latestWebhookLog.http_status})` : ''}
          </span>
          {latestWebhookLog.signature_hmac && (
            <span
              title={`X-Sporty-Signature: sha256=${latestWebhookLog.signature_hmac}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700 text-amber-300"
            >
              <KeyRound size={11} className="text-amber-400 shrink-0" />
              <span>HMAC {latestWebhookLog.signature_hmac.slice(0, 16)}…</span>
            </span>
          )}
        </div>
      )}
    </div>
  );

  // Shared Technical AI Audit & Version History Cards (for Advanced Mode / Standalone Advanced Drawer)
  const renderTechnicalAuditCards = () => (
    <>
      <div className="rounded-xl bg-slate-950/75 border border-slate-800/90 p-4 space-y-3">
        <div className="text-sm font-extrabold text-slate-200">
          🛡️ Thông số kiểm duyệt AI chi tiết (Ragas / RAG / Guardrails)
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 font-bold text-emerald-300">
            <CheckCircle2 size={13} className="text-emerald-400 shrink-0" />
            <span>
              Ragas Faithfulness: {campaign.ragas_faithfulness.toFixed(2)} ({faithfulnessPct}%)
            </span>
          </span>

          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/30 font-semibold text-cyan-200">
            <Database size={13} className="text-cyan-400 shrink-0" />
            <span>RAG Source: {campaign.rag_sources.join(' • ') || 'Mặc định'}</span>
          </span>

          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border font-bold ${
              safetyPass
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
            }`}
          >
            <ShieldCheck
              size={13}
              className={safetyPass ? 'text-emerald-400 shrink-0' : 'text-rose-400 shrink-0'}
            />
            <span>Safety Guardrails: {campaign.guardrail_status}</span>
          </span>

          <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 font-mono text-[11px] text-slate-300">
            Code: {campaign.campaign_code}
          </span>

          {campaign.trace_id && (
            <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 font-mono text-[11px] text-slate-400">
              Trace: {campaign.trace_id}
            </span>
          )}
        </div>

        {effectiveInsight?.has_data && (
          <div className="rounded-lg bg-indigo-500/10 border border-indigo-400/35 p-3 text-xs text-indigo-100 space-y-1">
            <div className="font-bold flex items-center gap-1.5 text-indigo-200">
              <Brain size={14} className="text-indigo-300 shrink-0" />
              <span>
                Tối ưu theo dữ liệu thực tế (Active Learning)
                {effectiveInsight.top_ctr_theme
                  ? ` • Chủ đề hiệu quả nhất: ${
                      POSTER_THEME_META[normalizePosterTheme(effectiveInsight.top_ctr_theme)]
                        ?.shortLabel || effectiveInsight.top_ctr_theme
                    }${
                      effectiveInsight.top_ctr_pct !== null &&
                      effectiveInsight.top_ctr_pct !== undefined
                        ? ` (${effectiveInsight.top_ctr_pct.toFixed(1)}% CTR)`
                        : ''
                    }`
                  : ''}
              </span>
            </div>
            {effectiveInsight.top_headline_patterns &&
              effectiveInsight.top_headline_patterns.length > 0 && (
                <div className="text-[11px] text-indigo-200/85">
                  Mẫu tiêu đề hiệu quả: {effectiveInsight.top_headline_patterns.join(' | ')}
                </div>
              )}
            {effectiveInsight.top_cta_verbs && effectiveInsight.top_cta_verbs.length > 0 && (
              <div className="text-[11px] text-indigo-200/85">
                Động từ nút bấm hiệu quả: {effectiveInsight.top_cta_verbs.join(', ')}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="rounded-xl bg-slate-950/75 border border-slate-800/90 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-300">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-extrabold text-slate-100">🕒 Lịch sử phiên bản:</span>
          <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/35 font-mono font-bold text-emerald-300">
            v{campaign.version_no}
          </span>
          <span className="text-slate-400">
            Tạo bởi <strong className="text-slate-200">{campaign.created_by}</strong>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
          {campaign.created_at && <span>Tạo lúc: {formatTimestampVN(campaign.created_at)}</span>}
          {campaign.updated_at && <span>Cập nhật: {formatTimestampVN(campaign.updated_at)}</span>}
        </div>
      </div>
    </>
  );

  // ============================================================================
  // WIZARD STEP 2 / 3: XEM TRƯỚC & CHỈNH SỬA TRỰC TIẾP
  // ============================================================================
  const renderWizardStep2 = () => (
    <section className="bg-[#0f172a]/80 backdrop-blur-md border border-slate-800/80 rounded-2xl p-4 sm:p-6 shadow-xl space-y-5">
      {/* 1-Sentence Guidance Banner */}
      <div className="rounded-xl bg-cyan-500/10 border border-cyan-400/35 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-xs sm:text-sm text-cyan-100 leading-relaxed">
          <strong className="text-cyan-300">Bước 2/3:</strong> Kiểm tra lại hình ảnh và nội dung AI
          vừa tạo. Bạn có thể tự tải ảnh từ máy tính hoặc sửa chữ trực tiếp ngay bên dưới trước khi
          chọn nơi đăng.
        </p>
        <div className="shrink-0">{renderSafetyPill()}</div>
      </div>

      {/* Compact Meta Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${typeMeta.badgeClass}`}
          >
            {typeMeta.emoji} {typeMeta.shortLabel}
          </span>
          <span className="text-slate-300 font-medium">
            {campaign.branch_name} • {campaign.sport_types} •{' '}
            <span className="text-cyan-300 font-semibold">{campaign.applicable_time_window}</span>
          </span>
          <span className="px-2 py-0.5 rounded-md bg-slate-800/90 border border-slate-700 text-[11px] font-semibold text-slate-300">
            Phiên bản {campaign.version_no}
          </span>
        </div>
        <div className="flex items-center gap-2">{renderStatusPill(campaign)}</div>
      </div>

      {/* Spacious 2-Column Layout: Left 5 Cols (Visual) | Right 7 Cols (Direct Editable Content) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-5 min-w-0">{renderVisualStudioCard(true)}</div>

        <div className="xl:col-span-7 min-w-0 space-y-4">
          <div className="rounded-2xl bg-[#090d16]/70 border border-slate-800/90 p-4 sm:p-5 space-y-4">
            {/* Top View Mode Tabs + Copy Button */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-950 border border-slate-800/90">
                <button
                  type="button"
                  onClick={() => setContentTab('social')}
                  className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                    contentTab === 'social'
                      ? 'bg-emerald-500/20 border border-emerald-400/55 text-emerald-100'
                      : 'border border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  <span>📱 Xem kiểu Bài đăng</span>
                </button>

                <button
                  type="button"
                  onClick={() => setContentTab('banner')}
                  className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                    contentTab === 'banner'
                      ? 'bg-cyan-500/20 border border-cyan-400/55 text-cyan-100'
                      : 'border border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  <span>🖥️ Xem kiểu Banner Trang chủ</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyContent}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700/90 text-xs font-bold text-slate-200 transition-all cursor-pointer"
                >
                  {copiedCopy ? (
                    <>
                      <Check size={13} className="text-emerald-400 shrink-0" />
                      <span>Đã chép!</span>
                    </>
                  ) : (
                    <span>📋 Chép bài đăng</span>
                  )}
                </button>

                {hasUnsavedContentEdits && (
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => void handleConfirmSaveEdit()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-xs font-extrabold text-cyan-200 transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {savingEdit ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                    <span>Lưu nháp</span>
                  </button>
                )}
              </div>
            </div>

            {contentTab === 'social' ? (
              /* DIRECT EDITABLE FIELDS RIGHT AWAY (Zero extra "Click Edit First" barrier!) */
              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="wizard-step2-title"
                    className="block text-xs font-bold text-slate-200 mb-1.5"
                  >
                    Tiêu đề quảng cáo
                  </label>
                  <input
                    id="wizard-step2-title"
                    type="text"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    placeholder="Nhập tiêu đề thu hút cho chiến dịch..."
                    className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 focus:border-emerald-400 px-3.5 py-2.5 text-sm font-bold text-white placeholder:text-slate-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="wizard-step2-content"
                    className="block text-xs font-bold text-slate-200 mb-1.5"
                  >
                    Nội dung bài đăng
                  </label>
                  <textarea
                    id="wizard-step2-content"
                    rows={7}
                    value={socialDraft}
                    onChange={(e) => setSocialDraft(e.target.value)}
                    placeholder="Nội dung bài viết quảng cáo..."
                    className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 focus:border-emerald-400 p-3.5 text-sm text-slate-100 leading-relaxed placeholder:text-slate-500 focus:outline-none [scrollbar-width:thin] [scrollbar-color:rgba(16,185,129,0.35)_transparent]"
                  />
                </div>

                {/* Spacious Voucher + Discount Row */}
                <div className="rounded-xl bg-slate-950/75 border border-slate-800 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="copilot-voucher-input"
                      className="text-xs sm:text-sm font-extrabold text-slate-100"
                    >
                      🎟️ Mã giảm giá (Voucher)
                    </label>
                    {discountDraft > 0 ? (
                      <span className="px-2.5 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/40 font-mono text-xs font-extrabold text-amber-300">
                        Giảm -{discountDraft}%
                      </span>
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-bold text-slate-300">
                        0% • {typeMeta.shortLabel}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <div className="sm:col-span-8 min-w-0">
                      <input
                        id="copilot-voucher-input"
                        type="text"
                        value={voucherDraft}
                        onChange={(e) =>
                          setVoucherDraft(e.target.value.toUpperCase().replace(/\s+/g, ''))
                        }
                        placeholder={
                          isPromotion
                            ? 'VD: SPORTY25 (Nhập mã ưu đãi)'
                            : 'Để trống hệ thống sẽ tự tạo mã'
                        }
                        className="w-full min-w-0 rounded-xl bg-slate-900 border border-emerald-500/40 focus:border-emerald-400 px-3.5 py-2.5 font-mono text-sm font-black text-emerald-300 tracking-wider placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-500 focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-4 min-w-0">
                      <div className="relative flex items-center">
                        <input
                          type="number"
                          aria-label="Mức giảm giá phần trăm"
                          min={isPromotion ? 5 : 0}
                          max={isPromotion ? (campaign.allow_floor_override ? 60 : 40) : 60}
                          value={discountDraft}
                          onChange={(e) => setDiscountDraft(Number(e.target.value))}
                          className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 focus:border-amber-400 pl-3.5 pr-9 py-2.5 font-mono text-sm font-bold text-amber-300 focus:outline-none"
                        />
                        <span className="absolute right-3 text-xs font-bold text-slate-400">%</span>
                      </div>
                    </div>
                  </div>

                  <p className="text-[11px] text-slate-400">
                    {isPromotion
                      ? 'Khách nhập mã này khi đặt sân để nhận giảm giá trực tiếp.'
                      : 'Không bắt buộc — để trống hệ thống sẽ tự tạo mã.'}
                  </p>
                </div>

                {/* Non-promotion Event Metadata Direct Inputs */}
                {!isPromotion && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-300 mb-1">
                        Giải thưởng
                      </label>
                      <input
                        type="text"
                        value={prizePoolDraft}
                        onChange={(e) => setPrizePoolDraft(e.target.value)}
                        placeholder="VD: 10.000.000đ"
                        className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-300 mb-1">
                        Lệ phí
                      </label>
                      <input
                        type="text"
                        value={entryFeeDraft}
                        onChange={(e) => setEntryFeeDraft(e.target.value)}
                        placeholder="VD: 300.000đ/đội"
                        className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-300 mb-1">
                        Số đội tối đa
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={maxTeamsDraft}
                        onChange={(e) => setMaxTeamsDraft(e.target.value)}
                        placeholder="16"
                        className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-300 mb-1">
                        Hạn đăng ký
                      </label>
                      <input
                        type="text"
                        value={regDeadlineDraft}
                        onChange={(e) => setRegDeadlineDraft(e.target.value)}
                        placeholder="VD: 20/12/2026"
                        className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                      />
                    </div>
                  </div>
                )}

                {/* Hashtags + Perks */}
                <div className="space-y-2.5">
                  <div>
                    <label
                      htmlFor="wizard-step2-hashtags"
                      className="block text-xs font-semibold text-slate-300 mb-1"
                    >
                      Hashtags đính kèm
                    </label>
                    <input
                      id="wizard-step2-hashtags"
                      type="text"
                      value={hashtagsDraft}
                      onChange={(e) => setHashtagsDraft(e.target.value)}
                      placeholder="#SPORTY #DatSanTheThao"
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-cyan-300 focus:outline-none focus:border-cyan-400"
                    />
                  </div>

                  {campaign.bonus_perks.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-300">
                        <Gift size={12} /> Quà tặng kèm:
                      </span>
                      {campaign.bonus_perks.map((perk) => (
                        <span
                          key={perk}
                          className="px-2.5 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-xs font-semibold text-amber-200"
                        >
                          🎁 {perk}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* BANNER PREVIEW + LIVE BANNER COPY DIRECT INPUTS */
              <div className="space-y-4">
                {renderWebsiteLivePreview()}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Dòng tiêu đề trên Banner Trang chủ
                    </label>
                    <input
                      type="text"
                      value={headlineDraft}
                      onChange={(e) => setHeadlineDraft(e.target.value)}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Mô tả ngắn trên Banner
                    </label>
                    <input
                      type="text"
                      value={subtextDraft}
                      onChange={(e) => setSubtextDraft(e.target.value)}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Chữ trên nút bấm (CTA)
                    </label>
                    <input
                      type="text"
                      value={ctaLabelDraft}
                      onChange={(e) => setCtaLabelDraft(e.target.value)}
                      placeholder={typeMeta.defaultCtaLabel}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Trang đích khi bấm nút
                    </label>
                    <input
                      type="text"
                      value={ctaUrlDraft}
                      onChange={(e) => setCtaUrlDraft(e.target.value)}
                      placeholder={typeMeta.defaultCtaUrl}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-cyan-300 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Collapsible Step 2 Advanced Tools: AI Rewrite + A/B Testing */}
          <div
            className={`rounded-2xl border transition-colors ${
              advancedOpen
                ? 'bg-[#090d16]/85 border-slate-700/90'
                : 'bg-[#090d16]/55 border-slate-800/90 hover:border-slate-700'
            }`}
          >
            <button
              type="button"
              onClick={() => setAdvancedOpen((prev) => !prev)}
              aria-expanded={advancedOpen}
              className="w-full flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-left cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs sm:text-sm font-extrabold text-white">
                    ⚙️ Công cụ nâng cao (Nhờ AI viết lại, Thử nghiệm 2 mẫu A/B)
                  </span>
                  {abEnabledDraft && (
                    <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-400/50 text-[10.5px] font-bold text-cyan-200">
                      A/B đang bật
                    </span>
                  )}
                </div>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700/80 text-xs font-bold text-slate-200 shrink-0">
                <span>{advancedOpen ? 'Thu gọn' : 'Mở rộng'}</span>
                {advancedOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </span>
            </button>

            {advancedOpen && (
              <div className="px-4 pb-4 pt-3 border-t border-slate-800/80 space-y-4">
                {renderAiRefineCard()}
                {renderAbTestingCard()}
                {advancedMode && renderTechnicalAuditCards()}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Double-discount price floor advisory */}
      {campaign.double_discount_warning && (
        <div className="px-4 py-3 rounded-2xl bg-amber-500/10 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2.5 leading-relaxed">
          <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
          <span>
            <strong className="text-amber-300">Lưu ý bảo vệ giá sàn (60%):</strong>{' '}
            {campaign.double_discount_detail ||
              'Khi kết hợp mã giảm giá với khung giờ thấp điểm, hệ thống tự giữ mức giá tối thiểu 60% giá niêm yết.'}
          </span>
        </div>
      )}

      {/* Clean Step 2 Footer Bar */}
      <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-slate-800/80">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => (onWizardStepChange ? onWizardStepChange(1) : onBackToComposer?.())}
          className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs sm:text-sm font-bold text-slate-200 transition-colors disabled:opacity-45 cursor-pointer"
        >
          <ArrowLeft size={15} className="text-slate-400 shrink-0" />
          <span>Quay lại Bước 1</span>
        </button>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          {hasUnsavedContentEdits && (
            <span className="text-xs text-cyan-300 text-center sm:text-right">
              Thay đổi sẽ tự động được lưu khi sang Bước 3
            </span>
          )}
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleProceedToStep3()}
            className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-black text-sm shadow-[0_0_24px_rgba(16,185,129,0.38)] hover:shadow-[0_0_32px_rgba(16,185,129,0.55)] transition-all disabled:opacity-45 cursor-pointer"
          >
            {step2Advancing || savingEdit ? (
              <>
                <Loader2 size={16} className="animate-spin text-slate-950 shrink-0" />
                <span>Đang lưu chỉnh sửa...</span>
              </>
            ) : (
              <>
                <span>Tiếp theo: Chọn nơi đăng</span>
                <ArrowRight size={16} className="text-slate-950 shrink-0" />
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );

  // ============================================================================
  // WIZARD STEP 3 / 3: CHỌN NƠI HIỂN THỊ & ĐĂNG BÀI + MÀN HÌNH THÀNH CÔNG
  // ============================================================================
  const renderWizardStep3 = () => {
    // 🎉 SUCCESS CONFIRMATION SCREEN
    if (publishedSuccess && publishSummary) {
      const heroOn = publishSummary.placements.includes('HOMEPAGE_HERO');
      const popupOn = publishSummary.placements.includes('HOMEPAGE_POPUP');
      const extraActivated = publishSummary.placements.filter(
        (p) => p !== 'HOMEPAGE_HERO' && p !== 'HOMEPAGE_POPUP'
      );

      return (
        <section className="bg-[#0f172a]/85 backdrop-blur-md border border-emerald-500/45 rounded-2xl p-6 sm:p-10 shadow-2xl">
          <div className="max-w-2xl mx-auto text-center space-y-6">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 shadow-[0_0_32px_rgba(16,185,129,0.35)]">
              <CheckCircle2 size={36} />
            </div>

            <div className="space-y-2">
              <h2 className="text-xl sm:text-2xl font-black text-white">
                🎉 Quảng cáo đã lên sóng thành công!
              </h2>
              <p className="text-sm text-slate-300">
                Chiến dịch <strong className="text-emerald-300">{titleDraft || campaign.campaign_title}</strong>{' '}
                đã được kích hoạt tới các kênh bạn đã chọn.
              </p>
            </div>

            {/* Compact Campaign Preview Pill */}
            <div className="rounded-2xl bg-[#090d16]/85 border border-slate-800 p-4 flex items-center gap-4 text-left">
              {posterSrc && !imgError ? (
                <img
                  src={posterSrc}
                  alt={titleDraft || campaign.campaign_title}
                  className="w-14 h-20 rounded-xl object-cover border border-slate-700 bg-slate-950 shrink-0"
                />
              ) : (
                <div className="w-14 h-20 rounded-xl bg-slate-900 border border-slate-700 flex items-center justify-center text-emerald-400 shrink-0">
                  <ImageIcon size={20} />
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-sm font-extrabold text-white truncate">
                  {titleDraft || campaign.campaign_title}
                </div>
                <div className="text-xs text-slate-400">
                  {campaign.branch_name} • {campaign.applicable_time_window}
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {discountDraft > 0 && (voucherDraft || campaign.voucher_code) && (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/40 font-mono text-xs font-bold text-emerald-300">
                      Mã: {voucherDraft || campaign.voucher_code} (-{discountDraft}%)
                    </span>
                  )}
                  <span className="text-xs text-cyan-300">
                    {formatShortRangeVN(campaign.start_at, campaign.end_at)}
                  </span>
                </div>
              </div>
            </div>

            {/* Activated Destinations Checklist */}
            <div className="rounded-2xl bg-slate-950/75 border border-slate-800 p-4 sm:p-5 text-left space-y-3">
              <div className="text-xs font-extrabold uppercase tracking-wider text-emerald-300">
                Các nơi đang hiển thị
              </div>

              <div className="space-y-2.5 text-sm">
                {publishSummary.websitePublished && heroOn && (
                  <div className="flex items-start gap-2.5 text-slate-100">
                    <CheckCircle2 size={17} className="text-emerald-400 shrink-0 mt-0.5" />
                    <span>
                      <strong>Trang chủ Website SPORTY</strong> — Banner lớn ngay đầu màn hình
                    </span>
                  </div>
                )}

                {publishSummary.websitePublished && popupOn && (
                  <div className="flex items-start gap-2.5 text-slate-100">
                    <CheckCircle2 size={17} className="text-emerald-400 shrink-0 mt-0.5" />
                    <span>
                      <strong>Cửa sổ nổi (Popup)</strong> — Tự động bật khi khách truy cập Website
                    </span>
                  </div>
                )}

                {publishSummary.websitePublished &&
                  extraActivated.map((pl) => (
                    <div key={pl} className="flex items-start gap-2.5 text-slate-100">
                      <CheckCircle2 size={17} className="text-emerald-400 shrink-0 mt-0.5" />
                      <span>
                        <strong>{formatFriendlyPlacement(pl)}</strong>
                      </span>
                    </div>
                  ))}

                {publishSummary.facebookRequested && (
                  <div className="rounded-xl bg-blue-500/10 border border-blue-400/35 p-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-bold text-blue-100">
                        <span>📘 Fanpage Facebook:</span>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-blue-500/20 border border-blue-400/50">
                          {publishSummary.facebookStatus === 'DUPLICATE'
                            ? 'Đã từng đăng trước đó'
                            : formatFriendlyDeliveryStatus(publishSummary.facebookStatus || '')}
                        </span>
                      </div>
                      {publishSummary.facebookPostUrl && (
                        <a
                          href={publishSummary.facebookPostUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500 hover:bg-blue-400 text-slate-950 font-extrabold text-xs transition-colors"
                        >
                          <span>🔗 Xem bài trên Facebook</span>
                        </a>
                      )}
                    </div>

                    {publishSummary.facebookFirstCommentPosted && (
                      <div className="text-xs text-emerald-300">
                        ✅ Đã tự động thả link đặt sân vào bình luận đầu tiên.
                      </div>
                    )}

                    {publishSummary.facebookScheduledAt && (
                      <div className="text-xs text-indigo-200">
                        🕒 Đã hẹn giờ đăng lúc: {formatTimestampVN(publishSummary.facebookScheduledAt)}
                      </div>
                    )}

                    {publishSummary.facebookStatus === 'DRY_RUN_LOGGED' && (
                      <div className="text-xs text-amber-200 leading-relaxed">
                        🧪 Chế độ chạy thử (DRY_RUN): Hệ thống đã kiểm tra ảnh và nội dung hợp lệ.
                        Để đăng thật lên Fanpage, hãy điền <code className="font-mono">FB_PAGE_ID</code>{' '}
                        &amp; <code className="font-mono">FB_PAGE_ACCESS_TOKEN</code> trong file{' '}
                        <code className="font-mono">.env</code>.
                      </div>
                    )}

                    {publishSummary.facebookStatus === 'FAILED' && (
                      <div className="text-xs text-rose-200 space-y-2 pt-1">
                        <p>{publishSummary.facebookMessage || 'Đăng lên Fanpage Facebook chưa thành công.'}</p>
                        <button
                          type="button"
                          disabled={fbPublishing}
                          onClick={async () => {
                            const r = await executePublishFacebook(false);
                            setPublishSummary((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    facebookStatus: r.status,
                                    facebookPostUrl: r.log?.fb_post_url || null,
                                    facebookScheduledAt: r.log?.scheduled_publish_at || null,
                                    facebookFirstCommentPosted:
                                      r.log?.first_comment_status === 'POSTED',
                                    facebookMessage: r.message || null,
                                    facebookDuplicate: r.duplicate || null,
                                  }
                                : prev
                            );
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500 hover:bg-blue-400 text-slate-950 font-extrabold text-xs cursor-pointer"
                        >
                          {fbPublishing && <Loader2 size={12} className="animate-spin" />}
                          <span>Thử đăng lại Facebook</span>
                        </button>
                      </div>
                    )}

                    {publishSummary.facebookDuplicate && (
                      <div className="text-xs text-amber-200 space-y-2 pt-1">
                        <p>{publishSummary.facebookDuplicate.message}</p>
                        <div className="flex flex-wrap gap-2">
                          {publishSummary.facebookDuplicate.previous_post_url && (
                            <a
                              href={publishSummary.facebookDuplicate.previous_post_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-blue-400/50 text-blue-200 font-bold text-xs"
                            >
                              <ExternalLink size={12} />
                              <span>Xem bài cũ</span>
                            </a>
                          )}
                          <button
                            type="button"
                            disabled={fbPublishing}
                            onClick={async () => {
                              const r = await executePublishFacebook(true);
                              if (r.ok) {
                                setPublishSummary((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        facebookStatus: r.status,
                                        facebookPostUrl: r.log?.fb_post_url || null,
                                        facebookScheduledAt: r.log?.scheduled_publish_at || null,
                                        facebookFirstCommentPosted:
                                          r.log?.first_comment_status === 'POSTED',
                                        facebookDuplicate: null,
                                      }
                                    : prev
                                );
                              }
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs cursor-pointer"
                          >
                            {fbPublishing && <Loader2 size={12} className="animate-spin" />}
                            <span>Vẫn đăng bài mới</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* 2 Bold Celebration Action Buttons */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => window.open('/', '_blank', 'noopener,noreferrer')}
                className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-emerald-400/55 text-emerald-200 font-extrabold text-sm transition-all cursor-pointer"
              >
                <span>🌐 Xem ngoài Trang chủ</span>
              </button>

              <button
                type="button"
                onClick={() => onFinishToList?.()}
                className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-black text-sm shadow-[0_0_26px_rgba(16,185,129,0.4)] transition-all cursor-pointer"
              >
                <span>📋 Về danh sách quản lý</span>
              </button>
            </div>
          </div>
        </section>
      );
    }

    // STEP 3 DESTINATION PICKER SCREEN (!publishedSuccess)
    const heroChecked = selectedPlacements.includes('HOMEPAGE_HERO');
    const popupChecked = selectedPlacements.includes('HOMEPAGE_POPUP');
    const extraCheckedCount = EXTRA_PLACEMENTS.filter((item) =>
      selectedPlacements.includes(item.id)
    ).length;
    const noDestinationSelected = selectedPlacements.length === 0 && !publishToFacebook;

    return (
      <section className="bg-[#0f172a]/80 backdrop-blur-md border border-slate-800/80 rounded-2xl p-4 sm:p-6 shadow-xl space-y-5 max-w-4xl mx-auto">
        {/* 1-Sentence Guidance Banner */}
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-400/35 px-4 py-3">
          <p className="text-xs sm:text-sm text-emerald-100 leading-relaxed">
            <strong className="text-emerald-300">Bước 3/3:</strong> Tích chọn những nơi bạn muốn
            quảng cáo này xuất hiện, sau đó bấm nút Đăng để kích hoạt ngay.
          </p>
        </div>

        {/* Compact Campaign Summary Strip */}
        <div className="rounded-2xl bg-[#090d16]/85 border border-slate-800/90 p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0 flex-1">
            {posterSrc && !imgError ? (
              <img
                src={posterSrc}
                alt={titleDraft || campaign.campaign_title}
                onClick={() => setLightboxOpen(true)}
                className="w-14 h-20 rounded-xl object-cover border border-slate-700 bg-slate-950 shrink-0 cursor-pointer hover:border-cyan-400 transition-colors"
              />
            ) : (
              <div className="w-14 h-20 rounded-xl bg-slate-900 border border-slate-700 flex items-center justify-center text-slate-500 shrink-0">
                <ImageIcon size={20} />
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded-md border text-[10.5px] font-bold ${typeMeta.badgeClass}`}
                >
                  {typeMeta.emoji} {typeMeta.shortLabel}
                </span>
                {renderStatusPill(campaign)}
              </div>
              <div className="text-sm sm:text-base font-extrabold text-white truncate">
                {titleDraft || campaign.campaign_title}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400">
                <span>
                  {campaign.branch_name} • {campaign.applicable_time_window}
                </span>
                {discountDraft > 0 && (voucherDraft || campaign.voucher_code) && (
                  <span className="font-mono font-bold text-emerald-300">
                    🎟️ {voucherDraft || campaign.voucher_code} (-{discountDraft}%)
                  </span>
                )}
                <span className="text-cyan-300">
                  {formatShortRangeVN(campaign.start_at, campaign.end_at)}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => onWizardStepChange?.(2)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 transition-colors cursor-pointer shrink-0"
          >
            <span>✏️ Quay lại sửa</span>
          </button>
        </div>

        {/* 3 BIG VISUAL DESTINATION CHECKBOX CARDS */}
        <div className="space-y-3">
          <div className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
            Chọn nơi hiển thị quảng cáo
          </div>

          {/* Card 1: Banner lớn đầu Trang chủ Website */}
          <label
            className={`flex items-start gap-4 p-4 sm:p-5 rounded-2xl border transition-all cursor-pointer ${
              heroChecked
                ? 'bg-emerald-500/12 border-emerald-400/65 shadow-[0_0_22px_rgba(16,185,129,0.14)]'
                : 'bg-[#090d16]/75 border-slate-800 hover:border-slate-700'
            }`}
          >
            <input
              type="checkbox"
              checked={heroChecked}
              onChange={() => togglePlacement('HOMEPAGE_HERO')}
              className="mt-1 h-5 w-5 rounded accent-emerald-500 cursor-pointer shrink-0"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm sm:text-base font-extrabold text-white">
                  🏟️ Banner lớn đầu Trang chủ Website
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                    heroChecked
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {heroChecked ? 'Đang chọn' : 'Không hiển thị'}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                Khách vừa mở trang chủ SPORTY sẽ thấy ngay ở đầu màn hình
              </p>
            </div>
          </label>

          {/* Card 2: Cửa sổ nổi (Popup) khi vào Web */}
          <label
            className={`flex items-start gap-4 p-4 sm:p-5 rounded-2xl border transition-all cursor-pointer ${
              popupChecked
                ? 'bg-emerald-500/12 border-emerald-400/65 shadow-[0_0_22px_rgba(16,185,129,0.14)]'
                : 'bg-[#090d16]/75 border-slate-800 hover:border-slate-700'
            }`}
          >
            <input
              type="checkbox"
              checked={popupChecked}
              onChange={() => togglePlacement('HOMEPAGE_POPUP')}
              className="mt-1 h-5 w-5 rounded accent-emerald-500 cursor-pointer shrink-0"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm sm:text-base font-extrabold text-white">
                  🪟 Cửa sổ nổi (Popup) khi vào Web
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                    popupChecked
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {popupChecked ? 'Đang chọn' : 'Không hiển thị'}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                Bật nổi bật giữa màn hình để tăng tỷ lệ khách bấm lấy mã ưu đãi
              </p>
            </div>
          </label>

          {/* Card 3: Đăng tự động lên Fanpage Facebook (Inline Cách A Controls when checked) */}
          <div
            className={`rounded-2xl border transition-all ${
              publishToFacebook
                ? 'bg-blue-500/10 border-blue-400/65 shadow-[0_0_24px_rgba(59,130,246,0.15)]'
                : 'bg-[#090d16]/75 border-slate-800 hover:border-slate-700'
            }`}
          >
            <label className="flex items-start gap-4 p-4 sm:p-5 cursor-pointer">
              <input
                type="checkbox"
                checked={publishToFacebook}
                onChange={(e) => setPublishToFacebook(e.target.checked)}
                className="mt-1 h-5 w-5 rounded accent-blue-500 cursor-pointer shrink-0"
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm sm:text-base font-extrabold text-white">
                    📘 Đăng tự động lên Fanpage Facebook
                  </span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      publishToFacebook
                        ? 'bg-blue-500/20 text-blue-200 border border-blue-400/50'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {publishToFacebook ? 'Sẽ đăng kèm Facebook' : 'Tùy chọn'}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                  Tự động đăng ảnh + thả link đặt sân ở bình luận đầu tiên
                </p>
              </div>
            </label>

            {publishToFacebook && (
              <div className="px-4 sm:px-5 pb-5 pt-3 border-t border-blue-500/25 space-y-4">
                {/* Live Facebook Connection Status Pill */}
                <div
                  className={`rounded-xl p-3 border text-xs ${
                    fbStatus?.configured && fbStatus?.token_valid !== false
                      ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-100'
                      : fbStatus?.configured && fbStatus?.token_valid === false
                        ? 'bg-rose-500/10 border-rose-500/40 text-rose-100'
                        : 'bg-amber-500/10 border-amber-500/40 text-amber-100'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold flex items-center gap-1.5">
                      {fbStatusLoading ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : fbStatus?.configured && fbStatus?.token_valid !== false ? (
                        <CheckCircle2 size={14} className="text-emerald-400" />
                      ) : (
                        <AlertTriangle size={14} className="text-amber-400" />
                      )}
                      {fbStatusLoading
                        ? 'Đang kiểm tra kết nối Fanpage...'
                        : fbStatus?.page_name
                          ? `Đã kết nối: ${fbStatus.page_name} (${fbStatus.page_id_masked || ''})`
                          : fbStatus?.configured
                            ? `Page ID ${fbStatus.page_id_masked || ''}`
                            : 'Chế độ chạy thử (chưa cấu hình FB_PAGE_ID trong .env)'}
                    </span>
                    <button
                      type="button"
                      disabled={fbStatusLoading}
                      onClick={() => void loadFacebookStatus(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-700 text-[11px] font-bold text-slate-200 cursor-pointer shrink-0"
                    >
                      <RefreshCw size={11} className={fbStatusLoading ? 'animate-spin' : ''} />
                      <span>Kiểm tra lại</span>
                    </button>
                  </div>
                  {fbStatus?.status_message && (
                    <p className="text-xs opacity-90 mt-1 leading-relaxed">
                      {fbStatus.status_message}
                    </p>
                  )}
                </div>

                {/* Image Format Selector */}
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-slate-200">
                    Chọn kiểu ảnh đăng lên Facebook
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'OG_SOCIAL', label: 'Ảnh ngang FB', sub: '1200×630 chuẩn Facebook' },
                        {
                          id: 'POSTER',
                          label: isCustomPoster ? 'Ảnh bạn tải lên' : 'Poster dọc',
                          sub: isCustomPoster ? 'Giữ ảnh tự thiết kế' : 'Kèm mã QR đặt sân',
                        },
                        { id: 'BANNER', label: 'Banner ngang', sub: 'Khổ rộng 16:9' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setFbImageMode(opt.id)}
                        className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                          fbImageMode === opt.id
                            ? 'bg-blue-500/20 border-blue-400/70 text-white'
                            : 'bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-xs font-extrabold">{opt.label}</div>
                        <div className="text-[11px] text-slate-400">{opt.sub}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Auto First Comment Toggle */}
                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-900/80 border border-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fbAutoFirstComment}
                    onChange={(e) => setFbAutoFirstComment(e.target.checked)}
                    className="mt-0.5 accent-blue-500 cursor-pointer"
                  />
                  <div className="text-xs">
                    <div className="font-bold text-slate-100">
                      💬 Tự động thả link đặt sân vào Bình luận đầu tiên (Chống bóp tương tác)
                    </div>
                    <div className="text-slate-400 mt-0.5">
                      Giữ bài đăng chính sạch link ngoài giúp Facebook phân phối rộng hơn.
                    </div>
                  </div>
                </label>

                {/* Optional Schedule Toggle */}
                <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2">
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fbScheduleEnabled}
                      onChange={(e) => setFbScheduleEnabled(e.target.checked)}
                      className="accent-indigo-500 cursor-pointer"
                    />
                    <CalendarClock size={14} className="text-indigo-400 shrink-0" />
                    <span>Hẹn giờ đăng trên Facebook (từ 10 phút đến 30 ngày tới)</span>
                  </label>
                  {fbScheduleEnabled && (
                    <input
                      type="datetime-local"
                      value={fbScheduledLocal}
                      onChange={(e) => setFbScheduledLocal(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-indigo-400"
                    />
                  )}
                </div>

                {/* Inline Duplicate Post Warning (HTTP 409) */}
                {fbDuplicatePrompt && (
                  <div className="rounded-xl bg-amber-500/15 border border-amber-400/55 p-3.5 space-y-2 text-xs text-amber-100">
                    <div className="font-extrabold flex items-center gap-1.5 text-amber-200">
                      <AlertTriangle size={14} />
                      <span>Lưu ý: Chiến dịch này đã từng đăng lên Fanpage!</span>
                    </div>
                    <p className="leading-relaxed">{fbDuplicatePrompt.message}</p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {fbDuplicatePrompt.previous_post_url && (
                        <a
                          href={fbDuplicatePrompt.previous_post_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-blue-400/50 text-blue-200 font-bold text-xs"
                        >
                          <ExternalLink size={12} />
                          <span>Xem bài cũ</span>
                        </a>
                      )}
                      <button
                        type="button"
                        disabled={fbPublishing}
                        onClick={async () => {
                          const r = await executePublishFacebook(true);
                          if (r.ok) {
                            setPublishSummary({
                              websitePublished: false,
                              placements: [],
                              facebookRequested: true,
                              facebookStatus: r.status,
                              facebookPostUrl: r.log?.fb_post_url || null,
                              facebookScheduledAt: r.log?.scheduled_publish_at || null,
                              facebookFirstCommentPosted: r.log?.first_comment_status === 'POSTED',
                              facebookMessage: r.message || null,
                            });
                            setPublishedSuccess(true);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs cursor-pointer"
                      >
                        {fbPublishing && <Loader2 size={12} className="animate-spin" />}
                        <span>Vẫn đăng bài mới</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Small Collapsible ⚙️ Vị trí mở rộng & Webhook */}
        <div
          className={`rounded-2xl border transition-colors ${
            step3ExtrasOpen
              ? 'bg-[#090d16]/85 border-slate-700/90'
              : 'bg-[#090d16]/55 border-slate-800/90 hover:border-slate-700'
          }`}
        >
          <button
            type="button"
            onClick={() => setStep3ExtrasOpen((prev) => !prev)}
            aria-expanded={step3ExtrasOpen}
            className="w-full flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 text-left cursor-pointer"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs sm:text-sm font-extrabold text-slate-200">
                ⚙️ Vị trí mở rộng &amp; Webhook
              </span>
              {extraCheckedCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-400/50 text-[10.5px] font-bold text-cyan-200">
                  +{extraCheckedCount} vị trí
                </span>
              )}
            </div>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700/80 text-xs font-bold text-slate-300 shrink-0">
              <span>{step3ExtrasOpen ? 'Thu gọn' : 'Mở rộng'}</span>
              {step3ExtrasOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </span>
          </button>

          {step3ExtrasOpen && (
            <div className="px-4 pb-4 pt-3 border-t border-slate-800/80 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {EXTRA_PLACEMENTS.map((pl) => {
                  const checked = selectedPlacements.includes(pl.id);
                  return (
                    <label
                      key={pl.id}
                      className={`flex items-start gap-2.5 p-3 rounded-xl border transition-all cursor-pointer ${
                        checked
                          ? 'bg-cyan-500/12 border-cyan-400/55 text-white'
                          : 'bg-slate-950/75 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePlacement(pl.id)}
                        className="mt-0.5 accent-cyan-400 cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold">{pl.title}</div>
                        <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                          {pl.description}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>

              {renderWebhookCard()}
            </div>
          )}
        </div>

        {/* Clean Step 3 Footer Bar */}
        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-slate-800/80">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onWizardStepChange?.(2)}
            className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs sm:text-sm font-bold text-slate-200 transition-colors disabled:opacity-45 cursor-pointer"
          >
            <ArrowLeft size={15} className="text-slate-400 shrink-0" />
            <span>Quay lại sửa nội dung</span>
          </button>

          <button
            type="button"
            disabled={
              isBusy ||
              noDestinationSelected ||
              (selectedPlacements.length > 0 && requiresVoucher && !voucherDraft.trim()) ||
              (selectedPlacements.length > 0 && isRevoked)
            }
            onClick={() => void handleWizardStep3Publish()}
            className="inline-flex items-center justify-center gap-2 px-7 py-3.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-black text-sm sm:text-base shadow-[0_0_28px_rgba(16,185,129,0.45)] hover:shadow-[0_0_36px_rgba(16,185,129,0.65)] transition-all disabled:opacity-45 cursor-pointer"
          >
            {step3Submitting || publishing || fbPublishing ? (
              <>
                <Loader2 size={18} className="animate-spin text-slate-950 shrink-0" />
                <span>Đang đăng quảng cáo...</span>
              </>
            ) : (
              <span>🚀 ĐĂNG QUẢNG CÁO NGAY</span>
            )}
          </button>
        </div>

        {noDestinationSelected && (
          <p className="text-xs text-amber-300 text-center">
            Hãy tích chọn ít nhất 1 kênh hiển thị ở trên để kích hoạt quảng cáo.
          </p>
        )}
      </section>
    );
  };

  // ============================================================================
  // STANDALONE STUDIO MODE (wizardMode === false, 100% backward-compatible)
  // ============================================================================
  const renderStandaloneStudio = () => (
    <section className="bg-[#0f172a]/80 backdrop-blur-md border border-slate-800/80 rounded-2xl p-4 sm:p-6 shadow-xl space-y-6">
      {/* STUDIO HEADER */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 pb-5 border-b border-slate-800/80">
        <div className="min-w-0 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            {onBackToComposer && (
              <button
                type="button"
                onClick={onBackToComposer}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700/90 text-xs font-bold text-slate-200 transition-colors cursor-pointer shrink-0"
              >
                <ArrowLeft size={14} className="text-cyan-400 shrink-0" />
                <span>Quay lại sửa ý tưởng</span>
              </button>
            )}

            <div className="flex items-center gap-2 min-w-0">
              <div className="p-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 shrink-0">
                <Sparkles size={16} />
              </div>
              <h2 className="text-base sm:text-lg font-extrabold text-[#f8fafc] leading-snug">
                Xem trước &amp; Đăng chiến dịch
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${typeMeta.badgeClass}`}
            >
              {typeMeta.emoji} {typeMeta.shortLabel}
            </span>
            <span className="text-slate-300 font-medium">
              {campaign.branch_name} • {campaign.sport_types} •{' '}
              <span className="text-cyan-300 font-semibold">{campaign.applicable_time_window}</span>
            </span>
            <span className="px-2 py-0.5 rounded-md bg-slate-800/90 border border-slate-700 text-[11px] font-semibold text-slate-300">
              Phiên bản {campaign.version_no}
            </span>
            {advancedMode && (
              <span className="px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/30 font-mono text-[11px] font-bold text-cyan-200">
                {campaign.campaign_code}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {renderSafetyPill()}
          {renderStatusPill(campaign)}
        </div>
      </div>

      {/* SPACIOUS FULL-WIDTH 12-COLUMN SPLIT */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-5 min-w-0">{renderVisualStudioCard(false)}</div>

        <div className="xl:col-span-7 min-w-0 space-y-5 flex flex-col">
          {/* BLOCK A: CONTENT PREVIEW & SOCIAL SHARING */}
          <div className="rounded-2xl bg-[#090d16]/70 border border-slate-800/90 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              {!isEditing ? (
                <div className="inline-grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-950 border border-slate-800/90">
                  <button
                    type="button"
                    onClick={() => setContentTab('social')}
                    className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                      contentTab === 'social'
                        ? 'bg-emerald-500/20 border border-emerald-400/55 text-emerald-100'
                        : 'border border-transparent text-slate-400 hover:text-white'
                    }`}
                  >
                    <Share2 size={13} className="shrink-0" />
                    <span>Bài đăng Mạng xã hội</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setContentTab('banner')}
                    className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                      contentTab === 'banner'
                        ? 'bg-cyan-500/20 border border-cyan-400/55 text-cyan-100'
                        : 'border border-transparent text-slate-400 hover:text-white'
                    }`}
                  >
                    <Monitor size={13} className="shrink-0" />
                    <span>Xem trên Website</span>
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-sm font-extrabold text-cyan-300">
                  <Edit3 size={16} />
                  <span>Chỉnh sửa nội dung bài viết &amp; Banner</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleOpenFacebookModal}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-600/35 to-indigo-500/30 hover:from-blue-600/50 hover:to-indigo-500/45 border border-blue-400/60 text-xs font-extrabold text-blue-100 transition-all disabled:opacity-45 cursor-pointer"
                >
                  {fbPublishing && (
                    <Loader2 size={13} className="animate-spin text-blue-300 shrink-0" />
                  )}
                  <span>{fbPublishing ? 'Đang đăng...' : '📘 Đăng lên Fanpage Facebook'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleCopyContent}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700/90 text-xs font-bold text-slate-200 transition-all cursor-pointer"
                >
                  {copiedCopy ? (
                    <>
                      <Check size={13} className="text-emerald-400 shrink-0" />
                      <span>Đã chép!</span>
                    </>
                  ) : (
                    <span>📋 Chép bài đăng</span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setIsEditing((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                    isEditing
                      ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-700/90 text-slate-200'
                  }`}
                >
                  {isEditing ? (
                    <>
                      <X size={13} className="text-cyan-300 shrink-0" />
                      <span>Đóng chỉnh sửa</span>
                    </>
                  ) : (
                    <span>✏️ Chỉnh sửa chữ</span>
                  )}
                </button>

                {advancedMode && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleDispatchSocialWebhook()}
                    title="Gửi gói bài viết + ảnh sang Zalo OA / Make / n8n qua Webhook"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-cyan-400/45 text-xs font-bold text-cyan-100 transition-all disabled:opacity-45 cursor-pointer"
                  >
                    {dispatchingWebhook && (
                      <Loader2 size={13} className="animate-spin text-cyan-300 shrink-0" />
                    )}
                    <span>{dispatchingWebhook ? 'Đang gửi...' : '🚀 Webhook Zalo/n8n'}</span>
                  </button>
                )}
              </div>
            </div>

            {latestWebhookLog && (
              <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-300 font-semibold">
                    {latestWebhookLog.target_channel === 'FACEBOOK_PAGE'
                      ? '📘 Fanpage Facebook:'
                      : '🚀 Zalo OA / Webhook:'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${
                      latestWebhookLog.delivery_status === 'DELIVERED'
                        ? 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200'
                        : latestWebhookLog.delivery_status === 'SCHEDULED'
                          ? 'bg-indigo-500/20 border-indigo-400/55 text-indigo-200'
                          : latestWebhookLog.delivery_status === 'FAILED'
                            ? 'bg-rose-500/20 border-rose-500/55 text-rose-200'
                            : 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200'
                    }`}
                  >
                    <span>{formatFriendlyDeliveryStatus(latestWebhookLog.delivery_status)}</span>
                  </span>
                  {latestWebhookLog.fb_post_url && (
                    <a
                      href={latestWebhookLog.fb_post_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 border border-blue-400/50 text-[11px] font-bold text-blue-200 transition-colors"
                    >
                      <ExternalLink size={11} />
                      <span>Xem bài trên Facebook</span>
                    </a>
                  )}
                  {latestWebhookLog.first_comment_status === 'POSTED' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-[11px] font-semibold text-emerald-300">
                      <MessageSquare size={10} />
                      <span>Đã gắn link bình luận đầu tiên</span>
                    </span>
                  )}
                  {latestWebhookLog.scheduled_publish_at && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-400/40 text-[11px] text-indigo-200">
                      <Clock size={10} />
                      <span>Hẹn đăng: {formatTimestampVN(latestWebhookLog.scheduled_publish_at)}</span>
                    </span>
                  )}
                  {advancedMode && latestWebhookLog.signature_hmac && (
                    <span
                      title={`X-Sporty-Signature: sha256=${latestWebhookLog.signature_hmac}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700 font-mono text-[10px] text-amber-300"
                    >
                      <KeyRound size={10} className="text-amber-400 shrink-0" />
                      <span>HMAC {latestWebhookLog.signature_hmac.slice(0, 12)}…</span>
                    </span>
                  )}
                </div>
                {latestWebhookLog.created_at && (
                  <span className="text-[11px] text-slate-400">
                    {formatTimestampVN(latestWebhookLog.created_at)}
                  </span>
                )}
              </div>
            )}

            {!isEditing ? (
              contentTab === 'social' ? (
                <div className="rounded-xl bg-slate-950/75 border border-slate-800/90 p-4 space-y-3.5">
                  <h3 className="text-sm sm:text-[15px] font-extrabold text-[#f8fafc] leading-snug">
                    {campaign.campaign_title}
                  </h3>

                  {!isPromotion &&
                    (campaign.event_metadata?.prize_pool ||
                      campaign.event_metadata?.entry_fee ||
                      campaign.event_metadata?.max_teams ||
                      campaign.event_metadata?.registration_deadline) && (
                      <div className="flex flex-wrap gap-2">
                        {campaign.event_metadata.prize_pool && (
                          <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/40 text-xs font-bold text-amber-200">
                            🏆 Giải thưởng: {campaign.event_metadata.prize_pool}
                          </span>
                        )}
                        {campaign.event_metadata.entry_fee && (
                          <span className="px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/35 text-xs font-bold text-cyan-200">
                            🎟️ Lệ phí: {campaign.event_metadata.entry_fee}
                          </span>
                        )}
                        {campaign.event_metadata.max_teams && (
                          <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-xs font-bold text-emerald-200">
                            👥 Tối đa {campaign.event_metadata.max_teams} đội
                          </span>
                        )}
                        {campaign.event_metadata.registration_deadline && (
                          <span className="px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-xs font-bold text-rose-200">
                            ⏰ Hạn đăng ký: {campaign.event_metadata.registration_deadline}
                          </span>
                        )}
                      </div>
                    )}

                  <div className="text-[13.5px] text-slate-200 whitespace-pre-line leading-relaxed max-h-[260px] overflow-y-auto pr-1.5 [scrollbar-width:thin] [scrollbar-color:rgba(16,185,129,0.35)_transparent]">
                    {campaign.social_post_content || 'Đang chuẩn bị nội dung bài viết...'}
                  </div>

                  {campaign.bonus_perks.length > 0 && (
                    <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-300">
                        <Gift size={13} /> Quà tặng kèm:
                      </span>
                      {campaign.bonus_perks.map((perk) => (
                        <span
                          key={perk}
                          className="px-2.5 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-xs font-semibold text-amber-200"
                        >
                          🎁 {perk}
                        </span>
                      ))}
                    </div>
                  )}

                  {campaign.hashtags.length > 0 && (
                    <div className="pt-3 border-t border-slate-800/80 flex flex-wrap gap-1.5">
                      {campaign.hashtags.map((tag, idx) => (
                        <span
                          key={`${tag}-${idx}`}
                          className="px-2.5 py-0.5 rounded-lg bg-cyan-500/10 border border-cyan-500/25 text-xs font-semibold text-cyan-300"
                        >
                          {tag.startsWith('#') ? tag : `#${tag}`}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                renderWebsiteLivePreview()
              )
            ) : (
              <div className="rounded-xl bg-slate-950/90 border border-cyan-500/45 p-4 space-y-4">
                {isCustomPoster && (
                  <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
                    Lưu ý: Ảnh tự tải lên của bạn sẽ được giữ nguyên khi lưu thay đổi chữ.
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Tiêu đề chiến dịch
                    </label>
                    <input
                      type="text"
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white font-semibold focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      {isPromotion ? 'Mức giảm giá (%)' : 'Giảm thêm (0–60%)'}
                    </label>
                    <input
                      type="number"
                      min={isPromotion ? 5 : 0}
                      max={isPromotion ? (campaign.allow_floor_override ? 60 : 40) : 60}
                      value={discountDraft}
                      onChange={(e) => setDiscountDraft(Number(e.target.value))}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono font-bold text-emerald-300 focus:outline-none focus:border-emerald-400"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Nội dung bài đăng Facebook / Zalo
                  </label>
                  <textarea
                    rows={5}
                    value={socialDraft}
                    onChange={(e) => setSocialDraft(e.target.value)}
                    className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 p-3 text-sm text-white leading-relaxed focus:outline-none focus:border-cyan-400"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Dòng tiêu đề trên Banner Trang chủ
                    </label>
                    <input
                      type="text"
                      value={headlineDraft}
                      onChange={(e) => setHeadlineDraft(e.target.value)}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Mô tả ngắn trên Banner Trang chủ
                    </label>
                    <input
                      type="text"
                      value={subtextDraft}
                      onChange={(e) => setSubtextDraft(e.target.value)}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Chữ trên nút bấm
                    </label>
                    <input
                      type="text"
                      value={ctaLabelDraft}
                      onChange={(e) => setCtaLabelDraft(e.target.value)}
                      placeholder={typeMeta.defaultCtaLabel}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Trang đích khi bấm nút
                    </label>
                    <input
                      type="text"
                      value={ctaUrlDraft}
                      onChange={(e) => setCtaUrlDraft(e.target.value)}
                      placeholder={typeMeta.defaultCtaUrl}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-cyan-300 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Mức ưu tiên hiển thị (0–100)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={priorityDraft}
                      onChange={(e) => setPriorityDraft(Number(e.target.value))}
                      className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-amber-300 focus:outline-none focus:border-amber-400"
                    />
                  </div>
                </div>

                {!isPromotion && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-800">
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Giải thưởng
                      </label>
                      <input
                        type="text"
                        value={prizePoolDraft}
                        onChange={(e) => setPrizePoolDraft(e.target.value)}
                        className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Lệ phí tham gia
                      </label>
                      <input
                        type="text"
                        value={entryFeeDraft}
                        onChange={(e) => setEntryFeeDraft(e.target.value)}
                        className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Số đội tối đa
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={maxTeamsDraft}
                        onChange={(e) => setMaxTeamsDraft(e.target.value)}
                        className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Hạn đăng ký
                      </label>
                      <input
                        type="text"
                        value={regDeadlineDraft}
                        onChange={(e) => setRegDeadlineDraft(e.target.value)}
                        className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Thẻ Hashtags
                  </label>
                  <input
                    type="text"
                    value={hashtagsDraft}
                    onChange={(e) => setHashtagsDraft(e.target.value)}
                    className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-cyan-300 focus:outline-none focus:border-cyan-400"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => setIsEditing(false)}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => void handleConfirmSaveEdit()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold text-xs transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {savingEdit ? (
                      <Loader2 size={14} className="animate-spin text-slate-950" />
                    ) : (
                      <Save size={14} className="text-slate-950" />
                    )}
                    <span>{savingEdit ? 'Đang lưu...' : 'Lưu thay đổi'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* BLOCK B: SPACIOUS VOUCHER BOX */}
          <div className="rounded-2xl bg-[#090d16]/75 border border-slate-800/90 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="copilot-voucher-input"
                className="inline-flex items-center gap-2 text-sm font-extrabold text-slate-100"
              >
                <span>🎟️ Mã giảm giá (Voucher)</span>
              </label>

              {discountDraft > 0 ? (
                <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/40 font-mono text-xs font-extrabold text-amber-300 shrink-0">
                  Giảm -{discountDraft}%
                </span>
              ) : (
                <span className="px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700 text-xs font-bold text-slate-300 shrink-0">
                  0% • {typeMeta.shortLabel}
                </span>
              )}
            </div>

            <p className="text-xs text-slate-400">
              {isPromotion
                ? 'Khách nhập mã này khi đặt sân để được giảm giá. Bạn có thể tự đặt mã ngắn gọn dễ nhớ.'
                : 'Không bắt buộc — để trống hệ thống sẽ tự tạo mã.'}
            </p>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <input
                id="copilot-voucher-input"
                type="text"
                value={voucherDraft}
                onChange={(e) => setVoucherDraft(e.target.value.toUpperCase().replace(/\s+/g, ''))}
                placeholder={
                  isPromotion
                    ? 'VD: SPORTY25 (Để trống hệ thống sẽ tự tạo mã)'
                    : 'Để trống hệ thống sẽ tự tạo mã'
                }
                className="w-full min-w-0 flex-1 rounded-xl bg-slate-900 border border-emerald-500/40 focus:border-emerald-400 px-3.5 py-2.5 font-mono text-sm font-black text-emerald-300 tracking-wider placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-500 focus:outline-none"
              />

              {!isEditing && isVoucherDirty && (
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => void handleConfirmSaveEdit()}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/50 text-xs font-extrabold text-emerald-200 cursor-pointer shrink-0 disabled:opacity-50"
                >
                  {savingEdit ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                  <span>Lưu mã</span>
                </button>
              )}
            </div>
          </div>

          {campaign.double_discount_warning && (
            <div className="px-4 py-3 rounded-2xl bg-amber-500/10 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2.5 leading-relaxed">
              <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
              <span>
                <strong className="text-amber-300">Lưu ý bảo vệ giá sàn (60%):</strong>{' '}
                {campaign.double_discount_detail ||
                  'Khi kết hợp mã giảm giá với khung giờ thấp điểm, hệ thống tự giữ mức giá tối thiểu 60% giá niêm yết để đảm bảo lợi nhuận cho sân.'}
              </span>
            </div>
          )}

          {/* BLOCK C: PROMINENT PRIMARY ACTION BOX */}
          <div className="rounded-2xl bg-gradient-to-br from-emerald-500/15 via-teal-500/10 to-[#090d16] border border-emerald-400/50 p-4 sm:p-5 space-y-4 shadow-[0_0_30px_rgba(16,185,129,0.14)]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                  Sẵn sàng phát hành lên Website SPORTY
                </div>
                <div className="text-sm font-extrabold text-white">
                  Hiển thị tại: <span className="text-emerald-300">{friendlyPlacementSummary}</span>
                </div>
                <div className="text-xs text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>
                    {discountDraft > 0
                      ? `Mã ưu đãi: ${voucherDraft || campaign.voucher_code || 'Tự động tạo'} (Giảm -${discountDraft}%)`
                      : `${typeMeta.emoji} ${typeMeta.label} • Nút bấm: "${effectiveCtaLabel}"`}
                  </span>
                  <span className="text-slate-500">•</span>
                  <span>
                    {campaign.branch_name} ({campaign.applicable_time_window})
                  </span>
                </div>
              </div>

              <div className="shrink-0">{renderStatusPill(campaign)}</div>
            </div>

            <button
              type="button"
              disabled={isBusy || (requiresVoucher && !voucherDraft.trim()) || isRevoked}
              onClick={() => void handleApproveClick()}
              className="w-full py-3.5 px-5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-black text-sm sm:text-[15px] shadow-[0_0_26px_rgba(16,185,129,0.42)] hover:shadow-[0_0_34px_rgba(16,185,129,0.62)] transition-all disabled:opacity-45 cursor-pointer flex items-center justify-center gap-2"
            >
              {publishing ? (
                <>
                  <Loader2 size={18} className="animate-spin text-slate-950 shrink-0" />
                  <span>Đang đăng chiến dịch lên Website SPORTY...</span>
                </>
              ) : isRevoked ? (
                <>
                  <Ban size={18} className="text-slate-950 shrink-0" />
                  <span>Chiến dịch đã tạm dừng</span>
                </>
              ) : isAlreadyLive ? (
                <span>✅ Cập nhật chiến dịch đang chạy</span>
              ) : (
                <span>🚀 Đăng lên Website SPORTY ngay</span>
              )}
            </button>

            {requiresVoucher && !voucherDraft.trim() && (
              <p className="text-xs text-amber-300 text-center">
                Vui lòng nhập Mã giảm giá (Voucher) ở mục phía trên trước khi đăng chương trình
                khuyến mãi.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* PROGRESSIVE DISCLOSURE: COLLAPSIBLE ⚙️ TÙY CHỌN NÂNG CAO ACCORDION */}
      <div
        className={`rounded-2xl border transition-colors ${
          advancedOpen
            ? 'bg-[#090d16]/85 border-slate-700/90'
            : 'bg-[#090d16]/55 border-slate-800/90 hover:border-slate-700'
        }`}
      >
        <button
          type="button"
          onClick={() => setAdvancedOpen((prev) => !prev)}
          aria-expanded={advancedOpen}
          className="w-full flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-4 text-left cursor-pointer"
        >
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-extrabold text-white">⚙️ Tùy chọn nâng cao</span>
                {abEnabledDraft && (
                  <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-400/50 text-[10.5px] font-bold text-cyan-200">
                    So sánh A/B đang bật
                  </span>
                )}
                {campaign.ab_winner_variant && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-400/20 border border-amber-400/50 text-[10.5px] font-bold text-amber-200">
                    🏆 Đã chọn Mẫu {campaign.ab_winner_variant}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Nhờ AI chỉnh sửa thêm • So sánh 2 mẫu quảng cáo (A/B) • Webhook Zalo/n8n • Chi tiết
                kiểm duyệt AI &amp; lịch sử phiên bản
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700/80 text-xs font-bold text-slate-200 shrink-0">
            <span>{advancedOpen ? 'Thu gọn' : 'Mở rộng'}</span>
            {advancedOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </span>
        </button>

        {advancedOpen && (
          <div className="px-4 sm:px-5 pb-5 pt-4 border-t border-slate-800/80 space-y-5">
            {renderAiRefineCard()}
            {renderAbTestingCard()}
            {renderWebhookCard()}
            {renderTechnicalAuditCards()}
          </div>
        )}
      </div>
    </section>
  );

  return (
    <>
      {/* Hidden File Inputs for Slot 1 (poster) & Slot 2 (banner) */}
      <input
        ref={posterFileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0] || null;
          if (f) void handleSelectUploadFile(f, 'poster');
          e.target.value = '';
        }}
      />
      <input
        ref={bannerFileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0] || null;
          if (f) void handleSelectUploadFile(f, 'banner');
          e.target.value = '';
        }}
      />

      {wizardMode
        ? wizardStep === 3
          ? renderWizardStep3()
          : renderWizardStep2()
        : renderStandaloneStudio()}

      {/* Confirmation Modal: Protect Custom Upload before overwriting with AI Poster */}
      {confirmOverwriteModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmOverwriteModal(null);
          }}
        >
          <div className="max-w-md w-full bg-[#0f172a] border border-amber-500/50 rounded-2xl p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-300 shrink-0">
                <AlertTriangle size={20} />
              </div>
              <div className="min-w-0 space-y-1">
                <h3 className="text-sm font-extrabold text-[#f8fafc]">
                  Bạn đang dùng ảnh tự tải lên
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {confirmOverwriteModal.mode === 'FULL_REGEN'
                    ? 'Tùy chọn làm mới cả bài viết và ảnh sẽ chuyển sang ảnh do AI vẽ. Bạn có muốn giữ nguyên ảnh tự tải lên và chỉ sửa phần chữ không?'
                    : `Đổi mẫu ảnh AI sẽ tạo Poster theo chủ đề "${nextThemeMeta.label}" (ảnh bạn đã tải lên vẫn được lưu lại để chuyển về bất cứ lúc nào).`}
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              {confirmOverwriteModal.mode === 'FULL_REGEN' && (
                <button
                  type="button"
                  onClick={() => {
                    const note = revisionNote.trim();
                    setConfirmOverwriteModal(null);
                    setRevisionNote('');
                    void onRegenerate(campaign, 'CONTENT_ONLY', note, {
                      preserve_custom_poster: true,
                    });
                  }}
                  className="w-full py-2.5 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs cursor-pointer"
                >
                  ✅ Giữ ảnh của tôi (Chỉ viết lại nội dung)
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const mode = confirmOverwriteModal.mode;
                  const note = revisionNote.trim();
                  setConfirmOverwriteModal(null);
                  if (mode === 'FULL_REGEN') {
                    setRevisionNote('');
                    void onRegenerate(campaign, 'FULL', note, { preserve_custom_poster: false });
                  } else {
                    void onCyclePosterTheme(campaign);
                  }
                }}
                className="w-full py-2.5 px-3 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-extrabold text-xs cursor-pointer"
              >
                {confirmOverwriteModal.mode === 'FULL_REGEN'
                  ? '🎨 Vẫn tạo ảnh AI mới (giữ dự phòng ảnh đã tải)'
                  : `🎨 Chuyển sang ảnh AI (${nextThemeMeta.label})`}
              </button>

              <button
                type="button"
                onClick={() => setConfirmOverwriteModal(null)}
                className="w-full py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs cursor-pointer"
              >
                Hủy
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Direct Facebook Page Graph API Publish Modal (Cách A — used in standalone mode) */}
      {fbModalOpen && campaign && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !fbPublishing) setFbModalOpen(false);
          }}
        >
          <div className="max-w-lg w-full bg-[#0f172a] border border-blue-500/45 rounded-2xl p-5 shadow-2xl space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-white flex flex-wrap items-center gap-2">
                  <span>📘 Đăng lên Fanpage Facebook</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Tải ảnh chất lượng gốc trực tiếp lên Fanpage, hỗ trợ hẹn giờ &amp; tự động gắn
                  link đặt sân.
                </p>
              </div>
              <button
                type="button"
                disabled={fbPublishing}
                onClick={() => setFbModalOpen(false)}
                aria-label="Đóng cửa sổ đăng Facebook"
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {/* Live Facebook Connection Status Banner */}
            <div
              className={`rounded-xl p-3.5 border text-xs ${
                fbStatus?.configured && fbStatus?.token_valid !== false
                  ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-100'
                  : fbStatus?.configured && fbStatus?.token_valid === false
                    ? 'bg-rose-500/10 border-rose-500/40 text-rose-100'
                    : 'bg-amber-500/10 border-amber-500/40 text-amber-100'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold flex items-center gap-1.5">
                  {fbStatusLoading ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : fbStatus?.configured && fbStatus?.token_valid !== false ? (
                    <CheckCircle2 size={14} className="text-emerald-400" />
                  ) : (
                    <AlertTriangle size={14} className="text-amber-400" />
                  )}
                  {fbStatusLoading
                    ? 'Đang kiểm tra kết nối Fanpage...'
                    : fbStatus?.page_name
                      ? `Đã kết nối: ${fbStatus.page_name} (${fbStatus.page_id_masked || ''})`
                      : fbStatus?.configured
                        ? `Page ID ${fbStatus.page_id_masked || ''}`
                        : 'Đang ở chế độ chạy thử (chưa kết nối Fanpage thật)'}
                </span>
                <button
                  type="button"
                  disabled={fbStatusLoading}
                  onClick={() => void loadFacebookStatus(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-700 text-[11px] font-bold text-slate-200 cursor-pointer shrink-0"
                >
                  <RefreshCw size={11} className={fbStatusLoading ? 'animate-spin' : ''} />
                  <span>Kiểm tra</span>
                </button>
              </div>
              {fbStatus?.status_message && (
                <p className="text-xs opacity-90 mt-1.5 leading-relaxed">
                  {fbStatus.status_message}
                </p>
              )}
              {!fbStatus?.configured && (
                <p className="text-[11px] text-amber-200/90 mt-2 font-mono bg-slate-950/60 rounded-lg px-2.5 py-1.5 border border-amber-500/25">
                  Cấu hình .env: FB_PAGE_ID=... &amp; FB_PAGE_ACCESS_TOKEN=... rồi khởi động lại
                  dịch vụ AI để đăng thật lên Fanpage.
                </p>
              )}
            </div>

            {/* Image Format Selector */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-200">
                Chọn kiểu ảnh đính kèm bài đăng
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'OG_SOCIAL', label: 'Ảnh ngang FB', sub: 'Chuẩn 1200×630' },
                    {
                      id: 'POSTER',
                      label: isCustomPoster ? 'Ảnh tự tải lên' : 'Poster dọc',
                      sub: isCustomPoster ? 'Ảnh bạn chọn' : 'Kèm mã QR',
                    },
                    { id: 'BANNER', label: 'Banner rộng', sub: 'Khổ 16:9' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFbImageMode(opt.id)}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      fbImageMode === opt.id
                        ? 'bg-blue-500/20 border-blue-400/70 text-white'
                        : 'bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-extrabold">{opt.label}</div>
                    <div className="text-[11px] text-slate-400">{opt.sub}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Anti-Reach-Drop Auto First Comment Toggle */}
            <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={fbAutoFirstComment}
                onChange={(e) => setFbAutoFirstComment(e.target.checked)}
                className="mt-0.5 accent-blue-500 cursor-pointer"
              />
              <div className="text-xs">
                <div className="font-bold text-slate-100">
                  💬 Tự động thả link đặt sân vào Bình luận đầu tiên (Khuyên bật)
                </div>
                <div className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                  Giúp bài đăng Facebook tiếp cận nhiều khách hơn; đường link đặt sân &amp; mã ưu đãi
                  sẽ tự động xuất hiện ngay dưới phần bình luận.
                </div>
              </div>
            </label>

            {/* Optional Scheduled Publish */}
            <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fbScheduleEnabled}
                  onChange={(e) => setFbScheduleEnabled(e.target.checked)}
                  className="accent-indigo-500 cursor-pointer"
                />
                <CalendarClock size={15} className="text-indigo-400 shrink-0" />
                <span>Hẹn giờ đăng bài trên Facebook (từ 10 phút đến 30 ngày tới)</span>
              </label>
              {fbScheduleEnabled && (
                <input
                  type="datetime-local"
                  value={fbScheduledLocal}
                  onChange={(e) => setFbScheduledLocal(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-indigo-400"
                />
              )}
            </div>

            {/* Duplicate Post Warning (HTTP 409) */}
            {fbDuplicatePrompt && (
              <div className="rounded-xl bg-amber-500/15 border border-amber-400/55 p-3.5 space-y-2 text-xs text-amber-100">
                <div className="font-extrabold flex items-center gap-1.5 text-amber-200">
                  <AlertTriangle size={14} />
                  <span>Lưu ý: Chiến dịch này đã từng đăng lên Fanpage!</span>
                </div>
                <p className="text-xs leading-relaxed">{fbDuplicatePrompt.message}</p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {fbDuplicatePrompt.previous_post_url && (
                    <a
                      href={fbDuplicatePrompt.previous_post_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-blue-400/50 text-blue-200 font-bold text-xs"
                    >
                      <ExternalLink size={12} />
                      <span>Xem bài cũ</span>
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={fbPublishing}
                    onClick={() => void handlePublishFacebook(true)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs cursor-pointer"
                  >
                    <span>Vẫn đăng bài mới</span>
                  </button>
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
              <button
                type="button"
                disabled={fbPublishing}
                onClick={() => setFbModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={fbPublishing || (fbScheduleEnabled && !fbScheduledLocal)}
                onClick={() => void handlePublishFacebook(false)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-500 hover:from-blue-500 hover:to-indigo-400 text-white text-xs font-extrabold shadow-lg disabled:opacity-50 cursor-pointer"
              >
                {fbPublishing ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                <span>
                  {fbPublishing
                    ? 'Đang xử lý...'
                    : fbScheduleEnabled
                      ? '🕒 Hẹn giờ đăng Fanpage'
                      : fbStatus?.configured
                        ? '📘 Đăng ngay lên Fanpage'
                        : '🧪 Chạy thử kiểm tra'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reusable Video Library Picker Modal (📚 Chọn từ Kho Video) */}
      {videoLibraryModalOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 backdrop-blur-md p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !assigningLibraryUrl) {
              setVideoLibraryModalOpen(false);
            }
          }}
        >
          <div className="relative max-w-3xl w-full bg-[#0f172a] border border-amber-500/45 rounded-2xl p-5 shadow-2xl flex flex-col max-h-[90vh] space-y-4">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-800 shrink-0">
              <div>
                <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                  <Film size={16} className="text-amber-400 shrink-0" />
                  <span>📚 Chọn Video nền từ Kho Video đã tải</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Bấm chọn 1 video bên dưới để gắn ngay làm Video nền cho chiến dịch mà không cần
                  tải lại tệp từ máy tính.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={loadingVideoLibrary}
                  onClick={() => void loadReusableVideoLibrary()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer disabled:opacity-45"
                >
                  <RefreshCw size={12} className={loadingVideoLibrary ? 'animate-spin' : ''} />
                  <span>Làm mới</span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(assigningLibraryUrl)}
                  onClick={() => setVideoLibraryModalOpen(false)}
                  aria-label="Đóng Kho Video"
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto pr-1 [scrollbar-width:thin] [scrollbar-color:rgba(245,158,11,0.35)_transparent]">
              {loadingVideoLibrary ? (
                <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
                  <Loader2 size={24} className="animate-spin text-amber-400" />
                  <span>Đang tải danh sách video trong Kho...</span>
                </div>
              ) : reusableVideos.length === 0 ? (
                <div className="py-14 text-center space-y-3">
                  <Film size={32} className="mx-auto text-slate-600" />
                  <div className="text-sm font-bold text-slate-200">
                    Kho Video hiện chưa có tệp nào
                  </div>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Hãy bấm &quot;Tải video mới từ máy tính&quot; để tải clip đầu tiên — sau đó bạn
                    có thể tái sử dụng nhanh cho mọi chiến dịch khác.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {reusableVideos.map((file) => {
                    const src = resolveCampaignVideoSrc(file.public_url);
                    const isCurrent = campaignVideoUrl === file.public_url;
                    const isAssigning = assigningLibraryUrl === file.public_url;
                    return (
                      <div
                        key={file.public_url}
                        className={`rounded-xl border p-3 space-y-2.5 flex flex-col justify-between transition-all ${
                          isCurrent
                            ? 'bg-emerald-500/10 border-emerald-400/60'
                            : 'bg-[#090d16] border-slate-800 hover:border-amber-400/50'
                        }`}
                      >
                        <div className="space-y-2">
                          <div className="relative rounded-lg overflow-hidden border border-slate-800 bg-black aspect-video">
                            {src && (
                              <video
                                src={src}
                                muted
                                loop
                                playsInline
                                preload="metadata"
                                onMouseEnter={(e) => {
                                  void e.currentTarget.play().catch(() => {});
                                }}
                                onMouseLeave={(e) => {
                                  e.currentTarget.pause();
                                  e.currentTarget.currentTime = 0;
                                }}
                                className="w-full h-full object-cover"
                              />
                            )}
                            {isCurrent && (
                              <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-emerald-500 text-slate-950 font-black text-[10px]">
                                ✓ Đang gắn
                              </span>
                            )}
                            {file.size_mb !== undefined && (
                              <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-black/75 border border-white/15 font-mono text-[10px] text-slate-200">
                                {file.size_mb} MB
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 space-y-1">
                            <div
                              className="text-xs font-extrabold text-white truncate"
                              title={file.filename}
                            >
                              {file.filename}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-400">
                              {file.used_by_count && file.used_by_count > 0 ? (
                                <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 font-semibold">
                                  Đang dùng ở {file.used_by_count} nơi
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold">
                                  Sẵn sàng trong Kho
                                </span>
                              )}
                              {file.updated_at && <span>• {formatTimestampVN(file.updated_at)}</span>}
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={Boolean(assigningLibraryUrl)}
                          onClick={() => void handleAssignVideoFromLibrary(file)}
                          className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl font-extrabold text-xs transition-all disabled:opacity-45 cursor-pointer ${
                            isCurrent
                              ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 hover:bg-emerald-500/30'
                              : 'bg-amber-400 hover:bg-amber-300 text-slate-950'
                          }`}
                        >
                          {isAssigning ? (
                            <>
                              <Loader2 size={13} className="animate-spin" />
                              <span>Đang gắn video...</span>
                            </>
                          ) : isCurrent ? (
                            <span>✓ Đang sử dụng video này</span>
                          ) : (
                            <span>✓ Chọn gắn làm Video nền</span>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Lightbox Zoom Modal */}
      {lightboxOpen && posterSrc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxOpen(false);
          }}
        >
          <div className="relative max-w-2xl w-full bg-[#0f172a] border border-slate-700/80 rounded-2xl p-4 shadow-2xl flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800 shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold text-[#f8fafc] truncate">
                  {isCustomPoster ? 'Ảnh tự tải lên' : 'Ảnh AI tự vẽ'} —{' '}
                  {titleDraft || campaign.campaign_title}
                </h3>
                <p className="text-xs text-slate-400">
                  Phiên bản {campaign.version_no} •{' '}
                  {isCustomPoster ? 'Ảnh bạn tải lên' : `Mẫu: ${themeMeta.label}`}
                  {activePosterDims ? ` • ${activePosterDims.w}×${activePosterDims.h} px` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDownloadPoster}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs cursor-pointer"
                >
                  <Download size={14} className="text-slate-950" />
                  <span>Tải ảnh về</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  aria-label="Đóng cửa sổ phóng to"
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 flex items-center justify-center overflow-auto bg-[#090d16] rounded-xl p-2">
              <img
                src={posterSrc}
                alt={`Phóng to Poster ${campaign.campaign_title}`}
                className="max-h-[75vh] w-auto object-contain rounded-lg shadow-2xl"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
