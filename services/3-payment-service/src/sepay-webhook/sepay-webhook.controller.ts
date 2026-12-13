import { Controller, Post, Get, Body, Param, Headers, Query, Req, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { SepayWebhookService } from './sepay-webhook.service';
import { Request } from 'express';

@ApiTags('Payment & Webhook')
@Controller()
export class SepayWebhookController {
  constructor(private readonly sepayService: SepayWebhookService) {}

  private extractClientIp(req: Request): string {
    return (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
  }

  private extractApiKey(req: Request, queryApiKey?: string): string | undefined {
    const headerKey = (req.headers['x-sepay-apikey'] || req.headers['x-api-key']) as string | undefined;
    return queryApiKey || headerKey;
  }

  @Post('api/payment/webhook')
  @HttpCode(200)
  @ApiOperation({ summary: 'Tiếp nhận webhook thanh toán từ SePay Gateway (Có xác thực bảo mật & Idempotent)' })
  @ApiResponse({ status: 200, description: 'Webhook xử lý thành công hoặc bỏ qua giao dịch lặp' })
  async handleWebhook(
    @Body() payload: any,
    @Headers('authorization') authHeader: string,
    @Query('apiKey') queryApiKey: string,
    @Req() req: Request,
  ) {
    return this.sepayService.handleWebhook(
      payload,
      this.extractClientIp(req),
      authHeader,
      this.extractApiKey(req, queryApiKey),
    );
  }

  @Post('api/payment/sepay-webhook')
  @HttpCode(200)
  @ApiOperation({ summary: 'Alias tiếp nhận webhook từ SePay' })
  async handleSepayWebhook(
    @Body() payload: any,
    @Headers('authorization') authHeader: string,
    @Query('apiKey') queryApiKey: string,
    @Req() req: Request,
  ) {
    return this.sepayService.handleWebhook(
      payload,
      this.extractClientIp(req),
      authHeader,
      this.extractApiKey(req, queryApiKey),
    );
  }

  @Post('api/webhooks/sepay')
  @HttpCode(200)
  @ApiOperation({ summary: 'Endpoint chuẩn tiếp nhận webhook SePay (Booking SP... & Tournament REG...)' })
  async handleWebhooksSepay(
    @Body() payload: any,
    @Headers('authorization') authHeader: string,
    @Query('apiKey') queryApiKey: string,
    @Req() req: Request,
  ) {
    return this.sepayService.handleWebhook(
      payload,
      this.extractClientIp(req),
      authHeader,
      this.extractApiKey(req, queryApiKey),
    );
  }

  @Post('api/payment/simulate-webhook/:bookingCode')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mô phỏng thanh toán SePay thành công (Hỗ trợ cả SP... và REG...)' })
  async simulateWebhook(@Param('bookingCode') bookingCode: string) {
    return this.sepayService.simulateWebhook(bookingCode);
  }

  @Post('api/payment/cancel-booking/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Hủy phiên thanh toán khi người dùng rời khỏi trang Payment.jsx' })
  async cancelPayment(@Param('id') id: string) {
    return this.sepayService.cancelPayment(parseInt(id, 10));
  }

  @Get('api/payment/check/:id')
  @ApiOperation({ summary: 'Kiểm tra trạng thái thanh toán theo bookingId' })
  async checkStatus(@Param('id') id: string) {
    return this.sepayService.checkPaymentStatus(parseInt(id, 10));
  }

  @Get('api/payment/status/:id')
  @ApiOperation({ summary: 'Alias kiểm tra trạng thái thanh toán' })
  async getStatus(@Param('id') id: string) {
    return this.sepayService.checkPaymentStatus(parseInt(id, 10));
  }

  @Get('api/payment/sync-sepay')
  @ApiOperation({ summary: 'Chủ động quét các giao dịch mới từ SePay API' })
  async syncSepay() {
    return this.sepayService.syncTransactionsFromSepay();
  }
}
