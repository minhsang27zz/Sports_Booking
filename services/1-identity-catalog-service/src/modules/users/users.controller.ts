import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  HttpCode,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { UsersService } from './users.service';
import {
  assertValidInternalSecret,
  extractBearerUserId,
} from '../../common/loyalty.utils';

@ApiTags('Admin - Users & Staff')
@Controller('api')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  // =========================================================================
  // CUSTOMER PREFERENCES, LOYALTY & PUBLIC LEADERBOARD (Phase 4)
  // Khai báo TRƯỚC các route có param :id để tránh xung đột định tuyến Express
  // =========================================================================

  @Put('users/me/preferences')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Cập nhật sở thích môn thể thao, chi nhánh ưu tiên & tùy chọn email' })
  async updateMyPreferences(
    @Headers('authorization') authHeader: string,
    @Body() body: any,
  ) {
    const userId = extractBearerUserId(authHeader);
    return this.usersService.updateMyPreferences(userId, body || {});
  }

  @Get('users/me/loyalty')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Xem điểm thưởng, hạng thành viên Loyalty, mã giới thiệu & lịch sử cộng điểm' })
  async getMyLoyalty(@Headers('authorization') authHeader: string) {
    const userId = extractBearerUserId(authHeader);
    return this.usersService.getMyLoyalty(userId);
  }

  @Get('users/leaderboard')
  @ApiOperation({ summary: 'Bảng xếp hạng công khai Top ELO & Top Fair-Play (ZERO PII)' })
  async getPublicLeaderboard(
    @Query('sport') sport?: string,
    @Query('limit') limit?: string,
  ) {
    return this.usersService.getPublicLeaderboard(sport, limit);
  }

  // =========================================================================
  // INTERNAL INTER-SERVICE APIS (Bảo vệ bằng x-internal-secret)
  // =========================================================================

  @Get('internal/users/:id/loyalty-profile')
  @ApiOperation({ summary: 'API nội bộ: Tra cứu hồ sơ cá nhân hóa & hạng Loyalty của người dùng' })
  async getInternalLoyaltyProfile(
    @Param('id') id: string,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertValidInternalSecret(internalSecret);
    return this.usersService.getInternalLoyaltyProfile(parseInt(id, 10));
  }

  @Post('internal/users/batch-profiles')
  @HttpCode(200)
  @ApiOperation({ summary: 'API nội bộ: Tra cứu hàng loạt hồ sơ người dùng theo IDs / môn chơi / email opt-in' })
  async getInternalBatchProfiles(
    @Body() body: any,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertValidInternalSecret(internalSecret);
    return this.usersService.getInternalBatchProfiles(body || {});
  }

  @Post('internal/users/unsubscribe-email')
  @HttpCode(200)
  @ApiOperation({ summary: 'API nội bộ: Đồng bộ tắt email_notifications_enabled khi user hủy đăng ký nhận email' })
  async unsubscribeEmailInternal(
    @Body() body: any,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertValidInternalSecret(internalSecret);
    return this.usersService.unsubscribeEmailInternal(body || {});
  }

  @Post('internal/loyalty/award')
  @HttpCode(200)
  @ApiOperation({ summary: 'API nội bộ: Cộng điểm Loyalty idempotent (chống cộng trùng 100%) & nâng hạng tự động' })
  async awardLoyaltyInternal(
    @Body() body: any,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertValidInternalSecret(internalSecret);
    return this.usersService.awardLoyaltyPoints(body || {});
  }

  @Post('internal/loyalty/set-tier')
  @HttpCode(200)
  @ApiOperation({ summary: 'API nội bộ: Điều chỉnh hạng Loyalty trực tiếp (chỉ dùng nội bộ)' })
  async setLoyaltyTierInternal(
    @Body() body: any,
    @Headers('x-internal-secret') internalSecret?: string,
  ) {
    assertValidInternalSecret(internalSecret);
    return this.usersService.setInternalLoyaltyTier(body || {});
  }

  // =========================================================================
  // EXISTING ADMIN & SPORT PROFILE ROUTES
  // =========================================================================

  @Get('admin/users')
  @ApiOperation({ summary: 'Lấy toàn bộ danh sách người dùng cho Admin Dashboard' })
  async getUsers() {
    return this.usersService.getAllUsers();
  }

  @Get('admin/users/:id')
  @ApiOperation({ summary: 'Lấy thông tin chi tiết người dùng theo ID' })
  async getUserById(@Param('id') id: string) {
    return this.usersService.getUserById(parseInt(id, 10));
  }

  @Get('users/:id/sport-profile')
  @ApiOperation({ summary: 'Tra cứu hồ sơ thể thao người dùng (môn chơi, vị trí, ELO, Fair-play)' })
  async getSportProfile(@Param('id') id: string) {
    return this.usersService.getSportProfile(parseInt(id, 10));
  }

  @Put('users/:id/sport-profile')
  @ApiOperation({ summary: 'Cập nhật hồ sơ thể thao người dùng' })
  async updateSportProfile(@Param('id') id: string, @Body() body: any) {
    return this.usersService.updateSportProfile(parseInt(id, 10), body);
  }

  @Post('admin/users/:id/toggle-lock')
  @HttpCode(200)
  @ApiOperation({ summary: 'Khóa / Mở khóa tài khoản người dùng' })
  async toggleLockUser(@Param('id') id: string) {
    return this.usersService.toggleLockUser(parseInt(id, 10));
  }

  @Put('admin/users/:id/role')
  @ApiOperation({ summary: 'Cập nhật vai trò người dùng (1: Admin, 2: Staff, 3: User)' })
  async updateUserRole(@Param('id') id: string, @Body() body: { roleId?: number; role_id?: number }) {
    const roleId = body.roleId || body.role_id || 3;
    return this.usersService.updateUserRole(parseInt(id, 10), roleId);
  }

  @Get('admin/staff')
  @ApiOperation({ summary: 'Lấy danh sách nhân viên trực sân (Staff)' })
  async getStaff() {
    return this.usersService.getAllStaff();
  }

  @Post('admin/staff')
  @HttpCode(200)
  @ApiOperation({ summary: 'Tạo tài khoản nhân viên mới' })
  async createStaff(@Body() body: any) {
    return this.usersService.createStaff(body);
  }

  @Put('admin/staff/:id')
  @ApiOperation({ summary: 'Cập nhật thông tin nhân viên' })
  async updateStaff(@Param('id') id: string, @Body() body: any) {
    return this.usersService.updateStaff(parseInt(id, 10), body);
  }

  @Post('admin/staff/:id/toggle-lock')
  @HttpCode(200)
  @ApiOperation({ summary: 'Khóa / Mở khóa tài khoản nhân viên' })
  async toggleLockStaff(@Param('id') id: string) {
    return this.usersService.toggleLockStaff(parseInt(id, 10));
  }

  @Delete('admin/staff/:id')
  @ApiOperation({ summary: 'Xóa tài khoản nhân viên' })
  async deleteStaff(@Param('id') id: string) {
    return this.usersService.deleteStaff(parseInt(id, 10));
  }
}
