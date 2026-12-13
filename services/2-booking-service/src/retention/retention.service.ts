import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  BadRequestException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import axios from 'axios';
import { ensurePhase4RetentionSchema, executeQuery, sql } from '../database/ormconfig';
import { IdentityLoyaltyClient, IdentityLoyaltyProfile } from '../common/identity-loyalty.client';
import { NotificationsService } from '../notifications/notifications.service';
import { PaymentEventConsumer } from '../messaging/payment-event.consumer';
import { CheckInsService } from '../check-ins/check-ins.service';
import { CatalogClientService } from '../bookings/catalog-client.service';
import {
  formatSqlDateTime,
  normalizeSportKey,
  parseStringList,
  resolveBranchName,
} from '../promotions/promotions.service';

export const CHALLENGE_TARGET_CHECKINS = 5;
export const CHALLENGE_BONUS_PERK_TEXT =
  '🥤 Quà Thử Thách 5/5: Miễn phí 1 chai nước thể thao cho buổi đặt tiếp theo';
export const VIP_EQUIPMENT_PERK_TEXT =
  '👑 Đặc quyền Hạng Vàng/Pro: Miễn phí mượn bóng/vợt tiêu chuẩn tại quầy';

@Injectable()
export class RetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RetentionService.name);
  private readonly paymentServiceUrl = (process.env.PAYMENT_SERVICE_URL || 'http://127.0.0.1:5003').replace(/\/+$/, '');
  private schemaReady = false;
  private schemaInitPromise: Promise<void> | null = null;
  private winbackTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly identityLoyaltyClient: IdentityLoyaltyClient,
    private readonly notificationsService: NotificationsService,
    private readonly paymentEventConsumer: PaymentEventConsumer,
    private readonly checkInsService: CheckInsService,
    private readonly catalogClient: CatalogClientService,
  ) {}

  async ensureSchema(): Promise<void> {
    if (this.schemaReady) return;
    if (this.schemaInitPromise) return this.schemaInitPromise;
    this.schemaInitPromise = (async () => {
      try {
        await ensurePhase4RetentionSchema();
        this.schemaReady = true;
      } catch (err: any) {
        this.logger.warn(`[RetentionSchema] Migration warning: ${err.message}`);
      } finally {
        this.schemaInitPromise = null;
      }
    })();
    return this.schemaInitPromise;
  }

  async onModuleInit() {
    await this.ensureSchema();

    // Đăng ký callback xử lý Loyalty + Referral sau khi Booking PAID (không tạo circular DI)
    this.paymentEventConsumer.registerBookingPaidHandler(async (info) => {
      await this.handleBookingPaidPostActions(info);
    });

    // Đăng ký callback xử lý Thử thách Check-in 5/5 sau khi quét QR thành công trên đơn PAID
    this.checkInsService.registerMonthlyChallengeEvaluator(async (userId) => {
      return this.evaluateMonthlyCheckInChallenge(userId);
    });

    // Chạy định kỳ Win-Back mỗi tuần 1 lần (7 ngày = 604,800,000ms < 2^31-1, an toàn với setInterval)
    this.winbackTimer = setInterval(() => {
      this.runDormantWinbackCycle({ dormantDays: 14 }).catch((err) => {
        this.logger.warn(`[WinBackTimer] Weekly cycle warning: ${err.message}`);
      });
    }, 7 * 24 * 60 * 60 * 1000);
    if (typeof this.winbackTimer.unref === 'function') {
      this.winbackTimer.unref();
    }
  }

  onModuleDestroy() {
    if (this.winbackTimer) {
      clearInterval(this.winbackTimer);
      this.winbackTimer = null;
    }
  }

  private async getServerYearMonth(): Promise<string> {
    const rows = await executeQuery(`SELECT CONVERT(VARCHAR(7), SYSDATETIME(), 120) AS ym`);
    return String(rows[0]?.ym || new Date().toISOString().slice(0, 7));
  }

  /**
   * Tạo mã voucher cá nhân 1-lượt (WB_*, REF_*, CHAL_*) tuân thủ tuyệt đối sàn giá 60% & bound_user_id.
   */
  private async issuePersonalPercentVoucher(params: {
    code: string;
    userId: number;
    description: string;
    discountPercent: number;
    validityDays: number;
    sportTypes?: string[] | null;
    bonusPerks?: string[] | null;
    maxDiscountAmount?: number | null;
  }): Promise<{ created: boolean; code: string }> {
    const cleanCode = String(params.code).trim().toUpperCase().slice(0, 50);
    const pct = Math.min(40, Math.max(1, Math.round(Number(params.discountPercent || 15))));
    const validityDays = Math.max(1, Math.round(Number(params.validityDays || 7)));
    const sportTypesJson =
      params.sportTypes && params.sportTypes.length > 0 ? JSON.stringify(params.sportTypes) : null;
    const bonusPerksJson =
      params.bonusPerks && params.bonusPerks.length > 0 ? JSON.stringify(params.bonusPerks) : null;

    const existing = await executeQuery(
      `SELECT TOP 1 id FROM dbo.promotions WHERE UPPER(code) = @code`,
      { code: { type: sql.NVarChar(50), value: cleanCode } },
    );
    if (existing.length > 0) {
      return { created: false, code: cleanCode };
    }

    await executeQuery(
      `
      INSERT INTO dbo.promotions (
        code, voucher_code, description, campaign_title,
        campaign_type, display_mode, discount_mode,
        discount_percentage, discount_percent, max_discount, max_discount_amount,
        min_order_amount, usage_limit, used_count, revenue_generated,
        sport_types_json, bonus_perks_json,
        start_date, end_date, start_at, end_at,
        price_floor_pct, allow_floor_override,
        bound_user_id, is_active, lifecycle_status, created_at, updated_at
      )
      VALUES (
        @code, @voucherCode, @desc, @title,
        'PROMOTION', 'LIVE', 'PERCENTAGE',
        @pct, @pct, @maxDisc, @maxDisc,
        0, 1, 0, 0,
        @sportTypesJson, @bonusPerksJson,
        CAST(SYSDATETIME() AS DATE), CAST(DATEADD(DAY, @days, SYSDATETIME()) AS DATE),
        SYSDATETIME(), DATEADD(DAY, @days, SYSDATETIME()),
        60.0, 0,
        @boundUserId, 1, 'ACTIVE', SYSDATETIME(), SYSDATETIME()
      )
      `,
      {
        code: { type: sql.NVarChar(50), value: cleanCode },
        voucherCode: { type: sql.VarChar(64), value: cleanCode },
        desc: { type: sql.NVarChar(255), value: params.description.slice(0, 255) },
        title: { type: sql.NVarChar(255), value: params.description.slice(0, 255) },
        pct: { type: sql.Int, value: pct },
        maxDisc: { type: sql.Decimal(18, 2), value: params.maxDiscountAmount ?? 100000 },
        sportTypesJson: { type: sql.NVarChar(500), value: sportTypesJson },
        bonusPerksJson: { type: sql.NVarChar(1000), value: bonusPerksJson },
        days: { type: sql.Int, value: validityDays },
        boundUserId: { type: sql.Int, value: Number(params.userId) },
      },
    );

    return { created: true, code: cleanCode };
  }

  // =========================================================================
  // 1. DORMANT USER WIN-BACK (>= 14 NGÀY + COOLDOWN 30 NGÀY + STRICT CONSENT)
  // =========================================================================

  async runDormantWinbackCycle(options?: {
    dormantDays?: number;
    dryRun?: boolean;
    targetUserIds?: number[];
  }) {
    await this.ensureSchema();
    const dormantDays = Math.max(1, Math.min(365, Math.round(Number(options?.dormantDays ?? 14) || 14)));
    const dryRun = Boolean(options?.dryRun);

    const dormantRows = await executeQuery(
      `
      SELECT
        user_id,
        MAX(booking_date) AS last_booking_date,
        COUNT(*) AS total_paid_bookings
      FROM dbo.bookings
      WHERE user_id IS NOT NULL
        AND user_id > 0
        AND (payment_status = 'paid' OR status = 'confirmed')
        AND booking_status NOT IN (N'Đã huỷ', N'Đã hủy', 'cancelled', N'Hết hạn')
      GROUP BY user_id
      HAVING MAX(booking_date) <= DATEADD(DAY, -@dormantDays, CAST(SYSDATETIME() AS DATE))
      ORDER BY MAX(booking_date) ASC
      `,
      { dormantDays: { type: sql.Int, value: dormantDays } },
    );

    const filterTargetSet =
      Array.isArray(options?.targetUserIds) && options!.targetUserIds.length > 0
        ? new Set(options!.targetUserIds.map((x) => Number(x)).filter((x) => Number.isSafeInteger(x) && x > 0))
        : null;

    const candidates = dormantRows.filter((r: any) =>
      filterTargetSet ? filterTargetSet.has(Number(r.user_id)) : true,
    );

    if (!candidates.length) {
      return {
        success: true,
        dormant_days: dormantDays,
        dry_run: dryRun,
        scanned_users: 0,
        eligible_users: 0,
        vouchers_issued: 0,
        skipped_cooldown_30d: 0,
        skipped_unsubscribed: 0,
        issued: [],
        message: `Không có khách hàng ngủ đông >= ${dormantDays} ngày nào cần gửi ưu đãi lúc này.`,
      };
    }

    const candidateUserIds = candidates.map((r: any) => Number(r.user_id));

    // Lấy thông tin hồ sơ + cài đặt email từ 1-identity-catalog-service
    const profiles = await this.identityLoyaltyClient.batchUserProfiles({
      user_ids: candidateUserIds,
      limit: Math.max(candidateUserIds.length, 200),
    });
    const profileMap = new Map<number, IdentityLoyaltyProfile>();
    for (const p of profiles) {
      profileMap.set(p.id, p);
    }

    // Kiểm tra consent hàng loạt với 4-ai-service
    const allEmails = profiles.map((p) => p.email).filter(Boolean) as string[];
    const allPhones = profiles.map((p) => p.phone).filter(Boolean) as string[];
    const aiConsent = await this.identityLoyaltyClient.checkAiMarketingConsent({
      emails: allEmails,
      phones: allPhones,
    });
    const unsubEmailSet = new Set(aiConsent.unsubscribed_emails);
    const unsubPhoneSet = new Set(aiConsent.unsubscribed_phones);

    // Lấy danh sách user đang trong 30-day anti-abuse cooldown (đã nhận WB_* trong 30 ngày qua)
    const cooldownRows = await executeQuery(`
      SELECT DISTINCT bound_user_id
      FROM dbo.promotions
      WHERE bound_user_id IS NOT NULL
        AND (UPPER(code) LIKE 'WB_%' OR UPPER(voucher_code) LIKE 'WB_%')
        AND created_at >= DATEADD(DAY, -30, SYSDATETIME())
    `);
    const cooldownUserSet = new Set(cooldownRows.map((r: any) => Number(r.bound_user_id)));

    let skippedCooldown = 0;
    let skippedUnsubscribed = 0;
    let eligibleUsers = 0;
    const issued: Array<{
      user_id: number;
      full_name: string | null;
      email: string | null;
      voucher_code: string;
      discount_percent: number;
      favorite_sport: string | null;
    }> = [];

    for (const row of candidates) {
      const uid = Number(row.user_id);
      const profile = profileMap.get(uid) || (await this.identityLoyaltyClient.getUserLoyaltyProfile(uid, { bypassCache: true }));

      // 1. Kiểm tra 30-day cooldown chống lạm dụng trước
      if (cooldownUserSet.has(uid)) {
        skippedCooldown++;
        continue;
      }

      // 2. Kiểm tra Strict Consent (Identity email_notifications_enabled = 1 AND AI Service check-consent)
      const emailLower = profile?.email ? profile.email.trim().toLowerCase() : null;
      const phoneClean = profile?.phone ? profile.phone.trim() : null;
      const isIdentityOptedOut = profile ? !profile.email_notifications_enabled : false;
      const isAiOptedOut = Boolean(
        (emailLower && unsubEmailSet.has(emailLower)) || (phoneClean && unsubPhoneSet.has(phoneClean)),
      );

      if (isIdentityOptedOut || isAiOptedOut) {
        skippedUnsubscribed++;
        if (!dryRun && emailLower) {
          await executeQuery(
            `
            INSERT INTO dbo.notification_dispatch_logs (
              user_id, recipient_email, channel, notification_type, subject,
              body_html, metadata_json, delivery_status, error_message, dedupe_key, created_at
            )
            VALUES (
              @userId, @email, 'EMAIL', 'VOUCHER_GRANTED', N'[Win-Back] Skipped Unsubscribed',
              NULL, @meta, 'SKIPPED_UNSUBSCRIBED', @err, @dedupeKey, SYSDATETIME()
            )
            `,
            {
              userId: { type: sql.Int, value: uid },
              email: { type: sql.NVarChar(150), value: emailLower },
              meta: { type: sql.NVarChar(sql.MAX), value: JSON.stringify({ source: 'DORMANT_WINBACK', dormantDays }) },
              err: {
                type: sql.NVarChar(500),
                value: isIdentityOptedOut
                  ? 'SKIPPED_UNSUBSCRIBED (Identity email_notifications_enabled=0)'
                  : 'SKIPPED_UNSUBSCRIBED (4-ai-service check-consent)',
              },
              dedupeKey: { type: sql.VarChar(120), value: `WB_SKIP_${uid}_${new Date().toISOString().slice(0, 10)}` },
            },
          ).catch(() => null);
        }
        continue;
      }

      eligibleUsers++;
      const rand4 = crypto.randomBytes(2).toString('hex').toUpperCase();
      const voucherCode = `WB_${uid}_${rand4}`;
      const favSports = profile?.favorite_sports_list || [];
      const primarySport = favSports.length > 0 ? favSports[0] : null;

      if (!dryRun) {
        await this.issuePersonalPercentVoucher({
          code: voucherCode,
          userId: uid,
          description: `Ưu đãi tái ngộ khách hàng thân thiết (-15%${primarySport ? `, môn ${primarySport}` : ''})`,
          discountPercent: 15,
          validityDays: 7,
          sportTypes: favSports.length > 0 ? favSports : null,
          maxDiscountAmount: 100000,
        });

        await this.notificationsService.enqueueNotificationJob('WINBACK_NOTIFY', {
          userId: uid,
          voucherCode,
          discountPercent: 15,
          dormantDays,
          favoriteSport: primarySport,
          fullName: profile?.full_name || profile?.username || 'Khách hàng SPORTY',
          recipientEmail: emailLower,
          recipientPhone: phoneClean,
          emailNotificationsEnabled: true,
        });
      }

      issued.push({
        user_id: uid,
        full_name: profile?.full_name || profile?.username || null,
        email: emailLower,
        voucher_code: voucherCode,
        discount_percent: 15,
        favorite_sport: primarySport,
      });
    }

    return {
      success: true,
      dormant_days: dormantDays,
      dry_run: dryRun,
      scanned_users: candidates.length,
      eligible_users: eligibleUsers,
      vouchers_issued: dryRun ? 0 : issued.length,
      skipped_cooldown_30d: skippedCooldown,
      skipped_unsubscribed: skippedUnsubscribed,
      issued,
      message: dryRun
        ? `[Dry-Run] Quét ${candidates.length} khách ngủ đông >= ${dormantDays} ngày: ${eligibleUsers} đủ điều kiện, ${skippedCooldown} đang cooldown 30 ngày, ${skippedUnsubscribed} đã hủy đăng ký.`
        : `Đã phát hành ${issued.length} voucher Win-Back (-15%, 7 ngày) cho khách ngủ đông >= ${dormantDays} ngày (bỏ qua ${skippedCooldown} cooldown 30 ngày, ${skippedUnsubscribed} unsubscribed).`,
    };
  }

  // =========================================================================
  // 2. MONTHLY CHECK-IN 5/5 CHALLENGE & PERSONAL WALLET (GET /api/wallet/me)
  // =========================================================================

  async getMonthlyChallengeProgress(userId: number, yearMonthOverride?: string) {
    await this.ensureSchema();
    const uid = Number(userId);
    const yearMonth =
      yearMonthOverride && /^\d{4}-\d{2}$/.test(yearMonthOverride.trim())
        ? yearMonthOverride.trim()
        : await this.getServerYearMonth();

    const [countRows, claimRows] = await Promise.all([
      executeQuery(
        `
        SELECT COUNT(DISTINCT b.id) AS completed_checkins
        FROM dbo.check_ins c
        INNER JOIN dbo.bookings b ON c.booking_id = b.id
        WHERE b.user_id = @userId
          AND b.payment_status = 'paid'
          AND (c.status = 'checked_in' OR ISNULL(c.is_used, 0) = 1)
          AND CONVERT(VARCHAR(7), COALESCE(c.checkin_time, c.used_at, CAST(b.booking_date AS DATETIME2)), 120) = @ym
        `,
        {
          userId: { type: sql.Int, value: uid },
          ym: { type: sql.VarChar(7), value: yearMonth },
        },
      ),
      executeQuery(
        `
        SELECT TOP 1 *
        FROM dbo.monthly_challenge_claims
        WHERE user_id = @userId AND year_month = @ym
        `,
        {
          userId: { type: sql.Int, value: uid },
          ym: { type: sql.VarChar(7), value: yearMonth },
        },
      ),
    ]);

    const completedCheckins = Number(countRows[0]?.completed_checkins || 0);
    const claim = claimRows[0] || null;
    const isCompleted = completedCheckins >= CHALLENGE_TARGET_CHECKINS || Boolean(claim);

    return {
      user_id: uid,
      year_month: yearMonth,
      completed_checkins: completedCheckins,
      target_checkins: CHALLENGE_TARGET_CHECKINS,
      remaining_checkins: Math.max(0, CHALLENGE_TARGET_CHECKINS - completedCheckins),
      progress_pct: Math.min(100, Math.round((completedCheckins / CHALLENGE_TARGET_CHECKINS) * 100)),
      is_completed: isCompleted,
      claimed: Boolean(claim),
      reward_voucher_code: claim?.reward_voucher_code || null,
      bonus_perk_text: claim?.bonus_perk_text || (isCompleted ? CHALLENGE_BONUS_PERK_TEXT : null),
      claimed_at: claim ? formatSqlDateTime(claim.claimed_at) : null,
    };
  }

  /**
   * Hook được gọi ngay từ CheckInsService.scanCheckIn() sau khi điểm danh QR thành công trên đơn PAID.
   * Khi đạt >= 5 buổi trong tháng hiện tại (YYYY-MM) và chưa nhận thưởng -> cấp CHAL_{YYYYMM}_{userId} nguyên tử 1 lần duy nhất!
   */
  async evaluateMonthlyCheckInChallenge(userId: number): Promise<{
    challenge_completed: boolean;
    newly_completed: boolean;
    year_month: string;
    monthly_checkins: number;
    target_checkins: number;
    reward_voucher_code: string | null;
    bonus_perk_text: string | null;
  }> {
    await this.ensureSchema();
    const uid = Number(userId);
    const progress = await this.getMonthlyChallengeProgress(uid);

    if (progress.completed_checkins < CHALLENGE_TARGET_CHECKINS) {
      return {
        challenge_completed: false,
        newly_completed: false,
        year_month: progress.year_month,
        monthly_checkins: progress.completed_checkins,
        target_checkins: CHALLENGE_TARGET_CHECKINS,
        reward_voucher_code: null,
        bonus_perk_text: null,
      };
    }

    if (progress.claimed) {
      return {
        challenge_completed: true,
        newly_completed: false,
        year_month: progress.year_month,
        monthly_checkins: progress.completed_checkins,
        target_checkins: CHALLENGE_TARGET_CHECKINS,
        reward_voucher_code: progress.reward_voucher_code,
        bonus_perk_text: progress.bonus_perk_text,
      };
    }

    const ymCompact = progress.year_month.replace('-', '');
    const rewardCode = `CHAL_${ymCompact}_${uid}`;

    try {
      await executeQuery(
        `
        INSERT INTO dbo.monthly_challenge_claims (
          user_id, year_month, completed_checkins, reward_voucher_code, bonus_perk_text, claimed_at
        )
        VALUES (@userId, @ym, @cnt, @code, @perk, SYSDATETIME())
        `,
        {
          userId: { type: sql.Int, value: uid },
          ym: { type: sql.VarChar(7), value: progress.year_month },
          cnt: { type: sql.Int, value: progress.completed_checkins },
          code: { type: sql.VarChar(50), value: rewardCode },
          perk: { type: sql.NVarChar(300), value: CHALLENGE_BONUS_PERK_TEXT },
        },
      );
    } catch (err: any) {
      const errNumber = Number(err?.number ?? err?.originalError?.info?.number ?? 0);
      if (errNumber === 2601 || errNumber === 2627 || String(err?.message || '').includes('UQ_monthly_challenge')) {
        const latest = await this.getMonthlyChallengeProgress(uid, progress.year_month);
        return {
          challenge_completed: true,
          newly_completed: false,
          year_month: latest.year_month,
          monthly_checkins: latest.completed_checkins,
          target_checkins: CHALLENGE_TARGET_CHECKINS,
          reward_voucher_code: latest.reward_voucher_code,
          bonus_perk_text: latest.bonus_perk_text,
        };
      }
      throw err;
    }

    // Cấp mã voucher cá nhân CHAL_{YYYYMM}_{userId} (-15%, 1 lượt, 30 ngày, kèm quà nước thể thao)
    await this.issuePersonalPercentVoucher({
      code: rewardCode,
      userId: uid,
      description: `Phần thưởng Thử thách Check-in 5/5 tháng ${progress.year_month} (-15% + Miễn phí 1 chai nước thể thao)`,
      discountPercent: 15,
      validityDays: 30,
      bonusPerks: [CHALLENGE_BONUS_PERK_TEXT],
      maxDiscountAmount: 100000,
    });

    // Phát thông báo real-time CHALLENGE_COMPLETED
    await this.notificationsService.createNotification({
      userId: uid,
      notificationType: 'CHALLENGE_COMPLETED',
      title: `🔥 Chúc mừng hoàn thành Thử thách Check-in 5/5 tháng ${progress.year_month}!`,
      message: `Bạn đã check-in đủ 5 buổi trong tháng! Nhận ngay mã cá nhân ${rewardCode} (-15%) kèm quà: ${CHALLENGE_BONUS_PERK_TEXT}.`,
      actionUrl: `/fields?voucher=${encodeURIComponent(rewardCode)}`,
      metadata: {
        year_month: progress.year_month,
        completed_checkins: progress.completed_checkins,
        reward_voucher_code: rewardCode,
        bonus_perk_text: CHALLENGE_BONUS_PERK_TEXT,
      },
      dedupeKey: `CHAL_5_${progress.year_month}_${uid}`,
    });

    return {
      challenge_completed: true,
      newly_completed: true,
      year_month: progress.year_month,
      monthly_checkins: progress.completed_checkins,
      target_checkins: CHALLENGE_TARGET_CHECKINS,
      reward_voucher_code: rewardCode,
      bonus_perk_text: CHALLENGE_BONUS_PERK_TEXT,
    };
  }

  private async buildWalletVietQR(params: {
    registrationCode: string;
    tournamentId: number;
    amount: number;
    expiresAt: string | null;
    customerName?: string;
  }) {
    const cleanCode = String(params.registrationCode).trim().toUpperCase();
    try {
      const res = await axios.post(
        `${this.paymentServiceUrl}/api/payment/tournament-vietqr`,
        {
          registrationCode: cleanCode,
          tournamentId: params.tournamentId,
          amount: Math.round(params.amount),
          description: cleanCode,
          expiresAt: params.expiresAt,
          customerName: params.customerName,
        },
        { timeout: 2500 },
      );
      if (res.data && res.data.success !== false) {
        return {
          ...res.data,
          qrUrl: res.data.qrUrl || res.data.qrImageUrl || null,
          qrImageUrl: res.data.qrImageUrl || res.data.qrUrl || null,
          transferContent: res.data.transferContent || cleanCode,
          amount: Number(res.data.amount ?? params.amount),
          expiresAt: res.data.expiresAt || params.expiresAt,
        };
      }
    } catch {
      // fallback
    }
    const bankCode = process.env.BANK_CODE || process.env.SEPAY_BANK_CODE || 'MB';
    const accountNumber = process.env.BANK_ACCOUNT_NO || process.env.SEPAY_ACCOUNT_NO || '270320057979';
    const accountName = process.env.BANK_ACCOUNT_NAME || process.env.SEPAY_ACCOUNT_NAME || 'SPORTY SPORTS';
    const amt = Math.round(params.amount);
    const qrUrl = `https://qr.sepay.vn/img?acc=${encodeURIComponent(accountNumber)}&bank=${encodeURIComponent(bankCode)}&amount=${amt}&des=${encodeURIComponent(cleanCode)}`;
    return {
      success: true,
      fallback: true,
      qrUrl,
      qrImageUrl: qrUrl,
      bankCode,
      accountNumber,
      accountName,
      amount: amt,
      transferContent: cleanCode,
      registrationCode: cleanCode,
      expiresAt: params.expiresAt,
    };
  }

  /**
   * GET /api/wallet/me (JWT)
   */
  async getPersonalWallet(userId: number) {
    await this.ensureSchema();
    const uid = Number(userId);
    const profile = await this.identityLoyaltyClient.getUserLoyaltyProfile(uid);
    const userPhone = profile?.phone ? String(profile.phone).trim() : null;

    const [tournRows, creditRows, personalVoucherRows, monthlyChallenge, referralSummary] = await Promise.all([
      executeQuery(
        `
        SELECT
          r.*,
          t.slug AS tournament_slug,
          t.title AS tournament_title,
          t.sport_type AS tournament_sport,
          t.branch_id AS tournament_branch_id,
          t.event_start_at AS tournament_event_start_at,
          t.event_end_at AS tournament_event_end_at,
          t.banner_wide_url AS tournament_banner_url,
          t.status AS tournament_status,
          CASE
            WHEN r.status = 'PENDING_PAYMENT' AND r.hold_expires_at IS NOT NULL THEN
              CASE WHEN DATEDIFF(SECOND, SYSDATETIME(), r.hold_expires_at) > 0
                   THEN DATEDIFF(SECOND, SYSDATETIME(), r.hold_expires_at)
                   ELSE 0
              END
            ELSE 0
          END AS remaining_hold_seconds
        FROM dbo.tournament_registrations r
        INNER JOIN dbo.tournaments t ON r.tournament_id = t.id
        WHERE r.user_id = @userId
           OR (@phone IS NOT NULL AND r.contact_phone = @phone)
        ORDER BY r.created_at DESC, r.id DESC
        `,
        {
          userId: { type: sql.Int, value: uid },
          phone: { type: sql.VarChar(20), value: userPhone },
        },
      ),
      executeQuery(
        `
        SELECT
          id, code, voucher_code, description, fixed_discount_amount,
          usage_limit, ISNULL(used_count, 0) AS used_count,
          start_at, end_at, bound_user_id, bound_phone, source_registration_code,
          is_active, lifecycle_status, created_at
        FROM dbo.promotions
        WHERE ISNULL(discount_mode, 'PERCENTAGE') = 'COURT_CREDIT'
          AND is_active = 1
          AND ISNULL(lifecycle_status, 'ACTIVE') = 'ACTIVE'
          AND (usage_limit IS NULL OR usage_limit <= 0 OR ISNULL(used_count, 0) < usage_limit)
          AND (end_at IS NULL OR end_at >= SYSDATETIME())
          AND (
            bound_user_id = @userId
            OR (@phone IS NOT NULL AND bound_phone = @phone)
          )
        ORDER BY end_at ASC, id DESC
        `,
        {
          userId: { type: sql.Int, value: uid },
          phone: { type: sql.VarChar(20), value: userPhone },
        },
      ),
      executeQuery(
        `
        SELECT
          id, code, voucher_code, description, campaign_title,
          ISNULL(discount_percent, discount_percentage) AS discount_percent,
          ISNULL(max_discount_amount, max_discount) AS max_discount_amount,
          sport_types_json, bonus_perks_json,
          usage_limit, ISNULL(used_count, 0) AS used_count,
          start_at, end_at, is_active, lifecycle_status, created_at
        FROM dbo.promotions
        WHERE bound_user_id = @userId
          AND ISNULL(discount_mode, 'PERCENTAGE') <> 'COURT_CREDIT'
          AND is_active = 1
          AND ISNULL(lifecycle_status, 'ACTIVE') = 'ACTIVE'
          AND (usage_limit IS NULL OR usage_limit <= 0 OR ISNULL(used_count, 0) < usage_limit)
          AND (end_at IS NULL OR end_at >= SYSDATETIME())
        ORDER BY created_at DESC, id DESC
        `,
        { userId: { type: sql.Int, value: uid } },
      ),
      this.getMonthlyChallengeProgress(uid),
      this.getMyReferrals(uid, profile?.referral_code || null),
    ]);

    const tournaments = await Promise.all(
      tournRows.map(async (r: any) => {
        const status = String(r.status || 'PENDING_PAYMENT').toUpperCase();
        const paymentStatus = String(r.payment_status || 'UNPAID').toUpperCase();
        const remainingHoldSeconds = Number(r.remaining_hold_seconds || 0);
        const holdExpiresAt = formatSqlDateTime(r.hold_expires_at);
        const entryFeeCharged = Number(r.entry_fee_charged || 0);

        let qrPayment: any = null;
        if (status === 'PENDING_PAYMENT' && remainingHoldSeconds > 0 && entryFeeCharged > 0) {
          qrPayment = await this.buildWalletVietQR({
            registrationCode: r.registration_code,
            tournamentId: Number(r.tournament_id),
            amount: entryFeeCharged,
            expiresAt: holdExpiresAt,
            customerName: r.captain_name,
          });
        }

        const checkinTicket =
          status === 'CONFIRMED'
            ? {
                registration_code: r.registration_code,
                tournament_id: Number(r.tournament_id),
                tournament_slug: r.tournament_slug,
                tournament_title: r.tournament_title,
                sport_type: r.tournament_sport,
                branch_name: resolveBranchName(Number(r.tournament_branch_id)),
                event_start_at: formatSqlDateTime(r.tournament_event_start_at),
                team_name: r.team_name,
                captain_name: r.captain_name,
                qr_ticket_payload: `SPORTY_TEAM:${r.registration_code}:${r.tournament_slug}`,
              }
            : null;

        return {
          id: Number(r.id),
          registration_id: Number(r.id),
          registration_code: r.registration_code,
          registrationCode: r.registration_code,
          tournament_id: Number(r.tournament_id),
          tournament_slug: r.tournament_slug,
          tournament_title: r.tournament_title,
          sport_type: r.tournament_sport,
          branch_id: Number(r.tournament_branch_id),
          branch_name: resolveBranchName(Number(r.tournament_branch_id)),
          event_start_at: formatSqlDateTime(r.tournament_event_start_at),
          event_end_at: formatSqlDateTime(r.tournament_event_end_at),
          banner_wide_url: r.tournament_banner_url || null,
          tournament_status: r.tournament_status,
          team_name: r.team_name,
          captain_name: r.captain_name,
          status,
          payment_status: paymentStatus,
          entry_fee_charged: entryFeeCharged,
          hold_expires_at: holdExpiresAt,
          remaining_hold_seconds: remainingHoldSeconds,
          issued_credit_code: r.issued_credit_code || null,
          qr_payment: qrPayment,
          qrPayment,
          checkin_ticket: checkinTicket,
          checkinTicket,
          created_at: formatSqlDateTime(r.created_at),
        };
      }),
    );

    const courtCredits = creditRows.map((c: any) => ({
      id: Number(c.id),
      code: c.code,
      voucher_code: c.voucher_code || c.code,
      description: c.description,
      credit_amount: Number(c.fixed_discount_amount || 0),
      fixed_discount_amount: Number(c.fixed_discount_amount || 0),
      source_registration_code: c.source_registration_code || null,
      start_at: formatSqlDateTime(c.start_at),
      end_at: formatSqlDateTime(c.end_at),
      expires_at: formatSqlDateTime(c.end_at),
      apply_url: `/fields?voucher=${encodeURIComponent(c.code)}`,
      created_at: formatSqlDateTime(c.created_at),
    }));

    const personalVouchers = personalVoucherRows.map((v: any) => {
      const code = String(v.voucher_code || v.code).toUpperCase();
      let sourceType = 'PERSONAL';
      if (code.startsWith('WB_')) sourceType = 'WINBACK';
      else if (code.startsWith('REF_')) sourceType = 'REFERRAL';
      else if (code.startsWith('CHAL_')) sourceType = 'CHALLENGE';
      return {
        id: Number(v.id),
        code,
        voucher_code: code,
        source_type: sourceType,
        title: v.campaign_title || v.description || code,
        description: v.description || v.campaign_title || '',
        discount_percent: Number(v.discount_percent || 0),
        max_discount_amount: v.max_discount_amount !== null ? Number(v.max_discount_amount) : null,
        sport_types: parseStringList(v.sport_types_json),
        bonus_perks: parseStringList(v.bonus_perks_json),
        usage_limit: v.usage_limit !== null ? Number(v.usage_limit) : 1,
        used_count: Number(v.used_count || 0),
        start_at: formatSqlDateTime(v.start_at),
        end_at: formatSqlDateTime(v.end_at),
        expires_at: formatSqlDateTime(v.end_at),
        apply_url: `/fields?voucher=${encodeURIComponent(code)}`,
        created_at: formatSqlDateTime(v.created_at),
      };
    });

    const totalCourtCreditBalance = courtCredits.reduce((sum, c) => sum + c.credit_amount, 0);

    return {
      success: true,
      user_id: uid,
      loyalty: profile
        ? {
            loyalty_points: profile.loyalty_points,
            loyalty_tier: profile.loyalty_tier,
            referral_code: profile.referral_code,
            favorite_sports: profile.favorite_sports,
            favorite_sports_list: profile.favorite_sports_list,
            preferred_branch_id: profile.preferred_branch_id,
            email_notifications_enabled: profile.email_notifications_enabled,
          }
        : null,
      tournaments,
      registered_tournaments: tournaments,
      court_credits: courtCredits,
      courtCredits,
      total_court_credit_balance: totalCourtCreditBalance,
      personal_vouchers: personalVouchers,
      personalVouchers,
      monthly_challenge: monthlyChallenge,
      monthlyChallenge,
      referrals: referralSummary,
      referral_summary: referralSummary,
    };
  }

  // =========================================================================
  // 3. COMMUNITY LEADERBOARD (GET /api/leaderboard, PUBLIC + OPTIONAL JWT)
  // =========================================================================

  async getCommunityLeaderboard(options?: {
    sport?: string;
    month?: string;
    limit?: number;
    callerUserId?: number | null;
  }) {
    await this.ensureSchema();
    const limit = Math.min(50, Math.max(1, Number(options?.limit || 10) || 10));
    const yearMonth =
      options?.month && /^\d{4}-\d{2}$/.test(options.month.trim())
        ? options.month.trim()
        : await this.getServerYearMonth();
    const filterSport = options?.sport ? String(options.sport).trim() : '';
    const filterSportKey = filterSport ? normalizeSportKey(filterSport) : '';

    // Chạy song song: truy vấn top_active_month (sporty_booking_db) + Identity leaderboard + my_challenge
    const [activeBookingRows, fieldsList, identityLb, myChallenge] = await Promise.all([
      executeQuery(
        `
        SELECT
          b.user_id,
          b.field_id,
          b.field_name,
          b.customer_name,
          CASE WHEN c.id IS NOT NULL AND (c.status = 'checked_in' OR ISNULL(c.is_used, 0) = 1) THEN 1 ELSE 0 END AS is_checked_in
        FROM dbo.bookings b WITH (NOLOCK)
        LEFT JOIN dbo.check_ins c WITH (NOLOCK) ON c.booking_id = b.id
        WHERE b.user_id IS NOT NULL
          AND b.user_id > 0
          AND (b.payment_status = 'paid' OR b.status = 'confirmed')
          AND b.booking_status NOT IN (N'Đã huỷ', N'Đã hủy', 'cancelled', N'Hết hạn')
          AND CONVERT(VARCHAR(7), CAST(b.booking_date AS DATETIME2), 120) = @ym
        `,
        { ym: { type: sql.VarChar(7), value: yearMonth } },
      ),
      filterSportKey && filterSportKey !== 'all' ? this.catalogClient.getAllFields() : Promise.resolve([]),
      this.identityLoyaltyClient.getPublicIdentityLeaderboard({
        sport: filterSport && filterSportKey !== 'all' ? filterSport : undefined,
        limit,
      }),
      options?.callerUserId && Number(options.callerUserId) > 0
        ? this.getMonthlyChallengeProgress(Number(options.callerUserId), yearMonth)
        : Promise.resolve(null),
    ]);

    const fieldSportMap = new Map<number, string>();
    for (const f of fieldsList) {
      fieldSportMap.set(Number(f.id), normalizeSportKey(f.type || f.name));
    }

    // Tổng hợp số buổi hoạt động theo user_id (lọc theo bộ môn nếu có)
    const userStatsMap = new Map<
      number,
      { user_id: number; bookings_count: number; checked_in_count: number; fallback_name: string | null }
    >();
    for (const row of activeBookingRows) {
      if (filterSportKey && filterSportKey !== 'all') {
        const fSport = fieldSportMap.get(Number(row.field_id)) || normalizeSportKey(row.field_name);
        if (fSport && fSport !== filterSportKey) {
          continue;
        }
      }
      const uid = Number(row.user_id);
      const cur = userStatsMap.get(uid) || {
        user_id: uid,
        bookings_count: 0,
        checked_in_count: 0,
        fallback_name: row.customer_name || null,
      };
      cur.bookings_count += 1;
      if (row.is_checked_in) cur.checked_in_count += 1;
      if (!cur.fallback_name && row.customer_name) cur.fallback_name = row.customer_name;
      userStatsMap.set(uid, cur);
    }

    const sortedStats = Array.from(userStatsMap.values())
      .sort((a, b) => {
        if (b.checked_in_count !== a.checked_in_count) return b.checked_in_count - a.checked_in_count;
        if (b.bookings_count !== a.bookings_count) return b.bookings_count - a.bookings_count;
        return a.user_id - b.user_id;
      })
      .slice(0, limit);

    const topUserIds = sortedStats.map((s) => s.user_id);
    const profiles =
      topUserIds.length > 0
        ? await this.identityLoyaltyClient.batchUserProfiles({ user_ids: topUserIds, limit: topUserIds.length })
        : [];
    const profMap = new Map<number, IdentityLoyaltyProfile>();
    for (const p of profiles) {
      profMap.set(p.id, p);
    }

    // TUYỆT ĐỐI ZERO PII (không phone/email)
    const topActiveMonth = sortedStats.map((s, idx) => {
      const p = profMap.get(s.user_id);
      return {
        rank: idx + 1,
        id: s.user_id,
        user_id: s.user_id,
        full_name: p?.full_name || s.fallback_name || `Thành viên #${s.user_id}`,
        username: p?.username || null,
        avatar: p?.avatar || null,
        favorite_sports: p?.favorite_sports || null,
        loyalty_tier: p?.loyalty_tier || 'BRONZE',
        bookings_count: s.bookings_count,
        checked_in_count: s.checked_in_count,
        activity_score: s.checked_in_count * 2 + s.bookings_count,
      };
    });

    return {
      success: true,
      month: yearMonth,
      sport: filterSport || 'all',
      limit,
      top_active_month: topActiveMonth,
      topActiveMonth,
      top_elo: identityLb.top_elo,
      topElo: identityLb.top_elo,
      top_fair_play: identityLb.top_fair_play,
      topFairPlay: identityLb.top_fair_play,
      my_challenge: myChallenge,
      myChallenge,
    };
  }

  // =========================================================================
  // 4. REFERRAL ANTI-FRAUD (REGISTERED -> QUALIFIED_REWARDED ON 1ST PAID ORDER)
  // =========================================================================

  /**
   * POST /api/internal/referrals/register (x-internal-secret)
   * Ghi nhận quan hệ giới thiệu ở trạng thái REGISTERED — TUYỆT ĐỐI KHÔNG CẤP VOUCHER KHI MỚI ĐĂNG KÝ!
   */
  async registerReferral(body: {
    referrer_user_id?: number;
    referrerUserId?: number;
    referred_user_id?: number;
    referredUserId?: number;
    referral_code?: string;
    referralCode?: string;
  }) {
    await this.ensureSchema();
    const referrerId = Number(body?.referrer_user_id ?? body?.referrerUserId);
    const referredId = Number(body?.referred_user_id ?? body?.referredUserId);
    const referralCode = String(body?.referral_code ?? body?.referralCode ?? '').trim().toUpperCase().slice(0, 40);

    if (!Number.isSafeInteger(referrerId) || referrerId <= 0 || !Number.isSafeInteger(referredId) || referredId <= 0) {
      throw new BadRequestException('referrer_user_id và referred_user_id phải là số nguyên dương hợp lệ!');
    }
    if (referrerId === referredId) {
      throw new BadRequestException('Không thể tự giới thiệu chính mình!');
    }
    if (!referralCode) {
      throw new BadRequestException('Thiếu referral_code!');
    }

    try {
      const inserted = await executeQuery(
        `
        INSERT INTO dbo.referral_conversions (
          referrer_user_id, referred_user_id, referral_code, status, created_at
        )
        OUTPUT INSERTED.*
        VALUES (@referrerId, @referredId, @code, 'REGISTERED', SYSDATETIME())
        `,
        {
          referrerId: { type: sql.Int, value: referrerId },
          referredId: { type: sql.Int, value: referredId },
          code: { type: sql.VarChar(40), value: referralCode },
        },
      );
      return {
        success: true,
        registered: true,
        already_registered: false,
        vouchers_issued: 0,
        conversion: inserted[0],
        message: 'Đã ghi nhận giới thiệu (REGISTERED). Voucher thưởng đôi sẽ tự động kích hoạt khi người được mời thanh toán đơn đầu tiên > 0đ!',
      };
    } catch (err: any) {
      const errNumber = Number(err?.number ?? err?.originalError?.info?.number ?? 0);
      if (errNumber === 2601 || errNumber === 2627 || String(err?.message || '').includes('UQ_referral_referred_user')) {
        const existing = await executeQuery(
          `SELECT TOP 1 * FROM dbo.referral_conversions WHERE referred_user_id = @referredId`,
          { referredId: { type: sql.Int, value: referredId } },
        );
        return {
          success: true,
          registered: false,
          already_registered: true,
          vouchers_issued: 0,
          conversion: existing[0] || null,
        };
      }
      throw err;
    }
  }

  /**
   * GET /api/referrals/me (JWT)
   */
  async getMyReferrals(userId: number, knownReferralCode?: string | null) {
    await this.ensureSchema();
    const uid = Number(userId);
    let myCode = knownReferralCode || null;
    if (!myCode) {
      const profile = await this.identityLoyaltyClient.getUserLoyaltyProfile(uid);
      myCode = profile?.referral_code || null;
    }

    const [rows, myVouchers] = await Promise.all([
      executeQuery(
        `
        SELECT *
        FROM dbo.referral_conversions
        WHERE referrer_user_id = @userId
        ORDER BY created_at DESC, id DESC
        `,
        { userId: { type: sql.Int, value: uid } },
      ),
      executeQuery(
        `
        SELECT code, description, ISNULL(discount_percent, discount_percentage) AS discount_percent,
               used_count, usage_limit, end_at, is_active, lifecycle_status
        FROM dbo.promotions
        WHERE bound_user_id = @userId
          AND UPPER(code) LIKE 'REF_%'
        ORDER BY created_at DESC, id DESC
        `,
        { userId: { type: sql.Int, value: uid } },
      ),
    ]);

    const referredIds = rows.map((r: any) => Number(r.referred_user_id)).filter(Boolean);
    const profiles =
      referredIds.length > 0
        ? await this.identityLoyaltyClient.batchUserProfiles({ user_ids: referredIds, limit: referredIds.length })
        : [];
    const pMap = new Map<number, IdentityLoyaltyProfile>();
    for (const p of profiles) pMap.set(p.id, p);

    const conversions = rows.map((r: any) => {
      const rp = pMap.get(Number(r.referred_user_id));
      return {
        id: Number(r.id),
        referred_user_id: Number(r.referred_user_id),
        referred_name: rp?.full_name || rp?.username || `Người chơi #${r.referred_user_id}`,
        referral_code: r.referral_code,
        status: r.status,
        qualifying_type: r.qualifying_type || null,
        qualifying_order_id: r.qualifying_order_id ? Number(r.qualifying_order_id) : null,
        referrer_voucher_code: r.referrer_voucher_code || null,
        created_at: formatSqlDateTime(r.created_at),
        rewarded_at: formatSqlDateTime(r.rewarded_at),
      };
    });

    const qualifiedCount = conversions.filter((c) => c.status === 'QUALIFIED_REWARDED').length;
    const pendingCount = conversions.filter((c) => c.status === 'REGISTERED').length;

    return {
      success: true,
      user_id: uid,
      referral_code: myCode,
      referralCode: myCode,
      total_referred: conversions.length,
      qualified_count: qualifiedCount,
      pending_count: pendingCount,
      total_bonus_points: qualifiedCount * 100,
      conversions,
      vouchers: myVouchers.map((v: any) => ({
        code: v.code,
        description: v.description,
        discount_percent: Number(v.discount_percent || 15),
        used: Number(v.used_count || 0) >= Number(v.usage_limit || 1),
        end_at: formatSqlDateTime(v.end_at),
        is_active: Boolean(v.is_active),
        lifecycle_status: v.lifecycle_status,
      })),
    };
  }

  /**
   * Kích hoạt thưởng đôi Referral CHỈ KHI người được mời hoàn tất đơn thanh toán ĐẦU TIÊN (paidAmount > 0).
   * Atomic conditional UPDATE `WHERE referred_user_id = @uid AND status = 'REGISTERED'` đảm bảo đơn thứ 2 trở đi KHÔNG thưởng lặp!
   */
  async qualifyReferralOnFirstPaidOrder(
    userId: number,
    qualifyingType: 'BOOKING' | 'TOURNAMENT',
    orderId: number,
    paidAmount: number,
  ): Promise<{ qualified: boolean; conversion_id?: number; referrer_voucher_code?: string; referred_voucher_code?: string }> {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid <= 0 || !(Number(paidAmount) > 0)) {
      return { qualified: false };
    }

    await this.ensureSchema();

    const updated = await executeQuery(
      `
      UPDATE dbo.referral_conversions
      SET status = 'QUALIFIED_REWARDED',
          qualifying_type = @qType,
          qualifying_order_id = @qOrderId,
          rewarded_at = SYSDATETIME()
      OUTPUT INSERTED.id, INSERTED.referrer_user_id, INSERTED.referred_user_id, INSERTED.referral_code
      WHERE referred_user_id = @uid
        AND status = 'REGISTERED'
      `,
      {
        uid: { type: sql.Int, value: uid },
        qType: { type: sql.VarChar(30), value: qualifyingType },
        qOrderId: { type: sql.Int, value: Number(orderId) },
      },
    );

    if (updated.length !== 1) {
      return { qualified: false };
    }

    const conv = updated[0];
    const convId = Number(conv.id);
    const referrerId = Number(conv.referrer_user_id);
    const referredId = Number(conv.referred_user_id);
    const referrerVoucherCode = `REF_R_${convId}`;
    const referredVoucherCode = `REF_N_${convId}`;

    // 1. Cấp 2 voucher cá nhân (-15%, 1 lượt, 14 ngày, gắn đúng bound_user_id)
    await Promise.all([
      this.issuePersonalPercentVoucher({
        code: referrerVoucherCode,
        userId: referrerId,
        description: `Quà thưởng giới thiệu đồng đội (-15%, hiệu lực 14 ngày)`,
        discountPercent: 15,
        validityDays: 14,
        maxDiscountAmount: 100000,
      }),
      this.issuePersonalPercentVoucher({
        code: referredVoucherCode,
        userId: referredId,
        description: `Quà chào mừng qua mã giới thiệu (-15%, hiệu lực 14 ngày)`,
        discountPercent: 15,
        validityDays: 14,
        maxDiscountAmount: 100000,
      }),
    ]);

    await executeQuery(
      `
      UPDATE dbo.referral_conversions
      SET referrer_voucher_code = @refR,
          referred_voucher_code = @refN
      WHERE id = @id
      `,
      {
        id: { type: sql.Int, value: convId },
        refR: { type: sql.VarChar(50), value: referrerVoucherCode },
        refN: { type: sql.VarChar(50), value: referredVoucherCode },
      },
    );

    // 2. Cộng +100 điểm Loyalty cho cả 2 người (idempotent trên Identity Service)
    const [awardRefR, awardRefN] = await Promise.all([
      this.identityLoyaltyClient.awardLoyaltyPoints({
        user_id: referrerId,
        points_delta: 100,
        reason_type: 'REFERRAL_REWARD',
        reference_id: `REF_${convId}_R`,
        description: `Thưởng giới thiệu đồng đội hoàn tất đơn đầu tiên (#${convId})`,
      }),
      this.identityLoyaltyClient.awardLoyaltyPoints({
        user_id: referredId,
        points_delta: 100,
        reason_type: 'REFERRAL_REWARD',
        reference_id: `REF_${convId}_N`,
        description: `Thưởng hoàn tất đơn đầu tiên qua mã giới thiệu (#${convId})`,
      }),
    ]);

    // 3. Bắn thông báo REFERRAL_REWARD (và LOYALTY_TIER_UP nếu có thăng hạng) cho cả 2 người
    await Promise.all([
      this.notificationsService.createNotification({
        userId: referrerId,
        notificationType: 'REFERRAL_REWARD',
        title: `🤝 Thưởng đôi thành công! Bạn nhận +100 điểm & mã ${referrerVoucherCode}`,
        message: `Đồng đội bạn giới thiệu vừa thanh toán đơn đầu tiên! SPORTY tặng bạn mã ${referrerVoucherCode} (-15%, 14 ngày) và +100 điểm Loyalty.`,
        actionUrl: `/fields?voucher=${encodeURIComponent(referrerVoucherCode)}`,
        metadata: {
          conversion_id: convId,
          voucher_code: referrerVoucherCode,
          points_awarded: 100,
        },
        dedupeKey: `REF_REWARD_${convId}_R`,
      }),
      this.notificationsService.createNotification({
        userId: referredId,
        notificationType: 'REFERRAL_REWARD',
        title: `🎁 Quà giới thiệu đã mở khóa: +100 điểm & mã ${referredVoucherCode}`,
        message: `Chúc mừng hoàn tất đơn đầu tiên! SPORTY tặng bạn mã ${referredVoucherCode} (-15%, 14 ngày) và +100 điểm Loyalty.`,
        actionUrl: `/fields?voucher=${encodeURIComponent(referredVoucherCode)}`,
        metadata: {
          conversion_id: convId,
          voucher_code: referredVoucherCode,
          points_awarded: 100,
        },
        dedupeKey: `REF_REWARD_${convId}_N`,
      }),
    ]);

    if (awardRefR?.tier_upgraded) {
      await this.notificationsService.notifyLoyaltyTierUp({
        userId: referrerId,
        newTier: awardRefR.loyalty_tier,
        previousTier: awardRefR.previous_tier,
        loyaltyPoints: awardRefR.loyalty_points,
      });
    }
    if (awardRefN?.tier_upgraded) {
      await this.notificationsService.notifyLoyaltyTierUp({
        userId: referredId,
        newTier: awardRefN.loyalty_tier,
        previousTier: awardRefN.previous_tier,
        loyaltyPoints: awardRefN.loyalty_points,
      });
    }

    this.logger.log(
      `[Referral] ✅ Qualified conversion #${convId}: referrer=${referrerId} (${referrerVoucherCode}), referred=${referredId} (${referredVoucherCode})`,
    );

    return {
      qualified: true,
      conversion_id: convId,
      referrer_voucher_code: referrerVoucherCode,
      referred_voucher_code: referredVoucherCode,
    };
  }

  // =========================================================================
  // 5. LOYALTY AWARDS ON PAID BOOKING & PAID/CONFIRMED TOURNAMENT
  // =========================================================================

  async handleBookingPaidPostActions(params: {
    bookingId: number;
    userId: number;
    paidAmount: number;
    bookingCode?: string | null;
  }) {
    const uid = Number(params.userId);
    const amount = Number(params.paidAmount || 0);
    if (!Number.isSafeInteger(uid) || uid <= 0) return;

    try {
      if (amount > 0) {
        const pointsDelta = Math.max(1, Math.floor(amount / 100000) * 10);
        const awardRes = await this.identityLoyaltyClient.awardLoyaltyPoints({
          user_id: uid,
          points_delta: pointsDelta,
          reason_type: 'BOOKING_PAID',
          reference_id: `BOOKING_${params.bookingId}`,
          description: `Tích điểm thanh toán đơn đặt sân ${params.bookingCode || `#${params.bookingId}`} (${amount.toLocaleString('vi-VN')}đ)`,
        });
        if (awardRes?.tier_upgraded) {
          await this.notificationsService.notifyLoyaltyTierUp({
            userId: uid,
            newTier: awardRes.loyalty_tier,
            previousTier: awardRes.previous_tier,
            loyaltyPoints: awardRes.loyalty_points,
          });
        }

        await this.qualifyReferralOnFirstPaidOrder(uid, 'BOOKING', Number(params.bookingId), amount);
      }
    } catch (err: any) {
      this.logger.warn(
        `[Retention] handleBookingPaidPostActions warning (booking #${params.bookingId}): ${err.message}`,
      );
    }
  }

  async handleTournamentConfirmedPostActions(params: {
    registrationId: number;
    registrationCode: string;
    userId?: number | null;
    paidAmount: number;
    tournamentTitle?: string | null;
  }) {
    const uid = Number(params.userId || 0);
    if (!Number.isSafeInteger(uid) || uid <= 0) return;

    try {
      const awardRes = await this.identityLoyaltyClient.awardLoyaltyPoints({
        user_id: uid,
        points_delta: 50,
        reason_type: 'TOURNAMENT_PAID',
        reference_id: `TOURN_${params.registrationId}`,
        description: `Tích +50 điểm xác nhận tham gia giải "${params.tournamentTitle || params.registrationCode}"`,
      });
      if (awardRes?.tier_upgraded) {
        await this.notificationsService.notifyLoyaltyTierUp({
          userId: uid,
          newTier: awardRes.loyalty_tier,
          previousTier: awardRes.previous_tier,
          loyaltyPoints: awardRes.loyalty_points,
        });
      }

      if (Number(params.paidAmount || 0) > 0) {
        await this.qualifyReferralOnFirstPaidOrder(
          uid,
          'TOURNAMENT',
          Number(params.registrationId),
          Number(params.paidAmount),
        );
      }
    } catch (err: any) {
      this.logger.warn(
        `[Retention] handleTournamentConfirmedPostActions warning (reg ${params.registrationCode}): ${err.message}`,
      );
    }
  }
}
