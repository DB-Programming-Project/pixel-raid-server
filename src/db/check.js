const mysql = require('mysql2/promise');

async function checkConnection() {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    connectTimeout: 5000,
  });

  try {
    const [rows] = await db.query('SELECT 1 AS ok, DATABASE() AS db');
    console.log(rows[0]);
  } finally {
    await db.end();
  }
}

checkConnection().catch((error) => {
  console.error(error.code, error.message);
  process.exitCode = 1;
});