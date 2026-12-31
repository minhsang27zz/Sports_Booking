import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';

export interface FieldInfo {
  id: number;
  name: string;
  type: string;
  price_per_hour: number;
  image_url?: string;
  branch_id?: number;
  branch_name?: string;
  address?: string;
  branch_lat?: number;
  branch_lng?: number;
  status?: string;
}

export interface UserInfo {
  id: number;
  username: string;
  full_name?: string;
  phone?: string;
  email?: string;
  role_id?: number;
}

@Injectable()
export class CatalogClientService {
  private readonly logger = new Logger(CatalogClientService.name);
  private readonly identityUrl = process.env.IDENTITY_SERVICE_URL || 'http://localhost:5001';

  // In-memory cache với TTL 60s
  private fieldsCache: { data: FieldInfo[]; expiry: number } | null = null;
  private usersCache: { data: UserInfo[]; expiry: number } | null = null;

  clearCache(): void {
    this.fieldsCache = null;
    this.usersCache = null;
  }

  async requireBookableField(fieldId: number): Promise<FieldInfo> {
    const response = await axios.get(`${this.identityUrl}/api/internal/fields/${fieldId}`, {
      timeout: 3000,
      validateStatus: status => status === 200 || status === 404,
    }).catch(() => { throw new ServiceUnavailableException('Không thể kiểm tra danh mục sân'); });
    const field = response.data?.data;
    if (response.status === 404 || (field && field.status !== 'active')) {
      throw new NotFoundException('Sân ngừng hoạt động hoặc không tồn tại');
    }
    if (!response.data?.success || !field || Number(field.id) !== fieldId || !(Number(field.price_per_hour) > 0)) {
      throw new ServiceUnavailableException('Thông tin giá sân chưa đầy đủ');
    }
    return field;
  }

  async getFieldById(fieldId: number): Promise<FieldInfo | null> {
    try {
      const res = await axios.get(`${this.identityUrl}/api/internal/fields/${fieldId}`, { timeout: 3000 });
      if (res.data?.success && res.data?.data) {
        return res.data.data;
      }
    } catch (err: any) {
      this.logger.warn(`[CatalogClient] Không thể kết nối tới Identity/Catalog Service: ${err.message}. Sử dụng dữ liệu fallback.`);
    }

    // Fallback nếu Identity Service tạm thời chưa sẵn sàng
    return {
      id: fieldId,
      name: `Sân thể thao #${fieldId}`,
      type: 'Bóng Đá',
      price_per_hour: 150000,
      branch_name: 'Chi nhánh SPORTY',
    };
  }

  async getAllFields(): Promise<FieldInfo[]> {
    const now = Date.now();
    if (this.fieldsCache && this.fieldsCache.expiry > now) {
      return this.fieldsCache.data;
    }

    try {
      const res = await axios.get(`${this.identityUrl}/api/internal/fields`, { timeout: 3000 });
      if (res.data?.success && Array.isArray(res.data?.data)) {
        this.fieldsCache = { data: res.data.data, expiry: now + 60000 };
        return res.data.data;
      }
    } catch (err: any) {
      this.logger.warn(`[CatalogClient] Không lấy được danh sách sân từ Catalog: ${err.message}`);
    }

    return [];
  }

  async getAllUsers(): Promise<UserInfo[]> {
    const now = Date.now();
    if (this.usersCache && this.usersCache.expiry > now) {
      return this.usersCache.data;
    }

    try {
      const res = await axios.get(`${this.identityUrl}/api/admin/users`, { timeout: 3000 });
      const list = Array.isArray(res.data) ? res.data : (res.data?.data || []);
      if (Array.isArray(list)) {
        this.usersCache = { data: list, expiry: now + 60000 };
        return list;
      }
    } catch (err: any) {
      this.logger.warn(`[CatalogClient] Không lấy được danh sách user từ Identity: ${err.message}`);
    }

    return [];
  }

  async getAllBranches(): Promise<any[]> {
    try {
      const res = await axios.get(`${this.identityUrl}/api/branches`, { timeout: 3000 });
      return Array.isArray(res.data) ? res.data : (res.data?.data || []);
    } catch (err: any) {
      this.logger.warn(`[CatalogClient] Không lấy được danh sách chi nhánh: ${err.message}`);
      return [];
    }
  }
}
