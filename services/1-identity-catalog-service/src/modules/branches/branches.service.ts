import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../../database/ormconfig';

@Injectable()
export class BranchesService {
  async getAllBranches() {
    return executeQuery('SELECT * FROM branches ORDER BY id ASC');
  }

  async getBranchById(id: number) {
    const list = await executeQuery('SELECT * FROM branches WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    if (!list.length) throw new NotFoundException('Không tìm thấy chi nhánh');
    return list[0];
  }

  async createBranch(body: any) {
    const { name, address, phone, lat, lng, status } = body;
    const mapEmbed = body.mapEmbed || body.map_embed || null;

    if (!name || !address) {
      throw new BadRequestException('Tên và địa chỉ chi nhánh không được để trống');
    }

    const inserted = await executeQuery(`
      INSERT INTO branches (name, address, phone, lat, lng, map_embed, status)
      OUTPUT INSERTED.*
      VALUES (@name, @address, @phone, @lat, @lng, @mapEmbed, @status)
    `, {
      name: { type: sql.NVarChar, value: name },
      address: { type: sql.NVarChar, value: address },
      phone: { type: sql.NVarChar, value: phone || null },
      lat: { type: sql.Float, value: lat !== undefined && lat !== null && lat !== '' ? parseFloat(lat) : null },
      lng: { type: sql.Float, value: lng !== undefined && lng !== null && lng !== '' ? parseFloat(lng) : null },
      mapEmbed: { type: sql.NVarChar, value: mapEmbed },
      status: { type: sql.NVarChar, value: status || 'active' },
    });

    return { success: true, data: inserted[0] };
  }

  async updateBranch(id: number, body: any) {
    const { name, address, phone, lat, lng, status } = body;
    const mapEmbed = body.mapEmbed || body.map_embed;

    const setClauses: string[] = ['updated_at = GETDATE()'];
    const params: any = { id: { type: sql.Int, value: id } };

    if (name) {
      setClauses.push('name = @name');
      params.name = { type: sql.NVarChar, value: name };
    }
    if (address) {
      setClauses.push('address = @address');
      params.address = { type: sql.NVarChar, value: address };
    }
    if (phone !== undefined) {
      setClauses.push('phone = @phone');
      params.phone = { type: sql.NVarChar, value: phone || null };
    }
    if (lat !== undefined && lat !== null && lat !== '') {
      setClauses.push('lat = @lat');
      params.lat = { type: sql.Float, value: parseFloat(lat) };
    }
    if (lng !== undefined && lng !== null && lng !== '') {
      setClauses.push('lng = @lng');
      params.lng = { type: sql.Float, value: parseFloat(lng) };
    }
    if (mapEmbed !== undefined) {
      setClauses.push('map_embed = @mapEmbed');
      params.mapEmbed = { type: sql.NVarChar, value: mapEmbed || null };
    }
    if (status) {
      setClauses.push('status = @status');
      params.status = { type: sql.NVarChar, value: status };
    }

    const updated = await executeQuery(`
      UPDATE branches SET ${setClauses.join(', ')}
      OUTPUT INSERTED.*
      WHERE id = @id
    `, params);

    if (updated.length === 0) {
      throw new NotFoundException('Không tìm thấy chi nhánh để cập nhật');
    }

    return { success: true, data: updated[0] };
  }

  async deleteBranch(id: number) {
    await executeQuery('DELETE FROM branches WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    return { success: true, message: 'Xóa chi nhánh thành công' };
  }
}
