import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  HttpCode,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { PromotionsService } from './promotions.service';
import {
  assertAdminOrInternal,
  assertValidInternalSecret,
  resolveAuthenticatedUserOptional,
} from '../common/internal-auth';

function assertAdminOrInternalAccess(
  authorization?: string,
  internalSecret?: string,
  userRoleHeader?: string,
): void {
  assertAdminOrInternal(authorization, internalSecret, userRoleHeader);
}

@ApiTags('Promotions & Vouchers')
@Controller('api')
export class PromotionsController {
  constructor(private readonly promotionsService: PromotionsService) {}

  @Get('promotions')
  @ApiOperation({ summary: 'Lấy danh sách các voucher khuyến mãi đang có hiệu lực và còn lượt sử dụng' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, count, data: [...] }' })
  async getActivePromotions() {
    return this.promotionsService.getAllActivePromotions();
  }

  @Get('promotions/available')
  @ApiOperation({ summary: 'Public: Lấy danh sách voucher & chiến dịch khuyến mãi đang khả dụng' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, count, data: [...] }' })
  async getAvailablePromotions() {
    return this.promotionsService.getAllActivePromotions();
  }

  @Get('promotions/active-banners')
  @ApiOperation({
    summary: 'Public (< 25ms): Lấy danh sách banner chiến dịch đang ACTIVE hoặc UPCOMING_TEASER từ sporty_booking_db (không gọi AI Service)',
  })
  @ApiQuery({ name: 'branchId', required: false, description: 'Lọc theo mã chi nhánh (ví dụ: 1)' })
  @ApiQuery({ name: 'sport', required: false, description: 'Lọc theo bộ môn thể thao (alias của sportType, ví dụ: Bóng đá, football)' })
  @ApiQuery({ name: 'sportType', required: false, description: 'Lọc theo bộ môn thể thao (ví dụ: Bóng đá, football)' })
  @ApiQuery({
    name: 'placement',
    required: false,
    description: 'Lọc theo vị trí hiển thị (HOMEPAGE_HERO | HOMEPAGE_BANNER | HOMEPAGE_POPUP | TOP_TICKER | COURT_GRID | MATCHMAKING_BANNER)',
  })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, count, banners: [...], data: [...] }' })
  async getActiveBanners(
    @Query('branchId') branchId?: string,
    @Query('branch_id') branchIdSnake?: string,
    @Query('sportType') sportType?: string,
    @Query('sport_type') sportTypeSnake?: string,
    @Query('sport') sport?: string,
    @Query('placement') placement?: string,
    @Query('favoriteSports') favoriteSports?: string,
    @Query('favorite_sports') favoriteSportsSnake?: string,
    @Query('preferredBranchId') preferredBranchId?: string,
    @Query('preferred_branch_id') preferredBranchIdSnake?: string,
    @Query('userId') queryUserId?: string,
    @Query('user_id') queryUserIdSnake?: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const authUser = resolveAuthenticatedUserOptional(authorization, headerUserId, headerUserRole);
    const resolvedUserId = authUser?.userId ?? queryUserId ?? queryUserIdSnake ?? null;
    return this.promotionsService.getActiveBanners({
      branchId: branchId ?? branchIdSnake,
      sportType: sportType ?? sportTypeSnake ?? sport,
      placement,
      userId: resolvedUserId,
      favoriteSports: favoriteSports ?? favoriteSportsSnake,
      preferredBranchId: preferredBranchId ?? preferredBranchIdSnake,
    });
  }

  @Post('promotions/validate')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Kiểm tra Dual-Layer & tính toán giảm giá từng khung giờ với rào chắn sàn 60% chống giảm giá kép',
  })
  @ApiResponse({
    status: 200,
    description: 'Trả về chi tiết từng khung giờ (voucherApplied, floorClamped, finalSlotPrice, bonusPerks)',
  })
  async validatePromotion(
    @Body() body: any,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const authUser = resolveAuthenticatedUserOptional(authorization, headerUserId, headerUserRole);
    return this.promotionsService.evaluateVoucherForSlots({
      voucherCode: body?.voucherCode ?? body?.voucher_code ?? body?.code,
      fieldId: body?.fieldId ?? body?.field_id ?? null,
      branchId: body?.branchId ?? body?.branch_id ?? null,
      sportType: body?.sportType ?? body?.sport_type ?? null,
      date: body?.date ?? body?.bookingDate ?? body?.booking_date ?? null,
      slots: body?.slots,
      originalPrice: body?.originalPrice ?? body?.original_price ?? body?.price,
      basePrice: body?.basePrice ?? body?.base_price,
      userId: authUser?.userId ?? body?.userId ?? body?.user_id ?? null,
    });
  }

  @Post('promotions/apply')
  @HttpCode(200)
  @ApiOperation({ summary: 'Kiểm tra và áp dụng voucher giảm giá (tương thích ngược)' })
  @ApiResponse({ status: 200, description: 'Áp dụng thành công, trả về số tiền giảm, giá cuối và số lượt còn lại' })
  async applyPromotion(@Body() body: { code: string; price?: number; originalPrice?: number }) {
    const price = body.originalPrice || body.price || 0;
    return this.promotionsService.applyPromotion(body.code, price);
  }

  @Get('promotions/campaign-metrics')
  @ApiOperation({
    summary: 'Admin: Lấy thống kê lượt dùng, doanh thu sinh ra và trạng thái vòng đời theo danh sách campaignCodes',
  })
  @ApiQuery({
    name: 'campaignCodes',
    required: false,
    description: 'Danh sách mã chiến dịch phân cách bởi dấu phẩy (ví dụ: MKT_20261123_Q1_ABC,CAMP_01)',
  })
  @ApiResponse({
    status: 200,
    description: 'Trả về { success: true, metrics: { [campaignCode]: { campaignCode, voucherCode, usedCount, revenueGenerated, lifecycleStatus, usageLimit, startAt, endAt } } }',
  })
  async getCampaignMetrics(
    @Query('campaignCodes') campaignCodes?: string,
    @Query('codes') codes?: string,
  ) {
    return this.promotionsService.getCampaignMetrics(campaignCodes ?? codes);
  }

  @Post('promotions/internal/sync-campaign')
  @HttpCode(200)
  @ApiOperation({
    summary: '[Internal] Đồng bộ chiến dịch AI Marketing Co-Pilot Stage 5 vào dbo.promotions & phát Socket.io',
  })
  @ApiResponse({
    status: 200,
    description: 'Đồng bộ thành công, trả về { success, synced, sync_status: "SYNCED_BOOKING_SERVICE", promotionId, campaignCode, voucherCode, lifecycleStatus, ... }',
  })
  async syncCampaignInternal(
    @Body() body: any,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertValidInternalSecret(internalSecret);
    return this.promotionsService.syncCampaign(body);
  }

  @Post('promotions/internal/revoke-campaign')
  @HttpCode(200)
  @ApiOperation({
    summary: '[Internal] Thu hồi chiến dịch Marketing (lifecycle_status = REVOKED, is_active = 0) & phát Socket.io',
  })
  @ApiResponse({
    status: 200,
    description: 'Thu hồi thành công và phát marketing:campaign_updated + marketing:campaign_expired',
  })
  async revokeCampaignInternal(
    @Body() body: any,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertValidInternalSecret(internalSecret);
    return this.promotionsService.revokeCampaign(body);
  }

  @Post('promotions/internal/marketing-sync')
  @HttpCode(200)
  @ApiOperation({
    summary: '[Internal Alias] Đồng bộ idempotent mã Voucher từ AI Auto-Marketing vào bảng promotions & phát Socket.io marketing:updated',
  })
  @ApiResponse({
    status: 200,
    description: 'Đồng bộ thành công, trả về { success, synced, sync_status, promotionId, code, discountPercent, maxUses, usageCount, totalRevenue, syncedAt }',
  })
  async syncMarketingPromotion(@Body() body: any) {
    return this.promotionsService.syncMarketingPromotion(body);
  }

  @Get('promotions/internal/usage-stats')
  @ApiOperation({
    summary: '[Internal] Thống kê lượt sử dụng thực tế & doanh thu sinh ra theo từng mã Voucher trong sporty_booking_db',
  })
  @ApiQuery({
    name: 'codes',
    required: false,
    description: 'Danh sách mã voucher phân cách bởi dấu phẩy (ví dụ: OFFPEAK_Q1_25,WELCOME2026)',
  })
  @ApiResponse({
    status: 200,
    description: 'Trả về { success: true, stats: { [code]: { usageCount, totalRevenue, isActive, maxUses, discountPercent } } }',
  })
  async getInternalUsageStats(@Query('codes') codes?: string) {
    return this.promotionsService.getMarketingUsageStats(codes);
  }

  @Get('admin/marketing/revenue-attribution')
  @ApiOperation({
    summary: 'Admin / Internal (< 15ms): Tổng hợp doanh thu & đơn thanh toán theo Attribution (campaign_code, placement, variant_key)',
  })
  @ApiQuery({ name: 'from', required: false, description: 'Ngày/giờ bắt đầu (YYYY-MM-DD hoặc ISO)' })
  @ApiQuery({ name: 'to', required: false, description: 'Ngày/giờ kết thúc (YYYY-MM-DD hoặc ISO)' })
  @ApiQuery({ name: 'campaignCode', required: false, description: 'Lọc theo mã chiến dịch cụ thể' })
  @ApiResponse({
    status: 200,
    description: 'Trả về { success: true, query_ms, rows: [...], totals: {...} }',
  })
  async getRevenueAttribution(
    @Query('from') from?: string,
    @Query('from_date') fromDateSnake?: string,
    @Query('fromDate') fromDateCamel?: string,
    @Query('to') to?: string,
    @Query('to_date') toDateSnake?: string,
    @Query('toDate') toDateCamel?: string,
    @Query('campaignCode') campaignCode?: string,
    @Query('campaign_code') campaignCodeSnake?: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    assertAdminOrInternalAccess(authorization, internalSecret, userRole);
    return this.promotionsService.getRevenueAttribution({
      from: from ?? fromDateSnake ?? fromDateCamel,
      to: to ?? toDateSnake ?? toDateCamel,
      campaignCode: campaignCode ?? campaignCodeSnake,
    });
  }

  @Get('admin/promotions')
  @ApiOperation({ summary: 'Lấy toàn bộ danh sách khuyến mãi (Admin)' })
  async getAdminPromotions() {
    return this.promotionsService.getAllAdminPromotions();
  }

  @Get('admin/promotions/:id')
  @ApiOperation({ summary: 'Chi tiết một khuyến mãi theo ID' })
  async getPromotionById(@Param('id') id: string) {
    return this.promotionsService.getPromotionById(parseInt(id, 10));
  }

  @Post('admin/promotions')
  @HttpCode(200)
  @ApiOperation({ summary: 'Tạo / Phát hành mã khuyến mãi mới' })
  async createPromotion(@Body() body: any) {
    return this.promotionsService.createPromotion(body);
  }

  @Post('admin/promotions/issue-batch')
  @HttpCode(200)
  @ApiOperation({ summary: 'Phát hành hàng loạt mã giảm giá (Batch Voucher Issuance) có giới hạn số lượng' })
  async issueBatchPromotions(@Body() body: any) {
    return this.promotionsService.issueBatchPromotions(body);
  }

  @Put('admin/promotions/:id')
  @ApiOperation({ summary: 'Cập nhật mã khuyến mãi, giới hạn số lượng hoặc trạng thái phát hành' })
  async updatePromotion(@Param('id') id: string, @Body() body: any) {
    return this.promotionsService.updatePromotion(parseInt(id, 10), body);
  }

  @Delete('admin/promotions/:id')
  @ApiOperation({ summary: 'Xóa mã khuyến mãi' })
  async deletePromotion(@Param('id') id: string) {
    return this.promotionsService.deletePromotion(parseInt(id, 10));
  }
}
