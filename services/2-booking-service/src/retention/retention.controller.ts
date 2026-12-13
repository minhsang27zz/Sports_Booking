import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Headers,
  HttpCode,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { RetentionService } from './retention.service';
import {
  assertAdminOrInternal,
  assertAuthenticatedUser,
  assertValidInternalSecret,
  resolveAuthenticatedUserOptional,
} from '../common/internal-auth';

@ApiTags('Retention: Wallet, Challenges, Referrals, Leaderboard & Win-Back')
@Controller('api')
export class RetentionController {
  constructor(private readonly retentionService: RetentionService) {}

  // =========================================================================
  // AUTHENTICATED USER ENDPOINTS (JWT / x-user-id)
  // =========================================================================

  @Get('wallet/me')
  @ApiOperation({
    summary: 'User: Ví cá nhân (Giải đấu đã đăng ký + VietQR/QR Ticket, Tín dụng 105%, Voucher cá nhân, Challenge 5/5, Referral)',
  })
  async getMyWallet(
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const user = assertAuthenticatedUser(authorization, headerUserId, headerUserRole);
    return this.retentionService.getPersonalWallet(user.userId);
  }

  @Get('challenges/monthly')
  @ApiOperation({ summary: 'User: Tiến độ Thử thách Check-in 5 buổi/tháng (X/5)' })
  @ApiQuery({ name: 'month', required: false, description: 'Tháng YYYY-MM (mặc định tháng hiện tại)' })
  async getMonthlyChallenge(
    @Query('month') month?: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const user = assertAuthenticatedUser(authorization, headerUserId, headerUserRole);
    const data = await this.retentionService.getMonthlyChallengeProgress(user.userId, month);
    return {
      success: true,
      ...data,
      data,
    };
  }

  @Get('referrals/me')
  @ApiOperation({ summary: 'User: Tóm tắt mã giới thiệu, lịch sử bạn bè đã mời & phần thưởng nhận được' })
  async getMyReferrals(
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const user = assertAuthenticatedUser(authorization, headerUserId, headerUserRole);
    return this.retentionService.getMyReferrals(user.userId);
  }

  // =========================================================================
  // PUBLIC COMMUNITY LEADERBOARD (NO JWT REQUIRED, OPTIONAL JWT FOR my_challenge)
  // =========================================================================

  @Get('leaderboard')
  @ApiOperation({
    summary: 'Public: Bảng Phong Thần Cộng đồng (Top Active Month + Top ELO + Top Fair-Play + my_challenge nếu đăng nhập)',
  })
  @ApiQuery({ name: 'sport', required: false })
  @ApiQuery({ name: 'month', required: false, description: 'YYYY-MM' })
  @ApiQuery({ name: 'limit', required: false })
  async getLeaderboard(
    @Query('sport') sport?: string,
    @Query('month') month?: string,
    @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    const user = resolveAuthenticatedUserOptional(authorization, headerUserId, headerUserRole);
    return this.retentionService.getCommunityLeaderboard({
      sport,
      month,
      limit: limit ? parseInt(limit, 10) : 10,
      callerUserId: user?.userId ?? null,
    });
  }

  // =========================================================================
  // INTERNAL REFERRAL REGISTRATION (1-identity-catalog-service -> 2-booking-service)
  // =========================================================================

  @Post('internal/referrals/register')
  @HttpCode(200)
  @ApiOperation({
    summary: '[Internal] Ghi nhận quan hệ giới thiệu mới (status = REGISTERED, 0 voucher phát hành khi đăng ký)',
  })
  async registerReferralInternal(
    @Body() body: any,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertValidInternalSecret(internalSecret);
    return this.retentionService.registerReferral(body);
  }

  // =========================================================================
  // ADMIN DORMANT WIN-BACK CYCLE TRIGGER (ROLE 1 JWT OR INTERNAL SECRET)
  // =========================================================================

  @Post('admin/marketing/run-winback-cycle')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Admin: Kích hoạt quét khách ngủ đông (>= 14 ngày), kiểm tra consent & cooldown 30 ngày, cấp voucher WB_*',
  })
  async runWinbackCycle(
    @Body() body: any,
    @Headers('authorization') authorization?: string,
    @Headers('x-internal-secret') internalSecret?: string,
    @Headers('x-user-role') headerUserRole?: string,
  ) {
    assertAdminOrInternal(authorization, internalSecret, headerUserRole);
    return this.retentionService.runDormantWinbackCycle({
      dormantDays: body?.dormantDays ?? body?.dormant_days ?? 14,
      dryRun: Boolean(body?.dryRun ?? body?.dry_run ?? false),
      targetUserIds: body?.targetUserIds ?? body?.target_user_ids ?? undefined,
    });
  }
}
