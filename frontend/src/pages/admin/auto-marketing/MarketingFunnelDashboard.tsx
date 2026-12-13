import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  BarChart3,
  RefreshCw,
  Eye,
  MousePointerClick,
  UserPlus,
  ShoppingBag,
  TrendingUp,
  Trophy,
  FlaskConical,
  Zap,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Copy,
  Layers,
  Award,
  ExternalLink,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import DateInputRaw from '../../../components/DateInput';
import type { MarketingCampaign } from './types';
import {
  formatPlacementLabel,
  formatVnd,
  getAdminAuthHeaders,
} from './types';

const DateInput = DateInputRaw as unknown as React.ComponentType<
  React.InputHTMLAttributes<HTMLInputElement>
>;

interface FunnelMetrics {
  impressions: number;
  unique_views: number;
  clicks: number;
  voucher_copies: number;
  ctr_pct: number;
  lead_submits: number;
  bookings_paid_count: number;
  tournament_regs_paid_count: number;
  total_conversions: number;
  discount_cost_vnd: number;
  gross_revenue_vnd: number;
  net_revenue_vnd: number;
  roas: number | null;
  net_roi_pct: number | null;
}

interface PlacementRow extends FunnelMetrics {
  placement: string;
}

interface CampaignFunnelRow extends FunnelMetrics {
  campaign_code: string;
  campaign_title?: string;
}

interface AbVariantMetrics extends FunnelMetrics {
  variant_key: 'A' | 'B';
  headline?: string;
  cta_label?: string;
  poster_theme?: string;
}

interface AbArenaItem {
  campaign_code: string;
  campaign_title?: string;
  ab_status: 'COLLECTING_SAMPLE' | 'WINNER_READY' | 'WINNER_LOCKED' | string;
  ab_winner_variant: 'A' | 'B' | null;
  recommended_winner: 'A' | 'B' | null;
  sample_progress: number;
  sample_target: number;
  variant_a: AbVariantMetrics;
  variant_b: AbVariantMetrics;
}

export interface MarketingFunnelDashboardProps {
  campaigns?: MarketingCampaign[];
  initialFromDate?: string;
  initialToDate?: string;
  compact?: boolean;
  onToast?: (type: 'success' | 'error' | 'info', message: string) => void;
  onOpenCampaignInStudio?: (campaignCode: string) => void;
}

const EMPTY_METRICS: FunnelMetrics = {
  impressions: 0,
  unique_views: 0,
  clicks: 0,
  voucher_copies: 0,
  ctr_pct: 0,
  lead_submits: 0,
  bookings_paid_count: 0,
  tournament_regs_paid_count: 0,
  total_conversions: 0,
  discount_cost_vnd: 0,
  gross_revenue_vnd: 0,
  net_revenue_vnd: 0,
  roas: null,
  net_roi_pct: null,
};

function toMetrics(raw?: Record<string, unknown> | null): FunnelMetrics {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_METRICS };
  const impressions = Number(raw.impressions ?? 0);
  const clicks = Number(raw.clicks ?? 0);
  const bookingsPaid = Number(raw.bookings_paid_count ?? raw.bookingsPaidCount ?? 0);
  const tourRegsPaid = Number(
    raw.tournament_regs_paid_count ?? raw.tournamentRegsPaidCount ?? 0
  );
  const totalConv = Number(
    raw.total_conversions ?? raw.totalConversions ?? bookingsPaid + tourRegsPaid
  );
  const discountCost = Number(raw.discount_cost_vnd ?? raw.discountCostVnd ?? 0);
  const grossRev = Number(raw.gross_revenue_vnd ?? raw.grossRevenueVnd ?? 0);
  const netRev = Number(raw.net_revenue_vnd ?? raw.netRevenueVnd ?? 0);
  const ctr =
    raw.ctr_pct !== undefined && raw.ctr_pct !== null
      ? Number(raw.ctr_pct)
      : impressions > 0
        ? Math.round((clicks * 10000) / impressions) / 100
        : 0;
  const roasRaw = raw.roas;
  const roas =
    roasRaw !== undefined && roasRaw !== null && Number.isFinite(Number(roasRaw))
      ? Number(roasRaw)
      : discountCost > 0
        ? Math.round((netRev / discountCost) * 100) / 100
        : null;
  const roiRaw = raw.net_roi_pct ?? raw.netRoiPct;
  const netRoiPct =
    roiRaw !== undefined && roiRaw !== null && Number.isFinite(Number(roiRaw))
      ? Number(roiRaw)
      : discountCost > 0
        ? Math.round(((netRev - discountCost) / discountCost) * 10000) / 100
        : null;

  return {
    impressions,
    unique_views: Number(raw.unique_views ?? raw.uniqueViews ?? 0),
    clicks,
    voucher_copies: Number(raw.voucher_copies ?? raw.voucherCopies ?? 0),
    ctr_pct: Number.isFinite(ctr) ? ctr : 0,
    lead_submits: Number(raw.lead_submits ?? raw.leadSubmits ?? 0),
    bookings_paid_count: bookingsPaid,
    tournament_regs_paid_count: tourRegsPaid,
    total_conversions: totalConv,
    discount_cost_vnd: discountCost,
    gross_revenue_vnd: grossRev,
    net_revenue_vnd: netRev,
    roas,
    net_roi_pct: netRoiPct,
  };
}

function normalizeAbArenaItem(raw: Record<string, unknown>): AbArenaItem {
  const variantsObj = (raw.variants ?? {}) as Record<string, Record<string, unknown>>;
  const rawA = (raw.variant_a ?? raw.variantA ?? variantsObj.A ?? {}) as Record<string, unknown>;
  const rawB = (raw.variant_b ?? raw.variantB ?? variantsObj.B ?? {}) as Record<string, unknown>;
  const mA = toMetrics(rawA);
  const mB = toMetrics(rawB);

  const sampleTarget = Number(raw.sample_target ?? raw.sampleTarget ?? 100);
  const sampleProgress = Number(
    raw.sample_progress ?? raw.sampleProgress ?? Math.min(mA.impressions, mB.impressions)
  );

  const rawWinner = String(
    raw.ab_winner_variant ?? raw.abWinnerVariant ?? raw.winner_variant ?? raw.winnerVariant ?? ''
  )
    .trim()
    .toUpperCase();
  const abWinner: 'A' | 'B' | null =
    rawWinner === 'A' || rawWinner === 'B' ? (rawWinner as 'A' | 'B') : null;

  const rawRec = String(raw.recommended_winner ?? raw.recommendedWinner ?? '')
    .trim()
    .toUpperCase();
  const recommendedWinner: 'A' | 'B' | null =
    rawRec === 'A' || rawRec === 'B' ? (rawRec as 'A' | 'B') : null;

  const rawStatus = String(raw.ab_status ?? raw.abStatus ?? '').toUpperCase().trim();
  const abStatus =
    rawStatus ||
    (abWinner
      ? 'WINNER_LOCKED'
      : sampleProgress >= sampleTarget
        ? 'WINNER_READY'
        : 'COLLECTING_SAMPLE');

  return {
    campaign_code: String(raw.campaign_code ?? raw.campaignCode ?? ''),
    campaign_title: raw.campaign_title ? String(raw.campaign_title) : undefined,
    ab_status: abStatus,
    ab_winner_variant: abWinner,
    recommended_winner: recommendedWinner,
    sample_progress: sampleProgress,
    sample_target: sampleTarget,
    variant_a: {
      ...mA,
      variant_key: 'A',
      headline: rawA.headline ? String(rawA.headline) : undefined,
      cta_label: rawA.cta_label ? String(rawA.cta_label) : undefined,
      poster_theme: rawA.poster_theme ? String(rawA.poster_theme) : undefined,
    },
    variant_b: {
      ...mB,
      variant_key: 'B',
      headline: rawB.headline ? String(rawB.headline) : undefined,
      cta_label: rawB.cta_label ? String(rawB.cta_label) : undefined,
      poster_theme: rawB.poster_theme ? String(rawB.poster_theme) : undefined,
    },
  };
}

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

const PLACEMENT_DISPLAY_LABELS: Record<string, string> = {
  HOMEPAGE_HERO: 'Banner Hero Trang chủ',
  HOMEPAGE_POPUP: 'Popup Poster Trang chủ',
  TOP_TICKER: 'Thanh Thông báo (Top Ticker)',
  COURT_GRID: 'Lưới đặt sân (Court Grid)',
  MATCHMAKING_BANNER: 'Banner Ghép đội (Matchmaking)',
  POSTER_QR: 'Quét mã QR trên Poster',
  DIRECT_VOUCHER: 'Nhập mã Voucher trực tiếp',
  EVENT_DIRECT: 'Đăng ký Giải đấu trực tiếp',
};

export default function MarketingFunnelDashboard({
  campaigns = [],
  initialFromDate = '',
  initialToDate = '',
  compact = false,
  onToast,
  onOpenCampaignInStudio,
}: MarketingFunnelDashboardProps) {
  const [fromDate, setFromDate] = useState(initialFromDate);
  const [toDate, setToDate] = useState(initialToDate);
  const [selectedCampaignCode, setSelectedCampaignCode] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [promotingKey, setPromotingKey] = useState<string | null>(null);
  const [localBannerMsg, setLocalBannerMsg] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [totals, setTotals] = useState<FunnelMetrics>(EMPTY_METRICS);
  const [placements, setPlacements] = useState<PlacementRow[]>([]);
  const [byCampaign, setByCampaign] = useState<CampaignFunnelRow[]>([]);
  const [abArena, setAbArena] = useState<AbArenaItem[]>([]);
  const [revenueLatencyMs, setRevenueLatencyMs] = useState<number | null>(null);

  useEffect(() => {
    setFromDate(initialFromDate);
  }, [initialFromDate]);

  useEffect(() => {
    setToDate(initialToDate);
  }, [initialToDate]);

  const notify = useCallback(
    (type: 'success' | 'error' | 'info', msg: string) => {
      if (onToast) {
        onToast(type, msg);
      } else if (type !== 'info') {
        setLocalBannerMsg({ type, text: msg });
        window.setTimeout(() => setLocalBannerMsg(null), 5000);
      }
    },
    [onToast]
  );

  const fetchFunnelAnalytics = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const params: Record<string, string> = {};
        if (fromDate) {
          params.from_date = fromDate;
          params.from = fromDate;
        }
        if (toDate) {
          params.to_date = toDate;
          params.to = toDate;
        }
        if (selectedCampaignCode) {
          params.campaign_code = selectedCampaignCode;
        }

        const res = await apiClient.get('/api/ai/marketing/analytics/funnel', {
          params,
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        });
        const data = (res.data || {}) as Record<string, unknown>;

        const rawTotals = (data.totals ?? data.summary ?? data.funnel ?? {}) as Record<
          string,
          unknown
        >;
        setTotals(toMetrics(rawTotals));

        const rawPlacements = Array.isArray(data.by_placement)
          ? (data.by_placement as Array<Record<string, unknown>>)
          : Array.isArray(data.placements)
            ? (data.placements as Array<Record<string, unknown>>)
            : [];
        setPlacements(
          rawPlacements
            .map((p) => ({
              placement: String(p.placement ?? 'UNKNOWN').toUpperCase(),
              ...toMetrics(p),
            }))
            .sort((a, b) => b.net_revenue_vnd - a.net_revenue_vnd || b.ctr_pct - a.ctr_pct)
        );

        const rawCampaigns = Array.isArray(data.by_campaign)
          ? (data.by_campaign as Array<Record<string, unknown>>)
          : [];
        setByCampaign(
          rawCampaigns.map((c) => ({
            campaign_code: String(c.campaign_code ?? c.campaignCode ?? ''),
            campaign_title: c.campaign_title ? String(c.campaign_title) : undefined,
            ...toMetrics(c),
          }))
        );

        const rawArena = Array.isArray(data.ab_arena)
          ? (data.ab_arena as Array<Record<string, unknown>>)
          : Array.isArray(data.ab_tests)
            ? (data.ab_tests as Array<Record<string, unknown>>)
            : [];
        setAbArena(rawArena.map(normalizeAbArenaItem));

        const revMs =
          data.revenue_attribution_ms ??
          data.revenue_query_ms ??
          data.booking_query_ms ??
          data.query_ms;
        setRevenueLatencyMs(
          revMs !== undefined && revMs !== null && Number.isFinite(Number(revMs))
            ? Number(revMs)
            : null
        );
      } catch (err) {
        if (!silent) {
          notify(
            'error',
            extractApiError(
              err,
              'Không thể tải dữ liệu Phễu Marketing, ROAS & A/B từ AI Service.'
            )
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [fromDate, notify, selectedCampaignCode, toDate]
  );

  useEffect(() => {
    void fetchFunnelAnalytics();
  }, [fetchFunnelAnalytics]);

  const handlePromoteAbWinner = async (
    item: AbArenaItem,
    winnerVariant: 'A' | 'B'
  ) => {
    const key = `${item.campaign_code}:${winnerVariant}`;
    setPromotingKey(key);
    try {
      await apiClient.post(
        `/api/ai/marketing/campaigns/${encodeURIComponent(item.campaign_code)}/promote-ab-winner`,
        { winner_variant: winnerVariant },
        {
          headers: getAdminAuthHeaders(),
          timeout: 25000,
        }
      );
      notify(
        'success',
        `🏆 Đã chốt Variant ${winnerVariant} (100% Traffic) cho chiến dịch ${item.campaign_code} & đồng bộ Socket.io tức thì!`
      );
      await fetchFunnelAnalytics(true);
    } catch (err) {
      notify(
        'error',
        extractApiError(err, 'Không thể chốt bản thắng A/B cho chiến dịch lúc này.')
      );
    } finally {
      setPromotingKey(null);
    }
  };

  const campaignOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of campaigns) {
      map.set(c.campaign_code, c.campaign_title);
    }
    for (const c of byCampaign) {
      if (c.campaign_code && !map.has(c.campaign_code)) {
        map.set(c.campaign_code, c.campaign_title || c.campaign_code);
      }
    }
    for (const ab of abArena) {
      if (ab.campaign_code && !map.has(ab.campaign_code)) {
        map.set(ab.campaign_code, ab.campaign_title || ab.campaign_code);
      }
    }
    return Array.from(map.entries());
  }, [abArena, byCampaign, campaigns]);

  // 5-Stage Visual Funnel rows
  const funnelStages = useMemo(() => {
    const maxStageVal = Math.max(
      1,
      totals.impressions,
      totals.clicks,
      totals.lead_submits,
      totals.total_conversions
    );
    const clickRate =
      totals.impressions > 0 ? (totals.clicks * 100) / totals.impressions : 0;
    const leadRate =
      totals.clicks > 0 ? (totals.lead_submits * 100) / totals.clicks : 0;
    const convRate =
      totals.clicks > 0 ? (totals.total_conversions * 100) / totals.clicks : 0;

    return [
      {
        step: 1,
        label: 'Lượt hiển thị hợp lệ (≥1s)',
        valueText: totals.impressions.toLocaleString('vi-VN'),
        subText: `${totals.unique_views.toLocaleString('vi-VN')} lượt xem duy nhất`,
        widthPct: totals.impressions > 0 ? 100 : 6,
        barClass: 'from-cyan-500 to-sky-400',
        icon: <Eye size={14} className="text-cyan-300" />,
      },
      {
        step: 2,
        label: 'Lượt nhấp Banner / CTA (CTR%)',
        valueText: `${totals.clicks.toLocaleString('vi-VN')} (${totals.ctr_pct.toFixed(2)}%)`,
        subText: `${totals.voucher_copies.toLocaleString('vi-VN')} lượt chép mã • CTR ${clickRate.toFixed(2)}%`,
        widthPct:
          totals.clicks > 0
            ? Math.max(14, Math.min(100, Math.round((totals.clicks / maxStageVal) * 100)))
            : 6,
        barClass: 'from-indigo-500 to-cyan-400',
        icon: <MousePointerClick size={14} className="text-indigo-300" />,
      },
      {
        step: 3,
        label: 'Khách để lại thông tin (Leads)',
        valueText: totals.lead_submits.toLocaleString('vi-VN'),
        subText:
          totals.clicks > 0
            ? `Tỷ lệ chuyển đổi Lead/Click: ${leadRate.toFixed(1)}%`
            : 'Từ Popup Banner & Nhắc mở giải đấu',
        widthPct:
          totals.lead_submits > 0
            ? Math.max(12, Math.min(100, Math.round((totals.lead_submits / maxStageVal) * 100)))
            : 6,
        barClass: 'from-amber-500 to-orange-400',
        icon: <UserPlus size={14} className="text-amber-300" />,
      },
      {
        step: 4,
        label: 'Đơn đặt sân & Đăng ký giải thanh toán',
        valueText: totals.total_conversions.toLocaleString('vi-VN'),
        subText: `${totals.bookings_paid_count} đặt sân + ${totals.tournament_regs_paid_count} đăng ký giải (CVR ${convRate.toFixed(1)}%)`,
        widthPct:
          totals.total_conversions > 0
            ? Math.max(
                12,
                Math.min(100, Math.round((totals.total_conversions / maxStageVal) * 100))
              )
            : 6,
        barClass: 'from-emerald-500 to-teal-400',
        icon: <ShoppingBag size={14} className="text-emerald-300" />,
      },
      {
        step: 5,
        label: 'Doanh thu ròng & ROAS thực thu',
        valueText: `${formatVnd(totals.net_revenue_vnd)}${totals.roas !== null ? ` • ROAS ${totals.roas.toFixed(2)}x` : ''}`,
        subText: `Gross ${formatVnd(totals.gross_revenue_vnd)} • Chi phí giảm giá ${formatVnd(totals.discount_cost_vnd)}${totals.net_roi_pct !== null ? ` • Net ROI ${totals.net_roi_pct.toFixed(1)}%` : ''}`,
        widthPct: totals.net_revenue_vnd > 0 ? 100 : 8,
        barClass: 'from-emerald-400 via-teal-400 to-amber-300',
        icon: <TrendingUp size={14} className="text-emerald-300" />,
      },
    ];
  }, [totals]);

  return (
    <div className="space-y-5">
      {localBannerMsg && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs font-bold flex items-center gap-2 ${
            localBannerMsg.type === 'success'
              ? 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200'
              : 'bg-rose-950/90 border-rose-500/50 text-rose-200'
          }`}
        >
          {localBannerMsg.type === 'success' ? (
            <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle size={15} className="text-rose-400 shrink-0" />
          )}
          <span>{localBannerMsg.text}</span>
        </div>
      )}

      {/* Header & Filter Toolbar */}
      <section className="bg-[#0f172a]/80 backdrop-blur-md border border-slate-800/80 rounded-2xl p-4 md:p-5 shadow-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-xl bg-cyan-500/15 border border-cyan-500/35 text-cyan-400 shrink-0">
              <BarChart3 size={17} />
            </div>
            <div>
              <h2 className="text-sm sm:text-[15px] font-extrabold text-[#f8fafc] flex flex-wrap items-center gap-2">
                <span>Phễu Chuyển Đổi Marketing, Stateless ROAS &amp; Đấu Trường A/B Testing</span>
                {revenueLatencyMs !== null && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 font-mono text-[10px] font-bold text-emerald-300">
                    Booking Attribution {revenueLatencyMs.toFixed(1)}ms
                  </span>
                )}
              </h2>
              <p className="text-[11px] text-[#94a3b8] mt-0.5">
                Phân tách kiến trúc sạch: Telemetry tầng trên tổng hợp tại AI Service (`sporty_ai_db`), đối soát doanh thu thực thu từ Booking Service (`sporty_booking_db`) với rào chắn mẫu A/B ≥ 100 lượt hiển thị.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchFunnelAnalytics()}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 disabled:opacity-50 cursor-pointer shrink-0 self-start lg:self-auto"
          >
            <RefreshCw size={13} className={`text-cyan-400 ${loading ? 'animate-spin' : ''}`} />
            <span>Làm mới số liệu</span>
          </button>
        </div>

        {/* Filter Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 pt-2 border-t border-slate-800/80">
          <div className="sm:col-span-3">
            <label className="block text-[10.5px] font-semibold text-[#94a3b8] mb-1">
              Từ ngày
            </label>
            <DateInput
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full rounded-xl bg-[#090d16]/90 border border-slate-700 px-2.5 py-1.5 font-mono text-xs text-white [color-scheme:dark]"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="block text-[10.5px] font-semibold text-[#94a3b8] mb-1">
              Đến ngày
            </label>
            <DateInput
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full rounded-xl bg-[#090d16]/90 border border-slate-700 px-2.5 py-1.5 font-mono text-xs text-white [color-scheme:dark]"
            />
          </div>
          <div className="sm:col-span-6">
            <label className="block text-[10.5px] font-semibold text-[#94a3b8] mb-1">
              Lọc theo chiến dịch
            </label>
            <select
              value={selectedCampaignCode}
              onChange={(e) => setSelectedCampaignCode(e.target.value)}
              className="w-full rounded-xl bg-[#090d16]/90 border border-slate-700 focus:border-cyan-400 px-3 py-2 text-xs font-semibold text-white focus:outline-none"
            >
              <option value="">Tất cả chiến dịch Marketing &amp; Giải đấu</option>
              {campaignOptions.map(([code, title]) => (
                <option key={code} value={code}>
                  {code} — {title}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Financial ROAS KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-2xl bg-[#0f172a]/75 border border-emerald-500/35 p-3.5">
          <div className="text-[11px] font-semibold text-emerald-300">Doanh thu ròng (Net)</div>
          <div className="text-lg sm:text-xl font-mono font-black text-emerald-300 mt-1">
            {formatVnd(totals.net_revenue_vnd)}
          </div>
          <div className="text-[10px] text-[#94a3b8] mt-0.5">
            Gross: {formatVnd(totals.gross_revenue_vnd)}
          </div>
        </div>

        <div className="rounded-2xl bg-[#0f172a]/75 border border-amber-500/35 p-3.5">
          <div className="text-[11px] font-semibold text-amber-300">Chi phí ưu đãi (Discount)</div>
          <div className="text-lg sm:text-xl font-mono font-black text-amber-300 mt-1">
            {formatVnd(totals.discount_cost_vnd)}
          </div>
          <div className="text-[10px] text-[#94a3b8] mt-0.5">
            Không tính trùng Voucher / Động
          </div>
        </div>

        <div className="rounded-2xl bg-[#0f172a]/75 border border-cyan-500/40 p-3.5">
          <div className="text-[11px] font-semibold text-cyan-300">ROAS Thực Thu</div>
          <div className="text-lg sm:text-xl font-mono font-black text-cyan-200 mt-1">
            {totals.roas !== null ? `${totals.roas.toFixed(2)}x` : '∞ (0đ chi phí)'}
          </div>
          <div className="text-[10px] text-[#94a3b8] mt-0.5">
            {totals.net_roi_pct !== null ? `Net ROI: ${totals.net_roi_pct.toFixed(1)}%` : 'Chiến dịch 0% / Sự kiện'}
          </div>
        </div>

        <div className="rounded-2xl bg-[#0f172a]/75 border border-slate-800 p-3.5">
          <div className="text-[11px] font-semibold text-[#94a3b8]">CTR Toàn Phễu</div>
          <div className="text-lg sm:text-xl font-mono font-black text-white mt-1">
            {totals.ctr_pct.toFixed(2)}%
          </div>
          <div className="text-[10px] text-cyan-300 mt-0.5">
            {totals.clicks.toLocaleString('vi-VN')} clicks / {totals.impressions.toLocaleString('vi-VN')} imp
          </div>
        </div>

        <div className="rounded-2xl bg-[#0f172a]/75 border border-slate-800 p-3.5 col-span-2 lg:col-span-1">
          <div className="text-[11px] font-semibold text-[#94a3b8]">Đơn thanh toán &amp; Leads</div>
          <div className="text-lg sm:text-xl font-mono font-black text-emerald-200 mt-1">
            {totals.total_conversions} <span className="text-xs text-slate-500">/</span>{' '}
            <span className="text-amber-300">{totals.lead_submits}</span>
          </div>
          <div className="text-[10px] text-[#94a3b8] mt-0.5">
            {totals.bookings_paid_count} sân • {totals.tournament_regs_paid_count} giải
          </div>
        </div>
      </div>

      {/* 5-STAGE VISUAL FUNNEL CHART */}
      <section className="bg-[#0f172a]/75 backdrop-blur-md border border-slate-800/80 rounded-2xl p-4 md:p-5 shadow-xl space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
            <Layers size={15} className="text-emerald-400" />
            <span>Phễu Chuyển Đổi 5 Tầng (Upper Telemetry → Mid Leads → Bottom Revenue)</span>
          </h3>
          {loading && <Loader2 size={14} className="animate-spin text-cyan-400" />}
        </div>

        <div className="space-y-2.5">
          {funnelStages.map((stage) => (
            <div
              key={stage.step}
              className="rounded-xl bg-[#090d16]/90 border border-slate-800/90 p-3 space-y-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-6 h-6 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center shrink-0">
                    {stage.icon}
                  </span>
                  <span className="font-bold text-[#f8fafc]">
                    Tầng {stage.step}: {stage.label}
                  </span>
                </div>
                <span className="font-mono font-black text-emerald-300">{stage.valueText}</span>
              </div>

              <div className="h-2.5 w-full rounded-full bg-slate-900 overflow-hidden">
                <div
                  className={`h-full rounded-full bg-gradient-to-r transition-all duration-500 ${stage.barClass}`}
                  style={{ width: `${stage.widthPct}%` }}
                />
              </div>

              <div className="text-[10.5px] text-[#94a3b8] flex items-center justify-between gap-2">
                <span>{stage.subText}</span>
                {stage.step === 2 && totals.voucher_copies > 0 && (
                  <span className="inline-flex items-center gap-1 font-mono text-cyan-300">
                    <Copy size={10} /> {totals.voucher_copies} chép mã
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* PLACEMENT LEADERBOARD TABLE */}
      <section className="bg-[#0f172a]/75 backdrop-blur-md border border-slate-800/80 rounded-2xl p-4 md:p-5 shadow-xl space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
            <Award size={15} className="text-amber-400" />
            <span>Bảng Xếp Hạng Hiệu Quả Vị Trí Hiển Thị (Placement Leaderboard)</span>
          </h3>
          <span className="text-[11px] font-mono text-[#94a3b8]">
            {placements.length} vị trí có dữ liệu
          </span>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#090d16]/85">
          <table className="w-full text-left border-collapse min-w-[820px] text-xs">
            <thead className="bg-slate-900/95 border-b border-slate-800 text-[10.5px] uppercase tracking-wider text-[#94a3b8]">
              <tr>
                <th className="py-2.5 px-3">Vị trí hiển thị</th>
                <th className="py-2.5 px-3 text-right">Impressions (≥1s)</th>
                <th className="py-2.5 px-3 text-right">Clicks</th>
                <th className="py-2.5 px-3 text-right">CTR%</th>
                <th className="py-2.5 px-3 text-right">Leads</th>
                <th className="py-2.5 px-3 text-right">Đơn thanh toán</th>
                <th className="py-2.5 px-3 text-right">Doanh thu ròng</th>
                <th className="py-2.5 px-3 text-right">ROAS</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {placements.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-[#94a3b8]">
                    Chưa có dữ liệu telemetry/doanh thu theo vị trí trong khoảng thời gian đã chọn.
                  </td>
                </tr>
              ) : (
                placements.map((row, idx) => (
                  <tr key={row.placement} className="hover:bg-white/[0.03]">
                    <td className="py-2.5 px-3 font-bold text-[#f8fafc] whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        {idx === 0 && row.net_revenue_vnd > 0 && (
                          <span className="text-amber-400" title="Vị trí hiệu quả nhất">
                            🥇
                          </span>
                        )}
                        <div>
                          <div>
                            {PLACEMENT_DISPLAY_LABELS[row.placement] ||
                              formatPlacementLabel(row.placement)}
                          </div>
                          <div className="font-mono text-[9.5px] text-slate-500">
                            {row.placement}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-200">
                      {row.impressions.toLocaleString('vi-VN')}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-cyan-300">
                      {row.clicks.toLocaleString('vi-VN')}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-300">
                      {row.ctr_pct.toFixed(2)}%
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-amber-300">
                      {row.lead_submits.toLocaleString('vi-VN')}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-white">
                      {row.total_conversions}
                      <span className="text-[10px] text-slate-400 font-normal ml-1">
                        ({row.bookings_paid_count}s/{row.tournament_regs_paid_count}g)
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-extrabold text-emerald-400">
                      {formatVnd(row.net_revenue_vnd)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-cyan-200">
                      {row.roas !== null ? `${row.roas.toFixed(2)}x` : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* A/B TESTING ARENA (STRICT >= 100 IMPRESSIONS GUARDRAIL) */}
      {!compact && (
        <section className="bg-[#0f172a]/75 backdrop-blur-md border border-slate-800/80 rounded-2xl p-4 md:p-5 shadow-xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <FlaskConical size={16} className="text-cyan-400" />
                <span>Đấu Trường A/B Testing (50/50 Deterministic Split — Rào chắn ≥ 100 mẫu)</span>
              </h3>
              <p className="text-[11px] text-[#94a3b8] mt-0.5">
                So sánh trực diện Variant A vs Variant B. Hệ thống chỉ mở khóa gợi ý chốt Bản Thắng khi CẢ HAI biến thể đạt tối thiểu 100 lượt hiển thị hợp lệ.
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-cyan-500/15 border border-cyan-500/35 font-mono text-[11px] font-bold text-cyan-200">
              {abArena.length} chiến dịch A/B
            </span>
          </div>

          {abArena.length === 0 ? (
            <div className="rounded-xl bg-[#090d16]/80 border border-slate-800 p-6 text-center space-y-1.5">
              <FlaskConical size={22} className="mx-auto text-slate-500" />
              <div className="text-xs font-bold text-slate-200">
                Chưa có chiến dịch nào đang bật A/B Testing 50/50
              </div>
              <p className="text-[11px] text-[#94a3b8]">
                Mở tab <strong>✨ AI Marketing Studio</strong> → bật công tắc{' '}
                <strong className="text-cyan-300">🧪 Chạy thử nghiệm A/B Testing (50/50)</strong> và bấm{' '}
                <strong className="text-emerald-300">✨ AI tự sinh Biến thể B đối trọng</strong>!
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {abArena.map((item) => {
                const isCollecting = item.ab_status === 'COLLECTING_SAMPLE';
                const isLocked =
                  item.ab_status === 'PROMOTED' ||
                  item.ab_status === 'WINNER_LOCKED' ||
                  Boolean(item.ab_winner_variant);
                const isReady = item.ab_status === 'WINNER_READY' && !isLocked;
                const progressPct = Math.min(
                  100,
                  Math.round(
                    (item.sample_progress / Math.max(1, item.sample_target)) * 100
                  )
                );
                const winBadgeTarget = item.ab_winner_variant || item.recommended_winner;

                return (
                  <div
                    key={item.campaign_code}
                    className={`rounded-2xl bg-[#090d16]/90 border p-4 space-y-3.5 ${
                      isLocked
                        ? 'border-amber-400/55'
                        : isReady
                          ? 'border-emerald-400/60 shadow-[0_0_20px_rgba(16,185,129,0.14)]'
                          : 'border-slate-800'
                    }`}
                  >
                    {/* Arena Campaign Header */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/35 font-mono text-xs font-bold text-cyan-200">
                          {item.campaign_code}
                        </span>
                        <span className="text-xs sm:text-sm font-extrabold text-white truncate">
                          {item.campaign_title || item.campaign_code}
                        </span>
                        {onOpenCampaignInStudio && (
                          <button
                            type="button"
                            onClick={() => onOpenCampaignInStudio(item.campaign_code)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10.5px] font-bold text-emerald-300 cursor-pointer"
                          >
                            <span>Mở Studio</span>
                            <ExternalLink size={10} />
                          </button>
                        )}
                      </div>

                      <div>
                        {isLocked ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/60 text-[11px] font-extrabold text-amber-200">
                            <Trophy size={12} className="text-amber-300" />
                            <span>ĐÃ CHỐT 100% TRAFFIC: VARIANT {item.ab_winner_variant}</span>
                          </span>
                        ) : isReady ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/60 text-[11px] font-extrabold text-emerald-200">
                            <Sparkles size={12} className="text-emerald-300" />
                            <span>
                              ĐỦ MẪU • ĐỀ XUẤT BẢN THẮNG: VARIANT {item.recommended_winner}
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/40 text-[11px] font-bold text-amber-200">
                            <AlertTriangle size={12} className="text-amber-400" />
                            <span>
                              ĐANG THU THẬP MẪU ({item.sample_progress}/{item.sample_target} imp)
                            </span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Sample Progress Guardrail Bar when COLLECTING_SAMPLE */}
                    {isCollecting && (
                      <div className="rounded-xl bg-amber-500/[0.08] border border-amber-500/35 p-2.5 space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-amber-200">
                          <span className="font-bold">
                            Rào chắn thống kê: cần tối thiểu {item.sample_target} lượt hiển thị trên MỖI biến thể để chốt Bản Thắng
                          </span>
                          <span className="font-mono font-extrabold text-amber-300">
                            {item.sample_progress} / {item.sample_target} ({progressPct}%)
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-900 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-amber-500 to-yellow-300 transition-all"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {/* Side-by-Side Variant A vs Variant B Cards */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {([item.variant_a, item.variant_b] as AbVariantMetrics[]).map((v) => {
                        const isWinnerCard =
                          (isReady || isLocked) && winBadgeTarget === v.variant_key;
                        const isPromotingThis =
                          promotingKey === `${item.campaign_code}:${v.variant_key}`;

                        return (
                          <div
                            key={v.variant_key}
                            className={`rounded-xl border p-3.5 space-y-2.5 transition-all ${
                              isWinnerCard
                                ? 'bg-gradient-to-br from-emerald-950/55 via-[#0f172a] to-amber-950/35 border-emerald-400/65 shadow-[0_0_18px_rgba(16,185,129,0.2)]'
                                : 'bg-[#0f172a]/85 border-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-white">
                                <span
                                  className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-black ${
                                    v.variant_key === 'A'
                                      ? 'bg-cyan-500/20 border border-cyan-400/50 text-cyan-200'
                                      : 'bg-fuchsia-500/20 border border-fuchsia-400/50 text-fuchsia-200'
                                  }`}
                                >
                                  VARIANT {v.variant_key}
                                </span>
                                {v.poster_theme && (
                                  <span className="text-[10.5px] font-mono text-[#94a3b8]">
                                    {v.poster_theme}
                                  </span>
                                )}
                              </span>

                              {isWinnerCard && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-400 text-slate-950 font-extrabold text-[10px] shadow-[0_0_12px_rgba(251,191,36,0.55)]">
                                  <Trophy size={10} />
                                  <span>🏆 WINNER</span>
                                </span>
                              )}
                            </div>

                            {v.headline && (
                              <div className="text-xs font-bold text-slate-100 line-clamp-2">
                                &quot;{v.headline}&quot;
                              </div>
                            )}

                            <div className="grid grid-cols-3 gap-2 text-center">
                              <div className="rounded-lg bg-[#090d16] border border-slate-800 p-2">
                                <div className="text-[9.5px] text-[#94a3b8]">Impressions</div>
                                <div className="font-mono text-xs font-extrabold text-white mt-0.5">
                                  {v.impressions.toLocaleString('vi-VN')}
                                </div>
                              </div>
                              <div className="rounded-lg bg-[#090d16] border border-slate-800 p-2">
                                <div className="text-[9.5px] text-[#94a3b8]">Clicks (CTR)</div>
                                <div className="font-mono text-xs font-extrabold text-emerald-300 mt-0.5">
                                  {v.clicks} ({v.ctr_pct.toFixed(1)}%)
                                </div>
                              </div>
                              <div className="rounded-lg bg-[#090d16] border border-slate-800 p-2">
                                <div className="text-[9.5px] text-[#94a3b8]">Leads / Đơn</div>
                                <div className="font-mono text-xs font-extrabold text-cyan-300 mt-0.5">
                                  {v.lead_submits} / {v.total_conversions}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                              <div className="text-[11px] text-[#94a3b8]">
                                Doanh thu ròng:{' '}
                                <strong className="font-mono text-emerald-400">
                                  {formatVnd(v.net_revenue_vnd)}
                                </strong>
                              </div>

                              {!isLocked && (
                                <button
                                  type="button"
                                  disabled={isCollecting || Boolean(promotingKey)}
                                  title={
                                    isCollecting
                                      ? `Chưa đủ ${item.sample_target} lượt hiển thị trên mỗi biến thể (${item.sample_progress}/${item.sample_target})`
                                      : `Chuyển 100% traffic sang Variant ${v.variant_key}`
                                  }
                                  onClick={() => void handlePromoteAbWinner(item, v.variant_key)}
                                  className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-[11px] font-extrabold transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                                    isWinnerCard
                                      ? 'bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 shadow-lg'
                                      : 'bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200'
                                  }`}
                                >
                                  {isPromotingThis ? (
                                    <Loader2 size={11} className="animate-spin" />
                                  ) : (
                                    <Zap size={11} />
                                  )}
                                  <span>
                                    {isWinnerCard
                                      ? `⚡ Chuyển 100% traffic sang Bản thắng`
                                      : `Chọn Variant ${v.variant_key}`}
                                  </span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
