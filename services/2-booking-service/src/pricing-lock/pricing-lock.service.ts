import { Injectable, BadRequestException } from '@nestjs/common';
import { executeQuery, sql } from '../database/ormconfig';
import * as crypto from 'crypto';
import { formatDbTime, safeParseJson } from '../bookings/slot-pricing.helper';

@Injectable()
export class PricingLockService {
  /**
   * Tạo phiên khóa giá có hiệu lực trong 15 phút (hỗ trợ snapshot voucher + 60% floor + bonus perks)
   */
  async createLock(body: {
    fieldId: number;
    userId: number;
    slotDate: string;
    startTime: string;
    endTime: string;
    lockedPrice: number;
    holdToken?: string;
    slotBreakdown?: any[];
    durationMinutes?: number;
    appliedVoucherCode?: string | null;
    appliedCampaignCode?: string | null;
    voucherDiscountAmount?: number;
    floorClamped?: boolean;
    bonusPerks?: string[] | null;
    bonusPerksJson?: string | null;
  }) {
    const {
      fieldId,
      userId,
      slotDate,
      startTime,
      endTime,
      lockedPrice,
      holdToken,
      slotBreakdown,
    } = body;

    if (!fieldId || !slotDate || !startTime || !endTime || lockedPrice === undefined) {
      throw new BadRequestException('Thiếu thông tin khóa giá bắt buộc!');
    }

    const duration = body.durationMinutes || 15;
    const lockToken = `PLOCK_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const expiresAt = new Date(Date.now() + duration * 60 * 1000).toISOString();

    const cleanStart = startTime.length === 5 ? `${startTime}:00` : startTime;
    const cleanEnd = endTime.length === 5 ? `${endTime}:00` : endTime;
    const breakdownJson = slotBreakdown ? JSON.stringify(slotBreakdown) : null;

    const appliedVoucherCode = body.appliedVoucherCode ? String(body.appliedVoucherCode).trim().toUpperCase() : null;
    const appliedCampaignCode = body.appliedCampaignCode ? String(body.appliedCampaignCode).trim() : null;
    const voucherDiscountAmount = Number(body.voucherDiscountAmount || 0);
    const floorClamped = Boolean(body.floorClamped);
    const bonusPerks = Array.isArray(body.bonusPerks)
      ? body.bonusPerks.map((p) => String(p).trim()).filter(Boolean)
      : safeParseJson<string[]>(body.bonusPerksJson, []);
    const bonusPerksJson =
      body.bonusPerksJson !== undefined
        ? body.bonusPerksJson
        : bonusPerks.length > 0
          ? JSON.stringify(bonusPerks)
          : null;

    await executeQuery(
      `
      INSERT INTO pricing_locks (
        field_id, user_id, slot_date, start_time, end_time,
        locked_price, lock_token, hold_token, slot_breakdown,
        applied_voucher_code, applied_campaign_code, voucher_discount_amount,
        floor_clamped, bonus_perks_json, expires_at, created_at
      )
      VALUES (
        @fieldId, @userId, @slotDate, CAST(@startTime AS TIME), CAST(@endTime AS TIME),
        @lockedPrice, @lockToken, @holdToken, @slotBreakdown,
        @appliedVoucherCode, @appliedCampaignCode, @voucherDiscountAmount,
        @floorClamped, @bonusPerksJson, DATEADD(minute, @duration, GETDATE()), GETDATE()
      )
      `,
      {
        fieldId: { type: sql.Int, value: fieldId },
        userId: { type: sql.Int, value: userId || 1 },
        slotDate: { type: sql.Date, value: slotDate },
        startTime: { type: sql.NVarChar, value: cleanStart },
        endTime: { type: sql.NVarChar, value: cleanEnd },
        lockedPrice: { type: sql.Decimal(18, 2), value: lockedPrice },
        lockToken: { type: sql.NVarChar, value: lockToken },
        holdToken: { type: sql.NVarChar, value: holdToken || null },
        slotBreakdown: { type: sql.NVarChar(sql.MAX), value: breakdownJson },
        appliedVoucherCode: { type: sql.VarChar(64), value: appliedVoucherCode },
        appliedCampaignCode: { type: sql.VarChar(64), value: appliedCampaignCode },
        voucherDiscountAmount: { type: sql.Decimal(18, 2), value: voucherDiscountAmount },
        floorClamped: { type: sql.Bit, value: floorClamped ? 1 : 0 },
        bonusPerksJson: { type: sql.NVarChar(1000), value: bonusPerksJson },
        duration: { type: sql.Int, value: duration },
      },
    );

    return {
      success: true,
      lockToken,
      holdToken: holdToken || null,
      lockedPrice: Number(lockedPrice),
      finalLockedAmount: Number(lockedPrice),
      appliedVoucherCode,
      appliedCampaignCode,
      voucherDiscountAmount,
      floorClamped,
      bonusPerks,
      slotBreakdown: slotBreakdown || [],
      isPriceLocked: true,
      expiresAt,
      message: `Khóa giá sân thành công! Mức giá được bảo lưu cố định trong ${duration} phút.`,
    };
  }

  /**
   * Kiểm tra tính hợp lệ của mã khóa giá (bao gồm snapshot voucher & perks)
   */
  async verifyLock(lockToken: string) {
    if (!lockToken) {
      throw new BadRequestException('Thiếu token khóa giá!');
    }

    const rows = await executeQuery(
      `
      SELECT id, field_id, user_id, slot_date, start_time, end_time,
             locked_price, lock_token, hold_token, slot_breakdown,
             applied_voucher_code, applied_campaign_code, voucher_discount_amount,
             floor_clamped, bonus_perks_json, expires_at
      FROM pricing_locks
      WHERE lock_token = @token AND expires_at > GETDATE()
      `,
      { token: { type: sql.NVarChar, value: lockToken } },
    );

    if (!rows.length) {
      throw new BadRequestException('Mã khóa giá không hợp lệ hoặc đã hết hạn!');
    }

    const lock = rows[0];
    const slotBreakdown = safeParseJson(lock.slot_breakdown, []);
    const bonusPerks = safeParseJson<string[]>(lock.bonus_perks_json, []);
    const lockedPrice = Number(lock.locked_price);
    const voucherDiscountAmount = Number(lock.voucher_discount_amount || 0);
    const floorClamped = Boolean(lock.floor_clamped);

    return {
      success: true,
      valid: true,
      isPriceLocked: true,
      lockedPrice,
      finalLockedAmount: lockedPrice,
      holdToken: lock.hold_token || null,
      appliedVoucherCode: lock.applied_voucher_code || null,
      appliedCampaignCode: lock.applied_campaign_code || null,
      voucherDiscountAmount,
      floorClamped,
      bonusPerks,
      slotBreakdown,
      lock: {
        ...lock,
        locked_price: lockedPrice,
        voucher_discount_amount: voucherDiscountAmount,
        floor_clamped: floorClamped,
        bonusPerks,
        slotBreakdown,
        startTime: formatDbTime(lock.start_time),
        endTime: formatDbTime(lock.end_time),
      },
    };
  }
}
