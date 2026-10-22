import { Controller, Get, Query, Param, Res, Header } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { ReportsService } from './reports.service';
import { Response } from 'express';

@ApiTags('Admin - Reports')
@Controller('api/admin/reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Báo cáo 1: Tổng quan số liệu doanh thu và cơ sở vật chất (ReportOverview.jsx)' })
  async getOverview(@Query() query: any) {
    return this.reportsService.getOverview(query);
  }

  @Get('revenue')
  @ApiOperation({ summary: 'Báo cáo 2: Chi tiết doanh thu (ReportRevenue.jsx)' })
  async getRevenue(@Query() query: any) {
    return this.reportsService.getRevenue(query);
  }

  @Get('bookings')
  @ApiOperation({ summary: 'Báo cáo 3: Lượt đặt sân (ReportBookings.jsx)' })
  async getBookings(@Query() query: any) {
    return this.reportsService.getBookings(query);
  }

  @Get('payments')
  @ApiOperation({ summary: 'Báo cáo 4: Giao dịch thanh toán (ReportPayments.jsx)' })
  async getPayments() {
    return this.reportsService.getPayments();
  }

  @Get('fields')
  @ApiOperation({ summary: 'Báo cáo 5: Hiệu suất sân bóng (ReportFields.jsx)' })
  async getFields() {
    return this.reportsService.getFields();
  }

  @Get('branches')
  @ApiOperation({ summary: 'Báo cáo 6: Hiệu suất chi nhánh (ReportBranches.jsx)' })
  async getBranches() {
    return this.reportsService.getBranches();
  }

  @Get('customers')
  @ApiOperation({ summary: 'Báo cáo 7: Phân tích khách hàng (ReportCustomers.jsx)' })
  async getCustomers() {
    return this.reportsService.getCustomers();
  }

  @Get('staff')
  @ApiOperation({ summary: 'Báo cáo 8: Nhân sự vận hành (ReportStaff.jsx)' })
  async getStaff() {
    return this.reportsService.getStaff();
  }

  @Get('detail')
  @ApiOperation({ summary: 'Báo cáo 9: Bảng chi tiết toàn bộ đơn đặt (ReportDetail.jsx)' })
  async getDetail(@Query() query: any) {
    return this.reportsService.getDetail(query);
  }

  @Get('export/:subTab')
  @ApiOperation({ summary: 'Xuất file báo cáo đa định dạng CSV / Excel / PDF (RBAC Admin/Staff)' })
  async exportReport(
    @Param('subTab') subTab: string,
    @Query('format') format: string = 'csv',
    @Query() query: any,
    @Res() res: Response
  ) {
    const fmt = (format || query.format || 'csv').toLowerCase();

    if (fmt === 'excel' || fmt === 'xlsx') {
      const buffer = await this.reportsService.exportReportExcel(subTab, query);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="report_${subTab}_${Date.now()}.xlsx"`);
      return res.end(buffer);
    }

    if (fmt === 'pdf') {
      const buffer = await this.reportsService.exportReportPDF(subTab, query);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="report_${subTab}_${Date.now()}.pdf"`);
      return res.end(buffer);
    }

    // Mặc định CSV
    const csvData = await this.reportsService.exportReportCSV(subTab, query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="report_${subTab}_${Date.now()}.csv"`);
    return res.end(Buffer.from(csvData, 'utf-8'));
  }

  @Get('export/excel/:subTab')
  @ApiOperation({ summary: 'Endpoint trực tiếp xuất báo cáo Excel (.xlsx)' })
  async exportExcelDirect(
    @Param('subTab') subTab: string,
    @Query() query: any,
    @Res() res: Response
  ) {
    const buffer = await this.reportsService.exportReportExcel(subTab, query);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="report_${subTab}_${Date.now()}.xlsx"`);
    return res.end(buffer);
  }

  @Get('export/pdf/:subTab')
  @ApiOperation({ summary: 'Endpoint trực tiếp xuất báo cáo PDF (.pdf)' })
  async exportPdfDirect(
    @Param('subTab') subTab: string,
    @Query() query: any,
    @Res() res: Response
  ) {
    const buffer = await this.reportsService.exportReportPDF(subTab, query);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="report_${subTab}_${Date.now()}.pdf"`);
    return res.end(buffer);
  }
}
