import React from 'react';
import { formatDateOnly } from '../../../utils/dateTime';
import { CheckCircle2, ShieldCheck, Radio, X, Lock, RotateCcw, AlertTriangle } from 'lucide-react';
import type { ProposalItem } from './types';
import { formatVnd } from './types';

interface ApprovalConfirmModalProps {
  open: boolean;
  proposalId: string;
  targetDate?: string;
  version: number;
  selectedItems: ProposalItem[];
  approving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function ApprovalConfirmModal({
  open,
  proposalId,
  targetDate,
  version,
  selectedItems,
  approving,
  onCancel,
  onConfirm,
}: ApprovalConfirmModalProps) {
  if (!open) return null;

  const totalRevDiff = selectedItems.reduce((s, it) => s + Number(it.expected_revenue_diff || 0), 0);
  const uniqueFields = new Set(selectedItems.map((it) => it.field_id)).size;
  const discountSlots = selectedItems.filter((it) => it.adjustment_percent < 0).length;
  const surgeSlots = selectedItems.filter((it) => it.adjustment_percent > 0).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl bg-[#0d1424] border border-emerald-500/40 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between p-4 border-b border-white/10 bg-emerald-500/10">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={18} className="text-emerald-400" />
            <h3 className="text-sm font-extrabold text-white">
              Xác Nhận Phê Duyệt &amp; Đồng Bộ Bảng Giá Live (v{version})
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={approving}
            className="p-1 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-4 space-y-3.5 text-xs">
          <p className="text-slate-300 leading-relaxed">
            Hệ thống sẽ thực thi MCP Write Action{' '}
            <code className="px-1.5 py-0.5 rounded bg-slate-900 text-cyan-300 font-mono">
              approve_dynamic_price
            </code>
            , lưu đầy đủ vào bảng{' '}
            <strong className="text-white">PricingLogs (MSSQL sporty_ai_db)</strong> và đẩy bảng giá mới
            cho ngày <strong className="text-cyan-300 font-mono">{formatDateOnly(targetDate)}</strong> sang{' '}
            <strong className="text-emerald-300">2-booking-service (Port 5002)</strong> qua REST +
            Socket.io.
          </p>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-3 rounded-xl bg-slate-950/90 border border-white/10">
              <div className="text-[10.5px] text-slate-400">Mã đề xuất &amp; Phiên bản</div>
              <div className="font-mono font-bold text-cyan-300 mt-0.5">
                {proposalId.slice(0, 20)} • v{version}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/90 border border-white/10">
              <div className="text-[10.5px] text-slate-400">Phạm vi áp dụng</div>
              <div className="font-bold text-white mt-0.5">
                {selectedItems.length} khung giờ trên {uniqueFields} sân
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/90 border border-white/10">
              <div className="text-[10.5px] text-slate-400">Cơ cấu điều chỉnh</div>
              <div className="font-bold text-slate-200 mt-0.5">
                <span className="text-emerald-400">{discountSlots} giảm</span> •{' '}
                <span className="text-orange-400">{surgeSlots} tăng</span>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
              <div className="text-[10.5px] text-emerald-300">Chênh lệch doanh thu ước tính</div>
              <div className="font-mono font-extrabold text-emerald-300 mt-0.5">
                {totalRevDiff >= 0 ? '+' : ''}
                {formatVnd(totalRevDiff)}
              </div>
            </div>
          </div>

          <div className="space-y-1.5 p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/25 text-[11px] text-cyan-200">
            <div className="flex items-center gap-1.5 font-bold text-white">
              <ShieldCheck size={13} className="text-emerald-400" />
              <span>Cam kết an toàn vận hành (Enterprise Guardrails):</span>
            </div>
            <div className="flex items-center gap-1.5">
              <ShieldCheck size={11} className="text-orange-400 shrink-0" />
              <span>
                Bảo toàn 100% giá niêm yết gốc (Anchor Base Price) tại Catalog Service — mọi khung giờ tuân thủ cứng Sàn 60% – Trần 110%.
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <Lock size={11} className="text-cyan-400 shrink-0" />
              <span>
                Tuyệt đối không làm thay đổi giá của các khách hàng đang trong thời gian khóa giá giữ chỗ (
                <code className="font-mono">pricing-lock</code>).
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <Radio size={11} className="text-emerald-400 shrink-0" />
              <span>Phát sự kiện Socket.io đồng bộ tức thời sang Trang Đặt Sân Chính Thức &amp; Lịch Nhân Viên.</span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 p-4 border-t border-white/10 bg-slate-950/60">
          <button
            type="button"
            disabled={approving}
            onClick={onCancel}
            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
          >
            Hủy bỏ
          </button>
          <button
            type="button"
            disabled={approving}
            onClick={onConfirm}
            className="px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 font-extrabold text-xs shadow-lg shadow-emerald-500/25 flex items-center gap-1.5 disabled:opacity-50"
          >
            <CheckCircle2 size={14} />
            <span>{approving ? 'Đang đồng bộ Live...' : `Xác Nhận Duyệt & Đẩy Giá Live (v${version})`}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export interface RevokeConfirmModalProps {
  open: boolean;
  proposalCode: string;
  bookingDate: string;
  branchLabel: string;
  revoking: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function RevokeConfirmModal({
  open,
  proposalCode,
  bookingDate,
  branchLabel,
  revoking,
  onCancel,
  onConfirm,
}: RevokeConfirmModalProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl bg-[#0d1424] border border-amber-500/45 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between p-4 border-b border-white/10 bg-amber-500/10">
          <div className="flex items-center gap-2">
            <RotateCcw size={17} className="text-amber-400" />
            <h3 className="text-sm font-extrabold text-white">
              Xác Nhận Khôi Phục Giá Niêm Yết Gốc
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={revoking}
            className="p-1 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs">
          <p className="text-slate-300 leading-relaxed">
            Hành động này sẽ thu hồi bảng giá động AI đang áp dụng Live và đưa toàn bộ khung giờ về{' '}
            <strong className="text-white">giá niêm yết gốc (Catalog Base Price)</strong> ngay lập tức.
          </p>

          <div className="grid grid-cols-2 gap-2">
            <div className="p-2.5 rounded-xl bg-slate-950/90 border border-white/10">
              <div className="text-[10.5px] text-slate-400">Ngày áp dụng</div>
              <div className="font-mono font-bold text-amber-300 mt-0.5">{formatDateOnly(bookingDate)}</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950/90 border border-white/10">
              <div className="text-[10.5px] text-slate-400">Phạm vi chi nhánh</div>
              <div className="font-bold text-white mt-0.5 truncate" title={branchLabel}>
                {branchLabel}
              </div>
            </div>
          </div>

          {proposalCode && (
            <div className="px-3 py-2 rounded-xl bg-slate-950/80 border border-white/10 text-[11px] text-slate-300 font-mono">
              Mã đề xuất: <strong className="text-cyan-300">{proposalCode}</strong>
            </div>
          )}

          <div className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200">
            <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
            <span>
              Các phiên giữ chỗ đang khóa giá (<code className="font-mono">pricing-lock</code>) của khách hàng vẫn được bảo toàn nguyên vẹn cho đến hết thời gian giữ chỗ.
            </span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 p-4 border-t border-white/10 bg-slate-950/60">
          <button
            type="button"
            disabled={revoking}
            onClick={onCancel}
            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
          >
            Hủy bỏ
          </button>
          <button
            type="button"
            disabled={revoking}
            onClick={onConfirm}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs shadow-lg shadow-amber-500/20 flex items-center gap-1.5 disabled:opacity-50"
          >
            <RotateCcw size={13} className={revoking ? 'animate-spin' : ''} />
            <span>{revoking ? 'Đang khôi phục...' : 'Khôi phục giá niêm yết'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
