import { Module } from '@nestjs/common';
import { RabbitMQService } from './rabbitmq.service';
import { PaymentEventConsumer } from './payment-event.consumer';
import { CheckInsModule } from '../check-ins/check-ins.module';

@Module({
  imports: [CheckInsModule],
  providers: [RabbitMQService, PaymentEventConsumer],
  exports: [RabbitMQService, PaymentEventConsumer],
})
export class MessagingModule {}
