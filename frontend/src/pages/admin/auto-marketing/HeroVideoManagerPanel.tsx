import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Film,
  Upload,
  Trash2,
  Loader2,
  CheckCircle2,
  Play,
  RefreshCw,
  Search,
  HardDrive,
  X,
  Sparkles,
  Globe,
  Megaphone,
  FolderOpen,
  Check,
  Volume2,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import { API_BASE_URL } from '../../../utils/apiConfig';
import { getAdminAuthHeaders } from './types';

interface HeroMediaConfig {
  enabled: boolean;
  apply_to_promotions: boolean;
  default_background_video_url: string | null;
  max_video_mb?: number;
  updated_at?: string | null;
}

interface VideoLibraryItem {
  id: string;
  scope: 'HOMEPAGE' | 'SPORT' | 'CAMPAIGN' | 'ORPHAN';
  scope_label: string;
  role: 'background' | 'trailer' | 'unknown';
  slot: string;
  public_url: string;
  filename: string;
  size_bytes: number;
  size_mb: number;
  file_exists: boolean;
  is_live?: boolean;
  updated_at?: string | null;
  campaign_code?: string;
  campaign_title?: string;
  campaign_type?: string;
  lifecycle_status?: string;
}

interface ReusableVideoFile {
  filename: string;
  public_url: string;
  size_bytes: number;
  size_mb: number;
  updated_at?: string | null;
  used_by_count: number;
  used_by_labels: string[];
}

interface CampaignOption {
  campaign_code: string;
  campaign_title: string;
  campaign_type: string;
  lifecycle_status: string;
  is_live: boolean;
  video_url?: string | null;
}

interface VideoLibraryResponse {
  max_video_mb: number;
  summary: {
    total_videos: number;
    homepage_videos: number;
    sport_videos: number;
    campaign_videos: number;
    orphan_videos: number;
    total_size_mb: number;
  };
  items: VideoLibraryItem[];
  reusable_files: ReusableVideoFile[];
  campaigns_options: CampaignOption[];
}

interface HeroVideoManagerPanelProps {
  onToast: (type: 'success' | 'error' | 'info', message: string) => void;
}

type LibraryFilterKey = 'ALL' | 'HOMEPAGE' | 'CAMPAIGN' | 'LIBRARY';

type PickerModalTarget =
  | { kind: 'default' }
  | { kind: 'campaign'; campaignCode: string; campaignTitle: string; currentUrl?: string | null };

interface PreviewModalState {
  title: string;
  subtitle: string;
  publicUrl: string;
}

function resolveMediaSrc(raw?: string | null): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  return `${API_BASE_URL}${s.startsWith('/') ? s : `/${s}`}`;
}

function formatDateShort(raw?: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function deriveReusableFilesFallback(items: VideoLibraryItem[]): ReusableVideoFile[] {
  const byUrl = new Map<string, ReusableVideoFile>();
  for (const item of items) {
    if (!item.file_exists || !item.public_url) continue;
    const existing = byUrl.get(item.public_url);
    const label =
      item.scope === 'HOMEPAGE'
        ? 'Trang chủ mặc định'
        : item.scope === 'CAMPAIGN'
          ? `Chiến dịch: ${item.campaign_title || item.campaign_code || item.scope_label}`
          : item.scope === 'SPORT'
            ? item.scope_label
            : null;
    if (!existing) {
      byUrl.set(item.public_url, {
        filename: item.filename,
        public_url: item.public_url,
        size_bytes: Number(item.size_bytes || 0),
        size_mb: Number(item.size_mb || 0),
        updated_at: item.updated_at || null,
        used_by_count: label ? 1 : 0,
        used_by_labels: label ? [label] : [],
      });
    } else if (label && !existing.used_by_labels.includes(label)) {
      existing.used_by_labels.push(label);
      existing.used_by_count = existing.used_by_labels.length;
    }
  }
  return Array.from(byUrl.values()).sort((a, b) => {
    const ta = a.updated_at ? new Date(a.updated_at).getTime() : 0;
    const tb = b.updated_at ? new Date(b.updated_at).getTime() : 0;
    return tb - ta;
  });
}

export default function HeroVideoManagerPanel({ onToast }: HeroVideoManagerPanelProps) {
  const [config, setConfig] = useState<HeroMediaConfig>({
    enabled: true,
    apply_to_promotions: true,
    default_background_video_url: null,
    max_video_mb: 300,
  });
  const [library, setLibrary] = useState<VideoLibraryResponse>({
    max_video_mb: 300,
    summary: {
      total_videos: 0,
      homepage_videos: 0,
      sport_videos: 0,
      campaign_videos: 0,
      orphan_videos: 0,
      total_size_mb: 0,
    },
    items: [],
    reusable_files: [],
    campaigns_options: [],
  });

  const [loading, setLoading] = useState(true);
  const [savingFlags, setSavingFlags] = useState(false);
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [assigningUrl, setAssigningUrl] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);

  // Filters, Preview Modal, Reusable Video Picker Modal
  const [listFilter, setListFilter] = useState<LibraryFilterKey>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [previewModal, setPreviewModal] = useState<PreviewModalState | null>(null);
  const [pickerTarget, setPickerTarget] = useState<PickerModalTarget | null>(null);

  // Quick attach campaign selector
  const [selectedCampaignCode, setSelectedCampaignCode] = useState<string>('');

  // Hidden file inputs
  const defaultBgFileRef = useRef<HTMLInputElement | null>(null);
  const quickCampaignFileRef = useRef<HTMLInputElement | null>(null);
  const rowReplaceFileRef = useRef<HTMLInputElement | null>(null);
  const replaceTargetRef = useRef<VideoLibraryItem | null>(null);

  const maxMb = config.max_video_mb || library.max_video_mb || 300;

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, libRes] = await Promise.all([
        apiClient.get('/api/ai/marketing/hero-media', { timeout: 10000 }),
        apiClient.get('/api/ai/marketing/hero-media/library', {
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        }),
      ]);

      const d = (cfgRes.data || {}) as Partial<HeroMediaConfig>;
      setConfig({
        enabled: d.enabled !== undefined ? Boolean(d.enabled) : true,
        apply_to_promotions:
          d.apply_to_promotions !== undefined ? Boolean(d.apply_to_promotions) : true,
        default_background_video_url: d.default_background_video_url || null,
        max_video_mb: Number(d.max_video_mb || 300),
        updated_at: d.updated_at || null,
      });

      const ld = (libRes.data || {}) as Partial<VideoLibraryResponse>;
      const rawItems = Array.isArray(ld.items) ? ld.items : [];
      const rawReusable = Array.isArray(ld.reusable_files)
        ? ld.reusable_files
        : deriveReusableFilesFallback(rawItems);
      const opts = Array.isArray(ld.campaigns_options) ? ld.campaigns_options : [];

      setLibrary({
        max_video_mb: Number(ld.max_video_mb || d.max_video_mb || 300),
        summary: ld.summary || {
          total_videos: rawItems.length,
          homepage_videos: 0,
          sport_videos: 0,
          campaign_videos: 0,
          orphan_videos: 0,
          total_size_mb: 0,
        },
        items: rawItems,
        reusable_files: rawReusable,
        campaigns_options: opts,
      });

      setSelectedCampaignCode((prev) => {
        if (prev && opts.some((c) => c.campaign_code === prev)) return prev;
        return opts[0]?.campaign_code || '';
      });
    } catch {
      try {
        const cfgRes = await apiClient.get('/api/ai/marketing/hero-media', { timeout: 10000 });
        const d = (cfgRes.data || {}) as Partial<HeroMediaConfig>;
        setConfig((prev) => ({
          ...prev,
          enabled: d.enabled !== undefined ? Boolean(d.enabled) : prev.enabled,
          apply_to_promotions:
            d.apply_to_promotions !== undefined
              ? Boolean(d.apply_to_promotions)
              : prev.apply_to_promotions,
          default_background_video_url: d.default_background_video_url || null,
          max_video_mb: Number(d.max_video_mb || 300),
          updated_at: d.updated_at || null,
        }));
      } catch {
        // Keep safe defaults
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    if (!previewModal && !pickerTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewModal(null);
        setPickerTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewModal, pickerTarget]);

  const handleToggleFlag = async (key: 'enabled' | 'apply_to_promotions', nextVal: boolean) => {
    setSavingFlags(true);
    try {
      const res = await apiClient.put(
        '/api/ai/marketing/hero-media/settings',
        { [key]: nextVal },
        { headers: getAdminAuthHeaders(), timeout: 10000 }
      );
      const d = (res.data || {}) as Partial<HeroMediaConfig>;
      setConfig((prev) => ({
        ...prev,
        enabled: d.enabled !== undefined ? Boolean(d.enabled) : prev.enabled,
        apply_to_promotions:
          d.apply_to_promotions !== undefined
            ? Boolean(d.apply_to_promotions)
            : prev.apply_to_promotions,
      }));
      onToast('success', 'Đã cập nhật cài đặt phát Video nền Trang chủ!');
      void fetchAll();
    } catch {
      onToast('error', 'Không thể cập nhật cài đặt video lúc này.');
    } finally {
      setSavingFlags(false);
    }
  };

  const handleUploadDefaultBackground = async (file: File | null) => {
    if (!file) return;
    if (file.size > maxMb * 1024 * 1024) {
      onToast(
        'error',
        `Video (${(file.size / 1048576).toFixed(1)}MB) vượt quá giới hạn ${maxMb}MB. Vui lòng chọn tệp nhẹ hơn.`
      );
      return;
    }
    setUploadingKey('hero:default_background');
    setUploadProgress(0);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('slot', 'default_background');
      const res = await apiClient.post('/api/ai/marketing/hero-media/upload', fd, {
        headers: {
          ...getAdminAuthHeaders(),
          'Content-Type': 'multipart/form-data',
        },
        timeout: 600000,
        onUploadProgress: (evt) => {
          if (evt.total && evt.total > 0) {
            setUploadProgress(Math.min(99, Math.round((evt.loaded * 100) / evt.total)));
          }
        },
      });
      setUploadProgress(100);
      const d = (res.data || {}) as { uploaded?: { size_mb?: number } };
      onToast(
        'success',
        `🎬 Đã tải Video nền mặc định (${d.uploaded?.size_mb ?? (file.size / 1048576).toFixed(1)} MB) — Trang chủ đã sẵn sàng phát ngay!`
      );
      await fetchAll();
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          `Tải video thất bại. Chỉ hỗ trợ tệp .mp4, .webm hoặc .mov (tối đa ${maxMb}MB).`
      );
    } finally {
      setUploadingKey(null);
      setUploadProgress(0);
      if (defaultBgFileRef.current) defaultBgFileRef.current.value = '';
      if (rowReplaceFileRef.current) rowReplaceFileRef.current.value = '';
    }
  };

  const handleUploadCampaignBackground = async (
    campaignCode: string,
    file: File | null,
    keyTag: string
  ) => {
    if (!campaignCode || !file) return;
    if (file.size > maxMb * 1024 * 1024) {
      onToast(
        'error',
        `Video (${(file.size / 1048576).toFixed(1)}MB) vượt quá giới hạn ${maxMb}MB. Vui lòng chọn tệp nhẹ hơn.`
      );
      return;
    }
    setUploadingKey(keyTag);
    setUploadProgress(0);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('video_slot', 'background');
      const res = await apiClient.post(
        `/api/ai/marketing/campaigns/${encodeURIComponent(campaignCode)}/upload-video`,
        fd,
        {
          headers: {
            ...getAdminAuthHeaders(),
            'Content-Type': 'multipart/form-data',
          },
          timeout: 600000,
          onUploadProgress: (evt) => {
            if (evt.total && evt.total > 0) {
              setUploadProgress(Math.min(99, Math.round((evt.loaded * 100) / evt.total)));
            }
          },
        }
      );
      setUploadProgress(100);
      const d = (res.data || {}) as { uploaded?: { size_mb?: number }; synced_live?: boolean };
      const sz = d.uploaded?.size_mb ?? (file.size / 1048576).toFixed(1);
      onToast(
        'success',
        `🎬 Đã gắn Video nền (${sz} MB) cho chiến dịch ${campaignCode}${d.synced_live ? ' & cập nhật Trang chủ ngay!' : '!'}`
      );
      await fetchAll();
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          `Tải video chiến dịch thất bại (hỗ trợ .mp4 / .webm / .mov ≤ ${maxMb}MB).`
      );
    } finally {
      setUploadingKey(null);
      setUploadProgress(0);
      if (quickCampaignFileRef.current) quickCampaignFileRef.current.value = '';
      if (rowReplaceFileRef.current) rowReplaceFileRef.current.value = '';
    }
  };

  const handleAssignFromLibrary = async (videoUrl: string) => {
    if (!pickerTarget || !videoUrl) return;
    setAssigningUrl(videoUrl);
    try {
      if (pickerTarget.kind === 'default') {
        await apiClient.post(
          '/api/ai/marketing/hero-media/assign-default',
          { video_url: videoUrl },
          { headers: getAdminAuthHeaders(), timeout: 15000 }
        );
        onToast('success', '🎬 Đã chọn Video nền mặc định Trang chủ từ Kho Video!');
      } else {
        const res = await apiClient.post(
          `/api/ai/marketing/campaigns/${encodeURIComponent(pickerTarget.campaignCode)}/assign-video`,
          { video_url: videoUrl, video_slot: 'background' },
          { headers: getAdminAuthHeaders(), timeout: 20000 }
        );
        const d = (res.data || {}) as { synced_live?: boolean };
        onToast(
          'success',
          `🎬 Đã gắn video từ Kho cho "${pickerTarget.campaignTitle}"${d.synced_live ? ' & đồng bộ Trang chủ ngay!' : '!'}`
        );
      }
      setPickerTarget(null);
      await fetchAll();
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          'Không thể gắn video từ Kho lúc này.'
      );
    } finally {
      setAssigningUrl(null);
    }
  };

  const handleDeleteDefaultBackground = async () => {
    setDeletingKey('hero:default_background');
    try {
      await apiClient.delete('/api/ai/marketing/hero-media/video', {
        params: { slot: 'default_background' },
        headers: getAdminAuthHeaders(),
        timeout: 15000,
      });
      onToast('success', 'Đã gỡ Video nền mặc định khỏi Trang chủ.');
      await fetchAll();
    } catch {
      onToast('error', 'Không thể gỡ video mặc định lúc này.');
    } finally {
      setDeletingKey(null);
    }
  };

  const handleDeleteUsageItem = async (item: VideoLibraryItem) => {
    setDeletingKey(item.id);
    try {
      if (item.scope === 'HOMEPAGE' || item.scope === 'SPORT') {
        await apiClient.delete('/api/ai/marketing/hero-media/video', {
          params: { slot: item.slot },
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        });
        onToast('success', `Đã gỡ video khỏi "${item.scope_label}".`);
      } else if (item.scope === 'CAMPAIGN' && item.campaign_code) {
        await apiClient.delete(
          `/api/ai/marketing/campaigns/${encodeURIComponent(item.campaign_code)}/video`,
          {
            params: { video_slot: item.slot === 'trailer' ? 'trailer' : 'background' },
            headers: getAdminAuthHeaders(),
            timeout: 15000,
          }
        );
        onToast('success', `Đã gỡ video nền khỏi chiến dịch ${item.campaign_code}.`);
      } else if (item.scope === 'ORPHAN') {
        await apiClient.delete('/api/ai/marketing/hero-media/library-file', {
          params: { filename: item.filename },
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        });
        onToast('success', `Đã xóa vĩnh viễn tệp "${item.filename}" khỏi ổ đĩa.`);
      }
      if (previewModal?.publicUrl === item.public_url) setPreviewModal(null);
      await fetchAll();
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail || e?.response?.data?.message || 'Không thể gỡ/xóa video lúc này.'
      );
    } finally {
      setDeletingKey(null);
    }
  };

  const handleDeleteLibraryFile = async (file: ReusableVideoFile) => {
    if (file.used_by_count > 0) {
      onToast(
        'info',
        `Tệp "${file.filename}" đang được gắn ở ${file.used_by_count} vị trí. Hãy gỡ khỏi Trang chủ/Chiến dịch trước khi xóa tệp.`
      );
      return;
    }
    setDeletingKey(`file:${file.filename}`);
    try {
      await apiClient.delete('/api/ai/marketing/hero-media/library-file', {
        params: { filename: file.filename },
        headers: getAdminAuthHeaders(),
        timeout: 15000,
      });
      if (previewModal?.publicUrl === file.public_url) setPreviewModal(null);
      onToast('success', `Đã xóa tệp "${file.filename}" khỏi Kho Video.`);
      await fetchAll();
    } catch (err) {
      const e = err as { response?: { data?: { detail?: string; message?: string } } };
      onToast(
        'error',
        e?.response?.data?.detail ||
          e?.response?.data?.message ||
          'Không thể xóa tệp vì đang được sử dụng.'
      );
    } finally {
      setDeletingKey(null);
    }
  };

  // Clean background-focused usage rows (exclude legacy SPORT & trailer clutter)
  const cleanUsageItems = useMemo(() => {
    return library.items.filter((item) => {
      if (item.scope === 'SPORT') return false;
      if (item.role === 'trailer') return false;
      return true;
    });
  }, [library.items]);

  const homepageCount = useMemo(
    () => cleanUsageItems.filter((i) => i.scope === 'HOMEPAGE').length,
    [cleanUsageItems]
  );
  const campaignBgCount = useMemo(
    () => cleanUsageItems.filter((i) => i.scope === 'CAMPAIGN').length,
    [cleanUsageItems]
  );
  const liveCampaignBgCount = useMemo(
    () => cleanUsageItems.filter((i) => i.scope === 'CAMPAIGN' && i.is_live).length,
    [cleanUsageItems]
  );

  const filteredUsageItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cleanUsageItems.filter((item) => {
      if (listFilter === 'HOMEPAGE' && item.scope !== 'HOMEPAGE') return false;
      if (listFilter === 'CAMPAIGN' && item.scope !== 'CAMPAIGN') return false;
      if (q) {
        const hay = [item.scope_label, item.campaign_title, item.campaign_code, item.filename]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [cleanUsageItems, listFilter, searchQuery]);

  const filteredReusableFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return library.reusable_files;
    return library.reusable_files.filter((f) => {
      const hay = [f.filename, ...f.used_by_labels].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [library.reusable_files, searchQuery]);

  const selectedCampaignObj = useMemo(
    () => library.campaigns_options.find((c) => c.campaign_code === selectedCampaignCode) || null,
    [library.campaigns_options, selectedCampaignCode]
  );

  const bgSrc = resolveMediaSrc(config.default_background_video_url);
  const defaultBgFileMeta = useMemo(
    () =>
      library.reusable_files.find((f) => f.public_url === config.default_background_video_url) ||
      null,
    [library.reusable_files, config.default_background_video_url]
  );

  const isUploadingAny = uploadingKey !== null;
  const totalUniqueFiles = library.reusable_files.length;
  const totalSizeMb = useMemo(() => {
    if (library.reusable_files.length > 0) {
      return library.reusable_files.reduce((sum, f) => sum + Number(f.size_mb || 0), 0);
    }
    return Number(library.summary.total_size_mb || 0);
  }, [library.reusable_files, library.summary.total_size_mb]);

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      {/* Live Upload Progress Banner */}
      {isUploadingAny && (
        <div className="rounded-2xl bg-emerald-950/75 border border-emerald-500/55 p-4 space-y-2 shadow-xl">
          <div className="flex items-center justify-between text-xs font-extrabold text-emerald-200">
            <span className="inline-flex items-center gap-2">
              <Loader2 size={15} className="animate-spin text-emerald-400" />
              <span>Đang tải tệp video lên máy chủ (streaming an toàn tới {maxMb}MB)...</span>
            </span>
            <span className="font-mono text-emerald-300">{uploadProgress}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-slate-900 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-emerald-400 to-cyan-400 transition-all duration-200"
              style={{ width: `${Math.max(4, uploadProgress)}%` }}
            />
          </div>
        </div>
      )}

      {/* ====================================================================
          SECTION 1: ONE ULTRA-CLEAR "VIDEO NỀN MẶC ĐỊNH TRANG CHỦ" PANEL
         ==================================================================== */}
      <section className="bg-[#0f172a]/85 backdrop-blur-md border border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xl space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 shrink-0">
              <Film size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-[#f8fafc] leading-snug">
                🎬 Video Nền Mặc Định Trang Chủ
              </h2>
              <p className="text-[11.5px] text-[#94a3b8]">
                Hỗ trợ tệp <strong className="text-slate-200">.mp4 / .webm / .mov</strong> tối đa{' '}
                <strong className="text-emerald-300">{maxMb}MB</strong> — lưu cục bộ, phát mượt không link ngoài.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchAll()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer self-start sm:self-auto"
          >
            <RefreshCw
              size={13}
              className={loading ? 'animate-spin text-emerald-400' : 'text-emerald-400'}
            />
            <span>Làm mới</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          {/* Left: 16:9 Live Preview */}
          <div className="lg:col-span-6 space-y-2">
            <div className="relative rounded-2xl overflow-hidden border border-slate-800 bg-slate-950 aspect-video flex items-center justify-center shadow-inner">
              {bgSrc ? (
                <>
                  <video
                    key={bgSrc}
                    src={bgSrc}
                    muted
                    loop
                    autoPlay
                    playsInline
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute top-3 left-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-950/80 backdrop-blur-md border border-emerald-400/45 text-[10.5px] font-extrabold text-emerald-300">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span>{config.enabled ? 'Đang phát nền Trang chủ' : 'Đang tạm tắt phát'}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewModal({
                        title: 'Video Nền Mặc Định Trang Chủ',
                        subtitle: defaultBgFileMeta
                          ? `${defaultBgFileMeta.filename} • ${defaultBgFileMeta.size_mb.toFixed(2)} MB`
                          : config.default_background_video_url || '',
                        publicUrl: config.default_background_video_url || '',
                      })
                    }
                    className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950/80 hover:bg-slate-900 backdrop-blur-md border border-white/15 text-[11px] font-bold text-white cursor-pointer"
                  >
                    <Volume2 size={12} className="text-amber-300" />
                    <span>Xem kèm tiếng</span>
                  </button>
                </>
              ) : (
                <div className="text-center p-6 space-y-2 text-slate-400">
                  <Film size={32} className="mx-auto opacity-45" />
                  <p className="text-xs font-bold text-slate-300">Chưa có Video nền mặc định</p>
                  <p className="text-[11px] text-slate-500">
                    Trang chủ hiện đang hiển thị ảnh sân thể thao tĩnh với hiệu ứng thu phóng mượt.
                  </p>
                </div>
              )}
            </div>

            {defaultBgFileMeta && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 px-1">
                <span className="font-mono truncate">{defaultBgFileMeta.filename}</span>
                <span className="font-mono font-bold text-cyan-300 shrink-0">
                  {defaultBgFileMeta.size_mb.toFixed(2)} MB
                </span>
              </div>
            )}
          </div>

          {/* Right: 1-Sentence Explanation + 2 Switches + 3 Clean Action Buttons */}
          <div className="lg:col-span-6 space-y-4">
            <p className="text-xs sm:text-[13px] text-slate-200 leading-relaxed">
              Chạy nền toàn màn hình cho Slide Thương hiệu và tự động làm nền dự phòng khi một chiến dịch chưa gắn video riêng — khách có thể tự bật tiếng trực tiếp trên Trang chủ.
            </p>

            {/* 2 Simple Switches */}
            <div className="space-y-2.5">
              <label className="flex items-start gap-3 p-3 rounded-xl bg-[#090d16]/85 border border-slate-800 hover:border-slate-700 cursor-pointer transition-colors">
                <input
                  type="checkbox"
                  checked={config.enabled}
                  disabled={savingFlags}
                  onChange={(e) => void handleToggleFlag('enabled', e.target.checked)}
                  className="mt-0.5 accent-emerald-500 w-4 h-4 cursor-pointer shrink-0"
                />
                <div className="text-xs">
                  <div className="font-extrabold text-white">Bật phát Video nền trên Trang chủ</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    Tắt công tắc này nếu bạn muốn toàn bộ Trang chủ chỉ hiện ảnh sân thể thao tĩnh.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-3 p-3 rounded-xl bg-[#090d16]/85 border border-slate-800 hover:border-slate-700 cursor-pointer transition-colors">
                <input
                  type="checkbox"
                  checked={config.apply_to_promotions}
                  disabled={savingFlags}
                  onChange={(e) => void handleToggleFlag('apply_to_promotions', e.target.checked)}
                  className="mt-0.5 accent-cyan-500 w-4 h-4 cursor-pointer shrink-0"
                />
                <div className="text-xs">
                  <div className="font-extrabold text-white">
                    Dùng làm nền dự phòng cho Slide chiến dịch chưa có video riêng
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    Khi chiến dịch đã gắn video riêng, Trang chủ sẽ luôn ưu tiên video riêng của chiến dịch đó.
                  </div>
                </div>
              </label>
            </div>

            {/* 3 Clean Action Buttons */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                ref={defaultBgFileRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
                className="hidden"
                onChange={(e) => void handleUploadDefaultBackground(e.target.files?.[0] || null)}
              />

              <button
                type="button"
                disabled={isUploadingAny || deletingKey !== null || assigningUrl !== null}
                onClick={() => defaultBgFileRef.current?.click()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-black text-xs cursor-pointer disabled:opacity-50 shadow-[0_0_18px_rgba(16,185,129,0.28)]"
              >
                {uploadingKey === 'hero:default_background' ? (
                  <Loader2 size={14} className="animate-spin text-slate-950" />
                ) : (
                  <Upload size={14} className="text-slate-950" />
                )}
                <span className="text-slate-950">
                  {uploadingKey === 'hero:default_background'
                    ? `Đang tải (${uploadProgress}%)...`
                    : `📤 Tải video mới từ máy (≤ ${maxMb}MB)`}
                </span>
              </button>

              <button
                type="button"
                disabled={isUploadingAny || deletingKey !== null || assigningUrl !== null}
                onClick={() => setPickerTarget({ kind: 'default' })}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/50 text-cyan-100 font-extrabold text-xs cursor-pointer disabled:opacity-50"
              >
                <FolderOpen size={14} className="text-cyan-300" />
                <span>📚 Chọn từ Kho Video</span>
                {totalUniqueFiles > 0 && (
                  <span className="px-1.5 py-0.5 rounded-md bg-cyan-400/20 font-mono text-[10px] text-cyan-200">
                    {totalUniqueFiles}
                  </span>
                )}
              </button>

              {bgSrc && (
                <button
                  type="button"
                  disabled={deletingKey !== null || isUploadingAny}
                  onClick={() => void handleDeleteDefaultBackground()}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-rose-200 font-bold text-xs cursor-pointer disabled:opacity-50"
                >
                  {deletingKey === 'hero:default_background' ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Trash2 size={13} />
                  )}
                  <span>🗑️ Gỡ</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ====================================================================
          SECTION 2: 📋 KHO DANH SÁCH TOÀN BỘ VIDEO NỀN — TRANG CHỦ & CHIẾN DỊCH
         ==================================================================== */}
      <section className="bg-[#0f172a]/85 backdrop-blur-md border border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xl space-y-4">
        <input
          ref={quickCampaignFileRef}
          type="file"
          accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0] || null;
            if (f && selectedCampaignCode) {
              void handleUploadCampaignBackground(
                selectedCampaignCode,
                f,
                `quick:${selectedCampaignCode}`
              );
            }
          }}
        />
        <input
          ref={rowReplaceFileRef}
          type="file"
          accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0] || null;
            const target = replaceTargetRef.current;
            if (!f || !target) return;
            if (target.scope === 'HOMEPAGE') {
              void handleUploadDefaultBackground(f);
            } else if (target.scope === 'CAMPAIGN' && target.campaign_code) {
              void handleUploadCampaignBackground(
                target.campaign_code,
                f,
                `replace:${target.id}`
              );
            }
          }}
        />

        {/* Header + Storage KPIs */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3.5 border-b border-slate-800/80">
          <div className="space-y-1">
            <h3 className="text-base font-extrabold text-white flex items-center gap-2">
              <HardDrive size={17} className="text-cyan-400 shrink-0" />
              <span>📋 Kho Danh Sách Toàn Bộ Video Nền — Trang Chủ &amp; Chiến Dịch</span>
            </h3>
            <p className="text-xs text-[#94a3b8]">
              Quản lý tập trung mọi tệp video nền đã tải lên máy chủ, tái sử dụng nhanh cho nhiều chiến dịch mà không cần tải lại.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-lg bg-[#090d16] border border-slate-800 font-bold text-slate-200">
              Tổng số tệp: <strong className="text-white font-mono">{totalUniqueFiles}</strong>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-[#090d16] border border-emerald-500/35 font-bold text-emerald-200">
              Đang chạy chiến dịch:{' '}
              <strong className="text-emerald-300 font-mono">{liveCampaignBgCount}</strong>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-[#090d16] border border-cyan-500/35 font-bold text-cyan-200">
              Dung lượng:{' '}
              <strong className="text-cyan-300 font-mono">{totalSizeMb.toFixed(1)} MB</strong>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-[#090d16] border border-amber-500/35 font-bold text-amber-200">
              Giới hạn <strong className="text-amber-300 font-mono">{maxMb}MB/tệp</strong>
            </span>
          </div>
        </div>

        {/* Simplified Quick Attach Bar for Campaigns */}
        {library.campaigns_options.length > 0 && (
          <div className="rounded-xl bg-[#090d16]/90 border border-amber-500/30 p-3.5 flex flex-col lg:flex-row lg:items-center gap-2.5">
            <div className="flex items-center gap-2 text-xs font-extrabold text-amber-200 shrink-0">
              <Sparkles size={14} className="text-amber-400 shrink-0" />
              <span>Gắn nhanh Video nền cho chiến dịch:</span>
            </div>

            <div className="flex-1 flex flex-wrap sm:flex-nowrap items-center gap-2 min-w-0">
              <select
                value={selectedCampaignCode}
                onChange={(e) => setSelectedCampaignCode(e.target.value)}
                className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs font-semibold text-white outline-none focus:border-amber-400"
              >
                {library.campaigns_options.map((c) => (
                  <option key={c.campaign_code} value={c.campaign_code}>
                    {c.is_live ? '🟢 [Đang chạy] ' : '📝 '}
                    {c.campaign_title} ({c.campaign_code})
                    {c.video_url ? ' — 🎬 Đã có video' : ''}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={!selectedCampaignCode || isUploadingAny || assigningUrl !== null}
                onClick={() => quickCampaignFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11.5px] font-black whitespace-nowrap cursor-pointer disabled:opacity-45"
              >
                <Upload size={13} className="text-slate-950" />
                <span className="text-slate-950">📤 Tải video mới từ máy</span>
              </button>

              <button
                type="button"
                disabled={!selectedCampaignCode || isUploadingAny || assigningUrl !== null}
                onClick={() => {
                  if (!selectedCampaignObj) return;
                  setPickerTarget({
                    kind: 'campaign',
                    campaignCode: selectedCampaignObj.campaign_code,
                    campaignTitle: selectedCampaignObj.campaign_title,
                    currentUrl: selectedCampaignObj.video_url || null,
                  });
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-cyan-100 text-[11.5px] font-extrabold whitespace-nowrap cursor-pointer disabled:opacity-45"
              >
                <FolderOpen size={13} className="text-cyan-300" />
                <span>📚 Gắn từ Kho Video</span>
              </button>
            </div>
          </div>
        )}

        {/* 4 Clean Filter Pills + Search */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: `Tất cả (${cleanUsageItems.length})` },
                { id: 'HOMEPAGE', label: `Trang chủ mặc định (${homepageCount})` },
                { id: 'CAMPAIGN', label: `Video chiến dịch (${campaignBgCount})` },
                { id: 'LIBRARY', label: `Tệp sẵn trong Kho (${totalUniqueFiles})` },
              ] as Array<{ id: LibraryFilterKey; label: string }>
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setListFilter(f.id)}
                className={`px-3 py-1.5 rounded-lg text-[11.5px] font-bold border transition-colors cursor-pointer ${
                  listFilter === f.id
                    ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-100'
                    : 'bg-[#090d16] border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm tên chiến dịch hoặc tệp video..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#090d16] border border-slate-800 text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-500/60"
            />
          </div>
        </div>

        {/* Table View: Reusable Library Files Mode vs Unified Assignments Mode */}
        <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#090d16]/80">
          {listFilter === 'LIBRARY' ? (
            <table className="w-full text-left border-collapse min-w-[780px]">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-extrabold uppercase tracking-wider text-slate-400 bg-slate-950/70">
                  <th className="py-2.5 px-3.5">Tệp trong Kho Video</th>
                  <th className="py-2.5 px-3">Trạng thái sử dụng</th>
                  <th className="py-2.5 px-3 text-right">Dung lượng</th>
                  <th className="py-2.5 px-3.5 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/75 text-xs">
                {loading && filteredReusableFiles.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-400">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 size={14} className="animate-spin text-emerald-400" />
                        <span>Đang tải Kho Video...</span>
                      </span>
                    </td>
                  </tr>
                ) : filteredReusableFiles.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-400">
                      Chưa có tệp video nào trong Kho. Hãy tải video từ máy tính ở khung phía trên!
                    </td>
                  </tr>
                ) : (
                  filteredReusableFiles.map((file) => {
                    const isDeleting = deletingKey === `file:${file.filename}`;
                    const isInUse = file.used_by_count > 0;
                    return (
                      <tr key={file.filename} className="hover:bg-slate-900/60 transition-colors">
                        <td className="py-3 px-3.5 align-middle">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/35 text-[10px] font-extrabold text-cyan-200">
                                <FolderOpen size={10} />
                                <span>Kho sẵn dùng</span>
                              </span>
                              <span className="font-mono font-bold text-white truncate max-w-[360px]">
                                {file.filename}
                              </span>
                            </div>
                            <div className="text-[10.5px] text-slate-400">
                              Cập nhật: {formatDateShort(file.updated_at)}
                            </div>
                          </div>
                        </td>

                        <td className="py-3 px-3 align-middle">
                          {isInUse ? (
                            <div className="space-y-1">
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-emerald-300">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                                <span>Đang gắn ({file.used_by_count} vị trí)</span>
                              </span>
                              <div className="flex flex-wrap gap-1">
                                {file.used_by_labels.slice(0, 3).map((lbl) => (
                                  <span
                                    key={lbl}
                                    className="px-1.5 py-0.5 rounded bg-slate-800/90 border border-slate-700 text-[10px] text-slate-200 truncate max-w-[200px]"
                                  >
                                    {lbl}
                                  </span>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[11px] font-semibold text-slate-400">
                              Chưa gắn (Có thể gắn ngay hoặc xóa tệp)
                            </span>
                          )}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap text-right align-middle">
                          <span className="font-mono font-extrabold text-cyan-200">
                            {file.size_mb.toFixed(2)} MB
                          </span>
                        </td>

                        <td className="py-3 px-3.5 whitespace-nowrap text-right align-middle">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewModal({
                                  title: file.filename,
                                  subtitle: `${file.size_mb.toFixed(2)} MB • ${formatDateShort(file.updated_at)}`,
                                  publicUrl: file.public_url,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-bold text-white cursor-pointer"
                            >
                              <Play size={11} className="text-amber-300 fill-current" />
                              <span>Xem thử</span>
                            </button>

                            <button
                              type="button"
                              disabled={isInUse || deletingKey !== null || isUploadingAny}
                              title={
                                isInUse
                                  ? 'Tệp đang được gắn — hãy gỡ khỏi Trang chủ/Chiến dịch trước khi xóa'
                                  : 'Xóa vĩnh viễn tệp này khỏi Kho Video'
                              }
                              onClick={() => void handleDeleteLibraryFile(file)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-[11px] font-bold text-rose-200 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              {isDeleting ? (
                                <Loader2 size={11} className="animate-spin" />
                              ) : (
                                <Trash2 size={11} />
                              )}
                              <span>Xóa</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left border-collapse min-w-[820px]">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-extrabold uppercase tracking-wider text-slate-400 bg-slate-950/70">
                  <th className="py-2.5 px-3.5">Phạm vi áp dụng &amp; Tên tệp</th>
                  <th className="py-2.5 px-3">Trạng thái</th>
                  <th className="py-2.5 px-3 text-right">Dung lượng</th>
                  <th className="py-2.5 px-3.5 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/75 text-xs">
                {loading && filteredUsageItems.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-400">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 size={14} className="animate-spin text-emerald-400" />
                        <span>Đang tải danh sách video nền...</span>
                      </span>
                    </td>
                  </tr>
                ) : filteredUsageItems.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-400">
                      Chưa có video nền nào khớp bộ lọc hiện tại. Hãy tải video từ máy tính hoặc chọn từ Kho Video ở phía trên.
                    </td>
                  </tr>
                ) : (
                  filteredUsageItems.map((item) => {
                    const isDeleting = deletingKey === item.id;
                    const isReplacing =
                      uploadingKey === `replace:${item.id}` ||
                      (item.scope === 'HOMEPAGE' && uploadingKey === 'hero:default_background');
                    return (
                      <tr key={item.id} className="hover:bg-slate-900/60 transition-colors">
                        {/* 1. Scope & Filename */}
                        <td className="py-3 px-3.5 align-middle">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {item.scope === 'HOMEPAGE' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-extrabold text-emerald-300">
                                  <Globe size={10} />
                                  <span>Trang chủ</span>
                                </span>
                              )}
                              {item.scope === 'CAMPAIGN' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/40 text-[10px] font-extrabold text-amber-200">
                                  <Megaphone size={10} />
                                  <span>Chiến dịch</span>
                                </span>
                              )}
                              {item.scope === 'ORPHAN' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/35 text-[10px] font-bold text-cyan-200">
                                  <FolderOpen size={10} />
                                  <span>Kho sẵn dùng</span>
                                </span>
                              )}

                              <span className="font-bold text-white truncate max-w-[320px]">
                                {item.scope === 'HOMEPAGE'
                                  ? 'Video nền mặc định Trang chủ'
                                  : item.scope === 'CAMPAIGN'
                                    ? `Chiến dịch: ${item.campaign_title || item.scope_label}`
                                    : item.filename}
                              </span>
                              {item.campaign_code && (
                                <span className="font-mono text-[10px] text-slate-400">
                                  ({item.campaign_code})
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[10.5px] text-slate-400 truncate max-w-[440px]">
                              {item.filename} • {formatDateShort(item.updated_at)}
                            </div>
                          </div>
                        </td>

                        {/* 2. Status */}
                        <td className="py-3 px-3 whitespace-nowrap align-middle">
                          {!item.file_exists ? (
                            <span className="text-[11px] font-bold text-rose-400">Thiếu tệp đĩa</span>
                          ) : item.is_live ? (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-emerald-300">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                              <span>Đang phát Web</span>
                            </span>
                          ) : item.scope === 'ORPHAN' ? (
                            <span className="text-[11px] font-semibold text-slate-400">Chưa gắn</span>
                          ) : (
                            <span className="text-[11px] font-semibold text-amber-300/90">Bản nháp</span>
                          )}
                        </td>

                        {/* 3. Size */}
                        <td className="py-3 px-3 whitespace-nowrap text-right align-middle">
                          <span className="font-mono font-extrabold text-cyan-200">
                            {item.size_mb.toFixed(2)} MB
                          </span>
                        </td>

                        {/* 4. Actions */}
                        <td className="py-3 px-3.5 whitespace-nowrap text-right align-middle">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={!item.file_exists}
                              onClick={() =>
                                setPreviewModal({
                                  title:
                                    item.scope === 'HOMEPAGE'
                                      ? 'Video nền mặc định Trang chủ'
                                      : item.scope === 'CAMPAIGN'
                                        ? `Chiến dịch: ${item.campaign_title || item.scope_label}`
                                        : item.filename,
                                  subtitle: `${item.filename} • ${item.size_mb.toFixed(2)} MB`,
                                  publicUrl: item.public_url,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-bold text-white cursor-pointer disabled:opacity-40"
                            >
                              <Play size={11} className="text-amber-300 fill-current" />
                              <span>Xem thử</span>
                            </button>

                            {item.scope !== 'ORPHAN' && (
                              <button
                                type="button"
                                disabled={isUploadingAny || deletingKey !== null}
                                onClick={() => {
                                  replaceTargetRef.current = item;
                                  rowReplaceFileRef.current?.click();
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/45 text-[11px] font-bold text-cyan-200 cursor-pointer disabled:opacity-40"
                              >
                                {isReplacing ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Upload size={11} />
                                )}
                                <span>Đổi tệp</span>
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={deletingKey !== null || isUploadingAny}
                              onClick={() => void handleDeleteUsageItem(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-[11px] font-bold text-rose-200 cursor-pointer disabled:opacity-40"
                            >
                              {isDeleting ? (
                                <Loader2 size={11} className="animate-spin" />
                              ) : (
                                <Trash2 size={11} />
                              )}
                              <span>{item.scope === 'ORPHAN' ? 'Xóa' : 'Gỡ'}</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* ====================================================================
          REUSABLE VIDEO LIBRARY PICKER MODAL ("📚 Chọn từ Kho Video")
         ==================================================================== */}
      {pickerTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4"
          onClick={() => setPickerTarget(null)}
        >
          <div
            className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl overflow-hidden bg-[#0f172a] border border-slate-700 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2 truncate">
                  <FolderOpen size={17} className="text-cyan-400 shrink-0" />
                  <span>
                    {pickerTarget.kind === 'default'
                      ? 'Chọn Video Nền Mặc Định Trang Chủ từ Kho'
                      : `Chọn Video Nền cho "${pickerTarget.campaignTitle}"`}
                  </span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Chọn 1 tệp đã tải sẵn trong Kho để gắn ngay lập tức — không cần tải lại từ máy tính.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickerTarget(null)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer shrink-0"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1">
              {library.reusable_files.length === 0 ? (
                <div className="py-12 text-center space-y-3">
                  <Film size={34} className="mx-auto text-slate-600" />
                  <p className="text-sm font-bold text-slate-300">Kho Video hiện đang trống</p>
                  <p className="text-xs text-slate-400">
                    Hãy tải video đầu tiên từ máy tính của bạn — tệp sẽ tự động lưu vào Kho để tái sử dụng cho mọi chiến dịch.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const target = pickerTarget;
                      setPickerTarget(null);
                      if (target.kind === 'default') {
                        defaultBgFileRef.current?.click();
                      } else {
                        quickCampaignFileRef.current?.click();
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer"
                  >
                    <Upload size={14} />
                    <span>Tải video từ máy tính ngay</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {library.reusable_files.map((file) => {
                    const currentTargetUrl =
                      pickerTarget.kind === 'default'
                        ? config.default_background_video_url
                        : pickerTarget.currentUrl;
                    const isAlreadySelected = currentTargetUrl === file.public_url;
                    const isAssigning = assigningUrl === file.public_url;
                    const src = resolveMediaSrc(file.public_url);

                    return (
                      <div
                        key={file.filename}
                        className={`rounded-xl border overflow-hidden flex flex-col justify-between transition-all ${
                          isAlreadySelected
                            ? 'bg-emerald-500/[0.08] border-emerald-400/70'
                            : 'bg-[#090d16]/90 border-slate-800 hover:border-cyan-400/55'
                        }`}
                      >
                        <div>
                          <div className="relative aspect-video bg-slate-950 overflow-hidden">
                            {src ? (
                              <video
                                src={src}
                                muted
                                loop
                                playsInline
                                onMouseEnter={(e) => {
                                  void e.currentTarget.play().catch(() => {});
                                }}
                                onMouseLeave={(e) => {
                                  e.currentTarget.pause();
                                }}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-slate-600">
                                <Film size={24} />
                              </div>
                            )}
                            <span className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-slate-950/80 backdrop-blur text-[10px] font-mono font-bold text-cyan-200 border border-white/10">
                              {file.size_mb.toFixed(1)} MB
                            </span>
                            {isAlreadySelected && (
                              <span className="absolute top-2 left-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/90 text-slate-950 text-[10px] font-black">
                                <CheckCircle2 size={10} />
                                <span>Đang dùng</span>
                              </span>
                            )}
                          </div>

                          <div className="p-3 space-y-1.5">
                            <div
                              className="font-mono text-[11px] font-bold text-white truncate"
                              title={file.filename}
                            >
                              {file.filename}
                            </div>
                            <div className="text-[10.5px] text-slate-400">
                              {file.used_by_count > 0
                                ? `Đang gắn ở ${file.used_by_count} vị trí: ${file.used_by_labels.slice(0, 2).join(', ')}`
                                : 'Chưa gắn — sẵn sàng sử dụng'}
                            </div>
                          </div>
                        </div>

                        <div className="px-3 pb-3 pt-1 flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewModal({
                                title: file.filename,
                                subtitle: `${file.size_mb.toFixed(2)} MB • ${formatDateShort(file.updated_at)}`,
                                publicUrl: file.public_url,
                              })
                            }
                            className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-amber-300 cursor-pointer"
                            title="Xem thử kèm tiếng"
                          >
                            <Play size={12} className="fill-current" />
                          </button>

                          <button
                            type="button"
                            disabled={assigningUrl !== null || isAlreadySelected}
                            onClick={() => void handleAssignFromLibrary(file.public_url)}
                            className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-extrabold cursor-pointer disabled:opacity-50 transition-colors ${
                              isAlreadySelected
                                ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 cursor-default'
                                : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black'
                            }`}
                          >
                            {isAssigning ? (
                              <>
                                <Loader2 size={13} className="animate-spin" />
                                <span>Đang gắn...</span>
                              </>
                            ) : isAlreadySelected ? (
                              <>
                                <Check size={13} />
                                <span>Đang áp dụng</span>
                              </>
                            ) : (
                              <>
                                <Check size={13} />
                                <span>Chọn video này</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          INLINE VIDEO PREVIEW LIGHTBOX MODAL (WITH SOUND CONTROLS)
         ==================================================================== */}
      {previewModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-4"
          onClick={() => setPreviewModal(null)}
        >
          <div
            className="w-full max-w-3xl rounded-2xl overflow-hidden bg-slate-950 border border-slate-700 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-white truncate">
                  {previewModal.title}
                </div>
                <div className="font-mono text-[11px] text-slate-400 truncate">
                  {previewModal.subtitle}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            <div className="bg-black aspect-video">
              <video
                key={previewModal.publicUrl}
                src={resolveMediaSrc(previewModal.publicUrl) || undefined}
                controls
                autoPlay
                playsInline
                className="w-full h-full object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
