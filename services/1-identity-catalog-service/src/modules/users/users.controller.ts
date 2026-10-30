import { Controller, Get, Post, Put, Delete, Body, Param, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { UsersService } from './users.service';

@ApiTags('Admin - Users & Staff')
@Controller('api')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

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
