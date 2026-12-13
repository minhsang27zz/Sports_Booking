import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { executeQuery, sql } from '../../database/ormconfig';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import {
  buildReferralCode,
  getJwtSecret,
  normalizeEmail,
  normalizeLoyaltyTier,
  normalizePhone,
  parseFavoriteSports,
  postBookingInternalBestEffort,
} from '../../common/loyalty.utils';

const ROLE_MAP: Record<number, string> = {
  1: 'admin',
  2: 'staff',
  3: 'user',
};

@Injectable()
export class AuthService {
  private readonly jwtSecret = getJwtSecret();

  private async ensureReferralCode(
    userId: number,
    username: string,
    existingCode?: string | null,
  ): Promise<string> {
    const trimmed = String(existingCode || '').trim();
    if (trimmed) return trimmed;
    const generated = buildReferralCode(username, userId);
    try {
      await executeQuery(
        `UPDATE dbo.users SET referral_code = @code WHERE id = @id AND (referral_code IS NULL OR LTRIM(RTRIM(referral_code)) = '')`,
        {
          id: { type: sql.Int, value: userId },
          code: { type: sql.VarChar(40), value: generated },
        },
      );
    } catch {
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
   * Đăng ký tài khoản khách hàng mới (role_id = 3)
   * Hỗ trợ mã giới thiệu (referral_code / referred_by_code / ref) kèm chống gian lận nghiêm ngặt
   */
  async register(body: {
    username: string;
    password: string;
    phone: string;
    email?: string;
    full_name?: string;
    fullname?: string;
    referral_code?: string;
    referred_by_code?: string;
    ref?: string;
    favorite_sports?: string | string[];
    sport_types?: string | string[];
    preferred_branch_id?: number | string | null;
    email_notifications_enabled?: boolean | number | string;
  }) {
    const username = String(body?.username || '').trim();
    const password = String(body?.password || '');
    const phone = String(body?.phone || '').trim();
    const emailRaw = String(body?.email || '').trim();
    const normEmail = normalizeEmail(emailRaw);
    const normPhone = normalizePhone(phone);
    const name = String(body?.fullname || body?.full_name || username).trim();

    if (!username || !password || !phone) {
      throw new BadRequestException(
        'Vui lòng điền đầy đủ thông tin bắt buộc (tên đăng nhập, mật khẩu, SĐT)!',
      );
    }

    // 1. Kiểm tra mã giới thiệu & chống gian lận (Strict Referral Anti-Fraud)
    const rawRefInput = String(
      body?.referral_code ?? body?.referred_by_code ?? body?.ref ?? '',
    ).trim();
    let referrer: {
      id: number;
      username: string;
      phone: string | null;
      email: string | null;
      referral_code: string;
    } | null = null;

    if (rawRefInput) {
      const upperRef = rawRefInput.toUpperCase();
      const refRows = await executeQuery(
        `
        SELECT TOP 1 id, username, phone, email, referral_code
        FROM dbo.users
        WHERE UPPER(referral_code) = @refCode
      `,
        { refCode: { type: sql.VarChar(40), value: upperRef } },
      );

      if (!refRows.length) {
        throw new BadRequestException('Mã giới thiệu không hợp lệ hoặc không tồn tại.');
      }

      const candidate = refRows[0];
      const refUsernameLower = String(candidate.username || '').trim().toLowerCase();
      const refPhoneNorm = normalizePhone(candidate.phone);
      const refEmailNorm = normalizeEmail(candidate.email);

      const isSameUsername = refUsernameLower !== '' && refUsernameLower === username.toLowerCase();
      const isSamePhone = normPhone !== '' && refPhoneNorm !== '' && normPhone === refPhoneNorm;
      const isSameEmail = normEmail !== '' && refEmailNorm !== '' && normEmail === refEmailNorm;

      if (isSameUsername || isSamePhone || isSameEmail) {
        throw new BadRequestException(
          'Không thể sử dụng mã giới thiệu của chính bạn hoặc trùng SĐT/Email với người giới thiệu.',
        );
      }

      referrer = {
        id: Number(candidate.id),
        username: String(candidate.username),
        phone: candidate.phone || null,
        email: candidate.email || null,
        referral_code: String(candidate.referral_code),
      };
    }

    // 2. Kiểm tra trùng username hoặc phone
    const existing = await executeQuery(
      `SELECT id, username, phone FROM dbo.users WHERE LOWER(username) = LOWER(@username) OR phone = @phone`,
      {
        username: { type: sql.NVarChar, value: username },
        phone: { type: sql.NVarChar, value: phone },
      },
    );

    if (existing.length > 0) {
      const match = existing[0];
      if (String(match.username || '').toLowerCase() === username.toLowerCase()) {
        throw new BadRequestException('Tên tài khoản này đã có người sử dụng.');
      }
      throw new BadRequestException('Số điện thoại này đã được đăng ký tài khoản.');
    }

    // Kiểm tra thêm trùng số điện thoại sau khi chuẩn hóa (+84 vs 0...)
    if (normPhone && normPhone !== phone) {
      const existingNormPhone = await executeQuery(
        `SELECT id FROM dbo.users WHERE REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '+84', '0') = @normPhone`,
        { normPhone: { type: sql.NVarChar, value: normPhone } },
      );
      if (existingNormPhone.length > 0) {
        throw new BadRequestException('Số điện thoại này đã được đăng ký tài khoản.');
      }
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const favSports = parseFavoriteSports(
      body?.favorite_sports !== undefined ? body.favorite_sports : body?.sport_types,
    );
    const preferredBranchId =
      body?.preferred_branch_id !== undefined &&
      body?.preferred_branch_id !== null &&
      String(body.preferred_branch_id).trim() !== ''
        ? parseInt(String(body.preferred_branch_id), 10) || null
        : null;
    const emailNotifEnabled =
      body?.email_notifications_enabled !== undefined &&
      body?.email_notifications_enabled !== null
        ? Boolean(body.email_notifications_enabled)
        : true;

    const inserted = await executeQuery(
      `
      INSERT INTO dbo.users (
        username, password, phone, email, full_name, fullname, role_id, is_locked,
        fair_play, fair_play_score, favorite_sports, sport_types, preferred_branch_id,
        email_notifications_enabled, referred_by_code, loyalty_points, loyalty_tier
      )
      OUTPUT INSERTED.id, INSERTED.username, INSERTED.phone, INSERTED.email,
             INSERTED.full_name, INSERTED.fullname, INSERTED.role_id,
             INSERTED.favorite_sports, INSERTED.preferred_branch_id,
             INSERTED.email_notifications_enabled, INSERTED.referred_by_code,
             INSERTED.loyalty_points, INSERTED.loyalty_tier
      VALUES (
        @username, @password, @phone, @email, @fullName, @fullName, 3, 0,
        100, 100.0, @favoriteSports, @favoriteSports, @preferredBranchId,
        @emailNotifEnabled, @referredByCode, 0, 'BRONZE'
      )
    `,
      {
        username: { type: sql.NVarChar, value: username },
        password: { type: sql.NVarChar, value: hashedPassword },
        phone: { type: sql.NVarChar, value: phone },
        email: { type: sql.NVarChar(150), value: normEmail || null },
        fullName: { type: sql.NVarChar, value: name },
        favoriteSports: { type: sql.NVarChar(300), value: favSports.csv },
        preferredBranchId: { type: sql.Int, value: preferredBranchId },
        emailNotifEnabled: { type: sql.Bit, value: emailNotifEnabled ? 1 : 0 },
        referredByCode: {
          type: sql.VarChar(40),
          value: referrer ? referrer.referral_code : null,
        },
      },
    );

    const newUser = inserted[0];
    const newUserId = Number(newUser.id);

    // 3. Sinh mã giới thiệu duy nhất REF_{CLEAN_USERNAME}_{id}
    const ownReferralCode = buildReferralCode(username, newUserId);
    await executeQuery(
      `UPDATE dbo.users SET referral_code = @referralCode WHERE id = @id`,
      {
        id: { type: sql.Int, value: newUserId },
        referralCode: { type: sql.VarChar(40), value: ownReferralCode },
      },
    );

    // 4. Ghi nhận referral REGISTERED sang 2-booking-service (best-effort, 0 voucher ở bước đăng ký)
    if (referrer) {
      await postBookingInternalBestEffort(
        '/api/internal/referrals/register',
        {
          referrer_user_id: referrer.id,
          referred_user_id: newUserId,
          referral_code: referrer.referral_code,
        },
        'AuthService:ReferralRegister',
      );
    }

    return {
      success: true,
      message: 'Đăng ký thành công! Vui lòng đăng nhập.',
      referral_code: ownReferralCode,
      loyalty_points: 0,
      loyalty_tier: 'BRONZE',
      user: {
        id: newUserId,
        username,
        name,
        full_name: name,
        fullname: name,
        email: normEmail || '',
        phone,
        role_id: 3,
        role: 'user',
        referral_code: ownReferralCode,
        referred_by_code: referrer ? referrer.referral_code : null,
        loyalty_points: 0,
        loyalty_tier: 'BRONZE',
        favorite_sports: favSports.csv || null,
        favorite_sports_list: favSports.list,
        preferred_branch_id: preferredBranchId,
        email_notifications_enabled: emailNotifEnabled,
      },
    };
  }

  /**
   * Đăng nhập người dùng (hỗ trợ cả 3 role: admin, staff, user)
   */
  async login(body: { identifier?: string; username?: string; password?: string }) {
    const identifier = body.identifier || body.username;
    const password = body.password;

    if (!identifier || !password) {
      throw new BadRequestException('Vui lòng nhập tài khoản và mật khẩu.');
    }

    const users = await executeQuery(
      'SELECT * FROM users WHERE username = @username OR phone = @username',
      { username: { type: sql.NVarChar, value: identifier } },
    );

    const user = users[0];
    if (!user) {
      throw new UnauthorizedException('Sai thông tin đăng nhập hoặc mật khẩu.');
    }

    if (user.is_locked) {
      throw new UnauthorizedException(
        'Tài khoản này hiện đang bị khóa. Vui lòng liên hệ ban quản trị.',
      );
    }

    let isMatch = false;
    try {
      isMatch = await bcrypt.compare(password, user.password);
    } catch {
      isMatch = false;
    }

    // Hỗ trợ kiểm tra mật khẩu thường nếu bản ghi cũ chưa mã hóa
    if (!isMatch && password !== user.password) {
      throw new UnauthorizedException('Sai thông tin đăng nhập hoặc mật khẩu.');
    }

    const roleName = ROLE_MAP[user.role_id] || 'user';
    const referralCode = await this.ensureReferralCode(
      Number(user.id),
      user.username,
      user.referral_code,
    );
    const loyaltyPoints = Math.max(0, Number(user.loyalty_points || 0));
    const loyaltyTier = normalizeLoyaltyTier(user.loyalty_tier, loyaltyPoints);
    const favSports = parseFavoriteSports(user.favorite_sports || user.sport_types);

    const token = jwt.sign(
      {
        id: user.id,
        username: user.username,
        role_id: user.role_id,
        role: roleName,
        branch_id: user.branch_id,
      },
      this.jwtSecret,
      { expiresIn: '7d' },
    );

    return {
      success: true,
      message: 'Đăng nhập thành công!',
      token,
      user: {
        id: user.id,
        username: user.username,
        name: user.full_name || user.fullname || user.username,
        role_id: user.role_id,
        role: roleName,
        phone: user.phone || '',
        email: user.email || '',
        branch_id: user.branch_id,
        preferred_branch_id: user.preferred_branch_id ?? null,
        email_notifications_enabled: Boolean(user.email_notifications_enabled ?? true),
        avatar: user.avatar || null,
        favorite_sports: favSports.csv || null,
        favorite_sports_list: favSports.list,
        skill_level: user.skill_level || 'intermediate',
        fair_play: user.fair_play || 100,
        referral_code: referralCode,
        referred_by_code: user.referred_by_code || null,
        loyalty_points: loyaltyPoints,
        loyalty_tier: loyaltyTier,
      },
    };
  }

  /**
   * Xem thông tin cá nhân và hồ sơ thể thao
   */
  async getProfile(userId: number) {
    const users = await executeQuery(
      `
      SELECT u.id, u.username, u.full_name, u.fullname, u.email, u.phone, u.role_id, u.branch_id, u.avatar,
             u.favorite_sports, u.sport_types, u.preferred_branch_id,
             ISNULL(u.email_notifications_enabled, 1) as email_notifications_enabled,
             u.referral_code, u.referred_by_code,
             ISNULL(u.loyalty_points, 0) as loyalty_points,
             ISNULL(u.loyalty_tier, 'BRONZE') as loyalty_tier,
             ISNULL(u.elo_rating, 1200) as elo_rating,
             u.age, u.position, u.favorite_position, u.skill_level,
             u.fair_play, u.fair_play_score, u.created_at, r.name as role_name, b.name as branch_name
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      LEFT JOIN branches b ON u.branch_id = b.id
      WHERE u.id = @id
    `,
      { id: { type: sql.Int, value: userId } },
    );

    if (!users.length) {
      throw new NotFoundException('Không tìm thấy thông tin người dùng.');
    }

    const u = users[0];
    const referralCode = await this.ensureReferralCode(
      Number(u.id),
      u.username,
      u.referral_code,
    );
    const loyaltyPoints = Math.max(0, Number(u.loyalty_points || 0));
    const loyaltyTier = normalizeLoyaltyTier(u.loyalty_tier, loyaltyPoints);
    const favSports = parseFavoriteSports(u.favorite_sports || u.sport_types);

    return {
      success: true,
      user: {
        id: u.id,
        username: u.username,
        name: u.full_name || u.fullname || u.username,
        fullname: u.full_name || u.fullname || u.username,
        full_name: u.full_name || u.fullname || u.username,
        email: u.email || '',
        phone: u.phone || '',
        role_id: u.role_id,
        role: u.role_name?.toLowerCase() || ROLE_MAP[u.role_id] || 'user',
        branch_id: u.branch_id,
        branch_name: u.branch_name,
        preferred_branch_id: u.preferred_branch_id ?? null,
        email_notifications_enabled: Boolean(u.email_notifications_enabled ?? true),
        avatar: u.avatar,
        favorite_sports: favSports.csv || '',
        favorite_sports_list: favSports.list,
        sport_types: favSports.csv || '',
        age: u.age,
        position: u.position || u.favorite_position || '',
        favorite_position: u.favorite_position || u.position || '',
        skill_level: u.skill_level || 'intermediate',
        elo_rating: Number(u.elo_rating ?? 1200),
        fair_play: u.fair_play || 100,
        fair_play_score: u.fair_play_score || 100.0,
        referral_code: referralCode,
        referred_by_code: u.referred_by_code || null,
        loyalty_points: loyaltyPoints,
        loyalty_tier: loyaltyTier,
        created_at: u.created_at,
      },
    };
  }

  /**
   * Cập nhật thông tin cá nhân và hồ sơ thể thao (giữ tương thích đầy đủ + Phase 4 preferences)
   */
  async updateProfile(userId: number, body: any) {
    const {
      full_name,
      fullname,
      email,
      phone,
      avatar,
      favorite_sports,
      favoriteSports,
      sport_types,
      preferred_branch_id,
      preferredBranchId,
      email_notifications_enabled,
      emailNotificationsEnabled,
      age,
      position,
      favorite_position,
      skill_level,
    } = body;

    const name = fullname || full_name;
    const hasSportsField =
      favorite_sports !== undefined ||
      favoriteSports !== undefined ||
      sport_types !== undefined;
    const rawSports =
      favorite_sports !== undefined
        ? favorite_sports
        : favoriteSports !== undefined
          ? favoriteSports
          : sport_types;
    const parsedSportsCsv = hasSportsField ? parseFavoriteSports(rawSports).csv : null;

    const hasBranchField =
      preferred_branch_id !== undefined || preferredBranchId !== undefined;
    const rawBranch =
      preferred_branch_id !== undefined ? preferred_branch_id : preferredBranchId;
    const parsedBranchId =
      hasBranchField && rawBranch !== null && rawBranch !== '' && rawBranch !== 0 && rawBranch !== '0'
        ? parseInt(String(rawBranch), 10) || null
        : null;

    const hasEmailPref =
      email_notifications_enabled !== undefined || emailNotificationsEnabled !== undefined;
    const rawEmailPref =
      email_notifications_enabled !== undefined
        ? email_notifications_enabled
        : emailNotificationsEnabled;
    let parsedEmailPref: number | null = null;
    if (hasEmailPref) {
      if (typeof rawEmailPref === 'string') {
        const lower = rawEmailPref.trim().toLowerCase();
        parsedEmailPref =
          lower === 'false' || lower === '0' || lower === 'no' || lower === 'off' ? 0 : 1;
      } else {
        parsedEmailPref = Boolean(rawEmailPref) ? 1 : 0;
      }
    }

    const pos = position || favorite_position;

    await executeQuery(
      `
      UPDATE users SET 
        full_name = ISNULL(@fullName, full_name),
        fullname = ISNULL(@fullName, fullname),
        email = ISNULL(@email, email),
        phone = ISNULL(@phone, phone),
        avatar = ISNULL(@avatar, avatar),
        favorite_sports = CASE WHEN @updateSports = 1 THEN @sports ELSE favorite_sports END,
        sport_types = CASE WHEN @updateSports = 1 THEN @sports ELSE sport_types END,
        preferred_branch_id = CASE WHEN @updateBranch = 1 THEN @preferredBranchId ELSE preferred_branch_id END,
        email_notifications_enabled = ISNULL(@emailNotifEnabled, email_notifications_enabled),
        age = ISNULL(@age, age),
        position = ISNULL(@position, position),
        favorite_position = ISNULL(@position, favorite_position),
        skill_level = ISNULL(@skillLevel, skill_level),
        elo_rating = ISNULL(@eloRating, elo_rating),
        lat = ISNULL(@lat, lat),
        lng = ISNULL(@lng, lng),
        fair_play = ISNULL(@fairPlay, fair_play),
        updated_at = GETDATE()
      WHERE id = @id
    `,
      {
        id: { type: sql.Int, value: userId },
        fullName: { type: sql.NVarChar, value: name || null },
        email: { type: sql.NVarChar, value: email !== undefined ? normalizeEmail(email) || null : null },
        phone: { type: sql.NVarChar, value: phone || null },
        avatar: { type: sql.NVarChar, value: avatar || null },
        updateSports: { type: sql.Bit, value: hasSportsField ? 1 : 0 },
        sports: { type: sql.NVarChar(300), value: parsedSportsCsv },
        updateBranch: { type: sql.Bit, value: hasBranchField ? 1 : 0 },
        preferredBranchId: { type: sql.Int, value: parsedBranchId },
        emailNotifEnabled: { type: sql.Bit, value: parsedEmailPref },
        age: { type: sql.Int, value: age ? parseInt(age, 10) : null },
        position: { type: sql.NVarChar, value: pos || null },
        skillLevel: { type: sql.NVarChar, value: skill_level || null },
        eloRating: { type: sql.Int, value: body.elo_rating ? parseInt(body.elo_rating, 10) : null },
        lat: { type: sql.Float, value: body.lat ? parseFloat(body.lat) : null },
        lng: { type: sql.Float, value: body.lng ? parseFloat(body.lng) : null },
        fairPlay: { type: sql.Int, value: body.fair_play ? parseInt(body.fair_play, 10) : null },
      },
    );

    return { success: true, message: 'Cập nhật thông tin thành công!' };
  }
}
