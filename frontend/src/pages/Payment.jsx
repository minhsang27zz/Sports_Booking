import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  MapPin,
  Clock,
  CheckCircle,
  XCircle,
  Loader2,
  Copy,
  AlertCircle,
  Tag,
  X,
  Lock,
  ShieldCheck,
  Gift,
  Info,
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';
import { formatDateOnly, formatTimeRange } from '../utils/dateTime';
import { subscribeBookingUpdates } from '../utils/pricingSocket';

const POLL_INTERVAL = 3000; // ms
const EXPIRE_SEC = 300; // 5 phút mặc định

function formatPaymentSlots(time, slots) {
  if (Array.isArray(slots) && slots.length) return slots.map(slot => formatTimeRange(slot)).join(', ');
  if (typeof time !== 'string') return '—';
  const withoutDate = time.replace(/\s+[-–—]\s+(?:\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{2,4})$/, '');
  return withoutDate.split(',').map(slot => formatTimeRange(slot)).join(', ');
}

const formatVND = (val) => `${Math.round(Number(val || 0)).toLocaleString('vi-VN')}đ`;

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

const getAuthHeaders = () => {
  const token = localStorage.getItem('token');
  return token ? { Authorization: `Bearer ${token}` } : {};
};

const Payment = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    fieldName,
    time,
    date,
    slots,
    totalHours: initTotalHours,
    slotDetails: initSlotDetails,
    price,
    address,
    bookingId,
    bookingCode: initCode,
    originalPrice: initOriginalPrice,
    baseTotalPrice: initBaseTotalPrice,
    discountAmount: initDiscountAmount,
    promoCode: initPromoCode,
    appliedVoucherCode: initAppliedVoucherCode,
    appliedCampaignCode: initAppliedCampaignCode,
    floorClamped: initFloorClamped,
    bonusPerks: initBonusPerks,
    holdToken: initHoldToken,
    lockToken: initLockToken,
    isPriceLocked: initIsPriceLocked,
    holdExpiresAt: initHoldExpiresAt,
    checkoutSource,
  } = location.state || {};

  // Parse price → số nguyên
  const parsedInitAmount = (() => {
    if (typeof price === 'number') return price;
    const raw = parseInt(String(price || '0').replace(/[^0-9]/g, ''), 10);
    return String(price || '').toLowerCase().includes('k') ? raw * 1000 : raw;
  })();

  const initialExpireSec = (() => {
    if (!initHoldExpiresAt) return EXPIRE_SEC;
    const diff = Math.floor((new Date(initHoldExpiresAt).getTime() - Date.now()) / 1000);
    if (Number.isFinite(diff)) return Math.max(0, diff);
    return EXPIRE_SEC;
  })();

  const [status, setStatus] = useState('waiting'); // waiting | paid | expired | cancelled
  const [qrData, setQrData] = useState(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [qrImageFailed, setQrImageFailed] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);
  const requestQrInProgress = useRef(false);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  const [error, setError] = useState(null);
  const [timeLeft, setTimeLeft] = useState(initialExpireSec);
  const [bookingCode, setCode] = useState(initCode || null);
  const [copied, setCopied] = useState(false);
  const [bookingDate, setBookingDate] = useState(date || null);
  const [slotDetails, setSlotDetails] = useState(initSlotDetails || []);
  const [totalHours, setTotalHours] = useState(initTotalHours || (initSlotDetails ? initSlotDetails.length : 1));
  const [isPriceLocked, setIsPriceLocked] = useState(
    Boolean(
      initIsPriceLocked ||
        initHoldToken ||
        initLockToken ||
        (Array.isArray(initSlotDetails) && initSlotDetails.some((s) => s.isDynamicPrice || s.isDiscounted || s.isPeak))
    )
  );
  const [baseTotalPrice, setBaseTotalPrice] = useState(
    initBaseTotalPrice !== undefined && initBaseTotalPrice !== null ? Number(initBaseTotalPrice) : 0
  );

  // State Quản lý Mã Giảm Giá / Voucher ngay tại màn hình Thanh Toán Giao Dịch
  const [originalPrice, setOriginalPrice] = useState(
    initOriginalPrice !== undefined && initOriginalPrice !== null ? Number(initOriginalPrice) : parsedInitAmount
  );
  const [discountAmount, setDiscountAmount] = useState(
    initDiscountAmount ? Number(initDiscountAmount) : 0
  );
  const resolvedInitPromo = initAppliedVoucherCode || initPromoCode || '';
  const [finalAmount, setFinalAmount] = useState(parsedInitAmount);
  const [appliedPromoCode, setAppliedPromoCode] = useState(resolvedInitPromo);
  const [appliedCampaignCode, setAppliedCampaignCode] = useState(initAppliedCampaignCode || '');
  const [floorClamped, setFloorClamped] = useState(Boolean(initFloorClamped));
  const [bonusPerks, setBonusPerks] = useState(() => parseBonusPerks(initBonusPerks));
  const [promoInput, setPromoInput] = useState(resolvedInitPromo);
  const [applyingPromo, setApplyingPromo] = useState(false);
  const [promoFeedback, setPromoFeedback] = useState(
    resolvedInitPromo && initDiscountAmount > 0
      ? {
          type: 'success',
          text: `Đã áp dụng mã ${resolvedInitPromo} (-${Number(initDiscountAmount).toLocaleString('vi-VN')}đ)`,
        }
      : null
  );

  const pollRef = useRef(null);
  const qrDataRef = useRef(qrData);
  qrDataRef.current = qrData;

  const refreshVietQR = useCallback(
    async () => {
      if (!bookingId || !online || requestQrInProgress.current) return;
      requestQrInProgress.current = true;
      setQrImageFailed(false);
      setQrLoading(true);
      setQrData(null);
      setError(null);
      try {
        const res = await fetch(`${API_BASE_URL}/api/payment/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({ bookingId }),
        });
        const data = await res.json();
        if (res.ok && data.success && data.qrUrl && data.bookingCode && data.accountNo && data.accountName) {
          setQrData(data);
          if (data.bookingCode) setCode(data.bookingCode);
          if (data.amount !== undefined && data.amount !== null) {
            setFinalAmount(Number(data.amount));
          }
        } else {
          setError(data.message || 'Không thể tạo mã QR.');
        }
      } catch {
        setError('Lỗi kết nối server khi tạo QR.');
      } finally {
        requestQrInProgress.current = false;
        setQrLoading(false);
      }
    },
    [bookingId, online]
  );

  // Đồng bộ dữ liệu khóa giá, sàn 60% & quà tặng từ Backend (GET /api/bookings/:id/payment-status)
  const syncPaymentStatus = useCallback(async () => {
    if (!bookingId) return null;
    try {
      const res = await fetch(`${API_BASE_URL}/api/bookings/${bookingId}/payment-status`, {
        headers: getAuthHeaders(),
      });
      const data = await res.json();
      if (!data.success) return null;

      if (data.booking_code) setCode(data.booking_code);
      if (data.original_price !== undefined && data.original_price !== null) {
        setOriginalPrice(Number(data.original_price));
      }
      const syncedDiscount =
        data.voucher_discount_amount !== undefined && data.voucher_discount_amount !== null
          ? Number(data.voucher_discount_amount)
          : data.discount_amount !== undefined && data.discount_amount !== null
          ? Number(data.discount_amount)
          : 0;
      setDiscountAmount(syncedDiscount);

      const syncedVoucher = data.applied_voucher_code || data.promo_code || '';
      if (data.applied_voucher_code !== undefined || data.promo_code !== undefined) {
        setAppliedPromoCode(syncedVoucher);
      }
      if (data.applied_campaign_code !== undefined) {
        setAppliedCampaignCode(data.applied_campaign_code || '');
      }
      if (data.floor_clamped !== undefined) {
        setFloorClamped(Boolean(data.floor_clamped));
      }
      const syncedPerks = parseBonusPerks(data.bonusPerks ?? data.bonus_perks_json);
      if (data.bonusPerks !== undefined || data.bonus_perks_json !== undefined) {
        setBonusPerks(syncedPerks);
      }

      const syncedTotal =
        data.total_price !== undefined && data.total_price !== null ? Number(data.total_price) : null;
      if (syncedTotal !== null) {
        setFinalAmount(syncedTotal);
        // Đảm bảo mã VietQR luôn khớp 100% đúng total_price đã khóa từ Backend
        if (
          data.payment_status === 'pending_payment' &&
          qrDataRef.current &&
          qrDataRef.current.amount !== undefined &&
          Math.round(Number(qrDataRef.current.amount)) !== Math.round(syncedTotal)
        ) {
          refreshVietQR();
        }
      }

      if (data.is_price_locked || data.isPriceLocked || data.lock_token || data.lockToken || data.hold_token || data.holdToken) {
        setIsPriceLocked(true);
      }
      if (data.base_total_price || data.baseTotalPrice) {
        setBaseTotalPrice(Number(data.base_total_price || data.baseTotalPrice));
      } else if (Array.isArray(data.slotBreakdown) && data.slotBreakdown.length > 0) {
        const computedBase = data.slotBreakdown.reduce((s, it) => s + Number(it.basePrice || 0), 0);
        if (computedBase > 0) setBaseTotalPrice(computedBase);
      }

      const breakdownList = Array.isArray(data.slotBreakdown) ? data.slotBreakdown : [];
      if (Array.isArray(data.items) && data.items.length > 0) {
        setSlotDetails((prev) => {
          return data.items.map((it) => {
            const st = String(it.startTime || '').slice(0, 5);
            const existing = Array.isArray(prev)
              ? prev.find((ex) => String(ex.slot || ex.startTime || '').slice(0, 5) === st)
              : null;
            const meta = breakdownList.find((b) => String(b.startTime || '').slice(0, 5) === st);
            const finalSlotP = Number(meta?.finalSlotPrice ?? it.price ?? existing?.price ?? 0);
            const dynSlotP = Number(
              it.dynamicEffectivePrice ?? meta?.dynamicEffectivePrice ?? existing?.dynamicEffectivePrice ?? finalSlotP
            );
            const baseSlotP =
              it.basePrice !== undefined
                ? Number(it.basePrice)
                : meta?.basePrice !== undefined
                ? Number(meta.basePrice)
                : existing?.basePrice !== undefined
                ? Number(existing.basePrice)
                : dynSlotP;

            return {
              ...(existing || {}),
              slot: st,
              startTime: st,
              endTime: it.endTime || meta?.endTime || existing?.endTime,
              label: it.label || existing?.label || `${st} - ${it.endTime || ''}`,
              price: finalSlotP,
              effectivePrice: finalSlotP,
              finalSlotPrice: finalSlotP,
              dynamicEffectivePrice: dynSlotP,
              basePrice: baseSlotP,
              floorClamped: Boolean(it.floorClamped ?? meta?.floorClamped ?? existing?.floorClamped),
              voucherApplied: Boolean(it.voucherApplied ?? meta?.voucherApplied ?? existing?.voucherApplied),
              voucherDiscountAmount: Number(
                it.voucherDiscountAmount ?? meta?.voucherDiscountAmount ?? existing?.voucherDiscountAmount ?? 0
              ),
              ineligibleReason: meta?.ineligibleReason || existing?.ineligibleReason || null,
              changePercent:
                it.changePercent !== undefined
                  ? Number(it.changePercent)
                  : existing?.changePercent !== undefined
                  ? Number(existing.changePercent)
                  : baseSlotP > 0
                  ? Math.round(((dynSlotP - baseSlotP) / baseSlotP) * 100)
                  : 0,
              isDynamicPrice: Boolean(it.isDynamicPrice ?? meta?.isDynamicPrice ?? dynSlotP !== baseSlotP),
              isDiscounted: dynSlotP < baseSlotP,
              isPeak: dynSlotP > baseSlotP,
            };
          });
        });
        setTotalHours(data.items.length);
      }
      if (data.booking_date) {
        setBookingDate((prev) => prev || data.booking_date);
      }

      if (data.payment_status === 'paid') {
        clearInterval(pollRef.current);
        setStatus('paid');
      } else if (['expired', 'cancelled'].includes(data.payment_status)) {
        clearInterval(pollRef.current);
        setStatus(data.payment_status);
      }

      return data;
    } catch {
      return null;
    }
  }, [bookingId, refreshVietQR]);

  // 1. Đồng bộ trạng thái khóa giá từ Backend trước -> tạo VietQR khớp 100% total_price
  useEffect(() => {
    if (!bookingId) {
      setError('Không tìm thấy thông tin đặt sân.');
      return;
    }
    let active = true;
    (async () => {
      const synced = await syncPaymentStatus();
      if (active && (!synced || synced.payment_status === 'pending_payment')) await refreshVietQR();
    })();
    return () => {
      active = false;
    };
  }, [bookingId, syncPaymentStatus, refreshVietQR]);

  // 2. Poll trạng thái booking mỗi 3s + lắng nghe Socket.IO payment:confirmed / booking:cancelled / booking:updated
  useEffect(() => {
    if (!bookingId || status !== 'waiting') return;
    pollRef.current = setInterval(syncPaymentStatus, POLL_INTERVAL);
    const unsubBooking = subscribeBookingUpdates(
      (payload) => {
        if (payload?.bookingId && Number(payload.bookingId) !== Number(bookingId)) return;
        syncPaymentStatus();
      },
      { events: ['payment:confirmed', 'booking:cancelled', 'booking:updated'] },
    );
    return () => {
      clearInterval(pollRef.current);
      unsubBooking();
    };
  }, [bookingId, status, syncPaymentStatus]);

  // 3. Countdown cho luồng đặt sân thông thường. Checkout chatbot theo trạng thái từ Booking Service.
  useEffect(() => {
    if (checkoutSource === 'chat') return;
    if (status !== 'waiting' || timeLeft <= 0) {
      if (timeLeft <= 0 && status === 'waiting') setStatus('expired');
      return;
    }
    const t = setTimeout(() => setTimeLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [timeLeft, status, checkoutSource]);

  // Áp dụng mã giảm giá trực tiếp tại trang Thanh toán giao dịch (tính trên tổng tiền hiệu lực đã khóa)
  const handleApplyPromo = async (codeOverride) => {
    const codeToUse = (codeOverride !== undefined ? codeOverride : promoInput).trim().toUpperCase();
    if (!codeToUse) {
      setPromoFeedback({ type: 'error', text: 'Vui lòng nhập hoặc chọn một mã giảm giá!' });
      return;
    }
    if (!bookingId) return;

    setApplyingPromo(true);
    setPromoFeedback(null);
    try {
      const res = await fetch(`${API_BASE_URL}/api/bookings/${bookingId}/apply-promotion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ code: codeToUse }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setPromoInput(data.promoCode);
        setAppliedPromoCode(data.promoCode);
        setAppliedCampaignCode(data.appliedCampaignCode || '');
        setOriginalPrice(Number(data.originalPrice));
        setDiscountAmount(Number(data.voucherDiscountAmount ?? data.discountAmount ?? 0));
        setFloorClamped(Boolean(data.floorClamped));
        setBonusPerks(parseBonusPerks(data.bonusPerks));
        setFinalAmount(Number(data.finalPrice));
        if (Array.isArray(data.slotBreakdown) && data.slotBreakdown.length > 0) {
          setSlotDetails(
            data.slotBreakdown.map((it) => ({
              slot: String(it.startTime || '').slice(0, 5),
              startTime: String(it.startTime || '').slice(0, 5),
              endTime: it.endTime,
              label: it.label || `${String(it.startTime || '').slice(0, 5)} - ${it.endTime || ''}`,
              price: Number(it.finalSlotPrice ?? it.effectivePrice ?? 0),
              effectivePrice: Number(it.finalSlotPrice ?? it.effectivePrice ?? 0),
              finalSlotPrice: Number(it.finalSlotPrice ?? it.effectivePrice ?? 0),
              dynamicEffectivePrice: Number(it.dynamicEffectivePrice ?? it.effectivePrice ?? 0),
              basePrice: Number(it.basePrice ?? it.effectivePrice ?? 0),
              floorClamped: Boolean(it.floorClamped),
              voucherApplied: Boolean(it.voucherApplied),
              voucherDiscountAmount: Number(it.voucherDiscountAmount || 0),
              ineligibleReason: it.ineligibleReason || null,
              changePercent: Number(it.changePercent || 0),
              isDynamicPrice: Boolean(it.isDynamicPrice),
              isDiscounted: Number(it.dynamicEffectivePrice ?? it.effectivePrice ?? 0) < Number(it.basePrice ?? 0),
              isPeak: Number(it.dynamicEffectivePrice ?? it.effectivePrice ?? 0) > Number(it.basePrice ?? 0),
            }))
          );
        }
        setPromoFeedback({
          type: 'success',
          text:
            data.message ||
            `Áp dụng mã ${data.promoCode} thành công! Đã giảm ${Number(data.discountAmount).toLocaleString('vi-VN')}đ`,
        });
        // Cập nhật lại mã VietQR theo đúng số tiền sau voucher từ Backend
        await refreshVietQR();
      } else {
        setPromoFeedback({
          type: 'error',
          text: data.message || `Không thể áp dụng mã "${codeToUse}"!`,
        });
      }
    } catch {
      setPromoFeedback({
        type: 'error',
        text: 'Lỗi kết nối khi kiểm tra mã giảm giá.',
      });
    } finally {
      setApplyingPromo(false);
    }
  };

  // Gỡ mã giảm giá khỏi đơn hàng
  const handleRemovePromo = async () => {
    if (!bookingId) return;
    setApplyingPromo(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/bookings/${bookingId}/remove-promotion`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setAppliedPromoCode('');
        setAppliedCampaignCode('');
        setPromoInput('');
        setOriginalPrice(Number(data.originalPrice));
        setDiscountAmount(0);
        setFloorClamped(false);
        setBonusPerks([]);
        setFinalAmount(Number(data.finalPrice));
        setPromoFeedback({
          type: 'info',
          text: 'Đã gỡ mã giảm giá, khôi phục tổng tiền đã khóa của đơn đặt sân.',
        });
        await refreshVietQR();
        await syncPaymentStatus();
      }
    } catch {
      setPromoFeedback({ type: 'error', text: 'Không thể gỡ mã giảm giá lúc này.' });
    } finally {
      setApplyingPromo(false);
    }
  };

  const handleCancel = async () => {
    if (!bookingId) return;
    try {
      const res = await fetch(API_BASE_URL + '/api/payment/cancel-booking/' + bookingId, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.message || 'Chưa thể hủy đơn. Vui lòng thử lại.');
        return;
      }
      clearInterval(pollRef.current);
      setStatus('cancelled');
    } catch {
      setError('Chưa kết nối được dịch vụ đặt sân để hủy đơn.');
    }
  };

  const handleCopy = () => {
    if (bookingCode) {
      navigator.clipboard.writeText(bookingCode).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      });
    }
  };

  const fmtCountdown = (s) =>
    `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;
  const progressPct = Math.min(100, Math.max(0, ((initialExpireSec - timeLeft) / Math.max(1, initialExpireSec)) * 100));
  const isUrgent = timeLeft < 60;
  const displayedAmount = Number(finalAmount || qrData?.amount || 0);
  const priceDisplay = formatVND(displayedAmount);
  const dynamicAdjustment = baseTotalPrice > 0 ? originalPrice - baseTotalPrice : 0;

  // ── Màn hình thành công ──
  if (status === 'paid')
    return (
      <div
        style={{
          minHeight: '100vh',
          paddingTop: '120px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div className="text-center px-4 auth-fade-in" style={{ maxWidth: 480 }}>
          <div
            className="mb-4 d-inline-flex p-4 rounded-circle"
            style={{ background: 'rgba(46,204,113,0.12)', border: '2px solid #2ecc71' }}
          >
            <CheckCircle size={64} color="#2ecc71" />
          </div>
          <h2 className="text-white fw-black mb-2" style={{ letterSpacing: '-1px' }}>
            THANH TOÁN THÀNH CÔNG! 🎉
          </h2>
          <p className="text-muted mb-1">
            Mã đặt sân: <span className="text-white fw-bold">{bookingCode}</span>
          </p>
          <p className="text-success fw-bold mb-1">Tổng thanh toán: {priceDisplay}</p>
          {appliedPromoCode && discountAmount > 0 && (
            <p className="text-success small fw-bold mb-1">
              Đã áp dụng Voucher {appliedPromoCode}: Tiết kiệm {formatVND(discountAmount)}
            </p>
          )}
          {bonusPerks.length > 0 && (
            <div
              className="my-3 px-3 py-2.5 rounded-3 d-inline-flex align-items-center justify-content-center gap-2 text-start"
              style={{
                background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.18), rgba(16, 185, 129, 0.16))',
                border: '1px solid rgba(251, 191, 36, 0.5)',
                color: '#fef3c7',
                fontSize: '0.82rem',
                fontWeight: 700,
              }}
            >
              <Gift size={16} color="#fbbf24" className="shrink-0" />
              <span>
                🎁 Quà tặng nhận khi Check-in tại sân: <strong style={{ color: '#fcd34d' }}>{bonusPerks.join(', ')}</strong>
              </span>
            </div>
          )}
          <p className="text-muted mb-4 px-3">Đơn hàng đã được xác nhận. Chúc bạn thi đấu vui vẻ!</p>
          <button
            onClick={() => navigate('/profile')}
            className="btn w-100 py-3 fw-black mb-3"
            style={{ borderRadius: 30, background: '#2ecc71', color: '#000', fontSize: '1rem' }}
          >
            XEM LỊCH SỬ ĐẶT SÂN
          </button>
          <button
            onClick={() => navigate('/fields')}
            className="btn btn-outline-light w-100 py-3 fw-semibold"
            style={{ borderRadius: 30 }}
          >
            TIẾP TỤC ĐẶT SÂN
          </button>
        </div>
      </div>
    );

  // ── Màn hình hết hạn / huỷ ──
  if (status === 'expired' || status === 'cancelled')
    return (
      <div
        style={{
          minHeight: '100vh',
          paddingTop: '120px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div className="text-center px-4 auth-fade-in" style={{ maxWidth: 480 }}>
          <div
            className="mb-4 d-inline-flex p-4 rounded-circle"
            style={{ background: 'rgba(229,0,42,0.1)', border: '2px solid #E5002A' }}
          >
            <XCircle size={64} color="#E5002A" />
          </div>
          <h2 className="text-white fw-black mb-2">
            {status === 'cancelled' ? 'ĐÃ HUỶ GIAO DỊCH' : 'GIAO DỊCH HẾT HẠN'}
          </h2>
          <p className="text-muted mb-5 px-3">
            {status === 'cancelled'
              ? 'Bạn đã huỷ giao dịch. Đơn hàng sẽ bị xoá tự động sau ít phút.'
              : 'Hết thời gian giữ chỗ thanh toán. Vui lòng đặt lại sân nếu bạn vẫn có nhu cầu.'}
          </p>
          <button
            onClick={() => navigate(-1)}
            className="btn btn-outline-light w-100 py-3 fw-bold"
            style={{ borderRadius: 30 }}
          >
            QUAY LẠI ĐẶT SÂN
          </button>
        </div>
      </div>
    );

  // ── Màn hình chờ thanh toán ──
  return (
    <div
      style={{
        minHeight: '100vh',
        paddingTop: 'clamp(80px, 11vh, 120px)',
        paddingBottom: '40px',
        position: 'relative',
        zIndex: 10,
      }}
    >
      <div className="container d-flex justify-content-center px-3 px-sm-4">
        <div style={{ width: '100%', maxWidth: '520px' }} className="auth-fade-in">
          {/* Title */}
          <div className="text-center mb-4">
            <h2
              className="text-white fw-black mb-1"
              style={{ fontSize: 'clamp(1.4rem, 4vw, 1.8rem)', letterSpacing: '-1px' }}
            >
              Thanh Toán Giao Dịch QR
            </h2>
            <div style={{ width: 36, height: 3, background: '#2ecc71', borderRadius: 2, margin: '8px auto 10px' }} />
            <p className="text-muted small">Áp dụng mã giảm giá (nếu có) và quét mã VietQR để hoàn tất đặt sân</p>
            {(!online || qrImageFailed) && (
              <p role="alert" className="text-sm text-amber-300">
                {!online ? 'Đang ngoại tuyến. Dịch vụ ngân hàng và đối soát cần Internet.' :
                  'Chưa tải được mã VietQR. Kiểm tra kết nối tới dịch vụ ngân hàng.'}
              </p>
            )}
            {error && (
              <div className="alert alert-danger py-2 small d-flex align-items-center gap-2">
                <AlertCircle size={14} /> {error}
              </div>
            )}
          </div>

          {/* Thông tin đặt sân */}
          <div
            className="mb-3 p-3.5 rounded-4 shadow-lg"
            style={{
              background: 'rgba(11, 17, 30, 0.94)',
              backdropFilter: 'blur(20px)',
              WebkitBackdropFilter: 'blur(20px)',
              border: '1px solid rgba(255, 255, 255, 0.16)',
            }}
          >
            {/* Badge bảo vệ giá & quà tặng đã khóa trong thời gian giữ chỗ */}
            {isPriceLocked && (
              <div
                className="mb-3 px-3 py-2.5 rounded-3 d-flex align-items-center gap-2"
                style={{
                  background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.18), rgba(6, 78, 59, 0.36))',
                  border: '1px solid rgba(52, 211, 153, 0.52)',
                }}
              >
                <ShieldCheck size={17} color="#34d399" className="shrink-0" />
                <div style={{ lineHeight: 1.35 }}>
                  <div className="fw-bold d-flex align-items-center gap-1.5" style={{ color: '#6ee7b7', fontSize: '0.78rem' }}>
                    <Lock size={12} /> 🔒 Đã khóa cố định mức giá ưu đãi & quà tặng trong thời gian giữ chỗ
                  </div>
                  <div style={{ color: 'rgba(255,255,255,0.72)', fontSize: '0.68rem' }}>
                    Số tiền thanh toán & quyền lợi quà tặng đã được chốt cố định theo phiên giữ chỗ, không thay đổi kể cả khi chiến dịch kết thúc.
                  </div>
                </div>
              </div>
            )}

            {bookingCode && (
              <div className="d-flex justify-content-between align-items-center mb-2">
                <span style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>Mã đặt sân</span>
                <div className="d-flex align-items-center gap-2">
                  <span className="fw-black" style={{ color: '#2ecc71', letterSpacing: 1 }}>
                    {bookingCode}
                  </span>
                  <button onClick={handleCopy} className="btn btn-sm p-0" style={{ lineHeight: 1, color: '#cbd5e1' }}>
                    <Copy size={13} />
                  </button>
                  {copied && (
                    <span className="text-success" style={{ fontSize: '0.72rem', fontWeight: 700 }}>
                      Đã copy!
                    </span>
                  )}
                </div>
              </div>
            )}
            <div className="d-flex justify-content-between align-items-start mb-2">
              <span style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>Sân</span>
              <span className="text-white fw-bold text-end ms-2" style={{ maxWidth: '65%', wordBreak: 'break-word' }}>
                {fieldName || '—'}
              </span>
            </div>
            {address && (
              <div className="d-flex justify-content-between align-items-start mb-2">
                <span className="d-flex align-items-center gap-1" style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>
                  <MapPin size={12} color="#2ecc71" />
                  Địa chỉ
                </span>
                <span className="text-white small text-end ms-2" style={{ maxWidth: '65%', wordBreak: 'break-word' }}>
                  {address}
                </span>
              </div>
            )}
            {/* Ngày đặt sân */}
            <div className="d-flex justify-content-between align-items-center mb-2">
              <span className="d-flex align-items-center gap-1" style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>
                📅 Ngày đặt
              </span>
              <span className="text-white fw-bold">
                {formatDateOnly(bookingDate)}
              </span>
            </div>

            {/* Danh sách các khung giờ đã chọn và đơn giá khóa từng khung giờ */}
            {slotDetails && slotDetails.length > 0 ? (
              <div className="mb-2 p-2.5 rounded-3" style={{ background: '#080d19', border: '1px solid rgba(46, 204, 113, 0.25)' }}>
                <div className="d-flex justify-content-between align-items-center mb-2">
                  <span className="text-white-50 small fw-bold d-flex align-items-center gap-1">
                    <Clock size={12} color="#2ecc71" /> Khung giờ đặt:
                  </span>
                  <span className="badge rounded-pill" style={{ background: 'rgba(46, 204, 113, 0.2)', color: '#4ade80', fontSize: '0.74rem', fontWeight: 800 }}>
                    Tổng cộng: {totalHours || slotDetails.length} giờ
                  </span>
                </div>
                <div className="d-flex flex-column gap-1.5">
                  {slotDetails.map((item, idx) => {
                    const finalSlotP = Number(item.finalSlotPrice ?? item.effectivePrice ?? item.price ?? 0);
                    const dynPrice = Number(item.dynamicEffectivePrice ?? finalSlotP);
                    const baseP = item.basePrice !== undefined ? Number(item.basePrice) : dynPrice;
                    const isDiscounted = item.isDiscounted || (baseP > 0 && dynPrice < baseP);
                    const isPeak = item.isPeak || (baseP > 0 && dynPrice > baseP);
                    const pct =
                      item.changePercent !== undefined && item.changePercent !== null
                        ? Math.round(Number(item.changePercent))
                        : baseP > 0
                        ? Math.round(((dynPrice - baseP) / baseP) * 100)
                        : 0;
                    const absPct = Math.abs(pct);
                    const slotVoucherDisc = Number(item.voucherDiscountAmount || 0);

                    return (
                      <div
                        key={idx}
                        className="d-flex justify-content-between align-items-center px-2.5 py-1.5 rounded-2 gap-2 flex-wrap"
                        style={{
                          background: item.voucherApplied ? 'rgba(16, 185, 129, 0.08)' : 'rgba(255, 255, 255, 0.04)',
                          border: item.voucherApplied
                            ? '1px solid rgba(52, 211, 153, 0.28)'
                            : '1px solid rgba(255, 255, 255, 0.06)',
                        }}
                      >
                        <span className="text-white small fw-semibold d-flex align-items-center gap-1.5 flex-wrap">
                          <span>⏱ {formatTimeRange(item.startTime || item.slot || item.label, item.endTime)}</span>
                          {isDiscounted && absPct > 0 && (
                            <span
                              className="badge rounded-pill"
                              style={{
                                background: 'rgba(16, 185, 129, 0.2)',
                                color: '#34d399',
                                border: '1px solid rgba(16, 185, 129, 0.45)',
                                fontSize: '0.62rem',
                              }}
                            >
                              AI -{absPct}%
                            </span>
                          )}
                          {isPeak && (
                            <span
                              className="badge rounded-pill"
                              style={{
                                background: 'rgba(249, 115, 22, 0.22)',
                                color: '#fb923c',
                                border: '1px solid rgba(249, 115, 22, 0.45)',
                                fontSize: '0.62rem',
                              }}
                            >
                              {absPct > 0 ? `+${absPct}% Giờ vàng` : 'Giờ vàng'}
                            </span>
                          )}
                          {item.voucherApplied && slotVoucherDisc > 0 && (
                            <span
                              className="badge rounded-pill"
                              style={{
                                background: 'rgba(245, 158, 11, 0.22)',
                                color: '#fcd34d',
                                border: '1px solid rgba(251, 191, 36, 0.45)',
                                fontSize: '0.6rem',
                              }}
                            >
                              Voucher -{formatVND(slotVoucherDisc)}
                            </span>
                          )}
                          {item.floorClamped && (
                            <span
                              className="badge rounded-pill"
                              style={{
                                background: 'rgba(56, 189, 248, 0.18)',
                                color: '#7dd3fc',
                                border: '1px solid rgba(56, 189, 248, 0.45)',
                                fontSize: '0.6rem',
                              }}
                            >
                              Sàn 60%
                            </span>
                          )}
                        </span>
                        <span className="d-flex align-items-center gap-1.5 shrink-0 ms-auto">
                          {item.voucherApplied && dynPrice > finalSlotP ? (
                            <span className="text-decoration-line-through" style={{ color: '#94a3b8', fontSize: '0.7rem' }}>
                              {formatVND(dynPrice)}
                            </span>
                          ) : isDiscounted && baseP > finalSlotP ? (
                            <span className="text-decoration-line-through" style={{ color: '#94a3b8', fontSize: '0.7rem' }}>
                              {formatVND(baseP)}
                            </span>
                          ) : null}
                          <span
                            className="fw-bold small"
                            style={{ color: isPeak && !item.voucherApplied ? '#fdba74' : '#2ecc71' }}
                          >
                            {formatVND(finalSlotP)}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="d-flex justify-content-between align-items-center mb-2">
                <span className="d-flex align-items-center gap-1" style={{ color: '#94a3b8', fontSize: '0.84rem', fontWeight: 600 }}>
                  <Clock size={12} color="#2ecc71" />
                  Thời gian
                </span>
                <span className="text-white fw-bold">{formatPaymentSlots(time, slots)}</span>
              </div>
            )}

            <hr style={{ borderColor: 'rgba(255,255,255,0.12)', margin: '12px 0' }} />

            {/* KHUNG NHẬP MÃ GIẢM GIÁ / VOUCHER CHUẨN THỰC TẾ */}
            <div
              className="p-3 rounded-3 mb-2"
              style={{
                background: '#0f172a',
                border: '1.5px solid rgba(46, 204, 113, 0.5)',
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)',
              }}
            >
              <div className="d-flex align-items-center justify-content-between mb-2">
                <span className="fw-bold d-flex align-items-center gap-1.5" style={{ color: '#ffffff', fontSize: '0.86rem' }}>
                  <Tag size={15} color="#2ecc71" /> Mã giảm giá / Voucher khuyến mãi
                </span>
                {appliedPromoCode && (
                  <span
                    className="badge rounded-pill d-inline-flex align-items-center gap-1"
                    style={{ background: '#2ecc71', color: '#052e16', fontSize: '0.72rem', fontWeight: 800 }}
                  >
                    Đã áp mã: {appliedPromoCode}
                  </span>
                )}
              </div>

              <div className="d-flex gap-2">
                <input
                  type="text"
                  value={promoInput}
                  onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => e.key === 'Enter' && handleApplyPromo()}
                  placeholder="Nhập mã giảm giá của bạn..."
                  disabled={applyingPromo}
                  className="promo-code-input flex-grow-1"
                  style={{
                    background: '#060a12',
                    color: '#ffffff',
                    border: '1.5px solid rgba(148, 163, 184, 0.4)',
                    borderRadius: 10,
                    padding: '9px 13px',
                    fontSize: '0.88rem',
                    fontWeight: 700,
                    letterSpacing: 0.6,
                    outline: 'none',
                  }}
                />
                {appliedPromoCode && appliedPromoCode === promoInput.trim().toUpperCase() ? (
                  <button
                    type="button"
                    onClick={handleRemovePromo}
                    disabled={applyingPromo}
                    className="btn btn-sm fw-bold d-flex align-items-center gap-1 shrink-0"
                    style={{
                      background: 'rgba(229,0,42,0.22)',
                      border: '1.5px solid #E5002A',
                      color: '#ff8a9b',
                      borderRadius: 10,
                      fontSize: '0.82rem',
                      padding: '0 14px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <X size={14} /> Bỏ mã
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleApplyPromo()}
                    disabled={applyingPromo}
                    className="btn btn-sm fw-black shrink-0"
                    style={{
                      background: '#2ecc71',
                      color: '#052e16',
                      borderRadius: 10,
                      fontSize: '0.84rem',
                      fontWeight: 800,
                      padding: '0 18px',
                      whiteSpace: 'nowrap',
                      boxShadow: '0 4px 12px rgba(46, 204, 113, 0.25)',
                    }}
                  >
                    {applyingPromo ? 'Đang kiểm tra...' : 'Áp dụng'}
                  </button>
                )}
              </div>

              {/* Thông báo kết quả áp mã */}
              {promoFeedback && (
                <div
                  className="mt-2.5 px-3 py-2 rounded-2 d-flex align-items-center justify-content-between"
                  style={{
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    background:
                      promoFeedback.type === 'success'
                        ? 'rgba(46,204,113,0.18)'
                        : promoFeedback.type === 'error'
                        ? 'rgba(229,0,42,0.2)'
                        : 'rgba(255,255,255,0.1)',
                    border:
                      promoFeedback.type === 'success'
                        ? '1px solid rgba(46,204,113,0.4)'
                        : promoFeedback.type === 'error'
                        ? '1px solid rgba(229,0,42,0.4)'
                        : '1px solid rgba(255,255,255,0.15)',
                    color:
                      promoFeedback.type === 'success'
                        ? '#4ade80'
                        : promoFeedback.type === 'error'
                        ? '#fda4af'
                        : '#e2e8f0',
                  }}
                >
                  <span>{promoFeedback.text}</span>
                </div>
              )}
            </div>

            {/* Chi tiết tổng tiền: Giá niêm yết (nếu có chênh lệch AI) -> Tổng tiền đã khóa -> Voucher -> Tổng thanh toán */}
            {baseTotalPrice > 0 && dynamicAdjustment !== 0 && (
              <>
                <div className="d-flex justify-content-between align-items-center mb-1">
                  <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Giá niêm yết gốc:</span>
                  <span style={{ color: '#94a3b8', fontSize: '0.82rem' }}>{formatVND(baseTotalPrice)}</span>
                </div>
                <div className="d-flex justify-content-between align-items-center mb-1">
                  <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Điều chỉnh giá động AI:</span>
                  <span
                    className="fw-bold"
                    style={{
                      color: dynamicAdjustment < 0 ? '#34d399' : '#fb923c',
                      fontSize: '0.82rem',
                    }}
                  >
                    {dynamicAdjustment < 0 ? `-${formatVND(Math.abs(dynamicAdjustment))}` : `+${formatVND(dynamicAdjustment)}`}
                  </span>
                </div>
              </>
            )}

            <div className="d-flex justify-content-between align-items-center mb-1">
              <span style={{ color: '#94a3b8', fontSize: '0.84rem' }}>
                {isPriceLocked ? 'Tổng tiền trước voucher (đã khóa):' : 'Tổng tiền trước giảm giá:'}
              </span>
              <span
                className={`fw-semibold ${discountAmount > 0 ? 'text-decoration-line-through text-muted' : 'text-white'}`}
                style={{ fontSize: '0.86rem' }}
              >
                {formatVND(originalPrice)}
              </span>
            </div>

            {discountAmount > 0 && (
              <div className="d-flex justify-content-between align-items-center mb-1">
                <span className="text-warning small fw-semibold">
                  Số tiền được giảm bởi voucher ({appliedPromoCode || 'Voucher'}):
                </span>
                <span className="text-warning fw-bold small">-{formatVND(discountAmount)}</span>
              </div>
            )}

            {/* Giải thích minh bạch Giá sàn 60% chống giảm giá kép */}
            {floorClamped && (
              <div
                className="mt-2 px-2.5 py-2 rounded-2 d-flex align-items-start gap-2"
                style={{
                  background: 'rgba(56, 189, 248, 0.12)',
                  border: '1px solid rgba(56, 189, 248, 0.42)',
                  color: '#bae6fd',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                }}
              >
                <Info size={14} color="#38bdf8" className="shrink-0 mt-0.5" />
                <span>Đã áp dụng mức ưu đãi tối đa theo ngưỡng an toàn Giá sàn 60%</span>
              </div>
            )}

            {/* Quyền lợi quà tặng kèm nhận khi Check-in tại sân */}
            {bonusPerks.length > 0 && (
              <div
                className="mt-2 px-2.5 py-2 rounded-2 d-flex align-items-center gap-2"
                style={{
                  background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.16), rgba(16, 185, 129, 0.14))',
                  border: '1px solid rgba(251, 191, 36, 0.5)',
                  color: '#fef3c7',
                  fontSize: '0.77rem',
                  fontWeight: 700,
                }}
              >
                <Gift size={15} color="#fbbf24" className="shrink-0" />
                <span>
                  🎁 Quà tặng nhận khi Check-in tại sân:{' '}
                  <strong style={{ color: '#fcd34d' }}>{bonusPerks.join(', ')}</strong>
                  {appliedCampaignCode ? (
                    <span className="ms-1.5" style={{ color: '#a7f3d0', fontSize: '0.68rem' }}>
                      ({appliedCampaignCode})
                    </span>
                  ) : null}
                </span>
              </div>
            )}

            <div className="d-flex justify-content-between align-items-center mt-2 pt-2 border-top border-secondary border-opacity-25">
              <span className="fw-bold" style={{ color: '#cbd5e1', fontSize: '0.9rem' }}>
                TỔNG SỐ TIỀN CẦN THANH TOÁN
              </span>
              <span className="fw-black" style={{ color: '#2ecc71', fontSize: '1.3rem' }}>
                {priceDisplay}
              </span>
            </div>
          </div>

          {/* QR Card */}
          <div
            className="mb-3"
            style={{
              background: '#fff',
              borderRadius: 20,
              overflow: 'hidden',
              boxShadow: '0 0 40px rgba(46,204,113,0.2), 0 20px 40px rgba(0,0,0,0.4)',
            }}
          >
            {/* Header */}
            <div
              className="d-flex align-items-center justify-content-between px-4 py-3"
              style={{ borderBottom: '1px solid #f0f0f0' }}
            >
              <span style={{ color: '#E5002A', fontStyle: 'italic', fontWeight: 900, fontSize: '1.3rem' }}>
                Viet<span style={{ color: '#0055A5' }}>QR</span>
              </span>
              <span style={{ color: '#0055A5', fontWeight: 900, fontSize: '1rem', letterSpacing: 1 }}>{online && qrData?.bank}</span>
            </div>

            {/* Tài khoản */}
            <div className="px-4 py-2 text-center" style={{ background: '#f8f9fa', borderBottom: '1px solid #eee' }}>
              <p className="m-0 fw-black text-dark" style={{ fontSize: '0.95rem', letterSpacing: 0.5 }}>
                {online && qrData?.accountName}
              </p>
              <p className="m-0 text-secondary fw-bold" style={{ fontSize: '1rem', letterSpacing: 2 }}>
                {online && qrData?.accountNo}
              </p>
            </div>

            {/* QR Image */}
            <div className="d-flex flex-column align-items-center px-4 py-4">
              {!online ? (
                <p className="text-secondary">Mã VietQR hiện không khả dụng khi ngoại tuyến.</p>
              ) : qrImageFailed ? (
                <button type="button" className="btn btn-outline-success" onClick={refreshVietQR}>Thử tải lại mã VietQR</button>
              ) : qrData?.qrUrl ? (
                <img
                  src={qrData.qrUrl}
                  onError={() => setQrImageFailed(true)}
                  alt="VietQR"
                  style={{ width: 210, height: 210, borderRadius: 12, display: 'block' }}
                />
              ) : qrLoading ? (
                <div
                  className="d-flex align-items-center justify-content-center"
                  style={{ width: 210, height: 210, background: '#f0f0f0', borderRadius: 12 }}
                >
                  <div className="spinner-border text-success" role="status" aria-label="Đang lấy mã VietQR" />
                </div>
              ) : (
                <button type="button" className="btn btn-outline-success" onClick={refreshVietQR}>Thử lấy mã VietQR lại</button>
              )}

              {/* Logo + Nội dung */}
              <div className="d-flex align-items-center justify-content-center gap-3 mt-3">
                <span style={{ fontSize: '0.8rem', color: '#0055A5', fontWeight: 700, fontStyle: 'italic' }}>
                  napas<span style={{ color: '#E5002A' }}>247</span>
                </span>
                <span style={{ color: '#ccc' }}>|</span>
                <span style={{ fontSize: '0.8rem', color: '#0055A5', fontWeight: 700 }}>{online && qrData?.bank}</span>
              </div>

              {online && qrData?.bookingCode && (
                <div className="text-center mt-2">
                  <p className="m-0 text-secondary" style={{ fontSize: '0.75rem' }}>
                    Nội dung: <strong>{qrData.bookingCode}</strong>
                  </p>
                  <p className="m-0 text-secondary" style={{ fontSize: '0.75rem' }}>
                    Số tiền chuyển khoản:{' '}
                    <strong>{Math.round(qrData.amount).toLocaleString('vi-VN')} VND</strong>
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Countdown */}
          <div className="mb-3">
            {checkoutSource !== 'chat' && <div
              className="mb-1"
              style={{ height: 4, background: 'rgba(255,255,255,0.08)', borderRadius: 2, overflow: 'hidden' }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${progressPct}%`,
                  background: isUrgent ? '#f39c12' : '#2ecc71',
                  transition: 'width 1s linear, background 0.5s',
                  borderRadius: 2,
                }}
              />
            </div>}
            <div className="d-flex align-items-center justify-content-between">
              <div className="d-flex align-items-center gap-2">
                <Loader2 size={13} color="#2ecc71" style={{ animation: 'spin 1.5s linear infinite' }} />
                <span className="text-white small">Đang chờ thanh toán</span>
              </div>
              {checkoutSource !== 'chat' && <span
                className="fw-black"
                style={{
                  color: isUrgent ? '#f39c12' : '#2ecc71',
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: '1rem',
                }}
              >
                {fmtCountdown(timeLeft)}
              </span>}
            </div>
          </div>

          {/* Actions */}
          <div className="d-flex flex-column gap-2">
            <button
              onClick={handleCancel}
              className="btn py-2.5 fw-bold"
              style={{
                borderRadius: 30,
                background: 'rgba(15, 23, 42, 0.85)',
                border: '1px solid rgba(255, 255, 255, 0.25)',
                color: '#f1f5f9',
              }}
            >
              Hủy giao dịch
            </button>
          </div>
        </div>
      </div>
      <style>{`
        @keyframes spin { to { transform: rotate(360deg); } }
        .promo-code-input::placeholder {
          color: #94a3b8 !important;
          opacity: 1 !important;
          font-weight: 500;
        }
        .promo-code-input:focus {
          border-color: #2ecc71 !important;
          box-shadow: 0 0 0 3px rgba(46, 204, 113, 0.2) !important;
        }
      `}</style>
    </div>
  );
};

export default Payment;
