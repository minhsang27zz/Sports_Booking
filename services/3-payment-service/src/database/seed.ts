import { getDbPool, initDatabase } from './ormconfig';

async function runSeed() {
  console.log('[Seed] Đang khởi tạo và seed dữ liệu cho Payment Service...');
  try {
    await initDatabase();
    console.log('[Seed] Hoàn tất seed dữ liệu thành công!');
    const pool = await getDbPool();
    await pool.close();
    process.exit(0);
  } catch (err: any) {
    console.error('[Seed] Lỗi seed payment:', err.message);
    process.exit(1);
  }
}

runSeed();
