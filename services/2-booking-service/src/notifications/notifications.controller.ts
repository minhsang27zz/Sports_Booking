import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Headers,
  HttpCode,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { NotificationsService } from './notifications.service';
import {
  assertAdminOrInternal,
  assertAuthenticatedUser,
  assertValidInternalSecret,
} from '../common/internal-auth';

@ApiTags('Notifications Bell & Dispatch')
@Controller('api')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  // =========================================================================
  // USER NOTIFICATION BELL REST APIs (JWT / x-user-id REQUIRED)
  // =========================================================================

  @Get('notifications')
  @ApiOperation({ summary: 'User: Lấy danh sách thông báo chuông & số chưa đọc (all | unread)' })
  @ApiQuery({ name: 'filter', required: false, enum: ['all', 'unread'] })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async getMyNotifications(
    @Query('filter') filter?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const user = assertAuthenticatedUser(authorization, headerUserId, headerUserRole);
    return this.notificationsService.listUserNotifications(user.userId, {
      filter,
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 20,
    });
  }

  @Patch('notifications/:id/read')
  @ApiOperation({ summary: 'User: Đánh dấu 1 thông báo là đã đọc' })
  async markNotificationRead(
    @Param('id') id: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const user = assertAuthenticatedUser(authorization, headerUserId, headerUserRole);
    return this.notificationsService.markAsRead(user.userId, parseInt(id, 10));
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'User: Đánh dấu toàn bộ thông báo là đã đọc' })
  async markAllNotificationsRead(
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const user = assertAuthenticatedUser(authorization, headerUserId, headerUserRole);
    return this.notificationsService.markAllAsRead(user.userId);
  }

  // =========================================================================
  // INTERNAL CROSS-SERVICE PUSH API (x-internal-secret REQUIRED)
  // =========================================================================

  @Post('internal/notifications/push')
  @HttpCode(200)
  @ApiOperation({ summary: '[Internal] Đẩy thông báo real-time từ Microservice khác (VD: LOYALTY_TIER_UP từ Identity)' })
  async pushInternalNotification(
    @Body() body: any,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertValidInternalSecret(internalSecret);
    const userId = Number(body?.user_id ?? body?.userId);
    const notificationType = String(
      body?.notification_type ?? body?.notificationType ?? 'LOYALTY_TIER_UP',
    ).toUpperCase();
    const newTier = body?.new_tier ?? body?.loyalty_tier ?? body?.metadata?.new_tier ?? '';
    const title =
      String(body?.title || '').trim() ||
      (notificationType === 'LOYALTY_TIER_UP'
        ? `👑 Chúc mừng bạn thăng hạng Thành viên ${String(newTier || 'MỚI').toUpperCase()}!`
        : 'Thông báo từ SPORTY');
    const message =
      String(body?.message || '').trim() ||
      (notificationType === 'LOYALTY_TIER_UP'
        ? `Bạn vừa được thăng lên hạng ${String(newTier || 'mới').toUpperCase()} trên SPORTY! Khám phá ngay các đặc quyền mới trong Ví thành viên.`
        : 'Bạn có một thông báo mới từ hệ thống SPORTY.');
    const actionUrl = body?.action_url ?? body?.actionUrl ?? '/profile';
    const metadata = body?.metadata ?? (newTier ? { new_tier: newTier } : null);
    const dedupeKey = body?.dedupe_key ?? body?.dedupeKey ?? null;

    const result = await this.notificationsService.createNotification({
      userId,
      notificationType,
      title,
      message,
      actionUrl,
      metadata,
      dedupeKey,
    });

    return {
      success: true,
      ...result,
    };
  }

  // =========================================================================
  // ADMIN NOTIFICATION OBSERVABILITY & MANUAL REMINDER TRIGGER
  // =========================================================================

  @Get('admin/notifications/dispatch-logs')
  @ApiOperation({ summary: 'Admin: Xem nhật ký gửi Email / Thông báo (SENT | SIMULATED_SENT | SKIPPED_UNSUBSCRIBED)' })
  async getAdminDispatchLogs(
    @Query('limit') limit?: string,
    @Query('type') type?: string,
    @Query('channel') channel?: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    assertAdminOrInternal(authorization, internalSecret, headerUserRole);
    return this.notificationsService.listDispatchLogs({
      limit: limit ? parseInt(limit, 10) : 50,
      type,
      channel,
    });
  }

  @Post('admin/notifications/run-reminders')
  @HttpCode(200)
  @ApiOperation({ summary: 'Admin: Chạy ngay trình quét nhắc lịch thi đấu & đặt sân 24h tới' })
  async runRemindersNow(
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    assertAdminOrInternal(authorization, internalSecret, headerUserRole);
    const res = await this.notificationsService.scanAndSend24hReminders();
    return {
      success: true,
      ...res,
    };
  }
}
