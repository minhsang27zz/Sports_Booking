import { Controller, Post, Get, Body, Param } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { PricingLockService } from './pricing-lock.service';

@ApiTags('Pricing Lock')
@Controller('api/pricing-lock')
export class PricingLockController {
  constructor(private readonly pricingLockService: PricingLockService) {}

  @Post('create')
  @ApiOperation({ summary: 'Khóa giá động do AI đề xuất trong 15 phút' })
  async createLock(@Body() body: any) {
    return this.pricingLockService.createLock(body);
  }

  @Get('verify/:token')
  @ApiOperation({ summary: 'Kiểm tra token khóa giá' })
  async verifyLock(@Param('token') token: string) {
    return this.pricingLockService.verifyLock(token);
  }
}
