import { Controller, Get, Post, Put, Delete, Body, Param, Query, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { FieldsService } from './fields.service';

@ApiTags('Fields')
@Controller('api')
export class FieldsController {
  constructor(private readonly fieldsService: FieldsService) {}

  @Get('admin/fields')
  @ApiOperation({ summary: 'Lấy toàn bộ danh sách sân thể thao (Admin & FieldList)' })
  @ApiResponse({ status: 200, description: 'Trả về mảng sân trực tiếp tương thích frontend' })
  async getAllFieldsAdmin() {
    return this.fieldsService.getAllFields();
  }

  @Get('fields')
  @ApiOperation({ summary: 'Lấy danh sách sân thể thao (Public format)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, data: [...] }' })
  async getAllFieldsPublic() {
    const list = await this.fieldsService.getAllFields();
    return { success: true, data: list };
  }

  @Post('fields/search')
  @HttpCode(200)
  @ApiOperation({ summary: 'Tìm kiếm sân theo từ khóa, môn thể thao, chi nhánh, giá' })
  @ApiResponse({ status: 200, description: 'Kết quả tìm kiếm sân' })
  async search(@Body() body: any) {
    const results = await this.fieldsService.searchFields(body);
    return { success: true, data: results };
  }

  @Get('fields/:id')
  @ApiOperation({ summary: 'Lấy chi tiết sân thể thao theo ID' })
  async getFieldById(@Param('id') id: string) {
    const field = await this.fieldsService.getFieldById(parseInt(id, 10));
    return { success: true, data: field };
  }

  @Post('admin/fields')
  @HttpCode(200)
  @ApiOperation({ summary: 'Thêm mới một sân thể thao' })
  async createField(@Body() body: any) {
    return this.fieldsService.createField(body);
  }

  @Put('admin/fields/:id')
  @ApiOperation({ summary: 'Cập nhật thông tin sân thể thao' })
  async updateField(@Param('id') id: string, @Body() body: any) {
    return this.fieldsService.updateField(parseInt(id, 10), body);
  }

  @Delete('admin/fields/:id')
  @ApiOperation({ summary: 'Xóa sân thể thao' })
  async deleteField(@Param('id') id: string) {
    return this.fieldsService.deleteField(parseInt(id, 10));
  }

  // --- API NỘI BỘ (INTER-SERVICE REST APIS DÀNH CHO BOOKING & AI SERVICES) ---

  @Get('internal/fields')
  @ApiOperation({ summary: 'API nội bộ: Tra cứu danh mục sân và giá niêm yết' })
  async getInternalFields() {
    const list = await this.fieldsService.getAllFields();
    return { success: true, count: list.length, data: list };
  }

  @Get('internal/fields/:id')
  @ApiOperation({ summary: 'API nội bộ: Chi tiết thông tin sân' })
  async getInternalFieldDetail(@Param('id') id: string) {
    const field = await this.fieldsService.getFieldById(parseInt(id, 10));
    return { success: true, data: field };
  }

  @Get('internal/fields/:id/pricing')
  @ApiOperation({ summary: 'API nội bộ: Tra cứu bảng giá niêm yết của sân' })
  async getInternalFieldPricing(@Param('id') id: string) {
    const pricing = await this.fieldsService.getInternalFieldPricing(parseInt(id, 10));
    return { success: true, data: pricing };
  }
}
