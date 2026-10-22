import { Injectable, Logger } from '@nestjs/common';
import { RabbitMQService } from './rabbitmq.service';
import axios from 'axios';

export interface PaymentConfirmedEvent {
  bookingId?: number;
  bookingCode: string;
  transactionId: string;
  paymentMethod: string;
  amount: number;
  paidAt?: string;
  timestamp?: string;
  metadata?: any;
}

export interface PaymentFailedEvent {
  bookingId?: number;
  bookingCode: string;
  reason: string;
  timestamp?: string;
}

@Injectable()
export class PaymentEventPublisher {
  private readonly logger = new Logger(PaymentEventPublisher.name);
  private readonly bookingServiceUrl = process.env.BOOKING_SERVICE_URL || 'http://localhost:5002';
  private readonly maxRetries = 3;

  constructor(private readonly rabbitMQService: RabbitMQService) {}

  /**
   * Phát sự kiện PaymentConfirmed qua RabbitMQ kèm cơ chế Retry (tối đa 3 lần) và Fallback HTTP
   */
  async publishPaymentConfirmed(event: PaymentConfirmedEvent): Promise<boolean> {
    const payload = {
      ...event,
      timestamp: event.timestamp || new Date().toISOString(),
    };

    this.logger.log(`[PaymentEventPublisher] Đang phát sự kiện PaymentConfirmed cho đơn ${event.bookingCode} (Mã GD: ${event.transactionId})`);

    let published = false;
    let attempt = 0;

    while (attempt < this.maxRetries && !published) {
      attempt++;
      try {
        // Phát sự kiện với các routing keys tương thích với 2-booking-service
        await this.rabbitMQService.publish('payment.confirmed', payload);
        await this.rabbitMQService.publish('PaymentConfirmed', payload);
        published = true;
        this.logger.log(`[PaymentEventPublisher] ✅ Đã phát thành công sự kiện PaymentConfirmed (Lần thử ${attempt})`);
      } catch (err: any) {
        this.logger.warn(`[PaymentEventPublisher] Lần thử ${attempt}/${this.maxRetries} thất bại khi phát qua RabbitMQ: ${err.message}`);
        if (attempt < this.maxRetries) {
          const delay = attempt * 1000;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    // Nếu sau 3 lần vẫn không gửi được qua RabbitMQ, kích hoạt kênh Fallback REST sang 2-booking-service
    if (!published) {
      this.logger.warn(`[PaymentEventPublisher] ⚠️ RabbitMQ không khả dụng sau ${this.maxRetries} lần thử. Kích hoạt Fallback REST sang Booking Service...`);
      await this.fallbackRestSync('confirmed', payload);
    }

    return published;
  }

  /**
   * Phát sự kiện PaymentFailed qua RabbitMQ kèm Retry và Fallback
   */
  async publishPaymentFailed(event: PaymentFailedEvent): Promise<boolean> {
    const payload = {
      ...event,
      timestamp: event.timestamp || new Date().toISOString(),
    };

    this.logger.log(`[PaymentEventPublisher] Đang phát sự kiện PaymentFailed cho đơn ${event.bookingCode}: ${event.reason}`);

    let published = false;
    let attempt = 0;

    while (attempt < this.maxRetries && !published) {
      attempt++;
      try {
        await this.rabbitMQService.publish('payment.failed', payload);
        await this.rabbitMQService.publish('PaymentFailed', payload);
        published = true;
        this.logger.log(`[PaymentEventPublisher] ✅ Đã phát thành công sự kiện PaymentFailed (Lần thử ${attempt})`);
      } catch (err: any) {
        this.logger.warn(`[PaymentEventPublisher] Lần thử ${attempt}/${this.maxRetries} thất bại: ${err.message}`);
        if (attempt < this.maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        }
      }
    }

    if (!published) {
      await this.fallbackRestSync('failed', payload);
    }

    return published;
  }

  /**
   * Kênh Fallback REST đồng bộ trực tiếp sang 2-booking-service khi RabbitMQ gặp sự cố tạm thời
   */
  private async fallbackRestSync(type: 'confirmed' | 'failed', payload: any) {
    try {
      this.logger.log(`[Fallback REST] Đang gọi trực tiếp sang ${this.bookingServiceUrl}/api/internal/bookings/sync-payment`);
      await axios.post(`${this.bookingServiceUrl}/api/internal/bookings/sync-payment`, {
        type,
        ...payload,
      }, { timeout: 5000 });
      this.logger.log(`[Fallback REST] ✅ Đồng bộ REST trực tiếp thành công cho đơn ${payload.bookingCode || payload.bookingId}`);
    } catch (err: any) {
      this.logger.error(`[Fallback REST] Lỗi khi gọi REST sang Booking Service: ${err.message}`);
    }
  }
}
