import React, { useMemo } from 'react';
import DateInput from '../../../components/DateInput';
import { formatDateOnly } from '../../../utils/dateTime';
import {
  RefreshCw,
  ShieldCheck,
  CloudRain,
  CloudSun,
  Sun,
  Clock,
  GitBranch,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Radio,
  Calendar,
  RotateCcw,
} from 'lucide-react';
import type { PricingProposal, BranchWeatherSnapshot } from './types';
import { normalizeSyncStatus } from './types';

interface TopControlHeaderProps {
  proposal: PricingProposal | null;
  activeVersion: number;
  countdownSeconds: number;
  scanning: boolean;
  targetDate: string;
  onTargetDateChange: (date: string) => void;
  selectedBranch: string;
  weatherSimMode: '' | 'rainy' | 'sunny';
  onWeatherSimChange: (mode: '' | 'rainy' | 'sunny') => void;
  onRescanMcp: (overrideWeather?: '' | 'rainy' | 'sunny', overrideDate?: string) => void;
  onSelectVersion: (version: number) => void;
}

function parseRainPct(snap: Partial<BranchWeatherSnapshot>): number {
  if (typeof snap.rain_probability_num === 'number' && !Number.isNaN(snap.rain_probability_num)) {
    return Math.round(snap.rain_probability_num);
  }
  const m = String(snap.rain_probability || '').match(/\d+/);
  return m ? Number(m[0]) : 0;
}

function formatTemp(val: number): string {
  const rounded = Math.round(val * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export default function TopControlHeader({
  proposal,
  activeVersion,
  countdownSeconds,
  scanning,
  targetDate,
  onTargetDateChange,
  selectedBranch,
  weatherSimMode,
  onWeatherSimChange,
  onRescanMcp,
  onSelectVersion,
}: TopControlHeaderProps) {
  const mm = String(Math.floor(countdownSeconds / 60)).padStart(2, '0');
  const ss = String(countdownSeconds % 60).padStart(2, '0');

  // Tổng hợp dữ liệu thời tiết từng chi nhánh từ MCP branch_weather_map / weather_snapshot / items
  const branchWeatherList = useMemo<BranchWeatherSnapshot[]>(() => {
    const byKey = new Map<string, BranchWeatherSnapshot>();
    const rawSources = [proposal?.branch_weather_map, proposal?.weather_snapshot];

    for (const src of rawSources) {
      if (!src || typeof src !== 'object') continue;
      for (const [k, raw] of Object.entries(src)) {
        if (!raw || typeof raw !== 'object') continue;
        const keyDigits = Number(String(k).replace(/[^\d]/g, '')) || 0;
        const bid = Number(raw.branch_id || keyDigits || 0);
        const name = String(raw.branch_name || (bid ? `Chi nhánh #${bid}` : k)).trim();
        const rainNum = parseRainPct(raw);
        const key = bid ? `id:${bid}` : `name:${name.toLowerCase()}`;
        if (!byKey.has(key)) {
          byKey.set(key, {
            branch_id: bid,
            branch_name: name,
            district: raw.district,
            weather_condition: raw.weather_condition || 'sunny',
            condition: raw.condition || 'Ổn định',
            temperature_c: Number(raw.temperature_c ?? 30),
            humidity_percent: raw.humidity_percent,
            rain_probability: raw.rain_probability || `${rainNum}%`,
            rain_probability_num: rainNum,
            is_raining: Boolean(raw.is_raining),
            source: raw.source,
          });
        } else if (bid) {
          const existing = byKey.get(key)!;
          if (
            raw.branch_name &&
            (!existing.branch_name || existing.branch_name.startsWith('Chi nhánh #'))
          ) {
            byKey.set(key, { ...existing, branch_name: String(raw.branch_name).trim() });
          }
        }
      }
    }

    // Bổ sung fallback từ danh sách items nếu có chi nhánh chưa xuất hiện trong weather_snapshot
    const items = proposal?.active_version_data?.items || [];
    for (const it of items) {
      if (!it.branch_name) continue;
      const keyById = it.branch_id ? `id:${it.branch_id}` : '';
      const existsByName = Array.from(byKey.values()).some(
        (w) => w.branch_name.toLowerCase() === it.branch_name.toLowerCase()
      );
      if ((keyById && byKey.has(keyById)) || existsByName) {
        // Nếu entry cũ thiếu tên chuẩn (VD: "Chi nhánh #2"), cập nhật tên thực từ item
        if (keyById && byKey.has(keyById)) {
          const existing = byKey.get(keyById)!;
          if (!existing.branch_name || existing.branch_name.startsWith('Chi nhánh #')) {
            byKey.set(keyById, { ...existing, branch_name: it.branch_name });
          }
        }
        continue;
      }
      const wi = it.weather_info;
      const rainNum = Number(wi?.rain_probability ?? 0);
      const key = keyById || `name:${it.branch_name.toLowerCase()}`;
      byKey.set(key, {
        branch_id: it.branch_id,
        branch_name: it.branch_name,
        weather_condition: wi?.condition || 'sunny',
        condition: wi?.description || 'Ổn định',
        temperature_c: Number(wi?.temperature_c ?? 30),
        rain_probability: `${Math.round(rainNum)}%`,
        rain_probability_num: Math.round(rainNum),
        is_raining: Boolean(wi?.is_raining),
      });
    }

    return Array.from(byKey.values());
  }, [proposal]);

  // Tính nhãn thời tiết & chi nhánh đồng bộ 100% theo bộ lọc chi nhánh đang chọn
  const weatherDisplay = useMemo(() => {
    const items = proposal?.active_version_data?.items || [];

    if (selectedBranch && selectedBranch !== 'ALL') {
      const normalizedTarget = selectedBranch.trim().toLowerCase();
      // Tìm theo tên chi nhánh khớp hoặc theo branch_id của các item thuộc chi nhánh đang chọn
      const matchedItem = items.find(
        (it) => it.branch_name?.trim().toLowerCase() === normalizedTarget
      );
      const matchedWeather =
        branchWeatherList.find(
          (w) => w.branch_name.trim().toLowerCase() === normalizedTarget
        ) ||
        (matchedItem
          ? branchWeatherList.find((w) => w.branch_id === matchedItem.branch_id)
          : undefined);

      if (matchedWeather) {
        const rainPct = parseRainPct(matchedWeather);
        return {
          tempText: `${formatTemp(matchedWeather.temperature_c)}°C`,
          rainText: `Mưa ${rainPct}%`,
          branchLabel: matchedWeather.branch_name,
          isRaining: matchedWeather.is_raining,
          rainNum: rainPct,
          tooltip: `${matchedWeather.branch_name}: ${matchedWeather.condition} • ${formatTemp(matchedWeather.temperature_c)}°C • Xác suất mưa ${rainPct}%`,
        };
      }

      if (matchedItem?.weather_info) {
        const wi = matchedItem.weather_info;
        const rainPct = Math.round(Number(wi.rain_probability || 0));
        return {
          tempText: `${formatTemp(wi.temperature_c)}°C`,
          rainText: `Mưa ${rainPct}%`,
          branchLabel: selectedBranch,
          isRaining: Boolean(wi.is_raining),
          rainNum: rainPct,
          tooltip: `${selectedBranch}: ${wi.description} • ${formatTemp(wi.temperature_c)}°C • Mưa ${rainPct}%`,
        };
      }

      return {
        tempText: '--°C',
        rainText: 'Mưa --%',
        branchLabel: selectedBranch,
        isRaining: false,
        rainNum: 0,
        tooltip: `${selectedBranch}: Đang đồng bộ dữ liệu thời tiết MCP...`,
      };
    }

    // Chế độ "Tất cả chi nhánh" -> Tổng hợp đa chi nhánh, KHÔNG hardcode Quận 1!
    if (branchWeatherList.length === 0) {
      return {
        tempText: '--°C',
        rainText: 'Mưa --%',
        branchLabel: 'Toàn hệ thống',
        isRaining: false,
        rainNum: 0,
        tooltip: 'Đang đồng bộ thời tiết từ MCP get_facility_weather...',
      };
    }

    if (branchWeatherList.length === 1) {
      const only = branchWeatherList[0];
      const rainPct = parseRainPct(only);
      return {
        tempText: `${formatTemp(only.temperature_c)}°C`,
        rainText: `Mưa ${rainPct}%`,
        branchLabel: only.branch_name,
        isRaining: only.is_raining,
        rainNum: rainPct,
        tooltip: `${only.branch_name}: ${only.condition} • ${formatTemp(only.temperature_c)}°C • Mưa ${rainPct}%`,
      };
    }

    const temps = branchWeatherList.map((w) => Number(w.temperature_c || 30));
    const rains = branchWeatherList.map((w) => parseRainPct(w));
    const minTemp = Math.min(...temps);
    const maxTemp = Math.max(...temps);
    const minRain = Math.min(...rains);
    const maxRain = Math.max(...rains);
    const rainyBranches = branchWeatherList.filter((w) => w.is_raining);

    const tempText =
      Math.abs(maxTemp - minTemp) < 0.2
        ? `${formatTemp(minTemp)}°C`
        : `${formatTemp(minTemp)}–${formatTemp(maxTemp)}°C`;
    const rainText =
      minRain === maxRain ? `Mưa ${minRain}%` : `Mưa ${minRain}–${maxRain}%`;
    const tooltipLines = branchWeatherList.map(
      (w) =>
        `• ${w.branch_name}: ${formatTemp(w.temperature_c)}°C, Mưa ${parseRainPct(w)}% (${w.condition})`
    );

    return {
      tempText,
      rainText,
      branchLabel: `Toàn hệ thống (${branchWeatherList.length} chi nhánh)`,
      isRaining: rainyBranches.length > 0,
      rainNum: maxRain,
      tooltip: `Tổng hợp thời tiết ${branchWeatherList.length} chi nhánh:\n${tooltipLines.join('\n')}`,
    };
  }, [branchWeatherList, selectedBranch, proposal]);

  const effectiveSyncStatus = normalizeSyncStatus(
    proposal?.sync_status,
    proposal?.status,
    proposal?.booking_sync_result
  );

  // Khóa cứng rào chắn kinh doanh [60%, 110%] theo chuẩn Anchor Price Protection
  const floorPct = 60;
  const ceilingPct = 110;

  const statusConfig = useMemo(() => {
    if (effectiveSyncStatus === 'REVOKED' || proposal?.status === 'REVOKED') {
      return {
        label: 'Đã khôi phục giá niêm yết',
        cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
        icon: <RotateCcw size={12} className="text-amber-400 shrink-0" />,
        livePulse: false,
      };
    }
    if (effectiveSyncStatus === 'SYNC_FAILED') {
      return {
        label: 'Lỗi đồng bộ Booking Service',
        cls: 'bg-rose-500/20 text-rose-200 border-rose-500/50',
        icon: <AlertTriangle size={13} className="text-rose-400 shrink-0" />,
        livePulse: false,
      };
    }
    if (proposal?.status === 'APPROVED' || effectiveSyncStatus === 'SYNCED') {
      return {
        label: 'Đã duyệt & Đang áp dụng Live',
        cls: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/60 shadow-[0_0_14px_rgba(16,185,129,0.35)]',
        icon: <CheckCircle2 size={13} className="text-emerald-300 shrink-0" />,
        livePulse: true,
      };
    }
    if (proposal?.status === 'REJECTED') {
      return {
        label: 'Đã từ chối đề xuất',
        cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
        icon: <XCircle size={13} className="text-rose-400 shrink-0" />,
        livePulse: false,
      };
    }
    return {
      label: 'Chờ Admin duyệt',
      cls: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
      icon: <AlertTriangle size={13} className="text-orange-400 shrink-0" />,
      livePulse: false,
    };
  }, [proposal?.status, effectiveSyncStatus]);

  // Chống trùng lặp version pill phòng vệ
  const uniqueVersions = useMemo(() => {
    const seen = new Set<number>();
    return (proposal?.versions || []).filter((v) => {
      if (seen.has(v.version)) return false;
      seen.add(v.version);
      return true;
    });
  }, [proposal?.versions]);

  const renderWeatherIcon = () => {
    if (weatherDisplay.isRaining) {
      return <CloudRain size={16} className="text-cyan-400 shrink-0" />;
    }
    if (weatherDisplay.rainNum >= 30) {
      return <CloudSun size={16} className="text-amber-300 shrink-0" />;
    }
    return <Sun size={16} className="text-amber-400 shrink-0" />;
  };

  return (
    <div className="bg-[#0d1424]/92 border border-white/10 rounded-2xl py-2.5 px-4 backdrop-blur-xl shadow-xl space-y-2">
      {/* Hàng 1: Trạng thái MCP Auto-Scan + Ngày áp dụng + Đếm ngược + Quét lại + Thời tiết động + Guardrails */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Trái: MCP Auto-Scan, Ngày áp dụng & Countdown */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/35">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
            </span>
            <span className="text-[11.5px] font-bold text-emerald-300 whitespace-nowrap">
              MCP Auto-Scan: Đang hoạt động
            </span>
          </div>

          {/* Bộ chọn Ngày áp dụng gọn gàng */}
          <label
            title="Chọn ngày áp dụng để AI quét MCP, phê duyệt bảng giá Live hoặc khôi phục giá niêm yết"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900/90 border border-cyan-500/30 hover:border-cyan-400/50 text-[11.5px] text-slate-200 transition-colors"
          >
            <Calendar size={12} className="text-cyan-400 shrink-0" />
            <span className="text-slate-400 whitespace-nowrap hidden sm:inline">Ngày áp dụng:</span>
            <DateInput
              value={targetDate}
              onChange={(e) => {
                if (e.target.value) onTargetDateChange(e.target.value);
              }}
              disabled={scanning}
              aria-label="Ngày áp dụng"
              className="bg-transparent text-cyan-200 font-mono font-bold text-[11.5px] focus:outline-none [color-scheme:dark] cursor-pointer disabled:opacity-50"
            />
          </label>

          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900/90 border border-white/10 text-[11.5px] text-slate-300 whitespace-nowrap">
            <Clock size={12} className="text-cyan-400 shrink-0" />
            <span className="text-slate-400">Quét kế tiếp:</span>
            <span className="font-mono font-bold text-cyan-300">
              {mm}:{ss}
            </span>
          </div>

          {/* Bộ chọn kịch bản thời tiết & nút Quét lại MCP ngay */}
          <div className="flex items-center gap-1.5">
            <select
              value={weatherSimMode}
              onChange={(e) => {
                const v = e.target.value as '' | 'rainy' | 'sunny';
                onWeatherSimChange(v);
                onRescanMcp(v, targetDate);
              }}
              title="Chọn nguồn dữ liệu thời tiết cho lượt quét MCP"
              className="bg-slate-900/90 border border-white/15 rounded-lg px-2 py-1 text-[11.5px] text-slate-200 font-medium focus:outline-none focus:border-cyan-500/50"
            >
              <option value="">Thời tiết thực (API)</option>
              <option value="rainy">Kịch bản: Mưa lớn (85%)</option>
              <option value="sunny">Kịch bản: Nắng đẹp (10%)</option>
            </select>

            <button
              type="button"
              onClick={() => onRescanMcp(weatherSimMode, targetDate)}
              disabled={scanning}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 text-[11.5px] font-bold transition-all disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw size={12} className={scanning ? 'animate-spin' : ''} />
              <span>{scanning ? 'Đang quét...' : 'Quét lại MCP ngay'}</span>
            </button>
          </div>
        </div>

        {/* Phải: Widget Thời tiết động theo Chi nhánh đang chọn + Huy hiệu Guardrails */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            title={weatherDisplay.tooltip}
            className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-900/90 border border-cyan-500/25 whitespace-nowrap"
          >
            {renderWeatherIcon()}
            <div className="flex items-center gap-1.5 text-[11.5px]">
              <span className="font-bold text-white">{weatherDisplay.tempText}</span>
              <span className="text-slate-500">•</span>
              <span className={weatherDisplay.isRaining ? 'text-cyan-300 font-bold' : 'text-slate-300'}>
                {weatherDisplay.rainText}
              </span>
              <span className="hidden sm:inline text-slate-500">•</span>
              <span
                className={`hidden sm:inline truncate max-w-[200px] ${
                  selectedBranch !== 'ALL' ? 'text-cyan-200 font-semibold' : 'text-slate-300'
                }`}
              >
                {weatherDisplay.branchLabel}
              </span>
            </div>
          </div>

          <div
            title="Rào chắn kinh doanh cứng (Hard Business Guardrails): Sàn 60% — Trần 110% so với giá niêm yết cố định (Anchor Price)"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-orange-500/10 border border-orange-500/35 text-[11.5px] whitespace-nowrap"
          >
            <ShieldCheck size={13} className="text-orange-400 shrink-0" />
            <span className="font-bold text-orange-200">
              Guardrails: Sàn {floorPct}% — Trần {ceilingPct}%
            </span>
          </div>
        </div>
      </div>

      {/* Hàng 2: Bộ chọn Phiên bản Đề xuất (Version Pills) & Trạng thái Phê duyệt Live */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 text-[11.5px] text-slate-400">
            <GitBranch size={13} className="text-emerald-400" />
            <span className="font-semibold">Phiên bản:</span>
          </div>

          {uniqueVersions.length > 0 ? (
            <div className="flex items-center gap-1.5 flex-wrap">
              {uniqueVersions.map((v, idx) => {
                const isActive = v.version === activeVersion;
                const isLatest = v.version === proposal?.current_version;
                return (
                  <React.Fragment key={v.version}>
                    <button
                      type="button"
                      onClick={() => onSelectVersion(v.version)}
                      title={v.change_summary}
                      className={`px-2.5 py-0.5 rounded-md text-[11px] font-bold border transition-all flex items-center gap-1 ${
                        isActive
                          ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/60 shadow-sm shadow-emerald-500/20'
                          : 'bg-slate-900/80 text-slate-400 border-white/10 hover:text-slate-200 hover:border-white/25'
                      }`}
                    >
                      <span>{v.label}</span>
                      {isLatest && (
                        <span className="text-[9.5px] px-1 rounded bg-cyan-500/20 text-cyan-300">
                          Mới nhất
                        </span>
                      )}
                    </button>
                    {idx < uniqueVersions.length - 1 && (
                      <span className="text-slate-600 text-[11px] font-bold">→</span>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          ) : (
            <span className="text-[11px] text-slate-500 italic">Đang khởi tạo bản dự kiến v1...</span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {proposal && (
            <span className="text-[11px] font-mono text-slate-400 flex items-center gap-1.5">
              <Radio size={11} className="text-cyan-400 shrink-0" />
              <span>{proposal.proposal_code || proposal.proposal_id}</span>
              <span className="text-slate-600">|</span>
              <span>Ngày {formatDateOnly(proposal.target_date || targetDate)}</span>
            </span>
          )}

          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border whitespace-nowrap transition-all ${statusConfig.cls}`}
          >
            {statusConfig.livePulse && (
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
              </span>
            )}
            {statusConfig.icon}
            <span>{statusConfig.label}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
