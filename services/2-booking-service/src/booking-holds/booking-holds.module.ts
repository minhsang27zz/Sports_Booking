import { Module } from '@nestjs/common';
import { BookingHoldsService } from './booking-holds.service';
import { BookingHoldsController } from './booking-holds.controller';
import { ConcurrencyLockService } from './concurrency-lock.service';
import { CourtStatusGateway } from '../gateways/court-status.gateway';

@Module({
  controllers: [BookingHoldsController],
  providers: [BookingHoldsService, ConcurrencyLockService, CourtStatusGateway],
  exports: [BookingHoldsService, ConcurrencyLockService, CourtStatusGateway],
})
export class BookingHoldsModule {}
