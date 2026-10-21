import poolPromise from './config/db.js';

async function fix() {
  const pool = await poolPromise;

  // Drop payment_status constraint cũ
  try {
    await pool.request().query(`ALTER TABLE bookings DROP CONSTRAINT [CK__bookings__paymen__5441852A]`);
    console.log('✅ Dropped old payment_status constraint');
  } catch (e) {
    console.log('  (constraint not found, skipping)');
  }

  // Tạo mới - cho phép cả giá trị cũ lẫn mới
  try {
    await pool.request().query(`
      ALTER TABLE bookings ADD CONSTRAINT CK_bookings_payment_status
      CHECK (payment_status IN (
        N'Chưa thanh toán', N'Đã thanh toán', N'Đã hoàn tiền',
        'pending_payment', 'paid', 'expired'
      ))
    `);
    console.log('✅ Created new payment_status constraint');
  } catch (e) {
    console.log('  Constraint may already exist:', e.message);
  }

  console.log('\nAll done!');
  process.exit(0);
}

fix().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
