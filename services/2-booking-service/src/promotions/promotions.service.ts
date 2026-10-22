import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../database/ormconfig';

@Injectable()
export class PromotionsService {
  /**
   * Lấy danh sách khuyến mãi đang hoạt động (cho khách hàng lựa chọn)
   */
  async getAllActivePromotions() {
    const list = await executeQuery(`
      SELECT id, code, description, discount_percentage, max_discount, start_date, end_date
      FROM promotions
      WHERE is_active = 1
        AND start_date <= CAST(GETDATE() AS DATE)
        AND end_date >= CAST(GETDATE() AS DATE)
      ORDER BY discount_percentage DESC
    `);
    return { success: true, count: list.length, data: list };
  }

  /**
   * Lấy toàn bộ khuyến mãi cho Quản trị viên (Admin)
   */
  async getAllAdminPromotions() {
    const list = await executeQuery(`
      SELECT id, code, description, discount_percentage, max_discount, start_date, end_date, is_active, created_at, updated_at
      FROM promotions
      ORDER BY id DESC
    `);
    return { success: true, count: list.length, data: list };
  }

  /**
   * Lấy chi tiết khuyến mãi theo ID
   */
  async getPromotionById(id: number) {
    const list = await executeQuery('SELECT * FROM promotions WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    if (!list.length) throw new NotFoundException('Không tìm thấy chương trình khuyến mãi');
    return { success: true, data: list[0] };
  }

  /**
   * Kiểm tra và áp dụng mã khuyến mãi vào giá đặt sân
   */
  async applyPromotion(code: string, originalPrice: number) {
    if (!code) {
      throw new BadRequestException('Vui lòng nhập mã khuyến mãi!');
    }
    if (!originalPrice || originalPrice <= 0) {
      throw new BadRequestException('Giá gốc không hợp lệ!');
    }

    const cleanCode = code.trim().toUpperCase();
    const rows = await executeQuery(`
      SELECT id, code, description, discount_percentage, max_discount, start_date, end_date, is_active
      FROM promotions
      WHERE UPPER(code) = @code
    `, {
      code: { type: sql.NVarChar, value: cleanCode },
    });

    if (!rows.length) {
      throw new NotFoundException(`Mã khuyến mãi "${cleanCode}" không tồn tại trên hệ thống!`);
    }

    const promo = rows[0];

    if (!promo.is_active) {
      throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" đã bị vô hiệu hóa!`);
    }

    const today = new Date().toISOString().slice(0, 10);
    const startDate = promo.start_date instanceof Date ? promo.start_date.toISOString().slice(0, 10) : String(promo.start_date);
    const endDate = promo.end_date instanceof Date ? promo.end_date.toISOString().slice(0, 10) : String(promo.end_date);

    if (today < startDate) {
      throw new BadRequestException(`Chương trình khuyến mãi "${cleanCode}" chưa đến ngày áp dụng!`);
    }
    if (today > endDate) {
      throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" đã hết hạn sử dụng!`);
    }

    // Tính toán số tiền được giảm
    let discountAmount = (originalPrice * promo.discount_percentage) / 100;
    if (promo.max_discount && promo.max_discount > 0 && discountAmount > promo.max_discount) {
      discountAmount = Number(promo.max_discount);
    }

    const finalPrice = Math.max(0, originalPrice - discountAmount);

    return {
      success: true,
      valid: true,
      promotionId: promo.id,
      code: promo.code,
      description: promo.description,
      discountPercentage: promo.discount_percentage,
      discountAmount,
      originalPrice,
      finalPrice,
      message: `Áp dụng thành công mã ${promo.code}! Bạn được giảm ${discountAmount.toLocaleString()}đ`,
    };
  }

  /**
   * Thêm mới chương trình khuyến mãi (Admin)
   */
  async createPromotion(body: {
    code: string;
    description?: string;
    discount_percentage: number;
    max_discount?: number;
    start_date: string;
    end_date: string;
    is_active?: boolean;
  }) {
    const { code, description, discount_percentage, max_discount, start_date, end_date, is_active } = body;

    if (!code || !discount_percentage || !start_date || !end_date) {
      throw new BadRequestException('Vui lòng điền đầy đủ các thông tin bắt buộc của khuyến mãi!');
    }

    const existing = await executeQuery('SELECT id FROM promotions WHERE UPPER(code) = @code', {
      code: { type: sql.NVarChar, value: code.trim().toUpperCase() },
    });
    if (existing.length) {
      throw new BadRequestException(`Mã khuyến mãi "${code}" đã tồn tại!`);
    }

    const insertResult = await executeQuery(`
      INSERT INTO promotions (code, description, discount_percentage, max_discount, start_date, end_date, is_active, created_at, updated_at)
      OUTPUT INSERTED.id
      VALUES (@code, @description, @discount, @maxDiscount, @startDate, @endDate, @isActive, GETDATE(), GETDATE())
    `, {
      code: { type: sql.NVarChar, value: code.trim().toUpperCase() },
      description: { type: sql.NVarChar, value: description || null },
      discount: { type: sql.Int, value: discount_percentage },
      maxDiscount: { type: sql.Decimal(10, 2), value: max_discount || null },
      startDate: { type: sql.Date, value: start_date },
      endDate: { type: sql.Date, value: end_date },
      isActive: { type: sql.Bit, value: is_active !== false ? 1 : 0 },
    });

    return {
      success: true,
      message: 'Tạo mã khuyến mãi thành công!',
      id: insertResult[0]?.id,
    };
  }

  /**
   * Cập nhật thông tin khuyến mãi (Admin)
   */
  async updatePromotion(id: number, body: any) {
    const { code, description, discount_percentage, max_discount, start_date, end_date, is_active } = body;

    await executeQuery(`
      UPDATE promotions SET
        code = ISNULL(@code, code),
        description = ISNULL(@description, description),
        discount_percentage = ISNULL(@discount, discount_percentage),
        max_discount = @maxDiscount,
        start_date = ISNULL(@startDate, start_date),
        end_date = ISNULL(@endDate, end_date),
        is_active = ISNULL(@isActive, is_active),
        updated_at = GETDATE()
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: id },
      code: { type: sql.NVarChar, value: code ? code.trim().toUpperCase() : null },
      description: { type: sql.NVarChar, value: description || null },
      discount: { type: sql.Int, value: discount_percentage || null },
      maxDiscount: { type: sql.Decimal(10, 2), value: max_discount ?? null },
      startDate: { type: sql.Date, value: start_date || null },
      endDate: { type: sql.Date, value: end_date || null },
      isActive: { type: sql.Bit, value: is_active !== undefined ? (is_active ? 1 : 0) : null },
    });

    return { success: true, message: 'Cập nhật mã khuyến mãi thành công!' };
  }

  /**
   * Xóa chương trình khuyến mãi (Admin)
   */
  async deletePromotion(id: number) {
    await executeQuery('DELETE FROM promotions WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    return { success: true, message: 'Đã xóa mã khuyến mãi thành công!' };
  }
}
