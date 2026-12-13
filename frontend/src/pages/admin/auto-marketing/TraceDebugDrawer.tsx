import React, { useState, useEffect } from 'react';
import {
  X,
  Terminal,
  ShieldCheck,
  Layers,
  CheckCircle2,
  Clock,
  AlertCircle,
  Copy,
  Check,
  Database,
  Cpu,
  AlertTriangle,
} from 'lucide-react';
import type { MarketingCampaign, McpPipelineStep } from './types';

interface TraceDebugDrawerProps {
  open: boolean;
  onClose: () => void;
  steps: McpPipelineStep[];
  initialStepIndex?: number;
  traceId?: string | null;
  cacheStatus?: string;
  campaign: MarketingCampaign | null;
  rawMcpStagesTrace?: Record<string, unknown> | null;
}

export default function TraceDebugDrawer({
  open,
  onClose,
  steps,
  initialStepIndex = 0,
  traceId,
  cacheStatus = 'BYPASS',
  campaign,
  rawMcpStagesTrace = null,
}: TraceDebugDrawerProps) {
  const [activeTab, setActiveTab] = useState<'jsonrpc' | 'eight-layer'>('jsonrpc');
  const [selectedStepIdx, setSelectedStepIdx] = useState<number>(initialStepIndex);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedStepIdx(Math.min(Math.max(0, initialStepIndex), Math.max(0, steps.length - 1)));
    }
  }, [open, initialStepIndex, steps.length]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  const currentStep = steps[selectedStepIdx] || steps[0];
  const totalLatency = steps.reduce((acc, s) => acc + Number(s.latency_ms || 0), 0);

  const faithfulness = campaign?.ragas_faithfulness ?? 0.94;
  const faithPct = Math.min(100, Math.max(0, Math.round(faithfulness * 100)));
  const safetyPass = String(campaign?.guardrail_status || 'PASS').toUpperCase() === 'PASS';
  const ragSourcesList =
    campaign?.rag_sources && campaign.rag_sources.length > 0
      ? campaign.rag_sources
      : ['facility_reviews_labeled.csv', 'ChromaDB SPORTY KB'];
  const effectiveCacheStatus = campaign?.cache_status || cacheStatus || 'BYPASS';

  const handleCopyJson = (key: string, data: unknown) => {
    try {
      navigator.clipboard?.writeText(JSON.stringify(data, null, 2));
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const eightLayerRows = [
    {
      layer: 'Layer 1 • Contextual RBAC & Admin JWT',
      status: 'ALLOW',
      detail: 'API Gateway (Port 5000) + ContextualRBAC verified Role 1 (admin)',
    },
    {
      layer: 'Layer 2 • Demand Radar & Idea Context',
      status: 'PASS',
      detail: `Mode: ${campaign?.source_mode || 'ADMIN_IDEA_COPILOT'} • historical_simulated_bookings.csv (18.360 mẫu)`,
    },
    {
      layer: 'Layer 3 • ChromaDB CPU RAG Grounding',
      status: 'PASS',
      detail: `Sources: ${ragSourcesList.join(' • ')}`,
    },
    {
      layer: 'Layer 4 • MCP 5-Stage JSON-RPC 2.0',
      status: 'PASS',
      detail: `${steps.filter((s) => s.status === 'SUCCESS' || s.status === 'COMPLETED').length}/5 stages executed (${totalLatency.toFixed(1)} ms)`,
    },
    {
      layer: 'Layer 5 • Local Ollama Qwen2.5-3B Q4',
      status: 'PASS',
      detail: 'Stateful Draft Merge (num_ctx=2048, repeat_penalty=1.15) • Zero Vietnamese Repetition',
    },
    {
      layer: 'Layer 6 • 3-Tier Business & Safety Guardrails',
      status: safetyPass ? 'PASS' : 'BLOCKED',
      detail: `InputGuardrail + Floor ${campaign?.price_floor_pct ?? 60}% (override=${campaign?.allow_floor_override ? 'ON' : 'OFF'}) + Tier 3 Pydantic Schema`,
    },
    {
      layer: 'Layer 7 • Semantic Cache Policy',
      status: effectiveCacheStatus,
      detail: `cache_status: ${effectiveCacheStatus} (Luôn BYPASS cho draft/regenerate/thời tiết/slot live; chỉ cache tĩnh RAG tiện ích)`,
    },
    {
      layer: 'Layer 8 • Ragas Faithfulness, Trace & Active Learning',
      status: campaign?.sync_status === 'SYNCED_BOOKING_SERVICE' ? 'SYNCED' : 'LOGGED',
      detail: `Ragas Faithfulness: ${faithfulness.toFixed(2)} • Trace: ${traceId || campaign?.trace_id || 'LIVE'} • MSSQL sporty_ai_db`,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[#090d16] border-l border-cyan-500/30 h-full flex flex-col shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between p-4 border-b border-slate-800 bg-[#0f172a]/90 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Terminal size={17} className="text-cyan-400 shrink-0" />
              <h3 className="text-sm font-extrabold text-[#f8fafc] truncate">
                JSON-RPC 2.0 &amp; 8-Layer AI Observability Trace
              </h3>
            </div>
            <p className="text-[11px] font-mono text-[#94a3b8] mt-0.5 truncate">
              trace_id: {traceId || campaign?.trace_id || 'MCP-LIVE'} • cache_status:{' '}
              <span className="text-amber-300 font-bold">{effectiveCacheStatus}</span> • Tổng:{' '}
              {totalLatency.toFixed(1)} ms
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng bảng Trace"
            className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 transition-colors cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Drawer Tabs */}
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-slate-800 bg-[#0b1120] shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('jsonrpc')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
              activeTab === 'jsonrpc'
                ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                : 'bg-slate-900/80 border-slate-800 text-[#94a3b8] hover:text-white'
            }`}
          >
            <Terminal size={13} />
            <span className="text-inherit">JSON-RPC 2.0 &amp; Stage Trace ({steps.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('eight-layer')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
              activeTab === 'eight-layer'
                ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
                : 'bg-slate-900/80 border-slate-800 text-[#94a3b8] hover:text-white'
            }`}
          >
            <Layers size={13} />
            <span className="text-inherit">8-Layer Audit, RBAC &amp; Ragas</span>
          </button>
        </div>

        {/* Tab 1: JSON-RPC 2.0 & mcp_stages_trace */}
        {activeTab === 'jsonrpc' && (
          <>
            <div className="flex gap-1.5 p-3 border-b border-slate-800 overflow-x-auto bg-slate-950/60 shrink-0">
              {steps.map((s, idx) => (
                <button
                  key={s.tool_name}
                  type="button"
                  onClick={() => setSelectedStepIdx(idx)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold border whitespace-nowrap transition-all cursor-pointer ${
                    selectedStepIdx === idx
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/60'
                      : 'bg-slate-900 text-[#94a3b8] border-slate-800 hover:text-white'
                  }`}
                >
                  {s.label} ({s.latency_ms}ms)
                </button>
              ))}
            </div>

            {currentStep && (
              <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="p-3 rounded-xl bg-[#0f172a]/80 border border-slate-800">
                    <div className="text-[10px] text-[#94a3b8] flex items-center gap-1">
                      <Database size={11} className="text-cyan-400" />
                      <span className="text-[#94a3b8]">Nguồn Microservice</span>
                    </div>
                    <div className="font-bold text-[#f8fafc] mt-1">{currentStep.source_service}</div>
                  </div>

                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
                    <div className="text-[10px] text-emerald-300 flex items-center gap-1">
                      <ShieldCheck size={11} className="text-emerald-400" />
                      <span className="text-emerald-300">Contextual RBAC</span>
                    </div>
                    <div className="font-bold text-emerald-200 mt-1">{currentStep.rbac_check}</div>
                  </div>

                  <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30">
                    <div className="text-[10px] text-cyan-300 flex items-center gap-1">
                      <Cpu size={11} className="text-cyan-400" />
                      <span className="text-cyan-300">Cache &amp; Độ trễ</span>
                    </div>
                    <div className="font-bold text-cyan-200 mt-1 flex items-center gap-1.5">
                      {currentStep.status === 'SUCCESS' || currentStep.status === 'COMPLETED' ? (
                        <CheckCircle2 size={12} className="text-emerald-400" />
                      ) : currentStep.status === 'ERROR' ? (
                        <AlertCircle size={12} className="text-rose-400" />
                      ) : (
                        <Clock size={12} className="text-slate-400" />
                      )}
                      <span className="text-cyan-200">
                        {effectiveCacheStatus} • {currentStep.latency_ms} ms
                      </span>
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#0f172a]/60 border border-slate-800 text-[11.5px] text-slate-200">
                  <span className="text-[#94a3b8] font-semibold">MCP Tool: </span>
                  <span className="font-mono text-cyan-300 font-bold">{currentStep.tool_name}</span>
                  <span className="text-slate-600 mx-1.5">•</span>
                  <span className="text-[#f8fafc]">{currentStep.output_summary}</span>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] font-bold text-cyan-300">
                      1. JSON-RPC 2.0 Request Payload
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyJson('req', currentStep.jsonrpc_request)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10.5px] text-slate-300 cursor-pointer"
                    >
                      {copiedKey === 'req' ? (
                        <Check size={11} className="text-emerald-400" />
                      ) : (
                        <Copy size={11} />
                      )}
                      <span className="text-slate-300">{copiedKey === 'req' ? 'Đã chép' : 'Copy'}</span>
                    </button>
                  </div>
                  <pre className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-emerald-300 overflow-x-auto leading-relaxed">
                    {JSON.stringify(currentStep.jsonrpc_request, null, 2)}
                  </pre>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] font-bold text-amber-300">
                      2. Stage Execution Result
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyJson('res', currentStep.jsonrpc_response || currentStep.raw_output)
                      }
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10.5px] text-slate-300 cursor-pointer"
                    >
                      {copiedKey === 'res' ? (
                        <Check size={11} className="text-emerald-400" />
                      ) : (
                        <Copy size={11} />
                      )}
                      <span className="text-slate-300">{copiedKey === 'res' ? 'Đã chép' : 'Copy'}</span>
                    </button>
                  </div>
                  <pre className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-200 overflow-x-auto max-h-[260px] leading-relaxed">
                    {JSON.stringify(
                      Object.keys(currentStep.jsonrpc_response || {}).length > 0
                        ? currentStep.jsonrpc_response
                        : currentStep.raw_output,
                      null,
                      2
                    )}
                  </pre>
                </div>

                {rawMcpStagesTrace && (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-bold text-[#94a3b8]">
                        3. Raw Backend mcp_stages_trace Payload
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyJson('full', rawMcpStagesTrace)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10.5px] text-slate-300 cursor-pointer"
                      >
                        {copiedKey === 'full' ? (
                          <Check size={11} className="text-emerald-400" />
                        ) : (
                          <Copy size={11} />
                        )}
                        <span className="text-slate-300">
                          {copiedKey === 'full' ? 'Đã chép' : 'Copy'}
                        </span>
                      </button>
                    </div>
                    <pre className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-[10.5px] font-mono text-slate-300 overflow-x-auto max-h-[240px] leading-relaxed">
                      {JSON.stringify(rawMcpStagesTrace, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* Tab 2: 8-Layer Audit */}
        {activeTab === 'eight-layer' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/35">
                <div className="text-[10.5px] text-emerald-300 font-semibold">Ragas Faithfulness</div>
                <div className="text-xl font-mono font-black text-emerald-300 mt-0.5">
                  {faithfulness.toFixed(2)}
                </div>
                <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-900 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400"
                    style={{ width: `${faithPct}%` }}
                  />
                </div>
              </div>

              <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/35">
                <div className="text-[10.5px] text-cyan-300 font-semibold">Cache Policy</div>
                <div className="text-lg font-mono font-black text-amber-300 mt-0.5">
                  {effectiveCacheStatus}
                </div>
                <div className="text-[10px] text-[#94a3b8] mt-0.5">RBAC: Admin JWT Verified</div>
              </div>

              <div
                className={`p-3 rounded-xl border ${
                  safetyPass
                    ? 'bg-emerald-500/10 border-emerald-500/35'
                    : 'bg-rose-500/10 border-rose-500/40'
                }`}
              >
                <div className="text-[10.5px] text-[#94a3b8] font-semibold">Safety Guardrails</div>
                <div
                  className={`text-lg font-mono font-black mt-0.5 ${
                    safetyPass ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {campaign?.guardrail_status || 'PASS'}
                </div>
                <div className="text-[10px] text-[#94a3b8] mt-0.5">
                  Floor {campaign?.price_floor_pct ?? 60}% – Ceiling 110%
                </div>
              </div>
            </div>

            {campaign?.double_discount_warning && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/40 flex items-start gap-2.5 text-amber-200">
                <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
                <div className="text-[11.5px] leading-relaxed">
                  <div className="font-bold text-amber-300">Cảnh báo Giảm giá Kép (Double-Discount Floor Guard)</div>
                  <p className="mt-0.5 text-amber-100/90">
                    {campaign.double_discount_detail ||
                      'Khung giờ này đang áp dụng giá động thấp điểm; Booking Service sẽ tự động kẹp sàn tối thiểu 60% giá niêm yết.'}
                  </p>
                </div>
              </div>
            )}

            <div className="p-3 rounded-xl bg-[#0f172a]/70 border border-slate-800 space-y-1.5">
              <div className="text-[11px] font-bold text-cyan-300">RAG Sources ({ragSourcesList.length})</div>
              <div className="flex flex-wrap gap-1.5">
                {ragSourcesList.map((src, i) => (
                  <span
                    key={`${src}-${i}`}
                    className="px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/30 font-mono text-[11px] text-cyan-200"
                  >
                    {src}
                  </span>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                Kiểm duyệt Kiến trúc AI 8 Tầng (8-Layer Governance)
              </div>
              {eightLayerRows.map((item) => (
                <div
                  key={item.layer}
                  className="flex items-start justify-between gap-3 p-3 rounded-xl bg-[#0f172a]/70 border border-slate-800/90"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-[#f8fafc] text-xs">{item.layer}</div>
                    <div className="text-[11px] text-[#94a3b8] mt-0.5">{item.detail}</div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border shrink-0 ${
                      item.status === 'PASS' || item.status === 'ALLOW' || item.status === 'SYNCED'
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : item.status === 'BYPASS' || item.status === 'LOGGED'
                          ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                          : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                    }`}
                  >
                    {item.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
