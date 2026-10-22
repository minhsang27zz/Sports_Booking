import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import * as amqp from 'amqplib';

@Injectable()
export class RabbitMQService implements OnModuleInit, OnModuleDestroy {
  private connection: any = null;
  private channel: any = null;
  private readonly uri = process.env.RABBITMQ_URI || 'amqp://guest:guest@localhost:5672';
  private readonly exchange = 'sporty_events';

  async onModuleInit() {
    await this.initRabbitMQ();
  }

  async onModuleDestroy() {
    try {
      if (this.channel) await this.channel.close();
      if (this.connection) await this.connection.close();
    } catch (e) {
      // Ignore on exit
    }
  }

  private async initRabbitMQ() {
    try {
      this.connection = await amqp.connect(this.uri);
      this.channel = await this.connection.createChannel();
      await this.channel.assertExchange(this.exchange, 'topic', { durable: true });
      console.log(`[RabbitMQ - BookingService] Connected to ${this.uri}`);

      // Lắng nghe sự kiện payment thành công để cập nhật trạng thái đơn
      const q = await this.channel.assertQueue('booking_payment_events', { durable: true });
      await this.channel.bindQueue(q.queue, this.exchange, 'payment.succeeded');

      this.channel.consume(q.queue, async (msg) => {
        if (msg) {
          try {
            const content = JSON.parse(msg.content.toString());
            console.log('[RabbitMQ - BookingService] Received payment.succeeded:', content);
            // Cập nhật trạng thái booking tương ứng
            this.channel?.ack(msg);
          } catch (err) {
            console.error('[RabbitMQ - BookingService] Message handling error:', err);
            this.channel?.nack(msg, false, false);
          }
        }
      });
    } catch (err: any) {
      console.warn(`[RabbitMQ - BookingService] Could not connect to RabbitMQ: ${err.message}. Running with fallback mode.`);
    }
  }

  async publish(routingKey: string, data: any) {
    if (!this.channel) {
      console.warn(`[RabbitMQ - BookingService] Channel not ready. Event '${routingKey}' logged:`, data);
      return;
    }
    try {
      const payload = Buffer.from(JSON.stringify(data));
      this.channel.publish(this.exchange, routingKey, payload, { persistent: true });
      console.log(`[RabbitMQ - BookingService] Published event '${routingKey}'`);
    } catch (err: any) {
      console.error(`[RabbitMQ - BookingService] Failed to publish event '${routingKey}':`, err.message);
    }
  }
}
