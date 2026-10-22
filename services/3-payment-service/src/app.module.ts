import { Module } from '@nestjs/common';
import { MessagingModule } from './messaging/messaging.module';
import { VietQRModule } from './vietqr/vietqr.module';
import { SepayWebhookModule } from './sepay-webhook/sepay-webhook.module';
import { ReconciliationModule } from './reconciliation/reconciliation.module';

@Module({
  imports: [
    MessagingModule,
    VietQRModule,
    SepayWebhookModule,
    ReconciliationModule,
  ],
})
export class AppModule {}
