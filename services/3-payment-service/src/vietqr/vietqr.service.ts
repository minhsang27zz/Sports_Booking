import { Injectable, BadRequestException, NotFoundException, ConflictException, HttpException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import axios from 'axios';
import { executeQuery, sql } from '../database/ormconfig';

export const TOURNAMENT_REG_CODE_REGEX = /^REG[A-Z0-9]{6,32}$/;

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

export interface TournamentVietQRRequest {
  registrationCode?: string;
  registration_code?: string;
  tournamentId?: number | string | null;
  tournament_id?: number | string | null;
  amount?: number | string;
  description?: string;
  expiresAt?: string | Date | null;
  expires_at?: string | Date | null;
  customerName?: string;
  customer_name?: string;
  teamName?: string;
  team_name?: string;
  bankCode?: string;
}

export interface TournamentVietQRResponse {
  success: boolean;
  paymentId: number;
  paymentType: 'TOURNAMENT';
  registrationCode: string;
  tournamentId: number | null;
  amount: number;
  qrUrl: string;
  qrImageUrl: string;
  qrCode: string;
  bank: string;
  bankCode: string;
  accountNo: string;
  accountNumber: string;
  accountName: string;
  transferContent: string;
  expiresAt: string;
  message: string;
}

function stripVietnameseDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * Chuẩn hóa mã đăng ký giải đấu (REG[A-Z0-9]{6,32}), tránh lặp tiền tố REGREG.
 */
export function normalizeTournamentRegistrationCode(rawCode?: string): string {
  if (typeof rawCode !== 'string' || !rawCode.trim()) {
    throw new BadRequestException('Vui lòng cung cấp mã đăng ký giải đấu (registrationCode) hợp lệ.');
  }
  const clean = rawCode.trim().toUpperCase();
  const normalized = clean.startsWith('REG') ? clean : `REG${clean}`;
  if (!TOURNAMENT_REG_CODE_REGEX.test(normalized)) {
    throw new BadRequestException('Mã đăng ký giải đấu (registrationCode) phải có định dạng REG[A-Z0-9]{6,32}.');
  }
  return normalized;
}

/**
 * Tạo nội dung chuyển khoản sạch chứa chính xác registrationCode (không lặp REGREG / không trùng mã).
 */
export function buildTournamentTransferContent(registrationCode: string, description?: string): string {
  const code = normalizeTournamentRegistrationCode(registrationCode);
  if (!description || typeof description !== 'string' || !description.trim()) {
    return code;
  }

  const asciiDesc = stripVietnameseDiacritics(description)
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Loại bỏ bản sao của chính registrationCode nếu mô tả đã chứa sẵn
  const escapedCode = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const descWithoutCode = asciiDesc
    .replace(new RegExp(`(?:^|\\s)${escapedCode}(?=\\s|$)`, 'gi'), ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!descWithoutCode) {
    return code;
  }

  const maxLength = Math.max(code.length, 60);
  const combined = `${code} ${descWithoutCode}`;
  return combined.length <= maxLength ? combined : combined.slice(0, maxLength).trim();
}

@Injectable()
export class VietQRService {
  private readonly bookingServiceUrl = process.env.BOOKING_SERVICE_URL || 'http://localhost:5002';
  private readonly bankCode = process.env.BANK_CODE?.trim();
  private readonly bankAccountNo = process.env.BANK_ACCOUNT_NO?.trim();
  private readonly bankAccountName = process.env.BANK_ACCOUNT_NAME?.trim();
  private readonly template = process.env.VIETQR_TEMPLATE || 'compact';

  /**
   * Tạo chuỗi QuickLink VietQR chuẩn Napas 24/7
   */
  generateVietQRUrl(params: { amount: number; transferContent: string; bankCode?: string }) {
    const bank = params.bankCode || this.bankCode;
    if (!bank || !this.bankAccountNo || !this.bankAccountName) {
      throw new ServiceUnavailableException('Thông tin tài khoản VietQR chưa được cấu hình.');
    }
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
  async createPaymentRequest(bookingId: number, authorization?: string): Promise<VietQRResponse> {
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('Vui lòng cung cấp mã đơn đặt sân (bookingId) hợp lệ.');
    }
    if (!authorization || !/^Bearer [^\s]+$/i.test(authorization)) {
      throw new UnauthorizedException('Bạn cần đăng nhập để thanh toán.');
    }

    const res = await axios.get(`${this.bookingServiceUrl}/api/bookings/${bookingId}/payment-terms`, {
      timeout: 3000,
      headers: { Authorization: authorization },
    }).catch((err) => {
      const status = err.response?.status;
      if ([401, 403, 404, 409, 410].includes(status)) {
        throw new HttpException(err.response?.data?.message || 'Không thể thanh toán đơn này.', status);
      }
      throw new ServiceUnavailableException('Chưa xác minh được thông tin đơn đặt sân. Vui lòng thử lại.');
    });
    const booking = res.data;
    const bookingCode = booking?.booking_code;
    const amount = Number(booking?.total_price);
    if (booking?.success !== true || typeof bookingCode !== 'string' || !bookingCode.trim()
      || !Number.isSafeInteger(amount) || amount <= 0) {
      throw new ServiceUnavailableException('Thông tin thanh toán từ dịch vụ đặt sân không hợp lệ.');
    }
    if (booking.payment_status !== 'pending_payment') {
      throw new ConflictException('Đơn đặt sân không còn chờ thanh toán.');
    }

    // 2. Sinh URL VietQR QuickLink chuẩn Napas 24/7
    const qrInfo = this.generateVietQRUrl({
      amount,
      transferContent: bookingCode,
      bankCode: this.bankCode,
    });

    const [payment] = await executeQuery<{ id: number }>(`
      SET XACT_ABORT ON;
      BEGIN TRANSACTION;
      DECLARE @paymentId INT, @status NVARCHAR(50);

      SELECT TOP (1) @paymentId = id, @status = status
      FROM payments WITH (UPDLOCK, HOLDLOCK)
      WHERE booking_id = @bookingId
      ORDER BY id;

      IF @paymentId IS NULL
      BEGIN
        INSERT INTO payments (
          booking_id, booking_code, amount, payment_method, payment_provider, status,
          bank_code, account_number, transfer_content, qr_code_url, created_at, updated_at
        ) VALUES (
          @bookingId, @bookingCode, @amount, N'QR_BANKING', 'sepay', N'Đang xử lý',
          @bankCode, @accountNumber, @bookingCode, @qrUrl, GETDATE(), GETDATE()
        );
        SET @paymentId = CONVERT(INT, SCOPE_IDENTITY());
      END
      ELSE IF @status IS NULL OR @status NOT IN (N'Thành công', 'paid', N'Đã huỷ', 'cancelled')
      BEGIN
        UPDATE payments SET
          amount = @amount, booking_code = @bookingCode, transfer_content = @bookingCode,
          qr_code_url = @qrUrl, bank_code = @bankCode, account_number = @accountNumber,
          updated_at = GETDATE()
        WHERE id = @paymentId;
      END
      ELSE
        SET @paymentId = NULL;

      COMMIT TRANSACTION;
      SELECT @paymentId AS id;
    `, {
      bookingId: { type: sql.Int, value: bookingId },
      bookingCode: { type: sql.NVarChar, value: bookingCode },
      amount: { type: sql.Decimal(10, 2), value: amount },
      qrUrl: { type: sql.NVarChar, value: qrInfo.qrUrl },
      bankCode: { type: sql.NVarChar, value: qrInfo.bankCode },
      accountNumber: { type: sql.NVarChar, value: qrInfo.accountNo },
    });
    if (!payment?.id) throw new ConflictException('Đơn đặt sân không còn chờ thanh toán.');

    return {
      success: true,
      bookingId,
      bookingCode,
      amount,
      qrUrl: qrInfo.qrUrl,
      bank: qrInfo.bankCode,
      accountNo: qrInfo.accountNo,
      accountName: qrInfo.accountName,
      paymentId: payment.id,
      message: 'Tạo mã VietQR thành công!',
    };
  }

  /**
   * Tạo mã thanh toán VietQR cho lệ phí / đặt cọc đăng ký Giải đấu (REG...)
   */
  async createTournamentPaymentRequest(params: TournamentVietQRRequest): Promise<TournamentVietQRResponse> {
    const rawRegCode = params?.registrationCode ?? params?.registration_code;
    const registrationCode = normalizeTournamentRegistrationCode(rawRegCode);

    const rawAmount = Number(params?.amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 99999999) {
      throw new BadRequestException('Số tiền lệ phí giải đấu (amount) phải là số dương hợp lệ.');
    }
    const amount = Math.round(rawAmount);

    const rawTournamentId = params?.tournamentId ?? params?.tournament_id;
    let tournamentId: number | null = null;
    if (rawTournamentId !== undefined && rawTournamentId !== null && String(rawTournamentId).trim() !== '') {
      const parsedId = Number(rawTournamentId);
      if (!Number.isSafeInteger(parsedId) || parsedId <= 0) {
        throw new BadRequestException('Mã giải đấu (tournamentId) không hợp lệ.');
      }
      tournamentId = parsedId;
    }

    const rawExpiresAt = params?.expiresAt ?? params?.expires_at;
    let expiresAtDate: Date;
    if (rawExpiresAt) {
      const parsedDate = new Date(rawExpiresAt);
      if (Number.isNaN(parsedDate.getTime())) {
        throw new BadRequestException('Thời điểm hết hạn (expiresAt) không hợp lệ.');
      }
      expiresAtDate = parsedDate;
    } else {
      expiresAtDate = new Date(Date.now() + 10 * 60 * 1000);
    }
    const expiresAtIso = expiresAtDate.toISOString();

    const transferContent = buildTournamentTransferContent(registrationCode, params?.description);
    const qrInfo = this.generateVietQRUrl({
      amount,
      transferContent,
      bankCode: params?.bankCode || this.bankCode,
    });

    const customerName =
      (params?.customerName ?? params?.customer_name ?? params?.teamName ?? params?.team_name ?? '').trim() || null;

    const metadataJson = JSON.stringify({
      paymentType: 'TOURNAMENT',
      registrationCode,
      tournamentId,
      description: params?.description || null,
      expiresAt: expiresAtIso,
      teamName: params?.teamName ?? params?.team_name ?? null,
    });

    const [payment] = await executeQuery<{ id: number }>(`
      SET XACT_ABORT ON;
      BEGIN TRANSACTION;
      DECLARE @paymentId INT, @status NVARCHAR(50);

      SELECT TOP (1) @paymentId = id, @status = status
      FROM payments WITH (UPDLOCK, HOLDLOCK)
      WHERE registration_code = @registrationCode
      ORDER BY id;

      IF @paymentId IS NULL
      BEGIN
        INSERT INTO payments (
          booking_id, booking_code, registration_code, tournament_id, payment_type,
          amount, payment_method, payment_provider, status,
          bank_code, account_number, transfer_content, qr_code_url,
          expires_at, customer_name, metadata, created_at, updated_at
        ) VALUES (
          0, @registrationCode, @registrationCode, @tournamentId, 'TOURNAMENT',
          @amount, N'QR_BANKING', 'sepay', N'Đang xử lý',
          @bankCode, @accountNumber, @transferContent, @qrUrl,
          @expiresAt, @customerName, @metadata, GETDATE(), GETDATE()
        );
        SET @paymentId = CONVERT(INT, SCOPE_IDENTITY());
      END
      ELSE IF @status IS NULL OR @status NOT IN (N'Thành công', 'paid')
      BEGIN
        UPDATE payments SET
          amount = @amount,
          booking_code = @registrationCode,
          registration_code = @registrationCode,
          tournament_id = COALESCE(@tournamentId, tournament_id),
          payment_type = 'TOURNAMENT',
          status = N'Đang xử lý',
          transfer_content = @transferContent,
          qr_code_url = @qrUrl,
          bank_code = @bankCode,
          account_number = @accountNumber,
          expires_at = @expiresAt,
          customer_name = COALESCE(@customerName, customer_name),
          metadata = @metadata,
          updated_at = GETDATE()
        WHERE id = @paymentId;
      END
      ELSE
        SET @paymentId = NULL;

      COMMIT TRANSACTION;
      SELECT @paymentId AS id;
    `, {
      registrationCode: { type: sql.VarChar(40), value: registrationCode },
      tournamentId: { type: sql.Int, value: tournamentId },
      amount: { type: sql.Decimal(10, 2), value: amount },
      bankCode: { type: sql.NVarChar(20), value: qrInfo.bankCode },
      accountNumber: { type: sql.NVarChar(50), value: qrInfo.accountNo },
      transferContent: { type: sql.NVarChar(255), value: transferContent },
      qrUrl: { type: sql.NVarChar(sql.MAX), value: qrInfo.qrUrl },
      expiresAt: { type: sql.DateTime2, value: expiresAtDate },
      customerName: { type: sql.NVarChar(150), value: customerName },
      metadata: { type: sql.NVarChar(sql.MAX), value: metadataJson },
    });

    if (!payment?.id) {
      throw new ConflictException('Đăng ký giải đấu này đã được thanh toán trước đó.');
    }

    return {
      success: true,
      paymentId: payment.id,
      paymentType: 'TOURNAMENT',
      registrationCode,
      tournamentId,
      amount,
      qrUrl: qrInfo.qrUrl,
      qrImageUrl: qrInfo.qrUrl,
      qrCode: qrInfo.qrUrl,
      bank: qrInfo.bankCode,
      bankCode: qrInfo.bankCode,
      accountNo: qrInfo.accountNo,
      accountNumber: qrInfo.accountNo,
      accountName: qrInfo.accountName,
      transferContent,
      expiresAt: expiresAtIso,
      message: 'Tạo mã VietQR thanh toán giải đấu thành công!',
    };
  }

  /**
   * Tra cứu thông tin thanh toán theo ID đơn đặt
   */
  async getPaymentByBookingId(bookingId: number) {
    const list = await executeQuery<any>(
      `SELECT * FROM payments WHERE booking_id = @id AND ISNULL(payment_type, 'BOOKING') = 'BOOKING'`,
      { id: { type: sql.Int, value: bookingId } },
    );
    if (!list.length) throw new NotFoundException('Không tìm thấy thông tin thanh toán cho đơn đặt này');
    return { success: true, data: list[0] };
  }

  /**
   * Tra cứu thông tin thanh toán giải đấu theo registrationCode (REG...)
   */
  async getPaymentByRegistrationCode(rawRegistrationCode: string) {
    const registrationCode = normalizeTournamentRegistrationCode(rawRegistrationCode);
    const list = await executeQuery<any>(
      `SELECT TOP (1) * FROM payments WHERE registration_code = @regCode OR booking_code = @regCode ORDER BY id DESC`,
      { regCode: { type: sql.VarChar(40), value: registrationCode } },
    );
    if (!list.length) {
      return {
        success: true,
        registrationCode,
        status: 'pending_payment',
        paid: false,
        payment: null,
      };
    }

    const p = list[0];
    const isPaid = p.status === 'Thành công' || p.status === 'paid';
    return {
      success: true,
      registrationCode,
      status: isPaid ? 'paid' : p.status === 'Đã huỷ' || p.status === 'cancelled' ? 'cancelled' : 'pending_payment',
      paid: isPaid,
      payment: p,
    };
  }
}
