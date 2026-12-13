import { ForbiddenException, Injectable, ConflictException, BadRequestException, Logger, GoneException } from '@nestjs/common';
import * as sql from 'mssql';
import * as crypto from 'crypto';
import { getDbPool, executeQuery } from '../database/ormconfig';
import { CatalogClientService, FieldInfo } from '../bookings/catalog-client.service';
import { PromotionsService, parseStringList } from '../promotions/promotions.service';
import {
  SlotPriceEntry,
  NormalizedSlotRange,
  buildSlotPriceEntry,
  fetchActiveSlotPriceRows,
  formatDbDate,
  formatDbTime,
  normalizeHourStr,
  normalizeRequestedSlots,
  safeParseJson,
} from '../bookings/slot-pricing.helper';

export interface LockedSlotBreakdownEntry extends SlotPriceEntry {
  dynamicEffectivePrice: number;
  rawDiscountedPrice: number;
  floorPrice: number;
  floorClamped: boolean;
  voucherApplied: boolean;
  voucherDiscountAmount: number;
  finalSlotPrice: number;
  ineligibleReason?: string | null;
}

export interface VoucherSlotsEvaluationResult {
  valid: boolean;
  promotionId: number;
  appliedVoucherCode: string;
  appliedCampaignCode: string | null;
  campaignTitle: string | null;
  discountMode?: 'PERCENTAGE' | 'COURT_CREDIT' | string;
  discount_mode?: 'PERCENTAGE' | 'COURT_CREDIT' | string;
  fixedDiscountAmount?: number | null;
  discountPercent: number;
  priceFloorPct: number;
  allowFloorOverride: boolean;
  maxDiscountAmount: number | null;
  bonusPerks: string[];
  bonusPerksJson: string | null;
  baseTotalPrice: number;
  dynamicTotalPrice: number;
  voucherDiscountAmount: number;
  finalLockedAmount: number;
  floorClamped: boolean;
  qualifyingSlotsCount: number;
  slotBreakdown: LockedSlotBreakdownEntry[];
}

export interface SlotHoldResult {
  success: boolean;
  holdToken: string;
  lockToken: string;
  fieldId: number;
  userId: number;
  date: string;
  startTime: string;
  endTime: string;
  slots: string[];
  expiresAt: string;
  durationMinutes: number;
  lockedPrice: number;
  finalLockedAmount: number;
  baseTotalPrice: number;
  dynamicTotalPrice: number;
  voucherDiscountAmount: number;
  floorClamped: boolean;
  appliedVoucherCode: string | null;
  appliedCampaignCode: string | null;
  bonusPerks: string[];
  slotBreakdown: LockedSlotBreakdownEntry[];
  isPriceLocked: boolean;
  message: string;
}

@Injectable()
export class ConcurrencyLockService {
  private readonly logger = new Logger(ConcurrencyLockService.name);

  constructor(
    private readonly catalogClient: CatalogClientService,
    private readonly promotionsService: PromotionsService,
  ) {}

  private parseStringArray(raw: any): string[] {
    return parseStringList(raw);
  }

  /**
   * Chuẩn hóa slotBreakdown mặc định (không áp voucher) có đủ audit fields
   */
  public buildDefaultLockedSlots(baseSlots: SlotPriceEntry[]): LockedSlotBreakdownEntry[] {
    return baseSlots.map((slot) => {
      const basePrice = Number(slot.basePrice);
      const dynamicEffectivePrice = Number(slot.effectivePrice);
      const floorPrice = Math.round(basePrice * 0.6);
      return {
        ...slot,
        basePrice,
        dynamicEffectivePrice,
        effectivePrice: dynamicEffectivePrice,
        rawDiscountedPrice: dynamicEffectivePrice,
        floorPrice,
        floorClamped: false,
        voucherApplied: false,
        voucherDiscountAmount: 0,
        finalSlotPrice: dynamicEffectivePrice,
        ineligibleReason: null,
      };
    });
  }

  /**
   * Ủy quyền sang PromotionsService.evaluateVoucherForSlots(...) (Single Source of Truth)
   * thực thi Dual-Layer Time Check + Branch/Sport/PlayDate/TimeWindow + Per-Slot + 60% Anti-Double-Discount Floor Guardrail,
   * sau đó giữ nguyên toàn bộ metadata giá động của từng slot trong slotBreakdown.
   */
  async evaluateVoucherForSlots(params: {
    voucherCode: string;
    date: string;
    fieldInfo?: Partial<FieldInfo> | null;
    branchId?: number | null;
    sportType?: string | null;
    slots: SlotPriceEntry[];
  }): Promise<VoucherSlotsEvaluationResult> {
    if (!Array.isArray(params.slots) || params.slots.length === 0) {
      throw new BadRequestException('Danh sách khung giờ đặt sân không được trống!');
    }

    const evalRes = await this.promotionsService.evaluateVoucherForSlots({
      voucherCode: params.voucherCode,
      fieldId: params.fieldInfo?.id ?? params.slots[0]?.fieldId ?? null,
      branchId:
        params.branchId !== undefined && params.branchId !== null
          ? Number(params.branchId)
          : params.fieldInfo?.branch_id ?? params.slots[0]?.branchId ?? null,
      sportType: params.sportType ?? params.fieldInfo?.type ?? null,
      date: String(params.date || '').slice(0, 10),
      slots: params.slots.map((s) => ({
        startTime: s.startTime,
        endTime: s.endTime,
        basePrice: Number(s.basePrice),
        effectivePrice: Number(s.effectivePrice),
        dynamicEffectivePrice: Number(s.effectivePrice),
      })),
    });

    const evalByStart = new Map<string, (typeof evalRes.slotBreakdown)[number]>();
    for (const s of evalRes.slotBreakdown || []) {
      evalByStart.set(normalizeHourStr(s.startTime), s);
    }

    const mergedBreakdown: LockedSlotBreakdownEntry[] = params.slots.map((slot) => {
      const ev = evalByStart.get(normalizeHourStr(slot.startTime));
      if (!ev) {
        const bp = Number(slot.basePrice);
        const dp = Number(slot.effectivePrice);
        return {
          ...slot,
          basePrice: bp,
          dynamicEffectivePrice: dp,
          effectivePrice: dp,
          rawDiscountedPrice: dp,
          floorPrice: Math.round((bp * evalRes.priceFloorPct) / 100),
          floorClamped: false,
          voucherApplied: false,
          voucherDiscountAmount: 0,
          finalSlotPrice: dp,
          ineligibleReason: null,
        };
      }
      return {
        ...slot,
        basePrice: Number(ev.basePrice),
        dynamicEffectivePrice: Number(ev.dynamicEffectivePrice),
        effectivePrice: Number(ev.finalSlotPrice),
        rawDiscountedPrice: Number(ev.rawDiscountedPrice),
        floorPrice: Number(ev.floorPrice),
        floorClamped: Boolean(ev.floorClamped),
        voucherApplied: Boolean(ev.voucherApplied),
        voucherDiscountAmount: Number(ev.voucherDiscountAmount),
        finalSlotPrice: Number(ev.finalSlotPrice),
        ineligibleReason: ev.ineligibleReason ?? null,
      };
    });

    return {
      valid: evalRes.valid,
      promotionId: evalRes.promotionId,
      appliedVoucherCode: evalRes.voucherCode,
      appliedCampaignCode: evalRes.campaignCode,
      campaignTitle: evalRes.campaignTitle,
      discountMode: evalRes.discountMode,
      discount_mode: evalRes.discount_mode,
      fixedDiscountAmount: evalRes.fixedDiscountAmount,
      discountPercent: evalRes.discountPercent,
      priceFloorPct: evalRes.priceFloorPct,
      allowFloorOverride: evalRes.allowFloorOverride,
      maxDiscountAmount: evalRes.maxDiscountAmount,
      bonusPerks: evalRes.bonusPerks,
      bonusPerksJson: evalRes.bonusPerksJson,
      baseTotalPrice: evalRes.baseTotalPrice,
      dynamicTotalPrice: evalRes.dynamicTotalPrice,
      voucherDiscountAmount: evalRes.voucherDiscountAmount,
      finalLockedAmount: evalRes.finalTotalPrice,
      floorClamped: evalRes.floorClamped,
      qualifyingSlotsCount: evalRes.qualifiedSlotCount,
      slotBreakdown: mergedBreakdown,
    };
  }

  /**
   * Khóa đồng thời, giữ chỗ tạm thời (5-10 phút) & chụp ảnh khóa giá (In-flight Hold Protection)
   * Hỗ trợ multi-slot deadlock-free (sắp xếp startTime tăng dần trước SERIALIZABLE UPDLOCK/HOLDLOCK),
   * Per-Slot Voucher + Anti-Double-Discount 60% Floor Guardrail + Bonus Perks snapshot.
   */
  private async priceSlots(
    fieldId: number, date: string, requestedSlots: NormalizedSlotRange[],
    fieldInfo: FieldInfo, voucherCode?: string,
    legacy?: { branchId?: number; sportType?: string },
    transaction?: sql.Transaction,
  ) {
    const activeRows = await fetchActiveSlotPriceRows(date, fieldId, undefined, !legacy, transaction);
    const activeByHour = new Map<string, any>();
    for (const row of activeRows) {
      activeByHour.set(normalizeHourStr(row.start_time), row);
    }

    // Tính giá động hiện hành từng khung giờ 1 tiếng tại thời điểm tạo Hold
    const baseEntries: SlotPriceEntry[] = requestedSlots.map((slot) =>
      buildSlotPriceEntry(fieldInfo, date, slot.startTime, activeByHour.get(slot.startTime)),
    );

    const rawVoucherCode =
      voucherCode;
    const cleanVoucherCode =
      rawVoucherCode && String(rawVoucherCode).trim() ? String(rawVoucherCode).trim().toUpperCase() : null;

    let slotBreakdown: LockedSlotBreakdownEntry[];
    let lockedPrice: number;
    let baseTotalPrice: number;
    let dynamicTotalPrice: number;
    let voucherDiscountAmount = 0;
    let floorClamped = false;
    let appliedVoucherCode: string | null = null;
    let appliedCampaignCode: string | null = null;
    let bonusPerks: string[] = [];
    let bonusPerksJson: string | null = null;

    if (cleanVoucherCode) {
      const evaluation = await this.evaluateVoucherForSlots({
        voucherCode: cleanVoucherCode,
        date,
        fieldInfo,
        branchId: legacy?.branchId !== undefined ? Number(legacy.branchId) : fieldInfo.branch_id,
        sportType: legacy?.sportType ?? fieldInfo.type,
        slots: baseEntries,
      });

      slotBreakdown = evaluation.slotBreakdown;
      lockedPrice = evaluation.finalLockedAmount;
      baseTotalPrice = evaluation.baseTotalPrice;
      dynamicTotalPrice = evaluation.dynamicTotalPrice;
      voucherDiscountAmount = evaluation.voucherDiscountAmount;
      floorClamped = evaluation.floorClamped;
      appliedVoucherCode = evaluation.appliedVoucherCode;
      appliedCampaignCode = evaluation.appliedCampaignCode;
      bonusPerks = evaluation.bonusPerks;
      bonusPerksJson = evaluation.bonusPerksJson;
    } else {
      slotBreakdown = this.buildDefaultLockedSlots(baseEntries);
      lockedPrice = slotBreakdown.reduce((sum, s) => sum + Number(s.finalSlotPrice), 0);
      baseTotalPrice = slotBreakdown.reduce((sum, s) => sum + Number(s.basePrice), 0);
      dynamicTotalPrice = slotBreakdown.reduce((sum, s) => sum + Number(s.dynamicEffectivePrice), 0);
    }

    return {
      slotBreakdown, lockedPrice, baseTotalPrice, dynamicTotalPrice, voucherDiscountAmount,
      floorClamped, appliedVoucherCode, appliedCampaignCode, bonusPerks, bonusPerksJson,
    };
  }

  private quoteVersion(slots: LockedSlotBreakdownEntry[]): string {
    return crypto.createHash('sha256').update(JSON.stringify(slots)).digest('hex');
  }

  private requestedRange(date: string, start: string, end: string): NormalizedSlotRange[] {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
    const now = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' }).format(new Date());
    const parsed = new Date(date + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime())
      || parsed.toISOString().slice(0, 10) !== date || date < today
      || !/^(0[6-9]|1\d|2[0-3]):00$/.test(start) || !/^(0[6-9]|1\d|2[0-3]):00$/.test(end)
      || end <= start || (date === today && start <= now)) {
      throw new BadRequestException('Chọn khung giờ tương lai theo slot 1 tiếng, trong khoảng 06:00–23:00.');
    }
    return normalizeRequestedSlots({ startTime: start, endTime: end });
  }

  async quoteRange(fieldId: number, date: string, start: string, end: string, voucherCode?: string) {
    const slots = this.requestedRange(date, start, end);
    const field = await this.catalogClient.requireBookableField(fieldId);
    const overlaps = await executeQuery(`
      SELECT 1 FROM bookings b
      LEFT JOIN booking_items i ON i.booking_id = b.id
      WHERE b.field_id = @fieldId AND b.booking_date = @date
        AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
        AND COALESCE(i.start_time, b.start_time) < CAST(@end AS TIME)
        AND COALESCE(i.end_time, b.end_time) > CAST(@start AS TIME)
      UNION ALL
      SELECT 1 FROM booking_holds
      WHERE field_id = @fieldId AND booking_date = @date AND status = 'holding'
        AND expires_at > GETDATE()
        AND start_time < CAST(@end AS TIME) AND end_time > CAST(@start AS TIME)
      UNION ALL
      SELECT 1 FROM dbo.tournament_court_blocks b
      INNER JOIN dbo.tournaments t ON b.tournament_id = t.id
      WHERE b.court_id = @fieldId AND b.block_date = @date
        AND t.status NOT IN ('CANCELLED', 'DRAFT')
        AND b.start_time < CAST(@end AS TIME) AND b.end_time > CAST(@start AS TIME)
    `, {
      fieldId: { type: sql.Int, value: fieldId },
      date: { type: sql.Date, value: date },
      start: { type: sql.VarChar, value: start },
      end: { type: sql.VarChar, value: end },
    });
    if (overlaps.length) return { available: false };
    const price = await this.priceSlots(fieldId, date, slots, field, voucherCode);
    return {
      available: true, fieldId, fieldName: field.name, branchName: field.branch_name,
      date, startTime: start, endTime: end, total: price.lockedPrice,
      slotBreakdown: price.slotBreakdown, quoteVersion: this.quoteVersion(price.slotBreakdown),
    };
  }

  async acquireChatHold(userId: number, body: any, proof?: string) {
    const { fieldId, date, startTime, endTime, voucherCode, proposalId, expectedQuote, expires } = body ?? {};
    if (!Number.isSafeInteger(fieldId) || fieldId <= 0 || !/^[a-f0-9]{32}$/.test(proposalId)
      || !/^[a-f0-9]{64}$/.test(expectedQuote) || !Number.isSafeInteger(expires)
      || (voucherCode != null && (typeof voucherCode !== 'string' || !/^[A-Z0-9_-]{2,64}$/.test(voucherCode)))) {
      throw new BadRequestException('Đề xuất giữ chỗ không hợp lệ');
    }
    const secret = process.env.JWT_SECRET;
    if (!secret || !proof || !/^[a-f0-9]{64}$/.test(proof)) throw new ForbiddenException('Thiếu xác thực đề xuất');
    const signed = JSON.stringify([userId, proposalId, fieldId, date, startTime, endTime, voucherCode ?? null, expectedQuote, expires]);
    const expected = crypto.createHmac('sha256', secret).update('sporty-chat-hold:' + signed).digest();
    if (!crypto.timingSafeEqual(Buffer.from(proof, 'hex'), expected)) throw new ForbiddenException('Đề xuất không hợp lệ');
    const holdToken = 'HOLD_AI_' + crypto.createHash('sha256')
      .update(JSON.stringify([userId, proposalId, fieldId, date, startTime, endTime, voucherCode ?? null, expectedQuote]))
      .digest('hex').slice(0, 32).toUpperCase();
    const existing = await this.findChatHold(holdToken);
    if (existing) return existing;
    if (expires <= Date.now() / 1000) throw new GoneException('Đề xuất đã hết hạn');
    try {
      await this.acquireSlotHold({ fieldId, userId, date, startTime, endTime, voucherCode }, { holdToken, expectedQuote });
      return await this.findChatHold(holdToken);
    } catch (error) {
      const replay = await this.findChatHold(holdToken);
      if (replay) return replay;
      throw error;
    }
  }

  private async findChatHold(holdToken: string) {
    const rows = await executeQuery(`
      SELECT TOP 1 hold_token, lock_token, locked_price, slot_breakdown, status,
        DATEDIFF_BIG(millisecond, GETDATE(), expires_at) AS remaining_ms
      FROM booking_holds WHERE hold_token = @token
    `, { token: { type: sql.NVarChar, value: holdToken } });
    if (!rows.length) return null;
    const row = rows[0];
    const remaining = Number(row.remaining_ms);
    if (row.status !== 'holding' || remaining <= 0) throw new GoneException('Giữ chỗ đã hết hiệu lực');
    return {
      success: true, holdToken: row.hold_token, lockToken: row.lock_token,
      lockedPrice: Number(row.locked_price), slotBreakdown: safeParseJson(row.slot_breakdown, []),
      expiresAt: new Date(Date.now() + remaining).toISOString(),
    };
  }

  async acquireSlotHold(params: {
    fieldId?: number;
    field_id?: number;
    userId?: number;
    user_id?: number;
    branchId?: number;
    branch_id?: number;
    sportType?: string;
    sport_type?: string;
    date?: string;
    booking_date?: string;
    startTime?: string;
    start_time?: string;
    endTime?: string;
    end_time?: string;
    slots?: any[];
    timeSlots?: any[];
    time_slots?: any[];
    time?: string;
    durationMinutes?: number;
    voucherCode?: string;
    voucher_code?: string;
    promoCode?: string;
    promo_code?: string;
    [key: string]: any;
  }, chat?: { holdToken: string; expectedQuote: string }): Promise<SlotHoldResult> {
    const fieldId = Number(params.fieldId || params.field_id);
    const userId = Number(params.userId || params.user_id || 1);
    const date = String(params.date || params.booking_date || '').slice(0, 10);
    const durationMinutes =
      params.durationMinutes && params.durationMinutes >= 5 && params.durationMinutes <= 15
        ? Number(params.durationMinutes)
        : 10;

    // Sắp xếp tăng dần theo startTime trước khi khóa giao dịch SERIALIZABLE để chống deadlock tuyệt đối
    const strict = Boolean(chat);
    const requestedSlots = (strict
      ? this.requestedRange(date, params.startTime ?? '', params.endTime ?? '')
      : normalizeRequestedSlots(params)).sort((a, b) =>
      a.startTime.localeCompare(b.startTime),
    );

    if (!fieldId || !Number.isFinite(fieldId) || !date || requestedSlots.length === 0) {
      throw new BadRequestException('Thiếu thông tin sân, ngày hoặc khung giờ cần giữ chỗ!');
    }

    // 1. Lấy giá gốc niêm yết từ Catalog Service (Port 5001) & giá động hiện hành từ ActiveSlotPrices
    const fieldInfo = (strict ? await this.catalogClient.requireBookableField(fieldId)
      : await this.catalogClient.getFieldById(fieldId)) || {
      id: fieldId,
      name: `Sân #${fieldId}`,
      type: 'Bóng Đá',
      price_per_hour: 180000,
    };

    const holdToken = chat?.holdToken || `HOLD_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const lockToken = `${chat ? 'PLOCK_AI' : 'PLOCK'}_${crypto.randomBytes(16).toString('hex').toUpperCase()}`;
    const expiresAt = new Date(Date.now() + durationMinutes * 60 * 1000).toISOString();

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);

    try {
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

      const {
        slotBreakdown, lockedPrice, baseTotalPrice, dynamicTotalPrice, voucherDiscountAmount,
        floorClamped, appliedVoucherCode, appliedCampaignCode, bonusPerks, bonusPerksJson,
      } = await this.priceSlots(fieldId, date, requestedSlots, fieldInfo,
        params.voucherCode ?? params.voucher_code ?? params.promoCode ?? params.promo_code,
        strict ? undefined : { branchId: params.branchId ?? params.branch_id, sportType: params.sportType ?? params.sport_type },
        strict ? transaction : undefined,
      );
      if (chat && chat.expectedQuote !== this.quoteVersion(slotBreakdown)) {
        throw new ConflictException({ code: 'PRICE_CHANGED', message: 'Giá đã thay đổi. Vui lòng xem và xác nhận báo giá mới.' });
      }

      const slotBreakdownJson = JSON.stringify(slotBreakdown);

      // Giải phóng trước các hold đã quá hạn trên cùng sân/ngày để tránh va chạm Unique Filtered Index
      const cleanupReq = new sql.Request(transaction);
      cleanupReq.input('fieldId', sql.Int, fieldId);
      cleanupReq.input('date', sql.Date, date);
      await cleanupReq.query(`
        UPDATE booking_holds
        SET status = 'expired'
        WHERE field_id = @fieldId
          AND booking_date = @date
          AND status = 'holding'
          AND expires_at <= GETDATE()
      `);

      // 2. Kiểm tra xung đột cho TỪNG khung giờ 1 tiếng (đã sắp xếp tăng dần startTime) với khóa UPDLOCK, HOLDLOCK
      for (const slot of requestedSlots) {
        const checkReq = new sql.Request(transaction);
        checkReq.input('fieldId', sql.Int, fieldId);
        checkReq.input('date', sql.Date, date);
        checkReq.input('startTime', sql.NVarChar, slot.cleanStart);
        checkReq.input('endTime', sql.NVarChar, slot.cleanEnd);

        const itemConflict = await checkReq.query(`
          SELECT TOP 1 bi.id
          FROM booking_items bi WITH (UPDLOCK, HOLDLOCK)
          JOIN bookings b WITH (UPDLOCK, HOLDLOCK) ON bi.booking_id = b.id
          WHERE b.field_id = @fieldId
            AND b.booking_date = @date
            AND ((bi.start_time < CAST(@endTime AS TIME) AND bi.end_time > CAST(@startTime AS TIME)))
            AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
        `);
        if (itemConflict.recordset.length > 0) {
          await transaction.rollback();
          throw new ConflictException(`Khung giờ ${slot.startTime} đã được đặt trước bởi khách hàng khác!`);
        }

        const bookingConflict = await checkReq.query(`
          SELECT TOP 1 id
          FROM bookings WITH (UPDLOCK, HOLDLOCK)
          WHERE field_id = @fieldId
            AND booking_date = @date
            AND ((start_time < CAST(@endTime AS TIME) AND end_time > CAST(@startTime AS TIME)))
            AND booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
            AND NOT EXISTS (SELECT 1 FROM booking_items bi WHERE bi.booking_id = bookings.id)
        `);
        if (bookingConflict.recordset.length > 0) {
          await transaction.rollback();
          throw new ConflictException(`Khung giờ ${slot.startTime} đã được đặt trước bởi khách hàng khác!`);
        }

        const holdConflict = await checkReq.query(`
          SELECT TOP 1 id, hold_token
          FROM booking_holds WITH (UPDLOCK, HOLDLOCK)
          WHERE field_id = @fieldId
            AND booking_date = @date
            AND status = 'holding'
            AND expires_at > GETDATE()
            AND ((start_time < CAST(@endTime AS TIME) AND end_time > CAST(@startTime AS TIME)))
        `);
        if (holdConflict.recordset.length > 0) {
          await transaction.rollback();
          throw new ConflictException(
            `Khung giờ ${slot.startTime} đang được người khác giữ chỗ. Vui lòng chọn khung giờ khác hoặc thử lại sau!`,
          );
        }

        // Kiểm tra chặn sân động cho Giải đấu (Dynamic State Blocking — 0ms unlock khi giải CANCELLED)
        const tournamentConflict = await checkReq.query(`
          SELECT TOP 1 t.id, t.title, t.slug
          FROM dbo.tournament_court_blocks b WITH (HOLDLOCK)
          INNER JOIN dbo.tournaments t WITH (HOLDLOCK) ON b.tournament_id = t.id
          WHERE b.court_id = @fieldId
            AND b.block_date = @date
            AND t.status NOT IN ('CANCELLED', 'DRAFT')
            AND b.start_time < CAST(@endTime AS TIME)
            AND b.end_time > CAST(@startTime AS TIME)
        `);
        if (tournamentConflict.recordset.length > 0) {
          const tTitle = tournamentConflict.recordset[0].title || 'Giải đấu SPORTY';
          await transaction.rollback();
          throw new ConflictException(
            `Khung giờ ${slot.startTime} đang Bận — Phục vụ Giải đấu ${tTitle}! Vui lòng chọn khung giờ khác.`,
          );
        }
      }

      // 3. Chèn bản ghi giữ chỗ cho từng khung giờ cùng đầy đủ frozen snapshot giá/voucher/perks
      for (let idx = 0; idx < requestedSlots.length; idx++) {
        const slot = requestedSlots[idx];
        const rowHoldToken = idx === 0 ? holdToken : `${holdToken}#${idx}`;
        const insertHoldReq = new sql.Request(transaction);
        insertHoldReq.input('fieldId', sql.Int, fieldId);
        insertHoldReq.input('userId', sql.Int, userId);
        insertHoldReq.input('holdToken', sql.NVarChar, rowHoldToken);
        insertHoldReq.input('date', sql.Date, date);
        insertHoldReq.input('startTime', sql.NVarChar, slot.cleanStart);
        insertHoldReq.input('endTime', sql.NVarChar, slot.cleanEnd);
        insertHoldReq.input('durationMinutes', sql.Int, durationMinutes);
        insertHoldReq.input('lockedPrice', sql.Decimal(18, 2), lockedPrice);
        insertHoldReq.input('slotBreakdown', sql.NVarChar(sql.MAX), slotBreakdownJson);
        insertHoldReq.input('lockToken', sql.NVarChar, lockToken);
        insertHoldReq.input('appliedVoucherCode', sql.VarChar(64), appliedVoucherCode);
        insertHoldReq.input('appliedCampaignCode', sql.VarChar(64), appliedCampaignCode);
        insertHoldReq.input('voucherDiscountAmount', sql.Decimal(18, 2), voucherDiscountAmount);
        insertHoldReq.input('floorClamped', sql.Bit, floorClamped ? 1 : 0);
        insertHoldReq.input('bonusPerksJson', sql.NVarChar(1000), bonusPerksJson);

        await insertHoldReq.query(`
          INSERT INTO booking_holds (
            field_id, user_id, hold_token, booking_date, start_time, end_time,
            expires_at, status, locked_price, slot_breakdown, lock_token,
            applied_voucher_code, applied_campaign_code, voucher_discount_amount,
            floor_clamped, bonus_perks_json, created_at
          ) VALUES (
            @fieldId, @userId, @holdToken, @date, CAST(@startTime AS TIME), CAST(@endTime AS TIME),
            DATEADD(minute, @durationMinutes, GETDATE()), 'holding', @lockedPrice, @slotBreakdown, @lockToken,
            @appliedVoucherCode, @appliedCampaignCode, @voucherDiscountAmount,
            @floorClamped, @bonusPerksJson, GETDATE()
          )
        `);
      }

      // 4. Lưu bản ghi khóa giá tương ứng vào bảng pricing_locks (bảo lưu tuyệt đối giá + voucher + perks đã chốt)
      const earliestStart = requestedSlots[0].cleanStart;
      const latestEnd = requestedSlots[requestedSlots.length - 1].cleanEnd;
      const insertLockReq = new sql.Request(transaction);
      insertLockReq.input('fieldId', sql.Int, fieldId);
      insertLockReq.input('userId', sql.Int, userId);
      insertLockReq.input('slotDate', sql.Date, date);
      insertLockReq.input('startTime', sql.NVarChar, earliestStart);
      insertLockReq.input('endTime', sql.NVarChar, latestEnd);
      insertLockReq.input('lockedPrice', sql.Decimal(18, 2), lockedPrice);
      insertLockReq.input('lockToken', sql.NVarChar, lockToken);
      insertLockReq.input('holdToken', sql.NVarChar, holdToken);
      insertLockReq.input('slotBreakdown', sql.NVarChar(sql.MAX), slotBreakdownJson);
      insertLockReq.input('appliedVoucherCode', sql.VarChar(64), appliedVoucherCode);
      insertLockReq.input('appliedCampaignCode', sql.VarChar(64), appliedCampaignCode);
      insertLockReq.input('voucherDiscountAmount', sql.Decimal(18, 2), voucherDiscountAmount);
      insertLockReq.input('floorClamped', sql.Bit, floorClamped ? 1 : 0);
      insertLockReq.input('bonusPerksJson', sql.NVarChar(1000), bonusPerksJson);
      insertLockReq.input('durationMinutes', sql.Int, durationMinutes);

      await insertLockReq.query(`
        INSERT INTO pricing_locks (
          field_id, user_id, slot_date, start_time, end_time,
          locked_price, lock_token, hold_token, slot_breakdown,
          applied_voucher_code, applied_campaign_code, voucher_discount_amount,
          floor_clamped, bonus_perks_json, expires_at, created_at
        ) VALUES (
          @fieldId, @userId, @slotDate, CAST(@startTime AS TIME), CAST(@endTime AS TIME),
          @lockedPrice, @lockToken, @holdToken, @slotBreakdown,
          @appliedVoucherCode, @appliedCampaignCode, @voucherDiscountAmount,
          @floorClamped, @bonusPerksJson, DATEADD(minute, @durationMinutes, GETDATE()), GETDATE()
        )
      `);

      await transaction.commit();
      this.logger.log(
        `[ConcurrencyLock] Giữ sân & khóa giá thành công: Field ${fieldId}, Slots=[${requestedSlots.map((s) => s.startTime).join(',')}], Locked=${lockedPrice}đ, Voucher=${appliedVoucherCode || 'none'} (-${voucherDiscountAmount}đ, floorClamped=${floorClamped})`,
      );

      return {
        success: true,
        holdToken,
        lockToken,
        fieldId,
        userId,
        date,
        startTime: requestedSlots[0].startTime,
        endTime: requestedSlots[requestedSlots.length - 1].endTime,
        slots: requestedSlots.map((s) => s.startTime),
        expiresAt,
        durationMinutes,
        lockedPrice,
        finalLockedAmount: lockedPrice,
        baseTotalPrice,
        dynamicTotalPrice,
        voucherDiscountAmount,
        floorClamped,
        appliedVoucherCode,
        appliedCampaignCode,
        bonusPerks,
        slotBreakdown,
        isPriceLocked: true,
        message: appliedVoucherCode
          ? `Đã giữ chỗ sân, áp dụng mã ${appliedVoucherCode} và khóa giá ${lockedPrice.toLocaleString('vi-VN')}đ trong ${durationMinutes} phút!`
          : `Đã giữ chỗ sân và khóa giá ${lockedPrice.toLocaleString('vi-VN')}đ trong ${durationMinutes} phút!`,
      };
    } catch (err: any) {
      try {
        await transaction.rollback();
      } catch {
        // ignore rollback error
      }

      if (err instanceof ConflictException) throw err;
      if ([2601, 2627, 1205].includes(err.number)) {
        throw new ConflictException('Khung giờ này vừa có giao dịch khác. Vui lòng kiểm tra lại.');
      }

      this.logger.error(`[ConcurrencyLock] Lỗi giữ chỗ: ${err.message}`);
      throw err;
    }
  }

  /**
   * Kiểm tra xác thực phiên giữ chỗ & ảnh chụp khóa giá (In-flight Hold Protection)
   * Đọc nguyên vẹn snapshot giá, voucher, 60% floor và bonus perks bất kể chiến dịch đã hết hạn sau thời điểm tạo Hold.
   */
  async verifyHoldSnapshot(holdToken?: string, lockToken?: string) {
    if (!holdToken && !lockToken) {
      throw new BadRequestException('Vui lòng cung cấp holdToken hoặc lockToken để kiểm tra!');
    }

    const pool = await getDbPool();
    const req = pool.request();
    req.input('holdToken', sql.NVarChar, holdToken || null);
    req.input('lockToken', sql.NVarChar, lockToken || null);

    const holdRes = await req.query(`
      SELECT TOP 1 id, field_id, user_id, hold_token, lock_token, booking_date, start_time, end_time,
                   expires_at, status, locked_price, slot_breakdown,
                   applied_voucher_code, applied_campaign_code, voucher_discount_amount,
                   floor_clamped, bonus_perks_json, created_at
      FROM booking_holds
      WHERE ((@holdToken IS NOT NULL AND hold_token = @holdToken)
          OR (@lockToken IS NOT NULL AND lock_token = @lockToken))
        AND status = 'holding'
        AND expires_at > GETDATE()
      ORDER BY LEN(hold_token) ASC, id ASC
    `);

    if (holdRes.recordset.length > 0) {
      const row = holdRes.recordset[0];
      const slotBreakdown = safeParseJson<LockedSlotBreakdownEntry[]>(row.slot_breakdown, []);
      const lockedPrice =
        row.locked_price !== null && row.locked_price !== undefined
          ? Number(row.locked_price)
          : slotBreakdown.reduce((sum, s) => sum + Number(s.finalSlotPrice ?? s.effectivePrice ?? 0), 0);
      const baseTotalPrice =
        slotBreakdown.length > 0
          ? slotBreakdown.reduce((sum, s) => sum + Number(s.basePrice || s.effectivePrice || 0), 0)
          : lockedPrice;
      const voucherDiscountAmount = Number(row.voucher_discount_amount || 0);
      const dynamicTotalPrice =
        slotBreakdown.length > 0
          ? slotBreakdown.reduce(
              (sum, s) => sum + Number(s.dynamicEffectivePrice ?? s.effectivePrice ?? 0),
              0,
            )
          : lockedPrice + voucherDiscountAmount;
      const bonusPerks = this.parseStringArray(row.bonus_perks_json);

      return {
        success: true,
        valid: true,
        isPriceLocked: true,
        status: row.status,
        holdToken: row.hold_token,
        lockToken: row.lock_token || lockToken || null,
        fieldId: Number(row.field_id),
        userId: Number(row.user_id),
        date: formatDbDate(row.booking_date),
        startTime: slotBreakdown[0]?.startTime || formatDbTime(row.start_time),
        endTime: slotBreakdown[slotBreakdown.length - 1]?.endTime || formatDbTime(row.end_time),
        slots: slotBreakdown.length > 0 ? slotBreakdown.map((s) => s.startTime) : [formatDbTime(row.start_time)],
        expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
        lockedPrice,
        finalLockedAmount: lockedPrice,
        baseTotalPrice,
        dynamicTotalPrice,
        appliedVoucherCode: row.applied_voucher_code || null,
        appliedCampaignCode: row.applied_campaign_code || null,
        voucherDiscountAmount,
        floorClamped: Boolean(row.floor_clamped),
        bonusPerks,
        bonusPerksJson: row.bonus_perks_json || null,
        slotBreakdown,
      };
    }

    // Fallback kiểm tra bảng pricing_locks nếu truy vấn bằng lockToken hoặc holdToken
    const lockReq = pool.request();
    lockReq.input('holdToken', sql.NVarChar, holdToken || null);
    lockReq.input('lockToken', sql.NVarChar, lockToken || null);
    const lockRes = await lockReq.query(`
      SELECT TOP 1 id, field_id, user_id, slot_date, start_time, end_time,
                   locked_price, lock_token, hold_token, slot_breakdown,
                   applied_voucher_code, applied_campaign_code, voucher_discount_amount,
                   floor_clamped, bonus_perks_json, expires_at
      FROM pricing_locks
      WHERE ((@lockToken IS NOT NULL AND lock_token = @lockToken)
          OR (@holdToken IS NOT NULL AND hold_token = @holdToken))
        AND expires_at > GETDATE()
      ORDER BY id DESC
    `);

    if (lockRes.recordset.length > 0) {
      const row = lockRes.recordset[0];
      const slotBreakdown = safeParseJson<LockedSlotBreakdownEntry[]>(row.slot_breakdown, []);
      const lockedPrice = Number(row.locked_price);
      const baseTotalPrice =
        slotBreakdown.length > 0
          ? slotBreakdown.reduce((sum, s) => sum + Number(s.basePrice || s.effectivePrice || 0), 0)
          : lockedPrice;
      const voucherDiscountAmount = Number(row.voucher_discount_amount || 0);
      const dynamicTotalPrice =
        slotBreakdown.length > 0
          ? slotBreakdown.reduce(
              (sum, s) => sum + Number(s.dynamicEffectivePrice ?? s.effectivePrice ?? 0),
              0,
            )
          : lockedPrice + voucherDiscountAmount;
      const bonusPerks = this.parseStringArray(row.bonus_perks_json);

      return {
        success: true,
        valid: true,
        isPriceLocked: true,
        status: 'holding',
        holdToken: row.hold_token || holdToken || null,
        lockToken: row.lock_token,
        fieldId: Number(row.field_id),
        userId: Number(row.user_id),
        date: formatDbDate(row.slot_date),
        startTime: slotBreakdown[0]?.startTime || formatDbTime(row.start_time),
        endTime: slotBreakdown[slotBreakdown.length - 1]?.endTime || formatDbTime(row.end_time),
        slots: slotBreakdown.length > 0 ? slotBreakdown.map((s) => s.startTime) : [formatDbTime(row.start_time)],
        expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
        lockedPrice,
        finalLockedAmount: lockedPrice,
        baseTotalPrice,
        dynamicTotalPrice,
        appliedVoucherCode: row.applied_voucher_code || null,
        appliedCampaignCode: row.applied_campaign_code || null,
        voucherDiscountAmount,
        floorClamped: Boolean(row.floor_clamped),
        bonusPerks,
        bonusPerksJson: row.bonus_perks_json || null,
        slotBreakdown,
      };
    }

    return {
      success: false,
      valid: false,
      isPriceLocked: false,
      holdToken: holdToken || null,
      lockToken: lockToken || null,
      message: 'Phiên giữ chỗ hoặc mã khóa giá không tồn tại hoặc đã hết hạn!',
    };
  }

  /**
   * Giải phóng giữ chỗ theo token (hỗ trợ cả multi-slot hold)
   */
  async releaseSlotHold(holdToken: string) {
    if (typeof holdToken !== 'string' || !holdToken) return [];
    if (/^(?:HOLD|PLOCK)_AI_/i.test(holdToken)) throw new ForbiddenException('Dùng luồng thanh toán của chatbot để quản lý giữ chỗ.');
    const pool = await getDbPool();
    const result = await pool
      .request()
      .input('token', sql.NVarChar, holdToken)
      .input('tokenPrefix', sql.NVarChar, `${holdToken}#`)
      .query(`
        UPDATE booking_holds
        SET status = 'released'
        OUTPUT INSERTED.field_id, INSERTED.booking_date, INSERTED.start_time, INSERTED.end_time
        WHERE (hold_token = @token OR LEFT(hold_token, LEN(@tokenPrefix)) = @tokenPrefix OR lock_token = @token)
          AND status = 'holding'
      `);

    return result.recordset || [];
  }

  /**
   * Tự động quét và giải phóng các slot giữ chỗ đã quá hạn
   */
  async sweepExpiredHolds(): Promise<Array<{ field_id: number; booking_date: Date; start_time: any; end_time: any }>> {
    const pool = await getDbPool();
    const result = await pool.request().query(`
      UPDATE booking_holds
      SET status = 'expired'
      OUTPUT INSERTED.field_id, INSERTED.booking_date, INSERTED.start_time, INSERTED.end_time
      WHERE status = 'holding' AND expires_at <= GETDATE()
    `);

    if (result.recordset.length > 0) {
      this.logger.log(`[SweepHolds] Đã tự động giải phóng ${result.recordset.length} khung giờ giữ chỗ hết hạn.`);
    }

    return result.recordset;
  }
}
