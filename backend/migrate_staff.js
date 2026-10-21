import poolPromise from './src/config/db.js';

const pool = await poolPromise;

const migrations = [
  "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='fullname') ALTER TABLE users ADD fullname NVARCHAR(255) NULL",
  "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='email') ALTER TABLE users ADD email NVARCHAR(255) NULL",
  "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='branch_id') ALTER TABLE users ADD branch_id INT NULL",
  "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='is_locked') ALTER TABLE users ADD is_locked BIT NOT NULL DEFAULT 0",
  "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='created_at') ALTER TABLE users ADD created_at DATETIME DEFAULT GETDATE()",
];

for (const q of migrations) {
  try {
    await pool.request().query(q);
    console.log('✅ OK:', q.substring(0, 90) + '...');
  } catch (e) {
    console.error('❌ Lỗi:', e.message);
  }
}

console.log('\n✅ Migration hoàn thành!');
process.exit(0);
