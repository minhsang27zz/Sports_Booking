import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { executeQuery, sql } from '../database/ormconfig';

@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  /**
   * Lấy danh sách giao dịch thanh toán kèm bộ lọc cho Admin
   */
  async getPayments(filters: {
    startDate?: string;
    endDate?: string;
    status?: string;
    paymentMethod?: string;
    paymentType?: string;
    search?: string;
  } = {}) {
    let query = `
      SELECT p.*,
        (SELECT COUNT(1) FROM payment_transactions pt WHERE pt.payment_id = p.id) as log_count
      FROM payments p
      WHERE 1=1
    `;
    const params: Record<string, { type: sql.ISqlType; value: any }> = {};

    if (filters.startDate) {
      query += ' AND CAST(p.created_at AS DATE) >= @start';
      params.start = { type: sql.Date, value: filters.startDate };
    }
    if (filters.endDate) {
      query += ' AND CAST(p.created_at AS DATE) <= @end';
      params.end = { type: sql.Date, value: filters.endDate };
    }
    if (filters.status) {
      query += ' AND p.status = @status';
      params.status = { type: sql.NVarChar, value: filters.status };
    }
    if (filters.paymentMethod) {
      query += ' AND p.payment_method = @method';
      params.method = { type: sql.NVarChar, value: filters.paymentMethod };
    }
    if (filters.paymentType) {
      query += " AND ISNULL(p.payment_type, 'BOOKING') = @paymentType";
      params.paymentType = { type: sql.VarChar(30), value: filters.paymentType.trim().toUpperCase() };
    }
    if (filters.search) {
      query += ' AND (p.booking_code LIKE @kw OR p.registration_code LIKE @kw OR p.transaction_code LIKE @kw OR p.transfer_content LIKE @kw)';
      params.kw = { type: sql.NVarChar, value: `%${filters.search}%` };
    }

    query += ' ORDER BY p.id DESC';

    const list = await executeQuery<any>(query, params);
    return {
      success: true,
      total: list.length,
      data: list,
    };
  }

  /**
   * Thống kê trạng thái thanh toán và doanh thu cho Dashboard Admin
   */
  async getPaymentStats(startDate?: string, endDate?: string) {
    let condition = '1=1';
    const params: Record<string, { type: sql.ISqlType; value: any }> = {};

    if (startDate) {
      condition += ' AND CAST(created_at AS DATE) >= @start';
      params.start = { type: sql.Date, value: startDate };
    }
    if (endDate) {
      condition += ' AND CAST(created_at AS DATE) <= @end';
      params.end = { type: sql.Date, value: endDate };
    }

    const rows = await executeQuery<any>(`
      SELECT 
        COUNT(id) as totalTransactions,
        ISNULL(SUM(CASE WHEN status IN (N'Thành công', 'paid') THEN amount ELSE 0 END), 0) as totalRevenue,
        ISNULL(SUM(CASE WHEN status IN (N'Đang xử lý', 'pending_payment') THEN amount ELSE 0 END), 0) as pendingAmount,
        COUNT(CASE WHEN status IN (N'Thành công', 'paid') THEN 1 END) as paidCount,
        COUNT(CASE WHEN status IN (N'Đang xử lý', 'pending_payment') THEN 1 END) as pendingCount,
        COUNT(CASE WHEN status IN (N'Đã huỷ', 'failed', 'cancelled') THEN 1 END) as failedCount
      FROM payments
      WHERE ${condition}
    `, params);

    const s = rows[0] || {};
    const successRate = s.totalTransactions > 0 ? ((s.paidCount / s.totalTransactions) * 100).toFixed(1) : 0;

    return {
      success: true,
      stats: {
        totalTransactions: Number(s.totalTransactions || 0),
        totalRevenue: Number(s.totalRevenue || 0),
        pendingAmount: Number(s.pendingAmount || 0),
        paidCount: Number(s.paidCount || 0),
        pendingCount: Number(s.pendingCount || 0),
        failedCount: Number(s.failedCount || 0),
        successRate: Number(successRate),
      },
    };
  }

  /**
   * Lấy lịch sử đối soát ngân hàng
   */
  async getReconciliations() {
    const list = await executeQuery<any>('SELECT * FROM reconciliations ORDER BY batch_date DESC');
    return {
      success: true,
      total: list.length,
      data: list,
    };
  }

  /**
   * Thực hiện phiên đối soát doanh thu tài chính theo ngày (Batch Reconciliation)
   */
  async runReconciliation(batchDate?: string, bankReportAmount?: number) {
    const targetDate = batchDate || new Date().toISOString().split('T')[0];

    const stats = await executeQuery<any>(`
      SELECT 
        COUNT(id) as total_tx,
        ISNULL(SUM(amount), 0) as total_amt,
        COUNT(CASE WHEN status IN (N'Thành công', 'paid') THEN 1 END) as matched,
        ISNULL(SUM(CASE WHEN status IN (N'Thành công', 'paid') THEN amount ELSE 0 END), 0) as matched_amt
      FROM payments
      WHERE CAST(created_at AS DATE) = @targetDate
    `, { targetDate: { type: sql.Date, value: targetDate } });

    const totalTx = stats[0]?.total_tx || 0;
    const totalAmt = Number(stats[0]?.matched_amt || 0);
    const matched = stats[0]?.matched || 0;
    const unmatched = totalTx - matched;

    // Ngân hàng báo cáo: nếu không truyền vào thì mặc định khớp với số đã thanh toán thành công
    const actualBankAmt = bankReportAmount !== undefined ? Number(bankReportAmount) : totalAmt;
    const discrepancy = actualBankAmt - totalAmt;
    const status = discrepancy === 0 ? 'matched' : 'discrepancy';

    const insertRes = await executeQuery<any>(`
      INSERT INTO reconciliations (
        batch_date, total_system_amount, total_bank_amount, discrepancy_amount, 
        total_transactions, matched_count, unmatched_count, status, notes
      ) 
      OUTPUT INSERTED.id
      VALUES (
        @batchDate, @sysAmt, @bankAmt, @disc, @totalTx, @matched, @unmatched, @status, @notes
      )
    `, {
      batchDate: { type: sql.Date, value: targetDate },
      sysAmt: { type: sql.Decimal(12, 2), value: totalAmt },
      bankAmt: { type: sql.Decimal(12, 2), value: actualBankAmt },
      disc: { type: sql.Decimal(12, 2), value: discrepancy },
      totalTx: { type: sql.Int, value: totalTx },
      matched: { type: sql.Int, value: matched },
      unmatched: { type: sql.Int, value: unmatched },
      status: { type: sql.NVarChar, value: status },
      notes: { type: sql.NVarChar, value: `Đối soát tự động lúc ${new Date().toLocaleString('vi-VN')}` },
    });

    const reconciliationId = insertRes[0]?.id;

    this.logger.log(`[Reconciliation] Đối soát ngày ${targetDate}: Hệ thống = ${totalAmt}đ, Ngân hàng = ${actualBankAmt}đ, Lệch = ${discrepancy}đ (Trạng thái: ${status})`);

    return {
      success: true,
      reconciliationId,
      batchDate: targetDate,
      totalSystemAmount: totalAmt,
      totalBankAmount: actualBankAmt,
      discrepancyAmount: discrepancy,
      totalTransactions: totalTx,
      matchedCount: matched,
      unmatchedCount: unmatched,
      status,
      message: `Đối soát ngày ${targetDate} hoàn tất: ${status === 'matched' ? 'Số liệu khớp 100%' : 'Có chênh lệch doanh thu'}`,
    };
  }

  /**
   * Lấy chi tiết một giao dịch thanh toán kèm raw logs
   */
  async getPaymentDetail(id: number) {
    const list = await executeQuery<any>('SELECT * FROM payments WHERE id = @id', {
      id: { type: sql.Int, value: id },
    });
    if (!list.length) throw new NotFoundException('Không tìm thấy giao dịch thanh toán');

    const p = list[0];
    const logs = await executeQuery<any>(
      'SELECT id, gateway_name, event_type, reference_code, ip_address, is_processed, processed_at, created_at FROM payment_transactions WHERE payment_id = @id ORDER BY id DESC',
      { id: { type: sql.Int, value: id } }
    );

    return {
      success: true,
      data: {
        ...p,
        transactions: logs,
      },
    };
  }
}
