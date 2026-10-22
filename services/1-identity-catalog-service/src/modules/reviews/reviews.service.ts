import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../../database/ormconfig';

@Injectable()
export class ReviewsService {
  /**
   * Lấy tất cả đánh giá mới nhất
   */
  async getAllReviews() {
    return executeQuery(`
      SELECT r.id, r.user_id, r.field_id, r.rating, r.comment, r.created_at,
             u.username, ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as author_name, u.avatar,
             f.name as field_name, f.type as sport_type, b.name as branch_name
      FROM reviews r
      JOIN users u ON r.user_id = u.id
      JOIN fields f ON r.field_id = f.id
      LEFT JOIN branches b ON f.branch_id = b.id
      ORDER BY r.created_at DESC
    `);
  }

  /**
   * Lấy danh sách đánh giá của một sân thể thao cụ thể
   */
  async getFieldReviews(fieldId: number) {
    return executeQuery(`
      SELECT r.id, r.user_id, r.field_id, r.rating, r.comment, r.created_at,
             u.username, ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as author_name, u.avatar,
             f.name as field_name
      FROM reviews r
      JOIN users u ON r.user_id = u.id
      JOIN fields f ON r.field_id = f.id
      WHERE r.field_id = @fieldId
      ORDER BY r.created_at DESC
    `, { fieldId: { type: sql.Int, value: fieldId } });
  }

  /**
   * Lấy danh sách đánh giá của các sân thuộc một chi nhánh
   */
  async getBranchReviews(branchId: number) {
    return executeQuery(`
      SELECT r.id, r.user_id, r.field_id, r.rating, r.comment, r.created_at,
             u.username, ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as author_name, u.avatar,
             f.name as field_name, b.name as branch_name
      FROM reviews r
      JOIN users u ON r.user_id = u.id
      JOIN fields f ON r.field_id = f.id
      JOIN branches b ON f.branch_id = b.id
      WHERE b.id = @branchId
      ORDER BY r.created_at DESC
    `, { branchId: { type: sql.Int, value: branchId } });
  }

  /**
   * Khách hàng gửi đánh giá và nhận xét sau khi trải nghiệm sân
   */
  async createReview(body: any) {
    const userId = body.userId || body.user_id;
    const fieldId = body.fieldId || body.field_id;
    const rating = body.rating !== undefined ? parseInt(body.rating, 10) : null;
    const comment = body.comment;

    if (!userId || !fieldId || !rating) {
      throw new BadRequestException('Vui lòng cung cấp đầy đủ thông tin: người đánh giá, sân và số sao!');
    }

    if (rating < 1 || rating > 5) {
      throw new BadRequestException('Số sao đánh giá phải từ 1 đến 5 sao.');
    }

    // Kiểm tra sân tồn tại
    const fieldCheck = await executeQuery('SELECT id FROM fields WHERE id = @id', {
      id: { type: sql.Int, value: fieldId },
    });
    if (!fieldCheck.length) {
      throw new NotFoundException('Sân thể thao không tồn tại.');
    }

    const inserted = await executeQuery(`
      INSERT INTO reviews (user_id, field_id, rating, comment)
      OUTPUT INSERTED.*
      VALUES (@userId, @fieldId, @rating, @comment)
    `, {
      userId: { type: sql.Int, value: userId },
      fieldId: { type: sql.Int, value: fieldId },
      rating: { type: sql.Int, value: rating },
      comment: { type: sql.NVarChar, value: comment || null },
    });

    return {
      success: true,
      message: 'Gửi đánh giá sân thành công!',
      data: inserted[0],
    };
  }

  /**
   * Xóa đánh giá (Admin hoặc người tạo)
   */
  async deleteReview(id: number) {
    await executeQuery('DELETE FROM reviews WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    return { success: true, message: 'Đã xóa đánh giá thành công' };
  }
}
