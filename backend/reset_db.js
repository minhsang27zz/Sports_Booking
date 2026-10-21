import sql from 'mssql';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

dotenv.config();

const serverStr = process.env.DB_SERVER || 'localhost';
const [serverName, instanceName] = serverStr.split('\\');

const config = {
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  server: serverName,
  database: process.env.DB_NAME || 'sport_booking_db',
  options: {
    encrypt: false,
    trustServerCertificate: true
  }
};
if (instanceName) config.options.instanceName = instanceName;

async function resetDatabase() {
  let pool;
  try {
    pool = await new sql.ConnectionPool(config).connect();
    console.log('Connected to SQL Server instance:', serverStr);

    console.log('Dropping existing tables in correct constraint order...');
    await pool.request().query(`
      IF OBJECT_ID('dbo.bookings', 'U') IS NOT NULL DROP TABLE dbo.bookings;
      IF OBJECT_ID('dbo.fields', 'U') IS NOT NULL DROP TABLE dbo.fields;
      IF OBJECT_ID('dbo.branches', 'U') IS NOT NULL DROP TABLE dbo.branches;
      IF OBJECT_ID('dbo.users', 'U') IS NOT NULL DROP TABLE dbo.users;
    `);
    console.log('Tables dropped successfully.');

    console.log('Parsing and applying schema.sql...');
    const schemaPath = path.join(process.cwd(), 'database', 'schema.sql');
    const sqlScript = fs.readFileSync(schemaPath, 'utf8');

    // Split SQL script by 'GO' (case-insensitive)
    const sections = sqlScript.split(/\r?\nGO\s*\r?\n|\s+GO\s+|^GO\s*$/i);

    for (let section of sections) {
      const trimmed = section.trim();
      if (!trimmed) continue;

      try {
        await pool.request().query(trimmed);
      } catch (err) {
        if (!err.message.includes('already exists')) {
          console.error('Error executing SQL section:', err.message, '\\n[Section]:', trimmed.substring(0, 50));
        }
      }
    }

    console.log('Database schema successfully reset and populated with seed data.');
  } catch (err) {
    console.error('Migration Failed:', err);
  } finally {
    if (pool) await pool.close();
  }
}

resetDatabase();
