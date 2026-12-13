import { Module } from '@nestjs/common';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';
import { CatalogClientService } from './catalog-client.service';
import { PromotionsModule } from '../promotions/promotions.module';
import { PricingLockModule } from '../pricing-lock/pricing-lock.module';
import { BookingHoldsModule } from '../booking-holds/booking-holds.module';
import { MessagingModule } from '../messaging/messaging.module';
import { CheckInsModule } from '../check-ins/check-ins.module';

@Module({
  imports: [
    PromotionsModule,
    PricingLockModule,
    BookingHoldsModule,
    MessagingModule,
    CheckInsModule,
  ],
  controllers: [BookingsController],
  providers: [
    BookingsService,
    CatalogClientService,
  ],
  exports: [BookingsService, CatalogClientService],
})
export class BookingsModule {}
