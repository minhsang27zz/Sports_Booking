import { Controller, Post, Get, Body, Param, Headers, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { VietQRService, TournamentVietQRRequest } from './vietqr.service';

@ApiTags('VietQR Payment')
@Controller()
export class VietQRController {
  constructor(private readonly vietqrService: VietQRService) {}

  @Post('api/payment/request')
  @HttpCode(200)
  @ApiOperation({ summary: 'Khởi tạo mã thanh toán VietQR cho đơn đặt sân (Payment.jsx)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, qrUrl, bookingCode, amount, bank, accountNo, ... }' })
  async createPaymentRequest(@Body() body: any, @Headers('authorization') authorization?: string) {
    const bookingId = body?.bookingId || body?.id;
    return this.vietqrService.createPaymentRequest(Number(bookingId), authorization);
  }

  @Get('api/payment/booking/:id')
  @ApiOperation({ summary: 'Tra cứu thông tin thanh toán theo mã bookingId' })
  async getPaymentByBooking(@Param('id') bookingId: string) {
    return this.vietqrService.getPaymentByBookingId(parseInt(bookingId, 10));
  }

  @Post('api/payment/tournament-vietqr')
  @HttpCode(200)
  @ApiOperation({ summary: 'Khởi tạo mã thanh toán VietQR cho đăng ký Giải đấu (REG...)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, qrUrl, qrImageUrl, qrCode, bankCode, accountNumber, accountName, amount, transferContent, registrationCode, expiresAt }' })
  async createTournamentPaymentRequest(@Body() body: TournamentVietQRRequest) {
    return this.vietqrService.createTournamentPaymentRequest(body);
  }

  @Post('api/payment/vietqr/tournament')
  @HttpCode(200)
  @ApiOperation({ summary: 'Alias khởi tạo mã thanh toán VietQR cho đăng ký Giải đấu' })
  async createTournamentPaymentRequestAlias(@Body() body: TournamentVietQRRequest) {
    return this.vietqrService.createTournamentPaymentRequest(body);
  }

  @Post('api/vietqr/tournament')
  @HttpCode(200)
  @ApiOperation({ summary: 'Alias /api/vietqr/tournament tạo mã VietQR cho giải đấu' })
  async createTournamentPaymentRequestVietQrAlias(@Body() body: TournamentVietQRRequest) {
    return this.vietqrService.createTournamentPaymentRequest(body);
  }

  @Get('api/payment/tournament/:registrationCode')
  @ApiOperation({ summary: 'Tra cứu thông tin thanh toán giải đấu theo registrationCode (REG...)' })
  async getPaymentByRegistrationCode(@Param('registrationCode') registrationCode: string) {
    return this.vietqrService.getPaymentByRegistrationCode(registrationCode);
  }
}
