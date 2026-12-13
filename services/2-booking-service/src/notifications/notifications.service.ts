import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { ensurePhase4RetentionSchema, executeQuery, sql } from '../database/ormconfig';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { RabbitMQService } from '../messaging/rabbitmq.service';
import { IdentityLoyaltyClient } from '../common/identity-loyalty.client';
import { buildUnsubscribeUrl } from '../common/internal-auth';
import { formatSqlDateTime, resolveBranchName } from '../promotions/promotions.service';
import { formatDbDate, formatDbTime, safeParseJson } from '../bookings/slot-pricing.helper';

export type NotificationType =
  | 'NEW_TOURNAMENT_SPORT'
  | 'TOURNAMENT_OPENED'
  | 'LOW_SLOTS_FOMO'
  | 'MATCH_REMINDER_24H'
  | 'VOUCHER_GRANTED'
  | 'COURT_CREDIT_105'
  | 'LOYALTY_TIER_UP'
  | 'REFERRAL_REWARD'
  | 'CHALLENGE_COMPLETED';

export interface CreateNotificationDto {
  userId: number;
  notificationType: NotificationType | string;
  title: string;
  message: string;
  actionUrl?: string | null;
  metadata?: Record<string, any> | null;
  dedupeKey?: string | null;
}

export interface DispatchEmailDto {
  userId?: number | null;
  recipientEmail: string;
  recipientPhone?: string | null;
  notificationType: NotificationType | string;
  subject: string;
  bodyHtml: string;
  metadata?: Record<string, any> | null;
  dedupeKey?: string | null;
  isTransactional?: boolean;
  emailNotificationsEnabled?: boolean;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly mailboxDir = path.resolve(__dirname, '../../logs/mailbox');
  private schemaReady = false;
  private schemaInitPromise: Promise<void> | null = null;
  private reminderTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly courtStatusGateway: CourtStatusGateway,
    private readonly rabbitMQService: RabbitMQService,
    private readonly identityLoyaltyClient: IdentityLoyaltyClient,
  ) {}

  async ensureSchema(): Promise<void> {
    if (this.schemaReady) return;
    if (this.schemaInitPromise) return this.schemaInitPromise;
    this.schemaInitPromise = (async () => {
      try {
        await ensurePhase4RetentionSchema();
        this.schemaReady = true;
      } catch (err: any) {
        this.logger.warn(`[NotificationsSchema] Migration warning: ${err.message}`);
      } finally {
        this.schemaInitPromise = null;
      }
    })();
    return this.schemaInitPromise;
  }

  async onModuleInit() {
    await this.ensureSchema();
    // Đăng ký consumer hàng đợi sporty.notifications.queue trên kết nối RabbitMQ sẵn có
    this.rabbitMQService.registerNotificationConsumer(async (payload, routingKey) => {
      await this.processQueuedNotificationJob(payload, routingKey);
    });

    // Khởi chạy máy quét nhắc lịch 24h nhẹ nhàng mỗi 15 phút (0 container mới)
    this.reminderTimer = setInterval(() => {
      this.scanAndSend24hReminders().catch((err) => {
        this.logger.warn(`[Reminder24h] Quét định kỳ cảnh báo: ${err.message}`);
      });
    }, 15 * 60 * 1000);
    if (typeof this.reminderTimer.unref === 'function') {
      this.reminderTimer.unref();
    }
  }

  onModuleDestroy() {
    if (this.reminderTimer) {
      clearInterval(this.reminderTimer);
      this.reminderTimer = null;
    }
  }

  private formatNotificationRow(row: any) {
    const metadata = safeParseJson<Record<string, any> | null>(row.metadata_json, null);
    const createdAt = formatSqlDateTime(row.created_at);
    const readAt = formatSqlDateTime(row.read_at);
    const isRead = Boolean(row.is_read === true || Number(row.is_read) === 1);
    return {
      id: Number(row.id),
      user_id: Number(row.user_id),
      userId: Number(row.user_id),
      notification_type: row.notification_type,
      notificationType: row.notification_type,
      title: row.title,
      message: row.message,
      action_url: row.action_url || null,
      actionUrl: row.action_url || null,
      metadata,
      metadata_json: row.metadata_json || null,
      is_read: isRead,
      isRead,
      read_at: readAt,
      readAt,
      dedupe_key: row.dedupe_key || null,
      dedupeKey: row.dedupe_key || null,
      created_at: createdAt,
      createdAt,
    };
  }

  async getUnreadCount(userId: number): Promise<number> {
    await this.ensureSchema();
    const rows = await executeQuery(
      `SELECT COUNT(*) AS cnt FROM dbo.user_notifications WHERE user_id = @userId AND is_read = 0`,
      { userId: { type: sql.Int, value: Number(userId) } },
    );
    return Number(rows[0]?.cnt || 0);
  }

  /**
   * Tạo thông báo In-App idempotent theo (user_id, dedupe_key) và đẩy real-time qua Socket.io `user:{userId}`.
   */
  async createNotification(dto: CreateNotificationDto): Promise<{
    created: boolean;
    deduplicated: boolean;
    notification: any | null;
    unread_count: number;
  }> {
    await this.ensureSchema();
    const userId = Number(dto.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return { created: false, deduplicated: false, notification: null, unread_count: 0 };
    }

    const notificationType = String(dto.notificationType || 'VOUCHER_GRANTED').trim().toUpperCase().slice(0, 40);
    const title = String(dto.title || '').trim().slice(0, 200);
    const message = String(dto.message || '').trim().slice(0, 500);
    if (!title || !message) {
      throw new BadRequestException('Thiếu tiêu đề hoặc nội dung thông báo!');
    }
    const actionUrl = dto.actionUrl ? String(dto.actionUrl).trim().slice(0, 300) : null;
    const metadataJson = dto.metadata ? JSON.stringify(dto.metadata) : null;
    const dedupeKey = dto.dedupeKey ? String(dto.dedupeKey).trim().slice(0, 120) : null;

    try {
      const inserted = await executeQuery(
        `
        INSERT INTO dbo.user_notifications (
          user_id, notification_type, title, message, action_url, metadata_json,
          is_read, dedupe_key, created_at
        )
        OUTPUT INSERTED.*
        VALUES (
          @userId, @type, @title, @message, @actionUrl, @metadataJson,
          0, @dedupeKey, SYSDATETIME()
        )
        `,
        {
          userId: { type: sql.Int, value: userId },
          type: { type: sql.VarChar(40), value: notificationType },
          title: { type: sql.NVarChar(200), value: title },
          message: { type: sql.NVarChar(500), value: message },
          actionUrl: { type: sql.NVarChar(300), value: actionUrl },
          metadataJson: { type: sql.NVarChar(sql.MAX), value: metadataJson },
          dedupeKey: { type: sql.VarChar(120), value: dedupeKey },
        },
      );

      const formatted = this.formatNotificationRow(inserted[0]);
      const unreadCount = await this.getUnreadCount(userId);

      try {
        this.courtStatusGateway.emitNotificationToUser(userId, formatted, unreadCount);
      } catch (sockErr: any) {
        this.logger.warn(`[Notifications] Socket emit warning: ${sockErr.message}`);
      }

      return {
        created: true,
        deduplicated: false,
        notification: formatted,
        unread_count: unreadCount,
      };
    } catch (err: any) {
      const errNumber = Number(err?.number ?? err?.originalError?.info?.number ?? 0);
      const errMsg = String(err?.message || '');
      if (
        errNumber === 2601 ||
        errNumber === 2627 ||
        errMsg.includes('UQ_user_notifications_dedupe') ||
        errMsg.toLowerCase().includes('duplicate key')
      ) {
        const unreadCount = await this.getUnreadCount(userId);
        return {
          created: false,
          deduplicated: true,
          notification: null,
          unread_count: unreadCount,
        };
      }
      throw err;
    }
  }

  /**
   * GET /api/notifications?filter=all|unread&page=1&limit=20
   */
  async listUserNotifications(
    userId: number,
    options?: { filter?: string; page?: number; limit?: number },
  ) {
    await this.ensureSchema();
    const uid = Number(userId);
    const filter = String(options?.filter || 'all').trim().toLowerCase() === 'unread' ? 'unread' : 'all';
    const page = Math.max(1, Number(options?.page || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(options?.limit || 20) || 20));
    const offset = (page - 1) * limit;

    const whereClause = filter === 'unread' ? 'WHERE user_id = @userId AND is_read = 0' : 'WHERE user_id = @userId';

    const [rows, countsRows] = await Promise.all([
      executeQuery(
        `
        SELECT *
        FROM dbo.user_notifications
        ${whereClause}
        ORDER BY created_at DESC, id DESC
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
        `,
        {
          userId: { type: sql.Int, value: uid },
          offset: { type: sql.Int, value: offset },
          limit: { type: sql.Int, value: limit },
        },
      ),
      executeQuery(
        `
        SELECT
          COUNT(*) AS total_all,
          SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread_count
        FROM dbo.user_notifications
        WHERE user_id = @userId
        `,
        { userId: { type: sql.Int, value: uid } },
      ),
    ]);

    const totalAll = Number(countsRows[0]?.total_all || 0);
    const unreadCount = Number(countsRows[0]?.unread_count || 0);
    const total = filter === 'unread' ? unreadCount : totalAll;
    const formatted = rows.map((r) => this.formatNotificationRow(r));

    return {
      success: true,
      filter,
      page,
      limit,
      total,
      total_all: totalAll,
      unread_count: unreadCount,
      unreadCount,
      data: formatted,
      notifications: formatted,
    };
  }

  /**
   * PATCH /api/notifications/:id/read
   */
  async markAsRead(userId: number, notificationId: number) {
    await this.ensureSchema();
    const uid = Number(userId);
    const nid = Number(notificationId);
    if (!Number.isSafeInteger(nid) || nid <= 0) {
      throw new BadRequestException('ID thông báo không hợp lệ!');
    }

    const updated = await executeQuery(
      `
      UPDATE dbo.user_notifications
      SET is_read = 1,
          read_at = COALESCE(read_at, SYSDATETIME())
      OUTPUT INSERTED.*
      WHERE id = @id AND user_id = @userId
      `,
      {
        id: { type: sql.Int, value: nid },
        userId: { type: sql.Int, value: uid },
      },
    );

    if (!updated.length) {
      throw new NotFoundException(`Không tìm thấy thông báo #${nid} thuộc tài khoản của bạn!`);
    }

    const unreadCount = await this.getUnreadCount(uid);
    this.courtStatusGateway.emitUnreadCountToUser(uid, unreadCount);

    return {
      success: true,
      id: nid,
      is_read: true,
      unread_count: unreadCount,
      unreadCount,
      data: this.formatNotificationRow(updated[0]),
    };
  }

  /**
   * POST /api/notifications/read-all
   */
  async markAllAsRead(userId: number) {
    await this.ensureSchema();
    const uid = Number(userId);
    const updated = await executeQuery(
      `
      UPDATE dbo.user_notifications
      SET is_read = 1,
          read_at = SYSDATETIME()
      OUTPUT INSERTED.id
      WHERE user_id = @userId AND is_read = 0
      `,
      { userId: { type: sql.Int, value: uid } },
    );

    this.courtStatusGateway.emitUnreadCountToUser(uid, 0);

    return {
      success: true,
      updated_count: updated.length,
      unread_count: 0,
      unreadCount: 0,
      message: `Đã đánh dấu đã đọc ${updated.length} thông báo!`,
    };
  }

  /**
   * Đẩy job gửi thông báo/email vào RabbitMQ `sporty.notifications.queue` (không bao giờ chặn luồng chính).
   * Nếu RabbitMQ chưa kết nối, tự động chạy bất đồng bộ nền qua setImmediate.
   */
  async enqueueNotificationJob(jobType: string, payload: Record<string, any>): Promise<{ queued: boolean }> {
    try {
      const queued = await this.rabbitMQService.publishNotificationJob(jobType, payload);
      if (queued) {
        return { queued: true };
      }
    } catch (err: any) {
      this.logger.warn(`[Notifications] Enqueue '${jobType}' fallback warning: ${err.message}`);
    }

    setImmediate(() => {
      this.processQueuedNotificationJob({ jobType, ...payload }, `notifications.${jobType}`).catch((err) => {
        this.logger.warn(`[Notifications] Fallback async job '${jobType}' warning: ${err.message}`);
      });
    });
    return { queued: false };
  }

  private async processQueuedNotificationJob(payload: any, _routingKey: string): Promise<void> {
    const jobType = String(payload?.jobType || '').toUpperCase();
    try {
      switch (jobType) {
        case 'IN_APP_NOTIFICATION':
          await this.createNotification({
            userId: Number(payload.userId),
            notificationType: payload.notificationType,
            title: payload.title,
            message: payload.message,
            actionUrl: payload.actionUrl,
            metadata: payload.metadata,
            dedupeKey: payload.dedupeKey,
          });
          break;

        case 'DISPATCH_EMAIL':
          await this.dispatchEmail({
            userId: payload.userId ?? null,
            recipientEmail: payload.recipientEmail,
            recipientPhone: payload.recipientPhone ?? null,
            notificationType: payload.notificationType,
            subject: payload.subject,
            bodyHtml: payload.bodyHtml,
            metadata: payload.metadata ?? null,
            dedupeKey: payload.dedupeKey ?? null,
            isTransactional: Boolean(payload.isTransactional),
            emailNotificationsEnabled: payload.emailNotificationsEnabled,
          });
          break;

        case 'TOURNAMENT_CONFIRMED_EMAIL':
          await this.executeTournamentConfirmedEmail(payload);
          break;

        case 'WINBACK_NOTIFY':
          await this.executeWinbackNotifyJob(payload);
          break;

        case 'NEW_TOURNAMENT_SPORT_FANOUT':
          await this.executeNewTournamentSportFanout(payload.tournament);
          break;

        case 'TOURNAMENT_OPENED_FANOUT':
          await this.executeTournamentOpenedFanout(payload.tournament);
          break;

        case 'LOW_SLOTS_FOMO_FANOUT':
          await this.executeLowSlotsFomoFanout(payload.tournament, Number(payload.remainingSlots || 0));
          break;

        default:
          this.logger.warn(`[Notifications] Unknown jobType '${jobType}' ignored.`);
      }
    } catch (err: any) {
      this.logger.error(`[Notifications] Error processing job '${jobType}': ${err.message}`);
    }
  }

  /**
   * Email Adapter chuẩn với:
   * - Strict Consent Guardrail (cho mọi email phi giao dịch: kiểm tra Identity `email_notifications_enabled` & AI `check-consent`)
   * - Tự động đính kèm 1-Click HMAC Unsubscribe URL (khớp 1:1 với 4-ai-service)
   * - SMTP via nodemailer nếu cấu hình SMTP_HOST + SMTP_USER; ngược lại Local Mailbox Fallback (`logs/mailbox/*.html` + `SIMULATED_SENT`)
   */
  async dispatchEmail(dto: DispatchEmailDto): Promise<{
    sent: boolean;
    delivery_status: 'SENT' | 'SIMULATED_SENT' | 'SKIPPED_UNSUBSCRIBED' | 'FAILED';
    log_id: number | null;
    mailbox_file?: string | null;
    unsubscribe_url?: string | null;
    deduplicated?: boolean;
  }> {
    await this.ensureSchema();

    const recipientEmail = String(dto.recipientEmail || '').trim().toLowerCase();
    if (!recipientEmail || !recipientEmail.includes('@')) {
      return { sent: false, delivery_status: 'FAILED', log_id: null };
    }

    const isTransactional = Boolean(dto.isTransactional);
    const notificationType = String(dto.notificationType || 'VOUCHER_GRANTED').trim().toUpperCase().slice(0, 40);
    const subject = String(dto.subject || 'Thông báo từ SPORTY').trim().slice(0, 250);
    const dedupeKey = dto.dedupeKey ? String(dto.dedupeKey).trim().slice(0, 120) : null;

    // Chống gửi lặp email nếu dedupeKey đã gửi thành công trước đó
    if (dedupeKey) {
      const existing = await executeQuery(
        `
        SELECT TOP 1 id, delivery_status
        FROM dbo.notification_dispatch_logs
        WHERE channel = 'EMAIL'
          AND recipient_email = @email
          AND dedupe_key = @dedupeKey
          AND delivery_status IN ('SENT', 'SIMULATED_SENT')
        `,
        {
          email: { type: sql.NVarChar(150), value: recipientEmail },
          dedupeKey: { type: sql.VarChar(120), value: dedupeKey },
        },
      );
      if (existing.length > 0) {
        return {
          sent: true,
          delivery_status: existing[0].delivery_status,
          log_id: Number(existing[0].id),
          deduplicated: true,
        };
      }
    }

    // === STRICT CONSENT GUARDRAIL CHO MỌI EMAIL TIẾP THỊ / WIN-BACK / PROMO ===
    let unsubscribeUrl: string | null = null;
    if (!isTransactional) {
      let emailEnabled = dto.emailNotificationsEnabled;
      let resolvedPhone = dto.recipientPhone || null;

      if (emailEnabled === undefined && dto.userId && Number(dto.userId) > 0) {
        const profile = await this.identityLoyaltyClient.getUserLoyaltyProfile(Number(dto.userId), {
          bypassCache: true,
        });
        if (profile) {
          emailEnabled = profile.email_notifications_enabled;
          resolvedPhone = resolvedPhone || profile.phone;
        }
      }

      const aiConsent = await this.identityLoyaltyClient.checkAiMarketingConsent({
        emails: [recipientEmail],
        phones: resolvedPhone ? [resolvedPhone] : [],
      });

      const blockedByIdentity = emailEnabled === false;
      const blockedByAiEmail = aiConsent.unsubscribed_emails.includes(recipientEmail);
      const blockedByAiPhone = Boolean(resolvedPhone && aiConsent.unsubscribed_phones.includes(resolvedPhone));

      if (blockedByIdentity || blockedByAiEmail || blockedByAiPhone) {
        const reason = blockedByIdentity
          ? 'Identity email_notifications_enabled=0'
          : '4-ai-service check-consent unsubscribed';
        const logRes = await executeQuery(
          `
          INSERT INTO dbo.notification_dispatch_logs (
            user_id, recipient_email, channel, notification_type, subject,
            body_html, metadata_json, delivery_status, error_message, dedupe_key, created_at
          )
          OUTPUT INSERTED.id
          VALUES (
            @userId, @email, 'EMAIL', @type, @subject,
            NULL, @meta, 'SKIPPED_UNSUBSCRIBED', @err, @dedupeKey, SYSDATETIME()
          )
          `,
          {
            userId: { type: sql.Int, value: dto.userId ? Number(dto.userId) : null },
            email: { type: sql.NVarChar(150), value: recipientEmail },
            type: { type: sql.VarChar(40), value: notificationType },
            subject: { type: sql.NVarChar(250), value: subject },
            meta: { type: sql.NVarChar(sql.MAX), value: dto.metadata ? JSON.stringify(dto.metadata) : null },
            err: { type: sql.NVarChar(500), value: `SKIPPED_UNSUBSCRIBED (${reason})` },
            dedupeKey: { type: sql.VarChar(120), value: dedupeKey },
          },
        );
        return {
          sent: false,
          delivery_status: 'SKIPPED_UNSUBSCRIBED',
          log_id: Number(logRes[0]?.id || 0) || null,
        };
      }

      unsubscribeUrl = buildUnsubscribeUrl({
        email: recipientEmail,
        phone: resolvedPhone,
        user_id: dto.userId ? Number(dto.userId) : null,
      });
    }

    const finalHtml = unsubscribeUrl
      ? `${dto.bodyHtml}
<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;" />
<p style="font-size:12px;color:#6b7280;font-family:Arial,sans-serif;">
  Bạn nhận được email ưu đãi này từ hệ thống <strong>SPORTY Sports Booking</strong>.
  Nếu không muốn nhận email khuyến mãi nữa, vui lòng nhấn
  <a href="${unsubscribeUrl}" style="color:#0284c7;">Hủy đăng ký nhận tin (1-Click Unsubscribe)</a>.
</p>`
      : dto.bodyHtml;

    let deliveryStatus: 'SENT' | 'SIMULATED_SENT' | 'FAILED' = 'SIMULATED_SENT';
    let errorMessage: string | null = null;
    let mailboxFile: string | null = null;

    // 1. Thử gửi SMTP thật nếu cấu hình đủ SMTP_HOST & SMTP_USER
    if (process.env.SMTP_HOST && process.env.SMTP_USER) {
      try {
        // Dynamic require để không bắt buộc cài thêm gói nếu chưa cấu hình SMTP
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const nodemailer = require('nodemailer');
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: Number(process.env.SMTP_PORT || 587),
          secure: String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true',
          auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS || '',
          },
        });
        await transporter.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER,
          to: recipientEmail,
          subject,
          html: finalHtml,
        });
        deliveryStatus = 'SENT';
      } catch (smtpErr: any) {
        this.logger.warn(`[EmailAdapter] SMTP send failed (${smtpErr.message}), fallback sang Local Mailbox.`);
        errorMessage = `SMTP fallback: ${smtpErr.message}`.slice(0, 500);
        deliveryStatus = 'SIMULATED_SENT';
      }
    }

    // 2. Local Mailbox Fallback (ghi file HTML preview tại logs/mailbox/)
    if (deliveryStatus === 'SIMULATED_SENT') {
      try {
        fs.mkdirSync(this.mailboxDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
        const rand = crypto.randomBytes(3).toString('hex');
        const safeType = notificationType.replace(/[^A-Z0-9_]/gi, '_');
        const fileName = `${stamp}_${safeType}_${rand}.html`;
        const fullPath = path.join(this.mailboxDir, fileName);
        const previewHtml = `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="font-family:Arial,sans-serif;max-width:680px;margin:24px auto;padding:16px;background:#f8fafc;">
  <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;">
    <div style="font-size:12px;color:#64748b;margin-bottom:12px;">
      <strong>TO:</strong> ${escapeHtml(recipientEmail)} |
      <strong>TYPE:</strong> ${escapeHtml(notificationType)} |
      <strong>SUBJECT:</strong> ${escapeHtml(subject)}
    </div>
    ${finalHtml}
  </div>
</body>
</html>`;
        fs.writeFileSync(fullPath, previewHtml, 'utf8');
        mailboxFile = fullPath;
      } catch (fsErr: any) {
        this.logger.warn(`[EmailAdapter] Ghi local mailbox cảnh báo: ${fsErr.message}`);
      }
    }

    const logMeta = {
      ...(dto.metadata || {}),
      ...(mailboxFile ? { mailbox_file: mailboxFile } : {}),
      ...(unsubscribeUrl ? { unsubscribe_url: unsubscribeUrl } : {}),
      is_transactional: isTransactional,
    };

    const logRes = await executeQuery(
      `
      INSERT INTO dbo.notification_dispatch_logs (
        user_id, recipient_email, channel, notification_type, subject,
        body_html, metadata_json, delivery_status, error_message, dedupe_key, created_at
      )
      OUTPUT INSERTED.id
      VALUES (
        @userId, @email, 'EMAIL', @type, @subject,
        @bodyHtml, @meta, @status, @err, @dedupeKey, SYSDATETIME()
      )
      `,
      {
        userId: { type: sql.Int, value: dto.userId ? Number(dto.userId) : null },
        email: { type: sql.NVarChar(150), value: recipientEmail },
        type: { type: sql.VarChar(40), value: notificationType },
        subject: { type: sql.NVarChar(250), value: subject },
        bodyHtml: { type: sql.NVarChar(sql.MAX), value: finalHtml },
        meta: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(logMeta) },
        status: { type: sql.VarChar(30), value: deliveryStatus },
        err: { type: sql.NVarChar(500), value: errorMessage },
        dedupeKey: { type: sql.VarChar(120), value: dedupeKey },
      },
    );

    return {
      sent: deliveryStatus === 'SENT' || deliveryStatus === 'SIMULATED_SENT',
      delivery_status: deliveryStatus,
      log_id: Number(logRes[0]?.id || 0) || null,
      mailbox_file: mailboxFile,
      unsubscribe_url: unsubscribeUrl,
    };
  }

  // =========================================================================
  // TRANSACTIONAL TOURNAMENT CONFIRMED EMAIL (VIA RABBITMQ)
  // =========================================================================

  async enqueueTournamentConfirmedEmail(params: {
    tournamentId: number;
    tournamentSlug: string;
    tournamentTitle: string;
    sportType: string;
    branchId: number;
    eventStartAt?: string | null;
    eventEndAt?: string | null;
    rulesMarkdown?: string | null;
    registrationCode: string;
    teamName: string;
    captainName: string;
    contactEmail?: string | null;
    contactPhone?: string | null;
    userId?: number | null;
    entryFeeCharged?: number;
  }) {
    await this.enqueueNotificationJob('TOURNAMENT_CONFIRMED_EMAIL', params);
  }

  private async executeTournamentConfirmedEmail(p: any) {
    let email = p.contactEmail ? String(p.contactEmail).trim() : '';
    const userId = p.userId ? Number(p.userId) : null;
    if (!email && userId) {
      const profile = await this.identityLoyaltyClient.getUserLoyaltyProfile(userId);
      email = profile?.email || '';
    }

    const branchName = resolveBranchName(Number(p.branchId));
    const regCode = String(p.registrationCode || '').trim().toUpperCase();
    const qrPayload = `SPORTY_TEAM:${regCode}:${p.tournamentSlug || ''}`;

    // Lấy tóm tắt sân đã khóa cho giải đấu
    let courtSummary = branchName;
    try {
      const blocks = await executeQuery(
        `
        SELECT TOP 5 court_id, block_date, start_time, end_time
        FROM dbo.tournament_court_blocks
        WHERE tournament_id = @tid
        ORDER BY block_date ASC, start_time ASC
        `,
        { tid: { type: sql.Int, value: Number(p.tournamentId) } },
      );
      if (blocks.length > 0) {
        const items = blocks.map(
          (b: any) =>
            `Sân #${b.court_id} (${formatDbDate(b.block_date)} ${formatDbTime(b.start_time)}-${formatDbTime(b.end_time)})`,
        );
        courtSummary = `${branchName} — ${items.join(', ')}`;
      }
    } catch {
      // ignore
    }

    // Luôn tạo In-App Notification xác nhận đăng ký nếu có userId
    if (userId) {
      await this.createNotification({
        userId,
        notificationType: 'TOURNAMENT_OPENED',
        title: `🏆 Xác nhận đăng ký giải "${p.tournamentTitle}"`,
        message: `Đội ${p.teamName} đã được xác nhận chính thức! Mã vé check-in QR: ${regCode}.`,
        actionUrl: `/tournaments/${p.tournamentSlug}`,
        metadata: {
          tournament_id: Number(p.tournamentId),
          registration_code: regCode,
          qr_ticket_payload: qrPayload,
        },
        dedupeKey: `TOURN_CONFIRMED_INAPP_${regCode}`,
      }).catch(() => null);
    }

    if (!email) return;

    const rulesExcerpt = p.rulesMarkdown
      ? String(p.rulesMarkdown).slice(0, 450).replace(/\n/g, '<br/>')
      : 'Vui lòng có mặt trước giờ thi đấu 30 phút và xuất trình mã vé QR tại bàn check-in Ban tổ chức.';

    const bodyHtml = `
      <h2 style="color:#0f172a;margin:0 0 12px;">🏆 Xác nhận Đăng ký Giải đấu Thành công!</h2>
      <p>Xin chào đội trưởng <strong>${escapeHtml(p.captainName || 'Vận động viên')}</strong>,</p>
      <p>Đội <strong>${escapeHtml(p.teamName)}</strong> đã chính thức được xác nhận tham gia giải <strong>${escapeHtml(p.tournamentTitle)}</strong> (${escapeHtml(p.sportType || '')}).</p>
      <div style="background:#f0fdf4;border:1px solid #86efac;border-radius:10px;padding:16px;margin:16px 0;">
        <div style="font-size:13px;color:#166534;font-weight:bold;">MÃ VÉ QR CHECK-IN ĐỘI</div>
        <div style="font-size:24px;font-weight:800;letter-spacing:2px;color:#14532d;margin:6px 0;">${escapeHtml(regCode)}</div>
        <div style="font-size:12px;color:#15803d;">QR Payload: <code>${escapeHtml(qrPayload)}</code></div>
      </div>
      <ul style="line-height:1.7;color:#334155;">
        <li><strong>Thời gian thi đấu:</strong> ${escapeHtml(p.eventStartAt || 'Theo lịch BTC')} ${p.eventEndAt ? `→ ${escapeHtml(p.eventEndAt)}` : ''}</li>
        <li><strong>Địa điểm & Sân thi đấu:</strong> ${escapeHtml(courtSummary)}</li>
        <li><strong>Lệ phí đã thanh toán:</strong> ${Number(p.entryFeeCharged || 0).toLocaleString('vi-VN')}đ</li>
      </ul>
      <div style="background:#f8fafc;border-left:4px solid #0284c7;padding:12px 16px;margin:16px 0;font-size:13px;color:#334155;">
        <strong>Tóm tắt thể lệ & lưu ý:</strong><br/>${rulesExcerpt}
      </div>
    `;

    await this.dispatchEmail({
      userId,
      recipientEmail: email,
      recipientPhone: p.contactPhone || null,
      notificationType: 'TOURNAMENT_OPENED',
      subject: `[SPORTY] Vé QR Check-in Giải "${p.tournamentTitle}" — Mã ${regCode}`,
      bodyHtml,
      metadata: {
        tournament_id: Number(p.tournamentId),
        registration_code: regCode,
        qr_ticket_payload: qrPayload,
        event_start_at: p.eventStartAt || null,
      },
      dedupeKey: `TOURN_CONFIRMED_EMAIL_${regCode}`,
      isTransactional: true,
    });
  }

  private async executeWinbackNotifyJob(p: any) {
    const userId = Number(p.userId);
    const voucherCode = String(p.voucherCode || '').trim().toUpperCase();
    const discountPercent = Number(p.discountPercent || 15);
    const sportText = p.favoriteSport ? ` môn ${p.favoriteSport}` : '';

    if (userId > 0) {
      await this.createNotification({
        userId,
        notificationType: 'VOUCHER_GRANTED',
        title: `🎁 Quà tái ngộ dành riêng cho bạn: Giảm ${discountPercent}%!`,
        message: `Lâu rồi chưa thấy bạn ra sân${sportText}! SPORTY tặng bạn mã cá nhân ${voucherCode} (-${discountPercent}%, hiệu lực 7 ngày).`,
        actionUrl: `/fields?voucher=${encodeURIComponent(voucherCode)}`,
        metadata: {
          voucher_code: voucherCode,
          discount_percent: discountPercent,
          source: 'DORMANT_WINBACK',
          favorite_sport: p.favoriteSport || null,
        },
        dedupeKey: `WB_NOTIF_${voucherCode}`,
      });
    }

    if (p.recipientEmail) {
      const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
      const ctaLink = `${frontendUrl}/fields?voucher=${encodeURIComponent(voucherCode)}`;
      const bodyHtml = `
        <h2 style="color:#0f172a;margin:0 0 12px;">🔥 SPORTY nhớ bạn quá! Tặng mã ưu đãi -${discountPercent}%</h2>
        <p>Xin chào <strong>${escapeHtml(p.fullName || 'Vận động viên')}</strong>,</p>
        <p>Đã hơn ${Number(p.dormantDays || 14)} ngày kể từ lần đặt sân gần nhất của bạn. Quay lại cháy hết mình${escapeHtml(sportText)} cùng mã ưu đãi cá nhân dành riêng cho bạn:</p>
        <div style="background:#eff6ff;border:2px dashed #2563eb;border-radius:12px;padding:16px;text-align:center;margin:18px 0;">
          <div style="font-size:13px;color:#1d4ed8;">MÃ VOUCHER CÁ NHÂN (1 LƯỢT, 7 NGÀY)</div>
          <div style="font-size:26px;font-weight:800;color:#1e3a8a;letter-spacing:2px;margin:8px 0;">${escapeHtml(voucherCode)}</div>
          <a href="${ctaLink}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;padding:10px 20px;border-radius:8px;font-weight:600;margin-top:6px;">⚡ Đặt sân dùng ngay</a>
        </div>
      `;

      await this.dispatchEmail({
        userId: userId || null,
        recipientEmail: p.recipientEmail,
        recipientPhone: p.recipientPhone || null,
        notificationType: 'VOUCHER_GRANTED',
        subject: `[SPORTY] Quà tái ngộ dành riêng cho bạn: Mã ${voucherCode} giảm ${discountPercent}%!`,
        bodyHtml,
        metadata: {
          voucher_code: voucherCode,
          discount_percent: discountPercent,
          source: 'DORMANT_WINBACK',
        },
        dedupeKey: `WB_EMAIL_${voucherCode}`,
        isTransactional: false,
        emailNotificationsEnabled: p.emailNotificationsEnabled,
      });
    }
  }

  // =========================================================================
  // 5 AUTO NOTIFICATION TRIGGERS (ALL WITH STRICT dedupe_key)
  // =========================================================================

  /**
   * Trigger 1: NEW_TOURNAMENT_SPORT (dedupe_key = NEW_TOURN_{id})
   */
  async triggerNewTournamentSport(tournament: {
    id: number;
    slug: string;
    title: string;
    sport_type: string;
    branch_id: number;
  }) {
    await this.enqueueNotificationJob('NEW_TOURNAMENT_SPORT_FANOUT', { tournament });
  }

  private async executeNewTournamentSportFanout(tournament: any) {
    if (!tournament?.id || !tournament?.sport_type) return;
    const users = await this.identityLoyaltyClient.batchUserProfiles({
      sport: tournament.sport_type,
      limit: 200,
    });
    const dedupeKey = `NEW_TOURN_${tournament.id}`;
    const branchName = resolveBranchName(Number(tournament.branch_id));
    for (const u of users) {
      await this.createNotification({
        userId: u.id,
        notificationType: 'NEW_TOURNAMENT_SPORT',
        title: `🏆 Giải ${tournament.sport_type} mới: ${tournament.title}`,
        message: `Giải đấu bộ môn bạn yêu thích vừa được công bố tại ${branchName}! Xem thể lệ và đặt lịch tham gia ngay.`,
        actionUrl: `/tournaments/${tournament.slug}`,
        metadata: {
          tournament_id: Number(tournament.id),
          slug: tournament.slug,
          sport_type: tournament.sport_type,
        },
        dedupeKey,
      }).catch(() => null);
    }
    this.courtStatusGateway.emitNotificationToSport(tournament.sport_type, {
      notification_type: 'NEW_TOURNAMENT_SPORT',
      tournament_id: Number(tournament.id),
      slug: tournament.slug,
      title: tournament.title,
    });
  }

  /**
   * Trigger 2: TOURNAMENT_OPENED (dedupe_key = OPEN_TOURN_{id})
   */
  async triggerTournamentOpened(tournament: {
    id: number;
    slug: string;
    title: string;
    sport_type: string;
    branch_id: number;
  }) {
    await this.enqueueNotificationJob('TOURNAMENT_OPENED_FANOUT', { tournament });
  }

  private async executeTournamentOpenedFanout(tournament: any) {
    if (!tournament?.id) return;
    const dedupeKey = `OPEN_TOURN_${tournament.id}`;
    const [aiSubs, sportUsers] = await Promise.all([
      this.identityLoyaltyClient.getAiTournamentSubscribers({
        tournament_id: Number(tournament.id),
        slug: tournament.slug,
        sport_type: tournament.sport_type,
      }),
      tournament.sport_type
        ? this.identityLoyaltyClient.batchUserProfiles({ sport: tournament.sport_type, limit: 200 })
        : Promise.resolve([]),
    ]);

    const notifiedUserIds = new Set<number>();
    for (const u of sportUsers) {
      notifiedUserIds.add(u.id);
      await this.createNotification({
        userId: u.id,
        notificationType: 'TOURNAMENT_OPENED',
        title: `🚀 Đã mở đăng ký: ${tournament.title}`,
        message: `Cổng đăng ký giải ${tournament.sport_type} đã chính thức mở! Nhanh tay giữ suất trước khi hết chỗ.`,
        actionUrl: `/tournaments/${tournament.slug}`,
        metadata: { tournament_id: Number(tournament.id), slug: tournament.slug },
        dedupeKey,
      }).catch(() => null);
    }

    // Thông báo tới các leads đăng ký nhắc lịch trên 4-ai-service (kiểm tra strict consent)
    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
    for (const sub of aiSubs) {
      if (sub.user_id && !notifiedUserIds.has(Number(sub.user_id))) {
        notifiedUserIds.add(Number(sub.user_id));
        await this.createNotification({
          userId: Number(sub.user_id),
          notificationType: 'TOURNAMENT_OPENED',
          title: `🚀 Đã mở đăng ký: ${tournament.title}`,
          message: `Giải đấu bạn quan tâm đã mở cổng đăng ký! Vào đăng ký ngay để nhận suất thi đấu.`,
          actionUrl: `/tournaments/${tournament.slug}`,
          metadata: { tournament_id: Number(tournament.id), slug: tournament.slug },
          dedupeKey,
        }).catch(() => null);
      }
      if (sub.email) {
        await this.dispatchEmail({
          userId: sub.user_id ? Number(sub.user_id) : null,
          recipientEmail: sub.email,
          recipientPhone: sub.phone || null,
          notificationType: 'TOURNAMENT_OPENED',
          subject: `[SPORTY] Đã mở cổng đăng ký giải "${tournament.title}"!`,
          bodyHtml: `
            <h2>🚀 Cổng đăng ký đã mở: ${escapeHtml(tournament.title)}</h2>
            <p>Giải đấu <strong>${escapeHtml(tournament.sport_type || '')}</strong> bạn đăng ký theo dõi đã chính thức mở đăng ký!</p>
            <p><a href="${frontendUrl}/tournaments/${encodeURIComponent(tournament.slug)}" style="display:inline-block;background:#0284c7;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold;">Đăng ký giữ suất ngay</a></p>
          `,
          metadata: { tournament_id: Number(tournament.id), slug: tournament.slug },
          dedupeKey: `${dedupeKey}_EMAIL`,
          isTransactional: false,
        }).catch(() => null);
      }
    }
  }

  /**
   * Trigger 3: LOW_SLOTS_FOMO (dedupe_key = FOMO_2SLOTS_{id}) khi remaining_slots <= 2 && > 0
   */
  async triggerLowSlotsFomo(
    tournament: { id: number; slug: string; title: string; sport_type: string },
    remainingSlots: number,
  ) {
    if (remainingSlots <= 0 || remainingSlots > 2) return;
    await this.enqueueNotificationJob('LOW_SLOTS_FOMO_FANOUT', { tournament, remainingSlots });
  }

  private async executeLowSlotsFomoFanout(tournament: any, remainingSlots: number) {
    if (!tournament?.id || remainingSlots <= 0 || remainingSlots > 2) return;
    const [sportUsers, registeredRows] = await Promise.all([
      this.identityLoyaltyClient.batchUserProfiles({ sport: tournament.sport_type, limit: 200 }),
      executeQuery(
        `
        SELECT DISTINCT user_id
        FROM dbo.tournament_registrations
        WHERE tournament_id = @tid
          AND user_id IS NOT NULL
          AND status IN ('CONFIRMED', 'PENDING_PAYMENT')
        `,
        { tid: { type: sql.Int, value: Number(tournament.id) } },
      ),
    ]);

    const registeredIds = new Set(registeredRows.map((r: any) => Number(r.user_id)));
    const dedupeKey = `FOMO_2SLOTS_${tournament.id}`;

    for (const u of sportUsers) {
      if (registeredIds.has(u.id)) continue;
      await this.createNotification({
        userId: u.id,
        notificationType: 'LOW_SLOTS_FOMO',
        title: `🔥 Chỉ còn ${remainingSlots} suất cuối: ${tournament.title}!`,
        message: `Giải ${tournament.sport_type} sắp đóng sổ, chỉ còn đúng ${remainingSlots} suất cuối cùng. Đăng ký ngay kẻo lỡ!`,
        actionUrl: `/tournaments/${tournament.slug}`,
        metadata: {
          tournament_id: Number(tournament.id),
          slug: tournament.slug,
          remaining_slots: remainingSlots,
        },
        dedupeKey,
      }).catch(() => null);
    }
  }

  /**
   * Trigger 4: MATCH_REMINDER_24H (REMIND_24H_BOOK_{bookingId} / REMIND_24H_TOURN_{regCode})
   * Quét các đơn đặt sân PAID & đội giải đấu CONFIRMED diễn ra trong 24 giờ tới (dùng SYSDATETIME()).
   */
  async scanAndSend24hReminders(): Promise<{
    bookings_reminded: number;
    tournaments_reminded: number;
  }> {
    await this.ensureSchema();
    let bookingsReminded = 0;
    let tournamentsReminded = 0;

    try {
      const bookingRows = await executeQuery(`
        SELECT b.id, b.user_id, b.booking_code, b.field_name, b.branch_name, b.booking_date, b.start_time, b.end_time
        FROM dbo.bookings b
        WHERE b.payment_status = 'paid'
          AND b.user_id IS NOT NULL
          AND b.booking_status NOT IN (N'Đã huỷ', N'Đã hủy', 'cancelled', N'Hết hạn')
          AND DATEADD(SECOND, DATEDIFF(SECOND, 0, b.start_time), CAST(b.booking_date AS DATETIME2))
              BETWEEN SYSDATETIME() AND DATEADD(HOUR, 24, SYSDATETIME())
      `);

      for (const b of bookingRows) {
        const res = await this.createNotification({
          userId: Number(b.user_id),
          notificationType: 'MATCH_REMINDER_24H',
          title: `⏰ Nhắc lịch ra sân trong 24h tới (${formatDbTime(b.start_time)})`,
          message: `Đơn ${b.booking_code} tại ${b.field_name || 'sân SPORTY'} (${formatDbDate(b.booking_date)} ${formatDbTime(b.start_time)}-${formatDbTime(b.end_time)}) sắp diễn ra. Đừng quên mang theo mã QR Check-in nhé!`,
          actionUrl: `/profile`,
          metadata: { booking_id: Number(b.id), booking_code: b.booking_code },
          dedupeKey: `REMIND_24H_BOOK_${b.id}`,
        }).catch(() => null);
        if (res?.created) bookingsReminded++;
      }
    } catch (err: any) {
      this.logger.warn(`[Reminder24h] Booking scan warning: ${err.message}`);
    }

    try {
      const tournRows = await executeQuery(`
        SELECT r.id, r.user_id, r.registration_code, r.team_name,
               t.id AS tournament_id, t.slug, t.title, t.event_start_at, t.branch_id
        FROM dbo.tournament_registrations r
        INNER JOIN dbo.tournaments t ON r.tournament_id = t.id
        WHERE r.status = 'CONFIRMED'
          AND r.user_id IS NOT NULL
          AND t.status NOT IN ('CANCELLED', 'COMPLETED', 'DRAFT')
          AND t.event_start_at BETWEEN SYSDATETIME() AND DATEADD(HOUR, 24, SYSDATETIME())
      `);

      for (const tr of tournRows) {
        const res = await this.createNotification({
          userId: Number(tr.user_id),
          notificationType: 'MATCH_REMINDER_24H',
          title: `🏆 Nhắc lịch thi đấu 24h: ${tr.title}`,
          message: `Đội ${tr.team_name} (Mã vé ${tr.registration_code}) sẽ thi đấu vào ${formatSqlDateTime(tr.event_start_at)} tại ${resolveBranchName(Number(tr.branch_id))}. Có mặt sớm 30 phút để check-in nhé!`,
          actionUrl: `/tournaments/${tr.slug}`,
          metadata: {
            tournament_id: Number(tr.tournament_id),
            registration_code: tr.registration_code,
          },
          dedupeKey: `REMIND_24H_TOURN_${tr.registration_code}`,
        }).catch(() => null);
        if (res?.created) tournamentsReminded++;
      }
    } catch (err: any) {
      this.logger.warn(`[Reminder24h] Tournament scan warning: ${err.message}`);
    }

    return { bookings_reminded: bookingsReminded, tournaments_reminded: tournamentsReminded };
  }

  /**
   * Trigger 5 helper: COURT_CREDIT_105 notification (khi giải bị hủy hoặc overbooked credited)
   */
  async notifyCourtCredit105(params: {
    userId: number;
    creditCode: string;
    creditAmount: number;
    tournamentTitle: string;
    registrationCode: string;
    reason?: 'CANCELLED' | 'OVERBOOKED';
  }) {
    if (!params.userId || Number(params.userId) <= 0) return;
    const reasonText =
      params.reason === 'OVERBOOKED'
        ? `giải "${params.tournamentTitle}" vừa đủ suất`
        : `giải "${params.tournamentTitle}" bị hủy`;
    await this.createNotification({
      userId: Number(params.userId),
      notificationType: 'COURT_CREDIT_105',
      title: `💳 Đã cấp Mã Tín Dụng Đặt Sân 105% (${params.creditCode})`,
      message: `Do ${reasonText}, SPORTY đã hoàn 105% (${Math.round(params.creditAmount).toLocaleString('vi-VN')}đ) thành mã tín dụng ${params.creditCode} (hiệu lực 90 ngày). Bạn có thể dùng đặt sân ngay trong Ví!`,
      actionUrl: `/fields?voucher=${encodeURIComponent(params.creditCode)}`,
      metadata: {
        credit_code: params.creditCode,
        credit_amount: params.creditAmount,
        registration_code: params.registrationCode,
      },
      dedupeKey: `CR105_${params.creditCode}`,
    }).catch((err) => {
      this.logger.warn(`[Notifications] COURT_CREDIT_105 warning: ${err.message}`);
    });
  }

  /**
   * Trigger 5 helper: LOYALTY_TIER_UP notification
   */
  async notifyLoyaltyTierUp(params: {
    userId: number;
    newTier: string;
    previousTier?: string;
    loyaltyPoints?: number;
  }) {
    if (!params.userId || Number(params.userId) <= 0) return;
    const tierLabelMap: Record<string, string> = {
      BRONZE: 'Đồng',
      SILVER: 'Bạc',
      GOLD: 'Vàng (VIP)',
      PRO: 'Pro (VIP)',
    };
    const tierCode = String(params.newTier || 'SILVER').toUpperCase();
    const label = tierLabelMap[tierCode] || tierCode;
    const vipNote =
      tierCode === 'GOLD' || tierCode === 'PRO'
        ? ' Bạn đã mở khóa Đặc quyền Đăng ký giải sớm 24h & Miễn phí mượn bóng/vợt tại quầy!'
        : '';

    await this.createNotification({
      userId: Number(params.userId),
      notificationType: 'LOYALTY_TIER_UP',
      title: `👑 Chúc mừng thăng hạng Thành viên ${label}!`,
      message: `Bạn vừa đạt ${Number(params.loyaltyPoints || 0).toLocaleString('vi-VN')} điểm tích lũy và thăng lên hạng ${label}.${vipNote}`,
      actionUrl: `/profile`,
      metadata: {
        new_tier: tierCode,
        previous_tier: params.previousTier || null,
        loyalty_points: params.loyaltyPoints ?? null,
      },
      dedupeKey: `TIER_UP_${params.userId}_${tierCode}`,
    }).catch((err) => {
      this.logger.warn(`[Notifications] LOYALTY_TIER_UP warning: ${err.message}`);
    });
  }

  /**
   * Admin: Xem nhật ký gửi thông báo / email dispatch logs
   */
  async listDispatchLogs(filters?: { limit?: number; type?: string; channel?: string }) {
    await this.ensureSchema();
    const limit = Math.min(200, Math.max(1, Number(filters?.limit || 50) || 50));
    const where: string[] = [];
    const params: Record<string, { type: sql.ISqlType; value: any }> = {
      limit: { type: sql.Int, value: limit },
    };

    if (filters?.type) {
      where.push('notification_type = @type');
      params.type = { type: sql.VarChar(40), value: String(filters.type).trim().toUpperCase() };
    }
    if (filters?.channel) {
      where.push('channel = @channel');
      params.channel = { type: sql.VarChar(30), value: String(filters.channel).trim().toUpperCase() };
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = await executeQuery(
      `
      SELECT TOP (@limit)
        id, user_id, recipient_email, channel, notification_type,
        subject, metadata_json, delivery_status, error_message, dedupe_key, created_at
      FROM dbo.notification_dispatch_logs
      ${whereSql}
      ORDER BY id DESC
      `,
      params,
    );

    return {
      success: true,
      count: rows.length,
      data: rows.map((r: any) => ({
        ...r,
        metadata: safeParseJson(r.metadata_json, null),
        created_at: formatSqlDateTime(r.created_at),
      })),
    };
  }
}
