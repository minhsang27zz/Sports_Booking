import React, { useMemo, useState, useEffect } from 'react';
import {
  Search,
  Filter,
  CloudRain,
  Sun,
  Cloud,
  Edit3,
  Check,
  X,
  Megaphone,
  ArrowRight,
  Home,
  TreePine,
  Sparkles,
  ShieldAlert,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type { ProposalItem } from './types';
import { RULE_META, formatVnd } from './types';

interface ProposalTableTabProps {
  items: ProposalItem[];
  selectedIds: Set<string>;
  activeVersion: number;
  selectedBranch: string;
  onBranchChange: (branch: string) => void;
  highlightChangedOnly: boolean;
  onToggleHighlightChangedOnly: (val: boolean) => void;
  onToggleSelect: (itemId: string) => void;
  onToggleSelectAll: (filteredIds: string[], selectAll: boolean) => void;
  onInlineOverride: (itemId: string, newPrice: number) => Promise<void>;
  onCreateQuickVoucher: (item: ProposalItem) => Promise<void>;
  creatingVoucherFor: string | null;
  disabled?: boolean;
}

export default function ProposalTableTab({
  items,
  selectedIds,
  activeVersion,
  selectedBranch,
  onBranchChange,
  highlightChangedOnly,
  onToggleHighlightChangedOnly,
  onToggleSelect,
  onToggleSelectAll,
  onInlineOverride,
  onCreateQuickVoucher,
  creatingVoucherFor,
  disabled = false,
}: ProposalTableTabProps) {
  const [slotFilter, setSlotFilter] = useState<string>('ALL');
  const [ruleFilter, setRuleFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Phân trang gọn để bảng không bị kéo dài quá và cân đối với khung Chat Co-Pilot
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(6);

  // State sửa trực tiếp 1 ô giá (inline override)
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editPriceInput, setEditPriceInput] = useState<string>('');
  const [savingInline, setSavingInline] = useState<boolean>(false);

  const uniqueBranches = useMemo(() => {
    return Array.from(new Set(items.map((it) => it.branch_name))).filter(Boolean);
  }, [items]);

  const uniqueSlots = useMemo(() => {
    return Array.from(new Set(items.map((it) => it.time_slot))).sort();
  }, [items]);

  const changedCount = useMemo(() => items.filter((it) => it.is_changed).length, [items]);

  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      if (selectedBranch !== 'ALL' && it.branch_name !== selectedBranch) return false;
      if (slotFilter !== 'ALL' && it.time_slot !== slotFilter) return false;
      if (ruleFilter !== 'ALL' && it.triggered_rule !== ruleFilter) return false;
      if (highlightChangedOnly && !it.is_changed) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${it.field_name} ${it.branch_name} ${it.sport_type} ${it.time_slot} ${it.reason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, selectedBranch, slotFilter, ruleFilter, highlightChangedOnly, searchQuery]);

  // Reset về trang 1 khi bộ lọc hoặc số dòng/trang thay đổi
  useEffect(() => {
    setCurrentPage(1);
  }, [selectedBranch, slotFilter, ruleFilter, highlightChangedOnly, searchQuery, pageSize, activeVersion]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  const pageNumbers = useMemo(() => {
    const pages: number[] = [];
    const maxVisible = 5;
    let start = Math.max(1, safePage - 2);
    const end = Math.min(totalPages, start + maxVisible - 1);
    start = Math.max(1, end - maxVisible + 1);
    for (let i = start; i <= end; i += 1) {
      pages.push(i);
    }
    return pages;
  }, [safePage, totalPages]);

  const allFilteredSelected =
    filteredItems.length > 0 && filteredItems.every((it) => selectedIds.has(it.item_id));

  const startInlineEdit = (item: ProposalItem) => {
    setEditingItemId(item.item_id);
    setEditPriceInput(String(item.proposed_price));
  };

  const commitInlineEdit = async (item: ProposalItem) => {
    const parsed = Number(editPriceInput.replace(/[^\d]/g, ''));
    if (!parsed || parsed <= 0) {
      setEditingItemId(null);
      return;
    }
    setSavingInline(true);
    try {
      await onInlineOverride(item.item_id, parsed);
    } finally {
      setSavingInline(false);
      setEditingItemId(null);
    }
  };

  const renderMlBarColor = (pct: number) => {
    if (pct >= 80) return 'bg-gradient-to-r from-orange-500 to-rose-500';
    if (pct >= 55) return 'bg-gradient-to-r from-amber-400 to-orange-400';
    if (pct >= 35) return 'bg-gradient-to-r from-cyan-500 to-blue-500';
    return 'bg-gradient-to-r from-emerald-500 to-teal-400';
  };

  return (
    <div className="space-y-3 min-w-0 w-full">
      {/* Thanh Bộ lọc Thông minh */}
      <div className="flex flex-wrap items-center gap-2 bg-slate-950/70 border border-white/10 rounded-xl p-2.5 text-xs">
        <div className="relative flex-1 min-w-[165px]">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm sân, chi nhánh, lý do..."
            className="w-full bg-slate-900 border border-white/10 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500/50"
          />
        </div>

        <div className="flex items-center gap-1.5 text-slate-400">
          <Filter size={13} className="text-cyan-400" />
        </div>

        <select
          value={selectedBranch}
          onChange={(e) => onBranchChange(e.target.value)}
          aria-label="Lọc theo chi nhánh"
          className="bg-slate-900 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500/50"
        >
          <option value="ALL">Tất cả chi nhánh ({uniqueBranches.length})</option>
          {uniqueBranches.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>

        <select
          value={slotFilter}
          onChange={(e) => setSlotFilter(e.target.value)}
          aria-label="Lọc theo khung giờ"
          className="bg-slate-900 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500/50"
        >
          <option value="ALL">Tất cả khung giờ</option>
          {uniqueSlots.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <select
          value={ruleFilter}
          onChange={(e) => setRuleFilter(e.target.value)}
          aria-label="Lọc theo quy tắc"
          className="bg-slate-900 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500/50"
        >
          <option value="ALL">Tất cả 6 quy tắc</option>
          {Object.entries(RULE_META).map(([rid, meta]) => (
            <option key={rid} value={rid}>
              {meta.short}
            </option>
          ))}
        </select>

        {activeVersion > 1 && changedCount > 0 && (
          <button
            type="button"
            onClick={() => onToggleHighlightChangedOnly(!highlightChangedOnly)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-all flex items-center gap-1 ${
              highlightChangedOnly
                ? 'bg-cyan-500/25 text-cyan-200 border-cyan-400/60'
                : 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30 hover:bg-cyan-500/20'
            }`}
          >
            <Sparkles size={12} />
            <span>Đã sửa ({changedCount})</span>
          </button>
        )}
      </div>

      {/* Bảng Phân Tích Dự Đoán & Giá Dự Kiến — Cuộn ngang mượt mà, không cắt chữ cột phải */}
      <div className="w-full max-w-full overflow-x-auto overscroll-x-contain rounded-xl border border-white/10 bg-[#090d16]/85 [scrollbar-width:thin] [scrollbar-color:rgba(6,182,212,0.45)_rgba(15,23,42,0.5)]">
        <table className="w-full min-w-[1060px] text-left border-collapse">
          <colgroup>
            <col className="w-[36px]" />
            <col className="w-[164px]" />
            <col className="w-[96px]" />
            <col className="w-[118px]" />
            <col className="w-[88px]" />
            <col className="w-[144px]" />
            <col className="w-[224px]" />
            <col className="w-[190px]" />
          </colgroup>
          <thead>
            <tr className="bg-slate-900/95 border-b border-white/10 text-[10px] uppercase tracking-wider text-slate-400">
              <th className="py-2.5 px-2 text-center">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={(e) =>
                    onToggleSelectAll(
                      filteredItems.map((it) => it.item_id),
                      e.target.checked
                    )
                  }
                  disabled={disabled}
                  title="Chọn hoặc bỏ chọn tất cả khung giờ khớp bộ lọc"
                  className="w-3.5 h-3.5 accent-emerald-500 rounded cursor-pointer"
                />
              </th>
              <th className="py-2.5 px-2.5 whitespace-nowrap">Sân &amp; Chi nhánh</th>
              <th className="py-2.5 px-2 whitespace-nowrap">Khung giờ</th>
              <th className="py-2.5 px-2 whitespace-nowrap">Bối cảnh MCP</th>
              <th className="py-2.5 px-2 whitespace-nowrap">Dự báo ML</th>
              <th className="py-2.5 px-2 whitespace-nowrap">Quy tắc</th>
              <th
                className="py-2.5 px-2 whitespace-nowrap"
                title="Giá gốc niêm yết cố định (Anchor Price) → Giá dự kiến trong biên độ Guardrails 60%–110%"
              >
                Giá gốc → Dự kiến
              </th>
              <th className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
                Tác động DT &amp; Voucher
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-white/5 text-xs">
            {paginatedItems.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-10 text-center text-slate-500">
                  Không có khung giờ nào khớp với bộ lọc hiện tại.
                </td>
              </tr>
            ) : (
              paginatedItems.map((item) => {
                const isSelected = selectedIds.has(item.item_id);
                const ruleMeta = RULE_META[item.triggered_rule] || RULE_META.RULE_6_DEFAULT_BASE;
                const isLowDemand =
                  item.triggered_rule === 'RULE_4_LOW_OCCUPANCY' ||
                  item.triggered_rule === 'RULE_1_BAD_WEATHER' ||
                  item.ml_forecast_pct < 45;
                const isEditing = editingItemId === item.item_id;

                return (
                  <tr
                    key={item.item_id}
                    className={`transition-colors ${
                      item.is_changed
                        ? 'bg-cyan-500/[0.07] hover:bg-cyan-500/[0.12]'
                        : isSelected
                          ? 'hover:bg-white/[0.03]'
                          : 'opacity-55 hover:opacity-80'
                    }`}
                  >
                    {/* Checkbox */}
                    <td className="py-2.5 px-2 text-center align-middle">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => onToggleSelect(item.item_id)}
                        disabled={disabled}
                        className="w-3.5 h-3.5 accent-emerald-500 rounded cursor-pointer"
                      />
                    </td>

                    {/* Sân & Chi nhánh */}
                    <td className="py-2.5 px-2.5 align-middle">
                      <div
                        className="font-bold text-white leading-snug truncate max-w-[160px]"
                        title={item.field_name}
                      >
                        {item.field_name}
                      </div>
                      <div className="flex items-center gap-1 mt-0.5 text-[10.5px] text-slate-400 whitespace-nowrap">
                        <span className="truncate max-w-[92px]" title={item.branch_name}>
                          {item.branch_name}
                        </span>
                        <span className="text-slate-600">•</span>
                        <span className="inline-flex items-center gap-0.5 text-slate-300 shrink-0">
                          {item.is_indoor ? (
                            <>
                              <Home size={10} className="text-violet-400 shrink-0" /> Trong nhà
                            </>
                          ) : (
                            <>
                              <TreePine size={10} className="text-emerald-400 shrink-0" /> Ngoài trời
                            </>
                          )}
                        </span>
                      </div>
                    </td>

                    {/* Khung giờ */}
                    <td className="py-2.5 px-2 align-middle whitespace-nowrap">
                      <div className="font-mono font-bold text-slate-100">{item.time_slot}</div>
                      <div className="text-[10.5px] text-slate-400 mt-0.5">{item.slot_category}</div>
                    </td>

                    {/* Bối cảnh MCP */}
                    <td className="py-2.5 px-2 align-middle whitespace-nowrap">
                      <div className="flex items-center gap-1 text-[11px] text-slate-200">
                        {item.weather_info.is_raining ? (
                          <CloudRain size={12} className="text-cyan-400 shrink-0" />
                        ) : item.weather_info.condition === 'cloudy' ? (
                          <Cloud size={12} className="text-slate-300 shrink-0" />
                        ) : (
                          <Sun size={12} className="text-amber-400 shrink-0" />
                        )}
                        <span className="font-semibold">{item.weather_info.temperature_c}°C</span>
                        <span className="text-slate-600">•</span>
                        <span className={item.weather_info.is_raining ? 'text-cyan-300 font-bold' : 'text-slate-400'}>
                          Mưa {item.weather_info.rain_probability}%
                        </span>
                      </div>
                      <div className="text-[10.5px] text-slate-400 mt-0.5">
                        Trống: <strong className="text-emerald-300">{item.available_slots_today}</strong>/16 slot
                      </div>
                    </td>

                    {/* Dự báo ML */}
                    <td className="py-2.5 px-2 align-middle">
                      <div className="flex items-center justify-between text-[11px] mb-1 whitespace-nowrap">
                        <span className="font-bold text-white">{item.ml_forecast_pct}%</span>
                        <span className="text-[10px] text-slate-400">
                          → {item.dynamic_occupancy_pct}%
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${renderMlBarColor(item.ml_forecast_pct)}`}
                          style={{ width: `${Math.min(100, Math.max(8, item.ml_forecast_pct))}%` }}
                        />
                      </div>
                    </td>

                    {/* Quy tắc kích hoạt */}
                    <td className="py-2.5 px-2 align-middle whitespace-nowrap">
                      <span
                        title={item.reason}
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border whitespace-nowrap ${ruleMeta.badgeClass}`}
                      >
                        {ruleMeta.short}
                      </span>
                      {item.guardrail_clamped && (
                        <div
                          title={
                            item.guardrail_note ||
                            'Đã tự động kẹp an toàn trong biên độ Sàn 60% – Trần 110%'
                          }
                          className="flex items-center gap-0.5 text-[10px] text-orange-300 mt-0.5 font-semibold"
                        >
                          <ShieldAlert size={10} className="shrink-0" /> Kẹp 60%–110%
                        </div>
                      )}
                    </td>

                    {/* Giá gốc -> Giá dự kiến (+ Vết đổi phiên bản + Sửa nhanh inline) */}
                    <td className="py-2.5 px-2 align-middle whitespace-nowrap">
                      {isEditing ? (
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              step={5000}
                              value={editPriceInput}
                              onChange={(e) => setEditPriceInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitInlineEdit(item);
                                if (e.key === 'Escape') setEditingItemId(null);
                              }}
                              autoFocus
                              className="w-24 bg-slate-900 border border-cyan-400/70 rounded-md px-2 py-1 text-xs font-mono font-bold text-white focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingInline}
                              onClick={() => commitInlineEdit(item)}
                              className="p-1 rounded bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-300"
                              title="Lưu giá mới (tự kẹp 60%-110%)"
                            >
                              <Check size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingItemId(null)}
                              className="p-1 rounded bg-white/5 hover:bg-white/15 text-slate-400"
                            >
                              <X size={12} />
                            </button>
                          </div>
                          <span className="text-[9.5px] text-orange-300/90">
                            Biên: {formatVnd(item.floor_price)} – {formatVnd(item.ceiling_price)}
                          </span>
                        </div>
                      ) : (
                        <div>
                          <div className="flex items-center gap-1">
                            <span
                              className={`text-[11px] font-mono ${
                                item.proposed_price !== item.base_price
                                  ? 'text-slate-500 line-through'
                                  : 'text-slate-400'
                              }`}
                              title="Giá gốc niêm yết cố định (Anchor Base Price)"
                            >
                              {formatVnd(item.base_price)}
                            </span>
                            <ArrowRight size={10} className="text-slate-600 shrink-0" />
                            <span
                              className={`text-xs font-extrabold font-mono ${
                                item.adjustment_percent < 0
                                  ? 'text-emerald-400'
                                  : item.adjustment_percent > 0
                                    ? 'text-orange-400'
                                    : 'text-slate-200'
                              }`}
                              title="Giá dự kiến sau khi áp dụng quy tắc định giá (Sàn 60% – Trần 110%)"
                            >
                              {formatVnd(item.proposed_price)}
                            </span>
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.2 rounded ${
                                item.adjustment_percent < 0
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : item.adjustment_percent > 0
                                    ? 'bg-orange-500/15 text-orange-300'
                                    : 'bg-slate-700/50 text-slate-400'
                              }`}
                            >
                              {item.adjustment_percent > 0 ? '+' : ''}
                              {item.adjustment_percent}%
                            </span>

                            {!disabled && (
                              <button
                                type="button"
                                onClick={() => startInlineEdit(item)}
                                title="Sửa nhanh mức giá ô này (kẹp cứng Sàn 60% – Trần 110%)"
                                className="p-1 rounded hover:bg-white/10 text-slate-400 hover:text-cyan-300 transition-colors shrink-0"
                              >
                                <Edit3 size={11} />
                              </button>
                            )}
                          </div>

                          {/* Vết thay đổi so với phiên bản trước (v2+) */}
                          {item.is_changed && item.previous_proposed_price !== null && (
                            <div className="flex items-center gap-1 mt-0.5 text-[10px]">
                              <span className="px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-200 font-bold border border-cyan-500/35">
                                Bản cũ: {formatVnd(item.previous_proposed_price)} → Mới
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </td>

                    {/* Tác động doanh thu & nút tạo Voucher Auto Marketing — Đủ rộng, căn phải, không cắt chữ */}
                    <td className="py-2.5 pl-2 pr-4 align-middle text-right whitespace-nowrap">
                      <div
                        className={`font-mono font-bold text-xs ${
                          item.expected_revenue_diff > 0
                            ? 'text-emerald-400'
                            : item.expected_revenue_diff < 0
                              ? 'text-rose-400'
                              : 'text-slate-400'
                        }`}
                      >
                        {item.expected_revenue_diff > 0 ? '+' : ''}
                        {formatVnd(item.expected_revenue_diff)}
                      </div>

                      {isLowDemand && (
                        <button
                          type="button"
                          disabled={creatingVoucherFor === item.item_id}
                          onClick={() => onCreateQuickVoucher(item)}
                          title="Tạo nhanh chiến dịch Voucher kích cầu giờ vắng qua Auto Marketing AI"
                          className="mt-1 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-orange-500/15 hover:bg-orange-500/30 border border-orange-500/35 text-[10.5px] font-bold text-orange-200 transition-all disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <Megaphone size={10} className="shrink-0" />
                          <span>
                            {creatingVoucherFor === item.item_id ? 'Đang tạo...' : '+ Voucher AI'}
                          </span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Thanh Phân Trang gọn gàng dưới bảng */}
      {filteredItems.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1 pt-0.5 text-xs text-slate-400">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span>
              Hiển thị{' '}
              <strong className="text-white font-mono">
                {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filteredItems.length)}
              </strong>{' '}
              / <strong className="text-white font-mono">{filteredItems.length}</strong> khung giờ
            </span>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-slate-500">Mỗi trang:</span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="bg-slate-900 border border-white/10 rounded-lg px-2 py-0.5 text-[11px] text-slate-200 font-mono focus:outline-none focus:border-cyan-500/50"
              >
                <option value={6}>6 dòng</option>
                <option value={8}>8 dòng</option>
                <option value={12}>12 dòng</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-1 self-end sm:self-auto">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-200 disabled:opacity-35 inline-flex items-center gap-0.5 transition-all"
            >
              <ChevronLeft size={13} />
              <span>Trước</span>
            </button>

            {pageNumbers.map((num) => (
              <button
                key={num}
                type="button"
                onClick={() => setCurrentPage(num)}
                className={`min-w-[28px] px-2 py-1 rounded-lg text-[11px] font-mono font-bold border transition-all ${
                  num === safePage
                    ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/60 shadow-sm shadow-emerald-500/15'
                    : 'bg-slate-900/80 text-slate-400 border-white/10 hover:text-white hover:border-white/25'
                }`}
              >
                {num}
              </button>
            ))}

            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-200 disabled:opacity-35 inline-flex items-center gap-0.5 transition-all"
            >
              <span>Sau</span>
              <ChevronRight size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
