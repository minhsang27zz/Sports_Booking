import React, { useState, useEffect } from 'react';
import {
  Newspaper,
  RefreshCw,
  Users,
  Loader2,
  CheckCircle2,
  ShieldCheck,
  Clock,
  Sparkles,
  X,
  Film,
} from 'lucide-react';
import AdminSportsNewsPanel from '../../../components/Admin/AdminSportsNewsPanel';
import MarketingLeadsPanel from './MarketingLeadsPanel';
import HeroVideoManagerPanel from './HeroVideoManagerPanel';
import type { CatalogBranchLite } from './types';
import type { WinbackCycleSummary } from './IdeaComposerPanel';

export type AutomationInnerTab = 'news' | 'hero-video' | 'winback' | 'leads';

interface AutomationHubPanelProps {
  branches?: CatalogBranchLite[];
  initialInnerTab?: AutomationInnerTab;
  newLeadsCount: number;
  onNewLeadsCountChange: (count: number) => void;
  onRunWinbackCycle: () => Promise<void>;
  runningWinback: boolean;
  winbackResult: WinbackCycleSummary | null;
  onClearWinbackResult: () => void;
  onJumpToStudioCampaign: (campaignCode: string) => void;
  onToast: (type: 'success' | 'error' | 'info', message: string) => void;
}

const INNER_TAB_INFO: Record<
  AutomationInnerTab,
  { title: string; subtitle: string; icon: React.ReactNode }
> = {
  news: {
    title: 'Tin Thể Thao AI Tự Động',
    subtitle:
      'Hệ thống tự động gom tin thể thao uy tín mỗi ngày, chặn tin rác cá độ, tóm tắt 30 giây và dọn tin cũ lên trang chủ SPORTY.',
    icon: <Newspaper size={16} className="text-teal-300 shrink-0" />,
  },
  'hero-video': {
    title: 'Kho Video Nền Trang Chủ & Chiến Dịch',
    subtitle:
      'Cấu hình 1 Video nền mặc định cho Trang chủ và quản lý tập trung toàn bộ video nền đang chạy cho các chiến dịch (tối đa 300MB/tệp).',
    icon: <Film size={16} className="text-amber-300 shrink-0" />,
  },
  winback: {
    title: 'Mời Khách Cũ Quay Lại (Tự Động)',
    subtitle:
      'Tự động tìm những khách đã hơn 14 ngày chưa đặt sân và gửi tặng mã ưu đãi mời quay lại — không cần làm thủ công.',
    icon: <RefreshCw size={16} className="text-cyan-300 shrink-0" />,
  },
  leads: {
    title: 'Khách Hàng Để Lại Số Điện Thoại',
    subtitle:
      'Tập trung toàn bộ khách quan tâm đã đăng ký nhận ưu đãi từ Popup Website, thông báo Giải đấu và biểu mẫu sự kiện.',
    icon: <Users size={16} className="text-emerald-300 shrink-0" />,
  },
};

export default function AutomationHubPanel({
  branches = [],
  initialInnerTab = 'news',
  newLeadsCount,
  onNewLeadsCountChange,
  onRunWinbackCycle,
  runningWinback,
  winbackResult,
  onClearWinbackResult,
  onJumpToStudioCampaign,
  onToast,
}: AutomationHubPanelProps) {
  const [innerTab, setInnerTab] = useState<AutomationInnerTab>(initialInnerTab);

  useEffect(() => {
    setInnerTab(initialInnerTab);
  }, [initialInnerTab]);

  const safeInnerTab: AutomationInnerTab =
    innerTab in INNER_TAB_INFO ? innerTab : 'hero-video';
  const activeInfo = INNER_TAB_INFO[safeInnerTab];

  return (
    <div className="space-y-4">
      {/* Clean 3-Subtab Selector Bar + 1-Line Contextual Description */}
      <div className="bg-[#0f172a]/85 backdrop-blur-md border border-slate-800/90 rounded-2xl p-3 sm:p-4 shadow-xl space-y-3">
        <div
          role="tablist"
          aria-label="Công cụ tự động hóa và chăm sóc khách hàng"
          className="flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={innerTab === 'news'}
            onClick={() => setInnerTab('news')}
            className={`flex-1 min-w-[180px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-[13px] font-extrabold border transition-all cursor-pointer ${
              innerTab === 'news'
                ? 'bg-teal-500/20 border-teal-400/60 text-teal-100 shadow-[0_0_16px_rgba(20,184,166,0.2)]'
                : 'bg-[#090d16]/75 border-slate-800 text-[#94a3b8] hover:text-white hover:border-slate-700'
            }`}
          >
            <Newspaper size={15} className={innerTab === 'news' ? 'text-teal-300' : 'text-slate-400'} />
            <span>📰 Tin Thể Thao AI</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={innerTab === 'hero-video'}
            onClick={() => setInnerTab('hero-video')}
            className={`flex-1 min-w-[195px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-[13px] font-extrabold border transition-all cursor-pointer ${
              innerTab === 'hero-video'
                ? 'bg-amber-500/20 border-amber-400/60 text-amber-100 shadow-[0_0_16px_rgba(245,158,11,0.2)]'
                : 'bg-[#090d16]/75 border-slate-800 text-[#94a3b8] hover:text-white hover:border-slate-700'
            }`}
          >
            <Film size={15} className={innerTab === 'hero-video' ? 'text-amber-300' : 'text-slate-400'} />
            <span>🎬 Kho Video Nền</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={innerTab === 'winback'}
            onClick={() => setInnerTab('winback')}
            className={`flex-1 min-w-[200px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-[13px] font-extrabold border transition-all cursor-pointer ${
              innerTab === 'winback'
                ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-100 shadow-[0_0_16px_rgba(6,182,212,0.2)]'
                : 'bg-[#090d16]/75 border-slate-800 text-[#94a3b8] hover:text-white hover:border-slate-700'
            }`}
          >
            <RefreshCw size={15} className={innerTab === 'winback' ? 'text-cyan-300' : 'text-slate-400'} />
            <span>🔄 Mời khách cũ quay lại</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={innerTab === 'leads'}
            onClick={() => setInnerTab('leads')}
            className={`flex-1 min-w-[185px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-[13px] font-extrabold border transition-all cursor-pointer ${
              innerTab === 'leads'
                ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-100 shadow-[0_0_16px_rgba(16,185,129,0.2)]'
                : 'bg-[#090d16]/75 border-slate-800 text-[#94a3b8] hover:text-white hover:border-slate-700'
            }`}
          >
            <Users size={15} className={innerTab === 'leads' ? 'text-emerald-300' : 'text-slate-400'} />
            <span>📋 Khách để lại SĐT</span>
            {newLeadsCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-amber-400 text-slate-950 font-mono text-[10.5px] font-black">
                {newLeadsCount}
              </span>
            )}
          </button>
        </div>

        {/* Clear 1-line description of selected tool */}
        <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[#090d16]/75 border border-slate-800/80 text-xs text-slate-300">
          {activeInfo.icon}
          <span className="leading-relaxed">
            <strong className="text-[#f8fafc]">{activeInfo.title}:</strong> {activeInfo.subtitle}
          </span>
        </div>
      </div>

      {/* INNER TAB 1: TIN THỂ THAO AI */}
      {safeInnerTab === 'news' && <AdminSportsNewsPanel onToast={onToast} />}

      {/* INNER TAB 2: VIDEO NỀN & TRAILER TRANG CHỦ */}
      {safeInnerTab === 'hero-video' && <HeroVideoManagerPanel onToast={onToast} />}

      {/* INNER TAB 3: MỜI KHÁCH CŨ QUAY LẠI (WIN-BACK >= 14 NGÀY) */}
      {safeInnerTab === 'winback' && (
        <section className="max-w-4xl mx-auto bg-[#0f172a]/85 backdrop-blur-md border border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xl space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800/80">
            <div className="space-y-1">
              <h2 className="text-base sm:text-lg font-extrabold text-[#f8fafc]">
                🔄 Tự động mời khách cũ quay lại đặt sân
              </h2>
              <p className="text-xs text-[#94a3b8] leading-relaxed">
                Quét danh sách khách đã từng đặt sân nhưng vắng mặt từ <strong className="text-cyan-300">14 ngày trở lên</strong> và tự động gửi tặng mã giảm giá vào Ví Ưu Đãi của họ.
              </p>
            </div>

            <button
              type="button"
              disabled={runningWinback}
              onClick={() => void onRunWinbackCycle()}
              className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 hover:from-emerald-400 hover:via-teal-300 hover:to-cyan-300 text-slate-950 font-black text-xs sm:text-sm shadow-[0_0_24px_rgba(16,185,129,0.35)] disabled:opacity-55 cursor-pointer shrink-0 transition-all"
            >
              {runningWinback ? (
                <>
                  <Loader2 size={16} className="animate-spin text-slate-950 shrink-0" />
                  <span className="text-slate-950">Đang quét &amp; gửi mã ưu đãi...</span>
                </>
              ) : (
                <>
                  <RefreshCw size={15} className="text-slate-950 shrink-0" />
                  <span className="text-slate-950">🔄 Chạy quét &amp; gửi ưu đãi ngay</span>
                </>
              )}
            </button>
          </div>

          {/* 3 Friendly Explanation Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="rounded-xl bg-[#090d16]/85 border border-slate-800 p-3.5 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-extrabold text-cyan-200">
                <Clock size={14} className="text-cyan-400 shrink-0" />
                <span>1. Chọn đúng khách vắng ≥ 14 ngày</span>
              </div>
              <p className="text-[11.5px] text-[#94a3b8] leading-relaxed">
                Chỉ lọc khách từng đặt sân thành công nhưng đã hơn 2 tuần chưa có lịch đặt mới.
              </p>
            </div>

            <div className="rounded-xl bg-[#090d16]/85 border border-slate-800 p-3.5 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-extrabold text-emerald-200">
                <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
                <span>2. Chống làm phiền 30 ngày</span>
              </div>
              <p className="text-[11.5px] text-[#94a3b8] leading-relaxed">
                Tự động bỏ qua khách vừa nhận ưu đãi trong 30 ngày gần nhất hoặc khách đã tắt nhận thông báo.
              </p>
            </div>

            <div className="rounded-xl bg-[#090d16]/85 border border-slate-800 p-3.5 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-extrabold text-amber-200">
                <Sparkles size={14} className="text-amber-400 shrink-0" />
                <span>3. Tặng thẳng vào Ví Ưu Đãi</span>
              </div>
              <p className="text-[11.5px] text-[#94a3b8] leading-relaxed">
                Khách mở ứng dụng SPORTY là thấy ngay mã khuyến mãi cá nhân và đặt lại sân ngay lập tức.
              </p>
            </div>
          </div>

          {/* KPI Result Panel */}
          {winbackResult ? (
            <div className="rounded-2xl bg-emerald-950/45 border border-emerald-500/45 p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-extrabold text-emerald-200">
                  <CheckCircle2 size={17} className="text-emerald-400 shrink-0" />
                  <span>Kết quả đợt quét &amp; gửi ưu đãi mời khách cũ vừa chạy</span>
                </div>
                <button
                  type="button"
                  onClick={onClearWinbackResult}
                  aria-label="Đóng kết quả"
                  className="p-1 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-center">
                <div className="rounded-xl bg-[#090d16]/90 border border-slate-800 px-3 py-2.5">
                  <div className="text-[11px] text-[#94a3b8]">Đã kiểm tra</div>
                  <div className="font-mono text-xl font-black text-white mt-1">
                    {winbackResult.scanned}
                  </div>
                </div>
                <div className="rounded-xl bg-[#090d16]/90 border border-cyan-500/35 px-3 py-2.5">
                  <div className="text-[11px] text-cyan-300">Đủ điều kiện</div>
                  <div className="font-mono text-xl font-black text-cyan-200 mt-1">
                    {winbackResult.eligible}
                  </div>
                </div>
                <div className="rounded-xl bg-[#090d16]/90 border border-emerald-500/45 px-3 py-2.5">
                  <div className="text-[11px] text-emerald-300">Đã gửi mã</div>
                  <div className="font-mono text-xl font-black text-emerald-300 mt-1">
                    {winbackResult.issued}
                  </div>
                </div>
                <div className="rounded-xl bg-[#090d16]/90 border border-amber-500/35 px-3 py-2.5">
                  <div className="text-[11px] text-amber-300">Mới nhận (&lt;30d)</div>
                  <div className="font-mono text-xl font-black text-amber-200 mt-1">
                    {winbackResult.skippedCooldown}
                  </div>
                </div>
                <div className="rounded-xl bg-[#090d16]/90 border border-rose-500/35 px-3 py-2.5 col-span-2 sm:col-span-1">
                  <div className="text-[11px] text-rose-300">Tắt nhận tin</div>
                  <div className="font-mono text-xl font-black text-rose-200 mt-1">
                    {winbackResult.skippedUnsubscribed}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-[#090d16]/65 border border-dashed border-slate-700/80 py-6 px-4 text-center text-xs text-[#94a3b8]">
              Bấm nút <strong className="text-emerald-300">🔄 Chạy quét &amp; gửi ưu đãi ngay</strong> ở trên để hệ thống kiểm tra danh sách khách ngủ đông và báo cáo kết quả tại đây.
            </div>
          )}
        </section>
      )}

      {/* INNER TAB 4: KHÁCH ĐỂ LẠI SĐT (LEADS CRM) */}
      {safeInnerTab === 'leads' && (
        <MarketingLeadsPanel
          branches={branches}
          onToast={onToast}
          onNewLeadsCountChange={onNewLeadsCountChange}
          onJumpToStudioCampaign={onJumpToStudioCampaign}
        />
      )}
    </div>
  );
}
