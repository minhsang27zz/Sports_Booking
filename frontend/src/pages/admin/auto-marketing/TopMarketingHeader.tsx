import React from 'react';
import {
  Plus,
  RefreshCw,
  Megaphone,
  Clock,
  Database,
  Zap,
  Lightbulb,
  Radar,
} from 'lucide-react';
import type { BranchWeatherItem, CreationMode, DatasetMeta, GuardrailsConfig } from './types';
import { formatCountdown } from './types';

interface TopMarketingHeaderProps {
  activeCount?: number;
  draftCount?: number;
  endedCount?: number;
  onCreateNew?: () => void;
  creationMode?: CreationMode;
  onChangeMode?: (mode: CreationMode) => void;
  countdownSeconds?: number;
  scanning?: boolean;
  generating?: boolean;
  datasetsMeta?: DatasetMeta;
  weatherList?: BranchWeatherItem[];
  guardrails?: GuardrailsConfig;
  onScanDataset?: () => void;
  advancedMode?: boolean;
  onChangeAdvancedMode?: (next: boolean) => void;
}

export default function TopMarketingHeader({
  activeCount = 0,
  draftCount = 0,
  endedCount = 0,
  onCreateNew,
  creationMode = 'ADMIN_IDEA_COPILOT',
  onChangeMode,
  countdownSeconds = 525,
  scanning = false,
  generating = false,
  datasetsMeta,
  onScanDataset,
  advancedMode = false,
}: TopMarketingHeaderProps) {
  const isBusy = scanning || generating;
  const formattedRows = Number(datasetsMeta?.historical_rows || 18360).toLocaleString('vi-VN');

  return (
    <header className="bg-[#0f172a]/85 backdrop-blur-md border border-slate-800/90 rounded-2xl px-4 py-3.5 sm:px-5 shadow-xl space-y-3">
      {/* 1-Line Clean Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 shrink-0">
              <Megaphone size={17} />
            </div>
            <h1 className="text-base sm:text-lg font-extrabold tracking-tight text-[#f8fafc] truncate">
              Quảng cáo &amp; Khuyến mãi
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/12 border border-emerald-500/35 text-emerald-200 font-bold">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              <span>Đang hiển thị:</span>
              <strong className="font-mono text-emerald-300">{activeCount}</strong>
            </span>

            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/12 border border-amber-500/35 text-amber-200 font-bold">
              <span className="w-2 h-2 rounded-full bg-amber-400" />
              <span>Bản nháp:</span>
              <strong className="font-mono text-amber-300">{draftCount}</strong>
            </span>

            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800/80 border border-slate-700 text-slate-300 font-semibold">
              <span>Đã kết thúc:</span>
              <strong className="font-mono text-slate-100">{endedCount}</strong>
            </span>
          </div>
        </div>

        {/* Right: Single Standout Emerald CTA */}
        <div className="flex items-center gap-2 shrink-0">
          {onScanDataset && (
            <button
              type="button"
              onClick={onScanDataset}
              disabled={isBusy}
              title="Cập nhật lại dữ liệu gợi ý khung giờ trống mới nhất"
              className="p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-300 hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
            >
              <RefreshCw size={15} className={scanning ? 'animate-spin text-emerald-400' : ''} />
            </button>
          )}

          {onCreateNew && (
            <button
              type="button"
              onClick={onCreateNew}
              className="inline-flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 hover:from-emerald-400 hover:via-teal-300 hover:to-cyan-300 text-slate-950 font-black text-xs sm:text-[13.5px] shadow-[0_0_24px_rgba(16,185,129,0.38)] hover:shadow-[0_0_32px_rgba(6,182,212,0.5)] transition-all whitespace-nowrap cursor-pointer"
            >
              <Plus size={16} className="text-slate-950 stroke-[2.75] shrink-0" />
              <span className="text-slate-950">Tạo quảng cáo mới</span>
            </button>
          )}
        </div>
      </div>

      {/* Optional Technical Bar — ONLY visible when Power User enables Advanced Mode */}
      {advancedMode && (
        <div className="pt-2.5 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            {onChangeMode && (
              <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#090d16] border border-slate-800">
                <button
                  type="button"
                  onClick={() => onChangeMode('ADMIN_IDEA_COPILOT')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-bold cursor-pointer ${
                    creationMode === 'ADMIN_IDEA_COPILOT'
                      ? 'bg-emerald-500/20 text-emerald-200'
                      : 'text-[#94a3b8] hover:text-white'
                  }`}
                >
                  <Lightbulb size={11} />
                  <span>Co-Pilot</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeMode('AUTO_DATASET')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-bold cursor-pointer ${
                    creationMode === 'AUTO_DATASET'
                      ? 'bg-cyan-500/20 text-cyan-200'
                      : 'text-[#94a3b8] hover:text-white'
                  }`}
                >
                  <Radar size={11} />
                  <span>Auto ML</span>
                </button>
              </div>
            )}

            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#090d16] border border-slate-800 text-[#94a3b8]">
              <Database size={11} className="text-cyan-400" />
              <span>Dataset: {formattedRows} mẫu</span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#090d16] border border-slate-800 font-mono text-cyan-300">
              <Clock size={11} />
              <span>{formatCountdown(countdownSeconds)}</span>
            </span>
            {onScanDataset && (
              <button
                type="button"
                onClick={onScanDataset}
                disabled={isBusy}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/45 font-bold text-amber-200 cursor-pointer disabled:opacity-50"
              >
                <Zap size={11} />
                <span>Quét ML ngay</span>
              </button>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
