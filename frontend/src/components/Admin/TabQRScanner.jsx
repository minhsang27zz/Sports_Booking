import React, { useState } from 'react';
import { formatBookingDateTime, formatWallDateTime } from '../../utils/dateTime';
import {
  QrCode,
  CheckCircle2,
  XCircle,
  Camera,
  UserCheck,
  AlertTriangle,
  Gift,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Ticket,
  Clock,
  Phone,
  MapPin,
  Calendar,
  Tag,
  Loader2,
  RotateCcw,
  Crown,
  Trophy,
  Flame,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

function getStaffAuthToken() {
  let token = localStorage.getItem('token');
  if (!token) {
    try {
      const userStr = localStorage.getItem('user');
      if (userStr) {
        const userObj = JSON.parse(userStr);
        token = userObj?.token || userObj?.accessToken || '';
      }
    } catch {
      // ignore JSON parse error
    }
  }
  return token || '';
}

function parseBonusPerks(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  const str = String(raw).trim();
  if (!str) return [];
  try {
    const parsed = JSON.parse(str);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item).trim()).filter(Boolean);
    }
    if (typeof parsed === 'string' && parsed.trim()) {
      return [parsed.trim()];
    }
  } catch {
    return str
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function isVipEquipmentPerk(perkText) {
  const lower = String(perkText || '').toLowerCase();
  return (
    perkText.includes('👑') ||
    lower.includes('đặc quyền') ||
    lower.includes('hạng vàng') ||
    lower.includes('hạng pro') ||
    lower.includes('miễn phí mượn bóng') ||
    lower.includes('miễn phí mượn vợt') ||
    lower.includes('vip')
  );
}

function extractMessage(data, fallback) {
  if (!data) return fallback;
  if (Array.isArray(data.message) && data.message.length > 0) {
    return data.message.join('. ');
  }
  if (typeof data.message === 'string' && data.message.trim()) {
    return data.message.trim();
  }
  if (typeof data.error === 'string' && data.error.trim()) {
    return data.error.trim();
  }
  return fallback;
}

export default function TabQRScanner() {
  const [tokenInput, setTokenInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [deliveringPerks, setDeliveringPerks] = useState(false);
  const [deliverPerksError, setDeliverPerksError] = useState('');

  const handleScanSubmit = async (e) => {
    if (e) e.preventDefault();
    const cleanToken = tokenInput.trim().replace(/^SPORTY-CHECKIN:/i, '').trim();
    if (!cleanToken) return;

    setLoading(true);
    setScanResult(null);
    setDeliverPerksError('');

    const jwt = getStaffAuthToken();
    const headers = {
      'Content-Type': 'application/json',
      ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
    };

    try {
      const res = await fetch(`${API_BASE_URL}/api/check-ins/scan`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          token: cleanToken,
          qr_token: cleanToken,
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.ok && data?.success !== false) {
        const rawCheckIn = data?.checkInData || data?.data || {};
        const rawReward = data?.campaignReward || {};

        const bonusPerks = parseBonusPerks(
          rawReward.bonusPerks ??
            rawReward.bonus_perks ??
            rawReward.bonus_perks_json ??
            rawCheckIn.bonusPerks ??
            rawCheckIn.bonus_perks_json
        );
        const hasBonusPerks = Boolean(rawReward.hasBonusPerks) || bonusPerks.length > 0;

        const checkInData = {
          id: rawCheckIn.id ?? data?.id ?? null,
          bookingId: rawCheckIn.bookingId ?? rawCheckIn.booking_id ?? data?.booking?.id ?? null,
          bookingCode:
            rawCheckIn.bookingCode ??
            rawCheckIn.booking_code ??
            data?.booking?.booking_code ??
            '',
          customerName:
            rawCheckIn.customerName ??
            rawCheckIn.customer_name ??
            data?.booking?.customer_name ??
            data?.customer_name ??
            'Khách hàng',
          customerPhone:
            rawCheckIn.customerPhone ??
            rawCheckIn.customer_phone ??
            data?.booking?.customer_phone ??
            '',
          fieldName:
            rawCheckIn.fieldName ??
            rawCheckIn.field_name ??
            data?.booking?.field_name ??
            data?.booking?.court_name ??
            data?.court_name ??
            'Sân thể thao',
          branchName:
            rawCheckIn.branchName ??
            rawCheckIn.branch_name ??
            data?.booking?.branch_name ??
            'Hệ thống SPORTY',
          date: rawCheckIn.date ?? rawCheckIn.booking_date ?? '',
          time: rawCheckIn.time ?? data?.booking?.time_slot ?? data?.time_slot ?? '',
          checkInTime: rawCheckIn.checkInTime ?? rawCheckIn.checkin_time ?? null,
          staffId: rawCheckIn.staffId ?? rawCheckIn.staff_id ?? null,
          is_used: rawCheckIn.is_used ?? data?.is_used ?? 1,
        };

        const campaignReward = {
          hasBonusPerks,
          campaignCode:
            rawReward.campaignCode ??
            rawReward.campaign_code ??
            rawCheckIn.appliedCampaignCode ??
            rawCheckIn.applied_campaign_code ??
            null,
          campaignTitle: rawReward.campaignTitle ?? rawReward.campaign_title ?? null,
          voucherCode: rawReward.voucherCode ?? rawReward.voucher_code ?? null,
          bonusPerks,
          perksDelivered: Boolean(
            rawReward.perksDelivered ??
              rawReward.perks_delivered ??
              rawCheckIn.perksDelivered ??
              rawCheckIn.perks_delivered
          ),
          perksDeliveredAt:
            rawReward.perksDeliveredAt ??
            rawReward.perks_delivered_at ??
            rawCheckIn.perksDeliveredAt ??
            rawCheckIn.perks_delivered_at ??
            null,
          perksDeliveredBy:
            rawReward.perksDeliveredBy ??
            rawReward.perks_delivered_by ??
            rawCheckIn.perksDeliveredBy ??
            rawCheckIn.perks_delivered_by ??
            null,
          staffAlertMessage:
            rawReward.staffAlertMessage ??
            (hasBonusPerks
              ? `🎁 KHÁCH THUỘC CHIẾN DỊCH ƯU ĐÃI: Vui lòng phát quà tặng kèm [${bonusPerks.join(', ')}]!`
              : null),
        };

        const challengeRaw =
          data?.challenge_reward ||
          data?.challengeReward ||
          data?.monthlyChallenge ||
          data?.monthly_challenge ||
          data?.challenge ||
          {};
        const monthlyCheckins = Number(
          data?.monthly_checkins ??
            data?.monthlyCheckins ??
            challengeRaw?.monthly_checkins ??
            challengeRaw?.completed_checkins ??
            challengeRaw?.completedCheckins ??
            rawCheckIn?.monthly_checkins ??
            rawCheckIn?.monthlyCheckins ??
            0
        );
        const challengeCompleted =
          Boolean(
            data?.challenge_completed ??
              data?.challengeCompleted ??
              challengeRaw?.challenge_completed ??
              challengeRaw?.completed ??
              rawCheckIn?.challenge_completed
          ) || monthlyCheckins >= 5;
        const challengeRewardVoucher =
          data?.challenge_reward_voucher ??
          data?.challengeRewardVoucher ??
          challengeRaw?.reward_voucher_code ??
          challengeRaw?.rewardVoucherCode ??
          null;
        const challengeBonusText =
          data?.challenge_bonus_perk ??
          challengeRaw?.bonus_perk_text ??
          challengeRaw?.bonusPerkText ??
          null;

        const vipPerks = bonusPerks.filter(isVipEquipmentPerk);

        setScanResult({
          type: 'success',
          title: '✅ ĐIỂM DANH CHECK-IN THÀNH CÔNG!',
          message:
            extractMessage(
              data,
              'Điểm danh vào sân thành công! Chúc quý khách có trận đấu tuyệt vời.'
            ),
          checkInData,
          campaignReward,
          vipPerks,
          challengeInfo: {
            completed: challengeCompleted,
            monthlyCheckins: Number.isFinite(monthlyCheckins) ? monthlyCheckins : 0,
            rewardVoucherCode: challengeRewardVoucher,
            bonusPerkText: challengeBonusText,
          },
        });
      } else {
        const backendMsg = extractMessage(
          data,
          'Mã QR điểm danh không hợp lệ hoặc không thể xác thực.'
        );
        const lowerMsg = backendMsg.toLowerCase();
        const isRepeatUsed =
          res.status === 400 &&
          (Boolean(data?.is_used) ||
            Boolean(data?.isUsed) ||
            lowerMsg.includes('đã được quét') ||
            lowerMsg.includes('tái sử dụng') ||
            lowerMsg.includes('đã được sử dụng') ||
            lowerMsg.includes('đã từng được dùng'));

        let title = '❌ XÁC THỰC MÃ QR THẤT BẠI!';
        let errorBadge = `HTTP ${res.status}`;
        let guidance =
          'Từ chối cho vào sân và yêu cầu khách kiểm tra lại mã vé hoặc liên hệ quản trị viên.';

        if (isRepeatUsed) {
          title = '❌ CẢNH BÁO GIAN LẬN: MÃ QR ĐÃ ĐƯỢC SỬ DỤNG!';
          errorBadge = 'CHỐNG GIAN LẬN 1-LẦN • is_used = 1';
          guidance =
            'MÃ QR CHỈ CÓ HIỆU LỰC 1 LẦN DUY NHẤT. Từ chối cho vào sân và báo quản lý chi nhánh kiểm tra lịch sử check-in!';
        } else if (res.status === 401) {
          title = '❌ CHƯA XÁC THỰC NHÂN VIÊN / QUẢN TRỊ (HTTP 401)';
          errorBadge = 'UNAUTHORIZED • THIẾU HOẶC HẾT HẠN JWT';
          guidance =
            'Vui lòng đăng nhập lại bằng tài khoản Nhân viên (Role 2) hoặc Quản trị viên (Role 1) để thực hiện quét check-in.';
        } else if (res.status === 403) {
          title = '❌ KHÔNG CÓ QUYỀN QUÉT CHECK-IN (HTTP 403)';
          errorBadge = 'FORBIDDEN • YÊU CẦU QUYỀN STAFF / ADMIN';
          guidance =
            'Tài khoản hiện tại không có quyền thực hiện nghiệp vụ điểm danh Check-in tại cổng sân.';
        } else if (res.status === 404) {
          title = '❌ MÃ QR KHÔNG TỒN TẠI TRONG HỆ THỐNG (HTTP 404)';
          errorBadge = 'NOT FOUND • MÃ VÉ KHÔNG HỢP LỆ';
          guidance =
            'Không tìm thấy mã QR này trên Booking Service. Yêu cầu khách xuất trình đúng mã vé điện tử từ SPORTY.';
        }

        setScanResult({
          type: 'error',
          statusCode: res.status,
          isAntiFraud: isRepeatUsed,
          errorBadge,
          title,
          message: backendMsg,
          guidance,
        });
      }
    } catch (err) {
      setScanResult({
        type: 'error',
        statusCode: 0,
        isAntiFraud: false,
        errorBadge: 'LỖI MẠNG / DỊCH VỤ KHÔNG PHẢN HỒI',
        title: '❌ KHÔNG THỂ KẾT NỐI MÁY CHỦ CHECK-IN!',
        message:
          'Không thể gửi yêu cầu xác thực mã QR đến API Gateway / Booking Service. Hệ thống tuyệt đối không cho qua cổng khi chưa xác thực thật.',
        guidance: err?.message
          ? `Chi tiết kỹ thuật: ${err.message}. Vui lòng kiểm tra kết nối mạng và thử quét lại.`
          : 'Vui lòng kiểm tra kết nối mạng và trạng thái dịch vụ trước khi cho khách vào sân.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmDeliverPerks = async () => {
    const checkInId = scanResult?.checkInData?.id;
    if (!checkInId || deliveringPerks) return;

    setDeliveringPerks(true);
    setDeliverPerksError('');

    const jwt = getStaffAuthToken();
    const headers = {
      'Content-Type': 'application/json',
      ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
    };

    try {
      const res = await fetch(`${API_BASE_URL}/api/check-ins/${checkInId}/deliver-perks`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          notes: 'Nhân viên xác nhận đã bàn giao quà tặng chiến dịch tại cổng check-in',
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setDeliverPerksError(
          extractMessage(
            data,
            `Không thể xác nhận bàn giao quà (HTTP ${res.status}). Vui lòng kiểm tra quyền đăng nhập.`
          )
        );
        return;
      }

      const updatedReward = data?.campaignReward || {};
      const nextBonusPerks = parseBonusPerks(
        updatedReward.bonusPerks ?? data?.bonusPerks ?? scanResult?.campaignReward?.bonusPerks
      );

      setScanResult((prev) => {
        if (!prev || prev.type !== 'success') return prev;
        const deliveredAt =
          updatedReward.perksDeliveredAt ||
          data?.perksDeliveredAt ||
          null;
        const deliveredBy =
          updatedReward.perksDeliveredBy || data?.perksDeliveredBy || 'Nhân viên';

        return {
          ...prev,
          checkInData: {
            ...prev.checkInData,
            perksDelivered: true,
            perksDeliveredAt: deliveredAt,
            perksDeliveredBy: deliveredBy,
          },
          campaignReward: {
            ...prev.campaignReward,
            ...updatedReward,
            hasBonusPerks:
              Boolean(updatedReward.hasBonusPerks) || nextBonusPerks.length > 0,
            bonusPerks: nextBonusPerks,
            perksDelivered: true,
            perksDeliveredAt: deliveredAt,
            perksDeliveredBy: deliveredBy,
          },
        };
      });
    } catch (err) {
      setDeliverPerksError(
        `Lỗi kết nối khi xác nhận bàn giao quà: ${err?.message || 'Vui lòng thử lại.'}`
      );
    } finally {
      setDeliveringPerks(false);
    }
  };

  const handleReset = () => {
    setTokenInput('');
    setScanResult(null);
    setDeliverPerksError('');
  };

  const hasStaffJwt = Boolean(getStaffAuthToken());
  const reward = scanResult?.type === 'success' ? scanResult.campaignReward : null;
  const hasCampaignPerks = Boolean(
    reward && (reward.hasBonusPerks || (Array.isArray(reward.bonusPerks) && reward.bonusPerks.length > 0))
  );
  const vipPerks = scanResult?.type === 'success' && Array.isArray(scanResult.vipPerks)
    ? scanResult.vipPerks
    : [];
  const challengeInfo = scanResult?.type === 'success' ? scanResult.challengeInfo : null;

  return (
    <div className="flex-1 flex flex-col gap-4 overflow-y-auto p-1 text-gray-200">
      {/* Header */}
      <div className="bg-black/40 border border-white/10 rounded-2xl p-4 md:p-5 backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-cyan-500/20 text-cyan-400 border border-cyan-500/30">
              <QrCode size={20} />
            </div>
            <div>
              <h2 className="text-lg md:text-xl font-bold text-white">
                Quét Mã QR Check-in Điểm Danh &amp; Phát Quà Chiến Dịch
              </h2>
              <p className="text-xs text-gray-400 mt-0.5">
                Xác thực bảo mật JWT Nhân viên/Quản trị • Vé QR dùng 1 lần duy nhất (
                <code className="text-cyan-300">is_used = 1</code>) • Tự động nhắc phát quà tặng kèm.
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold border ${
              hasStaffJwt
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                : 'bg-rose-500/15 border-rose-500/35 text-rose-300'
            }`}
          >
            {hasStaffJwt ? <ShieldCheck size={14} /> : <ShieldAlert size={14} />}
            {hasStaffJwt ? 'Đã xác thực JWT Staff/Admin' : 'Thiếu JWT đăng nhập'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {/* Scanner Input Area */}
        <div className="bg-black/30 border border-white/10 rounded-2xl p-6 flex flex-col justify-between gap-5">
          <div>
            <div className="flex items-center justify-between gap-2 mb-4">
              <div className="flex items-center gap-2 text-white font-bold text-sm">
                <Camera size={18} className="text-cyan-400" />
                <span>Nhập hoặc Quét Token Điểm Danh</span>
              </div>
              {(tokenInput || scanResult) && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 text-[11px] font-semibold border border-white/10 transition-colors"
                >
                  <RotateCcw size={12} /> Làm mới
                </button>
              )}
            </div>

            <form onSubmit={handleScanSubmit} className="space-y-4">
              <div>
                <label className="text-xs text-gray-300 font-semibold block mb-1.5">
                  Mã Token Check-in (Quét từ máy đọc QR hoặc nhập trực tiếp từ vé điện tử của khách):
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="VD: QR_BK2026... hoặc SPORTY-CHECKIN:QR_..."
                    autoComplete="off"
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-4 py-3 text-xs sm:text-sm text-white placeholder-gray-500 focus:outline-none focus:border-cyan-400 font-mono"
                  />
                </div>
                <p className="text-[11px] text-gray-500 mt-1.5">
                  Hệ thống tự động tách tiền tố <code className="text-gray-400">SPORTY-CHECKIN:</code> và kiểm tra trạng thái chống tái sử dụng trực tiếp trên Booking Service.
                </p>
              </div>

              <button
                type="submit"
                disabled={loading || !tokenInput.trim()}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-teal-500 hover:from-cyan-400 hover:to-teal-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-bold text-xs sm:text-sm shadow-lg shadow-cyan-500/20 transition-all flex items-center justify-center gap-2"
              >
                {loading ? <Loader2 size={16} className="animate-spin" /> : <UserCheck size={16} />}
                <span>
                  {loading ? 'Đang xác thực bảo mật...' : 'Kiểm Tra & Điểm Danh Vào Sân'}
                </span>
              </button>
            </form>
          </div>

          <div className="space-y-2 pt-4 border-t border-white/10 text-xs text-gray-400">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <span>Xác thực trực tiếp qua API Gateway &rarr; Booking Service (`POST /api/check-ins/scan`)</span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-amber-300/90">
              <Gift size={13} className="text-amber-400 shrink-0" />
              <span>Tự động hiển thị thẻ nhắc phát quà khi khách đặt sân áp dụng chiến dịch ưu đãi</span>
            </div>
          </div>
        </div>

        {/* Scan Result Feedback Card */}
        <div className="bg-black/30 border border-white/10 rounded-2xl p-6 flex flex-col justify-center items-center text-center min-h-[320px]">
          {!scanResult ? (
            <div className="text-gray-500 py-10">
              <QrCode size={48} className="mx-auto mb-3 opacity-40" />
              <h4 className="text-sm font-bold text-gray-400">Chưa có kết quả điểm danh</h4>
              <p className="text-xs text-gray-500 mt-1 max-w-xs mx-auto">
                Nhập hoặc quét mã QR của khách hàng để xác thực 1 lần và kiểm tra quà tặng kèm chiến dịch.
              </p>
            </div>
          ) : scanResult.type === 'success' ? (
            <div className="w-full bg-emerald-950/45 border-2 border-emerald-500/80 rounded-2xl p-5 text-left shadow-2xl shadow-emerald-950 space-y-4">
              {/* Success Header */}
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2 text-emerald-300 font-extrabold text-sm sm:text-base">
                  <CheckCircle2 size={22} className="text-emerald-400 shrink-0" />
                  <span>{scanResult.title}</span>
                </div>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-[10px] font-mono font-bold">
                  is_used = {scanResult.checkInData.is_used ?? 1}
                </span>
              </div>

              {/* GOLDEN VIP EQUIPMENT PERK CALLOUT BANNER (Phase 4) */}
              {vipPerks.length > 0 && (
                <div className="rounded-2xl p-4 border-2 border-yellow-400/95 bg-gradient-to-r from-yellow-500/25 via-amber-500/20 to-orange-500/20 shadow-[0_0_28px_rgba(250,204,21,0.35)] space-y-2">
                  <div className="flex items-start gap-3">
                    <div className="p-2.5 rounded-xl bg-yellow-400/30 border border-yellow-300/70 text-yellow-200 shrink-0 shadow-lg">
                      <Crown size={24} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-yellow-400 text-slate-950 text-[10px] font-black uppercase tracking-wider">
                        <Crown size={11} /> ĐẶC QUYỀN HẠNG VÀNG / PRO — PHÁT NGAY TẠI QUẦY
                      </div>
                      <div className="text-xs sm:text-sm font-extrabold text-yellow-100 leading-snug">
                        {vipPerks.join(' • ')}
                      </div>
                      <p className="text-[11px] text-amber-100/90">
                        Nhân viên quầy vui lòng chủ động bàn giao bóng / vợt tiêu chuẩn miễn phí cho khách hàng VIP ngay khi điểm danh!
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* 5/5 MONTHLY CHECK-IN CHALLENGE CELEBRATION BANNER (Phase 4) */}
              {challengeInfo?.completed && (
                <div className="rounded-2xl p-4 border-2 border-cyan-400/90 bg-gradient-to-r from-cyan-500/25 via-emerald-500/20 to-indigo-500/25 shadow-[0_0_28px_rgba(6,182,212,0.3)] space-y-2">
                  <div className="flex items-start gap-3">
                    <div className="p-2.5 rounded-xl bg-cyan-400/25 border border-cyan-300/65 text-cyan-200 shrink-0 animate-bounce">
                      <Trophy size={24} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-cyan-400 text-slate-950 text-[10px] font-black uppercase tracking-wider">
                        <Flame size={11} /> HOÀN THÀNH THỬ THÁCH CHECK-IN 5/5 THÁNG NÀY!
                      </div>
                      <div className="text-xs sm:text-sm font-extrabold text-white leading-snug">
                        🎉 Chúc mừng khách đã hoàn thành {Math.max(5, challengeInfo.monthlyCheckins)}/5 buổi check-in tháng và vừa mở khóa phần thưởng 5/5!
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
                        {challengeInfo.rewardVoucherCode && (
                          <span className="px-2.5 py-0.5 rounded-lg bg-black/55 border border-emerald-400/55 font-mono font-black text-emerald-300">
                            🎟️ Mã thưởng 15%: {challengeInfo.rewardVoucherCode}
                          </span>
                        )}
                        <span className="text-cyan-100 font-semibold">
                          {challengeInfo.bonusPerkText ||
                            '🥤 Quà Thử Thách 5/5: Voucher -15% + Miễn phí 1 chai nước thể thao cho buổi đặt tiếp theo (đã gửi vào Ví khách)!'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* THẺ NHẮC PHÁT QUÀ CHIẾN DỊCH (Prominent Campaign Perks Alert Card) */}
              {hasCampaignPerks && (
                <div className="rounded-2xl p-4 border-2 border-amber-400/90 bg-gradient-to-br from-amber-500/25 via-emerald-950/85 to-emerald-900/60 shadow-[0_0_30px_rgba(251,191,36,0.28)] space-y-3">
                  <div className="flex items-start gap-3">
                    <div className="p-2.5 rounded-xl bg-amber-400/25 border border-amber-300/60 text-amber-300 shadow-lg shadow-amber-500/20 shrink-0">
                      <Gift size={26} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-amber-400/25 border border-amber-300/50 text-amber-200 text-[10px] font-extrabold uppercase tracking-wide mb-1">
                        <Sparkles size={11} /> Thẻ Nhắc Phát Quà Chiến Dịch
                      </div>
                      <h4 className="text-xs sm:text-sm font-extrabold text-amber-200 leading-snug">
                        🎁 VUI LÒNG PHÁT QUÀ TẶNG KÈM CHO KHÁCH: {reward.bonusPerks.join(', ')}
                      </h4>
                      {reward.staffAlertMessage && (
                        <p className="text-[11.5px] text-emerald-100/95 mt-1 leading-relaxed font-medium">
                          {reward.staffAlertMessage}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Campaign & Voucher Metadata */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-black/40 rounded-xl p-3 border border-amber-400/25 text-[11px]">
                    {reward.campaignTitle && (
                      <div className="sm:col-span-2 flex items-start justify-between gap-2">
                        <span className="text-amber-200/80 shrink-0">Chiến dịch:</span>
                        <strong className="text-white font-bold text-right">
                          {reward.campaignTitle}
                        </strong>
                      </div>
                    )}
                    {reward.campaignCode && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-gray-400 inline-flex items-center gap-1">
                          <Tag size={11} className="text-amber-300" /> Mã chiến dịch:
                        </span>
                        <span className="font-mono font-bold text-amber-300">
                          {reward.campaignCode}
                        </span>
                      </div>
                    )}
                    {reward.voucherCode && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-gray-400 inline-flex items-center gap-1">
                          <Ticket size={11} className="text-emerald-300" /> Voucher:
                        </span>
                        <span className="font-mono font-bold text-emerald-300">
                          {reward.voucherCode}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Bonus Perk Pills */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {reward.bonusPerks.map((perk, idx) => {
                      const isVip = isVipEquipmentPerk(perk);
                      return (
                        <span
                          key={`${perk}-${idx}`}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold shadow-sm border ${
                            isVip
                              ? 'bg-yellow-400/25 border-yellow-300/75 text-yellow-100'
                              : 'bg-emerald-500/25 border-emerald-400/50 text-emerald-100'
                          }`}
                        >
                          {isVip ? (
                            <Crown size={12} className="text-yellow-300 shrink-0" />
                          ) : (
                            <Gift size={12} className="text-amber-300 shrink-0" />
                          )}
                          {perk}
                        </span>
                      );
                    })}
                  </div>

                  {/* Perks Delivery Status / 1-Click Confirm Button */}
                  <div className="pt-2 border-t border-amber-300/25">
                    {reward.perksDelivered ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-500/20 border border-emerald-400/45 text-emerald-200 text-xs">
                        <span className="font-extrabold inline-flex items-center gap-1.5">
                          <CheckCircle2 size={15} className="text-emerald-300 shrink-0" />
                          ✅ Đã xác nhận bàn giao quà
                        </span>
                        <span className="text-[11px] text-emerald-100/90 font-mono">
                          {reward.perksDeliveredBy ? `Bởi: ${reward.perksDeliveredBy}` : ''}
                          {reward.perksDeliveredBy && reward.perksDeliveredAt ? ' • ' : ''}
                          {formatWallDateTime(reward.perksDeliveredAt)}
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={handleConfirmDeliverPerks}
                          disabled={deliveringPerks || !scanResult.checkInData.id}
                          className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-amber-400 to-emerald-400 hover:from-amber-300 hover:to-emerald-300 disabled:opacity-50 text-slate-950 font-extrabold text-xs shadow-lg shadow-amber-500/20 transition-all flex items-center justify-center gap-2"
                        >
                          {deliveringPerks ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : (
                            <Gift size={15} />
                          )}
                          <span>
                            {deliveringPerks
                              ? 'Đang ghi nhận bàn giao quà...'
                              : 'Xác nhận đã phát quà tặng cho khách (1-Click)'}
                          </span>
                        </button>
                        {deliverPerksError && (
                          <p className="text-[11px] text-rose-300 bg-rose-950/60 border border-rose-500/40 rounded-lg px-2.5 py-1.5">
                            {deliverPerksError}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Booking & Check-in Details */}
              <div className="space-y-2 text-xs bg-black/50 p-3.5 rounded-xl border border-white/10">
                {(scanResult.checkInData.bookingCode || scanResult.checkInData.bookingId) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-gray-400">Mã đơn đặt sân:</span>
                    <strong className="text-cyan-300 font-mono font-bold">
                      {scanResult.checkInData.bookingCode || `#${scanResult.checkInData.bookingId}`}
                      {scanResult.checkInData.bookingId && scanResult.checkInData.bookingCode
                        ? ` (#${scanResult.checkInData.bookingId})`
                        : ''}
                    </strong>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <span className="text-gray-400">Khách hàng:</span>
                  <strong className="text-white font-semibold text-right">
                    {scanResult.checkInData.customerName}
                  </strong>
                </div>
                {scanResult.checkInData.customerPhone && (
                  <div className="flex justify-between gap-2">
                    <span className="text-gray-400 inline-flex items-center gap-1">
                      <Phone size={12} /> Điện thoại:
                    </span>
                    <span className="text-gray-200 font-mono">
                      {scanResult.checkInData.customerPhone}
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <span className="text-gray-400 inline-flex items-center gap-1">
                    <MapPin size={12} /> Sân &amp; Cơ sở:
                  </span>
                  <strong className="text-emerald-400 font-semibold text-right">
                    {scanResult.checkInData.fieldName}
                    {scanResult.checkInData.branchName
                      ? ` • ${scanResult.checkInData.branchName}`
                      : ''}
                  </strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-gray-400 inline-flex items-center gap-1">
                    <Calendar size={12} /> Lịch thi đấu:
                  </span>
                  <strong className="text-white font-semibold text-right">
                    {formatBookingDateTime(scanResult.checkInData.date, scanResult.checkInData.time)}
                  </strong>
                </div>
                <div className="flex justify-between gap-2 pt-2 border-t border-white/10">
                  <span className="text-gray-500 inline-flex items-center gap-1">
                    <Clock size={12} /> Thời điểm điểm danh:
                  </span>
                  <span className="text-gray-300 font-mono text-right">
                    {formatWallDateTime(scanResult.checkInData.checkInTime)}
                  </span>
                </div>
                {challengeInfo && challengeInfo.monthlyCheckins > 0 && (
                  <div className="flex justify-between gap-2 pt-1.5 border-t border-white/10">
                    <span className="text-cyan-300 inline-flex items-center gap-1 font-semibold">
                      <Flame size={12} className="text-amber-400" /> Thử thách Check-in Tháng:
                    </span>
                    <strong className="text-cyan-200 font-mono font-bold">
                      {challengeInfo.monthlyCheckins}/5 buổi
                      {challengeInfo.completed ? ' (Đã hoàn thành!)' : ''}
                    </strong>
                  </div>
                )}
                {scanResult.checkInData.staffId !== null &&
                  scanResult.checkInData.staffId !== undefined && (
                    <div className="flex justify-between gap-2">
                      <span className="text-gray-500">Mã nhân viên quét:</span>
                      <span className="text-gray-300 font-mono">
                        Staff #{scanResult.checkInData.staffId}
                      </span>
                    </div>
                  )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-[11px] border border-emerald-500/30">
                  🎉 Bàn giao sân cho khách vào thi đấu
                </span>
                <button
                  type="button"
                  onClick={handleReset}
                  className="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-semibold transition-colors"
                >
                  Quét mã tiếp theo
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`w-full rounded-2xl p-5 text-left shadow-2xl space-y-3.5 ${
                scanResult.isAntiFraud
                  ? 'bg-rose-950/65 border-2 border-rose-500 shadow-rose-950/90'
                  : 'bg-rose-950/45 border-2 border-rose-500/80 shadow-rose-950'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500/25 border border-rose-400/50 text-rose-200 text-[10px] font-extrabold uppercase tracking-wide">
                  <ShieldAlert size={13} className="text-rose-300 shrink-0" />
                  {scanResult.errorBadge}
                </span>
                {scanResult.statusCode > 0 && (
                  <span className="text-[10px] font-mono text-rose-300/80">
                    HTTP {scanResult.statusCode}
                  </span>
                )}
              </div>

              <div className="flex items-start gap-2.5 text-rose-300 font-extrabold text-sm sm:text-base">
                <XCircle size={22} className="text-rose-400 shrink-0 mt-0.5" />
                <span>{scanResult.title}</span>
              </div>

              <div className="p-3.5 bg-black/55 rounded-xl border border-rose-500/40 text-xs sm:text-[13px] text-rose-100 font-semibold leading-relaxed">
                {scanResult.message}
              </div>

              <div className="p-3 bg-rose-500/10 rounded-xl border border-rose-500/30 text-[11px] text-rose-200/95 flex items-start gap-2">
                <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-300" />
                <span>{scanResult.guidance}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
