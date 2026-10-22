import { Module } from '@nestjs/common';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';
import { CatalogClientService } from './catalog-client.service';
import { RabbitMQService } from '../messaging/rabbitmq.service';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { PromotionsModule } from '../promotions/promotions.module';
import { PricingLockModule } from '../pricing-lock/pricing-lock.module';
import { BookingHoldsModule } from '../booking-holds/booking-holds.module';
import { MessagingModule } from '../messaging/messaging.module';

@Module({
  imports: [
    PromotionsModule,
    PricingLockModule,
    BookingHoldsModule,
    MessagingModule,
  ],
  controllers: [BookingsController],
  providers: [
    BookingsService,
    CatalogClientService,
    RabbitMQService,
    CourtStatusGateway,
  ],
  exports: [BookingsService, CatalogClientService],
})
export class BookingsModule {}
