import { Injectable, BadRequestException, UnauthorizedException, Logger, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../database/ormconfig';
import { IdempotencyService } from './idempotency.service';
import { PaymentEventPublisher } from '../messaging/payment-event.publisher';
import axios from 'axios';

@Injectable()
export class SepayWebhookService {
  private readonly logger = new Logger(SepayWebhookService.name);
  private readonly webhookSecret = process.env.SEPAY_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET || process.env.SEPAY_API_KEY || '';
  private readonly bookingServiceUrl = process.env.BOOKING_SERVICE_URL || 'http://localhost:5002';

  constructor(
    private readonly idempotencyService: IdempotencyService,
    private readonly paymentEventPublisher: PaymentEventPublisher,
  ) {}

  /**
   * Xác thực chữ ký / Khóa bảo mật Webhook từ SePay Gateway
   */
  validateWebhookAuth(authHeader?: string, queryKey?: string, isSimulation?: boolean): boolean {
    if (isSimulation) return true;
    // Nếu môi trường không cấu hình bí mật webhook, cho phép qua ở chế độ phát triển
    if (!this.webhookSecret) {
      return true;
    }

    if (authHeader) {
      const cleanHeader = authHeader.replace(/^(Apikey|Bearer)\s+/i, '').trim();
      if (cleanHeader === this.webhookSecret.trim()) {
        return true;
      }
    }

    if (queryKey && queryKey.trim() === this.webhookSecret.trim()) {
      return true;
    }

    return false;
  }

  /**
   * Xử lý Webhook SePay với Idempotent Lock và Parameterized Queries
   */
  async handleWebhook(payload: any, ipAddress?: string, authHeader?: string) {
    this.logger.log(`[SePay Webhook] Tiếp nhận webhook từ IP: ${ipAddress || 'unknown'}, payload: ${JSON.stringify(payload)}`);

    // 1. Kiểm tra xác thực bảo mật
    const isSim = Boolean(payload?.isSimulation);
    if (this.webhookSecret && !this.validateWebhookAuth(authHeader, payload?.apiKey, isSim)) {
      this.logger.warn(`[SePay Webhook] ❌ Từ chối webhook do sai khóa xác thực.`);
      throw new UnauthorizedException('Khóa xác thực SePay Webhook không hợp lệ!');
    }

    const txId = payload.id || payload.transaction_id || payload.referenceCode;
    const referenceCode = txId ? String(txId) : `TX_${Date.now()}`;
    const amount = Number(payload.transferAmount || payload.amount || 0);
    const rawContent = payload.content || payload.description || '';

    // 2. Kiểm tra Idempotency chống ghi nhận thanh toán hai lần
    const lockResult = await this.idempotencyService.acquireWebhookLock(referenceCode, payload, ipAddress);
    if (lockResult.isDuplicate) {
      this.logger.warn(`[SePay Webhook] ⚠️ Webhook bị lặp cho mã GD: ${referenceCode}. Trả về 200 OK Idempotent.`);
      return {
        success: true,
        message: 'Giao dịch đã được ghi nhận trước đó, bỏ qua xử lý lặp.',
        duplicate: true,
        referenceCode,
      };
    }

    // 3. Phân tích nội dung chuyển khoản để lấy booking_code (Ví dụ: SP202610229763)
    const match = String(rawContent).match(/SP\d+/i);
    const bookingCode = match ? match[0].toUpperCase() : null;

    if (!bookingCode) {
      this.logger.warn(`[SePay Webhook] ⚠️ Không trích xuất được booking_code từ nội dung: "${rawContent}"`);
      return {
        success: true,
        message: 'Đã nhận webhook nhưng không tìm thấy mã đơn đặt sân (SP...) trong nội dung.',
        referenceCode,
      };
    }

    this.logger.log(`[SePay Webhook] Tìm thấy mã đơn: ${bookingCode}, số tiền: ${amount}đ`);

    // 4. Tìm kiếm hoặc khởi tạo bản ghi trong bảng payments
    const payments = await executeQuery<any>(
      `SELECT id, booking_id, booking_code, amount, status FROM payments WHERE booking_code = @code`,
      { code: { type: sql.NVarChar, value: bookingCode } }
    );

    let paymentId: number;
    let bookingId: number;

    if (payments.length > 0) {
      const p = payments[0];
      paymentId = p.id;
      bookingId = p.booking_id;

      await executeQuery(`
        UPDATE payments SET
          status = N'Thành công',
          transaction_code = @txCode,
          sepay_transaction_id = @sepayId,
          amount = CASE WHEN @amount > 0 THEN @amount ELSE amount END,
          paid_at = GETDATE(),
          updated_at = GETDATE()
        WHERE id = @paymentId
      `, {
        paymentId: { type: sql.Int, value: paymentId },
        txCode: { type: sql.NVarChar, value: referenceCode },
        sepayId: { type: sql.NVarChar, value: referenceCode },
        amount: { type: sql.Decimal(10, 2), value: amount },
      });
    } else {
      // Nếu chưa có bản ghi payment (tạo trực tiếp qua booking_code)
      // Thử truy vấn booking service để lấy booking_id
      let fetchedBookingId = 0;
      try {
        const checkRes = await axios.get(`${this.bookingServiceUrl}/api/internal/bookings/availability?code=${bookingCode}`, { timeout: 2000 });
        if (checkRes.data?.bookingId) fetchedBookingId = checkRes.data.bookingId;
      } catch {}

      const insertRes = await executeQuery<any>(`
        INSERT INTO payments (
          booking_id, booking_code, amount, transaction_code, payment_method, payment_provider,
          status, sepay_transaction_id, transfer_content, paid_at, created_at, updated_at
        )
        OUTPUT INSERTED.id
        VALUES (
          @bId, @code, @amount, @txCode, N'QR_BANKING', 'sepay',
          N'Thành công', @sepayId, @content, GETDATE(), GETDATE(), GETDATE()
        )
      `, {
        bId: { type: sql.Int, value: fetchedBookingId },
        code: { type: sql.NVarChar, value: bookingCode },
        amount: { type: sql.Decimal(10, 2), value: amount },
        txCode: { type: sql.NVarChar, value: referenceCode },
        sepayId: { type: sql.NVarChar, value: referenceCode },
        content: { type: sql.NVarChar, value: rawContent },
      });
      paymentId = insertRes[0]?.id;
      bookingId = fetchedBookingId;
    }

    // 5. Đánh dấu Idempotency transaction log là đã hoàn tất
    if (lockResult.transactionId) {
      await this.idempotencyService.markTransactionProcessed(lockResult.transactionId, paymentId);
    }

    // 6. Phát sự kiện PaymentConfirmed qua RabbitMQ sang 2-booking-service
    await this.paymentEventPublisher.publishPaymentConfirmed({
      bookingId: bookingId || undefined,
      bookingCode,
      transactionId: referenceCode,
      paymentMethod: 'QR_BANKING',
      amount,
      paidAt: new Date().toISOString(),
      metadata: payload,
    });

    this.logger.log(`[SePay Webhook] ✅ Giao dịch ${referenceCode} thanh toán thành công cho đơn ${bookingCode}`);

    return {
      success: true,
      message: `Thanh toán thành công cho đơn ${bookingCode}`,
      bookingCode,
      transactionId: referenceCode,
      amount,
    };
  }

  /**
   * Mô phỏng thanh toán thành công (Dành cho nút Giả lập trên UI Payment.jsx và Testing)
   */
  async simulateWebhook(bookingCode: string) {
    this.logger.log(`[SePay Simulate] 🚀 Bắt đầu mô phỏng thanh toán cho mã đơn: ${bookingCode}`);

    const simTransactionId = `SIM_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    let transferAmount = 160000;
    try {
      const existing = await executeQuery<any>(
        `SELECT amount FROM payments WHERE booking_code = @code`,
        { code: { type: sql.NVarChar, value: bookingCode } }
      );
      if (existing.length > 0 && Number(existing[0].amount) > 0) {
        transferAmount = Number(existing[0].amount);
      }
    } catch {}

    const simPayload = {
      id: simTransactionId,
      gateway: 'MBBank',
      transactionDate: new Date().toISOString(),
      accountNumber: '270320057979',
      subAccount: null,
      transferType: 'in',
      transferAmount,
      accumulated: transferAmount,
      code: null,
      content: `${bookingCode} chuyen tien thue san`,
      referenceCode: simTransactionId,
      description: `${bookingCode} chuyen tien thue san`,
      isSimulation: true,
    };

    return this.handleWebhook(simPayload, '127.0.0.1');
  }

  /**
   * Hủy phiên thanh toán khi người dùng bấm Hủy trên giao diện Payment.jsx
   */
  async cancelPayment(bookingId: number) {
    const list = await executeQuery<any>(
      `SELECT id, booking_code, status FROM payments WHERE booking_id = @bId`,
      { bId: { type: sql.Int, value: bookingId } }
    );

    if (list.length > 0) {
      const p = list[0];
      await executeQuery(`
        UPDATE payments SET
          status = N'Đã huỷ',
          updated_at = GETDATE()
        WHERE id = @id
      `, { id: { type: sql.Int, value: p.id } });

      await this.paymentEventPublisher.publishPaymentFailed({
        bookingId,
        bookingCode: p.booking_code,
        reason: 'Khách hàng hủy phiên thanh toán',
      });
    }

    return { success: true, message: 'Đã hủy phiên thanh toán thành công' };
  }

  /**
   * Tra cứu trạng thái thanh toán của đơn đặt sân
   */
  async checkPaymentStatus(bookingId: number) {
    const rows = await executeQuery<any>(`
      SELECT id, booking_id, booking_code, amount, status, transaction_code, paid_at
      FROM payments
      WHERE booking_id = @bId
    `, { bId: { type: sql.Int, value: bookingId } });

    if (!rows.length) {
      return { success: true, status: 'pending_payment', paid: false };
    }

    const p = rows[0];
    const isPaid = p.status === 'Thành công' || p.status === 'paid';
    return {
      success: true,
      status: isPaid ? 'paid' : 'pending_payment',
      paid: isPaid,
      payment: p,
    };
  }
}
