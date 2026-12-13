export interface WeatherInfo {
  condition: string;
  description: string;
  temperature_c: number;
  rain_probability: number;
  is_raining: boolean;
}

export interface McpExecutionStep {
  step_index: number;
  tool_name: string;
  label: string;
  source_service: string;
  status: 'SUCCESS' | 'RUNNING' | 'ERROR';
  latency_ms: number;
  trace_id: string;
  rbac_check: string;
  output_summary: string;
  jsonrpc_request: Record<string, unknown>;
  raw_output: Record<string, unknown>;
}

export interface ProposalItem {
  item_id: string;
  field_id: number;
  field_name: string;
  branch_id: number;
  branch_name: string;
  sport_type: string;
  is_indoor: boolean;
  slot_date: string;
  slot_hour: number;
  time_slot: string;
  weather_info: WeatherInfo;
  current_occupancy: number;
  booked_slots_today: number;
  available_slots_today: number;
  ml_forecast_pct: number;
  dynamic_occupancy_pct: number;
  demand_level: string;
  slot_category: string;
  triggered_rule: string;
  triggered_rule_name: string;
  base_price: number;
  proposed_price: number;
  previous_proposed_price: number | null;
  price_ratio: number;
  adjustment_percent: number;
  floor_price: number;
  ceiling_price: number;
  expected_revenue_fixed: number;
  expected_revenue_dynamic: number;
  expected_revenue_diff: number;
  factors: {
    demand: number;
    weather: number;
    peak_hour: number;
    combined?: number;
  };
  reason: string;
  is_changed: boolean;
  is_inline_overridden: boolean;
  guardrail_clamped: boolean;
  guardrail_note?: string;
  selected: boolean;
}

export interface ProposalSummary {
  total_slots: number;
  selected_slots: number;
  total_fixed_revenue_est: number;
  total_dynamic_revenue_est: number;
  expected_revenue_diff: number;
  expected_revenue_lift_pct: number;
  avg_occupancy_fixed_pct: number;
  avg_occupancy_dynamic_pct: number;
  expected_occupancy_gain_pct: number;
  discount_slots_count: number;
  surge_slots_count: number;
  base_slots_count: number;
  changed_slots_count: number;
  rule_breakdown: Record<string, number>;
}

export interface ProposalVersionMeta {
  version: number;
  label: string;
  change_summary: string;
  created_by: string;
  created_at: string;
  summary: ProposalSummary;
}

export interface ProposalVersionData {
  version: number;
  constraints: Record<string, unknown>;
  items: ProposalItem[];
  summary: ProposalSummary;
  change_summary: string;
  created_at: string;
}

export interface NegotiationMessage {
  id: number;
  role: 'assistant' | 'admin';
  content: string;
  action_type:
    | 'AUTO_SCAN'
    | 'EXPLAIN'
    | 'REVISE_DRAFT'
    | 'GUARDRAIL_CLAMPED'
    | 'APPROVE'
    | 'REJECT'
    | 'RESTORE'
    | 'REVOKED'
    | 'REVOKE'
    | string;
  version_ref: number;
  changed_count: number;
  changed_slots_count?: number;
  version_created?: boolean;
  guardrail_clamped?: boolean;
  revenue_delta?: number;
  revenue_diff_vs_prev?: number;
  trace_id: string;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface BranchWeatherSnapshot {
  branch_id: number;
  branch_name: string;
  district?: string;
  weather_condition: string;
  condition: string;
  temperature_c: number;
  humidity_percent?: number;
  rain_probability: string;
  rain_probability_num: number;
  is_raining: boolean;
  source?: string;
}

export type ProposalStatus = 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'REVOKED';
export type NormalizedSyncStatus = 'SYNCED' | 'SYNC_FAILED' | 'REVOKED' | 'PENDING';

export interface BookingSyncResult {
  synced: boolean;
  sync_status?: string;
  updatedCount: number;
  syncedSlotsCount?: number;
  protectedLocksCount?: number;
  socketBroadcasted?: boolean;
  syncedAt?: string;
  message?: string;
  error?: string;
  retryable?: boolean;
}

export interface PricingProposal {
  success: boolean;
  proposal_id: string;
  proposal_code?: string;
  target_date: string;
  status: ProposalStatus;
  sync_status?: string | null;
  synced_slots_count?: number | null;
  synced_at?: string | null;
  sync_error?: string | null;
  version_tag?: string | null;
  current_version: number;
  viewing_version?: number;
  trace_id: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  approved_by?: string | null;
  approved_at?: string | null;
  rejected_reason?: string | null;
  guardrails: {
    floor_pct: number;
    ceiling_pct: number;
    min_guardrail_pct?: number;
    max_guardrail_pct?: number;
  };
  policy_config?: Record<string, unknown>;
  mcp_execution_steps: McpExecutionStep[];
  weather_snapshot: Record<string, BranchWeatherSnapshot>;
  branch_weather_map?: Record<string, BranchWeatherSnapshot>;
  revenue_snapshot: Record<string, unknown>;
  availability_snapshot: Record<string, unknown>;
  booking_sync_result?: BookingSyncResult | null;
  versions: ProposalVersionMeta[];
  active_version_data: ProposalVersionData;
  messages: NegotiationMessage[];
}

export interface HeatmapCell {
  day_index: number;
  day_label: string;
  date: string;
  hour: number;
  time_label: string;
  occupancy_pct: number;
  is_overloaded: boolean;
  overload_label: string | null;
  base_price: number;
  proposed_price: number;
  adjustment_percent: number;
  triggered_rule: string;
  is_current_slot: boolean;
}

export interface ModelAnalyticsData {
  success: boolean;
  generated_at: string;
  current_day_index: number;
  current_hour_label: string;
  heatmap: {
    hours: string[];
    days: string[];
    rows: Array<{
      day_index: number;
      day_label: string;
      date: string;
      cells: HeatmapCell[];
    }>;
    legend: Record<string, string>;
  };
  model_comparison: {
    split_type: string;
    test_sample_count: number;
    baseline_linear_regression: {
      name: string;
      mae: number;
      rmse: number;
      wape_percent: number;
      r2_score: number;
    };
    random_forest: {
      name: string;
      mae: number;
      rmse: number;
      wape_percent: number;
      r2_score: number;
    };
    comparison_summary: {
      best_model: string;
      mae_reduction_percent: number;
      wape_reduction_percent: number;
      verdict: string;
    };
  };
  simulation_3060: {
    simulation_days: number;
    total_slots_simulated: number;
    fixed_pricing: {
      average_occupancy_rate: number;
      average_occupancy_percent: string;
      total_estimated_revenue: number;
      total_estimated_revenue_formatted: string;
    };
    dynamic_pricing: {
      average_occupancy_rate: number;
      average_occupancy_percent: string;
      total_estimated_revenue: number;
      total_estimated_revenue_formatted: string;
    };
    impact_comparison: {
      occupancy_gain_percent: number;
      revenue_difference: number;
      revenue_growth_percent: number;
      is_effective: boolean;
      summary: string;
    };
    rule_activation_statistics: Array<{
      rule_id: string;
      rule_name: string;
      count: number;
      percentage: string;
    }>;
  };
}

export interface PricingLogRecord {
  id: number;
  field_id: number;
  base_price: number;
  suggested_price: number;
  final_price: number;
  factor_demand: number;
  factor_weather: number;
  factor_peak_hour: number;
  reason: string;
  clean_reason: string;
  applied_at: string;
  created_at: string;
  proposal_id?: string | null;
  proposal_code?: string | null;
  proposal_version?: number | null;
  version_tag?: string | null;
  status?: string | null;
  rule_id: string;
  approved_by: string;
  time_slot?: string | null;
  booking_date?: string | null;
  sync_status?: string | null;
  synced_slots_count?: number | null;
  synced_at?: string | null;
}

export function normalizeSyncStatus(
  syncStatus?: string | null,
  status?: string | null,
  bookingSync?: BookingSyncResult | null
): NormalizedSyncStatus {
  const rawSync = String(syncStatus || bookingSync?.sync_status || '').toUpperCase().trim();
  const rawStatus = String(status || '').toUpperCase().trim();

  if (rawSync === 'REVOKED' || rawStatus === 'REVOKED') return 'REVOKED';
  if (rawSync === 'SYNC_FAILED' || rawSync === 'FAILED' || rawSync === 'ERROR') {
    return 'SYNC_FAILED';
  }
  if (
    rawSync === 'SYNCED' ||
    rawSync === 'SYNCED_BOOKING_SERVICE' ||
    rawSync === 'SYNCED_ALL_SERVICES' ||
    rawSync === 'SUCCESS'
  ) {
    return 'SYNCED';
  }
  if (bookingSync && bookingSync.synced === true) return 'SYNCED';
  if (bookingSync && bookingSync.synced === false && rawStatus === 'APPROVED') {
    return 'SYNC_FAILED';
  }
  return 'PENDING';
}

export const RULE_META: Record<
  string,
  { short: string; label: string; badgeClass: string; colorHex: string }
> = {
  RULE_1_BAD_WEATHER: {
    short: 'RULE 1 • Mưa',
    label: 'Giảm kích cầu ngày mưa (Ngoài trời)',
    badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
    colorHex: '#06b6d4',
  },
  RULE_2_PEAK_HOUR: {
    short: 'RULE 2 • Giờ Vàng',
    label: 'Phụ thu giờ cao điểm (17h–21h)',
    badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
    colorHex: '#f97316',
  },
  RULE_3_WEEKEND_DEMAND: {
    short: 'RULE 3 • Cuối Tuần',
    label: 'Điều chỉnh nhu cầu cao cuối tuần',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    colorHex: '#f59e0b',
  },
  RULE_4_LOW_OCCUPANCY: {
    short: 'RULE 4 • Thấp Điểm',
    label: 'Giảm kích cầu khung giờ vắng',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    colorHex: '#10b981',
  },
  RULE_5_INDOOR_RAINY: {
    short: 'RULE 5 • Trong Nhà Mưa',
    label: 'Ưu tiên sân mái che khi trời mưa',
    badgeClass: 'bg-violet-500/15 text-violet-300 border-violet-500/40',
    colorHex: '#8b5cf6',
  },
  RULE_6_DEFAULT_BASE: {
    short: 'RULE 6 • Giá Chuẩn',
    label: 'Áp dụng giá niêm yết tiêu chuẩn',
    badgeClass: 'bg-slate-500/15 text-slate-300 border-slate-500/35',
    colorHex: '#64748b',
  },
};

export function formatVnd(amount: number | null | undefined): string {
  const n = Number(amount || 0);
  return `${Math.round(n).toLocaleString('vi-VN')}đ`;
}

export { formatDateTime as formatTimestampVN } from '../../../utils/dateTime';
