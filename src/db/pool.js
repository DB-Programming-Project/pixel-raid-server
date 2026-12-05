import { readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';

export async function mysqlConnectionOptions(env) {
  for (const key of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'DB_SSL_CA']) {
    if (!env[key]) throw new Error(key + ' is required for MySQL storage');
  }
  const port = Number(env.DB_PORT || 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DB_PORT must be a valid TCP port');
  return {
    host: env.DB_HOST,
    port,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    connectTimeout: 5000,
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: true,
    ssl: { ca: await readFile(env.DB_SSL_CA), rejectUnauthorized: true, verifyIdentity: true },
  };
}

export async function createDatabasePool(env) {
  return mysql.createPool({ ...await mysqlConnectionOptions(env), connectionLimit: 5 });
}
