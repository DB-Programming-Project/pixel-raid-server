import { createDatabasePool, getApiPool } from './pool.js';

let pool;
try {
  pool = process.env.DB_STORAGE === 'mysql' ? await createDatabasePool(process.env) : getApiPool();
  const [[row]] = await pool.query('SELECT 1 AS ok, DATABASE() AS db, VERSION() AS version');
  console.log(JSON.stringify({ ok: row.ok === 1, database: row.db, version: row.version }));
  if (row.ok !== 1) process.exitCode = 1;
} catch (error) {
  console.error('Database check failed:', error.code || error.message);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
