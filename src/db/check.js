import { createDatabasePool } from './pool.js';

let pool;
try {
  pool = await createDatabasePool(process.env);
  const [[row]] = await pool.query('SELECT 1 AS ok, DATABASE() AS db');
  console.log(JSON.stringify({ ok: row.ok === 1, database: row.db }));
  if (row.ok !== 1) process.exitCode = 1;
} catch (error) {
  console.error('Database check failed:', error.code || error.message);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
