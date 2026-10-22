import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConcurrencyLockService } from './concurrency-lock.service';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { executeQuery, sql } from '../database/ormconfig';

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
          const dateStr = expired.booking_date instanceof Date
            ? expired.booking_date.toISOString().slice(0, 10)
            : String(expired.booking_date);
          const startStr = typeof expired.start_time === 'string'
            ? expired.start_time.slice(0, 5)
            : '00:00';
          const endStr = typeof expired.end_time === 'string'
            ? expired.end_time.slice(0, 5)
            : '00:00';

          this.courtStatusGateway.broadcastSlotReleased({
            fieldId: expired.field_id,
            date: dateStr,
            startTime: startStr,
            endTime: endStr,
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
   * Giữ chỗ tạm thời chống Double Booking với Transaction & DB Lock
   */
  async holdSlot(body: {
    fieldId: number;
    userId: number;
    date: string;
    startTime: string;
    endTime: string;
    durationMinutes?: number;
  }) {
    const result = await this.concurrencyLockService.acquireSlotHold(body);

    // Phát sự kiện Socket.io thời gian thực báo cho tất cả người dùng khác
    this.courtStatusGateway.broadcastSlotHold({
      fieldId: result.fieldId,
      date: result.date,
      startTime: result.startTime,
      endTime: result.endTime,
      expiresAt: result.expiresAt,
      holdToken: result.holdToken,
    });

    return result;
  }

  /**
   * Giải phóng chỗ giữ chủ động (khách hủy hoặc quay lại bước trước)
   */
  async releaseSlot(holdToken: string) {
    const released = await this.concurrencyLockService.releaseSlotHold(holdToken);

    if (released) {
      const dateStr = released.booking_date instanceof Date
        ? released.booking_date.toISOString().slice(0, 10)
        : String(released.booking_date);
      const startStr = typeof released.start_time === 'string'
        ? released.start_time.slice(0, 5)
        : '00:00';
      const endStr = typeof released.end_time === 'string'
        ? released.end_time.slice(0, 5)
        : '00:00';

      this.courtStatusGateway.broadcastSlotReleased({
        fieldId: released.field_id,
        date: dateStr,
        startTime: startStr,
        endTime: endStr,
      });

      return { success: true, message: 'Đã giải phóng khung giờ giữ chỗ thành công!' };
    }

    return { success: true, message: 'Không tìm thấy khung giờ giữ chỗ cần giải phóng hoặc đã hết hạn.' };
  }

  /**
   * Lấy danh sách các slot đang được giữ tạm thời của 1 sân theo ngày
   */
  async getActiveHolds(fieldId: number, date: string) {
    const holds = await executeQuery(`
      SELECT id, field_id, start_time, end_time, expires_at, hold_token
      FROM booking_holds
      WHERE field_id = @fieldId
        AND booking_date = @date
        AND status = 'holding'
        AND expires_at > GETDATE()
    `, {
      fieldId: { type: sql.Int, value: fieldId },
      date: { type: sql.Date, value: date },
    });

    return {
      success: true,
      data: holds.map((h) => ({
        id: h.id,
        fieldId: h.field_id,
        startTime: typeof h.start_time === 'string' ? h.start_time.slice(0, 5) : '00:00',
        endTime: typeof h.end_time === 'string' ? h.end_time.slice(0, 5) : '00:00',
        expiresAt: h.expires_at,
        holdToken: h.hold_token,
      })),
    };
  }
}
