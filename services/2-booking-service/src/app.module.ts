import { Module } from '@nestjs/common';
import { BookingsModule } from './bookings/bookings.module';
import { BookingHoldsModule } from './booking-holds/booking-holds.module';
import { PricingLockModule } from './pricing-lock/pricing-lock.module';
import { PromotionsModule } from './promotions/promotions.module';
import { CheckInsModule } from './check-ins/check-ins.module';
import { MessagingModule } from './messaging/messaging.module';
import { ReportsModule } from './reports/reports.module';
import { CourtStatusGateway } from './gateways/court-status.gateway';

@Module({
  imports: [
    BookingsModule,
    BookingHoldsModule,
    PricingLockModule,
    PromotionsModule,
    CheckInsModule,
    MessagingModule,
    ReportsModule,
  ],
  providers: [CourtStatusGateway],
})
export class AppModule {}
