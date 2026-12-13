import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Body,
  Param,
  Query,
  Headers,
  Res,
  HttpCode,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { Response } from 'express';
import {
  TournamentsService,
  assertAdminAuth,
  isValidInternalSecret,
} from './tournaments.service';

@ApiTags('Tournaments & Community Events')
@Controller('api')
export class TournamentsController {
  constructor(private readonly tournamentsService: TournamentsService) {}

  // =========================================================================
  // PUBLIC TOURNAMENT APIs (NO JWT REQUIRED, STRICT PII STRIPPING)
  // =========================================================================

  @Get('tournaments')
  @ApiOperation({ summary: 'Public: Danh sách giải đấu & sự kiện cộng đồng kèm bộ đếm SQL Lazy TTL thời gian thực' })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'sport', required: false })
  @ApiQuery({ name: 'branchId', required: false })
  @ApiQuery({ name: 'eventType', required: false })
  @ApiQuery({ name: 'upcomingOnly', required: false })
  async listPublicTournaments(
    @Query('status') status?: string,
    @Query('sport') sport?: string,
    @Query('sportType') sportType?: string,
    @Query('sport_type') sportTypeSnake?: string,
    @Query('branchId') branchId?: string,
    @Query('branch_id') branchIdSnake?: string,
    @Query('eventType') eventType?: string,
    @Query('event_type') eventTypeSnake?: string,
    @Query('upcomingOnly') upcomingOnly?: string,
    @Query('upcoming_only') upcomingOnlySnake?: string,
  ) {
    return this.tournamentsService.listPublicTournaments({
      status,
      sport: sport ?? sportType ?? sportTypeSnake,
      branchId: branchId ?? branchIdSnake,
      eventType: eventType ?? eventTypeSnake,
      upcomingOnly: upcomingOnly ?? upcomingOnlySnake,
    });
  }

  // Đặt trước route :slug để tránh xung đột path
  @Get('tournaments/registrations/:registrationCode/status')
  @ApiOperation({
    summary: 'Public: Tra cứu trạng thái đơn đăng ký giải đấu (yêu cầu khớp SĐT / 4 số cuối / JWT chủ đơn)',
  })
  async getRegistrationStatus(
    @Param('registrationCode') registrationCode: string,
    @Query('phone') phone?: string,
    @Query('phoneLast4') phoneLast4?: string,
    @Query('phone_last4') phoneLast4Snake?: string,
    @Headers('authorization') authorization?: string,
  ) {
    return this.tournamentsService.getRegistrationStatus(
      registrationCode,
      { phone, phoneLast4: phoneLast4 ?? phoneLast4Snake },
      authorization,
    );
  }

  @Post('tournaments/registrations/:code/request-bank-refund')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Public: Yêu cầu hoàn tiền ngân hàng từ mã tín dụng 105% (thu hồi tức thì mã CR105 chống double-spend)',
  })
  async requestBankRefund(
    @Param('code') registrationCode: string,
    @Body() body: any,
    @Headers('authorization') authorization?: string,
  ) {
    return this.tournamentsService.requestBankRefund(registrationCode, body, authorization);
  }

  @Get('tournaments/:slug')
  @ApiOperation({
    summary: 'Public: Chi tiết giải đấu & danh sách đội đã chốt (tuyệt đối ẩn PII số điện thoại/email)',
  })
  async getPublicTournamentBySlug(@Param('slug') slug: string) {
    return this.tournamentsService.getPublicTournamentBySlug(slug);
  }

  @Post('tournaments/:id/register')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Public: Đăng ký đội tham gia giải đấu với SQL Lazy TTL 10 phút + Concurrency Lock + VietQR',
  })
  async registerTeam(
    @Param('id') idOrSlug: string,
    @Body() body: any,
    @Headers('authorization') authorization?: string,
  ) {
    return this.tournamentsService.registerTeam(idOrSlug, body, authorization);
  }

  // =========================================================================
  // INTERNAL PAYMENT SYNC FALLBACK (3-payment-service -> 2-booking-service)
  // =========================================================================

  @Post('internal/tournaments/sync-payment')
  @HttpCode(200)
  @ApiOperation({
    summary: '[Internal] Kênh Fallback REST đồng bộ thanh toán giải đấu (REG...) khi RabbitMQ gián đoạn',
  })
  async syncTournamentPaymentInternal(
    @Body() body: any,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    if (!isValidInternalSecret(internalSecret)) {
      throw new ForbiddenException('FORBIDDEN: Thiếu hoặc sai header x-internal-secret.');
    }
    const result = await this.tournamentsService.handleTournamentPaymentConfirmed(body);
    return {
      success: Boolean(result?.handled),
      ...result,
    };
  }

  // =========================================================================
  // ADMIN TOURNAMENT MANAGEMENT APIs (ROLE 1 JWT)
  // =========================================================================

  @Get('admin/tournaments')
  @ApiOperation({ summary: 'Admin: Danh sách toàn bộ giải đấu kèm cảnh báo 48h thiếu đội & yêu cầu hoàn tiền' })
  async listAdminTournaments(
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertAdminAuth(authorization, internalSecret);
    return this.tournamentsService.listAdminTournaments();
  }

  @Post('admin/tournaments')
  @HttpCode(200)
  @ApiOperation({ summary: 'Admin: Tạo giải đấu mới kèm cấu hình chặn sân động & cảnh báo trùng đơn đặt sân' })
  async createTournament(
    @Body() body: any,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertAdminAuth(authorization, internalSecret);
    return this.tournamentsService.createTournament(body);
  }

  // Đặt trước route :id để tránh xung đột path
  @Patch('admin/tournaments/registrations/:regId/refund-settled')
  @ApiOperation({ summary: 'Admin: Xác nhận đã chuyển khoản hoàn tiền ngân hàng (BANK_REFUND_PENDING -> BANK_REFUNDED)' })
  async markRefundSettled(
    @Param('regId') regId: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertAdminAuth(authorization, internalSecret);
    return this.tournamentsService.markRefundSettled(regId);
  }

  @Put('admin/tournaments/:id')
  @ApiOperation({ summary: 'Admin: Cập nhật thông tin giải đấu & lịch chặn sân động' })
  async updateTournament(
    @Param('id') id: string,
    @Body() body: any,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertAdminAuth(authorization, internalSecret);
    return this.tournamentsService.updateTournament(parseInt(id, 10), body);
  }

  @Post('admin/tournaments/:id/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Admin: Hủy giải đấu — Mở khóa sân tức thì 0ms, thu hồi banner & tự động cấp tín dụng 105% cho các đội PAID',
  })
  async cancelTournament(
    @Param('id') id: string,
    @Body() body: any,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertAdminAuth(authorization, internalSecret);
    return this.tournamentsService.cancelTournament(parseInt(id, 10), body);
  }

  @Get('admin/tournaments/:id/registrations')
  @ApiOperation({ summary: 'Admin: Danh sách đầy đủ đội đăng ký (bao gồm SĐT, Email, Credit, Attribution)' })
  async listAdminRegistrations(
    @Param('id') id: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertAdminAuth(authorization, internalSecret);
    return this.tournamentsService.listAdminRegistrations(parseInt(id, 10));
  }

  @Get('admin/tournaments/:id/registrations/export-csv')
  @ApiOperation({ summary: 'Admin: Xuất file CSV (UTF-8 BOM) danh sách đội đăng ký giải đấu' })
  async exportRegistrationsCsv(
    @Param('id') id: string,
    @Res() res: Response,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertAdminAuth(authorization, internalSecret);
    const { filename, csvContent } = await this.tournamentsService.exportRegistrationsCsv(parseInt(id, 10));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(csvContent);
  }

  @Post('admin/tournaments/:id/generate-ai-campaign')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Admin: 1-Click tạo Poster & Chiến dịch AI Marketing từ giải đấu (NORMAL | LAST_CALL)',
  })
  async generateAiCampaign(
    @Param('id') id: string,
    @Body() body: any,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertAdminAuth(authorization, internalSecret);
    return this.tournamentsService.generateAiCampaignBridge(parseInt(id, 10), body, authorization);
  }
}
