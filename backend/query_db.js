import poolPromise from './src/config/db.js';
import sql from 'mssql';

async function check() {
  const pool = await poolPromise;
  
  console.log('=== BOOKINGS WITH CODE SP202605200006 ===');
  const bk = await pool.request()
    .input('code', sql.NVarChar, 'SP202605200006')
    .query('SELECT * FROM bookings WHERE booking_code = @code');
  console.log(JSON.stringify(bk.recordset, null, 2));

  console.log('\n=== PAYMENTS WITH TX CODE SP202605200006 ===');
  const pay = await pool.request()
    .input('code', sql.NVarChar, 'SP202605200006')
    .query('SELECT * FROM payments WHERE transaction_code = @code');
  console.log(JSON.stringify(pay.recordset, null, 2));

  console.log('\n=== ALL PAYMENTS ===');
  const allPay = await pool.request()
    .query('SELECT * FROM payments');
  console.log(JSON.stringify(allPay.recordset, null, 2));

  process.exit(0);
}

check().catch(err => {
  console.error(err);
  process.exit(1);
});
