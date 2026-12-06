import { transaction, query, one, insert } from '../db/store.js';
import { ensure, valid, id } from '../errors.js';
import { runById, runCommand, bump, state } from './commands.js';
import { createOffers } from './augments.js';

function host(run, actor) {
  ensure(run.host_user_id === actor.user_id, 403, 'NOT_HOST', '방장만 진행할 수 있습니다.');
}

async function beginAttempt(db, run, stageId) {
  const stage = await one(db, 'SELECT publish_status FROM stages WHERE id=? FOR SHARE', [stageId]);
  state(stage?.publish_status === 'ACTIVE', 'STAGE_NOT_ACTIVE');
  const row = await one(db, 'SELECT COALESCE(MAX(attempt_no),0)+1 AS nextNo FROM stage_attempts WHERE run_id=? AND stage_id=?',
    [run.id, stageId]);
  const attemptNo = Number(row.nextNo);
  const attemptId = await insert(db, 'INSERT INTO stage_attempts (run_id,stage_id,attempt_no) VALUES (?,?,?)',
    [run.id, stageId, attemptNo]);
  await query(db, 'UPDATE runs SET current_stage_id=?, ended_at=NULL WHERE id=?', [stageId, run.id]);
  return { status: 'COMBAT', stageId, attemptId, attemptNo, version: await bump(db, run, 'COMBAT') };
}

function start(args) {
  return runCommand(args, 'start', [], async (db, run, actor) => {
    host(run, actor);
    state(run.status === 'READY', 'NOT_READY');
    const { count } = await one(db, 'SELECT COUNT(*) AS count FROM run_players WHERE run_id=? AND is_ready=1', [run.id]);
    state(Number(count) === 4, 'NOT_READY');
    return beginAttempt(db, run, 1);
  });
}

function retry(args) {
  return runCommand(args, 'retry', [args.expectedStageId], async (db, run, actor) => {
    host(run, actor);
    state(run.current_stage_id === args.expectedStageId, 'STALE_STAGE');
    state(run.status === 'FAILED');
    return beginAttempt(db, run, run.current_stage_id);
  });
}

function advance(args) {
  return runCommand(args, 'advance', [args.expectedStageId], async (db, run, actor) => {
    host(run, actor);
    state(run.current_stage_id === args.expectedStageId, 'STALE_STAGE');
    state(run.status === 'REWARD');
    const pending = await one(db, `SELECT
      EXISTS(SELECT 1 FROM rewards WHERE run_id=? AND status='PENDING') OR
      EXISTS(SELECT 1 FROM augment_offers WHERE run_id=? AND status='PENDING') AS pending`, [run.id, run.id]);
    state(Number(pending.pending) === 0, 'REWARD_PENDING');
    if (run.current_stage_id === 250) {
      await query(db, 'UPDATE runs SET ended_at=UTC_TIMESTAMP(3) WHERE id=?', [run.id]);
      return { status: 'COMPLETED', stageId: 250, attemptId: null, version: await bump(db, run, 'COMPLETED') };
    }
    return beginAttempt(db, run, run.current_stage_id + 1);
  });
}

// B가 확정한 결과를 저장하는 내부 함수. HTTP 라우트에는 등록하지 않는다.
async function recordResult({ runId, attemptId, serverResultId }, cleared) {
  id(runId);
  id(attemptId);
  valid(typeof serverResultId === 'string' && /^[\w.-]{1,80}$/.test(serverResultId));
  return transaction(async db => {
    const run = await runById(db, runId, true);
    const attempt = await one(db, 'SELECT * FROM stage_attempts WHERE run_id=? AND id=? FOR UPDATE', [runId, attemptId]);
    ensure(attempt, 404, 'ATTEMPT_NOT_FOUND', '해당 방의 전투 시도를 찾을 수 없습니다.');
    const status = cleared ? 'CLEARED' : 'FAILED';
    if (attempt.server_result_id === serverResultId && attempt.status === status) return attempt.result_body;
    const used = await one(db, 'SELECT id FROM stage_attempts WHERE run_id=? AND server_result_id=?', [runId, serverResultId]);
    state(!used, 'IDEMPOTENCY_CONFLICT');
    state(run.status === 'COMBAT' && attempt.status === 'ACTIVE' && attempt.stage_id === run.current_stage_id);
    const result = { status: cleared ? 'REWARD' : 'FAILED', stageId: attempt.stage_id, attemptId, rewards: [], offers: [], levelUps: [] };
    if (cleared) {
      const stage = await one(db, 'SELECT reward_type FROM stages WHERE id=?', [attempt.stage_id]);
      if (stage.reward_type === 'AUGMENT') {
        await query(db, 'UPDATE run_players SET level=level+1 WHERE run_id=?', [runId]);
        Object.assign(result, await createOffers(db, runId, attemptId));
      } else {
        const rewardId = await insert(db, 'INSERT INTO rewards (run_id,attempt_id,kind) VALUES (?,?,?)', [runId, attemptId, stage.reward_type]);
        result.rewards.push({ rewardId, kind: stage.reward_type, status: 'PENDING' });
      }
    } else {
      await query(db, 'UPDATE runs SET ended_at=UTC_TIMESTAMP(3) WHERE id=?', [runId]);
    }
    result.version = await bump(db, run, result.status);
    await query(db, `UPDATE stage_attempts SET status=?,ended_at=UTC_TIMESTAMP(3),server_result_id=?,result_body=? WHERE id=?`,
      [status, serverResultId, JSON.stringify(result), attemptId]);
    return result;
  });
}

const commitStageClear = args => recordResult(args, true);
const commitStageFailure = args => recordResult(args, false);

export { start, retry, advance, commitStageClear, commitStageFailure };
