import React, { useState, useEffect } from 'react';
import { X, CheckCircle, Shield, Gift, Sparkles, CheckCircle2, Loader2 } from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';
import { formatBookingDateTime } from '../utils/dateTime';
import { useTheme } from '../context/ThemeContext';

const parseBonusPerks = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((item) => String(item).trim()).filter(Boolean);
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
    } catch {
      // fallback split
    }
  }
  return str
    .split(/[,;|]/)
    .map((item) => item.trim())
    .filter(Boolean);
};

export default function CustomerQRModal({ booking, onClose }) {
  const { theme } = useTheme();
  const isLight = theme === 'light';

  const [qrToken, setQrToken] = useState(
    booking?.qr_checkin_token || booking?.qr_token || `QR_CHECKIN_${booking?.id || 101}`
  );
  const [bonusPerks, setBonusPerks] = useState(() =>
    parseBonusPerks(booking?.bonusPerks ?? booking?.bonus_perks_json)
  );
  const [appliedCampaignCode, setAppliedCampaignCode] = useState(
    booking?.appliedCampaignCode || booking?.applied_campaign_code || null
  );
  const [perksDelivered, setPerksDelivered] = useState(
    Boolean(booking?.perksDelivered ?? booking?.perks_delivered)
  );
  const [isUsed, setIsUsed] = useState(
    Boolean(booking?.is_used || booking?.checkin_status === 'checked_in')
  );
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!booking?.id) return;
    let active = true;

    const fetchRealQRAndPerks = async () => {
      setLoading(true);
      const token = localStorage.getItem('token');
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      let resolvedToken = null;
      let resolvedPerks = parseBonusPerks(booking?.bonusPerks ?? booking?.bonus_perks_json);
      let resolvedCampaign = booking?.appliedCampaignCode || booking?.applied_campaign_code || null;

      try {
        // 1. Gọi endpoint thật GET /api/check-ins/booking/:id (kèm Auth JWT nếu có)
        const res = await fetch(`${API_BASE_URL}/api/check-ins/booking/${booking.id}`, { headers });
        if (res.ok) {
          const payload = await res.json();
          const record = payload?.data || payload?.checkIn || {};

          resolvedToken =
            record?.qr_checkin_token ||
            payload?.token ||
            payload?.qr_checkin_token ||
            payload?.qr_token ||
            null;

          const fetchedPerks = parseBonusPerks(
            record?.bonusPerks ??
              record?.bonus_perks_json ??
              record?.booking_bonus_perks_json ??
              payload?.bonusPerks ??
              payload?.bonus_perks_json
          );
          if (fetchedPerks.length > 0) {
            resolvedPerks = fetchedPerks;
          }

          resolvedCampaign =
            record?.appliedCampaignCode ||
            record?.applied_campaign_code ||
            record?.booking_applied_campaign_code ||
            payload?.appliedCampaignCode ||
            payload?.applied_campaign_code ||
            resolvedCampaign;

          if (active) {
            if (resolvedToken) setQrToken(resolvedToken);
            setBonusPerks(resolvedPerks);
            setAppliedCampaignCode(resolvedCampaign);
            setPerksDelivered(Boolean(record?.perksDelivered ?? record?.perks_delivered));
            setIsUsed(
              Boolean(
                record?.is_used === 1 ||
                  record?.is_used === true ||
                  record?.status === 'checked_in'
              )
            );
          }
        }
      } catch (e) {
        console.error('[CustomerQRModal] Lỗi gọi /api/check-ins/booking/:id:', e);
      }

      // 2. Fallback nếu chưa lấy được token hoặc perks từ check-ins
      if (active && (!resolvedToken || resolvedPerks.length === 0)) {
        try {
          const [legacyRes, statusRes] = await Promise.all([
            !resolvedToken
              ? fetch(`${API_BASE_URL}/api/bookings/${booking.id}/checkin-qr`, { headers }).catch(() => null)
              : Promise.resolve(null),
            resolvedPerks.length === 0
              ? fetch(`${API_BASE_URL}/api/bookings/${booking.id}/payment-status`, { headers }).catch(() => null)
              : Promise.resolve(null),
          ]);

          if (legacyRes && legacyRes.ok) {
            const legacyData = await legacyRes.json();
            const fallbackTok = legacyData?.qr_token || legacyData?.token;
            if (fallbackTok && active) setQrToken(fallbackTok);
          }

          if (statusRes && statusRes.ok) {
            const statusData = await statusRes.json();
            const statusPerks = parseBonusPerks(statusData?.bonusPerks ?? statusData?.bonus_perks_json);
            if (statusPerks.length > 0 && active) setBonusPerks(statusPerks);
            if (statusData?.applied_campaign_code && active) {
              setAppliedCampaignCode((prev) => prev || statusData.applied_campaign_code);
            }
          }
        } catch {
          // Bỏ qua lỗi fallback
        }
      }

      if (active) setLoading(false);
    };

    fetchRealQRAndPerks();
    return () => {
      active = false;
    };
  }, [booking]);

  const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(qrToken)}&bgcolor=ffffff&color=0f1523&margin=2`;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div
        className={`border rounded-3xl w-full max-w-sm p-6 shadow-2xl relative text-center ${
          isLight ? 'bg-white border-slate-200' : 'bg-[#0f1523] border-white/15'
        }`}
        style={{ maxHeight: '92vh', overflowY: 'auto' }}
      >
        <button
          onClick={onClose}
          className={`absolute right-5 top-5 p-1 rounded-lg transition-colors ${
            isLight ? 'text-slate-500 hover:text-slate-900 hover:bg-slate-100' : 'text-gray-400 hover:text-white hover:bg-white/5'
          }`}
          aria-label="Đóng"
        >
          <X size={18} />
        </button>

        <div className="mb-4">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-500/30 text-emerald-400 text-[10px] font-bold uppercase tracking-wider mb-2">
            <Shield size={12} /> Vé Điện Tử • QR Check-in 1 Lần
          </div>
          <h3 className={`text-lg font-bold ${isLight ? 'text-slate-900' : 'text-white'}`}>
            Mã Điểm Danh Vào Sân
          </h3>
          <p className={`text-xs ${isLight ? 'text-slate-500' : 'text-gray-400'}`}>
            Xuất trình cho nhân viên tại cổng sân để quét điểm danh
          </p>
        </div>

        {/* QR Code Container */}
        <div className="bg-white p-4 rounded-2xl inline-block mx-auto shadow-2xl mb-3 border border-slate-200">
          {loading ? (
            <div className="w-44 h-44 flex flex-col items-center justify-center gap-2 text-emerald-600">
              <Loader2 size={28} className="animate-spin" />
              <span className="text-[11px] font-semibold">Đang tải mã QR...</span>
            </div>
          ) : (
            <img
              src={qrImageUrl}
              alt="Mã QR Check-in"
              className="w-44 h-44 mx-auto object-contain"
            />
          )}
        </div>

        {/* Campaign Bonus Perks Badge right below QR code */}
        {bonusPerks.length > 0 && (
          <div
            className="text-left p-3 rounded-2xl mb-3"
            style={{
              background: isLight
                ? 'linear-gradient(135deg, rgba(254, 243, 199, 0.9), rgba(209, 250, 229, 0.85))'
                : 'linear-gradient(135deg, rgba(245, 158, 11, 0.18), rgba(16, 185, 129, 0.16))',
              border: '1.5px solid rgba(245, 158, 11, 0.5)',
            }}
          >
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-extrabold"
                style={{ color: isLight ? '#92400e' : '#fcd34d' }}
              >
                <Gift size={13} color={isLight ? '#d97706' : '#fbbf24'} />
                🎁 Quyền lợi quà tặng chiến dịch (nhận khi Check-in tại sân)
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5 mb-1.5">
              {bonusPerks.map((perk) => (
                <span
                  key={perk}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold"
                  style={{
                    background: isLight ? '#ffffff' : 'rgba(15, 23, 42, 0.72)',
                    border: '1px solid rgba(245, 158, 11, 0.48)',
                    color: isLight ? '#78350f' : '#fef3c7',
                  }}
                >
                  <Sparkles size={10} color="#f59e0b" /> {perk}
                </span>
              ))}
            </div>

            <div className="flex items-center justify-between flex-wrap gap-1 text-[10px] font-bold">
              {appliedCampaignCode ? (
                <span style={{ color: isLight ? '#047857' : '#6ee7b7' }}>
                  Chiến dịch: {appliedCampaignCode}
                </span>
              ) : (
                <span />
              )}
              <span
                className="inline-flex items-center gap-1"
                style={{ color: perksDelivered ? '#10b981' : isLight ? '#b45309' : '#fde68a' }}
              >
                {perksDelivered ? (
                  <>
                    <CheckCircle2 size={11} /> Đã trao quà tại sân
                  </>
                ) : (
                  'Đưa mã QR cho nhân viên để nhận quà'
                )}
              </span>
            </div>
          </div>
        )}

        {/* Token string */}
        <div
          className={`p-2.5 rounded-xl border mb-3 ${
            isLight ? 'bg-slate-50 border-slate-200' : 'bg-slate-900 border-white/10'
          }`}
        >
          <span className={`text-[10px] block ${isLight ? 'text-slate-500' : 'text-gray-500'}`}>
            Mã Token kiểm tra:
          </span>
          <span className="text-xs font-mono font-bold text-emerald-500 select-all break-all">
            {qrToken}
          </span>
        </div>

        {/* Booking Specs */}
        <div
          className={`space-y-1.5 text-xs text-left p-3.5 rounded-xl border mb-4 ${
            isLight ? 'bg-slate-50 border-slate-200' : 'bg-black/40 border-white/5'
          }`}
        >
          <div className={`flex justify-between ${isLight ? 'text-slate-700' : 'text-gray-300'}`}>
            <span className={isLight ? 'text-slate-500' : 'text-gray-500'}>Sân thể thao:</span>
            <strong className={isLight ? 'text-slate-900' : 'text-white'}>
              {booking?.fieldName || booking?.field_name || 'Sân bóng số 1'}
            </strong>
          </div>
          {booking?.booking_code && (
            <div className={`flex justify-between ${isLight ? 'text-slate-700' : 'text-gray-300'}`}>
              <span className={isLight ? 'text-slate-500' : 'text-gray-500'}>Mã đơn:</span>
              <strong className="text-emerald-500">{booking.booking_code}</strong>
            </div>
          )}
          <div className={`flex justify-between ${isLight ? 'text-slate-700' : 'text-gray-300'}`}>
            <span className={isLight ? 'text-slate-500' : 'text-gray-500'}>Thời gian:</span>
            <strong className="text-emerald-500">
              {formatBookingDateTime(booking?.booking_date, booking?.start_time, booking?.end_time)}
            </strong>
          </div>
          <div className={`flex justify-between ${isLight ? 'text-slate-700' : 'text-gray-300'}`}>
            <span className={isLight ? 'text-slate-500' : 'text-gray-500'}>Trạng thái vé:</span>
            {isUsed ? (
              <span className="text-amber-500 font-bold flex items-center gap-1">
                <CheckCircle size={12} /> Đã Check-in (Đã sử dụng)
              </span>
            ) : (
              <span className="text-emerald-500 font-bold flex items-center gap-1">
                <CheckCircle size={12} /> Hợp lệ (Chưa sử dụng)
              </span>
            )}
          </div>
        </div>

        <button
          onClick={onClose}
          className={`w-full py-2.5 rounded-xl font-bold text-xs transition-all border ${
            isLight
              ? 'bg-slate-900 hover:bg-slate-800 text-white border-slate-900'
              : 'bg-slate-800 hover:bg-slate-700 text-white border-white/10'
          }`}
        >
          Đóng Vé
        </button>
      </div>
    </div>
  );
}
