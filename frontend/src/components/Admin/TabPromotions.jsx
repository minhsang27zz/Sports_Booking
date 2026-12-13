import React, { useState, useEffect, useCallback } from 'react';
import DateInput from '../DateInput';
import { formatDateOnly, vietnamDateKey } from '../../utils/dateTime';
import {
  Tag,
  Plus,
  Search,
  Edit3,
  Trash2,
  CheckCircle,
  XCircle,
  Sparkles,
  Copy,
  Calculator,
  Calendar,
  RefreshCw,
  Save,
  X,
  Percent,
  Layers,
  PlusCircle,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

const AI_VOUCHER_SUGGESTIONS = [
  {
    code: 'SPORTY_VIP30',
    discount_percentage: 30,
    max_discount: 120000,
    min_order_amount: 150000,
    usage_limit: 50,
    description: '[AI Đề Xuất] Giảm 30% (tối đa 120k) cho khách hàng đặt sân khung giờ sáng 08h - 11h (Giới hạn 50 mã)',
  },
  {
    code: 'SINHVIEN25',
    discount_percentage: 25,
    max_discount: 80000,
    min_order_amount: 100000,
    usage_limit: 100,
    description: '[AI Đề Xuất] Ưu đãi 25% dành cho học sinh, sinh viên và CLB trường học các ngày trong tuần',
  },
  {
    code: 'FLASHSALE50',
    discount_percentage: 50,
    max_discount: 100000,
    min_order_amount: 160000,
    usage_limit: 20,
    description: '[AI Đề Xuất] Flash Sale giảm 50% (tối đa 100k) dành cho 20 khách hàng đặt sân sớm nhất',
  },
  {
    code: 'CAULONG_PRO20',
    discount_percentage: 20,
    max_discount: 70000,
    min_order_amount: 0,
    usage_limit: 80,
    description: '[AI Đề Xuất] Khuyến mãi 20% trải nghiệm thảm cầu lông tiêu chuẩn thi đấu quốc tế',
  },
];

const fmtDateInput = (val) => {
  if (!val) return vietnamDateKey();
  try {
    return new Date(val).toISOString().slice(0, 10);
  } catch {
    return String(val).slice(0, 10);
  }
};

export default function TabPromotions() {
  const [promotions, setPromotions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [toast, setToast] = useState(null);

  const todayStr = vietnamDateKey();
  const nextMonthStr = vietnamDateKey(Date.now() + 30 * 86400000);

  // State Modal Phát hành / Chỉnh sửa Mã đơn
  const [showModal, setShowModal] = useState(false);
  const [editingPromo, setEditingPromo] = useState(null);
  const [saving, setSaving] = useState(false);
  const [unlimitedUsage, setUnlimitedUsage] = useState(false);
  const [formData, setFormData] = useState({
    code: '',
    description: '',
    discount_percentage: 20,
    max_discount: 100000,
    min_order_amount: 0,
    usage_limit: 50,
    used_count: 0,
    start_date: todayStr,
    end_date: nextMonthStr,
    is_active: true,
  });

  // State Modal Phát hành hàng loạt (Batch Issuance)
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [batchSaving, setBatchSaving] = useState(false);
  const [batchForm, setBatchForm] = useState({
    prefix: 'VIP2026',
    quantity: 5,
    discount_percentage: 25,
    max_discount: 80000,
    min_order_amount: 100000,
    usage_limit_per_code: 10,
    start_date: todayStr,
    end_date: nextMonthStr,
    description: 'Voucher phát hành giới hạn số lượng cho sự kiện thể thao SPORTY',
  });

  // State Kiểm thử áp dụng mã giảm giá trực tiếp
  const [testCode, setTestCode] = useState('');
  const [testPrice, setTestPrice] = useState(200000);
  const [testResult, setTestResult] = useState(null);
  const [testingPromo, setTestingPromo] = useState(false);

  const showToast = (type, text) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 4000);
  };

  const fetchPromotions = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/admin/promotions`);
      if (res.ok) {
        const json = await res.json();
        const list = json.data || (Array.isArray(json) ? json : []);
        setPromotions(list);
      }
    } catch (err) {
      console.error('Lỗi tải danh sách mã giảm giá:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPromotions();
  }, [fetchPromotions]);

  const handleOpenCreate = () => {
    setEditingPromo(null);
    setUnlimitedUsage(false);
    setFormData({
      code: `SPORTY_${Math.floor(Math.random() * 90 + 10)}`,
      description: 'Khuyến mãi đặc biệt khi đặt sân thể thao trực tuyến trên hệ thống SPORTY',
      discount_percentage: 20,
      max_discount: 100000,
      min_order_amount: 0,
      usage_limit: 50,
      used_count: 0,
      start_date: todayStr,
      end_date: nextMonthStr,
      is_active: true,
    });
    setShowModal(true);
  };

  const handleOpenEdit = (promo) => {
    setEditingPromo(promo);
    const hasLimit = promo.usage_limit !== null && promo.usage_limit !== undefined && Number(promo.usage_limit) > 0;
    setUnlimitedUsage(!hasLimit);
    setFormData({
      code: promo.code || '',
      description: promo.description || '',
      discount_percentage: Number(promo.discount_percentage || 20),
      max_discount: Number(promo.max_discount || 0),
      min_order_amount: Number(promo.min_order_amount || 0),
      usage_limit: hasLimit ? Number(promo.usage_limit) : 50,
      used_count: Number(promo.used_count || 0),
      start_date: fmtDateInput(promo.start_date),
      end_date: fmtDateInput(promo.end_date),
      is_active: Boolean(promo.is_active),
    });
    setShowModal(true);
  };

  const handleAISuggestForm = () => {
    const pick = AI_VOUCHER_SUGGESTIONS[Math.floor(Math.random() * AI_VOUCHER_SUGGESTIONS.length)];
    const suffix = Math.floor(Math.random() * 90 + 10);
    setUnlimitedUsage(false);
    setFormData({
      ...formData,
      code: `${pick.code}_${suffix}`,
      discount_percentage: pick.discount_percentage,
      max_discount: pick.max_discount,
      min_order_amount: pick.min_order_amount,
      usage_limit: pick.usage_limit,
      description: pick.description,
    });
  };

  const handleSavePromotion = async (e) => {
    e.preventDefault();
    if (!formData.code.trim()) {
      showToast('error', '⚠️ Vui lòng nhập mã giảm giá (Code)!');
      return;
    }
    setSaving(true);
    try {
      const url = editingPromo
        ? `${API_BASE_URL}/api/admin/promotions/${editingPromo.id}`
        : `${API_BASE_URL}/api/admin/promotions`;
      const method = editingPromo ? 'PUT' : 'POST';

      const payload = {
        code: formData.code.trim().toUpperCase(),
        description: formData.description.trim(),
        discount_percentage: Number(formData.discount_percentage),
        max_discount: Number(formData.max_discount) || null,
        min_order_amount: Number(formData.min_order_amount) || 0,
        usage_limit: unlimitedUsage ? null : Math.max(1, Number(formData.usage_limit || 50)),
        used_count: editingPromo ? Math.max(0, Number(formData.used_count || 0)) : 0,
        start_date: formData.start_date,
        end_date: formData.end_date,
        is_active: Boolean(formData.is_active),
      };

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok && data.success !== false) {
        showToast(
          'success',
          editingPromo
            ? `✅ Đã cập nhật mã khuyến mãi "${payload.code}" (Giới hạn: ${
                payload.usage_limit ? `${payload.usage_limit} lượt` : 'Không giới hạn'
              })!`
            : `🎉 Đã phát hành mã khuyến mãi "${payload.code}" (${
                payload.usage_limit ? `Giới hạn ${payload.usage_limit} lượt` : 'Không giới hạn'
              })!`
        );
        setShowModal(false);
        fetchPromotions();
      } else {
        showToast('error', `⚠️ ${data.message || 'Không thể lưu mã khuyến mãi'}`);
      }
    } catch {
      showToast('error', '⚠️ Lỗi kết nối tới Booking Service (Port 5002).');
    } finally {
      setSaving(false);
    }
  };

  // Phát hành lô mã hàng loạt (Batch Issuance)
  const handleIssueBatch = async (e) => {
    e.preventDefault();
    setBatchSaving(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/admin/promotions/issue-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batchForm),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        showToast('success', `🎉 ${data.message}`);
        setShowBatchModal(false);
        fetchPromotions();
      } else {
        showToast('error', `⚠️ ${data.message || 'Lỗi khi phát hành lô mã'}`);
      }
    } catch {
      showToast('error', '⚠️ Lỗi kết nối khi phát hành lô mã khuyến mãi.');
    } finally {
      setBatchSaving(false);
    }
  };

  // Cấp thêm nhanh số lượng lượt phát hành (+20 lượt)
  const handleAddMoreQuota = async (promo, addAmount = 20) => {
    const currentLimit = Number(promo.usage_limit || 0);
    const nextLimit = currentLimit > 0 ? currentLimit + addAmount : addAmount;
    try {
      const res = await fetch(`${API_BASE_URL}/api/admin/promotions/${promo.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usage_limit: nextLimit, is_active: true }),
      });
      if (res.ok) {
        showToast('success', `➕ Đã cấp thêm +${addAmount} lượt cho mã ${promo.code} (Tổng giới hạn: ${nextLimit} lượt)!`);
        fetchPromotions();
      }
    } catch {
      showToast('error', '⚠️ Không thể cập nhật giới hạn số lượng.');
    }
  };

  const handleToggleActive = async (promo) => {
    const nextState = !promo.is_active;
    try {
      const res = await fetch(`${API_BASE_URL}/api/admin/promotions/${promo.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: nextState }),
      });
      if (res.ok) {
        setPromotions((prev) => prev.map((p) => (p.id === promo.id ? { ...p, is_active: nextState } : p)));
        showToast(
          'success',
          nextState ? `✅ Đã mở phát hành lại mã ${promo.code}!` : `⏸️ Đã tạm dừng phát hành mã ${promo.code}!`
        );
      }
    } catch {
      showToast('error', '⚠️ Không thể cập nhật trạng thái mã giảm giá.');
    }
  };

  const handleDeletePromotion = async (promo) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/admin/promotions/${promo.id}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setPromotions((prev) => prev.filter((p) => p.id !== promo.id));
        showToast('success', `🗑️ Đã xóa mã khuyến mãi "${promo.code}" khỏi hệ thống!`);
      }
    } catch {
      showToast('error', '⚠️ Không thể xóa mã giảm giá.');
    }
  };

  const handleTestApplyVoucher = async (codeOverride) => {
    const codeToUse = (codeOverride !== undefined ? codeOverride : testCode).trim().toUpperCase();
    if (!codeToUse) return;
    setTestingPromo(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/promotions/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: codeToUse,
          originalPrice: Number(testPrice) || 200000,
        }),
      });
      const data = await res.json();
      if (res.ok && data.valid) {
        setTestResult({
          valid: true,
          code: data.code,
          discountPercentage: data.discountPercentage,
          discountAmount: data.discountAmount,
          originalPrice: data.originalPrice,
          finalPrice: data.finalPrice,
          usageLimit: data.usageLimit,
          usedCount: data.usedCount,
          remainingCount: data.remainingCount,
          message: data.message,
        });
      } else {
        setTestResult({
          valid: false,
          message: data.message || `Mã "${codeToUse}" không hợp lệ hoặc đã hết lượt!`,
        });
      }
    } catch {
      setTestResult({
        valid: false,
        message: 'Lỗi kết nối khi kiểm tra mã khuyến mãi.',
      });
    } finally {
      setTestingPromo(false);
    }
  };

  // Phân loại trạng thái
  const isPromoExhausted = (p) =>
    p.usage_limit && Number(p.usage_limit) > 0 && Number(p.used_count || 0) >= Number(p.usage_limit);

  const filteredPromotions = promotions.filter((p) => {
    const q = search.toLowerCase();
    const matchText =
      !q ||
      String(p.code || '').toLowerCase().includes(q) ||
      String(p.description || '').toLowerCase().includes(q);

    const endStr = fmtDateInput(p.end_date);
    const isExpired = endStr < todayStr;
    const exhausted = isPromoExhausted(p);
    const isCurrentlyActive = Boolean(p.is_active) && !isExpired && !exhausted;

    if (statusFilter === 'active') return matchText && isCurrentlyActive;
    if (statusFilter === 'exhausted') return matchText && exhausted;
    if (statusFilter === 'inactive') return matchText && (!p.is_active || isExpired);
    return matchText;
  });

  const activeCount = promotions.filter(
    (p) => Boolean(p.is_active) && fmtDateInput(p.end_date) >= todayStr && !isPromoExhausted(p)
  ).length;
  const exhaustedCount = promotions.filter((p) => isPromoExhausted(p)).length;
  const totalUsedCount = promotions.reduce((s, p) => s + Number(p.used_count || 0), 0);
  const totalQuotaCount = promotions.reduce((s, p) => s + Number(p.usage_limit || 0), 0);

  return (
    <div className="flex-1 flex flex-col gap-4 overflow-y-auto p-1 text-gray-200">
      {/* Header */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3 bg-black/40 border border-white/10 rounded-2xl p-4 md:p-5 backdrop-blur-md">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              <Tag size={18} />
            </div>
            <h2 className="text-lg md:text-xl font-extrabold text-white">
              Quản Lý Mã Giảm Giá, Phát Hành Voucher & Giới Hạn Số Lượng
            </h2>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
              Đồng bộ trực tiếp với Trang Thanh Toán QR & AI Marketing
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Phát hành mã khuyến mãi đơn lẻ hoặc theo lô, kiểm soát giới hạn số lượng lượt dùng (`usage_limit`), đơn tối thiểu và theo dõi lượt áp dụng theo thời gian thực.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={fetchPromotions}
            className="px-3 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin text-emerald-400' : ''} />
            <span>Làm mới</span>
          </button>

          <button
            onClick={() => setShowBatchModal(true)}
            className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/40 text-purple-200 font-extrabold text-xs transition-all"
          >
            <Layers size={14} className="text-purple-400" />
            <span>⚡ Phát Hành Lô Mã (Batch)</span>
          </button>

          <button
            onClick={handleOpenCreate}
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-extrabold text-xs shadow-lg shadow-emerald-500/20 transition-all"
          >
            <Plus size={15} />
            <span>+ Phát Hành Mã Giảm Giá Mới</span>
          </button>
        </div>
      </div>

      {toast && (
        <div
          className={`p-3 rounded-xl flex items-center gap-2 text-xs font-semibold ${
            toast.type === 'success'
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
              : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
          }`}
        >
          {toast.type === 'success' ? <CheckCircle size={16} /> : <XCircle size={16} />}
          <span>{toast.text}</span>
        </div>
      )}

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-4">
          <span className="text-[11px] text-gray-400">Tổng số Mã Đã Phát Hành</span>
          <div className="text-2xl font-black text-white mt-1">{promotions.length} mã</div>
          <span className="text-[10px] text-emerald-400 font-semibold">Lưu trữ trên sporty_booking_db</span>
        </div>

        <div className="bg-[#0d1322]/90 border border-emerald-500/25 rounded-2xl p-4">
          <span className="text-[11px] text-gray-400">Mã Đang Mở Phát Hành</span>
          <div className="text-2xl font-black text-emerald-400 mt-1">{activeCount} mã</div>
          <span className="text-[10px] text-gray-400">Còn hạn & Còn số lượng lượt dùng</span>
        </div>

        <div className="bg-[#0d1322]/90 border border-amber-500/25 rounded-2xl p-4">
          <span className="text-[11px] text-gray-400">Lượt Đã Dùng / Tổng Hạn Mức</span>
          <div className="text-2xl font-black text-amber-400 mt-1">
            {totalUsedCount} <span className="text-sm font-bold text-gray-400">/ {totalQuotaCount || '∞'} lượt</span>
          </div>
          <span className="text-[10px] text-gray-400">Tự động trừ lượt khi khách áp mã</span>
        </div>

        <div className="bg-[#0d1322]/90 border border-rose-500/25 rounded-2xl p-4">
          <span className="text-[11px] text-gray-400">Mã Đã Hết Lượt Phát Hành</span>
          <div className="text-2xl font-black text-rose-400 mt-1">{exhaustedCount} mã</div>
          <span className="text-[10px] text-rose-300">Có thể bấm "+20 lượt" để cấp thêm</span>
        </div>
      </div>

      {/* BỘ KIỂM THỬ ÁP DỤNG MÃ GIẢM GIÁ TRỰC TIẾP */}
      <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Calculator size={16} className="text-amber-400" />
            Kiểm Thử Áp Dụng Mã & Kiểm Tra Số Lượng Còn Lại (POST /api/promotions/apply)
          </h3>
          <span className="text-[11px] text-gray-400">Nhấn vào bất kỳ mã nào trong bảng bên dưới để kiểm thử nhanh</span>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5 text-xs">
          <div className="sm:w-52">
            <label className="text-[10px] text-gray-400 block mb-1">Giá thuê sân gốc (VNĐ)</label>
            <input
              type="number"
              value={testPrice}
              onChange={(e) => setTestPrice(Number(e.target.value))}
              className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-bold"
            />
          </div>
          <div className="flex-1">
            <label className="text-[10px] text-gray-400 block mb-1">Nhập Mã Voucher cần kiểm tra</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={testCode}
                onChange={(e) => setTestCode(e.target.value.toUpperCase())}
                onKeyDown={(e) => e.key === 'Enter' && handleTestApplyVoucher()}
                placeholder="Nhập mã (VD: WELCOME2026, HUGE50, VIPSPORTY)..."
                className="flex-1 bg-slate-900 border border-white/15 rounded-xl px-3.5 py-2 text-emerald-400 font-mono font-bold uppercase"
              />
              <button
                onClick={() => handleTestApplyVoucher()}
                disabled={testingPromo}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold shrink-0"
              >
                {testingPromo ? 'Đang tính...' : 'Áp Dụng Thử'}
              </button>
            </div>
          </div>
        </div>

        {testResult && (
          <div
            className={`p-3 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
              testResult.valid
                ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
            }`}
          >
            <div>
              <div className="font-semibold">{testResult.message}</div>
              {testResult.valid && (
                <div className="text-[11px] text-emerald-300/80 mt-0.5">
                  Số lượng phát hành:{' '}
                  {testResult.usageLimit
                    ? `Đã dùng ${testResult.usedCount}/${testResult.usageLimit} lượt (Còn lại ${testResult.remainingCount} lượt)`
                    : `Không giới hạn (Đã dùng ${testResult.usedCount || 0} lượt)`}
                </div>
              )}
            </div>
            {testResult.valid && (
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-gray-400 line-through">
                  Gốc: {Number(testResult.originalPrice).toLocaleString()}đ
                </span>
                <span className="text-amber-300 font-bold">
                  Giảm: -{Number(testResult.discountAmount).toLocaleString()}đ ({testResult.discountPercentage}%)
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-black">
                  Thanh toán: {Number(testResult.finalPrice).toLocaleString()}đ
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Thanh Tìm kiếm & Lọc + Bảng Danh sách Mã Giảm Giá */}
      <div className="bg-black/30 border border-white/10 rounded-2xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm theo mã Voucher hoặc mô tả chương trình..."
              className="w-full bg-slate-900 border border-white/15 rounded-xl pl-9 pr-3.5 py-2 text-xs text-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {[
              { id: 'all', label: `Tất cả (${promotions.length})` },
              { id: 'active', label: `Đang phát hành (${activeCount})` },
              { id: 'exhausted', label: `Hết số lượng (${exhaustedCount})` },
              { id: 'inactive', label: `Tạm khóa / Hết hạn (${promotions.length - activeCount - exhaustedCount})` },
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setStatusFilter(f.id)}
                className={`px-3 py-1.5 rounded-xl font-bold transition-all ${
                  statusFilter === f.id
                    ? 'bg-emerald-500 text-slate-950'
                    : 'bg-white/5 text-gray-400 hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto touch-scroll">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/10 text-gray-400 uppercase text-[10px]">
                <th className="py-2.5 px-3">Mã Voucher</th>
                <th className="py-2.5 px-3">Mức Giảm & Điều Kiện</th>
                <th className="py-2.5 px-3">Số Lượng Phát Hành (Đã dùng / Giới hạn)</th>
                <th className="py-2.5 px-3">Mô Tả Chương Trình</th>
                <th className="py-2.5 px-3">Thời Hạn</th>
                <th className="py-2.5 px-3">Trạng Thái</th>
                <th className="py-2.5 px-3 text-right">Thao Tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {filteredPromotions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-gray-500">
                    Chưa có mã khuyến mãi nào phù hợp. Hãy nhấn "+ Phát Hành Mã Giảm Giá Mới"!
                  </td>
                </tr>
              ) : (
                filteredPromotions.map((p) => {
                  const endStr = fmtDateInput(p.end_date);
                  const isExpired = endStr < todayStr;
                  const hasLimit = p.usage_limit !== null && p.usage_limit !== undefined && Number(p.usage_limit) > 0;
                  const limitNum = hasLimit ? Number(p.usage_limit) : 0;
                  const usedNum = Number(p.used_count || 0);
                  const remainingNum = hasLimit ? Math.max(0, limitNum - usedNum) : null;
                  const isExhausted = hasLimit && usedNum >= limitNum;
                  const usagePct = hasLimit ? Math.min(100, Math.round((usedNum / limitNum) * 100)) : 0;
                  const isActive = Boolean(p.is_active) && !isExpired && !isExhausted;

                  return (
                    <tr key={p.id} className="hover:bg-white/[0.04] transition-colors">
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span
                            onClick={() => {
                              setTestCode(p.code);
                              handleTestApplyVoucher(p.code);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 font-mono font-black text-emerald-300 cursor-pointer hover:bg-emerald-500/25"
                            title="Nhấn để thử áp dụng mã này"
                          >
                            {p.code}
                          </span>
                          <button
                            onClick={() => {
                              navigator.clipboard?.writeText(p.code);
                              showToast('success', `📋 Đã sao chép mã ${p.code}!`);
                            }}
                            className="p-1 text-gray-400 hover:text-white"
                            title="Copy mã"
                          >
                            <Copy size={12} />
                          </button>
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-black">
                              -{p.discount_percentage}%
                            </span>
                            <span className="text-gray-300 font-semibold text-[11px]">
                              Tối đa: {p.max_discount ? `${Number(p.max_discount).toLocaleString()}đ` : 'K.giới hạn'}
                            </span>
                          </div>
                          {Number(p.min_order_amount || 0) > 0 && (
                            <span className="text-[10px] text-slate-400">
                              Đơn tối thiểu: {Number(p.min_order_amount).toLocaleString()}đ
                            </span>
                          )}
                        </div>
                      </td>

                      {/* CỘT QUẢN LÝ SỐ LƯỢNG PHÁT HÀNH & LƯỢT DÙNG */}
                      <td className="py-3 px-3 whitespace-nowrap min-w-[210px]">
                        {hasLimit ? (
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-bold text-white">
                                Đã dùng: <span className="text-emerald-400">{usedNum}</span> / {limitNum} mã
                              </span>
                              <span
                                className={`font-bold text-[10px] ${
                                  isExhausted ? 'text-rose-400' : 'text-amber-300'
                                }`}
                              >
                                {isExhausted ? 'Hết lượt' : `Còn ${remainingNum} lượt`}
                              </span>
                            </div>
                            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  isExhausted
                                    ? 'bg-rose-500'
                                    : usagePct >= 80
                                    ? 'bg-amber-400'
                                    : 'bg-emerald-400'
                                }`}
                                style={{ width: `${usagePct}%` }}
                              />
                            </div>
                            <div className="flex items-center justify-between pt-0.5">
                              <span className="text-[10px] text-gray-500">Tỷ lệ dùng: {usagePct}%</span>
                              <button
                                type="button"
                                onClick={() => handleAddMoreQuota(p, 20)}
                                className="text-[10px] font-bold text-emerald-400 hover:text-emerald-300 flex items-center gap-0.5"
                                title="Cấp thêm 20 lượt phát hành cho mã này"
                              >
                                <PlusCircle size={11} /> +20 lượt
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 font-bold text-[10px]">
                                ∞ Không giới hạn
                              </span>
                              <div className="text-[10px] text-gray-400 mt-1">Đã áp dụng: {usedNum} lượt</div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(p)}
                              className="text-[10px] text-slate-400 hover:text-white underline"
                            >
                              Đặt giới hạn
                            </button>
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 text-gray-300 max-w-xs truncate" title={p.description}>
                        {p.description || 'Khuyến mãi đặt sân SPORTY'}
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap text-[11px] text-gray-400">
                        <div className="flex items-center gap-1">
                          <Calendar size={11} className="text-slate-500" />
                          <span>
                            {formatDateOnly(p.start_date)} → {formatDateOnly(p.end_date)}
                          </span>
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <button
                          onClick={() => handleToggleActive(p)}
                          className={`px-2.5 py-1 rounded-full text-[10px] font-bold border transition-all ${
                            isActive
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                              : isExhausted
                              ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                              : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                          }`}
                        >
                          {isActive
                            ? '● Đang phát hành'
                            : isExhausted
                            ? '⚠️ Hết số lượng'
                            : isExpired
                            ? 'Đã hết hạn'
                            : '○ Ngừng phát hành'}
                        </button>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => handleOpenEdit(p)}
                            className="p-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/35 text-blue-300"
                            title="Chỉnh sửa thông tin & giới hạn số lượng"
                          >
                            <Edit3 size={13} />
                          </button>
                          <button
                            onClick={() => handleDeletePromotion(p)}
                            className="p-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-300"
                            title="Xóa mã"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL PHÁT HÀNH / CHỈNH SỬA MÃ GIẢM GIÁ ĐƠN LẺ */}
      {showModal && (
        <div
          className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setShowModal(false)}
        >
          <div
            className="bg-[#0f172a] border border-white/15 rounded-2xl max-w-xl w-full p-5 space-y-4 shadow-2xl max-h-[92vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                <Tag size={17} className="text-emerald-400" />
                {editingPromo ? `Chỉnh Sửa Mã & Giới Hạn: ${editingPromo.code}` : 'Phát Hành Mã Giảm Giá Mới'}
              </h3>
              <button onClick={() => setShowModal(false)} className="text-gray-400 hover:text-white">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSavePromotion} className="space-y-3.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-gray-400">Điền thông tin hoặc nhờ AI gợi ý chiến dịch:</span>
                <button
                  type="button"
                  onClick={handleAISuggestForm}
                  className="px-3 py-1 rounded-lg bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/40 text-purple-300 font-bold flex items-center gap-1"
                >
                  <Sparkles size={12} /> 🤖 AI Gợi Ý Mã & Số Lượng
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Mã Voucher (Code) *</label>
                  <input
                    type="text"
                    required
                    value={formData.code}
                    onChange={(e) => setFormData({ ...formData, code: e.target.value.toUpperCase() })}
                    placeholder="VD: SPORTY30"
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-emerald-400 font-mono font-black uppercase"
                  />
                </div>

                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Mức giảm (%) *</label>
                  <div className="relative">
                    <input
                      type="number"
                      min="1"
                      max="100"
                      required
                      value={formData.discount_percentage}
                      onChange={(e) => setFormData({ ...formData, discount_percentage: Number(e.target.value) })}
                      className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-amber-400 font-bold"
                    />
                    <Percent size={12} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500" />
                  </div>
                </div>

                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Giảm tối đa (VNĐ)</label>
                  <input
                    type="number"
                    min="0"
                    step="10000"
                    value={formData.max_discount}
                    onChange={(e) => setFormData({ ...formData, max_discount: Number(e.target.value) })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-semibold"
                  />
                </div>
              </div>

              {/* CẤU HÌNH GIỚI HẠN SỐ LƯỢNG PHÁT HÀNH & ĐƠN TỐI THIỂU */}
              <div className="p-3 rounded-xl bg-emerald-950/20 border border-emerald-500/25 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-emerald-300">Thiết lập Giới hạn Số lượng Phát hành</span>
                  <label className="flex items-center gap-1.5 cursor-pointer text-[11px] text-gray-300">
                    <input
                      type="checkbox"
                      checked={unlimitedUsage}
                      onChange={(e) => setUnlimitedUsage(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    <span>Không giới hạn số lượt</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="text-gray-300 font-semibold block mb-1">
                      Số lượng phát hành tối đa *
                    </label>
                    <input
                      type="number"
                      min="1"
                      disabled={unlimitedUsage}
                      value={unlimitedUsage ? '' : formData.usage_limit}
                      placeholder={unlimitedUsage ? 'Không giới hạn' : 'VD: 50'}
                      onChange={(e) => setFormData({ ...formData, usage_limit: Number(e.target.value) })}
                      className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-bold disabled:opacity-50"
                    />
                    {!unlimitedUsage && (
                      <div className="flex gap-1 mt-1.5">
                        {[10, 20, 50, 100, 200].map((num) => (
                          <button
                            key={num}
                            type="button"
                            onClick={() => setFormData({ ...formData, usage_limit: num })}
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              Number(formData.usage_limit) === num
                                ? 'bg-emerald-500 text-slate-950'
                                : 'bg-white/10 text-gray-300'
                            }`}
                          >
                            {num}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="text-gray-300 font-semibold block mb-1">Đơn tối thiểu (VNĐ)</label>
                    <input
                      type="number"
                      min="0"
                      step="10000"
                      value={formData.min_order_amount}
                      onChange={(e) => setFormData({ ...formData, min_order_amount: Number(e.target.value) })}
                      className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-semibold"
                    />
                  </div>

                  {editingPromo && (
                    <div>
                      <label className="text-gray-300 font-semibold block mb-1">Số lượt đã dùng</label>
                      <input
                        type="number"
                        min="0"
                        value={formData.used_count}
                        onChange={(e) => setFormData({ ...formData, used_count: Number(e.target.value) })}
                        className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-amber-300 font-bold"
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="promotion-formData-start_date" className="text-gray-300 font-semibold block mb-1">Ngày bắt đầu phát hành *</label>
                  <DateInput
                    id="promotion-formData-start_date"
                    required
                    value={formData.start_date}
                    onChange={(e) => setFormData({ ...formData, start_date: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  />
                </div>

                <div>
                  <label htmlFor="promotion-formData-end_date" className="text-gray-300 font-semibold block mb-1">Ngày kết thúc *</label>
                  <DateInput
                    id="promotion-formData-end_date"
                    required
                    value={formData.end_date}
                    onChange={(e) => setFormData({ ...formData, end_date: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  />
                </div>
              </div>

              <div>
                <label className="text-gray-300 font-semibold block mb-1">Mô tả chương trình khuyến mãi</label>
                <textarea
                  rows={2}
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder="Nhập điều kiện áp dụng, khung giờ hoặc đối tượng ưu đãi..."
                  className="w-full bg-slate-900 border border-white/15 rounded-xl p-3 text-white"
                />
              </div>

              <label className="flex items-center gap-2.5 p-2.5 rounded-xl bg-slate-900/70 border border-white/10 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formData.is_active}
                  onChange={(e) => setFormData({ ...formData, is_active: e.target.checked })}
                  className="w-4 h-4 accent-emerald-500"
                />
                <span className="font-bold text-white">Mở phát hành ngay lập tức (Hiển thị trên trang Thanh toán)</span>
              </label>

              <div className="flex justify-end gap-2 pt-2 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-xl bg-white/10 text-gray-300 font-semibold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold flex items-center gap-1.5"
                >
                  <Save size={14} />
                  <span>{saving ? 'Đang lưu...' : editingPromo ? 'Lưu Cập Nhật' : 'Phát Hành Mã Ngay'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL PHÁT HÀNH LÔ MÃ HÀNG LOẠT (BATCH VOUCHER ISSUANCE) */}
      {showBatchModal && (
        <div
          className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setShowBatchModal(false)}
        >
          <div
            className="bg-[#0f172a] border border-purple-500/30 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                <Layers size={17} className="text-purple-400" />
                Phát Hành Lô Mã Giảm Giá Tự Động (Batch Voucher)
              </h3>
              <button onClick={() => setShowBatchModal(false)} className="text-gray-400 hover:text-white">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleIssueBatch} className="space-y-3.5 text-xs">
              <p className="text-gray-400">
                Tạo tự động nhiều mã Voucher ngẫu nhiên theo tiền tố (VD: <code className="text-emerald-400">VIP2026_A8F2</code>) kèm giới hạn số lượt dùng cho từng mã.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Tiền tố Mã (Prefix) *</label>
                  <input
                    type="text"
                    required
                    value={batchForm.prefix}
                    onChange={(e) => setBatchForm({ ...batchForm, prefix: e.target.value.toUpperCase() })}
                    placeholder="VD: VIP2026, GIAIDAU"
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-emerald-400 font-mono font-black uppercase"
                  />
                </div>

                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Số lượng mã cần phát hành (1 - 20) *</label>
                  <input
                    type="number"
                    min="1"
                    max="20"
                    required
                    value={batchForm.quantity}
                    onChange={(e) => setBatchForm({ ...batchForm, quantity: Number(e.target.value) })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Mức giảm (%) *</label>
                  <input
                    type="number"
                    min="1"
                    max="100"
                    required
                    value={batchForm.discount_percentage}
                    onChange={(e) => setBatchForm({ ...batchForm, discount_percentage: Number(e.target.value) })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-amber-400 font-bold"
                  />
                </div>

                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Giảm tối đa (VNĐ)</label>
                  <input
                    type="number"
                    min="0"
                    step="10000"
                    value={batchForm.max_discount}
                    onChange={(e) => setBatchForm({ ...batchForm, max_discount: Number(e.target.value) })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  />
                </div>

                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Giới hạn lượt / 1 mã *</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={batchForm.usage_limit_per_code}
                    onChange={(e) => setBatchForm({ ...batchForm, usage_limit_per_code: Number(e.target.value) })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-emerald-300 font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="promotion-batchForm-start_date" className="text-gray-300 font-semibold block mb-1">Ngày bắt đầu *</label>
                  <DateInput
                    id="promotion-batchForm-start_date"
                    required
                    value={batchForm.start_date}
                    onChange={(e) => setBatchForm({ ...batchForm, start_date: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  />
                </div>

                <div>
                  <label htmlFor="promotion-batchForm-end_date" className="text-gray-300 font-semibold block mb-1">Ngày kết thúc *</label>
                  <DateInput
                    id="promotion-batchForm-end_date"
                    required
                    value={batchForm.end_date}
                    onChange={(e) => setBatchForm({ ...batchForm, end_date: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  />
                </div>
              </div>

              <div>
                <label className="text-gray-300 font-semibold block mb-1">Mô tả lô phát hành</label>
                <input
                  type="text"
                  value={batchForm.description}
                  onChange={(e) => setBatchForm({ ...batchForm, description: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setShowBatchModal(false)}
                  className="px-4 py-2 rounded-xl bg-white/10 text-gray-300 font-semibold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={batchSaving}
                  className="px-5 py-2 rounded-xl bg-purple-500 hover:bg-purple-400 text-slate-950 font-extrabold flex items-center gap-1.5"
                >
                  <Layers size={14} />
                  <span>{batchSaving ? 'Đang phát hành...' : `Phát Hành ${batchForm.quantity} Mã Ngay`}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
