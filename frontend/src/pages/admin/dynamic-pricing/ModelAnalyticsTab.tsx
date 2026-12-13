import React from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  Cell,
} from 'recharts';
import { Cpu, TrendingUp, Layers, Award } from 'lucide-react';
import type { ModelAnalyticsData } from './types';
import { RULE_META } from './types';

interface ModelAnalyticsTabProps {
  analytics: ModelAnalyticsData | null;
  loading: boolean;
}

export default function ModelAnalyticsTab({ analytics, loading }: ModelAnalyticsTabProps) {
  if (loading || !analytics?.model_comparison || !analytics?.simulation_3060) {
    return (
      <div className="p-8 text-center text-xs text-slate-400 bg-slate-950/60 rounded-xl border border-white/10">
        Đang tải báo cáo đối chiếu mô hình ML & mô phỏng 3.060 khung giờ...
      </div>
    );
  }

  const mc = analytics.model_comparison;
  const lr = mc.baseline_linear_regression;
  const rf = mc.random_forest;
  const sim = analytics.simulation_3060;

  const errorChartData = [
    {
      metric: 'WAPE (%)',
      'Linear Regression': lr.wape_percent,
      'Random Forest': rf.wape_percent,
    },
    {
      metric: 'MAE (×100)',
      'Linear Regression': Number((lr.mae * 100).toFixed(2)),
      'Random Forest': Number((rf.mae * 100).toFixed(2)),
    },
    {
      metric: 'RMSE (×100)',
      'Linear Regression': Number((lr.rmse * 100).toFixed(2)),
      'Random Forest': Number((rf.rmse * 100).toFixed(2)),
    },
  ];

  const ruleChartData = (sim.rule_activation_statistics || []).map((r) => ({
    rule_id: r.rule_id,
    short: RULE_META[r.rule_id]?.short || r.rule_id,
    rule_name: r.rule_name,
    count: r.count,
    percentage: r.percentage,
    color: RULE_META[r.rule_id]?.colorHex || '#10b981',
  }));

  return (
    <div className="space-y-4">
      {/* 3 Thẻ nổi bật tổng quan ML & Mô phỏng 3.060 khung giờ */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
          <div className="flex items-center justify-between text-[11px] text-emerald-300 font-semibold">
            <span>Mô hình tốt nhất (Active)</span>
            <Award size={15} className="text-emerald-400" />
          </div>
          <div className="text-base font-extrabold text-white mt-1">Random Forest Regressor</div>
          <div className="text-xs text-emerald-300 mt-1 font-mono">
            WAPE {rf.wape_percent}% • MAE {rf.mae} • R² {rf.r2_score}
          </div>
          <div className="text-[10px] text-slate-400 mt-1">
            Giảm <strong className="text-emerald-300">{mc.comparison_summary.wape_reduction_percent}%</strong> sai số WAPE so với Baseline
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30">
          <div className="flex items-center justify-between text-[11px] text-cyan-300 font-semibold">
            <span>Mô phỏng {sim.total_slots_simulated.toLocaleString()} khung giờ</span>
            <TrendingUp size={15} className="text-cyan-400" />
          </div>
          <div className="text-base font-extrabold text-cyan-300 mt-1">
            +{sim.impact_comparison.revenue_growth_percent}% Doanh Thu
          </div>
          <div className="text-xs text-slate-200 mt-1">
            Lấp đầy: {sim.fixed_pricing.average_occupancy_percent} →{' '}
            <strong className="text-emerald-300">{sim.dynamic_pricing.average_occupancy_percent}</strong>{' '}
            (+{sim.impact_comparison.occupancy_gain_percent}%)
          </div>
          <div className="text-[10px] text-slate-400 mt-1">
            Chuỗi kiểm thử {sim.simulation_days} ngày (Fixed vs Dynamic Pricing)
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-orange-500/10 border border-orange-500/30">
          <div className="flex items-center justify-between text-[11px] text-orange-300 font-semibold">
            <span>Chênh lệch Doanh thu 30 ngày</span>
            <Layers size={15} className="text-orange-400" />
          </div>
          <div className="text-base font-extrabold text-orange-300 mt-1 font-mono">
            +{Number(sim.impact_comparison.revenue_difference || 0).toLocaleString('vi-VN')}đ
          </div>
          <div className="text-[11px] text-slate-300 mt-1">
            Cố định: {sim.fixed_pricing.total_estimated_revenue_formatted}
          </div>
          <div className="text-[11px] text-emerald-300">
            Định giá động: {sim.dynamic_pricing.total_estimated_revenue_formatted}
          </div>
        </div>
      </div>

      {/* Biểu đồ Recharts + Bảng so sánh Linear Regression vs Random Forest */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5 pb-2">
        <div className="p-4 rounded-xl bg-[#090d16]/90 border border-white/10 flex flex-col">
          <div className="flex items-start justify-between gap-3 mb-3">
            <h4 className="text-xs font-bold text-white flex items-center gap-1.5 min-w-0 leading-snug">
              <Cpu size={14} className="text-emerald-400 shrink-0" />
              <span>Đối Chiếu Sai Số: Linear Regression vs Random Forest</span>
            </h4>
            <span className="shrink-0 whitespace-nowrap px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-[10px] text-slate-300 font-medium">
              {mc.split_type}
            </span>
          </div>

          <div className="w-full h-[220px]">
            <ResponsiveContainer width="100%" height={220} minWidth={0}>
              <BarChart data={errorChartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.07)" />
                <XAxis dataKey="metric" stroke="#94a3b8" fontSize={11} />
                <YAxis stroke="#94a3b8" fontSize={11} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0d1424',
                    border: '1px solid rgba(255,255,255,0.15)',
                    borderRadius: '10px',
                    fontSize: '11px',
                    color: '#fff',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar dataKey="Linear Regression" fill="#f97316" radius={[6, 6, 0, 0]} />
                <Bar dataKey="Random Forest" fill="#10b981" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-[11px] text-left border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-1.5">Mô hình</th>
                  <th className="py-1.5 text-right">MAE</th>
                  <th className="py-1.5 text-right">RMSE</th>
                  <th className="py-1.5 text-right">WAPE</th>
                  <th className="py-1.5 text-right">R²</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 font-mono">
                <tr className="text-slate-300">
                  <td className="py-1.5 font-sans">Linear Regression (Baseline)</td>
                  <td className="py-1.5 text-right">{lr.mae}</td>
                  <td className="py-1.5 text-right">{lr.rmse}</td>
                  <td className="py-1.5 text-right text-orange-300">{lr.wape_percent}%</td>
                  <td className="py-1.5 text-right">{lr.r2_score}</td>
                </tr>
                <tr className="text-emerald-300 font-bold bg-emerald-500/[0.06]">
                  <td className="py-1.5 font-sans">Random Forest Regressor</td>
                  <td className="py-1.5 text-right">{rf.mae}</td>
                  <td className="py-1.5 text-right">{rf.rmse}</td>
                  <td className="py-1.5 text-right">{rf.wape_percent}%</td>
                  <td className="py-1.5 text-right">{rf.r2_score}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Thống kê tần suất kích hoạt 6 quy tắc Rule Engine trong 3.060 khung giờ */}
        <div className="p-4 rounded-xl bg-[#090d16]/90 border border-white/10 flex flex-col">
          <div className="flex items-start justify-between gap-3 mb-3">
            <h4 className="text-xs font-bold text-white flex items-center gap-1.5 min-w-0 leading-snug">
              <Layers size={14} className="text-cyan-400 shrink-0" />
              <span>Tần Suất Kích Hoạt 6 Quy Tắc Rule Engine (3.060 Khung Giờ)</span>
            </h4>
            <span className="shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[10px] text-emerald-300 font-bold">
              Guardrails 100%
            </span>
          </div>

          <div className="w-full h-[220px]">
            <ResponsiveContainer width="100%" height={220} minWidth={0}>
              <BarChart
                data={ruleChartData}
                layout="vertical"
                margin={{ top: 4, right: 16, left: 8, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.07)" />
                <XAxis type="number" stroke="#94a3b8" fontSize={10} />
                <YAxis dataKey="short" type="category" stroke="#cbd5e1" fontSize={10} width={115} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0d1424',
                    border: '1px solid rgba(255,255,255,0.15)',
                    borderRadius: '10px',
                    fontSize: '11px',
                    color: '#fff',
                  }}
                />
                <Bar dataKey="count" name="Số lượt kích hoạt" radius={[0, 6, 6, 0]}>
                  {ruleChartData.map((entry) => (
                    <Cell key={entry.rule_id} fill={entry.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-3 space-y-1.5">
            {ruleChartData.map((r) => (
              <div
                key={r.rule_id}
                className="flex items-center justify-between text-[11px] px-2 py-1 rounded bg-white/[0.02]"
              >
                <span className="text-slate-300 truncate pr-2">{r.rule_name}</span>
                <span className="font-mono font-bold text-white shrink-0">
                  {r.count.toLocaleString()} lượt{' '}
                  <span className="text-cyan-300">({r.percentage})</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
