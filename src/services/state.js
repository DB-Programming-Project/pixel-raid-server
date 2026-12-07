import { transaction, query, one } from '../db/store.js';
import { runById, member } from './commands.js';
import { valid } from '../errors.js';
import { readReward, rewardView } from './weapon-drops.js';
import { unitySkill } from './skill-slots.js';

async function publicState(db, run) {
  const players = await query(db, `SELECT id, user_id AS userId, seat_no AS seatNo, class_id AS classId, level, is_ready AS isReady
    FROM run_players WHERE run_id=? ORDER BY seat_no`, [run.id]);
  const stage = await one(db, 'SELECT tier, stage_no AS stageNo FROM stages WHERE id=?', [run.current_stage_id]);
  return { runId: run.id, hostUserId: run.host_user_id, roomCode: run.room_code, status: run.status,
    mode: run.status === 'COMPLETED' && run.current_stage_id === 10 ? 'PRACTICE' : 'CAMPAIGN',
    currentStageId: run.current_stage_id, ...stage, version: run.version,
    players: players.map(p => ({ ...p, isReady: Boolean(p.isReady) })) };
}

function getRun({ userId, runId }) {
  return transaction(async db => {
    const run = await runById(db, runId);
    await member(db, runId, userId);
    return publicState(db, run);
  }, { snapshot: true });
}

// 한 스냅샷에서 방 공용 상태와 요청한 계정의 개인 상태를 함께 읽는다.
function loadPlayerState({ userId, runId }) {
  return transaction(async db => {
    const run = await runById(db, runId);
    const actor = await member(db, runId, userId);
    const room = await publicState(db, run);
    // 연습장 전투는 메모리에서 진행하므로 마지막 보스의 시도·보상을 활성 상태로 돌려주지 않는다.
    const attempt = room.mode === 'PRACTICE' ? null : await one(db, `SELECT id AS attemptId, attempt_no AS attemptNo, status
      FROM stage_attempts WHERE run_id=? AND stage_id=? ORDER BY attempt_no DESC LIMIT 1`, [runId, run.current_stage_id]);
    const inventory = await query(db, `SELECT id,item_id AS itemId, is_equipped AS isEquipped, source_reward_id AS sourceRewardId
      FROM inventory WHERE owner_id=? ORDER BY id`, [actor.id]);
    const skills = await query(db, `SELECT skill_id AS skillId, slot, skill_level AS skillLevel, is_evolved AS isEvolved
      FROM player_skills p JOIN skills s ON s.id=p.skill_id WHERE p.run_player_id=? AND s.kind<>'ult' ORDER BY skill_id`, [actor.id]);
    const chest = await one(db, 'SELECT id FROM rewards WHERE attempt_id=?', [attempt?.attemptId ?? null]);
    const rewards = chest ? [rewardView(await readReward(db, runId, chest.id))] : [];
    const offer = await one(db, 'SELECT id AS offerId,status FROM augment_offers WHERE run_player_id=? AND attempt_id=?',
      [actor.id, attempt?.attemptId ?? null]);
    if (offer) {
      const options = await query(db, `SELECT o.id,o.kind,o.skill_id AS skillId,s.kind AS skillKind,o.option_no AS optionNo,
        o.is_selected AS isSelected FROM augment_options o JOIN skills s ON s.id=o.skill_id WHERE o.offer_id=? AND s.kind<>'ult' ORDER BY o.option_no`, [offer.offerId]);
      offer.options = options.map(o => ({ ...o, isSelected: Boolean(o.isSelected) }));
    }
    return { ...room, attempt: attempt ?? null, rewards, playerId: actor.id,
      inventory: inventory.map(i => ({ ...i, isEquipped: Boolean(i.isEquipped) })),
      skills: skills.map(s => unitySkill({ ...s, isEvolved: Boolean(s.isEvolved) })), offers: offer ? [offer] : [] };
  }, { snapshot: true });
}

function rankings({ page = '1', limit = '20' }) {
  for (const [value, max] of [[page, 1000000], [limit, 100]]) {
    valid(typeof value === 'string' && /^[1-9]\d{0,6}$/.test(value) && Number(value) <= max);
  }
  const offset = (Number(page) - 1) * Number(limit);
  return transaction(async db => {
    const entries = await query(db, `SELECT r.id AS runId,r.status,r.ended_at AS endedAt,
      COALESCE((SELECT MAX(a.cleared_stage_id) FROM stage_attempts a WHERE a.run_id=r.id),0) AS highestClearedStageId
      FROM runs r WHERE r.status IN ('COMPLETED','FAILED') AND r.ended_at IS NOT NULL
      ORDER BY (r.status='COMPLETED') DESC, highestClearedStageId DESC, r.ended_at, r.id LIMIT ? OFFSET ?`, [limit, String(offset)]);
    const row = await one(db, "SELECT COUNT(*) AS total FROM runs WHERE status IN ('COMPLETED','FAILED') AND ended_at IS NOT NULL");
    return { entries: entries.map((entry, i) => ({ rank: offset + i + 1, ...entry })),
      pagination: { page: Number(page), limit: Number(limit), total: Number(row.total) } };
  }, { snapshot: true });
}

export { getRun, loadPlayerState, rankings };
