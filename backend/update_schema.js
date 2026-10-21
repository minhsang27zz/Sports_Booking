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

async function updateSchema() {
  try {
    const pool = await new sql.ConnectionPool(config).connect();
    console.log('Connected to SQL Server:', process.env.DB_SERVER);

    // Check if branches exists
    console.log('Checking branches table...');
    try {
      await pool.request().query("SELECT TOP 1 * FROM branches");
    } catch (e) {
      if (e.message.includes("Invalid object name 'branches'")) {
        console.log('Branches table not found. Creating...');
        await pool.request().query(`
                CREATE TABLE branches (
                    id INT IDENTITY(1,1) PRIMARY KEY,
                    name NVARCHAR(255) NOT NULL,
                    address NVARCHAR(255) NOT NULL,
                    phone NVARCHAR(20),
                    lat FLOAT,
                    lng FLOAT,
                    map_embed NVARCHAR(MAX)
                );
            `);
        await pool.request().query(`
                INSERT INTO branches (name, address, phone, lat, lng, map_embed) VALUES 
                (N'SPORTY Quận 1', N'123 Lê Lợi, P. Bến Thành, Q.1, TP. HCM', N'(028) 3822 0000', 10.7716, 106.7012, N''),
                (N'SPORTY Quận 7', N'56 Nguyễn Lương Bằng, P. Tân Phú, Q.7, TP. HCM', N'(028) 5410 6789', 10.7292, 106.7198, N''),
                (N'SPORTY Thủ Đức', N'280 Võ Văn Ngân, P. Bình Thọ, TP. Thủ Đức', N'(028) 3720 1234', 10.8498, 106.7585, N'');
            `);
      }
    }

    // Check fields for branch_id
    console.log('Checking fields table for branch_id...');
    const fRes = await pool.request().query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'fields'");
    const cols = fRes.recordset.map(r => r.COLUMN_NAME.toLowerCase());

    if (!cols.includes('branch_id')) {
      console.log('Adding branch_id to fields...');
      await pool.request().query("ALTER TABLE fields ADD branch_id INT NULL");

      console.log('Adding foreign key constraint...');
      await pool.request().query("ALTER TABLE fields ADD CONSTRAINT FK_fields_branches FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL");

      console.log('Assigning default branch to existing fields...');
      // Set all existing fields to branch 1 (or whichever is valid)
      await pool.request().query("UPDATE fields SET branch_id = (SELECT TOP 1 id FROM branches)");
    } else {
      console.log('Fields table already has branch_id.');
    }

    console.log('Schema update complete.');
    await pool.close();
  } catch (err) {
    console.error('Update Failed:', err);
  }
}

updateSchema();
