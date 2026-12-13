import React, { useState, useMemo } from 'react';
import {
  Clock,
  Zap,
  CloudRain,
  Sun,
  CloudSun,
  MapPin,
  Loader2,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  Sparkles,
} from 'lucide-react';
import type { CreationMode, DatasetMeta, VacantSlotItem } from './types';
import { formatVnd } from './types';

interface VacantSlotsRadarProps {
  slots: VacantSlotItem[];
  selectedSlotId: string | null;
  creationMode: CreationMode;
  scanning: boolean;
  generating: boolean;
  datasetsMeta: DatasetMeta;
  onSelectSlot: (slot: VacantSlotItem) => void;
  onQuickDraftFromSlot?: (slot: VacantSlotItem) => void;
  advancedMode?: boolean;
}

const DEFAULT_VISIBLE_COUNT = 3;

export default function VacantSlotsRadar({
  slots,
  selectedSlotId,
  creationMode,
  scanning,
  generating,
  datasetsMeta,
  onSelectSlot,
  onQuickDraftFromSlot,
  advancedMode = false,
}: VacantSlotsRadarProps) {
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [showAll, setShowAll] = useState<boolean>(false);

  const branchOptions = useMemo(() => {
    return Array.from(new Set(slots.map((s) => s.branch_name).filter(Boolean)));
  }, [slots]);

  const filteredSlots = useMemo(() => {
    if (branchFilter === 'ALL') return slots;
    return slots.filter((s) => s.branch_name === branchFilter);
  }, [slots, branchFilter]);

  const displayedSlots = useMemo(() => {
    if (showAll) return filteredSlots;
    return filteredSlots.slice(0, DEFAULT_VISIBLE_COUNT);
  }, [filteredSlots, showAll]);

  const hiddenCount = Math.max(0, filteredSlots.length - DEFAULT_VISIBLE_COUNT);
  const maeDisplay = Number(datasetsMeta.rf_mae || 0.0446).toFixed(4);
  const wapeDisplay = Number(datasetsMeta.rf_wape || 8.02).toFixed(2);

  return (
    <section className="bg-[#0f172a]/75 backdrop-blur-md border border-slate-800/85 rounded-2xl p-4 shadow-xl space-y-3">
      {/* Compact Plain-Vietnamese Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="p-1.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-400 shrink-0">
              <Clock size={15} />
            </div>
            <h2 className="text-sm font-extrabold text-[#f8fafc] leading-snug">
              Khung Giờ Đang Trống Sân — Gợi Ý Giảm Giá Nhanh
            </h2>
            {filteredSlots.length > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[11px] font-bold text-amber-300">
                {filteredSlots.length} khung giờ tốt
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-[#94a3b8] mt-1 leading-relaxed">
            {advancedMode ? (
              <>
                Dự báo tỷ lệ lấp đầy thấp (&lt;45%) • Random Forest (MAE{' '}
                <span className="font-mono font-bold text-cyan-300">{maeDisplay}</span> / WAPE{' '}
                <span className="font-mono font-bold text-cyan-300">{wapeDisplay}%</span>)
              </>
            ) : (
              'Hệ thống tự tìm các khung giờ đang ít khách đặt nhất — bấm 1 nút để điền sẵn vào mẫu khuyến mãi.'
            )}
          </p>
        </div>

        {/* Branch Quick Filter Chips */}
        {branchOptions.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setBranchFilter('ALL');
                setShowAll(false);
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                branchFilter === 'ALL'
                  ? 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200'
                  : 'bg-[#090d16]/75 border-slate-800 text-[#94a3b8] hover:text-white'
              }`}
            >
              Tất cả
            </button>
            {branchOptions.map((bName) => (
              <button
                key={bName}
                type="button"
                onClick={() => {
                  setBranchFilter(bName);
                  setShowAll(false);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                  branchFilter === bName
                    ? 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200'
                    : 'bg-[#090d16]/75 border-slate-800 text-[#94a3b8] hover:text-white'
                }`}
              >
                {bName.replace(/^SPORTY\s+/i, '')}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Horizontal 3-Column Strip */}
      {scanning && displayedSlots.length === 0 ? (
        <div className="py-6 text-center rounded-xl bg-[#090d16]/75 border border-slate-800 space-y-2">
          <Loader2 size={20} className="animate-spin text-emerald-400 mx-auto" />
          <div className="text-xs font-semibold text-slate-300">
            Đang tìm các khung giờ còn nhiều sân trống...
          </div>
        </div>
      ) : displayedSlots.length === 0 ? (
        <div className="py-5 px-4 text-center rounded-xl bg-[#090d16]/70 border border-slate-800 text-xs text-[#94a3b8]">
          Hiện tại các khung giờ đều đang kín khách tốt. Bạn vẫn có thể tự nhập chương trình khuyến mãi ở bên dưới!
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {displayedSlots.map((slot) => {
              const isSelected = selectedSlotId === slot.slot_id;
              const isVeryEmpty =
                slot.severity.toLowerCase().includes('nặng') || slot.occupancy_pct <= 27;
              const hasFacilityNotice =
                slot.facility_safety_status === 'CRITICAL_ALERT' ||
                slot.facility_safety_status === 'WARNING' ||
                slot.maintenance_alert;

              const WeatherIcon = slot.is_raining
                ? CloudRain
                : slot.rain_probability_num >= 30
                  ? CloudSun
                  : Sun;

              const vacancyHeadline = isVeryEmpty
                ? 'Còn rất nhiều sân trống'
                : 'Còn nhiều sân trống';

              return (
                <div
                  key={slot.slot_id}
                  className={`rounded-xl border p-3.5 flex flex-col justify-between gap-3 transition-all ${
                    isSelected
                      ? 'bg-emerald-500/[0.1] border-emerald-400/70 shadow-[0_0_20px_rgba(16,185,129,0.18)]'
                      : 'bg-[#090d16]/85 border-slate-800/90 hover:border-slate-600'
                  }`}
                >
                  <div className="space-y-2">
                    {/* Top Row: Branch & Sport */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <MapPin size={13} className="text-emerald-400 shrink-0" />
                        <span className="text-xs font-extrabold text-[#f8fafc] truncate">
                          {slot.branch_name}
                        </span>
                      </div>
                      <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-400/35 text-[10.5px] font-bold text-cyan-200 shrink-0">
                        {slot.sport_type}
                      </span>
                    </div>

                    {/* Plain-Vietnamese Human Summary */}
                    <p className="text-xs text-slate-200 leading-relaxed">
                      <strong className="font-mono text-white">{slot.applicable_time_window}</strong>{' '}
                      • <span className="text-amber-200 font-semibold">{vacancyHeadline}</span> — Gợi ý giảm{' '}
                      <strong className="text-emerald-300 font-extrabold">
                        {slot.recommended_discount_pct}%
                      </strong>
                    </p>

                    {/* Price + Weather + Optional Advanced Occupancy */}
                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                      <div className="font-mono flex items-center gap-1.5">
                        <span className="text-slate-500 line-through">
                          {formatVnd(slot.base_price)}
                        </span>
                        <span className="text-slate-600">→</span>
                        <span className="font-extrabold text-emerald-400">
                          {formatVnd(slot.discounted_price)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[10.5px] text-[#94a3b8]">
                          <WeatherIcon
                            size={11}
                            className={slot.is_raining ? 'text-cyan-400' : 'text-amber-400'}
                          />
                          <span>{slot.weather_label}</span>
                        </span>
                        {advancedMode && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-[10px] font-bold text-amber-300">
                            {slot.occupancy_pct}%
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Friendly Facility Notice (only when relevant) */}
                    {hasFacilityNotice && slot.safety_advisory && (
                      <div className="px-2.5 py-1.5 rounded-lg bg-rose-950/45 border border-rose-500/35 text-[10.5px] text-rose-200 flex items-start gap-1.5 leading-snug">
                        <ShieldAlert size={12} className="text-rose-400 shrink-0 mt-0.5" />
                        <span className="line-clamp-2">{slot.safety_advisory}</span>
                      </div>
                    )}
                  </div>

                  {/* Crisp Action Buttons */}
                  <div className="flex items-center gap-2 pt-2 border-t border-slate-800/80">
                    <button
                      type="button"
                      onClick={() => onSelectSlot(slot)}
                      className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-emerald-500/25 border-emerald-400/70 text-emerald-100'
                          : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/45 text-emerald-200'
                      }`}
                    >
                      {isSelected ? (
                        <>
                          <CheckCircle2 size={13} className="text-emerald-300 shrink-0" />
                          <span>Đang dùng khung giờ này</span>
                        </>
                      ) : (
                        <>
                          <Zap size={13} className="text-emerald-300 shrink-0" />
                          <span>⚡ Dùng khung giờ này</span>
                        </>
                      )}
                    </button>

                    {(advancedMode || creationMode === 'AUTO_DATASET') && onQuickDraftFromSlot && (
                      <button
                        type="button"
                        disabled={generating}
                        title="Tạo ngay bài đăng & Poster tự động cho khung giờ này"
                        onClick={() => onQuickDraftFromSlot(slot)}
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/45 text-[11px] font-extrabold text-cyan-200 disabled:opacity-45 cursor-pointer shrink-0"
                      >
                        <Sparkles size={12} />
                        <span>Tạo ngay</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {hiddenCount > 0 && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => setShowAll((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-xs font-bold text-slate-200 transition-colors cursor-pointer"
              >
                {showAll ? (
                  <>
                    <ChevronUp size={14} className="text-cyan-400" />
                    <span>Thu gọn còn 3 khung giờ nổi bật</span>
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} className="text-emerald-400" />
                    <span>Xem thêm {hiddenCount} khung giờ trống khác</span>
                  </>
                )}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
