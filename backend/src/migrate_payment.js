// Migration: Thêm các cột payment mới vào bảng bookings
import poolPromise from './config/db.js';
import sql from 'mssql';

async function migrate() {
  const pool = await poolPromise;
  console.log('Connected. Running payment migration...');

  const cols = [
    { name: 'booking_code',           def: `NVARCHAR(30) NULL` },
    { name: 'paid_at',                def: `DATETIME2 NULL` },
    { name: 'payment_expired_at',     def: `DATETIME2 NULL` },
    { name: 'payment_transaction_id', def: `NVARCHAR(100) NULL` },
  ];

  for (const col of cols) {
    const check = await pool.request().query(`
      SELECT COUNT(*) as cnt
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME='bookings' AND COLUMN_NAME='${col.name}'
    `);
    if (check.recordset[0].cnt === 0) {
      await pool.request().query(`ALTER TABLE bookings ADD ${col.name} ${col.def}`);
      console.log(`  ✅ Added column: ${col.name}`);
    } else {
      console.log(`  ⏭  Column exists: ${col.name}`);
    }
  }

  // Index trên booking_code để webhook tìm nhanh
  try {
    await pool.request().query(`
      IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name='IX_bookings_booking_code')
        CREATE INDEX IX_bookings_booking_code ON bookings(booking_code)
    `);
    console.log('  ✅ Index IX_bookings_booking_code OK');
  } catch (e) {
    console.log('  ⚠ Index:', e.message);
  }

  console.log('\nMigration complete!');
  process.exit(0);
}

migrate().catch(e => { console.error(e); process.exit(1); });
