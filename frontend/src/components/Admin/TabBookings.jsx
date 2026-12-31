import React, { useState, useEffect, useCallback, useMemo } from 'react';
import DateInput from '../DateInput';
import { formatBookingDateTime, formatDateOnly, formatTimeRange, vietnamDateKey } from '../../utils/dateTime';
import {
  Search,
  Check,
  X,
  Trash2,
  Calendar,
  Clock,
  CheckCircle2,
  DollarSign,
  Plus,
  QrCode,
  Sparkles,
  RefreshCw,
  TrendingDown,
  Flame,
  LayoutGrid,
  List,
  Gift,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';
import {
  subscribePricingUpdates,
  subscribeSlotUpdates,
  subscribeBookingUpdates,
  getLocalDateString,
  formatVND,
  normalizeSlotEntry,
  normalizeHourKey,
  nextHourKey,
} from '../../utils/pricingSocket';
import CustomerQRModal from '../CustomerQRModal';

const STANDARD_HOURS = Array.from({ length: 17 }, (_, idx) => {
  const h = idx + 6;
  const start = `${String(h).padStart(2, '0')}:00`;
  const end = `${String(h + 1).padStart(2, '0')}:00`;
  return { start, end, label: `${start} - ${end}` };
});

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
      // ignore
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

function extractBookingDateStr(booking) {
  const raw = booking?.booking_date || booking?.date || '';
  if (!raw) return '';
  const str = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  return getLocalDateString(raw);
}

function extractBookingSlotHours(booking) {
  const hours = new Set();

  // 1. Multi-slot breakdown JSON / array
  if (booking?.slot_breakdown) {
    try {
      const breakdown =
        typeof booking.slot_breakdown === 'string'
          ? JSON.parse(booking.slot_breakdown)
          : booking.slot_breakdown;
      if (Array.isArray(breakdown)) {
        breakdown.forEach((item) => {
          const hk = normalizeHourKey(item?.startTime || item?.start_time || item?.slot);
          if (hk && /^\d{2}:\d{2}$/.test(hk)) hours.add(hk);
        });
      }
    } catch {
      // ignore invalid JSON
    }
  }

  // 2. Comma-separated time_slots / time_slot ranges
  const rawSlotsStr = booking?.time_slots || booking?.time_slot || '';
  if (hours.size === 0 && rawSlotsStr) {
    String(rawSlotsStr)
      .split(',')
      .forEach((segment) => {
        const rangeMatch = segment.match(/(\d{1,2}):\d{2}\s*-\s*(\d{1,2}):\d{2}/);
        if (rangeMatch) {
          const startH = parseInt(rangeMatch[1], 10);
          const endH = parseInt(rangeMatch[2], 10);
          const effectiveEnd = endH > startH ? endH : startH + 1;
          for (let h = startH; h < effectiveEnd; h++) {
            hours.add(`${String(h).padStart(2, '0')}:00`);
          }
        } else {
          const hk = normalizeHourKey(segment);
          if (hk && /^\d{2}:\d{2}$/.test(hk)) hours.add(hk);
        }
      });
  }

  // 3. start_time & end_time columns
  if (hours.size === 0 && booking?.start_time) {
    const startKey = normalizeHourKey(booking.start_time);
    const startH = parseInt(startKey.split(':')[0], 10);
    const endKey = booking?.end_time ? normalizeHourKey(booking.end_time) : '';
    const endH = endKey ? parseInt(endKey.split(':')[0], 10) : startH + 1;
    if (!Number.isNaN(startH)) {
      const effectiveEnd = !Number.isNaN(endH) && endH > startH ? endH : startH + 1;
      for (let h = startH; h < effectiveEnd; h++) {
        hours.add(`${String(h).padStart(2, '0')}:00`);
      }
    }
  }

  // 4. Fallback ISO timestamp hour (e.g., walk-in booking_date = "2026-11-24T18:00:00")
  if (hours.size === 0 && booking?.booking_date) {
    const timeMatch = String(booking.booking_date).match(/T(\d{2}):(\d{2})/);
    if (timeMatch && !(timeMatch[1] === '00' && timeMatch[2] === '00')) {
      hours.add(`${timeMatch[1]}:00`);
    }
  }

  return Array.from(hours).sort();
}

export default function TabBookings({ bookings = [], setBookings, fields = [], branches = [] }) {
  const [activeSubView, setActiveSubView] = useState('orders'); // 'orders' | 'schedule'
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [fieldFilter, setFieldFilter] = useState('ALL');
  const [onlyPerksFilter, setOnlyPerksFilter] = useState(false);
  const [qrBooking, setQrBooking] = useState(null);
  const [showWalkInModal, setShowWalkInModal] = useState(false);
  const [checkInPerksByBookingId, setCheckInPerksByBookingId] = useState({});

  // State Lịch sân & Bảng giá động Live cho Nhân viên (Role 2) & Quản trị
  const [scheduleDate, setScheduleDate] = useState(vietnamDateKey);
  const [scheduleBranchFilter, setScheduleBranchFilter] = useState('ALL');
  const [livePricingLoading, setLivePricingLoading] = useState(false);
  const [liveSlotMapByField, setLiveSlotMapByField] = useState({});
  const [liveAvailByField, setLiveAvailByField] = useState({});
  const [activeDynamicSlotsTotal, setActiveDynamicSlotsTotal] = useState(0);
  const [livePricingToast, setLivePricingToast] = useState(null);

  // State bảng giá cho Walk-in Modal (tự đồng bộ khi chọn sân hoặc đổi ngày)
  const [walkInSlotMap, setWalkInSlotMap] = useState({});
  const [walkInPriceLoading, setWalkInPriceLoading] = useState(false);
  const [walkInForm, setWalkInForm] = useState({
    username: '',
    phone: '',
    field_id: '',
    booking_date: vietnamDateKey(),
    time_slot: '18:00 - 19:00',
    total_price: 200000,
  });

  // 1. Tải bảng giá khung giờ Live & tình trạng trống theo ngày cho Lịch Nhân viên
  const fetchLiveSchedulePricing = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setLivePricingLoading(true);
      try {
        const params = new URLSearchParams({ date: scheduleDate });
        if (scheduleBranchFilter !== 'ALL') {
          params.set('branchId', String(scheduleBranchFilter));
        }

        const [slotRes, availRes] = await Promise.all([
          fetch(`${API_BASE_URL}/api/bookings/slot-prices?${params.toString()}`)
            .then((r) => r.json())
            .catch(() => ({ slots: [], activeDynamicCount: 0 })),
          fetch(`${API_BASE_URL}/api/fields/availability?date=${scheduleDate}`)
            .then((r) => r.json())
            .catch(() => ({ data: [] })),
        ]);

        const byField = {};
        const slotsArr = Array.isArray(slotRes?.slots) ? slotRes.slots : [];
        slotsArr.forEach((raw) => {
          const fid = Number(raw.fieldId ?? raw.field_id);
          if (!fid) return;
          const fieldMeta = fields.find((f) => Number(f.id) === fid);
          const entry = normalizeSlotEntry(raw, Number(fieldMeta?.price_per_hour || raw.basePrice || 180000));
          if (!byField[fid]) byField[fid] = {};
          byField[fid][entry.startTime] = entry;
        });

        const availMap = {};
        const availArr = Array.isArray(availRes?.data) ? availRes.data : [];
        availArr.forEach((a) => {
          availMap[Number(a.fieldId)] = a;
        });

        setLiveSlotMapByField(byField);
        setLiveAvailByField(availMap);

        const dynCount =
          Number(slotRes?.activeDynamicCount || 0) ||
          slotsArr.filter((s) => s.isDynamicPrice && Number(s.effectivePrice) !== Number(s.basePrice)).length;
        setActiveDynamicSlotsTotal(dynCount);
      } catch (err) {
        console.error('Lỗi tải bảng giá Live lịch sân:', err);
      } finally {
        if (!silent) setLivePricingLoading(false);
      }
    },
    [scheduleDate, scheduleBranchFilter, fields]
  );

  useEffect(() => {
    fetchLiveSchedulePricing({ silent: false });
  }, [fetchLiveSchedulePricing]);

  // 2. Tải bảng giá động Live cho Walk-in Modal khi đổi sân hoặc ngày
  const fetchWalkInFieldPrices = useCallback(async (fieldId, bookingDate) => {
    if (!fieldId || !bookingDate) return;
    setWalkInPriceLoading(true);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/bookings/slot-prices?date=${bookingDate}&fieldId=${fieldId}`
      );
      const data = await res.json();
      const fieldMeta = fields.find((f) => String(f.id) === String(fieldId));
      const baseP = Number(fieldMeta?.price_per_hour || 180000);
      const map = {};
      if (Array.isArray(data?.slots)) {
        data.slots.forEach((raw) => {
          const entry = normalizeSlotEntry(raw, baseP);
          if (entry.startTime) map[entry.startTime] = entry;
        });
      }
      setWalkInSlotMap(map);
    } catch {
      setWalkInSlotMap({});
    } finally {
      setWalkInPriceLoading(false);
    }
  }, [fields]);

  useEffect(() => {
    if (!showWalkInModal || !walkInForm.field_id || !walkInForm.booking_date) return;
    fetchWalkInFieldPrices(walkInForm.field_id, walkInForm.booking_date);
  }, [showWalkInModal, walkInForm.field_id, walkInForm.booking_date, fetchWalkInFieldPrices]);

  // Đồng bộ tự động tổng tiền Walk-in theo đúng giá hiệu lực khi bảng giá slot cập nhật hoặc đổi giờ
  const selectedWalkInStartHour = useMemo(
    () => (walkInForm.time_slot || '18:00').split('-')[0].trim().slice(0, 5),
    [walkInForm.time_slot]
  );

  const selectedWalkInSlotInfo = useMemo(() => {
    const fieldMeta = fields.find((f) => String(f.id) === String(walkInForm.field_id));
    const baseP = Number(fieldMeta?.price_per_hour || 180000);
    if (walkInSlotMap[selectedWalkInStartHour]) {
      return walkInSlotMap[selectedWalkInStartHour];
    }
    return normalizeSlotEntry(
      {
        startTime: selectedWalkInStartHour,
        endTime: nextHourKey(selectedWalkInStartHour),
        basePrice: baseP,
        effectivePrice: baseP,
        changePercent: 0,
        isDynamicPrice: false,
      },
      baseP,
      selectedWalkInStartHour
    );
  }, [walkInSlotMap, selectedWalkInStartHour, fields, walkInForm.field_id]);

  useEffect(() => {
    if (!showWalkInModal) return;
    if (selectedWalkInSlotInfo?.effectivePrice) {
      setWalkInForm((prev) =>
        prev.total_price === selectedWalkInSlotInfo.effectivePrice
          ? prev
          : { ...prev, total_price: selectedWalkInSlotInfo.effectivePrice }
      );
    }
  }, [showWalkInModal, selectedWalkInSlotInfo?.effectivePrice]);

  // 3. Lắng nghe Socket.io 'pricing:updated' / 'dynamic_prices_updated' -> cập nhật giá real-time cho Staff
  useEffect(() => {
    let timer = null;
    const unsubscribe = subscribePricingUpdates((payload) => {
      const affectsSchedule = !payload.bookingDate || payload.bookingDate === scheduleDate;
      if (affectsSchedule) {
        fetchLiveSchedulePricing({ silent: true });
      }
      if (
        showWalkInModal &&
        walkInForm.field_id &&
        (!payload.bookingDate || payload.bookingDate === walkInForm.booking_date)
      ) {
        fetchWalkInFieldPrices(walkInForm.field_id, walkInForm.booking_date);
      }

      const dateLabel = formatDateOnly(payload.bookingDate || scheduleDate);
      setLivePricingToast(
        payload.action === 'revoke'
          ? `Bảng giá ngày ${dateLabel} vừa khôi phục về giá niêm yết gốc.`
          : `Bảng giá động AI ngày ${dateLabel} vừa cập nhật trực tiếp (${payload.updatedCount || 'nhiều'} khung giờ)!`
      );
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setLivePricingToast(null), 6500);
    });

    let slotSyncTimer = null;
    const triggerScheduleSync = () => {
      if (slotSyncTimer) clearTimeout(slotSyncTimer);
      slotSyncTimer = setTimeout(() => {
        fetchLiveSchedulePricing({ silent: true });
      }, 280);
    };
    const unsubSlots = subscribeSlotUpdates(triggerScheduleSync);
    const unsubBookings = subscribeBookingUpdates(triggerScheduleSync);

    return () => {
      if (timer) clearTimeout(timer);
      if (slotSyncTimer) clearTimeout(slotSyncTimer);
      unsubscribe();
      unsubSlots();
      unsubBookings();
    };
  }, [
    scheduleDate,
    fetchLiveSchedulePricing,
    showWalkInModal,
    walkInForm.field_id,
    walkInForm.booking_date,
    fetchWalkInFieldPrices,
  ]);

  // 4. Nạp bổ sung metadata quà tặng chiến dịch từ /api/check-ins (cho các đơn đã sinh vé QR)
  useEffect(() => {
    const jwt = getStaffAuthToken();
    if (!jwt) return;
    let active = true;

    fetch(`${API_BASE_URL}/api/check-ins`, {
      headers: { Authorization: `Bearer ${jwt}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (!active || !res) return;
        const rows = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
        const map = {};
        rows.forEach((row) => {
          const bid = Number(row.booking_id ?? row.bookingId);
          if (!bid) return;
          const perks = parseBonusPerks(
            row.bonusPerks ??
              row.bonus_perks ??
              row.bonus_perks_json ??
              row.booking_bonus_perks_json
          );
          const campaignCode =
            row.appliedCampaignCode ||
            row.applied_campaign_code ||
            row.booking_applied_campaign_code ||
            null;
          if (perks.length > 0 || campaignCode) {
            map[bid] = {
              bonusPerks: perks,
              campaignCode,
              perksDelivered: Boolean(row.perksDelivered ?? row.perks_delivered),
              perksDeliveredBy: row.perksDeliveredBy || row.perks_delivered_by || null,
              perksDeliveredAt: row.perksDeliveredAt || row.perks_delivered_at || null,
            };
          }
        });
        setCheckInPerksByBookingId(map);
      })
      .catch(() => {
        // Bỏ qua lặng lẽ nếu chưa đăng nhập hoặc check-ins chưa khả dụng
      });

    return () => {
      active = false;
    };
  }, [bookings.length]);

  const getBookingPerksMeta = useCallback(
    (b) => {
      const checkInMeta = checkInPerksByBookingId[Number(b?.id)] || null;
      const directPerks = parseBonusPerks(
        b?.bonusPerks ??
          b?.bonus_perks ??
          b?.bonus_perks_json ??
          b?.bonusPerksJson ??
          b?.campaignReward?.bonusPerks
      );
      const bonusPerks =
        directPerks.length > 0 ? directPerks : checkInMeta?.bonusPerks || [];
      const campaignCode =
        b?.applied_campaign_code ||
        b?.appliedCampaignCode ||
        b?.campaign_code ||
        b?.campaignCode ||
        b?.campaignReward?.campaignCode ||
        checkInMeta?.campaignCode ||
        null;
      const voucherCode =
        b?.applied_voucher_code ||
        b?.appliedVoucherCode ||
        b?.promo_code ||
        b?.promoCode ||
        b?.campaignReward?.voucherCode ||
        null;
      const perksDelivered = Boolean(
        b?.perksDelivered ??
          b?.perks_delivered ??
          b?.campaignReward?.perksDelivered ??
          checkInMeta?.perksDelivered
      );

      return {
        bonusPerks,
        hasPerks: bonusPerks.length > 0,
        campaignCode,
        voucherCode,
        perksDelivered,
        perksDeliveredBy: b?.perks_delivered_by || checkInMeta?.perksDeliveredBy || null,
        perksDeliveredAt: b?.perks_delivered_at || checkInMeta?.perksDeliveredAt || null,
      };
    },
    [checkInPerksByBookingId]
  );

  const updateStatus = async (id, status) => {
    const jwt = getStaffAuthToken();
    const r = await fetch(`${API_BASE_URL}/api/admin/bookings/${id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
      },
      body: JSON.stringify({ status }),
    });
    if (r.ok) {
      const lower = String(status || '').toLowerCase();
      const isCancel = lower.includes('huỷ') || lower.includes('hủy') || lower.includes('cancel');
      setBookings(
        bookings.map((b) =>
          b.id === id
            ? { ...b, status, booking_status: status, payment_status: isCancel ? 'cancelled' : 'paid' }
            : b
        )
      );
    }
  };

  const del = async (id) => {
    if (!window.confirm('Xóa lịch đặt sân này?')) return;
    const jwt = getStaffAuthToken();
    const r = await fetch(`${API_BASE_URL}/api/admin/bookings/${id}`, {
      method: 'DELETE',
      headers: jwt ? { Authorization: `Bearer ${jwt}` } : {},
    });
    if (r.ok) setBookings(bookings.filter((b) => b.id !== id));
  };

  const openWalkInForSlot = (fieldObj, slotEntry) => {
    const targetField = fieldObj || fields[0];
    const start = slotEntry?.startTime || '18:00';
    const end = slotEntry?.endTime || nextHourKey(start);
    const effPrice = Number(slotEntry?.effectivePrice ?? targetField?.price_per_hour ?? 200000);
    setWalkInForm({
      username: '',
      phone: '',
      field_id: targetField?.id || '',
      booking_date: scheduleDate,
      time_slot: `${start} - ${end}`,
      total_price: effPrice,
    });
    setShowWalkInModal(true);
  };

  const handleCreateWalkIn = async (e) => {
    e.preventDefault();
    const chosenField = fields.find((f) => String(f.id) === String(walkInForm.field_id)) || fields[0];
    const startHour = (walkInForm.time_slot || '18:00').split('-')[0].trim().slice(0, 5);
    const endHour = nextHourKey(startHour);
    const dateStr = String(walkInForm.booking_date || scheduleDate).slice(0, 10);
    const finalTotal = Number(walkInForm.total_price || selectedWalkInSlotInfo?.effectivePrice || chosenField?.price_per_hour || 200000);
    const jwt = getStaffAuthToken();

    try {
      const r = await fetch(`${API_BASE_URL}/api/booking/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
        },
        body: JSON.stringify({
          fieldId: chosenField?.id || 1,
          date: dateStr,
          startTime: startHour,
          endTime: endHour,
          slots: [startHour],
          customerName: walkInForm.username || 'Khách tại quầy',
          customerPhone: walkInForm.phone || '0900000000',
          notes: `Khách đặt tại quầy: ${walkInForm.username || 'Walk-in'}`,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d?.success === false) {
        alert(d?.message || 'Không thể tạo đơn đặt sân tại quầy (khung giờ có thể vừa được giữ/đặt).');
        return;
      }
      const newBk = {
        id: d?.booking?.id || d?.bookingId || Date.now(),
        booking_code: d?.bookingCode || d?.booking?.booking_code,
        username: walkInForm.username || 'Khách tại quầy',
        customer_phone: walkInForm.phone || '0900000000',
        fieldName: chosenField?.name || 'Sân thể thao',
        field_id: chosenField?.id || 1,
        booking_date: dateStr,
        start_time: startHour,
        end_time: endHour,
        time_slots: `${startHour}`,
        total_price: d?.finalPrice ?? finalTotal,
        status: d?.booking?.booking_status || 'Chờ thanh toán',
        booking_status: d?.booking?.booking_status || 'Chờ thanh toán',
        payment_status: d?.booking?.payment_status || 'pending_payment',
      };
      setBookings([newBk, ...bookings]);
      setShowWalkInModal(false);
    } catch (err) {
      console.error(err);
      alert('Lỗi kết nối khi tạo đơn đặt sân tại quầy.');
    }
  };

  const perksBookingsCount = useMemo(
    () => bookings.filter((b) => getBookingPerksMeta(b).hasPerks).length,
    [bookings, getBookingPerksMeta]
  );

  const filtered = bookings.filter((b) => {
    const perksMeta = getBookingPerksMeta(b);
    const kw = q.toLowerCase();
    const matchQ =
      !kw ||
      String(b.id).includes(kw) ||
      (b.booking_code || '').toLowerCase().includes(kw) ||
      (b.username || '').toLowerCase().includes(kw) ||
      (b.fieldName || '').toLowerCase().includes(kw) ||
      (b.status || '').toLowerCase().includes(kw) ||
      (perksMeta.campaignCode || '').toLowerCase().includes(kw) ||
      (perksMeta.voucherCode || '').toLowerCase().includes(kw) ||
      perksMeta.bonusPerks.some((p) => p.toLowerCase().includes(kw));

    const s = (b.status || '').toLowerCase();
    const matchStatus =
      statusFilter === 'ALL' ||
      (statusFilter === 'PENDING' && (s.includes('chờ') || s.includes('pending') || s.includes('hold'))) ||
      (statusFilter === 'CONFIRMED' && (s.includes('xác nhận') || s.includes('confirmed') || s.includes('paid') || s.includes('duyệt'))) ||
      (statusFilter === 'CANCELLED' && (s.includes('huỷ') || s.includes('hủy') || s.includes('cancel')));

    const matchField =
      fieldFilter === 'ALL' ||
      String(b.field_id) === String(fieldFilter) ||
      (b.fieldName || '') === fieldFilter;

    const matchPerks = !onlyPerksFilter || perksMeta.hasPerks;

    return matchQ && matchStatus && matchField && matchPerks;
  });

  // Bản đồ các ca đặt sân có quà tặng chiến dịch theo ngày scheduleDate -> phục vụ Lịch sân Live cho Nhân viên
  const { schedulePerksByFieldAndHour, schedulePerksListByField } = useMemo(() => {
    const byFieldHour = {};
    const listByField = {};

    bookings.forEach((b) => {
      const s = (b.status || b.booking_status || '').toLowerCase();
      if (s.includes('huỷ') || s.includes('hủy') || s.includes('cancel') || s.includes('expired')) {
        return;
      }

      const bDate = extractBookingDateStr(b);
      if (bDate !== scheduleDate) return;

      const perksMeta = getBookingPerksMeta(b);
      if (!perksMeta.hasPerks) return;

      const matchedField =
        fields.find((f) => Number(f.id) === Number(b.field_id)) ||
        fields.find(
          (f) => f.name && b.fieldName && f.name.toLowerCase() === b.fieldName.toLowerCase()
        );
      const fid = Number(matchedField?.id || b.field_id || 0);
      if (!fid) return;

      const slotHours = extractBookingSlotHours(b);
      const entryRecord = {
        booking: b,
        bookingId: b.id,
        bookingCode: b.booking_code || `#${b.id}`,
        customerName: b.username || b.customer_name || `Khách hàng #${b.user_id || 1}`,
        timeRange:
          b.start_time && b.end_time
            ? `${formatTimeRange(b.start_time, b.end_time)}`
            : b.time_slot || (slotHours.length ? `${slotHours[0]} - ${nextHourKey(slotHours[slotHours.length - 1])}` : ''),
        slotHours,
        ...perksMeta,
      };

      if (!listByField[fid]) listByField[fid] = [];
      listByField[fid].push(entryRecord);

      if (!byFieldHour[fid]) byFieldHour[fid] = {};
      slotHours.forEach((hk) => {
        if (!byFieldHour[fid][hk]) byFieldHour[fid][hk] = [];
        byFieldHour[fid][hk].push(entryRecord);
      });
    });

    return {
      schedulePerksByFieldAndHour: byFieldHour,
      schedulePerksListByField: listByField,
    };
  }, [bookings, fields, scheduleDate, getBookingPerksMeta]);

  const scheduleFields = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return fields.filter((f) => {
      if (scheduleBranchFilter !== 'ALL' && String(f.branch_id) !== String(scheduleBranchFilter)) {
        return false;
      }
      if (fieldFilter !== 'ALL' && String(f.id) !== String(fieldFilter) && f.name !== fieldFilter) {
        return false;
      }
      if (kw) {
        const matchName = (f.name || '').toLowerCase().includes(kw);
        const matchBranch = (f.branch_name || '').toLowerCase().includes(kw);
        const matchType = (f.type || '').toLowerCase().includes(kw);
        if (!matchName && !matchBranch && !matchType) return false;
      }
      return true;
    });
  }, [fields, scheduleBranchFilter, fieldFilter, q]);

  const pendingCount = bookings.filter((b) => {
    const s = (b.status || '').toLowerCase();
    return s.includes('chờ') || s.includes('pending') || s.includes('hold');
  }).length;

  const confirmedCount = bookings.filter((b) => {
    const s = (b.status || '').toLowerCase();
    return s.includes('xác nhận') || s.includes('confirmed') || s.includes('paid');
  }).length;

  const filteredRevenue = filtered.reduce((acc, b) => {
    const s = (b.status || '').toLowerCase();
    if (s.includes('huỷ') || s.includes('hủy') || s.includes('cancel')) return acc;
    return acc + Number(b.total_price || 0);
  }, 0);

  return (
    <div className="flex-1 flex flex-col gap-4 min-h-0 overflow-hidden">
      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng đơn đặt sân</div>
            <div className="text-white font-extrabold text-xl mt-0.5">{bookings.length} đơn</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Calendar size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Đang chờ xác nhận</div>
            <div className="text-amber-400 font-extrabold text-xl mt-0.5">{pendingCount} đơn</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Clock size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Đã duyệt & Thanh toán</div>
            <div className="text-emerald-400 font-extrabold text-xl mt-0.5">{confirmedCount} đơn</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <CheckCircle2 size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Doanh thu theo bộ lọc</div>
            <div className="text-purple-400 font-extrabold text-xl mt-0.5">{filteredRevenue.toLocaleString()}đ</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <DollarSign size={18} />
          </div>
        </div>
      </div>

      {/* Live Socket.io Pricing Update Notice */}
      {livePricingToast && (
        <div className="shrink-0 px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-xs font-semibold flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Sparkles size={14} className="text-emerald-400 shrink-0" />
            {livePricingToast}
          </span>
          <button
            type="button"
            onClick={() => setLivePricingToast(null)}
            className="text-emerald-300/70 hover:text-white"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Main Content Box */}
      <div className="flex-1 min-h-0 bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col">
        {/* Sub-view Switcher: Danh sách Đơn đặt vs Bảng giá & Lịch sân Live (cho Nhân viên báo giá tại quầy) */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-white/10 shrink-0">
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-900/90 border border-white/10">
            <button
              type="button"
              onClick={() => setActiveSubView('orders')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                activeSubView === 'orders'
                  ? 'bg-emerald-500 text-slate-950 shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <List size={13} /> Danh sách đơn đặt ({bookings.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveSubView('schedule')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                activeSubView === 'schedule'
                  ? 'bg-emerald-500 text-slate-950 shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <LayoutGrid size={13} /> Bảng giá & Lịch sân Live
              {activeDynamicSlotsTotal > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold ${
                    activeSubView === 'schedule'
                      ? 'bg-slate-950/20 text-slate-950'
                      : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  }`}
                >
                  {activeDynamicSlotsTotal} AI Live
                </span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {activeDynamicSlotsTotal > 0 && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-[11px] font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Đang áp dụng {activeDynamicSlotsTotal} khung giờ giá động ngày {formatDateOnly(scheduleDate)}
              </span>
            )}
            <button
              onClick={() => {
                setWalkInForm((prev) => ({
                  ...prev,
                  field_id: fields[0]?.id || '',
                  booking_date: scheduleDate,
                  total_price: fields[0]?.price_per_hour || 200000,
                }));
                setShowWalkInModal(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 font-bold text-xs shadow-lg shadow-emerald-500/20 shrink-0 transition-all"
            >
              <Plus size={14} /> Đặt sân tại quầy
            </button>
          </div>
        </div>

        {activeSubView === 'orders' ? (
          <>
            {/* Filter & Search Bar for Orders */}
            <div className="flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3 mb-4 shrink-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                {[
                  { id: 'ALL', label: `Tất cả (${bookings.length})` },
                  { id: 'PENDING', label: `Chờ duyệt (${pendingCount})` },
                  { id: 'CONFIRMED', label: `Đã xác nhận (${confirmedCount})` },
                  { id: 'CANCELLED', label: 'Đã huỷ' },
                ].map((st) => (
                  <button
                    key={st.id}
                    onClick={() => setStatusFilter(st.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                      statusFilter === st.id
                        ? 'bg-emerald-500 text-slate-950 shadow'
                        : 'bg-white/5 text-slate-400 hover:text-white hover:bg-white/10'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}

                <select
                  value={fieldFilter}
                  onChange={(e) => setFieldFilter(e.target.value)}
                  className="bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none"
                >
                  <option value="ALL">Tất cả sân thể thao</option>
                  {fields.map((f) => (
                    <option key={f.id} value={f.name}>
                      {f.name}
                    </option>
                  ))}
                </select>

                {perksBookingsCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setOnlyPerksFilter((prev) => !prev)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                      onlyPerksFilter
                        ? 'bg-gradient-to-r from-amber-400 to-emerald-400 text-slate-950 border-amber-300 shadow'
                        : 'bg-amber-500/15 text-amber-200 border-amber-400/35 hover:bg-amber-500/25'
                    }`}
                  >
                    <Gift size={13} />
                    Quà tặng chiến dịch ({perksBookingsCount})
                  </button>
                )}
              </div>

              <div className="relative sm:w-64">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Tìm mã đơn, khách hàng, sân, quà tặng..."
                  className="w-full bg-slate-900/90 border border-white/10 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
                />
              </div>
            </div>

            {/* Bookings Table */}
            <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-white/[0.07]">
              <table className="w-full text-left border-collapse min-w-[780px]">
                <thead>
                  <tr className="text-slate-400 text-[11px] uppercase tracking-wider border-b border-white/10 bg-slate-900/90 sticky top-0 z-10">
                    <th className="py-3 px-4 font-semibold">Mã đơn</th>
                    <th className="py-3 px-3 font-semibold">Khách hàng</th>
                    <th className="py-3 px-3 font-semibold">Sân thể thao</th>
                    <th className="py-3 px-3 font-semibold">Thời gian nhận sân</th>
                    <th className="py-3 px-3 font-semibold">Tổng tiền</th>
                    <th className="py-3 px-3 font-semibold">Trạng thái</th>
                    <th className="py-3 px-4 font-semibold text-right">Thao tác vận hành</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-xs">
                  {filtered.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-500">
                        Không có lịch đặt sân nào khớp với bộ lọc hiện tại.
                      </td>
                    </tr>
                  ) : (
                    filtered.map((b) => {
                      const s = (b.status || '').toLowerCase();
                      const isCancel = s.includes('huỷ') || s.includes('hủy') || s.includes('cancel');
                      const isPend = s.includes('chờ') || s.includes('pending') || s.includes('hold');
                      const perksMeta = getBookingPerksMeta(b);
                      const perksTooltip = perksMeta.hasPerks
                        ? `Quà tặng chiến dịch: ${perksMeta.bonusPerks.join(', ')}${
                            perksMeta.campaignCode ? ` (${perksMeta.campaignCode})` : ''
                          }${perksMeta.perksDelivered ? ' • Đã bàn giao quà' : ' • Cần chuẩn bị trước khi khách đến'}`
                        : '';
                      const enrichedBookingForQR = perksMeta.hasPerks
                        ? {
                            ...b,
                            bonusPerks: perksMeta.bonusPerks,
                            bonus_perks_json: b.bonus_perks_json || JSON.stringify(perksMeta.bonusPerks),
                            applied_campaign_code: b.applied_campaign_code || perksMeta.campaignCode,
                          }
                        : b;

                      return (
                        <tr key={b.id} className="hover:bg-white/[0.03] transition-colors">
                          <td className="py-3 px-4 text-slate-400 font-mono font-bold">
                            <div>#{b.id}</div>
                            {b.booking_code && (
                              <div className="text-[10px] text-slate-500 font-normal">{b.booking_code}</div>
                            )}
                          </td>
                          <td className="py-3 px-3">
                            <div className="text-white font-semibold">{b.username || `Khách hàng #${b.user_id || 1}`}</div>
                            <div className="text-[10px] text-slate-500">Đặt trực tuyến / VietQR</div>
                            {perksMeta.hasPerks && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1" title={perksTooltip}>
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-gradient-to-r from-amber-500/20 to-emerald-500/20 border border-amber-400/50 text-amber-200 text-[10px] font-bold">
                                  <Gift size={10} className="text-amber-300 shrink-0" />
                                  🎁 Có quà tặng chiến dịch
                                </span>
                                {perksMeta.bonusPerks.map((perk, idx) => (
                                  <span
                                    key={`${b.id}-perk-${idx}`}
                                    className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold"
                                  >
                                    {perk}
                                  </span>
                                ))}
                                {perksMeta.perksDelivered && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-500/25 border border-emerald-400/40 text-emerald-200 text-[9.5px] font-bold">
                                    ✓ Đã phát
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-slate-200 font-medium">{b.fieldName || `Sân #${b.field_id || 1}`}</td>
                          <td className="py-3 px-3 text-slate-300">
                            {formatBookingDateTime(b.booking_date || b.date, b.start_time, b.end_time)}
                          </td>
                          <td className="py-3 px-3 text-emerald-400 font-extrabold">
                            {Number(b.total_price || 0).toLocaleString()}đ
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`px-2.5 py-0.5 rounded-md border text-[10px] font-bold ${
                                isCancel
                                  ? 'text-rose-300 bg-rose-500/15 border-rose-500/30'
                                  : isPend
                                  ? 'text-amber-300 bg-amber-500/15 border-amber-500/30'
                                  : 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
                              }`}
                            >
                              {b.status || 'Đã xác nhận'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                onClick={() => setQrBooking(enrichedBookingForQR)}
                                title="Xem mã QR Check-in của đơn này"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 text-[11px] font-semibold transition-colors"
                              >
                                <QrCode size={12} /> QR
                              </button>
                              {b.status !== 'Đã xác nhận' && (
                                <button
                                  onClick={() => updateStatus(b.id, 'Đã xác nhận')}
                                  title="Xác nhận đơn"
                                  className="p-1.5 bg-emerald-500/15 hover:bg-emerald-500/30 rounded-lg text-emerald-300 border border-emerald-500/30 transition-colors"
                                >
                                  <Check size={13} />
                                </button>
                              )}
                              {b.status !== 'Đã huỷ' && (
                                <button
                                  onClick={() => updateStatus(b.id, 'Đã huỷ')}
                                  title="Huỷ đơn"
                                  className="p-1.5 bg-amber-500/15 hover:bg-amber-500/30 rounded-lg text-amber-300 border border-amber-500/30 transition-colors"
                                >
                                  <X size={13} />
                                </button>
                              )}
                              <button
                                onClick={() => del(b.id)}
                                title="Xoá đơn"
                                className="p-1.5 bg-rose-500/15 hover:bg-rose-500/30 rounded-lg text-rose-300 border border-rose-500/30 transition-colors"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          /* STAFF LIVE SCHEDULE & EFFECTIVE SLOT PRICING MATRIX */
          <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
            {/* Bộ lọc ngày, chi nhánh & chú thích giá động */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 shrink-0">
              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 bg-slate-900 border border-white/10 rounded-xl px-2.5 py-1.5">
                  <Calendar size={13} className="text-emerald-400" />
                  <span className="text-[11px] text-slate-400 font-semibold">Ngày:</span>
                  <DateInput
                    aria-label="Ngày xem lịch sân"
                    value={scheduleDate}
                    onChange={(e) => setScheduleDate(e.target.value)}
                    className="bg-transparent text-white text-xs font-bold focus:outline-none"
                  />
                </div>

                {branches.length > 0 && (
                  <select
                    value={scheduleBranchFilter}
                    onChange={(e) => setScheduleBranchFilter(e.target.value)}
                    className="bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none"
                  >
                    <option value="ALL">Tất cả chi nhánh</option>
                    {branches.map((br) => (
                      <option key={br.id} value={br.id}>
                        {br.name}
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={() => fetchLiveSchedulePricing({ silent: false })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-xs font-semibold transition-all"
                >
                  <RefreshCw size={12} className={livePricingLoading ? 'animate-spin text-emerald-400' : ''} />
                  Đồng bộ giá
                </button>
              </div>

              <div className="flex items-center gap-3 text-[11px] flex-wrap">
                <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-[10px]">
                    -%
                  </span>
                  Giảm giờ thấp điểm
                </span>
                <span className="inline-flex items-center gap-1 text-orange-300 font-semibold">
                  <span className="px-1.5 py-0.5 rounded bg-orange-500/20 border border-orange-500/40 text-[10px]">
                    +% Giờ vàng
                  </span>
                  Phụ thu giờ vàng
                </span>
                <span className="inline-flex items-center gap-1 text-amber-200 font-semibold">
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-[10px] text-amber-200">
                    🎁 Quà tặng
                  </span>
                  Chuẩn bị quà chiến dịch
                </span>
                <span className="text-slate-400">Nhấn vào khung giờ để tạo đơn khách tại quầy đúng giá Live</span>
              </div>
            </div>

            {/* Danh sách sân & lưới giá khung giờ 06:00 - 22:00 */}
            <div className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1">
              {livePricingLoading && Object.keys(liveSlotMapByField).length === 0 ? (
                <div className="py-12 text-center text-slate-400 text-xs">
                  Đang tải bảng giá động trực tiếp cho ngày {formatDateOnly(scheduleDate)}...
                </div>
              ) : scheduleFields.length === 0 ? (
                <div className="py-12 text-center text-slate-500 text-xs">
                  Không có sân nào khớp bộ lọc hiện tại.
                </div>
              ) : (
                scheduleFields.map((f) => {
                  const basePrice = Number(f.price_per_hour || 180000);
                  const fieldMap = liveSlotMapByField[Number(f.id)] || {};
                  const avail = liveAvailByField[Number(f.id)];
                  const brName =
                    f.branch_name || branches.find((b) => String(b.id) === String(f.branch_id))?.name || 'Cơ sở chính';
                  const dynSlotsCount = Object.values(fieldMap).filter(
                    (s) => s.isDynamicPrice && s.effectivePrice !== s.basePrice
                  ).length;
                  const fieldPerksByHour = schedulePerksByFieldAndHour[Number(f.id)] || {};
                  const fieldPerksBookings = schedulePerksListByField[Number(f.id)] || [];

                  return (
                    <div
                      key={f.id}
                      className="rounded-xl border border-white/10 bg-slate-900/60 p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-white font-bold text-sm">{f.name}</span>
                          <span className="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-slate-300 text-[10px] font-semibold">
                            📍 {brName}
                          </span>
                          <span className="text-slate-400 text-[11px]">
                            Giá gốc: <strong className="text-slate-200">{formatVND(basePrice)}/h</strong>
                          </span>
                          {dynSlotsCount > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-bold">
                              <Sparkles size={10} /> {dynSlotsCount} khung giờ áp dụng giá AI
                            </span>
                          )}
                          {fieldPerksBookings.length > 0 && (
                            <span
                              title={fieldPerksBookings
                                .map(
                                  (it) =>
                                    `${it.timeRange || 'Trong ngày'} - ${it.customerName}: ${it.bonusPerks.join(', ')}`
                                )
                                .join(' | ')}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gradient-to-r from-amber-500/20 to-emerald-500/20 border border-amber-400/50 text-amber-200 text-[10px] font-bold"
                            >
                              <Gift size={10} className="text-amber-300" />
                              🎁 {fieldPerksBookings.length} đơn có quà tặng chiến dịch
                            </span>
                          )}
                        </div>
                        {avail && (
                          <span className="text-[11px] text-slate-300 font-semibold">
                            Trống <strong className="text-emerald-400">{avail.availableCount}</strong>/{avail.totalSlots} ca
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 xl:grid-cols-9 gap-1.5">
                        {STANDARD_HOURS.map(({ start, end }) => {
                          const entry =
                            fieldMap[start] ||
                            normalizeSlotEntry(
                              {
                                fieldId: f.id,
                                startTime: start,
                                endTime: end,
                                basePrice,
                                effectivePrice: basePrice,
                                changePercent: 0,
                                isDynamicPrice: false,
                              },
                              basePrice,
                              start
                            );
                          const absPct = Math.abs(Math.round(entry.changePercent || 0));
                          const slotPerkOrders = fieldPerksByHour[start] || [];
                          const slotPerksList = Array.from(
                            new Set(slotPerkOrders.flatMap((o) => o.bonusPerks))
                          );
                          const hasSlotPerks = slotPerksList.length > 0;
                          const slotTooltip = hasSlotPerks
                            ? `🎁 Có quà tặng chiến dịch: ${slotPerksList.join(', ')} (${slotPerkOrders
                                .map((o) => `${o.customerName} ${o.bookingCode}`)
                                .join(', ')}) • Nhấn để tạo đơn tại quầy khung ${start} - ${end} (${formatVND(entry.effectivePrice)})`
                            : `Nhấn để tạo đơn khách tại quầy khung ${start} - ${end} (${formatVND(entry.effectivePrice)})`;

                          return (
                            <button
                              key={start}
                              type="button"
                              onClick={() => openWalkInForSlot(f, entry)}
                              title={slotTooltip}
                              className={`p-2 rounded-xl border text-left transition-all hover:scale-[1.02] ${
                                entry.isDiscounted
                                  ? 'bg-emerald-500/10 border-emerald-500/40 hover:bg-emerald-500/20'
                                  : entry.isPeakSurcharge
                                  ? 'bg-orange-500/10 border-orange-500/40 hover:bg-orange-500/20'
                                  : 'bg-slate-950/70 border-white/10 hover:border-emerald-500/40'
                              } ${hasSlotPerks ? 'ring-1 ring-amber-400/70 shadow-sm shadow-amber-500/15' : ''}`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[11px] font-bold text-white">{start}</span>
                                {entry.isDiscounted && absPct > 0 && (
                                  <span className="px-1 py-0.5 rounded bg-emerald-500/25 text-emerald-300 text-[9px] font-extrabold leading-none">
                                    -{absPct}%
                                  </span>
                                )}
                                {entry.isPeakSurcharge && absPct > 0 && (
                                  <span className="px-1 py-0.5 rounded bg-orange-500/25 text-orange-300 text-[9px] font-extrabold leading-none">
                                    +{absPct}%
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 flex flex-col">
                                {entry.isDiscounted && (
                                  <span className="text-[9.5px] text-slate-500 line-through leading-tight">
                                    {formatVND(entry.basePrice)}
                                  </span>
                                )}
                                <span
                                  className={`text-[11px] font-extrabold leading-tight ${
                                    entry.isDiscounted
                                      ? 'text-emerald-300'
                                      : entry.isPeakSurcharge
                                      ? 'text-orange-300'
                                      : 'text-slate-200'
                                  }`}
                                >
                                  {formatVND(entry.effectivePrice)}
                                </span>
                                {entry.isPeakSurcharge && (
                                  <span className="text-[8.5px] text-orange-400/90 font-semibold leading-tight mt-0.5">
                                    Giờ vàng
                                  </span>
                                )}
                                {hasSlotPerks && (
                                  <span
                                    className="mt-1 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-gradient-to-r from-amber-500/25 to-emerald-500/20 border border-amber-400/50 text-amber-200 text-[8.5px] font-bold leading-tight truncate max-w-full"
                                    title={`🎁 Có quà tặng chiến dịch: ${slotPerksList.join(', ')}`}
                                  >
                                    🎁 {slotPerksList[0]}
                                  </span>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {/* Danh sách nhắc nhân viên chuẩn bị quà tặng chiến dịch theo khung giờ trong ngày */}
                      {fieldPerksBookings.length > 0 && (
                        <div className="rounded-xl bg-gradient-to-r from-amber-500/10 via-emerald-950/50 to-emerald-500/10 border border-amber-400/35 px-3 py-2 space-y-1.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-200">
                            <Gift size={12} className="text-amber-300 shrink-0" />
                            <span>
                              🎁 Nhắc chuẩn bị quà tặng chiến dịch ({formatDateOnly(scheduleDate)}):
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {fieldPerksBookings.map((item) => (
                              <div
                                key={`${f.id}-perk-order-${item.bookingId}`}
                                className="inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/40 border border-amber-400/30 text-[10.5px]"
                              >
                                {item.timeRange && (
                                  <span className="font-mono font-bold text-cyan-300">
                                    {item.timeRange}
                                  </span>
                                )}
                                <span className="text-white font-semibold">{item.customerName}</span>
                                <span className="text-amber-200 font-bold">
                                  🎁 {item.bonusPerks.join(', ')}
                                </span>
                                {item.perksDelivered ? (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/25 text-emerald-300 text-[9.5px] font-bold">
                                    ✓ Đã phát
                                  </span>
                                ) : (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[9.5px] font-bold">
                                    Chuẩn bị trước
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Customer QR Modal for Admin Inspection */}
      {qrBooking && <CustomerQRModal booking={qrBooking} onClose={() => setQrBooking(null)} />}

      {/* Walk-in Booking Modal (Đồng bộ 100% giá thực tế theo ngày & khung giờ với Website) */}
      {showWalkInModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateWalkIn}
            className="bg-[#0f1628] border border-white/15 rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-3 text-xs"
          >
            <div className="flex justify-between items-center pb-2 border-b border-white/10">
              <h3 className="text-white font-bold text-base">Tạo Đơn Đặt Sân Trực Tiếp Tại Quầy</h3>
              <button type="button" onClick={() => setShowWalkInModal(false)} className="text-slate-400 hover:text-white">
                <X size={18} />
              </button>
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Tên khách hàng *</label>
              <input
                required
                value={walkInForm.username}
                onChange={(e) => setWalkInForm({ ...walkInForm, username: e.target.value })}
                placeholder="VD: Anh Minh (Khách đặt tại quầy)"
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Số điện thoại liên hệ</label>
              <input
                value={walkInForm.phone}
                onChange={(e) => setWalkInForm({ ...walkInForm, phone: e.target.value })}
                placeholder="0909 888 999"
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Chọn sân thể thao *</label>
              <select
                value={walkInForm.field_id}
                onChange={(e) => {
                  const f = fields.find((x) => String(x.id) === String(e.target.value));
                  setWalkInForm({
                    ...walkInForm,
                    field_id: e.target.value,
                    total_price: f?.price_per_hour || walkInForm.total_price,
                  });
                }}
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              >
                {fields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} (Gốc: {Number(f.price_per_hour || 0).toLocaleString()}đ/h)
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="walk-in-booking-date" className="text-slate-300 block mb-1">Ngày nhận sân</label>
                <DateInput
                  id="walk-in-booking-date"
                  value={walkInForm.booking_date}
                  onChange={(e) => setWalkInForm({ ...walkInForm, booking_date: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Khung giờ (Giá Live)</label>
                <select
                  value={walkInForm.time_slot}
                  onChange={(e) => setWalkInForm({ ...walkInForm, time_slot: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                >
                  {STANDARD_HOURS.map(({ start, label }) => {
                    const slotInfo = walkInSlotMap[start];
                    const suffix = slotInfo
                      ? slotInfo.isDiscounted
                        ? ` • ${formatVND(slotInfo.effectivePrice)} (${slotInfo.changePercent}%)`
                        : slotInfo.isPeakSurcharge
                        ? ` • ${formatVND(slotInfo.effectivePrice)} (+${Math.abs(slotInfo.changePercent)}% Giờ vàng)`
                        : ` • ${formatVND(slotInfo.effectivePrice)}`
                      : '';
                    return (
                      <option key={start} value={label}>
                        {label}
                        {suffix}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            {/* Khung báo giá Live đồng bộ với Website */}
            <div className="p-2.5 rounded-xl bg-slate-900/90 border border-emerald-500/25 flex items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="text-[10.5px] text-slate-400 flex items-center gap-1.5">
                  <Sparkles size={11} className="text-emerald-400" />
                  Báo giá đồng bộ Website ({formatDateOnly(walkInForm.booking_date)}):
                </div>
                <div className="flex items-center gap-2">
                  {selectedWalkInSlotInfo?.isDiscounted && (
                    <span className="text-slate-500 line-through text-[11px]">
                      {formatVND(selectedWalkInSlotInfo.basePrice)}
                    </span>
                  )}
                  <span className="text-emerald-400 font-extrabold text-sm">
                    {walkInPriceLoading ? 'Đang tra giá...' : formatVND(selectedWalkInSlotInfo?.effectivePrice)}
                  </span>
                </div>
              </div>
              {selectedWalkInSlotInfo?.isDiscounted && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-bold text-[10.5px]">
                  <TrendingDown size={11} /> -{Math.abs(selectedWalkInSlotInfo.changePercent)}%
                </span>
              )}
              {selectedWalkInSlotInfo?.isPeakSurcharge && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-orange-500/20 border border-orange-500/40 text-orange-300 font-bold text-[10.5px]">
                  <Flame size={11} /> +{Math.abs(selectedWalkInSlotInfo.changePercent)}% Giờ vàng
                </span>
              )}
            </div>

            <div>
              <label className="text-slate-300 block mb-1">Tổng thanh toán (VNĐ)</label>
              <input
                type="number"
                value={walkInForm.total_price}
                onChange={(e) => setWalkInForm({ ...walkInForm, total_price: Number(e.target.value) })}
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-emerald-400 font-bold"
              />
            </div>
            <div className="pt-3 border-t border-white/10 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowWalkInModal(false)}
                className="px-4 py-2 rounded-xl bg-white/5 text-slate-300"
              >
                Huỷ
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold">
                Xác nhận đặt sân
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
