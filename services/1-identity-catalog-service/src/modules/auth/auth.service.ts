import { Injectable, UnauthorizedException, BadRequestException, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../../database/ormconfig';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';

const ROLE_MAP: Record<number, string> = {
  1: 'admin',
  2: 'staff',
  3: 'user',
};

@Injectable()
export class AuthService {
  private readonly jwtSecret = process.env.JWT_SECRET || 'sporty_jwt_super_secret_key_2026';

  /**
   * Đăng ký tài khoản khách hàng mới (role_id = 3)
   */
  async register(body: { username: string; password: string; phone: string; full_name?: string; fullname?: string }) {
    const { username, password, phone } = body;
    const name = body.fullname || body.full_name || username;

    if (!username || !password || !phone) {
      throw new BadRequestException('Vui lòng điền đầy đủ thông tin bắt buộc (tên đăng nhập, mật khẩu, SĐT)!');
    }

    // Kiểm tra trùng username hoặc phone
    const existing = await executeQuery(
      'SELECT id, username, phone FROM users WHERE username = @username OR phone = @phone',
      {
        username: { type: sql.NVarChar, value: username },
        phone: { type: sql.NVarChar, value: phone },
      }
    );

    if (existing.length > 0) {
      const match = existing[0];
      if (match.username.toLowerCase() === username.toLowerCase()) {
        throw new BadRequestException('Tên tài khoản này đã có người sử dụng.');
      }
      throw new BadRequestException('Số điện thoại này đã được đăng ký tài khoản.');
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    await executeQuery(
      `INSERT INTO users (username, password, phone, full_name, fullname, role_id, is_locked, fair_play, fair_play_score) 
       VALUES (@username, @password, @phone, @fullName, @fullName, 3, 0, 100, 100.0)`,
      {
        username: { type: sql.NVarChar, value: username },
        password: { type: sql.NVarChar, value: hashedPassword },
        phone: { type: sql.NVarChar, value: phone },
        fullName: { type: sql.NVarChar, value: name },
      }
    );

    return { success: true, message: 'Đăng ký thành công! Vui lòng đăng nhập.' };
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
      { username: { type: sql.NVarChar, value: identifier } }
    );

    const user = users[0];
    if (!user) {
      throw new UnauthorizedException('Sai thông tin đăng nhập hoặc mật khẩu.');
    }

    if (user.is_locked) {
      throw new UnauthorizedException('Tài khoản này hiện đang bị khóa. Vui lòng liên hệ ban quản trị.');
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

    const token = jwt.sign(
      {
        id: user.id,
        username: user.username,
        role_id: user.role_id,
        role: roleName,
        branch_id: user.branch_id,
      },
      this.jwtSecret,
      { expiresIn: '7d' }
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
        avatar: user.avatar || null,
        favorite_sports: user.favorite_sports || user.sport_types || null,
        skill_level: user.skill_level || 'intermediate',
        fair_play: user.fair_play || 100,
      },
    };
  }

  /**
   * Xem thông tin cá nhân và hồ sơ thể thao
   */
  async getProfile(userId: number) {
    const users = await executeQuery(`
      SELECT u.id, u.username, u.full_name, u.fullname, u.email, u.phone, u.role_id, u.branch_id, u.avatar,
             u.favorite_sports, u.sport_types, u.age, u.position, u.favorite_position, u.skill_level,
             u.fair_play, u.fair_play_score, u.created_at, r.name as role_name, b.name as branch_name
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      LEFT JOIN branches b ON u.branch_id = b.id
      WHERE u.id = @id
    `, { id: { type: sql.Int, value: userId } });

    if (!users.length) {
      throw new NotFoundException('Không tìm thấy thông tin người dùng.');
    }

    const u = users[0];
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
        avatar: u.avatar,
        favorite_sports: u.favorite_sports || u.sport_types || '',
        sport_types: u.sport_types || u.favorite_sports || '',
        age: u.age,
        position: u.position || u.favorite_position || '',
        favorite_position: u.favorite_position || u.position || '',
        skill_level: u.skill_level || 'intermediate',
        fair_play: u.fair_play || 100,
        fair_play_score: u.fair_play_score || 100.0,
        created_at: u.created_at,
      },
    };
  }

  /**
   * Cập nhật thông tin cá nhân và hồ sơ thể thao
   */
  async updateProfile(userId: number, body: any) {
    const {
      full_name,
      fullname,
      email,
      phone,
      avatar,
      favorite_sports,
      sport_types,
      age,
      position,
      favorite_position,
      skill_level,
    } = body;

    const name = fullname || full_name;
    const sports = favorite_sports || sport_types;
    const pos = position || favorite_position;

    await executeQuery(`
      UPDATE users SET 
        full_name = ISNULL(@fullName, full_name),
        fullname = ISNULL(@fullName, fullname),
        email = ISNULL(@email, email),
        phone = ISNULL(@phone, phone),
        avatar = ISNULL(@avatar, avatar),
        favorite_sports = ISNULL(@sports, favorite_sports),
        sport_types = ISNULL(@sports, sport_types),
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
    `, {
      id: { type: sql.Int, value: userId },
      fullName: { type: sql.NVarChar, value: name || null },
      email: { type: sql.NVarChar, value: email || null },
      phone: { type: sql.NVarChar, value: phone || null },
      avatar: { type: sql.NVarChar, value: avatar || null },
      sports: { type: sql.NVarChar, value: sports || null },
      age: { type: sql.Int, value: age ? parseInt(age, 10) : null },
      position: { type: sql.NVarChar, value: pos || null },
      skillLevel: { type: sql.NVarChar, value: skill_level || null },
      eloRating: { type: sql.Int, value: body.elo_rating ? parseInt(body.elo_rating, 10) : null },
      lat: { type: sql.Float, value: body.lat ? parseFloat(body.lat) : null },
      lng: { type: sql.Float, value: body.lng ? parseFloat(body.lng) : null },
      fairPlay: { type: sql.Int, value: body.fair_play ? parseInt(body.fair_play, 10) : null },
    });

    return { success: true, message: 'Cập nhật thông tin thành công!' };
  }
}
