import { Controller, Post, Get, Body, Param, Headers, Req, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { SepayWebhookService } from './sepay-webhook.service';
import { Request } from 'express';

@ApiTags('Payment & Webhook')
@Controller('api/payment')
export class SepayWebhookController {
  constructor(private readonly sepayService: SepayWebhookService) {}

  @Post('webhook')
  @HttpCode(200)
  @ApiOperation({ summary: 'Tiếp nhận webhook thanh toán từ SePay Gateway (Có xác thực bảo mật & Idempotent)' })
  @ApiResponse({ status: 200, description: 'Webhook xử lý thành công hoặc bỏ qua giao dịch lặp' })
  async handleWebhook(
    @Body() payload: any,
    @Headers('authorization') authHeader: string,
    @Req() req: Request,
  ) {
    const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    return this.sepayService.handleWebhook(payload, ip, authHeader);
  }

  @Post('sepay-webhook')
  @HttpCode(200)
  @ApiOperation({ summary: 'Alias tiếp nhận webhook từ SePay' })
  async handleSepayWebhook(
    @Body() payload: any,
    @Headers('authorization') authHeader: string,
    @Req() req: Request,
  ) {
    const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    return this.sepayService.handleWebhook(payload, ip, authHeader);
  }

  @Post('simulate-webhook/:bookingCode')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mô phỏng thanh toán SePay thành công (Dành cho nút Giả Lập trên UI Payment.jsx)' })
  async simulateWebhook(@Param('bookingCode') bookingCode: string) {
    return this.sepayService.simulateWebhook(bookingCode);
  }

  @Post('cancel-booking/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Hủy phiên thanh toán khi người dùng rời khỏi trang Payment.jsx' })
  async cancelPayment(@Param('id') id: string) {
    return this.sepayService.cancelPayment(parseInt(id, 10));
  }

  @Get('check/:id')
  @ApiOperation({ summary: 'Kiểm tra trạng thái thanh toán theo bookingId' })
  async checkStatus(@Param('id') id: string) {
    return this.sepayService.checkPaymentStatus(parseInt(id, 10));
  }

  @Get('status/:id')
  @ApiOperation({ summary: 'Alias kiểm tra trạng thái thanh toán' })
  async getStatus(@Param('id') id: string) {
    return this.sepayService.checkPaymentStatus(parseInt(id, 10));
  }

  @Get('sync-sepay')
  @ApiOperation({ summary: 'Chủ động quét các giao dịch mới từ SePay API' })
  async syncSepay() {
    return this.sepayService.syncTransactionsFromSepay();
  }
}
