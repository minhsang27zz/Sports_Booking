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

export interface TournamentPaymentConfirmedEvent {
  eventType: 'tournament.payment.confirmed';
  registrationCode: string;
  tournamentId?: number | null;
  amount: number;
  transactionId: string;
  paidAt: string;
  transferContent: string;
  gateway: string;
  rawReference: string;
  paymentId?: number;
  timestamp?: string;
  metadata?: any;
}

@Injectable()
export class PaymentEventPublisher {
  private readonly logger = new Logger(PaymentEventPublisher.name);
  private readonly bookingServiceUrl = process.env.BOOKING_SERVICE_URL || 'http://localhost:5002';
  private readonly internalServiceSecret = (process.env.INTERNAL_SERVICE_SECRET || 'sporty_internal_secret_2026').trim();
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

    this.logger.log(`[PaymentEventPublisher] Đang phát sự kiện PaymentConfirmed`);

    let published = false;
    let attempt = 0;

    while (attempt < this.maxRetries && !published) {
      attempt++;
      try {
        // Phát sự kiện với các routing keys tương thích với 2-booking-service
        const okPrimary = await this.rabbitMQService.publish('payment.confirmed', payload);
        const okAlias = await this.rabbitMQService.publish('PaymentConfirmed', payload);
        if (okPrimary || okAlias) {
          published = true;
          this.logger.log(`[PaymentEventPublisher] ✅ Đã phát thành công sự kiện PaymentConfirmed (Lần thử ${attempt})`);
        } else {
          this.logger.warn(`[PaymentEventPublisher] Lần thử ${attempt}/${this.maxRetries}: RabbitMQ chưa kết nối`);
          if (attempt < this.maxRetries) {
            await new Promise((resolve) => setTimeout(resolve, attempt * 300));
          }
        }
      } catch (err: any) {
        this.logger.warn(`[PaymentEventPublisher] Lần thử ${attempt}/${this.maxRetries} thất bại khi phát qua RabbitMQ: ${err.message}`);
        if (attempt < this.maxRetries) {
          const delay = attempt * 300;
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

    this.logger.log(`[PaymentEventPublisher] Đang phát sự kiện PaymentFailed`);

    let published = false;
    let attempt = 0;

    while (attempt < this.maxRetries && !published) {
      attempt++;
      try {
        const okPrimary = await this.rabbitMQService.publish('payment.failed', payload);
        const okAlias = await this.rabbitMQService.publish('PaymentFailed', payload);
        if (okPrimary || okAlias) {
          published = true;
          this.logger.log(`[PaymentEventPublisher] ✅ Đã phát thành công sự kiện PaymentFailed (Lần thử ${attempt})`);
        } else if (attempt < this.maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 300));
        }
      } catch (err: any) {
        this.logger.warn(`[PaymentEventPublisher] Lần thử ${attempt}/${this.maxRetries} thất bại: ${err.message}`);
        if (attempt < this.maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 300));
        }
      }
    }

    if (!published) {
      await this.fallbackRestSync('failed', payload);
    }

    return published;
  }

  /**
   * Phát sự kiện tournament.payment.confirmed qua RabbitMQ (kèm Retry và Fallback REST sang 2-booking-service)
   */
  async publishTournamentPaymentConfirmed(
    event: Omit<TournamentPaymentConfirmedEvent, 'eventType'> & { eventType?: 'tournament.payment.confirmed' },
  ): Promise<{ published: boolean; fallbackSynced: boolean }> {
    const payload: TournamentPaymentConfirmedEvent = {
      eventType: 'tournament.payment.confirmed',
      registrationCode: event.registrationCode,
      tournamentId: event.tournamentId ?? null,
      amount: event.amount,
      transactionId: event.transactionId,
      paidAt: event.paidAt || new Date().toISOString(),
      transferContent: event.transferContent || event.registrationCode,
      gateway: event.gateway || 'SEPAY',
      rawReference: event.rawReference || event.transactionId,
      paymentId: event.paymentId,
      timestamp: event.timestamp || new Date().toISOString(),
      metadata: event.metadata,
    };

    this.logger.log(`[PaymentEventPublisher] Đang phát sự kiện tournament.payment.confirmed cho ${payload.registrationCode}`);

    let published = false;
    let attempt = 0;

    while (attempt < this.maxRetries && !published) {
      attempt++;
      try {
        const ok = await this.rabbitMQService.publish('tournament.payment.confirmed', payload);
        if (ok) {
          published = true;
          this.logger.log(
            `[PaymentEventPublisher] ✅ Đã phát thành công sự kiện tournament.payment.confirmed cho ${payload.registrationCode} (Lần thử ${attempt})`,
          );
        } else if (attempt < this.maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 300));
        }
      } catch (err: any) {
        this.logger.warn(
          `[PaymentEventPublisher] Lần thử ${attempt}/${this.maxRetries} phát tournament.payment.confirmed thất bại: ${err.message}`,
        );
        if (attempt < this.maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 300));
        }
      }
    }

    let fallbackSynced = false;
    if (!published) {
      this.logger.warn(
        `[PaymentEventPublisher] ⚠️ RabbitMQ không khả dụng sau ${this.maxRetries} lần thử. Kích hoạt Fallback REST sang 2-booking-service (/api/internal/tournaments/sync-payment)...`,
      );
      fallbackSynced = await this.fallbackTournamentRestSync(payload);
    }

    return { published, fallbackSynced };
  }

  /**
   * Kênh Fallback REST đồng bộ trực tiếp sang 2-booking-service khi RabbitMQ gặp sự cố tạm thời
   */
  private async fallbackRestSync(type: 'confirmed' | 'failed', payload: any) {
    try {
      this.logger.log(`[Fallback REST] Đang gọi trực tiếp sang ${this.bookingServiceUrl}/api/internal/bookings/sync-payment`);
      await axios.post(
        `${this.bookingServiceUrl}/api/internal/bookings/sync-payment`,
        {
          type,
          ...payload,
        },
        {
          timeout: 5000,
          headers: {
            'Content-Type': 'application/json',
            'x-internal-secret': this.internalServiceSecret,
          },
        },
      );
      this.logger.log(`[Fallback REST] ✅ Đã đồng bộ sự kiện qua REST`);
    } catch (err: any) {
      this.logger.error(`[Fallback REST] Lỗi khi gọi REST sang Booking Service: ${err.message}`);
    }
  }

  /**
   * Kênh Fallback REST đồng bộ thanh toán giải đấu sang 2-booking-service khi RabbitMQ tạm thời gián đoạn
   */
  private async fallbackTournamentRestSync(payload: TournamentPaymentConfirmedEvent): Promise<boolean> {
    try {
      const url = `${this.bookingServiceUrl}/api/internal/tournaments/sync-payment`;
      this.logger.log(`[Fallback REST] Đang gọi trực tiếp sang ${url} cho ${payload.registrationCode}`);
      await axios.post(url, payload, {
        timeout: 5000,
        headers: {
          'Content-Type': 'application/json',
          'x-internal-secret': this.internalServiceSecret,
        },
      });
      this.logger.log(`[Fallback REST] ✅ Đã đồng bộ tournament.payment.confirmed qua REST cho ${payload.registrationCode}`);
      return true;
    } catch (err: any) {
      this.logger.error(`[Fallback REST] Lỗi đồng bộ thanh toán giải đấu sang Booking Service: ${err.message}`);
      return false;
    }
  }
}
