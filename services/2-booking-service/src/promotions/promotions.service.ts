import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../database/ormconfig';

@Injectable()
export class PromotionsService {
  /**
   * Lấy danh sách khuyến mãi đang hoạt động và còn lượt sử dụng (cho khách hàng lựa chọn tại trang Đặt sân & Thanh toán)
   */
  async getAllActivePromotions() {
    const list = await executeQuery(`
      SELECT id, code, description, discount_percentage, max_discount,
             ISNULL(min_order_amount, 0) AS min_order_amount,
             usage_limit, ISNULL(used_count, 0) AS used_count,
             start_date, end_date, is_active
      FROM promotions
      WHERE is_active = 1
        AND start_date <= CAST(GETDATE() AS DATE)
        AND end_date >= CAST(GETDATE() AS DATE)
        AND (usage_limit IS NULL OR usage_limit <= 0 OR ISNULL(used_count, 0) < usage_limit)
      ORDER BY discount_percentage DESC
    `);

    const formatted = list.map((p: any) => ({
      ...p,
      remaining_count:
        p.usage_limit && Number(p.usage_limit) > 0
          ? Math.max(0, Number(p.usage_limit) - Number(p.used_count || 0))
          : null,
    }));

    return { success: true, count: formatted.length, data: formatted };
  }

  /**
   * Lấy toàn bộ khuyến mãi cho Quản trị viên (Admin Dashboard)
   */
  async getAllAdminPromotions() {
    const list = await executeQuery(`
      SELECT id, code, description, discount_percentage, max_discount,
             ISNULL(min_order_amount, 0) AS min_order_amount,
             usage_limit, ISNULL(used_count, 0) AS used_count,
             start_date, end_date, is_active, created_at, updated_at
      FROM promotions
      ORDER BY id DESC
    `);

    const formatted = list.map((p: any) => ({
      ...p,
      remaining_count:
        p.usage_limit && Number(p.usage_limit) > 0
          ? Math.max(0, Number(p.usage_limit) - Number(p.used_count || 0))
          : null,
    }));

    return { success: true, count: formatted.length, data: formatted };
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
      SELECT id, code, description, discount_percentage, max_discount,
             ISNULL(min_order_amount, 0) AS min_order_amount,
             usage_limit, ISNULL(used_count, 0) AS used_count,
             start_date, end_date, is_active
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
      throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" hiện đang tạm khóa hoặc ngừng phát hành!`);
    }

    const today = new Date().toISOString().slice(0, 10);
    const startDate =
      promo.start_date instanceof Date ? promo.start_date.toISOString().slice(0, 10) : String(promo.start_date).slice(0, 10);
    const endDate =
      promo.end_date instanceof Date ? promo.end_date.toISOString().slice(0, 10) : String(promo.end_date).slice(0, 10);

    if (today < startDate) {
      throw new BadRequestException(`Chương trình khuyến mãi "${cleanCode}" chưa đến ngày áp dụng (${startDate})!`);
    }
    if (today > endDate) {
      throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" đã hết hạn sử dụng (${endDate})!`);
    }

    // Kiểm tra giới hạn số lượng phát hành
    const usageLimit = promo.usage_limit !== null && promo.usage_limit !== undefined ? Number(promo.usage_limit) : null;
    const usedCount = Number(promo.used_count || 0);
    if (usageLimit !== null && usageLimit > 0 && usedCount >= usageLimit) {
      throw new BadRequestException(
        `Mã khuyến mãi "${cleanCode}" đã hết số lượng phát hành (${usedCount}/${usageLimit} lượt)!`
      );
    }

    // Kiểm tra giá trị đơn tối thiểu
    const minOrder = Number(promo.min_order_amount || 0);
    if (minOrder > 0 && originalPrice < minOrder) {
      throw new BadRequestException(
        `Mã "${cleanCode}" chỉ áp dụng cho đơn đặt sân từ ${minOrder.toLocaleString('vi-VN')}đ trở lên!`
      );
    }

    // Tính toán số tiền được giảm
    let discountAmount = Math.round((originalPrice * Number(promo.discount_percentage)) / 100);
    if (promo.max_discount && Number(promo.max_discount) > 0 && discountAmount > Number(promo.max_discount)) {
      discountAmount = Number(promo.max_discount);
    }

    const finalPrice = Math.max(0, originalPrice - discountAmount);
    const remainingCount = usageLimit && usageLimit > 0 ? Math.max(0, usageLimit - usedCount) : null;

    return {
      success: true,
      valid: true,
      promotionId: promo.id,
      code: promo.code,
      description: promo.description,
      discountPercentage: promo.discount_percentage,
      maxDiscount: promo.max_discount ? Number(promo.max_discount) : null,
      minOrderAmount: minOrder,
      usageLimit,
      usedCount,
      remainingCount,
      discountAmount,
      originalPrice,
      finalPrice,
      message: `Áp dụng thành công mã ${promo.code} (-${promo.discount_percentage}%)! Giảm ${discountAmount.toLocaleString('vi-VN')}đ`,
    };
  }

  /**
   * Tăng bộ đếm số lượt đã sử dụng của mã giảm giá khi áp vào đơn đặt sân
   */
  async incrementUsage(promotionId: number) {
    if (!promotionId) return;
    await executeQuery(`
      UPDATE promotions
      SET used_count = ISNULL(used_count, 0) + 1,
          updated_at = GETDATE()
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: promotionId },
    });
  }

  /**
   * Hoàn lại 1 lượt sử dụng khi khách gỡ mã hoặc hủy đơn chưa thanh toán
   */
  async decrementUsage(promotionId: number) {
    if (!promotionId) return;
    await executeQuery(`
      UPDATE promotions
      SET used_count = CASE WHEN ISNULL(used_count, 0) > 0 THEN ISNULL(used_count, 0) - 1 ELSE 0 END,
          updated_at = GETDATE()
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: promotionId },
    });
  }

  /**
   * Thêm mới / Phát hành chương trình khuyến mãi (Admin)
   */
  async createPromotion(body: {
    code: string;
    description?: string;
    discount_percentage: number;
    max_discount?: number | null;
    min_order_amount?: number;
    usage_limit?: number | null;
    start_date: string;
    end_date: string;
    is_active?: boolean;
  }) {
    const {
      code,
      description,
      discount_percentage,
      max_discount,
      min_order_amount,
      usage_limit,
      start_date,
      end_date,
      is_active,
    } = body;

    if (!code || !discount_percentage || !start_date || !end_date) {
      throw new BadRequestException('Vui lòng điền đầy đủ các thông tin bắt buộc của mã khuyến mãi!');
    }

    const cleanCode = code.trim().toUpperCase();
    const existing = await executeQuery('SELECT id FROM promotions WHERE UPPER(code) = @code', {
      code: { type: sql.NVarChar, value: cleanCode },
    });
    if (existing.length) {
      throw new BadRequestException(`Mã khuyến mãi "${cleanCode}" đã tồn tại trên hệ thống!`);
    }

    const parsedLimit =
      usage_limit !== undefined && usage_limit !== null && Number(usage_limit) > 0 ? Number(usage_limit) : null;

    const insertResult = await executeQuery(`
      INSERT INTO promotions (
        code, description, discount_percentage, max_discount, min_order_amount,
        usage_limit, used_count, start_date, end_date, is_active, created_at, updated_at
      )
      OUTPUT INSERTED.id
      VALUES (
        @code, @description, @discount, @maxDiscount, @minOrder,
        @usageLimit, 0, @startDate, @endDate, @isActive, GETDATE(), GETDATE()
      )
    `, {
      code: { type: sql.NVarChar, value: cleanCode },
      description: { type: sql.NVarChar, value: description || null },
      discount: { type: sql.Int, value: Number(discount_percentage) },
      maxDiscount: { type: sql.Decimal(10, 2), value: max_discount ? Number(max_discount) : null },
      minOrder: { type: sql.Decimal(10, 2), value: min_order_amount ? Number(min_order_amount) : 0 },
      usageLimit: { type: sql.Int, value: parsedLimit },
      startDate: { type: sql.Date, value: start_date },
      endDate: { type: sql.Date, value: end_date },
      isActive: { type: sql.Bit, value: is_active !== false ? 1 : 0 },
    });

    return {
      success: true,
      message: `Phát hành mã khuyến mãi "${cleanCode}" thành công!`,
      id: insertResult[0]?.id,
    };
  }

  /**
   * Phát hành hàng loạt mã giảm giá (Batch Voucher Issuance) cho sự kiện / giải đấu / CLB
   */
  async issueBatchPromotions(body: {
    prefix?: string;
    quantity?: number;
    discount_percentage: number;
    max_discount?: number | null;
    min_order_amount?: number;
    usage_limit_per_code?: number | null;
    description?: string;
    start_date: string;
    end_date: string;
  }) {
    const prefix = (body.prefix || 'SPORTY').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
    const quantity = Math.min(20, Math.max(1, Number(body.quantity || 5)));
    const discount = Math.min(100, Math.max(1, Number(body.discount_percentage || 20)));
    const maxDiscount = body.max_discount ? Number(body.max_discount) : null;
    const minOrder = body.min_order_amount ? Number(body.min_order_amount) : 0;
    const usageLimit =
      body.usage_limit_per_code !== undefined && body.usage_limit_per_code !== null && Number(body.usage_limit_per_code) > 0
        ? Number(body.usage_limit_per_code)
        : 1;
    const startDate = body.start_date || new Date().toISOString().slice(0, 10);
    const endDate = body.end_date || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const desc =
      body.description || `Voucher phát hành theo lô [${prefix}] - Giảm ${discount}% (Giới hạn ${usageLimit} lượt/mã)`;

    const createdCodes: string[] = [];
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

    for (let i = 0; i < quantity; i++) {
      let randSuffix = '';
      for (let j = 0; j < 4; j++) {
        randSuffix += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      const code = `${prefix}_${randSuffix}`;
      try {
        await executeQuery(`
          INSERT INTO promotions (
            code, description, discount_percentage, max_discount, min_order_amount,
            usage_limit, used_count, start_date, end_date, is_active, created_at, updated_at
          )
          VALUES (
            @code, @description, @discount, @maxDiscount, @minOrder,
            @usageLimit, 0, @startDate, @endDate, 1, GETDATE(), GETDATE()
          )
        `, {
          code: { type: sql.NVarChar, value: code },
          description: { type: sql.NVarChar, value: desc },
          discount: { type: sql.Int, value: discount },
          maxDiscount: { type: sql.Decimal(10, 2), value: maxDiscount },
          minOrder: { type: sql.Decimal(10, 2), value: minOrder },
          usageLimit: { type: sql.Int, value: usageLimit },
          startDate: { type: sql.Date, value: startDate },
          endDate: { type: sql.Date, value: endDate },
        });
        createdCodes.push(code);
      } catch {
        // Bỏ qua nếu trùng ngẫu nhiên
      }
    }

    return {
      success: true,
      count: createdCodes.length,
      codes: createdCodes,
      message: `Đã phát hành thành công ${createdCodes.length} mã giảm giá (Mỗi mã tối đa ${usageLimit} lượt dùng)!`,
    };
  }

  /**
   * Cập nhật thông tin khuyến mãi, giới hạn số lượng hoặc trạng thái phát hành (Admin)
   */
  async updatePromotion(id: number, body: any) {
    const existingRows = await executeQuery('SELECT * FROM promotions WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    if (!existingRows.length) {
      throw new NotFoundException('Không tìm thấy mã khuyến mãi cần cập nhật!');
    }
    const cur = existingRows[0];

    const nextCode = body.code !== undefined ? body.code.trim().toUpperCase() : cur.code;
    const nextDesc = body.description !== undefined ? body.description : cur.description;
    const nextDiscount =
      body.discount_percentage !== undefined ? Number(body.discount_percentage) : Number(cur.discount_percentage);
    const nextMaxDiscount =
      body.max_discount !== undefined ? (body.max_discount ? Number(body.max_discount) : null) : cur.max_discount;
    const nextMinOrder =
      body.min_order_amount !== undefined ? Number(body.min_order_amount || 0) : Number(cur.min_order_amount || 0);
    const nextUsageLimit =
      body.usage_limit !== undefined
        ? body.usage_limit !== null && Number(body.usage_limit) > 0
          ? Number(body.usage_limit)
          : null
        : cur.usage_limit;
    const nextUsedCount =
      body.used_count !== undefined ? Math.max(0, Number(body.used_count || 0)) : Number(cur.used_count || 0);
    const nextStartDate = body.start_date !== undefined ? body.start_date : cur.start_date;
    const nextEndDate = body.end_date !== undefined ? body.end_date : cur.end_date;
    const nextIsActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : cur.is_active ? 1 : 0;

    await executeQuery(`
      UPDATE promotions SET
        code = @code,
        description = @description,
        discount_percentage = @discount,
        max_discount = @maxDiscount,
        min_order_amount = @minOrder,
        usage_limit = @usageLimit,
        used_count = @usedCount,
        start_date = @startDate,
        end_date = @endDate,
        is_active = @isActive,
        updated_at = GETDATE()
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: id },
      code: { type: sql.NVarChar, value: nextCode },
      description: { type: sql.NVarChar, value: nextDesc },
      discount: { type: sql.Int, value: nextDiscount },
      maxDiscount: { type: sql.Decimal(10, 2), value: nextMaxDiscount },
      minOrder: { type: sql.Decimal(10, 2), value: nextMinOrder },
      usageLimit: { type: sql.Int, value: nextUsageLimit },
      usedCount: { type: sql.Int, value: nextUsedCount },
      startDate: { type: sql.Date, value: nextStartDate },
      endDate: { type: sql.Date, value: nextEndDate },
      isActive: { type: sql.Bit, value: nextIsActive },
    });

    return { success: true, message: `Đã cập nhật mã khuyến mãi "${nextCode}" thành công!` };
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
