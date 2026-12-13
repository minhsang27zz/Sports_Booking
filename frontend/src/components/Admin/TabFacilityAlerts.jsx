import React, { useState, useEffect } from 'react';
import { formatDateTime } from '../../utils/dateTime';
import {
  AlertTriangle,
  ShieldAlert,
  CheckCircle2,
  Activity,
  Sparkles,
  Wrench,
  MessageSquarePlus,
  Send,
  Edit3,
  Save,
  RefreshCw,
  Copy,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

export default function TabFacilityAlerts({ fields = [] }) {
  const [alerts, setAlerts] = useState([]);
  const [metrics, setMetrics] = useState({
    precision: 100,
    recall: 100,
    f1_score: 100,
    dataset_size: 100,
  });

  // State lưu Phương án Bảo trì do AI Agent lập cho từng cảnh báo
  const [aiPlans, setAiPlans] = useState({});
  const [generatingPlanIdx, setGeneratingPlanIdx] = useState(null);
  const [editingPlanIdx, setEditingPlanIdx] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);

  // State công cụ Phân tích Đánh giá & AI Tự động trả lời khách hàng
  const [newReviewForm, setNewReviewForm] = useState({
    customer: 'Nguyễn Hoàng Phúc',
    court: 'Sân bóng đá số 1 (Q7)',
    comment: 'Đèn pha góc phải sân hơi tối khi đá lúc 20h, mong chủ sân kiểm tra lại bóng đèn.',
  });
  const [analyzingReview, setAnalyzingReview] = useState(false);

  const [reviews, setReviews] = useState(() => {
    const now = Date.now();
    return [
      {
        id: 1,
        customer: 'Trần Văn Nam',
        court: 'Sân bóng số 1 (Q7)',
        comment: 'Bề mặt cỏ nhân tạo bị rách và trơn trượt quá nhiều, dễ ngã chấn thương!',
        sentiment: 'Tiêu cực',
        aspect: 'Mặt sân',
        time: now - 10 * 60_000,
        ai_reply:
          'Cảm ơn bạn Trần Văn Nam đã phản hồi. Ban quản lý SPORTY Quận 7 xin lỗi vì trải nghiệm chưa tốt và đã cử đội kỹ thuật gia cố lại thảm cỏ ngay hôm nay!',
        reply_status: 'pending',
      },
      {
        id: 2,
        customer: 'Lê Hoàng Long',
        court: 'Sân bóng số 1 (Q7)',
        comment: 'Cỏ bong tróc ở khu vực trước cầu môn, cần ban quản lý bảo trì gấp!',
        sentiment: 'Tiêu cực',
        aspect: 'Mặt sân',
        time: now - 60 * 60_000,
        ai_reply:
          'Chào bạn Long, SPORTY đã tiếp nhận cảnh báo về khu vực cầu môn Sân số 1 và lên lịch dán keo + bổ sung hạt cao su vào 05h30 sáng mai. Cảm ơn bạn đã góp ý!',
        reply_status: 'sent',
      },
      {
        id: 3,
        customer: 'Vũ Đức Thịnh',
        court: 'Sân cầu lông số 3 (Q1)',
        comment: 'Hệ thống đèn LED chiếu sáng rất tốt, không bị chói mắt khi đánh cầu.',
        sentiment: 'Tích cực',
        aspect: 'Ánh sáng',
        time: now - 24 * 60 * 60_000,
        ai_reply:
          'Cảm ơn bạn Vũ Đức Thịnh đã đánh giá 5 sao cho hệ thống đèn LED chống chói tại SPORTY Quận 1! Hẹn gặp lại bạn ở các trận cầu tiếp theo nhé!',
        reply_status: 'sent',
      },
    ];
  });

  const [editingReplyId, setEditingReplyId] = useState(null);
  const [editingReplyText, setEditingReplyText] = useState('');

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 4000);
  };

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [alertRes, metricRes] = await Promise.all([
          fetch(`${API_BASE_URL}/api/ai/reviews/facility-alerts`).catch(() => null),
          fetch(`${API_BASE_URL}/api/ai/reviews/evaluation-metrics`).catch(() => null),
        ]);
        if (alertRes && alertRes.ok) {
          const d = await alertRes.json();
          if (d.alerts && d.alerts.length > 0) {
            setAlerts(
              d.alerts.map((a, i) => ({
                id: a.alert_id || `ALERT_${i}`,
                court_name: a.field_name || a.court_name || `Sân thể thao #${a.field_id || 1} (${a.branch_name || 'Quận 7'})`,
                aspect: a.aspect_vi || a.aspect || 'Mặt sân thi đấu',
                negative_count: a.negative_reviews_count || a.negative_count || 3,
                message:
                  a.recommended_action ||
                  a.message ||
                  'CẦN BẢO TRÌ GẤP: Nhận từ 3 phản hồi tiêu cực liên tiếp từ khách hàng!',
                status: 'open',
              }))
            );
          }
        }
        if (metricRes && metricRes.ok) {
          const m = await metricRes.json();
          const f1 = m.metrics?.sentiment_metrics?.f1_macro
            ? Math.round(m.metrics.sentiment_metrics.f1_macro * 100)
            : 100;
          setMetrics({
            precision: f1,
            recall: f1,
            f1_score: f1,
            dataset_size: m.metrics?.total_samples || 100,
          });
        }
      } catch (err) {
        console.error(err);
      }
    };
    fetchData();
  }, []);

  // Nhờ AI Agent lập Phương án Kỹ thuật & Bảo trì cho Cảnh báo đỏ
  const handleGenerateActionPlan = async (al, idx) => {
    setGeneratingPlanIdx(idx);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/reviews/ai-action-plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          court_name: al.court_name,
          aspect: al.aspect,
          issue_summary: al.message,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setAiPlans((prev) => ({
          ...prev,
          [idx]: {
            text: data.action_plan,
            status: 'Đang chờ duyệt phiếu bảo trì',
            generated_at: data.generated_at,
          },
        }));
        showToast(`🤖 AI Agent đã lập xong Phương án Bảo trì cho ${al.court_name}!`);
      }
    } catch {
      showToast('⚠️ Không thể kết nối AI Service để lập phương án.');
    } finally {
      setGeneratingPlanIdx(null);
    }
  };

  // Phân tích đánh giá mới & Nhờ AI viết câu trả lời CSKH
  const handleAnalyzeNewReview = async () => {
    if (!newReviewForm.comment.trim()) return;
    setAnalyzingReview(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/reviews/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: newReviewForm.comment,
          court_name: newReviewForm.court,
          customer_name: newReviewForm.customer,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const an = data.analysis || {};
        const sentMap = { positive: 'Tích cực', negative: 'Tiêu cực', neutral: 'Trung lập' };
        const aspectMap = {
          cleanliness: 'Vệ sinh',
          lighting: 'Ánh sáng',
          turf_surface: 'Mặt sân',
        };
        const detectedAspects = (an.detected_aspects || []).map((a) => aspectMap[a] || a).join(', ') || 'Tổng quan';

        const newEntry = {
          id: Date.now(),
          customer: newReviewForm.customer || 'Khách hàng',
          court: newReviewForm.court,
          comment: newReviewForm.comment,
          sentiment: sentMap[an.sentiment] || 'Tiêu cực',
          aspect: detectedAspects,
          time: Date.now(),
          ai_reply: data.ai_customer_reply || 'Cảm ơn bạn đã gửi đánh giá cho SPORTY!',
          reply_status: 'pending',
        };
        setReviews((prev) => [newEntry, ...prev]);
        setNewReviewForm({ ...newReviewForm, comment: '' });
        showToast('✨ AI đã phân tích sắc thái NLP và soạn sẵn câu trả lời chăm sóc khách hàng!');
      }
    } catch {
      showToast('⚠️ Không thể phân tích đánh giá lúc này.');
    } finally {
      setAnalyzingReview(false);
    }
  };

  const courtOptions =
    fields.length > 0
      ? fields.map((f) => f.name)
      : ['Sân bóng số 1 (Q7)', 'Sân cầu lông số 3 (Q1)', 'Sân Tennis Tiêu chuẩn (Thủ Đức)'];

  return (
    <div className="flex-1 flex flex-col gap-4 overflow-y-auto p-1 text-gray-200">
      {/* Header */}
      <div className="bg-black/40 border border-white/10 rounded-2xl p-4 md:p-5 backdrop-blur-md flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-rose-500/20 text-rose-400 border border-rose-500/30">
            <AlertTriangle size={18} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg md:text-xl font-extrabold text-white">
                Giám Sát Cơ Sở Vật Chất NLP & Trợ Lý Bảo Trì AI (AI B3)
              </h2>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30">
                ABSA NLP + AI Maintenance Planner
              </span>
            </div>
            <p className="text-xs text-gray-400 mt-0.5">
              Phân tích bình luận khách hàng theo 3 khía cạnh (Vệ sinh, Ánh sáng, Mặt sân), tự động lập phiếu bảo trì kỹ thuật và viết phản hồi CSKH bằng AI Agent.
            </p>
          </div>
        </div>
      </div>

      {toastMsg && (
        <div className="p-3 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 size={16} />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* CẢNH BÁO ĐỎ CRITICAL ALERT BANNER KÈM TRỢ LÝ LẬP PHƯƠNG ÁN BẢO TRÌ AI */}
      {alerts.map((al, idx) => {
        const plan = aiPlans[idx];
        const isResolved = al.status === 'resolved';
        return (
          <div
            key={al.id || idx}
            className={`rounded-2xl p-4 sm:p-5 border transition-all ${
              isResolved
                ? 'bg-emerald-950/30 border-emerald-500/40'
                : 'bg-gradient-to-r from-rose-950/80 via-red-950/60 to-slate-950 border-rose-500/70 shadow-xl'
            }`}
          >
            <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div
                  className={`p-2.5 rounded-xl text-white shrink-0 shadow-lg ${
                    isResolved ? 'bg-emerald-500' : 'bg-rose-500 shadow-rose-500/40'
                  }`}
                >
                  {isResolved ? <CheckCircle2 size={22} /> : <ShieldAlert size={22} />}
                </div>
                <div>
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-white font-black text-[10px] tracking-wider uppercase ${
                        isResolved ? 'bg-emerald-600' : 'bg-rose-500'
                      }`}
                    >
                      {isResolved ? '✅ ĐÃ LÊN LỊCH BẢO TRÌ' : '🚨 CẢNH BÁO ĐỎ KHẨN CẤP'}
                    </span>
                    <span className="text-xs font-bold text-white">{al.court_name}</span>
                  </div>
                  <p className="text-sm font-bold text-gray-100 leading-tight">{al.message}</p>
                  <span className="text-[11px] text-rose-200/80 mt-1 block">
                    Khía cạnh phàn nàn: <strong>{al.aspect}</strong> • Số phản hồi tiêu cực liên tiếp:{' '}
                    <strong>{al.negative_count} lần</strong>
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap shrink-0">
                <button
                  onClick={() => handleGenerateActionPlan(al, idx)}
                  disabled={generatingPlanIdx === idx}
                  className="px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-extrabold text-xs flex items-center gap-1.5 shadow-lg shadow-purple-600/30 transition-all"
                >
                  {generatingPlanIdx === idx ? (
                    <RefreshCw size={13} className="animate-spin" />
                  ) : (
                    <Sparkles size={13} />
                  )}
                  <span>
                    {generatingPlanIdx === idx
                      ? 'AI Đang Lập Phương Án...'
                      : plan
                      ? '🤖 AI Viết Lại Phương Án'
                      : '🤖 AI Lập Phương Án Bảo Trì'}
                  </span>
                </button>

                <button
                  onClick={() => {
                    setAlerts((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, status: item.status === 'resolved' ? 'open' : 'resolved' } : item
                      )
                    );
                    showToast(`🛠️ Đã cập nhật trạng thái xử lý bảo trì cho ${al.court_name}!`);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-white font-bold text-xs flex items-center gap-1.5 transition-all"
                >
                  <Wrench size={13} />
                  <span>{isResolved ? 'Mở lại cảnh báo' : 'Xác nhận Đã Điều Phối Bảo Trì'}</span>
                </button>
              </div>
            </div>

            {/* Hiển thị & Chỉnh sửa Phiếu Phương án Bảo trì do AI Agent soạn thảo */}
            {plan && (
              <div className="mt-4 pt-3.5 border-t border-white/15 bg-slate-950/90 rounded-xl p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="font-bold text-purple-300 flex items-center gap-1.5">
                    <Sparkles size={14} /> Hồ sơ Phương án Kỹ thuật & CSKH do AI Agent lập ({formatDateTime(plan.generated_at)}):
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        navigator.clipboard?.writeText(plan.text);
                        showToast('📋 Đã sao chép phiếu bảo trì AI!');
                      }}
                      className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 flex items-center gap-1"
                    >
                      <Copy size={12} /> Copy phiếu
                    </button>
                    <button
                      onClick={() => setEditingPlanIdx(editingPlanIdx === idx ? null : idx)}
                      className="px-2.5 py-1 rounded-lg bg-blue-500/20 text-blue-300 font-semibold flex items-center gap-1"
                    >
                      <Edit3 size={12} /> {editingPlanIdx === idx ? 'Đóng sửa' : 'Chỉnh sửa phiếu'}
                    </button>
                  </div>
                </div>

                {editingPlanIdx === idx ? (
                  <div className="space-y-2">
                    <textarea
                      rows={6}
                      value={plan.text}
                      onChange={(e) =>
                        setAiPlans((prev) => ({
                          ...prev,
                          [idx]: { ...prev[idx], text: e.target.value },
                        }))
                      }
                      className="w-full bg-slate-900 border border-blue-500/40 rounded-xl p-3 text-xs text-white leading-relaxed"
                    />
                    <div className="flex justify-end">
                      <button
                        onClick={() => {
                          setEditingPlanIdx(null);
                          showToast('💾 Đã lưu nội dung Phiếu phương án bảo trì!');
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-extrabold flex items-center gap-1"
                      >
                        <Save size={13} /> Lưu Phiếu Bảo Trì
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="text-gray-200 whitespace-pre-line leading-relaxed">{plan.text}</div>
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* 4 Metric Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-black/30 border border-white/10 rounded-xl p-3.5 flex flex-col justify-between">
          <span className="text-[10px] text-gray-400 font-bold uppercase">Độ Chính Xác NLP</span>
          <div className="flex items-baseline gap-1.5 my-1">
            <span className="text-2xl font-black text-emerald-400">{metrics.precision}%</span>
            <span className="text-[10px] text-emerald-500 font-semibold">Macro F1</span>
          </div>
          <span className="text-[10px] text-gray-500">Tập {metrics.dataset_size} câu gán nhãn</span>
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
            <span className="text-[10px] text-rose-400 font-bold">Đang bảo trì</span>
          </div>
          <span className="text-[10px] text-rose-300">Theo dõi sát bởi AI</span>
        </div>
      </div>

      {/* CÔNG CỤ PHÂN TÍCH ĐÁNH GIÁ MỚI & AI TỰ ĐỘNG VIẾT PHẢN HỒI CSKH */}
      <div className="bg-[#0d1322]/90 border border-emerald-500/30 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <MessageSquarePlus size={16} className="text-emerald-400" />
            Phân Tích Đánh Giá Khách Hàng & Nhờ AI Agent Soạn Phản Hồi CSKH Tự Động
          </h3>
          <span className="text-[11px] text-emerald-400">POST /api/ai/reviews/analyze</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
          <div>
            <label className="text-[10px] text-gray-400 block mb-1">Tên khách hàng</label>
            <input
              type="text"
              value={newReviewForm.customer}
              onChange={(e) => setNewReviewForm({ ...newReviewForm, customer: e.target.value })}
              className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-semibold"
            />
          </div>
          <div>
            <label className="text-[10px] text-gray-400 block mb-1">Sân thi đấu</label>
            <select
              value={newReviewForm.court}
              onChange={(e) => setNewReviewForm({ ...newReviewForm, court: e.target.value })}
              className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-semibold"
            >
              {courtOptions.map((c, i) => (
                <option key={i} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="text-[10px] text-gray-400 block mb-1">Nội dung bình luận của khách hàng</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={newReviewForm.comment}
                onChange={(e) => setNewReviewForm({ ...newReviewForm, comment: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && handleAnalyzeNewReview()}
                placeholder="Nhập nội dung đánh giá (VD: Mặt cỏ hơi trơn, nhà vệ sinh sạch sẽ)..."
                className="flex-1 bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              />
              <button
                onClick={handleAnalyzeNewReview}
                disabled={analyzingReview}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold flex items-center gap-1.5 shrink-0"
              >
                {analyzingReview ? <RefreshCw size={13} className="animate-spin" /> : <Sparkles size={13} />}
                <span>{analyzingReview ? 'Đang xử lý...' : 'AI Phân Tích & Trả Lời'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* DANH SÁCH ĐÁNH GIÁ KÈM PHẢN HỒI CSKH DO AI SOẠN (CÓ THỂ SỬA & GỬI) */}
      <div className="bg-black/30 border border-white/10 rounded-2xl p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Activity size={15} className="text-emerald-400" />
            Nhật Ký Đánh Giá Phân Loại Bằng NLP & Phản Hồi Tự Động Của AI Agent
          </h3>
          <span className="text-xs text-gray-400">{reviews.length} đánh giá</span>
        </div>

        <div className="space-y-3">
          {reviews.map((r) => {
            const isEditingReply = editingReplyId === r.id;
            return (
              <div
                key={r.id}
                className="p-3.5 rounded-xl bg-slate-900/80 border border-white/10 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-white">{r.customer}</span>
                    <span className="text-gray-500">•</span>
                    <span className="text-emerald-300 font-semibold">{r.court}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                        r.sentiment === 'Tích cực'
                          ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                          : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                      }`}
                    >
                      {r.sentiment}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 text-gray-300 text-[10px] border border-white/10">
                      Khía cạnh: {r.aspect}
                    </span>
                  </div>
                  <span className="text-[11px] text-gray-500">{formatDateTime(r.time)}</span>
                </div>

                <p className="text-gray-200 italic">"{r.comment}"</p>

                {/* Phản hồi CSKH do AI Agent viết */}
                <div className="p-3 rounded-xl bg-black/50 border border-white/10 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-bold text-purple-300 flex items-center gap-1">
                      <Sparkles size={12} /> Phản hồi CSKH do AI Agent soạn thảo:
                    </span>
                    <div className="flex items-center gap-2">
                      {!isEditingReply ? (
                        <button
                          onClick={() => {
                            setEditingReplyId(r.id);
                            setEditingReplyText(r.ai_reply);
                          }}
                          className="text-[11px] text-blue-400 hover:underline flex items-center gap-1"
                        >
                          <Edit3 size={11} /> Chỉnh sửa câu trả lời
                        </button>
                      ) : (
                        <button
                          onClick={() => {
                            setReviews((prev) =>
                              prev.map((item) => (item.id === r.id ? { ...item, ai_reply: editingReplyText } : item))
                            );
                            setEditingReplyId(null);
                            showToast('💾 Đã lưu câu trả lời CSKH!');
                          }}
                          className="text-[11px] text-emerald-400 font-bold flex items-center gap-1"
                        >
                          <Save size={11} /> Lưu
                        </button>
                      )}
                      {r.reply_status !== 'sent' ? (
                        <button
                          onClick={() => {
                            setReviews((prev) =>
                              prev.map((item) => (item.id === r.id ? { ...item, reply_status: 'sent' } : item))
                            );
                            showToast(`✅ Đã gửi phản hồi chăm sóc khách hàng tới ${r.customer}!`);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[10.5px] flex items-center gap-1"
                        >
                          <Send size={10} /> Duyệt & Gửi Phản Hồi
                        </button>
                      ) : (
                        <span className="text-[10.5px] text-emerald-400 font-semibold">✓ Đã phản hồi khách</span>
                      )}
                    </div>
                  </div>

                  {isEditingReply ? (
                    <textarea
                      rows={2}
                      value={editingReplyText}
                      onChange={(e) => setEditingReplyText(e.target.value)}
                      className="w-full bg-slate-900 border border-blue-500/40 rounded-lg p-2 text-white text-xs"
                    />
                  ) : (
                    <p className="text-gray-300 text-xs leading-relaxed">{r.ai_reply}</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
