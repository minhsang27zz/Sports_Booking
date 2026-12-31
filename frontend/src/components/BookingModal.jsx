import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Tag,
  X,
  Clock,
  Lock,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  Flame,
  Check,
  AlertCircle,
  Gift,
  Info,
  Phone,
  Trophy,
  Crown,
} from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';
import { dateTimeParts, formatTimeRange } from '../utils/dateTime';
import { getActiveAttributionToken } from '../utils/attributionTracker';
import {
  subscribePricingUpdates,
  subscribeMarketingUpdates,
  subscribeTournamentUpdates,
  subscribeSlotUpdates,
  getLocalDateString,
  formatVNDate,
  formatVND,
  nextHourKey,
  normalizeHourKey,
  normalizeSlotEntry,
  buildSlotPriceMapFromResponse,
} from '../utils/pricingSocket';

const formatCountdown = (sec) => {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

const getAuthHeaders = () => {
  const token = localStorage.getItem('token');
  return token ? { Authorization: `Bearer ${token}` } : {};
};

const stripDiacritics = (input) =>
  String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();

const normalizeSportKey = (raw) => {
  const s = stripDiacritics(raw);
  if (!s) return '';
  if (s === 'all' || s === 'tat ca' || s.includes('tat ca')) return 'all';
  if (s.includes('bong da') || s.includes('football') || s.includes('soccer') || s.includes('futsal') || s.includes('san bong')) {
    return 'football';
  }
  if (s.includes('cau long') || s.includes('badminton')) return 'badminton';
  if (s.includes('tennis') || s.includes('quan vot')) return 'tennis';
  if (s.includes('bong ro') || s.includes('basketball')) return 'basketball';
  return s;
};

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

const parseTimestampMs = (raw) => {
  if (!raw) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.getTime();
  const str = String(raw).trim();
  if (!str) return null;
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
};

const parseMinutes = (hhmm) => {
  const norm = normalizeHourKey(hhmm);
  const m = String(norm).match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
};

const parseTimeWindows = (raw) => {
  if (!raw) return [];
  const s = String(raw).trim();
  if (!s || /^all$/i.test(s) || /^tất cả$/i.test(s) || s === '00:00-24:00') return [];
  const windows = [];
  for (const segment of s.split(/[,;]/)) {
    const match = segment.trim().match(/(\d{1,2}(?::\d{2})?)\s*[-–~to]+\s*(\d{1,2}(?::\d{2})?)/i);
    if (!match) continue;
    const startMin = parseMinutes(match[1]);
    const endRaw = match[2].trim();
    const endMin = /^24(?::00)?$/.test(endRaw) ? 24 * 60 : parseMinutes(endRaw);
    if (startMin !== null && endMin !== null && endMin > startMin) {
      windows.push({ startMin, endMin });
    }
  }
  return windows;
};

const isSlotInTimeWindows = (hourStr, windows) => {
  if (!windows || windows.length === 0) return true;
  const slotMin = parseMinutes(hourStr);
  if (slotMin === null) return false;
  return windows.some((w) => slotMin >= w.startMin && slotMin < w.endMin);
};

const isCampaignAlive = (campaign, nowMs) => {
  if (!campaign) return false;
  const endMs = parseTimestampMs(campaign.endAt || campaign.end_at);
  if (endMs !== null && endMs <= nowMs) return false;
  const startMs = parseTimestampMs(campaign.startAt || campaign.start_at);
  if (startMs !== null && startMs > nowMs) return false;
  return true;
};

const campaignMatchesField = (campaign, fieldBranchId, fieldType, selectedDate, nowMs) => {
  if (!isCampaignAlive(campaign, nowMs)) return false;

  const campBranchId =
    campaign.branchId !== undefined && campaign.branchId !== null
      ? Number(campaign.branchId)
      : campaign.branch_id !== undefined && campaign.branch_id !== null
      ? Number(campaign.branch_id)
      : null;
  if (campBranchId !== null && fieldBranchId !== null && campBranchId !== Number(fieldBranchId)) {
    return false;
  }

  const sports = Array.isArray(campaign.sportTypes) ? campaign.sportTypes.filter(Boolean) : [];
  if (sports.length > 0 && fieldType) {
    const fieldSportKey = normalizeSportKey(fieldType);
    const campSportKeys = sports.map((s) => normalizeSportKey(s));
    if (fieldSportKey && !campSportKeys.includes('all') && !campSportKeys.includes(fieldSportKey)) {
      return false;
    }
  }

  if (selectedDate) {
    if (campaign.playDateFrom && selectedDate < String(campaign.playDateFrom).slice(0, 10)) return false;
    if (campaign.playDateTo && selectedDate > String(campaign.playDateTo).slice(0, 10)) return false;
  }

  return true;
};

// Giữ nguyên toàn bộ trường audit voucher + sàn 60% khi chuẩn hóa slotBreakdown từ server
const mergeSlotVoucherFields = (rawItem, fallbackBasePrice, hourKey = '') => {
  const norm = normalizeSlotEntry(rawItem, fallbackBasePrice, hourKey);
  const obj = rawItem && typeof rawItem === 'object' ? rawItem : {};
  const dynamicEffectivePrice =
    obj.dynamicEffectivePrice !== undefined && obj.dynamicEffectivePrice !== null
      ? Math.round(Number(obj.dynamicEffectivePrice))
      : norm.effectivePrice;
  const finalSlotPrice =
    obj.finalSlotPrice !== undefined && obj.finalSlotPrice !== null
      ? Math.round(Number(obj.finalSlotPrice))
      : norm.effectivePrice;
  const floorPrice =
    obj.floorPrice !== undefined && obj.floorPrice !== null
      ? Math.round(Number(obj.floorPrice))
      : Math.round(norm.basePrice * 0.6);
  const voucherDiscountAmount =
    obj.voucherDiscountAmount !== undefined && obj.voucherDiscountAmount !== null
      ? Math.round(Number(obj.voucherDiscountAmount))
      : 0;

  return {
    ...norm,
    dynamicEffectivePrice,
    rawDiscountedPrice:
      obj.rawDiscountedPrice !== undefined && obj.rawDiscountedPrice !== null
        ? Math.round(Number(obj.rawDiscountedPrice))
        : finalSlotPrice,
    floorPrice,
    floorClamped: Boolean(obj.floorClamped),
    voucherApplied: Boolean(obj.voucherApplied),
    voucherDiscountAmount,
    finalSlotPrice,
    effectivePrice: finalSlotPrice,
    ineligibleReason: obj.ineligibleReason || null,
  };
};

// Preview local chính xác theo công thức backend 60% floor nếu khách chưa đăng nhập
const evaluateCampaignLocallyForGuest = (campaign, slotsInput) => {
  const windows = parseTimeWindows(campaign.applicableTimeWindow || campaign.applicable_time_window);
  const discountPercent = Number(campaign.discountPercent ?? campaign.discount_percent ?? 0);
  const priceFloorPct = Number(campaign.priceFloorPct ?? campaign.price_floor_pct ?? 60);
  const allowFloorOverride = Boolean(campaign.allowFloorOverride ?? campaign.allow_floor_override);
  const maxCapRaw = campaign.maxDiscountAmount ?? campaign.max_discount_amount ?? null;
  let remainingCap = maxCapRaw && Number(maxCapRaw) > 0 ? Number(maxCapRaw) : Number.POSITIVE_INFINITY;

  let qualifiedSlotCount = 0;
  const breakdown = slotsInput.map((slot) => {
    const baseP = Math.round(Number(slot.basePrice || 0));
    const dynP = Math.round(Number(slot.dynamicEffectivePrice ?? slot.effectivePrice ?? baseP));
    const floorPrice = Math.round((baseP * priceFloorPct) / 100);
    const qualifies = isSlotInTimeWindows(slot.startTime, windows);

    if (!qualifies) {
      return {
        ...slot,
        basePrice: baseP,
        dynamicEffectivePrice: dynP,
        rawDiscountedPrice: dynP,
        floorPrice,
        floorClamped: false,
        voucherApplied: false,
        voucherDiscountAmount: 0,
        finalSlotPrice: dynP,
        effectivePrice: dynP,
        ineligibleReason: campaign.applicableTimeWindow
          ? `Ngoài khung giờ áp dụng (${campaign.applicableTimeWindow})`
          : null,
      };
    }

    qualifiedSlotCount += 1;
    const rawDiscount = Math.round((dynP * discountPercent) / 100);
    const cappedDiscount = Math.min(rawDiscount, remainingCap);
    const rawDiscountedPrice = Math.max(0, dynP - cappedDiscount);

    let finalSlotPrice = rawDiscountedPrice;
    let floorClamped = false;
    if (!allowFloorOverride) {
      if (dynP <= floorPrice) {
        finalSlotPrice = dynP;
        floorClamped = true;
      } else if (rawDiscountedPrice < floorPrice) {
        finalSlotPrice = floorPrice;
        floorClamped = true;
      }
    } else {
      finalSlotPrice = Math.max(1, rawDiscountedPrice);
    }

    const voucherDiscountAmount = Math.max(0, dynP - finalSlotPrice);
    if (Number.isFinite(remainingCap)) {
      remainingCap = Math.max(0, remainingCap - voucherDiscountAmount);
    }

    return {
      ...slot,
      basePrice: baseP,
      dynamicEffectivePrice: dynP,
      rawDiscountedPrice,
      floorPrice,
      floorClamped,
      voucherApplied: true,
      voucherDiscountAmount,
      finalSlotPrice,
      effectivePrice: finalSlotPrice,
      ineligibleReason: null,
    };
  });

  if (qualifiedSlotCount === 0) {
    return {
      ok: false,
      message: `Mã khuyến mãi "${campaign.voucherCode}" chỉ áp dụng cho khung giờ ${
        campaign.applicableTimeWindow || 'quy định'
      }. Vui lòng chọn thêm khung giờ hợp lệ!`,
    };
  }

  const baseTotalPrice = breakdown.reduce((s, item) => s + item.basePrice, 0);
  const dynamicTotalPrice = breakdown.reduce((s, item) => s + item.dynamicEffectivePrice, 0);
  const voucherDiscountAmount = breakdown.reduce((s, item) => s + item.voucherDiscountAmount, 0);
  const finalTotalPrice = breakdown.reduce((s, item) => s + item.finalSlotPrice, 0);
  const floorClamped = breakdown.some((item) => item.floorClamped);
  const bonusPerks = parseBonusPerks(campaign.bonusPerks ?? campaign.bonus_perks ?? campaign.bonus_perks_json);

  return {
    ok: true,
    data: {
      valid: true,
      code: String(campaign.voucherCode || campaign.voucher_code || '').toUpperCase(),
      voucherCode: String(campaign.voucherCode || campaign.voucher_code || '').toUpperCase(),
      campaignCode: campaign.campaignCode || campaign.campaign_code || null,
      campaignTitle: campaign.campaignTitle || campaign.bannerHeadline || null,
      discountPercentage: discountPercent,
      discountPercent,
      maxDiscount: maxCapRaw ? Number(maxCapRaw) : null,
      priceFloorPct,
      applicableTimeWindow: campaign.applicableTimeWindow || null,
      bonusPerks,
      baseTotalPrice,
      dynamicTotalPrice,
      originalPrice: dynamicTotalPrice,
      voucherDiscountAmount,
      discountAmount: voucherDiscountAmount,
      finalTotalPrice,
      finalPrice: finalTotalPrice,
      floorClamped,
      qualifiedSlotCount,
      totalSlotCount: breakdown.length,
      slotBreakdown: breakdown,
    },
  };
};

const extractTournamentBlockMap = (bookedPayload, slotPayload) => {
  const map = {};
  const assignHour = (hourRaw, reasonRaw) => {
    const h = normalizeHourKey(hourRaw);
    if (!h) return;
    map[h] = String(reasonRaw || 'Bận — Phục vụ Giải đấu SPORTY').trim();
  };

  const assignRange = (startRaw, endRaw, titleOrReason) => {
    const sMin = parseMinutes(startRaw);
    const eMin = parseMinutes(endRaw);
    const label = String(titleOrReason || '').includes('Giải đấu')
      ? String(titleOrReason)
      : `Bận — Phục vụ Giải đấu ${titleOrReason || 'SPORTY'}`;
    if (sMin !== null && eMin !== null && eMin > sMin) {
      for (let m = sMin; m < eMin; m += 60) {
        const hh = `${String(Math.floor(m / 60)).padStart(2, '0')}:00`;
        map[hh] = label;
      }
    } else if (startRaw) {
      assignHour(startRaw, label);
    }
  };

  const scanPayload = (payload) => {
    if (!payload || typeof payload !== 'object') return;

    const mapSources = [
      payload.tournamentBlockedSlots,
      payload.tournamentBlockedMap,
      payload.tournamentBlockMap,
      payload.blockedSlotReasons,
      payload.slotBlockMap,
      payload.slotPriceMap,
      payload.slotStatuses,
    ];
    mapSources.forEach((src) => {
      if (!src || typeof src !== 'object' || Array.isArray(src)) return;
      Object.entries(src).forEach(([hourKey, val]) => {
        if (typeof val === 'string' && val.trim()) {
          assignHour(hourKey, val);
        } else if (val && typeof val === 'object') {
          const st = String(val.status || '').toUpperCase();
          const reason =
            val.tournamentBlockReason ||
            val.reason ||
            val.label ||
            val.message ||
            val.blockReason ||
            '';
          if (
            val.isTournamentBlocked ||
            val.tournamentBlocked ||
            val.tournamentId ||
            st === 'TOURNAMENT_BLOCKED' ||
            st === 'TOURNAMENT' ||
            String(reason).includes('Giải đấu')
          ) {
            assignHour(
              hourKey,
              reason || `Bận — Phục vụ Giải đấu ${val.tournamentTitle || val.title || ''}`.trim()
            );
          }
        }
      });
    });

    const listSources = [
      payload.tournamentBlockedSlots,
      payload.tournamentBlocks,
      payload.tournament_blocks,
      payload.blockedSlots,
      payload.blocked_slots,
      payload.slotPrices,
    ];
    listSources.forEach((arr) => {
      if (!Array.isArray(arr)) return;
      arr.forEach((item) => {
        if (typeof item === 'string') {
          assignHour(item, 'Bận — Phục vụ Giải đấu SPORTY');
        } else if (item && typeof item === 'object') {
          if (arr === payload.slotPrices && !item.isTournamentBlocked && !item.tournamentBlockReason) {
            return;
          }
          const start = item.startTime || item.start_time || item.slot || item.hour;
          const end = item.endTime || item.end_time;
          const reason =
            item.tournamentBlockReason ||
            item.reason ||
            item.label ||
            item.message ||
            item.statusLabel ||
            (item.tournamentTitle || item.tournament_title || item.title
              ? `Bận — Phục vụ Giải đấu ${item.tournamentTitle || item.tournament_title || item.title}`
              : 'Bận — Phục vụ Giải đấu SPORTY');
          if (start && end && arr !== payload.slotPrices) {
            assignRange(start, end, reason);
          } else if (start) {
            assignHour(start, reason);
          }
        }
      });
    });

    if (Array.isArray(payload.slots)) {
      payload.slots.forEach((s) => {
        if (!s || typeof s !== 'object') return;
        const st = String(s.status || '').toUpperCase();
        const reason = s.blockReason || s.reason || s.label || s.statusLabel || '';
        if (
          s.isTournamentBlocked ||
          s.tournamentBlocked ||
          st === 'TOURNAMENT_BLOCKED' ||
          String(reason).includes('Giải đấu')
        ) {
          assignHour(
            s.startTime || s.start_time || s.slot,
            reason || `Bận — Phục vụ Giải đấu ${s.tournamentTitle || s.tournament_title || ''}`.trim()
          );
        }
      });
    }
  };

  scanPayload(bookedPayload);
  scanPayload(slotPayload);
  return map;
};

const BookingModal = ({
  field,
  selectedDate,
  onClose,
  onConfirm,
  prefilledVoucher = '',
  prefilledCampaign = '',
  prefilledPhone = '',
  activeCampaigns: initialActiveCampaigns = [],
}) => {
  const navigate = useNavigate();
  const [bookedSlots, setBookedSlots] = useState([]);
  const [heldSlots, setHeldSlots] = useState([]);
  const [tournamentBlockedMap, setTournamentBlockedMap] = useState({});
  const [slotPriceMap, setSlotPriceMap] = useState({});
  const [fieldBasePrice, setFieldBasePrice] = useState(Number(field.price_per_hour || 180000));
  const [fieldBranchId, setFieldBranchId] = useState(
    field.branch_id !== undefined && field.branch_id !== null ? Number(field.branch_id) : null
  );
  const [activeDynamicCount, setActiveDynamicCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selectedSlots, setSelectedSlots] = useState([]); // Mảng nhiều khung giờ được chọn ('08:00', '18:00', ...)

  // Chiến dịch AI Marketing đang ACTIVE (Real-time Socket.io + Auto-expiry)
  const [activeCampaigns, setActiveCampaigns] = useState(() =>
    Array.isArray(initialActiveCampaigns) ? initialActiveCampaigns : []
  );
  const [campaignNowMs, setCampaignNowMs] = useState(() => Date.now());

  // Trạng thái giữ chỗ & khóa giá 5-10 phút (Pricing Lock)
  const [activeHold, setActiveHold] = useState(null);
  const [holdLoading, setHoldLoading] = useState(false);
  const [holdError, setHoldError] = useState(null);
  const [holdRemainingSec, setHoldRemainingSec] = useState(0);
  const [confirming, setConfirming] = useState(false);

  // Thông báo cập nhật giá / chiến dịch real-time qua Socket.io
  const [liveUpdateBanner, setLiveUpdateBanner] = useState(null);
  const activeHoldRef = useRef(null);
  activeHoldRef.current = activeHold;

  // State Mã giảm giá / Voucher ngay trong bước Đặt sân (ưu tiên prop, fallback ?voucher= trên URL)
  const urlVoucherParam = (() => {
    try {
      if (typeof window === 'undefined') return '';
      return String(new URLSearchParams(window.location.search).get('voucher') || '').trim().toUpperCase();
    } catch {
      return '';
    }
  })();
  const normalizedPrefill = String(prefilledVoucher || urlVoucherParam || '').trim().toUpperCase();
  const [promoCode, setPromoCode] = useState(normalizedPrefill);
  const [appliedPromo, setAppliedPromo] = useState(null);
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoMessage, setPromoMessage] = useState(null);
  const userClearedVoucherRef = useRef(false);
  const lastValidatedSignatureRef = useRef('');

  // Hạng thành viên VIP Loyalty (GOLD / PRO -> auto hiển thị đặc quyền mượn bóng/vợt miễn phí)
  const [vipLoyaltyTier, setVipLoyaltyTier] = useState(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('user') || 'null');
      return String(parsed?.loyalty_tier || parsed?.loyaltyTier || '').trim().toUpperCase();
    } catch {
      return '';
    }
  });

  useEffect(() => {
    const token = (localStorage.getItem('token') || '').trim();
    if (!token) return;
    let active = true;
    axios
      .get(`${API_BASE_URL}/api/users/me/loyalty`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      .then((res) => {
        if (!active) return;
        const tier = String(res.data?.data?.loyalty_tier || res.data?.loyalty_tier || '')
          .trim()
          .toUpperCase();
        if (tier) {
          setVipLoyaltyTier(tier);
          try {
            const parsed = JSON.parse(localStorage.getItem('user') || 'null');
            if (parsed && typeof parsed === 'object') {
              parsed.loyalty_tier = tier;
              localStorage.setItem('user', JSON.stringify(parsed));
            }
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const isVipGoldOrPro = vipLoyaltyTier === 'GOLD' || vipLoyaltyTier === 'PRO';

  // Đồng bộ prefilledVoucher nếu prop thay đổi
  useEffect(() => {
    if (normalizedPrefill && !userClearedVoucherRef.current) {
      setPromoCode(normalizedPrefill);
    }
  }, [normalizedPrefill]);

  // State Số điện thoại liên hệ (tự động điền sẵn nếu khách đến từ Poster Ưu đãi / sessionStorage)
  const [customerPhone, setCustomerPhone] = useState(() => {
    const fromProp = String(prefilledPhone || '').trim();
    if (fromProp) return fromProp;
    try {
      const fromSession = (sessionStorage.getItem('sporty_campaign_phone') || '').trim();
      if (fromSession) return fromSession;
    } catch {
      // ignore storage error
    }
    try {
      const userStr = localStorage.getItem('user');
      const parsed = userStr ? JSON.parse(userStr) : null;
      return String(parsed?.phone || parsed?.phone_number || parsed?.phoneNumber || '').trim();
    } catch {
      return '';
    }
  });

  useEffect(() => {
    setCustomerPhone((prev) => {
      if (prev.trim()) return prev;
      const fromProp = String(prefilledPhone || '').trim();
      if (fromProp) return fromProp;
      try {
        const fromSession = (sessionStorage.getItem('sporty_campaign_phone') || '').trim();
        if (fromSession) return fromSession;
      } catch {
        // ignore storage error
      }
      return prev;
    });
  }, [prefilledPhone]);

  // 0. Tải danh sách chiến dịch Marketing đang ACTIVE (PUBLIC, không cần Auth)
  const fetchActiveCampaigns = useCallback(async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/api/promotions/active-banners`);
      const rawList = Array.isArray(res.data?.banners)
        ? res.data.banners
        : Array.isArray(res.data?.data)
        ? res.data.data
        : [];
      const now = Date.now();
      setActiveCampaigns(rawList.filter((item) => isCampaignAlive(item, now)));
    } catch {
      // Giữ danh sách hiện có
    }
  }, []);

  useEffect(() => {
    fetchActiveCampaigns();
  }, [fetchActiveCampaigns]);

  // Lắng nghe Socket.io marketing updates -> gỡ badge ngay lập tức nếu chiến dịch hết hạn / thu hồi
  useEffect(() => {
    let hideTimer = null;
    const unsubscribe = subscribeMarketingUpdates((evt) => {
      const eventName = String(evt?.eventName || '');
      const lifecycle = String(evt?.lifecycleStatus || evt?.lifecycle_status || '').toUpperCase();
      const action = String(evt?.action || '').toLowerCase();
      const isExpiredOrRevoked =
        eventName === 'marketing:campaign_expired' ||
        lifecycle === 'EXPIRED' ||
        lifecycle === 'REVOKED' ||
        action === 'expire' ||
        action === 'revoke';

      if (isExpiredOrRevoked) {
        const targetCampaign = evt?.campaignCode || evt?.campaign_code || null;
        const targetVoucher = evt?.voucherCode || evt?.voucher_code || null;
        const targetId = evt?.promotionId ?? evt?.promotion_id ?? null;

        setActiveCampaigns((prev) =>
          prev.filter((c) => {
            if (targetId && Number(c.promotionId ?? c.id) === Number(targetId)) return false;
            if (targetCampaign && (c.campaignCode || c.campaign_code) === targetCampaign) return false;
            if (
              targetVoucher &&
              String(c.voucherCode || c.voucher_code || '').toUpperCase() ===
                String(targetVoucher).toUpperCase()
            ) {
              return false;
            }
            return true;
          })
        );

        const currentHold = activeHoldRef.current;
        if (currentHold && currentHold.isPriceLocked) {
          setLiveUpdateBanner({
            type: 'protected',
            text: 'Chiến dịch vừa kết thúc, nhưng phiên giữ chỗ của bạn vẫn được khóa cố định mức giá ưu đãi & quà tặng!',
          });
          if (hideTimer) clearTimeout(hideTimer);
          hideTimer = setTimeout(() => setLiveUpdateBanner(null), 7000);
        } else if (
          targetVoucher &&
          appliedPromo &&
          String(appliedPromo.code || '').toUpperCase() === String(targetVoucher).toUpperCase()
        ) {
          setAppliedPromo(null);
          setPromoMessage({
            type: 'error',
            text: `Chiến dịch mã "${targetVoucher}" vừa kết thúc hiệu lực.`,
          });
        }
      }

      fetchActiveCampaigns();
    });

    return () => {
      if (hideTimer) clearTimeout(hideTimer);
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [fetchActiveCampaigns, appliedPromo]);

  // Auto-prune các chiến dịch vừa hết hạn endAt từng giây không cần F5
  useEffect(() => {
    if (activeCampaigns.length === 0) return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setCampaignNowMs(tick);
      let hadExpired = false;
      setActiveCampaigns((prev) => {
        const alive = prev.filter((item) => {
          const endMs = parseTimestampMs(item.endAt || item.end_at);
          if (endMs !== null && endMs <= tick) {
            hadExpired = true;
            return false;
          }
          return true;
        });
        return alive.length !== prev.length ? alive : prev;
      });
      if (hadExpired) {
        fetchActiveCampaigns();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeCampaigns.length, fetchActiveCampaigns]);

  // 1. Tải danh sách khung giờ đã đặt + bảng giá thực tế từng khung giờ (từ booked-slots & slot-prices & field detail)
  const fetchSlotData = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setLoading(true);
      try {
        const [bookedRes, slotPriceRes, fieldDetailRes] = await Promise.all([
          axios
            .get(`${API_BASE_URL}/api/fields/${field.id}/booked-slots?date=${selectedDate}`)
            .catch(() => ({ data: null })),
          axios
            .get(`${API_BASE_URL}/api/bookings/slot-prices?date=${selectedDate}&fieldId=${field.id}`)
            .catch(() => ({ data: null })),
          axios
            .get(`${API_BASE_URL}/api/fields/${field.id}`)
            .catch(() => ({ data: null })),
        ]);

        const bookedPayload = bookedRes.data;
        const slotPayload = slotPriceRes.data;
        const fieldDetail = fieldDetailRes.data?.data || fieldDetailRes.data;
        const latestBaseFromCatalog = fieldDetail?.price_per_hour || fieldDetail?.price;
        const resolvedBranch =
          fieldDetail?.branch_id ?? bookedPayload?.branchId ?? field.branch_id ?? null;
        if (resolvedBranch !== null && resolvedBranch !== undefined) {
          setFieldBranchId(Number(resolvedBranch));
        }

        if (bookedPayload?.success) {
          setBookedSlots(Array.isArray(bookedPayload.bookedSlots) ? bookedPayload.bookedSlots : []);
          setHeldSlots(Array.isArray(bookedPayload.heldSlots) ? bookedPayload.heldSlots : []);
        }
        setTournamentBlockedMap(extractTournamentBlockMap(bookedPayload, slotPayload));

        const resolvedFallback = latestBaseFromCatalog
          ? Number(latestBaseFromCatalog)
          : Number(field.price_per_hour || 180000);

        const built = buildSlotPriceMapFromResponse(
          bookedPayload,
          slotPayload,
          resolvedFallback,
          field.id
        );
        setFieldBasePrice(built.basePrice);
        setSlotPriceMap(built.slotMap);
        setActiveDynamicCount(built.activeDynamicCount);
      } catch (error) {
        console.error('Lỗi khi tải lịch sân & bảng giá khung giờ:', error);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [field.id, field.price_per_hour, field.branch_id, selectedDate]
  );

  useEffect(() => {
    fetchSlotData({ silent: false });
  }, [fetchSlotData]);

  // 2. Lắng nghe Socket.io 'pricing:updated' / 'dynamic_prices_updated' để cập nhật giá không cần reload
  useEffect(() => {
    let hideTimer = null;
    const unsubscribe = subscribePricingUpdates((payload) => {
      const dateMatches = !payload.bookingDate || payload.bookingDate === selectedDate;
      const fieldMatches =
        !Array.isArray(payload.fieldIds) ||
        payload.fieldIds.length === 0 ||
        payload.fieldIds.includes(Number(field.id));

      if (!dateMatches || !fieldMatches) return;

      fetchSlotData({ silent: true });

      const currentHold = activeHoldRef.current;
      if (currentHold && currentHold.isPriceLocked) {
        setLiveUpdateBanner({
          type: 'protected',
          text: `Bảng giá sân vừa được cập nhật, nhưng phiên giữ chỗ của bạn vẫn được khóa cố định ${formatVND(
            currentHold.lockedPrice
          )} cùng quyền lợi ưu đãi trong thời gian giữ chỗ.`,
        });
      } else if (payload.action === 'revoke') {
        setLiveUpdateBanner({
          type: 'info',
          text: `Bảng giá ngày ${formatVNDate(selectedDate)} vừa được khôi phục về giá niêm yết.`,
        });
      } else {
        setLiveUpdateBanner({
          type: 'updated',
          text: `Bảng giá khung giờ ngày ${formatVNDate(selectedDate)} vừa được cập nhật trực tiếp!`,
        });
      }

      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => setLiveUpdateBanner(null), 6500);
    });

    const unsubTournament = subscribeTournamentUpdates(() => {
      fetchSlotData({ silent: true });
    });

    let slotRefreshTimer = null;
    const unsubSlots = subscribeSlotUpdates((payload) => {
      const fieldOk = !payload?.fieldId || Number(payload.fieldId) === Number(field.id);
      const dateOk = !payload?.date || payload.date === selectedDate;
      if (!fieldOk || !dateOk) return;
      if (slotRefreshTimer) clearTimeout(slotRefreshTimer);
      slotRefreshTimer = setTimeout(() => {
        fetchSlotData({ silent: true });
      }, 200);
    });

    return () => {
      if (hideTimer) clearTimeout(hideTimer);
      if (slotRefreshTimer) clearTimeout(slotRefreshTimer);
      unsubscribe();
      if (typeof unsubTournament === 'function') unsubTournament();
      if (typeof unsubSlots === 'function') unsubSlots();
    };
  }, [field.id, selectedDate, fetchSlotData]);

  // 3. Đếm ngược thời gian giữ chỗ & khóa giá
  useEffect(() => {
    if (!activeHold?.expiresAt) {
      setHoldRemainingSec(0);
      return;
    }

    const computeRemaining = () => {
      const diff = Math.floor((new Date(activeHold.expiresAt).getTime() - Date.now()) / 1000);
      return Math.max(0, diff);
    };

    setHoldRemainingSec(computeRemaining());
    const interval = setInterval(() => {
      const left = computeRemaining();
      setHoldRemainingSec(left);
      if (left <= 0) {
        clearInterval(interval);
        setActiveHold(null);
        setHoldError('Phiên giữ chỗ đã hết hạn. Giá đã được đồng bộ lại theo bảng giá hiện hành.');
        fetchSlotData({ silent: true });
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [activeHold?.expiresAt, fetchSlotData]);

  // Chiến dịch đang ACTIVE khớp chi nhánh + bộ môn + ngày chơi của sân này (chỉ nhận PROMOTION giảm giá > 0)
  const fieldCampaigns = useMemo(() => {
    const matched = activeCampaigns
      .filter((c) => {
        const cType = String(c.campaignType || c.campaign_type || 'PROMOTION').trim().toUpperCase();
        const disc = Number(c.discountPercent ?? c.discount_percent ?? 0);
        const dispStatus = String(c.displayStatus || c.display_status || 'ACTIVE').trim().toUpperCase();
        if (cType !== 'PROMOTION' || disc <= 0 || dispStatus === 'UPCOMING_TEASER') {
          return false;
        }
        return campaignMatchesField(c, fieldBranchId, field.type, selectedDate, campaignNowMs);
      })
      .map((c) => ({
        ...c,
        voucherCode: String(c.voucherCode || c.voucher_code || '').trim().toUpperCase(),
        campaignCode: c.campaignCode || c.campaign_code || null,
        discountPercent: Number(c.discountPercent ?? c.discount_percent ?? 0),
        bonusPerks: parseBonusPerks(c.bonusPerks ?? c.bonus_perks ?? c.bonus_perks_json),
        timeWindows: parseTimeWindows(c.applicableTimeWindow || c.applicable_time_window),
      }));

    // Ưu tiên chiến dịch trùng prefilledCampaign / prefilledVoucher lên đầu
    return matched.sort((a, b) => {
      const aPref =
        (prefilledCampaign && a.campaignCode === prefilledCampaign) ||
        (normalizedPrefill && a.voucherCode === normalizedPrefill);
      const bPref =
        (prefilledCampaign && b.campaignCode === prefilledCampaign) ||
        (normalizedPrefill && b.voucherCode === normalizedPrefill);
      if (aPref !== bPref) return Number(bPref) - Number(aPref);
      return b.discountPercent - a.discountPercent;
    });
  }, [activeCampaigns, fieldBranchId, field.type, selectedDate, campaignNowMs, prefilledCampaign, normalizedPrefill]);

  // Tìm chiến dịch ưu đãi áp dụng cho 1 khung giờ cụ thể (hiển thị badge '🎁 -X% + Quà tặng' ngay trên ô giờ)
  const getSlotCampaignPromo = useCallback(
    (hourStr) => {
      for (const camp of fieldCampaigns) {
        if (isSlotInTimeWindows(hourStr, camp.timeWindows)) {
          return camp;
        }
      }
      return null;
    },
    [fieldCampaigns]
  );

  // Sinh danh sách khung giờ trong ngày (06:00 - 22:00)
  const hours = useMemo(() => {
    const today = new Date();
    const todayStr = getLocalDateString(today);
    const { hour: currentHour } = dateTimeParts(today);
    const list = [];
    for (let i = 6; i <= 22; i++) {
      if (selectedDate === todayStr) {
        if (i > currentHour) {
          list.push(`${i < 10 ? '0' + i : i}:00`);
        }
      } else {
        list.push(`${i < 10 ? '0' + i : i}:00`);
      }
    }
    return list;
  }, [selectedDate]);

  // Lấy giá gốc / giá động hiện hành cho 1 khung giờ (trước voucher)
  const getLiveSlotPricingInfo = useCallback(
    (hourStr) => {
      if (slotPriceMap[hourStr]) {
        return slotPriceMap[hourStr];
      }
      return normalizeSlotEntry(
        {
          startTime: hourStr,
          endTime: nextHourKey(hourStr),
          basePrice: fieldBasePrice,
          effectivePrice: fieldBasePrice,
          changePercent: 0,
          isDynamicPrice: false,
        },
        fieldBasePrice,
        hourStr
      );
    },
    [slotPriceMap, fieldBasePrice]
  );

  // Lấy thông tin chi tiết cuối cùng cho 1 khung giờ (ưu tiên activeHold -> appliedPromo.slotBreakdown -> live slotPriceMap)
  const getSlotPricingInfo = useCallback(
    (hourStr) => {
      if (activeHold && Array.isArray(activeHold.slotBreakdown) && activeHold.slots?.includes(hourStr)) {
        const lockedItem = activeHold.slotBreakdown.find(
          (item) =>
            normalizeHourKey(item.startTime || item.start_time || item.slot || '') === hourStr
        );
        if (lockedItem) {
          return mergeSlotVoucherFields(lockedItem, fieldBasePrice, hourStr);
        }
      }

      const liveInfo = getLiveSlotPricingInfo(hourStr);

      if (appliedPromo && Array.isArray(appliedPromo.slotBreakdown) && appliedPromo.slotBreakdown.length > 0) {
        const evalItem = appliedPromo.slotBreakdown.find(
          (item) =>
            normalizeHourKey(item.startTime || item.start_time || item.slot || '') === hourStr
        );
        if (evalItem) {
          return mergeSlotVoucherFields(
            {
              ...liveInfo,
              ...evalItem,
              changePercent: liveInfo.changePercent,
              isDynamicPrice: liveInfo.isDynamicPrice,
              ruleName: liveInfo.ruleName,
            },
            fieldBasePrice,
            hourStr
          );
        }
      }

      return mergeSlotVoucherFields(
        {
          ...liveInfo,
          dynamicEffectivePrice: liveInfo.effectivePrice,
          finalSlotPrice: liveInfo.effectivePrice,
          voucherApplied: false,
          voucherDiscountAmount: 0,
          floorClamped: false,
        },
        fieldBasePrice,
        hourStr
      );
    },
    [activeHold, appliedPromo, getLiveSlotPricingInfo, fieldBasePrice]
  );

  // Tính danh sách chi tiết từng khung giờ đang chọn & tổng tiền chính xác (KHÔNG giảm kép)
  const selectedBreakdown = useMemo(() => {
    return selectedSlots.map((hour) => {
      const info = getSlotPricingInfo(hour);
      const dynPrice = Number(info.dynamicEffectivePrice ?? info.effectivePrice ?? 0);
      const finalSlotPrice = Number(info.finalSlotPrice ?? info.effectivePrice ?? dynPrice);
      return {
        ...info,
        slot: hour,
        label: `${hour} - ${info.endTime || nextHourKey(hour)}`,
        dynamicEffectivePrice: dynPrice,
        finalSlotPrice,
        price: finalSlotPrice,
        isDynamicDiscounted: dynPrice < info.basePrice,
        isPeak: dynPrice > info.basePrice,
      };
    });
  }, [selectedSlots, getSlotPricingInfo]);

  const anchorBaseSubtotal = useMemo(() => {
    if (activeHold && activeHold.baseTotalPrice !== undefined && activeHold.baseTotalPrice !== null) {
      return Number(activeHold.baseTotalPrice);
    }
    return selectedBreakdown.reduce((sum, item) => sum + Number(item.basePrice || 0), 0);
  }, [activeHold, selectedBreakdown]);

  // Tổng tiền động trước voucher
  const dynamicSubtotal = useMemo(() => {
    if (activeHold && activeHold.isPriceLocked) {
      if (activeHold.dynamicTotalPrice !== undefined && activeHold.dynamicTotalPrice !== null) {
        return Number(activeHold.dynamicTotalPrice);
      }
      return Number(activeHold.lockedPrice || 0) + Number(activeHold.voucherDiscountAmount || 0);
    }
    if (appliedPromo && appliedPromo.dynamicTotalPrice !== undefined && appliedPromo.dynamicTotalPrice !== null) {
      return Number(appliedPromo.dynamicTotalPrice);
    }
    return selectedBreakdown.reduce((sum, item) => sum + Number(item.dynamicEffectivePrice || 0), 0);
  }, [activeHold, appliedPromo, selectedBreakdown]);

  const dynamicDiffAmount = dynamicSubtotal - anchorBaseSubtotal;

  // Số tiền giảm bởi voucher (tính chính xác theo per-slot & rào chắn sàn 60%)
  const discountAmount = useMemo(() => {
    if (activeHold && activeHold.isPriceLocked) {
      return Number(activeHold.voucherDiscountAmount || 0);
    }
    if (!appliedPromo || dynamicSubtotal <= 0) return 0;
    if (appliedPromo.voucherDiscountAmount !== undefined && appliedPromo.voucherDiscountAmount !== null) {
      return Number(appliedPromo.voucherDiscountAmount);
    }
    if (appliedPromo.discountAmount !== undefined && appliedPromo.discountAmount !== null) {
      return Number(appliedPromo.discountAmount);
    }
    const pct = Number(appliedPromo.discountPercentage ?? appliedPromo.discountPercent ?? 0);
    let disc = Math.round((dynamicSubtotal * pct) / 100);
    const max = Number(appliedPromo.maxDiscount || 0);
    if (max > 0 && disc > max) disc = max;
    return Math.min(disc, dynamicSubtotal);
  }, [activeHold, appliedPromo, dynamicSubtotal]);

  // Tổng tiền cuối cùng cần thanh toán (activeHold.lockedPrice ĐÃ trừ voucher & kẹp sàn 60% từ server!)
  const finalPrice = useMemo(() => {
    if (activeHold && activeHold.isPriceLocked && activeHold.lockedPrice !== undefined && activeHold.lockedPrice !== null) {
      return Number(activeHold.lockedPrice);
    }
    if (appliedPromo && appliedPromo.finalTotalPrice !== undefined && appliedPromo.finalTotalPrice !== null) {
      return Number(appliedPromo.finalTotalPrice);
    }
    return Math.max(0, dynamicSubtotal - discountAmount);
  }, [activeHold, appliedPromo, dynamicSubtotal, discountAmount]);

  const activeDiscountMode = useMemo(() => {
    const raw =
      (activeHold && activeHold.isPriceLocked ? activeHold.discountMode : null) ||
      appliedPromo?.discountMode ||
      appliedPromo?.discount_mode ||
      'PERCENTAGE';
    return String(raw).toUpperCase();
  }, [activeHold, appliedPromo]);

  const isCourtCreditActive = activeDiscountMode === 'COURT_CREDIT';

  const isFloorClamped = useMemo(() => {
    if (isCourtCreditActive) return false;
    if (activeHold && activeHold.isPriceLocked) return Boolean(activeHold.floorClamped);
    return Boolean(appliedPromo?.floorClamped);
  }, [activeHold, appliedPromo, isCourtCreditActive]);

  const activeBonusPerks = useMemo(() => {
    if (activeHold && activeHold.isPriceLocked) {
      return parseBonusPerks(activeHold.bonusPerks);
    }
    return parseBonusPerks(appliedPromo?.bonusPerks);
  }, [activeHold, appliedPromo]);

  const activeVoucherCode = useMemo(() => {
    if (activeHold && activeHold.isPriceLocked) {
      return activeHold.appliedVoucherCode || null;
    }
    return appliedPromo?.code || null;
  }, [activeHold, appliedPromo]);

  const activeCampaignCode = useMemo(() => {
    if (activeHold && activeHold.isPriceLocked) {
      return activeHold.appliedCampaignCode || null;
    }
    return appliedPromo?.campaignCode || null;
  }, [activeHold, appliedPromo]);

  // Giải phóng hold hiện tại nếu khách đổi khung giờ / đổi voucher / đóng modal
  const releaseCurrentHold = useCallback(async (tokenOverride) => {
    const token = tokenOverride || activeHoldRef.current?.holdToken;
    if (!token) return;
    try {
      await axios.post(`${API_BASE_URL}/api/booking-holds/release`, { holdToken: token });
    } catch {
      // Bỏ qua lỗi mạng khi giải phóng giữ chỗ
    }
  }, []);

  const handleCloseModal = async () => {
    if (activeHoldRef.current?.holdToken) {
      await releaseCurrentHold(activeHoldRef.current.holdToken);
      setActiveHold(null);
    }
    onClose();
  };

  // Kiểm tra & tính toán voucher theo từng khung giờ (POST /api/promotions/validate với Dual-Layer + 60% floor)
  const validateVoucherForSelectedSlots = useCallback(
    async (codeRaw, slotsList, { isAuto = false } = {}) => {
      const codeToUse = String(codeRaw || '').trim().toUpperCase();
      if (!codeToUse) {
        if (!isAuto) setPromoMessage({ type: 'error', text: 'Vui lòng nhập mã giảm giá!' });
        return null;
      }
      if (!Array.isArray(slotsList) || slotsList.length === 0) {
        if (!isAuto) {
          setPromoMessage({
            type: 'info',
            text: `Đã ghi nhận mã ${codeToUse}. Vui lòng chọn ít nhất một khung giờ để áp dụng!`,
          });
        }
        return null;
      }

      const sortedSlots = [...slotsList].sort();
      const slotsPayload = sortedSlots.map((h) => {
        const live = getLiveSlotPricingInfo(h);
        return {
          startTime: h,
          endTime: live.endTime || nextHourKey(h),
          basePrice: Number(live.basePrice),
          effectivePrice: Number(live.effectivePrice),
          dynamicEffectivePrice: Number(live.effectivePrice),
        };
      });
      const rawDynTotal = slotsPayload.reduce((sum, s) => sum + Number(s.dynamicEffectivePrice || 0), 0);

      setPromoLoading(true);
      if (!isAuto) setPromoMessage(null);

      try {
        const token = localStorage.getItem('token');
        if (token) {
          const res = await axios.post(
            `${API_BASE_URL}/api/promotions/validate`,
            {
              voucherCode: codeToUse,
              fieldId: Number(field.id),
              branchId: fieldBranchId,
              sportType: field.type || null,
              date: selectedDate,
              slots: slotsPayload,
            },
            { headers: getAuthHeaders() }
          );

          if (res.data?.valid) {
            const breakdown = Array.isArray(res.data.slotBreakdown)
              ? res.data.slotBreakdown.map((item) => mergeSlotVoucherFields(item, fieldBasePrice))
              : [];
            const resolvedCode = String(res.data.voucherCode || res.data.code || codeToUse).toUpperCase();
            const parsedPerks = parseBonusPerks(res.data.bonusPerks ?? res.data.bonusPerksJson);
            const resolvedDiscountMode = String(
              res.data.discountMode || res.data.discount_mode || 'PERCENTAGE'
            ).toUpperCase();
            const isCredit = resolvedDiscountMode === 'COURT_CREDIT';
            const fixedCreditAmt =
              res.data.fixedDiscountAmount ?? res.data.fixed_discount_amount ?? null;
            const resolvedDiscAmt = Number(res.data.voucherDiscountAmount ?? res.data.discountAmount ?? 0);

            const promoObj = {
              code: resolvedCode,
              voucherCode: resolvedCode,
              campaignCode: res.data.campaignCode || null,
              campaignTitle: res.data.campaignTitle || null,
              discountMode: resolvedDiscountMode,
              isCourtCredit: isCredit,
              fixedDiscountAmount: fixedCreditAmt !== null ? Number(fixedCreditAmt) : null,
              discountPercentage: Number(res.data.discountPercent ?? 0),
              discountPercent: Number(res.data.discountPercent ?? 0),
              maxDiscount: res.data.maxDiscountAmount ?? null,
              priceFloorPct: Number(res.data.priceFloorPct ?? 60),
              applicableTimeWindow: isCredit ? null : res.data.applicableTimeWindow || null,
              bonusPerks: parsedPerks,
              baseTotalPrice: Number(res.data.baseTotalPrice ?? anchorBaseSubtotal),
              dynamicTotalPrice: Number(res.data.dynamicTotalPrice ?? rawDynTotal),
              voucherDiscountAmount: resolvedDiscAmt,
              discountAmount: resolvedDiscAmt,
              finalTotalPrice: Number(res.data.finalTotalPrice ?? res.data.finalPrice ?? rawDynTotal),
              finalPrice: Number(res.data.finalTotalPrice ?? res.data.finalPrice ?? rawDynTotal),
              floorClamped: isCredit ? false : Boolean(res.data.floorClamped),
              qualifiedSlotCount: Number(res.data.qualifiedSlotCount ?? sortedSlots.length),
              totalSlotCount: Number(res.data.totalSlotCount ?? sortedSlots.length),
              slotBreakdown: breakdown,
            };

            setPromoCode(resolvedCode);
            setAppliedPromo(promoObj);
            setPromoMessage({
              type: 'success',
              text: isCredit
                ? `-${formatVND(promoObj.voucherDiscountAmount)} (Mã tín dụng bảo lưu 105% • ${resolvedCode}) — Không giới hạn khung giờ & sàn 60%!`
                : res.data.message ||
                  `Áp dụng mã ${resolvedCode} (-${promoObj.discountPercent}%): Giảm ${formatVND(
                    promoObj.voucherDiscountAmount
                  )}!`,
            });
            return promoObj;
          }
        } else {
          // Khách chưa đăng nhập -> ưu tiên preview chuẩn từ activeCampaigns (cùng công thức 60% floor), fallback /api/promotions/apply
          const matchedCamp = fieldCampaigns.find((c) => c.voucherCode === codeToUse);
          if (matchedCamp) {
            const localEval = evaluateCampaignLocallyForGuest(matchedCamp, slotsPayload);
            if (!localEval.ok) {
              setAppliedPromo(null);
              setPromoMessage({ type: isAuto ? 'info' : 'error', text: localEval.message });
              return null;
            }
            setPromoCode(localEval.data.code);
            setAppliedPromo(localEval.data);
            setPromoMessage({
              type: 'success',
              text: `Áp dụng mã ${localEval.data.code} (-${localEval.data.discountPercent}%) trên ${localEval.data.qualifiedSlotCount}/${localEval.data.totalSlotCount} khung giờ: Giảm ${formatVND(
                localEval.data.voucherDiscountAmount
              )}!`,
            });
            return localEval.data;
          }

          const legacyRes = await axios.post(`${API_BASE_URL}/api/promotions/apply`, {
            code: codeToUse,
            originalPrice: rawDynTotal,
          });
          if (legacyRes.data?.valid) {
            const parsedPerks = parseBonusPerks(legacyRes.data.bonusPerks);
            const resolvedDiscountMode = String(
              legacyRes.data.discountMode || legacyRes.data.discount_mode || 'PERCENTAGE'
            ).toUpperCase();
            const isCredit = resolvedDiscountMode === 'COURT_CREDIT';
            const fixedCreditAmt =
              legacyRes.data.fixedDiscountAmount ?? legacyRes.data.fixed_discount_amount ?? null;
            const resolvedDiscAmt = Number(legacyRes.data.discountAmount || 0);
            const promoObj = {
              code: legacyRes.data.code,
              voucherCode: legacyRes.data.voucherCode || legacyRes.data.code,
              campaignCode: legacyRes.data.campaignCode || null,
              discountMode: resolvedDiscountMode,
              isCourtCredit: isCredit,
              fixedDiscountAmount: fixedCreditAmt !== null ? Number(fixedCreditAmt) : null,
              discountPercentage: Number(legacyRes.data.discountPercentage ?? 0),
              discountPercent: Number(legacyRes.data.discountPercentage ?? 0),
              maxDiscount: legacyRes.data.maxDiscount,
              bonusPerks: parsedPerks,
              dynamicTotalPrice: rawDynTotal,
              voucherDiscountAmount: resolvedDiscAmt,
              discountAmount: resolvedDiscAmt,
              finalTotalPrice: Number(legacyRes.data.finalPrice ?? rawDynTotal),
              finalPrice: Number(legacyRes.data.finalPrice ?? rawDynTotal),
              floorClamped: false,
              slotBreakdown: [],
            };
            setPromoCode(promoObj.code);
            setAppliedPromo(promoObj);
            setPromoMessage({
              type: 'success',
              text: isCredit
                ? `-${formatVND(promoObj.voucherDiscountAmount)} (Mã tín dụng bảo lưu 105% • ${promoObj.code})`
                : `Áp dụng mã ${promoObj.code} (-${promoObj.discountPercent}%): Giảm ${formatVND(
                    promoObj.voucherDiscountAmount
                  )}!`,
            });
            return promoObj;
          }
        }
      } catch (err) {
        const errStatus = err.response?.status;
        // Nếu JWT hết hạn (401) -> fallback preview local nếu khớp campaign đang active
        if (errStatus === 401) {
          const matchedCamp = fieldCampaigns.find((c) => c.voucherCode === codeToUse);
          if (matchedCamp) {
            const localEval = evaluateCampaignLocallyForGuest(matchedCamp, slotsPayload);
            if (localEval.ok) {
              setPromoCode(localEval.data.code);
              setAppliedPromo(localEval.data);
              setPromoMessage({
                type: 'success',
                text: `Tạm tính mã ${localEval.data.code} (-${localEval.data.discountPercent}%): Giảm ${formatVND(
                  localEval.data.voucherDiscountAmount
                )} (đăng nhập để giữ chỗ & khóa giá)!`,
              });
              return localEval.data;
            }
          }
        }
        setAppliedPromo(null);
        const msg =
          err.response?.data?.message || `Mã khuyến mãi "${codeToUse}" không hợp lệ hoặc chưa khớp khung giờ đã chọn!`;
        setPromoMessage({
          type: isAuto ? 'info' : 'error',
          text: msg,
        });
      } finally {
        setPromoLoading(false);
      }
      return null;
    },
    [field.id, field.type, fieldBranchId, fieldBasePrice, selectedDate, getLiveSlotPricingInfo, fieldCampaigns, anchorBaseSubtotal]
  );

  // Tự động áp dụng lại / kiểm tra prefilledVoucher khi khách chọn hoặc đổi khung giờ (chưa khóa hold)
  useEffect(() => {
    if (activeHold?.isPriceLocked) return;
    if (selectedSlots.length === 0) {
      if (appliedPromo) setAppliedPromo(null);
      lastValidatedSignatureRef.current = '';
      return;
    }

    const candidateCode =
      appliedPromo?.code ||
      (!userClearedVoucherRef.current && promoCode.trim()
        ? promoCode.trim().toUpperCase()
        : '');
    if (!candidateCode) return;

    // Chỉ tự động validate nếu đã từng áp dụng HOẶC trùng prefilledVoucher / campaign hợp lệ của sân
    const shouldAutoValidate =
      Boolean(appliedPromo?.code) ||
      (normalizedPrefill && candidateCode === normalizedPrefill) ||
      fieldCampaigns.some((c) => c.voucherCode === candidateCode);
    if (!shouldAutoValidate) return;

    const sig = `${candidateCode}|${selectedSlots.join(',')}|${selectedDate}|${Object.keys(slotPriceMap).length}`;
    if (lastValidatedSignatureRef.current === sig) return;
    lastValidatedSignatureRef.current = sig;

    validateVoucherForSelectedSlots(candidateCode, selectedSlots, { isAuto: true });
  }, [
    selectedSlots,
    selectedDate,
    activeHold?.isPriceLocked,
    appliedPromo,
    promoCode,
    normalizedPrefill,
    fieldCampaigns,
    slotPriceMap,
    validateVoucherForSelectedSlots,
  ]);

  // Xử lý bật/tắt chọn một khung giờ
  const handleToggleSlot = async (hour) => {
    const ownHoldSlots = activeHold?.slots || [];
    const isBooked = bookedSlots.includes(hour) && !ownHoldSlots.includes(hour);
    const isHeldByOther = heldSlots.includes(hour) && !ownHoldSlots.includes(hour);
    const isTournamentBlocked = Boolean(tournamentBlockedMap[hour]);
    if (isBooked || isHeldByOther || isTournamentBlocked) return;

    // Nếu đang giữ chỗ khóa giá và khách thay đổi khung giờ -> giải phóng khóa cũ để tạo lại chuẩn xác
    if (activeHold?.holdToken) {
      await releaseCurrentHold(activeHold.holdToken);
      setActiveHold(null);
      setHoldError(null);
    }

    setSelectedSlots((prev) => {
      if (prev.includes(hour)) {
        return prev.filter((h) => h !== hour);
      }
      return [...prev, hour].sort();
    });
  };

  const handleClearSelection = async () => {
    if (activeHold?.holdToken) {
      await releaseCurrentHold(activeHold.holdToken);
      setActiveHold(null);
    }
    setSelectedSlots([]);
    setAppliedPromo(null);
    setHoldError(null);
    lastValidatedSignatureRef.current = '';
  };

  // Tạo phiên giữ chỗ & khóa giá 5-10 phút (POST /api/booking-holds/hold) kèm voucherCode + 60% floor + bonusPerks
  const createHoldLock = async (userObj, voucherOverride) => {
    const sorted = [...selectedSlots].sort();
    if (sorted.length === 0) return null;

    const slotsPayload = sorted.map((h) => ({
      startTime: h,
      endTime: nextHourKey(h),
    }));
    const timeSlotsPayload = slotsPayload.map((s) => `${s.startTime}-${s.endTime}`);
    const voucherToSend =
      voucherOverride !== undefined
        ? voucherOverride
        : appliedPromo?.code || undefined;

    const activeAttribution = getActiveAttributionToken();

    const res = await axios.post(
      `${API_BASE_URL}/api/booking-holds/hold`,
      {
        fieldId: Number(field.id),
        userId: Number(userObj.id),
        branchId: fieldBranchId ?? undefined,
        sportType: field.type || undefined,
        date: selectedDate,
        startTime: slotsPayload[0].startTime,
        endTime: slotsPayload[slotsPayload.length - 1].endTime,
        slots: slotsPayload,
        timeSlots: timeSlotsPayload,
        voucherCode: voucherToSend,
        promoCode: voucherToSend,
        attribution_campaign_code: activeAttribution?.campaign_code || undefined,
        attribution_placement: activeAttribution?.placement || undefined,
        attribution_variant: activeAttribution?.variant || undefined,
        attribution: activeAttribution || undefined,
      },
      { headers: getAuthHeaders() }
    );

    if (!res.data?.success) {
      throw new Error(res.data?.message || 'Không thể giữ chỗ cho khung giờ đã chọn!');
    }

    const breakdownRaw = Array.isArray(res.data.slotBreakdown)
      ? res.data.slotBreakdown
      : Array.isArray(res.data.slot_breakdown)
      ? res.data.slot_breakdown
      : selectedBreakdown;

    const mergedBreakdown = breakdownRaw.map((item) => mergeSlotVoucherFields(item, fieldBasePrice));

    const computedLockedPrice =
      res.data.lockedPrice !== undefined && res.data.lockedPrice !== null
        ? Number(res.data.lockedPrice)
        : res.data.finalLockedAmount !== undefined && res.data.finalLockedAmount !== null
        ? Number(res.data.finalLockedAmount)
        : finalPrice;

    const computedBaseTotal =
      res.data.baseTotalPrice !== undefined && res.data.baseTotalPrice !== null
        ? Number(res.data.baseTotalPrice)
        : anchorBaseSubtotal;

    const computedVoucherDiscount = Number(res.data.voucherDiscountAmount ?? 0);
    const computedDynamicTotal =
      res.data.dynamicTotalPrice !== undefined && res.data.dynamicTotalPrice !== null
        ? Number(res.data.dynamicTotalPrice)
        : computedLockedPrice + computedVoucherDiscount;

    const resolvedBonusPerks = parseBonusPerks(res.data.bonusPerks ?? res.data.bonus_perks_json);

    const resolvedHoldDiscountMode = String(
      res.data.discountMode || res.data.discount_mode || appliedPromo?.discountMode || 'PERCENTAGE'
    ).toUpperCase();
    const holdIsCredit = resolvedHoldDiscountMode === 'COURT_CREDIT';

    const holdData = {
      holdToken: res.data.holdToken || res.data.hold_token,
      lockToken: res.data.lockToken || res.data.lock_token,
      expiresAt: res.data.expiresAt || res.data.expires_at || new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      lockedPrice: computedLockedPrice,
      finalLockedAmount: computedLockedPrice,
      baseTotalPrice: computedBaseTotal,
      dynamicTotalPrice: computedDynamicTotal,
      voucherDiscountAmount: computedVoucherDiscount,
      discountMode: resolvedHoldDiscountMode,
      isCourtCredit: holdIsCredit,
      floorClamped: holdIsCredit ? false : Boolean(res.data.floorClamped),
      appliedVoucherCode: res.data.appliedVoucherCode || voucherToSend || null,
      appliedCampaignCode: res.data.appliedCampaignCode || appliedPromo?.campaignCode || null,
      bonusPerks: resolvedBonusPerks,
      slotBreakdown: mergedBreakdown,
      isPriceLocked: res.data.isPriceLocked !== false,
      slots: sorted,
    };

    setActiveHold(holdData);
    setHoldError(null);
    return holdData;
  };

  // Nút "Giữ chỗ & Khóa giá" chủ động cho khách hàng
  const handleHoldAndLockPrice = async () => {
    if (selectedSlots.length === 0) {
      setHoldError('Vui lòng chọn ít nhất một khung giờ còn trống!');
      return;
    }

    const userStr = localStorage.getItem('user');
    const user = userStr ? JSON.parse(userStr) : null;
    if (!user || !user.id) {
      alert('Bạn cần đăng nhập để giữ chỗ & khóa giá sân!');
      navigate('/login');
      return;
    }

    setHoldLoading(true);
    setHoldError(null);
    try {
      await createHoldLock(user);
    } catch (err) {
      const msg =
        err.response?.data?.message || err.message || 'Khung giờ vừa có người giữ chỗ. Vui lòng chọn lại!';
      setHoldError(msg);
      fetchSlotData({ silent: true });
    } finally {
      setHoldLoading(false);
    }
  };

  // Áp dụng mã giảm giá (nút Áp dụng hoặc bấm chip chiến dịch)
  const handleApplyPromo = async (codeOverride) => {
    const codeToUse = (codeOverride !== undefined ? codeOverride : promoCode).trim().toUpperCase();
    userClearedVoucherRef.current = false;
    if (codeOverride !== undefined) {
      setPromoCode(codeToUse);
    }

    // Nếu đang có phiên hold cũ chưa áp mã mới -> giải phóng để khóa lại chính xác
    if (activeHold?.holdToken) {
      await releaseCurrentHold(activeHold.holdToken);
      setActiveHold(null);
    }

    lastValidatedSignatureRef.current = `${codeToUse}|${selectedSlots.join(',')}|${selectedDate}|${Object.keys(slotPriceMap).length}`;
    await validateVoucherForSelectedSlots(codeToUse, selectedSlots, { isAuto: false });
  };

  const handleClearPromo = async () => {
    userClearedVoucherRef.current = true;
    lastValidatedSignatureRef.current = '';
    if (activeHold?.holdToken && activeHold?.appliedVoucherCode) {
      await releaseCurrentHold(activeHold.holdToken);
      setActiveHold(null);
    }
    setPromoCode('');
    setAppliedPromo(null);
    setPromoMessage(null);
  };

  // Xác nhận đặt các khung giờ đã chọn (tự động khóa giá nếu chưa giữ chỗ) và chuyển sang trang thanh toán
  const handleBooking = async () => {
    if (selectedSlots.length === 0) {
      alert('Vui lòng chọn ít nhất một khung giờ còn trống!');
      return;
    }

    const userStr = localStorage.getItem('user');
    const user = userStr ? JSON.parse(userStr) : null;

    if (!user || !user.id) {
      alert('Bạn cần đăng nhập để tiến hành đặt sân!');
      navigate('/login');
      return;
    }

    setConfirming(true);
    setHoldError(null);
    try {
      // Bước 1: Đảm bảo đã có phiên giữ chỗ & khóa giá trước khi confirm (trừ khi đã giữ còn hạn)
      let currentHold = activeHoldRef.current;
      const isHoldStillValid =
        currentHold &&
        currentHold.holdToken &&
        (!currentHold.expiresAt || new Date(currentHold.expiresAt).getTime() > Date.now());

      const voucherToUse = currentHold?.appliedVoucherCode || appliedPromo?.code || undefined;

      if (!isHoldStillValid) {
        try {
          currentHold = await createHoldLock(user, voucherToUse);
        } catch (holdErr) {
          if (holdErr.response?.status === 409) {
            const conflictMsg =
              holdErr.response?.data?.message || 'Khung giờ vừa được người khác giữ chỗ. Vui lòng chọn lại!';
            setHoldError(conflictMsg);
            fetchSlotData({ silent: true });
            setConfirming(false);
            return;
          }
          if (holdErr.response?.status === 400) {
            setHoldError(holdErr.response?.data?.message || 'Voucher không hợp lệ cho khung giờ đã chọn!');
            setConfirming(false);
            return;
          }
          currentHold = null;
        }
      }

      const sortedSlots = [...selectedSlots].sort();
      const timeSlotsPayload = sortedSlots.map((h) => `${h}-${nextHourKey(h)}`);
      const confirmedVoucherCode = currentHold?.appliedVoucherCode || appliedPromo?.code || undefined;
      const computedFinalForConfirm =
        currentHold?.lockedPrice !== undefined && currentHold?.lockedPrice !== null
          ? Number(currentHold.lockedPrice)
          : finalPrice;

      const activeAttribution = getActiveAttributionToken();

      const res = await axios.post(
        `${API_BASE_URL}/api/booking/confirm`,
        {
          fieldId: Number(field.id),
          userId: Number(user.id),
          date: selectedDate,
          slots: sortedSlots,
          timeSlots: timeSlotsPayload,
          time: sortedSlots.join(', '),
          price: computedFinalForConfirm,
          voucherCode: confirmedVoucherCode,
          promoCode: confirmedVoucherCode,
          holdToken: currentHold?.holdToken || undefined,
          lockToken: currentHold?.lockToken || undefined,
          attribution_campaign_code: activeAttribution?.campaign_code || undefined,
          attribution_placement: activeAttribution?.placement || undefined,
          attribution_variant: activeAttribution?.variant || undefined,
          attribution: activeAttribution || undefined,
        },
        { headers: getAuthHeaders() }
      );

      if (res.data.success) {
        onConfirm && onConfirm(field.name, sortedSlots.join(', '));

        const backendBreakdown =
          Array.isArray(res.data.slotBreakdown) && res.data.slotBreakdown.length > 0
            ? res.data.slotBreakdown
            : Array.isArray(currentHold?.slotBreakdown) && currentHold.slotBreakdown.length > 0
            ? currentHold.slotBreakdown
            : selectedBreakdown;

        const slotDetails = sortedSlots.map((h) => {
          const matched =
            backendBreakdown.find(
              (b) => normalizeHourKey(b.startTime || b.start_time || b.slot || '') === h
            ) || getSlotPricingInfo(h);
          const merged = mergeSlotVoucherFields(matched, fieldBasePrice, h);
          const backendItem = Array.isArray(res.data.slotDetails)
            ? res.data.slotDetails.find((sd) => normalizeHourKey(sd.slot || sd.startTime || '') === h)
            : null;
          const exactPrice =
            backendItem?.finalSlotPrice !== undefined
              ? Number(backendItem.finalSlotPrice)
              : backendItem?.price !== undefined
              ? Number(backendItem.price)
              : merged.finalSlotPrice;
          const dynPrice =
            backendItem?.dynamicEffectivePrice !== undefined
              ? Number(backendItem.dynamicEffectivePrice)
              : merged.dynamicEffectivePrice;

          return {
            slot: h,
            startTime: h,
            endTime: merged.endTime,
            label: `${h} - ${merged.endTime}`,
            price: exactPrice,
            effectivePrice: exactPrice,
            finalSlotPrice: exactPrice,
            dynamicEffectivePrice: dynPrice,
            basePrice: merged.basePrice,
            floorPrice: merged.floorPrice,
            floorClamped: Boolean(backendItem?.floorClamped ?? merged.floorClamped),
            voucherApplied: Boolean(backendItem?.voucherApplied ?? merged.voucherApplied),
            voucherDiscountAmount: Number(backendItem?.voucherDiscountAmount ?? merged.voucherDiscountAmount ?? 0),
            ineligibleReason: merged.ineligibleReason || null,
            changePercent: merged.changePercent,
            isDynamicPrice: merged.isDynamicPrice || dynPrice !== merged.basePrice,
            isDiscounted: dynPrice < merged.basePrice,
            isPeak: dynPrice > merged.basePrice,
            ruleName: merged.ruleName,
          };
        });

        const hasAnyDynamic = slotDetails.some((s) => s.isDynamicPrice);
        const resolvedOriginalPrice =
          res.data.originalPrice !== undefined ? Number(res.data.originalPrice) : dynamicSubtotal;
        const resolvedDiscount =
          res.data.voucherDiscountAmount !== undefined
            ? Number(res.data.voucherDiscountAmount)
            : res.data.discountAmount !== undefined
            ? Number(res.data.discountAmount)
            : discountAmount;
        const resolvedFinal =
          res.data.finalPrice !== undefined
            ? Number(res.data.finalPrice)
            : res.data.finalLockedAmount !== undefined
            ? Number(res.data.finalLockedAmount)
            : computedFinalForConfirm;
        const resolvedBonusPerks = parseBonusPerks(
          res.data.bonusPerks ?? currentHold?.bonusPerks ?? activeBonusPerks
        );
        const resolvedFloorClamped = Boolean(
          res.data.floorClamped ?? currentHold?.floorClamped ?? isFloorClamped
        );
        const resolvedAppliedVoucher =
          res.data.appliedVoucherCode || res.data.promoCode || confirmedVoucherCode || null;
        const resolvedAppliedCampaign =
          res.data.appliedCampaignCode || currentHold?.appliedCampaignCode || activeCampaignCode || null;

        navigate('/payment', {
          state: {
            fieldName: field.name,
            address: field.address,
            date: selectedDate,
            slots: sortedSlots,
            totalHours: sortedSlots.length,
            slotDetails,
            time: `${sortedSlots.join(', ')} - ${formatVNDate(selectedDate)}`,
            price: resolvedFinal,
            originalPrice: resolvedOriginalPrice,
            baseTotalPrice: currentHold?.baseTotalPrice ?? anchorBaseSubtotal,
            discountAmount: resolvedDiscount,
            promoCode: resolvedAppliedVoucher,
            appliedVoucherCode: resolvedAppliedVoucher,
            appliedCampaignCode: resolvedAppliedCampaign,
            floorClamped: resolvedFloorClamped,
            bonusPerks: resolvedBonusPerks,
            bookingId: res.data.bookingId,
            bookingCode: res.data.bookingCode,
            holdToken: currentHold?.holdToken || res.data.holdToken || null,
            lockToken: currentHold?.lockToken || res.data.lockToken || null,
            isPriceLocked: Boolean(currentHold?.isPriceLocked || res.data.isPriceLocked || hasAnyDynamic),
            holdExpiresAt: currentHold?.expiresAt || null,
            customerPhone: customerPhone.trim() || undefined,
            discountMode: activeDiscountMode,
            paid: Boolean(res.data.paid),
            qrCheckinToken: res.data.qrCheckinToken || null,
            attribution: activeAttribution || undefined,
          },
        });
        onClose();
      } else {
        alert('Lỗi từ máy chủ: ' + (res.data.message || 'Không xác định'));
      }
    } catch (error) {
      console.error('Đặt sân thất bại:', error.response?.data || error.message);
      const errMsg =
        error.response?.data?.message || 'Có lỗi xảy ra khi xác nhận đặt sân. Vui lòng thử lại!';
      setHoldError(errMsg);
      fetchSlotData({ silent: true });
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        background: 'rgba(0,0,0,0.85)',
        backdropFilter: 'blur(10px)',
        zIndex: 1100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '12px',
      }}
    >
      <div
        className="glass-card p-3 p-sm-4 p-md-5 w-100 touch-scroll"
        style={{
          maxWidth: '880px',
          maxHeight: '92vh',
          overflowY: 'auto',
          border: '1px solid var(--primary-neon)',
        }}
      >
        {/* Tiêu đề & Thông tin sân */}
        <div className="d-flex flex-column flex-sm-row justify-content-between align-items-start gap-3 mb-3 mb-md-4">
          <div className="flex-grow-1">
            <div className="d-flex align-items-center flex-wrap gap-2 mb-1">
              <h2 className="text-white fw-bold mb-0" style={{ fontSize: 'clamp(1.2rem, 3.5vw, 1.75rem)' }}>
                {field.name}
              </h2>
              {activeDynamicCount > 0 && (
                <span
                  className="badge rounded-pill d-inline-flex align-items-center gap-1"
                  style={{
                    background: 'rgba(16, 185, 129, 0.18)',
                    border: '1px solid rgba(16, 185, 129, 0.45)',
                    color: '#34d399',
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    padding: '4px 10px',
                  }}
                >
                  <Sparkles size={12} /> Giá động Live ({activeDynamicCount} khung giờ)
                </span>
              )}
              {fieldCampaigns.length > 0 && (
                <span
                  className="badge rounded-pill d-inline-flex align-items-center gap-1"
                  style={{
                    background: 'rgba(245, 158, 11, 0.2)',
                    border: '1px solid rgba(251, 191, 36, 0.5)',
                    color: '#fcd34d',
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    padding: '4px 10px',
                  }}
                >
                  <Gift size={12} /> {fieldCampaigns.length} chiến dịch ưu đãi
                </span>
              )}
            </div>
            <p className="text-muted small mb-0">
              📍 {field.address} • Giá niêm yết gốc: <strong className="text-white">{formatVND(fieldBasePrice)}/giờ</strong>
            </p>
          </div>
          <div className="d-flex align-items-center justify-content-between w-100 w-sm-auto gap-2">
            <span className="badge bg-success px-3 py-2 rounded-pill" style={{ fontSize: '0.85rem' }}>
              Lịch: {formatVNDate(selectedDate)}
            </span>
            <button onClick={handleCloseModal} className="btn-close btn-close-white ms-auto" aria-label="Đóng"></button>
          </div>
        </div>

        {/* Banner thông báo cập nhật giá / chiến dịch Real-time từ Socket.io */}
        {liveUpdateBanner && (
          <div
            className="mb-3 px-3 py-2 rounded-3 d-flex align-items-center justify-content-between gap-2 small fw-semibold"
            style={{
              background:
                liveUpdateBanner.type === 'protected'
                  ? 'rgba(16, 185, 129, 0.16)'
                  : 'rgba(56, 189, 248, 0.14)',
              border:
                liveUpdateBanner.type === 'protected'
                  ? '1px solid rgba(16, 185, 129, 0.45)'
                  : '1px solid rgba(56, 189, 248, 0.4)',
              color: liveUpdateBanner.type === 'protected' ? '#6ee7b7' : '#7dd3fc',
            }}
          >
            <span className="d-flex align-items-center gap-2">
              {liveUpdateBanner.type === 'protected' ? <ShieldCheck size={15} /> : <Sparkles size={15} />}
              {liveUpdateBanner.text}
            </span>
            <button
              type="button"
              onClick={() => setLiveUpdateBanner(null)}
              className="btn btn-sm p-0 border-0 bg-transparent text-white-50"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Banner trạng thái Đã khóa cố định mức giá ưu đãi & quà tặng trong thời gian giữ chỗ */}
        {activeHold && activeHold.isPriceLocked && (
          <div
            className="mb-3 px-3 py-2.5 rounded-3 d-flex flex-wrap align-items-center justify-content-between gap-2"
            style={{
              background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.2), rgba(6, 78, 59, 0.4))',
              border: '1.5px solid rgba(52, 211, 153, 0.6)',
            }}
          >
            <div className="d-flex align-items-center gap-2">
              <div
                className="d-flex align-items-center justify-content-center rounded-circle shrink-0"
                style={{ width: 30, height: 30, background: 'rgba(16, 185, 129, 0.28)', color: '#34d399' }}
              >
                <Lock size={14} />
              </div>
              <div>
                <div className="fw-bold d-flex align-items-center flex-wrap gap-2" style={{ color: '#6ee7b7', fontSize: '0.84rem' }}>
                  <span>🔒 Đã khóa cố định mức giá ưu đãi & quà tặng trong thời gian giữ chỗ</span>
                  <span
                    className="badge rounded-pill"
                    style={{
                      background: 'rgba(0,0,0,0.45)',
                      color: '#34d399',
                      border: '1px solid rgba(52,211,153,0.45)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    ⏱ {formatCountdown(holdRemainingSec)}
                  </span>
                </div>
                <div style={{ color: 'rgba(255,255,255,0.8)', fontSize: '0.73rem' }}>
                  Tổng thanh toán đã chốt cố định:{' '}
                  <strong className="text-white">{formatVND(activeHold.lockedPrice)}</strong> (
                  {activeHold.slots?.length || selectedSlots.length} khung giờ
                  {activeHold.appliedVoucherCode ? ` • Mã ${activeHold.appliedVoucherCode}` : ''})
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={async () => {
                await releaseCurrentHold();
                setActiveHold(null);
              }}
              className="btn btn-sm px-2.5 py-1"
              style={{
                background: 'rgba(255,255,255,0.08)',
                border: '1px solid rgba(255,255,255,0.18)',
                color: '#cbd5e1',
                borderRadius: '10px',
                fontSize: '0.72rem',
                fontWeight: 700,
              }}
            >
              Hủy giữ chỗ
            </button>
          </div>
        )}

        {/* Chú thích trạng thái */}
        <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-3">
          <h5 className="text-white mb-0" style={{ fontSize: 'clamp(0.95rem, 2.5vw, 1.15rem)' }}>
            1. Chọn các khung giờ đặt sân (06:00 - 22:00)
          </h5>
          <div className="d-flex align-items-center flex-wrap gap-2.5 small text-white-50" style={{ fontSize: '0.74rem' }}>
            <span className="d-flex align-items-center gap-1">
              <span className="d-inline-block rounded-circle" style={{ width: 9, height: 9, background: '#2ecc71' }}></span>
              Đang chọn
            </span>
            <span className="d-flex align-items-center gap-1">
              <span
                className="badge"
                style={{ background: 'rgba(16,185,129,0.22)', color: '#34d399', border: '1px solid rgba(16,185,129,0.45)', fontSize: '0.62rem' }}
              >
                -%
              </span>
              Giảm giá
            </span>
            <span className="d-flex align-items-center gap-1">
              <span
                className="badge"
                style={{ background: 'rgba(245,158,11,0.22)', color: '#fcd34d', border: '1px solid rgba(251,191,36,0.5)', fontSize: '0.62rem' }}
              >
                🎁 Ưu đãi
              </span>
              Chiến dịch + Quà tặng
            </span>
            <span className="d-flex align-items-center gap-1">
              <span
                className="badge"
                style={{ background: 'rgba(249,115,22,0.22)', color: '#fb923c', border: '1px solid rgba(249,115,22,0.45)', fontSize: '0.62rem' }}
              >
                +% Giờ vàng
              </span>
              Giờ vàng
            </span>
            <span className="d-flex align-items-center gap-1">
              <span className="d-inline-block rounded-circle" style={{ width: 9, height: 9, background: '#64748b' }}></span>
              Đã đặt
            </span>
            <span className="d-flex align-items-center gap-1">
              <span
                className="badge"
                style={{ background: 'rgba(180,83,9,0.28)', color: '#fcd34d', border: '1px solid rgba(251,191,36,0.55)', fontSize: '0.6rem' }}
              >
                🏆 Giải đấu
              </span>
              Bận giải đấu
            </span>
          </div>
        </div>

        {/* Lưới chọn khung giờ */}
        {loading ? (
          <div className="text-center py-5">
            <div className="spinner-border text-success" role="status"></div>
            <p className="text-white mt-3">Đang cập nhật lịch trống & bảng giá trực tiếp...</p>
          </div>
        ) : (
          <div className="row g-2 g-sm-2.5">
            {hours.length > 0 ? (
              hours.map((hour) => {
                const ownHoldSlots = activeHold?.slots || [];
                const tournamentBlockReason = tournamentBlockedMap[hour] || null;
                const isTournamentBlocked = Boolean(tournamentBlockReason);
                const isBooked = bookedSlots.includes(hour) && !ownHoldSlots.includes(hour);
                const isHeldByOther = heldSlots.includes(hour) && !ownHoldSlots.includes(hour);
                const isDisabled = isBooked || isHeldByOther || isTournamentBlocked;
                const isSelected = selectedSlots.includes(hour);
                const slotInfo = getSlotPricingInfo(hour);
                const dynPrice = Number(slotInfo.dynamicEffectivePrice ?? slotInfo.effectivePrice ?? fieldBasePrice);
                const isDiscounted = !isDisabled && dynPrice < slotInfo.basePrice;
                const isPeakSurcharge = !isDisabled && dynPrice > slotInfo.basePrice;
                const absPct = Math.abs(Math.round(slotInfo.changePercent || 0));
                const slotPromo = !isDisabled ? getSlotCampaignPromo(hour) : null;
                const slotPromoPerks = slotPromo?.bonusPerks || [];
                const slotPromoLabel = slotPromo
                  ? `🎁 -${slotPromo.discountPercent}%${
                      slotPromoPerks.length > 0 ? ` + ${slotPromoPerks[0]}` : ''
                    }`
                  : '';

                return (
                  <div key={hour} className="col-6 col-sm-4 col-md-3">
                    <button
                      type="button"
                      disabled={isDisabled}
                      onClick={() => handleToggleSlot(hour)}
                      title={
                        isTournamentBlocked
                          ? tournamentBlockReason
                          : slotPromo
                          ? `${slotPromo.bannerHeadline || slotPromo.campaignTitle} (Mã: ${slotPromo.voucherCode})${
                              slotPromoPerks.length > 0 ? ` • Quà tặng: ${slotPromoPerks.join(', ')}` : ''
                            }`
                          : undefined
                      }
                      className={`w-100 py-2 px-2 rounded-3 border transition-all position-relative ${
                        isTournamentBlocked
                          ? 'cursor-not-allowed text-white'
                          : isDisabled
                          ? 'bg-secondary opacity-50 border-0 cursor-not-allowed'
                          : isSelected
                          ? 'text-white shadow-lg scale-105'
                          : 'text-white hover-neon'
                      }`}
                      style={{
                        minHeight: slotPromo || isTournamentBlocked ? '92px' : '78px',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '3px',
                        background: isTournamentBlocked
                          ? 'linear-gradient(145deg, rgba(120, 53, 15, 0.42), rgba(30, 27, 75, 0.55))'
                          : isDisabled
                          ? undefined
                          : isSelected
                          ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.92), rgba(5, 150, 105, 0.92))'
                          : slotPromo
                          ? 'linear-gradient(145deg, rgba(6, 78, 59, 0.42), rgba(120, 53, 15, 0.25))'
                          : isDiscounted
                          ? 'rgba(6, 78, 59, 0.35)'
                          : isPeakSurcharge
                          ? 'rgba(124, 45, 18, 0.28)'
                          : '#111827',
                        borderColor: isTournamentBlocked
                          ? 'rgba(251, 191, 36, 0.55)'
                          : isDisabled
                          ? 'transparent'
                          : isSelected
                          ? '#34d399'
                          : slotPromo
                          ? 'rgba(251, 191, 36, 0.55)'
                          : isDiscounted
                          ? 'rgba(16, 185, 129, 0.45)'
                          : isPeakSurcharge
                          ? 'rgba(249, 115, 22, 0.45)'
                          : 'rgba(148, 163, 184, 0.25)',
                      }}
                    >
                      {/* Hàng 1: Khung giờ + check */}
                      <div className="d-flex align-items-center justify-content-center gap-1 flex-wrap">
                        <span style={{ fontSize: '0.82rem', fontWeight: 800 }}>
                          {formatTimeRange(hour, slotInfo.endTime)}
                        </span>
                        {isSelected && <Check size={13} strokeWidth={3} />}
                      </div>

                      {/* Hàng 2: Badge Chiến dịch + Quà tặng trong applicable_time_window */}
                      {slotPromo && (
                        <span
                          className="badge rounded-pill"
                          style={{
                            maxWidth: '100%',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            background: isSelected
                              ? 'rgba(0, 0, 0, 0.34)'
                              : 'linear-gradient(135deg, rgba(245, 158, 11, 0.25), rgba(16, 185, 129, 0.25))',
                            color: isSelected ? '#fef3c7' : '#fcd34d',
                            border: isSelected
                              ? '1px solid rgba(254, 243, 199, 0.45)'
                              : '1px solid rgba(251, 191, 36, 0.55)',
                            fontSize: '0.58rem',
                            fontWeight: 800,
                            padding: '2px 6px',
                          }}
                        >
                          {slotPromoLabel}
                        </span>
                      )}

                      {/* Hàng 3: Badge Giá động AI (giảm giá hoặc Giờ vàng) */}
                      {!isDisabled && isDiscounted && absPct > 0 && (
                        <span
                          className="badge rounded-pill"
                          style={{
                            background: isSelected ? 'rgba(0,0,0,0.28)' : 'rgba(16, 185, 129, 0.22)',
                            color: isSelected ? '#ecfdf5' : '#34d399',
                            border: isSelected
                              ? '1px solid rgba(255,255,255,0.35)'
                              : '1px solid rgba(16, 185, 129, 0.5)',
                            fontSize: '0.6rem',
                            fontWeight: 800,
                            padding: '1px 6px',
                          }}
                        >
                          AI -{absPct}%
                        </span>
                      )}

                      {!isDisabled && isPeakSurcharge && absPct > 0 && (
                        <span
                          className="badge rounded-pill"
                          style={{
                            background: isSelected ? 'rgba(0,0,0,0.28)' : 'rgba(249, 115, 22, 0.22)',
                            color: isSelected ? '#fff7ed' : '#fb923c',
                            border: isSelected
                              ? '1px solid rgba(255,255,255,0.35)'
                              : '1px solid rgba(249, 115, 22, 0.5)',
                            fontSize: '0.6rem',
                            fontWeight: 800,
                            padding: '1px 6px',
                          }}
                        >
                          +{absPct}% Giờ vàng
                        </span>
                      )}

                      {/* Hàng 4: Giá thực tế & Giá gốc gạch ngang */}
                      {isDisabled ? (
                        isTournamentBlocked ? (
                          <div className="d-flex flex-column align-items-center gap-0.5 mt-0.5">
                            <span
                              className="badge rounded-pill d-inline-flex align-items-center gap-1"
                              style={{
                                background: 'rgba(245, 158, 11, 0.25)',
                                border: '1px solid rgba(251, 191, 36, 0.65)',
                                color: '#fde68a',
                                fontSize: '0.58rem',
                                fontWeight: 900,
                                padding: '2px 6px',
                              }}
                            >
                              <Trophy size={9} /> GIẢI ĐẤU
                            </span>
                            <span
                              style={{
                                fontSize: '0.58rem',
                                fontWeight: 700,
                                color: 'rgba(254, 243, 199, 0.85)',
                                maxWidth: '100%',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              Bận — Giải đấu
                            </span>
                          </div>
                        ) : (
                          <div style={{ fontSize: '0.68rem', fontWeight: 700, opacity: 0.85, marginTop: '2px' }}>
                            {isBooked ? 'ĐÃ ĐẶT' : 'ĐANG GIỮ'}
                          </div>
                        )
                      ) : (
                        <div className="d-flex align-items-center justify-content-center gap-1 flex-wrap mt-0.5">
                          {(isDiscounted || (isSelected && slotInfo.voucherApplied)) && (
                            <span
                              style={{
                                fontSize: '0.62rem',
                                textDecoration: 'line-through',
                                color: isSelected ? 'rgba(255,255,255,0.72)' : '#94a3b8',
                                fontWeight: 600,
                              }}
                            >
                              {formatVND(isSelected && slotInfo.voucherApplied ? dynPrice : slotInfo.basePrice)}
                            </span>
                          )}
                          <span
                            style={{
                              fontSize: isDiscounted ? '0.78rem' : '0.74rem',
                              fontWeight: 800,
                              color: isSelected
                                ? '#ffffff'
                                : isDiscounted
                                ? '#34d399'
                                : isPeakSurcharge
                                ? '#fdba74'
                                : '#e2e8f0',
                            }}
                          >
                            {formatVND(isSelected ? slotInfo.finalSlotPrice : dynPrice)}
                          </span>
                        </div>
                      )}
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="col-12 text-center py-4">
                <p
                  className="text-warning mb-0 border border-warning border-opacity-25 rounded-3 py-3"
                  style={{ background: 'rgba(241,196,15,0.05)' }}
                >
                  ⚠️ Hiện tại đã hết khung giờ có thể đặt cho ngày này. Vui lòng chọn ngày khác!
                </p>
              </div>
            )}
          </div>
        )}

        {/* Bảng chi tiết từng khung giờ đã chọn (Multi-slot breakdown + Voucher + Sàn 60% + Quà tặng) */}
        {selectedBreakdown.length > 0 && (
          <div
            className="mt-3 p-3 rounded-3"
            style={{
              background: 'rgba(15, 23, 42, 0.88)',
              border: '1px solid rgba(46, 204, 113, 0.35)',
            }}
          >
            <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-2">
              <div className="d-flex align-items-center flex-wrap gap-2">
                <span className="badge bg-success text-dark fw-bold px-2.5 py-1">
                  {selectedBreakdown.length} khung giờ đã chọn
                </span>
                {activeHold?.isPriceLocked && (
                  <span
                    className="badge rounded-pill d-inline-flex align-items-center gap-1"
                    style={{
                      background: 'rgba(16, 185, 129, 0.2)',
                      color: '#6ee7b7',
                      border: '1px solid rgba(52, 211, 153, 0.45)',
                      fontSize: '0.7rem',
                    }}
                  >
                    <Lock size={10} /> Đã khóa giá & quà tặng
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handleClearSelection}
                className="btn btn-sm text-danger p-0 fw-semibold text-decoration-underline"
                style={{ fontSize: '0.76rem' }}
              >
                Bỏ chọn tất cả
              </button>
            </div>

            <div className="d-flex flex-column gap-1.5">
              {selectedBreakdown.map((item) => {
                const absPct = Math.abs(Math.round(item.changePercent || 0));
                const hasVoucherOnSlot = Boolean(item.voucherApplied);
                const slotVoucherDisc = Number(item.voucherDiscountAmount || 0);

                return (
                  <div
                    key={item.slot}
                    className="d-flex align-items-center justify-content-between gap-2 px-2.5 py-2 rounded-2 flex-wrap"
                    style={{
                      background: hasVoucherOnSlot
                        ? 'rgba(16, 185, 129, 0.08)'
                        : 'rgba(255,255,255,0.04)',
                      border: hasVoucherOnSlot
                        ? '1px solid rgba(52, 211, 153, 0.3)'
                        : '1px solid rgba(255,255,255,0.07)',
                      fontSize: '0.78rem',
                    }}
                  >
                    <div className="d-flex align-items-center gap-1.5 flex-wrap">
                      <span className="text-white fw-bold">
                        <Clock size={12} className="me-1 text-success" />
                        {item.label}
                      </span>
                      {item.isDynamicDiscounted && absPct > 0 && (
                        <span
                          className="badge rounded-pill"
                          style={{
                            background: 'rgba(16, 185, 129, 0.2)',
                            color: '#34d399',
                            border: '1px solid rgba(16, 185, 129, 0.4)',
                            fontSize: '0.62rem',
                          }}
                        >
                          <TrendingDown size={10} className="me-1" />AI -{absPct}%
                        </span>
                      )}
                      {item.isPeak && absPct > 0 && (
                        <span
                          className="badge rounded-pill"
                          style={{
                            background: 'rgba(249, 115, 22, 0.2)',
                            color: '#fb923c',
                            border: '1px solid rgba(249, 115, 22, 0.4)',
                            fontSize: '0.62rem',
                          }}
                        >
                          <Flame size={10} className="me-1" />+{absPct}% Giờ vàng
                        </span>
                      )}
                      {hasVoucherOnSlot && (
                        <span
                          className="badge rounded-pill"
                          style={{
                            background: 'rgba(245, 158, 11, 0.22)',
                            color: '#fcd34d',
                            border: '1px solid rgba(251, 191, 36, 0.45)',
                            fontSize: '0.62rem',
                          }}
                        >
                          {slotVoucherDisc > 0 ? `Voucher -${formatVND(slotVoucherDisc)}` : 'Đủ điều kiện ưu đãi'}
                        </span>
                      )}
                      {item.floorClamped && (
                        <span
                          className="badge rounded-pill"
                          style={{
                            background: 'rgba(56, 189, 248, 0.18)',
                            color: '#7dd3fc',
                            border: '1px solid rgba(56, 189, 248, 0.45)',
                            fontSize: '0.62rem',
                          }}
                        >
                          Sàn 60%
                        </span>
                      )}
                      {activeVoucherCode && !hasVoucherOnSlot && item.ineligibleReason && (
                        <span
                          className="badge rounded-pill"
                          style={{
                            background: 'rgba(148, 163, 184, 0.14)',
                            color: '#94a3b8',
                            border: '1px solid rgba(148, 163, 184, 0.28)',
                            fontSize: '0.62rem',
                          }}
                        >
                          {item.ineligibleReason}
                        </span>
                      )}
                    </div>

                    <div className="d-flex align-items-center gap-2 ms-auto">
                      {hasVoucherOnSlot && item.dynamicEffectivePrice > item.finalSlotPrice ? (
                        <>
                          <span className="text-decoration-line-through" style={{ color: '#94a3b8', fontSize: '0.72rem' }}>
                            {formatVND(item.dynamicEffectivePrice)}
                          </span>
                          <span className="fw-bold" style={{ color: '#34d399' }}>
                            {formatVND(item.finalSlotPrice)}
                          </span>
                        </>
                      ) : (
                        <>
                          {item.isDynamicDiscounted && (
                            <span className="text-decoration-line-through" style={{ color: '#94a3b8', fontSize: '0.72rem' }}>
                              {formatVND(item.basePrice)}
                            </span>
                          )}
                          <span
                            className="fw-bold"
                            style={{
                              color: item.isDynamicDiscounted ? '#34d399' : item.isPeak ? '#fdba74' : '#ffffff',
                            }}
                          >
                            {formatVND(item.finalSlotPrice)}
                          </span>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => handleToggleSlot(item.slot)}
                        className="btn btn-sm p-0 border-0 bg-transparent text-white-50"
                        title="Bỏ khung giờ này"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {dynamicDiffAmount !== 0 && (
              <div
                className="mt-2 pt-2 d-flex align-items-center justify-content-between flex-wrap gap-2"
                style={{ borderTop: '1px dashed rgba(255,255,255,0.12)', fontSize: '0.76rem' }}
              >
                <span style={{ color: '#94a3b8' }}>
                  So với giá niêm yết ({formatVND(anchorBaseSubtotal)}):
                </span>
                <span
                  className="fw-bold"
                  style={{ color: dynamicDiffAmount < 0 ? '#34d399' : '#fb923c' }}
                >
                  {dynamicDiffAmount < 0
                    ? `Tiết kiệm ${formatVND(Math.abs(dynamicDiffAmount))} từ giá ưu đãi AI`
                    : `+${formatVND(dynamicDiffAmount)} phụ phí khung giờ vàng`}
                </span>
              </div>
            )}

            {/* Minh bạch rào chắn chống giảm giá kép Giá sàn 60% */}
            {isFloorClamped && (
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

            {/* Hàng nổi bật Quà tặng kèm nhận khi Check-in tại sân */}
            {activeBonusPerks.length > 0 && (
              <div
                className="mt-2 px-2.5 py-2 rounded-2 d-flex align-items-center gap-2"
                style={{
                  background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.16), rgba(16, 185, 129, 0.14))',
                  border: '1px solid rgba(251, 191, 36, 0.5)',
                  color: '#fef3c7',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                }}
              >
                <Gift size={15} color="#fbbf24" className="shrink-0" />
                <span>
                  🎁 Quà tặng nhận khi Check-in tại sân: <strong style={{ color: '#fcd34d' }}>{activeBonusPerks.join(', ')}</strong>
                </span>
              </div>
            )}
          </div>
        )}

        {/* Thông báo lỗi giữ chỗ / xung đột */}
        {holdError && (
          <div
            className="mt-3 px-3 py-2 rounded-3 small fw-semibold d-flex align-items-center gap-2"
            style={{
              background: 'rgba(229, 0, 42, 0.18)',
              border: '1px solid rgba(229, 0, 42, 0.45)',
              color: '#fda4af',
            }}
          >
            <AlertCircle size={15} className="shrink-0" />
            <span>{holdError}</span>
          </div>
        )}

        {/* Đặc quyền VIP Hạng Vàng / Pro (tự động gắn vào đơn đặt sân) */}
        {isVipGoldOrPro && (
          <div
            className="mt-3 px-3.5 py-2.5 rounded-3 d-flex align-items-center gap-2.5"
            style={{
              background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.18), rgba(234, 179, 8, 0.1))',
              border: '1px solid rgba(251, 191, 36, 0.55)',
              color: '#fde68a',
              fontSize: '0.8rem',
              fontWeight: 800,
            }}
          >
            <Crown size={16} color="#facc15" className="shrink-0" />
            <span>
              👑 Đặc quyền Hạng {vipLoyaltyTier === 'PRO' ? 'Pro' : 'Vàng'}: Miễn phí mượn bóng/vợt tiêu chuẩn tại quầy (tự động áp dụng khi check-in)
            </span>
          </div>
        )}

        {/* 2. KHUNG NHẬP MÃ GIẢM GIÁ / VOUCHER KHUYẾN MÃI + QUICK-SELECT CHIPS */}
        <div
          className="mt-4 p-3.5 rounded-4"
          style={{
            background: '#0f172a',
            border: '1.5px solid rgba(46, 204, 113, 0.5)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)',
          }}
        >
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2.5">
            <span className="text-white fw-bold d-flex align-items-center gap-1.5" style={{ fontSize: '0.92rem' }}>
              <Tag size={16} color="#2ecc71" /> 2. Áp dụng Mã giảm giá / Voucher (Tùy chọn)
            </span>
            {activeVoucherCode && (
              <span
                className="badge rounded-pill"
                style={{
                  background: isCourtCreditActive ? '#f59e0b' : '#2ecc71',
                  color: '#052e16',
                  fontWeight: 800,
                  fontSize: '0.78rem',
                }}
              >
                {discountAmount > 0
                  ? isCourtCreditActive
                    ? `-${formatVND(discountAmount)} (Mã tín dụng bảo lưu 105%)`
                    : `Đã giảm -${formatVND(discountAmount)} (${activeVoucherCode})`
                  : `Đang áp mã ${activeVoucherCode}`}
              </span>
            )}
          </div>

          {/* Quick-select Campaign Voucher Chips */}
          {fieldCampaigns.length > 0 && (
            <div className="d-flex flex-wrap align-items-center gap-2 mb-2.5">
              <span style={{ color: '#94a3b8', fontSize: '0.72rem', fontWeight: 700 }}>
                Chọn nhanh ưu đãi sân:
              </span>
              {fieldCampaigns.map((camp) => {
                const isAppliedChip = activeVoucherCode === camp.voucherCode;
                return (
                  <button
                    key={camp.id || camp.campaignCode || camp.voucherCode}
                    type="button"
                    onClick={() => handleApplyPromo(camp.voucherCode)}
                    disabled={promoLoading}
                    className="btn btn-sm d-inline-flex align-items-center gap-1.5"
                    style={{
                      borderRadius: '999px',
                      padding: '4px 11px',
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      background: isAppliedChip
                        ? 'rgba(16, 185, 129, 0.28)'
                        : 'rgba(245, 158, 11, 0.14)',
                      border: isAppliedChip
                        ? '1px solid #34d399'
                        : '1px solid rgba(251, 191, 36, 0.5)',
                      color: isAppliedChip ? '#6ee7b7' : '#fde68a',
                    }}
                  >
                    <Gift size={12} />
                    <span>{camp.voucherCode}</span>
                    <span>(-{camp.discountPercent}%)</span>
                    {camp.applicableTimeWindow && (
                      <span style={{ opacity: 0.85 }}>• {camp.applicableTimeWindow}</span>
                    )}
                    {isAppliedChip && <Check size={12} />}
                  </button>
                );
              })}
            </div>
          )}

          <div className="d-flex gap-2">
            <input
              type="text"
              value={promoCode}
              onChange={(e) => {
                userClearedVoucherRef.current = false;
                setPromoCode(e.target.value.toUpperCase());
              }}
              onKeyDown={(e) => e.key === 'Enter' && handleApplyPromo()}
              placeholder="Nhập mã giảm giá của bạn (VD: WELCOME2026)..."
              className="booking-promo-input flex-grow-1"
              style={{
                background: '#060a12',
                color: '#ffffff',
                border: '1.5px solid rgba(148, 163, 184, 0.4)',
                borderRadius: 12,
                padding: '10px 14px',
                fontSize: '0.9rem',
                fontWeight: 700,
                letterSpacing: 0.5,
                outline: 'none',
              }}
            />
            {activeVoucherCode ? (
              <button
                type="button"
                onClick={handleClearPromo}
                className="btn fw-bold d-flex align-items-center gap-1 shrink-0"
                style={{
                  background: 'rgba(229,0,42,0.22)',
                  border: '1.5px solid #E5002A',
                  color: '#ff8a9b',
                  borderRadius: 12,
                  fontSize: '0.86rem',
                }}
              >
                <X size={15} /> Bỏ mã
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleApplyPromo()}
                disabled={promoLoading || selectedSlots.length === 0}
                className="btn fw-bold shrink-0 px-4"
                style={{
                  background: 'var(--primary-neon)',
                  color: '#052e16',
                  borderRadius: 12,
                  fontSize: '0.88rem',
                  fontWeight: 800,
                  boxShadow: '0 4px 12px rgba(46, 204, 113, 0.25)',
                }}
              >
                {promoLoading ? 'Đang kiểm tra...' : 'Áp dụng'}
              </button>
            )}
          </div>

          {promoMessage && (
            <div
              className="mt-2.5 px-3 py-2 rounded-3 small fw-bold"
              style={{
                background:
                  promoMessage.type === 'success'
                    ? 'rgba(46,204,113,0.18)'
                    : promoMessage.type === 'info'
                    ? 'rgba(245,158,11,0.16)'
                    : 'rgba(229,0,42,0.2)',
                border:
                  promoMessage.type === 'success'
                    ? '1px solid rgba(46,204,113,0.4)'
                    : promoMessage.type === 'info'
                    ? '1px solid rgba(251,191,36,0.42)'
                    : '1px solid rgba(229,0,42,0.4)',
                color:
                  promoMessage.type === 'success'
                    ? '#4ade80'
                    : promoMessage.type === 'info'
                    ? '#fde68a'
                    : '#fda4af',
              }}
            >
              {promoMessage.text}
            </div>
          )}

          {/* Số điện thoại nhận thông báo & ưu đãi (tự điền từ Poster chiến dịch nếu có) */}
          <div className="mt-3 pt-2.5" style={{ borderTop: '1px dashed rgba(148, 163, 184, 0.25)' }}>
            <label
              htmlFor="booking-customer-phone"
              className="d-flex align-items-center gap-1.5 mb-1.5 small fw-semibold"
              style={{ color: '#cbd5e1', fontSize: '0.78rem' }}
            >
              <Phone size={13} color="#34d399" /> Số điện thoại liên hệ đặt sân (Tùy chọn)
            </label>
            <input
              id="booking-customer-phone"
              type="tel"
              inputMode="tel"
              value={customerPhone}
              onChange={(e) => {
                const val = e.target.value;
                setCustomerPhone(val);
                try {
                  if (val.trim()) {
                    sessionStorage.setItem('sporty_campaign_phone', val.trim());
                  }
                } catch {
                  // ignore storage error
                }
              }}
              placeholder="Nhập số điện thoại liên hệ của bạn..."
              className="booking-promo-input w-100"
              style={{
                background: '#060a12',
                color: '#ffffff',
                border: '1.5px solid rgba(148, 163, 184, 0.32)',
                borderRadius: 12,
                padding: '9px 14px',
                fontSize: '0.86rem',
                fontWeight: 600,
                outline: 'none',
              }}
            />
          </div>
        </div>

        {/* 3. TỔNG KẾT & GIỮ CHỖ / XÁC NHẬN ĐẶT SÂN */}
        <div className="mt-4 d-flex flex-column flex-md-row justify-content-between align-items-stretch align-items-md-center gap-3 border-top border-secondary border-opacity-20 pt-3 pt-sm-4">
          <div className="text-white">
            {selectedSlots.length > 0 ? (
              <div>
                <p className="mb-1 small">
                  Khung giờ chọn: <span className="text-success fw-bold">{selectedSlots.join(', ')}</span>
                  <span className="text-white-50 ms-2">
                    ({selectedSlots.length} giờ • {formatVNDate(selectedDate)})
                  </span>
                </p>
                <div className="d-flex align-items-center gap-2 flex-wrap">
                  <span className="text-muted small">
                    {activeHold?.isPriceLocked ? 'Tổng tiền (Đã khóa cố định):' : 'Tổng tạm tính:'}
                  </span>
                  {discountAmount > 0 && (
                    <span className="text-muted small text-decoration-line-through">
                      {formatVND(dynamicSubtotal)}
                    </span>
                  )}
                  <span className="fw-black" style={{ color: 'var(--primary-neon)', fontSize: '1.28rem' }}>
                    {finalPrice === 0 && isCourtCreditActive ? '0đ (Miễn phí)' : formatVND(finalPrice)}
                  </span>
                  {discountAmount > 0 && (
                    <span
                      className="badge rounded-pill small"
                      style={{
                        background: isCourtCreditActive ? 'rgba(245,158,11,0.22)' : 'rgba(46,204,113,0.2)',
                        color: isCourtCreditActive ? '#fcd34d' : '#4ade80',
                        border: isCourtCreditActive
                          ? '1px solid rgba(251,191,36,0.5)'
                          : '1px solid rgba(46,204,113,0.4)',
                      }}
                    >
                      {isCourtCreditActive
                        ? `-${formatVND(discountAmount)} (Mã tín dụng bảo lưu 105%)`
                        : `Voucher -${formatVND(discountAmount)}`}
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-muted mb-0 italic text-white small" style={{ opacity: 0.6 }}>
                Vui lòng chọn ít nhất một khung giờ trống...
              </p>
            )}
          </div>

          <div className="d-flex flex-wrap gap-2 justify-content-end">
            <button
              type="button"
              onClick={handleCloseModal}
              className="btn px-3 text-white"
              style={{ background: 'rgba(255,255,255,0.1)', borderRadius: '30px', fontSize: '0.85rem' }}
            >
              HỦY
            </button>

            {selectedSlots.length > 0 && !activeHold && (
              <button
                type="button"
                disabled={holdLoading || confirming}
                onClick={handleHoldAndLockPrice}
                className="btn px-3 d-inline-flex align-items-center gap-1.5 fw-bold"
                style={{
                  borderRadius: '30px',
                  background: 'rgba(16, 185, 129, 0.16)',
                  border: '1.5px solid rgba(52, 211, 153, 0.65)',
                  color: '#6ee7b7',
                  fontSize: '0.84rem',
                }}
              >
                <Lock size={14} />
                {holdLoading ? 'Đang khóa giá...' : 'GIỮ CHỖ & KHÓA GIÁ'}
              </button>
            )}

            <button
              type="button"
              disabled={selectedSlots.length === 0 || confirming || holdLoading}
              onClick={handleBooking}
              className="btn btn-cta-primary px-4"
              style={{
                borderRadius: '30px',
                background: selectedSlots.length > 0 ? 'var(--primary-neon)' : 'rgba(255,255,255,0.15)',
                border: 'none',
                color: selectedSlots.length > 0 ? '#000' : 'rgba(255,255,255,0.4)',
                fontWeight: 800,
                fontSize: '0.86rem',
                cursor: selectedSlots.length > 0 ? 'pointer' : 'not-allowed',
                boxShadow: selectedSlots.length > 0 ? '0 4px 15px rgba(46,204,113,0.35)' : 'none',
              }}
            >
              {confirming
                ? 'ĐANG XÁC NHẬN...'
                : finalPrice === 0 && isCourtCreditActive
                ? '✅ XÁC NHẬN ĐẶT SÂN (0đ)'
                : 'XÁC NHẬN ĐẶT & THANH TOÁN'}
            </button>
          </div>
        </div>
      </div>

      <style>{`
        .hover-neon:hover {
          border-color: var(--primary-neon) !important;
          color: var(--primary-neon) !important;
          transform: translateY(-2px);
          box-shadow: 0 5px 15px rgba(46, 204, 113, 0.2);
        }
        .scale-105 { transform: scale(1.03); }
        .cursor-not-allowed { cursor: not-allowed !important; }
        .booking-promo-input::placeholder {
          color: #94a3b8 !important;
          opacity: 1 !important;
          font-weight: 500;
        }
        .booking-promo-input:focus {
          border-color: #2ecc71 !important;
          box-shadow: 0 0 0 3px rgba(46, 204, 113, 0.2) !important;
        }
      `}</style>
    </div>
  );
};

export default BookingModal;
