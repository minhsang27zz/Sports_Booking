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
    encrypt: false, // Use true for Azure
    trustServerCertificate: true // Change to true for local dev / self-signed certs
  }
};

if (instanceName) {
  config.options.instanceName = instanceName;
}

const poolPromise = new sql.ConnectionPool(config)
  .connect()
  .then(pool => {
    console.log('Connected to SQL Server');
    return pool;
  })
  .catch(err => console.log('Database Connection Failed! Bad Config: ', err));

export default poolPromise;
