import { Controller, Get, Post, Delete, Body, Param, Query, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { BookingsService } from './bookings.service';
import { BookingHoldsService } from '../booking-holds/booking-holds.service';
import { PaymentEventConsumer } from '../messaging/payment-event.consumer';

@ApiTags('Bookings')
@Controller('api')
export class BookingsController {
  constructor(
    private readonly bookingsService: BookingsService,
    private readonly bookingHoldsService: BookingHoldsService,
    private readonly paymentEventConsumer: PaymentEventConsumer,
  ) {}

  @Post('booking/holds')
  @HttpCode(200)
  @ApiOperation({ summary: 'Giữ sân tạm thời trong 5-10 phút chống đặt trùng (/api/booking/holds)' })
  @ApiResponse({ status: 200, description: 'Giữ sân thành công, trả về holdToken và expiresAt' })
  @ApiResponse({ status: 409, description: 'Khung giờ này đang có người khác giữ hoặc đã đặt' })
  async holdSlotBooking(@Body() body: any) {
    return this.bookingHoldsService.holdSlot(body);
  }

  @Post('booking/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Xác nhận tạo đơn đặt sân mới (BookingModal.jsx)' })
  @ApiResponse({ status: 200, description: 'Tạo đơn thành công, trả về { success: true, bookingId, bookingCode }' })
  async confirmBooking(@Body() body: any) {
    return this.bookingsService.confirmBooking(body);
  }

  @Get('fields/availability')
  @ApiOperation({ summary: 'Tổng hợp trạng thái trống/đã đặt của toàn bộ sân theo ngày (FieldList.jsx)' })
  async getFieldsAvailability(@Query('date') date: string) {
    return this.bookingsService.getFieldsAvailabilityByDate(date);
  }

  @Get('fields/:id/booked-slots')
  @ApiOperation({ summary: 'Lấy các khung giờ đã được đặt của sân theo ngày (BookingModal.jsx)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, bookedSlots: [...] }' })
  async getBookedSlots(@Param('id') fieldId: string, @Query('date') date: string) {
    return this.bookingsService.getBookedSlots(parseInt(fieldId, 10), date);
  }

  @Get('auth/bookings')
  @ApiOperation({ summary: 'Lấy lịch sử đặt sân của người dùng (Profile.jsx)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, data: [...] }' })
  async getUserBookings(@Query('username') username?: string, @Query('name') name?: string) {
    return this.bookingsService.getUserBookings(username, name);
  }

  @Get('admin/bookings')
  @ApiOperation({ summary: 'Lấy toàn bộ danh sách đơn đặt sân cho Quản trị viên (Dashboard.jsx)' })
  @ApiResponse({ status: 200, description: 'Trả về trực tiếp mảng các đơn đặt [...]' })
  async getAllAdminBookings() {
    return this.bookingsService.getAllAdminBookings();
  }

  @Get('bookings/:id/payment-status')
  @ApiOperation({ summary: 'Kiểm tra trạng thái thanh toán của đơn đặt (Payment.jsx polling)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, payment_status, ... }' })
  async getPaymentStatus(@Param('id') id: string) {
    return this.bookingsService.getPaymentStatus(parseInt(id, 10));
  }

  @Post('bookings/:id/apply-promotion')
  @HttpCode(200)
  @ApiOperation({ summary: 'Áp dụng mã giảm giá trực tiếp tại trang Thanh toán giao dịch (Payment.jsx)' })
  async applyPromotionToBooking(@Param('id') id: string, @Body() body: { code: string }) {
    return this.bookingsService.applyPromotionToBooking(parseInt(id, 10), body?.code);
  }

  @Post('bookings/:id/remove-promotion')
  @HttpCode(200)
  @ApiOperation({ summary: 'Gỡ mã giảm giá khỏi đơn đặt sân tại trang Thanh toán giao dịch (Payment.jsx)' })
  async removePromotionFromBooking(@Param('id') id: string) {
    return this.bookingsService.removePromotionFromBooking(parseInt(id, 10));
  }

  @Post('payment/cancel-booking/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Hủy đơn đặt sân khi khách hàng bấm Hủy trên trang Payment' })
  async cancelBookingFromPayment(@Param('id') id: string) {
    return this.bookingsService.cancelBooking(parseInt(id, 10));
  }

  @Post('admin/bookings/:id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Duyệt đơn đặt sân (Admin)' })
  async approveBooking(@Param('id') id: string) {
    return this.bookingsService.approveBooking(parseInt(id, 10));
  }

  @Post('admin/bookings/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Hủy đơn đặt sân (Admin)' })
  async cancelBooking(@Param('id') id: string) {
    return this.bookingsService.cancelBooking(parseInt(id, 10));
  }

  @Delete('admin/bookings/:id')
  @ApiOperation({ summary: 'Xóa vĩnh viễn đơn đặt sân (Admin)' })
  async deleteBooking(@Param('id') id: string) {
    return this.bookingsService.deleteBooking(parseInt(id, 10));
  }

  // --- INTERNAL APIS DÀNH CHO TRỢ LÝ AI (4-ai-service) ---

  @Get('internal/bookings/availability')
  @ApiOperation({ summary: 'API nội bộ cho AI: Kiểm tra lịch trống của sân' })
  async getAvailabilityForAI(@Query('fieldId') fieldId: string, @Query('date') date: string) {
    return this.bookingsService.getAvailabilityForAI(parseInt(fieldId, 10), date);
  }

  @Post('internal/bookings/hold')
  @HttpCode(200)
  @ApiOperation({ summary: 'API nội bộ cho AI: Tạo giữ chỗ sau khi người dùng xác nhận' })
  async createHoldForAI(@Body() body: any) {
    return this.bookingsService.createHoldForAI(body);
  }

  @Get('internal/bookings/:id')
  @ApiOperation({ summary: 'API nội bộ cho AI: Lấy chi tiết đơn đặt theo ID' })
  async getBookingDetailInternal(@Param('id') id: string) {
    return this.bookingsService.getBookingDetailInternal(parseInt(id, 10));
  }

  @Post('internal/bookings/sync-payment')
  @HttpCode(200)
  @ApiOperation({ summary: 'API nội bộ đồng bộ trạng thái thanh toán từ Payment Service (Fallback Channel)' })
  async syncPaymentInternal(@Body() body: any) {
    if (body.type === 'failed') {
      await this.paymentEventConsumer.handlePaymentFailed(body);
      return { success: true, message: 'Đã cập nhật trạng thái thanh toán thất bại' };
    } else {
      await this.paymentEventConsumer.handlePaymentConfirmed(body);
      return { success: true, message: 'Đã cập nhật trạng thái thanh toán thành công' };
    }
  }
}
