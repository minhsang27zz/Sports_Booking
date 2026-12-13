import { executeQuery, sql } from '../database/ormconfig';
import { FieldInfo } from './catalog-client.service';

export const STANDARD_SLOT_HOURS: string[] = Array.from({ length: 17 }, (_, idx) => {
  const h = idx + 6; // 06:00 .. 22:00
  return `${h < 10 ? '0' + h : h}:00`;
});

export interface NormalizedSlotRange {
  startTime: string;  // 'HH:MM'
  endTime: string;    // 'HH:MM'
  cleanStart: string; // 'HH:MM:00'
  cleanEnd: string;   // 'HH:MM:00'
  label: string;      // 'HH:MM - HH:MM'
}

export interface SlotPriceEntry {
  fieldId: number;
  fieldName?: string;
  branchId: number | null;
  bookingDate: string;
  startTime: string;
  endTime: string;
  label: string;
  basePrice: number;
  effectivePrice: number;
  changePercent: number;
  minGuardrailPct?: number;
  maxGuardrailPct?: number;
  ruleCode: string | null;
  ruleName: string | null;
  proposalCode: string | null;
  versionTag: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  isDynamicPrice: boolean;
}

export function getLocalTodayDateStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDbDate(val: any): string {
  if (!val) return getLocalTodayDateStr();
  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }
  return String(val).slice(0, 10);
}

export function formatDbTime(val: any): string {
  if (!val) return '00:00';
  if (val instanceof Date) {
    const h = String(val.getUTCHours()).padStart(2, '0');
    const m = String(val.getUTCMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  }
  const s = String(val).trim();
  if (/^\d{1,2}:\d{2}/.test(s)) {
    const [hStr, mStr] = s.split(':');
    return `${hStr.padStart(2, '0')}:${mStr.slice(0, 2)}`;
  }
  return s.slice(0, 5);
}

/**
 * Chuẩn hóa chuỗi giờ ('8', '8:00', '08:00:00', '08:00 - 09:00', Date) thành 'HH:MM'
 */
export function normalizeHourStr(raw: any): string {
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date) return formatDbTime(raw);
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const h = Math.max(0, Math.min(23, Math.floor(raw)));
    return `${String(h).padStart(2, '0')}:00`;
  }
  let s = String(raw).trim();
  if (!s) return '';
  if (s.includes('-')) {
    s = s.split('-')[0].trim();
  }
  if (/^\d{1,2}$/.test(s)) {
    return `${s.padStart(2, '0')}:00`;
  }
  const match = s.match(/^(\d{1,2}):(\d{2})/);
  if (match) {
    return `${match[1].padStart(2, '0')}:${match[2]}`;
  }
  return s.slice(0, 5);
}

export function computeNextHourStr(startTime: string): string {
  const norm = normalizeHourStr(startTime);
  const [hStr, mStr] = norm.split(':');
  const nextH = (parseInt(hStr || '0', 10) + 1) % 24;
  return `${String(nextH).padStart(2, '0')}:${mStr || '00'}`;
}

export function expandRangeToHourlySlots(startRaw: any, endRaw?: any): NormalizedSlotRange[] {
  const startTime = normalizeHourStr(startRaw);
  if (!startTime || !startTime.includes(':')) return [];

  const [sHStr, sMStr] = startTime.split(':');
  const startH = parseInt(sHStr, 10);
  const mins = sMStr || '00';
  if (!Number.isFinite(startH)) return [];

  let endH = startH + 1;
  if (endRaw !== undefined && endRaw !== null && String(endRaw).trim() !== '') {
    const normEnd = normalizeHourStr(endRaw);
    const parsedEndH = parseInt(normEnd.split(':')[0], 10);
    if (Number.isFinite(parsedEndH) && parsedEndH > startH) {
      endH = parsedEndH;
    }
  }

  const out: NormalizedSlotRange[] = [];
  for (let h = startH; h < endH; h++) {
    const st = `${String(h).padStart(2, '0')}:${mins}`;
    const et = `${String(h + 1).padStart(2, '0')}:${mins}`;
    out.push({
      startTime: st,
      endTime: et,
      cleanStart: `${st}:00`,
      cleanEnd: `${et}:00`,
      label: `${st} - ${et}`,
    });
  }
  return out;
}

/**
 * Chuẩn hóa mọi dạng đầu vào khung giờ (single range 17:00-19:00, slots object array, timeSlots string array, time string)
 * thành danh sách khung giờ 1 tiếng không trùng lặp và sắp xếp tăng dần.
 */
export function normalizeRequestedSlots(body: any): NormalizedSlotRange[] {
  if (!body || typeof body !== 'object') return [];
  const collected: NormalizedSlotRange[] = [];

  const pushEntry = (entry: any) => {
    if (!entry) return;
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (!trimmed) return;
      if (trimmed.includes(',')) {
        trimmed.split(',').forEach((part) => pushEntry(part));
        return;
      }
      if (trimmed.includes('-')) {
        const [sPart, ePart] = trimmed.split('-').map((p) => p.trim());
        collected.push(...expandRangeToHourlySlots(sPart, ePart));
      } else {
        collected.push(...expandRangeToHourlySlots(trimmed));
      }
      return;
    }
    if (typeof entry === 'object') {
      const st = entry.startTime ?? entry.start_time ?? entry.slot ?? entry.slotHour ?? entry.time;
      const et = entry.endTime ?? entry.end_time;
      if (st) {
        if (typeof st === 'string' && st.includes('-') && !et) {
          pushEntry(st);
        } else {
          collected.push(...expandRangeToHourlySlots(st, et));
        }
      }
    }
  };

  if (Array.isArray(body.slots) && body.slots.length > 0) {
    body.slots.forEach(pushEntry);
  } else if (Array.isArray(body.timeSlots) && body.timeSlots.length > 0) {
    body.timeSlots.forEach(pushEntry);
  } else if (Array.isArray(body.time_slots) && body.time_slots.length > 0) {
    body.time_slots.forEach(pushEntry);
  } else if (body.startTime || body.start_time) {
    const st = body.startTime ?? body.start_time;
    const et = body.endTime ?? body.end_time;
    collected.push(...expandRangeToHourlySlots(st, et));
  } else if (body.time) {
    pushEntry(body.time);
  }

  // Deduplicate by startTime and sort ascending
  const byStart = new Map<string, NormalizedSlotRange>();
  for (const item of collected) {
    if (!byStart.has(item.startTime)) {
      byStart.set(item.startTime, item);
    }
  }
  return Array.from(byStart.values()).sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export async function fetchActiveSlotPriceRows(
  date: string,
  fieldId?: number,
  branchId?: number,
  strict = false,
  transaction?: sql.Transaction,
): Promise<any[]> {
  const params: Record<string, { type: sql.ISqlType; value: any }> = {
    bookingDate: { type: sql.Date, value: date },
  };
  let where = 'booking_date = @bookingDate AND is_active = 1';
  if (fieldId && Number.isFinite(fieldId)) {
    where += ' AND field_id = @fieldId';
    params.fieldId = { type: sql.Int, value: Number(fieldId) };
  }
  if (branchId && Number.isFinite(branchId)) {
    where += ' AND branch_id = @branchId';
    params.branchId = { type: sql.Int, value: Number(branchId) };
  }

  try {
    return await executeQuery(
      `
      SELECT id, field_id, branch_id, booking_date, start_time, end_time,
             base_price, effective_price, change_percent, min_guardrail_pct, max_guardrail_pct,
             rule_code, rule_name, proposal_code, version_tag, approved_by, approved_at, is_active
      FROM dbo.ActiveSlotPrices
      WHERE ${where}
      ORDER BY field_id ASC, start_time ASC
      `,
      params,
      transaction,
    );
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

export function buildSlotPriceEntry(
  field: Partial<FieldInfo> & { id: number },
  date: string,
  startTime: string,
  activeRow?: any,
): SlotPriceEntry {
  const normStart = normalizeHourStr(startTime);
  const defaultEnd = computeNextHourStr(normStart);
  const catalogBase = Number(field.price_per_hour || 0);
  const rowBase = activeRow ? Number(activeRow.base_price || 0) : 0;
  const basePrice = catalogBase > 0 ? catalogBase : rowBase > 0 ? rowBase : 180000;

  if (activeRow) {
    const effectivePrice = Number(activeRow.effective_price);
    const computedPct =
      basePrice > 0 ? Number((((effectivePrice - basePrice) / basePrice) * 100).toFixed(2)) : 0;
    const changePercent =
      activeRow.change_percent !== null && activeRow.change_percent !== undefined
        ? Number(activeRow.change_percent)
        : computedPct;
    const endTime = activeRow.end_time ? normalizeHourStr(activeRow.end_time) : defaultEnd;

    return {
      fieldId: Number(field.id),
      fieldName: field.name,
      branchId:
        activeRow.branch_id !== null && activeRow.branch_id !== undefined
          ? Number(activeRow.branch_id)
          : field.branch_id !== undefined
            ? Number(field.branch_id)
            : null,
      bookingDate: date,
      startTime: normStart,
      endTime,
      label: `${normStart} - ${endTime}`,
      basePrice,
      effectivePrice,
      changePercent,
      minGuardrailPct: 60,
      maxGuardrailPct: 110,
      ruleCode: activeRow.rule_code || null,
      ruleName: activeRow.rule_name || null,
      proposalCode: activeRow.proposal_code || null,
      versionTag: activeRow.version_tag || null,
      approvedBy: activeRow.approved_by || null,
      approvedAt:
        activeRow.approved_at instanceof Date
          ? activeRow.approved_at.toISOString()
          : activeRow.approved_at || null,
      isDynamicPrice: true,
    };
  }

  return {
    fieldId: Number(field.id),
    fieldName: field.name,
    branchId: field.branch_id !== undefined ? Number(field.branch_id) : null,
    bookingDate: date,
    startTime: normStart,
    endTime: defaultEnd,
    label: `${normStart} - ${defaultEnd}`,
    basePrice,
    effectivePrice: basePrice,
    changePercent: 0,
    ruleCode: null,
    ruleName: null,
    proposalCode: null,
    versionTag: null,
    approvedBy: null,
    approvedAt: null,
    isDynamicPrice: false,
  };
}

export function safeParseJson<T = any>(raw: any, fallback: T): T {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}
