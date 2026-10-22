import { Module, Global } from '@nestjs/common';
import { RabbitMQService } from './rabbitmq.service';
import { PaymentEventPublisher } from './payment-event.publisher';

@Global()
@Module({
  providers: [RabbitMQService, PaymentEventPublisher],
  exports: [RabbitMQService, PaymentEventPublisher],
})
export class MessagingModule {}
