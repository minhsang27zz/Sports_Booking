import sql from 'mssql';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';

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

async function updatePasswords() {
  let pool;
  try {
    pool = await new sql.ConnectionPool(config).connect();
    console.log('Connected to DB. Checking for unhashed passwords...');

    const res = await pool.request().query("SELECT id, password FROM users WHERE password NOT LIKE '$2a$%'");
    const users = res.recordset;

    if (users.length === 0) {
      console.log('All users already have hashed passwords!');
      return;
    }

    console.log(`Found ${users.length} users with plain text passwords. Hashing now...`);
    
    for (let u of users) {
      const salt = await bcrypt.genSalt(10);
      const hashed = await bcrypt.hash(u.password, salt);
      await pool.request()
        .input('id', sql.Int, u.id)
        .input('hash', sql.NVarChar, hashed)
        .query("UPDATE users SET password = @hash WHERE id = @id");
    }

    console.log('Successfully hashed all plain text passwords in the database!');
  } catch (err) {
    console.error('Error:', err);
  } finally {
    if (pool) await pool.close();
  }
}

updatePasswords();
