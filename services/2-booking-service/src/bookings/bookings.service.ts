import { Injectable, BadRequestException, NotFoundException, ConflictException, Logger } from '@nestjs/common';
import axios from 'axios';
import { executeQuery, getDbPool, sql } from '../database/ormconfig';
import { RabbitMQService } from '../messaging/rabbitmq.service';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { CatalogClientService } from './catalog-client.service';
import { PromotionsService } from '../promotions/promotions.service';
import { PricingLockService } from '../pricing-lock/pricing-lock.service';
import { ConcurrencyLockService } from '../booking-holds/concurrency-lock.service';

/**
 * Tính đơn giá thực tế của từng khung giờ.
 * Khung giờ cao điểm / Giờ vàng (17h - 21h) có phụ phí chiếu sáng và nhu cầu cao (+20%, làm tròn 10.000đ).
 */
export function calculateSlotPrice(basePrice: number, hourStr: string): number {
  const hour = parseInt(hourStr.split(':')[0], 10);
  if (hour >= 17 && hour <= 21) {
    const raw = basePrice * 1.2;
    return Math.round(raw / 10000) * 10000;
  }
  return basePrice;
}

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
   * Tạo đơn đặt sân chính thức (Hỗ trợ chọn nhiều khung giờ, tính tiền tự động theo từng khung giờ & khóa Concurrency)
   */
  async confirmBooking(body: any) {
    const {
      fieldId,
      userId,
      date,
      slots,
      timeSlots,
      time,
      startTime,
      endTime,
      price,
      notes,
      customerName,
      customerPhone,
      promoCode,
      holdToken,
      lockToken,
    } = body;

    // Chuẩn hóa danh sách các khung giờ được chọn (hỗ trợ cả mảng slots/timeSlots và time đơn)
    let requestedSlots: string[] = [];
    if (Array.isArray(slots) && slots.length > 0) {
      requestedSlots = slots.map(String);
    } else if (Array.isArray(timeSlots) && timeSlots.length > 0) {
      requestedSlots = timeSlots.map(String);
    } else if (time) {
      if (typeof time === 'string' && time.includes(',')) {
        requestedSlots = time.split(',').map((s: string) => s.trim());
      } else {
        requestedSlots = [String(time).trim()];
      }
    } else if (startTime) {
      requestedSlots = [String(startTime).trim()];
    }

    requestedSlots = Array.from(new Set(requestedSlots.map((s) => s.slice(0, 5)))).sort();

    if (!fieldId || !date || requestedSlots.length === 0) {
      throw new BadRequestException('Vui lòng chọn sân, ngày và ít nhất một khung giờ đặt sân!');
    }

    const slotRanges = requestedSlots.map((s) => {
      const parts = s.split(':');
      const startH = parseInt(parts[0], 10);
      const endH = startH + 1;
      const cleanStart = `${startH < 10 ? '0' + startH : startH}:${parts[1] || '00'}:00`;
      const cleanEnd = `${endH < 10 ? '0' + endH : endH}:${parts[1] || '00'}:00`;
      const label = `${cleanStart.slice(0, 5)} - ${cleanEnd.slice(0, 5)}`;
      return { slot: s, cleanStart, cleanEnd, label };
    });

    // 1. Tra cứu thông tin sân từ Catalog Service
    const fieldInfo = await this.catalogClient.getFieldById(Number(fieldId));
    const fieldName = fieldInfo?.name || `Sân #${fieldId}`;
    const branchName = fieldInfo?.branch_name || 'Hệ thống SPORTY';
    const baseFieldPrice = Number(fieldInfo?.price_per_hour || 180000);

    // 2. Tính đơn giá thực tế của từng khung giờ và tổng tiền sân ban đầu tại Backend
    const slotItemsWithPrice = slotRanges.map((r) => {
      const unitPrice = calculateSlotPrice(baseFieldPrice, r.slot);
      return {
        ...r,
        price: unitPrice,
      };
    });

    const calculatedOriginalPrice = slotItemsWithPrice.reduce((sum, item) => sum + item.price, 0);
    const originalPrice = calculatedOriginalPrice;
    let discountAmount = 0;
    let finalPrice = calculatedOriginalPrice;
    let appliedPromoCode: string | null = null;
    let promotionId: number | null = null;

    // 3. Xử lý khuyến mãi nếu có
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
        throw new BadRequestException(err.message || 'Mã khuyến mãi không hợp lệ!');
      }
    }

    // 4. Bắt đầu Transaction kiểm tra xung đột và tạo đơn với Concurrency Lock
    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

    try {
      // Kiểm tra trùng lịch cho TOÀN BỘ các khung giờ đã chọn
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

        // Kiểm tra trong booking_holds (giữ chỗ tạm thời)
        const checkHoldReq = new sql.Request(transaction);
        checkHoldReq.input('fieldId', sql.Int, fieldId);
        checkHoldReq.input('date', sql.Date, date);
        checkHoldReq.input('startTime', sql.NVarChar, r.cleanStart);
        checkHoldReq.input('endTime', sql.NVarChar, r.cleanEnd);

        const conflictHold = await checkHoldReq.query(`
          SELECT TOP 1 id, hold_token
          FROM booking_holds WITH (UPDLOCK, HOLDLOCK)
          WHERE field_id = @fieldId
            AND booking_date = @date
            AND status = 'holding'
            AND expires_at > GETDATE()
            AND ((start_time < CAST(@endTime AS TIME) AND end_time > CAST(@startTime AS TIME)))
        `);

        if (conflictHold.recordset.length > 0) {
          const hold = conflictHold.recordset[0];
          if (!holdToken || hold.hold_token !== holdToken) {
            await transaction.rollback();
            throw new ConflictException(`Khung giờ ${r.slot} đang có người khác thao tác giữ chỗ. Vui lòng chọn lại!`);
          }
        }
      }

      // 5. Sinh mã đơn đặt sân duy nhất: SP + YYYYMMDD + Random
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
      const rand = Math.floor(1000 + Math.random() * 9000);
      const bookingCode = `SP${dateStr}${rand}`;

      const earliestStart = slotRanges[0].cleanStart;
      const latestEnd = slotRanges[slotRanges.length - 1].cleanEnd;
      const timeSlotsStr = requestedSlots.join(', ');
      const totalHours = requestedSlots.length;

      // 6. Chèn vào CSDL bảng bookings
      const insertBookingReq = new sql.Request(transaction);
      insertBookingReq.input('userId', sql.Int, userId || 1);
      insertBookingReq.input('fieldId', sql.Int, fieldId);
      insertBookingReq.input('promoId', sql.Int, promotionId);
      insertBookingReq.input('promoCode', sql.NVarChar, appliedPromoCode);
      insertBookingReq.input('bookingCode', sql.NVarChar, bookingCode);
      insertBookingReq.input('date', sql.Date, date);
      insertBookingReq.input('startTime', sql.NVarChar, earliestStart);
      insertBookingReq.input('endTime', sql.NVarChar, latestEnd);
      insertBookingReq.input('timeSlots', sql.NVarChar, timeSlotsStr);
      insertBookingReq.input('totalHours', sql.Int, totalHours);
      insertBookingReq.input('originalPrice', sql.Decimal(10, 2), originalPrice);
      insertBookingReq.input('discountAmount', sql.Decimal(10, 2), discountAmount);
      insertBookingReq.input('totalPrice', sql.Decimal(10, 2), finalPrice);
      insertBookingReq.input('customerName', sql.NVarChar, customerName || null);
      insertBookingReq.input('customerPhone', sql.NVarChar, customerPhone || null);
      insertBookingReq.input('fieldName', sql.NVarChar, fieldName);
      insertBookingReq.input('branchName', sql.NVarChar, branchName);
      insertBookingReq.input('notes', sql.NVarChar, notes || null);

      const insertBookingQuery = `
        INSERT INTO bookings (
          user_id, field_id, promotion_id, promo_code, booking_code, booking_date, start_time, end_time,
          time_slots, total_hours, original_price, discount_amount, total_price, booking_status, status,
          payment_status, payment_method, customer_name, customer_phone, field_name, branch_name, notes,
          created_at, updated_at
        )
        OUTPUT INSERTED.id
        VALUES (
          @userId, @fieldId, @promoId, @promoCode, @bookingCode, @date, CAST(@startTime AS TIME), CAST(@endTime AS TIME),
          @timeSlots, @totalHours, @originalPrice, @discountAmount, @totalPrice, N'Chờ thanh toán', 'pending',
          'pending_payment', N'QR_BANKING', @customerName, @customerPhone, @fieldName, @branchName, @notes,
          GETDATE(), GETDATE()
        )
      `;
      const insertBookingRes = await insertBookingReq.query(insertBookingQuery);
      const bookingId = insertBookingRes.recordset[0]?.id;

      // 7. Chèn từng khung giờ vào bảng booking_items
      for (const item of slotItemsWithPrice) {
        const itemReq = new sql.Request(transaction);
        itemReq.input('bookingId', sql.Int, bookingId);
        itemReq.input('fieldId', sql.Int, fieldId);
        itemReq.input('bookingDate', sql.Date, date);
        itemReq.input('startTime', sql.NVarChar, item.cleanStart);
        itemReq.input('endTime', sql.NVarChar, item.cleanEnd);
        itemReq.input('slotLabel', sql.NVarChar, item.label);
        itemReq.input('price', sql.Decimal(10, 2), item.price);

        await itemReq.query(`
          INSERT INTO booking_items (booking_id, field_id, booking_date, start_time, end_time, slot_label, price, created_at)
          VALUES (@bookingId, @fieldId, @bookingDate, CAST(@startTime AS TIME), CAST(@endTime AS TIME), @slotLabel, @price, GETDATE())
        `);
      }

      // Tăng số lượt sử dụng voucher nếu có
      if (promotionId) {
        const promoUsageReq = new sql.Request(transaction);
        promoUsageReq.input('promoId', sql.Int, promotionId);
        await promoUsageReq.query(`
          UPDATE promotions SET used_count = ISNULL(used_count, 0) + 1, updated_at = GETDATE()
          WHERE id = @promoId
        `);
      }

      // 8. Cập nhật booking_holds thành confirmed nếu có holdToken
      if (holdToken) {
        const holdReq = new sql.Request(transaction);
        holdReq.input('token', sql.NVarChar, holdToken);
        await holdReq.query(`UPDATE booking_holds SET status = 'confirmed' WHERE hold_token = @token`);
      }

      // Commit toàn bộ Transaction một cách nguyên tử (Atomic)
      await transaction.commit();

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
        slots: requestedSlots,
        timeSlots: timeSlotsStr,
        totalHours,
        startTime: earliestStart.slice(0, 5),
        endTime: latestEnd.slice(0, 5),
        fieldName,
        branchName,
      };

      await this.rabbitMQService.publish('booking.created', eventPayload);

      for (const s of requestedSlots) {
        const endH = parseInt(s.split(':')[0], 10) + 1;
        this.courtStatusGateway.broadcastBookingConfirmed({
          bookingId,
          bookingCode,
          fieldId,
          date,
          startTime: s,
          endTime: `${endH < 10 ? '0' + endH : endH}:00`,
        });
      }

      return {
        success: true,
        message: 'Đặt sân thành công! Chuyển sang thanh toán.',
        bookingId,
        bookingCode,
        originalPrice,
        discountAmount,
        finalPrice,
        promoCode: appliedPromoCode,
        slots: requestedSlots,
        totalHours,
        slotDetails: slotItemsWithPrice.map((i) => ({
          slot: i.slot,
          label: i.label,
          price: i.price,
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
          promo_code: appliedPromoCode,
          total_price: finalPrice,
          booking_status: 'Chờ thanh toán',
          status: 'pending',
          payment_status: 'pending_payment',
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
   * Tổng hợp trạng thái trống / đã có lịch / hết sân của các sân theo ngày (FieldList.jsx)
   */
  async getFieldsAvailabilityByDate(date?: string) {
    const targetDate = date || new Date().toISOString().slice(0, 10);
    // Đếm số khung giờ đã được đặt từ cả booking_items và bookings cũ
    const rows = await executeQuery(`
      SELECT field_id, COUNT(*) as booked_count
      FROM (
        SELECT bi.field_id, bi.booking_date, bi.start_time
        FROM booking_items bi
        JOIN bookings b ON bi.booking_id = b.id
        WHERE b.booking_date = @date
          AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
        UNION
        SELECT b.field_id, b.booking_date, b.start_time
        FROM bookings b
        WHERE b.booking_date = @date
          AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
          AND NOT EXISTS (SELECT 1 FROM booking_items bi WHERE bi.booking_id = b.id)
      ) active_slots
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
   * Lấy danh sách các khung giờ đã được đặt của sân theo ngày và bảng giá từng khung giờ (phục vụ BookingModal.jsx)
   * Trả về định dạng: { success: true, basePrice, slotPrices, peakHours, bookedSlots: ['08:00', '18:00', ...] }
   */
  async getBookedSlots(fieldId: number, date: string) {
    // 1. Lấy từ Booking Items (các đơn đặt nhiều khung giờ)
    const bookingItems = await executeQuery(`
      SELECT bi.start_time, bi.end_time
      FROM booking_items bi
      JOIN bookings b ON bi.booking_id = b.id
      WHERE b.field_id = @fieldId
        AND b.booking_date = @date
        AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
    `, {
      fieldId: { type: sql.Int, value: fieldId },
      date: { type: sql.Date, value: date },
    });

    // 2. Lấy từ Bookings đơn lẻ cũ (chưa qua booking_items nếu có)
    const legacyBookings = await executeQuery(`
      SELECT b.start_time, b.end_time, b.booking_status, b.status
      FROM bookings b
      WHERE b.field_id = @fieldId
        AND b.booking_date = @date
        AND b.booking_status NOT IN (N'Đã huỷ', 'cancelled', N'Hết hạn')
        AND NOT EXISTS (SELECT 1 FROM booking_items bi WHERE bi.booking_id = b.id)
    `, {
      fieldId: { type: sql.Int, value: fieldId },
      date: { type: sql.Date, value: date },
    });

    // 3. Lấy từ Booking Holds đang giữ chỗ tạm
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

    const parseHour = (val: any): number => {
      if (!val) return 0;
      if (typeof val === 'string') return parseInt(val.slice(0, 2), 10);
      if (val instanceof Date) return val.getUTCHours();
      return parseInt(String(val).slice(0, 2), 10);
    };

    const addSlotsBetween = (startVal: any, endVal: any) => {
      const startH = parseHour(startVal);
      let endH = parseHour(endVal);
      if (endH <= startH) endH = startH + 1;
      for (let h = startH; h < endH; h++) {
        bookedSet.add(`${h < 10 ? '0' + h : h}:00`);
      }
    };

    bookingItems.forEach((bi) => addSlotsBetween(bi.start_time, bi.end_time));
    legacyBookings.forEach((b) => addSlotsBetween(b.start_time, b.end_time));
    holds.forEach((h) => addSlotsBetween(h.start_time, h.end_time));

    const bookedSlots = Array.from(bookedSet).sort();

    // 4. Lấy đơn giá thực tế theo từng khung giờ từ hệ thống Catalog
    const fieldInfo = await this.catalogClient.getFieldById(fieldId);
    const basePrice = Number(fieldInfo?.price_per_hour || 180000);

    const slotPrices: Record<string, number> = {};
    const peakHours: string[] = [];
    for (let i = 7; i <= 22; i++) {
      const hourStr = `${i < 10 ? '0' + i : i}:00`;
      const price = calculateSlotPrice(basePrice, hourStr);
      slotPrices[hourStr] = price;
      if (i >= 17 && i <= 21) {
        peakHours.push(hourStr);
      }
    }

    return {
      success: true,
      fieldId,
      fieldName: fieldInfo?.name || `Sân #${fieldId}`,
      date,
      basePrice,
      slotPrices,
      peakHours,
      bookedSlots,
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
             field_name, booking_date, start_time, end_time, time_slots, total_hours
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

    const items = await executeQuery(`
      SELECT id, start_time, end_time, slot_label, price
      FROM booking_items
      WHERE booking_id = @id
      ORDER BY start_time ASC
    `, { id: { type: sql.Int, value: bookingId } });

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
      time_slots: b.time_slots || null,
      total_hours: b.total_hours || items.length || 1,
      items: items.map((it: any) => ({
        id: it.id,
        label: it.slot_label,
        startTime: typeof it.start_time === 'string' ? it.start_time.slice(0, 5) : '00:00',
        endTime: typeof it.end_time === 'string' ? it.end_time.slice(0, 5) : '00:00',
        price: Number(it.price),
      })),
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

      const items = await executeQuery(`SELECT start_time, end_time FROM booking_items WHERE booking_id = @id`, {
        id: { type: sql.Int, value: id },
      });

      if (items.length > 0) {
        for (const it of items) {
          const s = typeof it.start_time === 'string' ? it.start_time.slice(0, 5) : '00:00';
          const e = typeof it.end_time === 'string' ? it.end_time.slice(0, 5) : '00:00';
          this.courtStatusGateway.broadcastSlotReleased({
            fieldId: b.field_id,
            date: dateStr,
            startTime: s,
            endTime: e,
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
