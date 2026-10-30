import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../../database/ormconfig';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class UsersService {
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
             u.avatar, u.favorite_sports, u.sport_types, u.age, u.position, u.favorite_position,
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
    const users = await executeQuery(`
      SELECT u.id, u.username, u.phone, u.role_id, u.created_at, u.email,
             ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as fullname,
             u.full_name,
             ISNULL(u.is_locked, 0) as is_locked,
             u.avatar, u.favorite_sports, u.sport_types, u.age, u.position, u.favorite_position,
             u.skill_level, ISNULL(u.fair_play, 100) as fair_play, ISNULL(u.elo_rating, 1200) as elo_rating,
             u.lat, u.lng, r.name as role_name
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      WHERE u.id = @id
    `, { id: { type: sql.Int, value: id } });
    if (!users.length) throw new NotFoundException('Không tìm thấy người dùng!');
    return { success: true, data: users[0] };
  }

  /**
   * Tra cứu hồ sơ thể thao người dùng (Sport Profile & Matchmaking)
   */
  async getSportProfile(userId: number) {
    const users = await executeQuery(`
      SELECT u.id, u.username, ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as name,
             u.favorite_sports, u.sport_types, u.age, u.position, u.favorite_position,
             u.skill_level, ISNULL(u.elo_rating, 1200) as elo_rating,
             ISNULL(u.fair_play, 100) as fair_play, ISNULL(u.fair_play_score, 100.0) as fair_play_score,
             u.lat, u.lng
      FROM users u
      WHERE u.id = @id
    `, { id: { type: sql.Int, value: userId } });
    if (!users.length) throw new NotFoundException('Không tìm thấy hồ sơ thể thao!');
    return { success: true, data: users[0] };
  }

  /**
   * Cập nhật hồ sơ thể thao người dùng
   */
  async updateSportProfile(userId: number, body: any) {
    const { favorite_sports, sport_types, age, position, favorite_position, skill_level, elo_rating, fair_play, lat, lng } = body;
    const sports = favorite_sports || sport_types;
    const pos = position || favorite_position;

    await executeQuery(`
      UPDATE users
      SET favorite_sports = ISNULL(@sports, favorite_sports),
          sport_types = ISNULL(@sports, sport_types),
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
    `, {
      id: { type: sql.Int, value: userId },
      sports: { type: sql.NVarChar, value: sports || null },
      age: { type: sql.Int, value: age ? parseInt(age, 10) : null },
      position: { type: sql.NVarChar, value: pos || null },
      skillLevel: { type: sql.NVarChar, value: skill_level || null },
      elo: { type: sql.Int, value: elo_rating ? parseInt(elo_rating, 10) : null },
      fairPlay: { type: sql.Int, value: fair_play ? parseInt(fair_play, 10) : null },
      lat: { type: sql.Float, value: lat !== undefined ? parseFloat(lat) : null },
      lng: { type: sql.Float, value: lng !== undefined ? parseFloat(lng) : null },
    });

    return this.getSportProfile(userId);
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

    return { success: true, is_locked: newState === 1, message: newState === 1 ? 'Đã khóa tài khoản' : 'Đã mở khóa tài khoản' };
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

    const inserted = await executeQuery(`
      INSERT INTO users (username, password, phone, full_name, fullname, email, branch_id, role_id, is_locked)
      OUTPUT INSERTED.id, INSERTED.username, INSERTED.phone,
             ISNULL(INSERTED.full_name, INSERTED.username) as fullname,
             INSERTED.full_name, INSERTED.email, INSERTED.branch_id, INSERTED.role_id,
             ISNULL(INSERTED.is_locked, 0) as is_locked, INSERTED.created_at
      VALUES (@username, @password, @phone, @fullname, @fullname, @email, @branchId, 2, 0)
    `, {
      username: { type: sql.NVarChar, value: username },
      password: { type: sql.NVarChar, value: hashedPassword },
      phone: { type: sql.NVarChar, value: phone },
      fullname: { type: sql.NVarChar, value: name },
      email: { type: sql.NVarChar, value: email || null },
      branchId: { type: sql.Int, value: branch_id ? parseInt(branch_id, 10) : null },
    });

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

    const updated = await executeQuery(`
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
    `, params);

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
