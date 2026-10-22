const sql = require('mssql');

const config = {
  user: 'sa',
  password: '123456',
  server: 'localhost',
  database: 'sporty_identity_catalog_db',
  options: { encrypt: false, trustServerCertificate: true },
};

async function migrate() {
  const pool = await sql.connect(config);
  console.log('Connected to sporty_identity_catalog_db');

  const queries = [
    `IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='elo_rating')
       ALTER TABLE users ADD elo_rating INT DEFAULT 1200;`,
    `IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='lat')
       ALTER TABLE users ADD lat FLOAT NULL;`,
    `IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('users') AND name='lng')
       ALTER TABLE users ADD lng FLOAT NULL;`,
    `IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='total_court_price')
       ALTER TABLE matchmaking_posts ADD total_court_price DECIMAL(10,2) DEFAULT 0;`,
    `IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='split_price_per_player')
       ALTER TABLE matchmaking_posts ADD split_price_per_player DECIMAL(10,2) DEFAULT 0;`,
    `IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='target_elo')
       ALTER TABLE matchmaking_posts ADD target_elo INT DEFAULT 1200;`,
    `IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='lat')
       ALTER TABLE matchmaking_posts ADD lat FLOAT NULL;`,
    `IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('matchmaking_posts') AND name='lng')
       ALTER TABLE matchmaking_posts ADD lng FLOAT NULL;`,
    `IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[matchmaking_participants]') AND type in (N'U'))
     BEGIN
       CREATE TABLE matchmaking_participants (
         id INT IDENTITY(1,1) PRIMARY KEY,
         post_id INT NOT NULL,
         user_id INT NOT NULL,
         joined_at DATETIME2 DEFAULT GETDATE(),
         payment_status NVARCHAR(30) DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'refunded')),
         split_amount DECIMAL(10,2) DEFAULT 0
       );
     END;`,
    `UPDATE users SET elo_rating = 1200 WHERE elo_rating IS NULL;`,
    `UPDATE users SET lat = 10.7716, lng = 106.7012 WHERE username = 'hoanghai99';`,
    `UPDATE users SET lat = 10.7292, lng = 106.7198 WHERE username = 'soccerboy';`,
    `UPDATE users SET lat = 10.8498, lng = 106.7585 WHERE username = 'minhtuanbk';`,
  ];

  for (const q of queries) {
    await pool.request().query(q);
  }

  console.log('✅ Matchmaking schema migration completed successfully!');
  await pool.close();
}

migrate().catch((err) => {
  console.error('Migration error:', err);
  process.exit(1);
});
