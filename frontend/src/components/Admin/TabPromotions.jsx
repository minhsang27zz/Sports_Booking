import React, { useState, useEffect, useCallback } from 'react';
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
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

const AI_VOUCHER_SUGGESTIONS = [
  {
    code: 'SPORTY_VIP30',
    discount_percentage: 30,
    max_discount: 120000,
    description: '[AI Đề Xuất] Giảm 30% (tối đa 120k) cho khách hàng đặt sân khung giờ sáng 08h - 11h',
  },
  {
    code: 'SINHVIEN25',
    discount_percentage: 25,
    max_discount: 80000,
    description: '[AI Đề Xuất] Ưu đãi 25% dành cho học sinh, sinh viên và CLB trường học các ngày trong tuần',
  },
  {
    code: 'CUOITUAN15',
    discount_percentage: 15,
    max_discount: 60000,
    description: '[AI Đề Xuất] Giảm 15% khi đặt sân theo kèo Ghép đội & Chia tiền tự động cuối tuần',
  },
  {
    code: 'CAULONG_PRO20',
    discount_percentage: 20,
    max_discount: 70000,
    description: '[AI Đề Xuất] Khuyến mãi 20% trải nghiệm thảm cầu lông tiêu chuẩn thi đấu quốc tế',
  },
];

const fmtDateInput = (val) => {
  if (!val) return new Date().toISOString().slice(0, 10);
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

  // State tạo / sửa mã giảm giá
  const todayStr = new Date().toISOString().slice(0, 10);
  const nextMonthStr = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

  const [showModal, setShowModal] = useState(false);
  const [editingPromo, setEditingPromo] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formData, setFormData] = useState({
    code: '',
    description: '',
    discount_percentage: 20,
    max_discount: 100000,
    start_date: todayStr,
    end_date: nextMonthStr,
    is_active: true,
  });

  // State kiểm thử áp dụng mã giảm giá trực tiếp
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
    setFormData({
      code: `SPORTY_${Math.floor(Math.random() * 90 + 10)}`,
      description: 'Khuyến mãi đặc biệt khi đặt sân thể thao trực tuyến trên hệ thống SPORTY',
      discount_percentage: 20,
      max_discount: 100000,
      start_date: todayStr,
      end_date: nextMonthStr,
      is_active: true,
    });
    setShowModal(true);
  };

  const handleOpenEdit = (promo) => {
    setEditingPromo(promo);
    setFormData({
      code: promo.code || '',
      description: promo.description || '',
      discount_percentage: Number(promo.discount_percentage || 20),
      max_discount: Number(promo.max_discount || 0),
      start_date: fmtDateInput(promo.start_date),
      end_date: fmtDateInput(promo.end_date),
      is_active: Boolean(promo.is_active),
    });
    setShowModal(true);
  };

  const handleAISuggestForm = () => {
    const pick = AI_VOUCHER_SUGGESTIONS[Math.floor(Math.random() * AI_VOUCHER_SUGGESTIONS.length)];
    const suffix = Math.floor(Math.random() * 90 + 10);
    setFormData({
      ...formData,
      code: `${pick.code}_${suffix}`,
      discount_percentage: pick.discount_percentage,
      max_discount: pick.max_discount,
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

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: formData.code.trim().toUpperCase(),
          description: formData.description.trim(),
          discount_percentage: Number(formData.discount_percentage),
          max_discount: Number(formData.max_discount) || null,
          start_date: formData.start_date,
          end_date: formData.end_date,
          is_active: Boolean(formData.is_active),
        }),
      });
      const data = await res.json();
      if (res.ok && data.success !== false) {
        showToast(
          'success',
          editingPromo
            ? `✅ Đã cập nhật mã khuyến mãi "${formData.code.toUpperCase()}"!`
            : `🎉 Đã tạo mới mã khuyến mãi "${formData.code.toUpperCase()}" thành công!`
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
          nextState ? `✅ Đã kích hoạt lại mã ${promo.code}!` : `⏸️ Đã tạm khóa mã ${promo.code}!`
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
          message: data.message,
        });
      } else {
        setTestResult({
          valid: false,
          message: data.message || `Mã "${codeToUse}" không hợp lệ hoặc đã hết hạn!`,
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

  // Lọc danh sách
  const filteredPromotions = promotions.filter((p) => {
    const q = search.toLowerCase();
    const matchText =
      !q ||
      String(p.code || '').toLowerCase().includes(q) ||
      String(p.description || '').toLowerCase().includes(q);

    const endStr = fmtDateInput(p.end_date);
    const isExpired = endStr < todayStr;
    const isCurrentlyActive = Boolean(p.is_active) && !isExpired;

    if (statusFilter === 'active') return matchText && isCurrentlyActive;
    if (statusFilter === 'inactive') return matchText && !isCurrentlyActive;
    return matchText;
  });

  const activeCount = promotions.filter((p) => Boolean(p.is_active) && fmtDateInput(p.end_date) >= todayStr).length;
  const maxPct = promotions.reduce((m, p) => Math.max(m, Number(p.discount_percentage || 0)), 0);
  const aiGeneratedCount = promotions.filter(
    (p) =>
      String(p.description || '').includes('AI') ||
      String(p.code || '').includes('OFFPEAK') ||
      String(p.code || '').includes('PCT')
  ).length;

  return (
    <div className="flex-1 flex flex-col gap-4 overflow-y-auto p-1 text-gray-200">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-black/40 border border-white/10 rounded-2xl p-4 md:p-5 backdrop-blur-md">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              <Tag size={18} />
            </div>
            <h2 className="text-lg md:text-xl font-extrabold text-white">
              Quản Lý Mã Giảm Giá & Chương Trình Khuyến Mãi (Voucher Center)
            </h2>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
              Đồng bộ trực tiếp với AI Marketing & Thanh toán
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Tạo mới, chỉnh sửa, bật/tắt mã giảm giá trong CSDL Booking Service (Port 5002) và kiểm thử chiết khấu đặt sân.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={fetchPromotions}
            className="px-3 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin text-emerald-400' : ''} />
            <span>Làm mới</span>
          </button>
          <button
            onClick={handleOpenCreate}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-extrabold text-xs shadow-lg shadow-emerald-500/20 transition-all"
          >
            <Plus size={15} />
            <span>+ Tạo Mã Giảm Giá Mới</span>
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
          <span className="text-[11px] text-gray-400">Tổng số Mã Giảm Giá</span>
          <div className="text-2xl font-black text-white mt-1">{promotions.length} mã</div>
          <span className="text-[10px] text-emerald-400 font-semibold">Lưu trữ trên sporty_booking_db</span>
        </div>

        <div className="bg-[#0d1322]/90 border border-emerald-500/25 rounded-2xl p-4">
          <span className="text-[11px] text-gray-400">Đang kích hoạt (Active)</span>
          <div className="text-2xl font-black text-emerald-400 mt-1">{activeCount} mã</div>
          <span className="text-[10px] text-gray-400">Khách hàng có thể áp dụng ngay</span>
        </div>

        <div className="bg-[#0d1322]/90 border border-amber-500/25 rounded-2xl p-4">
          <span className="text-[11px] text-gray-400">Mức ưu đãi cao nhất</span>
          <div className="text-2xl font-black text-amber-400 mt-1">-{maxPct}%</div>
          <span className="text-[10px] text-gray-400">Áp dụng tự động khi đặt sân</span>
        </div>

        <div className="bg-[#0d1322]/90 border border-purple-500/25 rounded-2xl p-4">
          <span className="text-[11px] text-gray-400">Mã từ Chiến dịch AI</span>
          <div className="text-2xl font-black text-purple-400 mt-1">{aiGeneratedCount} mã</div>
          <span className="text-[10px] text-purple-300">Đồng bộ từ Auto Marketing AI</span>
        </div>
      </div>

      {/* BỘ KIỂM THỬ ÁP DỤNG MÃ GIẢM GIÁ TRỰC TIẾP (LIVE VOUCHER SIMULATOR) */}
      <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Calculator size={16} className="text-amber-400" />
            Kiểm Thử Áp Dụng Mã Giảm Giá Trực Tiếp (POST /api/promotions/apply)
          </h3>
          <span className="text-[11px] text-gray-400">Nhấn vào bất kỳ mã nào bên dưới để điền nhanh</span>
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
                placeholder="Nhập mã (VD: SPORTY20, WELCOME50, OFFPEAK_Q1_25)..."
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
            <div className="font-semibold">{testResult.message}</div>
            {testResult.valid && (
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-gray-400 line-through">
                  Gốc: {Number(testResult.originalPrice).toLocaleString()}đ
                </span>
                <span className="text-amber-300 font-bold">
                  Giảm: -{Number(testResult.discountAmount).toLocaleString()}đ ({testResult.discountPercentage}%)
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-black">
                  Còn lại: {Number(testResult.finalPrice).toLocaleString()}đ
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

          <div className="flex items-center gap-1.5 text-xs">
            {[
              { id: 'all', label: `Tất cả (${promotions.length})` },
              { id: 'active', label: `Đang hoạt động (${activeCount})` },
              { id: 'inactive', label: `Đã khóa / Hết hạn (${promotions.length - activeCount})` },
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
                <th className="py-2.5 px-3">Mức Giảm</th>
                <th className="py-2.5 px-3">Giảm Tối Đa</th>
                <th className="py-2.5 px-3">Mô Tả Chương Trình</th>
                <th className="py-2.5 px-3">Thời Hạn Áp Dụng</th>
                <th className="py-2.5 px-3">Trạng Thái</th>
                <th className="py-2.5 px-3 text-right">Thao Tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {filteredPromotions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-gray-500">
                    Chưa có mã khuyến mãi nào phù hợp. Hãy nhấn "+ Tạo Mã Giảm Giá Mới"!
                  </td>
                </tr>
              ) : (
                filteredPromotions.map((p) => {
                  const startStr = fmtDateInput(p.start_date);
                  const endStr = fmtDateInput(p.end_date);
                  const isExpired = endStr < todayStr;
                  const isActive = Boolean(p.is_active) && !isExpired;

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
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-black">
                          -{p.discount_percentage}%
                        </span>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap font-semibold text-gray-200">
                        {p.max_discount ? `${Number(p.max_discount).toLocaleString()}đ` : 'Không giới hạn'}
                      </td>

                      <td className="py-3 px-3 text-gray-300 max-w-xs truncate" title={p.description}>
                        {p.description || 'Khuyến mãi đặt sân SPORTY'}
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap text-[11px] text-gray-400">
                        <div className="flex items-center gap-1">
                          <Calendar size={11} className="text-slate-500" />
                          <span>
                            {startStr} → {endStr}
                          </span>
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <button
                          onClick={() => handleToggleActive(p)}
                          className={`px-2.5 py-1 rounded-full text-[10px] font-bold border transition-all ${
                            isActive
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                              : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                          }`}
                        >
                          {isActive ? '● Đang bật' : isExpired ? 'Đã hết hạn' : '○ Đang tắt'}
                        </button>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => handleOpenEdit(p)}
                            className="p-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/35 text-blue-300"
                            title="Chỉnh sửa mã"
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

      {/* MODAL TẠO MỚI / CHỈNH SỬA MÃ GIẢM GIÁ */}
      {showModal && (
        <div
          className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setShowModal(false)}
        >
          <div
            className="bg-[#0f172a] border border-white/15 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                <Tag size={17} className="text-emerald-400" />
                {editingPromo ? `Chỉnh Sửa Mã Giảm Giá: ${editingPromo.code}` : 'Tạo Mã Giảm Giá Mới'}
              </h3>
              <button onClick={() => setShowModal(false)} className="text-gray-400 hover:text-white">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSavePromotion} className="space-y-3.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-gray-400">Điền thông tin hoặc nhờ AI gợi ý nhanh:</span>
                <button
                  type="button"
                  onClick={handleAISuggestForm}
                  className="px-3 py-1 rounded-lg bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/40 text-purple-300 font-bold flex items-center gap-1"
                >
                  <Sparkles size={12} /> 🤖 AI Gợi Ý Mã & Mô Tả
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Ngày bắt đầu *</label>
                  <input
                    type="date"
                    required
                    value={formData.start_date}
                    onChange={(e) => setFormData({ ...formData, start_date: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                  />
                </div>

                <div>
                  <label className="text-gray-300 font-semibold block mb-1">Ngày kết thúc *</label>
                  <input
                    type="date"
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
                  rows={3}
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
                <span className="font-bold text-white">Kích hoạt mã giảm giá ngay sau khi lưu</span>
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
                  <span>{saving ? 'Đang lưu...' : editingPromo ? 'Lưu Cập Nhật' : 'Tạo Mã Giảm Giá'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
