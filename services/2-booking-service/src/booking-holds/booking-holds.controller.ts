import { Controller, Post, Get, Body, Param, Query, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { BookingHoldsService } from './booking-holds.service';

@ApiTags('Booking Holds')
@Controller('api/booking-holds')
export class BookingHoldsController {
  constructor(private readonly holdsService: BookingHoldsService) {}

  @Post('hold')
  @HttpCode(200)
  @ApiOperation({ summary: 'Giữ sân tạm thời trong 5-10 phút chống đặt trùng' })
  @ApiResponse({ status: 200, description: 'Giữ sân thành công, trả về holdToken và expiresAt' })
  @ApiResponse({ status: 409, description: 'Khung giờ này đang có người khác giữ hoặc đã đặt' })
  async holdSlot(@Body() body: any) {
    return this.holdsService.holdSlot(body);
  }

  @Post('release')
  @HttpCode(200)
  @ApiOperation({ summary: 'Giải phóng khung giờ giữ chỗ chủ động' })
  async releaseSlot(@Body('holdToken') holdToken: string) {
    return this.holdsService.releaseSlot(holdToken);
  }

  @Get('field/:id')
  @ApiOperation({ summary: 'Tra cứu các khung giờ đang được giữ chỗ tạm thời của sân' })
  async getActiveHolds(@Param('id') fieldId: string, @Query('date') date: string) {
    return this.holdsService.getActiveHolds(parseInt(fieldId, 10), date);
  }
}
