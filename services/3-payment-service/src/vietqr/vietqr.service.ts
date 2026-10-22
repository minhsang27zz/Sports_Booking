import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import axios from 'axios';
import { executeQuery, sql } from '../database/ormconfig';

export interface VietQRResponse {
  success: boolean;
  bookingId: number;
  bookingCode: string;
  amount: number;
  qrUrl: string;
  bank: string;
  accountNo: string;
  accountName: string;
  paymentId?: number;
  message?: string;
}

@Injectable()
export class VietQRService {
  private readonly logger = new Logger(VietQRService.name);

  private readonly bookingServiceUrl = process.env.BOOKING_SERVICE_URL || 'http://localhost:5002';
  private readonly bankCode = process.env.BANK_CODE || 'MB';
  private readonly bankAccountNo = process.env.BANK_ACCOUNT_NO || '270320057979';
  private readonly bankAccountName = process.env.BANK_ACCOUNT_NAME || 'TRUONG MINH SANG';
  private readonly template = process.env.VIETQR_TEMPLATE || 'compact';

  /**
   * Tạo chuỗi QuickLink VietQR chuẩn Napas 24/7
   */
  generateVietQRUrl(params: { amount: number; transferContent: string; bankCode?: string }) {
    const bank = params.bankCode || this.bankCode;
    const encodedAccountName = encodeURIComponent(this.bankAccountName);
    const encodedContent = encodeURIComponent(params.transferContent);
    const qrUrl = `https://img.vietqr.io/image/${bank}-${this.bankAccountNo}-${this.template}.png?amount=${params.amount}&addInfo=${encodedContent}&accountName=${encodedAccountName}`;

    return {
      qrUrl,
      bankCode: bank,
      accountNo: this.bankAccountNo,
      accountName: this.bankAccountName,
    };
  }

  /**
   * Tạo yêu cầu thanh toán VietQR cho một đơn đặt sân từ 2-booking-service
   */
  async createPaymentRequest(bookingId: number, customAmount?: number, customCode?: string): Promise<VietQRResponse> {
    if (!bookingId) {
      throw new BadRequestException('Vui lòng cung cấp mã đơn đặt sân (bookingId)!');
    }

    // 1. Gọi REST nội bộ sang 2-booking-service để lấy giá khóa và mã booking_code
    let bookingData: any = null;
    try {
      const res = await axios.get(`${this.bookingServiceUrl}/api/bookings/${bookingId}/payment-status`, { timeout: 3000 });
      if (res.data?.success) {
        bookingData = res.data;
      }
    } catch (err: any) {
      this.logger.warn(`[VietQR] Không thể lấy thông tin từ booking-service: ${err.message}. Thử gọi endpoint internal...`);
      try {
        const internalRes = await axios.get(`${this.bookingServiceUrl}/api/internal/bookings/${bookingId}`, { timeout: 3000 });
        if (internalRes.data?.data) {
          bookingData = internalRes.data.data;
        }
      } catch (e: any) {
        this.logger.error(`[VietQR] Lỗi tra cứu đơn đặt #${bookingId}: ${e.message}`);
      }
    }

    // Ưu tiên giá đã khóa từ booking-service, nếu không thì dùng custom hoặc fallback
    const bookingCode = customCode || bookingData?.booking_code || `SP${Date.now().toString().slice(-8)}`;
    const amount = customAmount ? Number(customAmount) : Number(bookingData?.total_price || 160000);

    // 2. Sinh URL VietQR QuickLink chuẩn Napas 24/7
    const qrInfo = this.generateVietQRUrl({
      amount,
      transferContent: bookingCode,
      bankCode: this.bankCode,
    });

    // 3. Khởi tạo hoặc cập nhật bản ghi trong bảng payments
    const existing = await executeQuery<any>('SELECT id, status FROM payments WHERE booking_id = @id', {
      id: { type: sql.Int, value: bookingId },
    });

    let paymentId: number;

    if (existing.length > 0) {
      paymentId = existing[0].id;
      await executeQuery(`
        UPDATE payments SET
          amount = @amount,
          booking_code = @bookingCode,
          transfer_content = @bookingCode,
          qr_code_url = @qrUrl,
          bank_code = @bankCode,
          account_number = @accountNumber,
          updated_at = GETDATE()
        WHERE id = @paymentId
      `, {
        paymentId: { type: sql.Int, value: paymentId },
        amount: { type: sql.Decimal(10, 2), value: amount },
        bookingCode: { type: sql.NVarChar, value: bookingCode },
        qrUrl: { type: sql.NVarChar, value: qrInfo.qrUrl },
        bankCode: { type: sql.NVarChar, value: this.bankCode },
        accountNumber: { type: sql.NVarChar, value: this.bankAccountNo },
      });
    } else {
      const insertResult = await executeQuery<any>(`
        INSERT INTO payments (
          booking_id, booking_code, amount, payment_method, payment_provider, status,
          bank_code, account_number, transfer_content, qr_code_url, created_at, updated_at
        )
        OUTPUT INSERTED.id
        VALUES (
          @bookingId, @bookingCode, @amount, N'QR_BANKING', 'sepay', N'Đang xử lý',
          @bankCode, @accountNumber, @bookingCode, @qrUrl, GETDATE(), GETDATE()
        )
      `, {
        bookingId: { type: sql.Int, value: bookingId },
        bookingCode: { type: sql.NVarChar, value: bookingCode },
        amount: { type: sql.Decimal(10, 2), value: amount },
        bankCode: { type: sql.NVarChar, value: this.bankCode },
        accountNumber: { type: sql.NVarChar, value: this.bankAccountNo },
        qrUrl: { type: sql.NVarChar, value: qrInfo.qrUrl },
      });
      paymentId = insertResult[0]?.id;
    }

    this.logger.log(`[VietQR] Đã tạo mã QR thanh toán cho đơn #${bookingId} (Mã: ${bookingCode}, Số tiền: ${amount}đ)`);

    return {
      success: true,
      bookingId,
      bookingCode,
      amount,
      qrUrl: qrInfo.qrUrl,
      bank: this.bankCode,
      accountNo: this.bankAccountNo,
      accountName: this.bankAccountName,
      paymentId,
      message: 'Tạo mã VietQR thành công!',
    };
  }

  /**
   * Tra cứu thông tin thanh toán theo ID đơn đặt
   */
  async getPaymentByBookingId(bookingId: number) {
    const list = await executeQuery<any>('SELECT * FROM payments WHERE booking_id = @id', {
      id: { type: sql.Int, value: bookingId },
    });
    if (!list.length) throw new NotFoundException('Không tìm thấy thông tin thanh toán cho đơn đặt này');
    return { success: true, data: list[0] };
  }
}
