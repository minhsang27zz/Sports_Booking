import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Tag,
  Copy,
  Check,
  Loader2,
  X,
  Download,
  Monitor,
  Grid,
  Layers,
  Megaphone,
  Users,
  Trophy,
  Edit3,
  Power,
  Share2,
  Plus,
  Image as ImageIcon,
  Search,
  Eye,
  ExternalLink,
  CopyPlus,
  Globe,
  Calendar,
  Gift,
  Archive,
  Film,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import { API_BASE_URL } from '../../../utils/apiConfig';
import type { MarketingCampaign } from './types';
import {
  CAMPAIGN_TYPE_META,
  buildPosterImgSrc,
  formatShortRangeVN,
  formatTimestampVN,
  formatVnd,
  getAdminAuthHeaders,
} from './types';

interface CampaignSyncLogsTableProps {
  campaigns: MarketingCampaign[];
  activeCampaignCode?: string | null;
  loading: boolean;
  revokingCode?: string | null;
  approvingCode?: string | null;
  onRefresh: () => void;
  onSelectCampaign?: (campaign: MarketingCampaign) => void;
  onCloneCampaign?: (campaign: MarketingCampaign) => void;
  onApproveCampaign?: (campaign: MarketingCampaign) => Promise<void>;
  onRevokeCampaign: (campaign: MarketingCampaign) => Promise<void>;
  onPublishFacebook?: (campaign: MarketingCampaign) => void;
  onCreateNew?: () => void;
  onToast: (type: 'success' | 'error' | 'info', message: string) => void;
  advancedMode?: boolean;
}

interface SocialHistoryLog {
  id?: number | null;
  target_channel?: string;
  delivery_status?: string;
  fb_post_url?: string | null;
  first_comment_status?: string | null;
  scheduled_publish_at?: string | null;
  created_at?: string | null;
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

type StatusFilterKey = 'ALL' | 'ACTIVE' | 'SCHEDULED' | 'DRAFT' | 'ENDED';
type TypeFilterKey = 'ALL' | 'PROMOTION' | 'TOURNAMENT' | 'ANNOUNCEMENT';

const PAGE_SIZE = 8;

const PLACEMENT_CHIPS: Record<
  string,
  { label: string; className: string; icon: React.ReactNode }
> = {
  HOMEPAGE_HERO: {
    label: 'Trang chủ',
    className: 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200',
    icon: <Monitor size={10} className="shrink-0" />,
  },
  HOMEPAGE_BANNER: {
    label: 'Trang chủ',
    className: 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200',
    icon: <Monitor size={10} className="shrink-0" />,
  },
  HOMEPAGE_POPUP: {
    label: 'Popup',
    className: 'bg-amber-500/12 border-amber-500/35 text-amber-200',
    icon: <Layers size={10} className="shrink-0" />,
  },
  TOP_TICKER: {
    label: 'Thanh đỉnh',
    className: 'bg-indigo-500/12 border-indigo-500/35 text-indigo-200',
    icon: <Megaphone size={10} className="shrink-0" />,
  },
  COURT_GRID: {
    label: 'Trang đặt sân',
    className: 'bg-cyan-500/12 border-cyan-500/35 text-cyan-200',
    icon: <Grid size={10} className="shrink-0" />,
  },
  MATCHMAKING_BANNER: {
    label: 'Ghép kèo',
    className: 'bg-fuchsia-500/12 border-fuchsia-500/35 text-fuchsia-200',
    icon: <Users size={10} className="shrink-0" />,
  },
};

function getFriendlyBucket(row: MarketingCampaign): Exclude<StatusFilterKey, 'ALL'> {
  if (row.is_live_on_web) return 'ACTIVE';
  const lc = row.lifecycle_status;
  if (lc === 'ACTIVE') return 'ACTIVE';
  if (lc === 'SCHEDULED') return 'SCHEDULED';
  if (lc === 'EXPIRED' || lc === 'REVOKED') return 'ENDED';
  return 'DRAFT';
}

function getTypeGroup(row: MarketingCampaign): Exclude<TypeFilterKey, 'ALL'> {
  if (row.campaign_type === 'TOURNAMENT' || row.campaign_type === 'COMPETITION') {
    return 'TOURNAMENT';
  }
  if (row.campaign_type === 'ANNOUNCEMENT' || row.campaign_type === 'EVENT') {
    return 'ANNOUNCEMENT';
  }
  return 'PROMOTION';
}

export default function CampaignSyncLogsTable({
  campaigns,
  activeCampaignCode,
  loading,
  revokingCode = null,
  approvingCode = null,
  onRefresh,
  onSelectCampaign,
  onCloneCampaign,
  onApproveCampaign,
  onRevokeCampaign,
  onPublishFacebook,
  onCreateNew,
  onToast,
  advancedMode = false,
}: CampaignSyncLogsTableProps) {
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>('ALL');
  const [typeFilter, setTypeFilter] = useState<TypeFilterKey>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [previewCampaign, setPreviewCampaign] = useState<MarketingCampaign | null>(null);
  const [detailCampaign, setDetailCampaign] = useState<MarketingCampaign | null>(null);
  const [detailSocialLogs, setDetailSocialLogs] = useState<SocialHistoryLog[]>([]);
  const [loadingDetailLogs, setLoadingDetailLogs] = useState(false);
  const [uploadingDetailBgVideo, setUploadingDetailBgVideo] = useState(false);
  const [detailUploadPercent, setDetailUploadPercent] = useState(0);
  const [deletingDetailBgVideo, setDeletingDetailBgVideo] = useState(false);
  const [assigningDetailVideoUrl, setAssigningDetailVideoUrl] = useState<string | null>(null);
  const [defaultHeroBgUrl, setDefaultHeroBgUrl] = useState<string | null>(null);
  const [detailLibraryModalOpen, setDetailLibraryModalOpen] = useState(false);
  const [loadingDetailLibrary, setLoadingDetailLibrary] = useState(false);
  const [reusableVideos, setReusableVideos] = useState<ReusableVideoFile[]>([]);
  const detailBgVideoInputRef = useRef<HTMLInputElement | null>(null);
  const detailVideoSectionRef = useRef<HTMLDivElement | null>(null);

  // Fetch Homepage default background video once for Drawer fallback preview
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
        setDefaultHeroBgUrl(raw.enabled !== false && bgUrl ? bgUrl : null);
      } catch {
        // Silent fallback
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const resolveVideoSrc = (raw?: string | null): string | null => {
    if (!raw) return null;
    const s = String(raw).trim();
    if (!s) return null;
    if (/^https?:\/\//i.test(s)) return s;
    return `${API_BASE_URL}${s.startsWith('/') ? s : `/${s}`}`;
  };

  const loadDetailVideoLibrary = async () => {
    setLoadingDetailLibrary(true);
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
          deduped.push({
            filename: String(item.filename || pub.split('/').pop() || pub),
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
      setLoadingDetailLibrary(false);
    }
  };

  const handleOpenDetailVideoLibrary = () => {
    setDetailLibraryModalOpen(true);
    void loadDetailVideoLibrary();
  };

  const handleDetailAssignVideo = async (file: ReusableVideoFile) => {
    if (!detailCampaign || assigningDetailVideoUrl) return;
    setAssigningDetailVideoUrl(file.public_url);
    try {
      const res = await apiClient.post(
        `/api/ai/marketing/campaigns/${encodeURIComponent(detailCampaign.campaign_code)}/assign-video`,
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
      setDetailCampaign((prev) =>
        prev
          ? {
              ...prev,
              event_metadata: {
                ...(prev.event_metadata || {}),
                video_url: assignedUrl,
              },
            }
          : prev
      );
      setDetailLibraryModalOpen(false);
      onToast('success', `🎬 Đã gắn "${file.filename}" từ Kho Video làm Video nền chiến dịch!`);
      onRefresh();
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          'Không thể gắn video từ Kho Video lúc này.'
      );
    } finally {
      setAssigningDetailVideoUrl(null);
    }
  };

  const handleDetailUploadBgVideo = async (file: File | null) => {
    if (!detailCampaign || !file) return;
    if (file.size > 300 * 1024 * 1024) {
      onToast(
        'error',
        `Video (${(file.size / 1048576).toFixed(1)}MB) vượt quá giới hạn 300MB. Vui lòng nén nhẹ hơn.`
      );
      return;
    }
    setUploadingDetailBgVideo(true);
    setDetailUploadPercent(0);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('video_slot', 'background');
      const res = await apiClient.post(
        `/api/ai/marketing/campaigns/${encodeURIComponent(detailCampaign.campaign_code)}/upload-video`,
        fd,
        {
          headers: {
            ...getAdminAuthHeaders(),
            'Content-Type': 'multipart/form-data',
          },
          timeout: 600000,
          onUploadProgress: (progressEvent) => {
            if (progressEvent.total && progressEvent.total > 0) {
              setDetailUploadPercent(
                Math.min(100, Math.round((progressEvent.loaded * 100) / progressEvent.total))
              );
            }
          },
        }
      );
      const d = (res.data || {}) as Record<string, unknown>;
      const nextVideoUrl =
        d.video_url !== undefined
          ? d.video_url
            ? String(d.video_url)
            : null
          : detailCampaign.event_metadata?.video_url || null;
      setDetailCampaign((prev) =>
        prev
          ? {
              ...prev,
              event_metadata: {
                ...(prev.event_metadata || {}),
                video_url: nextVideoUrl,
              },
            }
          : prev
      );
      onToast('success', '🎬 Đã tải Video nền chiến dịch từ máy tính lên thành công!');
      onRefresh();
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          'Tải video thất bại. Chỉ hỗ trợ tệp .mp4, .webm hoặc .mov (tối đa 300MB).'
      );
    } finally {
      setUploadingDetailBgVideo(false);
      setDetailUploadPercent(0);
      if (detailBgVideoInputRef.current) {
        detailBgVideoInputRef.current.value = '';
      }
    }
  };

  const handleDetailDeleteBgVideo = async () => {
    if (!detailCampaign) return;
    setDeletingDetailBgVideo(true);
    try {
      await apiClient.delete(
        `/api/ai/marketing/campaigns/${encodeURIComponent(detailCampaign.campaign_code)}/video`,
        {
          params: { video_slot: 'background' },
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        }
      );
      setDetailCampaign((prev) =>
        prev
          ? {
              ...prev,
              event_metadata: {
                ...(prev.event_metadata || {}),
                video_url: null,
              },
            }
          : prev
      );
      onToast('success', 'Đã gỡ video nền riêng khỏi chiến dịch.');
      onRefresh();
    } catch {
      onToast('error', 'Không thể gỡ video nền lúc này.');
    } finally {
      setDeletingDetailBgVideo(false);
    }
  };

  const counts = useMemo(() => {
    const c = { ALL: campaigns.length, ACTIVE: 0, SCHEDULED: 0, DRAFT: 0, ENDED: 0 };
    for (const item of campaigns) {
      c[getFriendlyBucket(item)] += 1;
    }
    return c;
  }, [campaigns]);

  const filteredCampaigns = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return campaigns.filter((c) => {
      if (statusFilter !== 'ALL' && getFriendlyBucket(c) !== statusFilter) return false;
      if (typeFilter !== 'ALL' && getTypeGroup(c) !== typeFilter) return false;
      if (q) {
        const haystack = [
          c.campaign_title,
          c.campaign_code,
          c.voucher_code,
          c.branch_name,
          c.sport_types,
          c.homepage_banner_headline,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [campaigns, statusFilter, typeFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredCampaigns.length / PAGE_SIZE));

  useEffect(() => {
    if (page > totalPages) setPage(1);
  }, [page, totalPages]);

  useEffect(() => {
    if (!previewCampaign && !detailCampaign && !detailLibraryModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (detailLibraryModalOpen) {
          if (!assigningDetailVideoUrl) setDetailLibraryModalOpen(false);
          return;
        }
        setPreviewCampaign(null);
        setDetailCampaign(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewCampaign, detailCampaign, detailLibraryModalOpen, assigningDetailVideoUrl]);

  // Keep open Detail Drawer synced if campaign status updates (e.g., Bật / Tắt)
  useEffect(() => {
    if (!detailCampaign) return;
    const fresh = campaigns.find((c) => c.campaign_code === detailCampaign.campaign_code);
    if (fresh && fresh !== detailCampaign) {
      setDetailCampaign(fresh);
    }
  }, [campaigns, detailCampaign]);

  // Fetch Facebook/Social publish history when opening Detail Drawer
  useEffect(() => {
    if (!detailCampaign || detailCampaign.origin_source === 'WEB_PROMOTION') {
      setDetailSocialLogs([]);
      return;
    }
    let cancelled = false;
    setLoadingDetailLogs(true);
    void (async () => {
      try {
        const res = await apiClient.get(
          `/api/ai/marketing/campaigns/${encodeURIComponent(detailCampaign.campaign_code)}/webhook-logs`,
          {
            params: { limit: 10 },
            headers: getAdminAuthHeaders(),
            timeout: 8000,
          }
        );
        if (cancelled) return;
        const logs = Array.isArray(res.data?.logs) ? (res.data.logs as SocialHistoryLog[]) : [];
        setDetailSocialLogs(logs);
      } catch {
        if (!cancelled) setDetailSocialLogs([]);
      } finally {
        if (!cancelled) setLoadingDetailLogs(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [detailCampaign?.campaign_code, detailCampaign?.origin_source]);

  const paginatedCampaigns = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredCampaigns.slice(start, start + PAGE_SIZE);
  }, [filteredCampaigns, page]);

  const totalRevenue = useMemo(
    () => campaigns.reduce((sum, c) => sum + Number(c.revenue_generated || 0), 0),
    [campaigns]
  );

  const handleCopyVoucher = (e: React.MouseEvent, voucherCode: string) => {
    e.stopPropagation();
    if (!voucherCode) return;
    navigator.clipboard?.writeText(voucherCode);
    setCopiedCode(voucherCode);
    onToast('success', `Đã sao chép mã "${voucherCode}"!`);
    window.setTimeout(() => setCopiedCode(null), 1800);
  };

  const renderFriendlyStatusPill = (row: MarketingCampaign) => {
    const bucket = getFriendlyBucket(row);
    if (bucket === 'ACTIVE') {
      return (
        <div className="flex flex-col items-start gap-1">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/45 text-[11px] font-extrabold text-emerald-300 whitespace-nowrap">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            <span>Đang hoạt động</span>
          </span>
          {row.is_live_on_web && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-300">
              <Globe size={10} />
              <span>
                {row.origin_source === 'WEB_PROMOTION'
                  ? 'Đang chạy trực tiếp trên Web'
                  : 'Đã xác thực hiển thị Web'}
              </span>
            </span>
          )}
        </div>
      );
    }
    if (bucket === 'SCHEDULED') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-cyan-500/15 border border-cyan-500/45 text-[11px] font-extrabold text-cyan-200 whitespace-nowrap">
          <span>🕒</span>
          <span>Sắp chạy</span>
        </span>
      );
    }
    if (bucket === 'DRAFT') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/45 text-[11px] font-extrabold text-amber-200 whitespace-nowrap">
          <span>📝</span>
          <span>Bản nháp</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800 border border-slate-600/80 text-[11px] font-bold text-slate-300 whitespace-nowrap">
        <Archive size={11} className="text-slate-400" />
        <span>{row.lifecycle_status === 'REVOKED' ? 'Đã gỡ' : 'Đã kết thúc'}</span>
      </span>
    );
  };

  const previewImgSrc = previewCampaign
    ? buildPosterImgSrc(
        previewCampaign.poster_image_path,
        previewCampaign.version_no,
        previewCampaign.poster_cache_ts
      )
    : null;

  const detailImgSrc = detailCampaign
    ? buildPosterImgSrc(
        detailCampaign.poster_image_path,
        detailCampaign.version_no,
        detailCampaign.poster_cache_ts
      )
    : null;

  const previewDownloadExt = useMemo(() => {
    const p = (previewCampaign?.poster_image_path || '').split('?')[0].toLowerCase();
    if (p.endsWith('.webp')) return 'webp';
    if (p.endsWith('.jpg') || p.endsWith('.jpeg')) return 'jpg';
    return 'png';
  }, [previewCampaign?.poster_image_path]);

  return (
    <>
      <section className="w-full bg-[#0f172a]/85 backdrop-blur-md border border-slate-800/90 rounded-2xl p-4 md:p-5 shadow-xl space-y-3.5">
        {/* Repository Title + Status Filter Tabs + Refresh */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['ALL', `Tất cả (${counts.ALL})`],
                ['ACTIVE', `🟢 Đang hoạt động (${counts.ACTIVE})`],
                ['SCHEDULED', `🕒 Sắp chạy (${counts.SCHEDULED})`],
                ['DRAFT', `📝 Bản nháp (${counts.DRAFT})`],
                ['ENDED', `🗂️ Kho lưu trữ (${counts.ENDED})`],
              ] as Array<[StatusFilterKey, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setStatusFilter(key);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                  statusFilter === key
                    ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
                    : 'bg-[#090d16]/80 border-slate-800 text-[#94a3b8] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-xs font-mono font-bold text-emerald-300">
              Doanh thu ghi nhận: {formatVnd(totalRevenue)}
            </span>

            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-xs font-bold text-slate-200 transition-all disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw size={12} className={`text-emerald-400 ${loading ? 'animate-spin' : ''}`} />
              <span>Làm mới</span>
            </button>
          </div>
        </div>

        {/* Search & Type Filter Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Tìm theo tên chiến dịch, mã voucher, chi nhánh..."
              className="w-full pl-9 pr-8 py-2 rounded-xl bg-[#090d16] border border-slate-800 focus:border-emerald-500/60 focus:outline-none text-xs text-slate-100 placeholder:text-slate-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-slate-400 font-semibold mr-0.5">Loại:</span>
            {(
              [
                ['ALL', 'Tất cả'],
                ['PROMOTION', '🏷️ Khuyến mãi'],
                ['TOURNAMENT', '🏆 Giải đấu'],
                ['ANNOUNCEMENT', '📣 Thông báo'],
              ] as Array<[TypeFilterKey, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setTypeFilter(key);
                  setPage(1);
                }}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-all cursor-pointer ${
                  typeFilter === key
                    ? 'bg-cyan-500/20 border-cyan-400/55 text-cyan-200'
                    : 'bg-[#090d16]/70 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Unified Campaign Repository Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#090d16]/85 [scrollbar-width:thin] [scrollbar-color:rgba(16,185,129,0.35)_transparent]">
          <table className="w-full text-left border-collapse min-w-[1040px]">
            <thead className="bg-slate-900/95 border-b border-slate-800">
              <tr className="text-[11px] uppercase tracking-wider text-[#94a3b8]">
                <th className="py-3 px-3.5 font-bold">Chiến dịch &amp; Ưu đãi</th>
                <th className="py-3 px-3 font-bold whitespace-nowrap">Đang hiển thị ở đâu</th>
                <th className="py-3 px-3 font-bold whitespace-nowrap">Trạng thái</th>
                <th className="py-3 px-3 font-bold text-right whitespace-nowrap">Hiệu quả</th>
                <th className="py-3 px-3.5 font-bold text-right whitespace-nowrap">Thao tác</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-800/70 text-xs">
              {loading && campaigns.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-[#94a3b8]">
                    <Loader2 size={18} className="inline animate-spin text-emerald-400 mr-2" />
                    Đang tải kho chiến dịch &amp; đối soát Trang chủ...
                  </td>
                </tr>
              ) : paginatedCampaigns.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center space-y-3">
                    <div className="text-sm font-semibold text-slate-300">
                      {campaigns.length === 0
                        ? 'Bạn chưa có chiến dịch quảng cáo nào.'
                        : 'Không tìm thấy chiến dịch nào khớp với bộ lọc hiện tại.'}
                    </div>
                    {campaigns.length === 0 && onCreateNew && (
                      <button
                        type="button"
                        onClick={onCreateNew}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-400 text-slate-950 font-black text-xs cursor-pointer"
                      >
                        <Plus size={14} className="stroke-[2.75]" />
                        <span>Tạo quảng cáo đầu tiên ngay</span>
                      </button>
                    )}
                    {(searchQuery || statusFilter !== 'ALL' || typeFilter !== 'ALL') &&
                      campaigns.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setStatusFilter('ALL');
                            setTypeFilter('ALL');
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                        >
                          <span>Xóa bộ lọc để xem tất cả ({campaigns.length})</span>
                        </button>
                      )}
                  </td>
                </tr>
              ) : (
                paginatedCampaigns.map((row) => {
                  const isSelected = activeCampaignCode === row.campaign_code;
                  const isRevoking = revokingCode === row.campaign_code;
                  const isApproving = approvingCode === row.campaign_code;
                  const isWebOnly = row.origin_source === 'WEB_PROMOTION';
                  const bucket = getFriendlyBucket(row);

                  const canTurnOn =
                    !isWebOnly &&
                    bucket === 'DRAFT' &&
                    row.sync_status !== 'SYNCED_BOOKING_SERVICE' &&
                    row.lifecycle_status !== 'REVOKED';
                  const canTurnOff =
                    isWebOnly ||
                    ((bucket === 'ACTIVE' || bucket === 'SCHEDULED') &&
                      (row.sync_status === 'SYNCED_BOOKING_SERVICE' || Boolean(row.is_live_on_web)));

                  const typeMeta =
                    CAMPAIGN_TYPE_META[row.campaign_type] || CAMPAIGN_TYPE_META.PROMOTION;
                  const thumbSrc = buildPosterImgSrc(
                    row.poster_image_path,
                    row.version_no,
                    row.poster_cache_ts
                  );

                  const uniquePlacements = Array.from(
                    new Set(
                      row.target_placements.map((p) =>
                        p === 'HOMEPAGE_BANNER' ? 'HOMEPAGE_HERO' : p
                      )
                    )
                  );

                  return (
                    <tr
                      key={row.campaign_code}
                      onClick={() => setDetailCampaign(row)}
                      className={`transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-emerald-500/[0.08] hover:bg-emerald-500/[0.12]'
                          : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      {/* 1. Thumbnail + Title + Offer */}
                      <td className="py-3 px-3.5 max-w-[380px] align-top">
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            title={thumbSrc ? 'Bấm để phóng to Poster' : 'Chưa có ảnh Poster'}
                            disabled={!thumbSrc}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (thumbSrc) setPreviewCampaign(row);
                            }}
                            className="w-12 h-14 rounded-lg overflow-hidden border border-slate-700/80 bg-slate-900 shrink-0 flex items-center justify-center cursor-pointer disabled:cursor-default group"
                          >
                            {thumbSrc ? (
                              <img
                                src={thumbSrc}
                                alt=""
                                loading="lazy"
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                              />
                            ) : (
                              <ImageIcon size={16} className="text-slate-600" />
                            )}
                          </button>

                          <div className="min-w-0 space-y-1">
                            <div
                              className="font-extrabold text-[#f8fafc] leading-snug line-clamp-2 hover:text-emerald-300 transition-colors"
                              title="Bấm để xem chi tiết lịch sử chiến dịch"
                            >
                              {row.campaign_title}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${typeMeta.badgeClass}`}
                              >
                                <span>{typeMeta.emoji}</span>
                                <span>{typeMeta.shortLabel}</span>
                              </span>

                              {row.campaign_type === 'PROMOTION' || row.discount_percent > 0 ? (
                                <>
                                  {row.voucher_code && (
                                    <button
                                      type="button"
                                      onClick={(e) => handleCopyVoucher(e, row.voucher_code)}
                                      title="Sao chép mã giảm giá"
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 font-mono text-[10.5px] font-black text-emerald-300 cursor-pointer"
                                    >
                                      <Tag size={9} />
                                      <span>{row.voucher_code}</span>
                                      {copiedCode === row.voucher_code ? (
                                        <Check size={9} />
                                      ) : (
                                        <Copy size={9} className="opacity-70" />
                                      )}
                                    </button>
                                  )}
                                  {row.discount_percent > 0 && (
                                    <span className="font-mono text-[11px] font-black text-amber-300">
                                      -{row.discount_percent}%
                                    </span>
                                  )}
                                </>
                              ) : (
                                row.event_metadata?.prize_pool && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-bold text-amber-200 truncate max-w-[160px]">
                                    <Trophy size={9} className="shrink-0" />
                                    <span className="truncate">{row.event_metadata.prize_pool}</span>
                                  </span>
                                )
                              )}

                              {row.event_metadata?.video_url && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-bold text-emerald-200">
                                  <span>🎬 Video nền</span>
                                </span>
                              )}
                            </div>

                            <div className="text-[11px] text-[#94a3b8] truncate">
                              {row.branch_name} • {row.sport_types}
                              {advancedMode && (
                                <span className="font-mono text-[10px] text-cyan-300/80 ml-1.5">
                                  ({row.campaign_code} v{row.version_no})
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* 2. Đang hiển thị ở đâu */}
                      <td className="py-3 px-3 align-top">
                        <div className="flex flex-wrap gap-1.5 max-w-[230px]">
                          {uniquePlacements.map((pl) => {
                            const cfg = PLACEMENT_CHIPS[pl];
                            if (!cfg) {
                              return (
                                <span
                                  key={pl}
                                  className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-[10.5px] font-semibold text-slate-300"
                                >
                                  {pl}
                                </span>
                              );
                            }
                            return (
                              <span
                                key={pl}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10.5px] font-bold ${cfg.className}`}
                              >
                                {cfg.icon}
                                <span>{cfg.label}</span>
                              </span>
                            );
                          })}
                        </div>
                      </td>

                      {/* 3. Status + Date Range */}
                      <td className="py-3 px-3 whitespace-nowrap align-top">
                        <div>{renderFriendlyStatusPill(row)}</div>
                        <div className="font-mono text-[10.5px] text-[#94a3b8] mt-1.5">
                          {formatShortRangeVN(row.start_at, row.end_at)}
                        </div>
                      </td>

                      {/* 4. Performance */}
                      <td className="py-3 px-3 whitespace-nowrap text-right align-top">
                        <div className="font-mono font-extrabold text-emerald-400">
                          {formatVnd(row.revenue_generated)}
                        </div>
                        <div className="font-mono text-[11px] text-cyan-300 mt-0.5">
                          {Number(row.used_count || 0).toLocaleString('vi-VN')} lượt dùng
                        </div>
                      </td>

                      {/* 5. Clear Action Buttons per Row */}
                      <td className="py-3 px-3.5 whitespace-nowrap text-right align-top">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {/* Button 1: Chi tiết / Sửa */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDetailCampaign(row);
                            }}
                            title="Xem toàn bộ thông tin, bài viết & lịch sử chiến dịch"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-bold text-slate-100 cursor-pointer transition-colors"
                          >
                            <Eye size={12} className="text-cyan-400 shrink-0" />
                            <span>Chi tiết</span>
                          </button>

                          {!isWebOnly && bucket !== 'ENDED' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDetailCampaign(row);
                                window.setTimeout(() => {
                                  detailVideoSectionRef.current?.scrollIntoView({
                                    behavior: 'smooth',
                                    block: 'center',
                                  });
                                }, 120);
                              }}
                              title="Gắn Video nền chạy Trang chủ từ máy tính hoặc Kho Video cho chiến dịch này"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/50 text-[11px] font-extrabold text-amber-200 cursor-pointer transition-colors"
                            >
                              <Film size={12} className="text-amber-300 shrink-0" />
                              <span>Video</span>
                            </button>
                          )}

                          {!isWebOnly && bucket !== 'ENDED' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectCampaign?.(row);
                              }}
                              title="Mở trình sửa nội dung & Poster"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-bold text-slate-100 cursor-pointer transition-colors"
                            >
                              <Edit3 size={12} className="text-emerald-400 shrink-0" />
                              <span>Sửa</span>
                            </button>
                          )}

                          {bucket === 'ENDED' && onCloneCampaign && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onCloneCampaign(row);
                              }}
                              title="Nhân bản nội dung chiến dịch cũ để chạy đợt mới"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/45 text-[11px] font-bold text-indigo-200 cursor-pointer transition-colors"
                            >
                              <CopyPlus size={12} className="text-indigo-300 shrink-0" />
                              <span>Chạy lại</span>
                            </button>
                          )}

                          {/* Bật / Tắt */}
                          {canTurnOn && onApproveCampaign ? (
                            <button
                              type="button"
                              disabled={isApproving}
                              onClick={(e) => {
                                e.stopPropagation();
                                void onApproveCampaign(row);
                              }}
                              title="Bật hiển thị quảng cáo này ngay lên Website"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/55 text-[11px] font-extrabold text-emerald-200 disabled:opacity-45 cursor-pointer transition-colors"
                            >
                              {isApproving ? (
                                <Loader2 size={12} className="animate-spin text-emerald-300" />
                              ) : (
                                <Power size={12} className="text-emerald-300" />
                              )}
                              <span>Bật</span>
                            </button>
                          ) : canTurnOff ? (
                            <button
                              type="button"
                              disabled={isRevoking}
                              onClick={(e) => {
                                e.stopPropagation();
                                void onRevokeCampaign(row);
                              }}
                              title="Tắt hiển thị & gỡ ngay khỏi Trang chủ Website"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-[11px] font-bold text-rose-200 disabled:opacity-45 cursor-pointer transition-colors"
                            >
                              {isRevoking ? (
                                <Loader2 size={12} className="animate-spin text-rose-300" />
                              ) : (
                                <Power size={12} className="text-rose-400" />
                              )}
                              <span>Tắt</span>
                            </button>
                          ) : null}

                          {!isWebOnly && onPublishFacebook && bucket !== 'ENDED' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onPublishFacebook(row);
                              }}
                              title="Mở bước chọn nơi đăng & chia sẻ lên Fanpage Facebook"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 border border-blue-400/45 text-[11px] font-bold text-blue-200 cursor-pointer transition-colors"
                            >
                              <Share2 size={12} className="text-blue-300 shrink-0" />
                              <span>FB</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94a3b8]">
            <span>
              Hiển thị{' '}
              <strong className="text-[#f8fafc]">
                {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filteredCampaigns.length)}
              </strong>{' '}
              trong tổng số <strong className="text-[#f8fafc]">{filteredCampaigns.length}</strong>{' '}
              chiến dịch
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft size={13} />
                <span>Trước</span>
              </button>

              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 font-mono font-bold text-emerald-300">
                {page} / {totalPages}
              </span>

              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 disabled:opacity-35 cursor-pointer"
              >
                <span>Sau</span>
                <ChevronRight size={13} />
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Campaign Detail & History Drawer */}
      {detailCampaign && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDetailCampaign(null);
          }}
        >
          <div className="w-full max-w-2xl h-full bg-[#0b1220] border-l border-slate-800 shadow-2xl flex flex-col overflow-hidden">
            {/* Drawer Header */}
            <div className="px-5 py-4 border-b border-slate-800 bg-[#0f172a] flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  {renderFriendlyStatusPill(detailCampaign)}
                  <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 font-mono text-[10.5px] text-slate-300">
                    {detailCampaign.campaign_code}
                  </span>
                </div>
                <h3 className="text-base font-extrabold text-white leading-snug">
                  {detailCampaign.campaign_title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDetailCampaign(null)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer shrink-0"
              >
                <X size={16} />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Top Visual + Key Stats */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                <div className="sm:col-span-5">
                  <div className="rounded-xl overflow-hidden border border-slate-800 bg-[#090d16] aspect-[3/4] flex items-center justify-center">
                    {detailImgSrc ? (
                      <img
                        src={detailImgSrc}
                        alt={detailCampaign.campaign_title}
                        className="w-full h-full object-contain cursor-zoom-in"
                        onClick={() => setPreviewCampaign(detailCampaign)}
                      />
                    ) : (
                      <div className="text-center p-4 text-slate-500 text-xs space-y-2">
                        <ImageIcon size={28} className="mx-auto opacity-50" />
                        <p>Chưa có ảnh Poster</p>
                      </div>
                    )}
                  </div>
                </div>

                <div className="sm:col-span-7 space-y-3">
                  {/* KPI Cards */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3">
                      <div className="text-[11px] text-slate-400">Doanh thu ghi nhận</div>
                      <div className="text-base font-mono font-black text-emerald-400 mt-0.5">
                        {formatVnd(detailCampaign.revenue_generated)}
                      </div>
                    </div>
                    <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3">
                      <div className="text-[11px] text-slate-400">Lượt áp dụng</div>
                      <div className="text-base font-mono font-black text-cyan-300 mt-0.5">
                        {Number(detailCampaign.used_count || 0).toLocaleString('vi-VN')} lượt
                      </div>
                    </div>
                  </div>

                  {/* Metadata */}
                  <div className="rounded-xl bg-slate-900/70 border border-slate-800 p-3.5 space-y-2 text-xs">
                    <div className="flex items-center gap-2 text-slate-300">
                      <Calendar size={13} className="text-emerald-400 shrink-0" />
                      <span>
                        Thời gian:{' '}
                        <strong className="text-white">
                          {formatShortRangeVN(detailCampaign.start_at, detailCampaign.end_at)}
                        </strong>
                      </span>
                    </div>
                    <div className="text-slate-300">
                      Cơ sở &amp; Môn:{' '}
                      <strong className="text-white">
                        {detailCampaign.branch_name} • {detailCampaign.sport_types}
                      </strong>
                    </div>
                    {detailCampaign.voucher_code && (
                      <div className="flex items-center gap-2 text-slate-300">
                        <Tag size={13} className="text-amber-400 shrink-0" />
                        <span>Mã ưu đãi:</span>
                        <button
                          type="button"
                          onClick={(e) => handleCopyVoucher(e, detailCampaign.voucher_code)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 font-mono font-bold text-emerald-300 cursor-pointer"
                        >
                          <span>{detailCampaign.voucher_code}</span>
                          {detailCampaign.discount_percent > 0 && (
                            <span className="text-amber-300">
                              (-{detailCampaign.discount_percent}%)
                            </span>
                          )}
                          <Copy size={10} />
                        </button>
                      </div>
                    )}
                    {detailCampaign.bonus_perks && detailCampaign.bonus_perks.length > 0 && (
                      <div className="flex items-start gap-2 text-slate-300">
                        <Gift size={13} className="text-pink-400 shrink-0 mt-0.5" />
                        <span>Quà kèm: {detailCampaign.bonus_perks.join(' • ')}</span>
                      </div>
                    )}
                    <div className="pt-1 flex flex-wrap gap-1.5">
                      {Array.from(
                        new Set(
                          detailCampaign.target_placements.map((p) =>
                            p === 'HOMEPAGE_BANNER' ? 'HOMEPAGE_HERO' : p
                          )
                        )
                      ).map((pl) => {
                        const cfg = PLACEMENT_CHIPS[pl];
                        return (
                          <span
                            key={pl}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10.5px] font-bold ${
                              cfg ? cfg.className : 'bg-slate-800 border-slate-700 text-slate-300'
                            }`}
                          >
                            {cfg?.icon}
                            <span>{cfg ? cfg.label : pl}</span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Single Ultra-Clear Card: 🎬 Video nền chạy Trang chủ (Backdrop) */}
              <div
                ref={detailVideoSectionRef}
                className="rounded-xl bg-slate-900/80 border border-amber-500/35 p-4 space-y-3.5"
              >
                <input
                  ref={detailBgVideoInputRef}
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
                  className="hidden"
                  onChange={(e) => void handleDetailUploadBgVideo(e.target.files?.[0] || null)}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold text-amber-300 uppercase tracking-wider">
                    🎬 Video nền chạy Trang chủ (Backdrop)
                  </div>
                  {detailCampaign.event_metadata?.video_url ? (
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-[10.5px] font-extrabold text-emerald-200">
                      ✓ Video riêng của chiến dịch
                    </span>
                  ) : defaultHeroBgUrl ? (
                    <span className="px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-600/80 text-[10.5px] font-bold text-slate-200">
                      Đang dùng Video nền mặc định Trang chủ
                    </span>
                  ) : (
                    <span className="text-[10.5px] text-amber-300 font-bold">
                      .mp4 / .webm / .mov ≤ 300MB
                    </span>
                  )}
                </div>

                {detailCampaign.origin_source === 'WEB_PROMOTION' ? (
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Chiến dịch này được tạo thủ công từ mục Mã giảm giá. Trang chủ sẽ tự dùng Video
                    nền mặc định (cài đặt tại tab{' '}
                    <strong className="text-amber-200">
                      Tự động hóa &amp; Khách hàng → Kho Video Nền
                    </strong>
                    ).
                  </p>
                ) : (
                  <div className="space-y-3">
                    {/* 16:9 Live Preview */}
                    <div className="relative rounded-xl overflow-hidden border border-slate-800 bg-black aspect-video flex items-center justify-center">
                      {resolveVideoSrc(detailCampaign.event_metadata?.video_url || defaultHeroBgUrl) ? (
                        <>
                          <video
                            key={detailCampaign.event_metadata?.video_url || defaultHeroBgUrl || 'bg'}
                            src={
                              resolveVideoSrc(
                                detailCampaign.event_metadata?.video_url || defaultHeroBgUrl
                              ) || undefined
                            }
                            muted
                            loop
                            autoPlay
                            playsInline
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-3 py-2 flex items-center justify-between gap-2">
                            <span className="text-[11px] font-bold text-slate-100 truncate">
                              {detailCampaign.event_metadata?.video_url
                                ? '🎬 Đang phát Video riêng của chiến dịch'
                                : '🏟️ Đang dùng Video nền mặc định Trang chủ'}
                            </span>
                            <span className="text-[10px] font-mono text-slate-300 shrink-0">
                              16:9 Live
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="text-center p-4 text-slate-500 space-y-1.5">
                          <Film size={24} className="mx-auto opacity-50" />
                          <div className="text-xs font-bold text-slate-300">
                            Chưa có video nền riêng
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Tải từ máy tính hoặc chọn nhanh từ Kho Video bên dưới
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Live % Upload Progress Bar */}
                    {uploadingDetailBgVideo && (
                      <div className="rounded-xl bg-[#090d16] border border-emerald-500/40 p-3 space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-bold">
                          <span className="inline-flex items-center gap-1.5 text-emerald-300">
                            <Loader2 size={13} className="animate-spin shrink-0" />
                            <span>
                              {detailUploadPercent >= 100
                                ? 'Đang hoàn tất lưu tệp trên máy chủ...'
                                : 'Đang tải Video nền lên máy chủ...'}
                            </span>
                          </span>
                          <span className="font-mono text-emerald-200">{detailUploadPercent}%</span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-200"
                            style={{ width: `${Math.max(4, detailUploadPercent)}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {/* Clean Action Row: Upload from PC | Pick from Library | Remove */}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={
                          uploadingDetailBgVideo ||
                          deletingDetailBgVideo ||
                          Boolean(assigningDetailVideoUrl)
                        }
                        onClick={() => detailBgVideoInputRef.current?.click()}
                        className="flex-1 min-w-[180px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer disabled:opacity-45 transition-colors"
                      >
                        {uploadingDetailBgVideo && <Loader2 size={13} className="animate-spin" />}
                        <span>
                          {uploadingDetailBgVideo
                            ? `Đang tải (${detailUploadPercent}%)...`
                            : '📤 Tải từ máy tính (≤ 300MB)'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={
                          uploadingDetailBgVideo ||
                          deletingDetailBgVideo ||
                          Boolean(assigningDetailVideoUrl)
                        }
                        onClick={handleOpenDetailVideoLibrary}
                        className="flex-1 min-w-[160px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/55 text-amber-100 font-extrabold text-xs cursor-pointer disabled:opacity-45 transition-colors"
                      >
                        <span>📚 Chọn từ Kho Video</span>
                      </button>

                      {detailCampaign.event_metadata?.video_url && (
                        <button
                          type="button"
                          disabled={deletingDetailBgVideo || uploadingDetailBgVideo}
                          onClick={() => void handleDetailDeleteBgVideo()}
                          className="inline-flex items-center justify-center gap-1 px-3.5 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-rose-200 font-bold text-xs cursor-pointer disabled:opacity-45 transition-colors"
                          title="Gỡ video nền riêng khỏi chiến dịch"
                        >
                          {deletingDetailBgVideo && <Loader2 size={12} className="animate-spin" />}
                          <span>🗑️ Gỡ</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Saved Social Post Copy */}
              <div className="rounded-xl bg-slate-900/70 border border-slate-800 p-4 space-y-2">
                <div className="text-xs font-extrabold text-emerald-300 uppercase tracking-wider">
                  Nội dung bài đăng đã lưu
                </div>
                <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">
                  {detailCampaign.social_post_content ||
                    detailCampaign.homepage_banner_subtext ||
                    'Không có nội dung mô tả.'}
                </p>
                {detailCampaign.hashtags && detailCampaign.hashtags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {detailCampaign.hashtags.map((tag) => (
                      <span
                        key={tag}
                        className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-[10.5px] text-cyan-300 font-mono"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Facebook / Social Publish History */}
              {detailCampaign.origin_source !== 'WEB_PROMOTION' && (
                <div className="rounded-xl bg-slate-900/70 border border-slate-800 p-4 space-y-2.5">
                  <div className="text-xs font-extrabold text-blue-300 uppercase tracking-wider">
                    Lịch sử đăng Fanpage Facebook &amp; Mạng xã hội
                  </div>
                  {loadingDetailLogs ? (
                    <div className="text-xs text-slate-400 flex items-center gap-1.5">
                      <Loader2 size={13} className="animate-spin" />
                      <span>Đang tải lịch sử chia sẻ...</span>
                    </div>
                  ) : detailSocialLogs.length === 0 ? (
                    <div className="text-xs text-slate-400">
                      Chiến dịch này chưa được đẩy lên Fanpage Facebook hoặc Webhook.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {detailSocialLogs.slice(0, 5).map((lg, idx) => (
                        <div
                          key={lg.id ?? idx}
                          className="rounded-lg bg-[#090d16] border border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-200">
                              {lg.target_channel === 'FACEBOOK_PAGE'
                                ? '📘 Fanpage Facebook'
                                : '🚀 Webhook'}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                                lg.delivery_status === 'DELIVERED'
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : lg.delivery_status === 'SCHEDULED'
                                    ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-200'
                                    : lg.delivery_status === 'FAILED'
                                      ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                                      : 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200'
                              }`}
                            >
                              {lg.delivery_status}
                            </span>
                            {lg.fb_post_url && (
                              <a
                                href={lg.fb_post_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-blue-300 hover:text-blue-200 font-bold"
                              >
                                <ExternalLink size={11} />
                                <span>Mở bài FB</span>
                              </a>
                            )}
                          </div>
                          {lg.created_at && (
                            <span className="font-mono text-[10px] text-slate-400">
                              {formatTimestampVN(lg.created_at)}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Drawer Footer Actions */}
            <div className="px-5 py-3.5 border-t border-slate-800 bg-[#0f172a] flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                {detailCampaign.origin_source !== 'WEB_PROMOTION' && onSelectCampaign && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailCampaign;
                      setDetailCampaign(null);
                      onSelectCampaign(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-white cursor-pointer"
                  >
                    <Edit3 size={13} className="text-emerald-400" />
                    <span>Mở sửa nội dung</span>
                  </button>
                )}

                {onCloneCampaign && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailCampaign;
                      setDetailCampaign(null);
                      onCloneCampaign(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/50 text-xs font-extrabold text-indigo-200 cursor-pointer"
                  >
                    <CopyPlus size={13} />
                    <span>Nhân bản chạy đợt mới</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {getFriendlyBucket(detailCampaign) === 'DRAFT' &&
                  detailCampaign.origin_source !== 'WEB_PROMOTION' &&
                  onApproveCampaign && (
                    <button
                      type="button"
                      disabled={approvingCode === detailCampaign.campaign_code}
                      onClick={() => void onApproveCampaign(detailCampaign)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer disabled:opacity-50"
                    >
                      <Power size={13} />
                      <span>Bật hiển thị ngay</span>
                    </button>
                  )}

                {(getFriendlyBucket(detailCampaign) === 'ACTIVE' ||
                  getFriendlyBucket(detailCampaign) === 'SCHEDULED') && (
                  <button
                    type="button"
                    disabled={revokingCode === detailCampaign.campaign_code}
                    onClick={() => void onRevokeCampaign(detailCampaign)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/50 text-rose-200 font-extrabold text-xs cursor-pointer disabled:opacity-50"
                  >
                    <Power size={13} />
                    <span>Tắt &amp; Gỡ khỏi Web</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reusable Video Library Picker Modal for Detail Drawer (📚 Chọn từ Kho Video) */}
      {detailLibraryModalOpen && detailCampaign && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 backdrop-blur-md p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !assigningDetailVideoUrl) {
              setDetailLibraryModalOpen(false);
            }
          }}
        >
          <div className="relative max-w-3xl w-full bg-[#0f172a] border border-amber-500/45 rounded-2xl p-5 shadow-2xl flex flex-col max-h-[90vh] space-y-4">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-800 shrink-0">
              <div>
                <h3 className="text-base font-extrabold text-white">
                  📚 Chọn Video nền từ Kho Video
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Chiến dịch: <strong className="text-emerald-300">{detailCampaign.campaign_title}</strong>
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={loadingDetailLibrary}
                  onClick={() => void loadDetailVideoLibrary()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer disabled:opacity-45"
                >
                  <RefreshCw size={12} className={loadingDetailLibrary ? 'animate-spin' : ''} />
                  <span>Làm mới</span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(assigningDetailVideoUrl)}
                  onClick={() => setDetailLibraryModalOpen(false)}
                  aria-label="Đóng Kho Video"
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto pr-1 [scrollbar-width:thin] [scrollbar-color:rgba(245,158,11,0.35)_transparent]">
              {loadingDetailLibrary ? (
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
                    Hãy tải một video nền từ máy tính trước — tệp sẽ tự lưu vào Kho để gắn lại cho
                    các chiến dịch khác trong 1 chạm.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {reusableVideos.map((file) => {
                    const src = resolveVideoSrc(file.public_url);
                    const isCurrent = detailCampaign.event_metadata?.video_url === file.public_url;
                    const isAssigning = assigningDetailVideoUrl === file.public_url;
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
                          disabled={Boolean(assigningDetailVideoUrl)}
                          onClick={() => void handleDetailAssignVideo(file)}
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

      {/* Poster Preview Lightbox */}
      {previewCampaign && previewImgSrc && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 backdrop-blur-md p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewCampaign(null);
          }}
        >
          <div className="relative max-w-2xl w-full bg-[#0f172a] border border-slate-700/80 rounded-2xl p-4 shadow-2xl flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800 shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold text-[#f8fafc] truncate">
                  Ảnh Poster — {previewCampaign.campaign_title}
                </h3>
                <p className="text-[11px] text-[#94a3b8]">
                  {previewCampaign.poster_source === 'CUSTOM_UPLOAD'
                    ? 'Ảnh tự tải lên'
                    : 'Ảnh AI thiết kế'}
                  {previewCampaign.discount_percent > 0 && previewCampaign.voucher_code
                    ? ` • Mã giảm giá: ${previewCampaign.voucher_code} (-${previewCampaign.discount_percent}%)`
                    : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={previewImgSrc}
                  download={`SPORTY_${previewCampaign.campaign_code}.${previewDownloadExt}`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs"
                >
                  <Download size={13} />
                  <span>Tải về</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewCampaign(null)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 flex items-center justify-center overflow-auto bg-[#090d16] rounded-xl p-2">
              <img
                src={previewImgSrc}
                alt={`Poster ${previewCampaign.campaign_title}`}
                className="max-h-[75vh] w-auto object-contain rounded-lg shadow-2xl"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
