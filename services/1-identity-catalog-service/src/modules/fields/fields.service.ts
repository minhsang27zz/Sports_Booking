import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../../database/ormconfig';

@Injectable()
export class FieldsService {
  /**
   * Lấy toàn bộ danh sách sân thể thao cho Admin Dashboard và FieldList
   * Trả về mảng trực tiếp cho frontend
   */
  async getAllFields() {
    return executeQuery(`
      SELECT f.*, b.name as branch_name, b.address, b.lat as branch_lat, b.lng as branch_lng,
             f.price_per_hour as price,
             ISNULL(rv.review_count, 0) as review_count,
             rv.avg_rating as rating
      FROM fields f
      LEFT JOIN branches b ON f.branch_id = b.id
      LEFT JOIN (
        SELECT field_id, COUNT(*) AS review_count, CAST(AVG(CAST(rating AS FLOAT)) AS DECIMAL(3,2)) AS avg_rating
        FROM reviews
        GROUP BY field_id
      ) rv ON rv.field_id = f.id
      ORDER BY f.id DESC
    `);
  }

  /**
   * Lấy chi tiết sân thể thao theo ID
   */
  async getFieldById(id: number) {
    const list = await executeQuery(`
      SELECT f.*, b.name as branch_name, b.address, b.phone as branch_phone,
             b.lat as branch_lat, b.lng as branch_lng,
             f.price_per_hour as price,
             ISNULL(rv.review_count, 0) as review_count,
             rv.avg_rating as rating
      FROM fields f
      LEFT JOIN branches b ON f.branch_id = b.id
      LEFT JOIN (
        SELECT field_id, COUNT(*) AS review_count, CAST(AVG(CAST(rating AS FLOAT)) AS DECIMAL(3,2)) AS avg_rating
        FROM reviews
        WHERE field_id = @id
        GROUP BY field_id
      ) rv ON rv.field_id = f.id
      WHERE f.id = @id
    `, { id: { type: sql.Int, value: id } });

    if (!list.length) {
      throw new NotFoundException(`Không tìm thấy sân với mã ID: ${id}`);
    }
    return list[0];
  }

  /**
   * Thêm mới một sân thể thao (Hỗ trợ cả format TabFields: branchId, price)
   */
  async createField(body: any) {
    const branchId = body.branchId !== undefined ? body.branchId : body.branch_id;
    const name = body.name;
    const type = body.type;
    const price = body.price !== undefined ? body.price : body.price_per_hour;
    const imageUrl = body.imageUrl || body.image_url || '/soccer_bg.png';
    const status = body.status || 'active';
    const description = body.description || null;

    if (!name || !type || price === undefined || price === null || price === '') {
      throw new BadRequestException('Vui lòng điền đầy đủ: tên sân, loại sân và giá thuê!');
    }

    const inserted = await executeQuery(`
      INSERT INTO fields (branch_id, name, type, price_per_hour, image_url, status, description)
      OUTPUT INSERTED.*
      VALUES (@branchId, @name, @type, @price, @imageUrl, @status, @description)
    `, {
      branchId: { type: sql.Int, value: branchId ? parseInt(branchId, 10) : null },
      name: { type: sql.NVarChar, value: name },
      type: { type: sql.NVarChar, value: type },
      price: { type: sql.Decimal(10, 2), value: parseFloat(price) },
      imageUrl: { type: sql.NVarChar, value: imageUrl },
      status: { type: sql.NVarChar, value: status },
      description: { type: sql.NVarChar, value: description },
    });

    const field = inserted[0];
    return { success: true, data: { ...field, price: field.price_per_hour } };
  }

  /**
   * Cập nhật thông tin sân thể thao
   */
  async updateField(id: number, body: any) {
    const branchId = body.branchId !== undefined ? body.branchId : body.branch_id;
    const name = body.name;
    const type = body.type;
    const price = body.price !== undefined ? body.price : body.price_per_hour;
    const imageUrl = body.imageUrl || body.image_url;
    const status = body.status;
    const description = body.description;

    const setClauses: string[] = ['updated_at = GETDATE()'];
    const params: any = { id: { type: sql.Int, value: id } };

    if (branchId !== undefined && branchId !== null && branchId !== '') {
      setClauses.push('branch_id = @branchId');
      params.branchId = { type: sql.Int, value: parseInt(branchId, 10) };
    }
    if (name) {
      setClauses.push('name = @name');
      params.name = { type: sql.NVarChar, value: name };
    }
    if (type) {
      setClauses.push('type = @type');
      params.type = { type: sql.NVarChar, value: type };
    }
    if (price !== undefined && price !== null && price !== '') {
      setClauses.push('price_per_hour = @price');
      params.price = { type: sql.Decimal(10, 2), value: parseFloat(price) };
    }
    if (imageUrl !== undefined) {
      setClauses.push('image_url = @imageUrl');
      params.imageUrl = { type: sql.NVarChar, value: imageUrl || null };
    }
    if (status) {
      setClauses.push('status = @status');
      params.status = { type: sql.NVarChar, value: status };
    }
    if (description !== undefined) {
      setClauses.push('description = @description');
      params.description = { type: sql.NVarChar, value: description || null };
    }

    const updated = await executeQuery(`
      UPDATE fields SET ${setClauses.join(', ')}
      OUTPUT INSERTED.*
      WHERE id = @id
    `, params);

    if (updated.length === 0) {
      throw new NotFoundException('Không tìm thấy sân bóng để cập nhật');
    }

    const field = updated[0];
    return { success: true, data: { ...field, price: field.price_per_hour } };
  }

  /**
   * Xóa sân thể thao
   */
  async deleteField(id: number) {
    await executeQuery('DELETE FROM fields WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    return { success: true, message: 'Xóa sân thể thao thành công' };
  }

  /**
   * Tìm kiếm và lọc sân thể thao theo môn, chi nhánh, mức giá hoặc từ khóa
   */
  async searchFields(criteria: { keyword?: string; branchId?: number; type?: string; maxPrice?: number }) {
    const whereClauses: string[] = ["f.status = 'active'"];
    const params: any = {};

    if (criteria.keyword) {
      whereClauses.push('(f.name LIKE @keyword OR f.type LIKE @keyword)');
      params.keyword = { type: sql.NVarChar, value: `%${criteria.keyword}%` };
    }
    if (criteria.branchId) {
      whereClauses.push('f.branch_id = @branchId');
      params.branchId = { type: sql.Int, value: criteria.branchId };
    }
    if (criteria.type) {
      whereClauses.push('f.type = @type');
      params.type = { type: sql.NVarChar, value: criteria.type };
    }
    if (criteria.maxPrice) {
      whereClauses.push('f.price_per_hour <= @maxPrice');
      params.maxPrice = { type: sql.Decimal(10, 2), value: criteria.maxPrice };
    }

    const query = `
      SELECT f.*, b.name as branch_name, b.address, b.lat as branch_lat, b.lng as branch_lng,
             f.price_per_hour as price,
             ISNULL(rv.review_count, 0) as review_count,
             rv.avg_rating as rating
      FROM fields f
      LEFT JOIN branches b ON f.branch_id = b.id
      LEFT JOIN (
        SELECT field_id, COUNT(*) AS review_count, CAST(AVG(CAST(rating AS FLOAT)) AS DECIMAL(3,2)) AS avg_rating
        FROM reviews
        GROUP BY field_id
      ) rv ON rv.field_id = f.id
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY f.price_per_hour ASC
    `;

    return executeQuery(query, params);
  }

  /**
   * API nội bộ cho Booking Service và AI Service tra cứu bảng giá niêm yết
   */
  async getInternalFieldPricing(id: number) {
    const field = await this.getFieldById(id);
    return {
      field_id: field.id,
      name: field.name,
      type: field.type,
      standard_price_per_hour: Number(field.price_per_hour),
      price: Number(field.price_per_hour),
      branch_id: field.branch_id,
      branch_name: field.branch_name,
      status: field.status,
    };
  }
}
