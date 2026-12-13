import React from 'react';
import { formatDateOnly, formatTime } from '../../../utils/dateTime';
import { Flame, Clock, Info } from 'lucide-react';
import type { ModelAnalyticsData, HeatmapCell } from './types';
import { formatVnd } from './types';

interface ForecastHeatmapTabProps {
  analytics: ModelAnalyticsData | null;
  loading: boolean;
}

export default function ForecastHeatmapTab({ analytics, loading }: ForecastHeatmapTabProps) {
  if (loading || !analytics?.heatmap) {
    return (
      <div className="p-8 text-center text-xs text-slate-400 bg-slate-950/60 rounded-xl border border-white/10">
        Đang chạy Random Forest dự báo lưới Heatmap 7 ngày × 9 khung giờ...
      </div>
    );
  }

  const { hours, rows } = analytics.heatmap;

  const getCellStyle = (cell: HeatmapCell) => {
    if (cell.is_overloaded) {
      return 'bg-gradient-to-br from-rose-600/80 to-orange-600/75 border-rose-400/70 text-white shadow-md shadow-rose-500/20';
    }
    if (cell.occupancy_pct >= 75) {
      return 'bg-orange-500/30 border-orange-500/45 text-orange-100';
    }
    if (cell.occupancy_pct >= 40) {
      return 'bg-cyan-500/20 border-cyan-500/35 text-cyan-100';
    }
    return 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200';
  };

  return (
    <div className="space-y-3.5">
      {/* Thanh chú giải trực quan & Giải thích >100% */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-slate-950/75 border border-white/10 rounded-xl p-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300">
            <span className="w-3 h-3 rounded bg-emerald-500/35 border border-emerald-400/60" />
            Thấp điểm (&lt;40% • Giảm giá)
          </span>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-cyan-300">
            <span className="w-3 h-3 rounded bg-cyan-500/30 border border-cyan-400/60" />
            Ổn định (40%–75%)
          </span>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-orange-300">
            <span className="w-3 h-3 rounded bg-orange-500/40 border border-orange-400/70" />
            Cao điểm (75%–100%)
          </span>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-rose-300 font-bold">
            <Flame size={13} className="text-rose-400" />
            &gt;100%: Quá tải nhu cầu (Cháy sân)
          </span>
        </div>

        <span className="inline-flex items-center gap-1.5 text-[11px] text-cyan-300 font-semibold shrink-0">
          <Clock size={12} />
          Viền sáng = Khung giờ hiện tại ({analytics.current_hour_label})
        </span>
      </div>

      {/* Lưới Heatmap 7 ngày x 9 khung giờ hiển thị đồng thời % dự báo + giá dự kiến */}
      <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#090d16]/85 p-3">
        <table className="w-full border-separate border-spacing-1.5 min-w-[760px]">
          <thead>
            <tr>
              <th className="text-left text-[11px] font-bold text-slate-400 px-2 py-1.5 w-24">
                Ngày / Giờ
              </th>
              {hours.map((h) => (
                <th
                  key={h}
                  className="text-center text-[11px] font-mono font-bold text-slate-300 px-1 py-1.5"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.day_index}>
                <td className="px-2 py-1 text-xs font-bold text-white whitespace-nowrap">
                  <div>{row.day_label}</div>
                  <div className="text-[10px] font-mono text-slate-500">{formatDateOnly(row.date)}</div>
                </td>
                {row.cells.map((cell) => (
                  <td key={`${row.day_index}-${cell.hour}`} className="p-0">
                    <div
                      title={`${cell.day_label} (${formatDateOnly(cell.date)}) ${formatTime(cell.time_label)} | Nhu cầu ML: ${cell.occupancy_pct}% | Giá dự kiến: ${formatVnd(cell.proposed_price)} (${cell.adjustment_percent > 0 ? '+' : ''}${cell.adjustment_percent}%) | Quy tắc: ${cell.triggered_rule}${cell.is_overloaded ? ' — QUÁ TẢI NHU CẦU (CHÁY SÂN)' : ''}`}
                      className={`relative rounded-lg border px-1.5 py-2 text-center transition-all hover:scale-[1.03] ${getCellStyle(cell)} ${
                        cell.is_current_slot
                          ? 'ring-2 ring-cyan-400 ring-offset-2 ring-offset-[#090d16] shadow-lg shadow-cyan-500/30'
                          : ''
                      }`}
                    >
                      {cell.is_current_slot && (
                        <span className="absolute -top-2 left-1/2 -translate-x-1/2 px-1.5 py-0.2 rounded-full bg-cyan-400 text-slate-950 text-[8px] font-black uppercase tracking-tight">
                          HIỆN TẠI
                        </span>
                      )}

                      <div className="flex items-center justify-center gap-0.5 text-xs font-extrabold">
                        {cell.is_overloaded && <Flame size={11} className="text-amber-300 shrink-0" />}
                        <span>{Math.round(cell.occupancy_pct)}%</span>
                      </div>

                      <div className="text-[10px] font-mono font-semibold opacity-90 mt-0.5">
                        {(cell.proposed_price / 1000).toFixed(0)}k
                      </div>
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Ghi chú học thuật rõ ràng cho người mới */}
      <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-[11px] text-rose-200 leading-relaxed">
        <Info size={15} className="text-rose-400 shrink-0 mt-0.5" />
        <div>
          <strong className="text-white">Lưu ý về ô có tỷ lệ &gt; 100% (Quá tải nhu cầu — Cháy sân):</strong>{' '}
          Chỉ số này phản ánh lượng khách muốn đặt sân vào giờ vàng cuối tuần vượt quá công suất vật lý 100% của cụm sân.
          Hệ thống AI tự động áp mức trần an toàn <strong>110% (+10%)</strong> để tối ưu doanh thu mà vẫn đảm bảo không gây phản cảm cho khách hàng.
        </div>
      </div>
    </div>
  );
}
