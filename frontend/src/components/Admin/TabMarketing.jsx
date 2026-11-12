import React, { useState, useEffect, useCallback } from 'react';
import {
  Megaphone,
  Sparkles,
  CheckCircle,
  Clock,
  Tag,
  RefreshCw,
  Edit3,
  Save,
  Trash2,
  Image as ImageIcon,
  Download,
  Copy,
  Wand2,
  AlertCircle,
  Eye,
  X,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

const POSTER_THEMES = {
  'emerald-stadium': {
    label: 'Sân Vận Động Emerald',
    bgClass: 'from-emerald-950 via-teal-900 to-slate-950',
    borderClass: 'border-emerald-500/40',
    badgeClass: 'bg-emerald-400 text-slate-950',
    accentText: 'text-emerald-300',
    c1: '#064e3b',
    c2: '#0f766e',
    c3: '#022c22',
    accentHex: '#34d399',
  },
  'purple-cyber': {
    label: 'Cyber Thể Thao Tím',
    bgClass: 'from-purple-950 via-indigo-900 to-slate-950',
    borderClass: 'border-purple-500/40',
    badgeClass: 'bg-purple-400 text-slate-950',
    accentText: 'text-purple-300',
    c1: '#3b0764',
    c2: '#312e81',
    c3: '#0f172a',
    accentHex: '#c084fc',
  },
  'amber-fire': {
    label: 'Lửa Vàng Giờ Vàng',
    bgClass: 'from-amber-950 via-orange-900 to-slate-950',
    borderClass: 'border-amber-500/40',
    badgeClass: 'bg-amber-400 text-slate-950',
    accentText: 'text-amber-300',
    c1: '#78350f',
    c2: '#9a3412',
    c3: '#0f172a',
    accentHex: '#fbbf24',
  },
  'ocean-blue': {
    label: 'Xanh Đại Dương Pro',
    bgClass: 'from-blue-950 via-cyan-900 to-slate-950',
    borderClass: 'border-cyan-500/40',
    badgeClass: 'bg-cyan-400 text-slate-950',
    accentText: 'text-cyan-300',
    c1: '#172554',
    c2: '#155e75',
    c3: '#090d16',
    accentHex: '#22d3ee',
  },
};

const SPORT_ICONS = {
  'Bóng đá': '⚽',
  'Cầu lông': '🏸',
  Tennis: '🎾',
  'Bóng rổ': '🏀',
  Pickleball: '🏓',
};

// Hàm vẽ Poster Chiến dịch độ phân giải 1080x1080px bằng HTML5 Canvas (100% Local Offline)
function renderCampaignPosterDataURL(camp) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1080;
  const ctx = canvas.getContext('2d');
  const theme = POSTER_THEMES[camp.poster_theme] || POSTER_THEMES['emerald-stadium'];
  const sportEmoji = SPORT_ICONS[camp.sport_type] || '⚽';
  const discount = camp.discount_pct || camp.voucher?.discount_percent || 25;
  const voucherCode = camp.voucher_code || camp.voucher?.code || 'SPORTY25';

  // 1. Nền Gradient
  const grad = ctx.createLinearGradient(0, 0, 1080, 1080);
  grad.addColorStop(0, theme.c1);
  grad.addColorStop(0.55, theme.c2);
  grad.addColorStop(1, theme.c3);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 1080);

  // 2. Họa tiết đường kẻ sân thể thao mờ
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 4;
  ctx.strokeRect(60, 60, 960, 960);
  ctx.beginPath();
  ctx.arc(540, 540, 260, 0, Math.PI * 2);
  ctx.stroke();

  // 3. Khung viền phát sáng
  ctx.strokeStyle = theme.accentHex;
  ctx.lineWidth = 6;
  ctx.strokeRect(45, 45, 990, 990);

  // 4. Header Thương hiệu SPORTY
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`${sportEmoji} HỆ THỐNG ĐẶT SÂN THỂ THAO THÔNG MINH SPORTY`, 540, 130);

  ctx.fillStyle = theme.accentHex;
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText(
    (camp.poster_Subheadline || `ƯU ĐÃI SÂN ${String(camp.sport_type || 'THỂ THAO').toUpperCase()} • GIỮ CHỖ TỨC THÌ`).toUpperCase(),
    540,
    180
  );

  // 5. Khối tròn GIẢM GIÁ khổng lồ ở giữa
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.arc(540, 400, 165, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = theme.accentHex;
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 32px sans-serif';
  ctx.fillText('ƯU ĐÃI GIỜ VÀNG', 540, 340);

  ctx.fillStyle = theme.accentHex;
  ctx.font = '900 115px sans-serif';
  ctx.fillText(`-${discount}%`, 540, 445);

  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText(`Môn: ${camp.sport_type || 'Bóng đá'}`, 540, 505);

  // 6. Tên chiến dịch & Cơ sở
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 42px sans-serif';
  const branchText = `📍 ${camp.branch_name || 'SPORTY Quận 1'}`;
  ctx.fillText(branchText, 540, 645);

  ctx.fillStyle = '#fde047';
  ctx.font = 'bold 36px sans-serif';
  ctx.fillText(`⏰ Khung giờ áp dụng: ${camp.target_hours || camp.target_slot || '08:00 - 11:00'}`, 540, 705);

  // 7. Hộp Mã Voucher
  ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
  ctx.fillRect(190, 760, 700, 120);
  ctx.strokeStyle = theme.accentHex;
  ctx.lineWidth = 4;
  ctx.strokeRect(190, 760, 700, 120);

  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 24px sans-serif';
  ctx.fillText('NHẬP MÃ VOUCHER KHI ĐẶT SÂN TRÊN WEB / CHATBOT AI:', 540, 805);

  ctx.fillStyle = theme.accentHex;
  ctx.font = '900 48px monospace';
  ctx.fillText(voucherCode, 540, 860);

  // 8. Footer CTA
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '24px sans-serif';
  ctx.fillText('Đặt sân nhanh qua Trợ lý AI SPORTY • Giữ chỗ tự động 10 phút', 540, 965);

  return canvas.toDataURL('image/png');
}

export default function TabMarketing({ branches = [] }) {
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [rewritingId, setRewritingId] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);

  // Form cấu hình cho AI Agent tạo chiến dịch mới
  const [genForm, setGenForm] = useState({
    branch_name: 'SPORTY Quận 1',
    sport_type: 'Bóng đá',
    target_hours: '08:00 - 11:00',
    discount_percent: 25,
    tone: 'Sôi động thể thao',
    poster_theme: 'emerald-stadium',
    custom_prompt: '',
  });

  // State chỉnh sửa chiến dịch (Inline / Modal)
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({});

  // State xem trước & tải ảnh Poster lớn
  const [previewPosterCamp, setPreviewPosterCamp] = useState(null);
  const [previewPosterUrl, setPreviewPosterUrl] = useState('');

  const showToast = (type, text) => {
    setActionMsg({ type, text });
    setTimeout(() => setActionMsg(null), 4500);
  };

  const normalizeCampaign = (c, idx = 0) => {
    const id = c.id || c.campaign_id || `CAMP_${idx}`;
    const discount = c.discount_pct ?? c.voucher?.discount_percent ?? 25;
    const code = c.voucher_code || c.voucher?.code || `OFFPEAK_${discount}`;
    const copy = c.marketing_copy || c.marketing_message || '';
    const hours = c.target_hours || c.target_slot || '08:00 - 11:00';
    return {
      ...c,
      id,
      campaign_id: id,
      campaign_name: c.campaign_name || `Chiến Dịch ${c.sport_type || 'Thể Thao'} (${hours}) - ${c.branch_name || 'SPORTY'}`,
      branch_name: c.branch_name || 'SPORTY Quận 1',
      sport_type: c.sport_type || 'Bóng đá',
      target_hours: hours,
      discount_pct: discount,
      voucher_code: code,
      marketing_copy: copy,
      hashtags: c.hashtags || '#SportyBooking #KhuyenMaiGioVang #DatSanTheThao',
      poster_theme: c.poster_theme || 'emerald-stadium',
      poster_Subheadline:
        c.poster_Subheadline || `ƯU ĐÃI SÂN ${(c.sport_type || 'BÓNG ĐÁ').toUpperCase()} • GIẢM NGAY ${discount}%`,
      status: c.status || 'pending_approval',
      created_at: c.created_at || new Date().toISOString(),
    };
  };

  const fetchCampaigns = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/marketing/campaigns`);
      if (res.ok) {
        const data = await res.json();
        const rawList = data.campaigns || (Array.isArray(data) ? data : []);
        setCampaigns(rawList.map((c, i) => normalizeCampaign(c, i)));
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCampaigns();
  }, [fetchCampaigns]);

  const handleGenerateCampaign = async () => {
    setGenerating(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/marketing/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 1,
          branch_name: genForm.branch_name,
          sport_type: genForm.sport_type,
          target_hours: genForm.target_hours,
          discount_percent: Number(genForm.discount_percent),
          tone: genForm.tone,
          poster_theme: genForm.poster_theme,
          custom_prompt: genForm.custom_prompt || undefined,
        }),
      });
      if (res.ok) {
        const newCamp = await res.json();
        const normalized = normalizeCampaign(newCamp);
        setCampaigns((prev) => [normalized, ...prev.filter((item) => item.id !== normalized.id)]);
        showToast(
          'success',
          `✨ AI Agent đã viết xong chiến dịch "${normalized.campaign_name}" và thiết kế Poster đi kèm!`
        );
      }
    } catch (e) {
      showToast('error', '⚠️ Không thể kết nối đến AI Marketing Service!');
    } finally {
      setGenerating(false);
    }
  };

  const handleStartEdit = (camp) => {
    setEditingId(camp.id);
    setEditForm({
      campaign_name: camp.campaign_name,
      branch_name: camp.branch_name,
      sport_type: camp.sport_type,
      target_hours: camp.target_hours,
      discount_pct: camp.discount_pct,
      voucher_code: camp.voucher_code,
      marketing_copy: camp.marketing_copy,
      hashtags: camp.hashtags,
      poster_theme: camp.poster_theme,
      poster_Subheadline: camp.poster_Subheadline,
    });
  };

  const handleSaveEdit = async (campaignId) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/marketing/campaigns/${campaignId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editForm),
      });
      if (res.ok) {
        const data = await res.json();
        const updated = normalizeCampaign(data.campaign || { ...editForm, id: campaignId });
        setCampaigns((prev) => prev.map((c) => (c.id === campaignId ? updated : c)));
      } else {
        setCampaigns((prev) => prev.map((c) => (c.id === campaignId ? { ...c, ...editForm } : c)));
      }
      setEditingId(null);
      showToast('success', '💾 Đã lưu chỉnh sửa nội dung & thiết kế Poster chiến dịch!');
    } catch {
      setCampaigns((prev) => prev.map((c) => (c.id === campaignId ? { ...c, ...editForm } : c)));
      setEditingId(null);
      showToast('success', '💾 Đã cập nhật chiến dịch!');
    }
  };

  const handleAIRewrite = async (camp, customTone) => {
    setRewritingId(camp.id);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/marketing/campaigns/${camp.id}/rewrite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tone: customTone || camp.tone || 'Sôi động thể thao',
          custom_instruction: 'Viết cuốn hút, giàu năng lượng thể thao, nhấn mạnh mã giảm giá và khung giờ vàng',
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const updated = normalizeCampaign(data.campaign);
        setCampaigns((prev) => prev.map((c) => (c.id === camp.id ? updated : c)));
        if (editingId === camp.id) {
          setEditForm((prev) => ({ ...prev, marketing_copy: updated.marketing_copy }));
        }
        showToast('success', '🤖 AI Agent đã viết lại nội dung bài đăng mới cho chiến dịch!');
      }
    } catch {
      showToast('error', '⚠️ Không thể gọi AI viết lại lúc này.');
    } finally {
      setRewritingId(null);
    }
  };

  const handleApprove = async (campaignId) => {
    const targetCamp = campaigns.find((c) => c.id === campaignId);
    try {
      await fetch(`${API_BASE_URL}/api/ai/marketing/campaigns/${campaignId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
    } catch {}
    if (targetCamp?.voucher_code) {
      const todayStr = new Date().toISOString().slice(0, 10);
      const endStr = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
      try {
        await fetch(`${API_BASE_URL}/api/admin/promotions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: targetCamp.voucher_code,
            description: `[AI Marketing] ${targetCamp.campaign_name} (${targetCamp.target_hours})`,
            discount_percentage: Number(targetCamp.discount_pct || 20),
            max_discount: 100000,
            start_date: todayStr,
            end_date: endStr,
            is_active: true,
          }),
        });
      } catch {}
    }
    setCampaigns((prev) => prev.map((c) => (c.id === campaignId ? { ...c, status: 'approved_and_active' } : c)));
    showToast(
      'success',
      `✅ Đã phê duyệt chiến dịch và đồng bộ mã "${targetCamp?.voucher_code || ''}" sang mục Quản lý Mã Giảm Giá!`
    );
  };

  const handleDelete = async (campaignId) => {
    try {
      await fetch(`${API_BASE_URL}/api/ai/marketing/campaigns/${campaignId}`, { method: 'DELETE' });
    } catch {}
    setCampaigns((prev) => prev.filter((c) => c.id !== campaignId));
    showToast('success', '🗑️ Đã xóa chiến dịch tiếp thị.');
  };

  const handleOpenPosterModal = (camp) => {
    const dataUrl = renderCampaignPosterDataURL(camp);
    setPreviewPosterUrl(dataUrl);
    setPreviewPosterCamp(camp);
  };

  const handleDownloadPoster = (camp) => {
    const dataUrl = renderCampaignPosterDataURL(camp);
    const link = document.createElement('a');
    link.download = `Poster_${camp.voucher_code || camp.id}.png`;
    link.href = dataUrl;
    link.click();
    showToast('success', `🖼️ Đã tải xuống ảnh Poster (${link.download}) độ phân giải 1080x1080px!`);
  };

  const handleCopyContent = (camp) => {
    const fullText = `${camp.campaign_name}\n\n${camp.marketing_copy}\n\n🎁 Mã giảm giá: ${camp.voucher_code} (-${camp.discount_pct}%)\n📍 Cơ sở: ${camp.branch_name} (${camp.target_hours})\n${camp.hashtags || ''}`;
    navigator.clipboard?.writeText(fullText);
    showToast('success', '📋 Đã sao chép toàn bộ bài viết Content + Mã Voucher + Hashtags vào bộ nhớ tạm!');
  };

  const branchOptions =
    branches.length > 0
      ? branches.map((b) => b.name)
      : ['SPORTY Quận 1', 'SPORTY Quận 7', 'SPORTY Thủ Đức', 'SPORTY Bình Thạnh'];

  return (
    <div className="flex-1 flex flex-col gap-4 overflow-y-auto p-1 text-gray-200">
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3 bg-black/40 border border-white/10 rounded-2xl p-4 md:p-5 backdrop-blur-md">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="p-2 rounded-xl bg-purple-500/20 text-purple-400 border border-purple-500/30">
              <Megaphone size={18} />
            </div>
            <h2 className="text-lg md:text-xl font-extrabold text-white">
              Studio Tiếp Thị & Sáng Tạo Nội Dung AI (AI Marketing Agent B2)
            </h2>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/30">
              Local LLM Copywriter + Poster Studio
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Sử dụng AI Agent để viết bài quảng cáo theo phong cách riêng, tự động thiết kế Poster chiến dịch (.PNG), chỉnh sửa trực tiếp và phát hành Voucher.
          </p>
        </div>
      </div>

      {actionMsg && (
        <div
          className={`p-3 rounded-xl flex items-center gap-2 text-xs font-semibold ${
            actionMsg.type === 'success'
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
              : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
          }`}
        >
          {actionMsg.type === 'success' ? <CheckCircle size={16} /> : <AlertCircle size={16} />}
          <span>{actionMsg.text}</span>
        </div>
      )}

      {/* BẢNG ĐIỀU KHIỂN GIAO VIỆC CHO AI AGENT VIẾT CONTENT & TẠO ẢNH CHIẾN DỊCH */}
      <div className="bg-[#0d1322]/90 border border-purple-500/30 rounded-2xl p-4 md:p-5 space-y-4 shadow-xl">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Wand2 size={16} className="text-purple-400" />
            Giao Việc Cho AI Agent Sáng Tạo Chiến Dịch & Thiết Kế Poster Mới
          </h3>
          <span className="text-[11px] text-purple-300">Chạy trực tiếp trên mô hình Ollama Local LLM</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
          <div>
            <label className="text-[11px] text-gray-400 block mb-1">Chi nhánh mục tiêu</label>
            <select
              value={genForm.branch_name}
              onChange={(e) => setGenForm({ ...genForm, branch_name: e.target.value })}
              className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-semibold"
            >
              {branchOptions.map((b, i) => (
                <option key={i} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[11px] text-gray-400 block mb-1">Môn thể thao</label>
            <select
              value={genForm.sport_type}
              onChange={(e) => setGenForm({ ...genForm, sport_type: e.target.value })}
              className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-semibold"
            >
              {['Bóng đá', 'Cầu lông', 'Tennis', 'Bóng rổ', 'Pickleball'].map((sp) => (
                <option key={sp} value={sp}>
                  {SPORT_ICONS[sp]} {sp}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[11px] text-gray-400 block mb-1">Khung giờ kích cầu</label>
            <select
              value={genForm.target_hours}
              onChange={(e) => setGenForm({ ...genForm, target_hours: e.target.value })}
              className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-semibold"
            >
              <option value="08:00 - 11:00">08:00 - 11:00 (Sáng)</option>
              <option value="11:00 - 14:00">11:00 - 14:00 (Trưa)</option>
              <option value="13:00 - 16:00">13:00 - 16:00 (Chiều)</option>
              <option value="21:00 - 23:00">21:00 - 23:00 (Đêm muộn)</option>
            </select>
          </div>

          <div>
            <label className="text-[11px] text-gray-400 block mb-1">Mức giảm Voucher</label>
            <select
              value={genForm.discount_percent}
              onChange={(e) => setGenForm({ ...genForm, discount_percent: Number(e.target.value) })}
              className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-emerald-400 font-extrabold"
            >
              {[15, 20, 25, 30, 35, 40].map((pct) => (
                <option key={pct} value={pct}>
                  Giảm -{pct}%
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[11px] text-gray-400 block mb-1">Phong cách viết AI</label>
            <select
              value={genForm.tone}
              onChange={(e) => setGenForm({ ...genForm, tone: e.target.value })}
              className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-semibold"
            >
              <option value="Sôi động thể thao">🔥 Sôi động thể thao</option>
              <option value="Bắt trend GenZ hài hước">😎 Bắt trend GenZ</option>
              <option value="Flash Sale Khẩn cấp">⚡ Flash Sale Khẩn cấp</option>
              <option value="Chuyên nghiệp Giải đấu">🏆 Chuyên nghiệp CLB</option>
            </select>
          </div>

          <div>
            <label className="text-[11px] text-gray-400 block mb-1">Chủ đề Ảnh Poster</label>
            <select
              value={genForm.poster_theme}
              onChange={(e) => setGenForm({ ...genForm, poster_theme: e.target.value })}
              className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-semibold"
            >
              {Object.entries(POSTER_THEMES).map(([k, v]) => (
                <option key={k} value={k}>
                  🎨 {v.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5 text-xs">
          <input
            type="text"
            value={genForm.custom_prompt}
            onChange={(e) => setGenForm({ ...genForm, custom_prompt: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && handleGenerateCampaign()}
            placeholder="Nhập yêu cầu cụ thể cho AI Agent (VD: Nhấn mạnh sân mới thay cỏ nhân tạo, tặng kèm trà đá miễn phí cho đội đặt 2 tiếng)..."
            className="flex-1 bg-slate-900 border border-white/15 rounded-xl px-3.5 py-2.5 text-white placeholder-gray-500"
          />
          <button
            onClick={handleGenerateCampaign}
            disabled={generating}
            className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-extrabold text-xs shadow-lg shadow-purple-500/25 shrink-0 transition-all"
          >
            {generating ? <RefreshCw size={14} className="animate-spin" /> : <Sparkles size={14} />}
            <span>{generating ? 'AI Agent Đang Viết & Vẽ Poster...' : '🤖 AI Viết Chiến Dịch & Tạo Ảnh'}</span>
          </button>
        </div>
      </div>

      {/* DANH SÁCH CHIẾN DỊCH KÈM POSTER ẢNH & CÔNG CỤ CHỈNH SỬA */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {campaigns.map((camp) => {
          const isPending = camp.status === 'pending_approval';
          const isEditing = editingId === camp.id;
          const theme = POSTER_THEMES[isEditing ? editForm.poster_theme : camp.poster_theme] || POSTER_THEMES['emerald-stadium'];
          const sportEmoji = SPORT_ICONS[isEditing ? editForm.sport_type : camp.sport_type] || '⚽';

          return (
            <div
              key={camp.id}
              className={`rounded-2xl p-4 sm:p-5 border transition-all flex flex-col justify-between gap-4 ${
                isPending ? 'bg-[#111629]/95 border-purple-500/35 shadow-xl' : 'bg-[#0b101e]/90 border-white/10'
              }`}
            >
              <div>
                {/* Top Status & Action Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <span
                    className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 ${
                      isPending
                        ? 'bg-amber-400/20 text-amber-300 border border-amber-400/30'
                        : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                    }`}
                  >
                    {isPending ? <Clock size={11} /> : <CheckCircle size={11} />}
                    {isPending ? 'Chờ Admin Duyệt' : 'Đang Phát Hành (Active)'}
                  </span>

                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => handleOpenPosterModal(camp)}
                      className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-gray-200 flex items-center gap-1"
                      title="Xem & Tải ảnh Poster chiến dịch"
                    >
                      <ImageIcon size={12} className="text-purple-400" /> Ảnh Poster
                    </button>
                    <button
                      onClick={() => handleCopyContent(camp)}
                      className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-gray-200 flex items-center gap-1"
                      title="Sao chép bài viết"
                    >
                      <Copy size={12} className="text-emerald-400" /> Copy
                    </button>
                    {!isEditing ? (
                      <button
                        onClick={() => handleStartEdit(camp)}
                        className="px-2.5 py-1 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 border border-blue-500/30 text-[11px] text-blue-300 font-semibold flex items-center gap-1"
                      >
                        <Edit3 size={12} /> Sửa
                      </button>
                    ) : (
                      <button
                        onClick={() => setEditingId(null)}
                        className="px-2.5 py-1 rounded-lg bg-white/10 text-[11px] text-gray-300"
                      >
                        Hủy
                      </button>
                    )}
                    <button
                      onClick={() => handleDelete(camp.id)}
                      className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300"
                      title="Xóa chiến dịch"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                {/* VISUAL CAMPAIGN POSTER BANNER (TẠO ẢNH CHIẾN DỊCH TRỰC QUAN) */}
                <div
                  className={`relative overflow-hidden rounded-2xl bg-gradient-to-br ${theme.bgClass} border ${theme.borderClass} p-4 mb-3.5 shadow-inner`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <span className="inline-block px-2 py-0.5 rounded bg-black/40 border border-white/15 text-[10px] font-extrabold text-white tracking-wider uppercase">
                        {sportEmoji} {isEditing ? editForm.poster_Subheadline : camp.poster_Subheadline}
                      </span>
                      <h3 className="text-base sm:text-lg font-black text-white leading-snug">
                        {isEditing ? editForm.campaign_name : camp.campaign_name}
                      </h3>
                      <div className="text-xs text-gray-200 font-semibold flex flex-wrap items-center gap-3 pt-1">
                        <span>📍 {isEditing ? editForm.branch_name : camp.branch_name}</span>
                        <span>⏰ {isEditing ? editForm.target_hours : camp.target_hours}</span>
                      </div>
                    </div>

                    {/* Vòng tròn Badge Giảm giá */}
                    <div
                      className={`w-16 h-16 rounded-2xl ${theme.badgeClass} flex flex-col items-center justify-center shrink-0 shadow-lg font-black`}
                    >
                      <span className="text-[9px] uppercase tracking-tighter leading-none">GIẢM NGAY</span>
                      <span className="text-xl leading-tight">
                        -{isEditing ? editForm.discount_pct : camp.discount_pct}%
                      </span>
                    </div>
                  </div>

                  {/* Thanh Voucher & Nút Xuất Ảnh trên Poster */}
                  <div className="mt-3 pt-2.5 border-t border-white/15 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-gray-300 text-[11px]">Mã Voucher:</span>
                      <span className="px-2.5 py-0.5 rounded-md bg-black/60 border border-white/20 font-mono font-black text-amber-300 tracking-wider">
                        {isEditing ? editForm.voucher_code : camp.voucher_code}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => handleOpenPosterModal(camp)}
                        className="px-2.5 py-1 rounded-lg bg-black/50 hover:bg-black/70 border border-white/20 text-[10.5px] font-bold text-white flex items-center gap-1"
                      >
                        <Eye size={11} /> Phóng to Poster
                      </button>
                      <button
                        onClick={() => handleDownloadPoster(camp)}
                        className="px-2.5 py-1 rounded-lg bg-white/90 hover:bg-white text-slate-950 text-[10.5px] font-extrabold flex items-center gap-1 shadow"
                      >
                        <Download size={11} /> Tải Ảnh (.PNG)
                      </button>
                    </div>
                  </div>
                </div>

                {/* NẾU ĐANG Ở CHẾ ĐỘ CHỈNH SỬA CHIẾN DỊCH */}
                {isEditing ? (
                  <div className="space-y-3 bg-slate-900/90 border border-blue-500/40 rounded-xl p-3.5 text-xs mb-3">
                    <div className="text-blue-300 font-bold flex items-center justify-between">
                      <span>✏️ Chỉnh sửa thông tin chiến dịch & thiết kế Poster</span>
                      <button
                        onClick={() => handleAIRewrite(camp, editForm.tone)}
                        disabled={rewritingId === camp.id}
                        className="px-2.5 py-1 rounded-lg bg-purple-500/25 hover:bg-purple-500/40 border border-purple-500/40 text-purple-200 text-[11px] font-bold flex items-center gap-1"
                      >
                        <Sparkles size={11} />
                        {rewritingId === camp.id ? 'AI đang viết lại...' : '🤖 Nhờ AI Viết Lại Content'}
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[10px] text-gray-400 block mb-0.5">Tên chiến dịch</label>
                        <input
                          type="text"
                          value={editForm.campaign_name}
                          onChange={(e) => setEditForm({ ...editForm, campaign_name: e.target.value })}
                          className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-white font-semibold"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-gray-400 block mb-0.5">Tiêu đề phụ trên Poster</label>
                        <input
                          type="text"
                          value={editForm.poster_Subheadline}
                          onChange={(e) => setEditForm({ ...editForm, poster_Subheadline: e.target.value })}
                          className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-gray-400 block mb-0.5">Mã Voucher</label>
                          <input
                            type="text"
                            value={editForm.voucher_code}
                            onChange={(e) => setEditForm({ ...editForm, voucher_code: e.target.value.toUpperCase() })}
                            className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-emerald-400 font-mono font-bold"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-gray-400 block mb-0.5">Mức giảm (%)</label>
                          <input
                            type="number"
                            min="5"
                            max="70"
                            value={editForm.discount_pct}
                            onChange={(e) => setEditForm({ ...editForm, discount_pct: Number(e.target.value) })}
                            className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-amber-400 font-bold"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-gray-400 block mb-0.5">Khung giờ</label>
                          <input
                            type="text"
                            value={editForm.target_hours}
                            onChange={(e) => setEditForm({ ...editForm, target_hours: e.target.value })}
                            className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-gray-400 block mb-0.5">Màu Poster</label>
                          <select
                            value={editForm.poster_theme}
                            onChange={(e) => setEditForm({ ...editForm, poster_theme: e.target.value })}
                            className="w-full bg-slate-950 border border-white/15 rounded-lg px-2 py-1.5 text-white"
                          >
                            {Object.entries(POSTER_THEMES).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="text-[10px] text-gray-400 block mb-0.5">
                        Nội dung bài đăng quảng cáo (AI Copywriting):
                      </label>
                      <textarea
                        rows={4}
                        value={editForm.marketing_copy}
                        onChange={(e) => setEditForm({ ...editForm, marketing_copy: e.target.value })}
                        className="w-full bg-slate-950 border border-white/15 rounded-lg p-2.5 text-white leading-relaxed"
                      />
                    </div>

                    <div>
                      <label className="text-[10px] text-gray-400 block mb-0.5">Hashtags chiến dịch:</label>
                      <input
                        type="text"
                        value={editForm.hashtags}
                        onChange={(e) => setEditForm({ ...editForm, hashtags: e.target.value })}
                        className="w-full bg-slate-950 border border-white/15 rounded-lg px-2.5 py-1.5 text-purple-300"
                      />
                    </div>

                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        onClick={() => setEditingId(null)}
                        className="px-3 py-1.5 rounded-lg bg-white/10 text-gray-300"
                      >
                        Đóng
                      </button>
                      <button
                        onClick={() => handleSaveEdit(camp.id)}
                        className="px-4 py-1.5 rounded-lg bg-blue-500 hover:bg-blue-400 text-slate-950 font-extrabold flex items-center gap-1.5"
                      >
                        <Save size={13} /> Lưu Chỉnh Sửa
                      </button>
                    </div>
                  </div>
                ) : (
                  /* HIỂN THỊ BÀI VIẾT DO AI AGENT SOẠN THẢO */
                  <div className="bg-purple-950/20 border border-purple-500/20 rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-[10px] text-purple-300 font-bold uppercase">
                        <Sparkles size={12} /> Nội dung bài đăng do AI Agent biên soạn ({camp.tone || 'Thể thao'}):
                      </div>
                      <button
                        onClick={() => handleAIRewrite(camp)}
                        disabled={rewritingId === camp.id}
                        className="text-[11px] text-purple-300 hover:text-white flex items-center gap-1 font-semibold"
                      >
                        <RefreshCw size={11} className={rewritingId === camp.id ? 'animate-spin' : ''} />
                        <span>{rewritingId === camp.id ? 'Đang viết lại...' : 'Viết lại bằng AI'}</span>
                      </button>
                    </div>
                    <p className="text-xs text-gray-200 leading-relaxed whitespace-pre-line">{camp.marketing_copy}</p>
                    {camp.hashtags && <div className="text-[11px] text-purple-400 font-medium">{camp.hashtags}</div>}
                  </div>
                )}
              </div>

              {/* Footer Actions */}
              <div className="pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-gray-400">
                  Mã chiến dịch: <strong className="text-gray-300 font-mono">{camp.id}</strong>
                </span>

                {isPending ? (
                  <button
                    onClick={() => handleApprove(camp.id)}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs transition-all shadow-md shadow-emerald-500/20"
                  >
                    <CheckCircle size={14} /> Duyệt & Phát Hành Voucher
                  </button>
                ) : (
                  <span className="text-xs text-emerald-400 font-bold flex items-center gap-1.5">
                    <Tag size={13} /> Đã kích hoạt mã {camp.voucher_code} trên cổng thanh toán
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* MODAL PHÓNG TO & TẢI ẢNH POSTER CHIẾN DỊCH (.PNG) */}
      {previewPosterCamp && (
        <div
          className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setPreviewPosterCamp(null)}
        >
          <div
            className="bg-[#0f172a] border border-white/15 rounded-2xl max-w-lg w-full p-4 space-y-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <ImageIcon size={16} className="text-purple-400" />
                Ảnh Poster Chiến Dịch AI (1080 × 1080 px)
              </h3>
              <button
                onClick={() => setPreviewPosterCamp(null)}
                className="p-1 rounded-lg text-gray-400 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <div className="rounded-xl overflow-hidden border border-white/10 bg-black">
              <img src={previewPosterUrl} alt="Campaign Poster" className="w-full h-auto object-contain" />
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-xs text-gray-400">
                Thiết kế tự động bởi SPORTY Poster Engine (Hỗ trợ Offline 100%)
              </span>
              <button
                onClick={() => handleDownloadPoster(previewPosterCamp)}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5"
              >
                <Download size={14} /> Tải Ảnh Poster (.PNG)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
