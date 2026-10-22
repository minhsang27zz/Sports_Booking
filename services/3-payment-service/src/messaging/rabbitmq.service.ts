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
      // Ignore
    }
  }

  private async initRabbitMQ() {
    try {
      this.connection = await amqp.connect(this.uri);
      this.channel = await this.connection.createChannel();
      await this.channel.assertExchange(this.exchange, 'topic', { durable: true });
      console.log(`[RabbitMQ - PaymentService] Connected to ${this.uri}`);
    } catch (err: any) {
      console.warn(`[RabbitMQ - PaymentService] Could not connect to RabbitMQ: ${err.message}. Running with fallback mode.`);
    }
  }

  async publish(routingKey: string, data: any): Promise<boolean> {
    if (!this.channel) {
      console.warn(`[RabbitMQ - PaymentService] Channel not ready. Event '${routingKey}' logged:`, data);
      return false;
    }
    try {
      const payload = Buffer.from(JSON.stringify(data));
      this.channel.publish(this.exchange, routingKey, payload, { persistent: true });
      console.log(`[RabbitMQ - PaymentService] Published event '${routingKey}'`);
      return true;
    } catch (err: any) {
      console.error(`[RabbitMQ - PaymentService] Failed to publish event '${routingKey}':`, err.message);
      return false;
    }
  }
}
