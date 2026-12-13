import { Controller, Get, Post, Param, Query, Body, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { ReconciliationService } from './reconciliation.service';

@ApiTags('Reconciliation & Admin Payments')
@Controller()
export class ReconciliationController {
  constructor(private readonly reconciliationService: ReconciliationService) {}

  // 1. Quản lý danh sách thanh toán cho Quản trị viên
  @Get('api/admin/payments')
  @ApiOperation({ summary: 'Lấy danh sách tất cả các giao dịch thanh toán (Admin Dashboard)' })
  async getPayments(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('status') status?: string,
    @Query('paymentMethod') paymentMethod?: string,
    @Query('paymentType') paymentType?: string,
    @Query('search') search?: string,
  ) {
    return this.reconciliationService.getPayments({ startDate, endDate, status, paymentMethod, paymentType, search });
  }

  // 2. Thống kê thanh toán
  @Get('api/admin/payments/stats')
  @ApiOperation({ summary: 'Thống kê tổng quan trạng thái thanh toán và doanh thu' })
  async getPaymentStats(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.reconciliationService.getPaymentStats(startDate, endDate);
  }

  // 3. Lịch sử các đợt đối soát tài chính
  @Get('api/admin/payments/reconciliations')
  @ApiOperation({ summary: 'Lấy lịch sử các đợt đối soát tài chính ngân hàng' })
  async getReconciliations() {
    return this.reconciliationService.getReconciliations();
  }

  // 4. Thực hiện đối soát theo ngày
  @Post('api/admin/payments/reconcile')
  @HttpCode(200)
  @ApiOperation({ summary: 'Thực thi đối soát tài chính ngân hàng theo ngày (Batch Reconciliation)' })
  async runReconciliation(
    @Body('batchDate') batchDate?: string,
    @Body('bankReportAmount') bankReportAmount?: number,
  ) {
    return this.reconciliationService.runReconciliation(batchDate, bankReportAmount);
  }

  // 5. Chi tiết 1 giao dịch thanh toán
  @Get('api/admin/payments/:id')
  @ApiOperation({ summary: 'Lấy chi tiết giao dịch thanh toán kèm nhật ký Webhook logs' })
  async getPaymentDetail(@Param('id') id: string) {
    return this.reconciliationService.getPaymentDetail(parseInt(id, 10));
  }

  // Các alias tương thích
  @Get('api/payment/reconciliation')
  @ApiOperation({ summary: 'Alias lấy lịch sử đối soát' })
  async getReconciliationsAlias() {
    return this.reconciliationService.getReconciliations();
  }

  @Post('api/payment/reconciliation/run')
  @HttpCode(200)
  @ApiOperation({ summary: 'Alias chạy đối soát' })
  async runReconciliationAlias(@Query('date') date?: string) {
    return this.reconciliationService.runReconciliation(date);
  }
}
