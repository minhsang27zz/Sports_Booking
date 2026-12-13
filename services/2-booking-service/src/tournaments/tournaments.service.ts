import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import * as crypto from 'crypto';
import axios from 'axios';
import {
  ensurePhase2TournamentsSchema,
  executeQuery,
  getDbPool,
  sql,
} from '../database/ormconfig';
import { CourtStatusGateway } from '../gateways/court-status.gateway';
import { PaymentEventConsumer } from '../messaging/payment-event.consumer';
import { IdentityLoyaltyClient } from '../common/identity-loyalty.client';
import { isValidInternalSecret as sharedIsValidInternalSecret } from '../common/internal-auth';
import { NotificationsService } from '../notifications/notifications.service';
import { RetentionService } from '../retention/retention.service';
import {
  PromotionsService,
  formatSqlDateTime,
  normalizeSportKey,
  parseToLocalSqlDateTime,
  resolveBranchName,
} from '../promotions/promotions.service';
import { formatDbDate, formatDbTime, normalizeHourStr, safeParseJson } from '../bookings/slot-pricing.helper';

export const ALLOWED_EVENT_TYPES = ['TOURNAMENT', 'COMPETITION', 'COMMUNITY_EVENT'] as const;
export const ALLOWED_TOURNAMENT_FORMATS = ['KNOCKOUT', 'ROUND_ROBIN', 'LEAGUE', 'CHALLENGE'] as const;
export const ALLOWED_TOURNAMENT_STATUSES = [
  'DRAFT',
  'UPCOMING',
  'REGISTRATION_OPEN',
  'FULL',
  'ONGOING',
  'COMPLETED',
  'CANCELLED',
] as const;

export interface AuthClaims {
  userId: number | null;
  roleId: number | null;
  role: string | null;
  isAdmin: boolean;
  username?: string | null;
}

export function normalizeVnPhone(raw: any): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[\s.\-()]/g, '');
  let normalized = cleaned;
  if (normalized.startsWith('+84')) {
    normalized = '0' + normalized.slice(3);
  } else if (normalized.startsWith('84') && normalized.length === 11) {
    normalized = '0' + normalized.slice(2);
  }
  if (!/^0[35789]\d{8}$/.test(normalized)) {
    throw new BadRequestException(
      `Số điện thoại "${raw || ''}" không hợp lệ! Vui lòng nhập số điện thoại Việt Nam gồm 10 chữ số (VD: 0901234567).`,
    );
  }
  return normalized;
}

export function slugifyVietnamese(input: string): string {
  const s = String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return s || `giai-dau-${Date.now()}`;
}

export function generateRegistrationCode(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `REG${y}${m}${d}${suffix}`;
}

export function generateCreditCode(): string {
  return `CR105_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function parseAuthClaimsOptional(authorization?: string): AuthClaims | null {
  if (!authorization || typeof authorization !== 'string') return null;
  const parts = authorization.match(/^Bearer\s+([\w-]+)\.([\w-]+)\.([\w-]+)$/i);
  if (!parts) return null;
  const [, header, payload, signature] = parts;
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) return null;
    const expected = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
    const headerObj = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    if (headerObj?.alg !== 'HS256') return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const now = Date.now() / 1000;
    if (typeof claims.exp === 'number' && claims.exp <= now) return null;
    if (typeof claims.nbf === 'number' && claims.nbf > now) return null;

    const uid = Number(claims.sub ?? claims.id ?? claims.userId);
    const userId = Number.isSafeInteger(uid) && uid > 0 ? uid : null;
    const rawRoleId = claims.role_id ?? claims.roleId;
    const roleId = rawRoleId !== undefined && rawRoleId !== null && Number.isFinite(Number(rawRoleId))
      ? Number(rawRoleId)
      : null;
    const role = claims.role ? String(claims.role).toLowerCase() : null;
    const isAdmin = roleId === 1 || role === 'admin' || role === '1';

    return {
      userId,
      roleId,
      role,
      isAdmin,
      username: claims.username || claims.email || claims.name || null,
    };
  } catch {
    return null;
  }
}

export function isValidInternalSecret(secretHeader?: string): boolean {
  return sharedIsValidInternalSecret(secretHeader);
}

export function assertAdminAuth(authorization?: string, internalSecret?: string): AuthClaims {
  if (isValidInternalSecret(internalSecret)) {
    return { userId: 1, roleId: 1, role: 'admin', isAdmin: true, username: 'InternalAdmin' };
  }
  if (!authorization) {
    throw new UnauthorizedException('Yêu cầu đăng nhập Quản trị viên (Admin JWT) để thực hiện thao tác này.');
  }
  const claims = parseAuthClaimsOptional(authorization);
  if (!claims) {
    throw new UnauthorizedException('Phiên đăng nhập không hợp lệ hoặc đã hết hạn.');
  }
  if (!claims.isAdmin) {
    throw new ForbiddenException('FORBIDDEN: Chỉ Quản trị viên (Role 1) mới có quyền quản lý giải đấu!');
  }
  return claims;
}

function normalizeTimeHHMMSS(raw: any): string {
  const norm = normalizeHourStr(String(raw || '').trim());
  if (!/^\d{2}:\d{2}$/.test(norm)) {
    throw new BadRequestException(`Khung giờ không hợp lệ: "${raw}". Vui lòng dùng định dạng HH:MM (VD: 08:00).`);
  }
  return `${norm}:00`;
}

function escapeCsvCell(val: any): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

@Injectable()
export class TournamentsService implements OnModuleInit {
  private readonly logger = new Logger(TournamentsService.name);
  private readonly paymentServiceUrl = process.env.PAYMENT_SERVICE_URL || 'http://127.0.0.1:5003';
  private readonly aiServiceUrl = process.env.AI_SERVICE_URL || 'http://127.0.0.1:5004';
  private readonly internalSecret = process.env.INTERNAL_SERVICE_SECRET || 'sporty_internal_secret_2026';
  private schemaReady = false;
  private schemaInitPromise: Promise<void> | null = null;

  constructor(
    private readonly courtStatusGateway: CourtStatusGateway,
    private readonly paymentEventConsumer: PaymentEventConsumer,
    private readonly promotionsService: PromotionsService,
    private readonly identityLoyaltyClient: IdentityLoyaltyClient,
    private readonly notificationsService: NotificationsService,
    private readonly retentionService: RetentionService,
  ) {}

  async ensureSchema(): Promise<void> {
    if (this.schemaReady) return;
    if (this.schemaInitPromise) return this.schemaInitPromise;
    this.schemaInitPromise = (async () => {
      try {
        await ensurePhase2TournamentsSchema();
        this.schemaReady = true;
        this.logger.log('[TournamentsSchema] Đã xác minh & nâng cấp idempotent schema Giải đấu Phase 2.');
      } catch (err: any) {
        this.logger.warn(`[TournamentsSchema] Tự động migration tạm bỏ qua (sẽ thử lại): ${err.message}`);
      } finally {
        this.schemaInitPromise = null;
      }
    })();
    return this.schemaInitPromise;
  }

  async onModuleInit() {
    await this.ensureSchema();
    // Đăng ký handler nhận sự kiện thanh toán giải đấu (REG...) từ RabbitMQ & REST Fallback mà không tạo circular DI
    this.paymentEventConsumer.registerTournamentPaymentHandler((event) =>
      this.handleTournamentPaymentConfirmed(event),
    );
    this.logger.log('[TournamentsService] Đã đăng ký RabbitMQ handler cho tournament.payment.confirmed.');
  }

  private formatCourtBlock(row: any) {
    return {
      id: Number(row.id),
      tournament_id: Number(row.tournament_id),
      tournamentId: Number(row.tournament_id),
      court_id: Number(row.court_id),
      courtId: Number(row.court_id),
      block_date: formatDbDate(row.block_date),
      blockDate: formatDbDate(row.block_date),
      start_time: formatDbTime(row.start_time),
      startTime: formatDbTime(row.start_time),
      end_time: formatDbTime(row.end_time),
      endTime: formatDbTime(row.end_time),
      notes: row.notes || null,
    };
  }

  private formatTournamentRow(row: any, courtBlocks: any[] = [], isAdmin = false) {
    const confirmedCount = Number(row.confirmed_count || 0);
    const holdingCount = Number(row.holding_count || 0);
    const maxParticipants = Number(row.max_participants || 16);
    const minParticipants = Number(row.min_participants || 4);
    const occupiedSlots = confirmedCount + holdingCount;
    const remainingSlots = Math.max(0, maxParticipants - occupiedSlots);
    const entryFee = Number(row.entry_fee || 0);
    const earlyBirdFee =
      row.early_bird_fee !== null && row.early_bird_fee !== undefined ? Number(row.early_bird_fee) : null;
    const isEarlyBirdActive = Boolean(row.is_early_bird_active) && earlyBirdFee !== null;
    const effectiveEntryFee = isEarlyBirdActive ? earlyBirdFee! : entryFee;
    const branchId = Number(row.branch_id);
    const branchName = resolveBranchName(branchId, row.branch_name);
    const sponsors = safeParseJson<any[]>(row.sponsors_json, []);
    const status = String(row.status || 'DRAFT').toUpperCase();
    const hoursUntilDeadline =
      row.hours_until_deadline !== undefined && row.hours_until_deadline !== null
        ? Number(row.hours_until_deadline)
        : null;
    const lowRegistrationAlert =
      status === 'REGISTRATION_OPEN' &&
      hoursUntilDeadline !== null &&
      hoursUntilDeadline >= 0 &&
      hoursUntilDeadline <= 48 &&
      confirmedCount < minParticipants;

    const base: Record<string, any> = {
      id: Number(row.id),
      slug: row.slug,
      title: row.title,
      subtitle: row.subtitle || null,
      event_type: row.event_type || 'TOURNAMENT',
      eventType: row.event_type || 'TOURNAMENT',
      sport_type: row.sport_type,
      sportType: row.sport_type,
      branch_id: branchId,
      branchId,
      branch_name: branchName,
      branchName,
      format: row.format || 'KNOCKOUT',
      prize_pool_text: row.prize_pool_text || null,
      prizePoolText: row.prize_pool_text || null,
      entry_fee: entryFee,
      entryFee,
      early_bird_fee: earlyBirdFee,
      earlyBirdFee,
      early_bird_deadline: formatSqlDateTime(row.early_bird_deadline),
      earlyBirdDeadline: formatSqlDateTime(row.early_bird_deadline),
      is_early_bird_active: isEarlyBirdActive,
      isEarlyBirdActive,
      effective_entry_fee: effectiveEntryFee,
      effectiveEntryFee,
      min_participants: minParticipants,
      minParticipants,
      max_participants: maxParticipants,
      maxParticipants,
      team_size: Number(row.team_size || 1),
      teamSize: Number(row.team_size || 1),
      teaser_start_at: formatSqlDateTime(row.teaser_start_at),
      teaserStartAt: formatSqlDateTime(row.teaser_start_at),
      registration_open_at: formatSqlDateTime(row.registration_open_at),
      registrationOpenAt: formatSqlDateTime(row.registration_open_at),
      registration_deadline: formatSqlDateTime(row.registration_deadline),
      registrationDeadline: formatSqlDateTime(row.registration_deadline),
      event_start_at: formatSqlDateTime(row.event_start_at),
      eventStartAt: formatSqlDateTime(row.event_start_at),
      event_end_at: formatSqlDateTime(row.event_end_at),
      eventEndAt: formatSqlDateTime(row.event_end_at),
      rules_markdown: row.rules_markdown || null,
      rulesMarkdown: row.rules_markdown || null,
      schedule_summary: row.schedule_summary || null,
      scheduleSummary: row.schedule_summary || null,
      sponsors_json: row.sponsors_json || null,
      sponsors,
      banner_wide_url: row.banner_wide_url || null,
      bannerWideUrl: row.banner_wide_url || null,
      poster_vertical_url: row.poster_vertical_url || null,
      posterVerticalUrl: row.poster_vertical_url || null,
      linked_campaign_code: row.linked_campaign_code || null,
      linkedCampaignCode: row.linked_campaign_code || null,
      vip_early_access_hours:
        row.vip_early_access_hours !== undefined && row.vip_early_access_hours !== null
          ? Number(row.vip_early_access_hours)
          : 24,
      vipEarlyAccessHours:
        row.vip_early_access_hours !== undefined && row.vip_early_access_hours !== null
          ? Number(row.vip_early_access_hours)
          : 24,
      vip_early_access_start_at: formatSqlDateTime(row.vip_early_access_start_at),
      vipEarlyAccessStartAt: formatSqlDateTime(row.vip_early_access_start_at),
      is_vip_early_access_window: Boolean(row.is_vip_early_access_window),
      isVipEarlyAccessWindow: Boolean(row.is_vip_early_access_window),
      status,
      cancel_reason: row.cancel_reason || null,
      cancelReason: row.cancel_reason || null,
      confirmed_count: confirmedCount,
      confirmedCount,
      holding_count: holdingCount,
      holdingCount,
      occupied_slots: occupiedSlots,
      occupiedSlots,
      remaining_slots: remainingSlots,
      remainingSlots,
      court_blocks: courtBlocks,
      courtBlocks,
      created_at: formatSqlDateTime(row.created_at),
      createdAt: formatSqlDateTime(row.created_at),
      updated_at: formatSqlDateTime(row.updated_at),
      updatedAt: formatSqlDateTime(row.updated_at),
    };

    if (isAdmin) {
      base.low_registration_alert = lowRegistrationAlert;
      base.lowRegistrationAlert = lowRegistrationAlert;
      base.hours_until_deadline = hoursUntilDeadline;
      base.hoursUntilDeadline = hoursUntilDeadline;
      base.waitlist_count = Number(row.waitlist_count || 0);
      base.waitlistCount = Number(row.waitlist_count || 0);
      base.overbooked_count = Number(row.overbooked_count || 0);
      base.overbookedCount = Number(row.overbooked_count || 0);
      base.bank_refund_pending_count = Number(row.bank_refund_pending_count || 0);
      base.bankRefundPendingCount = Number(row.bank_refund_pending_count || 0);
    }

    return base;
  }

  private async fetchCourtBlocksMap(tournamentIds: number[]): Promise<Map<number, any[]>> {
    const map = new Map<number, any[]>();
    if (!tournamentIds.length) return map;

    const params: Record<string, { type: sql.ISqlType; value: any }> = {};
    const placeholders = tournamentIds.map((tid, idx) => {
      const k = `tid${idx}`;
      params[k] = { type: sql.Int, value: tid };
      return `@${k}`;
    });

    const rows = await executeQuery(
      `
      SELECT id, tournament_id, court_id, block_date, start_time, end_time, notes
      FROM dbo.tournament_court_blocks
      WHERE tournament_id IN (${placeholders.join(', ')})
      ORDER BY block_date ASC, start_time ASC, id ASC
      `,
      params,
    );

    for (const r of rows) {
      const tid = Number(r.tournament_id);
      if (!map.has(tid)) map.set(tid, []);
      map.get(tid)!.push(this.formatCourtBlock(r));
    }
    return map;
  }

  /**
   * Đồng bộ số chỗ còn lại / số đội đã xác nhận sang banner dbo.promotions (nếu có linked_campaign_code)
   * và phát Socket.io 'marketing:campaign_updated' để Banner / Ticker cập nhật tức thì!
   */
  private async syncLinkedCampaignSlotsMetadata(tournamentId: number): Promise<void> {
    try {
      const rows = await executeQuery(
        `
        SELECT
          t.id, t.slug, t.title, t.max_participants, t.linked_campaign_code, t.status,
          (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'CONFIRMED') AS confirmed_count,
          (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'PENDING_PAYMENT' AND r.hold_expires_at > SYSDATETIME()) AS holding_count
        FROM dbo.tournaments t
        WHERE t.id = @id
        `,
        { id: { type: sql.Int, value: tournamentId } },
      );
      if (!rows.length) return;
      const t = rows[0];
      const linkedCode = t.linked_campaign_code ? String(t.linked_campaign_code).trim() : '';
      if (!linkedCode) return;

      const confirmedCount = Number(t.confirmed_count || 0);
      const holdingCount = Number(t.holding_count || 0);
      const maxParticipants = Number(t.max_participants || 16);
      const remainingSlots = Math.max(0, maxParticipants - (confirmedCount + holdingCount));

      const promoRows = await executeQuery(
        `SELECT TOP 1 id, campaign_code, voucher_code, code, branch_id, event_metadata_json, lifecycle_status
         FROM dbo.promotions WHERE campaign_code = @code`,
        { code: { type: sql.VarChar(64), value: linkedCode } },
      );
      if (!promoRows.length) return;

      const promo = promoRows[0];
      const existingMeta = safeParseJson<Record<string, any>>(promo.event_metadata_json, {});
      const updatedMeta = {
        ...existingMeta,
        event_slug: t.slug,
        max_teams: maxParticipants,
        confirmed_count: confirmedCount,
        holding_count: holdingCount,
        remaining_slots: remainingSlots,
        tournament_status: t.status,
      };

      await executeQuery(
        `UPDATE dbo.promotions SET event_metadata_json = @meta, updated_at = GETDATE() WHERE id = @id`,
        {
          id: { type: sql.Int, value: Number(promo.id) },
          meta: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(updatedMeta) },
        },
      );

      this.courtStatusGateway.broadcastCampaignUpdated({
        promotionId: Number(promo.id),
        campaignCode: linkedCode,
        voucherCode: promo.voucher_code || promo.code,
        branchId: promo.branch_id !== null && promo.branch_id !== undefined ? Number(promo.branch_id) : null,
        lifecycleStatus: promo.lifecycle_status || 'ACTIVE',
        eventMetadata: updatedMeta,
        event_metadata: updatedMeta,
        action: 'update',
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      this.logger.warn(`[TournamentsService] Đồng bộ linked campaign metadata lỗi nhẹ: ${err.message}`);
    }
  }

  private async emitLiveSlotsForTournament(tournamentId: number): Promise<{
    confirmedCount: number;
    holdingCount: number;
    occupiedSlots: number;
    remainingSlots: number;
    maxParticipants: number;
    status: string;
    slug: string;
  } | null> {
    const rows = await executeQuery(
      `
      SELECT
        t.id, t.slug, t.status, t.max_participants,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'CONFIRMED') AS confirmed_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'PENDING_PAYMENT' AND r.hold_expires_at > SYSDATETIME()) AS holding_count
      FROM dbo.tournaments t
      WHERE t.id = @id
      `,
      { id: { type: sql.Int, value: tournamentId } },
    );
    if (!rows.length) return null;
    const t = rows[0];
    const confirmedCount = Number(t.confirmed_count || 0);
    const holdingCount = Number(t.holding_count || 0);
    const maxParticipants = Number(t.max_participants || 16);
    const occupiedSlots = confirmedCount + holdingCount;
    const remainingSlots = Math.max(0, maxParticipants - occupiedSlots);

    this.courtStatusGateway.broadcastTournamentSlotsUpdated({
      tournamentId: Number(t.id),
      slug: t.slug,
      status: t.status,
      confirmedCount,
      holdingCount,
      occupiedSlots,
      remainingSlots,
      maxParticipants,
    });

    return {
      confirmedCount,
      holdingCount,
      occupiedSlots,
      remainingSlots,
      maxParticipants,
      status: String(t.status),
      slug: String(t.slug),
    };
  }

  /**
   * Gọi 3-payment-service (POST /api/payment/tournament-vietqr) sinh mã VietQR chuẩn cho mã đăng ký REG...
   * Có fallback sạch nếu 3-payment-service tạm chưa kết nối được.
   */
  private async requestTournamentVietQR(params: {
    registrationCode: string;
    tournamentId: number;
    amount: number;
    description?: string;
    expiresAt?: string | null;
    customerName?: string;
  }) {
    const cleanRegCode = String(params.registrationCode).trim().toUpperCase();
    try {
      const res = await axios.post(
        `${this.paymentServiceUrl}/api/payment/tournament-vietqr`,
        {
          registrationCode: cleanRegCode,
          tournamentId: params.tournamentId,
          amount: Math.round(params.amount),
          description: params.description || cleanRegCode,
          expiresAt: params.expiresAt || null,
          customerName: params.customerName || undefined,
        },
        { timeout: 5000 },
      );
      if (res.data && res.data.success !== false) {
        return {
          ...res.data,
          qrUrl: res.data.qrUrl || res.data.qrImageUrl || null,
          qrImageUrl: res.data.qrImageUrl || res.data.qrUrl || null,
          bankCode: res.data.bankCode || res.data.bank || process.env.SEPAY_BANK_CODE || 'MB',
          accountNumber: res.data.accountNumber || res.data.accountNo || process.env.SEPAY_ACCOUNT_NO || '',
          accountName: res.data.accountName || process.env.SEPAY_ACCOUNT_NAME || 'SPORTY SPORTS',
          transferContent: res.data.transferContent || cleanRegCode,
          amount: Number(res.data.amount ?? params.amount),
          registrationCode: cleanRegCode,
          expiresAt: res.data.expiresAt || params.expiresAt || null,
        };
      }
    } catch (err: any) {
      this.logger.warn(
        `[TournamentsVietQR] Gọi 3-payment-service (${this.paymentServiceUrl}) lỗi nhẹ (${err.message}), dùng fallback VietQR chuẩn.`,
      );
    }

    const bankCode = process.env.SEPAY_BANK_CODE || 'MB';
    const accountNumber = process.env.SEPAY_ACCOUNT_NO || '0987654321';
    const accountName = process.env.SEPAY_ACCOUNT_NAME || 'SPORTY SPORTS';
    const amt = Math.round(params.amount);
    const qrUrl = `https://qr.sepay.vn/img?acc=${encodeURIComponent(accountNumber)}&bank=${encodeURIComponent(bankCode)}&amount=${amt}&des=${encodeURIComponent(cleanRegCode)}`;
    return {
      success: true,
      fallback: true,
      qrUrl,
      qrImageUrl: qrUrl,
      qrCode: qrUrl,
      bank: bankCode,
      bankCode,
      accountNo: accountNumber,
      accountNumber,
      accountName,
      amount: amt,
      transferContent: cleanRegCode,
      registrationCode: cleanRegCode,
      tournamentId: params.tournamentId,
      expiresAt: params.expiresAt || null,
    };
  }

  /**
   * 1. PUBLIC GET /api/tournaments (NO JWT)
   */
  async listPublicTournaments(filters?: {
    status?: string;
    sport?: string;
    branchId?: string | number;
    eventType?: string;
    upcomingOnly?: string | boolean;
  }) {
    await this.ensureSchema();

    const rows = await executeQuery(`
      SELECT
        t.*,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'CONFIRMED') AS confirmed_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'PENDING_PAYMENT' AND r.hold_expires_at > SYSDATETIME()) AS holding_count,
        CASE
          WHEN t.early_bird_fee IS NOT NULL AND t.early_bird_deadline IS NOT NULL AND SYSDATETIME() <= t.early_bird_deadline THEN 1
          ELSE 0
        END AS is_early_bird_active,
        DATEADD(HOUR, -ISNULL(t.vip_early_access_hours, 24), t.registration_open_at) AS vip_early_access_start_at,
        CASE
          WHEN ISNULL(t.vip_early_access_hours, 24) > 0
           AND t.status IN ('UPCOMING', 'REGISTRATION_OPEN')
           AND SYSDATETIME() >= DATEADD(HOUR, -ISNULL(t.vip_early_access_hours, 24), t.registration_open_at)
           AND SYSDATETIME() < t.registration_open_at
          THEN 1
          ELSE 0
        END AS is_vip_early_access_window,
        DATEDIFF(HOUR, SYSDATETIME(), t.registration_deadline) AS hours_until_deadline
      FROM dbo.tournaments t
      WHERE t.status <> 'DRAFT'
      ORDER BY
        CASE t.status
          WHEN 'REGISTRATION_OPEN' THEN 0
          WHEN 'UPCOMING' THEN 1
          WHEN 'FULL' THEN 2
          WHEN 'ONGOING' THEN 3
          WHEN 'COMPLETED' THEN 4
          ELSE 5
        END,
        t.event_start_at ASC,
        t.id DESC
    `);

    const filterStatus = filters?.status ? String(filters.status).trim().toUpperCase() : '';
    const filterSportKey = filters?.sport ? normalizeSportKey(filters.sport) : '';
    const filterBranchId =
      filters?.branchId !== undefined && filters?.branchId !== null && String(filters.branchId).trim() !== ''
        ? parseInt(String(filters.branchId), 10)
        : null;
    const filterEventType = filters?.eventType ? String(filters.eventType).trim().toUpperCase() : '';
    const upcomingOnly =
      filters?.upcomingOnly === true || String(filters?.upcomingOnly || '').toLowerCase() === 'true';

    const filteredRows = rows.filter((r: any) => {
      const rStatus = String(r.status || '').toUpperCase();
      if (filterStatus && filterStatus !== 'ALL' && rStatus !== filterStatus) return false;
      if (upcomingOnly && !['UPCOMING', 'REGISTRATION_OPEN', 'FULL'].includes(rStatus)) return false;
      if (filterEventType && filterEventType !== 'ALL' && String(r.event_type || '').toUpperCase() !== filterEventType) {
        return false;
      }
      if (filterBranchId !== null && Number.isFinite(filterBranchId) && Number(r.branch_id) !== filterBranchId) {
        return false;
      }
      if (filterSportKey && filterSportKey !== 'all') {
        const rowSportKey = normalizeSportKey(r.sport_type);
        if (rowSportKey !== filterSportKey) return false;
      }
      return true;
    });

    const ids = filteredRows.map((r: any) => Number(r.id));
    const blocksMap = await this.fetchCourtBlocksMap(ids);

    const tournaments = filteredRows.map((r: any) =>
      this.formatTournamentRow(r, blocksMap.get(Number(r.id)) || [], false),
    );

    return {
      success: true,
      count: tournaments.length,
      tournaments,
      data: tournaments,
    };
  }

  /**
   * 2. PUBLIC GET /api/tournaments/:slug (NO JWT, STRICT PII STRIPPING)
   */
  async getPublicTournamentBySlug(slugOrId: string) {
    await this.ensureSchema();
    const clean = String(slugOrId || '').trim();
    if (!clean) throw new BadRequestException('Thiếu mã định danh giải đấu (slug)!');

    const isNumeric = /^\d+$/.test(clean);
    const rows = await executeQuery(
      `
      SELECT TOP 1
        t.*,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'CONFIRMED') AS confirmed_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'PENDING_PAYMENT' AND r.hold_expires_at > SYSDATETIME()) AS holding_count,
        CASE
          WHEN t.early_bird_fee IS NOT NULL AND t.early_bird_deadline IS NOT NULL AND SYSDATETIME() <= t.early_bird_deadline THEN 1
          ELSE 0
        END AS is_early_bird_active,
        DATEADD(HOUR, -ISNULL(t.vip_early_access_hours, 24), t.registration_open_at) AS vip_early_access_start_at,
        CASE
          WHEN ISNULL(t.vip_early_access_hours, 24) > 0
           AND t.status IN ('UPCOMING', 'REGISTRATION_OPEN')
           AND SYSDATETIME() >= DATEADD(HOUR, -ISNULL(t.vip_early_access_hours, 24), t.registration_open_at)
           AND SYSDATETIME() < t.registration_open_at
          THEN 1
          ELSE 0
        END AS is_vip_early_access_window,
        DATEDIFF(HOUR, SYSDATETIME(), t.registration_deadline) AS hours_until_deadline
      FROM dbo.tournaments t
      WHERE t.slug = @slug ${isNumeric ? 'OR t.id = @id' : ''}
      ORDER BY CASE WHEN t.slug = @slug THEN 0 ELSE 1 END
      `,
      {
        slug: { type: sql.VarChar(120), value: clean },
        ...(isNumeric ? { id: { type: sql.Int, value: parseInt(clean, 10) } } : {}),
      },
    );

    if (!rows.length) {
      throw new NotFoundException(`Không tìm thấy giải đấu "${clean}"!`);
    }

    const row = rows[0];
    const tid = Number(row.id);

    const [blocksMap, teamRows] = await Promise.all([
      this.fetchCourtBlocksMap([tid]),
      // TUYỆT ĐỐI CHỈ SELECT team_name, elo_avg, created_at — KHÔNG BAO GIỜ SELECT SĐT, Email, thành viên!
      executeQuery(
        `
        SELECT team_name, elo_avg, created_at
        FROM dbo.tournament_registrations
        WHERE tournament_id = @tid AND status = 'CONFIRMED'
        ORDER BY created_at ASC, id ASC
        `,
        { tid: { type: sql.Int, value: tid } },
      ),
    ]);

    const confirmedTeams = teamRows.map((tr: any) => ({
      team_name: tr.team_name,
      elo_avg: tr.elo_avg !== null && tr.elo_avg !== undefined ? Number(tr.elo_avg) : null,
      created_at: formatSqlDateTime(tr.created_at),
    }));

    const tournament = {
      ...this.formatTournamentRow(row, blocksMap.get(tid) || [], false),
      confirmed_teams: confirmedTeams,
      confirmedTeams,
    };

    return {
      success: true,
      tournament,
      data: tournament,
    };
  }

  /**
   * 3. PUBLIC GET /api/tournaments/registrations/:registrationCode/status
   * Kiểm tra quyền sở hữu qua phone / phoneLast4 / JWT matching user hoặc Admin.
   */
  async getRegistrationStatus(
    registrationCode: string,
    query: { phone?: string; phoneLast4?: string },
    authorization?: string,
  ) {
    await this.ensureSchema();
    const cleanCode = String(registrationCode || '').trim().toUpperCase();
    if (!cleanCode) throw new BadRequestException('Thiếu mã đăng ký (registrationCode)!');

    const rows = await executeQuery(
      `
      SELECT TOP 1
        r.*,
        t.slug AS tournament_slug,
        t.title AS tournament_title,
        t.sport_type AS tournament_sport,
        t.branch_id AS tournament_branch_id,
        t.event_start_at AS tournament_event_start_at,
        t.event_end_at AS tournament_event_end_at,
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
      WHERE UPPER(r.registration_code) = @code
      `,
      { code: { type: sql.VarChar(40), value: cleanCode } },
    );

    if (!rows.length) {
      throw new NotFoundException(`Không tìm thấy đơn đăng ký giải đấu "${cleanCode}"!`);
    }

    const reg = rows[0];
    const claims = parseAuthClaimsOptional(authorization);
    const regPhone = String(reg.contact_phone || '').trim();

    let authorized = false;
    if (claims?.isAdmin) {
      authorized = true;
    } else if (claims?.userId && reg.user_id && Number(claims.userId) === Number(reg.user_id)) {
      authorized = true;
    } else if (query?.phone && String(query.phone).trim()) {
      try {
        const providedNorm = normalizeVnPhone(query.phone);
        if (providedNorm === regPhone) authorized = true;
      } catch {
        // Fallback so sánh 4 số cuối nếu khách truyền 4 số vào param phone
        const digits = String(query.phone).replace(/\D/g, '');
        if (digits.length === 4 && regPhone.endsWith(digits)) authorized = true;
      }
    } else if (query?.phoneLast4 && String(query.phoneLast4).trim()) {
      const last4 = String(query.phoneLast4).replace(/\D/g, '');
      if (last4.length === 4 && regPhone.endsWith(last4)) authorized = true;
    }

    if (!authorized) {
      throw new ForbiddenException(
        'Vui lòng cung cấp đúng số điện thoại (hoặc 4 số cuối số điện thoại) đã đăng ký để tra cứu trạng thái!',
      );
    }

    const remainingHoldSeconds = Number(reg.remaining_hold_seconds || 0);
    const holdExpiresAt = formatSqlDateTime(reg.hold_expires_at);
    const entryFeeCharged = Number(reg.entry_fee_charged || 0);
    const status = String(reg.status || 'PENDING_PAYMENT').toUpperCase();
    const paymentStatus = String(reg.payment_status || 'UNPAID').toUpperCase();

    let qrPayment: any = null;
    if (status === 'PENDING_PAYMENT' && entryFeeCharged > 0 && remainingHoldSeconds > 0) {
      qrPayment = await this.requestTournamentVietQR({
        registrationCode: reg.registration_code,
        tournamentId: Number(reg.tournament_id),
        amount: entryFeeCharged,
        description: reg.registration_code,
        expiresAt: holdExpiresAt,
        customerName: reg.captain_name,
      });
    }

    let creditAmount: number | null = null;
    if (reg.issued_credit_code) {
      const creditRows = await executeQuery(
        `SELECT TOP 1 fixed_discount_amount, is_active, lifecycle_status, used_count, end_at
         FROM dbo.promotions WHERE UPPER(code) = UPPER(@code)`,
        { code: { type: sql.NVarChar(50), value: reg.issued_credit_code } },
      );
      if (creditRows.length) {
        creditAmount = Number(creditRows[0].fixed_discount_amount || 0);
      }
    }

    const checkinTicket =
      status === 'CONFIRMED'
        ? {
            registration_code: reg.registration_code,
            registrationCode: reg.registration_code,
            tournament_id: Number(reg.tournament_id),
            tournament_slug: reg.tournament_slug,
            tournament_title: reg.tournament_title,
            sport_type: reg.tournament_sport,
            branch_name: resolveBranchName(Number(reg.tournament_branch_id)),
            event_start_at: formatSqlDateTime(reg.tournament_event_start_at),
            team_name: reg.team_name,
            captain_name: reg.captain_name,
            status: 'CONFIRMED',
            payment_status: paymentStatus,
            qr_ticket_payload: `SPORTY_TEAM:${reg.registration_code}:${reg.tournament_slug}`,
          }
        : null;

    return {
      success: true,
      registration_code: reg.registration_code,
      registrationCode: reg.registration_code,
      tournament_id: Number(reg.tournament_id),
      tournamentId: Number(reg.tournament_id),
      tournament_slug: reg.tournament_slug,
      tournament_title: reg.tournament_title,
      team_name: reg.team_name,
      teamName: reg.team_name,
      captain_name: reg.captain_name,
      captainName: reg.captain_name,
      status,
      payment_status: paymentStatus,
      paymentStatus,
      entry_fee_charged: entryFeeCharged,
      entryFeeCharged,
      hold_expires_at: holdExpiresAt,
      holdExpiresAt,
      remaining_hold_seconds: remainingHoldSeconds,
      remainingHoldSeconds,
      hold_expired: status === 'PENDING_PAYMENT' && remainingHoldSeconds <= 0,
      payment_transaction_id: reg.payment_transaction_id || null,
      issued_credit_code: reg.issued_credit_code || null,
      issuedCreditCode: reg.issued_credit_code || null,
      credit_amount: creditAmount,
      creditAmount,
      qr_payment: qrPayment,
      qrPayment,
      checkin_ticket: checkinTicket,
      checkinTicket,
    };
  }

  /**
   * 4. PUBLIC POST /api/tournaments/:id/register
   * SQL Lazy TTL 10 phút + Concurrency Lock (UPDLOCK, HOLDLOCK trên dbo.tournaments) — 0 Cronjob, 0 Overbooking!
   */
  async registerTeam(tournamentIdOrSlug: string, body: any, authorization?: string) {
    await this.ensureSchema();

    // Tách biệt tuyệt đối lệ phí giải đấu với mã giảm giá đặt sân (voucher)
    const attemptedPromo =
      body?.voucherCode ?? body?.voucher_code ?? body?.promoCode ?? body?.promo_code;
    if (attemptedPromo && String(attemptedPromo).trim() !== '') {
      throw new BadRequestException(
        'Lệ phí giải đấu không áp dụng mã giảm giá đặt sân (voucher)! Vui lòng bỏ mã giảm giá để đăng ký.',
      );
    }

    const teamName = String(body?.team_name ?? body?.teamName ?? '').trim().slice(0, 120);
    const captainName = String(body?.captain_name ?? body?.captainName ?? '').trim().slice(0, 120);
    const rawPhone = body?.contact_phone ?? body?.contactPhone ?? body?.phone;
    if (!teamName || !captainName || !rawPhone) {
      throw new BadRequestException('Vui lòng điền đầy đủ Tên đội, Tên đội trưởng và Số điện thoại liên hệ!');
    }
    const contactPhone = normalizeVnPhone(rawPhone);
    const contactEmail =
      String(body?.contact_email ?? body?.contactEmail ?? body?.email ?? '')
        .trim()
        .slice(0, 150) || null;
    const notes = String(body?.notes ?? '').trim().slice(0, 500) || null;
    const rawElo = body?.elo_avg ?? body?.eloAvg;
    const eloAvg =
      rawElo !== undefined && rawElo !== null && String(rawElo).trim() !== '' && Number.isFinite(Number(rawElo))
        ? Math.round(Number(rawElo))
        : null;

    let membersJson: string | null = null;
    const rawMembers = body?.members ?? body?.members_json ?? body?.membersJson;
    if (Array.isArray(rawMembers)) {
      const cleaned = rawMembers.map((m) => (typeof m === 'string' ? m.trim() : m)).filter(Boolean);
      membersJson = cleaned.length > 0 ? JSON.stringify(cleaned) : null;
    } else if (typeof rawMembers === 'string' && rawMembers.trim()) {
      const s = rawMembers.trim();
      if (s.startsWith('[')) {
        membersJson = s;
      } else {
        const list = s
          .split(/[\n,;]+/)
          .map((x) => x.trim())
          .filter(Boolean);
        membersJson = list.length > 0 ? JSON.stringify(list) : null;
      }
    }

    const joinWaitlist = Boolean(body?.join_waitlist ?? body?.joinWaitlist ?? false);
    const attrObj = body?.attribution && typeof body.attribution === 'object' ? body.attribution : {};
    const attributionCampaignCode =
      String(
        body?.attribution_campaign_code ??
          body?.attributionCampaignCode ??
          attrObj?.campaign_code ??
          attrObj?.campaignCode ??
          '',
      )
        .trim()
        .slice(0, 60) || null;
    const attributionPlacement =
      String(body?.attribution_placement ?? body?.attributionPlacement ?? attrObj?.placement ?? '')
        .trim()
        .slice(0, 40) || null;
    const attributionVariant =
      String(body?.attribution_variant ?? body?.attributionVariant ?? attrObj?.variant ?? '')
        .trim()
        .slice(0, 20) || null;

    const claims = parseAuthClaimsOptional(authorization);
    const userId = claims?.userId ?? null;

    const cleanTarget = String(tournamentIdOrSlug || '').trim();
    const isNumeric = /^\d+$/.test(cleanTarget);

    // Phase 4 — VIP Perk 1 (Pre-check ngoài SQL Transaction để KHÔNG giữ UPDLOCK qua HTTP call sang Identity):
    // Nếu giải đang nằm trong khung giờ mở sớm VIP (registration_open_at - vip_early_access_hours .. registration_open_at),
    // tra cứu trực tiếp loyalty_tier (bypassCache: true) từ 1-identity-catalog-service!
    let vipEarlyAccessGranted = false;
    const preRows = await executeQuery(
      `
      SELECT TOP 1
        id, status,
        ISNULL(vip_early_access_hours, 24) AS vip_early_access_hours,
        CASE
          WHEN ISNULL(vip_early_access_hours, 24) > 0
           AND SYSDATETIME() >= DATEADD(HOUR, -ISNULL(vip_early_access_hours, 24), registration_open_at)
           AND SYSDATETIME() < registration_open_at
          THEN 1
          ELSE 0
        END AS is_vip_early_access_window
      FROM dbo.tournaments WITH (NOLOCK)
      WHERE ${isNumeric ? 'id = @id' : 'slug = @slug'}
      `,
      isNumeric
        ? { id: { type: sql.Int, value: parseInt(cleanTarget, 10) } }
        : { slug: { type: sql.VarChar(120), value: cleanTarget } },
    );

    if (preRows.length > 0 && Boolean(preRows[0].is_vip_early_access_window)) {
      const preStatus = String(preRows[0].status || '').toUpperCase();
      if (['UPCOMING', 'REGISTRATION_OPEN'].includes(preStatus)) {
        const vipErrMsg =
          'Giải đấu hiện đang trong khung giờ mở đăng ký sớm 24h dành riêng cho thành viên hạng Vàng & Pro';
        if (!userId) {
          throw new ForbiddenException(vipErrMsg);
        }
        const liveProfile = await this.identityLoyaltyClient.getUserLoyaltyProfile(userId, {
          bypassCache: true,
          timeoutMs: 2500,
        });
        const liveTier = String(liveProfile?.loyalty_tier || 'BRONZE').trim().toUpperCase();
        if (liveTier === 'GOLD' || liveTier === 'PRO') {
          vipEarlyAccessGranted = true;
        } else {
          throw new ForbiddenException(vipErrMsg);
        }
      }
    }

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    // READ_COMMITTED + UPDLOCK, HOLDLOCK trên đúng 1 row dbo.tournaments giúp 20 request đồng thời xếp hàng tuần tự KHÔNG deadlock 1205!
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);

    let resultPayload: any = null;
    let shouldCallVietQR: {
      registrationCode: string;
      tournamentId: number;
      amount: number;
      expiresAt: string | null;
      customerName: string;
    } | null = null;
    let updatedTournamentId: number | null = null;
    let confirmedNow = false;
    let confirmedFreeMeta: {
      registrationId: number;
      registrationCode: string;
      tournamentId: number;
      tournamentSlug: string;
      tournamentTitle: string;
      sportType: string;
      branchId: number;
      eventStartAt: string | null;
      eventEndAt: string | null;
      rulesMarkdown: string | null;
    } | null = null;

    try {
      const lockReq = new sql.Request(transaction);
      if (isNumeric) {
        lockReq.input('id', sql.Int, parseInt(cleanTarget, 10));
      } else {
        lockReq.input('slug', sql.VarChar(120), cleanTarget);
      }

      const tourRes = await lockReq.query(`
        SELECT TOP 1
          t.*,
          CASE
            WHEN SYSDATETIME() < t.registration_open_at THEN 'BEFORE_OPEN'
            WHEN SYSDATETIME() > t.registration_deadline THEN 'AFTER_DEADLINE'
            ELSE 'OPEN'
          END AS reg_time_state,
          CASE
            WHEN ISNULL(t.vip_early_access_hours, 24) > 0
             AND SYSDATETIME() >= DATEADD(HOUR, -ISNULL(t.vip_early_access_hours, 24), t.registration_open_at)
             AND SYSDATETIME() < t.registration_open_at
            THEN 1
            ELSE 0
          END AS is_vip_early_access_window,
          CASE
            WHEN t.early_bird_fee IS NOT NULL AND t.early_bird_deadline IS NOT NULL AND SYSDATETIME() <= t.early_bird_deadline THEN 1
            ELSE 0
          END AS is_early_bird_active
        FROM dbo.tournaments t WITH (UPDLOCK, HOLDLOCK)
        WHERE ${isNumeric ? 't.id = @id' : 't.slug = @slug'}
      `);

      if (!tourRes.recordset.length) {
        await transaction.rollback();
        throw new NotFoundException(`Không tìm thấy giải đấu "${cleanTarget}"!`);
      }

      const tour = tourRes.recordset[0];
      const tid = Number(tour.id);
      const tStatus = String(tour.status || 'DRAFT').toUpperCase();
      const maxParticipants = Number(tour.max_participants || 16);
      const inVipEarlyWindow = Boolean(tour.is_vip_early_access_window);
      const allowVipUpcoming = tStatus === 'UPCOMING' && inVipEarlyWindow && vipEarlyAccessGranted;

      if (!['REGISTRATION_OPEN', 'FULL'].includes(tStatus) && !allowVipUpcoming) {
        await transaction.rollback();
        if (tStatus === 'UPCOMING' && inVipEarlyWindow && !vipEarlyAccessGranted) {
          throw new ForbiddenException(
            'Giải đấu hiện đang trong khung giờ mở đăng ký sớm 24h dành riêng cho thành viên hạng Vàng & Pro',
          );
        }
        const reasonMap: Record<string, string> = {
          DRAFT: 'Giải đấu đang ở chế độ nháp, chưa mở đăng ký.',
          UPCOMING: 'Giải đấu chưa mở cổng đăng ký! Vui lòng đăng ký nhận thông báo khi mở.',
          ONGOING: 'Giải đấu đang diễn ra, đã đóng cổng đăng ký.',
          COMPLETED: 'Giải đấu đã kết thúc.',
          CANCELLED: 'Giải đấu đã bị hủy.',
        };
        throw new BadRequestException(reasonMap[tStatus] || `Giải đấu hiện không nhận đăng ký (${tStatus}).`);
      }

      if (tour.reg_time_state === 'BEFORE_OPEN') {
        if (inVipEarlyWindow) {
          if (!vipEarlyAccessGranted) {
            await transaction.rollback();
            throw new ForbiddenException(
              'Giải đấu hiện đang trong khung giờ mở đăng ký sớm 24h dành riêng cho thành viên hạng Vàng & Pro',
            );
          }
          // Thành viên GOLD / PRO hợp lệ trong khung giờ mở sớm VIP -> cho phép đăng ký & giữ suất VietQR ngay!
        } else {
          await transaction.rollback();
          throw new BadRequestException('Chưa đến thời gian mở cổng đăng ký giải đấu!');
        }
      }
      if (tour.reg_time_state === 'AFTER_DEADLINE') {
        await transaction.rollback();
        throw new BadRequestException('Đã hết hạn đăng ký tham gia giải đấu!');
      }

      // Kiểm tra trùng số điện thoại trong cùng giải đấu
      const dupReq = new sql.Request(transaction);
      dupReq.input('tid', sql.Int, tid);
      dupReq.input('phone', sql.VarChar(20), contactPhone);
      const dupRes = await dupReq.query(`
        SELECT TOP 1
          id, registration_code, team_name, captain_name, entry_fee_charged,
          status, payment_status, hold_expires_at,
          CASE
            WHEN status = 'PENDING_PAYMENT' AND hold_expires_at IS NOT NULL AND hold_expires_at > SYSDATETIME()
            THEN DATEDIFF(SECOND, SYSDATETIME(), hold_expires_at)
            ELSE 0
          END AS remaining_hold_seconds
        FROM dbo.tournament_registrations
        WHERE tournament_id = @tid
          AND contact_phone = @phone
          AND (
            status = 'CONFIRMED'
            OR (status = 'PENDING_PAYMENT' AND hold_expires_at > SYSDATETIME())
          )
        ORDER BY CASE WHEN status = 'CONFIRMED' THEN 0 ELSE 1 END, id DESC
      `);

      if (dupRes.recordset.length > 0) {
        const existingReg = dupRes.recordset[0];
        if (String(existingReg.status).toUpperCase() === 'CONFIRMED') {
          await transaction.rollback();
          throw new ConflictException('Số điện thoại này đã đăng ký đội thành công trong giải');
        }
        // Đang giữ chỗ hợp lệ -> trả lại đúng phiên giữ chỗ & VietQR cũ (KHÔNG tạo thêm hold chiếm 2 suất!)
        await transaction.commit();
        const holdExpStr = formatSqlDateTime(existingReg.hold_expires_at);
        const remSec = Number(existingReg.remaining_hold_seconds || 0);
        const qrPayment = await this.requestTournamentVietQR({
          registrationCode: existingReg.registration_code,
          tournamentId: tid,
          amount: Number(existingReg.entry_fee_charged || 0),
          description: existingReg.registration_code,
          expiresAt: holdExpStr,
          customerName: existingReg.captain_name,
        });
        return {
          success: true,
          reused_hold: true,
          registration_id: Number(existingReg.id),
          registration_code: existingReg.registration_code,
          registrationCode: existingReg.registration_code,
          tournament_id: tid,
          tournament_slug: tour.slug,
          status: 'PENDING_PAYMENT',
          payment_status: existingReg.payment_status || 'UNPAID',
          entry_fee_charged: Number(existingReg.entry_fee_charged || 0),
          hold_expires_at: holdExpStr,
          holdExpiresAt: holdExpStr,
          remaining_hold_seconds: remSec,
          remainingHoldSeconds: remSec,
          qr_payment: qrPayment,
          qrPayment,
          message: 'Bạn đang có phiên giữ chỗ thanh toán còn hiệu lực. Vui lòng hoàn tất chuyển khoản VietQR!',
        };
      }

      // Đếm số suất đang bị chiếm trực tiếp bằng SQL Lazy TTL (0 Cronjob!)
      const countReq = new sql.Request(transaction);
      countReq.input('tid', sql.Int, tid);
      const countRes = await countReq.query(`
        SELECT
          SUM(CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END) AS confirmed_count,
          SUM(CASE WHEN status = 'PENDING_PAYMENT' AND hold_expires_at > SYSDATETIME() THEN 1 ELSE 0 END) AS holding_count
        FROM dbo.tournament_registrations
        WHERE tournament_id = @tid
      `);

      const confirmedCount = Number(countRes.recordset[0]?.confirmed_count || 0);
      const holdingCount = Number(countRes.recordset[0]?.holding_count || 0);
      const occupiedSlots = confirmedCount + holdingCount;

      const entryFee = Number(tour.entry_fee || 0);
      const earlyBirdFee =
        tour.early_bird_fee !== null && tour.early_bird_fee !== undefined ? Number(tour.early_bird_fee) : null;
      const isEarlyBird = Boolean(tour.is_early_bird_active) && earlyBirdFee !== null;
      const entryFeeCharged = Math.max(0, isEarlyBird ? earlyBirdFee! : entryFee);
      const regCode = generateRegistrationCode();

      if (occupiedSlots >= maxParticipants) {
        if (!joinWaitlist) {
          await transaction.rollback();
          const msg =
            holdingCount > 0
              ? `Giải đấu hiện đã hết suất trống (${confirmedCount}/${maxParticipants} đã chốt, ${holdingCount} đội đang thanh toán giữ chỗ). Bạn có thể tham gia Danh sách chờ hoặc quay lại sau ít phút!`
              : `Giải đấu đã đủ ${maxParticipants}/${maxParticipants} đội tham gia! Bạn có thể chọn tham gia Danh sách chờ (Waitlist).`;
          throw new ConflictException(msg);
        }

        // Cho vào danh sách chờ WAITLIST
        const waitReq = new sql.Request(transaction);
        waitReq.input('tid', sql.Int, tid);
        waitReq.input('regCode', sql.VarChar(40), regCode);
        waitReq.input('userId', sql.Int, userId);
        waitReq.input('teamName', sql.NVarChar(120), teamName);
        waitReq.input('captainName', sql.NVarChar(120), captainName);
        waitReq.input('phone', sql.VarChar(20), contactPhone);
        waitReq.input('email', sql.VarChar(150), contactEmail);
        waitReq.input('membersJson', sql.NVarChar(sql.MAX), membersJson);
        waitReq.input('eloAvg', sql.Int, eloAvg);
        waitReq.input('notes', sql.NVarChar(500), notes);
        waitReq.input('fee', sql.Decimal(18, 2), entryFeeCharged);
        waitReq.input('attrCamp', sql.VarChar(60), attributionCampaignCode);
        waitReq.input('attrPlace', sql.VarChar(40), attributionPlacement);
        waitReq.input('attrVar', sql.VarChar(20), attributionVariant);

        const wRes = await waitReq.query(`
          INSERT INTO dbo.tournament_registrations (
            tournament_id, registration_code, user_id, team_name, captain_name,
            contact_phone, contact_email, members_json, elo_avg, notes,
            entry_fee_charged, hold_expires_at, status, payment_status,
            attribution_campaign_code, attribution_placement, attribution_variant,
            created_at, updated_at
          )
          OUTPUT INSERTED.id
          VALUES (
            @tid, @regCode, @userId, @teamName, @captainName,
            @phone, @email, @membersJson, @eloAvg, @notes,
            @fee, NULL, 'WAITLIST', 'UNPAID',
            @attrCamp, @attrPlace, @attrVar,
            SYSDATETIME(), SYSDATETIME()
          )
        `);
        await transaction.commit();
        return {
          success: true,
          registration_id: Number(wRes.recordset[0]?.id),
          registration_code: regCode,
          registrationCode: regCode,
          tournament_id: tid,
          tournament_slug: tour.slug,
          status: 'WAITLIST',
          payment_status: 'UNPAID',
          entry_fee_charged: entryFeeCharged,
          remaining_slots: 0,
          message: 'Đã ghi nhận đội vào Danh sách chờ (WAITLIST)! Ban tổ chức sẽ liên hệ ngay khi có suất trống.',
        };
      }

      // Có suất trống -> Chèn đăng ký
      const insReq = new sql.Request(transaction);
      insReq.input('tid', sql.Int, tid);
      insReq.input('regCode', sql.VarChar(40), regCode);
      insReq.input('userId', sql.Int, userId);
      insReq.input('teamName', sql.NVarChar(120), teamName);
      insReq.input('captainName', sql.NVarChar(120), captainName);
      insReq.input('phone', sql.VarChar(20), contactPhone);
      insReq.input('email', sql.VarChar(150), contactEmail);
      insReq.input('membersJson', sql.NVarChar(sql.MAX), membersJson);
      insReq.input('eloAvg', sql.Int, eloAvg);
      insReq.input('notes', sql.NVarChar(500), notes);
      insReq.input('fee', sql.Decimal(18, 2), entryFeeCharged);
      insReq.input('attrCamp', sql.VarChar(60), attributionCampaignCode);
      insReq.input('attrPlace', sql.VarChar(40), attributionPlacement);
      insReq.input('attrVar', sql.VarChar(20), attributionVariant);

      if (entryFeeCharged === 0) {
        // Giải miễn phí -> Xác nhận ngay (CONFIRMED / FREE)
        const freeRes = await insReq.query(`
          INSERT INTO dbo.tournament_registrations (
            tournament_id, registration_code, user_id, team_name, captain_name,
            contact_phone, contact_email, members_json, elo_avg, notes,
            entry_fee_charged, hold_expires_at, status, payment_status,
            attribution_campaign_code, attribution_placement, attribution_variant,
            created_at, updated_at
          )
          OUTPUT INSERTED.id, INSERTED.created_at
          VALUES (
            @tid, @regCode, @userId, @teamName, @captainName,
            @phone, @email, @membersJson, @eloAvg, @notes,
            0, NULL, 'CONFIRMED', 'FREE',
            @attrCamp, @attrPlace, @attrVar,
            SYSDATETIME(), SYSDATETIME()
          )
        `);

        const newConfirmedCount = confirmedCount + 1;
        if (newConfirmedCount >= maxParticipants) {
          const fullReq = new sql.Request(transaction);
          fullReq.input('tid', sql.Int, tid);
          await fullReq.query(`UPDATE dbo.tournaments SET status = 'FULL', updated_at = SYSDATETIME() WHERE id = @tid`);
        }

        await transaction.commit();
        updatedTournamentId = tid;
        confirmedNow = true;
        confirmedFreeMeta = {
          registrationId: Number(freeRes.recordset[0]?.id),
          registrationCode: regCode,
          tournamentId: tid,
          tournamentSlug: String(tour.slug || ''),
          tournamentTitle: String(tour.title || ''),
          sportType: String(tour.sport_type || ''),
          branchId: Number(tour.branch_id),
          eventStartAt: formatSqlDateTime(tour.event_start_at),
          eventEndAt: formatSqlDateTime(tour.event_end_at),
          rulesMarkdown: tour.rules_markdown || null,
        };

        const checkinTicket = {
          registration_code: regCode,
          registrationCode: regCode,
          tournament_id: tid,
          tournament_slug: tour.slug,
          tournament_title: tour.title,
          sport_type: tour.sport_type,
          branch_name: resolveBranchName(Number(tour.branch_id)),
          event_start_at: formatSqlDateTime(tour.event_start_at),
          team_name: teamName,
          captain_name: captainName,
          status: 'CONFIRMED',
          payment_status: 'FREE',
          qr_ticket_payload: `SPORTY_TEAM:${regCode}:${tour.slug}`,
        };

        resultPayload = {
          success: true,
          registration_id: Number(freeRes.recordset[0]?.id),
          registration_code: regCode,
          registrationCode: regCode,
          tournament_id: tid,
          tournament_slug: tour.slug,
          team_name: teamName,
          captain_name: captainName,
          status: 'CONFIRMED',
          payment_status: 'FREE',
          paymentStatus: 'FREE',
          entry_fee_charged: 0,
          entryFeeCharged: 0,
          remaining_slots: Math.max(0, maxParticipants - (occupiedSlots + 1)),
          checkin_ticket: checkinTicket,
          checkinTicket,
          message: `Đăng ký đội "${teamName}" thành công (Miễn phí lệ phí)!`,
        };
      } else {
        // Giải có lệ phí -> Giữ suất 10 phút bằng SQL Lazy TTL (hold_expires_at = SYSDATETIME() + 10m)
        const holdRes = await insReq.query(`
          INSERT INTO dbo.tournament_registrations (
            tournament_id, registration_code, user_id, team_name, captain_name,
            contact_phone, contact_email, members_json, elo_avg, notes,
            entry_fee_charged, hold_expires_at, status, payment_status,
            attribution_campaign_code, attribution_placement, attribution_variant,
            created_at, updated_at
          )
          OUTPUT INSERTED.id, INSERTED.hold_expires_at
          VALUES (
            @tid, @regCode, @userId, @teamName, @captainName,
            @phone, @email, @membersJson, @eloAvg, @notes,
            @fee, DATEADD(MINUTE, 10, SYSDATETIME()), 'PENDING_PAYMENT', 'UNPAID',
            @attrCamp, @attrPlace, @attrVar,
            SYSDATETIME(), SYSDATETIME()
          )
        `);

        // Nếu trước đó giải bị đánh dấu FULL nhưng vừa có suất trống mở lại (nhờ Lazy TTL), giữ/khôi phục REGISTRATION_OPEN
        if (tStatus === 'FULL' && confirmedCount < maxParticipants) {
          const reopenReq = new sql.Request(transaction);
          reopenReq.input('tid', sql.Int, tid);
          await reopenReq.query(
            `UPDATE dbo.tournaments SET status = 'REGISTRATION_OPEN', updated_at = SYSDATETIME() WHERE id = @tid`,
          );
        }

        await transaction.commit();
        updatedTournamentId = tid;

        const holdExpiresAt = formatSqlDateTime(holdRes.recordset[0]?.hold_expires_at);
        shouldCallVietQR = {
          registrationCode: regCode,
          tournamentId: tid,
          amount: entryFeeCharged,
          expiresAt: holdExpiresAt,
          customerName: captainName,
        };

        resultPayload = {
          success: true,
          registration_id: Number(holdRes.recordset[0]?.id),
          registration_code: regCode,
          registrationCode: regCode,
          tournament_id: tid,
          tournament_slug: tour.slug,
          team_name: teamName,
          captain_name: captainName,
          status: 'PENDING_PAYMENT',
          payment_status: 'UNPAID',
          paymentStatus: 'UNPAID',
          entry_fee_charged: entryFeeCharged,
          entryFeeCharged: entryFeeCharged,
          is_early_bird_applied: isEarlyBird,
          hold_expires_at: holdExpiresAt,
          holdExpiresAt,
          remaining_hold_seconds: 600,
          remainingHoldSeconds: 600,
          remaining_slots: Math.max(0, maxParticipants - (occupiedSlots + 1)),
          message: `Đã giữ suất thi đấu trong 10 phút! Vui lòng quét mã VietQR để hoàn tất lệ phí ${entryFeeCharged.toLocaleString('vi-VN')}đ.`,
        };
      }
    } catch (err) {
      try {
        await transaction.rollback();
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    // Thực hiện các tác vụ ngoài DB transaction (HTTP VietQR + Socket.io + Linked Banner Sync)
    if (shouldCallVietQR) {
      const qrPayment = await this.requestTournamentVietQR(shouldCallVietQR);
      resultPayload.qr_payment = qrPayment;
      resultPayload.qrPayment = qrPayment;
    }

    if (updatedTournamentId !== null) {
      const liveSlots = await this.emitLiveSlotsForTournament(updatedTournamentId);
      if (confirmedNow && confirmedFreeMeta) {
        await this.syncLinkedCampaignSlotsMetadata(updatedTournamentId);
        // Phase 4: Gửi Email vé QR xác nhận + kiểm tra FOMO <= 2 suất + thưởng +50 điểm Loyalty
        this.notificationsService
          .enqueueTournamentConfirmedEmail({
            ...confirmedFreeMeta,
            teamName,
            captainName,
            contactEmail,
            contactPhone,
            userId,
            entryFeeCharged: 0,
          })
          .catch(() => null);
        if (liveSlots && liveSlots.remainingSlots > 0 && liveSlots.remainingSlots <= 2) {
          this.notificationsService
            .triggerLowSlotsFomo(
              {
                id: confirmedFreeMeta.tournamentId,
                slug: confirmedFreeMeta.tournamentSlug,
                title: confirmedFreeMeta.tournamentTitle,
                sport_type: confirmedFreeMeta.sportType,
              },
              liveSlots.remainingSlots,
            )
            .catch(() => null);
        }
        if (userId) {
          this.retentionService
            .handleTournamentConfirmedPostActions({
              registrationId: confirmedFreeMeta.registrationId,
              registrationCode: confirmedFreeMeta.registrationCode,
              userId,
              paidAmount: 0,
              tournamentTitle: confirmedFreeMeta.tournamentTitle,
            })
            .catch(() => null);
        }
      }
    }

    return resultPayload;
  }

  /**
   * 5. Xử lý xác nhận thanh toán giải đấu (RabbitMQ 'tournament.payment.confirmed' & REST Fallback)
   * - Case 1 (ConfirmedCount < max_participants): Xác nhận CONFIRMED/PAID kể cả khi trễ hơn 10 phút TTL một chút!
   * - Case 2 (ConfirmedCount >= max_participants): OVERBOOKED_CREDITED -> tự động cấp mã COURT_CREDIT 105% (CR105_{6hex})!
   */
  async handleTournamentPaymentConfirmed(event: any) {
    await this.ensureSchema();

    const rawRegCode =
      event?.registrationCode ?? event?.registration_code ?? event?.bookingCode ?? event?.booking_code;
    const registrationCode = String(rawRegCode || '').trim().toUpperCase();
    if (!registrationCode) {
      return { handled: false, reason: 'MISSING_REGISTRATION_CODE' };
    }

    const paidAmount = Number(event?.amount ?? event?.paidAmount ?? event?.paid_amount ?? 0);
    const transactionId =
      String(event?.transactionId ?? event?.transaction_id ?? event?.rawReference ?? `TX_${Date.now()}`)
        .trim()
        .slice(0, 100);

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);

    let tid: number | null = null;
    let regIdCaptured: number | null = null;
    let regUserId: number | null = null;
    let regContactEmail: string | null = null;
    let regContactPhone: string | null = null;
    let regCaptainName = '';
    let tourSlug: string | null = null;
    let tourTitle = '';
    let tourSportType = '';
    let tourBranchId = 1;
    let tourEventStartAt: string | null = null;
    let tourEventEndAt: string | null = null;
    let tourRulesMarkdown: string | null = null;
    let finalStatus = '';
    let finalPaymentStatus = '';
    let teamName = '';
    let entryFeeCharged = 0;
    let issuedCreditCode: string | null = null;
    let creditAmount: number | null = null;
    let isIdempotentSkip = false;

    try {
      // Tra cứu registration_id & tournament_id trước để khóa đúng row dbo.tournaments theo thứ tự lock chuẩn
      const lookupReq = new sql.Request(transaction);
      lookupReq.input('code', sql.VarChar(40), registrationCode);
      const lookupRes = await lookupReq.query(`
        SELECT TOP 1 id, tournament_id FROM dbo.tournament_registrations WHERE UPPER(registration_code) = @code
      `);
      if (!lookupRes.recordset.length) {
        await transaction.rollback();
        this.logger.warn(`[TournamentPayment] Không tìm thấy đơn đăng ký ${registrationCode}`);
        return { handled: false, reason: 'REGISTRATION_NOT_FOUND', registrationCode };
      }

      tid = Number(lookupRes.recordset[0].tournament_id);
      const regId = Number(lookupRes.recordset[0].id);
      regIdCaptured = regId;

      // Khóa parent tournament row trước (UPDLOCK, HOLDLOCK) -> chống race-condition tuyệt đối với registerTeam()
      const lockTourReq = new sql.Request(transaction);
      lockTourReq.input('tid', sql.Int, tid);
      const tourRes = await lockTourReq.query(`
        SELECT TOP 1 id, slug, title, sport_type, branch_id, event_start_at, event_end_at, rules_markdown,
                     max_participants, status, linked_campaign_code
        FROM dbo.tournaments WITH (UPDLOCK, HOLDLOCK)
        WHERE id = @tid
      `);
      if (!tourRes.recordset.length) {
        await transaction.rollback();
        return { handled: false, reason: 'TOURNAMENT_NOT_FOUND', registrationCode };
      }
      const tour = tourRes.recordset[0];
      tourSlug = String(tour.slug || '');
      tourTitle = String(tour.title || '');
      tourSportType = String(tour.sport_type || '');
      tourBranchId = Number(tour.branch_id || 1);
      tourEventStartAt = formatSqlDateTime(tour.event_start_at);
      tourEventEndAt = formatSqlDateTime(tour.event_end_at);
      tourRulesMarkdown = tour.rules_markdown || null;
      const maxParticipants = Number(tour.max_participants || 16);

      // Đọc lại registration row dưới khóa
      const regReq = new sql.Request(transaction);
      regReq.input('regId', sql.Int, regId);
      const regRes = await regReq.query(`
        SELECT TOP 1 * FROM dbo.tournament_registrations WITH (UPDLOCK, HOLDLOCK) WHERE id = @regId
      `);
      const reg = regRes.recordset[0];
      const curStatus = String(reg.status || '').toUpperCase();
      teamName = String(reg.team_name || '');
      regCaptainName = String(reg.captain_name || '');
      regContactEmail = reg.contact_email || null;
      regContactPhone = reg.contact_phone || null;
      regUserId = reg.user_id !== null && reg.user_id !== undefined ? Number(reg.user_id) : null;
      entryFeeCharged = Number(reg.entry_fee_charged || 0);

      // Idempotency: đã xử lý CONFIRMED hoặc OVERBOOKED_CREDITED trước đó
      if (['CONFIRMED', 'OVERBOOKED_CREDITED'].includes(curStatus)) {
        isIdempotentSkip = true;
        finalStatus = curStatus;
        finalPaymentStatus = String(reg.payment_status || '');
        issuedCreditCode = reg.issued_credit_code || null;
        await transaction.commit();
        return {
          handled: true,
          idempotent: true,
          registrationCode,
          status: finalStatus,
          paymentStatus: finalPaymentStatus,
          issuedCreditCode,
        };
      }

      if (paidAmount < entryFeeCharged) {
        await transaction.rollback();
        this.logger.warn(
          `[TournamentPayment] Số tiền chuyển (${paidAmount}) nhỏ hơn lệ phí yêu cầu (${entryFeeCharged}) cho ${registrationCode}`,
        );
        return {
          handled: false,
          reason: 'UNDERPAID',
          registrationCode,
          paidAmount,
          expectedAmount: entryFeeCharged,
        };
      }

      // Đếm số đội đã CONFIRMED thực tế (chỉ tính CONFIRMED!)
      const cntReq = new sql.Request(transaction);
      cntReq.input('tid', sql.Int, tid);
      const cntRes = await cntReq.query(`
        SELECT COUNT(*) AS confirmed_count
        FROM dbo.tournament_registrations
        WHERE tournament_id = @tid AND status = 'CONFIRMED'
      `);
      const confirmedCount = Number(cntRes.recordset[0]?.confirmed_count || 0);

      if (confirmedCount < maxParticipants) {
        // === CASE 1: Vẫn còn suất chưa chốt -> Xác nhận CONFIRMED / PAID (kể cả khi thanh toán trễ nhẹ sau 10p TTL!) ===
        finalStatus = 'CONFIRMED';
        finalPaymentStatus = 'PAID';

        const updRegReq = new sql.Request(transaction);
        updRegReq.input('regId', sql.Int, regId);
        updRegReq.input('txId', sql.VarChar(100), transactionId);
        await updRegReq.query(`
          UPDATE dbo.tournament_registrations
          SET status = 'CONFIRMED',
              payment_status = 'PAID',
              hold_expires_at = NULL,
              payment_transaction_id = @txId,
              updated_at = SYSDATETIME()
          WHERE id = @regId
        `);

        if (confirmedCount + 1 >= maxParticipants) {
          const fullReq = new sql.Request(transaction);
          fullReq.input('tid', sql.Int, tid);
          await fullReq.query(
            `UPDATE dbo.tournaments SET status = 'FULL', updated_at = SYSDATETIME() WHERE id = @tid AND status NOT IN ('CANCELLED', 'COMPLETED')`,
          );
        }

        await transaction.commit();
      } else {
        // === CASE 2: Giải đã đủ số đội CONFIRMED -> OVERBOOKED_CREDITED + Cấp mã tín dụng đặt sân 105% (COURT_CREDIT) ===
        finalStatus = 'OVERBOOKED_CREDITED';
        finalPaymentStatus = 'CREDITED_105';
        creditAmount = Math.round(entryFeeCharged * 1.05);
        issuedCreditCode = generateCreditCode();

        const insCreditReq = new sql.Request(transaction);
        insCreditReq.input('code', sql.NVarChar(50), issuedCreditCode);
        insCreditReq.input('voucherCode', sql.VarChar(64), issuedCreditCode);
        insCreditReq.input(
          'desc',
          sql.NVarChar(255),
          `Tín dụng đặt sân 105% hoàn tự động do giải "${String(tour.title || '').slice(0, 120)}" đã đủ suất (${registrationCode})`.slice(
            0,
            255,
          ),
        );
        insCreditReq.input('fixedAmt', sql.Decimal(18, 2), creditAmount);
        insCreditReq.input('boundPhone', sql.VarChar(20), reg.contact_phone || null);
        insCreditReq.input('boundUserId', sql.Int, reg.user_id !== null && reg.user_id !== undefined ? Number(reg.user_id) : null);
        insCreditReq.input('srcRegCode', sql.VarChar(40), registrationCode);

        await insCreditReq.query(`
          INSERT INTO dbo.promotions (
            code, voucher_code, description,
            campaign_type, display_mode, discount_mode,
            discount_percentage, discount_percent, fixed_discount_amount,
            min_order_amount, usage_limit, used_count, revenue_generated,
            start_date, end_date, start_at, end_at,
            price_floor_pct, allow_floor_override,
            bound_phone, bound_user_id, source_registration_code,
            is_active, lifecycle_status, created_at, updated_at
          )
          VALUES (
            @code, @voucherCode, @desc,
            'PROMOTION', 'LIVE', 'COURT_CREDIT',
            0, 0, @fixedAmt,
            0, 1, 0, 0,
            CAST(SYSDATETIME() AS DATE), CAST(DATEADD(DAY, 90, SYSDATETIME()) AS DATE),
            SYSDATETIME(), DATEADD(DAY, 90, SYSDATETIME()),
            0.0, 1,
            @boundPhone, @boundUserId, @srcRegCode,
            1, 'ACTIVE', GETDATE(), GETDATE()
          )
        `);

        const updRegReq = new sql.Request(transaction);
        updRegReq.input('regId', sql.Int, regId);
        updRegReq.input('txId', sql.VarChar(100), transactionId);
        updRegReq.input('creditCode', sql.VarChar(50), issuedCreditCode);
        await updRegReq.query(`
          UPDATE dbo.tournament_registrations
          SET status = 'OVERBOOKED_CREDITED',
              payment_status = 'CREDITED_105',
              hold_expires_at = NULL,
              payment_transaction_id = @txId,
              issued_credit_code = @creditCode,
              updated_at = SYSDATETIME()
          WHERE id = @regId
        `);

        await transaction.commit();
      }
    } catch (err) {
      try {
        await transaction.rollback();
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    if (!isIdempotentSkip && tid !== null) {
      this.courtStatusGateway.broadcastTournamentRegistrationPaid({
        tournamentId: tid,
        slug: tourSlug,
        registrationCode,
        status: finalStatus,
        paymentStatus: finalPaymentStatus,
        teamName,
        entryFeeCharged,
        issuedCreditCode,
        creditAmount,
        paymentTransactionId: transactionId,
      });

      const liveSlots = await this.emitLiveSlotsForTournament(tid);
      if (finalStatus === 'CONFIRMED') {
        await this.syncLinkedCampaignSlotsMetadata(tid);

        // Phase 4: Gửi Email vé QR xác nhận qua RabbitMQ + Trigger LOW_SLOTS_FOMO (<= 2 suất) + +50 Loyalty & Referral
        this.notificationsService
          .enqueueTournamentConfirmedEmail({
            tournamentId: tid,
            tournamentSlug: tourSlug || '',
            tournamentTitle: tourTitle,
            sportType: tourSportType,
            branchId: tourBranchId,
            eventStartAt: tourEventStartAt,
            eventEndAt: tourEventEndAt,
            rulesMarkdown: tourRulesMarkdown,
            registrationCode,
            teamName,
            captainName: regCaptainName,
            contactEmail: regContactEmail,
            contactPhone: regContactPhone,
            userId: regUserId,
            entryFeeCharged: paidAmount || entryFeeCharged,
          })
          .catch(() => null);

        if (liveSlots && liveSlots.remainingSlots > 0 && liveSlots.remainingSlots <= 2) {
          this.notificationsService
            .triggerLowSlotsFomo(
              {
                id: tid,
                slug: tourSlug || '',
                title: tourTitle,
                sport_type: tourSportType,
              },
              liveSlots.remainingSlots,
            )
            .catch(() => null);
        }

        if (regUserId && regIdCaptured) {
          await this.retentionService
            .handleTournamentConfirmedPostActions({
              registrationId: regIdCaptured,
              registrationCode,
              userId: regUserId,
              paidAmount: paidAmount || entryFeeCharged,
              tournamentTitle: tourTitle,
            })
            .catch(() => null);
        }
      } else if (finalStatus === 'OVERBOOKED_CREDITED' && regUserId && issuedCreditCode) {
        await this.notificationsService
          .notifyCourtCredit105({
            userId: regUserId,
            creditCode: issuedCreditCode,
            creditAmount: Number(creditAmount || 0),
            tournamentTitle: tourTitle,
            registrationCode,
            reason: 'OVERBOOKED',
          })
          .catch(() => null);
      }

      this.logger.log(
        `[TournamentPayment] Xử lý xong ${registrationCode} -> status=${finalStatus}, payment=${finalPaymentStatus}, credit=${issuedCreditCode || '-'} (tx=${transactionId})`,
      );
    }

    return {
      handled: true,
      idempotent: isIdempotentSkip,
      registrationCode,
      registration_code: registrationCode,
      tournamentId: tid,
      status: finalStatus,
      paymentStatus: finalPaymentStatus,
      payment_status: finalPaymentStatus,
      issuedCreditCode,
      issued_credit_code: issuedCreditCode,
      creditAmount,
      credit_amount: creditAmount,
    };
  }

  /**
   * 6. PUBLIC POST /api/tournaments/registrations/:code/request-bank-refund
   * Khóa chống double-spend nguyên tử: kiểm tra used_count = 0 trên mã CR105, thu hồi ngay mã CR105
   * rồi mới chuyển payment_status -> BANK_REFUND_PENDING!
   */
  async requestBankRefund(registrationCode: string, body: any, authorization?: string) {
    await this.ensureSchema();
    const cleanCode = String(registrationCode || '').trim().toUpperCase();
    if (!cleanCode) throw new BadRequestException('Thiếu mã đăng ký (registrationCode)!');

    const claims = parseAuthClaimsOptional(authorization);
    const providedPhoneRaw = body?.phone ?? body?.contact_phone ?? body?.contactPhone;
    const providedLast4 = body?.phoneLast4 ?? body?.phone_last4;
    const bankInfoNote = String(
      body?.bank_info ?? body?.bankInfo ?? body?.bankAccount ?? body?.notes ?? '',
    )
      .trim()
      .slice(0, 200);

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);

    try {
      const regReq = new sql.Request(transaction);
      regReq.input('code', sql.VarChar(40), cleanCode);
      const regRes = await regReq.query(`
        SELECT TOP 1 * FROM dbo.tournament_registrations WITH (UPDLOCK, HOLDLOCK)
        WHERE UPPER(registration_code) = @code
      `);
      if (!regRes.recordset.length) {
        await transaction.rollback();
        throw new NotFoundException(`Không tìm thấy đơn đăng ký "${cleanCode}"!`);
      }
      const reg = regRes.recordset[0];
      const regPhone = String(reg.contact_phone || '').trim();

      let authorized = false;
      if (claims?.isAdmin) {
        authorized = true;
      } else if (claims?.userId && reg.user_id && Number(claims.userId) === Number(reg.user_id)) {
        authorized = true;
      } else if (providedPhoneRaw && String(providedPhoneRaw).trim()) {
        try {
          if (normalizeVnPhone(providedPhoneRaw) === regPhone) authorized = true;
        } catch {
          const digits = String(providedPhoneRaw).replace(/\D/g, '');
          if (digits.length === 4 && regPhone.endsWith(digits)) authorized = true;
        }
      } else if (providedLast4 && String(providedLast4).trim()) {
        const last4 = String(providedLast4).replace(/\D/g, '');
        if (last4.length === 4 && regPhone.endsWith(last4)) authorized = true;
      }

      if (!authorized) {
        await transaction.rollback();
        throw new ForbiddenException(
          'Xác thực không hợp lệ! Vui lòng nhập đúng số điện thoại đã đăng ký giải đấu để yêu cầu hoàn tiền ngân hàng.',
        );
      }

      const curPayStatus = String(reg.payment_status || '').toUpperCase();
      if (curPayStatus === 'BANK_REFUND_PENDING' || curPayStatus === 'BANK_REFUNDED') {
        await transaction.commit();
        return {
          success: true,
          idempotent: true,
          registration_code: reg.registration_code,
          payment_status: curPayStatus,
          revoked_credit_code: reg.issued_credit_code || null,
          message:
            curPayStatus === 'BANK_REFUNDED'
              ? 'Yêu cầu hoàn tiền ngân hàng đã được xử lý xong trước đó.'
              : 'Yêu cầu hoàn tiền ngân hàng của bạn đang được xử lý.',
        };
      }

      if (curPayStatus !== 'CREDITED_105' || !reg.issued_credit_code) {
        await transaction.rollback();
        throw new BadRequestException(
          `Đơn đăng ký "${cleanCode}" không ở trạng thái bảo lưu tín dụng 105% (hiện tại: ${curPayStatus}) nên không thể chuyển hoàn tiền ngân hàng!`,
        );
      }

      const creditCode = String(reg.issued_credit_code).trim().toUpperCase();
      const promoReq = new sql.Request(transaction);
      promoReq.input('creditCode', sql.NVarChar(50), creditCode);
      const promoRes = await promoReq.query(`
        SELECT TOP 1 id, ISNULL(used_count, 0) AS used_count, is_active, lifecycle_status
        FROM dbo.promotions WITH (UPDLOCK, HOLDLOCK)
        WHERE UPPER(code) = @creditCode OR UPPER(voucher_code) = @creditCode
      `);

      if (!promoRes.recordset.length) {
        await transaction.rollback();
        throw new BadRequestException(`Không tìm thấy mã tín dụng "${creditCode}" trong hệ thống!`);
      }

      const promo = promoRes.recordset[0];
      if (Number(promo.used_count || 0) > 0) {
        await transaction.rollback();
        throw new ConflictException(
          `Mã tín dụng đặt sân "${creditCode}" đã được sử dụng! Không thể yêu cầu hoàn tiền ngân hàng (chống hoàn tiền kép).`,
        );
      }

      // Thu hồi tức thì mã tín dụng đặt sân 105% trước khi chuyển trạng thái hoàn tiền ngân hàng
      const revokeReq = new sql.Request(transaction);
      revokeReq.input('promoId', sql.Int, Number(promo.id));
      await revokeReq.query(`
        UPDATE dbo.promotions
        SET is_active = 0,
            lifecycle_status = 'REVOKED',
            updated_at = GETDATE()
        WHERE id = @promoId
      `);

      const updRegReq = new sql.Request(transaction);
      updRegReq.input('regId', sql.Int, Number(reg.id));
      updRegReq.input('bankNote', sql.NVarChar(500), bankInfoNote ? `[BankRefund] ${bankInfoNote}` : null);
      await updRegReq.query(`
        UPDATE dbo.tournament_registrations
        SET payment_status = 'BANK_REFUND_PENDING',
            notes = CASE
              WHEN @bankNote IS NOT NULL THEN LEFT(COALESCE(notes + N' | ', N'') + @bankNote, 500)
              ELSE notes
            END,
            updated_at = SYSDATETIME()
        WHERE id = @regId
      `);

      await transaction.commit();

      return {
        success: true,
        registration_code: reg.registration_code,
        registrationCode: reg.registration_code,
        payment_status: 'BANK_REFUND_PENDING',
        paymentStatus: 'BANK_REFUND_PENDING',
        revoked_credit_code: creditCode,
        revokedCreditCode: creditCode,
        message: `Đã thu hồi mã tín dụng "${creditCode}" và ghi nhận yêu cầu hoàn tiền về tài khoản ngân hàng!`,
      };
    } catch (err) {
      try {
        await transaction.rollback();
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  // =========================================================================
  // ADMIN TOURNAMENT MANAGEMENT APIs (Role 1 JWT)
  // =========================================================================

  /**
   * ADMIN: GET /api/admin/tournaments
   */
  async listAdminTournaments() {
    await this.ensureSchema();

    const rows = await executeQuery(`
      SELECT
        t.*,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'CONFIRMED') AS confirmed_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'PENDING_PAYMENT' AND r.hold_expires_at > SYSDATETIME()) AS holding_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'WAITLIST') AS waitlist_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'OVERBOOKED_CREDITED') AS overbooked_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.payment_status = 'BANK_REFUND_PENDING') AS bank_refund_pending_count,
        CASE
          WHEN t.early_bird_fee IS NOT NULL AND t.early_bird_deadline IS NOT NULL AND SYSDATETIME() <= t.early_bird_deadline THEN 1
          ELSE 0
        END AS is_early_bird_active,
        DATEADD(HOUR, -ISNULL(t.vip_early_access_hours, 24), t.registration_open_at) AS vip_early_access_start_at,
        CASE
          WHEN ISNULL(t.vip_early_access_hours, 24) > 0
           AND t.status IN ('UPCOMING', 'REGISTRATION_OPEN')
           AND SYSDATETIME() >= DATEADD(HOUR, -ISNULL(t.vip_early_access_hours, 24), t.registration_open_at)
           AND SYSDATETIME() < t.registration_open_at
          THEN 1
          ELSE 0
        END AS is_vip_early_access_window,
        DATEDIFF(HOUR, SYSDATETIME(), t.registration_deadline) AS hours_until_deadline
      FROM dbo.tournaments t
      ORDER BY t.id DESC
    `);

    const ids = rows.map((r: any) => Number(r.id));
    const blocksMap = await this.fetchCourtBlocksMap(ids);
    const tournaments = rows.map((r: any) =>
      this.formatTournamentRow(r, blocksMap.get(Number(r.id)) || [], true),
    );

    const lowRegAlertCount = tournaments.filter((t) => t.low_registration_alert).length;
    const bankRefundPendingTotal = tournaments.reduce(
      (sum, t) => sum + Number(t.bank_refund_pending_count || 0),
      0,
    );

    return {
      success: true,
      count: tournaments.length,
      low_registration_alert_count: lowRegAlertCount,
      bank_refund_pending_total: bankRefundPendingTotal,
      tournaments,
      data: tournaments,
    };
  }

  private normalizeCourtBlocksInput(rawBlocks: any): Array<{
    court_id: number;
    block_date: string;
    start_time: string;
    end_time: string;
    notes: string | null;
  }> {
    if (!Array.isArray(rawBlocks)) return [];
    const normalized: Array<{
      court_id: number;
      block_date: string;
      start_time: string;
      end_time: string;
      notes: string | null;
    }> = [];

    for (const blk of rawBlocks) {
      if (!blk) continue;
      const courtId = Number(blk.court_id ?? blk.courtId ?? blk.field_id ?? blk.fieldId);
      const blockDate = String(blk.block_date ?? blk.blockDate ?? blk.date ?? '').trim().slice(0, 10);
      const startTime = normalizeTimeHHMMSS(blk.start_time ?? blk.startTime);
      const endTime = normalizeTimeHHMMSS(blk.end_time ?? blk.endTime);
      if (!Number.isFinite(courtId) || courtId <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(blockDate)) {
        throw new BadRequestException('Thông tin chặn sân (court_id, block_date, start_time, end_time) không hợp lệ!');
      }
      if (startTime >= endTime) {
        throw new BadRequestException(
          `Khung giờ chặn sân không hợp lệ (${startTime.slice(0, 5)} - ${endTime.slice(0, 5)}): giờ bắt đầu phải nhỏ hơn giờ kết thúc!`,
        );
      }
      normalized.push({
        court_id: courtId,
        block_date: blockDate,
        start_time: startTime,
        end_time: endTime,
        notes: blk.notes ? String(blk.notes).trim().slice(0, 200) : null,
      });
    }
    return normalized;
  }

  private async detectBookingOverlapWarnings(
    blocks: Array<{ court_id: number; block_date: string; start_time: string; end_time: string }>,
  ) {
    const warnings: any[] = [];
    for (const blk of blocks) {
      const overlaps = await executeQuery(
        `
        SELECT DISTINCT b.id, b.booking_code, b.field_id, b.field_name, b.booking_date,
               b.start_time, b.end_time, b.booking_status, b.payment_status, b.customer_name, b.customer_phone
        FROM dbo.bookings b
        LEFT JOIN dbo.booking_items bi ON bi.booking_id = b.id
        WHERE b.field_id = @courtId
          AND b.booking_date = @blockDate
          AND b.booking_status NOT IN (N'Đã huỷ', N'Đã hủy', 'cancelled', N'Hết hạn')
          AND COALESCE(bi.start_time, b.start_time) < CAST(@endTime AS TIME)
          AND COALESCE(bi.end_time, b.end_time) > CAST(@startTime AS TIME)
        `,
        {
          courtId: { type: sql.Int, value: blk.court_id },
          blockDate: { type: sql.Date, value: blk.block_date },
          startTime: { type: sql.VarChar(10), value: blk.start_time },
          endTime: { type: sql.VarChar(10), value: blk.end_time },
        },
      );
      for (const o of overlaps) {
        warnings.push({
          court_id: blk.court_id,
          block_date: blk.block_date,
          block_window: `${blk.start_time.slice(0, 5)}-${blk.end_time.slice(0, 5)}`,
          booking_id: Number(o.id),
          booking_code: o.booking_code,
          field_name: o.field_name || `Sân #${blk.court_id}`,
          booking_status: o.booking_status,
          payment_status: o.payment_status,
          customer_name: o.customer_name || null,
          message: `Cảnh báo: Sân #${blk.court_id} ngày ${blk.block_date} (${blk.start_time.slice(0, 5)}-${blk.end_time.slice(0, 5)}) trùng với đơn đặt sân ${o.booking_code} (${o.payment_status}).`,
        });
      }
    }
    return warnings;
  }

  /**
   * ADMIN: POST /api/admin/tournaments
   */
  async createTournament(body: any) {
    await this.ensureSchema();

    const title = String(body?.title ?? '').trim().slice(0, 200);
    const sportType = String(body?.sport_type ?? body?.sportType ?? '').trim().slice(0, 50);
    const branchId = Number(body?.branch_id ?? body?.branchId);
    if (!title || !sportType || !Number.isFinite(branchId) || branchId <= 0) {
      throw new BadRequestException('Vui lòng điền đầy đủ Tiêu đề giải đấu, Bộ môn và Chi nhánh!');
    }

    const eventType = String(body?.event_type ?? body?.eventType ?? 'TOURNAMENT').trim().toUpperCase();
    if (!(ALLOWED_EVENT_TYPES as readonly string[]).includes(eventType)) {
      throw new BadRequestException(`event_type không hợp lệ: ${eventType}`);
    }
    const format = String(body?.format ?? 'KNOCKOUT').trim().toUpperCase();
    if (!(ALLOWED_TOURNAMENT_FORMATS as readonly string[]).includes(format)) {
      throw new BadRequestException(`format không hợp lệ: ${format}`);
    }
    const status = String(body?.status ?? 'DRAFT').trim().toUpperCase();
    if (!(ALLOWED_TOURNAMENT_STATUSES as readonly string[]).includes(status)) {
      throw new BadRequestException(`status không hợp lệ: ${status}`);
    }

    const baseSlug = slugifyVietnamese(body?.slug || title);
    let slug = baseSlug;
    const existingSlug = await executeQuery('SELECT id FROM dbo.tournaments WHERE slug = @slug', {
      slug: { type: sql.VarChar(120), value: slug },
    });
    if (existingSlug.length > 0) {
      slug = `${baseSlug.slice(0, 108)}-${crypto.randomBytes(2).toString('hex')}`;
    }

    const entryFee = Math.max(0, Number(body?.entry_fee ?? body?.entryFee ?? 0));
    const rawEbFee = body?.early_bird_fee ?? body?.earlyBirdFee;
    const earlyBirdFee =
      rawEbFee !== undefined && rawEbFee !== null && String(rawEbFee).trim() !== ''
        ? Math.max(0, Number(rawEbFee))
        : null;
    const earlyBirdDeadline = parseToLocalSqlDateTime(
      body?.early_bird_deadline ?? body?.earlyBirdDeadline,
      true,
    );

    const maxParticipants = Math.max(
      2,
      Math.round(Number(body?.max_participants ?? body?.maxParticipants ?? 16)),
    );
    const defaultMin = Math.min(4, maxParticipants);
    const minParticipants = Math.min(
      maxParticipants,
      Math.max(1, Math.round(Number(body?.min_participants ?? body?.minParticipants ?? defaultMin))),
    );
    const teamSize = Math.max(1, Math.round(Number(body?.team_size ?? body?.teamSize ?? 1)));

    const teaserStart = parseToLocalSqlDateTime(body?.teaser_start_at ?? body?.teaserStartAt, false);
    const regOpen = parseToLocalSqlDateTime(body?.registration_open_at ?? body?.registrationOpenAt, false);
    const regDeadline = parseToLocalSqlDateTime(body?.registration_deadline ?? body?.registrationDeadline, true);
    const eventStart = parseToLocalSqlDateTime(body?.event_start_at ?? body?.eventStartAt, false);
    const eventEnd = parseToLocalSqlDateTime(body?.event_end_at ?? body?.eventEndAt, true);

    if (!regOpen || !regDeadline || !eventStart || !eventEnd) {
      throw new BadRequestException(
        'Vui lòng cung cấp đầy đủ registration_open_at, registration_deadline, event_start_at và event_end_at!',
      );
    }
    if (regOpen.epochMs >= regDeadline.epochMs) {
      throw new BadRequestException('Thời điểm mở đăng ký phải nhỏ hơn hạn chót đăng ký!');
    }
    if (eventStart.epochMs >= eventEnd.epochMs) {
      throw new BadRequestException('Thời điểm bắt đầu giải phải nhỏ hơn thời điểm kết thúc giải!');
    }

    const rawSponsors = body?.sponsors ?? body?.sponsors_json ?? body?.sponsorsJson;
    let sponsorsJson: string | null = null;
    if (Array.isArray(rawSponsors)) {
      sponsorsJson = rawSponsors.length > 0 ? JSON.stringify(rawSponsors) : null;
    } else if (typeof rawSponsors === 'string' && rawSponsors.trim()) {
      sponsorsJson = rawSponsors.trim();
    }

    const courtBlocks = this.normalizeCourtBlocksInput(body?.court_blocks ?? body?.courtBlocks);
    const warnings = await this.detectBookingOverlapWarnings(courtBlocks);

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    let createdId: number;

    try {
      const req = new sql.Request(transaction);
      req.input('slug', sql.VarChar(120), slug);
      req.input('title', sql.NVarChar(200), title);
      req.input('subtitle', sql.NVarChar(300), body?.subtitle ? String(body.subtitle).trim().slice(0, 300) : null);
      req.input('eventType', sql.VarChar(30), eventType);
      req.input('sportType', sql.NVarChar(50), sportType);
      req.input('branchId', sql.Int, branchId);
      req.input('format', sql.VarChar(30), format);
      req.input(
        'prizePoolText',
        sql.NVarChar(300),
        body?.prize_pool_text ?? body?.prizePoolText
          ? String(body.prize_pool_text ?? body.prizePoolText).trim().slice(0, 300)
          : null,
      );
      req.input('entryFee', sql.Decimal(18, 2), entryFee);
      req.input('earlyBirdFee', sql.Decimal(18, 2), earlyBirdFee);
      req.input('earlyBirdDeadline', sql.VarChar(30), earlyBirdDeadline ? earlyBirdDeadline.sqlStr : null);
      req.input('minP', sql.Int, minParticipants);
      req.input('maxP', sql.Int, maxParticipants);
      req.input('teamSize', sql.Int, teamSize);
      req.input('teaserStart', sql.VarChar(30), teaserStart ? teaserStart.sqlStr : null);
      req.input('regOpen', sql.VarChar(30), regOpen.sqlStr);
      req.input('regDeadline', sql.VarChar(30), regDeadline.sqlStr);
      req.input('eventStart', sql.VarChar(30), eventStart.sqlStr);
      req.input('eventEnd', sql.VarChar(30), eventEnd.sqlStr);
      req.input('rulesMd', sql.NVarChar(sql.MAX), body?.rules_markdown ?? body?.rulesMarkdown ?? null);
      req.input('scheduleSum', sql.NVarChar(sql.MAX), body?.schedule_summary ?? body?.scheduleSummary ?? null);
      req.input('sponsorsJson', sql.NVarChar(sql.MAX), sponsorsJson);
      req.input(
        'bannerWide',
        sql.NVarChar(500),
        String(body?.banner_wide_url ?? body?.bannerWideUrl ?? '').trim().slice(0, 500) || null,
      );
      req.input(
        'posterVert',
        sql.NVarChar(500),
        String(body?.poster_vertical_url ?? body?.posterVerticalUrl ?? '').trim().slice(0, 500) || null,
      );
      req.input(
        'linkedCamp',
        sql.VarChar(60),
        String(body?.linked_campaign_code ?? body?.linkedCampaignCode ?? '').trim().slice(0, 60) || null,
      );
      const rawVipHours = body?.vip_early_access_hours ?? body?.vipEarlyAccessHours;
      const vipEarlyAccessHours =
        rawVipHours !== undefined && rawVipHours !== null && String(rawVipHours).trim() !== ''
          ? Math.max(0, Math.min(168, Math.round(Number(rawVipHours))))
          : 24;
      req.input('vipEarlyAccessHours', sql.Int, Number.isFinite(vipEarlyAccessHours) ? vipEarlyAccessHours : 24);
      req.input('status', sql.VarChar(30), status);

      const insRes = await req.query(`
        INSERT INTO dbo.tournaments (
          slug, title, subtitle, event_type, sport_type, branch_id, format,
          prize_pool_text, entry_fee, early_bird_fee, early_bird_deadline,
          min_participants, max_participants, team_size,
          teaser_start_at, registration_open_at, registration_deadline,
          event_start_at, event_end_at, rules_markdown, schedule_summary,
          sponsors_json, banner_wide_url, poster_vertical_url, linked_campaign_code,
          vip_early_access_hours, status, created_at, updated_at
        )
        OUTPUT INSERTED.id
        VALUES (
          @slug, @title, @subtitle, @eventType, @sportType, @branchId, @format,
          @prizePoolText, @entryFee, @earlyBirdFee,
          CASE WHEN @earlyBirdDeadline IS NOT NULL THEN CAST(@earlyBirdDeadline AS DATETIME2) ELSE NULL END,
          @minP, @maxP, @teamSize,
          CASE WHEN @teaserStart IS NOT NULL THEN CAST(@teaserStart AS DATETIME2) ELSE NULL END,
          CAST(@regOpen AS DATETIME2), CAST(@regDeadline AS DATETIME2),
          CAST(@eventStart AS DATETIME2), CAST(@eventEnd AS DATETIME2),
          @rulesMd, @scheduleSum, @sponsorsJson, @bannerWide, @posterVert, @linkedCamp,
          @vipEarlyAccessHours, @status, SYSDATETIME(), SYSDATETIME()
        )
      `);
      createdId = Number(insRes.recordset[0]?.id);

      for (const blk of courtBlocks) {
        const bReq = new sql.Request(transaction);
        bReq.input('tid', sql.Int, createdId);
        bReq.input('courtId', sql.Int, blk.court_id);
        bReq.input('blockDate', sql.Date, blk.block_date);
        bReq.input('startTime', sql.VarChar(10), blk.start_time);
        bReq.input('endTime', sql.VarChar(10), blk.end_time);
        bReq.input('notes', sql.NVarChar(200), blk.notes);
        await bReq.query(`
          INSERT INTO dbo.tournament_court_blocks (tournament_id, court_id, block_date, start_time, end_time, notes)
          VALUES (@tid, @courtId, @blockDate, CAST(@startTime AS TIME), CAST(@endTime AS TIME), @notes)
        `);
      }

      await transaction.commit();
    } catch (err) {
      try {
        await transaction.rollback();
      } catch {}
      throw err;
    }

    const created = await this.getAdminTournamentById(createdId);

    // Phase 4 Auto Notification Triggers: NEW_TOURNAMENT_SPORT & TOURNAMENT_OPENED
    if (status !== 'DRAFT') {
      this.notificationsService
        .triggerNewTournamentSport({
          id: createdId,
          slug,
          title,
          sport_type: sportType,
          branch_id: branchId,
        })
        .catch(() => null);
      if (status === 'REGISTRATION_OPEN') {
        this.notificationsService
          .triggerTournamentOpened({
            id: createdId,
            slug,
            title,
            sport_type: sportType,
            branch_id: branchId,
          })
          .catch(() => null);
      }
    }

    return {
      success: true,
      id: createdId,
      slug,
      tournament: created,
      data: created,
      warnings,
      booking_overlap_warnings: warnings,
      message: `Tạo giải đấu "${title}" thành công!`,
    };
  }

  private async getAdminTournamentById(id: number) {
    const rows = await executeQuery(
      `
      SELECT
        t.*,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'CONFIRMED') AS confirmed_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'PENDING_PAYMENT' AND r.hold_expires_at > SYSDATETIME()) AS holding_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'WAITLIST') AS waitlist_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.status = 'OVERBOOKED_CREDITED') AS overbooked_count,
        (SELECT COUNT(*) FROM dbo.tournament_registrations r WHERE r.tournament_id = t.id AND r.payment_status = 'BANK_REFUND_PENDING') AS bank_refund_pending_count,
        CASE
          WHEN t.early_bird_fee IS NOT NULL AND t.early_bird_deadline IS NOT NULL AND SYSDATETIME() <= t.early_bird_deadline THEN 1
          ELSE 0
        END AS is_early_bird_active,
        DATEADD(HOUR, -ISNULL(t.vip_early_access_hours, 24), t.registration_open_at) AS vip_early_access_start_at,
        CASE
          WHEN ISNULL(t.vip_early_access_hours, 24) > 0
           AND t.status IN ('UPCOMING', 'REGISTRATION_OPEN')
           AND SYSDATETIME() >= DATEADD(HOUR, -ISNULL(t.vip_early_access_hours, 24), t.registration_open_at)
           AND SYSDATETIME() < t.registration_open_at
          THEN 1
          ELSE 0
        END AS is_vip_early_access_window,
        DATEDIFF(HOUR, SYSDATETIME(), t.registration_deadline) AS hours_until_deadline
      FROM dbo.tournaments t
      WHERE t.id = @id
      `,
      { id: { type: sql.Int, value: id } },
    );
    if (!rows.length) throw new NotFoundException(`Không tìm thấy giải đấu #${id}!`);
    const blocksMap = await this.fetchCourtBlocksMap([id]);
    return this.formatTournamentRow(rows[0], blocksMap.get(id) || [], true);
  }

  /**
   * ADMIN: PUT /api/admin/tournaments/:id
   */
  async updateTournament(id: number, body: any) {
    await this.ensureSchema();
    const curRows = await executeQuery('SELECT * FROM dbo.tournaments WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    if (!curRows.length) throw new NotFoundException(`Không tìm thấy giải đấu #${id}!`);
    const cur = curRows[0];
    const hasOwn = (k: string) => Object.prototype.hasOwnProperty.call(body || {}, k);

    const nextTitle =
      hasOwn('title') && String(body.title || '').trim() ? String(body.title).trim().slice(0, 200) : cur.title;
    const nextSubtitle = hasOwn('subtitle')
      ? body.subtitle
        ? String(body.subtitle).trim().slice(0, 300)
        : null
      : cur.subtitle;
    const nextSlug =
      hasOwn('slug') && String(body.slug || '').trim() ? slugifyVietnamese(body.slug) : cur.slug;
    const nextEventType =
      hasOwn('event_type') || hasOwn('eventType')
        ? String(body.event_type ?? body.eventType).trim().toUpperCase()
        : cur.event_type;
    const nextSportType =
      hasOwn('sport_type') || hasOwn('sportType')
        ? String(body.sport_type ?? body.sportType).trim().slice(0, 50)
        : cur.sport_type;
    const nextBranchId =
      hasOwn('branch_id') || hasOwn('branchId') ? Number(body.branch_id ?? body.branchId) : Number(cur.branch_id);
    const nextFormat = hasOwn('format') ? String(body.format).trim().toUpperCase() : cur.format;
    const nextPrize =
      hasOwn('prize_pool_text') || hasOwn('prizePoolText')
        ? body.prize_pool_text ?? body.prizePoolText
          ? String(body.prize_pool_text ?? body.prizePoolText).trim().slice(0, 300)
          : null
        : cur.prize_pool_text;
    const nextEntryFee =
      hasOwn('entry_fee') || hasOwn('entryFee')
        ? Math.max(0, Number(body.entry_fee ?? body.entryFee ?? 0))
        : Number(cur.entry_fee || 0);

    const hasEbFee = hasOwn('early_bird_fee') || hasOwn('earlyBirdFee');
    const rawEbFee = body.early_bird_fee ?? body.earlyBirdFee;
    const nextEbFee = hasEbFee
      ? rawEbFee !== null && rawEbFee !== undefined && String(rawEbFee).trim() !== ''
        ? Math.max(0, Number(rawEbFee))
        : null
      : cur.early_bird_fee !== null && cur.early_bird_fee !== undefined
        ? Number(cur.early_bird_fee)
        : null;

    const nextEbDeadline =
      hasOwn('early_bird_deadline') || hasOwn('earlyBirdDeadline')
        ? parseToLocalSqlDateTime(body.early_bird_deadline ?? body.earlyBirdDeadline, true)
        : cur.early_bird_deadline
          ? parseToLocalSqlDateTime(formatSqlDateTime(cur.early_bird_deadline), true)
          : null;

    const nextMaxP =
      hasOwn('max_participants') || hasOwn('maxParticipants')
        ? Math.max(2, Math.round(Number(body.max_participants ?? body.maxParticipants)))
        : Number(cur.max_participants || 16);
    const nextMinP =
      hasOwn('min_participants') || hasOwn('minParticipants')
        ? Math.min(nextMaxP, Math.max(1, Math.round(Number(body.min_participants ?? body.minParticipants))))
        : Math.min(nextMaxP, Number(cur.min_participants || 4));
    const nextTeamSize =
      hasOwn('team_size') || hasOwn('teamSize')
        ? Math.max(1, Math.round(Number(body.team_size ?? body.teamSize)))
        : Number(cur.team_size || 1);

    const nextTeaser =
      hasOwn('teaser_start_at') || hasOwn('teaserStartAt')
        ? parseToLocalSqlDateTime(body.teaser_start_at ?? body.teaserStartAt, false)
        : cur.teaser_start_at
          ? parseToLocalSqlDateTime(formatSqlDateTime(cur.teaser_start_at), false)
          : null;
    const nextRegOpen =
      hasOwn('registration_open_at') || hasOwn('registrationOpenAt')
        ? parseToLocalSqlDateTime(body.registration_open_at ?? body.registrationOpenAt, false)
        : parseToLocalSqlDateTime(formatSqlDateTime(cur.registration_open_at), false);
    const nextRegDeadline =
      hasOwn('registration_deadline') || hasOwn('registrationDeadline')
        ? parseToLocalSqlDateTime(body.registration_deadline ?? body.registrationDeadline, true)
        : parseToLocalSqlDateTime(formatSqlDateTime(cur.registration_deadline), true);
    const nextEventStart =
      hasOwn('event_start_at') || hasOwn('eventStartAt')
        ? parseToLocalSqlDateTime(body.event_start_at ?? body.eventStartAt, false)
        : parseToLocalSqlDateTime(formatSqlDateTime(cur.event_start_at), false);
    const nextEventEnd =
      hasOwn('event_end_at') || hasOwn('eventEndAt')
        ? parseToLocalSqlDateTime(body.event_end_at ?? body.eventEndAt, true)
        : parseToLocalSqlDateTime(formatSqlDateTime(cur.event_end_at), true);

    if (!nextRegOpen || !nextRegDeadline || !nextEventStart || !nextEventEnd) {
      throw new BadRequestException('Mốc thời gian giải đấu không hợp lệ!');
    }

    const nextRules =
      hasOwn('rules_markdown') || hasOwn('rulesMarkdown')
        ? body.rules_markdown ?? body.rulesMarkdown ?? null
        : cur.rules_markdown;
    const nextSchedule =
      hasOwn('schedule_summary') || hasOwn('scheduleSummary')
        ? body.schedule_summary ?? body.scheduleSummary ?? null
        : cur.schedule_summary;

    const hasSponsors = hasOwn('sponsors') || hasOwn('sponsors_json') || hasOwn('sponsorsJson');
    let nextSponsorsJson = cur.sponsors_json;
    if (hasSponsors) {
      const rs = body.sponsors ?? body.sponsors_json ?? body.sponsorsJson;
      if (Array.isArray(rs)) nextSponsorsJson = rs.length > 0 ? JSON.stringify(rs) : null;
      else if (typeof rs === 'string' && rs.trim()) nextSponsorsJson = rs.trim();
      else nextSponsorsJson = null;
    }

    const nextBannerWide =
      hasOwn('banner_wide_url') || hasOwn('bannerWideUrl')
        ? String(body.banner_wide_url ?? body.bannerWideUrl ?? '').trim().slice(0, 500) || null
        : cur.banner_wide_url;
    const nextPosterVert =
      hasOwn('poster_vertical_url') || hasOwn('posterVerticalUrl')
        ? String(body.poster_vertical_url ?? body.posterVerticalUrl ?? '').trim().slice(0, 500) || null
        : cur.poster_vertical_url;
    const nextLinkedCamp =
      hasOwn('linked_campaign_code') || hasOwn('linkedCampaignCode')
        ? String(body.linked_campaign_code ?? body.linkedCampaignCode ?? '').trim().slice(0, 60) || null
        : cur.linked_campaign_code;
    const rawNextVipHours =
      hasOwn('vip_early_access_hours') || hasOwn('vipEarlyAccessHours')
        ? body.vip_early_access_hours ?? body.vipEarlyAccessHours
        : cur.vip_early_access_hours;
    const nextVipEarlyAccessHours =
      rawNextVipHours !== undefined && rawNextVipHours !== null && String(rawNextVipHours).trim() !== ''
        ? Math.max(0, Math.min(168, Math.round(Number(rawNextVipHours))))
        : 24;
    const nextStatus = hasOwn('status') ? String(body.status).trim().toUpperCase() : cur.status;
    if (!(ALLOWED_TOURNAMENT_STATUSES as readonly string[]).includes(nextStatus)) {
      throw new BadRequestException(`status không hợp lệ: ${nextStatus}`);
    }

    const hasBlocks = hasOwn('court_blocks') || hasOwn('courtBlocks');
    const courtBlocks = hasBlocks
      ? this.normalizeCourtBlocksInput(body.court_blocks ?? body.courtBlocks)
      : [];
    const warnings = hasBlocks ? await this.detectBookingOverlapWarnings(courtBlocks) : [];

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      const req = new sql.Request(transaction);
      req.input('id', sql.Int, id);
      req.input('slug', sql.VarChar(120), nextSlug);
      req.input('title', sql.NVarChar(200), nextTitle);
      req.input('subtitle', sql.NVarChar(300), nextSubtitle);
      req.input('eventType', sql.VarChar(30), nextEventType);
      req.input('sportType', sql.NVarChar(50), nextSportType);
      req.input('branchId', sql.Int, nextBranchId);
      req.input('format', sql.VarChar(30), nextFormat);
      req.input('prizePoolText', sql.NVarChar(300), nextPrize);
      req.input('entryFee', sql.Decimal(18, 2), nextEntryFee);
      req.input('earlyBirdFee', sql.Decimal(18, 2), nextEbFee);
      req.input('earlyBirdDeadline', sql.VarChar(30), nextEbDeadline ? nextEbDeadline.sqlStr : null);
      req.input('minP', sql.Int, nextMinP);
      req.input('maxP', sql.Int, nextMaxP);
      req.input('teamSize', sql.Int, nextTeamSize);
      req.input('teaserStart', sql.VarChar(30), nextTeaser ? nextTeaser.sqlStr : null);
      req.input('regOpen', sql.VarChar(30), nextRegOpen.sqlStr);
      req.input('regDeadline', sql.VarChar(30), nextRegDeadline.sqlStr);
      req.input('eventStart', sql.VarChar(30), nextEventStart.sqlStr);
      req.input('eventEnd', sql.VarChar(30), nextEventEnd.sqlStr);
      req.input('rulesMd', sql.NVarChar(sql.MAX), nextRules);
      req.input('scheduleSum', sql.NVarChar(sql.MAX), nextSchedule);
      req.input('sponsorsJson', sql.NVarChar(sql.MAX), nextSponsorsJson);
      req.input('bannerWide', sql.NVarChar(500), nextBannerWide);
      req.input('posterVert', sql.NVarChar(500), nextPosterVert);
      req.input('linkedCamp', sql.VarChar(60), nextLinkedCamp);
      req.input(
        'vipEarlyAccessHours',
        sql.Int,
        Number.isFinite(nextVipEarlyAccessHours) ? nextVipEarlyAccessHours : 24,
      );
      req.input('status', sql.VarChar(30), nextStatus);

      await req.query(`
        UPDATE dbo.tournaments
        SET slug = @slug,
            title = @title,
            subtitle = @subtitle,
            event_type = @eventType,
            sport_type = @sportType,
            branch_id = @branchId,
            format = @format,
            prize_pool_text = @prizePoolText,
            entry_fee = @entryFee,
            early_bird_fee = @earlyBirdFee,
            early_bird_deadline = CASE WHEN @earlyBirdDeadline IS NOT NULL THEN CAST(@earlyBirdDeadline AS DATETIME2) ELSE NULL END,
            min_participants = @minP,
            max_participants = @maxP,
            team_size = @teamSize,
            teaser_start_at = CASE WHEN @teaserStart IS NOT NULL THEN CAST(@teaserStart AS DATETIME2) ELSE NULL END,
            registration_open_at = CAST(@regOpen AS DATETIME2),
            registration_deadline = CAST(@regDeadline AS DATETIME2),
            event_start_at = CAST(@eventStart AS DATETIME2),
            event_end_at = CAST(@eventEnd AS DATETIME2),
            rules_markdown = @rulesMd,
            schedule_summary = @scheduleSum,
            sponsors_json = @sponsorsJson,
            banner_wide_url = @bannerWide,
            poster_vertical_url = @posterVert,
            linked_campaign_code = @linkedCamp,
            vip_early_access_hours = @vipEarlyAccessHours,
            status = @status,
            updated_at = SYSDATETIME()
        WHERE id = @id
      `);

      if (hasBlocks) {
        const delReq = new sql.Request(transaction);
        delReq.input('tid', sql.Int, id);
        await delReq.query('DELETE FROM dbo.tournament_court_blocks WHERE tournament_id = @tid');

        for (const blk of courtBlocks) {
          const bReq = new sql.Request(transaction);
          bReq.input('tid', sql.Int, id);
          bReq.input('courtId', sql.Int, blk.court_id);
          bReq.input('blockDate', sql.Date, blk.block_date);
          bReq.input('startTime', sql.VarChar(10), blk.start_time);
          bReq.input('endTime', sql.VarChar(10), blk.end_time);
          bReq.input('notes', sql.NVarChar(200), blk.notes);
          await bReq.query(`
            INSERT INTO dbo.tournament_court_blocks (tournament_id, court_id, block_date, start_time, end_time, notes)
            VALUES (@tid, @courtId, @blockDate, CAST(@startTime AS TIME), CAST(@endTime AS TIME), @notes)
          `);
        }
      }

      await transaction.commit();
    } catch (err) {
      try {
        await transaction.rollback();
      } catch {}
      throw err;
    }

    const updated = await this.getAdminTournamentById(id);
    await this.emitLiveSlotsForTournament(id);

    // Phase 4 Auto Notification Triggers khi chuyển trạng thái giải đấu
    const prevStatus = String(cur.status || 'DRAFT').toUpperCase();
    if (prevStatus === 'DRAFT' && nextStatus !== 'DRAFT') {
      this.notificationsService
        .triggerNewTournamentSport({
          id,
          slug: nextSlug,
          title: nextTitle,
          sport_type: nextSportType,
          branch_id: nextBranchId,
        })
        .catch(() => null);
    }
    if (prevStatus !== 'REGISTRATION_OPEN' && nextStatus === 'REGISTRATION_OPEN') {
      this.notificationsService
        .triggerTournamentOpened({
          id,
          slug: nextSlug,
          title: nextTitle,
          sport_type: nextSportType,
          branch_id: nextBranchId,
        })
        .catch(() => null);
    }

    return {
      success: true,
      id,
      tournament: updated,
      data: updated,
      warnings,
      booking_overlap_warnings: warnings,
      message: `Cập nhật giải đấu "${nextTitle}" thành công!`,
    };
  }

  /**
   * ADMIN: POST /api/admin/tournaments/:id/cancel
   * - Đặt status = 'CANCELLED' & lưu cancel_reason -> MỞ KHÓA SÂN TỨC THÌ 0ms (Dynamic State Blocking!)
   * - Thu hồi banner liên kết trên dbo.promotions (phát marketing:campaign_expired)
   * - Hủy toàn bộ phiên giữ chỗ chưa thanh toán / waitlist
   * - TỰ ĐỘNG cấp mã tín dụng đặt sân 105% (COURT_CREDIT / CREDITED_105) cho TẤT CẢ các đội đã PAID!
   */
  async cancelTournament(id: number, body: any) {
    await this.ensureSchema();

    const cancelReason = String(body?.cancel_reason ?? body?.cancelReason ?? body?.reason ?? '')
      .trim()
      .slice(0, 300);
    if (!cancelReason) {
      throw new BadRequestException('Vui lòng nhập lý do hủy giải đấu (cancel_reason)!');
    }

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);

    let linkedCampaignCode: string | null = null;
    let tourTitle = '';
    let tourSlug = '';
    let unlockedBlocksCount = 0;
    let cancelledUnpaidCount = 0;
    const issuedCredits: Array<{
      registration_id: number;
      registration_code: string;
      user_id: number | null;
      team_name: string;
      contact_phone: string;
      entry_fee_charged: number;
      credit_amount: number;
      issued_credit_code: string;
    }> = [];

    try {
      const lockReq = new sql.Request(transaction);
      lockReq.input('id', sql.Int, id);
      const tourRes = await lockReq.query(`
        SELECT TOP 1 id, slug, title, status, linked_campaign_code
        FROM dbo.tournaments WITH (UPDLOCK, HOLDLOCK)
        WHERE id = @id
      `);
      if (!tourRes.recordset.length) {
        await transaction.rollback();
        throw new NotFoundException(`Không tìm thấy giải đấu #${id}!`);
      }

      const tour = tourRes.recordset[0];
      tourTitle = String(tour.title || '');
      tourSlug = String(tour.slug || '');
      linkedCampaignCode = tour.linked_campaign_code ? String(tour.linked_campaign_code).trim() : null;

      // 1. Cập nhật status = 'CANCELLED' -> Mọi truy vấn lịch sân & booking mở khóa 0ms ngay lập tức!
      const updTourReq = new sql.Request(transaction);
      updTourReq.input('id', sql.Int, id);
      updTourReq.input('reason', sql.NVarChar(300), cancelReason);
      await updTourReq.query(`
        UPDATE dbo.tournaments
        SET status = 'CANCELLED',
            cancel_reason = @reason,
            updated_at = SYSDATETIME()
        WHERE id = @id
      `);

      const blkCntReq = new sql.Request(transaction);
      blkCntReq.input('id', sql.Int, id);
      const blkCntRes = await blkCntReq.query(
        'SELECT COUNT(*) AS cnt FROM dbo.tournament_court_blocks WHERE tournament_id = @id',
      );
      unlockedBlocksCount = Number(blkCntRes.recordset[0]?.cnt || 0);

      // 2. Hủy các phiên giữ chỗ chưa thanh toán / waitlist / miễn phí
      const cancelUnpaidReq = new sql.Request(transaction);
      cancelUnpaidReq.input('id', sql.Int, id);
      const cancelUnpaidRes = await cancelUnpaidReq.query(`
        UPDATE dbo.tournament_registrations
        SET status = 'CANCELLED',
            hold_expires_at = NULL,
            updated_at = SYSDATETIME()
        OUTPUT INSERTED.id
        WHERE tournament_id = @id
          AND status IN ('PENDING_PAYMENT', 'WAITLIST', 'CONFIRMED')
          AND payment_status IN ('UNPAID', 'FREE')
      `);
      cancelledUnpaidCount = cancelUnpaidRes.recordset.length;

      // 3. Lấy danh sách toàn bộ đội đã PAID (lệ phí > 0) và tự động cấp mã COURT_CREDIT 105%
      const paidReq = new sql.Request(transaction);
      paidReq.input('id', sql.Int, id);
      const paidRows = await paidReq.query(`
        SELECT id, registration_code, user_id, team_name, contact_phone, entry_fee_charged
        FROM dbo.tournament_registrations WITH (UPDLOCK, HOLDLOCK)
        WHERE tournament_id = @id
          AND payment_status = 'PAID'
          AND ISNULL(entry_fee_charged, 0) > 0
      `);

      for (const reg of paidRows.recordset) {
        const fee = Number(reg.entry_fee_charged || 0);
        const creditAmt = Math.round(fee * 1.05);
        const creditCode = generateCreditCode();

        const insCreditReq = new sql.Request(transaction);
        insCreditReq.input('code', sql.NVarChar(50), creditCode);
        insCreditReq.input('voucherCode', sql.VarChar(64), creditCode);
        insCreditReq.input(
          'desc',
          sql.NVarChar(255),
          `Tín dụng đặt sân 105% hoàn tự động do hủy giải "${tourTitle.slice(0, 120)}" (${reg.registration_code})`.slice(
            0,
            255,
          ),
        );
        insCreditReq.input('fixedAmt', sql.Decimal(18, 2), creditAmt);
        insCreditReq.input('boundPhone', sql.VarChar(20), reg.contact_phone || null);
        insCreditReq.input(
          'boundUserId',
          sql.Int,
          reg.user_id !== null && reg.user_id !== undefined ? Number(reg.user_id) : null,
        );
        insCreditReq.input('srcRegCode', sql.VarChar(40), reg.registration_code);

        await insCreditReq.query(`
          INSERT INTO dbo.promotions (
            code, voucher_code, description,
            campaign_type, display_mode, discount_mode,
            discount_percentage, discount_percent, fixed_discount_amount,
            min_order_amount, usage_limit, used_count, revenue_generated,
            start_date, end_date, start_at, end_at,
            price_floor_pct, allow_floor_override,
            bound_phone, bound_user_id, source_registration_code,
            is_active, lifecycle_status, created_at, updated_at
          )
          VALUES (
            @code, @voucherCode, @desc,
            'PROMOTION', 'LIVE', 'COURT_CREDIT',
            0, 0, @fixedAmt,
            0, 1, 0, 0,
            CAST(SYSDATETIME() AS DATE), CAST(DATEADD(DAY, 90, SYSDATETIME()) AS DATE),
            SYSDATETIME(), DATEADD(DAY, 90, SYSDATETIME()),
            0.0, 1,
            @boundPhone, @boundUserId, @srcRegCode,
            1, 'ACTIVE', GETDATE(), GETDATE()
          )
        `);

        const updPaidRegReq = new sql.Request(transaction);
        updPaidRegReq.input('regId', sql.Int, Number(reg.id));
        updPaidRegReq.input('creditCode', sql.VarChar(50), creditCode);
        await updPaidRegReq.query(`
          UPDATE dbo.tournament_registrations
          SET status = 'CANCELLED',
              payment_status = 'CREDITED_105',
              hold_expires_at = NULL,
              issued_credit_code = @creditCode,
              updated_at = SYSDATETIME()
          WHERE id = @regId
        `);

        issuedCredits.push({
          registration_id: Number(reg.id),
          registration_code: reg.registration_code,
          user_id: reg.user_id !== null && reg.user_id !== undefined ? Number(reg.user_id) : null,
          team_name: reg.team_name,
          contact_phone: reg.contact_phone,
          entry_fee_charged: fee,
          credit_amount: creditAmt,
          issued_credit_code: creditCode,
        });
      }

      await transaction.commit();
    } catch (err) {
      try {
        await transaction.rollback();
      } catch {}
      throw err;
    }

    // Thu hồi banner liên kết trên dbo.promotions (phát marketing:campaign_expired)
    if (linkedCampaignCode) {
      try {
        await this.promotionsService.revokeCampaign({
          campaignCode: linkedCampaignCode,
          revokedBy: 'Admin (Tournament Cancelled)',
        });
      } catch (err: any) {
        this.logger.warn(`[CancelTournament] Thu hồi banner liên kết "${linkedCampaignCode}" lỗi nhẹ: ${err.message}`);
      }
    }

    // Phase 4: Bắn thông báo real-time COURT_CREDIT_105 tới tất cả user được hoàn tín dụng 105%
    for (const cr of issuedCredits) {
      if (cr.user_id && cr.user_id > 0) {
        await this.notificationsService
          .notifyCourtCredit105({
            userId: cr.user_id,
            creditCode: cr.issued_credit_code,
            creditAmount: cr.credit_amount,
            tournamentTitle: tourTitle,
            registrationCode: cr.registration_code,
            reason: 'CANCELLED',
          })
          .catch(() => null);
      }
    }

    await this.emitLiveSlotsForTournament(id);

    this.logger.log(
      `[CancelTournament] Đã hủy giải #${id} (${tourSlug}): unlocked_blocks=${unlockedBlocksCount}, cancelled_unpaid=${cancelledUnpaidCount}, issued_105_credits=${issuedCredits.length}`,
    );

    return {
      success: true,
      tournament_id: id,
      tournamentId: id,
      slug: tourSlug,
      status: 'CANCELLED',
      cancel_reason: cancelReason,
      unlocked_courts_count: unlockedBlocksCount,
      cancelled_holds_count: cancelledUnpaidCount,
      issued_credits_count: issuedCredits.length,
      issued_credits: issuedCredits,
      issuedCredits,
      revoked_campaign_code: linkedCampaignCode,
      message: `Đã hủy giải đấu "${tourTitle}", mở khóa tức thì ${unlockedBlocksCount} khung sân chặn và cấp ${issuedCredits.length} mã tín dụng 105% cho các đội đã thanh toán!`,
    };
  }

  /**
   * ADMIN: PATCH /api/admin/tournaments/registrations/:regId/refund-settled
   */
  async markRefundSettled(regIdOrCode: string) {
    await this.ensureSchema();
    const clean = String(regIdOrCode || '').trim();
    const isNumeric = /^\d+$/.test(clean);

    const updated = await executeQuery(
      `
      UPDATE dbo.tournament_registrations
      SET payment_status = 'BANK_REFUNDED',
          updated_at = SYSDATETIME()
      OUTPUT INSERTED.id, INSERTED.registration_code, INSERTED.tournament_id, INSERTED.team_name, INSERTED.payment_status
      WHERE (${isNumeric ? 'id = @id' : 'UPPER(registration_code) = @code'})
        AND payment_status = 'BANK_REFUND_PENDING'
      `,
      isNumeric
        ? { id: { type: sql.Int, value: parseInt(clean, 10) } }
        : { code: { type: sql.VarChar(40), value: clean.toUpperCase() } },
    );

    if (!updated.length) {
      throw new BadRequestException(
        `Không tìm thấy đơn đăng ký "${clean}" ở trạng thái BANK_REFUND_PENDING để xác nhận đã hoàn tiền!`,
      );
    }

    const row = updated[0];
    return {
      success: true,
      id: Number(row.id),
      registration_code: row.registration_code,
      registrationCode: row.registration_code,
      tournament_id: Number(row.tournament_id),
      team_name: row.team_name,
      payment_status: 'BANK_REFUNDED',
      paymentStatus: 'BANK_REFUNDED',
      message: `Đã xác nhận hoàn tiền ngân hàng thành công cho mã đăng ký ${row.registration_code}!`,
    };
  }

  /**
   * ADMIN: GET /api/admin/tournaments/:id/registrations (Đầy đủ PII cho Admin quản lý)
   */
  async listAdminRegistrations(tournamentId: number) {
    await this.ensureSchema();

    const tourRows = await executeQuery(
      'SELECT TOP 1 id, slug, title, max_participants, status FROM dbo.tournaments WHERE id = @id',
      { id: { type: sql.Int, value: tournamentId } },
    );
    if (!tourRows.length) throw new NotFoundException(`Không tìm thấy giải đấu #${tournamentId}!`);

    const rows = await executeQuery(
      `
      SELECT
        r.*,
        CASE
          WHEN r.status = 'PENDING_PAYMENT' AND r.hold_expires_at IS NOT NULL THEN
            CASE WHEN DATEDIFF(SECOND, SYSDATETIME(), r.hold_expires_at) > 0
                 THEN DATEDIFF(SECOND, SYSDATETIME(), r.hold_expires_at)
                 ELSE 0
            END
          ELSE 0
        END AS remaining_hold_seconds
      FROM dbo.tournament_registrations r
      WHERE r.tournament_id = @tid
      ORDER BY r.created_at DESC, r.id DESC
      `,
      { tid: { type: sql.Int, value: tournamentId } },
    );

    const registrations = rows.map((r: any) => ({
      id: Number(r.id),
      tournament_id: Number(r.tournament_id),
      registration_code: r.registration_code,
      registrationCode: r.registration_code,
      user_id: r.user_id !== null && r.user_id !== undefined ? Number(r.user_id) : null,
      team_name: r.team_name,
      teamName: r.team_name,
      captain_name: r.captain_name,
      captainName: r.captain_name,
      contact_phone: r.contact_phone,
      contactPhone: r.contact_phone,
      contact_email: r.contact_email || null,
      contactEmail: r.contact_email || null,
      members: safeParseJson<any[]>(r.members_json, []),
      members_json: r.members_json || null,
      elo_avg: r.elo_avg !== null && r.elo_avg !== undefined ? Number(r.elo_avg) : null,
      notes: r.notes || null,
      entry_fee_charged: Number(r.entry_fee_charged || 0),
      entryFeeCharged: Number(r.entry_fee_charged || 0),
      hold_expires_at: formatSqlDateTime(r.hold_expires_at),
      remaining_hold_seconds: Number(r.remaining_hold_seconds || 0),
      status: r.status,
      payment_status: r.payment_status,
      paymentStatus: r.payment_status,
      payment_transaction_id: r.payment_transaction_id || null,
      issued_credit_code: r.issued_credit_code || null,
      issuedCreditCode: r.issued_credit_code || null,
      attribution_campaign_code: r.attribution_campaign_code || null,
      attribution_placement: r.attribution_placement || null,
      attribution_variant: r.attribution_variant || null,
      created_at: formatSqlDateTime(r.created_at),
      updated_at: formatSqlDateTime(r.updated_at),
    }));

    return {
      success: true,
      tournament: tourRows[0],
      count: registrations.length,
      registrations,
      data: registrations,
    };
  }

  /**
   * ADMIN: GET /api/admin/tournaments/:id/registrations/export-csv (UTF-8 BOM CSV)
   */
  async exportRegistrationsCsv(tournamentId: number): Promise<{ filename: string; csvContent: string }> {
    const { tournament, registrations } = await this.listAdminRegistrations(tournamentId);
    const headers = [
      'STT',
      'Mã đăng ký',
      'Tên đội',
      'Đội trưởng',
      'Số điện thoại',
      'Email',
      'Thành viên',
      'ELO TB',
      'Lệ phí (VNĐ)',
      'Trạng thái',
      'Thanh toán',
      'Mã giao dịch',
      'Mã Credit 105%',
      'Chiến dịch nguồn',
      'Vị trí nguồn',
      'Biến thể nguồn',
      'Ghi chú',
      'Ngày đăng ký',
    ];

    const lines = [headers.map(escapeCsvCell).join(',')];
    registrations.forEach((r: any, idx: number) => {
      const membersStr = Array.isArray(r.members) ? r.members.join(' | ') : '';
      lines.push(
        [
          idx + 1,
          r.registration_code,
          r.team_name,
          r.captain_name,
          r.contact_phone,
          r.contact_email || '',
          membersStr,
          r.elo_avg ?? '',
          r.entry_fee_charged,
          r.status,
          r.payment_status,
          r.payment_transaction_id || '',
          r.issued_credit_code || '',
          r.attribution_campaign_code || '',
          r.attribution_placement || '',
          r.attribution_variant || '',
          r.notes || '',
          r.created_at || '',
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    });

    const slugSafe = String(tournament.slug || `tournament-${tournamentId}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    return {
      filename: `tournament_${slugSafe}_registrations.csv`,
      csvContent: '\uFEFF' + lines.join('\r\n'),
    };
  }

  /**
   * ADMIN: POST /api/admin/tournaments/:id/generate-ai-campaign
   * 1-Click HTTP Bridge sang 4-ai-service (POST /api/ai/marketing/campaigns/from-tournament)
   * hỗ trợ cả mode='NORMAL' và mode='LAST_CALL' (ưu tiên 99, TOP_TICKER + POPUP + HERO + MATCHMAKING)
   */
  async generateAiCampaignBridge(
    tournamentId: number,
    body: any,
    authorization?: string,
  ) {
    await this.ensureSchema();
    const tournament = await this.getAdminTournamentById(tournamentId);
    const mode = String(body?.mode ?? 'NORMAL').trim().toUpperCase() === 'LAST_CALL' ? 'LAST_CALL' : 'NORMAL';
    const autoApprove = Boolean(body?.auto_approve ?? body?.autoApprove ?? (mode === 'LAST_CALL'));
    const posterTheme = body?.poster_theme ?? body?.posterTheme ?? undefined;

    const payload = {
      tournament_id: tournament.id,
      slug: tournament.slug,
      title: tournament.title,
      subtitle: tournament.subtitle,
      event_type: tournament.event_type,
      sport_type: tournament.sport_type,
      branch_id: tournament.branch_id,
      branch_name: tournament.branch_name,
      format: tournament.format,
      prize_pool_text: tournament.prize_pool_text,
      entry_fee: tournament.entry_fee,
      early_bird_fee: tournament.early_bird_fee,
      early_bird_deadline: tournament.early_bird_deadline,
      min_participants: tournament.min_participants,
      max_participants: tournament.max_participants,
      confirmed_count: tournament.confirmed_count,
      remaining_slots: tournament.remaining_slots,
      team_size: tournament.team_size,
      teaser_start_at: tournament.teaser_start_at,
      registration_open_at: tournament.registration_open_at,
      registration_deadline: tournament.registration_deadline,
      event_start_at: tournament.event_start_at,
      event_end_at: tournament.event_end_at,
      sponsors: tournament.sponsors,
      cta_url: `/events/${tournament.slug}`,
      cta_label: mode === 'LAST_CALL' ? 'Chốt suất thi đấu ngay' : 'Xem thể lệ & Đăng ký đội',
      campaign_type: 'TOURNAMENT',
      discount_percent: 0,
      mode,
      auto_approve: autoApprove,
      poster_theme: posterTheme,
      approved_by: body?.approved_by ?? body?.approvedBy ?? 'Admin',
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-internal-secret': this.internalSecret,
    };
    if (authorization) {
      headers['Authorization'] = authorization;
    }

    let aiData: any;
    try {
      const resp = await axios.post(
        `${this.aiServiceUrl}/api/ai/marketing/campaigns/from-tournament`,
        payload,
        { headers, timeout: 45000 },
      );
      aiData = resp.data;
    } catch (err: any) {
      const detail = err?.response?.data?.detail || err?.response?.data?.message || err.message;
      throw new BadRequestException(`Không thể tạo chiến dịch AI từ giải đấu qua 4-ai-service: ${detail}`);
    }

    const campaignCode = String(aiData?.campaign_code ?? aiData?.campaignCode ?? '').trim() || null;
    const posterUrl =
      String(aiData?.posterImageUrl ?? aiData?.poster_image_url ?? aiData?.poster_image_path ?? '').trim() || null;
    const bannerWideUrl =
      String(
        aiData?.bannerWideUrl ??
          aiData?.bannerImageUrl ??
          aiData?.banner_image_url ??
          aiData?.banner_image_path ??
          '',
      ).trim() || null;

    if (campaignCode || posterUrl || bannerWideUrl) {
      await executeQuery(
        `
        UPDATE dbo.tournaments
        SET linked_campaign_code = COALESCE(@campCode, linked_campaign_code),
            banner_wide_url = COALESCE(@bannerWide, banner_wide_url),
            poster_vertical_url = COALESCE(@posterUrl, poster_vertical_url),
            updated_at = SYSDATETIME()
        WHERE id = @id
        `,
        {
          id: { type: sql.Int, value: tournamentId },
          campCode: { type: sql.VarChar(60), value: campaignCode },
          bannerWide: { type: sql.NVarChar(500), value: bannerWideUrl },
          posterUrl: { type: sql.NVarChar(500), value: posterUrl },
        },
      );
    }

    return {
      success: true,
      tournament_id: tournamentId,
      tournamentId,
      mode,
      linked_campaign_code: campaignCode,
      linkedCampaignCode: campaignCode,
      campaign_code: campaignCode,
      campaignCode,
      posterImageUrl: posterUrl,
      poster_image_url: posterUrl,
      bannerWideUrl,
      banner_wide_url: bannerWideUrl,
      auto_approved: Boolean(aiData?.auto_approved ?? aiData?.approved ?? autoApprove),
      campaign: aiData?.campaign || null,
      ai_response: aiData,
      message:
        mode === 'LAST_CALL'
          ? `Đã kích hoạt chiến dịch Last Call (priority=99) "${campaignCode}" cho giải "${tournament.title}"!`
          : `Đã tạo chiến dịch AI "${campaignCode}" kèm Poster & Hero Banner cho giải "${tournament.title}"!`,
    };
  }
}
