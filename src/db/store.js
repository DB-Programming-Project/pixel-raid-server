import { getApiPool } from './pool.js';

async function query(db, sql, params = []) {
  const [rows] = await db.execute(sql, params);
  return rows;
}

async function one(db, sql, params = []) {
  const [row] = await query(db, sql, params);
  return row;
}

async function insert(db, sql, params) {
  await query(db, sql, params);
  // 같은 연결에서 읽어 JS 정수의 정밀도 한계를 넘는 ID도 보존한다.
  const row = await one(db, 'SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
  return row.id;
}

async function transaction(work, { snapshot = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    const db = await getApiPool().getConnection();
    try {
      await db.query("SET time_zone = '+00:00'");
      await db.query(snapshot ? 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ' : 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await db.beginTransaction();
      const result = await work(db);
      await db.commit();
      return result;
    } catch (error) {
      await db.rollback();
      if (error.code !== 'ER_LOCK_DEADLOCK' || attempt >= 3) throw error;
    } finally {
      db.release();
    }
  }
}

export { query, one, insert, transaction };
