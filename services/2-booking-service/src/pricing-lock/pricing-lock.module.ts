import { Module } from '@nestjs/common';
import { PricingLockController } from './pricing-lock.controller';
import { PricingLockService } from './pricing-lock.service';

@Module({
  controllers: [PricingLockController],
  providers: [PricingLockService],
  exports: [PricingLockService],
})
export class PricingLockModule {}
