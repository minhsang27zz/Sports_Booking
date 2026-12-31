import { Controller, Post, Get, Body, Param, Query, Headers, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { BookingHoldsService } from './booking-holds.service';
import { resolveAuthenticatedUserOptional } from '../common/internal-auth';

@ApiTags('Booking Holds')
@Controller('api/booking-holds')
export class BookingHoldsController {
  constructor(private readonly holdsService: BookingHoldsService) {}

  @Post('hold')
  @HttpCode(200)
  @ApiOperation({ summary: 'Giữ sân tạm thời (5-10 phút) & khóa giá động + voucher 60% floor cho 1 hoặc nhiều khung giờ' })
  @ApiResponse({ status: 200, description: 'Giữ sân & khóa giá thành công, trả về holdToken, lockToken, lockedPrice, slotBreakdown, bonusPerks' })
  @ApiResponse({ status: 400, description: 'Voucher không hợp lệ, hết hạn hoặc không khớp điều kiện khung giờ' })
  @ApiResponse({ status: 409, description: 'Khung giờ này đang có người khác giữ hoặc đã đặt' })
  async holdSlot(
    @Body() body: any,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const authUser = resolveAuthenticatedUserOptional(authorization, headerUserId, headerUserRole);
    let payload = body;
    if (authUser?.userId) {
      payload =
        authUser.isStaff && (body?.userId || body?.user_id)
          ? body
          : { ...(body || {}), userId: authUser.userId };
    }
    return this.holdsService.holdSlot(payload);
  }

  @Get('verify')
  @ApiOperation({ summary: 'Xác thực phiên giữ chỗ & giá đã khóa (In-flight Hold Protection)' })
  async verifyHold(
    @Query('holdToken') holdToken?: string,
    @Query('lockToken') lockToken?: string,
    @Query('hold_token') holdTokenSnake?: string,
    @Query('lock_token') lockTokenSnake?: string,
  ) {
    return this.holdsService.verifyHold(holdToken || holdTokenSnake, lockToken || lockTokenSnake);
  }

  @Get('verify/:token')
  @ApiOperation({ summary: 'Xác thực phiên giữ chỗ theo path token (holdToken hoặc lockToken)' })
  async verifyHoldByParam(@Param('token') token: string) {
    const isLock = token?.startsWith('PLOCK_');
    return this.holdsService.verifyHold(isLock ? undefined : token, isLock ? token : undefined);
  }

  @Post('release')
  @HttpCode(200)
  @ApiOperation({ summary: 'Giải phóng khung giờ giữ chỗ chủ động' })
  async releaseSlot(@Body() body: any) {
    const holdToken = typeof body === 'string' ? body : body?.holdToken || body?.hold_token;
    return this.holdsService.releaseSlot(holdToken);
  }

  @Get('field/:id')
  @ApiOperation({ summary: 'Tra cứu các khung giờ đang được giữ chỗ tạm thời của sân' })
  async getActiveHolds(@Param('id') fieldId: string, @Query('date') date: string) {
    return this.holdsService.getActiveHolds(parseInt(fieldId, 10), date);
  }
}
