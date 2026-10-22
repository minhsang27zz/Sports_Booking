import { Controller, Post, Get, Put, Body, Headers, UnauthorizedException, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import * as jwt from 'jsonwebtoken';

@ApiTags('Auth')
@Controller('api/auth')
export class AuthController {
  private readonly jwtSecret = process.env.JWT_SECRET || 'sporty_jwt_super_secret_key_2026';

  constructor(private readonly authService: AuthService) {}

  private extractUserId(authHeader?: string): number {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Thiếu token xác thực hoặc Bearer token không hợp lệ.');
    }
    const token = authHeader.replace('Bearer ', '');
    try {
      const decoded: any = jwt.verify(token, this.jwtSecret);
      return decoded.id;
    } catch {
      throw new UnauthorizedException('Token không hợp lệ hoặc phiên đăng nhập đã hết hạn.');
    }
  }

  @Post('register')
  @HttpCode(200)
  @ApiOperation({ summary: 'Đăng ký tài khoản người dùng mới' })
  @ApiResponse({ status: 200, description: 'Đăng ký thành công' })
  async register(@Body() body: any) {
    return this.authService.register(body);
  }

  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Đăng nhập hệ thống (admin, staff, user)' })
  @ApiResponse({ status: 200, description: 'Đăng nhập thành công và trả về JWT Token' })
  async login(@Body() body: any) {
    return this.authService.login(body);
  }

  @Get('profile')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Xem thông tin cá nhân và hồ sơ thể thao' })
  async getProfile(@Headers('authorization') authHeader: string) {
    const userId = this.extractUserId(authHeader);
    return this.authService.getProfile(userId);
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Kiểm tra phiên đăng nhập hiện tại' })
  async getMe(@Headers('authorization') authHeader: string) {
    const userId = this.extractUserId(authHeader);
    return this.authService.getProfile(userId);
  }

  @Put('profile')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Cập nhật thông tin cá nhân và hồ sơ thể thao' })
  async updateProfile(@Headers('authorization') authHeader: string, @Body() body: any) {
    const userId = this.extractUserId(authHeader);
    return this.authService.updateProfile(userId, body);
  }
}
