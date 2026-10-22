import { Controller, Post, Get, Body, Param, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { CheckInsService } from './check-ins.service';

@ApiTags('Check-Ins')
@Controller('api/check-ins')
export class CheckInsController {
  constructor(private readonly checkInsService: CheckInsService) {}

  @Post('generate/:bookingId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sinh mã QR check-in một lần cho đơn đặt sân' })
  @ApiResponse({ status: 200, description: 'Trả về token và qrPayload' })
  async generateCheckInToken(@Param('bookingId') bookingId: string) {
    return this.checkInsService.generateCheckInToken(parseInt(bookingId, 10));
  }

  @Post('scan')
  @HttpCode(200)
  @ApiOperation({ summary: 'Nhân viên quét mã QR điểm danh khách vào sân (chống dùng lại mã)' })
  @ApiResponse({ status: 200, description: 'Điểm danh thành công' })
  @ApiResponse({ status: 400, description: 'Mã QR đã được quét trước đó' })
  async scanCheckIn(@Body() body: { token: string; staffId?: number; notes?: string }) {
    return this.checkInsService.scanCheckIn(body);
  }

  @Get('booking/:bookingId')
  @ApiOperation({ summary: 'Tra cứu thông tin check-in theo ID đơn đặt sân' })
  async getCheckInByBooking(@Param('bookingId') bookingId: string) {
    return this.checkInsService.getCheckInByBooking(parseInt(bookingId, 10));
  }

  @Get('admin/list')
  @ApiOperation({ summary: 'Danh sách lịch sử điểm danh check-in (Admin/Staff)' })
  async getAllCheckIns() {
    return this.checkInsService.getAllCheckIns();
  }
}
