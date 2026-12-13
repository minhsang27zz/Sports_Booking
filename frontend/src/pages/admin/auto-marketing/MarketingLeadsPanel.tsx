import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Users,
  Search,
  RefreshCw,
  Download,
  Copy,
  Check,
  CheckCircle2,
  XCircle,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Phone,
  Mail,
  Tag,
  Trophy,
  Sparkles,
  MapPin,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import type { CatalogBranchLite } from './types';
import { formatTimestampVN, getAdminAuthHeaders } from './types';
import type {
  LeadSourceType,
  LeadStatus,
  MarketingLead,
  MarketingLeadsStats,
} from './phase2Types';
import {
  LEAD_SOURCE_META,
  normalizeMarketingLead,
  resolveBranchName,
} from './phase2Types';

interface MarketingLeadsPanelProps {
  branches?: CatalogBranchLite[];
  onToast: (type: 'success' | 'error' | 'info', message: string) => void;
  onNewLeadsCountChange?: (newCount: number) => void;
  onJumpToStudioCampaign?: (campaignCode: string) => void;
}

const PAGE_SIZE = 20;

const EMPTY_STATS: MarketingLeadsStats = {
  total: 0,
  new: 0,
  contacted: 0,
  converted: 0,
  consented: 0,
  unsubscribed: 0,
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

export default function MarketingLeadsPanel({
  branches = [],
  onToast,
  onNewLeadsCountChange,
  onJumpToStudioCampaign,
}: MarketingLeadsPanelProps) {
  const [leads, setLeads] = useState<MarketingLead[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<MarketingLeadsStats>(EMPTY_STATS);
  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [updatingLeadId, setUpdatingLeadId] = useState<number | null>(null);
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);

  // Filters & pagination
  const [statusFilter, setStatusFilter] = useState<'ALL' | LeadStatus>('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | LeadSourceType>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);

  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [searchInput]);

  const buildFilterParams = useCallback(
    (includePaging: boolean) => {
      const params: Record<string, string | number> = {};
      if (statusFilter !== 'ALL') params.status = statusFilter;
      if (sourceFilter !== 'ALL') params.source_type = sourceFilter;
      if (debouncedSearch) params.search = debouncedSearch;
      if (includePaging) {
        params.limit = PAGE_SIZE;
        params.offset = (page - 1) * PAGE_SIZE;
      }
      return params;
    },
    [statusFilter, sourceFilter, debouncedSearch, page]
  );

  const fetchLeads = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await apiClient.get('/api/admin/marketing/leads', {
          params: buildFilterParams(true),
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        });
        const data = (res.data || {}) as Record<string, unknown>;
        const rawLeads = Array.isArray(data.leads)
          ? data.leads
          : Array.isArray(data.data)
            ? data.data
            : [];
        const normalized = rawLeads.map((item: Record<string, unknown>) =>
          normalizeMarketingLead(item)
        );
        setLeads(normalized);
        setTotal(Number(data.total ?? normalized.length));

        const rawStats = (data.stats ?? {}) as Record<string, unknown>;
        const nextStats: MarketingLeadsStats = {
          total: Number(rawStats.total ?? data.total ?? normalized.length),
          new: Number(
            rawStats.new ??
              rawStats.NEW ??
              normalized.filter((l) => l.status === 'NEW').length
          ),
          contacted: Number(
            rawStats.contacted ??
              rawStats.CONTACTED ??
              normalized.filter((l) => l.status === 'CONTACTED').length
          ),
          converted: Number(
            rawStats.converted ??
              rawStats.CONVERTED ??
              normalized.filter((l) => l.status === 'CONVERTED').length
          ),
          consented: Number(
            rawStats.consented ?? normalized.filter((l) => l.consent_marketing).length
          ),
          unsubscribed: Number(
            rawStats.unsubscribed ?? normalized.filter((l) => !l.consent_marketing).length
          ),
        };
        setStats(nextStats);
        onNewLeadsCountChange?.(nextStats.new);
      } catch (err) {
        if (!silent) {
          onToast(
            'error',
            extractApiError(err, 'Không thể tải danh sách Khách hàng tiềm năng (Leads) từ AI Service.')
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [buildFilterParams, onNewLeadsCountChange, onToast]
  );

  useEffect(() => {
    void fetchLeads();
  }, [fetchLeads]);

  const handleChangeLeadStatus = async (lead: MarketingLead, nextStatus: LeadStatus) => {
    if (lead.status === nextStatus) return;
    setUpdatingLeadId(lead.id);
    try {
      const res = await apiClient.patch(
        `/api/admin/marketing/leads/${lead.id}`,
        { status: nextStatus },
        {
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        }
      );
      const updatedRaw = (res.data?.lead ?? { ...lead, status: nextStatus }) as Record<
        string,
        unknown
      >;
      const updated = normalizeMarketingLead(updatedRaw);
      setLeads((prev) => prev.map((l) => (l.id === lead.id ? updated : l)));
      onToast(
        'success',
        `Đã chuyển trạng thái Lead ${lead.phone} sang ${
          nextStatus === 'NEW'
            ? 'Mới (NEW)'
            : nextStatus === 'CONTACTED'
              ? 'Đã liên hệ'
              : 'Đã chuyển đổi'
        }!`
      );
      void fetchLeads(true);
    } catch (err) {
      onToast('error', extractApiError(err, 'Không thể cập nhật trạng thái khách hàng tiềm năng.'));
    } finally {
      setUpdatingLeadId(null);
    }
  };

  const handleExportCsv = async () => {
    setExportingCsv(true);
    try {
      const res = await apiClient.get('/api/admin/marketing/leads/export-csv', {
        params: buildFilterParams(false),
        headers: getAdminAuthHeaders(),
        responseType: 'blob',
        timeout: 20000,
      });
      const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `SPORTY_marketing_leads_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      onToast('success', 'Đã xuất file CSV danh sách Khách hàng tiềm năng (UTF-8 BOM)!');
    } catch (err) {
      onToast('error', extractApiError(err, 'Không thể xuất file CSV Leads lúc này.'));
    } finally {
      setExportingCsv(false);
    }
  };

  const handleCopyPhone = (phone: string) => {
    if (!phone) return;
    navigator.clipboard?.writeText(phone);
    setCopiedPhone(phone);
    onToast('success', `Đã sao chép SĐT: ${phone}`);
    window.setTimeout(() => setCopiedPhone(null), 1800);
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-5">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-[#0f172a]/75 border border-slate-800/80 p-3.5">
          <div className="text-[11px] font-semibold text-[#94a3b8]">Tổng Leads (CRM)</div>
          <div className="flex items-baseline justify-between gap-2 mt-1">
            <span className="text-xl font-mono font-black text-[#f8fafc]">{stats.total}</span>
            <span className="text-[10.5px] text-emerald-300 font-semibold">
              {stats.consented} nhận tin
            </span>
          </div>
        </div>

        <div className="rounded-2xl bg-[#0f172a]/75 border border-amber-500/35 p-3.5">
          <div className="text-[11px] font-semibold text-amber-300">Mới (NEW)</div>
          <div className="text-xl font-mono font-black text-amber-300 mt-1">{stats.new}</div>
        </div>

        <div className="rounded-2xl bg-[#0f172a]/75 border border-cyan-500/35 p-3.5">
          <div className="text-[11px] font-semibold text-cyan-300">Đã liên hệ (CONTACTED)</div>
          <div className="text-xl font-mono font-black text-cyan-200 mt-1">{stats.contacted}</div>
        </div>

        <div className="rounded-2xl bg-[#0f172a]/75 border border-emerald-500/35 p-3.5">
          <div className="text-[11px] font-semibold text-emerald-300">
            Đã chuyển đổi (CONVERTED)
          </div>
          <div className="flex items-baseline justify-between gap-2 mt-1">
            <span className="text-xl font-mono font-black text-emerald-300">{stats.converted}</span>
            {stats.total > 0 && (
              <span className="text-[10.5px] font-mono text-emerald-200">
                {Math.round((stats.converted / stats.total) * 100)}%
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Main Leads Panel */}
      <section className="bg-[#0f172a]/75 backdrop-blur-md border border-slate-800/80 rounded-2xl p-4 md:p-5 shadow-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-xl bg-cyan-500/15 border border-cyan-500/35 text-cyan-400 shrink-0">
              <Users size={17} />
            </div>
            <div>
              <h2 className="text-sm sm:text-[15px] font-extrabold text-[#f8fafc]">
                Khách Hàng Tiềm Năng (Marketing Leads — Smart Upsert &amp; Consent)
              </h2>
              <p className="text-[11px] text-[#94a3b8] mt-0.5">
                Tập trung toàn bộ khách để lại SĐT từ Popup Banner, Nhắc mở giải đấu, Giải doanh nghiệp &amp; Hero CTA (tự chống trùng theo SĐT + chiến dịch).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void fetchLeads()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw size={13} className={`text-cyan-400 ${loading ? 'animate-spin' : ''}`} />
              <span>Làm mới</span>
            </button>

            <button
              type="button"
              disabled={exportingCsv}
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-extrabold text-xs disabled:opacity-50 cursor-pointer"
            >
              {exportingCsv ? (
                <Loader2 size={13} className="animate-spin text-slate-950" />
              ) : (
                <Download size={13} className="text-slate-950" />
              )}
              <span>📥 Xuất CSV</span>
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center gap-2">
            {/* Status pills */}
            <div className="flex flex-wrap gap-1">
              {(
                [
                  ['ALL', 'Tất cả'],
                  ['NEW', `Mới (${stats.new})`],
                  ['CONTACTED', 'Đã liên hệ'],
                  ['CONVERTED', 'Đã chuyển đổi'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => {
                    setStatusFilter(val);
                    setPage(1);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                    statusFilter === val
                      ? 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200'
                      : 'bg-[#090d16]/80 border-slate-800 text-[#94a3b8] hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Source Type Select */}
            <select
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value as 'ALL' | LeadSourceType);
                setPage(1);
              }}
              className="rounded-xl bg-[#090d16]/90 border border-slate-700/90 focus:border-cyan-400 px-3 py-1.5 text-xs font-semibold text-slate-200 focus:outline-none"
            >
              <option value="ALL">Tất cả nguồn Lead</option>
              <option value="POPUP_BANNER">Popup Banner</option>
              <option value="TOURNAMENT_NOTIFY">Nhắc mở giải đấu (TOURNAMENT_NOTIFY)</option>
              <option value="CORPORATE_CUP">Giải doanh nghiệp (CORPORATE_CUP)</option>
              <option value="HERO_CTA">Hero CTA</option>
            </select>
          </div>

          {/* Search input */}
          <div className="relative min-w-[250px]">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Tìm SĐT, họ tên, email, slug giải đấu..."
              className="w-full rounded-xl bg-[#090d16]/90 border border-slate-700/90 focus:border-cyan-400 pl-8 pr-3 py-1.5 text-xs text-[#f8fafc] placeholder:text-slate-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Leads Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#090d16]/85 [scrollbar-width:thin] [scrollbar-color:rgba(6,182,212,0.35)_transparent]">
          <table className="w-full text-left border-collapse min-w-[1160px] text-xs">
            <thead className="bg-slate-900/95 border-b border-slate-800 text-[10.5px] uppercase tracking-wider text-[#94a3b8]">
              <tr>
                <th className="py-3 px-3">Khách hàng &amp; Liên hệ</th>
                <th className="py-3 px-3">Nguồn &amp; Chiến dịch / Giải đấu</th>
                <th className="py-3 px-3">Nhu cầu quan tâm</th>
                <th className="py-3 px-3">Attribution</th>
                <th className="py-3 px-3">Quyền nhận tin (Consent)</th>
                <th className="py-3 px-3">Trạng thái xử lý</th>
                <th className="py-3 px-3 text-right">Cập nhật</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading && leads.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-[#94a3b8]">
                    <Loader2 size={18} className="inline animate-spin text-cyan-400 mr-2" />
                    Đang tải danh sách khách hàng tiềm năng từ sporty_ai_db...
                  </td>
                </tr>
              ) : leads.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-[#94a3b8]">
                    Chưa có khách hàng tiềm năng nào khớp bộ lọc hiện tại.
                  </td>
                </tr>
              ) : (
                leads.map((lead) => {
                  const srcMeta = LEAD_SOURCE_META[lead.source_type] || {
                    label: lead.source_type,
                    badgeClass: 'bg-slate-800 border-slate-700 text-slate-300',
                  };
                  const isUpdating = updatingLeadId === lead.id;

                  return (
                    <tr key={lead.id} className="hover:bg-white/[0.03] transition-colors">
                      {/* 1. Customer & Contact */}
                      <td className="py-2.5 px-3 align-top">
                        <div className="font-bold text-[#f8fafc]">
                          {lead.full_name || 'Khách vãng lai SPORTY'}
                        </div>
                        <div className="flex items-center gap-1.5 mt-1">
                          <button
                            type="button"
                            onClick={() => handleCopyPhone(lead.phone)}
                            title="Sao chép số điện thoại"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 font-mono text-[11px] font-bold text-emerald-300 cursor-pointer"
                          >
                            <Phone size={10} />
                            <span>{lead.phone}</span>
                            {copiedPhone === lead.phone ? (
                              <Check size={10} className="text-emerald-400" />
                            ) : (
                              <Copy size={10} className="text-emerald-400/70" />
                            )}
                          </button>
                        </div>
                        {lead.email && (
                          <div className="flex items-center gap-1 text-[10.5px] text-[#94a3b8] mt-1">
                            <Mail size={10} className="shrink-0" />
                            <span className="truncate max-w-[200px]">{lead.email}</span>
                          </div>
                        )}
                      </td>

                      {/* 2. Source & Campaign / Tournament */}
                      <td className="py-2.5 px-3 align-top space-y-1">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold whitespace-nowrap ${srcMeta.badgeClass}`}
                        >
                          {srcMeta.label}
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {lead.tournament_slug && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 font-mono text-[10px] text-amber-200">
                              <Trophy size={9} />
                              <span>/events/{lead.tournament_slug}</span>
                            </span>
                          )}
                          {lead.campaign_code && (
                            <button
                              type="button"
                              onClick={() => onJumpToStudioCampaign?.(lead.campaign_code!)}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 font-mono text-[10px] text-cyan-300 cursor-pointer"
                            >
                              <Sparkles size={9} />
                              <span>{lead.campaign_code}</span>
                            </button>
                          )}
                        </div>
                      </td>

                      {/* 3. Interested Sport / Branch / Notes */}
                      <td className="py-2.5 px-3 align-top max-w-[220px]">
                        <div className="flex flex-wrap items-center gap-1">
                          {lead.interested_sport && (
                            <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-[10px] font-bold text-cyan-200">
                              {lead.interested_sport}
                            </span>
                          )}
                          {lead.branch_id && (
                            <span className="inline-flex items-center gap-0.5 text-[10.5px] text-slate-300">
                              <MapPin size={10} className="text-emerald-400" />
                              <span>{resolveBranchName(lead.branch_id, branches)}</span>
                            </span>
                          )}
                        </div>
                        {lead.notes && (
                          <div
                            className="text-[10.5px] text-[#94a3b8] line-clamp-2 mt-1"
                            title={lead.notes}
                          >
                            {lead.notes}
                          </div>
                        )}
                      </td>

                      {/* 4. Attribution */}
                      <td className="py-2.5 px-3 align-top font-mono text-[10.5px]">
                        {lead.attribution_placement || lead.attribution_variant ? (
                          <div className="space-y-0.5">
                            {lead.attribution_placement && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-cyan-200">
                                <Tag size={9} />
                                <span>{lead.attribution_placement}</span>
                              </span>
                            )}
                            {lead.attribution_variant && (
                              <div className="text-[10px] text-[#94a3b8]">
                                Variant: {lead.attribution_variant}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>

                      {/* 5. Consent Status */}
                      <td className="py-2.5 px-3 align-top whitespace-nowrap">
                        {lead.consent_marketing ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-[10.5px] font-bold text-emerald-300">
                            <CheckCircle2 size={11} />
                            <span>Đồng ý nhận tin</span>
                          </span>
                        ) : (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/45 text-[10.5px] font-bold text-rose-300">
                              <XCircle size={11} />
                              <span>Đã hủy nhận tin</span>
                            </span>
                            {lead.unsubscribed_at && (
                              <div className="text-[9.5px] font-mono text-slate-500">
                                {formatTimestampVN(lead.unsubscribed_at)}
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      {/* 6. Inline Status Selector */}
                      <td className="py-2.5 px-3 align-top whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <select
                            disabled={isUpdating}
                            value={lead.status}
                            onChange={(e) =>
                              void handleChangeLeadStatus(lead, e.target.value as LeadStatus)
                            }
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-extrabold focus:outline-none cursor-pointer disabled:opacity-50 ${
                              lead.status === 'CONVERTED'
                                ? 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200'
                                : lead.status === 'CONTACTED'
                                  ? 'bg-cyan-500/20 border-cyan-400/55 text-cyan-200'
                                  : 'bg-amber-500/20 border-amber-400/55 text-amber-200'
                            }`}
                          >
                            <option value="NEW" className="bg-slate-950 text-amber-300">
                              🟡 Mới (NEW)
                            </option>
                            <option value="CONTACTED" className="bg-slate-950 text-cyan-300">
                              🔵 Đã liên hệ (CONTACTED)
                            </option>
                            <option value="CONVERTED" className="bg-slate-950 text-emerald-300">
                              🟢 Đã chuyển đổi (CONVERTED)
                            </option>
                          </select>
                          {isUpdating && (
                            <Loader2 size={12} className="animate-spin text-cyan-400 shrink-0" />
                          )}
                        </div>
                      </td>

                      {/* 7. Timestamp */}
                      <td className="py-2.5 px-3 align-top text-right font-mono text-[10.5px] text-slate-300 whitespace-nowrap">
                        <div>{formatTimestampVN(lead.updated_at || lead.created_at)}</div>
                        {lead.created_at && lead.updated_at !== lead.created_at && (
                          <div className="text-[9.5px] text-slate-500">
                            Tạo: {formatTimestampVN(lead.created_at)}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94a3b8]">
            <span>
              Hiển thị{' '}
              <strong className="text-white">
                {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)}
              </strong>{' '}
              / <strong className="text-white">{total}</strong> khách hàng tiềm năng
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft size={13} />
                <span>Trước</span>
              </button>
              <span className="px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/35 font-mono font-bold text-cyan-300">
                {page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 disabled:opacity-35 cursor-pointer"
              >
                <span>Sau</span>
                <ChevronRight size={13} />
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
