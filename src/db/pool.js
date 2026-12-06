import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';

function connectionOptions(env) {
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
  };
}

const tlsOptions = ca => ({ ca, rejectUnauthorized: true, verifyIdentity: true });

export async function mysqlConnectionOptions(env) {
  for (const key of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
    if (!env[key]) throw new Error(key + ' is required for MySQL storage');
  }
  const caFile = env.DB_SSL_CA || env.DB_CA_FILE;
  if (!caFile) throw new Error('DB_SSL_CA is required for MySQL storage');
  return { ...connectionOptions(env), ssl: tlsOptions(await readFile(caFile)) };
}

export async function createDatabasePool(env) {
  return mysql.createPool({ ...await mysqlConnectionOptions(env), connectionLimit: 5 });
}

let apiPool;

export function getApiPool() {
  // 로컬 게임과 Swagger는 REST API DB에 연결되지 않아도 시작할 수 있다.
  if (!apiPool) {
    const env = process.env;
    const caFile = env.DB_SSL_CA || env.DB_CA_FILE;
    apiPool = mysql.createPool({
      ...connectionOptions(env),
      socketPath: env.DB_SOCKET || undefined,
      ssl: caFile ? tlsOptions(readFileSync(caFile)) : undefined,
      charset: 'utf8mb4',
      connectionLimit: 8,
      queueLimit: 80,
    });
  }
  return apiPool;
}

export async function closeApiPool() {
  const pool = apiPool;
  apiPool = undefined;
  await pool?.end();
}
