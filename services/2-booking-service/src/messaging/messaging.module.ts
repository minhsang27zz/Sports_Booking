import { Module } from '@nestjs/common';
import { RabbitMQService } from './rabbitmq.service';
import { PaymentEventConsumer } from './payment-event.consumer';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { CheckInsModule } from '../check-ins/check-ins.module';

@Module({
  imports: [CheckInsModule],
  providers: [RabbitMQService, PaymentEventConsumer, CourtStatusGateway],
  exports: [RabbitMQService, PaymentEventConsumer],
})
export class MessagingModule {}
