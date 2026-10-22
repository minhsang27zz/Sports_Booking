import { Injectable, BadRequestException } from '@nestjs/common';
import { executeQuery, sql } from '../database/ormconfig';
import * as crypto from 'crypto';

@Injectable()
export class PricingLockService {
  /**
   * Tạo phiên khóa giá có hiệu lực trong 15 phút
   */
  async createLock(body: {
    fieldId: number;
    userId: number;
    slotDate: string;
    startTime: string;
    endTime: string;
    lockedPrice: number;
    durationMinutes?: number;
  }) {
    const { fieldId, userId, slotDate, startTime, endTime, lockedPrice } = body;

    if (!fieldId || !slotDate || !startTime || !endTime || lockedPrice === undefined) {
      throw new BadRequestException('Thiếu thông tin khóa giá bắt buộc!');
    }

    const duration = body.durationMinutes || 15;
    const lockToken = `PLOCK_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const expiresAt = new Date(Date.now() + duration * 60 * 1000).toISOString();

    const cleanStart = startTime.length === 5 ? `${startTime}:00` : startTime;
    const cleanEnd = endTime.length === 5 ? `${endTime}:00` : endTime;

    await executeQuery(`
      INSERT INTO pricing_locks (field_id, user_id, slot_date, start_time, end_time, locked_price, lock_token, expires_at, created_at)
      VALUES (@fieldId, @userId, @slotDate, CAST(@startTime AS TIME), CAST(@endTime AS TIME), @lockedPrice, @lockToken, DATEADD(minute, @duration, GETDATE()), GETDATE())
    `, {
      fieldId: { type: sql.Int, value: fieldId },
      userId: { type: sql.Int, value: userId || 1 },
      slotDate: { type: sql.Date, value: slotDate },
      startTime: { type: sql.NVarChar, value: cleanStart },
      endTime: { type: sql.NVarChar, value: cleanEnd },
      lockedPrice: { type: sql.Decimal(10, 2), value: lockedPrice },
      lockToken: { type: sql.NVarChar, value: lockToken },
      duration: { type: sql.Int, value: duration },
    });

    return {
      success: true,
      lockToken,
      lockedPrice,
      expiresAt,
      message: `Khóa giá sân thành công! Mức giá được bảo lưu cố định trong ${duration} phút.`,
    };
  }

  /**
   * Kiểm tra tính hợp lệ của mã khóa giá
   */
  async verifyLock(lockToken: string) {
    if (!lockToken) {
      throw new BadRequestException('Thiếu token khóa giá!');
    }

    const rows = await executeQuery(`
      SELECT id, field_id, user_id, slot_date, start_time, end_time, locked_price, expires_at
      FROM pricing_locks 
      WHERE lock_token = @token AND expires_at > GETDATE()
    `, { token: { type: sql.NVarChar, value: lockToken } });

    if (!rows.length) {
      throw new BadRequestException('Mã khóa giá không hợp lệ hoặc đã hết hạn!');
    }

    const lock = rows[0];
    return {
      success: true,
      valid: true,
      lock: {
        ...lock,
        startTime: typeof lock.start_time === 'string' ? lock.start_time.slice(0, 5) : '00:00',
        endTime: typeof lock.end_time === 'string' ? lock.end_time.slice(0, 5) : '00:00',
      },
    };
  }
}
