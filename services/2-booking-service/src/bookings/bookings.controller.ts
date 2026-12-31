import { requireChatCustomer } from './chat-booking-auth';
import { Controller, Get, Post, Put, Delete, Body, Param, Query, Headers, HttpCode, BadRequestException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { BookingsService } from './bookings.service';
import { BookingHoldsService } from '../booking-holds/booking-holds.service';
import { PaymentEventConsumer } from '../messaging/payment-event.consumer';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { assertAuthenticatedUser, assertValidInternalSecret, resolveAuthenticatedUserOptional } from '../common/internal-auth';

@ApiTags('Bookings')
@Controller('api')
export class BookingsController {
  constructor(
    private readonly bookingsService: BookingsService,
    private readonly bookingHoldsService: BookingHoldsService,
    private readonly paymentEventConsumer: PaymentEventConsumer,
    private readonly courtStatusGateway: CourtStatusGateway,
  ) {}

  private assertValidInternalSecret(provided?: string): void {
    assertValidInternalSecret(provided);
  }

  // --- PUBLIC LIVE SLOT PRICES API (Đặt trước các route :id để không bị đè) ---

  @Get('bookings/slot-prices')
  @ApiOperation({ summary: 'Public: Lấy bảng giá thực tế từng khung giờ (06:00..22:00) áp dụng ActiveSlotPrices hoặc fallback giá gốc' })
  @ApiResponse({ status: 200, description: 'Trả về { success, date, branchId, fieldId, slots, slotMap, activeDynamicCount }' })
  async getPublicSlotPrices(
    @Query('date') date?: string,
    @Query('branchId') branchId?: string,
    @Query('branch_id') branchIdSnake?: string,
    @Query('fieldId') fieldId?: string,
    @Query('field_id') fieldIdSnake?: string,
  ) {
    const rawBranch = branchId || branchIdSnake;
    const rawField = fieldId || fieldIdSnake;
    return this.bookingsService.getSlotPrices({
      date,
      branchId: rawBranch ? parseInt(rawBranch, 10) : undefined,
      fieldId: rawField ? parseInt(rawField, 10) : undefined,
    });
  }

  // --- INTERNAL SYNC, REVOKE & PAYMENT CONFIRMED ENDPOINTS ---

  @Post('bookings/internal/payment-confirmed')
  @HttpCode(200)
  @ApiOperation({ summary: 'Internal: Xác nhận thanh toán idempotent (ủy quyền sang PaymentEventConsumer, tăng metrics & sinh QR perks)' })
  @ApiResponse({ status: 200, description: 'Cập nhật thanh toán idempotent thành công' })
  @ApiResponse({ status: 403, description: 'Thiếu hoặc sai x-internal-secret' })
  async paymentConfirmedInternal(@Body() body: any, @Headers('x-internal-secret') internalSecret?: string) {
    this.assertValidInternalSecret(internalSecret);
    const result = await this.paymentEventConsumer.handlePaymentConfirmed(body);
    return {
      success: true,
      ...(result || {}),
      message: result?.idempotent
        ? 'Đơn đã được thanh toán trước đó (Idempotent skip).'
        : 'Đã cập nhật thanh toán thành công, ghi nhận metrics chiến dịch và sinh mã QR check-in.',
    };
  }

  @Post('bookings/internal/slot-prices/sync')
  @HttpCode(200)
  @ApiOperation({ summary: 'Internal: Đồng bộ bảng giá động AI đã Admin phê duyệt vào dbo.ActiveSlotPrices & phát Socket.io' })
  async syncSlotPricesInternal(@Body() body: any) {
    return this.bookingsService.syncSlotPrices(body);
  }

  @Post('bookings/internal/slot-prices/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Internal: Thu hồi bảng giá động (is_active = 0) khôi phục giá niêm yết & phát Socket.io' })
  async revokeSlotPricesInternal(@Body() body: any) {
    return this.bookingsService.revokeSlotPrices(body);
  }

  @Post('booking/holds')
  @HttpCode(200)
  @ApiOperation({ summary: 'Giữ sân tạm thời trong 5-10 phút & khóa giá động (/api/booking/holds)' })
  @ApiResponse({ status: 200, description: 'Giữ sân & khóa giá thành công, trả về holdToken, lockToken, lockedPrice và expiresAt' })
  @ApiResponse({ status: 409, description: 'Khung giờ này đang có người khác giữ hoặc đã đặt' })
  async holdSlotBooking(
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
    return this.bookingHoldsService.holdSlot(payload);
  }

  @Get('booking/holds/verify')
  @ApiOperation({ summary: 'Xác thực phiên giữ chỗ & mức giá đã khóa (/api/booking/holds/verify)' })
  async verifyHoldBooking(
    @Query('holdToken') holdToken?: string,
    @Query('lockToken') lockToken?: string,
    @Query('hold_token') holdTokenSnake?: string,
    @Query('lock_token') lockTokenSnake?: string,
  ) {
    return this.bookingHoldsService.verifyHold(holdToken || holdTokenSnake, lockToken || lockTokenSnake);
  }

  @Post('booking/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Xác nhận tạo đơn đặt sân mới (BookingModal.jsx) với bảo vệ giá khóa In-flight Hold Across end_at' })
  @ApiResponse({ status: 200, description: 'Tạo đơn thành công, trả về { success: true, bookingId, bookingCode }' })
  async confirmBooking(
    @Body() body: any,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const authUser = resolveAuthenticatedUserOptional(authorization, headerUserId, headerUserRole);
    let payload = body;
    if (authUser?.userId) {
      payload =
        authUser.isStaff && (body?.userId || body?.user_id)
          ? body
          : { ...(body || {}), userId: authUser.userId };
    }
    return this.bookingsService.confirmBooking(payload);
  }

  @Get('fields/availability')
  @ApiOperation({ summary: 'Tổng hợp trạng thái trống/đã đặt và tóm tắt giá động của toàn bộ sân theo ngày (FieldList.jsx)' })
  async getFieldsAvailability(@Query('date') date?: string) {
    return this.bookingsService.getFieldsAvailabilityByDate(date);
  }

  @Get('fields/:id/booked-slots')
  @ApiOperation({ summary: 'Lấy các khung giờ đã đặt/đang giữ và bảng giá thực tế từng khung giờ (06:00..22:00)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, basePrice, slotPrices, slotPriceMap, bookedSlots, heldSlots }' })
  async getBookedSlots(@Param('id') fieldId: string, @Query('date') date: string) {
    return this.bookingsService.getBookedSlots(parseInt(fieldId, 10), date);
  }

  @Get('bookings/me')
  @ApiOperation({ summary: 'Lấy lịch sử đặt sân của chính tài khoản đang đăng nhập (JWT verified, lọc theo user_id)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, data: [...] }' })
  async getMyBookings(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const caller = assertAuthenticatedUser(authorization, headerUserId, headerUserRole);
    return this.bookingsService.getMyBookings(caller.userId, { status, page, limit });
  }

  @Get('auth/bookings')
  @ApiOperation({ summary: 'Lấy lịch sử đặt sân của người dùng đang đăng nhập (tương thích Profile.jsx)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, data: [...] }' })
  async getUserBookings(
    @Query('status') status?: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const caller = assertAuthenticatedUser(authorization, headerUserId, headerUserRole);
    return this.bookingsService.getMyBookings(caller.userId, { status });
  }

  @Get('bookings/:id')
  @ApiOperation({ summary: 'Xem chi tiết đơn đặt sân theo ID (bắt buộc đúng chủ đơn hoặc Staff/Admin)' })
  async getBookingDetail(
    @Param('id') id: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const bookingId = Number(id);
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('Mã đơn đặt sân không hợp lệ');
    }
    const caller = assertAuthenticatedUser(authorization, headerUserId, headerUserRole);
    return this.bookingsService.getBookingDetailForUser(bookingId, {
      userId: caller.userId,
      isStaff: caller.isStaff,
    });
  }

  @Get('admin/bookings')
  @ApiOperation({ summary: 'Lấy toàn bộ danh sách đơn đặt sân cho Quản trị viên (Dashboard.jsx)' })
  @ApiResponse({ status: 200, description: 'Trả về trực tiếp mảng các đơn đặt [...]' })
  async getAllAdminBookings() {
    return this.bookingsService.getAllAdminBookings();
  }

  @Get('bookings/:id/payment-terms')
  async getPaymentTerms(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return this.bookingsService.getPaymentTerms(Number(id), requireChatCustomer(authorization));
  }

  @Get('bookings/:id/payment-status')
  @ApiOperation({ summary: 'Kiểm tra trạng thái thanh toán của đơn đặt (Payment.jsx polling)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, payment_status, ... }' })
  async getPaymentStatus(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return this.bookingsService.getPaymentStatus(Number(id), requireChatCustomer(authorization));
  }

  @Post('bookings/:id/apply-promotion')
  @HttpCode(200)
  @ApiOperation({ summary: 'Áp dụng mã giảm giá trực tiếp tại trang Thanh toán giao dịch (Payment.jsx)' })
  async applyPromotionToBooking(@Param('id') id: string, @Body() body: { code: string }, @Headers('authorization') authorization?: string) {
    return this.bookingsService.applyPromotionToBooking(Number(id), body?.code, requireChatCustomer(authorization));
  }

  @Post('bookings/:id/remove-promotion')
  @HttpCode(200)
  @ApiOperation({ summary: 'Gỡ mã giảm giá khỏi đơn đặt sân tại trang Thanh toán giao dịch (Payment.jsx)' })
  async removePromotionFromBooking(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return this.bookingsService.removePromotionFromBooking(Number(id), requireChatCustomer(authorization));
  }

  @Post('payment/cancel-booking/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Hủy đơn đặt sân khi khách hàng bấm Hủy trên trang Payment' })
  async cancelBookingFromPayment(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return this.bookingsService.cancelBooking(Number(id), requireChatCustomer(authorization));
  }

  @Put('admin/bookings/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cập nhật nhanh trạng thái đơn đặt sân (Admin)' })
  async updateBookingStatusAdmin(@Param('id') id: string, @Body() body: { status?: string; booking_status?: string }) {
    const bookingId = parseInt(id, 10);
    const rawStatus = String(body?.status || body?.booking_status || '').toLowerCase();
    if (rawStatus.includes('huỷ') || rawStatus.includes('hủy') || rawStatus.includes('cancel')) {
      return this.bookingsService.cancelBooking(bookingId);
    }
    return this.bookingsService.approveBooking(bookingId);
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
  @ApiOperation({ summary: 'API nội bộ cho AI: Kiểm tra lịch trống & giá live của sân' })
  async getAvailabilityForAI(@Query('fieldId') fieldId: string, @Query('date') date: string) {
    return this.bookingsService.getAvailabilityForAI(parseInt(fieldId, 10), date);
  }

  @Get('internal/bookings/quote')
  async quoteRange(
    @Query('fieldId') fieldId: string, @Query('date') date: string,
    @Query('startTime') startTime: string, @Query('endTime') endTime: string,
    @Query('voucherCode') voucherCode?: string,
  ) {
    return this.bookingsService.quoteRange(Number(fieldId), date, startTime, endTime, voucherCode);
  }

  @Post('internal/bookings/hold')
  @HttpCode(200)
  async createHoldForAI(
    @Body() body: any, @Headers('authorization') authorization?: string,
    @Headers('x-chat-proposal-proof') proof?: string,
  ) {
    return this.bookingsService.createHoldForAI(requireChatCustomer(authorization), body, proof);
  }

  @Post('internal/bookings/checkout')
  @HttpCode(200)
  async checkoutChatHold(@Body() body: any, @Headers('authorization') authorization?: string) {
    return this.bookingsService.checkoutChatHold(requireChatCustomer(authorization), body?.holdToken);
  }

  @Get('internal/bookings/dynamic-prices')
  @ApiOperation({ summary: 'Tra cứu bảng giá động đang được kích hoạt trên Booking Service (ActiveSlotPrices)' })
  async getDynamicPricesInternal(@Query('fieldId') fieldId?: string, @Query('date') date?: string) {
    return this.bookingsService.getDynamicPrices(fieldId ? parseInt(fieldId, 10) : undefined, date);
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

  @Post('internal/bookings/emit-slot-released')
  @HttpCode(200)
  @ApiOperation({ summary: 'API nội bộ cho AI Service phát sự kiện slot_released khi hủy giữ chỗ AI' })
  async emitSlotReleasedInternal(
    @Body() body: { fieldId: number; date: string; startTime: string; endTime: string },
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    this.assertValidInternalSecret(internalSecret);
    if (body?.fieldId && body?.date && body?.startTime && body?.endTime) {
      this.courtStatusGateway.broadcastSlotReleased({
        fieldId: Number(body.fieldId),
        date: String(body.date).slice(0, 10),
        startTime: String(body.startTime).slice(0, 5),
        endTime: String(body.endTime).slice(0, 5),
      });
    }
    return { success: true };
  }

  @Post('internal/bookings/sync-dynamic-prices')
  @HttpCode(200)
  @ApiOperation({ summary: 'Alias tương thích ngược: Đồng bộ bảng giá động AI đã được Admin phê duyệt & phát Socket.io' })
  async syncDynamicPricesInternal(@Body() body: any) {
    return this.bookingsService.syncSlotPrices(body);
  }
}
