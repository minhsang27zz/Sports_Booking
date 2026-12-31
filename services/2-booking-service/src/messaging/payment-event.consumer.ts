import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import * as amqp from 'amqplib';
import { executeQuery, sql } from '../database/ormconfig';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { CheckInsService } from '../check-ins/check-ins.service';
import { formatDbDate, formatDbTime } from '../bookings/slot-pricing.helper';

@Injectable()
export class PaymentEventConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentEventConsumer.name);
  private connection: any = null;
  private channel: any = null;

  private readonly uri = process.env.RABBITMQ_URI || 'amqp://guest:guest@localhost:5672';
  private readonly exchange = 'sporty_events';
  private readonly queueName = 'booking_payment_events_queue';
  private tournamentPaymentHandler: ((event: any) => Promise<any>) | null = null;
  private bookingPaidHandler:
    | ((info: { bookingId: number; userId: number; paidAmount: number; bookingCode?: string | null }) => Promise<any>)
    | null = null;

  constructor(
    private readonly courtStatusGateway: CourtStatusGateway,
    private readonly checkInsService: CheckInsService,
  ) {}

  registerTournamentPaymentHandler(handler: (event: any) => Promise<any>) {
    this.tournamentPaymentHandler = handler;
  }

  registerBookingPaidHandler(
    handler: (info: { bookingId: number; userId: number; paidAmount: number; bookingCode?: string | null }) => Promise<any>,
  ) {
    this.bookingPaidHandler = handler;
  }

  async triggerBookingPaidPostActions(info: {
    bookingId: number;
    userId: number;
    paidAmount: number;
    bookingCode?: string | null;
  }) {
    if (!this.bookingPaidHandler) return;
    try {
      await this.bookingPaidHandler(info);
    } catch (err: any) {
      this.logger.warn(`[PaymentEventConsumer] BookingPaid post-action warning: ${err.message}`);
    }
  }

  async handleTournamentPaymentEvent(event: any) {
    if (!this.tournamentPaymentHandler) {
      this.logger.warn('[RabbitMQ Consumer] Chưa đăng ký tournamentPaymentHandler để xử lý thanh toán giải đấu!');
      return { handled: false, reason: 'HANDLER_NOT_REGISTERED' };
    }
    return this.tournamentPaymentHandler(event);
  }

  async onModuleInit() {
    await this.startConsumer();
  }

  async onModuleDestroy() {
    try {
      if (this.channel) await this.channel.close();
      if (this.connection) await this.connection.close();
    } catch {
      // Ignore
    }
  }

  private async startConsumer() {
    try {
      this.connection = await amqp.connect(this.uri);
      this.channel = await this.connection.createChannel();

      await this.channel.assertExchange(this.exchange, 'topic', { durable: true });
      const q = await this.channel.assertQueue(this.queueName, { durable: true });

      // Lắng nghe các routing keys thanh toán thành công, thất bại và lệ phí giải đấu (REG...)
      const routingKeys = [
        'payment.confirmed',
        'payment.succeeded',
        'PaymentConfirmed',
        'payment.failed',
        'PaymentFailed',
        'tournament.payment.confirmed',
        'TournamentPaymentConfirmed',
      ];

      for (const key of routingKeys) {
        await this.channel.bindQueue(q.queue, this.exchange, key);
      }

      this.logger.log(`[RabbitMQ Consumer] Lắng nghe sự kiện thanh toán & giải đấu trên queue '${this.queueName}'`);

      this.channel.consume(q.queue, async (msg) => {
        if (!msg) return;

        try {
          const contentStr = msg.content.toString();
          const event = JSON.parse(contentStr);
          const routingKey = msg.fields.routingKey;

          this.logger.log(`[RabbitMQ Consumer] Nhận event '${routingKey}': ${contentStr}`);

          const isTournamentEvent =
            routingKey === 'tournament.payment.confirmed' ||
            routingKey === 'TournamentPaymentConfirmed' ||
            event?.eventType === 'tournament.payment.confirmed' ||
            Boolean(event?.registrationCode || event?.registration_code) ||
            /^REG[A-Z0-9]{6,32}$/i.test(String(event?.bookingCode || event?.booking_code || '').trim());

          if (isTournamentEvent) {
            await this.handleTournamentPaymentEvent(event);
          } else if (routingKey.includes('confirmed') || routingKey.includes('succeeded') || routingKey.includes('Confirmed')) {
            await this.handlePaymentConfirmed(event);
          } else if (routingKey.includes('failed') || routingKey.includes('Failed')) {
            await this.handlePaymentFailed(event);
          }

          this.channel?.ack(msg);
        } catch (err: any) {
          this.logger.error(`[RabbitMQ Consumer] Lỗi xử lý event: ${err.message}`);
          // ack để tránh loop vô tận nếu payload lỗi
          this.channel?.ack(msg);
        }
      });
    } catch (err: any) {
      this.logger.warn(`[RabbitMQ Consumer] Không thể kết nối tới RabbitMQ: ${err.message}. Chuyển sang chế độ Fallback.`);
    }
  }

  /**
   * Xử lý thanh toán thành công (PaymentConfirmed) có Idempotency tuyệt đối chống xử lý trùng,
   * kế thừa campaign/voucher/bonus perks từ booking_holds, cập nhật nguyên tử metrics chiến dịch
   * (used_count + 1, revenue_generated + paidAmount), phát Socket.io 'marketing:metrics_updated',
   * và sinh mã QR Check-in kế thừa bonus perks.
   */
  async handlePaymentConfirmed(event: {
    bookingId?: number;
    booking_id?: number;
    bookingCode?: string;
    booking_code?: string;
    transactionId?: string;
    transaction_id?: string;
    paymentMethod?: string;
    payment_method?: string;
    amount?: number;
    paidAmount?: number;
    paid_amount?: number;
  }) {
    const rawRegCode = (event as any)?.registrationCode ?? (event as any)?.registration_code;
    const rawAnyCode = String(rawRegCode || event?.bookingCode || event?.booking_code || '').trim();
    if (rawRegCode || /^REG[A-Z0-9]{6,32}$/i.test(rawAnyCode)) {
      return this.handleTournamentPaymentEvent({
        ...event,
        registrationCode: rawRegCode || rawAnyCode,
      });
    }

    const bookingId = event?.bookingId ?? event?.booking_id;
    const bookingCode = event?.bookingCode ?? event?.booking_code;
    const transactionId = event?.transactionId ?? event?.transaction_id;
    const paymentMethod = event?.paymentMethod ?? event?.payment_method;
    const rawAmount = event?.amount ?? event?.paidAmount ?? event?.paid_amount;

    // Tìm booking theo ID hoặc bookingCode
    let query = 'SELECT * FROM bookings WHERE ';
    const params: any = {};
    if (bookingId) {
      query += 'id = @id';
      params.id = { type: sql.Int, value: Number(bookingId) };
    } else if (bookingCode) {
      query += 'booking_code = @code';
      params.code = { type: sql.NVarChar, value: String(bookingCode).trim() };
    } else {
      this.logger.warn('[PaymentConfirmed] Thiếu bookingId và bookingCode trong event');
      return { idempotent: false, skipped: true, reason: 'missing_booking_identifier' };
    }

    const rows = await executeQuery(query, params);
    if (!rows.length) {
      this.logger.warn(`[PaymentConfirmed] Không tìm thấy booking phù hợp: ${JSON.stringify(event)}`);
      return { idempotent: false, skipped: true, reason: 'booking_not_found' };
    }

    const booking = rows[0];

    // KIỂM TRA IDEMPOTENCY #1: Nếu đơn đã thanh toán rồi thì bỏ qua ngay lập tức
    if (booking.payment_status === 'paid') {
      this.logger.log(
        `[Idempotent] Đơn #${booking.id} (${booking.booking_code}) đã được thanh toán trước đó. Bỏ qua xử lý lặp.`,
      );
      return {
        idempotent: true,
        skipped: true,
        bookingId: booking.id,
        bookingCode: booking.booking_code,
        paymentStatus: 'paid',
        metricsUpdated: false,
      };
    }

    // 1. Kế thừa campaign/voucher/perks từ booking -> fallback sang booking_holds / pricing_locks / promotions nếu còn trống
    let appliedCampaignCode: string | null = booking.applied_campaign_code || null;
    let appliedVoucherCode: string | null = booking.applied_voucher_code || booking.promo_code || null;
    let voucherDiscountAmount = Number(booking.voucher_discount_amount ?? booking.discount_amount ?? 0);
    let bonusPerksJson: string | null = booking.bonus_perks_json || null;
    let promotionId: number | null = booking.promotion_id ? Number(booking.promotion_id) : null;

    if ((!appliedCampaignCode || !appliedVoucherCode || !bonusPerksJson) && (booking.hold_token || booking.lock_token)) {
      try {
        const holdRows = await executeQuery(
          `
          SELECT TOP 1 applied_campaign_code, applied_voucher_code, voucher_discount_amount, bonus_perks_json
          FROM booking_holds
          WHERE (@holdToken IS NOT NULL AND hold_token = @holdToken)
             OR (@lockToken IS NOT NULL AND lock_token = @lockToken)
          ORDER BY LEN(hold_token) ASC, id ASC
          `,
          {
            holdToken: { type: sql.NVarChar, value: booking.hold_token || null },
            lockToken: { type: sql.NVarChar, value: booking.lock_token || null },
          },
        );
        if (holdRows.length > 0) {
          appliedCampaignCode = appliedCampaignCode || holdRows[0].applied_campaign_code || null;
          appliedVoucherCode = appliedVoucherCode || holdRows[0].applied_voucher_code || null;
          if (!voucherDiscountAmount && holdRows[0].voucher_discount_amount) {
            voucherDiscountAmount = Number(holdRows[0].voucher_discount_amount);
          }
          bonusPerksJson = bonusPerksJson || holdRows[0].bonus_perks_json || null;
        }
      } catch (err: any) {
        this.logger.warn(`[PaymentConfirmed] Fallback đọc booking_holds cảnh báo: ${err.message}`);
      }
    }

    // 2. Cập nhật trạng thái đơn đặt sang 'paid' & 'Đã duyệt' nguyên tử (chống race-condition từ 2 routing keys RabbitMQ song song)
    const paidUpdateRows = await executeQuery(
      `
      UPDATE bookings SET
        payment_status = 'paid',
        booking_status = N'Đã duyệt',
        status = 'confirmed',
        paid_at = ISNULL(paid_at, GETDATE()),
        payment_transaction_id = COALESCE(@transactionId, payment_transaction_id),
        payment_method = @paymentMethod,
        applied_campaign_code = COALESCE(applied_campaign_code, @appliedCampaignCode),
        applied_voucher_code = COALESCE(applied_voucher_code, @appliedVoucherCode),
        voucher_discount_amount = CASE WHEN ISNULL(voucher_discount_amount, 0) > 0 THEN voucher_discount_amount ELSE @voucherDiscountAmount END,
        bonus_perks_json = COALESCE(bonus_perks_json, @bonusPerksJson),
        updated_at = GETDATE()
      OUTPUT INSERTED.id
      WHERE id = @id AND ISNULL(payment_status, '') <> 'paid'
      `,
      {
        id: { type: sql.Int, value: booking.id },
        transactionId: { type: sql.NVarChar, value: transactionId || null },
        paymentMethod: { type: sql.NVarChar, value: paymentMethod || 'QR_BANKING' },
        appliedCampaignCode: { type: sql.VarChar(64), value: appliedCampaignCode },
        appliedVoucherCode: { type: sql.VarChar(64), value: appliedVoucherCode },
        voucherDiscountAmount: { type: sql.Decimal(18, 2), value: voucherDiscountAmount },
        bonusPerksJson: { type: sql.NVarChar(1000), value: bonusPerksJson },
      },
    );

    if (!paidUpdateRows.length) {
      this.logger.log(
        `[Idempotent Race Guard] Đơn #${booking.id} (${booking.booking_code}) vừa được luồng song song xác nhận thanh toán. Bỏ qua lặp.`,
      );
      return {
        idempotent: true,
        skipped: true,
        bookingId: booking.id,
        bookingCode: booking.booking_code,
        paymentStatus: 'paid',
        metricsUpdated: false,
      };
    }

    // 3. Idempotent Atomic Promotion Metrics Update (used_count + 1, revenue_generated + paidAmount)
    const paidAmount =
      rawAmount !== undefined && rawAmount !== null && Number.isFinite(Number(rawAmount)) && Number(rawAmount) > 0
        ? Number(rawAmount)
        : Number(booking.total_price || 0);

    let metricsUpdated = false;
    let updatedPromoMetrics: any = null;

    if ((appliedCampaignCode || appliedVoucherCode || promotionId) && !booking.promo_metrics_counted) {
      try {
        const claimRows = await executeQuery(
          `
          UPDATE bookings
          SET promo_metrics_counted = 1, updated_at = GETDATE()
          OUTPUT INSERTED.id
          WHERE id = @id AND ISNULL(promo_metrics_counted, 0) = 0
          `,
          { id: { type: sql.Int, value: booking.id } },
        );

        if (claimRows.length === 1) {
          const targetPromoRows = await executeQuery(
            `
            SELECT TOP 1 id
            FROM dbo.promotions
            WHERE (@promoId IS NOT NULL AND id = @promoId)
               OR (@campaignCode IS NOT NULL AND campaign_code = @campaignCode)
               OR (@voucherCode IS NOT NULL AND (UPPER(voucher_code) = @voucherCode OR UPPER(code) = @voucherCode))
            ORDER BY CASE
                       WHEN @promoId IS NOT NULL AND id = @promoId THEN 0
                       WHEN @campaignCode IS NOT NULL AND campaign_code = @campaignCode THEN 1
                       ELSE 2
                     END, id DESC
            `,
            {
              promoId: { type: sql.Int, value: promotionId },
              campaignCode: { type: sql.VarChar(64), value: appliedCampaignCode },
              voucherCode: {
                type: sql.NVarChar(64),
                value: appliedVoucherCode ? appliedVoucherCode.trim().toUpperCase() : null,
              },
            },
          );

          if (targetPromoRows.length > 0) {
            const targetPromoId = Number(targetPromoRows[0].id);
            const promoUpdateRows = await executeQuery(
              `
              UPDATE dbo.promotions
              SET used_count = ISNULL(used_count, 0) + 1,
                  revenue_generated = ISNULL(revenue_generated, 0) + @paidAmount,
                  updated_at = GETDATE()
              OUTPUT INSERTED.id, INSERTED.campaign_code, INSERTED.code, INSERTED.voucher_code,
                     INSERTED.used_count, INSERTED.revenue_generated, INSERTED.usage_limit, INSERTED.lifecycle_status
              WHERE id = @promoId
              `,
              {
                promoId: { type: sql.Int, value: targetPromoId },
                paidAmount: { type: sql.Decimal(18, 2), value: paidAmount },
              },
            );

            if (promoUpdateRows.length > 0) {
              metricsUpdated = true;
              const p = promoUpdateRows[0];
              updatedPromoMetrics = {
                promotionId: Number(p.id),
                campaignCode: p.campaign_code || appliedCampaignCode || null,
                voucherCode: p.voucher_code || p.code || appliedVoucherCode || null,
                usedCount: Number(p.used_count || 0),
                revenueGenerated: Number(p.revenue_generated || 0),
                usageLimit: p.usage_limit !== null && p.usage_limit !== undefined ? Number(p.usage_limit) : null,
                lifecycleStatus: p.lifecycle_status || 'ACTIVE',
                bookingId: booking.id,
                bookingCode: booking.booking_code,
                paidAmount,
                timestamp: new Date().toISOString(),
              };

              // Phát sự kiện Socket.io 'marketing:metrics_updated'
              try {
                this.courtStatusGateway.broadcastMarketingMetricsUpdated(updatedPromoMetrics);
              } catch (sockErr: any) {
                this.logger.warn(`[PaymentConfirmed] Socket marketing:metrics_updated warning: ${sockErr.message}`);
              }

              this.logger.log(
                `[PaymentConfirmed] 📊 Đã cộng metrics chiến dịch ${updatedPromoMetrics.campaignCode || updatedPromoMetrics.voucherCode}: used_count=${updatedPromoMetrics.usedCount}, revenue_generated=${updatedPromoMetrics.revenueGenerated}đ`,
              );
            }
          }
        }
      } catch (metricErr: any) {
        this.logger.error(`[PaymentConfirmed] Lỗi cập nhật metrics khuyến mãi cho đơn #${booking.id}: ${metricErr.message}`);
      }
    }

    // 4. Tự động sinh mã Check-in QR một lần (kế thừa applied_campaign_code & bonus_perks_json vào dbo.check_ins)
    let checkInToken: string | null = null;
    try {
      const qrRes = await this.checkInsService.generateCheckInToken(booking.id);
      checkInToken = qrRes?.token || null;
    } catch (err: any) {
      this.logger.warn(`Tạo check-in token cho booking ${booking.id} lỗi: ${err.message}`);
    }

    const dateStr = formatDbDate(booking.booking_date);
    const startStr = formatDbTime(booking.start_time);
    const endStr = formatDbTime(booking.end_time);

    // 5. Đánh dấu giữ chỗ thành công (chỉ cập nhật đúng hold của đơn này, bảo toàn In-flight Hold của khách khác)
    if (booking.hold_token || booking.lock_token) {
      await executeQuery(
        `
        UPDATE booking_holds SET status = 'confirmed'
        WHERE status = 'holding'
          AND (
            (@holdToken IS NOT NULL AND (hold_token = @holdToken OR hold_token LIKE @holdTokenPrefix))
            OR (@lockToken IS NOT NULL AND lock_token = @lockToken)
          )
        `,
        {
          holdToken: { type: sql.NVarChar, value: booking.hold_token || null },
          holdTokenPrefix: { type: sql.NVarChar, value: booking.hold_token ? `${booking.hold_token}#%` : null },
          lockToken: { type: sql.NVarChar, value: booking.lock_token || null },
        },
      );
    } else {
      await executeQuery(
        `
        UPDATE booking_holds SET status = 'confirmed'
        WHERE field_id = @fieldId AND booking_date = @date AND user_id = @userId
          AND start_time >= CAST(@startTime AS TIME) AND end_time <= CAST(@endTime AS TIME)
          AND status = 'holding'
        `,
        {
          fieldId: { type: sql.Int, value: booking.field_id },
          date: { type: sql.Date, value: booking.booking_date },
          userId: { type: sql.Int, value: booking.user_id },
          startTime: { type: sql.NVarChar, value: `${startStr}:00` },
          endTime: { type: sql.NVarChar, value: `${endStr}:00` },
        },
      );
    }

    // 6. Phát sự kiện Socket.io thời gian thực
    this.courtStatusGateway.broadcastBookingConfirmed({
      bookingId: booking.id,
      bookingCode: booking.booking_code,
      fieldId: booking.field_id,
      date: dateStr,
      startTime: startStr,
      endTime: endStr,
    });
    this.courtStatusGateway.broadcastPaymentConfirmed({
      bookingId: booking.id,
      bookingCode: booking.booking_code,
      userId: Number(booking.user_id || 0) || null,
      fieldId: booking.field_id,
      fieldName: booking.field_name || null,
      date: dateStr,
      startTime: startStr,
      endTime: endStr,
      paidAmount,
      paymentMethod: paymentMethod || 'QR_BANKING',
    });
    this.courtStatusGateway.broadcastBookingUpdated({
      bookingId: booking.id,
      bookingCode: booking.booking_code,
      userId: Number(booking.user_id || 0) || null,
      fieldId: booking.field_id,
      fieldName: booking.field_name || null,
      branchName: booking.branch_name || null,
      date: dateStr,
      startTime: startStr,
      endTime: endStr,
      totalPrice: paidAmount,
      bookingStatus: 'Đã duyệt',
      status: 'confirmed',
      paymentStatus: 'paid',
      action: 'payment_confirmed',
    });

    // 7. Phase 4: Tích điểm Loyalty + Kích hoạt thưởng đôi Referral cho đơn thanh toán đầu tiên (> 0đ)
    await this.triggerBookingPaidPostActions({
      bookingId: Number(booking.id),
      userId: Number(booking.user_id || 0),
      paidAmount,
      bookingCode: booking.booking_code || null,
    });

    this.logger.log(
      `[PaymentConfirmed] ✅ Hoàn tất cập nhật thanh toán, metrics=${metricsUpdated}, QR=${checkInToken || 'n/a'} cho đơn #${booking.id}`,
    );

    return {
      idempotent: false,
      skipped: false,
      bookingId: booking.id,
      bookingCode: booking.booking_code,
      paymentStatus: 'paid',
      paidAmount,
      metricsUpdated,
      promoMetrics: updatedPromoMetrics,
      checkInToken,
    };
  }

  /**
   * Xử lý thanh toán thất bại hoặc hết hạn (PaymentFailed)
   */
  async handlePaymentFailed(event: { bookingId?: number; bookingCode?: string; reason?: string }) {
    const { bookingId, bookingCode, reason } = event;

    let query = 'SELECT * FROM bookings WHERE ';
    const params: any = {};
    if (bookingId) {
      query += 'id = @id';
      params.id = { type: sql.Int, value: bookingId };
    } else if (bookingCode) {
      query += 'booking_code = @code';
      params.code = { type: sql.NVarChar, value: bookingCode };
    } else {
      return;
    }

    const rows = await executeQuery(query, params);
    if (!rows.length) return;
    const booking = rows[0];

    // Cập nhật trạng thái đơn sang failed
    await executeQuery(`
      UPDATE bookings SET
        payment_status = 'failed',
        booking_status = N'Đã huỷ',
        status = 'cancelled',
        notes = @reason,
        updated_at = GETDATE()
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: booking.id },
      reason: { type: sql.NVarChar, value: reason || 'Thanh toán không thành công hoặc hết hạn' },
    });

    const dateStr = formatDbDate(booking.booking_date);
    const startStr = formatDbTime(booking.start_time);
    const endStr = formatDbTime(booking.end_time);

    // Giải phóng giữ chỗ (chỉ giải phóng hold thuộc đơn này, không chạm In-flight Hold của khách khác)
    if (booking.hold_token || booking.lock_token) {
      await executeQuery(`
        UPDATE booking_holds SET status = 'released'
        WHERE status = 'holding'
          AND (
            (@holdToken IS NOT NULL AND (hold_token = @holdToken OR hold_token LIKE @holdTokenPrefix))
            OR (@lockToken IS NOT NULL AND lock_token = @lockToken)
          )
      `, {
        holdToken: { type: sql.NVarChar, value: booking.hold_token || null },
        holdTokenPrefix: { type: sql.NVarChar, value: booking.hold_token ? `${booking.hold_token}#%` : null },
        lockToken: { type: sql.NVarChar, value: booking.lock_token || null },
      });
    } else {
      await executeQuery(`
        UPDATE booking_holds SET status = 'released'
        WHERE field_id = @fieldId AND booking_date = @date AND user_id = @userId
          AND start_time >= CAST(@startTime AS TIME) AND end_time <= CAST(@endTime AS TIME)
          AND status = 'holding'
      `, {
        fieldId: { type: sql.Int, value: booking.field_id },
        date: { type: sql.Date, value: booking.booking_date },
        userId: { type: sql.Int, value: booking.user_id },
        startTime: { type: sql.NVarChar, value: `${startStr}:00` },
        endTime: { type: sql.NVarChar, value: `${endStr}:00` },
      });
    }

    this.courtStatusGateway.broadcastSlotReleased({
      fieldId: booking.field_id,
      date: dateStr,
      startTime: startStr,
      endTime: endStr,
    });
    this.courtStatusGateway.broadcastBookingCancelled({
      bookingId: booking.id,
      bookingCode: booking.booking_code,
      userId: Number(booking.user_id || 0) || null,
      fieldId: booking.field_id,
      date: dateStr,
      startTime: startStr,
      endTime: endStr,
    });

    this.logger.log(`[PaymentFailed] Đã hủy đơn và giải phóng slot cho booking #${booking.id}`);
  }
}
