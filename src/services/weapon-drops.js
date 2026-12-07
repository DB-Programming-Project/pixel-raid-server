import { randomInt } from 'node:crypto';
import { one, query, insert } from '../db/store.js';
import { ensure, id } from '../errors.js';
import { bump, runCommand, state } from './commands.js';

export function rollRarity() {
  const roll = randomInt(100);
  if (roll < 55) return 'COMMON';
  if (roll < 85) return 'RARE';
  if (roll < 97) return 'EPIC';
  return 'LEGENDARY';
}

// 조회와 재접속에도 같은 상태를 반환한다. 이전 버전의 지급 완료 기록도 읽을 수 있다.
export async function readReward(db, runId, rewardId) {
  const row = await one(db, `SELECT r.*, a.stage_id, a.status AS attempt_status,
      i.class_id AS weapon_class_id, v.id AS inventory_id
    FROM rewards r JOIN stage_attempts a ON a.id=r.attempt_id
    LEFT JOIN items i ON i.id=COALESCE(r.item_id,r.ground_item_id)
    LEFT JOIN inventory v ON v.source_reward_id=r.id WHERE r.id=? AND r.run_id=?`, [rewardId, runId]);
  ensure(row, 404, 'REWARD_NOT_FOUND', '상자를 찾을 수 없습니다.');
  return row;
}

export function rewardView(row) {
  let status = row.status;
  if (status === 'PENDING' && row.drop_open_version) status = row.ground_item_id ? 'DROPPED' : 'SKIPPED';
  return { rewardId: row.id, kind: row.kind, status, recipientId: row.recipient_id,
    classId: row.class_id, itemId: row.item_id ?? row.ground_item_id, inventoryId: row.inventory_id,
    rarity: row.drop_rarity, weaponClassId: row.weapon_class_id };
}

function requireProximity(reward, interaction, radius) {
  state(interaction?.attemptId === reward.attempt_id, 'POSITION_REQUIRED');
  const distance = interaction.distancePx;
  state(Number.isFinite(distance) && distance >= 0 && distance <= radius, 'OUT_OF_RANGE');
}

export async function openWeapon(db, run, actor, reward, interaction) {
  requireProximity(reward, interaction, 60);
  const classes = await query(db, 'SELECT DISTINCT class_id FROM run_players WHERE run_id=? AND class_id IS NOT NULL', [run.id]);
  const rarity = reward.drop_rarity ?? rollRarity(); // 구 버전에서 생성된 대기 상자의 호환 처리.
  let itemId = null;
  if (classes.length) {
    const classId = classes[randomInt(classes.length)].class_id;
    const items = await query(db, 'SELECT id FROM items WHERE class_id=? AND rarity=?', [classId, rarity]);
    state(items.length, 'LOOT_UNAVAILABLE');
    itemId = items[randomInt(items.length)].id;
  }
  const version = await bump(db, run);
  await query(db, 'UPDATE rewards SET drop_rarity=?,ground_item_id=?,drop_opened_by=?,drop_open_version=? WHERE id=?',
    [rarity, itemId, actor.id, version, reward.id]);
  return { ...rewardView(await readReward(db, run.id, reward.id)), version };
}

// B의 loot:pickup 처리기가 보내는 인증된 사용자·시도·서버 거리만 받는다.
export function pickupWeapon(args) {
  const rewardId = id(args.rewardId);
  const attemptId = id(args.interaction?.attemptId);
  return runCommand(args, 'pickupWeapon', [rewardId, attemptId], async (db, run, actor) => {
    const reward = await readReward(db, run.id, rewardId);
    state(reward.kind === 'ITEM' && reward.attempt_id === attemptId);
    const view = rewardView(reward);
    if (view.status === 'CLAIMED') {
      ensure(actor.id === view.recipientId, 403, 'NOT_OWNER', '이미 다른 참가자가 습득했습니다.');
      return { ...view, version: reward.claimed_version ?? run.version };
    }
    state(view.status === 'DROPPED' && run.status === 'REWARD' && run.current_stage_id === reward.stage_id);
    state(actor.class_id === view.weaponClassId, 'CLASS_MISMATCH');
    requireProximity(reward, args.interaction, 50);
    const inventoryId = await insert(db, 'INSERT INTO inventory (run_id,owner_id,item_id,source_reward_id) VALUES (?,?,?,?)',
      [run.id, actor.id, view.itemId, rewardId]);
    const version = await bump(db, run);
    await query(db, `UPDATE rewards SET status='CLAIMED',recipient_id=?,item_id=ground_item_id,opened_by_id=drop_opened_by,
      claimed_version=?,claimed_at=UTC_TIMESTAMP(3) WHERE id=?`, [actor.id, version, rewardId]);
    return { ...view, status: 'CLAIMED', inventoryId, recipientId: actor.id, version };
  });
}
