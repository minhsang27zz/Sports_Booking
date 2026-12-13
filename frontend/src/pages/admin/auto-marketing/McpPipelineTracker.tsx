import React from 'react';
import {
  Terminal,
  CheckCircle2,
  Clock,
  AlertCircle,
  ArrowRight,
  Lightbulb,
  Database,
  Sparkles,
  Image as ImageIcon,
  Send,
  Activity,
  Loader2,
} from 'lucide-react';
import type { McpPipelineStep, RegenerateScope } from './types';

interface McpPipelineTrackerProps {
  steps: McpPipelineStep[];
  scanning: boolean;
  generating: boolean;
  regeneratingScope?: RegenerateScope | null;
  publishing: boolean;
  traceId?: string | null;
  onOpenTrace: (stepIdx?: number) => void;
}

const STAGE_ICONS: Record<string, React.ReactNode> = {
  mcp_get_admin_or_low_occupancy_context: <Lightbulb size={14} className="text-amber-400 shrink-0" />,
  mcp_enrich_marketing_context: <Database size={14} className="text-cyan-400 shrink-0" />,
  mcp_generate_campaign_content: <Sparkles size={14} className="text-emerald-400 shrink-0" />,
  mcp_render_campaign_poster_png: <ImageIcon size={14} className="text-amber-300 shrink-0" />,
  mcp_stage_campaign_for_publish: <Send size={14} className="text-emerald-400 shrink-0" />,
};

export default function McpPipelineTracker({
  steps,
  scanning,
  generating,
  regeneratingScope = null,
  publishing,
  traceId,
  onOpenTrace,
}: McpPipelineTrackerProps) {
  const totalLatency = steps.reduce((sum, s) => sum + Number(s.latency_ms || 0), 0);
  const completedCount = steps.filter(
    (s) => s.status === 'SUCCESS' || s.status === 'COMPLETED'
  ).length;

  const resolveVisualStatus = (step: McpPipelineStep) => {
    if (scanning && step.step_index === 1) return 'RUNNING';
    if (generating) {
      if (regeneratingScope === 'POSTER_ONLY') {
        if (step.step_index === 4) return 'RUNNING';
      } else if (regeneratingScope === 'CONTENT_ONLY') {
        if (step.step_index === 3) return 'RUNNING';
      } else if (step.step_index <= 4) {
        return 'RUNNING';
      }
    }
    if (publishing && step.step_index === 5) return 'RUNNING';
    return step.status;
  };

  return (
    <section className="bg-[#0f172a]/75 backdrop-blur-md border border-slate-800/80 rounded-2xl hover:border-slate-700/80 transition-colors p-4 shadow-xl">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="p-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/35 text-cyan-400 shrink-0">
            <Activity size={15} />
          </div>
          <h2 className="text-sm font-extrabold text-[#f8fafc] tracking-tight">
            MCP 5-Stage Pipeline Tracker
          </h2>
          <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/30 text-[10.5px] font-mono font-bold text-cyan-300">
            JSON-RPC 2.0
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#090d16]/85 border border-slate-800 text-[10.5px] font-mono text-[#94a3b8]">
            <span className="text-emerald-400 font-bold">{completedCount}/5</span>
            <span className="text-[#94a3b8]">stages</span>
            <span className="text-slate-700">•</span>
            <span className="text-cyan-300 font-bold">{totalLatency.toFixed(0)} ms</span>
          </span>
          {traceId && (
            <span className="hidden md:inline-flex px-2 py-0.5 rounded-md bg-[#090d16]/80 border border-slate-800 text-[10px] font-mono text-[#94a3b8]">
              Trace: {traceId}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onOpenTrace(0)}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-xs font-mono font-bold text-cyan-200 transition-all shrink-0 self-start sm:self-auto cursor-pointer"
        >
          <Terminal size={13} className="text-cyan-300 shrink-0" />
          <span className="text-cyan-200">&gt;_ Xem JSON-RPC &amp; 8-Layer Trace</span>
        </button>
      </div>

      {/* Horizontal 5-Stage Bar */}
      <div className="overflow-x-auto pb-1.5 [scrollbar-width:thin] [scrollbar-color:rgba(6,182,212,0.35)_transparent]">
        <div className="flex items-stretch gap-2 min-w-[1000px]">
          {steps.map((step, idx) => {
            const vStatus = resolveVisualStatus(step);
            const isSuccess = vStatus === 'SUCCESS' || vStatus === 'COMPLETED';
            const isRunning = vStatus === 'RUNNING';
            const isError = vStatus === 'ERROR';

            const borderTone = isRunning
              ? 'border-cyan-400/75 bg-cyan-500/10 shadow-[0_0_16px_rgba(6,182,212,0.22)]'
              : isSuccess
                ? 'border-emerald-500/40 bg-[#090d16]/85 hover:border-emerald-400/65'
                : isError
                  ? 'border-rose-500/50 bg-rose-950/30 hover:border-rose-400/70'
                  : 'border-slate-800/90 bg-[#090d16]/65 hover:border-slate-700';

            return (
              <React.Fragment key={step.tool_name}>
                <button
                  type="button"
                  onClick={() => onOpenTrace(idx)}
                  title={`${step.label} (${step.tool_name}) — ${step.output_summary}`}
                  className={`flex-1 min-w-[180px] text-left rounded-xl border p-2.5 transition-all cursor-pointer group ${borderTone}`}
                >
                  <div className="flex items-center justify-between gap-1.5 mb-1.5">
                    <div className="inline-flex items-center gap-1.5 min-w-0">
                      <span className="p-1 rounded-lg bg-slate-900/90 border border-slate-800 shrink-0">
                        {STAGE_ICONS[step.tool_name] || (
                          <Activity size={13} className="text-cyan-400" />
                        )}
                      </span>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[#94a3b8]">
                        Stage {step.step_index}
                      </span>
                    </div>

                    {isRunning ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/20 text-[10px] font-mono font-bold text-cyan-300 shrink-0">
                        <Loader2 size={10} className="animate-spin text-cyan-300" />
                        <span className="text-cyan-300">RUN</span>
                      </span>
                    ) : isSuccess ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono font-bold text-emerald-300 shrink-0">
                        <CheckCircle2 size={10} className="text-emerald-400" />
                        <span className="text-emerald-300">
                          {step.latency_ms > 0 ? `${step.latency_ms}ms` : 'OK'}
                        </span>
                      </span>
                    ) : isError ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/20 text-[10px] font-mono font-bold text-rose-300 shrink-0">
                        <AlertCircle size={10} className="text-rose-400" />
                        <span className="text-rose-300">ERR</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800/80 border border-slate-700/80 text-[10px] font-mono text-[#94a3b8] shrink-0">
                        <Clock size={10} className="text-slate-400" />
                        <span className="text-[#94a3b8]">
                          {step.step_index === 5 ? 'Chờ duyệt' : 'Idle'}
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="font-mono text-[11px] font-bold text-cyan-200 group-hover:text-cyan-100 truncate">
                    {step.label}
                  </div>
                  <div className="text-[10px] font-mono text-[#94a3b8] truncate mt-0.5">
                    {step.tool_name}
                  </div>
                </button>

                {idx < steps.length - 1 && (
                  <div className="flex items-center justify-center shrink-0 px-0.5">
                    <ArrowRight
                      size={14}
                      className={
                        isSuccess
                          ? 'text-emerald-400/80'
                          : isRunning
                            ? 'text-cyan-400 animate-pulse'
                            : 'text-slate-600'
                      }
                    />
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </section>
  );
}
