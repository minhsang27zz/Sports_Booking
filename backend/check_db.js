import poolPromise from './src/config/db.js';

const pool = await poolPromise;

// Lấy danh sách bảng
const tables = await pool.request().query(
  "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME"
);
console.log('=== TABLES ===');
tables.recordset.forEach(t => console.log(' -', t.TABLE_NAME));

// Lấy cột của các bảng chính
const cols = await pool.request().query(
  "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME IN ('users','branches','fields','bookings','payments') ORDER BY TABLE_NAME, ORDINAL_POSITION"
);
console.log('\n=== COLUMNS ===');
cols.recordset.forEach(c => console.log(` ${c.TABLE_NAME}.${c.COLUMN_NAME} (${c.DATA_TYPE})`));

// Đếm số bản ghi
const counts = await pool.request().query(`
  SELECT 
    (SELECT COUNT(*) FROM users) as users,
    (SELECT COUNT(*) FROM branches) as branches,
    (SELECT COUNT(*) FROM fields) as fields,
    (SELECT COUNT(*) FROM bookings) as bookings
`);
console.log('\n=== ROW COUNTS ===');
console.log(JSON.stringify(counts.recordset[0], null, 2));

// Lấy mẫu dữ liệu fields
const fieldSample = await pool.request().query('SELECT TOP 3 * FROM fields');
console.log('\n=== FIELDS SAMPLE ===');
console.log(JSON.stringify(fieldSample.recordset, null, 2));

// Lấy mẫu dữ liệu branches
const branchSample = await pool.request().query('SELECT TOP 3 * FROM branches');
console.log('\n=== BRANCHES SAMPLE ===');
console.log(JSON.stringify(branchSample.recordset, null, 2));

process.exit(0);
