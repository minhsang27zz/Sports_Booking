import { Controller, Post, Get, Patch, Body, Param, Headers, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { CheckInsService } from './check-ins.service';
import { assertAuthenticatedUser } from '../common/internal-auth';

@ApiTags('Check-Ins')
@Controller('api/check-ins')
export class CheckInsController {
  constructor(private readonly checkInsService: CheckInsService) {}

  @Post('generate/:bookingId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sinh mã QR check-in một lần cho đơn đặt sân (kế thừa campaign & bonus perks)' })
  @ApiResponse({ status: 200, description: 'Trả về token, qrPayload và bonusPerks' })
  async generateCheckInToken(
    @Param('bookingId') bookingId: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    const caller = assertAuthenticatedUser(authorization, userId, userRole);
    return this.checkInsService.generateCheckInToken(parseInt(bookingId, 10), {
      userId: caller.userId,
      isStaff: caller.isStaff,
    });
  }

  @Post('scan')
  @HttpCode(200)
  @ApiOperation({ summary: 'Nhân viên quét mã QR điểm danh khách vào sân (chống dùng lại mã + hiển thị quà tặng chiến dịch)' })
  @ApiResponse({ status: 200, description: 'Điểm danh thành công, trả về checkInData và campaignReward' })
  @ApiResponse({ status: 400, description: 'Mã QR đã được quét trước đó' })
  async scanCheckIn(
    @Body()
    body: {
      token?: string;
      qrToken?: string;
      qr_checkin_token?: string;
      qrPayload?: string;
      staffId?: number;
      staffName?: string;
      deliveredBy?: string;
      notes?: string;
    },
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-name') userName?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    return this.checkInsService.scanCheckIn(body, { userId, userName, userRole });
  }

  @Post('verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Alias của /scan: Nhân viên xác thực và điểm danh mã QR một lần' })
  async verifyCheckIn(
    @Body() body: any,
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-name') userName?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    return this.checkInsService.scanCheckIn(body, { userId, userName, userRole });
  }

  @Patch(':id/deliver-perks')
  @HttpCode(200)
  @ApiOperation({ summary: 'Nhân viên xác nhận đã trao quà tặng kèm chiến dịch cho khách check-in' })
  @ApiResponse({ status: 200, description: 'Cập nhật perks_delivered = 1 thành công' })
  async deliverPerks(
    @Param('id') id: string,
    @Body() body?: { deliveredBy?: string; staffName?: string; notes?: string },
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-name') userName?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    return this.checkInsService.deliverPerks(parseInt(id, 10), body, { userId, userName, userRole });
  }

  @Get('booking/:bookingId')
  @ApiOperation({ summary: 'Tra cứu thông tin check-in theo ID đơn đặt sân' })
  async getCheckInByBooking(
    @Param('bookingId') bookingId: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    const caller = assertAuthenticatedUser(authorization, userId, userRole);
    return this.checkInsService.getCheckInByBooking(parseInt(bookingId, 10), {
      userId: caller.userId,
      isStaff: caller.isStaff,
    });
  }

  @Get()
  @ApiOperation({ summary: 'Danh sách lịch sử điểm danh check-in (Staff/Admin)' })
  async listCheckIns() {
    return this.checkInsService.getAllCheckIns();
  }

  @Get('admin/list')
  @ApiOperation({ summary: 'Danh sách lịch sử điểm danh check-in (Admin/Staff)' })
  async getAllCheckIns() {
    return this.checkInsService.getAllCheckIns();
  }
}
