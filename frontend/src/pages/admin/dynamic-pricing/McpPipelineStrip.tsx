import React, { useState } from 'react';
import {
  CloudSun,
  CalendarCheck2,
  BarChart3,
  Cpu,
  CheckCircle2,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Terminal,
  X,
  ShieldCheck,
  Clock,
} from 'lucide-react';
import type { McpExecutionStep } from './types';

interface McpPipelineStripProps {
  steps: McpExecutionStep[];
  traceId?: string;
  scanning?: boolean;
}

const TOOL_ICONS: Record<string, React.ReactNode> = {
  get_facility_weather: <CloudSun size={14} className="text-cyan-400" />,
  check_field_availability: <CalendarCheck2 size={14} className="text-emerald-400" />,
  view_financial_revenue: <BarChart3 size={14} className="text-orange-400" />,
  get_dynamic_price: <Cpu size={14} className="text-violet-400" />,
};

const TOOL_SHORT_NAMES: Record<string, string> = {
  get_facility_weather: '1. Weather',
  check_field_availability: '2. Availability',
  view_financial_revenue: '3. Revenue',
  get_dynamic_price: '4. DynamicPrice',
};

const DEFAULT_LOADING_STEPS: McpExecutionStep[] = [
  {
    step_index: 1,
    tool_name: 'get_facility_weather',
    label: 'Quét Thời Tiết Chi Nhánh',
    source_service: 'OpenWeatherMap API / Cache',
    status: 'RUNNING',
    latency_ms: 0,
    trace_id: '',
    rbac_check: 'Checking...',
    output_summary: 'Đang gọi MCP get_facility_weather...',
    jsonrpc_request: {},
    raw_output: {},
  },
  {
    step_index: 2,
    tool_name: 'check_field_availability',
    label: 'Kiểm Tra Công Suất Sân Trống',
    source_service: 'Catalog (5001) & Booking (5002)',
    status: 'RUNNING',
    latency_ms: 0,
    trace_id: '',
    rbac_check: 'Checking...',
    output_summary: 'Đang lấy danh sách sân và chỗ trống...',
    jsonrpc_request: {},
    raw_output: {},
  },
  {
    step_index: 3,
    tool_name: 'view_financial_revenue',
    label: 'Tổng Hợp Doanh Thu',
    source_service: 'Booking & Finance (5002)',
    status: 'RUNNING',
    latency_ms: 0,
    trace_id: '',
    rbac_check: 'Checking...',
    output_summary: 'Đang tổng hợp doanh thu thực tế...',
    jsonrpc_request: {},
    raw_output: {},
  },
  {
    step_index: 4,
    tool_name: 'get_dynamic_price',
    label: 'Random Forest & Rule Engine',
    source_service: 'AI Service (5004)',
    status: 'RUNNING',
    latency_ms: 0,
    trace_id: '',
    rbac_check: 'Checking...',
    output_summary: 'Đang tính bảng giá dự kiến v1...',
    jsonrpc_request: {},
    raw_output: {},
  },
];

export default function McpPipelineStrip({
  steps = [],
  traceId,
  scanning = false,
}: McpPipelineStripProps) {
  // Mặc định THU GỌN dạng thanh 1 dòng để tiết kiệm ~130px chiều cao ở mức zoom 100%
  const [expanded, setExpanded] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedStepIdx, setSelectedStepIdx] = useState<number>(0);

  const displaySteps = steps.length > 0 ? steps : DEFAULT_LOADING_STEPS;
  const totalLatency = steps.reduce((acc, s) => acc + Number(s.latency_ms || 0), 0);

  return (
    <>
      <div className="bg-[#0b1120]/92 border border-cyan-500/20 rounded-2xl py-2 px-3.5 backdrop-blur-xl shadow-lg">
        {/* Thanh ngang 1 dòng gọn gàng (Compact Bar) */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Trái: Nhãn MCP + 4 pill trạng thái ngắn trên 1 hàng */}
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 text-[10.5px] font-bold font-mono shrink-0">
              MCP JSON-RPC 2.0
            </span>

            <div className="flex flex-wrap items-center gap-1">
              {displaySteps.map((step, idx) => (
                <React.Fragment key={step.tool_name}>
                  <button
                    type="button"
                    onClick={() => {
                      if (steps.length > 0) {
                        setSelectedStepIdx(idx);
                        setDrawerOpen(true);
                      }
                    }}
                    title={`${step.tool_name} (${step.latency_ms}ms) — ${step.output_summary}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-950/85 hover:bg-slate-900 border border-white/10 hover:border-cyan-500/40 text-[11px] transition-all whitespace-nowrap"
                  >
                    {scanning ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                    ) : (
                      <CheckCircle2 size={11} className="text-emerald-400 shrink-0" />
                    )}
                    <span className="font-mono font-semibold text-slate-200">
                      {TOOL_SHORT_NAMES[step.tool_name] || step.tool_name}
                    </span>
                    <span className="font-mono text-[10px] text-emerald-300 font-bold">
                      {step.latency_ms}ms
                    </span>
                  </button>
                  {idx < displaySteps.length - 1 && (
                    <ChevronRight size={12} className="text-slate-600 shrink-0 hidden sm:inline" />
                  )}
                </React.Fragment>
              ))}
            </div>
          </div>

          {/* Phải: Tổng độ trễ + Nút Chi tiết 4 bước + Nút Xem JSON-RPC Trace */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="text-[11px] text-slate-400 flex items-center gap-1 whitespace-nowrap">
              <Clock size={11} className="text-emerald-400" />
              <span>Tổng:</span>
              <strong className="font-mono text-emerald-300">{totalLatency.toFixed(1)} ms</strong>
            </span>

            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-[11px] font-semibold text-slate-200 transition-all whitespace-nowrap"
            >
              <span>{expanded ? 'Thu gọn' : 'Chi tiết 4 bước'}</span>
              {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            <button
              type="button"
              onClick={() => {
                setSelectedStepIdx(0);
                setDrawerOpen(true);
              }}
              disabled={steps.length === 0}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/35 text-[11px] font-bold text-cyan-200 transition-all disabled:opacity-40 whitespace-nowrap"
            >
              <Terminal size={12} />
              <span>Xem JSON-RPC Trace</span>
            </button>
          </div>
        </div>

        {/* Chế độ Mở Rộng (4 thẻ lớn chi tiết) — chỉ bung khi bấm "Chi tiết 4 bước ▾" */}
        {expanded && (
          <div className="mt-2.5 pt-2.5 border-t border-white/10 space-y-2">
            {traceId && (
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  Đường Ống Thực Thi MCP Thời Gian Thực (4 Read Tools chuẩn JSON-RPC 2.0)
                </span>
                <span className="font-mono bg-slate-900/90 px-2 py-0.5 rounded border border-white/10">
                  Trace: <strong className="text-cyan-300">{traceId}</strong>
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5">
              {displaySteps.map((step, idx) => (
                <button
                  key={step.tool_name}
                  type="button"
                  onClick={() => {
                    if (steps.length > 0) {
                      setSelectedStepIdx(idx);
                      setDrawerOpen(true);
                    }
                  }}
                  className="group relative text-left bg-slate-950/80 hover:bg-slate-900/90 border border-white/10 hover:border-cyan-500/40 rounded-xl p-3 transition-all"
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="p-1.5 rounded-lg bg-white/5 border border-white/10 shrink-0">
                        {TOOL_ICONS[step.tool_name] || <Cpu size={14} className="text-cyan-400" />}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[11px] font-mono font-bold text-cyan-300 truncate">
                          {step.step_index}. {step.tool_name}
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">
                          {step.source_service}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {scanning ? (
                        <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                      ) : (
                        <CheckCircle2 size={13} className="text-emerald-400" />
                      )}
                      <span className="text-[10px] font-mono font-bold text-emerald-300">
                        {step.latency_ms}ms
                      </span>
                    </div>
                  </div>

                  <div className="text-[11.5px] text-slate-300 line-clamp-2 leading-snug pl-0.5">
                    {step.output_summary}
                  </div>

                  {idx < 3 && (
                    <ChevronRight
                      size={14}
                      className="hidden xl:block absolute -right-2.5 top-1/2 -translate-y-1/2 text-cyan-500/60 z-10 bg-[#0b1120] rounded-full"
                    />
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Drawer / Modal xem chi tiết JSON-RPC 2.0 Trace & RBAC */}
      {drawerOpen && steps.length > 0 && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm">
          <div className="w-full max-w-2xl bg-[#090d16] border-l border-cyan-500/30 h-full flex flex-col shadow-2xl">
            <div className="flex items-center justify-between p-4 border-b border-white/10 bg-[#0d1424] shrink-0">
              <div>
                <div className="flex items-center gap-2">
                  <Terminal size={17} className="text-cyan-400" />
                  <h3 className="text-sm font-bold text-white">
                    Chi Tiết Vết Thực Thi MCP JSON-RPC 2.0 &amp; Kiểm Duyệt RBAC
                  </h3>
                </div>
                <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                  Trace ID: {traceId} • Tổng độ trễ: {totalLatency.toFixed(1)} ms
                </p>
              </div>
              <button
                onClick={() => setDrawerOpen(false)}
                className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex gap-1.5 p-3 border-b border-white/10 overflow-x-auto bg-slate-950/60 shrink-0">
              {steps.map((s, idx) => (
                <button
                  key={s.tool_name}
                  onClick={() => setSelectedStepIdx(idx)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold border whitespace-nowrap transition-all ${
                    selectedStepIdx === idx
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/60'
                      : 'bg-slate-900 text-slate-400 border-white/10 hover:text-white'
                  }`}
                >
                  {s.step_index}. {s.tool_name} ({s.latency_ms}ms)
                </button>
              ))}
            </div>

            {steps[selectedStepIdx] && (
              <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="p-3 rounded-xl bg-slate-900/80 border border-white/10">
                    <div className="text-[10px] text-slate-400">Nguồn Microservice</div>
                    <div className="font-bold text-white mt-0.5">
                      {steps[selectedStepIdx].source_service}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
                    <div className="text-[10px] text-emerald-300 flex items-center gap-1">
                      <ShieldCheck size={12} /> Contextual RBAC
                    </div>
                    <div className="font-bold text-emerald-200 mt-0.5">
                      {steps[selectedStepIdx].rbac_check}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30">
                    <div className="text-[10px] text-cyan-300">Trạng thái &amp; Độ trễ</div>
                    <div className="font-bold text-cyan-200 mt-0.5">
                      {steps[selectedStepIdx].status} • {steps[selectedStepIdx].latency_ms} ms
                    </div>
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-bold text-cyan-300 mb-1.5">
                    1. JSON-RPC 2.0 Request Payload (method: &quot;tools/call&quot;)
                  </div>
                  <pre className="p-3.5 rounded-xl bg-slate-950 border border-white/10 text-[11px] font-mono text-emerald-300 overflow-x-auto leading-relaxed">
                    {JSON.stringify(steps[selectedStepIdx].jsonrpc_request, null, 2)}
                  </pre>
                </div>

                <div>
                  <div className="text-[11px] font-bold text-orange-300 mb-1.5">
                    2. Kết Quả Trả Về Từ Microservice (Đã Kiểm Duyệt PII &amp; RBAC)
                  </div>
                  <pre className="p-3.5 rounded-xl bg-slate-950 border border-white/10 text-[11px] font-mono text-slate-200 overflow-x-auto max-h-[360px] leading-relaxed">
                    {JSON.stringify(steps[selectedStepIdx].raw_output, null, 2)}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
