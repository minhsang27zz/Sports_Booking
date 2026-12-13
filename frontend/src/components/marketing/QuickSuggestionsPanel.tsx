import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Sparkles,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Database,
  Trophy,
  Rocket,
  TrendingUp,
} from 'lucide-react';
import apiClient from '../../services/apiClient';
import type {
  CatalogBranchLite,
  CatalogFieldLite,
  RecommendedTournamentPayload,
  VacantSlotItem,
} from '../../pages/admin/auto-marketing/types';
import {
  formatVnd,
  getAdminAuthHeaders,
  normalizeRecommendedTournament,
} from '../../pages/admin/auto-marketing/types';
import type {
  QuickSuggestionFilterTab,
  QuickSuggestionItem,
  SupportedBranchOption,
} from './quickSuggestionsData';
import {
  DEFAULT_VISIBLE_SUGGESTIONS,
  QUICK_SUGGESTION_FILTER_TABS,
  buildMergedSuggestionsList,
  resolveSupportedBranches,
  resolveSupportedSports,
  rotateSuggestionsForDisplay,
} from './quickSuggestionsData';

export interface QuickSuggestionsPanelProps {
  selectedBranchId: number | null;
  branches?: CatalogBranchLite[];
  fields?: CatalogFieldLite[];
  vacantSlots?: VacantSlotItem[];
  onSelectSuggestion: (
    suggestion: QuickSuggestionItem,
    context: {
      supportedSports: string[];
      supportedBranches: SupportedBranchOption[];
    }
  ) => void;
  onMetadataResolved?: (meta: {
    supportedSports: string[];
    supportedBranches: SupportedBranchOption[];
  }) => void;
  onLaunchRecommendedTournament?: (rec: RecommendedTournamentPayload) => void;
  onGenerateDripForRecommendation?: (rec: RecommendedTournamentPayload) => void;
}

export default function QuickSuggestionsPanel({
  selectedBranchId,
  branches = [],
  fields = [],
  vacantSlots = [],
  onSelectSuggestion,
  onMetadataResolved,
  onLaunchRecommendedTournament,
  onGenerateDripForRecommendation,
}: QuickSuggestionsPanelProps) {
  const [activeTab, setActiveTab] = useState<QuickSuggestionFilterTab>('ALL');
  const [expanded, setExpanded] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [rotationStep, setRotationStep] = useState<number>(0);

  const [dataConnected, setDataConnected] = useState<boolean>(false);
  const [defaultVisibleCount, setDefaultVisibleCount] = useState<number>(
    DEFAULT_VISIBLE_SUGGESTIONS
  );
  const [apiSports, setApiSports] = useState<string[] | null>(null);
  const [apiBranches, setApiBranches] = useState<Array<{ id: number; name: string }> | null>(null);
  const [rawApiSuggestions, setRawApiSuggestions] = useState<Array<Record<string, unknown>> | null>(
    null
  );
  const [tournamentRecs, setTournamentRecs] = useState<RecommendedTournamentPayload[]>([]);

  const requestSeqRef = useRef<number>(0);

  const supportedSports = useMemo(
    () =>
      resolveSupportedSports({
        apiSports,
        fields,
        vacantSlots,
      }),
    [apiSports, fields, vacantSlots]
  );

  const supportedBranches = useMemo(
    () =>
      resolveSupportedBranches({
        apiBranches,
        branches,
        vacantSlots,
      }),
    [apiBranches, branches, vacantSlots]
  );

  useEffect(() => {
    if (onMetadataResolved) {
      onMetadataResolved({ supportedSports, supportedBranches });
    }
  }, [supportedSports, supportedBranches, onMetadataResolved]);

  const fetchQuickSuggestions = useCallback(
    async (options?: { isManualRefresh?: boolean; seedOverride?: string }) => {
      const seq = ++requestSeqRef.current;
      if (options?.isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }

      try {
        const res = await apiClient.get('/api/ai/marketing/quick-suggestions', {
          params: {
            branch_id: selectedBranchId ?? undefined,
            refresh_seed: options?.seedOverride || undefined,
          },
          headers: getAdminAuthHeaders(),
          timeout: 12000,
        });

        if (seq !== requestSeqRef.current) return;

        const data = (res.data || {}) as Record<string, unknown>;
        const rawList = Array.isArray(data.suggestions)
          ? (data.suggestions as Array<Record<string, unknown>>)
          : null;

        if (Array.isArray(data.supported_sports) && data.supported_sports.length > 0) {
          setApiSports(data.supported_sports.map((s) => String(s)));
        }
        if (Array.isArray(data.supported_branches) && data.supported_branches.length > 0) {
          setApiBranches(
            (data.supported_branches as Array<Record<string, unknown>>)
              .map((b) => ({
                id: Number(b.id),
                name: String(b.name || ''),
              }))
              .filter((b) => Number.isFinite(b.id) && b.name)
          );
        }

        const visibleCap = Number(data.default_visible_count ?? DEFAULT_VISIBLE_SUGGESTIONS);
        if (Number.isFinite(visibleCap) && visibleCap >= 4 && visibleCap <= 12) {
          setDefaultVisibleCount(visibleCap);
        }

        setDataConnected(Boolean(data.data_connected));
        setRawApiSuggestions(rawList);

        // Extract Phase 3 AI Tournament Recommender spotlight payloads
        const collectedRecs: RecommendedTournamentPayload[] = [];
        const seenKeys = new Set<string>();
        const pushRec = (candidate: unknown) => {
          const norm = normalizeRecommendedTournament(candidate);
          if (!norm) return;
          const k = `${norm.branch_id ?? 'all'}_${norm.sport_type}_${norm.title}`;
          if (!seenKeys.has(k)) {
            seenKeys.add(k);
            collectedRecs.push(norm);
          }
        };

        if (Array.isArray(data.tournament_recommendations)) {
          for (const item of data.tournament_recommendations) {
            if (item && typeof item === 'object' && 'recommended_tournament' in (item as Record<string, unknown>)) {
              pushRec((item as Record<string, unknown>).recommended_tournament);
            } else {
              pushRec(item);
            }
          }
        }
        if (rawList) {
          for (const s of rawList) {
            if (s.is_tournament_recommendation && s.recommended_tournament) {
              pushRec(s.recommended_tournament);
            }
          }
        }
        setTournamentRecs(collectedRecs);
      } catch {
        if (seq !== requestSeqRef.current) return;
        // Seamless static fallback: zero fabricated metrics or fake AI badges
        setDataConnected(false);
        setRawApiSuggestions(null);
        setTournamentRecs([]);
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [selectedBranchId]
  );

  useEffect(() => {
    void fetchQuickSuggestions();
  }, [fetchQuickSuggestions]);

  const allSuggestions = useMemo(() => {
    const merged = buildMergedSuggestionsList({
      apiSuggestions: rawApiSuggestions,
      supportedSports,
    });
    return rotateSuggestionsForDisplay(merged, rotationStep);
  }, [rawApiSuggestions, supportedSports, rotationStep]);

  const tabCounts = useMemo(() => {
    const counts: Record<QuickSuggestionFilterTab, number> = {
      ALL: allSuggestions.length,
      AI_SUGGESTED: 0,
      DEMAND_BOOST: 0,
      CUSTOMER: 0,
      EVENT: 0,
      TOURNAMENT: 0,
    };
    for (const item of allSuggestions) {
      if (item.is_ai_suggested || item.filter_tags.includes('AI_SUGGESTED')) {
        counts.AI_SUGGESTED += 1;
      }
      if (item.filter_tags.includes('DEMAND_BOOST')) counts.DEMAND_BOOST += 1;
      if (item.filter_tags.includes('CUSTOMER')) counts.CUSTOMER += 1;
      if (item.filter_tags.includes('EVENT')) counts.EVENT += 1;
      if (item.filter_tags.includes('TOURNAMENT')) counts.TOURNAMENT += 1;
    }
    return counts;
  }, [allSuggestions]);

  const filteredSuggestions = useMemo(() => {
    if (activeTab === 'ALL') return allSuggestions;
    if (activeTab === 'AI_SUGGESTED') {
      return allSuggestions.filter(
        (item) => item.is_ai_suggested || item.filter_tags.includes('AI_SUGGESTED')
      );
    }
    return allSuggestions.filter((item) => item.filter_tags.includes(activeTab));
  }, [allSuggestions, activeTab]);

  const visibleSuggestions = useMemo(
    () =>
      expanded
        ? filteredSuggestions
        : filteredSuggestions.slice(0, defaultVisibleCount),
    [filteredSuggestions, expanded, defaultVisibleCount]
  );

  const hiddenCount = Math.max(0, filteredSuggestions.length - defaultVisibleCount);

  const handleRefreshClick = () => {
    const nextStep = rotationStep + 1;
    setRotationStep(nextStep);
    const seed = `seed_${Date.now()}_${nextStep}`;
    void fetchQuickSuggestions({ isManualRefresh: true, seedOverride: seed });
  };

  const handleChipClick = (item: QuickSuggestionItem) => {
    setSelectedId(item.id);
    onSelectSuggestion(item, {
      supportedSports,
      supportedBranches,
    });
  };

  return (
    <div
      data-testid="quick-suggestions-panel"
      className="rounded-xl bg-[#090d16]/85 border border-slate-800/90 p-3 space-y-2.5"
    >
      {/* Header Row: Title + Data Signal Status + Refresh & Expand Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-extrabold text-cyan-200 flex items-center gap-1.5">
            <Sparkles size={12} className="text-emerald-400 shrink-0" />
            <span>Gợi ý nhanh:</span>
          </span>

          {dataConnected && tabCounts.AI_SUGGESTED > 0 ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[9.5px] font-bold text-emerald-300">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span>AI phân tích dữ liệu thật ({tabCounts.AI_SUGGESTED})</span>
            </span>
          ) : !loading ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800/90 border border-slate-700/80 text-[9.5px] font-semibold text-slate-300">
              <Database size={10} className="text-cyan-400 shrink-0" />
              <span>{supportedSports.length} môn hỗ trợ</span>
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleRefreshClick}
            disabled={loading || refreshing}
            title="Phân tích lại dữ liệu mới nhất và xoay vòng danh sách gợi ý"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900/95 hover:bg-slate-800 border border-slate-700/80 hover:border-cyan-500/45 text-[10px] font-bold text-cyan-200 transition-all disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              size={11}
              className={`text-cyan-400 shrink-0 ${refreshing ? 'animate-spin' : ''}`}
            />
            <span>Làm mới gợi ý</span>
          </button>

          {filteredSuggestions.length > defaultVisibleCount && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-[10px] font-bold text-emerald-200 transition-all cursor-pointer"
            >
              <span>{expanded ? 'Thu gọn' : `Xem tất cả (+${hiddenCount})`}</span>
              {expanded ? (
                <ChevronUp size={11} className="text-emerald-300 shrink-0" />
              ) : (
                <ChevronDown size={11} className="text-emerald-300 shrink-0" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* AI Tournament Recommender Spotlight Cards (Phase 3) */}
      {tournamentRecs.length > 0 && (
        <div className="space-y-2 pt-0.5">
          {tournamentRecs.slice(0, 2).map((rec, idx) => (
            <div
              key={`${rec.title}-${idx}`}
              className="rounded-xl bg-gradient-to-br from-amber-950/60 via-[#0f172a] to-emerald-950/45 border border-amber-400/50 p-3 space-y-2 shadow-[0_0_18px_rgba(245,158,11,0.14)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/55 text-[10px] font-extrabold text-amber-200">
                  <Trophy size={11} className="text-amber-300 shrink-0" />
                  <span>🏆 AI Đề xuất Tổ chức Giải đấu</span>
                </span>
                <div className="flex flex-wrap items-center gap-1 text-[10px] font-mono">
                  {rec.matchmaking_posts_30d !== undefined && rec.matchmaking_posts_30d > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 font-bold">
                      {rec.matchmaking_posts_30d} kèo/30d
                    </span>
                  )}
                  {rec.weekend_vacancy_pct !== undefined && rec.weekend_vacancy_pct > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-rose-200 font-bold">
                      Trống cuối tuần {Math.round(rec.weekend_vacancy_pct)}%
                    </span>
                  )}
                </div>
              </div>

              <div>
                <div className="text-xs font-extrabold text-white leading-snug">{rec.title}</div>
                <div className="text-[10.5px] text-slate-300 mt-0.5">
                  {rec.sport_type} • {rec.branch_name} • {rec.min_participants}–
                  {rec.max_participants} đội ({rec.format})
                </div>
                {rec.rationale && (
                  <p className="text-[10.5px] text-amber-100/85 mt-1 leading-snug">
                    {rec.rationale}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[10.5px]">
                <div className="rounded-lg bg-[#090d16]/85 border border-slate-800 px-2 py-1.5">
                  <div className="text-[9.5px] text-[#94a3b8]">Lệ phí / Early Bird</div>
                  <div className="font-mono font-bold text-emerald-300">
                    {formatVnd(rec.entry_fee)}
                    {rec.early_bird_fee ? (
                      <span className="text-amber-300"> / {formatVnd(rec.early_bird_fee)}</span>
                    ) : null}
                  </div>
                </div>
                <div className="rounded-lg bg-[#090d16]/85 border border-slate-800 px-2 py-1.5">
                  <div className="text-[9.5px] text-[#94a3b8]">Cơ cấu giải thưởng</div>
                  <div className="font-bold text-amber-200 truncate" title={rec.prize_pool_text}>
                    {rec.prize_pool_text || 'Cúp + Quà SPORTY'}
                  </div>
                </div>
                <div className="rounded-lg bg-[#090d16]/85 border border-emerald-500/30 px-2 py-1.5 col-span-2 sm:col-span-1">
                  <div className="text-[9.5px] text-emerald-300 flex items-center gap-0.5">
                    <TrendingUp size={9} />
                    <span>Dự kiến Gross / Net</span>
                  </div>
                  <div className="font-mono font-extrabold text-emerald-300 truncate">
                    {formatVnd(rec.estimated_gross_revenue_vnd)} /{' '}
                    {formatVnd(rec.estimated_net_revenue_vnd)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-0.5">
                {onLaunchRecommendedTournament && (
                  <button
                    type="button"
                    onClick={() => onLaunchRecommendedTournament(rec)}
                    className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-400 hover:from-amber-400 hover:to-yellow-300 text-slate-950 font-extrabold text-[11px] cursor-pointer shadow-md"
                  >
                    <Trophy size={12} className="text-slate-950 shrink-0" />
                    <span>🏆 Khởi tạo Giải đấu ngay</span>
                  </button>
                )}
                {onGenerateDripForRecommendation && (
                  <button
                    type="button"
                    onClick={() => onGenerateDripForRecommendation(rec)}
                    className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/55 text-emerald-100 font-extrabold text-[11px] cursor-pointer"
                  >
                    <Rocket size={12} className="text-emerald-300 shrink-0" />
                    <span>🚀 Tạo Chuỗi Chiến dịch 3 Chặng</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Category Filter Pills */}
      <div
        role="tablist"
        aria-label="Bộ lọc gợi ý chiến dịch"
        className="flex flex-wrap items-center gap-1"
      >
        {QUICK_SUGGESTION_FILTER_TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          const count = tabCounts[tab.id];
          const isAiTab = tab.id === 'AI_SUGGESTED';

          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10.5px] font-bold border transition-all cursor-pointer ${
                isActive
                  ? isAiTab
                    ? 'bg-emerald-500/20 border-emerald-400/65 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.22)]'
                    : 'bg-cyan-500/20 border-cyan-400/60 text-cyan-100 shadow-[0_0_10px_rgba(6,182,212,0.18)]'
                  : 'bg-[#0f172a]/80 border-slate-800 hover:border-slate-700 text-[#94a3b8] hover:text-slate-200'
              }`}
            >
              {isAiTab && <Sparkles size={10} className="text-emerald-400 shrink-0" />}
              <span>{tab.label}</span>
              <span
                className={`px-1 py-0 rounded text-[9.5px] font-mono ${
                  isActive
                    ? 'bg-slate-950/60 text-emerald-300'
                    : 'bg-slate-900/80 text-slate-400'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Chips Grid or Skeleton Loading State */}
      {loading && rawApiSuggestions === null ? (
        <div
          aria-busy="true"
          aria-label="Đang phân tích dữ liệu và tải gợi ý chiến dịch"
          className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5"
        >
          {Array.from({ length: DEFAULT_VISIBLE_SUGGESTIONS }).map((_, idx) => (
            <div
              key={idx}
              className="h-[52px] rounded-xl bg-slate-900/90 border border-slate-800/90 p-2.5 flex items-center gap-2.5 animate-pulse"
            >
              <div className="w-7 h-7 rounded-lg bg-slate-800 shrink-0" />
              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="h-2.5 w-3/4 rounded bg-slate-800" />
                <div className="h-2 w-1/2 rounded bg-slate-800/80" />
              </div>
            </div>
          ))}
        </div>
      ) : visibleSuggestions.length === 0 ? (
        <div className="rounded-xl bg-[#0f172a]/70 border border-slate-800/90 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94a3b8]">
          <span>
            {activeTab === 'AI_SUGGESTED'
              ? 'Hiện chưa có tín hiệu bất thường từ dữ liệu đặt sân thực tế cần AI cảnh báo riêng.'
              : 'Không có gợi ý phù hợp trong bộ lọc này với danh sách môn thể thao hiện tại.'}
          </span>
          {activeTab !== 'ALL' && (
            <button
              type="button"
              onClick={() => setActiveTab('ALL')}
              className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-[10.5px] font-bold text-cyan-200 cursor-pointer"
            >
              Xem tất cả ({tabCounts.ALL})
            </button>
          )}
        </div>
      ) : (
        <div
          className={`grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5 ${
            expanded && visibleSuggestions.length > 10
              ? 'max-h-[340px] overflow-y-auto pr-1'
              : ''
          }`}
        >
          {visibleSuggestions.map((item) => {
            const isSelected = selectedId === item.id;
            const tooltipParts = [
              item.full_label,
              `Chi nhánh: ${item.branch_name || 'Toàn hệ thống SPORTY'}`,
              `Môn: ${item.sport_types.join(', ')}`,
              `Khung giờ: ${item.applicable_time_window} • Giảm ${item.discount_percent}%`,
            ];
            if (item.is_ai_suggested && item.data_evidence) {
              tooltipParts.push(`Dữ liệu thực tế: ${item.data_evidence}`);
            }

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleChipClick(item)}
                title={tooltipParts.join(' | ')}
                className={`group w-full text-left rounded-xl px-2.5 py-2 border transition-all duration-150 flex items-start gap-2 cursor-pointer ${
                  isSelected
                    ? 'bg-emerald-500/15 border-emerald-400/75 ring-1 ring-emerald-400/35 shadow-[0_0_16px_rgba(16,185,129,0.2)]'
                    : item.is_ai_suggested
                      ? 'bg-gradient-to-br from-emerald-950/45 via-[#0f172a]/90 to-[#090d16] border-emerald-500/35 hover:border-emerald-400/65 hover:shadow-[0_0_14px_rgba(16,185,129,0.16)]'
                      : 'bg-[#0f172a]/80 hover:bg-slate-800/75 border-slate-800/95 hover:border-cyan-500/45 hover:shadow-[0_0_12px_rgba(6,182,212,0.12)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-7 h-7 rounded-lg flex items-center justify-center text-sm shrink-0 border transition-colors ${
                    isSelected || item.is_ai_suggested
                      ? 'bg-emerald-500/15 border-emerald-500/35'
                      : 'bg-[#090d16]/90 border-slate-800 group-hover:border-cyan-500/35'
                  }`}
                >
                  {item.icon}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className={`text-[11.5px] font-bold leading-snug truncate ${
                        isSelected
                          ? 'text-emerald-200'
                          : 'text-[#f8fafc] group-hover:text-cyan-100'
                      }`}
                    >
                      {item.label}
                    </span>

                    <span className="px-1.5 py-0.5 rounded bg-slate-950/80 border border-slate-800 font-mono text-[9.5px] font-extrabold text-emerald-300 shrink-0">
                      -{item.discount_percent}%
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1 mt-1">
                    {item.is_ai_suggested && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/45 text-[9px] font-extrabold text-emerald-200">
                        <Sparkles size={9} className="text-emerald-300 shrink-0" />
                        <span>{item.badge_text || 'AI đề xuất'}</span>
                      </span>
                    )}

                    {item.is_ai_suggested && item.metric_pill ? (
                      <span className="text-[9.5px] font-mono font-semibold text-cyan-300 truncate max-w-[185px]">
                        {item.metric_pill}
                      </span>
                    ) : (
                      <span className="text-[9.5px] text-[#94a3b8] truncate">
                        {item.sport_types.slice(0, 2).join(', ')} • {item.applicable_time_window}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
