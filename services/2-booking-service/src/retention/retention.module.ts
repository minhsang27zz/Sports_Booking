import { Module } from '@nestjs/common';
import { RetentionService } from './retention.service';
import { RetentionController } from './retention.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { MessagingModule } from '../messaging/messaging.module';
import { CheckInsModule } from '../check-ins/check-ins.module';
import { BookingsModule } from '../bookings/bookings.module';

@Module({
  imports: [NotificationsModule, MessagingModule, CheckInsModule, BookingsModule],
  controllers: [RetentionController],
  providers: [RetentionService],
  exports: [RetentionService],
})
export class RetentionModule {}
