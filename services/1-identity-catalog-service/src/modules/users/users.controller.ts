import { Controller, Get, Post, Put, Delete, Body, Param, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { UsersService } from './users.service';

@ApiTags('Admin - Users & Staff')
@Controller('api/admin')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('users')
  @ApiOperation({ summary: 'Lấy toàn bộ danh sách người dùng cho Admin Dashboard' })
  async getUsers() {
    return this.usersService.getAllUsers();
  }

  @Post('users/:id/toggle-lock')
  @HttpCode(200)
  @ApiOperation({ summary: 'Khóa / Mở khóa tài khoản người dùng' })
  async toggleLockUser(@Param('id') id: string) {
    return this.usersService.toggleLockUser(parseInt(id, 10));
  }

  @Put('users/:id/role')
  @ApiOperation({ summary: 'Cập nhật vai trò người dùng (1: Admin, 2: Staff, 3: User)' })
  async updateUserRole(@Param('id') id: string, @Body() body: { roleId?: number; role_id?: number }) {
    const roleId = body.roleId || body.role_id || 3;
    return this.usersService.updateUserRole(parseInt(id, 10), roleId);
  }

  @Get('staff')
  @ApiOperation({ summary: 'Lấy danh sách nhân viên trực sân (Staff)' })
  async getStaff() {
    return this.usersService.getAllStaff();
  }

  @Post('staff')
  @HttpCode(200)
  @ApiOperation({ summary: 'Tạo tài khoản nhân viên mới' })
  async createStaff(@Body() body: any) {
    return this.usersService.createStaff(body);
  }

  @Put('staff/:id')
  @ApiOperation({ summary: 'Cập nhật thông tin nhân viên' })
  async updateStaff(@Param('id') id: string, @Body() body: any) {
    return this.usersService.updateStaff(parseInt(id, 10), body);
  }

  @Post('staff/:id/toggle-lock')
  @HttpCode(200)
  @ApiOperation({ summary: 'Khóa / Mở khóa tài khoản nhân viên' })
  async toggleLockStaff(@Param('id') id: string) {
    return this.usersService.toggleLockStaff(parseInt(id, 10));
  }

  @Delete('staff/:id')
  @ApiOperation({ summary: 'Xóa tài khoản nhân viên' })
  async deleteStaff(@Param('id') id: string) {
    return this.usersService.deleteStaff(parseInt(id, 10));
  }
}
