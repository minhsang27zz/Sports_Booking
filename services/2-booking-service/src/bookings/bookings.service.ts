import { ForbiddenException, GoneException } from '@nestjs/common';
import { Injectable, BadRequestException, NotFoundException, ConflictException, Logger } from '@nestjs/common';
import axios from 'axios';
import { executeQuery, getDbPool, sql } from '../database/ormconfig';
import { RabbitMQService } from '../messaging/rabbitmq.service';
import { PaymentEventConsumer } from '../messaging/payment-event.consumer';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { CatalogClientService, FieldInfo } from './catalog-client.service';
import { PromotionsService } from '../promotions/promotions.service';
import { PricingLockService } from '../pricing-lock/pricing-lock.service';
import { ConcurrencyLockService, LockedSlotBreakdownEntry } from '../booking-holds/concurrency-lock.service';
import { CheckInsService } from '../check-ins/check-ins.service';
import { IdentityLoyaltyClient } from '../common/identity-loyalty.client';
import { VIP_EQUIPMENT_PERK_TEXT } from '../retention/retention.service';
import {
  STANDARD_SLOT_HOURS,
  SlotPriceEntry,
  buildSlotPriceEntry,
  computeNextHourStr,
  fetchActiveSlotPriceRows,
  formatDbDate,
  formatDbTime,
  getLocalTodayDateStr,
  normalizeHourStr,
  normalizeRequestedSlots,
  safeParseJson,
} from './slot-pricing.helper';

/**
 * Fallback đơn giá cơ bản khi khung giờ không có giá động AI đang kích hoạt:
 * Trả về đúng giá gốc niêm yết (basePrice) từ Catalog Service (không cộng phụ phí ẩn).
 */
export function calculateSlotPrice(basePrice: number, _hourStr?: string): number {
  return Number(basePrice);
}

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly rabbitMQService: RabbitMQService,
    private readonly paymentEventConsumer: PaymentEventConsumer,
    private readonly courtStatusGateway: CourtStatusGateway,
    private readonly catalogClient: CatalogClientService,
    private readonly promotionsService: PromotionsService,
    private readonly pricingLockService: PricingLockService,
    private readonly concurrencyLockService: ConcurrencyLockService,
    private readonly checkInsService: CheckInsService,
    private readonly identityLoyaltyClient: IdentityLoyaltyClient,
  ) {}

  private async maybeAppendVipEquipmentPerk(
    userId: number,
    existingPerks: string[],
  ): Promise<{ perks: string[]; perksJson: string | null; isVipPerkApplied: boolean }> {
    const merged = Array.isArray(existingPerks)
      ? existingPerks.map((p) => String(p).trim()).filter(Boolean)
      : [];
    let isVip = false;
    if (Number.isSafeInteger(userId) && userId > 0) {
      try {
        const profile = await this.identityLoyaltyClient.getUserLoyaltyProfile(userId, {
          bypassCache: true,
          timeoutMs: 1500,
        });
        const tier = String(profile?.loyalty_tier || '').toUpperCase();
        if (tier === 'GOLD' || tier === 'PRO') {
          isVip = true;
          if (!merged.includes(VIP_EQUIPMENT_PERK_TEXT)) {
            merged.push(VIP_EQUIPMENT_PERK_TEXT);
          }
        }
      } catch (err: any) {
        this.logger.warn(`[VIPPerk2] Kiểm tra hạng thành viên user #${userId} cảnh báo: ${err.message}`);
      }
    }
    return {
      perks: merged,
      perksJson: merged.length > 0 ? JSON.stringify(merged) : null,
      isVipPerkApplied: isVip,
    };
  }

  /**
   * Tra cứu promotion_id theo voucher/campaign code BẤT KỂ trạng thái lifecycle_status hay end_at
   * (dùng cho In-flight Hold Protection khi chiến dịch vừa hết hạn sau lúc khách đã Hold thành công).
   */
  private async lookupPromotionIdIgnoreExpiry(
    voucherCode?: string | null,
    campaignCode?: string | null,
  ): Promise<{ id: number; code: string; campaign_code: string | null } | null> {
    if (!voucherCode && !campaignCode) return null;
    try {
      const rows = await executeQuery(
        `
        SELECT TOP 1 id, code, voucher_code, campaign_code
        FROM dbo.promotions
        WHERE (@campaignCode IS NOT NULL AND campaign_code = @campaignCode)
           OR (@voucherCode IS NOT NULL AND (UPPER(voucher_code) = @voucherCode OR UPPER(code) = @voucherCode))
        ORDER BY CASE WHEN @campaignCode IS NOT NULL AND campaign_code = @campaignCode THEN 0 ELSE 1 END, id DESC
        `,
        {
          campaignCode: { type: sql.VarChar(64), value: campaignCode || null },
          voucherCode: {
            type: sql.NVarChar(64),
            value: voucherCode ? String(voucherCode).trim().toUpperCase() : null,
          },
        },
      );
      if (rows.length > 0) {
        return {
          id: Number(rows[0].id),
          code: String(rows[0].voucher_code || rows[0].code),
          campaign_code: rows[0].campaign_code || null,
        };
      }
    } catch (err: any) {
      this.logger.warn(`[LookupPromoIgnoreExpiry] Warning: ${err.message}`);
    }
    return null;
  }

  /**
   * Tạo đơn đặt sân chính thức (Hỗ trợ nhiều khung giờ, bảo vệ giá khóa In-flight Hold Across end_at & Concurrency Lock)
   */
  async confirmBooking(body: any, chatCheckout = false) {
    const rawFieldId = body?.fieldId ?? body?.field_id;
    const rawUserId = body?.userId ?? body?.user_id;
    const rawDate = body?.date ?? body?.booking_date;
    const notes = body?.notes;
    const customerName = body?.customerName ?? body?.customer_name;
    const customerPhone = body?.customerPhone ?? body?.customer_phone;
    const rawPromoCode = body?.voucherCode ?? body?.voucher_code ?? body?.promoCode ?? body?.promo_code ?? null;
    const inputVoucherCode =
      rawPromoCode && String(rawPromoCode).trim() ? String(rawPromoCode).trim().toUpperCase() : null;
    const inputHoldToken = body?.holdToken ?? body?.hold_token ?? null;
    const inputLockToken = body?.lockToken ?? body?.lock_token ?? null;
    if (!chatCheckout && [inputHoldToken, inputLockToken].some(token => /^(?:HOLD|PLOCK)_AI_/i.test(String(token ?? '')))) {
      throw new ForbiddenException('Dùng luồng thanh toán của chatbot cho mã giữ chỗ này');
    }

    // 1. Kiểm tra snapshot khóa giá còn hiệu lực (In-flight Hold Protection)
    // Nếu phiên đang có booking_holds hoặc pricing_locks chưa hết hạn -> bảo lưu 100% giá, voucher, 60% floor và bonus perks đã khóa,
    // ngay cả khi chiến dịch vừa chuyển sang EXPIRED (NOW > end_at) hoặc Admin vừa sync/revoke ActiveSlotPrices!
    let verifiedHold: any = null;
    let lockedSlotMap: Record<string, LockedSlotBreakdownEntry> = {};
    let snapshotLockedTotal: number | null = null;
    let resolvedHoldToken: string | null = inputHoldToken;
    let resolvedLockToken: string | null = inputLockToken;

    if (inputHoldToken || inputLockToken) {
      try {
        const snap = await this.concurrencyLockService.verifyHoldSnapshot(
          inputHoldToken || undefined,
          inputLockToken || undefined,
        );
        if (snap?.valid) {
          verifiedHold = snap;
          resolvedHoldToken = snap.holdToken || resolvedHoldToken;
          resolvedLockToken = snap.lockToken || resolvedLockToken;
          if (Number.isFinite(Number(snap.lockedPrice))) {
            snapshotLockedTotal = Number(snap.lockedPrice);
          }
          if (Array.isArray(snap.slotBreakdown)) {
            for (const item of snap.slotBreakdown) {
              const key = normalizeHourStr(item.startTime);
              if (key) {
                lockedSlotMap[key] = item;
              }
            }
          }
        }
      } catch (err: any) {
        this.logger.warn(`Không xác thực được hold/lock token: ${err.message}`);
      }

      // Fallback sang PricingLockService nếu chỉ có lockToken kiểu cũ
      if (!verifiedHold && inputLockToken) {
        try {
          const lockRes = await this.pricingLockService.verifyLock(inputLockToken);
          if (lockRes?.valid && lockRes.lock?.locked_price !== undefined) {
            snapshotLockedTotal = Number(lockRes.lock.locked_price);
            resolvedLockToken = inputLockToken;
            if (Array.isArray(lockRes.slotBreakdown)) {
              for (const item of lockRes.slotBreakdown) {
                const key = normalizeHourStr(item.startTime);
                if (key) lockedSlotMap[key] = item;
              }
            }
            verifiedHold = {
              valid: true,
              fieldId: Number(lockRes.lock.field_id),
              userId: Number(lockRes.lock.user_id),
              date: formatDbDate(lockRes.lock.slot_date),
              lockedPrice: snapshotLockedTotal,
              appliedVoucherCode: lockRes.appliedVoucherCode || null,
              appliedCampaignCode: lockRes.appliedCampaignCode || null,
              voucherDiscountAmount: Number(lockRes.voucherDiscountAmount || 0),
              floorClamped: Boolean(lockRes.floorClamped),
              bonusPerks: lockRes.bonusPerks || [],
              bonusPerksJson: lockRes.lock.bonus_perks_json || null,
              slotBreakdown: lockRes.slotBreakdown || [],
            };
          }
        } catch (err: any) {
          this.logger.warn('Khóa giá không còn hiệu lực');
        }
      }
    }

    const fieldId = Number(rawFieldId || verifiedHold?.fieldId);
    const userId = Number(rawUserId || verifiedHold?.userId || 1);
    const date = String(rawDate || verifiedHold?.date || '').slice(0, 10);

    if (chatCheckout && (!verifiedHold || Number(verifiedHold.userId) !== userId)) {
      throw new GoneException('Giữ chỗ đã hết hiệu lực hoặc không thuộc tài khoản');
    }
    if (!chatCheckout && /^HOLD_AI_/i.test(String(resolvedHoldToken ?? ''))) {
      throw new ForbiddenException('Dùng luồng thanh toán của chatbot cho mã giữ chỗ này');
    }

    // Chuẩn hóa danh sách khung giờ 1 tiếng (sắp xếp tăng dần startTime để chống deadlock)
    let slotRanges = normalizeRequestedSlots(body);
    if (slotRanges.length === 0 && Array.isArray(verifiedHold?.slotBreakdown) && verifiedHold.slotBreakdown.length > 0) {
      slotRanges = normalizeRequestedSlots({
        slots: verifiedHold.slotBreakdown.map((s: any) => ({
          startTime: s.startTime,
          endTime: s.endTime,
        })),
      });
    }
    slotRanges = slotRanges.sort((a, b) => a.startTime.localeCompare(b.startTime));

    if (!fieldId || !Number.isFinite(fieldId) || !date || slotRanges.length === 0) {
      throw new BadRequestException('Vui lòng chọn sân, ngày và ít nhất một khung giờ đặt sân!');
    }

    const requestedSlots = slotRanges.map((r) => r.startTime);

    // 2. Tra cứu thông tin sân và giá gốc niêm yết từ Catalog Service (Port 5001)
    const fieldInfo = (await this.catalogClient.getFieldById(fieldId)) || {
      id: fieldId,
      name: `Sân #${fieldId}`,
      type: 'Bóng Đá',
      price_per_hour: 180000,
      branch_name: 'Hệ thống SPORTY',
    };
    const fieldName = fieldInfo?.name || `Sân #${fieldId}`;
    const branchName = fieldInfo?.branch_name || 'Hệ thống SPORTY';
    const baseFieldPrice = Number(fieldInfo?.price_per_hour || 180000);

    // 3. Lấy bảng giá động đang kích hoạt trong dbo.ActiveSlotPrices (chỉ áp dụng cho slot không có khóa giá)
    const activeRows = await fetchActiveSlotPriceRows(date, fieldId);
    const activeByHour = new Map<string, any>();
    for (const row of activeRows) {
      activeByHour.set(normalizeHourStr(row.start_time), row);
    }

    let usedPriceLock = false;
    let slotItemsWithPrice: Array<any> = slotRanges.map((r) => {
      const lockedEntry = lockedSlotMap[r.startTime];
      if (lockedEntry && Number.isFinite(Number(lockedEntry.finalSlotPrice ?? lockedEntry.effectivePrice))) {
        usedPriceLock = true;
        const lockedFinal = Number(lockedEntry.finalSlotPrice ?? lockedEntry.effectivePrice);
        const lockedDynamic = Number(lockedEntry.dynamicEffectivePrice ?? lockedEntry.effectivePrice ?? lockedFinal);
        const lockedBase = Number(lockedEntry.basePrice || baseFieldPrice);
        return {
          ...r,
          slot: r.startTime,
          fieldId,
          branchId: lockedEntry.branchId ?? fieldInfo.branch_id ?? null,
          bookingDate: date,
          basePrice: lockedBase,
          dynamicEffectivePrice: lockedDynamic,
          rawDiscountedPrice: Number(lockedEntry.rawDiscountedPrice ?? lockedFinal),
          floorPrice: Number(lockedEntry.floorPrice ?? Math.round(lockedBase * 0.6)),
          floorClamped: Boolean(lockedEntry.floorClamped),
          voucherApplied: Boolean(lockedEntry.voucherApplied),
          voucherDiscountAmount: Number(lockedEntry.voucherDiscountAmount || 0),
          finalSlotPrice: lockedFinal,
          price: lockedFinal,
          effectivePrice: lockedFinal,
          changePercent: Number(lockedEntry.changePercent || 0),
          isDynamicPrice: Boolean(lockedEntry.isDynamicPrice),
          ruleCode: lockedEntry.ruleCode || null,
          ruleName: lockedEntry.ruleName || null,
          proposalCode: lockedEntry.proposalCode || null,
          versionTag: lockedEntry.versionTag || null,
          isPriceLocked: true,
        };
      }

      // Hỗ trợ tương thích ngược PricingLock đơn khung giờ (không có slot_breakdown)
      if (snapshotLockedTotal !== null && Object.keys(lockedSlotMap).length === 0 && slotRanges.length === 1) {
        usedPriceLock = true;
        const pct =
          baseFieldPrice > 0
            ? Number((((snapshotLockedTotal - baseFieldPrice) / baseFieldPrice) * 100).toFixed(2))
            : 0;
        const holdDiscount = Number(verifiedHold?.voucherDiscountAmount || 0);
        const dynamicPrice = snapshotLockedTotal + holdDiscount;
        return {
          ...r,
          slot: r.startTime,
          fieldId,
          branchId: fieldInfo.branch_id ?? null,
          bookingDate: date,
          basePrice: baseFieldPrice,
          dynamicEffectivePrice: dynamicPrice,
          rawDiscountedPrice: snapshotLockedTotal,
          floorPrice: Math.round(baseFieldPrice * 0.6),
          floorClamped: Boolean(verifiedHold?.floorClamped),
          voucherApplied: Boolean(verifiedHold?.appliedVoucherCode),
          voucherDiscountAmount: holdDiscount,
          finalSlotPrice: snapshotLockedTotal,
          price: snapshotLockedTotal,
          effectivePrice: snapshotLockedTotal,
          changePercent: pct,
          isDynamicPrice: dynamicPrice !== baseFieldPrice,
          ruleCode: null,
          ruleName: null,
          proposalCode: null,
          versionTag: null,
          isPriceLocked: true,
        };
      }

      // Giá động hiện hành từ ActiveSlotPrices hoặc fallback giá niêm yết basePrice
      const liveEntry = buildSlotPriceEntry(fieldInfo, date, r.startTime, activeByHour.get(r.startTime));
      return {
        ...r,
        slot: r.startTime,
        fieldId,
        branchId: liveEntry.branchId,
        bookingDate: date,
        basePrice: liveEntry.basePrice,
        dynamicEffectivePrice: liveEntry.effectivePrice,
        rawDiscountedPrice: liveEntry.effectivePrice,
        floorPrice: Math.round(liveEntry.basePrice * 0.6),
        floorClamped: false,
        voucherApplied: false,
        voucherDiscountAmount: 0,
        finalSlotPrice: liveEntry.effectivePrice,
        price: liveEntry.effectivePrice,
        effectivePrice: liveEntry.effectivePrice,
        changePercent: liveEntry.changePercent,
        isDynamicPrice: liveEntry.isDynamicPrice,
        ruleCode: liveEntry.ruleCode,
        ruleName: liveEntry.ruleName,
        proposalCode: liveEntry.proposalCode,
        versionTag: liveEntry.versionTag,
        isPriceLocked: false,
      };
    });

    let originalPrice = slotItemsWithPrice.reduce((sum, item) => sum + Number(item.dynamicEffectivePrice ?? item.price), 0);
    let discountAmount = 0;
    let voucherDiscountAmount = 0;
    let finalPrice = slotItemsWithPrice.reduce((sum, item) => sum + Number(item.finalSlotPrice ?? item.price), 0);
    let appliedVoucherCode: string | null = null;
    let appliedCampaignCode: string | null = null;
    let floorClamped = false;
    let bonusPerks: string[] = [];
    let bonusPerksJson: string | null = null;
    let promotionId: number | null = null;

    // 4. IN-FLIGHT HOLD PROTECTION ACROSS end_at vs DIRECT VOUCHER EVALUATION
    const holdHasFrozenVoucher = Boolean(
      verifiedHold?.valid && (verifiedHold.appliedVoucherCode || verifiedHold.appliedCampaignCode),
    );

    if (holdHasFrozenVoucher) {
      // BẢO LƯU TUYỆT ĐỐI SNAPSHOT TỪ HOLD/PRICING_LOCK KHÔNG RE-VALIDATE end_at / lifecycle_status!
      appliedVoucherCode = verifiedHold.appliedVoucherCode || null;
      appliedCampaignCode = verifiedHold.appliedCampaignCode || null;
      voucherDiscountAmount = Number(
        verifiedHold.voucherDiscountAmount !== undefined && verifiedHold.voucherDiscountAmount !== null
          ? verifiedHold.voucherDiscountAmount
          : slotItemsWithPrice.reduce((sum, it) => sum + Number(it.voucherDiscountAmount || 0), 0),
      );
      discountAmount = voucherDiscountAmount;
      floorClamped = Boolean(verifiedHold.floorClamped || slotItemsWithPrice.some((it) => it.floorClamped));
      bonusPerks = Array.isArray(verifiedHold.bonusPerks)
        ? verifiedHold.bonusPerks
        : safeParseJson<string[]>(verifiedHold.bonusPerksJson, []);
      bonusPerksJson =
        bonusPerks.length > 0 ? JSON.stringify(bonusPerks) : verifiedHold.bonusPerksJson || null;

      if (snapshotLockedTotal !== null && Number.isFinite(snapshotLockedTotal)) {
        finalPrice = snapshotLockedTotal;
      }
      if (voucherDiscountAmount > 0 && originalPrice < finalPrice + voucherDiscountAmount) {
        originalPrice = finalPrice + voucherDiscountAmount;
      }

      // Tra cứu promotion_id không phụ thuộc lifecycle_status/end_at
      const promoRef = await this.lookupPromotionIdIgnoreExpiry(appliedVoucherCode, appliedCampaignCode);
      if (promoRef) {
        promotionId = promoRef.id;
        appliedCampaignCode = appliedCampaignCode || promoRef.campaign_code || null;
        appliedVoucherCode = appliedVoucherCode || promoRef.code || null;
      }
    } else if (inputVoucherCode) {
      // Không có voucher trong Hold (hoặc đặt trực tiếp không Hold) -> kiểm định đầy đủ Dual-Layer + Per-Slot + 60% Floor Guardrail
      const slotsForEval: SlotPriceEntry[] = slotItemsWithPrice.map((it) => ({
        fieldId,
        fieldName,
        branchId: it.branchId ?? fieldInfo.branch_id ?? null,
        bookingDate: date,
        startTime: it.startTime,
        endTime: it.endTime,
        label: it.label,
        basePrice: Number(it.basePrice),
        effectivePrice: Number(it.dynamicEffectivePrice ?? it.effectivePrice),
        changePercent: Number(it.changePercent || 0),
        ruleCode: it.ruleCode || null,
        ruleName: it.ruleName || null,
        proposalCode: it.proposalCode || null,
        versionTag: it.versionTag || null,
        isDynamicPrice: Boolean(it.isDynamicPrice),
      }));

      const evalRes = await this.concurrencyLockService.evaluateVoucherForSlots({
        voucherCode: inputVoucherCode,
        date,
        fieldInfo,
        branchId: fieldInfo.branch_id,
        sportType: fieldInfo.type,
        slots: slotsForEval,
      });

      const evalByStart = new Map<string, LockedSlotBreakdownEntry>();
      for (const s of evalRes.slotBreakdown) {
        evalByStart.set(normalizeHourStr(s.startTime), s);
      }

      slotItemsWithPrice = slotItemsWithPrice.map((it) => {
        const ev = evalByStart.get(normalizeHourStr(it.startTime));
        if (!ev) return it;
        return {
          ...it,
          basePrice: ev.basePrice,
          dynamicEffectivePrice: ev.dynamicEffectivePrice,
          rawDiscountedPrice: ev.rawDiscountedPrice,
          floorPrice: ev.floorPrice,
          floorClamped: ev.floorClamped,
          voucherApplied: ev.voucherApplied,
          voucherDiscountAmount: ev.voucherDiscountAmount,
          finalSlotPrice: ev.finalSlotPrice,
          price: ev.finalSlotPrice,
          effectivePrice: ev.finalSlotPrice,
        };
      });

      promotionId = evalRes.promotionId;
      appliedVoucherCode = evalRes.appliedVoucherCode;
      appliedCampaignCode = evalRes.appliedCampaignCode;
      voucherDiscountAmount = evalRes.voucherDiscountAmount;
      discountAmount = evalRes.voucherDiscountAmount;
      floorClamped = evalRes.floorClamped;
      bonusPerks = evalRes.bonusPerks;
      bonusPerksJson = evalRes.bonusPerksJson;
      originalPrice = evalRes.dynamicTotalPrice;
      finalPrice = evalRes.finalLockedAmount;
    }

    const appliedPromoCode = appliedVoucherCode;

    // Phase 4 — VIP Perk 2: Thành viên hạng GOLD / PRO tự động nhận đặc quyền mượn bóng/vợt tại quầy (không ghi đè quà voucher)
    const vipPerkResult = await this.maybeAppendVipEquipmentPerk(userId, bonusPerks);
    bonusPerks = vipPerkResult.perks;
    bonusPerksJson = vipPerkResult.perksJson;

    const slotBreakdownSnapshot = slotItemsWithPrice.map((i) => ({
      fieldId,
      startTime: i.startTime,
      endTime: i.endTime,
      label: i.label,
      basePrice: i.basePrice,
      dynamicEffectivePrice: i.dynamicEffectivePrice,
      effectivePrice: i.effectivePrice,
      rawDiscountedPrice: i.rawDiscountedPrice,
      floorPrice: i.floorPrice,
      floorClamped: Boolean(i.floorClamped),
      voucherApplied: Boolean(i.voucherApplied),
      voucherDiscountAmount: Number(i.voucherDiscountAmount || 0),
      finalSlotPrice: Number(i.finalSlotPrice ?? i.effectivePrice),
      changePercent: i.changePercent,
      isDynamicPrice: i.isDynamicPrice,
      ruleCode: i.ruleCode,
      ruleName: i.ruleName,
      proposalCode: i.proposalCode,
      versionTag: i.versionTag,
      isPriceLocked: i.isPriceLocked,
    }));

    // 5. Bắt đầu Transaction kiểm tra xung đột và tạo đơn với Concurrency Lock
    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      if (chatCheckout) {
        const active = new sql.Request(transaction);
        active.input('token', sql.NVarChar, resolvedHoldToken);
        active.input('userId', sql.Int, userId);
        const result = await active.query(`
          SELECT id FROM booking_holds WITH (UPDLOCK, HOLDLOCK)
          WHERE hold_token = @token AND user_id = @userId
            AND status = 'holding' AND expires_at > GETDATE()
        `);
        if (!result.recordset.length) throw new GoneException('Giữ chỗ đã hết hiệu lực');
      }

      for (const r of slotItemsWithPrice) {
        // Kiểm tra trong booking_items
        const checkItemReq = new sql.Request(transaction);
        checkItemReq.input('fieldId', sql.Int, fieldId);
        checkItemReq.input('date', sql.Date, date);
        checkItemReq.input('startTime', sql.NVarChar, r.cleanStart);

        const conflictItem = await checkItemReq.query(`
          SELECT TOP 1 bi.id, b.booking_code
          FROM booking_items bi WITH (UPDLOCK, HOLDLOCK)
          JOIN bookings b WITH (UPDLOCK, HOLDLOCK) ON bi.booking_id = b.id
          WHERE b.field_id = @fieldId
            AND b.booking_date = @date
            AND bi.start_time = CAST(@startTime AS TIME)
            AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
        `);

        if (conflictItem.recordset.length > 0) {
          await transaction.rollback();
          throw new ConflictException(`Khung giờ ${r.slot} vừa được người khác đặt trước. Vui lòng chọn lại!`);
        }

        // Kiểm tra trong bookings legacy (chưa có booking_items)
        const checkLegacyReq = new sql.Request(transaction);
        checkLegacyReq.input('fieldId', sql.Int, fieldId);
        checkLegacyReq.input('date', sql.Date, date);
        checkLegacyReq.input('startTime', sql.NVarChar, r.cleanStart);
        checkLegacyReq.input('endTime', sql.NVarChar, r.cleanEnd);

        const conflictLegacy = await checkLegacyReq.query(`
          SELECT TOP 1 id, booking_code
          FROM bookings WITH (UPDLOCK, HOLDLOCK)
          WHERE field_id = @fieldId
            AND booking_date = @date
            AND ((start_time < CAST(@endTime AS TIME) AND end_time > CAST(@startTime AS TIME)))
            AND booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
            AND NOT EXISTS (SELECT 1 FROM booking_items bi WHERE bi.booking_id = bookings.id)
        `);

        if (conflictLegacy.recordset.length > 0) {
          await transaction.rollback();
          throw new ConflictException(`Khung giờ ${r.slot} vừa được người khác đặt trước. Vui lòng chọn lại!`);
        }

        // Kiểm tra trong booking_holds (cho phép khớp chính holdToken / holdToken#idx hoặc lockToken của chính khách)
        const checkHoldReq = new sql.Request(transaction);
        checkHoldReq.input('fieldId', sql.Int, fieldId);
        checkHoldReq.input('date', sql.Date, date);
        checkHoldReq.input('startTime', sql.NVarChar, r.cleanStart);
        checkHoldReq.input('endTime', sql.NVarChar, r.cleanEnd);

        const conflictHold = await checkHoldReq.query(`
          SELECT TOP 1 id, hold_token, lock_token
          FROM booking_holds WITH (UPDLOCK, HOLDLOCK)
          WHERE field_id = @fieldId
            AND booking_date = @date
            AND status = 'holding'
            AND expires_at > GETDATE()
            AND ((start_time < CAST(@endTime AS TIME) AND end_time > CAST(@startTime AS TIME)))
        `);

        if (conflictHold.recordset.length > 0) {
          const hold = conflictHold.recordset[0];
          const isOwnedByCaller =
            (resolvedHoldToken &&
              (hold.hold_token === resolvedHoldToken ||
                String(hold.hold_token).startsWith(`${resolvedHoldToken}#`))) ||
            (resolvedLockToken && hold.lock_token && hold.lock_token === resolvedLockToken);

          if (!isOwnedByCaller) {
            await transaction.rollback();
            throw new ConflictException(`Khung giờ ${r.slot} đang có người khác thao tác giữ chỗ. Vui lòng chọn lại!`);
          }
        }

        // Kiểm tra chặn sân động cho Giải đấu (Dynamic State Blocking — 0ms unlock khi giải CANCELLED)
        const checkTourReq = new sql.Request(transaction);
        checkTourReq.input('fieldId', sql.Int, fieldId);
        checkTourReq.input('date', sql.Date, date);
        checkTourReq.input('startTime', sql.NVarChar, r.cleanStart);
        checkTourReq.input('endTime', sql.NVarChar, r.cleanEnd);
        const conflictTour = await checkTourReq.query(`
          SELECT TOP 1 t.id, t.title, t.slug
          FROM dbo.tournament_court_blocks b WITH (HOLDLOCK)
          INNER JOIN dbo.tournaments t WITH (HOLDLOCK) ON b.tournament_id = t.id
          WHERE b.court_id = @fieldId
            AND b.block_date = @date
            AND t.status NOT IN ('CANCELLED', 'DRAFT')
            AND b.start_time < CAST(@endTime AS TIME)
            AND b.end_time > CAST(@startTime AS TIME)
        `);
        if (conflictTour.recordset.length > 0) {
          const tTitle = conflictTour.recordset[0].title || 'Giải đấu SPORTY';
          await transaction.rollback();
          throw new ConflictException(
            `Khung giờ ${r.slot} đang Bận — Phục vụ Giải đấu ${tTitle}! Vui lòng chọn khung giờ khác.`,
          );
        }
      }

      // 5.5 Trích xuất Attribution (hỗ trợ cả flat fields lẫn object lồng `attribution`)
      const attrObj = body?.attribution && typeof body.attribution === 'object' ? body.attribution : {};
      const attributionCampaignCode =
        String(
          body?.attribution_campaign_code ??
            body?.attributionCampaignCode ??
            attrObj?.campaign_code ??
            attrObj?.campaignCode ??
            '',
        )
          .trim()
          .slice(0, 60) || null;
      const attributionPlacement =
        String(
          body?.attribution_placement ??
            body?.attributionPlacement ??
            attrObj?.placement ??
            '',
        )
          .trim()
          .slice(0, 40) || null;
      const attributionVariant =
        String(
          body?.attribution_variant ??
            body?.attributionVariant ??
            attrObj?.variant ??
            '',
        )
          .trim()
          .slice(0, 20) || null;

      // 5.6 Nếu mã COURT_CREDIT khấu trừ 100% (finalPrice === 0), khóa & trừ lượt dùng nguyên tử trong transaction để chống double-spend
      const isZeroAmountCreditPaid = finalPrice <= 0 && voucherDiscountAmount > 0 && Boolean(promotionId);
      if (isZeroAmountCreditPaid && promotionId) {
        const creditUseReq = new sql.Request(transaction);
        creditUseReq.input('promoId', sql.Int, promotionId);
        const creditRes = await creditUseReq.query(`
          UPDATE dbo.promotions
          SET used_count = ISNULL(used_count, 0) + 1,
              updated_at = GETDATE()
          OUTPUT INSERTED.id
          WHERE id = @promoId
            AND is_active = 1
            AND ISNULL(lifecycle_status, 'ACTIVE') = 'ACTIVE'
            AND (usage_limit IS NULL OR usage_limit <= 0 OR ISNULL(used_count, 0) < usage_limit)
        `);
        if (creditRes.recordset.length === 0) {
          await transaction.rollback();
          throw new ConflictException('Mã tín dụng đặt sân đã được sử dụng hoặc đã bị thu hồi!');
        }
      }

      // 6. Sinh mã đơn đặt sân duy nhất: SP + YYYYMMDD + Random
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
      const rand = Math.floor(1000 + Math.random() * 9000);
      const bookingCode = `SP${dateStr}${rand}`;

      const earliestStart = slotRanges[0].cleanStart;
      const latestEnd = slotRanges[slotRanges.length - 1].cleanEnd;
      const timeSlotsStr = requestedSlots.join(', ');
      const totalHours = requestedSlots.length;

      // 7. Chèn vào bảng bookings (lưu đầy đủ snapshot khóa giá + voucher + 60% floor + bonus perks + attribution)
      const insertBookingReq = new sql.Request(transaction);
      insertBookingReq.input('userId', sql.Int, userId);
      insertBookingReq.input('fieldId', sql.Int, fieldId);
      insertBookingReq.input('promoId', sql.Int, promotionId);
      insertBookingReq.input('promoCode', sql.NVarChar, appliedPromoCode);
      insertBookingReq.input('appliedVoucherCode', sql.VarChar(64), appliedVoucherCode);
      insertBookingReq.input('appliedCampaignCode', sql.VarChar(64), appliedCampaignCode);
      insertBookingReq.input('voucherDiscountAmount', sql.Decimal(18, 2), voucherDiscountAmount);
      insertBookingReq.input('floorClamped', sql.Bit, floorClamped ? 1 : 0);
      insertBookingReq.input('bonusPerksJson', sql.NVarChar(1000), bonusPerksJson);
      insertBookingReq.input('promoMetricsCounted', sql.Bit, isZeroAmountCreditPaid ? 1 : 0);
      insertBookingReq.input('bookingCode', sql.NVarChar, bookingCode);
      insertBookingReq.input('date', sql.Date, date);
      insertBookingReq.input('startTime', sql.NVarChar, earliestStart);
      insertBookingReq.input('endTime', sql.NVarChar, latestEnd);
      insertBookingReq.input('timeSlots', sql.NVarChar, timeSlotsStr);
      insertBookingReq.input('totalHours', sql.Int, totalHours);
      insertBookingReq.input('originalPrice', sql.Decimal(18, 2), originalPrice);
      insertBookingReq.input('discountAmount', sql.Decimal(18, 2), discountAmount);
      insertBookingReq.input('totalPrice', sql.Decimal(18, 2), finalPrice);
      insertBookingReq.input('bookingStatus', sql.NVarChar(50), isZeroAmountCreditPaid ? 'Đã duyệt' : 'Chờ thanh toán');
      insertBookingReq.input('status', sql.NVarChar(50), isZeroAmountCreditPaid ? 'confirmed' : 'pending');
      insertBookingReq.input('paymentStatus', sql.NVarChar(50), isZeroAmountCreditPaid ? 'paid' : 'pending_payment');
      insertBookingReq.input('paymentMethod', sql.NVarChar(50), isZeroAmountCreditPaid ? 'COURT_CREDIT' : 'QR_BANKING');
      insertBookingReq.input('customerName', sql.NVarChar, customerName || null);
      insertBookingReq.input('customerPhone', sql.NVarChar, customerPhone || null);
      insertBookingReq.input('fieldName', sql.NVarChar, fieldName);
      insertBookingReq.input('branchName', sql.NVarChar, branchName);
      insertBookingReq.input('notes', sql.NVarChar, notes || null);
      insertBookingReq.input('isPriceLocked', sql.Bit, usedPriceLock ? 1 : 0);
      insertBookingReq.input('holdToken', sql.NVarChar, resolvedHoldToken);
      insertBookingReq.input('lockToken', sql.NVarChar, resolvedLockToken);
      insertBookingReq.input('slotBreakdown', sql.NVarChar(sql.MAX), JSON.stringify(slotBreakdownSnapshot));
      insertBookingReq.input('attributionCampaignCode', sql.VarChar(60), attributionCampaignCode);
      insertBookingReq.input('attributionPlacement', sql.VarChar(40), attributionPlacement);
      insertBookingReq.input('attributionVariant', sql.VarChar(20), attributionVariant);

      const insertBookingQuery = `
        INSERT INTO bookings (
          user_id, field_id, promotion_id, promo_code,
          applied_voucher_code, applied_campaign_code, voucher_discount_amount,
          floor_clamped, bonus_perks_json, promo_metrics_counted,
          booking_code, booking_date, start_time, end_time,
          time_slots, total_hours, original_price, discount_amount, total_price, booking_status, status,
          payment_status, payment_method, paid_at, customer_name, customer_phone, field_name, branch_name, notes,
          is_price_locked, hold_token, lock_token, slot_breakdown,
          attribution_campaign_code, attribution_placement, attribution_variant,
          created_at, updated_at
        )
        OUTPUT INSERTED.id
        VALUES (
          @userId, @fieldId, @promoId, @promoCode,
          @appliedVoucherCode, @appliedCampaignCode, @voucherDiscountAmount,
          @floorClamped, @bonusPerksJson, @promoMetricsCounted,
          @bookingCode, @date, CAST(@startTime AS TIME), CAST(@endTime AS TIME),
          @timeSlots, @totalHours, @originalPrice, @discountAmount, @totalPrice, @bookingStatus, @status,
          @paymentStatus, @paymentMethod, ${isZeroAmountCreditPaid ? 'GETDATE()' : 'NULL'}, @customerName, @customerPhone, @fieldName, @branchName, @notes,
          @isPriceLocked, @holdToken, @lockToken, @slotBreakdown,
          @attributionCampaignCode, @attributionPlacement, @attributionVariant,
          GETDATE(), GETDATE()
        )
      `;
      const insertBookingRes = await insertBookingReq.query(insertBookingQuery);
      const bookingId = insertBookingRes.recordset[0]?.id;

      // 8. Chèn từng khung giờ vào bảng booking_items với đơn giá hiệu lực chính xác (sau voucher & 60% floor)
      for (const item of slotItemsWithPrice) {
        const itemReq = new sql.Request(transaction);
        itemReq.input('bookingId', sql.Int, bookingId);
        itemReq.input('fieldId', sql.Int, fieldId);
        itemReq.input('bookingDate', sql.Date, date);
        itemReq.input('startTime', sql.NVarChar, item.cleanStart);
        itemReq.input('endTime', sql.NVarChar, item.cleanEnd);
        itemReq.input('slotLabel', sql.NVarChar, item.label);
        itemReq.input('price', sql.Decimal(18, 2), item.price);

        await itemReq.query(`
          INSERT INTO booking_items (booking_id, field_id, booking_date, start_time, end_time, slot_label, price, created_at)
          VALUES (@bookingId, @fieldId, @bookingDate, CAST(@startTime AS TIME), CAST(@endTime AS TIME), @slotLabel, @price, GETDATE())
        `);
      }

      // Lưu ý: used_count và revenue_generated trên dbo.promotions sẽ được cập nhật nguyên tử (idempotent) khi PaymentConfirmed!

      // 9. Cập nhật toàn bộ dòng booking_holds thuộc holdToken / lockToken thành confirmed
      if (resolvedHoldToken || resolvedLockToken) {
        const holdReq = new sql.Request(transaction);
        holdReq.input('token', sql.NVarChar, resolvedHoldToken || '__NONE__');
        holdReq.input('tokenPrefix', sql.NVarChar, resolvedHoldToken ? `${resolvedHoldToken}#` : '__NONE__#');
        holdReq.input('lockToken', sql.NVarChar, resolvedLockToken || null);
        await holdReq.query(`
          UPDATE booking_holds
          SET status = 'confirmed'
          WHERE hold_token = @token
             OR LEFT(hold_token, LEN(@tokenPrefix)) = @tokenPrefix
             OR (@lockToken IS NOT NULL AND lock_token = @lockToken)
        `);
      }

      await transaction.commit();

      let qrCheckinToken: string | null = null;
      if (isZeroAmountCreditPaid && bookingId) {
        try {
          const qrRes: any = await this.checkInsService.generateCheckInToken(bookingId);
          qrCheckinToken = qrRes?.qrToken || qrRes?.qrCheckinToken || qrRes?.qr_checkin_token || null;
        } catch (qrErr: any) {
          this.logger.warn(`[ConfirmBooking] Tự sinh QR check-in cho đơn 0đ #${bookingId} lỗi nhẹ: ${qrErr.message}`);
        }
      }

      // 10. Phát sự kiện Socket.io và publish RabbitMQ
      const eventPayload = {
        bookingId,
        bookingCode,
        fieldId,
        userId,
        totalPrice: finalPrice,
        originalPrice,
        discountAmount,
        voucherDiscountAmount,
        promoCode: appliedPromoCode,
        appliedVoucherCode,
        appliedCampaignCode,
        floorClamped,
        bonusPerks,
        date,
        slots: requestedSlots,
        timeSlots: timeSlotsStr,
        totalHours,
        startTime: earliestStart.slice(0, 5),
        endTime: latestEnd.slice(0, 5),
        fieldName,
        branchName,
        isPriceLocked: usedPriceLock,
      };

      await this.rabbitMQService.publish('booking.created', eventPayload);

      for (const s of slotRanges) {
        this.courtStatusGateway.broadcastBookingConfirmed({
          bookingId,
          bookingCode,
          fieldId,
          date,
          startTime: s.startTime,
          endTime: s.endTime,
        });
      }

      this.courtStatusGateway.broadcastBookingCreated({
        bookingId,
        bookingCode,
        userId,
        fieldId,
        fieldName,
        branchName,
        customerName: customerName || null,
        customerPhone: customerPhone || null,
        date,
        startTime: earliestStart.slice(0, 5),
        endTime: latestEnd.slice(0, 5),
        timeSlots: timeSlotsStr,
        totalPrice: finalPrice,
        bookingStatus: isZeroAmountCreditPaid ? 'Đã duyệt' : 'Chờ thanh toán',
        status: isZeroAmountCreditPaid ? 'confirmed' : 'pending',
        paymentStatus: isZeroAmountCreditPaid ? 'paid' : 'pending_payment',
      });

      if (isZeroAmountCreditPaid) {
        this.courtStatusGateway.broadcastPaymentConfirmed({
          bookingId,
          bookingCode,
          userId,
          fieldId,
          fieldName,
          date,
          startTime: earliestStart.slice(0, 5),
          endTime: latestEnd.slice(0, 5),
          paidAmount: finalPrice,
          paymentMethod: 'COURT_CREDIT',
        });
      }

      return {
        success: true,
        message: isZeroAmountCreditPaid
          ? 'Đặt sân thành công! Đơn đã được thanh toán 100% bằng Mã Tín Dụng Đặt Sân.'
          : 'Đặt sân thành công! Chuyển sang thanh toán.',
        paid: isZeroAmountCreditPaid,
        qrCheckinToken,
        bookingId,
        bookingCode,
        originalPrice,
        lockedPrice: usedPriceLock ? finalPrice : undefined,
        finalLockedAmount: finalPrice,
        isPriceLocked: usedPriceLock,
        holdToken: resolvedHoldToken,
        lockToken: resolvedLockToken,
        discountAmount,
        voucherDiscountAmount,
        floorClamped,
        finalPrice,
        promoCode: appliedPromoCode,
        appliedVoucherCode,
        appliedCampaignCode,
        attribution_campaign_code: attributionCampaignCode,
        attribution_placement: attributionPlacement,
        attribution_variant: attributionVariant,
        bonusPerks,
        slots: requestedSlots,
        totalHours,
        slotBreakdown: slotBreakdownSnapshot,
        slotDetails: slotItemsWithPrice.map((i) => ({
          slot: i.slot,
          label: i.label,
          price: i.price,
          basePrice: i.basePrice,
          dynamicEffectivePrice: i.dynamicEffectivePrice,
          effectivePrice: i.effectivePrice,
          rawDiscountedPrice: i.rawDiscountedPrice,
          floorPrice: i.floorPrice,
          floorClamped: Boolean(i.floorClamped),
          voucherApplied: Boolean(i.voucherApplied),
          voucherDiscountAmount: Number(i.voucherDiscountAmount || 0),
          finalSlotPrice: Number(i.finalSlotPrice ?? i.effectivePrice),
          changePercent: i.changePercent,
          isDynamicPrice: i.isDynamicPrice,
          isPriceLocked: i.isPriceLocked,
        })),
        booking: {
          id: bookingId,
          booking_code: bookingCode,
          field_id: fieldId,
          field_name: fieldName,
          booking_date: date,
          start_time: earliestStart.slice(0, 5),
          end_time: latestEnd.slice(0, 5),
          time_slots: timeSlotsStr,
          total_hours: totalHours,
          original_price: originalPrice,
          discount_amount: discountAmount,
          voucher_discount_amount: voucherDiscountAmount,
          promo_code: appliedPromoCode,
          applied_voucher_code: appliedVoucherCode,
          applied_campaign_code: appliedCampaignCode,
          floor_clamped: floorClamped,
          bonus_perks_json: bonusPerksJson,
          bonusPerks,
          total_price: finalPrice,
          is_price_locked: usedPriceLock,
          hold_token: resolvedHoldToken,
          lock_token: resolvedLockToken,
          attribution_campaign_code: attributionCampaignCode,
          attribution_placement: attributionPlacement,
          attribution_variant: attributionVariant,
          booking_status: isZeroAmountCreditPaid ? 'Đã duyệt' : 'Chờ thanh toán',
          status: isZeroAmountCreditPaid ? 'confirmed' : 'pending',
          payment_status: isZeroAmountCreditPaid ? 'paid' : 'pending_payment',
        },
      };
    } catch (err: any) {
      try {
        await transaction.rollback();
      } catch {}
      throw err;
    }
  }

  /**
   * Public API: Lấy bảng giá thực tế từng khung giờ (06:00..22:00) theo ngày, chi nhánh, sân
   * GET /api/bookings/slot-prices?date=YYYY-MM-DD&branchId=&fieldId=
   */
  async getSlotPrices(params: { date?: string; branchId?: number; fieldId?: number }) {
    const targetDate = params.date ? String(params.date).slice(0, 10) : getLocalTodayDateStr();
    const branchId = params.branchId && Number.isFinite(params.branchId) ? Number(params.branchId) : undefined;
    const fieldId = params.fieldId && Number.isFinite(params.fieldId) ? Number(params.fieldId) : undefined;

    // 1. Lấy danh sách sân và giá gốc niêm yết từ Catalog Service (Port 5001) qua REST
    let fields: FieldInfo[] = [];
    if (fieldId) {
      const allFields = await this.catalogClient.getAllFields();
      const matched = allFields.find((f) => Number(f.id) === fieldId);
      if (matched) {
        fields = [matched];
      } else {
        const single = await this.catalogClient.getFieldById(fieldId);
        if (single) fields = [single];
      }
      if (branchId && fields.length > 0) {
        fields = fields.filter((f) => Number(f.branch_id) === branchId);
      }
    } else {
      const allFields = await this.catalogClient.getAllFields();
      fields = branchId ? allFields.filter((f) => Number(f.branch_id) === branchId) : allFields;
    }

    // 2. Lấy các dòng giá động đang kích hoạt trong dbo.ActiveSlotPrices (sporty_booking_db)
    const activeRows = await fetchActiveSlotPriceRows(targetDate, fieldId, branchId);
    const activeLookup = new Map<string, any>();
    for (const row of activeRows) {
      const key = `${Number(row.field_id)}_${normalizeHourStr(row.start_time)}`;
      activeLookup.set(key, row);
    }

    // Fallback nếu Catalog Service tạm không trả danh sách nhưng ActiveSlotPrices có dữ liệu
    if (fields.length === 0 && activeRows.length > 0) {
      const seen = new Set<number>();
      for (const row of activeRows) {
        const fid = Number(row.field_id);
        if (!seen.has(fid)) {
          seen.add(fid);
          fields.push({
            id: fid,
            name: `Sân #${fid}`,
            type: 'Thể thao',
            price_per_hour: Number(row.base_price || 180000),
            branch_id: row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : undefined,
          });
        }
      }
    }

    // 3. Xây dựng mảng 17 khung giờ chuẩn ('06:00'..'22:00') cho từng sân khớp điều kiện
    const slots: SlotPriceEntry[] = [];
    const slotMap: Record<string, SlotPriceEntry> = {};
    const byField: Record<string, Record<string, SlotPriceEntry>> = {};
    let activeDynamicCount = 0;

    for (const field of fields) {
      const fid = Number(field.id);
      byField[String(fid)] = {};
      for (const hourStr of STANDARD_SLOT_HOURS) {
        const activeRow = activeLookup.get(`${fid}_${hourStr}`);
        const entry = buildSlotPriceEntry(field, targetDate, hourStr, activeRow);
        if (entry.isDynamicPrice) {
          activeDynamicCount++;
        }
        slots.push(entry);
        byField[String(fid)][hourStr] = entry;
        if (fieldId) {
          slotMap[hourStr] = entry;
        } else {
          slotMap[`${fid}_${hourStr}`] = entry;
        }
      }
    }

    return {
      success: true,
      date: targetDate,
      branchId: branchId ?? null,
      fieldId: fieldId ?? null,
      slots,
      slotMap,
      byField,
      activeDynamicCount,
    };
  }

  /**
   * Tổng hợp trạng thái trống / đã có lịch / hết sân + tóm tắt giá động AI của toàn bộ sân theo ngày (FieldList.jsx)
   */
  async getFieldsAvailabilityByDate(date?: string) {
    const targetDate = date ? String(date).slice(0, 10) : getLocalTodayDateStr();

    const [bookedRows, tournamentBlockRows, catalogFields, activeRows] = await Promise.all([
      executeQuery(
        `
        SELECT field_id, start_time, end_time
        FROM (
          SELECT bi.field_id, bi.start_time, bi.end_time
          FROM booking_items bi
          JOIN bookings b ON bi.booking_id = b.id
          WHERE b.booking_date = @date
            AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
          UNION
          SELECT b.field_id, b.start_time, b.end_time
          FROM bookings b
          WHERE b.booking_date = @date
            AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
            AND NOT EXISTS (SELECT 1 FROM booking_items bi WHERE bi.booking_id = b.id)
        ) active_slots
        `,
        {
          date: { type: sql.Date, value: targetDate },
        },
      ),
      executeQuery(
        `
        SELECT b.court_id AS field_id, b.start_time, b.end_time, t.id AS tournament_id, t.title AS tournament_title, t.slug AS tournament_slug
        FROM dbo.tournament_court_blocks b
        INNER JOIN dbo.tournaments t ON b.tournament_id = t.id
        WHERE b.block_date = @date
          AND t.status NOT IN ('CANCELLED', 'DRAFT')
        `,
        {
          date: { type: sql.Date, value: targetDate },
        },
      ).catch(() => []),
      this.catalogClient.getAllFields(),
      fetchActiveSlotPriceRows(targetDate),
    ]);

    const parseHourNum = (val: any): number => {
      if (!val) return 0;
      if (typeof val === 'string') return parseInt(val.slice(0, 2), 10);
      if (val instanceof Date) return val.getUTCHours();
      return parseInt(String(val).slice(0, 2), 10);
    };

    const bookedHoursByField = new Map<number, Set<string>>();
    const addFieldHours = (fid: number, startVal: any, endVal: any) => {
      if (!bookedHoursByField.has(fid)) bookedHoursByField.set(fid, new Set());
      const set = bookedHoursByField.get(fid)!;
      const startH = parseHourNum(startVal);
      let endH = parseHourNum(endVal);
      if (endH <= startH) endH = startH + 1;
      for (let h = startH; h < endH; h++) {
        set.add(`${h < 10 ? '0' + h : h}:00`);
      }
    };
    for (const r of bookedRows) {
      addFieldHours(Number(r.field_id), r.start_time, r.end_time);
    }
    for (const tb of tournamentBlockRows) {
      addFieldHours(Number(tb.field_id), tb.start_time, tb.end_time);
    }

    const bookedCountMap = new Map<number, number>();
    for (const [fid, set] of bookedHoursByField.entries()) {
      bookedCountMap.set(fid, set.size);
    }

    const activeByField = new Map<number, Map<string, any>>();
    for (const row of activeRows) {
      const fid = Number(row.field_id);
      if (!activeByField.has(fid)) {
        activeByField.set(fid, new Map());
      }
      activeByField.get(fid)!.set(normalizeHourStr(row.start_time), row);
    }

    const fieldList: FieldInfo[] = [...catalogFields];
    const knownFieldIds = new Set(fieldList.map((f) => Number(f.id)));
    for (const fid of bookedCountMap.keys()) {
      if (!knownFieldIds.has(fid)) {
        knownFieldIds.add(fid);
        fieldList.push({ id: fid, name: `Sân #${fid}`, type: 'Thể thao', price_per_hour: 180000 });
      }
    }
    for (const fid of activeByField.keys()) {
      if (!knownFieldIds.has(fid)) {
        knownFieldIds.add(fid);
        const sampleRow = Array.from(activeByField.get(fid)!.values())[0];
        fieldList.push({
          id: fid,
          name: `Sân #${fid}`,
          type: 'Thể thao',
          price_per_hour: Number(sampleRow?.base_price || 180000),
          branch_id: sampleRow?.branch_id !== null && sampleRow?.branch_id !== undefined ? Number(sampleRow.branch_id) : undefined,
        });
      }
    }

    const totalSlotsPerDay = STANDARD_SLOT_HOURS.length; // 17 khung giờ (06:00 - 22:00)

    const data = fieldList.map((field) => {
      const fid = Number(field.id);
      const bookedCount = bookedCountMap.get(fid) || 0;
      const availableCount = Math.max(0, totalSlotsPerDay - bookedCount);
      const status =
        bookedCount >= totalSlotsPerDay ? 'Hết sân' : bookedCount > 0 ? 'Đã có lịch' : 'Còn sân';

      const fieldActiveMap = activeByField.get(fid) || new Map<string, any>();
      const slotPrices = STANDARD_SLOT_HOURS.map((hourStr) =>
        buildSlotPriceEntry(field, targetDate, hourStr, fieldActiveMap.get(hourStr)),
      );
      const activeDynamicSlotsCount = slotPrices.filter((s) => s.isDynamicPrice).length;
      const effectiveVals = slotPrices.map((s) => s.effectivePrice);
      const minEffectivePrice = effectiveVals.length > 0 ? Math.min(...effectiveVals) : Number(field.price_per_hour || 180000);
      const maxEffectivePrice = effectiveVals.length > 0 ? Math.max(...effectiveVals) : Number(field.price_per_hour || 180000);
      const changeVals = slotPrices.map((s) => s.changePercent);
      const maxDiscountPercent = Math.min(0, ...changeVals);

      return {
        fieldId: fid,
        branchId: field.branch_id !== undefined ? Number(field.branch_id) : null,
        basePrice: Number(field.price_per_hour || 180000),
        bookedCount,
        availableCount,
        totalSlots: totalSlotsPerDay,
        status,
        hasDynamicPricing: activeDynamicSlotsCount > 0,
        minEffectivePrice,
        maxEffectivePrice,
        maxDiscountPercent,
        activeDynamicSlotsCount,
        slotPrices,
      };
    });

    return {
      success: true,
      date: targetDate,
      data,
    };
  }

  /**
   * Lấy danh sách khung giờ đã đặt/đang giữ và bảng giá thực tế từng khung giờ (06:00..22:00)
   * Giữ nguyên toàn bộ trường hiện có và bổ sung basePrice, slotPrices (array), slotPriceMap (keyed by 'HH:MM'), heldSlots
   */
  async getBookedSlots(fieldId: number, date?: string) {
    const targetDate = date ? String(date).slice(0, 10) : getLocalTodayDateStr();

    // 1. Lấy từ Booking Items (các đơn đặt nhiều khung giờ)
    const bookingItems = await executeQuery(
      `
      SELECT bi.start_time, bi.end_time
      FROM booking_items bi
      JOIN bookings b ON bi.booking_id = b.id
      WHERE b.field_id = @fieldId
        AND b.booking_date = @date
        AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
      `,
      {
        fieldId: { type: sql.Int, value: fieldId },
        date: { type: sql.Date, value: targetDate },
      },
    );

    // 2. Lấy từ Bookings đơn lẻ cũ (chưa qua booking_items nếu có)
    const legacyBookings = await executeQuery(
      `
      SELECT b.start_time, b.end_time, b.booking_status, b.status
      FROM bookings b
      WHERE b.field_id = @fieldId
        AND b.booking_date = @date
        AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
        AND NOT EXISTS (SELECT 1 FROM booking_items bi WHERE bi.booking_id = b.id)
      `,
      {
        fieldId: { type: sql.Int, value: fieldId },
        date: { type: sql.Date, value: targetDate },
      },
    );

    // 3. Lấy từ Booking Holds đang giữ chỗ tạm
    const holds = await executeQuery(
      `
      SELECT start_time, end_time
      FROM booking_holds
      WHERE field_id = @fieldId
        AND booking_date = @date
        AND status = 'holding'
        AND expires_at > GETDATE()
      `,
      {
        fieldId: { type: sql.Int, value: fieldId },
        date: { type: sql.Date, value: targetDate },
      },
    );

    // 3.5 Lấy từ Tournament Court Blocks động (0ms unlock ngay khi giải CANCELLED hoặc ở trạng thái DRAFT)
    const tournamentBlocks = await executeQuery(
      `
      SELECT b.start_time, b.end_time, b.notes,
             t.id AS tournament_id, t.slug AS tournament_slug, t.title AS tournament_title
      FROM dbo.tournament_court_blocks b
      INNER JOIN dbo.tournaments t ON b.tournament_id = t.id
      WHERE b.court_id = @fieldId
        AND b.block_date = @date
        AND t.status NOT IN ('CANCELLED', 'DRAFT')
      `,
      {
        fieldId: { type: sql.Int, value: fieldId },
        date: { type: sql.Date, value: targetDate },
      },
    ).catch(() => []);

    const bookedSet = new Set<string>();
    const heldSet = new Set<string>();
    const tournamentBlockedSlots: Record<
      string,
      { tournamentId: number; slug: string; title: string; reason: string; notes: string | null }
    > = {};

    const parseHour = (val: any): number => {
      if (!val) return 0;
      if (typeof val === 'string') return parseInt(val.slice(0, 2), 10);
      if (val instanceof Date) return val.getUTCHours();
      return parseInt(String(val).slice(0, 2), 10);
    };

    const addSlotsBetween = (targetSet: Set<string>, startVal: any, endVal: any) => {
      const startH = parseHour(startVal);
      let endH = parseHour(endVal);
      if (endH <= startH) endH = startH + 1;
      for (let h = startH; h < endH; h++) {
        targetSet.add(`${h < 10 ? '0' + h : h}:00`);
      }
    };

    bookingItems.forEach((bi) => addSlotsBetween(bookedSet, bi.start_time, bi.end_time));
    legacyBookings.forEach((b) => addSlotsBetween(bookedSet, b.start_time, b.end_time));
    holds.forEach((h) => {
      addSlotsBetween(heldSet, h.start_time, h.end_time);
      addSlotsBetween(bookedSet, h.start_time, h.end_time);
    });
    for (const tb of tournamentBlocks) {
      const startH = parseHour(tb.start_time);
      let endH = parseHour(tb.end_time);
      if (endH <= startH) endH = startH + 1;
      const tTitle = String(tb.tournament_title || 'Giải đấu SPORTY');
      const reason = `Bận — Phục vụ Giải đấu ${tTitle}`;
      for (let h = startH; h < endH; h++) {
        const hourStr = `${h < 10 ? '0' + h : h}:00`;
        bookedSet.add(hourStr);
        tournamentBlockedSlots[hourStr] = {
          tournamentId: Number(tb.tournament_id),
          slug: String(tb.tournament_slug || ''),
          title: tTitle,
          reason,
          notes: tb.notes || null,
        };
      }
    }

    const bookedSlots = Array.from(bookedSet).sort();
    const heldSlots = Array.from(heldSet).sort();

    // 4. Lấy đơn giá thực tế từng khung giờ từ Catalog Service & dbo.ActiveSlotPrices
    const fieldInfo = (await this.catalogClient.getFieldById(fieldId)) || {
      id: fieldId,
      name: `Sân #${fieldId}`,
      type: 'Bóng Đá',
      price_per_hour: 180000,
    };
    const basePrice = Number(fieldInfo?.price_per_hour || 180000);

    const activeRows = await fetchActiveSlotPriceRows(targetDate, fieldId);
    const activeByHour = new Map<string, any>();
    for (const row of activeRows) {
      activeByHour.set(normalizeHourStr(row.start_time), row);
    }

    const slotPrices: Array<SlotPriceEntry & { isTournamentBlocked?: boolean; tournamentBlockReason?: string | null; tournamentTitle?: string | null; tournamentSlug?: string | null }> = [];
    const slotPriceMap: Record<string, SlotPriceEntry & { isTournamentBlocked?: boolean; tournamentBlockReason?: string | null; tournamentTitle?: string | null; tournamentSlug?: string | null }> = {};
    const peakHours: string[] = [];

    for (const hourStr of STANDARD_SLOT_HOURS) {
      const baseEntry = buildSlotPriceEntry(fieldInfo, targetDate, hourStr, activeByHour.get(hourStr));
      const tBlock = tournamentBlockedSlots[hourStr];
      const entry = tBlock
        ? {
            ...baseEntry,
            isTournamentBlocked: true,
            tournamentBlockReason: tBlock.reason,
            tournamentTitle: tBlock.title,
            tournamentSlug: tBlock.slug,
          }
        : baseEntry;
      slotPrices.push(entry);
      slotPriceMap[hourStr] = entry;
      const hourNum = parseInt(hourStr.slice(0, 2), 10);
      if (hourNum >= 17 && hourNum <= 21) {
        peakHours.push(hourStr);
      }
    }

    const activeDynamicSlotsCount = slotPrices.filter((s) => s.isDynamicPrice).length;

    return {
      success: true,
      fieldId,
      fieldName: fieldInfo?.name || `Sân #${fieldId}`,
      branchId: fieldInfo?.branch_id !== undefined ? Number(fieldInfo.branch_id) : null,
      date: targetDate,
      basePrice,
      slotPrices,
      slotPriceMap,
      hasDynamicPricing: activeDynamicSlotsCount > 0,
      activeDynamicSlotsCount,
      peakHours,
      bookedSlots,
      heldSlots,
      tournamentBlockedSlots,
    };
  }

  /**
   * Lịch sử đặt sân của chính tài khoản đang đăng nhập (bảo vệ qua JWT user_id)
   */
  async getMyBookings(
    userId: number,
    options?: { status?: string; page?: string | number; limit?: string | number },
  ) {
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return { success: true, data: [], count: 0, total: 0 };
    }

    const rows = await executeQuery(
      `
      SELECT b.id, b.user_id, b.field_id, b.booking_code, b.booking_date, b.start_time, b.end_time,
             b.time_slots, b.total_hours, b.original_price, b.discount_amount, b.voucher_discount_amount,
             b.total_price, b.booking_status, b.status, b.payment_status, b.payment_method, b.paid_at,
             b.applied_voucher_code, b.promo_code, b.applied_campaign_code, b.bonus_perks_json,
             b.floor_clamped, b.is_price_locked, b.notes,
             ISNULL(b.field_name, N'Sân #' + CAST(b.field_id AS NVARCHAR)) as fieldName,
             b.field_name, b.branch_name, b.created_at, b.updated_at,
             c.status as checkin_status, c.is_used as checkin_is_used, c.checkin_time
      FROM bookings b
      OUTER APPLY (
        SELECT TOP 1 status, is_used, checkin_time, perks_delivered, perks_delivered_at
        FROM check_ins
        WHERE booking_id = b.id
        ORDER BY id DESC
      ) c
      WHERE b.user_id = @userId
      ORDER BY b.created_at DESC, b.id DESC
      `,
      { userId: { type: sql.Int, value: userId } },
    );

    const fields = await this.catalogClient.getAllFields();
    const fieldMap = new Map<number, FieldInfo>();
    for (const f of fields) {
      fieldMap.set(Number(f.id), f);
    }

    const bookingIds = rows.map((r: any) => Number(r.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
    const itemsByBooking = new Map<number, string[]>();
    if (bookingIds.length > 0) {
      const idCsv = bookingIds.join(',');
      const itemRows = await executeQuery(
        `
        SELECT booking_id, start_time, end_time
        FROM booking_items
        WHERE booking_id IN (${idCsv})
        ORDER BY booking_id DESC, start_time ASC
        `,
      );
      for (const item of itemRows) {
        const bid = Number(item.booking_id);
        const label = `${formatDbTime(item.start_time)} - ${formatDbTime(item.end_time)}`;
        const arr = itemsByBooking.get(bid) || [];
        arr.push(label);
        itemsByBooking.set(bid, arr);
      }
    }

    const formatted = rows.map((b: any) => {
      const catalogField = fieldMap.get(Number(b.field_id));
      const bonusPerks = safeParseJson<string[]>(b.bonus_perks_json, []);
      const startTime = formatDbTime(b.start_time);
      const endTime = formatDbTime(b.end_time);
      const bookingDate = formatDbDate(b.booking_date);
      const slotsList = itemsByBooking.get(Number(b.id)) || [];
      const fallbackSlots = b.time_slots
        ? String(b.time_slots)
            .split(',')
            .map((s: string) => s.trim())
            .filter(Boolean)
        : [`${startTime} - ${endTime}`];
      const normalizedSlots = slotsList.length > 0 ? slotsList : fallbackSlots;
      const isCheckedIn =
        Boolean(b.checkin_is_used === 1 || b.checkin_is_used === true || b.checkin_status === 'checked_in');
      const totalPrice = Number(b.total_price ?? 0);
      const originalPrice =
        b.original_price !== null && b.original_price !== undefined
          ? Number(b.original_price)
          : totalPrice + Number(b.discount_amount ?? 0);
      const discountAmount = Number(b.discount_amount ?? b.voucher_discount_amount ?? 0);

      return {
        ...b,
        id: Number(b.id),
        user_id: Number(b.user_id),
        field_id: Number(b.field_id),
        branch_id: catalogField?.branch_id !== undefined ? Number(catalogField.branch_id) : null,
        fieldName: b.fieldName || b.field_name || catalogField?.name || `Sân #${b.field_id}`,
        field_name: b.field_name || catalogField?.name || `Sân #${b.field_id}`,
        field_type: catalogField?.type || null,
        field_image_url: catalogField?.image_url || null,
        branch_name: b.branch_name || catalogField?.branch_name || null,
        branch_address: catalogField?.address || null,
        branch_lat: catalogField?.branch_lat ?? null,
        branch_lng: catalogField?.branch_lng ?? null,
        booking_date: bookingDate,
        start_time: startTime,
        end_time: endTime,
        time_slots: b.time_slots || normalizedSlots.join(', '),
        slots: normalizedSlots,
        total_hours: Number(b.total_hours || normalizedSlots.length || 1),
        original_price: originalPrice,
        discount_amount: discountAmount,
        total_price: totalPrice,
        booking_status: b.booking_status || (b.status === 'confirmed' ? 'Đã duyệt' : 'Chờ thanh toán'),
        status: b.booking_status || (b.status === 'confirmed' ? 'Đã duyệt' : 'Chờ thanh toán'),
        raw_status: b.status,
        payment_status: b.payment_status || 'pending_payment',
        applied_voucher_code: b.applied_voucher_code || b.promo_code || null,
        bonusPerks,
        checkin_status: isCheckedIn ? 'checked_in' : b.checkin_status || null,
        is_checked_in: isCheckedIn,
      };
    });

    const filterStatus = String(options?.status || '').trim().toLowerCase();
    const todayStr = getLocalTodayDateStr();
    const filtered =
      !filterStatus || filterStatus === 'all'
        ? formatted
        : formatted.filter((b: any) => {
            const pStatus = String(b.payment_status || '').toLowerCase();
            const bStatus = String(b.booking_status || '').toLowerCase();
            const isCancelled =
              pStatus === 'cancelled' ||
              pStatus === 'failed' ||
              pStatus === 'expired' ||
              bStatus.includes('huỷ') ||
              bStatus.includes('hủy');
            if (filterStatus === 'cancelled') return isCancelled;
            if (isCancelled) return false;
            if (filterStatus === 'pending_payment' || filterStatus === 'pending') {
              return pStatus === 'pending_payment';
            }
            if (filterStatus === 'completed') {
              return Boolean(b.is_checked_in) || (pStatus === 'paid' && String(b.booking_date || '') < todayStr);
            }
            if (filterStatus === 'upcoming') {
              return (
                pStatus === 'paid' &&
                !b.is_checked_in &&
                String(b.booking_date || '') >= todayStr
              );
            }
            return true;
          });

    const rawPage = options?.page !== undefined ? Number(options.page) : NaN;
    const rawLimit = options?.limit !== undefined ? Number(options.limit) : NaN;
    const usePaging = Number.isSafeInteger(rawPage) && rawPage > 0 && Number.isSafeInteger(rawLimit) && rawLimit > 0;
    const paged = usePaging
      ? filtered.slice((rawPage - 1) * rawLimit, rawPage * rawLimit)
      : filtered;

    return {
      success: true,
      count: paged.length,
      total: filtered.length,
      data: paged,
      pagination: usePaging
        ? {
            page: rawPage,
            limit: rawLimit,
            total: filtered.length,
            totalPages: Math.max(1, Math.ceil(filtered.length / rawLimit)),
          }
        : undefined,
    };
  }

  /**
   * Xem chi tiết một đơn đặt sân (chỉ chủ sở hữu hoặc Staff/Admin)
   */
  async getBookingDetailForUser(bookingId: number, caller: { userId: number; isStaff: boolean }) {
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('Mã đơn đặt sân không hợp lệ');
    }

    const rows = await executeQuery(
      `
      SELECT b.id, b.user_id, b.field_id, b.booking_code, b.booking_date, b.start_time, b.end_time,
             b.time_slots, b.total_hours, b.original_price, b.discount_amount, b.voucher_discount_amount,
             b.total_price, b.booking_status, b.status, b.payment_status, b.payment_method, b.paid_at,
             b.applied_voucher_code, b.promo_code, b.applied_campaign_code, b.bonus_perks_json,
             b.floor_clamped, b.is_price_locked, b.slot_breakdown, b.notes,
             b.customer_name, b.customer_phone,
             ISNULL(b.field_name, N'Sân #' + CAST(b.field_id AS NVARCHAR)) as fieldName,
             b.field_name, b.branch_name, b.created_at, b.updated_at,
             c.status as checkin_status, c.is_used as checkin_is_used, c.checkin_time,
             c.perks_delivered, c.perks_delivered_at
      FROM bookings b
      OUTER APPLY (
        SELECT TOP 1 status, is_used, checkin_time, perks_delivered, perks_delivered_at
        FROM check_ins
        WHERE booking_id = b.id
        ORDER BY id DESC
      ) c
      WHERE b.id = @id
      `,
      { id: { type: sql.Int, value: bookingId } },
    );

    if (!rows.length) {
      throw new NotFoundException('Không tìm thấy đơn đặt sân');
    }

    const b = rows[0];
    if (!caller.isStaff && Number(b.user_id) !== caller.userId) {
      throw new ForbiddenException('Bạn không có quyền xem đơn đặt sân này.');
    }

    const items = await executeQuery(
      `
      SELECT id, start_time, end_time, slot_label, price
      FROM booking_items
      WHERE booking_id = @id
      ORDER BY start_time ASC
      `,
      { id: { type: sql.Int, value: bookingId } },
    );

    const fields = await this.catalogClient.getAllFields();
    const catalogField = fields.find((f) => Number(f.id) === Number(b.field_id));
    const bonusPerks = safeParseJson<string[]>(b.bonus_perks_json, []);
    const slotBreakdown = safeParseJson<any[]>(b.slot_breakdown, []);
    const startTime = formatDbTime(b.start_time);
    const endTime = formatDbTime(b.end_time);
    const isCheckedIn =
      Boolean(b.checkin_is_used === 1 || b.checkin_is_used === true || b.checkin_status === 'checked_in');

    return {
      success: true,
      data: {
        ...b,
        id: Number(b.id),
        user_id: Number(b.user_id),
        field_id: Number(b.field_id),
        branch_id: catalogField?.branch_id !== undefined ? Number(catalogField.branch_id) : null,
        fieldName: b.fieldName || b.field_name || catalogField?.name || `Sân #${b.field_id}`,
        field_name: b.field_name || catalogField?.name || `Sân #${b.field_id}`,
        field_type: catalogField?.type || null,
        field_image_url: catalogField?.image_url || null,
        branch_name: b.branch_name || catalogField?.branch_name || null,
        branch_address: catalogField?.address || null,
        branch_lat: catalogField?.branch_lat ?? null,
        branch_lng: catalogField?.branch_lng ?? null,
        booking_date: formatDbDate(b.booking_date),
        start_time: startTime,
        end_time: endTime,
        time_slots: b.time_slots || items.map((it: any) => `${formatDbTime(it.start_time)} - ${formatDbTime(it.end_time)}`).join(', ') || `${startTime} - ${endTime}`,
        total_hours: Number(b.total_hours || items.length || 1),
        original_price: b.original_price !== null && b.original_price !== undefined ? Number(b.original_price) : Number(b.total_price ?? 0),
        discount_amount: Number(b.discount_amount ?? b.voucher_discount_amount ?? 0),
        total_price: Number(b.total_price ?? 0),
        applied_voucher_code: b.applied_voucher_code || b.promo_code || null,
        bonusPerks,
        slotBreakdown,
        is_checked_in: isCheckedIn,
        checkin_status: isCheckedIn ? 'checked_in' : b.checkin_status || null,
        items: items.map((it: any) => ({
          id: it.id,
          startTime: formatDbTime(it.start_time),
          endTime: formatDbTime(it.end_time),
          label: it.slot_label || `${formatDbTime(it.start_time)} - ${formatDbTime(it.end_time)}`,
          price: Number(it.price),
        })),
      },
    };
  }

  /**
   * Wrapper tương thích ngược (Profile.jsx) - luôn lọc theo userId đã xác thực JWT
   */
  async getUserBookings(_username?: string, _name?: string, userId?: number) {
    if (!userId) {
      throw new BadRequestException('Thiếu danh tính tài khoản đã xác thực');
    }
    return this.getMyBookings(userId);
  }

  /**
   * Lấy toàn bộ danh sách đặt sân cho Admin Dashboard
   */
  async getAllAdminBookings() {
    const list = await executeQuery(`
      SELECT b.id, b.user_id, b.field_id, b.booking_code, b.booking_date, b.start_time, b.end_time,
             b.total_price, b.booking_status, b.status, b.payment_status, b.payment_method, b.paid_at,
             ISNULL(b.field_name, N'Sân #' + CAST(b.field_id AS NVARCHAR)) as fieldName,
             ISNULL(b.customer_name, N'Khách hàng #' + CAST(b.user_id AS NVARCHAR)) as username,
             b.customer_phone, b.branch_name, b.created_at
      FROM bookings b
      ORDER BY b.id DESC
    `);

    return list.map((b) => ({
      ...b,
      fieldName: b.fieldName || `Sân #${b.field_id}`,
      username: b.username || `user_${b.user_id}`,
      booking_date: b.booking_date,
      start_time: formatDbTime(b.start_time),
      end_time: formatDbTime(b.end_time),
      status: b.booking_status || b.status,
    }));
  }

  /**
   * Kiểm tra trạng thái thanh toán của đơn đặt (phục vụ Payment.jsx polling & VietQR Service)
   */
  async getPaymentTerms(bookingId: number, userId: number) {
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('Mã đơn đặt sân không hợp lệ');
    }
    const [booking] = await executeQuery(
      'SELECT booking_code, total_price, payment_status FROM bookings WHERE id = @id AND user_id = @userId',
      { id: { type: sql.Int, value: bookingId }, userId: { type: sql.Int, value: userId } },
    );
    if (!booking) throw new NotFoundException('Không tìm thấy đơn đặt sân');
    return { success: true, ...booking };
  }

  async getPaymentStatus(bookingId: number, userId: number) {
    await this.getPaymentTerms(bookingId, userId);
    const rows = await executeQuery(
      `
      SELECT id, booking_code, payment_status, booking_status, status,
             original_price, discount_amount, promo_code, promotion_id, total_price, paid_at,
             field_name, booking_date, start_time, end_time, time_slots, total_hours,
             is_price_locked, hold_token, lock_token, slot_breakdown,
             applied_voucher_code, applied_campaign_code, voucher_discount_amount,
             floor_clamped, bonus_perks_json
      FROM bookings
      WHERE id = @id
      `,
      { id: { type: sql.Int, value: bookingId } },
    );

    if (!rows.length) {
      throw new NotFoundException('Không tìm thấy thông tin đơn đặt sân');
    }

    let b = rows[0];

    // Nếu đơn chưa thanh toán, gọi nhanh sang Payment Service (REST) để kích hoạt kiểm tra SePay tức thì
    if (b.payment_status === 'pending_payment') {
      try {
        const paymentUrl = process.env.PAYMENT_SERVICE_URL || 'http://localhost:5003';
        const paymentCheck = await axios.get(`${paymentUrl}/api/payment/check/${bookingId}`, { timeout: 2500 });
        if (paymentCheck.data?.paid || paymentCheck.data?.status === 'paid') {
          await this.paymentEventConsumer.handlePaymentConfirmed({
            bookingId,
            bookingCode: b.booking_code,
            amount: Number(paymentCheck.data?.payment?.amount || b.total_price || 0),
            transactionId: paymentCheck.data?.payment?.transaction_code || undefined,
            paymentMethod: 'QR_BANKING',
          });

          const updated = await executeQuery(
            `
            SELECT id, booking_code, payment_status, booking_status, status,
                   original_price, discount_amount, promo_code, promotion_id, total_price, paid_at,
                   field_name, booking_date, start_time, end_time, time_slots, total_hours,
                   is_price_locked, hold_token, lock_token, slot_breakdown,
                   applied_voucher_code, applied_campaign_code, voucher_discount_amount,
                   floor_clamped, bonus_perks_json
            FROM bookings
            WHERE id = @id
            `,
            { id: { type: sql.Int, value: bookingId } },
          );
          if (updated.length) b = updated[0];
        }
      } catch {}
    }

    const items = await executeQuery(
      `
      SELECT id, start_time, end_time, slot_label, price
      FROM booking_items
      WHERE booking_id = @id
      ORDER BY start_time ASC
      `,
      { id: { type: sql.Int, value: bookingId } },
    );

    const parsedBreakdown = safeParseJson<any[]>(b.slot_breakdown, []);
    const parsedBonusPerks = safeParseJson<string[]>(b.bonus_perks_json, []);
    const breakdownByStart = new Map<string, any>();
    for (const entry of parsedBreakdown) {
      if (entry?.startTime) {
        breakdownByStart.set(normalizeHourStr(entry.startTime), entry);
      }
    }

    return {
      success: true,
      bookingId: b.id,
      booking_code: b.booking_code,
      booking_date: formatDbDate(b.booking_date),
      booking_status: b.booking_status,
      status: b.status,
      payment_status: b.payment_status,
      original_price: b.original_price ? Number(b.original_price) : Number(b.total_price),
      discount_amount: b.discount_amount ? Number(b.discount_amount) : 0,
      voucher_discount_amount: Number(b.voucher_discount_amount ?? b.discount_amount ?? 0),
      promo_code: b.promo_code || b.applied_voucher_code || null,
      applied_voucher_code: b.applied_voucher_code || b.promo_code || null,
      applied_campaign_code: b.applied_campaign_code || null,
      floor_clamped: Boolean(b.floor_clamped),
      bonus_perks_json: b.bonus_perks_json || null,
      bonusPerks: parsedBonusPerks,
      promotion_id: b.promotion_id || null,
      total_price: Number(b.total_price),
      is_price_locked: Boolean(b.is_price_locked),
      isPriceLocked: Boolean(b.is_price_locked),
      holdToken: b.hold_token || null,
      lockToken: b.lock_token || null,
      slotBreakdown: parsedBreakdown,
      paid_at: b.paid_at,
      time_slots: b.time_slots || null,
      total_hours: b.total_hours || items.length || 1,
      items: items.map((it: any) => {
        const st = formatDbTime(it.start_time);
        const et = formatDbTime(it.end_time);
        const meta = breakdownByStart.get(st);
        return {
          id: it.id,
          label: it.slot_label || `${st} - ${et}`,
          startTime: st,
          endTime: et,
          price: Number(it.price),
          basePrice: meta?.basePrice !== undefined ? Number(meta.basePrice) : Number(it.price),
          dynamicEffectivePrice:
            meta?.dynamicEffectivePrice !== undefined ? Number(meta.dynamicEffectivePrice) : Number(it.price),
          effectivePrice: Number(it.price),
          floorClamped: Boolean(meta?.floorClamped),
          voucherApplied: Boolean(meta?.voucherApplied),
          voucherDiscountAmount: Number(meta?.voucherDiscountAmount || 0),
          changePercent: meta?.changePercent !== undefined ? Number(meta.changePercent) : 0,
          isDynamicPrice: Boolean(meta?.isDynamicPrice),
          isPriceLocked: Boolean(meta?.isPriceLocked ?? b.is_price_locked),
        };
      }),
    };
  }

  /**
   * Áp dụng Mã giảm giá trực tiếp tại màn hình Thanh toán giao dịch (Payment.jsx)
   * Dùng chung cơ chế Dual-Layer Time Check + Per-Slot + 60% Anti-Double-Discount Floor Guardrail.
   */
  async applyPromotionToBooking(bookingId: number, code: string, userId: number) {
    await this.getPaymentTerms(bookingId, userId);
    const rows = await executeQuery(
      `
      SELECT id, field_id, booking_code, booking_date, start_time, end_time,
             promotion_id, promo_code, original_price, discount_amount, total_price,
             payment_status, slot_breakdown
      FROM bookings
      WHERE id = @id
      `,
      { id: { type: sql.Int, value: bookingId } },
    );

    if (!rows.length) {
      throw new NotFoundException('Không tìm thấy đơn đặt sân!');
    }

    const b = rows[0];
    if (b.payment_status === 'paid') {
      throw new BadRequestException('Đơn đặt sân này đã thanh toán thành công, không thể thay đổi mã giảm giá!');
    }

    const fieldId = Number(b.field_id);
    const bookingDate = formatDbDate(b.booking_date);
    const fieldInfo = (await this.catalogClient.getFieldById(fieldId)) || {
      id: fieldId,
      name: `Sân #${fieldId}`,
      type: 'Bóng Đá',
      price_per_hour: 180000,
    };

    const existingBreakdown = safeParseJson<any[]>(b.slot_breakdown, []);
    const bookingItems = await executeQuery(
      `SELECT id, start_time, end_time, slot_label, price FROM booking_items WHERE booking_id = @id ORDER BY start_time ASC`,
      { id: { type: sql.Int, value: bookingId } },
    );

    let slotsForEval: SlotPriceEntry[] = [];
    if (existingBreakdown.length > 0) {
      slotsForEval = existingBreakdown.map((s) => ({
        fieldId,
        fieldName: fieldInfo.name,
        branchId: s.branchId ?? fieldInfo.branch_id ?? null,
        bookingDate,
        startTime: normalizeHourStr(s.startTime),
        endTime: normalizeHourStr(s.endTime || computeNextHourStr(s.startTime)),
        label: s.label || `${normalizeHourStr(s.startTime)} - ${normalizeHourStr(s.endTime || computeNextHourStr(s.startTime))}`,
        basePrice: Number(s.basePrice || fieldInfo.price_per_hour || 180000),
        effectivePrice: Number(s.dynamicEffectivePrice ?? s.effectivePrice ?? s.basePrice ?? 180000),
        changePercent: Number(s.changePercent || 0),
        ruleCode: s.ruleCode || null,
        ruleName: s.ruleName || null,
        proposalCode: s.proposalCode || null,
        versionTag: s.versionTag || null,
        isDynamicPrice: Boolean(s.isDynamicPrice),
      }));
    } else if (bookingItems.length > 0) {
      slotsForEval = bookingItems.map((it: any) => {
        const st = formatDbTime(it.start_time);
        const et = formatDbTime(it.end_time);
        const basePrice = Number(fieldInfo.price_per_hour || it.price || 180000);
        const eff = Number(it.price || basePrice);
        return {
          fieldId,
          fieldName: fieldInfo.name,
          branchId: fieldInfo.branch_id ?? null,
          bookingDate,
          startTime: st,
          endTime: et,
          label: it.slot_label || `${st} - ${et}`,
          basePrice,
          effectivePrice: eff,
          changePercent: basePrice > 0 ? Number((((eff - basePrice) / basePrice) * 100).toFixed(2)) : 0,
          ruleCode: null,
          ruleName: null,
          proposalCode: null,
          versionTag: null,
          isDynamicPrice: eff !== basePrice,
        };
      });
    } else {
      const baseSubtotal =
        b.original_price && Number(b.original_price) > 0
          ? Number(b.original_price)
          : Number(b.total_price || 0) + Number(b.discount_amount || 0);
      const st = formatDbTime(b.start_time);
      const et = formatDbTime(b.end_time);
      slotsForEval = [
        {
          fieldId,
          fieldName: fieldInfo.name,
          branchId: fieldInfo.branch_id ?? null,
          bookingDate,
          startTime: st,
          endTime: et,
          label: `${st} - ${et}`,
          basePrice: Number(fieldInfo.price_per_hour || baseSubtotal),
          effectivePrice: baseSubtotal,
          changePercent: 0,
          ruleCode: null,
          ruleName: null,
          proposalCode: null,
          versionTag: null,
          isDynamicPrice: false,
        },
      ];
    }

    const evalRes = await this.concurrencyLockService.evaluateVoucherForSlots({
      voucherCode: code,
      date: bookingDate,
      fieldInfo,
      branchId: fieldInfo.branch_id,
      sportType: fieldInfo.type,
      slots: slotsForEval,
    });

    const finalPrice = Math.max(0, Number(evalRes.finalLockedAmount));
    const isZeroPaid = finalPrice <= 0 && Number(evalRes.voucherDiscountAmount || 0) > 0;
    const vipMergedApply = await this.maybeAppendVipEquipmentPerk(userId, evalRes.bonusPerks || []);
    const mergedApplyBonusPerks = vipMergedApply.perks;
    const mergedApplyBonusPerksJson = vipMergedApply.perksJson;

    if (isZeroPaid) {
      const creditClaim = await executeQuery(
        `
        UPDATE dbo.promotions
        SET used_count = ISNULL(used_count, 0) + 1,
            updated_at = GETDATE()
        OUTPUT INSERTED.id
        WHERE id = @promoId
          AND is_active = 1
          AND ISNULL(lifecycle_status, 'ACTIVE') = 'ACTIVE'
          AND (usage_limit IS NULL OR usage_limit <= 0 OR ISNULL(used_count, 0) < usage_limit)
        `,
        { promoId: { type: sql.Int, value: evalRes.promotionId } },
      );
      if (!creditClaim.length) {
        throw new ConflictException('Mã tín dụng đặt sân đã được sử dụng hoặc đã bị thu hồi!');
      }
    }

    await executeQuery(
      `
      UPDATE bookings SET
        promotion_id = @promoId,
        promo_code = @promoCode,
        applied_voucher_code = @appliedVoucherCode,
        applied_campaign_code = @appliedCampaignCode,
        original_price = @origPrice,
        discount_amount = @discountAmt,
        voucher_discount_amount = @discountAmt,
        floor_clamped = @floorClamped,
        bonus_perks_json = @bonusPerksJson,
        total_price = @finalPrice,
        slot_breakdown = @slotBreakdown,
        booking_status = CASE WHEN @isZeroPaid = 1 THEN N'Đã duyệt' ELSE booking_status END,
        status = CASE WHEN @isZeroPaid = 1 THEN 'confirmed' ELSE status END,
        payment_status = CASE WHEN @isZeroPaid = 1 THEN 'paid' ELSE payment_status END,
        payment_method = CASE WHEN @isZeroPaid = 1 THEN N'COURT_CREDIT' ELSE payment_method END,
        paid_at = CASE WHEN @isZeroPaid = 1 THEN GETDATE() ELSE paid_at END,
        promo_metrics_counted = CASE WHEN @isZeroPaid = 1 THEN 1 ELSE promo_metrics_counted END,
        updated_at = GETDATE()
      WHERE id = @id
      `,
      {
        id: { type: sql.Int, value: bookingId },
        promoId: { type: sql.Int, value: evalRes.promotionId },
        promoCode: { type: sql.NVarChar, value: evalRes.appliedVoucherCode },
        appliedVoucherCode: { type: sql.VarChar(64), value: evalRes.appliedVoucherCode },
        appliedCampaignCode: { type: sql.VarChar(64), value: evalRes.appliedCampaignCode },
        origPrice: { type: sql.Decimal(18, 2), value: evalRes.dynamicTotalPrice },
        discountAmt: { type: sql.Decimal(18, 2), value: evalRes.voucherDiscountAmount },
        floorClamped: { type: sql.Bit, value: evalRes.floorClamped ? 1 : 0 },
        bonusPerksJson: { type: sql.NVarChar(1000), value: mergedApplyBonusPerksJson },
        finalPrice: { type: sql.Decimal(18, 2), value: finalPrice },
        slotBreakdown: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(evalRes.slotBreakdown) },
        isZeroPaid: { type: sql.Bit, value: isZeroPaid ? 1 : 0 },
      },
    );

    let qrCheckinToken: string | null = null;
    if (isZeroPaid) {
      try {
        const qrRes: any = await this.checkInsService.generateCheckInToken(bookingId);
        qrCheckinToken = qrRes?.qrToken || qrRes?.qrCheckinToken || qrRes?.qr_checkin_token || null;
      } catch {
        // ignore
      }
    }

    this.courtStatusGateway.broadcastBookingUpdated({
      bookingId: b.id,
      bookingCode: b.booking_code,
      userId,
      fieldId,
      date: bookingDate,
      startTime: formatDbTime(b.start_time),
      endTime: formatDbTime(b.end_time),
      totalPrice: finalPrice,
      bookingStatus: isZeroPaid ? 'Đã duyệt' : 'Chờ thanh toán',
      status: isZeroPaid ? 'confirmed' : 'pending',
      paymentStatus: isZeroPaid ? 'paid' : 'pending_payment',
      action: 'apply_promotion',
    });

    if (isZeroPaid) {
      this.courtStatusGateway.broadcastPaymentConfirmed({
        bookingId: b.id,
        bookingCode: b.booking_code,
        userId,
        fieldId,
        date: bookingDate,
        startTime: formatDbTime(b.start_time),
        endTime: formatDbTime(b.end_time),
        paidAmount: finalPrice,
        paymentMethod: 'COURT_CREDIT',
      });
    }

    return {
      success: true,
      paid: isZeroPaid,
      qrCheckinToken,
      bookingId: b.id,
      bookingCode: b.booking_code,
      promotionId: evalRes.promotionId,
      promoCode: evalRes.appliedVoucherCode,
      appliedVoucherCode: evalRes.appliedVoucherCode,
      appliedCampaignCode: evalRes.appliedCampaignCode,
      discountMode: evalRes.discountMode || 'PERCENTAGE',
      discount_mode: evalRes.discount_mode || 'PERCENTAGE',
      fixedDiscountAmount: evalRes.fixedDiscountAmount ?? null,
      description:
        evalRes.discountMode === 'COURT_CREDIT'
          ? `Mã Tín Dụng Đặt Sân (-${Number(evalRes.voucherDiscountAmount || 0).toLocaleString('vi-VN')}đ)`
          : evalRes.campaignTitle || `Giảm ${evalRes.discountPercent}%`,
      discountPercentage: evalRes.discountPercent,
      originalPrice: evalRes.dynamicTotalPrice,
      discountAmount: evalRes.voucherDiscountAmount,
      voucherDiscountAmount: evalRes.voucherDiscountAmount,
      floorClamped: evalRes.floorClamped,
      bonusPerks: mergedApplyBonusPerks,
      finalPrice,
      slotBreakdown: evalRes.slotBreakdown,
      message:
        evalRes.discountMode === 'COURT_CREDIT'
          ? `Áp dụng thành công Mã Tín Dụng Đặt Sân ${evalRes.appliedVoucherCode}! Khấu trừ ${evalRes.voucherDiscountAmount.toLocaleString('vi-VN')}đ`
          : `Áp dụng thành công mã ${evalRes.appliedVoucherCode} (-${evalRes.discountPercent}%)! Giảm ${evalRes.voucherDiscountAmount.toLocaleString('vi-VN')}đ`,
    };
  }

  /**
   * Gỡ Mã giảm giá khỏi đơn đang chờ thanh toán (Payment.jsx)
   */
  async removePromotionFromBooking(bookingId: number, userId: number) {
    await this.getPaymentTerms(bookingId, userId);
    const rows = await executeQuery(
      `
      SELECT id, booking_code, promotion_id, promo_code, original_price, discount_amount,
             total_price, payment_status, promo_metrics_counted
      FROM bookings
      WHERE id = @id
      `,
      { id: { type: sql.Int, value: bookingId } },
    );

    if (!rows.length) {
      throw new NotFoundException('Không tìm thấy đơn đặt sân!');
    }

    const b = rows[0];
    if (b.payment_status === 'paid') {
      throw new BadRequestException('Đơn đặt sân đã thanh toán, không thể gỡ mã giảm giá!');
    }

    const baseSubtotal =
      b.original_price && Number(b.original_price) > 0
        ? Number(b.original_price)
        : Number(b.total_price || 0) + Number(b.discount_amount || 0);

    if (b.promotion_id && b.promo_metrics_counted) {
      await this.promotionsService.decrementUsage(Number(b.promotion_id));
    }

    const vipRemaining = await this.maybeAppendVipEquipmentPerk(userId, []);

    await executeQuery(
      `
      UPDATE bookings SET
        promotion_id = NULL,
        promo_code = NULL,
        applied_voucher_code = NULL,
        applied_campaign_code = NULL,
        original_price = @origPrice,
        discount_amount = 0,
        voucher_discount_amount = 0,
        floor_clamped = 0,
        bonus_perks_json = @bonusPerksJson,
        total_price = @origPrice,
        updated_at = GETDATE()
      WHERE id = @id
      `,
      {
        id: { type: sql.Int, value: bookingId },
        origPrice: { type: sql.Decimal(18, 2), value: baseSubtotal },
        bonusPerksJson: { type: sql.NVarChar(1000), value: vipRemaining.perksJson },
      },
    );

    this.courtStatusGateway.broadcastBookingUpdated({
      bookingId: b.id,
      bookingCode: b.booking_code,
      userId,
      totalPrice: baseSubtotal,
      bookingStatus: 'Chờ thanh toán',
      status: 'pending',
      paymentStatus: b.payment_status || 'pending_payment',
      action: 'remove_promotion',
    });

    return {
      success: true,
      bookingId: b.id,
      bookingCode: b.booking_code,
      originalPrice: baseSubtotal,
      discountAmount: 0,
      finalPrice: baseSubtotal,
      message: 'Đã gỡ mã giảm giá và khôi phục số tiền thanh toán gốc.',
    };
  }

  /**
   * Duyệt đơn đặt sân (Admin)
   */
  async approveBooking(id: number) {
    const updated = await executeQuery(
      `
      UPDATE bookings SET
        booking_status = N'Đã duyệt',
        status = 'confirmed',
        payment_status = 'paid',
        paid_at = ISNULL(paid_at, GETDATE()),
        updated_at = GETDATE()
      OUTPUT INSERTED.id, INSERTED.user_id, INSERTED.field_id, INSERTED.booking_date,
             INSERTED.start_time, INSERTED.end_time, INSERTED.field_name, INSERTED.branch_name,
             INSERTED.total_price, INSERTED.booking_code, DELETED.payment_status AS prev_payment_status
      WHERE id = @id
      `,
      { id: { type: sql.Int, value: id } },
    );

    if (updated.length > 0) {
      const row = updated[0];
      const uid = Number(row.user_id || 0) || null;
      const dateStr = formatDbDate(row.booking_date);
      const startStr = formatDbTime(row.start_time);
      const endStr = formatDbTime(row.end_time);

      try {
        await this.checkInsService.generateCheckInToken(Number(row.id));
      } catch (qrErr: any) {
        this.logger.warn(`[ApproveBooking] Sinh QR cho đơn #${row.id} cảnh báo: ${qrErr.message}`);
      }

      if (String(row.prev_payment_status || '').toLowerCase() !== 'paid') {
        await this.paymentEventConsumer.triggerBookingPaidPostActions({
          bookingId: Number(row.id),
          userId: Number(row.user_id || 0),
          paidAmount: Number(row.total_price || 0),
          bookingCode: row.booking_code || null,
        });

        this.courtStatusGateway.broadcastPaymentConfirmed({
          bookingId: Number(row.id),
          bookingCode: row.booking_code,
          userId: uid,
          fieldId: Number(row.field_id),
          fieldName: row.field_name || null,
          date: dateStr,
          startTime: startStr,
          endTime: endStr,
          paidAmount: Number(row.total_price || 0),
          paymentMethod: 'ADMIN_APPROVED',
        });
      }

      this.courtStatusGateway.broadcastBookingUpdated({
        bookingId: Number(row.id),
        bookingCode: row.booking_code,
        userId: uid,
        fieldId: Number(row.field_id),
        fieldName: row.field_name || null,
        branchName: row.branch_name || null,
        date: dateStr,
        startTime: startStr,
        endTime: endStr,
        totalPrice: Number(row.total_price || 0),
        bookingStatus: 'Đã duyệt',
        status: 'confirmed',
        paymentStatus: 'paid',
        action: 'approved',
      });
    }

    await this.rabbitMQService.publish('booking.approved', { bookingId: id });
    return { success: true, message: 'Duyệt đơn đặt sân thành công!' };
  }

  /**
   * Hủy đơn đặt sân (Admin hoặc Khách hủy ở trang Payment)
   */
  async cancelBooking(id: number, customerId?: number) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new BadRequestException('Mã đơn đặt sân không hợp lệ');
    const customerCancellation = customerId !== undefined;
    const rows = await executeQuery(`
      UPDATE bookings SET
        booking_status = N'Đã huỷ',
        status = 'cancelled',
        payment_status = 'cancelled',
        updated_at = GETDATE()
      OUTPUT DELETED.user_id, DELETED.booking_code, DELETED.field_id, DELETED.promotion_id, DELETED.payment_status, DELETED.promo_metrics_counted,
             DELETED.booking_date, DELETED.start_time, DELETED.end_time, DELETED.hold_token, DELETED.lock_token
      WHERE id = @id
        AND (@customerId IS NULL OR (user_id = @customerId AND payment_status = 'pending_payment'))
      `,
      {
        id: { type: sql.Int, value: id },
        customerId: { type: sql.Int, value: customerId ?? null },
      },
    );
    if (customerCancellation && !rows.length) {
      const booking = await this.getPaymentTerms(id, customerId);
      if (booking.payment_status === 'cancelled') return { success: true, message: 'Đơn đã hủy.' };
      throw new ConflictException('Chỉ có thể hủy đơn đang chờ thanh toán.');
    }

    if (rows.length > 0) {
      const b = rows[0];
      if (b.promotion_id && b.promo_metrics_counted && b.payment_status !== 'paid') {
        await this.promotionsService.decrementUsage(Number(b.promotion_id));
      }
      const dateStr = formatDbDate(b.booking_date);
      const startStr = formatDbTime(b.start_time);
      const endStr = formatDbTime(b.end_time);

      // Giải phóng hold đính kèm nếu còn đang holding
      if (b.hold_token || b.lock_token) {
        await executeQuery(
          `
          UPDATE booking_holds SET status = 'released'
          WHERE status = 'holding'
            AND (
              (@holdToken IS NOT NULL AND (hold_token = @holdToken OR hold_token LIKE @holdTokenPrefix))
              OR (@lockToken IS NOT NULL AND lock_token = @lockToken)
            )
          `,
          {
            holdToken: { type: sql.NVarChar, value: b.hold_token || null },
            holdTokenPrefix: { type: sql.NVarChar, value: b.hold_token ? `${b.hold_token}#%` : null },
            lockToken: { type: sql.NVarChar, value: b.lock_token || null },
          },
        );
      }

      const items = await executeQuery(`SELECT start_time, end_time FROM booking_items WHERE booking_id = @id`, {
        id: { type: sql.Int, value: id },
      });

      if (items.length > 0) {
        for (const it of items) {
          this.courtStatusGateway.broadcastSlotReleased({
            fieldId: b.field_id,
            date: dateStr,
            startTime: formatDbTime(it.start_time),
            endTime: formatDbTime(it.end_time),
          });
        }
      } else {
        this.courtStatusGateway.broadcastSlotReleased({
          fieldId: b.field_id,
          date: dateStr,
          startTime: startStr,
          endTime: endStr,
        });
      }

      this.courtStatusGateway.broadcastBookingCancelled({
        bookingId: id,
        bookingCode: b.booking_code,
        userId: Number(b.user_id || 0) || null,
        fieldId: Number(b.field_id),
        date: dateStr,
        startTime: startStr,
        endTime: endStr,
      });
    }

    await this.rabbitMQService.publish('booking.cancelled', { bookingId: id });
    return { success: true, message: 'Đã hủy đơn đặt sân thành công!' };
  }

  /**
   * Xóa vĩnh viễn đơn đặt sân (Admin)
   */
  async deleteBooking(id: number) {
    const existingRows = await executeQuery(
      `SELECT id, user_id, booking_code, field_id, booking_date, start_time, end_time, hold_token, lock_token
       FROM bookings WHERE id = @id`,
      { id: { type: sql.Int, value: id } },
    );
    const items = await executeQuery(`SELECT start_time, end_time FROM booking_items WHERE booking_id = @id`, {
      id: { type: sql.Int, value: id },
    });

    await executeQuery('DELETE FROM bookings WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });

    if (existingRows.length > 0) {
      const b = existingRows[0];
      const dateStr = formatDbDate(b.booking_date);
      const startStr = formatDbTime(b.start_time);
      const endStr = formatDbTime(b.end_time);

      if (items.length > 0) {
        for (const it of items) {
          this.courtStatusGateway.broadcastSlotReleased({
            fieldId: Number(b.field_id),
            date: dateStr,
            startTime: formatDbTime(it.start_time),
            endTime: formatDbTime(it.end_time),
          });
        }
      } else {
        this.courtStatusGateway.broadcastSlotReleased({
          fieldId: Number(b.field_id),
          date: dateStr,
          startTime: startStr,
          endTime: endStr,
        });
      }

      this.courtStatusGateway.broadcastBookingCancelled({
        bookingId: id,
        bookingCode: b.booking_code,
        userId: Number(b.user_id || 0) || null,
        fieldId: Number(b.field_id),
        date: dateStr,
        startTime: startStr,
        endTime: endStr,
        deleted: true,
      });
    }

    return { success: true, message: 'Đã xóa đơn đặt sân thành công!' };
  }

  // --- INTERNAL APIS CHO TRỢ LÝ AI (4-ai-service) ---

  /**
   * AI Tool: Tra cứu lịch trống & giá thực tế từng khung giờ của sân theo ngày
   */
  async getAvailabilityForAI(fieldId: number, date: string) {
    const booked = await this.getBookedSlots(fieldId, date);
    const availableHours = STANDARD_SLOT_HOURS.filter((h) => !booked.bookedSlots.includes(h));

    return {
      success: true,
      fieldId,
      fieldName: booked.fieldName,
      date: booked.date,
      pricePerHour: booked.basePrice,
      basePrice: booked.basePrice,
      hasDynamicPricing: booked.hasDynamicPricing,
      slotPrices: booked.slotPrices,
      slotPriceMap: booked.slotPriceMap,
      totalSlots: STANDARD_SLOT_HOURS.length,
      availableSlotsCount: availableHours.length,
      availableHours,
      bookedHours: booked.bookedSlots,
    };
  }

  /**
   * AI Tool: Giữ chỗ theo yêu cầu người dùng
   */
  quoteRange(fieldId: number, date: string, startTime: string, endTime: string, voucherCode?: string) {
    return this.concurrencyLockService.quoteRange(fieldId, date, startTime, endTime, voucherCode);
  }

  async createHoldForAI(userId: number, body: any, proof?: string) {
    const res = await this.concurrencyLockService.acquireChatHold(userId, body, proof);
    if (res && body?.fieldId && body?.date) {
      const dateStr = String(body.date).slice(0, 10);
      const fieldId = Number(body.fieldId);
      const expiresAt = res.expiresAt || new Date(Date.now() + 10 * 60 * 1000).toISOString();
      if (Array.isArray(res.slotBreakdown) && res.slotBreakdown.length > 0) {
        for (const s of res.slotBreakdown) {
          this.courtStatusGateway.broadcastSlotHold({
            fieldId,
            date: dateStr,
            startTime: s.startTime,
            endTime: s.endTime,
            expiresAt,
          });
        }
      } else if (body.startTime && body.endTime) {
        this.courtStatusGateway.broadcastSlotHold({
          fieldId,
          date: dateStr,
          startTime: String(body.startTime).slice(0, 5),
          endTime: String(body.endTime).slice(0, 5),
          expiresAt,
        });
      }
    }
    return res;
  }

  async checkoutChatHold(userId: number, holdToken: string) {
    if (!/^HOLD_AI_[A-F0-9]{32}$/.test(holdToken)) throw new BadRequestException('Mã giữ chỗ không hợp lệ');
    const findBooking = async () => {
      const rows = await executeQuery(
        'SELECT TOP 1 id, booking_code, total_price, payment_status FROM bookings WHERE user_id = @userId AND hold_token = @holdToken',
        {
          userId: { type: sql.Int, value: userId },
          holdToken: { type: sql.NVarChar, value: holdToken },
        },
      );
      if (rows[0] && ['cancelled', 'expired'].includes(rows[0].payment_status)) {
        throw new GoneException('Đơn đặt sân đã hết hiệu lực');
      }
      return rows[0] ? {
        success: true, bookingId: rows[0].id, bookingCode: rows[0].booking_code,
        finalPrice: Number(rows[0].total_price), paymentPath: '/payment',
      } : null;
    };
    const existing = await findBooking();
    if (existing) return existing;
    const held = await this.concurrencyLockService.verifyHoldSnapshot(holdToken);
    if (!held.valid || held.status !== 'holding') {
      const replay = await findBooking();
      if (replay) return replay;
      throw new GoneException('Giữ chỗ đã hết hiệu lực');
    }
    if (Number(held.userId) !== userId) throw new ForbiddenException('Giữ chỗ không thuộc tài khoản');
    try {
      const booking = await this.confirmBooking({ userId, holdToken }, true);
      if (booking.success) return { ...booking, paymentPath: '/payment' };
      return (await findBooking()) ?? booking;
    } catch (error) {
      const replay = await findBooking();
      if (replay) return replay;
      throw error;
    }
  }

  /**
   * AI Tool: Lấy chi tiết đơn đặt sân
   */
  async getBookingDetailInternal(bookingId: number) {
    const list = await executeQuery('SELECT * FROM bookings WHERE id = @id', {
      id: { type: sql.Int, value: bookingId },
    });
    if (!list.length) throw new NotFoundException('Không tìm thấy đơn đặt sân');
    return { success: true, data: list[0] };
  }

  /**
   * API Nội bộ: Đồng bộ bảng giá động đã được Admin phê duyệt vào dbo.ActiveSlotPrices
   * POST /api/bookings/internal/slot-prices/sync (và alias POST /api/internal/bookings/sync-dynamic-prices)
   * - Chấp nhận cả camelCase và snake_case
   * - Kiểm định nghiêm ngặt Guardrails [basePrice * 0.60 - 1, basePrice * 1.10 + 1] (reject 400 nếu vi phạm)
   * - Chạy MSSQL Transaction + MERGE/UPSERT vào dbo.ActiveSlotPrices với is_active = 1
   * - Phát Socket.io 'pricing:updated' (và 'dynamic_prices_updated')
   * - Tuyệt đối không sửa đổi booking_holds hoặc pricing_locks đang hoạt động
   */
  async syncSlotPrices(body: any) {
    const rawItems = Array.isArray(body?.items) ? body.items : [];
    if (rawItems.length === 0) {
      throw new BadRequestException('Danh sách khung giờ đồng bộ giá (items) không được trống!');
    }

    const proposalCode = String(
      body?.proposalCode ?? body?.proposal_code ?? body?.proposalId ?? body?.proposal_id ?? `PROP_${Date.now()}`,
    ).slice(0, 64);

    const rawVersion =
      body?.versionTag ?? body?.version_tag ?? body?.proposalVersion ?? body?.proposal_version ?? 'v1';
    const versionTag = String(
      typeof rawVersion === 'number' || /^\d+$/.test(String(rawVersion)) ? `v${rawVersion}` : rawVersion,
    ).slice(0, 20);

    const approvedBy = String(body?.approvedBy ?? body?.approved_by ?? 'Admin').slice(0, 100);
    const topBookingDate = body?.bookingDate ?? body?.booking_date ?? body?.targetDate ?? body?.target_date ?? null;
    const topBranchIdRaw = body?.branchId ?? body?.branch_id ?? null;
    const topBranchId =
      topBranchIdRaw !== null && topBranchIdRaw !== undefined && Number.isFinite(Number(topBranchIdRaw))
        ? Number(topBranchIdRaw)
        : null;

    // HARD GUARDRAILS: Tuyệt đối cố định biên độ [60%, 110%], không cho phép mọi tham số nới trần vượt 110% hoặc dưới 60%
    const HARD_MIN_GUARDRAIL_PCT = 60;
    const HARD_MAX_GUARDRAIL_PCT = 110;

    // Xóa cache và lấy danh mục sân tươi mới nhất từ Catalog Service (Port 5001)
    this.catalogClient.clearCache();
    const catalogFields = await this.catalogClient.getAllFields();
    const fieldById = new Map<number, FieldInfo>();
    for (const f of catalogFields) {
      fieldById.set(Number(f.id), f);
    }

    const todayStr = getLocalTodayDateStr();

    interface NormalizedSyncItem {
      fieldId: number;
      branchId: number | null;
      bookingDate: string;
      startTime: string;
      endTime: string;
      basePrice: number;
      effectivePrice: number;
      changePercent: number;
      minGuardrailPct: number;
      maxGuardrailPct: number;
      ruleCode: string | null;
      ruleName: string | null;
    }

    const normalizedItems: NormalizedSyncItem[] = [];

    for (let i = 0; i < rawItems.length; i++) {
      const item = rawItems[i];
      const fieldId = Number(item?.fieldId ?? item?.field_id);
      if (!Number.isFinite(fieldId) || fieldId <= 0) {
        throw new BadRequestException(`Item #${i}: fieldId không hợp lệ.`);
      }

      const catalogField = fieldById.get(fieldId);
      const itemBranchRaw = item?.branchId ?? item?.branch_id ?? topBranchId ?? catalogField?.branch_id ?? null;
      const branchId =
        itemBranchRaw !== null && itemBranchRaw !== undefined && Number.isFinite(Number(itemBranchRaw))
          ? Number(itemBranchRaw)
          : null;

      const rawDate =
        item?.bookingDate ?? item?.booking_date ?? item?.slotDate ?? item?.slot_date ?? topBookingDate ?? todayStr;
      const bookingDate = String(rawDate).slice(0, 10);

      const rawStart =
        item?.startTime ?? item?.start_time ?? item?.slotHour ?? item?.slot_hour ?? item?.time_slot ?? item?.timeSlot;
      const startTime = normalizeHourStr(rawStart);
      if (!startTime || !startTime.includes(':')) {
        throw new BadRequestException(`Item #${i} (fieldId=${fieldId}): startTime không hợp lệ.`);
      }

      const rawEnd = item?.endTime ?? item?.end_time;
      let endTime = rawEnd ? normalizeHourStr(rawEnd) : '';
      if (!endTime && typeof rawStart === 'string' && rawStart.includes('-')) {
        endTime = normalizeHourStr(rawStart.split('-')[1]);
      }
      if (!endTime) {
        endTime = computeNextHourStr(startTime);
      }

      const basePrice = Number(item?.basePrice ?? item?.base_price ?? catalogField?.price_per_hour);
      const effectivePrice = Number(
        item?.effectivePrice ??
          item?.effective_price ??
          item?.appliedPrice ??
          item?.applied_price ??
          item?.proposed_price ??
          item?.proposedPrice,
      );

      if (!Number.isFinite(basePrice) || basePrice <= 0) {
        throw new BadRequestException(`Item #${i} (fieldId=${fieldId}, ${startTime}): basePrice phải lớn hơn 0.`);
      }
      if (!Number.isFinite(effectivePrice) || effectivePrice <= 0) {
        throw new BadRequestException(
          `Item #${i} (fieldId=${fieldId}, ${startTime}): effectivePrice phải lớn hơn 0.`,
        );
      }

      // Kiểm định HARD Guardrails nghiêm ngặt [60%, 110%] cho MỌI khung giờ (bỏ qua mọi tham số nới trần/sàn)
      const minAllowed = basePrice * 0.6 - 1;
      const maxAllowed = basePrice * 1.1 + 1;
      if (effectivePrice < minAllowed || effectivePrice > maxAllowed) {
        throw new BadRequestException(
          `Vi phạm rào chắn định giá cứng (Hard Guardrails ${HARD_MIN_GUARDRAIL_PCT}%–${HARD_MAX_GUARDRAIL_PCT}%) tại sân #${fieldId} khung ${startTime}: ` +
            `effectivePrice=${effectivePrice} nằm ngoài biên độ [${Math.round(basePrice * 0.6)}, ${Math.round(basePrice * 1.1)}] (basePrice=${basePrice}).`,
        );
      }

      const rawChangePct = item?.changePercent ?? item?.change_percent;
      const changePercent =
        rawChangePct !== undefined && rawChangePct !== null && Number.isFinite(Number(rawChangePct))
          ? Number(Number(rawChangePct).toFixed(2))
          : Number((((effectivePrice - basePrice) / basePrice) * 100).toFixed(2));

      const ruleCodeRaw = item?.ruleCode ?? item?.rule_code ?? item?.ruleId ?? item?.rule_id ?? null;
      const ruleNameRaw = item?.ruleName ?? item?.rule_name ?? null;

      normalizedItems.push({
        fieldId,
        branchId,
        bookingDate,
        startTime,
        endTime,
        basePrice,
        effectivePrice,
        changePercent,
        minGuardrailPct: HARD_MIN_GUARDRAIL_PCT,
        maxGuardrailPct: HARD_MAX_GUARDRAIL_PCT,
        ruleCode: ruleCodeRaw ? String(ruleCodeRaw).slice(0, 50) : null,
        ruleName: ruleNameRaw ? String(ruleNameRaw).slice(0, 120) : null,
      });
    }

    // Chạy Transaction MSSQL với MERGE/UPSERT vào dbo.ActiveSlotPrices
    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      for (const item of normalizedItems) {
        const req = new sql.Request(transaction);
        req.input('fieldId', sql.Int, item.fieldId);
        req.input('branchId', sql.Int, item.branchId);
        req.input('bookingDate', sql.Date, item.bookingDate);
        req.input('startTime', sql.VarChar(10), item.startTime);
        req.input('endTime', sql.VarChar(10), item.endTime);
        req.input('basePrice', sql.Decimal(18, 2), item.basePrice);
        req.input('effectivePrice', sql.Decimal(18, 2), item.effectivePrice);
        req.input('changePercent', sql.Decimal(6, 2), item.changePercent);
        req.input('minGuardrailPct', sql.Decimal(6, 2), item.minGuardrailPct);
        req.input('maxGuardrailPct', sql.Decimal(6, 2), item.maxGuardrailPct);
        req.input('ruleCode', sql.NVarChar(50), item.ruleCode);
        req.input('ruleName', sql.NVarChar(120), item.ruleName);
        req.input('proposalCode', sql.VarChar(64), proposalCode);
        req.input('versionTag', sql.VarChar(20), versionTag);
        req.input('approvedBy', sql.NVarChar(100), approvedBy);

        await req.query(`
          MERGE dbo.ActiveSlotPrices WITH (HOLDLOCK) AS target
          USING (
            SELECT @fieldId AS field_id, @bookingDate AS booking_date, @startTime AS start_time
          ) AS source
          ON (
            target.field_id = source.field_id
            AND target.booking_date = source.booking_date
            AND target.start_time = source.start_time
          )
          WHEN MATCHED THEN
            UPDATE SET
              branch_id = @branchId,
              end_time = @endTime,
              base_price = @basePrice,
              effective_price = @effectivePrice,
              change_percent = @changePercent,
              min_guardrail_pct = @minGuardrailPct,
              max_guardrail_pct = @maxGuardrailPct,
              rule_code = @ruleCode,
              rule_name = @ruleName,
              proposal_code = @proposalCode,
              version_tag = @versionTag,
              approved_by = @approvedBy,
              approved_at = GETDATE(),
              is_active = 1
          WHEN NOT MATCHED THEN
            INSERT (
              field_id, branch_id, booking_date, start_time, end_time,
              base_price, effective_price, change_percent, min_guardrail_pct, max_guardrail_pct,
              rule_code, rule_name, proposal_code, version_tag, approved_by, approved_at, is_active
            )
            VALUES (
              @fieldId, @branchId, @bookingDate, @startTime, @endTime,
              @basePrice, @effectivePrice, @changePercent, @minGuardrailPct, @maxGuardrailPct,
              @ruleCode, @ruleName, @proposalCode, @versionTag, @approvedBy, GETDATE(), 1
            );
        `);
      }

      await transaction.commit();
    } catch (err: any) {
      try {
        await transaction.rollback();
      } catch {}
      this.logger.error(`[SyncSlotPrices] Lỗi giao dịch MERGE ActiveSlotPrices: ${err.message}`);
      throw err;
    }

    // Đếm số phiên đang giữ chỗ/khóa giá được bảo lưu nguyên vẹn (In-flight Hold Protection)
    let protectedLocksCount = 0;
    try {
      const lockCountRows = await executeQuery(
        `
        SELECT
          (SELECT COUNT(*) FROM pricing_locks WHERE expires_at > GETDATE()) +
          (SELECT COUNT(*) FROM booking_holds WHERE status = 'holding' AND expires_at > GETDATE()) AS cnt
        `,
      );
      protectedLocksCount = Number(lockCountRows[0]?.cnt || 0);
    } catch {
      protectedLocksCount = 0;
    }

    const syncedAt = new Date().toISOString();
    const fieldIds = Array.from(new Set(normalizedItems.map((i) => i.fieldId)));
    const uniqueBranchIds = Array.from(
      new Set(normalizedItems.map((i) => i.branchId).filter((b): b is number => b !== null)),
    );
    const resolvedBranchId = topBranchId ?? (uniqueBranchIds.length === 1 ? uniqueBranchIds[0] : null);
    const resolvedBookingDate = topBookingDate
      ? String(topBookingDate).slice(0, 10)
      : normalizedItems[0]?.bookingDate || todayStr;

    // Phát Socket.io 'pricing:updated' và alias 'dynamic_prices_updated'
    try {
      this.courtStatusGateway.broadcastPricingUpdated({
        branchId: resolvedBranchId,
        fieldIds,
        bookingDate: resolvedBookingDate,
        proposalCode,
        versionTag,
        updatedCount: normalizedItems.length,
        action: 'sync',
        timestamp: syncedAt,
        approvedBy,
        items: normalizedItems.map((it) => ({
          fieldId: it.fieldId,
          slotDate: it.bookingDate,
          slotHour: it.startTime,
          appliedPrice: it.effectivePrice,
          ruleId: it.ruleCode || undefined,
        })),
      });
    } catch (err: any) {
      this.logger.warn(`Socket.io broadcast pricing:updated warning: ${err.message}`);
    }

    return {
      success: true,
      syncedSlotsCount: normalizedItems.length,
      updatedCount: normalizedItems.length,
      proposalCode,
      proposalId: proposalCode,
      versionTag,
      bookingDate: resolvedBookingDate,
      branchId: resolvedBranchId,
      fieldIds,
      protectedLocksCount,
      socketBroadcasted: true,
      syncedAt,
      message: `Đã đồng bộ thành công ${normalizedItems.length} khung giờ vào ActiveSlotPrices (bảo toàn ${protectedLocksCount} phiên đang giữ chỗ/khóa giá).`,
    };
  }

  /**
   * Alias tương thích ngược cho syncSlotPrices
   */
  async syncDynamicPrices(body: any) {
    return this.syncSlotPrices(body);
  }

  /**
   * API Nội bộ: Thu hồi bảng giá động AI (set is_active = 0 trong dbo.ActiveSlotPrices)
   * POST /api/bookings/internal/slot-prices/revoke
   */
  async revokeSlotPrices(body: any) {
    const proposalCode = body?.proposalCode ?? body?.proposal_code ?? body?.proposalId ?? body?.proposal_id ?? null;
    const rawBranchId = body?.branchId ?? body?.branch_id ?? null;
    const branchId =
      rawBranchId !== null && rawBranchId !== undefined && rawBranchId !== '' && Number.isFinite(Number(rawBranchId))
        ? Number(rawBranchId)
        : null;
    const rawFieldId = body?.fieldId ?? body?.field_id ?? null;
    const fieldId =
      rawFieldId !== null && rawFieldId !== undefined && rawFieldId !== '' && Number.isFinite(Number(rawFieldId))
        ? Number(rawFieldId)
        : null;
    const rawBookingDate = body?.bookingDate ?? body?.booking_date ?? body?.targetDate ?? body?.target_date ?? body?.date ?? null;
    const bookingDate = rawBookingDate ? String(rawBookingDate).slice(0, 10) : null;
    const revokedBy = String(body?.revokedBy ?? body?.revoked_by ?? 'Admin').slice(0, 100);

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    let revokedRows: any[] = [];
    try {
      const req = new sql.Request(transaction);
      const conditions: string[] = ['is_active = 1'];

      if (proposalCode) {
        conditions.push('proposal_code = @proposalCode');
        req.input('proposalCode', sql.VarChar(64), String(proposalCode).slice(0, 64));
      }
      if (branchId !== null) {
        conditions.push('branch_id = @branchId');
        req.input('branchId', sql.Int, branchId);
      }
      if (fieldId !== null) {
        conditions.push('field_id = @fieldId');
        req.input('fieldId', sql.Int, fieldId);
      }
      if (bookingDate) {
        conditions.push('booking_date = @bookingDate');
        req.input('bookingDate', sql.Date, bookingDate);
      }

      const result = await req.query(`
        UPDATE dbo.ActiveSlotPrices
        SET is_active = 0
        OUTPUT DELETED.field_id, DELETED.branch_id, DELETED.booking_date, DELETED.proposal_code
        WHERE ${conditions.join(' AND ')}
      `);

      revokedRows = result.recordset || [];
      await transaction.commit();
    } catch (err: any) {
      try {
        await transaction.rollback();
      } catch {}
      this.logger.error(`[RevokeSlotPrices] Lỗi giao dịch thu hồi ActiveSlotPrices: ${err.message}`);
      throw err;
    }

    const revokedCount = revokedRows.length;
    const fieldIds = Array.from(new Set(revokedRows.map((r) => Number(r.field_id))));
    const uniqueBranchIds = Array.from(
      new Set(
        revokedRows
          .map((r) => (r.branch_id !== null && r.branch_id !== undefined ? Number(r.branch_id) : null))
          .filter((b): b is number => b !== null),
      ),
    );
    const resolvedBranchId = branchId ?? (uniqueBranchIds.length === 1 ? uniqueBranchIds[0] : null);
    const resolvedBookingDate =
      bookingDate || (revokedRows[0]?.booking_date ? formatDbDate(revokedRows[0].booking_date) : null);
    const timestamp = new Date().toISOString();

    try {
      this.courtStatusGateway.broadcastPricingUpdated({
        branchId: resolvedBranchId,
        fieldIds,
        bookingDate: resolvedBookingDate,
        proposalCode: proposalCode ? String(proposalCode) : null,
        versionTag: 'revoked',
        updatedCount: revokedCount,
        action: 'revoke',
        timestamp,
        approvedBy: revokedBy,
      });
    } catch (err: any) {
      this.logger.warn(`Socket.io broadcast revoke pricing:updated warning: ${err.message}`);
    }

    return {
      success: true,
      revokedCount,
      proposalCode: proposalCode ? String(proposalCode) : null,
      branchId: resolvedBranchId,
      fieldIds,
      bookingDate: resolvedBookingDate,
      revokedBy,
      timestamp,
      message: `Đã thu hồi ${revokedCount} khung giờ giá động và khôi phục về giá niêm yết gốc.`,
    };
  }

  /**
   * Tra cứu bảng giá động đang áp dụng hiện hành từ dbo.ActiveSlotPrices
   */
  async getDynamicPrices(fieldId?: number, date?: string) {
    try {
      const params: Record<string, { type: sql.ISqlType; value: any }> = {};
      let where = 'is_active = 1';
      if (fieldId) {
        where += ' AND field_id = @fieldId';
        params.fieldId = { type: sql.Int, value: fieldId };
      }
      if (date) {
        where += ' AND booking_date = @bookingDate';
        params.bookingDate = { type: sql.Date, value: date };
      }
      const rows = await executeQuery(
        `SELECT TOP 500 * FROM dbo.ActiveSlotPrices WHERE ${where} ORDER BY approved_at DESC`,
        params,
      );
      return { success: true, count: rows.length, items: rows };
    } catch {
      return { success: true, count: 0, items: [] };
    }
  }
}
