import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConcurrencyLockService } from './concurrency-lock.service';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { executeQuery, sql } from '../database/ormconfig';
import { formatDbDate, formatDbTime, safeParseJson } from '../bookings/slot-pricing.helper';

@Injectable()
export class BookingHoldsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BookingHoldsService.name);
  private sweepInterval: NodeJS.Timeout | null = null;

  constructor(
    private readonly concurrencyLockService: ConcurrencyLockService,
    private readonly courtStatusGateway: CourtStatusGateway,
  ) {}

  onModuleInit() {
    // Khởi tạo tiến trình nền tự động quét và giải phóng các slot giữ chỗ hết hạn mỗi 30 giây
    this.sweepInterval = setInterval(async () => {
      try {
        const expiredList = await this.concurrencyLockService.sweepExpiredHolds();
        for (const expired of expiredList) {
          this.courtStatusGateway.broadcastSlotReleased({
            fieldId: expired.field_id,
            date: formatDbDate(expired.booking_date),
            startTime: formatDbTime(expired.start_time),
            endTime: formatDbTime(expired.end_time),
          });
        }
      } catch (err: any) {
        this.logger.error(`[AutoRelease] Lỗi quét khung giờ hết hạn: ${err.message}`);
      }
    }, 30000);
  }

  onModuleDestroy() {
    if (this.sweepInterval) {
      clearInterval(this.sweepInterval);
      this.sweepInterval = null;
    }
  }

  /**
   * Giữ chỗ tạm thời (5-10 phút) + Khóa giá động chính xác cho 1 hoặc nhiều khung giờ
   */
  async holdSlot(body: any) {
    const result = await this.concurrencyLockService.acquireSlotHold(body);

    // Phát sự kiện Socket.io thời gian thực báo cho tất cả người dùng khác cho từng khung giờ
    if (Array.isArray(result.slotBreakdown) && result.slotBreakdown.length > 0) {
      for (const s of result.slotBreakdown) {
        this.courtStatusGateway.broadcastSlotHold({
          fieldId: result.fieldId,
          date: result.date,
          startTime: s.startTime,
          endTime: s.endTime,
          expiresAt: result.expiresAt,
          holdToken: result.holdToken,
        });
      }
    } else {
      this.courtStatusGateway.broadcastSlotHold({
        fieldId: result.fieldId,
        date: result.date,
        startTime: result.startTime,
        endTime: result.endTime,
        expiresAt: result.expiresAt,
        holdToken: result.holdToken,
      });
    }

    return result;
  }

  /**
   * Kiểm tra phiên giữ chỗ và mức giá đã khóa (In-flight Hold Protection)
   */
  async verifyHold(holdToken?: string, lockToken?: string) {
    if ([holdToken, lockToken].some(token => /^(?:HOLD|PLOCK)_AI_/i.test(token ?? ''))) {
      return { success: false, valid: false };
    }
    return this.concurrencyLockService.verifyHoldSnapshot(holdToken, lockToken);
  }

  /**
   * Giải phóng chỗ giữ chủ động (khách hủy hoặc quay lại bước trước)
   */
  async releaseSlot(holdToken: string) {
    const releasedRows = await this.concurrencyLockService.releaseSlotHold(holdToken);

    if (releasedRows && releasedRows.length > 0) {
      for (const released of releasedRows) {
        this.courtStatusGateway.broadcastSlotReleased({
          fieldId: released.field_id,
          date: formatDbDate(released.booking_date),
          startTime: formatDbTime(released.start_time),
          endTime: formatDbTime(released.end_time),
        });
      }

      return {
        success: true,
        releasedCount: releasedRows.length,
        message: 'Đã giải phóng khung giờ giữ chỗ thành công!',
      };
    }

    return {
      success: true,
      releasedCount: 0,
      message: 'Không tìm thấy khung giờ giữ chỗ cần giải phóng hoặc đã hết hạn.',
    };
  }

  /**
   * Lấy danh sách các slot đang được giữ tạm thời của 1 sân theo ngày
   */
  async getActiveHolds(fieldId: number, date: string) {
    const holds = await executeQuery(
      `
      SELECT id, field_id, start_time, end_time, expires_at, hold_token, lock_token, locked_price, slot_breakdown,
             applied_voucher_code, applied_campaign_code, voucher_discount_amount, floor_clamped, bonus_perks_json
      FROM booking_holds
      WHERE field_id = @fieldId
        AND booking_date = @date
        AND status = 'holding'
        AND expires_at > GETDATE()
      `,
      {
        fieldId: { type: sql.Int, value: fieldId },
        date: { type: sql.Date, value: date },
      },
    );

    return {
      success: true,
      data: holds.map((h) => ({
        id: h.id,
        fieldId: h.field_id,
        startTime: formatDbTime(h.start_time),
        endTime: formatDbTime(h.end_time),
        expiresAt: h.expires_at,
        holdToken: String(h.hold_token).startsWith('HOLD_AI_') ? null : h.hold_token,
        lockToken: String(h.hold_token).startsWith('HOLD_AI_') ? null : h.lock_token || null,
        lockedPrice: h.locked_price !== null && h.locked_price !== undefined ? Number(h.locked_price) : null,
        appliedVoucherCode: h.applied_voucher_code || null,
        appliedCampaignCode: h.applied_campaign_code || null,
        voucherDiscountAmount: Number(h.voucher_discount_amount || 0),
        floorClamped: Boolean(h.floor_clamped),
        bonusPerks: safeParseJson<string[]>(h.bonus_perks_json, []),
        slotBreakdown: safeParseJson(h.slot_breakdown, []),
      })),
    };
  }
}
