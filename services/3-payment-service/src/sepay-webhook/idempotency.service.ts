import { Injectable, Logger, ConflictException } from '@nestjs/common';
import { executeQuery, sql, getDbPool } from '../database/ormconfig';

export interface IdempotencyCheckResult {
  isDuplicate: boolean;
  transactionId?: number;
  message?: string;
}

@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);

  /**
   * Kiểm tra và khóa mã giao dịch duy nhất (Idempotent Lock)
   * Đảm bảo khi SePay gửi lặp nhiều webhook cùng lúc, chỉ có DUY NHẤT 1 webhook được xử lý.
   */
  async acquireWebhookLock(referenceCode: string, payload: any, ipAddress?: string): Promise<IdempotencyCheckResult> {
    if (!referenceCode) {
      return { isDuplicate: false };
    }

    const pool = await getDbPool();
    const transaction = new sql.Transaction(pool);

    try {
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

      const request = new sql.Request(transaction);
      request.input('refCode', sql.NVarChar, String(referenceCode));

      // 1. Kiểm tra xem reference_code đã tồn tại và đã được xử lý chưa
      const checkQuery = `
        SELECT TOP 1 id, is_processed, payment_id
        FROM payment_transactions WITH (UPDLOCK, HOLDLOCK)
        WHERE reference_code = @refCode
      `;
      const existing = await request.query(checkQuery);

      if (existing.recordset.length > 0) {
        await transaction.rollback();
        const tx = existing.recordset[0];
        this.logger.warn(`[Idempotency] Giao dịch SePay ${referenceCode} đã tồn tại (ID: ${tx.id}). Bỏ qua xử lý lặp.`);
        return {
          isDuplicate: true,
          transactionId: tx.id,
          message: 'Giao dịch đã được ghi nhận trước đó, bỏ qua xử lý lặp.',
        };
      }

      // 2. Chèn bản ghi khóa ban đầu
      const insertQuery = `
        INSERT INTO payment_transactions (
          gateway_name, event_type, reference_code, raw_payload, ip_address, is_processed, created_at
        )
        OUTPUT INSERTED.id
        VALUES (
          'sepay', 'webhook_received', @refCode, @raw, @ip, 0, GETDATE()
        )
      `;
      request.input('raw', sql.NVarChar, JSON.stringify(payload));
      request.input('ip', sql.NVarChar, ipAddress || null);

      const insertRes = await request.query(insertQuery);
      await transaction.commit();

      const txId = insertRes.recordset[0]?.id;
      return { isDuplicate: false, transactionId: txId };
    } catch (err: any) {
      try {
        // @ts-ignore
        if (transaction._acquiredConfig) await transaction.rollback();
      } catch {}

      // Nếu lỗi vi phạm Unique Constraint (2601, 2627) => Đã có request khác chèn đồng thời
      if (err.number === 2601 || err.number === 2627) {
        this.logger.warn(`[Idempotency] Bắt được vi phạm trùng lặp khóa reference_code: ${referenceCode}`);
        return {
          isDuplicate: true,
          message: 'Giao dịch trùng lặp đồng thời bị chặn bởi CSDL.',
        };
      }

      this.logger.error(`[Idempotency] Lỗi kiểm tra trùng lặp: ${err.message}`);
      throw err;
    }
  }

  /**
   * Đánh dấu giao dịch đã hoàn tất xử lý thành công
   */
  async markTransactionProcessed(transactionLogId: number, paymentId: number) {
    if (!transactionLogId) return;

    await executeQuery(`
      UPDATE payment_transactions SET
        payment_id = @paymentId,
        is_processed = 1,
        processed_at = GETDATE()
      WHERE id = @txLogId
    `, {
      paymentId: { type: sql.Int, value: paymentId },
      txLogId: { type: sql.Int, value: transactionLogId },
    });
  }
}
