import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import * as amqp from 'amqplib';

@Injectable()
export class RabbitMQService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitMQService.name);
  private connection: any = null;
  private channel: any = null;
  private readonly uri = process.env.RABBITMQ_URI || 'amqp://guest:guest@localhost:5672';
  private readonly exchange = 'sporty_events';
  private readonly notificationsQueue = 'sporty.notifications.queue';
  private notificationConsumerHandler: ((payload: any, routingKey: string) => Promise<void>) | null = null;
  private notificationsConsumerStarted = false;

  async onModuleInit() {
    await this.initRabbitMQ();
  }

  async onModuleDestroy() {
    try {
      if (this.channel) await this.channel.close();
      if (this.connection) await this.connection.close();
    } catch {
      // Ignore on exit
    }
  }

  registerNotificationConsumer(handler: (payload: any, routingKey: string) => Promise<void>) {
    this.notificationConsumerHandler = handler;
    if (this.channel && !this.notificationsConsumerStarted) {
      this.startNotificationsConsumer().catch((err) => {
        this.logger.warn(`[RabbitMQ - Notifications] Start consumer warning: ${err.message}`);
      });
    }
  }

  private async startNotificationsConsumer() {
    if (!this.channel || this.notificationsConsumerStarted) return;
    this.notificationsConsumerStarted = true;
    await this.channel.assertQueue(this.notificationsQueue, { durable: true });
    await this.channel.bindQueue(this.notificationsQueue, this.exchange, 'notifications.*');
    await this.channel.bindQueue(this.notificationsQueue, this.exchange, 'notification.*');

    this.channel.consume(this.notificationsQueue, async (msg: any) => {
      if (!msg) return;
      try {
        const content = JSON.parse(msg.content.toString());
        const routingKey = msg.fields?.routingKey || 'notifications.dispatch';
        if (this.notificationConsumerHandler) {
          await this.notificationConsumerHandler(content, routingKey);
        }
        this.channel?.ack(msg);
      } catch (err: any) {
        this.logger.error(`[RabbitMQ - Notifications] Lỗi xử lý job '${this.notificationsQueue}': ${err.message}`);
        // Ack để không khóa queue khi payload lỗi
        this.channel?.ack(msg);
      }
    });

    this.logger.log(`[RabbitMQ - BookingService] Đang lắng nghe hàng đợi '${this.notificationsQueue}'`);
  }

  private async initRabbitMQ() {
    try {
      this.connection = await amqp.connect(this.uri);
      this.channel = await this.connection.createChannel();
      await this.channel.assertExchange(this.exchange, 'topic', { durable: true });
      this.logger.log(`[RabbitMQ - BookingService] Connected to ${this.uri}`);

      // Lắng nghe sự kiện payment thành công để cập nhật trạng thái đơn
      const q = await this.channel.assertQueue('booking_payment_events', { durable: true });
      await this.channel.bindQueue(q.queue, this.exchange, 'payment.succeeded');

      this.channel.consume(q.queue, async (msg: any) => {
        if (msg) {
          try {
            const content = JSON.parse(msg.content.toString());
            this.logger.log(`[RabbitMQ - BookingService] Received payment.succeeded: ${JSON.stringify(content)}`);
            this.channel?.ack(msg);
          } catch (err: any) {
            this.logger.error(`[RabbitMQ - BookingService] Message handling error: ${err.message}`);
            this.channel?.nack(msg, false, false);
          }
        }
      });

      // Phase 4: Khởi tạo sẵn hàng đợi sporty.notifications.queue trên cùng kết nối RabbitMQ (0 container mới)
      await this.channel.assertQueue(this.notificationsQueue, { durable: true });
      await this.channel.bindQueue(this.notificationsQueue, this.exchange, 'notifications.*');
      await this.channel.bindQueue(this.notificationsQueue, this.exchange, 'notification.*');

      if (this.notificationConsumerHandler && !this.notificationsConsumerStarted) {
        await this.startNotificationsConsumer();
      }
    } catch (err: any) {
      this.logger.warn(
        `[RabbitMQ - BookingService] Could not connect to RabbitMQ: ${err.message}. Running with fallback mode.`,
      );
    }
  }

  async publish(routingKey: string, data: any) {
    if (!this.channel) {
      this.logger.warn(`[RabbitMQ - BookingService] Channel not ready. Event '${routingKey}' logged.`);
      return false;
    }
    try {
      const payload = Buffer.from(JSON.stringify(data));
      this.channel.publish(this.exchange, routingKey, payload, { persistent: true });
      this.logger.log(`[RabbitMQ - BookingService] Published event '${routingKey}'`);
      return true;
    } catch (err: any) {
      this.logger.error(`[RabbitMQ - BookingService] Failed to publish event '${routingKey}': ${err.message}`);
      return false;
    }
  }

  /**
   * Đẩy tác vụ gửi thông báo / email sang hàng đợi sporty.notifications.queue (an toàn, không chặn luồng chính).
   * Trả về true nếu đã đẩy thành công vào RabbitMQ; false nếu RabbitMQ offline để caller fallback bất đồng bộ.
   */
  async publishNotificationJob(jobType: string, data: any): Promise<boolean> {
    if (!this.channel) {
      return false;
    }
    try {
      const routingKey = jobType.startsWith('notifications.') ? jobType : `notifications.${jobType}`;
      const body = Buffer.from(
        JSON.stringify({
          jobType,
          ...data,
          enqueuedAt: new Date().toISOString(),
        }),
      );
      this.channel.publish(this.exchange, routingKey, body, { persistent: true });
      return true;
    } catch (err: any) {
      this.logger.warn(`[RabbitMQ - Notifications] Publish '${jobType}' lỗi nhẹ: ${err.message}`);
      return false;
    }
  }
}
