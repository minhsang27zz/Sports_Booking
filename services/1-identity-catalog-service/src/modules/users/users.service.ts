import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { executeQuery, getDbPool, sql } from '../../database/ormconfig';
import * as bcrypt from 'bcryptjs';
import {
  LoyaltyTier,
  TIER_THRESHOLDS,
  buildReferralCode,
  computeLoyaltyTier,
  getTierProgress,
  isTierUpgraded,
  matchesSportFilter,
  normalizeEmail,
  normalizeLoyaltyTier,
  normalizePhone,
  parseFavoriteSports,
} from '../../common/loyalty.utils';

export interface AwardLoyaltyPayload {
  user_id: number;
  points_delta: number;
  reason_type: string;
  reference_id: string;
  description?: string | null;
}

export interface AwardLoyaltyResult {
  success: true;
  awarded: boolean;
  already_processed: boolean;
  loyalty_points: number;
  loyalty_tier: LoyaltyTier;
  previous_tier: LoyaltyTier;
  tier_upgraded: boolean;
}

@Injectable()
export class UsersService {
  /**
   * Đảm bảo user luôn có mã giới thiệu hợp lệ (lazy backfill nếu null/rỗng)
   */
  private async ensureReferralCode(userId: number, username: string, existingCode?: string | null): Promise<string> {
    const trimmed = String(existingCode || '').trim();
    if (trimmed) {
      return trimmed;
    }
    const generated = buildReferralCode(username, userId);
    try {
      await executeQuery(
        `UPDATE dbo.users SET referral_code = @referralCode WHERE id = @id AND (referral_code IS NULL OR LTRIM(RTRIM(referral_code)) = '')`,
        {
          id: { type: sql.Int, value: userId },
          referralCode: { type: sql.VarChar(40), value: generated },
        },
      );
    } catch {
      // Nếu race condition đã set trước đó, đọc lại giá trị hiện có
      const reread = await executeQuery('SELECT referral_code FROM dbo.users WHERE id = @id', {
        id: { type: sql.Int, value: userId },
      });
      if (reread[0]?.referral_code) {
        return String(reread[0].referral_code);
      }
    }
    return generated;
  }

  /**
   * Lấy toàn bộ danh sách người dùng cho Admin Dashboard
   * Trả về mảng trực tiếp để tương thích hoàn toàn với frontend Dashboard.jsx
   */
  async getAllUsers() {
    return executeQuery(`
      SELECT u.id, u.username, u.phone, u.role_id, u.created_at, u.email,
             ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as fullname,
             u.full_name,
             ISNULL(u.is_locked, 0) as is_locked,
             u.avatar, u.favorite_sports, u.sport_types, u.preferred_branch_id,
             ISNULL(u.email_notifications_enabled, 1) as email_notifications_enabled,
             u.referral_code, u.referred_by_code,
             ISNULL(u.loyalty_points, 0) as loyalty_points,
             ISNULL(u.loyalty_tier, 'BRONZE') as loyalty_tier,
             u.age, u.position, u.favorite_position,
             u.skill_level, ISNULL(u.fair_play, 100) as fair_play, ISNULL(u.elo_rating, 1200) as elo_rating,
             u.lat, u.lng, r.name as role_name
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      ORDER BY u.created_at DESC
    `);
  }

  /**
   * Tra cứu chi tiết người dùng theo ID
   */
  async getUserById(id: number) {
    const users = await executeQuery(
      `
      SELECT u.id, u.username, u.phone, u.role_id, u.created_at, u.email,
             ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as fullname,
             u.full_name,
             ISNULL(u.is_locked, 0) as is_locked,
             u.avatar, u.favorite_sports, u.sport_types, u.preferred_branch_id,
             ISNULL(u.email_notifications_enabled, 1) as email_notifications_enabled,
             u.referral_code, u.referred_by_code,
             ISNULL(u.loyalty_points, 0) as loyalty_points,
             ISNULL(u.loyalty_tier, 'BRONZE') as loyalty_tier,
             u.age, u.position, u.favorite_position,
             u.skill_level, ISNULL(u.fair_play, 100) as fair_play, ISNULL(u.elo_rating, 1200) as elo_rating,
             u.lat, u.lng, r.name as role_name
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      WHERE u.id = @id
    `,
      { id: { type: sql.Int, value: id } },
    );
    if (!users.length) throw new NotFoundException('Không tìm thấy người dùng!');
    return { success: true, data: users[0] };
  }

  /**
   * Tra cứu hồ sơ thể thao người dùng (Sport Profile & Matchmaking)
   */
  async getSportProfile(userId: number) {
    const users = await executeQuery(
      `
      SELECT u.id, u.username, ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as name,
             u.favorite_sports, u.sport_types, u.preferred_branch_id,
             ISNULL(u.email_notifications_enabled, 1) as email_notifications_enabled,
             ISNULL(u.loyalty_points, 0) as loyalty_points,
             ISNULL(u.loyalty_tier, 'BRONZE') as loyalty_tier,
             u.age, u.position, u.favorite_position,
             u.skill_level, ISNULL(u.elo_rating, 1200) as elo_rating,
             ISNULL(u.fair_play, 100) as fair_play, ISNULL(u.fair_play_score, 100.0) as fair_play_score,
             u.lat, u.lng
      FROM users u
      WHERE u.id = @id
    `,
      { id: { type: sql.Int, value: userId } },
    );
    if (!users.length) throw new NotFoundException('Không tìm thấy hồ sơ thể thao!');
    return { success: true, data: users[0] };
  }

  /**
   * Cập nhật hồ sơ thể thao người dùng
   */
  async updateSportProfile(userId: number, body: any) {
    const {
      favorite_sports,
      sport_types,
      preferred_branch_id,
      email_notifications_enabled,
      age,
      position,
      favorite_position,
      skill_level,
      elo_rating,
      fair_play,
      lat,
      lng,
    } = body;

    const rawSports = favorite_sports !== undefined ? favorite_sports : sport_types;
    const parsedSports = rawSports !== undefined ? parseFavoriteSports(rawSports).csv : null;
    const pos = position || favorite_position;

    await executeQuery(
      `
      UPDATE users
      SET favorite_sports = ISNULL(@sports, favorite_sports),
          sport_types = ISNULL(@sports, sport_types),
          preferred_branch_id = ISNULL(@preferredBranchId, preferred_branch_id),
          email_notifications_enabled = ISNULL(@emailNotificationsEnabled, email_notifications_enabled),
          age = ISNULL(@age, age),
          position = ISNULL(@position, position),
          favorite_position = ISNULL(@position, favorite_position),
          skill_level = ISNULL(@skillLevel, skill_level),
          elo_rating = ISNULL(@elo, elo_rating),
          fair_play = ISNULL(@fairPlay, fair_play),
          lat = ISNULL(@lat, lat),
          lng = ISNULL(@lng, lng),
          updated_at = GETDATE()
      WHERE id = @id
    `,
      {
        id: { type: sql.Int, value: userId },
        sports: { type: sql.NVarChar(300), value: parsedSports },
        preferredBranchId: {
          type: sql.Int,
          value:
            preferred_branch_id !== undefined && preferred_branch_id !== null && preferred_branch_id !== ''
              ? parseInt(String(preferred_branch_id), 10)
              : null,
        },
        emailNotificationsEnabled: {
          type: sql.Bit,
          value:
            email_notifications_enabled !== undefined && email_notifications_enabled !== null
              ? Boolean(email_notifications_enabled)
                ? 1
                : 0
              : null,
        },
        age: { type: sql.Int, value: age ? parseInt(age, 10) : null },
        position: { type: sql.NVarChar, value: pos || null },
        skillLevel: { type: sql.NVarChar, value: skill_level || null },
        elo: { type: sql.Int, value: elo_rating ? parseInt(elo_rating, 10) : null },
        fairPlay: { type: sql.Int, value: fair_play ? parseInt(fair_play, 10) : null },
        lat: { type: sql.Float, value: lat !== undefined ? parseFloat(lat) : null },
        lng: { type: sql.Float, value: lng !== undefined ? parseFloat(lng) : null },
      },
    );

    return this.getSportProfile(userId);
  }

  /**
   * PUT /api/users/me/preferences (JWT Auth)
   * Cập nhật sở thích môn thể thao (string[] hoặc CSV), chi nhánh ưu tiên, bật/tắt thông báo email
   */
  async updateMyPreferences(userId: number, body: any) {
    const existingRows = await executeQuery(
      `
      SELECT id, username, favorite_sports, sport_types, preferred_branch_id,
             ISNULL(email_notifications_enabled, 1) as email_notifications_enabled,
             ISNULL(loyalty_points, 0) as loyalty_points,
             ISNULL(loyalty_tier, 'BRONZE') as loyalty_tier,
             referral_code
      FROM dbo.users
      WHERE id = @id
    `,
      { id: { type: sql.Int, value: userId } },
    );

    if (!existingRows.length) {
      throw new NotFoundException('Không tìm thấy tài khoản người dùng.');
    }

    const current = existingRows[0];
    const hasSportsField =
      body.favorite_sports !== undefined ||
      body.favoriteSports !== undefined ||
      body.sport_types !== undefined;
    const rawSports =
      body.favorite_sports !== undefined
        ? body.favorite_sports
        : body.favoriteSports !== undefined
          ? body.favoriteSports
          : body.sport_types;

    const nextSportsParsed = hasSportsField
      ? parseFavoriteSports(rawSports)
      : parseFavoriteSports(current.favorite_sports || current.sport_types);

    const hasBranchField =
      body.preferred_branch_id !== undefined || body.preferredBranchId !== undefined;
    const rawBranch =
      body.preferred_branch_id !== undefined
        ? body.preferred_branch_id
        : body.preferredBranchId;

    let nextBranchId: number | null =
      current.preferred_branch_id !== undefined && current.preferred_branch_id !== null
        ? Number(current.preferred_branch_id)
        : null;

    if (hasBranchField) {
      if (rawBranch === null || rawBranch === '' || rawBranch === 0 || rawBranch === '0') {
        nextBranchId = null;
      } else {
        const parsed = parseInt(String(rawBranch), 10);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new BadRequestException('preferred_branch_id không hợp lệ.');
        }
        nextBranchId = parsed;
      }
    }

    const hasEmailField =
      body.email_notifications_enabled !== undefined ||
      body.emailNotificationsEnabled !== undefined;
    const rawEmailPref =
      body.email_notifications_enabled !== undefined
        ? body.email_notifications_enabled
        : body.emailNotificationsEnabled;

    let nextEmailEnabled = Boolean(current.email_notifications_enabled ?? true);
    if (hasEmailField) {
      if (typeof rawEmailPref === 'string') {
        const lower = rawEmailPref.trim().toLowerCase();
        nextEmailEnabled = !(lower === 'false' || lower === '0' || lower === 'no' || lower === 'off');
      } else {
        nextEmailEnabled = Boolean(rawEmailPref);
      }
    }

    await executeQuery(
      `
      UPDATE dbo.users
      SET favorite_sports = @favoriteSports,
          sport_types = @favoriteSports,
          preferred_branch_id = @preferredBranchId,
          email_notifications_enabled = @emailEnabled,
          updated_at = GETDATE()
      WHERE id = @id
    `,
      {
        id: { type: sql.Int, value: userId },
        favoriteSports: { type: sql.NVarChar(300), value: nextSportsParsed.csv },
        preferredBranchId: { type: sql.Int, value: nextBranchId },
        emailEnabled: { type: sql.Bit, value: nextEmailEnabled ? 1 : 0 },
      },
    );

    const referralCode = await this.ensureReferralCode(userId, current.username, current.referral_code);
    const loyaltyPoints = Number(current.loyalty_points || 0);
    const loyaltyTier = normalizeLoyaltyTier(current.loyalty_tier, loyaltyPoints);

    return {
      success: true,
      message: 'Cập nhật sở thích & tùy chọn thông báo thành công!',
      data: {
        user_id: userId,
        favorite_sports: nextSportsParsed.csv || '',
        favorite_sports_list: nextSportsParsed.list,
        preferred_branch_id: nextBranchId,
        email_notifications_enabled: nextEmailEnabled,
        loyalty_points: loyaltyPoints,
        loyalty_tier: loyaltyTier,
        referral_code: referralCode,
      },
    };
  }

  /**
   * GET /api/users/me/loyalty (JWT Auth)
   * Trả về điểm tích lũy, hạng thành viên, tiến trình lên hạng, mã giới thiệu, sở thích & lịch sử giao dịch điểm
   */
  async getMyLoyalty(userId: number) {
    const users = await executeQuery(
      `
      SELECT id, username, full_name, fullname, favorite_sports, sport_types,
             preferred_branch_id,
             ISNULL(email_notifications_enabled, 1) as email_notifications_enabled,
             referral_code, referred_by_code,
             ISNULL(loyalty_points, 0) as loyalty_points,
             ISNULL(loyalty_tier, 'BRONZE') as loyalty_tier
      FROM dbo.users
      WHERE id = @id
    `,
      { id: { type: sql.Int, value: userId } },
    );

    if (!users.length) {
      throw new NotFoundException('Không tìm thấy thông tin thành viên.');
    }

    const u = users[0];
    const referralCode = await this.ensureReferralCode(u.id, u.username, u.referral_code);
    const points = Math.max(0, Number(u.loyalty_points || 0));
    const progress = getTierProgress(points);
    const resolvedTier = normalizeLoyaltyTier(u.loyalty_tier, points);
    const favSports = parseFavoriteSports(u.favorite_sports || u.sport_types);

    const transactions = await executeQuery(
      `
      SELECT TOP 50
             id, user_id, points_delta, reason_type, reference_id,
             description, balance_after, tier_after, created_at
      FROM dbo.loyalty_transactions
      WHERE user_id = @userId
      ORDER BY created_at DESC, id DESC
    `,
      { userId: { type: sql.Int, value: userId } },
    );

    return {
      success: true,
      data: {
        user_id: u.id,
        loyalty_points: progress.loyalty_points,
        loyalty_tier: resolvedTier,
        next_tier: progress.next_tier,
        next_tier_threshold: progress.next_tier_threshold,
        points_to_next_tier: progress.points_to_next_tier,
        referral_code: referralCode,
        referred_by_code: u.referred_by_code || null,
        favorite_sports: favSports.csv || '',
        favorite_sports_list: favSports.list,
        preferred_branch_id: u.preferred_branch_id ?? null,
        email_notifications_enabled: Boolean(u.email_notifications_enabled ?? true),
        transactions: transactions.map((tx: any) => ({
          id: tx.id,
          user_id: tx.user_id,
          points_delta: Number(tx.points_delta || 0),
          reason_type: tx.reason_type,
          reference_id: tx.reference_id,
          description: tx.description || '',
          balance_after: Number(tx.balance_after || 0),
          tier_after: tx.tier_after,
          created_at: tx.created_at,
        })),
      },
    };
  }

  /**
   * GET /api/users/leaderboard (Public, ZERO PII - không trả phone/email/password)
   */
  async getPublicLeaderboard(sport?: string, limitRaw?: string | number) {
    const parsedLimit = parseInt(String(limitRaw ?? '10'), 10);
    const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 50) : 10;
    const sportFilter = String(sport || '').trim();

    const rows = await executeQuery(`
      SELECT u.id,
             ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as full_name,
             u.username,
             u.avatar,
             ISNULL(u.favorite_sports, u.sport_types) as favorite_sports,
             ISNULL(u.elo_rating, 1200) as elo_rating,
             ISNULL(u.fair_play, 100) as fair_play,
             ISNULL(u.loyalty_points, 0) as loyalty_points,
             ISNULL(u.loyalty_tier, 'BRONZE') as loyalty_tier
      FROM dbo.users u
      WHERE ISNULL(u.is_locked, 0) = 0
        AND u.role_id = 3
    `);

    const filtered = rows
      .filter((row: any) => !sportFilter || matchesSportFilter(row.favorite_sports, sportFilter))
      .map((row: any) => ({
        id: Number(row.id),
        full_name: String(row.full_name || row.username || 'Người chơi'),
        username: String(row.username || ''),
        avatar: row.avatar || null,
        favorite_sports: row.favorite_sports || '',
        elo_rating: Number(row.elo_rating ?? 1200),
        fair_play: Number(row.fair_play ?? 100),
        loyalty_tier: normalizeLoyaltyTier(row.loyalty_tier, Number(row.loyalty_points || 0)),
      }));

    const top_elo = [...filtered]
      .sort((a, b) => b.elo_rating - a.elo_rating || b.fair_play - a.fair_play || a.id - b.id)
      .slice(0, limit);

    const top_fair_play = [...filtered]
      .sort((a, b) => b.fair_play - a.fair_play || b.elo_rating - a.elo_rating || a.id - b.id)
      .slice(0, limit);

    return {
      success: true,
      top_elo,
      top_fair_play,
    };
  }

  /**
   * INTERNAL: GET /api/internal/users/:id/loyalty-profile
   */
  async getInternalLoyaltyProfile(userId: number) {
    if (!Number.isFinite(userId) || userId <= 0) {
      throw new BadRequestException('userId không hợp lệ.');
    }

    const rows = await executeQuery(
      `
      SELECT id, username, full_name, fullname, email, phone, avatar,
             favorite_sports, sport_types, preferred_branch_id,
             ISNULL(email_notifications_enabled, 1) as email_notifications_enabled,
             ISNULL(loyalty_points, 0) as loyalty_points,
             ISNULL(loyalty_tier, 'BRONZE') as loyalty_tier,
             referral_code, referred_by_code,
             ISNULL(elo_rating, 1200) as elo_rating,
             ISNULL(fair_play, 100) as fair_play
      FROM dbo.users
      WHERE id = @id
    `,
      { id: { type: sql.Int, value: userId } },
    );

    if (!rows.length) {
      throw new NotFoundException('Không tìm thấy người dùng.');
    }

    const u = rows[0];
    const referralCode = await this.ensureReferralCode(u.id, u.username, u.referral_code);
    const points = Math.max(0, Number(u.loyalty_points || 0));
    const tier = normalizeLoyaltyTier(u.loyalty_tier, points);
    const favSports = parseFavoriteSports(u.favorite_sports || u.sport_types);

    return {
      success: true,
      data: {
        id: Number(u.id),
        username: u.username,
        full_name: u.full_name || u.fullname || u.username,
        email: u.email || '',
        phone: u.phone || '',
        favorite_sports: favSports.csv || '',
        favorite_sports_list: favSports.list,
        preferred_branch_id: u.preferred_branch_id ?? null,
        email_notifications_enabled: Boolean(u.email_notifications_enabled ?? true),
        loyalty_points: points,
        loyalty_tier: tier,
        referral_code: referralCode,
        referred_by_code: u.referred_by_code || null,
      },
    };
  }

  /**
   * INTERNAL: POST /api/internal/users/batch-profiles
   */
  async getInternalBatchProfiles(body: {
    user_ids?: number[];
    sport?: string;
    only_email_enabled?: boolean;
    limit?: number;
  }) {
    const rawIds = Array.isArray(body?.user_ids) ? body.user_ids : undefined;
    const sportFilter = String(body?.sport || '').trim();
    const onlyEmailEnabled = Boolean(body?.only_email_enabled);
    const parsedLimit =
      body?.limit !== undefined && body?.limit !== null
        ? parseInt(String(body.limit), 10)
        : undefined;
    const limit =
      parsedLimit && Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, 1000)
        : undefined;

    if (rawIds !== undefined && rawIds.length === 0) {
      return { success: true, users: [] };
    }

    const params: Record<string, { type: sql.ISqlType; value: any }> = {};
    const whereClauses: string[] = [];

    if (rawIds !== undefined) {
      const validIds = Array.from(
        new Set(
          rawIds
            .map((v) => parseInt(String(v), 10))
            .filter((n) => Number.isFinite(n) && n > 0),
        ),
      );
      if (validIds.length === 0) {
        return { success: true, users: [] };
      }
      const placeholders = validIds.map((id, idx) => {
        const key = `uid_${idx}`;
        params[key] = { type: sql.Int, value: id };
        return `@${key}`;
      });
      whereClauses.push(`u.id IN (${placeholders.join(', ')})`);
    } else {
      whereClauses.push(`ISNULL(u.is_locked, 0) = 0`);
    }

    if (onlyEmailEnabled) {
      whereClauses.push(`ISNULL(u.email_notifications_enabled, 1) = 1`);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rows = await executeQuery(
      `
      SELECT u.id, u.username,
             ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as full_name,
             u.email, u.phone, u.avatar, u.role_id,
             u.favorite_sports, u.sport_types, u.preferred_branch_id,
             ISNULL(u.email_notifications_enabled, 1) as email_notifications_enabled,
             ISNULL(u.loyalty_points, 0) as loyalty_points,
             ISNULL(u.loyalty_tier, 'BRONZE') as loyalty_tier,
             u.referral_code, u.referred_by_code,
             ISNULL(u.elo_rating, 1200) as elo_rating,
             ISNULL(u.fair_play, 100) as fair_play
      FROM dbo.users u
      ${whereSql}
      ORDER BY u.id ASC
    `,
      params,
    );

    let mapped = rows
      .filter((u: any) => !sportFilter || matchesSportFilter(u.favorite_sports || u.sport_types, sportFilter))
      .map((u: any) => {
        const points = Math.max(0, Number(u.loyalty_points || 0));
        const fav = parseFavoriteSports(u.favorite_sports || u.sport_types);
        const referralCode =
          String(u.referral_code || '').trim() || buildReferralCode(u.username, Number(u.id));
        return {
          id: Number(u.id),
          username: u.username,
          full_name: u.full_name || u.username,
          email: u.email || '',
          phone: u.phone || '',
          avatar: u.avatar || null,
          role_id: Number(u.role_id || 3),
          favorite_sports: fav.csv || '',
          favorite_sports_list: fav.list,
          preferred_branch_id: u.preferred_branch_id ?? null,
          email_notifications_enabled: Boolean(u.email_notifications_enabled ?? true),
          loyalty_points: points,
          loyalty_tier: normalizeLoyaltyTier(u.loyalty_tier, points),
          referral_code: referralCode,
          referred_by_code: u.referred_by_code || null,
          elo_rating: Number(u.elo_rating ?? 1200),
          fair_play: Number(u.fair_play ?? 100),
        };
      });

    if (limit !== undefined) {
      mapped = mapped.slice(0, limit);
    }

    return {
      success: true,
      users: mapped,
    };
  }

  /**
   * INTERNAL: POST /api/internal/loyalty/award
   * Cộng điểm tích lũy nguyên tử & idempotent 100% chống cộng trùng qua UQ_loyalty_tx_reason_ref
   */
  async awardLoyaltyPoints(payload: AwardLoyaltyPayload): Promise<AwardLoyaltyResult> {
    const userId = parseInt(String(payload?.user_id), 10);
    const pointsDelta = parseInt(String(payload?.points_delta), 10);
    const reasonType = String(payload?.reason_type || '').trim().toUpperCase().slice(0, 40);
    const referenceId = String(payload?.reference_id || '').trim().slice(0, 120);
    const description =
      payload?.description !== undefined && payload?.description !== null
        ? String(payload.description).trim().slice(0, 300)
        : null;

    if (!Number.isFinite(userId) || userId <= 0) {
      throw new BadRequestException('user_id phải là số nguyên dương.');
    }
    if (!Number.isFinite(pointsDelta) || pointsDelta <= 0) {
      throw new BadRequestException('points_delta phải là số nguyên dương (> 0).');
    }
    if (!reasonType || !referenceId) {
      throw new BadRequestException('reason_type và reference_id là bắt buộc.');
    }

    const pool = await getDbPool();
    const tx = new sql.Transaction(pool);
    let txBegun = false;

    try {
      await tx.begin();
      txBegun = true;

      const userRes = await new sql.Request(tx)
        .input('userId', sql.Int, userId)
        .query(`
          SELECT id, ISNULL(loyalty_points, 0) as loyalty_points, ISNULL(loyalty_tier, 'BRONZE') as loyalty_tier
          FROM dbo.users WITH (UPDLOCK, ROWLOCK)
          WHERE id = @userId
        `);

      if (!userRes.recordset || userRes.recordset.length === 0) {
        await tx.rollback();
        txBegun = false;
        throw new NotFoundException('Không tìm thấy người dùng để cộng điểm Loyalty.');
      }

      const currentPoints = Math.max(0, Number(userRes.recordset[0].loyalty_points || 0));
      const previousTier = normalizeLoyaltyTier(userRes.recordset[0].loyalty_tier, currentPoints);
      const newPoints = currentPoints + pointsDelta;
      const newTier = computeLoyaltyTier(newPoints);

      try {
        await new sql.Request(tx)
          .input('userId', sql.Int, userId)
          .input('pointsDelta', sql.Int, pointsDelta)
          .input('reasonType', sql.VarChar(40), reasonType)
          .input('referenceId', sql.VarChar(120), referenceId)
          .input('description', sql.NVarChar(300), description)
          .input('balanceAfter', sql.Int, newPoints)
          .input('tierAfter', sql.VarChar(20), newTier)
          .query(`
            INSERT INTO dbo.loyalty_transactions (
              user_id, points_delta, reason_type, reference_id, description, balance_after, tier_after
            )
            VALUES (
              @userId, @pointsDelta, @reasonType, @referenceId, @description, @balanceAfter, @tierAfter
            )
          `);
      } catch (insertErr: any) {
        const sqlErrNum =
          insertErr?.number ??
          insertErr?.originalError?.info?.number ??
          insertErr?.precedingErrors?.[0]?.number;
        if (sqlErrNum === 2601 || sqlErrNum === 2627) {
          await tx.rollback();
          txBegun = false;
          return {
            success: true,
            awarded: false,
            already_processed: true,
            loyalty_points: currentPoints,
            loyalty_tier: previousTier,
            previous_tier: previousTier,
            tier_upgraded: false,
          };
        }
        throw insertErr;
      }

      await new sql.Request(tx)
        .input('userId', sql.Int, userId)
        .input('loyaltyPoints', sql.Int, newPoints)
        .input('loyaltyTier', sql.VarChar(20), newTier)
        .query(`
          UPDATE dbo.users
          SET loyalty_points = @loyaltyPoints,
              loyalty_tier = @loyaltyTier,
              updated_at = GETDATE()
          WHERE id = @userId
        `);

      await tx.commit();
      txBegun = false;

      return {
        success: true,
        awarded: true,
        already_processed: false,
        loyalty_points: newPoints,
        loyalty_tier: newTier,
        previous_tier: previousTier,
        tier_upgraded: isTierUpgraded(previousTier, newTier),
      };
    } catch (err) {
      if (txBegun) {
        try {
          await tx.rollback();
        } catch {}
      }
      throw err;
    }
  }

  /**
   * INTERNAL: POST /api/internal/loyalty/set-tier
   * Điều chỉnh hạng thành viên nội bộ (chỉ dành cho internal secret)
   */
  async setInternalLoyaltyTier(body: {
    user_id: number;
    loyalty_tier: string;
    loyalty_points?: number;
  }) {
    const userId = parseInt(String(body?.user_id), 10);
    const requestedTier = String(body?.loyalty_tier || '').trim().toUpperCase() as LoyaltyTier;

    if (!Number.isFinite(userId) || userId <= 0) {
      throw new BadRequestException('user_id phải là số nguyên dương.');
    }
    if (!['BRONZE', 'SILVER', 'GOLD', 'PRO'].includes(requestedTier)) {
      throw new BadRequestException('loyalty_tier phải là một trong: BRONZE, SILVER, GOLD, PRO.');
    }

    const rows = await executeQuery(
      `SELECT id, ISNULL(loyalty_points, 0) as loyalty_points, ISNULL(loyalty_tier, 'BRONZE') as loyalty_tier FROM dbo.users WHERE id = @id`,
      { id: { type: sql.Int, value: userId } },
    );
    if (!rows.length) {
      throw new NotFoundException('Không tìm thấy người dùng.');
    }

    const currentPoints = Math.max(0, Number(rows[0].loyalty_points || 0));
    const previousTier = normalizeLoyaltyTier(rows[0].loyalty_tier, currentPoints);
    const nextPoints =
      body?.loyalty_points !== undefined && body?.loyalty_points !== null
        ? Math.max(0, parseInt(String(body.loyalty_points), 10) || 0)
        : Math.max(currentPoints, TIER_THRESHOLDS[requestedTier]);

    await executeQuery(
      `
      UPDATE dbo.users
      SET loyalty_tier = @tier,
          loyalty_points = @points,
          updated_at = GETDATE()
      WHERE id = @id
    `,
      {
        id: { type: sql.Int, value: userId },
        tier: { type: sql.VarChar(20), value: requestedTier },
        points: { type: sql.Int, value: nextPoints },
      },
    );

    return {
      success: true,
      user_id: userId,
      previous_tier: previousTier,
      loyalty_tier: requestedTier,
      loyalty_points: nextPoints,
      tier_upgraded: isTierUpgraded(previousTier, requestedTier),
    };
  }

  /**
   * INTERNAL: POST /api/internal/users/unsubscribe-email
   * Tắt email_notifications_enabled = 0 theo user_id / email / phone
   */
  async unsubscribeEmailInternal(body: {
    email?: string;
    phone?: string;
    user_id?: number;
  }) {
    const userId =
      body?.user_id !== undefined && body?.user_id !== null && String(body.user_id).trim() !== ''
        ? parseInt(String(body.user_id), 10)
        : null;
    const normEmail = normalizeEmail(body?.email);
    const normPhone = normalizePhone(body?.phone);
    const rawPhone = String(body?.phone || '').trim();

    if ((!userId || !Number.isFinite(userId)) && !normEmail && !normPhone && !rawPhone) {
      throw new BadRequestException('Cần cung cấp ít nhất một trong: user_id, email hoặc phone.');
    }

    const conditions: string[] = [];
    const params: Record<string, { type: sql.ISqlType; value: any }> = {};

    if (userId && Number.isFinite(userId) && userId > 0) {
      conditions.push('id = @userId');
      params.userId = { type: sql.Int, value: userId };
    }

    if (normEmail) {
      conditions.push('LOWER(LTRIM(RTRIM(ISNULL(email, \'\')))) = @email');
      params.email = { type: sql.NVarChar(150), value: normEmail };
    }

    if (normPhone || rawPhone) {
      const phoneVariants = Array.from(
        new Set(
          [
            rawPhone,
            normPhone,
            normPhone.startsWith('0') ? `84${normPhone.slice(1)}` : '',
            normPhone.startsWith('0') ? `+84${normPhone.slice(1)}` : '',
          ].filter(Boolean),
        ),
      );
      const phoneChecks = phoneVariants.map((variant, idx) => {
        const key = `phone_${idx}`;
        params[key] = { type: sql.NVarChar(30), value: variant };
        return `REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM(ISNULL(phone, ''))), ' ', ''), '-', ''), '.', ''), '(', '') = @${key}`;
      });
      if (phoneChecks.length > 0) {
        conditions.push(`(${phoneChecks.join(' OR ')})`);
      }
    }

    if (conditions.length === 0) {
      return { success: true, updated_count: 0 };
    }

    const updated = await executeQuery(
      `
      UPDATE dbo.users
      SET email_notifications_enabled = 0,
          updated_at = GETDATE()
      OUTPUT INSERTED.id
      WHERE ${conditions.join(' OR ')}
    `,
      params,
    );

    return {
      success: true,
      updated_count: updated.length,
    };
  }

  /**
   * Khóa / Mở khóa tài khoản khách hàng
   */
  async toggleLockUser(id: number) {
    const users = await executeQuery('SELECT id, is_locked FROM users WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    if (!users.length) throw new NotFoundException('Không tìm thấy người dùng!');

    const newState = users[0].is_locked ? 0 : 1;
    await executeQuery('UPDATE users SET is_locked = @isLocked WHERE id = @id', {
      id: { type: sql.Int, value: id },
      isLocked: { type: sql.Bit, value: newState },
    });

    return {
      success: true,
      is_locked: newState === 1,
      message: newState === 1 ? 'Đã khóa tài khoản' : 'Đã mở khóa tài khoản',
    };
  }

  /**
   * Cập nhật quyền người dùng (Role)
   */
  async updateUserRole(id: number, roleId: number) {
    await executeQuery('UPDATE users SET role_id = @roleId WHERE id = @id', {
      id: { type: sql.Int, value: id },
      roleId: { type: sql.Int, value: roleId },
    });
    return { success: true, role_id: roleId, message: 'Cập nhật quyền thành công' };
  }

  /**
   * Lấy danh sách nhân viên cơ sở (role_id = 2)
   * Trả về mảng trực tiếp cho TabStaff.jsx
   */
  async getAllStaff() {
    return executeQuery(`
      SELECT u.id, u.username, u.phone, u.role_id, u.created_at,
             ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as fullname,
             u.full_name,
             ISNULL(u.email, '') as email,
             u.branch_id,
             b.name as branch_name,
             ISNULL(u.is_locked, 0) as is_locked
      FROM users u
      LEFT JOIN branches b ON u.branch_id = b.id
      WHERE u.role_id = 2
      ORDER BY u.created_at DESC
    `);
  }

  /**
   * Thêm nhân viên mới (kế thừa migrate_staff.js và logic backend cũ)
   * Trả về { success: true, data: insertedUser } để TabStaff.jsx hiển thị ngay
   */
  async createStaff(body: any) {
    const { fullname, full_name, email, phone, password, branch_id } = body;
    const name = fullname || full_name;

    if (!name || !phone || !password) {
      throw new BadRequestException('Thiếu thông tin bắt buộc (họ tên, SĐT, mật khẩu)!');
    }

    // Kiểm tra trùng số điện thoại
    const checkPhone = await executeQuery('SELECT id FROM users WHERE phone = @phone', {
      phone: { type: sql.NVarChar, value: phone },
    });
    if (checkPhone.length > 0) {
      throw new BadRequestException('Số điện thoại này đã được sử dụng!');
    }

    // Tự sinh username bằng phone nếu không gửi kèm
    const username = body.username || phone;
    const checkUser = await executeQuery('SELECT id FROM users WHERE username = @username', {
      username: { type: sql.NVarChar, value: username },
    });
    if (checkUser.length > 0) {
      throw new BadRequestException('Tên tài khoản này đã được sử dụng!');
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const inserted = await executeQuery(
      `
      INSERT INTO users (username, password, phone, full_name, fullname, email, branch_id, role_id, is_locked)
      OUTPUT INSERTED.id, INSERTED.username, INSERTED.phone,
             ISNULL(INSERTED.full_name, INSERTED.username) as fullname,
             INSERTED.full_name, INSERTED.email, INSERTED.branch_id, INSERTED.role_id,
             ISNULL(INSERTED.is_locked, 0) as is_locked, INSERTED.created_at
      VALUES (@username, @password, @phone, @fullname, @fullname, @email, @branchId, 2, 0)
    `,
      {
        username: { type: sql.NVarChar, value: username },
        password: { type: sql.NVarChar, value: hashedPassword },
        phone: { type: sql.NVarChar, value: phone },
        fullname: { type: sql.NVarChar, value: name },
        email: { type: sql.NVarChar, value: email || null },
        branchId: { type: sql.Int, value: branch_id ? parseInt(branch_id, 10) : null },
      },
    );

    if (inserted[0]?.id) {
      await this.ensureReferralCode(Number(inserted[0].id), inserted[0].username, null);
    }

    return { success: true, data: inserted[0] };
  }

  /**
   * Cập nhật thông tin nhân viên
   */
  async updateStaff(id: number, body: any) {
    const { fullname, full_name, email, phone, branch_id, password } = body;
    const name = fullname || full_name;

    let updatePasswordSql = '';
    const params: any = {
      id: { type: sql.Int, value: id },
      fullname: { type: sql.NVarChar, value: name || null },
      email: { type: sql.NVarChar, value: email || null },
      phone: { type: sql.NVarChar, value: phone },
      branchId: { type: sql.Int, value: branch_id ? parseInt(branch_id, 10) : null },
    };

    if (password && password.trim() !== '') {
      params.password = { type: sql.NVarChar, value: await bcrypt.hash(password, 10) };
      updatePasswordSql = ', password = @password';
    }

    const updated = await executeQuery(
      `
      UPDATE users
      SET full_name = ISNULL(@fullname, full_name),
          fullname = ISNULL(@fullname, fullname),
          email = @email,
          phone = @phone,
          branch_id = @branchId
          ${updatePasswordSql},
          updated_at = GETDATE()
      OUTPUT INSERTED.id, INSERTED.username, INSERTED.phone,
             ISNULL(INSERTED.full_name, INSERTED.username) as fullname,
             INSERTED.full_name, INSERTED.email, INSERTED.branch_id, INSERTED.role_id,
             ISNULL(INSERTED.is_locked, 0) as is_locked, INSERTED.created_at
      WHERE id = @id AND role_id = 2
    `,
      params,
    );

    if (updated.length === 0) {
      throw new NotFoundException('Không tìm thấy nhân sự!');
    }

    return { success: true, data: updated[0] };
  }

  /**
   * Khóa / Mở khóa tài khoản nhân sự
   */
  async toggleLockStaff(id: number) {
    const current = await executeQuery('SELECT is_locked FROM users WHERE id = @id AND role_id = 2', {
      id: { type: sql.Int, value: id },
    });
    if (current.length === 0) {
      throw new NotFoundException('Không tìm thấy nhân sự!');
    }

    const newState = current[0].is_locked ? 0 : 1;
    await executeQuery('UPDATE users SET is_locked = @isLocked WHERE id = @id AND role_id = 2', {
      id: { type: sql.Int, value: id },
      isLocked: { type: sql.Bit, value: newState },
    });

    return { success: true, is_locked: newState === 1 };
  }

  /**
   * Xóa tài khoản nhân sự
   */
  async deleteStaff(id: number) {
    await executeQuery('DELETE FROM users WHERE id = @id AND role_id = 2', {
      id: { type: sql.Int, value: id },
    });
    return { success: true, message: 'Đã xóa nhân sự thành công' };
  }
}
