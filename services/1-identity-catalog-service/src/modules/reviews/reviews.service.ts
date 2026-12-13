import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../../database/ormconfig';
import { UsersService, AwardLoyaltyResult } from '../users/users.service';
import {
  postBookingInternalBestEffort,
  tryExtractBearerUserId,
} from '../../common/loyalty.utils';

@Injectable()
export class ReviewsService {
  constructor(private readonly usersService: UsersService) {}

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
    return executeQuery(
      `
      SELECT r.id, r.user_id, r.field_id, r.rating, r.comment, r.created_at,
             u.username, ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as author_name, u.avatar,
             f.name as field_name
      FROM reviews r
      JOIN users u ON r.user_id = u.id
      JOIN fields f ON r.field_id = f.id
      WHERE r.field_id = @fieldId
      ORDER BY r.created_at DESC
    `,
      { fieldId: { type: sql.Int, value: fieldId } },
    );
  }

  /**
   * Lấy danh sách đánh giá của các sân thuộc một chi nhánh
   */
  async getBranchReviews(branchId: number) {
    return executeQuery(
      `
      SELECT r.id, r.user_id, r.field_id, r.rating, r.comment, r.created_at,
             u.username, ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as author_name, u.avatar,
             f.name as field_name, b.name as branch_name
      FROM reviews r
      JOIN users u ON r.user_id = u.id
      JOIN fields f ON r.field_id = f.id
      JOIN branches b ON f.branch_id = b.id
      WHERE b.id = @branchId
      ORDER BY r.created_at DESC
    `,
      { branchId: { type: sql.Int, value: branchId } },
    );
  }

  /**
   * Khách hàng gửi đánh giá và nhận xét sau khi trải nghiệm sân
   * Tự động cộng +15 điểm Loyalty (reason_type = 'REVIEW_CREATED', reference_id = 'REVIEW_{reviewId}')
   * và gửi thông báo LOYALTY_TIER_UP nếu thăng hạng
   */
  async createReview(body: any, authHeader?: string) {
    const jwtUserId = tryExtractBearerUserId(authHeader);
    const bodyUserId = body?.userId ?? body?.user_id;
    const resolvedUserId = jwtUserId || (bodyUserId ? parseInt(String(bodyUserId), 10) : null);
    const fieldId = body?.fieldId ?? body?.field_id ? parseInt(String(body?.fieldId ?? body?.field_id), 10) : null;
    const rating = body?.rating !== undefined ? parseInt(String(body.rating), 10) : null;
    const comment = body?.comment;

    if (!resolvedUserId || !fieldId || !rating) {
      throw new BadRequestException(
        'Vui lòng cung cấp đầy đủ thông tin: người đánh giá, sân và số sao!',
      );
    }

    if (rating < 1 || rating > 5) {
      throw new BadRequestException('Số sao đánh giá phải từ 1 đến 5 sao.');
    }

    // Kiểm tra sân tồn tại
    const fieldCheck = await executeQuery('SELECT id, name FROM fields WHERE id = @id', {
      id: { type: sql.Int, value: fieldId },
    });
    if (!fieldCheck.length) {
      throw new NotFoundException('Sân thể thao không tồn tại.');
    }

    const inserted = await executeQuery(
      `
      INSERT INTO reviews (user_id, field_id, rating, comment)
      OUTPUT INSERTED.*
      VALUES (@userId, @fieldId, @rating, @comment)
    `,
      {
        userId: { type: sql.Int, value: resolvedUserId },
        fieldId: { type: sql.Int, value: fieldId },
        rating: { type: sql.Int, value: rating },
        comment: { type: sql.NVarChar, value: comment || null },
      },
    );

    const review = inserted[0];
    let loyaltyAward: AwardLoyaltyResult | null = null;

    if (review?.id && resolvedUserId > 0) {
      try {
        loyaltyAward = await this.usersService.awardLoyaltyPoints({
          user_id: resolvedUserId,
          points_delta: 15,
          reason_type: 'REVIEW_CREATED',
          reference_id: `REVIEW_${review.id}`,
          description: `Thưởng +15 điểm khi đánh giá sân ${fieldCheck[0]?.name || `#${fieldId}`}`,
        });

        if (loyaltyAward?.tier_upgraded) {
          await postBookingInternalBestEffort(
            '/api/internal/notifications/push',
            {
              user_id: resolvedUserId,
              notification_type: 'LOYALTY_TIER_UP',
              title: `👑 Chúc mừng bạn thăng hạng ${loyaltyAward.loyalty_tier}!`,
              message: `Bạn vừa đạt ${loyaltyAward.loyalty_points} điểm Loyalty sau khi đánh giá sân và chính thức lên hạng ${loyaltyAward.loyalty_tier}.`,
              action_url: '/profile',
              dedupe_key: `LOYALTY_TIER_UP_${resolvedUserId}_${loyaltyAward.loyalty_tier}`,
              metadata: {
                previous_tier: loyaltyAward.previous_tier,
                loyalty_tier: loyaltyAward.loyalty_tier,
                loyalty_points: loyaltyAward.loyalty_points,
                source: 'REVIEW_CREATED',
                review_id: review.id,
              },
            },
            'ReviewsService:LoyaltyTierUp',
          );
        }
      } catch (err: any) {
        console.warn('[ReviewsService] Loyalty award hook error:', err?.message || err);
      }
    }

    return {
      success: true,
      message: 'Gửi đánh giá sân thành công!',
      data: review,
      loyalty: loyaltyAward,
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
