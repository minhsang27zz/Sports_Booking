import { Controller, Get, Post, Put, Delete, Body, Param, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { PromotionsService } from './promotions.service';

@ApiTags('Promotions & Vouchers')
@Controller('api')
export class PromotionsController {
  constructor(private readonly promotionsService: PromotionsService) {}

  @Get('promotions')
  @ApiOperation({ summary: 'Lấy danh sách các voucher khuyến mãi đang có hiệu lực' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, data: [...] }' })
  async getActivePromotions() {
    return this.promotionsService.getAllActivePromotions();
  }

  @Post('promotions/apply')
  @HttpCode(200)
  @ApiOperation({ summary: 'Kiểm tra và áp dụng voucher giảm giá' })
  @ApiResponse({ status: 200, description: 'Áp dụng thành công, trả về số tiền giảm và giá cuối' })
  async applyPromotion(@Body() body: { code: string; price?: number; originalPrice?: number }) {
    const price = body.originalPrice || body.price || 0;
    return this.promotionsService.applyPromotion(body.code, price);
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
  @ApiOperation({ summary: 'Tạo mã khuyến mãi mới' })
  async createPromotion(@Body() body: any) {
    return this.promotionsService.createPromotion(body);
  }

  @Put('admin/promotions/:id')
  @ApiOperation({ summary: 'Cập nhật mã khuyến mãi' })
  async updatePromotion(@Param('id') id: string, @Body() body: any) {
    return this.promotionsService.updatePromotion(parseInt(id, 10), body);
  }

  @Delete('admin/promotions/:id')
  @ApiOperation({ summary: 'Xóa mã khuyến mãi' })
  async deletePromotion(@Param('id') id: string) {
    return this.promotionsService.deletePromotion(parseInt(id, 10));
  }
}
