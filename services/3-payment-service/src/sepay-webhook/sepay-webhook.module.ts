import { Module } from '@nestjs/common';
import { SepayWebhookController } from './sepay-webhook.controller';
import { SepayWebhookService } from './sepay-webhook.service';
import { IdempotencyService } from './idempotency.service';
import { MessagingModule } from '../messaging/messaging.module';

@Module({
  imports: [MessagingModule],
  controllers: [SepayWebhookController],
  providers: [SepayWebhookService, IdempotencyService],
  exports: [SepayWebhookService, IdempotencyService],
})
export class SepayWebhookModule {}
