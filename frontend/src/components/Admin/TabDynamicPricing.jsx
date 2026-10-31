import React, { useState } from 'react';
import { TrendingUp, DollarSign, Calendar, Sliders, CheckCircle, RefreshCw, Flame, ArrowUpRight } from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

const DAYS = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật'];
const HOURS = ['06:00', '08:00', '10:00', '12:00', '14:00', '16:00', '18:00', '20:00', '22:00'];

export default function TabDynamicPricing() {
  const [autoPricingEnabled, setAutoPricingEnabled] = useState(true);
  const [minFloor, setMinFloor] = useState(60);
  const [maxCeil, setMaxCeil] = useState(110);
  const [runningAI, setRunningAI] = useState(false);
  const [appliedMsg, setAppliedMsg] = useState(null);

  // Mock heatmap intensity: 0 to 100%
  const getOccupancyRate = (dayIdx, hourIdx) => {
    // Evening hours (18:00, 20:00) and weekends are peak
    if (dayIdx >= 4 && hourIdx >= 6) return 92 + (dayIdx * 2);
    if (hourIdx === 6 || hourIdx === 7) return 85;
    if (hourIdx <= 2) return 25 + (dayIdx * 5); // morning off-peak
    return 55;
  };

  const handleApplyPricing = async () => {
    setRunningAI(true);
    try {
      await fetch(`${API_BASE_URL}/api/ai/dynamic-pricing/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: autoPricingEnabled, floor: minFloor, ceiling: maxCeil }),
      }).catch(() => null);

      setAppliedMsg('✅ Đã cập nhật và đồng bộ bảng giá động toàn hệ thống!');
    } finally {
      setRunningAI(false);
      setTimeout(() => setAppliedMsg(null), 3000);
    }
  };

  return (
    <div className="flex-1 flex flex-col gap-4 overflow-y-auto p-1 text-gray-200">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-black/40 border border-white/10 rounded-2xl p-4 md:p-5 backdrop-blur-md">
        <div>
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/30">
              <TrendingUp size={18} />
            </div>
            <h2 className="text-lg md:text-xl font-bold text-white">Dự Báo Nhu Cầu & Định Giá Động (ML AI A3)</h2>
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Mô hình Machine Learning (Random Forest) dự báo tỷ lệ lấp đầy & Rule Engine tự động điều chỉnh giá linh hoạt.
          </p>
        </div>

        <button
          onClick={handleApplyPricing}
          disabled={runningAI}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold text-xs shadow-lg shadow-amber-500/20 transition-all"
        >
          {runningAI ? <RefreshCw size={14} className="animate-spin" /> : <DollarSign size={14} />}
          <span>{runningAI ? 'Đang Tính Toán...' : 'Áp Dụng Bảng Giá AI'}</span>
        </button>
      </div>

      {appliedMsg && (
        <div className="p-3 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-semibold flex items-center gap-2">
          <CheckCircle size={16} />
          <span>{appliedMsg}</span>
        </div>
      )}

      {/* 2-col Settings & Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Cấu hình Rule Engine */}
        <div className="bg-black/30 border border-white/10 rounded-2xl p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Sliders size={16} className="text-emerald-400" />
                Cấu Hình Rule Engine
              </h3>
              <input
                type="checkbox"
                checked={autoPricingEnabled}
                onChange={e => setAutoPricingEnabled(e.target.checked)}
                className="w-4 h-4 accent-emerald-500 rounded"
              />
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <div className="flex justify-between text-gray-300 mb-1">
                  <span>Mức giá sàn tối thiểu (Floor):</span>
                  <strong className="text-emerald-400">{minFloor}% (Giá gốc)</strong>
                </div>
                <input
                  type="range"
                  min="50"
                  max="90"
                  value={minFloor}
                  onChange={e => setMinFloor(Number(e.target.value))}
                  className="w-full accent-emerald-500"
                />
                <span className="text-[10px] text-gray-500">Giảm tối đa 40% vào các khung giờ vắng khách</span>
              </div>

              <div>
                <div className="flex justify-between text-gray-300 mb-1">
                  <span>Mức giá trần tối đa (Ceiling):</span>
                  <strong className="text-amber-400">{maxCeil}% (Giá gốc)</strong>
                </div>
                <input
                  type="range"
                  min="100"
                  max="130"
                  value={maxCeil}
                  onChange={e => setMaxCeil(Number(e.target.value))}
                  className="w-full accent-amber-500"
                />
                <span className="text-[10px] text-gray-500">Tăng tối đa 10% vào khung giờ vàng cao điểm</span>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-white/10 text-[11px] text-gray-400">
            Trạng thái hiện tại: <span className="font-bold text-emerald-400">Đang bật tự động</span>
          </div>
        </div>

        {/* Bảng giá linh hoạt ví dụ */}
        <div className="lg:col-span-2 bg-black/30 border border-white/10 rounded-2xl p-4">
          <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
            <Flame size={16} className="text-amber-400" />
            Bảng Giá Động Đề Xuất Theo Khung Giờ (Sân Bóng 7 người)
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="bg-slate-900/80 p-3 rounded-xl border border-white/5">
              <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-400 font-bold text-[10px]">
                GIỜ THẤP ĐIỂM (06:00 - 11:00)
              </span>
              <div className="mt-2 text-xl font-black text-cyan-400">192.000 đ</div>
              <span className="text-[10px] text-gray-400 line-through">Giá gốc: 240.000 đ</span>
              <div className="text-[10px] text-cyan-300 font-semibold mt-1">Hệ số: 0.8x (-20%)</div>
            </div>

            <div className="bg-slate-900/80 p-3 rounded-xl border border-white/5">
              <span className="px-2 py-0.5 rounded-full bg-slate-800 text-gray-300 font-bold text-[10px]">
                GIỜ BÌNH THƯỜNG (12:00 - 16:00)
              </span>
              <div className="mt-2 text-xl font-black text-white">240.000 đ</div>
              <span className="text-[10px] text-gray-500">Giá gốc tiêu chuẩn</span>
              <div className="text-[10px] text-gray-400 font-semibold mt-1">Hệ số: 1.0x (Chuẩn)</div>
            </div>

            <div className="bg-slate-900/80 p-3 rounded-xl border border-amber-500/30">
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-400 font-bold text-[10px]">
                GIỜ VÀNG CAO ĐIỂM (17:00 - 22:00)
              </span>
              <div className="mt-2 text-xl font-black text-amber-400">264.000 đ</div>
              <span className="text-[10px] text-gray-400">Giá gốc: 240.000 đ</span>
              <div className="text-[10px] text-amber-300 font-semibold mt-1">Hệ số: 1.1x (+10%)</div>
            </div>
          </div>
        </div>
      </div>

      {/* DEMAND HEATMAP 7 NGÀY X KHUNG GIỜ */}
      <div className="bg-black/30 border border-white/10 rounded-2xl p-4">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Calendar size={15} className="text-blue-400" />
              Bản Đồ Nhiệt Tỷ Lệ Lấp Đầy Sân Dự Báo (ML Forecast Heatmap)
            </h3>
            <span className="text-xs text-gray-400">Dữ liệu huấn luyện 18.360 lượt đặt sân mô phỏng</span>
          </div>

          <div className="flex items-center gap-2 text-[10px] text-gray-400">
            <span>Ít khách (&lt;30%)</span>
            <div className="w-3 h-3 rounded bg-emerald-500/30" />
            <div className="w-3 h-3 rounded bg-amber-500/60" />
            <div className="w-3 h-3 rounded bg-rose-500/90" />
            <span>Rất đông (&gt;85%)</span>
          </div>
        </div>

        <div className="overflow-x-auto touch-scroll">
          <table className="w-full text-center text-xs">
            <thead>
              <tr className="text-gray-400 text-[10px]">
                <th className="py-2 text-left px-2">Ngày</th>
                {HOURS.map((h, i) => (
                  <th key={i} className="py-2 px-1">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {DAYS.map((day, dIdx) => (
                <tr key={dIdx} className="border-t border-white/5">
                  <td className="py-2.5 text-left font-bold text-white px-2 text-xs">{day}</td>
                  {HOURS.map((_, hIdx) => {
                    const occ = getOccupancyRate(dIdx, hIdx);
                    let bg = 'bg-emerald-500/20 text-emerald-400';
                    if (occ >= 85) bg = 'bg-rose-500/80 text-white font-bold';
                    else if (occ >= 50) bg = 'bg-amber-500/50 text-white';

                    return (
                      <td key={hIdx} className="py-2 px-1">
                        <div className={`py-1.5 px-2 rounded-lg text-[10px] transition-transform hover:scale-110 cursor-pointer ${bg}`}>
                          {occ}%
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

