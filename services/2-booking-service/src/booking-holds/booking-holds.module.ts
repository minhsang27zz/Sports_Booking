import { Module } from '@nestjs/common';
import { BookingHoldsService } from './booking-holds.service';
import { BookingHoldsController } from './booking-holds.controller';
import { ConcurrencyLockService } from './concurrency-lock.service';
import { CatalogClientService } from '../bookings/catalog-client.service';
import { PromotionsModule } from '../promotions/promotions.module';

@Module({
  imports: [PromotionsModule],
  controllers: [BookingHoldsController],
  providers: [BookingHoldsService, ConcurrencyLockService, CatalogClientService],
  exports: [BookingHoldsService, ConcurrencyLockService],
})
export class BookingHoldsModule {}
