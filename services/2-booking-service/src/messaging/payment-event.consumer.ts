import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import * as amqp from 'amqplib';
import { executeQuery, sql } from '../database/ormconfig';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { CheckInsService } from '../check-ins/check-ins.service';

@Injectable()
export class PaymentEventConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentEventConsumer.name);
  private connection: any = null;
  private channel: any = null;

  private readonly uri = process.env.RABBITMQ_URI || 'amqp://guest:guest@localhost:5672';
  private readonly exchange = 'sporty_events';
  private readonly queueName = 'booking_payment_events_queue';

  constructor(
    private readonly courtStatusGateway: CourtStatusGateway,
    private readonly checkInsService: CheckInsService,
  ) {}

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

      // Lắng nghe các routing keys thanh toán thành công và thất bại
      const routingKeys = [
        'payment.confirmed',
        'payment.succeeded',
        'PaymentConfirmed',
        'payment.failed',
        'PaymentFailed',
      ];

      for (const key of routingKeys) {
        await this.channel.bindQueue(q.queue, this.exchange, key);
      }

      this.logger.log(`[RabbitMQ Consumer] Lắng nghe sự kiện thanh toán trên queue '${this.queueName}'`);

      this.channel.consume(q.queue, async (msg) => {
        if (!msg) return;

        try {
          const contentStr = msg.content.toString();
          const event = JSON.parse(contentStr);
          const routingKey = msg.fields.routingKey;

          this.logger.log(`[RabbitMQ Consumer] Nhận event '${routingKey}': ${contentStr}`);

          if (routingKey.includes('confirmed') || routingKey.includes('succeeded') || routingKey.includes('Confirmed')) {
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
   * Xử lý thanh toán thành công (PaymentConfirmed) có Idempotency chống xử lý trùng
   */
  async handlePaymentConfirmed(event: {
    bookingId?: number;
    bookingCode?: string;
    transactionId?: string;
    paymentMethod?: string;
    amount?: number;
  }) {
    const { bookingId, bookingCode, transactionId, paymentMethod } = event;

    // Tìm booking theo ID hoặc bookingCode
    let query = 'SELECT * FROM bookings WHERE ';
    const params: any = {};
    if (bookingId) {
      query += 'id = @id';
      params.id = { type: sql.Int, value: bookingId };
    } else if (bookingCode) {
      query += 'booking_code = @code';
      params.code = { type: sql.NVarChar, value: bookingCode };
    } else {
      this.logger.warn('[PaymentConfirmed] Thiếu bookingId và bookingCode trong event');
      return;
    }

    const rows = await executeQuery(query, params);
    if (!rows.length) {
      this.logger.warn(`[PaymentConfirmed] Không tìm thấy booking phù hợp: ${JSON.stringify(event)}`);
      return;
    }

    const booking = rows[0];

    // KIỂM TRA IDEMPOTENCY: Nếu đơn đã thanh toán rồi thì bỏ qua
    if (booking.payment_status === 'paid') {
      this.logger.log(`[Idempotent] Đơn #${booking.id} (${booking.booking_code}) đã được thanh toán trước đó. Bỏ qua xử lý lặp.`);
      return;
    }

    // 1. Cập nhật trạng thái đơn đặt sang 'paid' và 'Đã duyệt'
    await executeQuery(`
      UPDATE bookings SET
        payment_status = 'paid',
        booking_status = N'Đã duyệt',
        status = 'confirmed',
        paid_at = GETDATE(),
        payment_transaction_id = @transactionId,
        payment_method = @paymentMethod,
        updated_at = GETDATE()
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: booking.id },
      transactionId: { type: sql.NVarChar, value: transactionId || null },
      paymentMethod: { type: sql.NVarChar, value: paymentMethod || 'QR_BANKING' },
    });

    // 2. Tự động sinh mã Check-in QR một lần
    try {
      await this.checkInsService.generateCheckInToken(booking.id);
    } catch (err: any) {
      this.logger.warn(`Tạo check-in token cho booking ${booking.id} lỗi: ${err.message}`);
    }

    // 3. Đánh dấu giữ chỗ thành công
    await executeQuery(`
      UPDATE booking_holds SET status = 'confirmed'
      WHERE field_id = @fieldId AND booking_date = @date AND status = 'holding'
    `, {
      fieldId: { type: sql.Int, value: booking.field_id },
      date: { type: sql.Date, value: booking.booking_date },
    });

    // 4. Phát sự kiện Socket.io thời gian thực
    const dateStr = booking.booking_date instanceof Date ? booking.booking_date.toISOString().slice(0, 10) : String(booking.booking_date);
    const startStr = typeof booking.start_time === 'string' ? booking.start_time.slice(0, 5) : '00:00';
    const endStr = typeof booking.end_time === 'string' ? booking.end_time.slice(0, 5) : '00:00';

    this.courtStatusGateway.broadcastBookingConfirmed({
      bookingId: booking.id,
      bookingCode: booking.booking_code,
      fieldId: booking.field_id,
      date: dateStr,
      startTime: startStr,
      endTime: endStr,
    });

    this.logger.log(`[PaymentConfirmed] ✅ Hoàn tất cập nhật thanh toán và tạo QR check-in cho đơn #${booking.id}`);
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

    // Giải phóng giữ chỗ
    await executeQuery(`
      UPDATE booking_holds SET status = 'released'
      WHERE field_id = @fieldId AND booking_date = @date AND status = 'holding'
    `, {
      fieldId: { type: sql.Int, value: booking.field_id },
      date: { type: sql.Date, value: booking.booking_date },
    });

    const dateStr = booking.booking_date instanceof Date ? booking.booking_date.toISOString().slice(0, 10) : String(booking.booking_date);
    const startStr = typeof booking.start_time === 'string' ? booking.start_time.slice(0, 5) : '00:00';
    const endStr = typeof booking.end_time === 'string' ? booking.end_time.slice(0, 5) : '00:00';

    this.courtStatusGateway.broadcastSlotReleased({
      fieldId: booking.field_id,
      date: dateStr,
      startTime: startStr,
      endTime: endStr,
    });

    this.logger.log(`[PaymentFailed] Đã hủy đơn và giải phóng slot cho booking #${booking.id}`);
  }
}
