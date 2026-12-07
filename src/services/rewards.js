import { randomInt } from 'node:crypto';
import { query, one } from '../db/store.js';
import { runCommand, bump, state } from './commands.js';
import { id, ensure } from '../errors.js';
import { openWeapon, readReward, rewardView } from './weapon-drops.js';

function pick(rows) {
  state(rows.length > 0, 'NO_ELIGIBLE_PLAYER');
  return rows[randomInt(rows.length)];
}

function claimReward(args) {
  const rewardId = id(args.rewardId);
  return runCommand(args, 'claimReward', [rewardId], async (db, run, actor) => {
    const reward = await readReward(db, run.id, rewardId);
    const view = rewardView(reward);
    if (view.status !== 'PENDING') return { ...view, version: reward.claimed_version ?? reward.drop_open_version ?? run.version };
    state(run.status === 'REWARD' && run.current_stage_id === reward.stage_id && reward.attempt_status === 'CLEARED');
    if (reward.kind === 'ITEM') {
      const interaction = args.interaction ?? await args.getInteraction?.({ runId: run.id, actorId: actor.user_id, rewardId, attemptId: reward.attempt_id });
      return openWeapon(db, run, actor, reward, interaction);
    }
    const players = await query(db, 'SELECT id,class_id FROM run_players WHERE run_id=? ORDER BY seat_no FOR UPDATE', [run.id]);
    const recipientId = pick(players.filter(p => p.class_id === null)).id;
    const classes = await query(db, 'SELECT id FROM classes');
    const classId = pick(classes.filter(c => players.every(p => p.class_id !== c.id))).id;
    await query(db, 'UPDATE run_players SET class_id=? WHERE id=?', [classId, recipientId]);
    const version = await bump(db, run);
    await query(db, `UPDATE rewards SET status='CLAIMED',recipient_id=?,class_id=?,opened_by_id=?,
      claimed_version=?,claimed_at=UTC_TIMESTAMP(3) WHERE id=?`, [recipientId, classId, actor.id, version, rewardId]);
    return { ...view, status: 'CLAIMED', recipientId, classId, version };
  });
}

function equip(args) {
  const inventoryId = id(args.inventoryId);
  return runCommand(args, 'equip', [inventoryId], async (db, run, actor) => {
    state(['COMBAT', 'REWARD'].includes(run.status));
    const item = await one(db, `SELECT i.owner_id, i.is_equipped, m.class_id FROM inventory i
      JOIN items m ON m.id=i.item_id WHERE i.run_id=? AND i.id=?`, [run.id, inventoryId]);
    ensure(item, 404, 'INVENTORY_NOT_FOUND', '장비를 찾을 수 없습니다.');
    ensure(item.owner_id === actor.id, 403, 'NOT_OWNER', '본인 소유 장비만 장착할 수 있습니다.');
    state(actor.class_id === item.class_id, 'CLASS_MISMATCH');
    if (item.is_equipped) return { inventoryId, isEquipped: true, version: run.version };
    await query(db, 'UPDATE inventory SET is_equipped=0 WHERE owner_id=? AND is_equipped=1', [actor.id]);
    await query(db, 'UPDATE inventory SET is_equipped=1 WHERE id=?', [inventoryId]);
    return { inventoryId, isEquipped: true, version: await bump(db, run) };
  });
}

export { claimReward, equip };
