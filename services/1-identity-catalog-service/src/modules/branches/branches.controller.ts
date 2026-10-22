import { Controller, Get, Post, Put, Delete, Body, Param, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { BranchesService } from './branches.service';

@ApiTags('Branches')
@Controller('api')
export class BranchesController {
  constructor(private readonly branchesService: BranchesService) {}

  @Get('branches')
  @ApiOperation({ summary: 'Lấy danh sách tất cả chi nhánh (Frontend Contact/Public)' })
  @ApiResponse({ status: 200, description: 'Trả về { success: true, data: [...] }' })
  async getPublicBranches() {
    const list = await this.branchesService.getAllBranches();
    return { success: true, data: list };
  }

  @Get('admin/branches')
  @ApiOperation({ summary: 'Lấy danh sách chi nhánh (Admin Dashboard & Quản lý)' })
  @ApiResponse({ status: 200, description: 'Trả về mảng trực tiếp cho Admin' })
  async getAdminBranches() {
    return this.branchesService.getAllBranches();
  }

  @Get('branches/:id')
  @ApiOperation({ summary: 'Xem chi tiết chi nhánh' })
  async getBranchById(@Param('id') id: string) {
    const branch = await this.branchesService.getBranchById(parseInt(id, 10));
    return { success: true, data: branch };
  }

  @Post('admin/branches')
  @HttpCode(200)
  @ApiOperation({ summary: 'Thêm mới chi nhánh sân' })
  async createBranch(@Body() body: any) {
    return this.branchesService.createBranch(body);
  }

  @Put('admin/branches/:id')
  @ApiOperation({ summary: 'Cập nhật chi nhánh sân' })
  async updateBranch(@Param('id') id: string, @Body() body: any) {
    return this.branchesService.updateBranch(parseInt(id, 10), body);
  }

  @Delete('admin/branches/:id')
  @ApiOperation({ summary: 'Xóa chi nhánh sân' })
  async deleteBranch(@Param('id') id: string) {
    return this.branchesService.deleteBranch(parseInt(id, 10));
  }
}
