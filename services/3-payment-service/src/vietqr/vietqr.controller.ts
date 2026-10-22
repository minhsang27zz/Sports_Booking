import { Controller, Post, Get, Body, Param, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { VietQRService } from './vietqr.service';

@ApiTags('VietQR Payment')
@Controller('api/payment')
export class VietQRController {
  constructor(private readonly vietqrService: VietQRService) {}

  @Post('request')
  @HttpCode(200)
  @ApiOperation({ summary: 'Khởi tạo mã thanh toán VietQR cho đơn đặt sân (Payment.jsx)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, qrUrl, bookingCode, amount, bank, accountNo, ... }' })
  async createPaymentRequest(@Body() body: any) {
    const bookingId = body?.bookingId || body?.id;
    return this.vietqrService.createPaymentRequest(Number(bookingId), body?.amount, body?.bookingCode);
  }

  @Get('booking/:id')
  @ApiOperation({ summary: 'Tra cứu thông tin thanh toán theo mã bookingId' })
  async getPaymentByBooking(@Param('id') bookingId: string) {
    return this.vietqrService.getPaymentByBookingId(parseInt(bookingId, 10));
  }
}
