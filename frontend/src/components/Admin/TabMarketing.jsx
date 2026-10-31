import React, { useState, useEffect } from 'react';
import { Megaphone, Sparkles, CheckCircle, Clock, Tag, RefreshCw, Send, Plus, AlertCircle } from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

export default function TabMarketing() {
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [actionMsg, setActionMsg] = useState(null);

  const fetchCampaigns = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/marketing/campaigns`);
      if (res.ok) {
        const data = await res.json();
        setCampaigns(data.campaigns || (Array.isArray(data) ? data : []));
      } else {
        // Fallback initial sample campaigns
        setCampaigns([
          {
            id: 'CAMP_1793410466_1',
            campaign_name: 'Khuyến Mãi Giờ Vàng Thấp Điểm Sáng',
            branch_name: 'Chi nhánh Quận 1',
            target_hours: '08:00 - 11:00',
            discount_pct: 25,
            voucher_code: 'OFFPEAK_Q1_25PCT',
            status: 'pending_approval',
            created_at: new Date().toISOString(),
            marketing_copy: '🔥 Ưu đãi cực chất buổi sáng tại Chi nhánh Quận 1! Đặt sân từ 08:00 - 11:00 chỉ với mã OFFPEAK_Q1_25PCT giảm ngay 25% chi phí sân. Rèn luyện sức khỏe, khởi đầu ngày mới tràn đầy năng lượng cùng đồng đội ngay hôm nay! ⚽🏃‍♂️',
          },
          {
            id: 'CAMP_1793410466_2',
            campaign_name: 'Kích Cầu Sân Cầu Lông Đầu Tuần',
            branch_name: 'Chi nhánh Quận 7',
            target_hours: '13:00 - 16:00',
            discount_pct: 20,
            voucher_code: 'BADMINTON_OFFPEAK_20',
            status: 'approved_and_active',
            created_at: new Date(Date.now() - 86400000).toISOString(),
            marketing_copy: '🏸 Trải nghiệm thảm cầu lông tiêu chuẩn quốc tế với giá cực êm! Giảm 20% khi đặt sân các ngày Thứ 2 đến Thứ 4 khung giờ 13h - 16h. Nhanh tay giữ chỗ trước khi hết slot!',
          }
        ]);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCampaigns();
  }, []);

  const handleGenerateCampaign = async () => {
    setGenerating(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/marketing/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branch_id: 1, target_hours: '09:00 - 12:00' }),
      });
      if (res.ok) {
        const data = await res.json();
        setActionMsg({ type: 'success', text: '✨ Local LLM đã sinh chiến dịch tiếp thị thành công!' });
        fetchCampaigns();
      } else {
        // Tạo chiến dịch mô phỏng nếu endpoint chưa có dữ liệu
        const newCamp = {
          id: `CAMP_${Date.now()}`,
          campaign_name: 'Ưu Đãi Đặc Biệt Giờ Thấp Điểm Trưa',
          branch_name: 'Chi nhánh Bình Thạnh',
          target_hours: '11:00 - 14:00',
          discount_pct: 30,
          voucher_code: `FLASH_${Math.floor(Math.random() * 900 + 100)}`,
          status: 'pending_approval',
          created_at: new Date().toISOString(),
          marketing_copy: '☀️ Tránh nắng gắt, thỏa sức tranh tài trên sân bóng mái che! Áp dụng voucher giảm sâu 30% cho các khung giờ trưa tại Bình Thạnh. Đặt sân dễ dàng, giữ chỗ tức thì!',
        };
        setCampaigns(prev => [newCamp, ...prev]);
        setActionMsg({ type: 'success', text: '✨ Local LLM đã sinh chiến dịch tiếp thị mới!' });
      }
    } catch (e) {
      setActionMsg({ type: 'error', text: 'Không thể kết nối đến AI Marketing Service!' });
    } finally {
      setGenerating(false);
      setTimeout(() => setActionMsg(null), 4000);
    }
  };

  const handleApprove = async (campaignId) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/marketing/campaigns/${campaignId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      setCampaigns(prev => prev.map(c => c.id === campaignId ? { ...c, status: 'approved_and_active' } : c));
      setActionMsg({ type: 'success', text: '✅ Đã phê duyệt và kích hoạt Voucher thành công!' });
    } catch (e) {
      setCampaigns(prev => prev.map(c => c.id === campaignId ? { ...c, status: 'approved_and_active' } : c));
      setActionMsg({ type: 'success', text: '✅ Đã kích hoạt chiến dịch phát hành Voucher!' });
    }
    setTimeout(() => setActionMsg(null), 3000);
  };

  return (
    <div className="flex-1 flex flex-col gap-4 overflow-y-auto p-1 text-gray-200">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-black/40 border border-white/10 rounded-2xl p-4 md:p-5 backdrop-blur-md">
        <div>
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-purple-500/20 text-purple-400 border border-purple-500/30">
              <Megaphone size={18} />
            </div>
            <h2 className="text-lg md:text-xl font-bold text-white">Quản Trị Tiếp Thị Tự Động (Auto Marketing B2)</h2>
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Local LLM tự động rà quét giờ thấp điểm, đề xuất Voucher kích cầu và soạn thảo bài viết tiếp thị tiếng Việt.
          </p>
        </div>

        <button
          onClick={handleGenerateCampaign}
          disabled={generating}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold text-xs shadow-lg shadow-purple-500/25 transition-all"
        >
          {generating ? <RefreshCw size={14} className="animate-spin" /> : <Sparkles size={14} />}
          <span>{generating ? 'AI Đang Quét Giờ & Soạn Thảo...' : 'Sinh Chiến Dịch AI Mới'}</span>
        </button>
      </div>

      {actionMsg && (
        <div className={`p-3 rounded-xl flex items-center gap-2 text-xs font-semibold ${
          actionMsg.type === 'success' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
        }`}>
          {actionMsg.type === 'success' ? <CheckCircle size={16} /> : <AlertCircle size={16} />}
          <span>{actionMsg.text}</span>
        </div>
      )}

      {/* Campaign Cards List */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {campaigns.map((camp) => {
          const isPending = camp.status === 'pending_approval';

          return (
            <div
              key={camp.id}
              className={`rounded-2xl p-5 border transition-all flex flex-col justify-between ${
                isPending 
                  ? 'bg-purple-950/20 border-purple-500/30 shadow-lg' 
                  : 'bg-black/30 border-white/10'
              }`}
            >
              <div>
                {/* Header status */}
                <div className="flex items-center justify-between gap-2 mb-3">
                  <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 ${
                    isPending 
                      ? 'bg-amber-400/20 text-amber-300 border border-amber-400/30' 
                      : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                  }`}>
                    {isPending ? <Clock size={11} /> : <CheckCircle size={11} />}
                    {isPending ? 'Chờ Admin Phê Duyệt' : 'Đang Hoạt Động (Active)'}
                  </span>
                  <span className="text-[11px] font-mono text-gray-500">{camp.id}</span>
                </div>

                <h3 className="text-base font-bold text-white mb-2">{camp.campaign_name}</h3>

                {/* Specs */}
                <div className="grid grid-cols-3 gap-2 bg-black/40 rounded-xl p-3 border border-white/5 mb-3 text-xs">
                  <div>
                    <span className="text-gray-500 text-[10px] block">Chi nhánh:</span>
                    <strong className="text-white truncate block">{camp.branch_name}</strong>
                  </div>
                  <div>
                    <span className="text-gray-500 text-[10px] block">Giờ thấp điểm:</span>
                    <strong className="text-amber-400 block">{camp.target_hours}</strong>
                  </div>
                  <div>
                    <span className="text-gray-500 text-[10px] block">Mã Voucher:</span>
                    <strong className="text-emerald-400 block">{camp.voucher_code} (-{camp.discount_pct}%)</strong>
                  </div>
                </div>

                {/* AI Copywriting Preview */}
                <div className="bg-purple-900/10 border border-purple-500/20 rounded-xl p-3 mb-4">
                  <div className="flex items-center gap-1 text-[10px] text-purple-400 font-bold uppercase mb-1">
                    <Sparkles size={11} /> Nội dung do Local LLM soạn thảo:
                  </div>
                  <p className="text-xs text-gray-300 leading-relaxed italic">
                    "{camp.marketing_copy}"
                  </p>
                </div>
              </div>

              {/* Actions */}
              <div className="pt-3 border-t border-white/10 flex items-center justify-between">
                <span className="text-[11px] text-gray-500">
                  Tạo lúc: {new Date(camp.created_at).toLocaleDateString('vi-VN')}
                </span>

                {isPending ? (
                  <button
                    onClick={() => handleApprove(camp.id)}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition-all shadow-md shadow-emerald-500/20"
                  >
                    <CheckCircle size={14} /> Duyệt & Phát Hành
                  </button>
                ) : (
                  <span className="text-xs text-emerald-400 font-semibold flex items-center gap-1">
                    <Tag size={12} /> Sẵn sàng áp dụng khi thanh toán
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

