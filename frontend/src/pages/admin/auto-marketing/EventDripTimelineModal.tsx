import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  Rocket,
  CalendarClock,
  CheckCircle2,
  Loader2,
  Edit3,
  Save,
  Sparkles,
  Flame,
  Bell,
  Zap,
  RefreshCw,
  Clock,
  ExternalLink,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import type {
  MarketingCampaign,
  RecommendedTournamentPayload,
} from './types';
import {
  buildPosterImgSrc,
  formatPlacementLabel,
  formatShortRangeVN,
  getAdminAuthHeaders,
  normalizeCampaign,
} from './types';
import type { AdminTournament } from './phase2Types';

export interface EventDripTarget {
  tournament?: AdminTournament | null;
  recommendation?: RecommendedTournamentPayload | null;
}

interface EventDripTimelineModalProps {
  open: boolean;
  target: EventDripTarget | null;
  onClose: () => void;
  onToast: (type: 'success' | 'error' | 'info', message: string) => void;
  onDripCompleted?: (stages: MarketingCampaign[]) => void;
  onOpenStageInStudio?: (campaignCode: string) => void;
}

interface StageEditDraft {
  campaign_title: string;
  homepage_banner_headline: string;
  homepage_banner_subtext: string;
  cta_label: string;
  dirty: boolean;
}

const STAGE_META: Record<
  number,
  {
    code: string;
    title: string;
    subtitle: string;
    accentBorder: string;
    accentBadge: string;
    icon: React.ReactNode;
  }
> = {
  1: {
    code: 'T-14 TEASER',
    title: 'Chặng 1 • Quảng Bá Sớm (Teaser)',
    subtitle: 'Nhấn mạnh Giải thưởng & Quy mô • Thu Lead nhắc mở cổng',
    accentBorder: 'border-amber-500/45',
    accentBadge: 'bg-amber-500/20 border-amber-400/50 text-amber-200',
    icon: <Bell size={14} className="text-amber-300" />,
  },
  2: {
    code: 'T-7 EARLY BIRD',
    title: 'Chặng 2 • Mở Đăng Ký Sớm',
    subtitle: 'Nhấn mạnh Giá Early Bird & Tiến độ lấp đầy suất thi đấu',
    accentBorder: 'border-emerald-500/45',
    accentBadge: 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200',
    icon: <Zap size={14} className="text-emerald-300" />,
  },
  3: {
    code: 'T-2 LAST CALL',
    title: 'Chặng 3 • Chốt Suất Cuối (FOMO)',
    subtitle: 'Priority 95 • Top Ticker + Popup + Hero đẩy chuyển đổi phút chót',
    accentBorder: 'border-rose-500/55',
    accentBadge: 'bg-rose-500/20 border-rose-400/55 text-rose-200',
    icon: <Flame size={14} className="text-rose-300" />,
  },
};

function extractApiError(err: unknown, fallback: string): string {
  const e = err as {
    response?: { data?: { detail?: string; message?: string; error?: string } };
  };
  return (
    e?.response?.data?.detail ||
    e?.response?.data?.message ||
    e?.response?.data?.error ||
    fallback
  );
}

export default function EventDripTimelineModal({
  open,
  target,
  onClose,
  onToast,
  onDripCompleted,
  onOpenStageInStudio,
}: EventDripTimelineModalProps) {
  const [generating, setGenerating] = useState(false);
  const [approvingAll, setApprovingAll] = useState(false);
  const [savingCode, setSavingCode] = useState<string | null>(null);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [dripGroupCode, setDripGroupCode] = useState<string | null>(null);
  const [stages, setStages] = useState<MarketingCampaign[]>([]);
  const [renderMetrics, setRenderMetrics] = useState<{ max_ms?: number; avg_ms?: number } | null>(
    null
  );
  const [allApproved, setAllApproved] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, StageEditDraft>>({});

  const buildDraftMap = (list: MarketingCampaign[]) => {
    const map: Record<string, StageEditDraft> = {};
    for (const c of list) {
      map[c.campaign_code] = {
        campaign_title: c.campaign_title,
        homepage_banner_headline: c.homepage_banner_headline,
        homepage_banner_subtext: c.homepage_banner_subtext,
        cta_label: c.cta_label || '',
        dirty: false,
      };
    }
    return map;
  };

  const triggerGenerateDrip = useCallback(async () => {
    if (!target) return;
    setGenerating(true);
    setAllApproved(false);
    setEditingCode(null);

    try {
      const t = target.tournament;
      const r = target.recommendation;

      const payload: Record<string, unknown> = { auto_approve: false };
      if (t) {
        payload.tournament_id = t.id;
        payload.slug = t.slug;
        payload.title = t.title;
        payload.sport_type = t.sport_type;
        payload.branch_id = t.branch_id;
        payload.branch_name = t.branch_name;
        payload.prize_pool_text = t.prize_pool_text;
        payload.entry_fee = t.entry_fee;
        payload.early_bird_fee = t.early_bird_fee;
        payload.early_bird_deadline = t.early_bird_deadline;
        payload.max_participants = t.max_participants;
        payload.registration_open_at = t.registration_open_at;
        payload.registration_deadline = t.registration_deadline;
        payload.event_start_at = t.event_start_at;
        payload.event_end_at = t.event_end_at;
      } else if (r) {
        payload.title = r.title;
        payload.sport_type = r.sport_type;
        payload.branch_id = r.branch_id ?? 1;
        payload.branch_name = r.branch_name;
        payload.prize_pool_text = r.prize_pool_text;
        payload.entry_fee = r.entry_fee;
        payload.early_bird_fee = r.early_bird_fee ?? null;
        payload.max_participants = r.max_participants;
      }

      const res = await apiClient.post(
        '/api/ai/marketing/campaigns/generate-event-drip',
        payload,
        {
          headers: getAdminAuthHeaders(),
          timeout: 90000,
        }
      );

      const data = (res.data || {}) as Record<string, unknown>;
      const rawStages = Array.isArray(data.stages)
        ? (data.stages as Array<Record<string, unknown>>)
        : [];
      const normalized = rawStages
        .map((s) => normalizeCampaign(s))
        .sort((a, b) => (a.drip_stage_no ?? 0) - (b.drip_stage_no ?? 0));

      setDripGroupCode(String(data.drip_group_code ?? data.dripGroupCode ?? ''));
      setStages(normalized);
      setDrafts(buildDraftMap(normalized));
      setRenderMetrics(
        (data.render_metrics as { max_ms?: number; avg_ms?: number } | undefined) || null
      );
      onDripCompleted?.(normalized);
      onToast(
        'success',
        `🚀 Đã sinh thành công Chuỗi 3 Chặng (T-14 → T-7 → T-2) với 3 Poster CPU (<600ms)!`
      );
    } catch (err) {
      onToast(
        'error',
        extractApiError(err, 'Không thể khởi tạo chuỗi chiến dịch 3 chặng lúc này.')
      );
    } finally {
      setGenerating(false);
    }
  }, [onDripCompleted, onToast, target]);

  useEffect(() => {
    if (open && target) {
      void triggerGenerateDrip();
    }
  }, [open, target, triggerGenerateDrip]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !generating && !approvingAll) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, generating, approvingAll, onClose]);

  const handleSaveStageDraft = async (stage: MarketingCampaign) => {
    const d = drafts[stage.campaign_code];
    if (!d) return;
    setSavingCode(stage.campaign_code);
    try {
      const res = await apiClient.put(
        `/api/ai/marketing/campaigns/${encodeURIComponent(stage.campaign_code)}`,
        {
          campaign_title: d.campaign_title.trim() || stage.campaign_title,
          homepage_banner_headline:
            d.homepage_banner_headline.trim() || stage.homepage_banner_headline,
          homepage_banner_subtext:
            d.homepage_banner_subtext.trim() || stage.homepage_banner_subtext,
          cta_label: d.cta_label.trim() || stage.cta_label,
          rerender_poster: stage.poster_source !== 'CUSTOM_UPLOAD',
        },
        {
          headers: getAdminAuthHeaders(),
          timeout: 30000,
        }
      );
      const rawCamp = (res.data?.campaign ?? res.data) as Record<string, unknown>;
      const updated = normalizeCampaign(rawCamp, res.data);
      updated.poster_cache_ts = Date.now();
      setStages((prev) =>
        prev.map((c) => (c.campaign_code === updated.campaign_code ? updated : c))
      );
      setDrafts((prev) => ({
        ...prev,
        [updated.campaign_code]: {
          campaign_title: updated.campaign_title,
          homepage_banner_headline: updated.homepage_banner_headline,
          homepage_banner_subtext: updated.homepage_banner_subtext,
          cta_label: updated.cta_label || '',
          dirty: false,
        },
      }));
      setEditingCode(null);
      onToast('success', `Đã lưu chỉnh sửa cho Chặng ${stage.drip_stage_no}!`);
    } catch (err) {
      onToast('error', extractApiError(err, 'Không thể lưu chỉnh sửa chặng chiến dịch.'));
    } finally {
      setSavingCode(null);
    }
  };

  const handleApproveAllStages = async () => {
    if (!dripGroupCode) return;
    setApprovingAll(true);
    try {
      // Save any dirty inline edits first before approving all 3 stages
      for (const stage of stages) {
        if (drafts[stage.campaign_code]?.dirty) {
          await handleSaveStageDraft(stage);
        }
      }

      const res = await apiClient.post(
        `/api/ai/marketing/campaigns/drip/${encodeURIComponent(dripGroupCode)}/approve-all`,
        {},
        {
          headers: getAdminAuthHeaders(),
          timeout: 45000,
        }
      );
      const data = (res.data || {}) as Record<string, unknown>;
      const rawUpdated = Array.isArray(data.stages)
        ? (data.stages as Array<Record<string, unknown>>)
        : Array.isArray(data.approved_stages)
          ? (data.approved_stages as Array<Record<string, unknown>>)
          : [];

      if (rawUpdated.length > 0) {
        const normalized = rawUpdated
          .map((s) => normalizeCampaign(s))
          .sort((a, b) => (a.drip_stage_no ?? 0) - (b.drip_stage_no ?? 0));
        setStages(normalized);
        onDripCompleted?.(normalized);
      } else {
        setStages((prev) =>
          prev.map((s) => ({
            ...s,
            sync_status: 'SYNCED_BOOKING_SERVICE',
            lifecycle_status: s.lifecycle_status === 'DRAFT' ? 'SCHEDULED' : s.lifecycle_status,
          }))
        );
      }

      setAllApproved(true);
      onToast(
        'success',
        `📅 Đã duyệt & lên lịch tự động cả 3 chặng (${dripGroupCode}) sang Booking Service!`
      );
    } catch (err) {
      onToast(
        'error',
        extractApiError(err, 'Không thể duyệt hàng loạt chuỗi 3 chặng lúc này.')
      );
    } finally {
      setApprovingAll(false);
    }
  };

  if (!open) return null;

  const eventTitle = target?.tournament?.title || target?.recommendation?.title || 'Sự kiện Giải đấu';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !generating && !approvingAll) onClose();
      }}
    >
      <div className="w-full max-w-6xl max-h-[93vh] bg-[#0f172a] border border-cyan-500/45 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-[#090d16]/95 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <div className="p-1.5 rounded-xl bg-amber-500/20 border border-amber-400/45 text-amber-300 shrink-0">
                <Rocket size={16} />
              </div>
              <h3 className="text-sm sm:text-base font-extrabold text-white truncate">
                Chuỗi Chiến Dịch 3 Chặng Tự Động (T-14 → T-7 → T-2) — {eventTitle}
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-[#94a3b8]">
              {dripGroupCode && (
                <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 font-mono font-bold text-cyan-200">
                  {dripGroupCode}
                </span>
              )}
              {renderMetrics?.avg_ms !== undefined && (
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 font-mono font-bold text-emerald-300">
                  CPU Render: TB {Math.round(renderMetrics.avg_ms)}ms • Max{' '}
                  {Math.round(renderMetrics.max_ms || renderMetrics.avg_ms)}ms (0% GPU VRAM)
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={generating || approvingAll}
              onClick={() => void triggerGenerateDrip()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 disabled:opacity-45 cursor-pointer"
            >
              <RefreshCw size={12} className={generating ? 'animate-spin text-cyan-400' : 'text-cyan-400'} />
              <span>Sinh lại 3 chặng</span>
            </button>
            <button
              type="button"
              disabled={generating || approvingAll}
              onClick={onClose}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Visual Timeline Stepper Bar */}
        <div className="px-5 py-3 bg-[#090d16]/70 border-b border-slate-800/80 shrink-0">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {[1, 2, 3].map((num) => {
              const meta = STAGE_META[num];
              const stageObj = stages.find((s) => s.drip_stage_no === num) || stages[num - 1];
              const synced = stageObj?.sync_status === 'SYNCED_BOOKING_SERVICE';
              return (
                <div
                  key={num}
                  className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 bg-[#0f172a]/80 ${meta.accentBorder}`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 shrink-0">
                      {meta.icon}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[10.5px] font-mono font-extrabold text-white">
                        {meta.code}
                      </div>
                      <div className="text-[10px] text-[#94a3b8] truncate">{meta.subtitle}</div>
                    </div>
                  </div>
                  {synced ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/55 text-[9.5px] font-extrabold text-emerald-200 shrink-0">
                      Đã lên lịch
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[9.5px] font-bold text-slate-300 shrink-0">
                      Bản nháp
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Body: 3 Side-by-Side Stage Cards */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          {generating ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-center">
              <Loader2 size={32} className="animate-spin text-emerald-400" />
              <div className="text-sm font-extrabold text-white">
                AI Co-Pilot đang khởi tạo 3 chặng chiến dịch &amp; vẽ 3 Poster CPU...
              </div>
              <p className="text-xs text-[#94a3b8] max-w-md">
                T-14 Teaser (Event Notice) → T-7 Early Bird (Community Cup) → T-2 Last Call FOMO (Championship Gold).
              </p>
            </div>
          ) : stages.length === 0 ? (
            <div className="py-14 text-center text-xs text-[#94a3b8]">
              Chưa có dữ liệu 3 chặng. Bấm &quot;Sinh lại 3 chặng&quot; để khởi tạo.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {stages.map((stage, idx) => {
                const stNo = stage.drip_stage_no || idx + 1;
                const meta = STAGE_META[stNo] || STAGE_META[1];
                const posterSrc = buildPosterImgSrc(
                  stage.poster_image_path,
                  stage.version_no,
                  stage.poster_cache_ts
                );
                const isEditing = editingCode === stage.campaign_code;
                const d = drafts[stage.campaign_code] || {
                  campaign_title: stage.campaign_title,
                  homepage_banner_headline: stage.homepage_banner_headline,
                  homepage_banner_subtext: stage.homepage_banner_subtext,
                  cta_label: stage.cta_label || '',
                  dirty: false,
                };
                const isSynced = stage.sync_status === 'SYNCED_BOOKING_SERVICE';

                return (
                  <div
                    key={stage.campaign_code}
                    className={`rounded-2xl bg-[#090d16]/90 border p-3.5 flex flex-col justify-between gap-3 ${meta.accentBorder}`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${meta.accentBadge}`}
                        >
                          {meta.icon}
                          <span>{meta.code}</span>
                        </span>
                        <div className="flex items-center gap-1">
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[9.5px] font-bold text-amber-300">
                            P{stage.priority}
                          </span>
                          {isSynced ? (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-[9.5px] font-extrabold text-emerald-200">
                              <CheckCircle2 size={10} />
                              <span>{stage.lifecycle_status}</span>
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[9.5px] font-bold text-amber-200">
                              DRAFT
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Poster preview */}
                      <div className="relative aspect-[720/1040] max-h-[230px] w-full rounded-xl overflow-hidden bg-slate-950 border border-slate-800 flex items-center justify-center">
                        {posterSrc ? (
                          <img
                            src={posterSrc}
                            alt={stage.campaign_title}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <span className="text-[11px] text-slate-500">Poster Chặng {stNo}</span>
                        )}
                        {stage.poster_render_ms !== undefined && (
                          <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/75 border border-white/15 font-mono text-[9.5px] text-emerald-300">
                            {Math.round(stage.poster_render_ms)}ms
                          </span>
                        )}
                      </div>

                      {/* Schedule & Placements */}
                      <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-2 space-y-1 text-[10.5px]">
                        <div className="flex items-center gap-1 font-mono text-cyan-300">
                          <Clock size={11} className="shrink-0" />
                          <span className="truncate">
                            {formatShortRangeVN(stage.teaser_start_at || stage.start_at, stage.end_at)}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {stage.target_placements.map((pl) => (
                            <span
                              key={pl}
                              className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[9.5px] font-semibold text-slate-200"
                            >
                              {formatPlacementLabel(pl)}
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Editable copy fields */}
                      {isEditing ? (
                        <div className="space-y-2 text-xs">
                          <div>
                            <label className="block text-[10px] text-[#94a3b8] mb-0.5">
                              Tiêu đề chiến dịch
                            </label>
                            <input
                              type="text"
                              value={d.campaign_title}
                              onChange={(e) =>
                                setDrafts((prev) => ({
                                  ...prev,
                                  [stage.campaign_code]: {
                                    ...d,
                                    campaign_title: e.target.value,
                                    dirty: true,
                                  },
                                }))
                              }
                              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-[11px] text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#94a3b8] mb-0.5">
                              Tiêu đề Banner
                            </label>
                            <input
                              type="text"
                              value={d.homepage_banner_headline}
                              onChange={(e) =>
                                setDrafts((prev) => ({
                                  ...prev,
                                  [stage.campaign_code]: {
                                    ...d,
                                    homepage_banner_headline: e.target.value,
                                    dirty: true,
                                  },
                                }))
                              }
                              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-[11px] text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#94a3b8] mb-0.5">
                              Mô tả ngắn
                            </label>
                            <textarea
                              rows={2}
                              value={d.homepage_banner_subtext}
                              onChange={(e) =>
                                setDrafts((prev) => ({
                                  ...prev,
                                  [stage.campaign_code]: {
                                    ...d,
                                    homepage_banner_subtext: e.target.value,
                                    dirty: true,
                                  },
                                }))
                              }
                              className="w-full rounded-lg bg-slate-900 border border-slate-700 p-1.5 text-[11px] text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#94a3b8] mb-0.5">
                              Nhãn nút CTA
                            </label>
                            <input
                              type="text"
                              value={d.cta_label}
                              onChange={(e) =>
                                setDrafts((prev) => ({
                                  ...prev,
                                  [stage.campaign_code]: {
                                    ...d,
                                    cta_label: e.target.value,
                                    dirty: true,
                                  },
                                }))
                              }
                              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-[11px] text-emerald-200"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <div className="text-xs font-extrabold text-white line-clamp-2">
                            {stage.homepage_banner_headline || stage.campaign_title}
                          </div>
                          <p className="text-[11px] text-[#94a3b8] line-clamp-3 leading-relaxed">
                            {stage.homepage_banner_subtext}
                          </p>
                          <div className="pt-1">
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-[10.5px] font-bold text-emerald-200">
                              <Sparkles size={10} />
                              <span>{stage.cta_label || 'Xem chi tiết'}</span>
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Stage Footer */}
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                      <span className="font-mono text-[10px] text-slate-500 truncate">
                        {stage.campaign_code}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isEditing ? (
                          <button
                            type="button"
                            disabled={savingCode === stage.campaign_code}
                            onClick={() => void handleSaveStageDraft(stage)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold text-[10.5px] cursor-pointer"
                          >
                            {savingCode === stage.campaign_code ? (
                              <Loader2 size={11} className="animate-spin text-slate-950" />
                            ) : (
                              <Save size={11} className="text-slate-950" />
                            )}
                            <span>Lưu</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setEditingCode(stage.campaign_code)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10.5px] font-bold text-slate-200 cursor-pointer"
                          >
                            <Edit3 size={10} className="text-cyan-400" />
                            <span>Sửa chữ</span>
                          </button>
                        )}
                        {onOpenStageInStudio && (
                          <button
                            type="button"
                            onClick={() => {
                              onOpenStageInStudio(stage.campaign_code);
                              onClose();
                            }}
                            title="Mở chặng này trong AI Studio"
                            className="p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 cursor-pointer"
                          >
                            <ExternalLink size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Primary CTA */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-800 bg-[#090d16]/95 shrink-0">
          <div className="text-[11px] text-[#94a3b8]">
            {allApproved ? (
              <span className="text-emerald-300 font-bold inline-flex items-center gap-1.5">
                <CheckCircle2 size={14} />
                <span>Cả 3 chặng đã được duyệt &amp; lên lịch tự động trên Booking Service!</span>
              </span>
            ) : (
              <span>
                Bấm duyệt hàng loạt để tự động đồng bộ lịch bật/tắt 3 chặng theo mốc T-14 / T-7 / T-2.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={generating || approvingAll}
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
            >
              Đóng
            </button>
            <button
              type="button"
              disabled={generating || approvingAll || stages.length === 0 || !dripGroupCode || allApproved}
              onClick={() => void handleApproveAllStages()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 hover:from-emerald-400 hover:to-cyan-300 text-slate-950 font-extrabold text-xs shadow-[0_0_24px_rgba(16,185,129,0.4)] disabled:opacity-45 cursor-pointer"
            >
              {approvingAll ? (
                <Loader2 size={14} className="animate-spin text-slate-950" />
              ) : (
                <CalendarClock size={14} className="text-slate-950" />
              )}
              <span>
                {approvingAll
                  ? 'Đang duyệt & lên lịch cả 3 chặng...'
                  : allApproved
                    ? '✅ Đã lên lịch cả 3 chặng'
                    : '📅 Duyệt & Lên lịch tự động cả 3 chặng'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
