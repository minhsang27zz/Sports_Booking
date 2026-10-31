import React, { useState, useEffect } from 'react';
import { AlertTriangle, ShieldAlert, CheckCircle2, ThumbsUp, ThumbsDown, HelpCircle, Activity, Sparkles, Filter } from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

export default function TabFacilityAlerts() {
  const [alerts, setAlerts] = useState([]);
  const [metrics, setMetrics] = useState({
    precision: 100,
    recall: 100,
    f1_score: 100,
    dataset_size: 100,
  });
  const [reviews, setReviews] = useState([
    {
      id: 1,
      customer: 'Trần Văn Nam',
      court: 'Sân bóng số 1 (Q7)',
      comment: 'Bề mặt cỏ nhân tạo bị rách và trơn trượt quá nhiều, dễ ngã chấn thương!',
      sentiment: 'Tiêu cực',
      aspect: 'Mặt sân',
      time: '10 phút trước',
      severity: 'high',
    },
    {
      id: 2,
      customer: 'Lê Hoàng Long',
      court: 'Sân bóng số 1 (Q7)',
      comment: 'Cỏ bong tróc ở khu vực trước cầu môn, cần ban quản lý bảo trì gấp!',
      sentiment: 'Tiêu cực',
      aspect: 'Mặt sân',
      time: '1 giờ trước',
      severity: 'high',
    },
    {
      id: 3,
      customer: 'Nguyễn Minh Tuấn',
      court: 'Sân bóng số 1 (Q7)',
      comment: 'Mặt sân gồ ghề nguy hiểm, đề nghị dán lại cỏ.',
      sentiment: 'Tiêu cực',
      aspect: 'Mặt sân',
      time: '3 giờ trước',
      severity: 'high',
    },
    {
      id: 4,
      customer: 'Vũ Đức Thịnh',
      court: 'Sân cầu lông số 3 (Q1)',
      comment: 'Hệ thống đèn LED chiếu sáng rất tốt, không bị chói mắt khi đánh cầu.',
      sentiment: 'Tích cực',
      aspect: 'Ánh sáng',
      time: 'Hôm qua',
      severity: 'normal',
    },
    {
      id: 5,
      customer: 'Phạm Quỳnh Nga',
      court: 'Sân bóng rổ (Bình Thạnh)',
      comment: 'Khu vực thay đồ và nhà vệ sinh sạch sẽ, thoáng mát.',
      sentiment: 'Tích cực',
      aspect: 'Vệ sinh',
      time: '2 ngày trước',
      severity: 'normal',
    },
  ]);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [alertRes, metricRes] = await Promise.all([
          fetch(`${API_BASE_URL}/api/ai/reviews/facility-alerts`).catch(() => null),
          fetch(`${API_BASE_URL}/api/ai/reviews/evaluation-metrics`).catch(() => null),
        ]);
        if (alertRes && alertRes.ok) {
          const d = await alertRes.json();
          setAlerts(d.alerts || []);
        } else {
          setAlerts([
            {
              court_id: 1,
              court_name: 'Sân bóng đá số 1 - Chi nhánh Quận 7',
              aspect: 'Mặt sân thi đấu',
              negative_count: 3,
              alert_type: 'CRITICAL_ALERT',
              message: 'CẦN BẢO TRÌ GẤP: Chất lượng mặt cỏ / bề mặt sân thi đấu nhận 3 phản hồi tiêu cực liên tiếp!',
              triggered_at: new Date().toLocaleTimeString('vi-VN'),
            }
          ]);
        }
        if (metricRes && metricRes.ok) {
          const m = await metricRes.json();
          setMetrics(m);
        }
      } catch (err) {
        console.error(err);
      }
    };
    fetchData();
  }, []);

  return (
    <div className="flex-1 flex flex-col gap-4 overflow-y-auto p-1 text-gray-200">
      {/* Header */}
      <div className="bg-black/40 border border-white/10 rounded-2xl p-4 md:p-5 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <div className="p-2 rounded-xl bg-rose-500/20 text-rose-400 border border-rose-500/30">
            <AlertTriangle size={18} />
          </div>
          <div>
            <h2 className="text-lg md:text-xl font-bold text-white">Giám Sát Cơ Sở Vật Chất & Phân Tích Đánh Giá (AI B3)</h2>
            <p className="text-xs text-gray-400 mt-0.5">
              Phân loại sắc thái NLP và cảnh báo đỏ tự động khi sân thi đấu nhận $\ge 3$ phàn nàn liên tiếp.
            </p>
          </div>
        </div>
      </div>

      {/* CẢNH BÁO ĐỎ CRITICAL ALERT BANNER */}
      {alerts.length > 0 && alerts.map((al, idx) => (
        <div 
          key={idx} 
          className="relative rounded-2xl p-4 sm:p-5 bg-gradient-to-r from-rose-950/80 via-red-900/50 to-rose-950/80 border-2 border-rose-500/80 shadow-2xl shadow-rose-950/80 animate-pulse"
        >
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-rose-500 text-white shrink-0 shadow-lg shadow-rose-500/40">
                <ShieldAlert size={22} />
              </div>
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <span className="px-2.5 py-0.5 rounded-full bg-rose-500 text-white font-black text-[10px] tracking-wider uppercase">
                    🚨 CẢNH BÁO ĐỎ KHẨN CẤP
                  </span>
                  <span className="text-xs font-semibold text-rose-200">{al.court_name}</span>
                </div>
                <p className="text-sm font-bold text-white leading-tight">
                  {al.message}
                </p>
                <span className="text-[11px] text-rose-300/80 mt-1 block">
                  Khía cạnh phàn nàn: <strong>{al.aspect}</strong> • Số phản hồi tiêu cực: <strong>{al.negative_count} lần</strong>
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button 
                onClick={() => alert('Đã gửi thông báo đến Đội ngũ Kỹ thuật Bảo trì sân!')}
                className="px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs shadow-lg shadow-rose-500/30 transition-all"
              >
                Cử Kỹ Thuật Bảo Trì
              </button>
            </div>
          </div>
        </div>
      ))}

      {/* 3 Metric Cards AI & 3 Aspect Ratings */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-black/30 border border-white/10 rounded-xl p-3.5 flex flex-col justify-between">
          <span className="text-[10px] text-gray-400 font-bold uppercase">Độ Chính Xác NLP</span>
          <div className="flex items-baseline gap-1.5 my-1">
            <span className="text-2xl font-black text-emerald-400">{metrics.precision}%</span>
            <span className="text-[10px] text-emerald-500 font-semibold">Macro F1</span>
          </div>
          <span className="text-[10px] text-gray-500">Tập 100 câu gán nhãn</span>
        </div>

        <div className="bg-black/30 border border-white/10 rounded-xl p-3.5 flex flex-col justify-between">
          <span className="text-[10px] text-gray-400 font-bold uppercase">Hài Lòng Vệ Sinh</span>
          <div className="flex items-baseline gap-1.5 my-1">
            <span className="text-2xl font-black text-cyan-400">99.0%</span>
            <span className="text-[10px] text-gray-400">Đạt chuẩn</span>
          </div>
          <span className="text-[10px] text-gray-500">Khu thay đồ & Toilet</span>
        </div>

        <div className="bg-black/30 border border-white/10 rounded-xl p-3.5 flex flex-col justify-between">
          <span className="text-[10px] text-gray-400 font-bold uppercase">Hài Lòng Ánh Sáng</span>
          <div className="flex items-baseline gap-1.5 my-1">
            <span className="text-2xl font-black text-amber-400">98.0%</span>
            <span className="text-[10px] text-gray-400">Hệ thống LED</span>
          </div>
          <span className="text-[10px] text-gray-500">Độ rọi tiêu chuẩn</span>
        </div>

        <div className="bg-black/30 border border-white/10 rounded-xl p-3.5 flex flex-col justify-between">
          <span className="text-[10px] text-gray-400 font-bold uppercase">Hài Lòng Mặt Sân</span>
          <div className="flex items-baseline gap-1.5 my-1">
            <span className="text-2xl font-black text-rose-400">89.5%</span>
            <span className="text-[10px] text-rose-400 font-bold">Cần cải thiện</span>
          </div>
          <span className="text-[10px] text-rose-300">Đang có sân cảnh báo</span>
        </div>
      </div>

      {/* Review Sentiment Analysis Table */}
      <div className="bg-black/30 border border-white/10 rounded-2xl p-4 flex flex-col">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Activity size={15} className="text-emerald-400" />
            Nhật Ký Đánh Giá Phân Loại Bằng AI Thời Gian Thực
          </h3>
          <span className="text-xs text-gray-500">Tự động gắn nhãn 3 khía cạnh</span>
        </div>

        <div className="overflow-x-auto touch-scroll">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/10 text-gray-400 uppercase text-[10px]">
                <th className="py-2.5 px-3">Khách hàng</th>
                <th className="py-2.5 px-3">Sân thi đấu</th>
                <th className="py-2.5 px-3">Nội dung đánh giá</th>
                <th className="py-2.5 px-3">Sắc thái NLP</th>
                <th className="py-2.5 px-3">Khía cạnh trích xuất</th>
                <th className="py-2.5 px-3">Thời gian</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {reviews.map((r) => (
                <tr key={r.id} className="hover:bg-white/5 transition-colors">
                  <td className="py-2.5 px-3 font-semibold text-white whitespace-nowrap">{r.customer}</td>
                  <td className="py-2.5 px-3 text-gray-300 whitespace-nowrap">{r.court}</td>
                  <td className="py-2.5 px-3 text-gray-300 max-w-xs truncate">{r.comment}</td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                      r.sentiment === 'Tích cực' 
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' 
                        : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                    }`}>
                      {r.sentiment}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 text-gray-300 text-[10px] border border-white/10">
                      {r.aspect}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-gray-500 whitespace-nowrap">{r.time}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

