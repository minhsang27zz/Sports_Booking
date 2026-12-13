import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import * as amqp from 'amqplib';

@Injectable()
export class RabbitMQService implements OnModuleInit, OnModuleDestroy {
  private connection: any = null;
  private channel: any = null;
  private lastConnectAttemptAt = 0;
  private readonly reconnectCooldownMs = 5000;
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
    this.lastConnectAttemptAt = Date.now();
    try {
      this.connection = await amqp.connect(this.uri);
      this.connection.on('error', (err: any) => {
        console.warn(`[RabbitMQ - PaymentService] Connection error: ${err?.message || err}`);
        this.channel = null;
        this.connection = null;
      });
      this.connection.on('close', () => {
        this.channel = null;
        this.connection = null;
      });

      this.channel = await this.connection.createChannel();
      this.channel.on('error', () => {
        this.channel = null;
      });
      this.channel.on('close', () => {
        this.channel = null;
      });

      await this.channel.assertExchange(this.exchange, 'topic', { durable: true });
      console.log(`[RabbitMQ - PaymentService] Connected to ${this.uri}`);
    } catch (err: any) {
      this.channel = null;
      this.connection = null;
      console.warn(`[RabbitMQ - PaymentService] Could not connect to RabbitMQ: ${err.message}. Running with fallback mode.`);
    }
  }

  async publish(routingKey: string, data: any): Promise<boolean> {
    if (!this.channel && Date.now() - this.lastConnectAttemptAt >= this.reconnectCooldownMs) {
      await this.initRabbitMQ();
    }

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
