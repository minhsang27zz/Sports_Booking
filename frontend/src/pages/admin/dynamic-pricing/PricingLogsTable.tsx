import React, { useState, useMemo, useEffect } from 'react';
import {
  History,
  CheckCircle2,
  ArrowRight,
  UserCheck,
  Clock,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  RotateCcw,
} from 'lucide-react';
import type { PricingLogRecord } from './types';
import { RULE_META, formatVnd, formatTimestampVN, normalizeSyncStatus } from './types';

interface PricingLogsTableProps {
  logs: PricingLogRecord[];
  loading?: boolean;
}

const PAGE_SIZE = 8;

export default function PricingLogsTable({ logs = [], loading = false }: PricingLogsTableProps) {
  const [page, setPage] = useState(1);

  const totalPages = Math.max(1, Math.ceil(logs.length / PAGE_SIZE));

  useEffect(() => {
    if (page > totalPages) setPage(1);
  }, [page, totalPages]);

  const paginatedLogs = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return logs.slice(start, start + PAGE_SIZE);
  }, [logs, page]);

  const renderLiveSyncBadge = (log: PricingLogRecord) => {
    const norm = normalizeSyncStatus(log.sync_status, log.status);
    const ts = log.synced_at || log.applied_at || log.created_at;
    const slotCount =
      typeof log.synced_slots_count === 'number' && log.synced_slots_count > 0
        ? log.synced_slots_count
        : null;

    if (norm === 'SYNCED') {
      return (
        <div className="inline-flex flex-col items-end">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-[10.5px] font-bold text-emerald-300 whitespace-nowrap">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
            <span>
              Đã đồng bộ Live{slotCount ? ` (${slotCount} slots)` : ''}
            </span>
          </span>
          {ts && (
            <span className="text-[10px] font-mono text-slate-400 mt-0.5">
              {formatTimestampVN(ts)}
            </span>
          )}
        </div>
      );
    }

    if (norm === 'SYNC_FAILED') {
      return (
        <div className="inline-flex flex-col items-end">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/45 text-[10.5px] font-bold text-rose-300 whitespace-nowrap">
            <AlertCircle size={11} className="text-rose-400 shrink-0" />
            <span>Lỗi đồng bộ</span>
          </span>
          {ts && (
            <span className="text-[10px] font-mono text-rose-300/70 mt-0.5">
              {formatTimestampVN(ts)}
            </span>
          )}
        </div>
      );
    }

    if (norm === 'REVOKED') {
      return (
        <div className="inline-flex flex-col items-end">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-[10.5px] font-bold text-amber-300 whitespace-nowrap">
            <RotateCcw size={11} className="text-amber-400 shrink-0" />
            <span>Đã khôi phục giá gốc</span>
          </span>
          {ts && (
            <span className="text-[10px] font-mono text-slate-400 mt-0.5">
              {formatTimestampVN(ts)}
            </span>
          )}
        </div>
      );
    }

    const pendingLabel =
      !log.sync_status || String(log.sync_status).toUpperCase().trim() === 'PENDING'
        ? 'Chờ đồng bộ'
        : String(log.sync_status);

    return (
      <div className="inline-flex flex-col items-end">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-500/15 border border-slate-500/35 text-[10.5px] font-bold text-slate-300 whitespace-nowrap">
          <Clock size={11} className="text-slate-400 shrink-0" />
          <span>{pendingLabel}</span>
        </span>
      </div>
    );
  };

  return (
    <div className="w-full bg-[#0d1424]/90 border border-white/10 rounded-2xl p-4 backdrop-blur-xl shadow-xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 shrink-0">
            <History size={15} />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">
              Nhật Ký Bảng Giá Đã Duyệt (PricingLogs — MSSQL sporty_ai_db)
            </h3>
            <p className="text-[11px] text-slate-400">
              Lưu vết đầy đủ mốc thời gian thực thi, người phê duyệt, mã quy tắc và trạng thái đồng bộ trực tiếp sang Trang Đặt Sân (Booking Service Port 5002).
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[11px] font-bold text-emerald-300">
            <CheckCircle2 size={12} />
            <span>{logs.length} bản ghi đã lưu</span>
          </span>
        </div>
      </div>

      {/* Bảng Full-Width có thanh cuộn nội bộ gọn (max-h-[420px] overflow-y-auto) */}
      <div className="max-h-[420px] overflow-y-auto overflow-x-auto rounded-xl border border-white/10 bg-[#090d16]/90 [scrollbar-width:thin] [scrollbar-color:rgba(16,185,129,0.35)_transparent]">
        <table className="w-full text-left border-collapse min-w-[960px]">
          <thead className="sticky top-0 z-10 bg-slate-900/95 backdrop-blur-md">
            <tr className="border-b border-white/10 text-[10.5px] uppercase tracking-wider text-slate-400">
              <th className="py-2.5 px-3 whitespace-nowrap">Thời gian thực thi</th>
              <th className="py-2.5 px-3">Sân &amp; Lý do áp dụng</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Người duyệt</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Quy tắc &amp; Phiên bản</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Giá gốc → Áp dụng</th>
              <th className="py-2.5 px-3.5 text-right whitespace-nowrap">
                Đồng bộ Trang Đặt Sân (Live)
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5 text-xs">
            {loading && logs.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-slate-500">
                  Đang tải lịch sử PricingLogs từ sporty_ai_db...
                </td>
              </tr>
            ) : paginatedLogs.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-slate-500">
                  Chưa có bản ghi phê duyệt nào. Hãy bấm &quot;Duyệt &amp; Cập Nhật Bảng Giá&quot; để đồng bộ.
                </td>
              </tr>
            ) : (
              paginatedLogs.map((log) => {
                const ruleMeta = RULE_META[log.rule_id] || RULE_META.RULE_6_DEFAULT_BASE;
                const diff = log.final_price - log.base_price;
                const proposalCode = log.proposal_code || log.proposal_id;
                const versionLabel =
                  log.version_tag ||
                  (log.proposal_version ? `v${log.proposal_version}` : null);

                return (
                  <tr key={log.id} className="hover:bg-white/[0.03] transition-colors">
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-200">
                        <Clock size={11} className="text-cyan-400 shrink-0" />
                        <span>{formatTimestampVN(log.applied_at || log.created_at)}</span>
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                        Log #{log.id}
                        {proposalCode ? ` • ${String(proposalCode).slice(0, 22)}` : ''}
                      </div>
                    </td>

                    <td className="py-2.5 px-3">
                      <div className="font-bold text-white">
                        Sân #{log.field_id}
                        {log.time_slot && (
                          <span className="ml-1.5 font-mono text-[11px] text-cyan-300">
                            ({log.time_slot})
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[11px] text-slate-400 truncate max-w-[380px]"
                        title={log.clean_reason || log.reason}
                      >
                        {log.clean_reason || log.reason}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-200">
                        <UserCheck size={12} className="text-emerald-400 shrink-0" />
                        <span>{log.approved_by || 'Admin'}</span>
                      </span>
                    </td>

                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${ruleMeta.badgeClass}`}
                        >
                          {ruleMeta.short}
                        </span>
                        {versionLabel && (
                          <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-mono font-bold text-cyan-200">
                            {versionLabel.startsWith('v') ? versionLabel : `v${versionLabel}`}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 whitespace-nowrap font-mono">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-slate-500 line-through">
                          {formatVnd(log.base_price)}
                        </span>
                        <ArrowRight size={11} className="text-slate-600" />
                        <span
                          className={`font-extrabold ${
                            diff < 0
                              ? 'text-emerald-400'
                              : diff > 0
                                ? 'text-orange-400'
                                : 'text-slate-200'
                          }`}
                        >
                          {formatVnd(log.final_price)}
                        </span>
                      </div>
                    </td>

                    <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                      {renderLiveSyncBadge(log)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Thanh phân trang gọn (8 dòng/trang) */}
      {totalPages > 1 && (
        <div className="mt-3 flex items-center justify-between text-xs text-slate-400">
          <span>
            Hiển thị{' '}
            <strong className="text-white">
              {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, logs.length)}
            </strong>{' '}
            trong tổng số <strong className="text-white">{logs.length}</strong> bản ghi
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-35 inline-flex items-center gap-1"
            >
              <ChevronLeft size={13} /> Trước
            </button>
            <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 font-mono font-bold text-emerald-300">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-35 inline-flex items-center gap-1"
            >
              Sau <ChevronRight size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
