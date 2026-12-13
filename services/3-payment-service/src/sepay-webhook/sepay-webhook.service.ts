import { Injectable, BadRequestException, UnauthorizedException, Logger, NotFoundException, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { executeQuery, sql } from '../database/ormconfig';
import { IdempotencyService } from './idempotency.service';
import { PaymentEventPublisher } from '../messaging/payment-event.publisher';
import axios from 'axios';

const TOURNAMENT_REG_STOPWORDS = new Set([
  'REGISTRATION',
  'REGISTERED',
  'REGISTER',
  'REGISTERS',
  'REGISTERING',
  'REGULAR',
  'REGULARLY',
  'REGULATION',
  'REGULATIONS',
  'REGIONAL',
  'REGARDING',
]);

@Injectable()
export class SepayWebhookService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SepayWebhookService.name);
  private readonly bookingServiceUrl = process.env.BOOKING_SERVICE_URL || 'http://localhost:5002';
  private syncInterval: any = null;

  constructor(
    private readonly idempotencyService: IdempotencyService,
    private readonly paymentEventPublisher: PaymentEventPublisher,
  ) {}

  private getWebhookSecret(): string {
    return (process.env.SEPAY_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET || process.env.SEPAY_API_KEY || '').trim();
  }

  onModuleInit() {
    this.startPeriodicSync();
  }

  onModuleDestroy() {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
    }
  }

  private startPeriodicSync() {
    const apiKey = (process.env.SEPAY_API_KEY || '').trim();
    if (!apiKey || apiKey.length < 20 || apiKey.includes('your_sepay')) {
      this.logger.warn('[SePay Auto-Sync] Chưa cấu hình SEPAY_API_KEY hợp lệ. Bỏ qua polling giao dịch SePay.');
      return;
    }

    this.logger.log('[SePay Auto-Sync] 🚀 Khởi động dịch vụ tự động quét giao dịch SePay Napas 24/7 (chu kỳ 5 giây)...');
    // Chạy kiểm tra ngay lập tức khi khởi động
    setTimeout(() => {
      this.syncTransactionsFromSepay().catch(() => {});
    }, 2000);

    // Quét định kỳ mỗi 5 giây
    this.syncInterval = setInterval(() => {
      this.syncTransactionsFromSepay().catch(() => {});
    }, 5000);
  }

  /**
   * Trích xuất mã đơn đặt sân (SP...) có biên từ rõ ràng từ payload SePay
   */
  extractBoundaryBookingCode(payload: any): string | null {
    const candidates = [payload?.code, payload?.content, payload?.description, payload?.transaction_content];
    for (const raw of candidates) {
      if (raw === null || raw === undefined) continue;
      const match = String(raw).match(/(?:^|[^A-Z0-9])(SP\d+)(?![A-Z0-9])/i);
      if (match) return match[1].toUpperCase();
    }
    return null;
  }

  /**
   * Trích xuất mã đăng ký giải đấu (REG[A-Z0-9]{6,32}) từ content / description / code của SePay Webhook
   */
  extractRegistrationCode(payload: any): string | null {
    const candidates = [payload?.code, payload?.content, payload?.description, payload?.transaction_content];
    const matches: string[] = [];
    const regex = /(?:^|[^A-Z0-9])(REG[A-Z0-9]{6,32})(?![A-Z0-9])/gi;

    for (const raw of candidates) {
      if (raw === null || raw === undefined) continue;
      const text = String(raw);
      regex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(text)) !== null) {
        const candidate = m[1].toUpperCase();
        if (!TOURNAMENT_REG_STOPWORDS.has(candidate)) {
          matches.push(candidate);
        }
      }
    }

    if (matches.length === 0) return null;
    const withDigit = matches.find((code) => /\d/.test(code));
    return withDigit || matches[0];
  }

  /**
   * Xác thực chữ ký / Khóa bảo mật Webhook từ SePay Gateway
   */
  validateWebhookAuth(authHeader?: string, queryKey?: string, isSimulation?: boolean): boolean {
    if (isSimulation) return true;
    const secret = this.getWebhookSecret();
    if (!secret) return true;

    if (authHeader) {
      const cleanHeader = authHeader.replace(/^(Apikey|Bearer)\s+/i, '').trim();
      if (cleanHeader && (cleanHeader === secret || cleanHeader.includes(secret) || secret.includes(cleanHeader))) {
        return true;
      }
    }

    if (queryKey && (queryKey.trim() === secret || queryKey.trim() === (process.env.SEPAY_API_KEY || '').trim())) {
      return true;
    }

    return false;
  }

  /**
   * Xử lý Webhook SePay với Idempotent Lock và Parameterized Queries
   * Hỗ trợ song song đơn đặt sân (SP...) và đăng ký giải đấu (REG[A-Z0-9]{6,32})
   */
  async handleWebhook(payload: any, ipAddress?: string, authHeader?: string, apiKeyOverride?: string) {
    this.logger.log(`[SePay Webhook] Đã tiếp nhận yêu cầu webhook.`);

    // 1. Kiểm tra xác thực bảo mật
    const isSim = Boolean(payload?.isSimulation);
    const webhookSecret = this.getWebhookSecret();
    if (webhookSecret && !this.validateWebhookAuth(authHeader, apiKeyOverride || payload?.apiKey, isSim)) {
      this.logger.warn(`[SePay Webhook] ❌ Từ chối webhook do sai khóa xác thực.`);
      throw new UnauthorizedException('Khóa xác thực SePay Webhook không hợp lệ!');
    }

    const rawTxId = payload?.transaction_id ?? payload?.transactionId ?? payload?.id ?? payload?.referenceCode;
    const referenceCode =
      rawTxId !== undefined && rawTxId !== null && String(rawTxId).trim() !== ''
        ? String(rawTxId).trim()
        : `TX_${Date.now()}`;
    const rawReference = String(
      payload?.referenceCode ?? payload?.reference_code ?? payload?.id ?? payload?.transaction_id ?? referenceCode,
    ).trim();
    const amount = Number(payload?.transferAmount ?? payload?.amount ?? 0);
    const rawContent = String(
      payload?.content || payload?.description || payload?.code || payload?.transaction_content || '',
    ).trim();
    const transferType =
      payload?.transferType !== undefined && payload?.transferType !== null
        ? String(payload.transferType).trim().toLowerCase()
        : '';

    // Bỏ qua các giao dịch tiền ra (transferType != 'in')
    if (transferType && transferType !== 'in') {
      this.logger.log(`[SePay Webhook] Bỏ qua giao dịch không phải tiền vào (transferType=${transferType}).`);
      return {
        success: true,
        ignored: true,
        message: 'Bỏ qua giao dịch không phải tiền vào (transferType != in).',
        referenceCode,
      };
    }

    // 2. Kiểm tra Idempotency chống ghi nhận thanh toán hai lần (theo transaction_id / reference_code)
    const lockResult = await this.idempotencyService.acquireWebhookLock(referenceCode, payload, ipAddress);
    if (lockResult.isDuplicate) {
      this.logger.warn(`[SePay Webhook] Đã nhận webhook lặp (${referenceCode}).`);
      return {
        success: true,
        message: 'Giao dịch đã được ghi nhận trước đó, bỏ qua xử lý lặp.',
        duplicate: true,
        referenceCode,
      };
    }

    // 3. Phân tích nội dung chuyển khoản: ưu tiên mã đặt sân (SP...) có biên từ, tiếp theo là mã giải đấu (REG...),
    // sau đó fallback regex SP\d+ kế thừa để đảm bảo tương thích ngược 100%
    const boundaryBookingCode = this.extractBoundaryBookingCode(payload);
    const registrationCode = boundaryBookingCode ? null : this.extractRegistrationCode(payload);

    if (registrationCode) {
      return this.handleTournamentWebhook({
        payload,
        registrationCode,
        referenceCode,
        rawReference,
        amount,
        rawContent,
        lockTransactionId: lockResult.transactionId,
      });
    }

    const legacyMatch = String(rawContent).match(/SP\d+/i);
    const bookingCode = boundaryBookingCode || (legacyMatch ? legacyMatch[0].toUpperCase() : null);

    if (!bookingCode) {
      this.logger.warn(`[SePay Webhook] Nội dung chuyển khoản thiếu mã đơn đặt sân (SP...) hoặc mã giải đấu (REG...).`);
      return {
        success: true,
        message: 'Đã nhận webhook nhưng không tìm thấy mã đơn đặt sân (SP...) hoặc mã giải đấu (REG...) trong nội dung.',
        referenceCode,
      };
    }

    this.logger.log(`[SePay Webhook] Đã tìm thấy mã đơn đặt sân ${bookingCode} trong nội dung chuyển khoản.`);

    // 4. Tìm kiếm hoặc khởi tạo bản ghi trong bảng payments
    const payments = await executeQuery<any>(
      `SELECT id, booking_id, booking_code, amount, status FROM payments WHERE booking_code = @code`,
      { code: { type: sql.NVarChar, value: bookingCode } },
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

    this.logger.log(`[SePay Webhook] Đã xử lý giao dịch đặt sân thành công.`);

    return {
      success: true,
      message: `Thanh toán thành công cho đơn ${bookingCode}`,
      bookingCode,
      transactionId: referenceCode,
      amount,
    };
  }

  /**
   * Xử lý thanh toán lệ phí giải đấu (REG[A-Z0-9]{6,32}) từ SePay Webhook
   * Lưu audit vào sporty_payment_db và phát sự kiện RabbitMQ tournament.payment.confirmed
   */
  private async handleTournamentWebhook(ctx: {
    payload: any;
    registrationCode: string;
    referenceCode: string;
    rawReference: string;
    amount: number;
    rawContent: string;
    lockTransactionId?: number;
  }) {
    const { payload, registrationCode, referenceCode, rawReference, amount, rawContent, lockTransactionId } = ctx;

    if (!Number.isFinite(amount) || amount <= 0) {
      this.logger.warn(`[SePay Webhook] Giao dịch giải đấu ${registrationCode} có số tiền không hợp lệ (${amount}).`);
      return {
        success: true,
        ignored: true,
        paymentType: 'TOURNAMENT',
        message: 'Số tiền giao dịch giải đấu phải lớn hơn 0.',
        registrationCode,
        referenceCode,
      };
    }

    const parsedPaidAt = payload?.transactionDate ? new Date(payload.transactionDate) : new Date();
    const paidAtDate = Number.isNaN(parsedPaidAt.getTime()) ? new Date() : parsedPaidAt;
    const paidAtIso = paidAtDate.toISOString();
    const gatewayName = String(payload?.gateway || 'SEPAY').trim() || 'SEPAY';
    const bankCode = String(payload?.bankCode || process.env.BANK_CODE || '').trim() || null;
    const accountNumber = String(payload?.accountNumber || process.env.BANK_ACCOUNT_NO || '').trim() || null;

    this.logger.log(`[SePay Webhook] Đã khớp mã đăng ký giải đấu ${registrationCode} (Số tiền: ${amount}đ).`);

    // 1. Kiểm tra bản ghi payment hiện có trong sporty_payment_db
    const existingRows = await executeQuery<any>(
      `SELECT TOP (1) id, registration_code, tournament_id, amount, status, sepay_transaction_id
       FROM payments
       WHERE registration_code = @regCode OR booking_code = @regCode
       ORDER BY id DESC`,
      { regCode: { type: sql.VarChar(40), value: registrationCode } },
    );

    let paymentId: number;
    let tournamentId: number | null = null;

    if (existingRows.length > 0) {
      const existing = existingRows[0];
      paymentId = existing.id;
      tournamentId = existing.tournament_id ?? null;

      if (existing.status === 'Thành công' || existing.status === 'paid') {
        if (lockTransactionId) {
          await this.idempotencyService.markTransactionProcessed(lockTransactionId, paymentId);
        }
        this.logger.warn(
          `[SePay Webhook] Mã đăng ký giải đấu ${registrationCode} đã được thanh toán trước đó (paymentId=${paymentId}). Bỏ qua phát sự kiện lặp.`,
        );
        return {
          success: true,
          duplicate: true,
          alreadyPaid: true,
          paymentType: 'TOURNAMENT',
          message: `Mã đăng ký ${registrationCode} đã được thanh toán trước đó.`,
          registrationCode,
          tournamentId,
          paymentId,
          transactionId: referenceCode,
          rawReference,
          amount,
        };
      }

      await executeQuery(`
        UPDATE payments SET
          status = N'Thành công',
          payment_type = 'TOURNAMENT',
          registration_code = @regCode,
          booking_code = @regCode,
          transaction_code = @txCode,
          sepay_transaction_id = @sepayId,
          amount = CASE WHEN @amount > 0 THEN @amount ELSE amount END,
          bank_code = COALESCE(@bankCode, bank_code),
          account_number = COALESCE(@accountNumber, account_number),
          transfer_content = COALESCE(NULLIF(@content, N''), transfer_content),
          paid_at = COALESCE(paid_at, @paidAt),
          updated_at = GETDATE()
        WHERE id = @paymentId
      `, {
        paymentId: { type: sql.Int, value: paymentId },
        regCode: { type: sql.VarChar(40), value: registrationCode },
        txCode: { type: sql.NVarChar(100), value: referenceCode },
        sepayId: { type: sql.NVarChar(100), value: referenceCode },
        amount: { type: sql.Decimal(10, 2), value: amount },
        bankCode: { type: sql.NVarChar(20), value: bankCode },
        accountNumber: { type: sql.NVarChar(50), value: accountNumber },
        content: { type: sql.NVarChar(255), value: rawContent || registrationCode },
        paidAt: { type: sql.DateTime2, value: paidAtDate },
      });
    } else {
      const metadataJson = JSON.stringify({
        paymentType: 'TOURNAMENT',
        registrationCode,
        gateway: gatewayName,
        rawReference,
        webhookPayload: payload,
      });

      const insertRes = await executeQuery<any>(`
        INSERT INTO payments (
          booking_id, booking_code, registration_code, tournament_id, payment_type,
          amount, transaction_code, payment_method, payment_provider, status,
          bank_code, account_number, sepay_transaction_id, transfer_content,
          metadata, paid_at, created_at, updated_at
        )
        OUTPUT INSERTED.id
        VALUES (
          0, @regCode, @regCode, NULL, 'TOURNAMENT',
          @amount, @txCode, N'QR_BANKING', 'sepay', N'Thành công',
          @bankCode, @accountNumber, @sepayId, @content,
          @metadata, @paidAt, GETDATE(), GETDATE()
        )
      `, {
        regCode: { type: sql.VarChar(40), value: registrationCode },
        amount: { type: sql.Decimal(10, 2), value: amount },
        txCode: { type: sql.NVarChar(100), value: referenceCode },
        bankCode: { type: sql.NVarChar(20), value: bankCode },
        accountNumber: { type: sql.NVarChar(50), value: accountNumber },
        sepayId: { type: sql.NVarChar(100), value: referenceCode },
        content: { type: sql.NVarChar(255), value: rawContent || registrationCode },
        metadata: { type: sql.NVarChar(sql.MAX), value: metadataJson },
        paidAt: { type: sql.DateTime2, value: paidAtDate },
      });
      paymentId = insertRes[0]?.id;
    }

    // 2. Đánh dấu Idempotency transaction log hoàn tất
    if (lockTransactionId) {
      await this.idempotencyService.markTransactionProcessed(lockTransactionId, paymentId);
    }

    // 3. Phát sự kiện RabbitMQ tournament.payment.confirmed (kèm fallback REST nếu RabbitMQ gián đoạn)
    const publishResult = await this.paymentEventPublisher.publishTournamentPaymentConfirmed({
      registrationCode,
      tournamentId,
      amount,
      transactionId: referenceCode,
      paidAt: paidAtIso,
      transferContent: rawContent || registrationCode,
      gateway: 'SEPAY',
      rawReference,
      paymentId,
      metadata: payload,
    });

    this.logger.log(
      `[SePay Webhook] ✅ Đã xử lý thanh toán giải đấu ${registrationCode} (paymentId=${paymentId}, rabbitMQ=${publishResult.published}, fallback=${publishResult.fallbackSynced}).`,
    );

    return {
      success: true,
      paymentType: 'TOURNAMENT',
      message: `Thanh toán lệ phí giải đấu thành công cho mã ${registrationCode}`,
      registrationCode,
      tournamentId,
      paymentId,
      transactionId: referenceCode,
      rawReference,
      amount,
      paidAt: paidAtIso,
      publishedToRabbitMQ: publishResult.published,
      fallbackSynced: publishResult.fallbackSynced,
    };
  }

  /**
   * Mô phỏng thanh toán thành công (Dành cho nút Giả lập trên UI Payment.jsx và Testing cả SP... lẫn REG...)
   */
  async simulateWebhook(code: string) {
    this.logger.log(`[SePay Simulate] Bắt đầu mô phỏng thanh toán cho mã ${code}.`);

    const normalizedCode = String(code || '').trim().toUpperCase();
    const isTournament = /^REG[A-Z0-9]{6,32}$/.test(normalizedCode);
    const simTransactionId = `SIM_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    let transferAmount = isTournament ? 200000 : 160000;
    try {
      const existing = await executeQuery<any>(
        `SELECT TOP (1) amount FROM payments WHERE registration_code = @code OR booking_code = @code ORDER BY id DESC`,
        { code: { type: sql.NVarChar, value: normalizedCode } },
      );
      if (existing.length > 0 && Number(existing[0].amount) > 0) {
        transferAmount = Number(existing[0].amount);
      }
    } catch {}

    const contentText = isTournament
      ? `${normalizedCode} thanh toan le phi giai dau`
      : `${normalizedCode} chuyen tien thue san`;

    const simPayload = {
      id: simTransactionId,
      gateway: 'MBBank',
      transactionDate: new Date().toISOString(),
      accountNumber: process.env.BANK_ACCOUNT_NO || '270320057979',
      subAccount: null,
      transferType: 'in',
      transferAmount,
      accumulated: transferAmount,
      code: isTournament ? normalizedCode : null,
      content: contentText,
      referenceCode: simTransactionId,
      description: contentText,
      isSimulation: true,
    };

    return this.handleWebhook(simPayload, '127.0.0.1');
  }

  /**
   * Hủy phiên thanh toán khi người dùng bấm Hủy trên giao diện Payment.jsx
   */
  async cancelPayment(bookingId: number) {
    const list = await executeQuery<any>(
      `SELECT id, booking_code, status FROM payments WHERE booking_id = @bId AND ISNULL(payment_type, 'BOOKING') = 'BOOKING'`,
      { bId: { type: sql.Int, value: bookingId } },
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
   * Tự động quét và đồng bộ các giao dịch thực tế từ SePay REST API
   * Hỗ trợ cả đơn đặt sân (SP...) lẫn đăng ký giải đấu (REG...)
   */
  async syncTransactionsFromSepay(): Promise<{ processedCount: number; transactions: any[] }> {
    const apiKey = (process.env.SEPAY_API_KEY || '').trim();
    if (!apiKey || apiKey.length < 20 || apiKey.includes('your_sepay')) {
      return { processedCount: 0, transactions: [] };
    }

    try {
      const response = await axios.get('https://my.sepay.vn/userapi/transactions/list', {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 5000,
      });

      const transactions = response.data?.transactions || [];
      if (!Array.isArray(transactions) || transactions.length === 0) {
        return { processedCount: 0, transactions: [] };
      }

      let processedCount = 0;
      for (const tx of transactions) {
        const amountIn = parseFloat(tx.amount_in || '0');
        if (amountIn <= 0) continue;

        const content = tx.transaction_content || tx.description || '';
        const candidatePayload = { code: tx.code, content, description: tx.description, transaction_content: tx.transaction_content };
        const boundaryBookingCode = this.extractBoundaryBookingCode(candidatePayload);
        const registrationCode = boundaryBookingCode ? null : this.extractRegistrationCode(candidatePayload);
        const legacyBookingMatch = !boundaryBookingCode && !registrationCode ? String(content).match(/SP\d+/i) : null;
        const matchedCode = boundaryBookingCode || registrationCode || (legacyBookingMatch ? legacyBookingMatch[0].toUpperCase() : null);

        if (!matchedCode) continue;

        // Kiểm tra xem đơn/đăng ký này trong hệ thống có đang cần thanh toán không
        const existingPayments = await executeQuery<any>(
          `SELECT id, booking_id, status FROM payments WHERE registration_code = @code OR booking_code = @code`,
          { code: { type: sql.NVarChar, value: matchedCode } },
        );

        const isAlreadyPaid = existingPayments.length > 0 &&
          existingPayments.every((p: any) => p.status === 'Thành công' || p.status === 'paid');

        if (isAlreadyPaid) {
          continue;
        }

        this.logger.log(`[SePay Auto-Sync] Đã khớp giao dịch ngân hàng với mã ${matchedCode}.`);

        const webhookPayload = {
          id: tx.id,
          gateway: tx.bank_brand_name || 'MBBank',
          transactionDate: tx.transaction_date,
          accountNumber: tx.account_number,
          code: tx.code || (registrationCode ? registrationCode : null),
          content: content,
          transferType: 'in',
          transferAmount: amountIn,
          accumulated: parseFloat(tx.accumulated || '0'),
          referenceCode: tx.reference_number || tx.id,
          description: content,
          isSimulation: true,
        };

        try {
          await this.handleWebhook(webhookPayload, 'sepay-api-sync');
          processedCount++;
        } catch (err: any) {
          this.logger.error(`[SePay Auto-Sync] Không thể xử lý giao dịch đã khớp.`);
        }
      }

      return { processedCount, transactions };
    } catch (err: any) {
      this.logger.debug(`[SePay Auto-Sync] Không thể kết nối tới SePay UserAPI.`);
      return { processedCount: 0, transactions: [] };
    }
  }

  /**
   * Tra cứu trạng thái thanh toán của đơn đặt sân
   */
  async checkPaymentStatus(bookingId: number) {
    let rows = await executeQuery<any>(`
      SELECT id, booking_id, booking_code, amount, status, transaction_code, paid_at
      FROM payments
      WHERE booking_id = @bId AND ISNULL(payment_type, 'BOOKING') = 'BOOKING'
    `, { bId: { type: sql.Int, value: bookingId } });

    let isPaid = rows.some((p: any) => p.status === 'Thành công' || p.status === 'paid');

    // Nếu chưa thanh toán, chủ động quét tức thời SePay API
    if (!isPaid) {
      await this.syncTransactionsFromSepay();
      rows = await executeQuery<any>(`
        SELECT id, booking_id, booking_code, amount, status, transaction_code, paid_at
        FROM payments
        WHERE booking_id = @bId AND ISNULL(payment_type, 'BOOKING') = 'BOOKING'
      `, { bId: { type: sql.Int, value: bookingId } });
      isPaid = rows.some((p: any) => p.status === 'Thành công' || p.status === 'paid');
    }

    if (!rows.length) {
      return { success: true, status: 'pending_payment', paid: false };
    }

    const p = rows[0];
    return {
      success: true,
      status: isPaid ? 'paid' : 'pending_payment',
      paid: isPaid,
      payment: p,
    };
  }
}
