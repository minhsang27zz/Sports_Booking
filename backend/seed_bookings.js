import sql from 'mssql';
import dotenv from 'dotenv';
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

async function seedBookings() {
  try {
    const pool = await new sql.ConnectionPool(config).connect();
    console.log('Connected to SQL Server instance:', serverStr);

    const userRes = await pool.request().query("SELECT TOP 1 id FROM users WHERE role_id = 3");
    if (userRes.recordset.length === 0) {
        console.log("No normal users found.");
        return;
    }
    const userId = userRes.recordset[0].id;

    const fieldsRes = await pool.request().query("SELECT id, price_per_hour FROM fields");
    const fields = fieldsRes.recordset;

    if (fields.length === 0) {
        console.log("No fields found.");
        return;
    }

    // Generate dates: Today, Yesterday, Day Before, etc.
    const today = new Date();
    const dates = [
        today,
        new Date(today.getTime() - 86400000), // Yesterday
        new Date(today.getTime() - 2 * 86400000), // 2 days ago
        new Date(today.getTime() - 3 * 86400000), // 3 days ago
        new Date(today.getTime() - 4 * 86400000), // ...
        new Date(today.getTime() - 5 * 86400000),
        new Date(today.getTime() - 6 * 86400000),
    ];

    console.log(`Inserting demo bookings for user ${userId}...`);
    let count = 0;

    for (let date of dates) {
        const dateStr = date.toISOString().split('T')[0];
        
        // Add 2-3 bookings per day
        const numBookings = Math.floor(Math.random() * 2) + 2; 
        for (let i = 0; i < numBookings; i++) {
            const field = fields[Math.floor(Math.random() * fields.length)];
            const startHour = 8 + Math.floor(Math.random() * 12); // random between 08:00 and 19:00
            
            const startStr = `${startHour.toString().padStart(2, '0')}:00`;
            const endStr = `${(startHour + 1).toString().padStart(2, '0')}:00`;

            const price = field.price_per_hour;

            await pool.request()
                .input('userId', sql.Int, userId)
                .input('fieldId', sql.Int, field.id)
                .input('date', sql.Date, dateStr)
                .input('start', sql.Time, startStr)
                .input('end', sql.Time, endStr)
                .input('price', sql.Decimal(10, 2), price)
                .query(`
                    INSERT INTO bookings (user_id, field_id, booking_date, start_time, end_time, total_price, status)
                    VALUES (@userId, @fieldId, @date, @start, @end, @price, N'Đã duyệt')
                `);
            count++;
        }
    }

    console.log(`Successfully inserted ${count} demo bookings.`);
    await pool.close();
  } catch (err) {
    console.error('Seeding failed:', err);
  }
}

seedBookings();
