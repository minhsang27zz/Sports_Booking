import { Injectable, BadRequestException, ForbiddenException, NotFoundException, Logger, Optional } from '@nestjs/common';
import { executeQuery, sql } from '../database/ormconfig';
import * as crypto from 'crypto';
import { formatDbDate, formatDbTime } from '../bookings/slot-pricing.helper';
import { displaySqlDateTime } from '../common/date-display';
import { CourtStatusGateway } from '../gateways/court-status.gateway';

export interface StaffHeaderContext {
  userId?: number | string | null;
  userName?: string | null;
  userRole?: string | null;
}

@Injectable()
export class CheckInsService {
  private readonly logger = new Logger(CheckInsService.name);
  constructor(
    @Optional() private readonly courtStatusGateway?: CourtStatusGateway,
  ) {}
  private monthlyChallengeEvaluator:
    | ((userId: number) => Promise<{
        challenge_completed: boolean;
        newly_completed: boolean;
        year_month: string;
        monthly_checkins: number;
        target_checkins: number;
        reward_voucher_code: string | null;
        bonus_perk_text: string | null;
      }>)
    | null = null;

  registerMonthlyChallengeEvaluator(
    evaluator: (userId: number) => Promise<{
      challenge_completed: boolean;
      newly_completed: boolean;
      year_month: string;
      monthly_checkins: number;
      target_checkins: number;
      reward_voucher_code: string | null;
      bonus_perk_text: string | null;
    }>,
  ) {
    this.monthlyChallengeEvaluator = evaluator;
  }

  private parseBonusPerks(raw: any): string[] {
    if (!raw) return [];
    if (Array.isArray(raw)) {
      return raw.map((item) => String(item).trim()).filter(Boolean);
    }
    const str = String(raw).trim();
    if (!str) return [];
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
      if (typeof parsed === 'string' && parsed.trim()) {
        return [parsed.trim()];
      }
    } catch {
      return str
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return [];
  }

  private pickFirstNonEmptyPerks(...candidates: any[]): string[] {
    for (const raw of candidates) {
      const parsed = this.parseBonusPerks(raw);
      if (parsed.length > 0) return parsed;
    }
    return [];
  }

  private buildCampaignRewardPayload(params: {
    campaignCode?: string | null;
    campaignTitle?: string | null;
    voucherCode?: string | null;
    bonusPerks: string[];
    perksDelivered: boolean;
    perksDeliveredAt?: string | null;
    perksDeliveredBy?: string | null;
  }) {
    const hasBonusPerks = params.bonusPerks.length > 0;
    if (!hasBonusPerks) {
      return {
        hasBonusPerks: false,
        campaignCode: params.campaignCode || null,
        campaignTitle: params.campaignTitle || null,
        voucherCode: params.voucherCode || null,
        bonusPerks: [],
        perksDelivered: false,
        perksDeliveredAt: null,
        perksDeliveredBy: null,
        staffAlertMessage: null,
      };
    }

    return {
      hasBonusPerks: true,
      campaignCode: params.campaignCode || null,
      campaignTitle: params.campaignTitle || null,
      voucherCode: params.voucherCode || null,
      bonusPerks: params.bonusPerks,
      perksDelivered: Boolean(params.perksDelivered),
      perksDeliveredAt: params.perksDeliveredAt || null,
      perksDeliveredBy: params.perksDeliveredBy || null,
      staffAlertMessage: `🎁 KHÁCH THUỘC CHIẾN DỊCH ƯU ĐÃI: Vui lòng phát quà tặng kèm [${params.bonusPerks.join(', ')}]!`,
    };
  }

  /**
   * Tự động sinh mã Check-in QR một lần cho đơn đặt sân (kế thừa campaign & bonus perks từ bookings)
   */
  async generateCheckInToken(bookingId: number, caller?: { userId: number; isStaff: boolean }) {
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('Mã đơn đặt sân không hợp lệ!');
    }
    const bookingRows = await executeQuery(
      `
      SELECT id, user_id, booking_code, field_id, field_name, booking_date, start_time, end_time,
             total_price, payment_status, booking_status,
             hold_token, lock_token, promotion_id, promo_code,
             applied_voucher_code, applied_campaign_code, bonus_perks_json
      FROM bookings
      WHERE id = @id
      `,
      { id: { type: sql.Int, value: bookingId } },
    );

    if (!bookingRows.length) {
      throw new NotFoundException('Không tìm thấy thông tin đơn đặt sân để tạo mã QR!');
    }

    const booking = bookingRows[0];
    if (caller) {
      if (!caller.isStaff && Number(booking.user_id) !== caller.userId) {
        throw new ForbiddenException('Bạn không có quyền truy cập mã QR của đơn đặt sân này.');
      }
      if (!caller.isStaff && String(booking.payment_status || '').toLowerCase() !== 'paid') {
        throw new BadRequestException('Đơn đặt sân chưa hoàn tất thanh toán nên chưa thể cấp mã QR check-in.');
      }
    }
    let campaignCode: string | null = booking.applied_campaign_code || null;
    let bonusPerksJson: string | null = booking.bonus_perks_json || null;
    const voucherCode: string | null = booking.applied_voucher_code || booking.promo_code || null;

    // Fallback kế thừa từ booking_holds nếu bookings thiếu campaign/perks
    if ((!campaignCode || !bonusPerksJson) && (booking.hold_token || booking.lock_token)) {
      const holdRows = await executeQuery(
        `
        SELECT TOP 1 applied_campaign_code, bonus_perks_json
        FROM booking_holds
        WHERE (@holdToken IS NOT NULL AND hold_token = @holdToken)
           OR (@lockToken IS NOT NULL AND lock_token = @lockToken)
        ORDER BY LEN(hold_token) ASC, id ASC
        `,
        {
          holdToken: { type: sql.NVarChar, value: booking.hold_token || null },
          lockToken: { type: sql.NVarChar, value: booking.lock_token || null },
        },
      );
      if (holdRows.length > 0) {
        campaignCode = campaignCode || holdRows[0].applied_campaign_code || null;
        bonusPerksJson = bonusPerksJson || holdRows[0].bonus_perks_json || null;
      }
    }

    // Fallback kế thừa từ dbo.promotions (cùng sporty_booking_db) nếu vẫn thiếu
    if ((!campaignCode || !bonusPerksJson) && (campaignCode || voucherCode || booking.promotion_id)) {
      const promoRows = await executeQuery(
        `
        SELECT TOP 1 campaign_code, bonus_perks_json
        FROM dbo.promotions
        WHERE (@promoId IS NOT NULL AND id = @promoId)
           OR (@campaignCode IS NOT NULL AND campaign_code = @campaignCode)
           OR (@voucherCode IS NOT NULL AND (UPPER(voucher_code) = @voucherCode OR UPPER(code) = @voucherCode))
        ORDER BY CASE WHEN id = @promoId THEN 0 WHEN campaign_code = @campaignCode THEN 1 ELSE 2 END, id DESC
        `,
        {
          promoId: { type: sql.Int, value: booking.promotion_id || null },
          campaignCode: { type: sql.VarChar(64), value: campaignCode },
          voucherCode: { type: sql.NVarChar(64), value: voucherCode ? voucherCode.trim().toUpperCase() : null },
        },
      );
      if (promoRows.length > 0) {
        campaignCode = campaignCode || promoRows[0].campaign_code || null;
        bonusPerksJson = bonusPerksJson || promoRows[0].bonus_perks_json || null;
      }
    }

    const parsedPerks = this.parseBonusPerks(bonusPerksJson);
    const normalizedPerksJson = parsedPerks.length > 0 ? JSON.stringify(parsedPerks) : null;

    // Kiểm tra xem đã có check-in token nào trước đó chưa
    const existing = await executeQuery('SELECT * FROM check_ins WHERE booking_id = @id', {
      id: { type: sql.Int, value: bookingId },
    });

    if (existing.length > 0) {
      const row = existing[0];
      // Đồng bộ bổ sung applied_campaign_code & bonus_perks_json nếu bản ghi pending còn thiếu
      if (
        row.status === 'pending' &&
        ((!row.applied_campaign_code && campaignCode) || (!row.bonus_perks_json && normalizedPerksJson))
      ) {
        await executeQuery(
          `
          UPDATE check_ins
          SET applied_campaign_code = COALESCE(applied_campaign_code, @campaignCode),
              bonus_perks_json = COALESCE(bonus_perks_json, @bonusPerksJson)
          WHERE id = @id
          `,
          {
            id: { type: sql.Int, value: row.id },
            campaignCode: { type: sql.VarChar(64), value: campaignCode },
            bonusPerksJson: { type: sql.NVarChar(1000), value: normalizedPerksJson },
          },
        );
        row.applied_campaign_code = row.applied_campaign_code || campaignCode;
        row.bonus_perks_json = row.bonus_perks_json || normalizedPerksJson;
      }

      const rowPerks = this.parseBonusPerks(row.bonus_perks_json || normalizedPerksJson);
      return {
        success: true,
        token: row.qr_checkin_token,
        qrPayload: `SPORTY-CHECKIN:${row.qr_checkin_token}`,
        appliedCampaignCode: row.applied_campaign_code || campaignCode || null,
        bonusPerks: rowPerks,
        checkIn: row,
        message: 'Lấy mã QR check-in thành công!',
      };
    }

    // Sinh token an toàn kèm checksum SHA256
    const secret = process.env.JWT_SECRET || 'sporty_secret_qr_key';
    const rawData = `${bookingId}_${booking.booking_code}_${Date.now()}`;
    const hash = crypto.createHmac('sha256', secret).update(rawData).digest('hex').slice(0, 16).toUpperCase();
    const token = `QR_${booking.booking_code || bookingId}_${hash}`;

    await executeQuery(
      `
      INSERT INTO check_ins (
        booking_id, qr_checkin_token, status,
        applied_campaign_code, bonus_perks_json, perks_delivered, created_at
      )
      VALUES (
        @bookingId, @token, 'pending',
        @campaignCode, @bonusPerksJson, 0, GETDATE()
      )
      `,
      {
        bookingId: { type: sql.Int, value: bookingId },
        token: { type: sql.NVarChar, value: token },
        campaignCode: { type: sql.VarChar(64), value: campaignCode },
        bonusPerksJson: { type: sql.NVarChar(1000), value: normalizedPerksJson },
      },
    );

    this.logger.log(
      `[CheckIn] Đã sinh mã QR check-in duy nhất cho đơn #${bookingId} (Mã: ${booking.booking_code}, Campaign=${campaignCode || 'none'}, Perks=${parsedPerks.length})`,
    );

    return {
      success: true,
      token,
      qrPayload: `SPORTY-CHECKIN:${token}`,
      appliedCampaignCode: campaignCode,
      bonusPerks: parsedPerks,
      booking: {
        bookingId: booking.id,
        bookingCode: booking.booking_code,
        fieldName: booking.field_name,
        date: formatDbDate(booking.booking_date),
        time: `${formatDbTime(booking.start_time)} - ${formatDbTime(booking.end_time)}`,
      },
      message: 'Mã QR check-in đã sẵn sàng!',
    };
  }

  /**
   * Quét và xác nhận điểm danh vào sân (Nhân viên / Admin) - Chống dùng lại mã đã quét + Hiển thị & Ghi nhận Bonus Perks
   */
  async scanCheckIn(
    body: {
      token?: string;
      qrToken?: string;
      qr_checkin_token?: string;
      qrPayload?: string;
      staffId?: number;
      staffName?: string;
      deliveredBy?: string;
      notes?: string;
    },
    staffHeaders?: StaffHeaderContext,
  ) {
    let token = (body?.token || body?.qrToken || body?.qr_checkin_token || body?.qrPayload || '').trim();
    if (!token) {
      throw new BadRequestException('Vui lòng cung cấp mã QR check-in!');
    }

    // Nếu mã có prefix "SPORTY-CHECKIN:" thì tách lấy token gốc
    if (token.startsWith('SPORTY-CHECKIN:')) {
      token = token.replace('SPORTY-CHECKIN:', '').trim();
    }

    const records = await executeQuery(
      `
      SELECT c.*,
             b.user_id, b.field_id, b.booking_code, b.booking_date, b.start_time, b.end_time,
             b.booking_status, b.payment_status, b.total_price,
             b.customer_name, b.customer_phone, b.field_name, b.branch_name,
             b.promotion_id,
             b.applied_campaign_code AS booking_applied_campaign_code,
             b.applied_voucher_code AS booking_applied_voucher_code,
             b.promo_code AS booking_promo_code,
             b.bonus_perks_json AS booking_bonus_perks_json,
             p.campaign_title AS promo_campaign_title,
             p.campaign_code AS promo_campaign_code,
             p.voucher_code AS promo_voucher_code,
             p.code AS promo_code,
             p.bonus_perks_json AS promo_bonus_perks_json
      FROM check_ins c
      JOIN bookings b ON c.booking_id = b.id
      OUTER APPLY (
        SELECT TOP 1 pr.campaign_title, pr.campaign_code, pr.voucher_code, pr.code, pr.bonus_perks_json
        FROM dbo.promotions pr
        WHERE (COALESCE(c.applied_campaign_code, b.applied_campaign_code) IS NOT NULL
               AND pr.campaign_code = COALESCE(c.applied_campaign_code, b.applied_campaign_code))
           OR (COALESCE(b.applied_voucher_code, b.promo_code) IS NOT NULL
               AND (UPPER(pr.voucher_code) = UPPER(COALESCE(b.applied_voucher_code, b.promo_code))
                 OR UPPER(pr.code) = UPPER(COALESCE(b.applied_voucher_code, b.promo_code))))
           OR (b.promotion_id IS NOT NULL AND pr.id = b.promotion_id)
        ORDER BY CASE
                   WHEN pr.campaign_code = COALESCE(c.applied_campaign_code, b.applied_campaign_code) THEN 0
                   WHEN b.promotion_id IS NOT NULL AND pr.id = b.promotion_id THEN 1
                   ELSE 2
                 END, pr.id DESC
      ) p
      WHERE c.qr_checkin_token = @token
      `,
      { token: { type: sql.NVarChar, value: token } },
    );

    if (!records.length) {
      throw new NotFoundException('Mã QR điểm danh không hợp lệ hoặc không tồn tại trong hệ thống!');
    }

    const checkIn = records[0];

    // CHỐNG SỬ DỤNG LẠI MÃ ĐÃ QUÉT (1-time anti-fraud)
    if (checkIn.status === 'checked_in' || checkIn.is_used === true || checkIn.is_used === 1) {
      const timeStr = displaySqlDateTime(checkIn.used_at || checkIn.checkin_time);
      throw new BadRequestException(
        `CẢNH BÁO: Mã QR này đã được quét điểm danh vào lúc ${timeStr}! Không thể tái sử dụng.`,
      );
    }

    const campaignCode: string | null =
      checkIn.applied_campaign_code || checkIn.booking_applied_campaign_code || checkIn.promo_campaign_code || null;
    const voucherCode: string | null =
      checkIn.booking_applied_voucher_code || checkIn.booking_promo_code || checkIn.promo_voucher_code || checkIn.promo_code || null;
    const campaignTitle: string | null = checkIn.promo_campaign_title || null;

    const bonusPerks = this.pickFirstNonEmptyPerks(
      checkIn.bonus_perks_json,
      checkIn.booking_bonus_perks_json,
      checkIn.promo_bonus_perks_json,
    );
    const hasBonusPerks = bonusPerks.length > 0;
    const normalizedPerksJson = hasBonusPerks ? JSON.stringify(bonusPerks) : null;

    const headerUserId =
      staffHeaders?.userId !== undefined && staffHeaders?.userId !== null && Number.isFinite(Number(staffHeaders.userId))
        ? Number(staffHeaders.userId)
        : null;
    const resolvedStaffId = body?.staffId ? Number(body.staffId) : headerUserId;
    const deliveredBy = String(
      body?.deliveredBy ||
        body?.staffName ||
        staffHeaders?.userName ||
        (resolvedStaffId ? `Staff #${resolvedStaffId}` : 'Staff'),
    ).slice(0, 100);

    // Xác nhận check-in nguyên tử (atomic anti-fraud WHERE is_used = 0) & ghi nhận phát quà tặng kèm
    const updatedRows = await executeQuery(
      `
      UPDATE check_ins SET
        status = 'checked_in',
        is_used = 1,
        used_at = GETDATE(),
        checkin_time = GETDATE(),
        staff_id = @staffId,
        notes = @notes,
        applied_campaign_code = COALESCE(applied_campaign_code, @campaignCode),
        bonus_perks_json = COALESCE(bonus_perks_json, @bonusPerksJson),
        perks_delivered = CASE WHEN @hasPerks = 1 THEN 1 ELSE ISNULL(perks_delivered, 0) END,
        perks_delivered_at = CASE WHEN @hasPerks = 1 THEN GETDATE() ELSE perks_delivered_at END,
        perks_delivered_by = CASE WHEN @hasPerks = 1 THEN @deliveredBy ELSE perks_delivered_by END
      OUTPUT INSERTED.id, INSERTED.is_used, INSERTED.used_at, INSERTED.checkin_time,
             INSERTED.perks_delivered, INSERTED.perks_delivered_at, INSERTED.perks_delivered_by
      WHERE id = @id AND ISNULL(is_used, 0) = 0 AND status <> 'checked_in'
      `,
      {
        id: { type: sql.Int, value: checkIn.id },
        staffId: { type: sql.Int, value: resolvedStaffId },
        notes: { type: sql.NVarChar(500), value: body?.notes || 'Quét QR điểm danh hợp lệ' },
        campaignCode: { type: sql.VarChar(64), value: campaignCode },
        bonusPerksJson: { type: sql.NVarChar(1000), value: normalizedPerksJson },
        hasPerks: { type: sql.Bit, value: hasBonusPerks ? 1 : 0 },
        deliveredBy: { type: sql.NVarChar(100), value: deliveredBy },
      },
    );

    if (!updatedRows.length) {
      throw new BadRequestException('CẢNH BÁO: Mã QR này đã được quét điểm danh trước đó! Không thể tái sử dụng.');
    }

    const updated = updatedRows[0];

    // Cập nhật trạng thái booking nếu cần
    await executeQuery(
      `
      UPDATE bookings SET
        booking_status = N'Đã duyệt',
        updated_at = GETDATE()
      WHERE id = @bookingId AND booking_status != N'Đã duyệt'
      `,
      { bookingId: { type: sql.Int, value: checkIn.booking_id } },
    );

    const checkInTime =
      updated.checkin_time instanceof Date
        ? updated.checkin_time.toISOString()
        : new Date().toISOString();
    const perksDeliveredAt =
      hasBonusPerks
        ? updated.perks_delivered_at instanceof Date
          ? updated.perks_delivered_at.toISOString()
          : checkInTime
        : null;

    const campaignReward = this.buildCampaignRewardPayload({
      campaignCode,
      campaignTitle,
      voucherCode,
      bonusPerks,
      perksDelivered: hasBonusPerks,
      perksDeliveredAt,
      perksDeliveredBy: hasBonusPerks ? updated.perks_delivered_by || deliveredBy : null,
    });

    // Phase 4: Đánh giá Thử thách Check-in 5 buổi/tháng cho đơn PAID
    let challengeResult: {
      challenge_completed: boolean;
      newly_completed: boolean;
      year_month: string;
      monthly_checkins: number;
      target_checkins: number;
      reward_voucher_code: string | null;
      bonus_perk_text: string | null;
    } | null = null;
    if (
      this.monthlyChallengeEvaluator &&
      String(checkIn.payment_status || '').toLowerCase() === 'paid' &&
      Number(checkIn.user_id || 0) > 0
    ) {
      try {
        challengeResult = await this.monthlyChallengeEvaluator(Number(checkIn.user_id));
      } catch (chalErr: any) {
        this.logger.warn(`[CheckIn] Monthly challenge evaluation warning: ${chalErr.message}`);
      }
    }

    this.logger.log(
      `[CheckIn] Quét mã QR thành công cho đơn ${checkIn.booking_code} (Perks=${hasBonusPerks ? bonusPerks.join(', ') : 'none'}, MonthlyCheckins=${challengeResult?.monthly_checkins ?? 'n/a'})`,
    );

    try {
      this.courtStatusGateway?.broadcastCheckInCompleted({
        bookingId: Number(checkIn.booking_id),
        bookingCode: checkIn.booking_code,
        checkInId: Number(checkIn.id),
        userId: Number(checkIn.user_id || 0) || null,
        fieldId: Number(checkIn.field_id || 0) || null,
        fieldName: checkIn.field_name || null,
        checkInTime,
        perksDelivered: hasBonusPerks,
      });
    } catch (sockErr: any) {
      this.logger.warn(`[CheckIn] Socket checkin:completed warning: ${sockErr.message}`);
    }

    const baseMsg = hasBonusPerks
      ? `Điểm danh vào sân thành công! ${campaignReward.staffAlertMessage}`
      : 'Điểm danh vào sân thành công! Chúc quý khách có trận đấu tuyệt vời.';
    const finalMsg = challengeResult?.newly_completed
      ? `${baseMsg} 🔥 CHÚC MỪNG KHÁCH HOÀN THÀNH THỬ THÁCH 5/5 THÁNG (${challengeResult.reward_voucher_code})!`
      : baseMsg;

    return {
      success: true,
      is_used: 1,
      isUsed: true,
      challenge_completed: Boolean(challengeResult?.challenge_completed),
      challengeCompleted: Boolean(challengeResult?.challenge_completed),
      challenge_newly_completed: Boolean(challengeResult?.newly_completed),
      monthly_checkins: challengeResult?.monthly_checkins ?? null,
      monthlyCheckins: challengeResult?.monthly_checkins ?? null,
      challenge_reward: challengeResult,
      challengeReward: challengeResult,
      message: finalMsg,
      checkInData: {
        id: checkIn.id,
        bookingId: checkIn.booking_id,
        bookingCode: checkIn.booking_code,
        customerName: checkIn.customer_name || 'Khách hàng',
        customerPhone: checkIn.customer_phone || '',
        fieldName: checkIn.field_name || `Sân #${checkIn.field_id}`,
        branchName: checkIn.branch_name || 'Hệ thống SPORTY',
        date: formatDbDate(checkIn.booking_date),
        time: `${formatDbTime(checkIn.start_time)} - ${formatDbTime(checkIn.end_time)}`,
        checkInTime,
        staffId: resolvedStaffId ?? body?.staffId,
        is_used: 1,
        isUsed: true,
        appliedCampaignCode: campaignCode,
        bonusPerks,
        perksDelivered: hasBonusPerks,
        perksDeliveredAt,
        perksDeliveredBy: hasBonusPerks ? updated.perks_delivered_by || deliveredBy : null,
      },
      campaignReward,
    };
  }

  /**
   * Nhân viên xác nhận thủ công đã trao quà tặng kèm chiến dịch (PATCH /api/check-ins/:id/deliver-perks)
   */
  async deliverPerks(
    checkInId: number,
    body?: { deliveredBy?: string; staffName?: string; notes?: string },
    staffHeaders?: StaffHeaderContext,
  ) {
    if (!checkInId || !Number.isFinite(checkInId)) {
      throw new BadRequestException('ID check-in không hợp lệ!');
    }

    const rows = await executeQuery(
      `
      SELECT c.*,
             b.booking_code,
             b.applied_campaign_code AS booking_applied_campaign_code,
             b.applied_voucher_code AS booking_applied_voucher_code,
             b.promo_code AS booking_promo_code,
             b.bonus_perks_json AS booking_bonus_perks_json,
             p.campaign_title AS promo_campaign_title,
             p.campaign_code AS promo_campaign_code,
             p.voucher_code AS promo_voucher_code,
             p.code AS promo_code,
             p.bonus_perks_json AS promo_bonus_perks_json
      FROM check_ins c
      JOIN bookings b ON c.booking_id = b.id
      OUTER APPLY (
        SELECT TOP 1 pr.campaign_title, pr.campaign_code, pr.voucher_code, pr.code, pr.bonus_perks_json
        FROM dbo.promotions pr
        WHERE (COALESCE(c.applied_campaign_code, b.applied_campaign_code) IS NOT NULL
               AND pr.campaign_code = COALESCE(c.applied_campaign_code, b.applied_campaign_code))
           OR (COALESCE(b.applied_voucher_code, b.promo_code) IS NOT NULL
               AND (UPPER(pr.voucher_code) = UPPER(COALESCE(b.applied_voucher_code, b.promo_code))
                 OR UPPER(pr.code) = UPPER(COALESCE(b.applied_voucher_code, b.promo_code))))
           OR (b.promotion_id IS NOT NULL AND pr.id = b.promotion_id)
        ORDER BY pr.id DESC
      ) p
      WHERE c.id = @id
      `,
      { id: { type: sql.Int, value: checkInId } },
    );

    if (!rows.length) {
      throw new NotFoundException(`Không tìm thấy bản ghi check-in #${checkInId}!`);
    }

    const row = rows[0];
    const campaignCode = row.applied_campaign_code || row.booking_applied_campaign_code || row.promo_campaign_code || null;
    const voucherCode =
      row.booking_applied_voucher_code || row.booking_promo_code || row.promo_voucher_code || row.promo_code || null;
    const campaignTitle = row.promo_campaign_title || null;
    const bonusPerks = this.pickFirstNonEmptyPerks(
      row.bonus_perks_json,
      row.booking_bonus_perks_json,
      row.promo_bonus_perks_json,
    );

    const deliveredBy = String(
      body?.deliveredBy ||
        body?.staffName ||
        staffHeaders?.userName ||
        (staffHeaders?.userId ? `Staff #${staffHeaders.userId}` : 'Staff'),
    ).slice(0, 100);

    const updatedRows = await executeQuery(
      `
      UPDATE check_ins
      SET perks_delivered = 1,
          perks_delivered_at = COALESCE(perks_delivered_at, GETDATE()),
          perks_delivered_by = @deliveredBy,
          applied_campaign_code = COALESCE(applied_campaign_code, @campaignCode),
          bonus_perks_json = COALESCE(bonus_perks_json, @bonusPerksJson),
          notes = COALESCE(@notes, notes)
      OUTPUT INSERTED.perks_delivered, INSERTED.perks_delivered_at, INSERTED.perks_delivered_by
      WHERE id = @id
      `,
      {
        id: { type: sql.Int, value: checkInId },
        deliveredBy: { type: sql.NVarChar(100), value: deliveredBy },
        campaignCode: { type: sql.VarChar(64), value: campaignCode },
        bonusPerksJson: { type: sql.NVarChar(1000), value: bonusPerks.length > 0 ? JSON.stringify(bonusPerks) : null },
        notes: { type: sql.NVarChar(500), value: body?.notes || null },
      },
    );

    const upd = updatedRows[0] || {};
    const perksDeliveredAt =
      upd.perks_delivered_at instanceof Date ? upd.perks_delivered_at.toISOString() : new Date().toISOString();

    const campaignReward = this.buildCampaignRewardPayload({
      campaignCode,
      campaignTitle,
      voucherCode,
      bonusPerks,
      perksDelivered: true,
      perksDeliveredAt,
      perksDeliveredBy: upd.perks_delivered_by || deliveredBy,
    });

    this.logger.log(`[CheckIn] Nhân viên ${deliveredBy} xác nhận đã trao quà tặng kèm cho check-in #${checkInId}`);

    return {
      success: true,
      id: checkInId,
      bookingId: row.booking_id,
      bookingCode: row.booking_code,
      perksDelivered: true,
      perksDeliveredAt,
      perksDeliveredBy: upd.perks_delivered_by || deliveredBy,
      bonusPerks,
      campaignReward,
      message:
        bonusPerks.length > 0
          ? `Đã xác nhận trao quà tặng kèm [${bonusPerks.join(', ')}] cho đơn ${row.booking_code}!`
          : `Đã cập nhật trạng thái xác nhận quà tặng cho đơn ${row.booking_code}.`,
    };
  }

  /**
   * Lấy thông tin Check-in theo ID đơn đặt sân
   */
  async getCheckInByBooking(bookingId: number, caller?: { userId: number; isStaff: boolean }) {
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('Mã đơn đặt sân không hợp lệ!');
    }
    const list = await executeQuery(
      `
      SELECT c.*, b.user_id, b.field_id, b.payment_status, b.booking_code, b.field_name, b.booking_date, b.start_time, b.end_time,
             b.applied_campaign_code AS booking_applied_campaign_code,
             b.bonus_perks_json AS booking_bonus_perks_json
      FROM check_ins c
      JOIN bookings b ON c.booking_id = b.id
      WHERE c.booking_id = @id
      `,
      { id: { type: sql.Int, value: bookingId } },
    );

    if (!list.length) {
      // Nếu chưa có mà booking đã paid thì tự tạo luôn (kèm kiểm tra quyền sở hữu)
      return this.generateCheckInToken(bookingId, caller);
    }

    const c = list[0];
    if (caller) {
      if (!caller.isStaff && Number(c.user_id) !== caller.userId) {
        throw new ForbiddenException('Bạn không có quyền truy cập mã QR của đơn đặt sân này.');
      }
      if (!caller.isStaff && String(c.payment_status || '').toLowerCase() !== 'paid') {
        throw new BadRequestException('Đơn đặt sân chưa hoàn tất thanh toán nên chưa thể xem mã QR check-in.');
      }
    }
    const bonusPerks = this.parseBonusPerks(c.bonus_perks_json || c.booking_bonus_perks_json);
    return {
      success: true,
      token: c.qr_checkin_token,
      qrPayload: `SPORTY-CHECKIN:${c.qr_checkin_token}`,
      data: {
        ...c,
        appliedCampaignCode: c.applied_campaign_code || c.booking_applied_campaign_code || null,
        bonusPerks,
        perksDelivered: Boolean(c.perks_delivered),
        qrPayload: `SPORTY-CHECKIN:${c.qr_checkin_token}`,
      },
    };
  }

  /**
   * Danh sách lịch sử Check-in cho Quản trị viên / Nhân viên
   */
  async getAllCheckIns() {
    const list = await executeQuery(`
      SELECT c.*, b.booking_code, b.customer_name, b.customer_phone, b.field_name,
             b.booking_date, b.start_time, b.end_time,
             b.applied_campaign_code AS booking_applied_campaign_code,
             b.bonus_perks_json AS booking_bonus_perks_json
      FROM check_ins c
      JOIN bookings b ON c.booking_id = b.id
      ORDER BY c.id DESC
    `);

    const formatted = list.map((c: any) => ({
      ...c,
      appliedCampaignCode: c.applied_campaign_code || c.booking_applied_campaign_code || null,
      bonusPerks: this.parseBonusPerks(c.bonus_perks_json || c.booking_bonus_perks_json),
      perksDelivered: Boolean(c.perks_delivered),
    }));

    return { success: true, count: formatted.length, data: formatted };
  }
}
