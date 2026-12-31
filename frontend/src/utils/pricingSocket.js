import { io } from 'socket.io-client';
import { SOCKET_URL } from './apiConfig';
import { formatDateOnly, vietnamDateKey } from './dateTime';

let sharedSocket = null;
const pricingListeners = new Set();
const marketingListeners = new Set();
const tournamentListeners = new Set();
const bookingListeners = new Set();
const slotListeners = new Set();
const recentEventCache = new Map();
const recentMarketingEventCache = new Map();
const recentTournamentEventCache = new Map();
const recentBookingEventCache = new Map();
const recentSlotEventCache = new Map();
const DEDUPE_WINDOW_MS = 450;

/**
 * Lấy ngày YYYY-MM-DD theo giờ Việt Nam để tra lịch sân.
 */
export function getLocalDateString(dateObj = new Date()) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  return vietnamDateKey(d) || vietnamDateKey();
}

export { formatDateOnly as formatVNDate };

export function formatVND(amount) {
  return `${Math.round(Number(amount || 0)).toLocaleString('vi-VN')}đ`;
}

export function normalizeHourKey(val) {
  if (!val) return '';
  const str = String(val).trim();
  const match = str.match(/(\d{1,2}):(\d{2})/);
  if (!match) return str.slice(0, 5);
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

export function nextHourKey(hourStr) {
  const clean = normalizeHourKey(hourStr);
  const h = parseInt(clean.split(':')[0], 10);
  if (Number.isNaN(h)) return clean;
  const endH = h + 1;
  return `${String(endH).padStart(2, '0')}:00`;
}

/**
 * Chuẩn hóa payload từ 'pricing:updated' và 'dynamic_prices_updated'
 */
function normalizePricingEvent(raw = {}, eventName = 'pricing:updated') {
  const fieldIds = Array.isArray(raw.fieldIds)
    ? raw.fieldIds.map((id) => Number(id)).filter((id) => !Number.isNaN(id))
    : Array.isArray(raw.field_ids)
    ? raw.field_ids.map((id) => Number(id)).filter((id) => !Number.isNaN(id))
    : Array.isArray(raw.items)
    ? Array.from(
        new Set(
          raw.items
            .map((it) => Number(it.fieldId ?? it.field_id))
            .filter((id) => !Number.isNaN(id) && id > 0)
        )
      )
    : [];

  const rawDate =
    raw.bookingDate ||
    raw.booking_date ||
    raw.date ||
    (Array.isArray(raw.items) && (raw.items[0]?.bookingDate || raw.items[0]?.booking_date || raw.items[0]?.slotDate)) ||
    null;

  const versionTag =
    raw.versionTag ||
    raw.version_tag ||
    (raw.proposalVersion !== undefined && raw.proposalVersion !== null ? `v${raw.proposalVersion}` : null);

  const action =
    raw.action ||
    (String(versionTag || '').toLowerCase() === 'revoked' ? 'revoke' : 'sync');

  return {
    ...raw,
    eventName,
    branchId: raw.branchId ?? raw.branch_id ?? null,
    fieldIds,
    bookingDate: rawDate ? String(rawDate).slice(0, 10) : null,
    proposalCode: raw.proposalCode || raw.proposal_code || raw.proposalId || null,
    versionTag,
    updatedCount: Number(raw.updatedCount ?? raw.syncedSlotsCount ?? raw.revokedCount ?? 0),
    action,
    timestamp: raw.timestamp || raw.syncedAt || new Date().toISOString(),
  };
}

function dispatchPricingEvent(raw, eventName) {
  const normalized = normalizePricingEvent(raw, eventName);
  const now = Date.now();

  // Chống kích hoạt lặp 2 lần khi backend phát đồng thời 'pricing:updated' và 'dynamic_prices_updated'
  const dedupeKey = [
    normalized.action,
    normalized.proposalCode || '',
    normalized.bookingDate || '',
    normalized.branchId || '',
    normalized.updatedCount,
    normalized.fieldIds.join(','),
  ].join('|');

  const lastSeen = recentEventCache.get(dedupeKey);
  if (lastSeen && now - lastSeen < DEDUPE_WINDOW_MS) {
    return;
  }
  recentEventCache.set(dedupeKey, now);

  // Dọn cache cũ
  if (recentEventCache.size > 40) {
    for (const [k, ts] of recentEventCache.entries()) {
      if (now - ts > DEDUPE_WINDOW_MS * 4) {
        recentEventCache.delete(k);
      }
    }
  }

  pricingListeners.forEach((cb) => {
    try {
      cb(normalized);
    } catch (err) {
      console.error('[pricingSocket] Lỗi callback pricing update:', err);
    }
  });
}

/**
 * Chuẩn hóa payload từ các sự kiện Marketing Real-time (AI Marketing Agent B2 -> Booking Service Port 5002):
 * - 'marketing:updated' (legacy/compat)
 * - 'marketing:campaign_activated'
 * - 'marketing:campaign_expired'
 * - 'marketing:campaign_updated'
 * - 'marketing:metrics_updated'
 */
export const MARKETING_SOCKET_EVENTS = [
  'marketing:updated',
  'marketing:campaign_activated',
  'marketing:campaign_expired',
  'marketing:campaign_updated',
  'marketing:metrics_updated',
];

function inferMarketingAction(raw = {}, eventName = 'marketing:updated') {
  if (raw.action) return String(raw.action);
  if (eventName === 'marketing:campaign_activated') return 'activate';
  if (eventName === 'marketing:campaign_expired') {
    const lc = String(raw.lifecycleStatus || raw.lifecycle_status || '').toUpperCase();
    return lc === 'REVOKED' ? 'revoke' : 'expire';
  }
  if (eventName === 'marketing:metrics_updated') return 'metrics';
  if (eventName === 'marketing:campaign_updated') return 'update';
  return 'publish';
}

function inferLifecycleStatus(raw = {}, eventName = 'marketing:updated') {
  const explicit = raw.lifecycleStatus || raw.lifecycle_status;
  if (explicit) return String(explicit).toUpperCase();
  if (eventName === 'marketing:campaign_activated') return 'ACTIVE';
  if (eventName === 'marketing:campaign_expired') return 'EXPIRED';
  return null;
}

function normalizeMarketingEvent(raw = {}, eventName = 'marketing:updated') {
  const campaignCode =
    raw.campaignCode || raw.campaign_code || raw.campaignId || raw.campaign_id || null;
  const campaignTitle =
    raw.campaignTitle || raw.campaign_title || raw.campaignName || raw.campaign_name || null;
  const lifecycleStatus = inferLifecycleStatus(raw, eventName);
  const action = inferMarketingAction(raw, eventName);

  const rawUsed = raw.usedCount !== undefined ? raw.usedCount : raw.used_count;
  const rawRevenue =
    raw.revenueGenerated !== undefined ? raw.revenueGenerated : raw.revenue_generated;
  const rawLimit = raw.usageLimit !== undefined ? raw.usageLimit : raw.usage_limit;
  const rawPaid = raw.paidAmount !== undefined ? raw.paidAmount : raw.paid_amount;

  return {
    ...raw,
    eventName,
    promotionId: raw.promotionId ?? raw.promotion_id ?? null,
    campaignId: campaignCode,
    campaignCode,
    campaignName: campaignTitle,
    campaignTitle,
    bannerHeadline: raw.bannerHeadline || raw.banner_headline || null,
    voucherCode: raw.voucherCode || raw.voucher_code || raw.code || null,
    branchId: raw.branchId ?? raw.branch_id ?? null,
    branchName: raw.branchName || raw.branch_name || null,
    sportType: raw.sportType || raw.sport_type || null,
    discountPercent: Number(raw.discountPercent ?? raw.discount_percent ?? raw.discount_pct ?? 0),
    lifecycleStatus,
    startAt: raw.startAt || raw.start_at || null,
    endAt: raw.endAt || raw.end_at || null,
    usedCount: rawUsed !== undefined && rawUsed !== null ? Number(rawUsed) : undefined,
    revenueGenerated:
      rawRevenue !== undefined && rawRevenue !== null ? Number(rawRevenue) : undefined,
    usageLimit: rawLimit !== undefined && rawLimit !== null ? Number(rawLimit) : null,
    bookingId: raw.bookingId ?? raw.booking_id ?? null,
    bookingCode: raw.bookingCode || raw.booking_code || null,
    paidAmount: rawPaid !== undefined && rawPaid !== null ? Number(rawPaid) : null,
    revokedBy: raw.revokedBy || raw.revoked_by || null,
    approvedBy: raw.approvedBy || raw.approved_by || null,
    action,
    syncStatus: String(
      raw.syncStatus ||
        raw.sync_status ||
        (lifecycleStatus === 'REVOKED' ? 'REVOKED' : 'SYNCED')
    ).toUpperCase(),
    timestamp: raw.timestamp || raw.syncedAt || raw.synced_at || new Date().toISOString(),
  };
}

function dispatchMarketingEvent(raw, eventName) {
  const normalized = normalizeMarketingEvent(raw, eventName);
  const now = Date.now();
  const dedupeKey = [
    normalized.eventName,
    normalized.action,
    normalized.campaignCode || '',
    normalized.voucherCode || '',
    normalized.lifecycleStatus || '',
    normalized.syncStatus,
    normalized.usedCount !== undefined ? String(normalized.usedCount) : '',
    normalized.revenueGenerated !== undefined ? String(normalized.revenueGenerated) : '',
  ].join('|');

  const lastSeen = recentMarketingEventCache.get(dedupeKey);
  if (lastSeen && now - lastSeen < DEDUPE_WINDOW_MS) {
    return;
  }
  recentMarketingEventCache.set(dedupeKey, now);

  if (recentMarketingEventCache.size > 60) {
    for (const [k, ts] of recentMarketingEventCache.entries()) {
      if (now - ts > DEDUPE_WINDOW_MS * 4) {
        recentMarketingEventCache.delete(k);
      }
    }
  }

  marketingListeners.forEach((cb) => {
    try {
      cb(normalized);
    } catch (err) {
      console.error('[pricingSocket] Lỗi callback marketing update:', err);
    }
  });
}

/**
 * Chuẩn hóa payload từ các sự kiện Giải đấu Real-time (Phase 2 — Booking Service Port 5002):
 * - 'tournament:slots_updated'
 * - 'tournament:registration_paid'
 */
export const TOURNAMENT_SOCKET_EVENTS = [
  'tournament:slots_updated',
  'tournament:registration_paid',
];

function normalizeTournamentEvent(raw = {}, eventName = 'tournament:slots_updated') {
  const tournamentId = raw.tournamentId ?? raw.tournament_id ?? null;
  const slug = raw.slug || raw.tournamentSlug || raw.tournament_slug || null;
  const registrationCode =
    raw.registrationCode || raw.registration_code || raw.code || null;
  const issuedCreditCode =
    raw.issuedCreditCode || raw.issued_credit_code || null;

  return {
    ...raw,
    eventName,
    tournamentId: tournamentId !== null && tournamentId !== undefined ? Number(tournamentId) : null,
    tournament_id: tournamentId !== null && tournamentId !== undefined ? Number(tournamentId) : null,
    slug,
    registrationCode,
    registration_code: registrationCode,
    status: raw.status ? String(raw.status).toUpperCase() : null,
    paymentStatus: raw.paymentStatus || raw.payment_status || null,
    payment_status: raw.payment_status || raw.paymentStatus || null,
    issuedCreditCode,
    issued_credit_code: issuedCreditCode,
    confirmedCount:
      raw.confirmedCount !== undefined
        ? Number(raw.confirmedCount)
        : raw.confirmed_count !== undefined
        ? Number(raw.confirmed_count)
        : undefined,
    holdingCount:
      raw.holdingCount !== undefined
        ? Number(raw.holdingCount)
        : raw.holding_count !== undefined
        ? Number(raw.holding_count)
        : undefined,
    remainingSlots:
      raw.remainingSlots !== undefined
        ? Number(raw.remainingSlots)
        : raw.remaining_slots !== undefined
        ? Number(raw.remaining_slots)
        : undefined,
    maxParticipants:
      raw.maxParticipants !== undefined
        ? Number(raw.maxParticipants)
        : raw.max_participants !== undefined
        ? Number(raw.max_participants)
        : undefined,
    timestamp: raw.timestamp || raw.updatedAt || new Date().toISOString(),
  };
}

function dispatchTournamentEvent(raw, eventName) {
  const normalized = normalizeTournamentEvent(raw, eventName);
  const now = Date.now();
  const dedupeKey = [
    normalized.eventName,
    normalized.tournamentId || '',
    normalized.slug || '',
    normalized.registrationCode || '',
    normalized.status || '',
    normalized.confirmedCount !== undefined ? String(normalized.confirmedCount) : '',
    normalized.holdingCount !== undefined ? String(normalized.holdingCount) : '',
  ].join('|');

  const lastSeen = recentTournamentEventCache.get(dedupeKey);
  if (lastSeen && now - lastSeen < DEDUPE_WINDOW_MS) {
    return;
  }
  recentTournamentEventCache.set(dedupeKey, now);

  if (recentTournamentEventCache.size > 60) {
    for (const [k, ts] of recentTournamentEventCache.entries()) {
      if (now - ts > DEDUPE_WINDOW_MS * 4) {
        recentTournamentEventCache.delete(k);
      }
    }
  }

  tournamentListeners.forEach((cb) => {
    try {
      cb(normalized);
    } catch (err) {
      console.error('[pricingSocket] Lỗi callback tournament update:', err);
    }
  });
}

export const BOOKING_SOCKET_EVENTS = [
  'booking:created',
  'booking:updated',
  'booking:cancelled',
  'payment:confirmed',
  'checkin:completed',
  'booking_confirmed',
];

export const SLOT_SOCKET_EVENTS = [
  'slot_held',
  'slot_released',
  'booking_confirmed',
];

function dispatchBookingEvent(raw = {}, eventName = 'booking:updated') {
  const now = Date.now();
  const bookingId = raw.bookingId ?? raw.booking_id ?? null;
  const fieldId = raw.fieldId ?? raw.field_id ?? null;
  const dateStr = raw.bookingDate || raw.booking_date || raw.date || null;
  const statusVal = raw.bookingStatus || raw.booking_status || raw.paymentStatus || raw.payment_status || raw.status || '';

  const normalized = {
    ...raw,
    eventName,
    bookingId: bookingId !== null && bookingId !== undefined ? Number(bookingId) : null,
    bookingCode: raw.bookingCode || raw.booking_code || null,
    userId: raw.userId ?? raw.user_id ?? null,
    fieldId: fieldId !== null && fieldId !== undefined ? Number(fieldId) : null,
    date: dateStr ? String(dateStr).slice(0, 10) : null,
    timestamp: raw.timestamp || new Date().toISOString(),
  };

  const dedupeKey = [eventName, normalized.bookingId || '', normalized.bookingCode || '', statusVal].join('|');
  const lastSeen = recentBookingEventCache.get(dedupeKey);
  if (lastSeen && now - lastSeen < DEDUPE_WINDOW_MS) return;
  recentBookingEventCache.set(dedupeKey, now);
  if (recentBookingEventCache.size > 60) {
    for (const [k, ts] of recentBookingEventCache.entries()) {
      if (now - ts > DEDUPE_WINDOW_MS * 4) recentBookingEventCache.delete(k);
    }
  }

  bookingListeners.forEach((cb) => {
    try {
      cb(normalized);
    } catch (err) {
      console.error('[pricingSocket] Lỗi callback booking update:', err);
    }
  });
}

function dispatchSlotEvent(raw = {}, eventName = 'slot_held') {
  const now = Date.now();
  const fieldId = raw.fieldId ?? raw.field_id ?? null;
  const dateStr = raw.date || raw.bookingDate || raw.booking_date || null;
  const startTime = normalizeHourKey(raw.startTime || raw.start_time || '');
  const endTime = normalizeHourKey(raw.endTime || raw.end_time || '');

  const normalized = {
    ...raw,
    eventName,
    fieldId: fieldId !== null && fieldId !== undefined ? Number(fieldId) : null,
    date: dateStr ? String(dateStr).slice(0, 10) : null,
    startTime,
    endTime,
    timestamp: raw.timestamp || new Date().toISOString(),
  };

  const dedupeKey = [eventName, normalized.fieldId || '', normalized.date || '', startTime, endTime].join('|');
  const lastSeen = recentSlotEventCache.get(dedupeKey);
  if (lastSeen && now - lastSeen < DEDUPE_WINDOW_MS) return;
  recentSlotEventCache.set(dedupeKey, now);
  if (recentSlotEventCache.size > 60) {
    for (const [k, ts] of recentSlotEventCache.entries()) {
      if (now - ts > DEDUPE_WINDOW_MS * 4) recentSlotEventCache.delete(k);
    }
  }

  slotListeners.forEach((cb) => {
    try {
      cb(normalized);
    } catch (err) {
      console.error('[pricingSocket] Lỗi callback slot update:', err);
    }
  });
}

function getStoredJwtToken() {
  try {
    const raw = (localStorage.getItem('token') || '').trim();
    if (raw) return raw;
    const uStr = localStorage.getItem('user');
    if (uStr) {
      const u = JSON.parse(uStr);
      return String(u?.token || u?.accessToken || '').trim();
    }
  } catch {
    // ignore
  }
  return '';
}

function emitSocketSubscription(sock) {
  if (!sock || !sock.connected) return;
  const token = getStoredJwtToken();
  if (!token) return;
  let favSports = '';
  try {
    const u = JSON.parse(localStorage.getItem('user') || 'null');
    favSports = u?.favorite_sports || u?.favoriteSports || '';
  } catch {
    // ignore
  }
  sock.emit('notifications:subscribe', { token, favoriteSports: favSports });
}

export function refreshSocketAuth() {
  if (!sharedSocket) return;
  const token = getStoredJwtToken();
  sharedSocket.auth = token ? { token } : {};
  emitSocketSubscription(sharedSocket);
}

/**
 * Khởi tạo Singleton Socket.io client kết nối cùng origin (/socket.io)
 */
export function getPricingSocket() {
  if (typeof window === 'undefined') return null;

  if (!sharedSocket) {
    const initialToken = getStoredJwtToken();
    sharedSocket = io(SOCKET_URL || undefined, {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      auth: (cb) => cb({ token: getStoredJwtToken() }),
      query: initialToken ? { token: initialToken } : undefined,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 8000,
      withCredentials: true,
    });

    sharedSocket.on('connect', () => {
      emitSocketSubscription(sharedSocket);
    });

    sharedSocket.on('pricing:updated', (payload) => {
      dispatchPricingEvent(payload, 'pricing:updated');
    });

    sharedSocket.on('dynamic_prices_updated', (payload) => {
      dispatchPricingEvent(payload, 'dynamic_prices_updated');
    });

    MARKETING_SOCKET_EVENTS.forEach((evtName) => {
      sharedSocket.on(evtName, (payload) => {
        dispatchMarketingEvent(payload, evtName);
      });
    });

    TOURNAMENT_SOCKET_EVENTS.forEach((evtName) => {
      sharedSocket.on(evtName, (payload) => {
        dispatchTournamentEvent(payload, evtName);
      });
    });

    BOOKING_SOCKET_EVENTS.forEach((evtName) => {
      sharedSocket.on(evtName, (payload) => {
        dispatchBookingEvent(payload, evtName);
      });
    });

    SLOT_SOCKET_EVENTS.forEach((evtName) => {
      sharedSocket.on(evtName, (payload) => {
        dispatchSlotEvent(payload, evtName);
      });
    });
  } else {
    emitSocketSubscription(sharedSocket);
  }

  return sharedSocket;
}

export function subscribeBookingUpdates(callback, options = {}) {
  if (typeof callback !== 'function') return () => {};
  getPricingSocket();
  const allowed =
    Array.isArray(options?.events) && options.events.length > 0 ? new Set(options.events) : null;
  const wrapped = allowed
    ? (evt) => {
        if (allowed.has(evt?.eventName)) callback(evt);
      }
    : callback;
  bookingListeners.add(wrapped);
  return () => {
    bookingListeners.delete(wrapped);
  };
}

export function subscribeSlotUpdates(callback, options = {}) {
  if (typeof callback !== 'function') return () => {};
  getPricingSocket();
  const allowed =
    Array.isArray(options?.events) && options.events.length > 0 ? new Set(options.events) : null;
  const wrapped = allowed
    ? (evt) => {
        if (allowed.has(evt?.eventName)) callback(evt);
      }
    : callback;
  slotListeners.add(wrapped);
  return () => {
    slotListeners.delete(wrapped);
  };
}

/**
 * Đăng ký nhận cập nhật bảng giá động Real-time.
 * Trả về hàm unsubscribe cleanup cho React useEffect.
 */
export function subscribePricingUpdates(callback) {
  if (typeof callback !== 'function') return () => {};
  getPricingSocket();
  pricingListeners.add(callback);

  return () => {
    pricingListeners.delete(callback);
  };
}

/**
 * Đăng ký nhận cập nhật chiến dịch tiếp thị, vòng đời banner & thống kê metrics Real-time:
 * 'marketing:updated', 'marketing:campaign_activated', 'marketing:campaign_expired',
 * 'marketing:campaign_updated', 'marketing:metrics_updated'.
 * Tuỳ chọn:
 * - { includePricing: true } để nhận kèm sự kiện 'pricing:updated'.
 * - { events: string[] } để lọc danh sách sự kiện marketing cụ thể.
 * Trả về hàm unsubscribe cleanup cho React useEffect.
 */
export function subscribeMarketingUpdates(callback, options = {}) {
  if (typeof callback !== 'function') return () => {};
  getPricingSocket();

  const allowedEvents =
    Array.isArray(options?.events) && options.events.length > 0
      ? new Set(options.events)
      : null;

  const wrappedCallback = allowedEvents
    ? (evt) => {
        if (allowedEvents.has(evt?.eventName)) {
          callback(evt);
        }
      }
    : callback;

  marketingListeners.add(wrappedCallback);

  let unsubPricing = null;
  if (options?.includePricing) {
    unsubPricing = subscribePricingUpdates((evt) => {
      callback({
        ...evt,
        eventName: evt.eventName || 'pricing:updated',
        action: evt.action || 'pricing_sync',
      });
    });
  }

  return () => {
    marketingListeners.delete(wrappedCallback);
    if (typeof unsubPricing === 'function') {
      unsubPricing();
    }
  };
}

/**
 * Đăng ký chuyên biệt các sự kiện vòng đời & metrics chiến dịch Phase 2/3
 * ('marketing:campaign_activated', 'marketing:campaign_expired',
 *  'marketing:campaign_updated', 'marketing:metrics_updated', 'marketing:updated').
 */
export function subscribeCampaignLifecycle(callback, options = {}) {
  return subscribeMarketingUpdates(callback, options);
}

/**
 * Đăng ký nhận cập nhật giải đấu & thanh toán VietQR Real-time:
 * - 'tournament:slots_updated'
 * - 'tournament:registration_paid'
 * Trả về hàm unsubscribe cleanup cho React useEffect.
 */
export function subscribeTournamentUpdates(callback, options = {}) {
  if (typeof callback !== 'function') return () => {};
  getPricingSocket();

  const allowedEvents =
    Array.isArray(options?.events) && options.events.length > 0
      ? new Set(options.events)
      : null;

  const wrappedCallback = allowedEvents
    ? (evt) => {
        if (allowedEvents.has(evt?.eventName)) {
          callback(evt);
        }
      }
    : callback;

  tournamentListeners.add(wrappedCallback);

  return () => {
    tournamentListeners.delete(wrappedCallback);
  };
}

/**
 * Chuẩn hóa một mục giá khung giờ bất kể format từ backend
 */
export function normalizeSlotEntry(raw, fallbackBasePrice = 180000, hourKey = '') {
  const baseFallback = Math.round(Number(fallbackBasePrice || 180000));

  if (typeof raw === 'number' || typeof raw === 'string') {
    const startTime = normalizeHourKey(hourKey);
    const effectivePrice = Math.round(Number(raw || baseFallback));
    const changePercent =
      baseFallback > 0 ? Math.round(((effectivePrice - baseFallback) / baseFallback) * 100) : 0;
    return {
      startTime,
      endTime: nextHourKey(startTime),
      basePrice: baseFallback,
      effectivePrice,
      changePercent,
      isDynamicPrice: effectivePrice !== baseFallback,
      isDiscounted: effectivePrice < baseFallback,
      isPeakSurcharge: effectivePrice > baseFallback,
      ruleCode: null,
      ruleName: null,
      proposalCode: null,
      versionTag: null,
    };
  }

  const obj = raw || {};
  const startTime = normalizeHourKey(
    obj.startTime || obj.start_time || obj.slotHour || obj.slot_hour || obj.slot || hourKey
  );
  const endTime = normalizeHourKey(obj.endTime || obj.end_time) || nextHourKey(startTime);
  const basePrice = Math.round(Number(obj.basePrice ?? obj.base_price ?? baseFallback));
  const effectivePrice = Math.round(
    Number(
      obj.effectivePrice ??
        obj.effective_price ??
        obj.appliedPrice ??
        obj.applied_price ??
        obj.price ??
        basePrice
    )
  );
  const rawPct = obj.changePercent ?? obj.change_percent;
  const changePercent =
    rawPct !== undefined && rawPct !== null && !Number.isNaN(Number(rawPct))
      ? Math.round(Number(rawPct))
      : basePrice > 0
      ? Math.round(((effectivePrice - basePrice) / basePrice) * 100)
      : 0;

  const isDiscounted = effectivePrice < basePrice;
  const isPeakSurcharge = effectivePrice > basePrice;
  const isDynamicPrice =
    obj.isDynamicPrice !== undefined
      ? Boolean(obj.isDynamicPrice)
      : obj.is_dynamic_price !== undefined
      ? Boolean(obj.is_dynamic_price)
      : isDiscounted || isPeakSurcharge;

  return {
    fieldId: obj.fieldId !== undefined ? Number(obj.fieldId) : obj.field_id !== undefined ? Number(obj.field_id) : undefined,
    branchId: obj.branchId ?? obj.branch_id ?? null,
    startTime,
    endTime,
    basePrice,
    effectivePrice,
    changePercent,
    isDynamicPrice,
    isDiscounted,
    isPeakSurcharge,
    ruleCode: obj.ruleCode || obj.rule_code || obj.ruleId || obj.rule_id || null,
    ruleName: obj.ruleName || obj.rule_name || null,
    proposalCode: obj.proposalCode || obj.proposal_code || null,
    versionTag: obj.versionTag || obj.version_tag || null,
  };
}

/**
 * Gộp dữ liệu bảng giá khung giờ từ /api/fields/:id/booked-slots và /api/bookings/slot-prices
 * Trả về { basePrice, slotMap: { '08:00': SlotEntry, ... }, activeDynamicCount }
 */
export function buildSlotPriceMapFromResponse(
  bookedSlotsRes,
  slotPricesRes,
  fallbackBasePrice = 180000,
  targetFieldId = null
) {
  const slotFromApi =
    Array.isArray(slotPricesRes?.slots) && targetFieldId !== null && targetFieldId !== undefined
      ? slotPricesRes.slots.find((s) => Number(s.fieldId ?? s.field_id) === Number(targetFieldId))
      : Array.isArray(slotPricesRes?.slots) && slotPricesRes.slots.length > 0
      ? slotPricesRes.slots[0]
      : null;

  const resolvedBase = Math.round(
    Number(
      bookedSlotsRes?.basePrice ??
        bookedSlotsRes?.base_price ??
        slotFromApi?.basePrice ??
        slotFromApi?.base_price ??
        fallbackBasePrice ??
        180000
    )
  );

  const slotMap = {};

  const insertEntry = (entry) => {
    if (!entry || !entry.startTime) return;
    if (
      targetFieldId !== null &&
      targetFieldId !== undefined &&
      entry.fieldId !== undefined &&
      Number(entry.fieldId) !== Number(targetFieldId)
    ) {
      return;
    }
    slotMap[entry.startTime] = entry;
  };

  // 1. Nạp từ booked-slots (slotPrices có thể là mảng mới hoặc object cũ; slotPriceMap là map mới theo 'HH:MM')
  if (bookedSlotsRes) {
    if (Array.isArray(bookedSlotsRes.slotPrices)) {
      bookedSlotsRes.slotPrices.forEach((item) => {
        insertEntry(normalizeSlotEntry(item, resolvedBase));
      });
    } else if (bookedSlotsRes.slotPrices && typeof bookedSlotsRes.slotPrices === 'object') {
      Object.entries(bookedSlotsRes.slotPrices).forEach(([hour, val]) => {
        insertEntry(normalizeSlotEntry(val, resolvedBase, hour));
      });
    }

    if (bookedSlotsRes.slotPriceMap && typeof bookedSlotsRes.slotPriceMap === 'object') {
      Object.entries(bookedSlotsRes.slotPriceMap).forEach(([hour, val]) => {
        insertEntry(normalizeSlotEntry(val, resolvedBase, hour));
      });
    }
  }

  // 2. Nạp từ /api/bookings/slot-prices (nguồn chuẩn ưu tiên cao nhất)
  if (slotPricesRes) {
    if (Array.isArray(slotPricesRes.slots)) {
      slotPricesRes.slots.forEach((item) => {
        insertEntry(normalizeSlotEntry(item, resolvedBase));
      });
    }

    if (slotPricesRes.slotMap && typeof slotPricesRes.slotMap === 'object') {
      Object.entries(slotPricesRes.slotMap).forEach(([key, val]) => {
        if (val && typeof val === 'object' && (val.effectivePrice !== undefined || val.basePrice !== undefined)) {
          // Trường hợp slotMap phẳng keyed by 'HH:MM' hoặc 'fieldId_HH:MM'
          const hourPart = key.includes('_') ? key.split('_').pop() : key;
          insertEntry(normalizeSlotEntry(val, resolvedBase, hourPart));
        } else if (val && typeof val === 'object' && targetFieldId !== null && String(key) === String(targetFieldId)) {
          // Trường hợp slotMap lồng theo fieldId -> { '08:00': SlotEntry }
          Object.entries(val).forEach(([hour, subVal]) => {
            insertEntry(normalizeSlotEntry(subVal, resolvedBase, hour));
          });
        }
      });
    }
  }

  // 3. Đảm bảo đủ các khung giờ chuẩn 06:00 -> 22:00 (fallback đúng về basePrice, không tự cộng 20% cứng)
  for (let h = 6; h <= 22; h++) {
    const hourStr = `${String(h).padStart(2, '0')}:00`;
    if (!slotMap[hourStr]) {
      slotMap[hourStr] = normalizeSlotEntry(
        {
          fieldId: targetFieldId ? Number(targetFieldId) : undefined,
          startTime: hourStr,
          endTime: nextHourKey(hourStr),
          basePrice: resolvedBase,
          effectivePrice: resolvedBase,
          changePercent: 0,
          isDynamicPrice: false,
        },
        resolvedBase,
        hourStr
      );
    }
  }

  const activeDynamicCount = Object.values(slotMap).filter(
    (s) => s.isDynamicPrice && s.effectivePrice !== s.basePrice
  ).length;

  return {
    basePrice: resolvedBase,
    slotMap,
    activeDynamicCount,
  };
}

/**
 * Tổng hợp thông tin giá động cho 1 sân trên FieldList card
 */
export function summarizeFieldDynamicPricing(fieldBasePrice, fieldSlots = [], availEntry = null) {
  const basePrice = Math.round(Number(fieldBasePrice || 180000));
  const normalizedSlots = Array.isArray(fieldSlots)
    ? fieldSlots.map((s) => normalizeSlotEntry(s, basePrice))
    : [];

  // Bổ sung nếu availEntry có mảng slotPrices nhưng fieldSlots rỗng
  const sourceSlots =
    normalizedSlots.length > 0
      ? normalizedSlots
      : Array.isArray(availEntry?.slotPrices)
      ? availEntry.slotPrices.map((s) => normalizeSlotEntry(s, basePrice))
      : [];

  const dynamicSlots = sourceSlots.filter((s) => s.isDynamicPrice && s.effectivePrice !== s.basePrice);
  const discountedSlots = dynamicSlots.filter((s) => s.effectivePrice < s.basePrice);
  const peakSlots = dynamicSlots.filter((s) => s.effectivePrice > s.basePrice);

  let minEffectivePrice =
    sourceSlots.length > 0
      ? Math.min(...sourceSlots.map((s) => s.effectivePrice))
      : availEntry?.minEffectivePrice !== undefined
      ? Math.round(Number(availEntry.minEffectivePrice))
      : basePrice;

  let maxEffectivePrice =
    sourceSlots.length > 0
      ? Math.max(...sourceSlots.map((s) => s.effectivePrice))
      : availEntry?.maxEffectivePrice !== undefined
      ? Math.round(Number(availEntry.maxEffectivePrice))
      : basePrice;

  if (!Number.isFinite(minEffectivePrice) || minEffectivePrice <= 0) minEffectivePrice = basePrice;
  if (!Number.isFinite(maxEffectivePrice) || maxEffectivePrice <= 0) maxEffectivePrice = basePrice;

  const activeDynamicSlotsCount =
    dynamicSlots.length > 0
      ? dynamicSlots.length
      : Number(availEntry?.activeDynamicSlotsCount || 0);

  const hasDynamicPricing =
    Boolean(availEntry?.hasDynamicPricing) ||
    activeDynamicSlotsCount > 0 ||
    minEffectivePrice !== basePrice ||
    maxEffectivePrice !== basePrice;

  const maxDiscountPercent =
    minEffectivePrice < basePrice && basePrice > 0
      ? Math.round(((basePrice - minEffectivePrice) / basePrice) * 100)
      : 0;

  const maxPeakPercent =
    maxEffectivePrice > basePrice && basePrice > 0
      ? Math.round(((maxEffectivePrice - basePrice) / basePrice) * 100)
      : 0;

  return {
    basePrice,
    hasDynamicPricing,
    minEffectivePrice,
    maxEffectivePrice,
    maxDiscountPercent,
    maxPeakPercent,
    activeDynamicSlotsCount,
    discountedSlotsCount: discountedSlots.length,
    peakSlotsCount: peakSlots.length,
  };
}
