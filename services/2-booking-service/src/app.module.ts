import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module';
import { BookingsModule } from './bookings/bookings.module';
import { BookingHoldsModule } from './booking-holds/booking-holds.module';
import { PricingLockModule } from './pricing-lock/pricing-lock.module';
import { PromotionsModule } from './promotions/promotions.module';
import { CheckInsModule } from './check-ins/check-ins.module';
import { MessagingModule } from './messaging/messaging.module';
import { ReportsModule } from './reports/reports.module';
import { GatewaysModule } from './gateways/gateways.module';
import { TournamentsModule } from './tournaments/tournaments.module';
import { NotificationsModule } from './notifications/notifications.module';
import { RetentionModule } from './retention/retention.module';

@Module({
  imports: [
    CommonModule,
    GatewaysModule,
    BookingsModule,
    BookingHoldsModule,
    PricingLockModule,
    PromotionsModule,
    CheckInsModule,
    MessagingModule,
    ReportsModule,
    NotificationsModule,
    RetentionModule,
    TournamentsModule,
  ],
})
export class AppModule {}
