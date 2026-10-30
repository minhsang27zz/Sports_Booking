import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { executeQuery, sql } from '../database/ormconfig';
import * as crypto from 'crypto';

@Injectable()
export class CheckInsService {
  private readonly logger = new Logger(CheckInsService.name);

  /**
   * Tự động sinh mã Check-in QR một lần cho đơn đặt sân
   */
  async generateCheckInToken(bookingId: number) {
    const bookingRows = await executeQuery(`
      SELECT id, booking_code, field_id, field_name, booking_date, start_time, end_time, total_price, payment_status, booking_status
      FROM bookings WHERE id = @id
    `, { id: { type: sql.Int, value: bookingId } });

    if (!bookingRows.length) {
      throw new NotFoundException('Không tìm thấy thông tin đơn đặt sân để tạo mã QR!');
    }

    const booking = bookingRows[0];

    // Kiểm tra xem đã có check-in token nào trước đó chưa
    const existing = await executeQuery('SELECT * FROM check_ins WHERE booking_id = @id', {
      id: { type: sql.Int, value: bookingId },
    });

    if (existing.length > 0) {
      return {
        success: true,
        token: existing[0].qr_checkin_token,
        qrPayload: `SPORTY-CHECKIN:${existing[0].qr_checkin_token}`,
        checkIn: existing[0],
        message: 'Lấy mã QR check-in thành công!',
      };
    }

    // Sinh token an toàn kèm checksum SHA256
    const secret = process.env.JWT_SECRET || 'sporty_secret_qr_key';
    const rawData = `${bookingId}_${booking.booking_code}_${Date.now()}`;
    const hash = crypto.createHmac('sha256', secret).update(rawData).digest('hex').slice(0, 16).toUpperCase();
    const token = `QR_${booking.booking_code || bookingId}_${hash}`;

    await executeQuery(`
      INSERT INTO check_ins (booking_id, qr_checkin_token, status, created_at)
      VALUES (@bookingId, @token, 'pending', GETDATE())
    `, {
      bookingId: { type: sql.Int, value: bookingId },
      token: { type: sql.NVarChar, value: token },
    });

    this.logger.log(`[CheckIn] Đã sinh mã QR check-in duy nhất cho đơn #${bookingId} (Mã: ${booking.booking_code})`);

    return {
      success: true,
      token,
      qrPayload: `SPORTY-CHECKIN:${token}`,
      booking: {
        bookingId: booking.id,
        bookingCode: booking.booking_code,
        fieldName: booking.field_name,
        date: booking.booking_date,
        time: `${typeof booking.start_time === 'string' ? booking.start_time.slice(0, 5) : '00:00'} - ${typeof booking.end_time === 'string' ? booking.end_time.slice(0, 5) : '00:00'}`,
      },
      message: 'Mã QR check-in đã sẵn sàng!',
    };
  }

  /**
   * Quét và xác nhận điểm danh vào sân (Nhân viên / Admin) - Chống dùng lại mã đã quét
   */
  async scanCheckIn(body: { token: string; staffId?: number; notes?: string }) {
    let token = body.token?.trim();
    if (!token) {
      throw new BadRequestException('Vui lòng cung cấp mã QR check-in!');
    }

    // Nếu mã có prefix "SPORTY-CHECKIN:" thì tách lấy token gốc
    if (token.startsWith('SPORTY-CHECKIN:')) {
      token = token.replace('SPORTY-CHECKIN:', '').trim();
    }

    const records = await executeQuery(`
      SELECT c.*, b.booking_code, b.booking_date, b.start_time, b.end_time,
             b.booking_status, b.payment_status, b.total_price,
             b.customer_name, b.customer_phone, b.field_name, b.branch_name
      FROM check_ins c
      JOIN bookings b ON c.booking_id = b.id
      WHERE c.qr_checkin_token = @token
    `, { token: { type: sql.NVarChar, value: token } });

    if (!records.length) {
      throw new NotFoundException('Mã QR điểm danh không hợp lệ hoặc không tồn tại trong hệ thống!');
    }

    const checkIn = records[0];

    // CHỐNG SỬ DỤNG LẠI MÃ ĐÃ QUÉT
    if (checkIn.status === 'checked_in' || checkIn.is_used === true || checkIn.is_used === 1) {
      const timeStr = checkIn.used_at || checkIn.checkin_time ? new Date(checkIn.used_at || checkIn.checkin_time).toLocaleString('vi-VN') : 'trước đó';
      throw new BadRequestException(`CẢNH BÁO: Mã QR này đã được quét điểm danh vào lúc ${timeStr}! Không thể tái sử dụng.`);
    }

    // Xác nhận check-in
    await executeQuery(`
      UPDATE check_ins SET
        status = 'checked_in',
        is_used = 1,
        used_at = GETDATE(),
        checkin_time = GETDATE(),
        staff_id = @staffId,
        notes = @notes
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: checkIn.id },
      staffId: { type: sql.Int, value: body.staffId || null },
      notes: { type: sql.NVarChar, value: body.notes || 'Quét QR điểm danh hợp lệ' },
    });

    // Cập nhật trạng thái booking nếu cần
    await executeQuery(`
      UPDATE bookings SET
        booking_status = N'Đã duyệt',
        updated_at = GETDATE()
      WHERE id = @bookingId AND booking_status != N'Đã duyệt'
    `, { bookingId: { type: sql.Int, value: checkIn.booking_id } });

    this.logger.log(`[CheckIn] Quét mã QR thành công cho đơn ${checkIn.booking_code}`);

    return {
      success: true,
      message: 'Điểm danh vào sân thành công! Chúc quý khách có trận đấu tuyệt vời.',
      checkInData: {
        id: checkIn.id,
        bookingId: checkIn.booking_id,
        bookingCode: checkIn.booking_code,
        customerName: checkIn.customer_name || 'Khách hàng',
        customerPhone: checkIn.customer_phone || '',
        fieldName: checkIn.field_name || `Sân #${checkIn.field_id}`,
        branchName: checkIn.branch_name || 'Hệ thống SPORTY',
        date: checkIn.booking_date,
        time: `${typeof checkIn.start_time === 'string' ? checkIn.start_time.slice(0, 5) : '00:00'} - ${typeof checkIn.end_time === 'string' ? checkIn.end_time.slice(0, 5) : '00:00'}`,
        checkInTime: new Date().toISOString(),
        staffId: body.staffId,
      },
    };
  }

  /**
   * Lấy thông tin Check-in theo ID đơn đặt sân
   */
  async getCheckInByBooking(bookingId: number) {
    const list = await executeQuery(`
      SELECT c.*, b.booking_code, b.field_name, b.booking_date, b.start_time, b.end_time
      FROM check_ins c
      JOIN bookings b ON c.booking_id = b.id
      WHERE c.booking_id = @id
    `, { id: { type: sql.Int, value: bookingId } });

    if (!list.length) {
      // Nếu chưa có mà booking đã paid thì tự tạo luôn
      return this.generateCheckInToken(bookingId);
    }

    const c = list[0];
    return {
      success: true,
      data: {
        ...c,
        qrPayload: `SPORTY-CHECKIN:${c.qr_checkin_token}`,
      },
    };
  }

  /**
   * Danh sách lịch sử Check-in cho Quản trị viên
   */
  async getAllCheckIns() {
    const list = await executeQuery(`
      SELECT c.*, b.booking_code, b.customer_name, b.customer_phone, b.field_name, b.booking_date, b.start_time, b.end_time
      FROM check_ins c
      JOIN bookings b ON c.booking_id = b.id
      ORDER BY c.id DESC
    `);
    return { success: true, count: list.length, data: list };
  }
}
