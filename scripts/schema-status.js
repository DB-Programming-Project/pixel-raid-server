// 읽기 전용 점검. 원본 DB의 테이블 및 추가 SQL의 적용 상태를 출력한다.
import { closeApiPool, getApiPool } from '../src/db/pool.js';
import { query } from '../src/db/store.js';

const baseline = [
  'users', 'auth_sessions', 'classes', 'monster_families', 'monsters', 'stages', 'items', 'skills',
  'loot_weights', 'runs', 'run_players', 'stage_attempts', 'rewards', 'inventory', 'player_skills',
  'augment_offers', 'augment_options', 'request_log',
];
const changes = [
  ['001-accounts.sql', 'users', ['login_id', 'password_hash'], ['login_id']],
  ['002-run-history.sql', 'runs', ['ended_at']],
  ['003-stage-results.sql', 'stage_attempts', ['server_result_id', 'result_body'], ['run_id', 'server_result_id']],
  ['004-claimed-version.sql', 'rewards', ['claimed_version']],
];

async function status() {
  const pool = getApiPool();
  const columns = await query(pool, `SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col FROM information_schema.columns
    WHERE table_schema=DATABASE()`);
  const absent = baseline.filter(table => !columns.some(row => row.tbl === table));
  if (absent.length) throw new Error('원본과 비교할 테이블: ' + absent.join(', '));
  const indexes = await query(pool, `SELECT TABLE_NAME AS tbl, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
    FROM information_schema.statistics WHERE table_schema=DATABASE() AND NON_UNIQUE=0 GROUP BY TABLE_NAME,INDEX_NAME`);
  for (const [filename, table, names, unique] of changes) {
    const count = names.filter(name => columns.some(c => c.tbl === table && c.col === name)).length;
    const indexed = !unique || indexes.some(i => i.tbl === table && i.cols === unique.join(','));
    let result = '적용 전';
    if (count === names.length && indexed) result = '컬럼·고유키 확인';
    else if (count > 0) result = '일부 구조가 다름 — 적용 전 정의 확인 필요';
    console.log(filename, result);
    if (count !== names.length || !indexed) process.exitCode = 1;
  }
}
status().catch(err => {
  console.error(err.code || err.message);
  process.exitCode = 1;
}).finally(closeApiPool);
