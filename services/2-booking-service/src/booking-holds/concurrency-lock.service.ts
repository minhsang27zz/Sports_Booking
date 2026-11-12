import { Injectable, ConflictException, BadRequestException, Logger } from '@nestjs/common';
import * as sql from 'mssql';
import { getDbPool } from '../database/ormconfig';
import * as crypto from 'crypto';

export interface SlotHoldResult {
  success: boolean;
  holdToken: string;
  fieldId: number;
  userId: number;
  date: string;
  startTime: string;
  endTime: string;
  expiresAt: string;
  durationMinutes: number;
  message: string;
}

@Injectable()
export class ConcurrencyLockService {
  private readonly logger = new Logger(ConcurrencyLockService.name);

  /**
   * Khóa đồng thời và giữ chỗ tạm thời với SQL Server Transaction & DB Lock (UPDLOCK, HOLDLOCK)
   * Đảm bảo chịu tải 50 yêu cầu đồng thời cùng sân/khung giờ chỉ có tối đa 01 yêu cầu thành công.
   */
  async acquireSlotHold(params: {
    fieldId?: number;
    userId?: number;
    date?: string;
    startTime?: string;
    endTime?: string;
    durationMinutes?: number;
    [key: string]: any;
  }): Promise<SlotHoldResult> {
    const fieldId = params.fieldId || params.field_id;
    const userId = params.userId || params.user_id;
    const date = params.date || params.booking_date;
    const startTime = params.startTime || params.start_time;
    const endTime = params.endTime || params.end_time;
    const durationMinutes = params.durationMinutes && params.durationMinutes >= 5 && params.durationMinutes <= 15
      ? params.durationMinutes
      : 10;

    if (!fieldId || !date || !startTime || !endTime) {
      throw new BadRequestException('Thiếu thông tin khung giờ hoặc sân cần giữ chỗ!');
    }

    const cleanStart = startTime.length === 5 ? `${startTime}:00` : startTime;
    const cleanEnd = endTime.length === 5 ? `${endTime}:00` : endTime;

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);

    const holdToken = `HOLD_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const expiresAt = new Date(Date.now() + durationMinutes * 60 * 1000).toISOString();

    try {
      // 1. Bắt đầu Transaction với mức cô lập SERIALIZABLE
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

      const request = new sql.Request(transaction);
      request.input('fieldId', sql.Int, fieldId);
      request.input('date', sql.Date, date);
      request.input('startTime', sql.NVarChar, cleanStart);
      request.input('endTime', sql.NVarChar, cleanEnd);
      request.input('userId', sql.Int, userId || 1);
      request.input('holdToken', sql.NVarChar, holdToken);
      request.input('expiresAt', sql.DateTime2, expiresAt);

      // 2. Kiểm tra xung đột trong đơn đặt chính thức (booking_items và bookings) với gợi ý khóa UPDLOCK, HOLDLOCK
      const checkItemsQuery = `
        SELECT TOP 1 bi.id
        FROM booking_items bi WITH (UPDLOCK, HOLDLOCK)
        JOIN bookings b WITH (UPDLOCK, HOLDLOCK) ON bi.booking_id = b.id
        WHERE b.field_id = @fieldId
          AND b.booking_date = @date
          AND ((bi.start_time < CAST(@endTime AS TIME) AND bi.end_time > CAST(@startTime AS TIME)))
          AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
      `;
      const itemConflict = await request.query(checkItemsQuery);
      if (itemConflict.recordset.length > 0) {
        await transaction.rollback();
        throw new ConflictException('Khung giờ này đã được đặt trước bởi khách hàng khác!');
      }

      const checkBookingsQuery = `
        SELECT TOP 1 id, booking_code, start_time, end_time, booking_status
        FROM bookings WITH (UPDLOCK, HOLDLOCK)
        WHERE field_id = @fieldId
          AND booking_date = @date
          AND ((start_time < CAST(@endTime AS TIME) AND end_time > CAST(@startTime AS TIME)))
          AND booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
          AND NOT EXISTS (SELECT 1 FROM booking_items bi WHERE bi.booking_id = bookings.id)
      `;
      const bookingConflict = await request.query(checkBookingsQuery);

      if (bookingConflict.recordset.length > 0) {
        await transaction.rollback();
        throw new ConflictException('Khung giờ này đã được đặt trước bởi khách hàng khác!');
      }

      // 3. Kiểm tra xung đột trong các phiên đang giữ chỗ tạm (booking_holds) với gợi ý khóa UPDLOCK, HOLDLOCK
      const checkHoldsQuery = `
        SELECT TOP 1 id, hold_token, start_time, end_time, expires_at
        FROM booking_holds WITH (UPDLOCK, HOLDLOCK)
        WHERE field_id = @fieldId
          AND booking_date = @date
          AND status = 'holding'
          AND expires_at > GETDATE()
          AND ((start_time < CAST(@endTime AS TIME) AND end_time > CAST(@startTime AS TIME)))
      `;
      const holdConflict = await request.query(checkHoldsQuery);

      if (holdConflict.recordset.length > 0) {
        await transaction.rollback();
        throw new ConflictException('Khung giờ này đang được người khác giữ chỗ. Vui lòng chọn khung giờ khác hoặc thử lại sau!');
      }

      // 4. Chèn bản ghi giữ chỗ vào booking_holds
      const insertHoldQuery = `
        INSERT INTO booking_holds (
          field_id, user_id, hold_token, booking_date, start_time, end_time, expires_at, status, created_at
        ) VALUES (
          @fieldId, @userId, @holdToken, @date, CAST(@startTime AS TIME), CAST(@endTime AS TIME), DATEADD(minute, @durationMinutes, GETDATE()), 'holding', GETDATE()
        )
      `;
      request.input('durationMinutes', sql.Int, durationMinutes);
      await request.query(insertHoldQuery);

      // 5. Commit giao dịch thành công
      await transaction.commit();
      this.logger.log(`[ConcurrencyLock] Giữ sân thành công: Field ${fieldId}, Slot ${cleanStart}-${cleanEnd}, Token ${holdToken}`);

      return {
        success: true,
        holdToken,
        fieldId,
        userId: userId || 1,
        date,
        startTime: cleanStart.slice(0, 5),
        endTime: cleanEnd.slice(0, 5),
        expiresAt,
        durationMinutes,
        message: `Đã giữ chỗ sân thành công trong ${durationMinutes} phút!`,
      };
    } catch (err: any) {
      try {
        // @ts-ignore
        if (transaction._acquiredConfig) {
          await transaction.rollback();
        }
      } catch (rbErr) {
        // Rollback error ignore
      }

      if (err.number === 2601 || err.number === 2627 || err.number === 1205 || err instanceof ConflictException) {
        throw new ConflictException('Khung giờ này đang có người khác giữ chỗ. Vui lòng chọn khung giờ khác hoặc thử lại sau!');
      }

      this.logger.error(`[ConcurrencyLock] Lỗi giữ chỗ: ${err.message}`);
      throw err;
    }
  }

  /**
   * Giải phóng giữ chỗ theo token
   */
  async releaseSlotHold(holdToken: string) {
    const pool = await getDbPool();
    const result = await pool.request()
      .input('token', sql.NVarChar, holdToken)
      .query(`
        UPDATE booking_holds
        SET status = 'released'
        OUTPUT INSERTED.field_id, INSERTED.booking_date, INSERTED.start_time, INSERTED.end_time
        WHERE hold_token = @token AND status = 'holding'
      `);

    return result.recordset[0] || null;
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
