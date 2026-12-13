import { Controller, Get, Post, Delete, Body, Param, Headers, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ReviewsService } from './reviews.service';

@ApiTags('Reviews')
@Controller('api/reviews')
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Get()
  @ApiOperation({ summary: 'Lấy tất cả đánh giá mới nhất trên toàn hệ thống' })
  async getAllReviews() {
    const list = await this.reviewsService.getAllReviews();
    return { success: true, count: list.length, data: list };
  }

  @Get('field/:fieldId')
  @ApiOperation({ summary: 'Lấy danh sách đánh giá của sân thể thao' })
  async getFieldReviews(@Param('fieldId') fieldId: string) {
    const list = await this.reviewsService.getFieldReviews(parseInt(fieldId, 10));
    return { success: true, count: list.length, data: list };
  }

  @Get('branch/:branchId')
  @ApiOperation({ summary: 'Lấy danh sách đánh giá của các sân thuộc chi nhánh' })
  async getBranchReviews(@Param('branchId') branchId: string) {
    const list = await this.reviewsService.getBranchReviews(parseInt(branchId, 10));
    return { success: true, count: list.length, data: list };
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: 'Gửi đánh giá và bình luận về sân thể thao (+15 điểm Loyalty)' })
  async createReview(
    @Body() body: any,
    @Headers('authorization') authHeader?: string,
  ) {
    return this.reviewsService.createReview(body, authHeader);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Xóa đánh giá' })
  async deleteReview(@Param('id') id: string) {
    return this.reviewsService.deleteReview(parseInt(id, 10));
  }
}
