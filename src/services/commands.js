import { createHash } from 'node:crypto';
import { transaction, query, one } from '../db/store.js';
import { ensure, id, uuid } from '../errors.js';

// 모든 사용자 명령은 사용자 → 방 순서로 잠근다. 결과와 요청 기록은 함께 커밋한다.
async function command(userId, key, action, fields, work, httpStatus = 200, afterCommit) {
  id(userId);
  const requestKey = uuid(key);
  const hash = createHash('sha256').update(JSON.stringify([action, fields])).digest('hex');
  const committed = await transaction(async db => {
    const user = await one(db, 'SELECT id FROM users WHERE id=? FOR UPDATE', [userId]);
    ensure(user, 401, 'UNAUTHORIZED', '사용자를 확인할 수 없습니다.');
    const saved = await one(db, 'SELECT request_hash, response_body FROM request_log WHERE user_id=? AND request_key=?',
      [userId, requestKey]);
    if (saved) {
      ensure(saved.request_hash === hash, 409, 'IDEMPOTENCY_CONFLICT', '이미 다른 요청에 사용한 키입니다.');
      return { body: saved.response_body, replay: true };
    }
    const result = await work(db);
    await query(db, 'INSERT INTO request_log (user_id,request_key,request_hash,http_status,response_body) VALUES (?,?,?,?,?)',
      [userId, requestKey, hash, httpStatus, JSON.stringify(result)]);
    return { body: result, replay: false };
  });
  if (afterCommit && !committed.replay) await afterCommit(committed.body);
  return committed.body;
}

async function runById(db, runId, lock = false) {
  const run = await one(db, 'SELECT * FROM runs WHERE id=?' + (lock ? ' FOR UPDATE' : ''), [id(runId)]);
  ensure(run, 404, 'RUN_NOT_FOUND', '방을 찾을 수 없습니다.');
  return run;
}

async function member(db, runId, userId) {
  const player = await one(db, 'SELECT * FROM run_players WHERE run_id=? AND user_id=?', [runId, userId]);
  ensure(player, 403, 'FORBIDDEN', '이 방의 참가자만 접근할 수 있습니다.');
  return player;
}

async function runCommand(args, action, fields, work) {
  const { actorId, requestId, runId } = args;
  let changed = false;
  return command(actorId, requestId, action, [id(runId), ...fields], async db => {
    const run = await runById(db, runId, true);
    const actor = await member(db, runId, actorId);
    const previousVersion = run.version;
    const response = await work(db, run, actor);
    changed = run.version !== previousVersion;
    return response;
  }, 200, async result => {
    // 커밋된 실제 변경만 알린다. 전송 실패 시 최신 스냅샷으로 복구한다.
    if (!changed || !args.onCommitted) return;
    try {
      await args.onCommitted({ action, runId, actorId, result });
    } catch {
      console.error(JSON.stringify({ event: 'post_commit_notification_failed', action, runId }));
    }
  });
}

async function bump(db, run, status = run.status) {
  await query(db, 'UPDATE runs SET version=version+1, status=? WHERE id=?', [status, run.id]);
  run.version = String(BigInt(run.version) + 1n);
  return run.version;
}

function state(condition, code = 'INVALID_STATE') {
  ensure(condition, 409, code, '현재 상태에서 실행할 수 없습니다.');
}

export { command, runById, member, runCommand, bump, state };
