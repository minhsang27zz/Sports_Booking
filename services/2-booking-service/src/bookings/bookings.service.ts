import { Injectable, BadRequestException, NotFoundException, ConflictException, Logger } from '@nestjs/common';
import axios from 'axios';
import { executeQuery, sql } from '../database/ormconfig';
import { RabbitMQService } from '../messaging/rabbitmq.service';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { CatalogClientService } from './catalog-client.service';
import { PromotionsService } from '../promotions/promotions.service';
import { PricingLockService } from '../pricing-lock/pricing-lock.service';
import { ConcurrencyLockService } from '../booking-holds/concurrency-lock.service';

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly rabbitMQService: RabbitMQService,
    private readonly courtStatusGateway: CourtStatusGateway,
    private readonly catalogClient: CatalogClientService,
    private readonly promotionsService: PromotionsService,
    private readonly pricingLockService: PricingLockService,
    private readonly concurrencyLockService: ConcurrencyLockService,
  ) {}

  /**
   * Tạo đơn đặt sân chính thức (tương thích 100% với BookingModal.jsx và luồng mở rộng)
   */
  async confirmBooking(body: any) {
    const {
      fieldId,
      userId,
      date,
      time,
      price,
      notes,
      customerName,
      customerPhone,
      promoCode,
      holdToken,
      lockToken,
    } = body;

    // Chuẩn hóa thời gian bắt đầu và kết thúc
    let startTime = body.startTime || time;
    let endTime = body.endTime;

    if (!fieldId || !date || !startTime) {
      throw new BadRequestException('Vui lòng chọn sân, ngày và khung giờ đặt sân!');
    }

    // Nếu chỉ có giờ bắt đầu dạng HH:mm, tính giờ kết thúc = +1 tiếng
    if (!endTime && typeof startTime === 'string') {
      const parts = startTime.split(':');
      const startH = parseInt(parts[0], 10);
      const endH = startH + 1;
      endTime = `${endH < 10 ? '0' + endH : endH}:${parts[1] || '00'}`;
    }

    // Chuẩn hóa định dạng HH:mm:ss nếu cần
    if (startTime.length === 5) startTime = `${startTime}:00`;
    if (endTime.length === 5) endTime = `${endTime}:00`;

    // 1. Kiểm tra giá niêm yết hoặc giá đã khóa
    let finalPrice = price !== undefined ? Number(price) : 0;
    if (lockToken) {
      try {
        const lockRes = await this.pricingLockService.verifyLock(lockToken);
        if (lockRes.valid && lockRes.lock.locked_price) {
          finalPrice = Number(lockRes.lock.locked_price);
        }
      } catch (err) {
        this.logger.warn(`Mã khóa giá ${lockToken} không hợp lệ hoặc đã hết hạn.`);
      }
    }

    // 2. Tra cứu thông tin sân từ Catalog Service để snapshot
    const fieldInfo = await this.catalogClient.getFieldById(Number(fieldId));
    const fieldName = fieldInfo?.name || `Sân #${fieldId}`;
    const branchName = fieldInfo?.branch_name || 'Hệ thống SPORTY';
    if (!finalPrice && fieldInfo?.price_per_hour) {
      finalPrice = Number(fieldInfo.price_per_hour);
    }

    const originalPrice = finalPrice;
    let discountAmount = 0;
    let appliedPromoCode: string | null = null;

    // 3. Xử lý khuyến mãi nếu có
    let promotionId: number | null = null;
    if (promoCode) {
      try {
        const promoRes = await this.promotionsService.applyPromotion(promoCode, originalPrice);
        if (promoRes.valid) {
          promotionId = promoRes.promotionId;
          appliedPromoCode = promoRes.code;
          discountAmount = Number(promoRes.discountAmount || 0);
          finalPrice = Number(promoRes.finalPrice);
        }
      } catch (err: any) {
        this.logger.warn(`Không áp dụng được mã khuyến mãi ${promoCode}: ${err.message}`);
      }
    }

    // 4. Kiểm tra xung đột khung giờ trong Bookings
    const existingBookings = await executeQuery(`
      SELECT id FROM bookings
      WHERE field_id = @fieldId
        AND booking_date = @date
        AND ((start_time < CAST(@endTime AS TIME) AND end_time > CAST(@startTime AS TIME)))
        AND booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
    `, {
      fieldId: { type: sql.Int, value: fieldId },
      date: { type: sql.Date, value: date },
      startTime: { type: sql.NVarChar, value: startTime },
      endTime: { type: sql.NVarChar, value: endTime },
    });

    if (existingBookings.length > 0) {
      throw new ConflictException('Khung giờ này vừa được người khác đặt trước. Vui lòng chọn khung giờ khác!');
    }

    // 5. Kiểm tra xung đột trong Booking Holds (trừ khi holdToken khớp với token của chính user này)
    const existingHolds = await executeQuery(`
      SELECT id, hold_token, user_id FROM booking_holds
      WHERE field_id = @fieldId
        AND booking_date = @date
        AND status = 'holding'
        AND expires_at > GETDATE()
        AND ((start_time < CAST(@endTime AS TIME) AND end_time > CAST(@startTime AS TIME)))
    `, {
      fieldId: { type: sql.Int, value: fieldId },
      date: { type: sql.Date, value: date },
      startTime: { type: sql.NVarChar, value: startTime },
      endTime: { type: sql.NVarChar, value: endTime },
    });

    if (existingHolds.length > 0) {
      const currentHold = existingHolds[0];
      if (!holdToken || currentHold.hold_token !== holdToken) {
        throw new ConflictException('Khung giờ này đang có người khác thao tác giữ chỗ. Vui lòng chọn khung giờ khác!');
      }
    }

    // 6. Sinh mã đơn đặt sân duy nhất: SP + YYYYMMDD + Random
    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
    const rand = Math.floor(1000 + Math.random() * 9000);
    const bookingCode = `SP${dateStr}${rand}`;

    // 7. Chèn vào CSDL bảng bookings
    const insertResult = await executeQuery(`
      INSERT INTO bookings (
        user_id, field_id, promotion_id, promo_code, booking_code, booking_date, start_time, end_time,
        original_price, discount_amount, total_price, booking_status, status, payment_status, payment_method,
        customer_name, customer_phone, field_name, branch_name, notes, created_at, updated_at
      )
      OUTPUT INSERTED.id
      VALUES (
        @userId, @fieldId, @promoId, @promoCode, @bookingCode, @date, CAST(@startTime AS TIME), CAST(@endTime AS TIME),
        @originalPrice, @discountAmount, @totalPrice, N'Chờ thanh toán', 'pending', 'pending_payment', N'QR_BANKING',
        @customerName, @customerPhone, @fieldName, @branchName, @notes, GETDATE(), GETDATE()
      )
    `, {
      userId: { type: sql.Int, value: userId || 1 },
      fieldId: { type: sql.Int, value: fieldId },
      promoId: { type: sql.Int, value: promotionId },
      promoCode: { type: sql.NVarChar, value: appliedPromoCode },
      bookingCode: { type: sql.NVarChar, value: bookingCode },
      date: { type: sql.Date, value: date },
      startTime: { type: sql.NVarChar, value: startTime },
      endTime: { type: sql.NVarChar, value: endTime },
      originalPrice: { type: sql.Decimal(10, 2), value: originalPrice },
      discountAmount: { type: sql.Decimal(10, 2), value: discountAmount },
      totalPrice: { type: sql.Decimal(10, 2), value: finalPrice },
      customerName: { type: sql.NVarChar, value: customerName || null },
      customerPhone: { type: sql.NVarChar, value: customerPhone || null },
      fieldName: { type: sql.NVarChar, value: fieldName },
      branchName: { type: sql.NVarChar, value: branchName },
      notes: { type: sql.NVarChar, value: notes || null },
    });

    const bookingId = insertResult[0]?.id;

    // Tăng bộ đếm sử dụng nếu có áp dụng mã khuyến mãi
    if (promotionId) {
      await this.promotionsService.incrementUsage(promotionId);
    }

    // 8. Cập nhật booking_holds thành confirmed nếu có holdToken
    if (holdToken) {
      await executeQuery(`
        UPDATE booking_holds SET status = 'confirmed' WHERE hold_token = @token
      `, { token: { type: sql.NVarChar, value: holdToken } });
    }

    // 9. Phát sự kiện Socket.io và publish RabbitMQ
    const eventPayload = {
      bookingId,
      bookingCode,
      fieldId,
      userId: userId || 1,
      totalPrice: finalPrice,
      originalPrice,
      discountAmount,
      promoCode: appliedPromoCode,
      date,
      startTime: startTime.slice(0, 5),
      endTime: endTime.slice(0, 5),
      fieldName,
      branchName,
    };

    await this.rabbitMQService.publish('booking.created', eventPayload);
    this.courtStatusGateway.broadcastBookingConfirmed({
      bookingId,
      bookingCode,
      fieldId,
      date,
      startTime: startTime.slice(0, 5),
      endTime: endTime.slice(0, 5),
    });

    return {
      success: true,
      message: 'Đặt sân thành công! Chuyển sang thanh toán.',
      bookingId,
      bookingCode,
      originalPrice,
      discountAmount,
      finalPrice,
      promoCode: appliedPromoCode,
      booking: {
        id: bookingId,
        booking_code: bookingCode,
        field_id: fieldId,
        field_name: fieldName,
        booking_date: date,
        start_time: startTime.slice(0, 5),
        end_time: endTime.slice(0, 5),
        original_price: originalPrice,
        discount_amount: discountAmount,
        promo_code: appliedPromoCode,
        total_price: finalPrice,
        booking_status: 'Chờ thanh toán',
        status: 'pending',
        payment_status: 'pending_payment',
      },
    };
  }

  /**
   * Tổng hợp trạng thái trống / đã có lịch / hết sân của các sân theo ngày (FieldList.jsx)
   */
  async getFieldsAvailabilityByDate(date?: string) {
    const targetDate = date || new Date().toISOString().slice(0, 10);
    const rows = await executeQuery(`
      SELECT field_id, COUNT(*) as booked_count
      FROM bookings
      WHERE booking_date = @date
        AND booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
      GROUP BY field_id
    `, {
      date: { type: sql.Date, value: targetDate },
    });

    const totalSlotsPerDay = 16; // 07:00 - 22:00
    const data = rows.map((r: any) => {
      const bookedCount = Number(r.booked_count || 0);
      const availableCount = Math.max(0, totalSlotsPerDay - bookedCount);
      const status =
        bookedCount >= totalSlotsPerDay ? 'Hết sân' : bookedCount > 0 ? 'Đã có lịch' : 'Còn sân';
      return {
        fieldId: Number(r.field_id),
        bookedCount,
        availableCount,
        totalSlots: totalSlotsPerDay,
        status,
      };
    });

    return {
      success: true,
      date: targetDate,
      data,
    };
  }

  /**
   * Lấy danh sách các khung giờ đã được đặt của sân theo ngày (phục vụ BookingModal.jsx)
   * Trả về định dạng { success: true, bookedSlots: ['08:00', '18:00', ...] }
   */
  async getBookedSlots(fieldId: number, date: string) {
    // 1. Lấy từ Bookings
    const bookings = await executeQuery(`
      SELECT start_time, end_time, booking_status, status
      FROM bookings
      WHERE field_id = @fieldId
        AND booking_date = @date
        AND booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
    `, {
      fieldId: { type: sql.Int, value: fieldId },
      date: { type: sql.Date, value: date },
    });

    // 2. Lấy từ Booking Holds đang giữ chỗ
    const holds = await executeQuery(`
      SELECT start_time, end_time
      FROM booking_holds
      WHERE field_id = @fieldId
        AND booking_date = @date
        AND status = 'holding'
        AND expires_at > GETDATE()
    `, {
      fieldId: { type: sql.Int, value: fieldId },
      date: { type: sql.Date, value: date },
    });

    const bookedSet = new Set<string>();

    const parseTime = (val: any): string => {
      if (!val) return '00:00';
      if (typeof val === 'string') return val.slice(0, 5);
      if (val instanceof Date) {
        return `${val.getUTCHours().toString().padStart(2, '0')}:${val.getUTCMinutes().toString().padStart(2, '0')}`;
      }
      return String(val).slice(0, 5);
    };

    bookings.forEach((b) => {
      bookedSet.add(parseTime(b.start_time));
    });

    holds.forEach((h) => {
      bookedSet.add(parseTime(h.start_time));
    });

    const bookedSlots = Array.from(bookedSet).sort();

    return {
      success: true,
      fieldId,
      date,
      bookedSlots, // Đúng cấu trúc BookingModal.jsx: res.data.bookedSlots
      slots: bookings.map((b) => ({
        start: parseTime(b.start_time),
        end: parseTime(b.end_time),
        status: b.booking_status || b.status,
      })),
    };
  }

  /**
   * Lịch sử đặt sân của người dùng (phục vụ Profile.jsx)
   * Trả về { success: true, data: [...] }
   */
  async getUserBookings(username?: string, name?: string) {
    let whereClause = '1=1';
    const params: any = {};

    if (username) {
      whereClause += ' AND (b.customer_name LIKE @username OR u.username = @rawUser)';
      params.username = { type: sql.NVarChar, value: `%${username}%` };
      params.rawUser = { type: sql.NVarChar, value: username };
    }

    const list = await executeQuery(`
      SELECT b.id, b.booking_code, b.booking_date, b.start_time, b.end_time, b.total_price,
             b.booking_status, b.status, b.payment_status, b.payment_method, b.paid_at,
             ISNULL(b.field_name, N'Sân #' + CAST(b.field_id AS NVARCHAR)) as fieldName,
             b.field_name, b.branch_name, b.created_at
      FROM bookings b
      LEFT JOIN (SELECT 1 as dummy) dummy ON 1=1
      ORDER BY b.created_at DESC
    `);

    // Map chuẩn hóa trường cho frontend Profile.jsx
    const formatted = list.map((b) => ({
      ...b,
      fieldName: b.fieldName || b.field_name || `Sân #${b.field_id}`,
      status: b.booking_status || (b.status === 'confirmed' ? 'Đã duyệt' : 'Chờ thanh toán'),
    }));

    return {
      success: true,
      data: formatted,
    };
  }

  /**
   * Lấy toàn bộ danh sách đặt sân cho Admin Dashboard (trả về mảng trực tiếp cho Dashboard.jsx)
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

    // Chuẩn hóa và map format cho TabBookings.jsx
    return list.map((b) => ({
      ...b,
      fieldName: b.fieldName || `Sân #${b.field_id}`,
      username: b.username || `user_${b.user_id}`,
      booking_date: b.booking_date,
      start_time: typeof b.start_time === 'string' ? b.start_time.slice(0, 5) : '00:00',
      end_time: typeof b.end_time === 'string' ? b.end_time.slice(0, 5) : '00:00',
      status: b.booking_status || b.status,
    }));
  }

  /**
   * Kiểm tra trạng thái thanh toán của đơn đặt (phục vụ Payment.jsx polling)
   */
  async getPaymentStatus(bookingId: number) {
    const rows = await executeQuery(`
      SELECT id, booking_code, payment_status, booking_status, status,
             original_price, discount_amount, promo_code, promotion_id, total_price, paid_at,
             field_name, booking_date, start_time, end_time
      FROM bookings
      WHERE id = @id
    `, { id: { type: sql.Int, value: bookingId } });

    if (!rows.length) {
      throw new NotFoundException('Không tìm thấy thông tin đơn đặt sân');
    }

    let b = rows[0];

    // Nếu đơn chưa thanh toán, gọi nhanh sang Payment Service để kích hoạt kiểm tra SePay tức thì
    if (b.payment_status !== 'paid') {
      try {
        const paymentUrl = process.env.PAYMENT_SERVICE_URL || 'http://localhost:5003';
        const paymentCheck = await axios.get(`${paymentUrl}/api/payment/check/${bookingId}`, { timeout: 2500 });
        if (paymentCheck.data?.paid || paymentCheck.data?.status === 'paid') {
          await executeQuery(`
            UPDATE bookings SET
              payment_status = 'paid',
              booking_status = N'Đã duyệt',
              status = 'confirmed',
              paid_at = ISNULL(paid_at, GETDATE()),
              updated_at = GETDATE()
            WHERE id = @id
          `, { id: { type: sql.Int, value: bookingId } });

          try {
            const token = `QR_${b.booking_code || bookingId}_${Date.now().toString(36).toUpperCase()}`;
            await executeQuery(`
              IF NOT EXISTS (SELECT 1 FROM check_ins WHERE booking_id = @bId)
              BEGIN
                INSERT INTO check_ins (booking_id, qr_checkin_token, status, created_at)
                VALUES (@bId, @token, 'pending', GETDATE())
              END
            `, {
              bId: { type: sql.Int, value: bookingId },
              token: { type: sql.NVarChar, value: token },
            });
          } catch {}

          const updated = await executeQuery(`
            SELECT id, booking_code, payment_status, booking_status, status,
                   original_price, discount_amount, promo_code, promotion_id, total_price, paid_at,
                   field_name, booking_date, start_time, end_time
            FROM bookings
            WHERE id = @id
          `, { id: { type: sql.Int, value: bookingId } });
          if (updated.length) b = updated[0];
        }
      } catch {}

      // Dự phòng kiểm tra chéo trực tiếp bảng payments trên cùng MSSQL Server
      if (b.payment_status !== 'paid') {
        try {
          const directCheck = await executeQuery<any>(`
            SELECT id, status, transaction_code FROM [sporty_payment_db].[dbo].[payments]
            WHERE (booking_id = @id OR booking_code = @code) AND status IN (N'Thành công', 'paid')
          `, {
            id: { type: sql.Int, value: bookingId },
            code: { type: sql.NVarChar, value: b.booking_code },
          });

          if (directCheck.length > 0) {
            await executeQuery(`
              UPDATE bookings SET
                payment_status = 'paid',
                booking_status = N'Đã duyệt',
                status = 'confirmed',
                paid_at = ISNULL(paid_at, GETDATE()),
                payment_transaction_id = @txId,
                updated_at = GETDATE()
              WHERE id = @id
            `, {
              id: { type: sql.Int, value: bookingId },
              txId: { type: sql.NVarChar, value: directCheck[0].transaction_code || null },
            });

            try {
              const token = `QR_${b.booking_code || bookingId}_${Date.now().toString(36).toUpperCase()}`;
              await executeQuery(`
                IF NOT EXISTS (SELECT 1 FROM check_ins WHERE booking_id = @bId)
                BEGIN
                  INSERT INTO check_ins (booking_id, qr_checkin_token, status, created_at)
                  VALUES (@bId, @token, 'pending', GETDATE())
                END
              `, {
                bId: { type: sql.Int, value: bookingId },
                token: { type: sql.NVarChar, value: token },
              });
            } catch {}

            const updated = await executeQuery(`
              SELECT id, booking_code, payment_status, booking_status, status,
                     original_price, discount_amount, promo_code, promotion_id, total_price, paid_at,
                     field_name, booking_date, start_time, end_time
              FROM bookings
              WHERE id = @id
            `, { id: { type: sql.Int, value: bookingId } });
            if (updated.length) b = updated[0];
          }
        } catch {}
      }
    }

    return {
      success: true,
      bookingId: b.id,
      booking_code: b.booking_code,
      booking_status: b.booking_status,
      status: b.status,
      payment_status: b.payment_status,
      original_price: b.original_price ? Number(b.original_price) : Number(b.total_price),
      discount_amount: b.discount_amount ? Number(b.discount_amount) : 0,
      promo_code: b.promo_code || null,
      promotion_id: b.promotion_id || null,
      total_price: Number(b.total_price),
      paid_at: b.paid_at,
    };
  }

  /**
   * Áp dụng Mã giảm giá trực tiếp tại màn hình Thanh toán giao dịch (Payment.jsx)
   */
  async applyPromotionToBooking(bookingId: number, code: string) {
    const rows = await executeQuery(`
      SELECT id, booking_code, promotion_id, promo_code, original_price, discount_amount, total_price, payment_status
      FROM bookings
      WHERE id = @id
    `, { id: { type: sql.Int, value: bookingId } });

    if (!rows.length) {
      throw new NotFoundException('Không tìm thấy đơn đặt sân!');
    }

    const b = rows[0];
    if (b.payment_status === 'paid') {
      throw new BadRequestException('Đơn đặt sân này đã thanh toán thành công, không thể thay đổi mã giảm giá!');
    }

    const basePrice =
      b.original_price && Number(b.original_price) > 0
        ? Number(b.original_price)
        : Number(b.total_price || 0) + Number(b.discount_amount || 0);

    // Kiểm tra tính hợp lệ và số lượng phát hành của mã giảm giá
    const promoRes = await this.promotionsService.applyPromotion(code, basePrice);

    // Nếu trước đó đơn đã áp 1 mã khác, hoàn lại lượt cho mã cũ
    if (b.promotion_id && Number(b.promotion_id) !== Number(promoRes.promotionId)) {
      await this.promotionsService.decrementUsage(Number(b.promotion_id));
    }

    // Nếu áp mã mới, tăng lượt sử dụng
    if (Number(b.promotion_id) !== Number(promoRes.promotionId)) {
      await this.promotionsService.incrementUsage(Number(promoRes.promotionId));
    }

    await executeQuery(`
      UPDATE bookings SET
        promotion_id = @promoId,
        promo_code = @promoCode,
        original_price = @origPrice,
        discount_amount = @discountAmt,
        total_price = @finalPrice,
        updated_at = GETDATE()
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: bookingId },
      promoId: { type: sql.Int, value: promoRes.promotionId },
      promoCode: { type: sql.NVarChar, value: promoRes.code },
      origPrice: { type: sql.Decimal(10, 2), value: basePrice },
      discountAmt: { type: sql.Decimal(10, 2), value: promoRes.discountAmount },
      finalPrice: { type: sql.Decimal(10, 2), value: promoRes.finalPrice },
    });

    return {
      success: true,
      bookingId: b.id,
      bookingCode: b.booking_code,
      promotionId: promoRes.promotionId,
      promoCode: promoRes.code,
      description: promoRes.description,
      discountPercentage: promoRes.discountPercentage,
      originalPrice: basePrice,
      discountAmount: promoRes.discountAmount,
      finalPrice: promoRes.finalPrice,
      usageLimit: promoRes.usageLimit,
      remainingCount:
        promoRes.remainingCount !== null && promoRes.remainingCount !== undefined
          ? Math.max(0, Number(promoRes.remainingCount) - (Number(b.promotion_id) === Number(promoRes.promotionId) ? 0 : 1))
          : null,
      message: promoRes.message,
    };
  }

  /**
   * Gỡ Mã giảm giá khỏi đơn đang chờ thanh toán (Payment.jsx)
   */
  async removePromotionFromBooking(bookingId: number) {
    const rows = await executeQuery(`
      SELECT id, booking_code, promotion_id, promo_code, original_price, discount_amount, total_price, payment_status
      FROM bookings
      WHERE id = @id
    `, { id: { type: sql.Int, value: bookingId } });

    if (!rows.length) {
      throw new NotFoundException('Không tìm thấy đơn đặt sân!');
    }

    const b = rows[0];
    if (b.payment_status === 'paid') {
      throw new BadRequestException('Đơn đặt sân đã thanh toán, không thể gỡ mã giảm giá!');
    }

    const basePrice =
      b.original_price && Number(b.original_price) > 0
        ? Number(b.original_price)
        : Number(b.total_price || 0) + Number(b.discount_amount || 0);

    if (b.promotion_id) {
      await this.promotionsService.decrementUsage(Number(b.promotion_id));
    }

    await executeQuery(`
      UPDATE bookings SET
        promotion_id = NULL,
        promo_code = NULL,
        original_price = @origPrice,
        discount_amount = 0,
        total_price = @origPrice,
        updated_at = GETDATE()
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: bookingId },
      origPrice: { type: sql.Decimal(10, 2), value: basePrice },
    });

    return {
      success: true,
      bookingId: b.id,
      bookingCode: b.booking_code,
      originalPrice: basePrice,
      discountAmount: 0,
      finalPrice: basePrice,
      message: 'Đã gỡ mã giảm giá và khôi phục số tiền thanh toán gốc.',
    };
  }

  /**
   * Duyệt đơn đặt sân (Admin)
   */
  async approveBooking(id: number) {
    await executeQuery(`
      UPDATE bookings SET
        booking_status = N'Đã duyệt',
        status = 'confirmed',
        payment_status = 'paid',
        paid_at = ISNULL(paid_at, GETDATE()),
        updated_at = GETDATE()
      WHERE id = @id
    `, { id: { type: sql.Int, value: id } });

    await this.rabbitMQService.publish('booking.approved', { bookingId: id });
    return { success: true, message: 'Duyệt đơn đặt sân thành công!' };
  }

  /**
   * Hủy đơn đặt sân (Admin hoặc Khách hủy ở trang Payment)
   */
  async cancelBooking(id: number) {
    const rows = await executeQuery('SELECT field_id, promotion_id, payment_status, booking_date, start_time, end_time FROM bookings WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });

    await executeQuery(`
      UPDATE bookings SET
        booking_status = N'Đã huỷ',
        status = 'cancelled',
        payment_status = 'cancelled',
        updated_at = GETDATE()
      WHERE id = @id
    `, { id: { type: sql.Int, value: id } });

    if (rows.length > 0) {
      const b = rows[0];
      if (b.promotion_id && b.payment_status !== 'paid') {
        await this.promotionsService.decrementUsage(Number(b.promotion_id));
      }
      const dateStr = b.booking_date instanceof Date ? b.booking_date.toISOString().slice(0, 10) : String(b.booking_date);
      const startStr = typeof b.start_time === 'string' ? b.start_time.slice(0, 5) : '00:00';
      const endStr = typeof b.end_time === 'string' ? b.end_time.slice(0, 5) : '00:00';

      this.courtStatusGateway.broadcastSlotReleased({
        fieldId: b.field_id,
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
    await executeQuery('DELETE FROM bookings WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    return { success: true, message: 'Đã xóa đơn đặt sân thành công!' };
  }

  // --- INTERNAL APIS CHO TRỢ LÝ AI (4-ai-service) ---

  /**
   * AI Tool: Tra cứu lịch trống của sân theo ngày
   */
  async getAvailabilityForAI(fieldId: number, date: string) {
    const booked = await this.getBookedSlots(fieldId, date);
    const fieldInfo = await this.catalogClient.getFieldById(fieldId);

    const allHours = [
      '07:00', '08:00', '09:00', '10:00', '11:00', '12:00',
      '13:00', '14:00', '15:00', '16:00', '17:00', '18:00',
      '19:00', '20:00', '21:00', '22:00'
    ];

    const availableHours = allHours.filter((h) => !booked.bookedSlots.includes(h));

    return {
      success: true,
      fieldId,
      fieldName: fieldInfo?.name || `Sân #${fieldId}`,
      date,
      pricePerHour: fieldInfo?.price_per_hour || 150000,
      totalSlots: allHours.length,
      availableSlotsCount: availableHours.length,
      availableHours,
      bookedHours: booked.bookedSlots,
    };
  }

  /**
   * AI Tool: Giữ chỗ theo yêu cầu người dùng
   */
  async createHoldForAI(body: { fieldId: number; userId: number; date: string; startTime: string; endTime?: string }) {
    let endTime = body.endTime;
    if (!endTime && typeof body.startTime === 'string') {
      const parts = body.startTime.split(':');
      const nextH = parseInt(parts[0], 10) + 1;
      endTime = `${nextH < 10 ? '0' + nextH : nextH}:${parts[1] || '00'}`;
    }

    return this.concurrencyLockService.acquireSlotHold({
      fieldId: body.fieldId,
      userId: body.userId || 1,
      date: body.date,
      startTime: body.startTime,
      endTime: endTime || '00:00',
      durationMinutes: 10,
    });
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
}
