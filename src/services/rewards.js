import { randomInt } from 'node:crypto';
import { query, one, insert } from '../db/store.js';
import { runCommand, bump, state } from './commands.js';
import { id, ensure } from '../errors.js';

function pick(rows) {
  state(rows.length > 0, 'NO_ELIGIBLE_PLAYER');
  return rows[randomInt(rows.length)];
}

async function drawItem(db, tier) {
  const weights = await one(db, 'SELECT * FROM loot_weights WHERE tier=?', [tier]);
  state(weights, 'LOOT_UNAVAILABLE');
  const rarities = ['COMMON', 'RARE', 'EPIC', 'LEGENDARY'];
  const weighted = rarities.map(rarity => ({ rarity, weight: weights[rarity.toLowerCase() + '_weight'] }));
  let draw = randomInt(weighted.reduce((sum, entry) => sum + entry.weight, 0));
  const selected = weighted.find(entry => {
    draw -= entry.weight;
    return draw < 0;
  });
  const items = await query(db, 'SELECT id FROM items WHERE rarity=?', [selected.rarity]);
  state(items.length > 0, 'LOOT_UNAVAILABLE');
  return pick(items).id;
}

function claimReward(args) {
  const rewardId = id(args.rewardId);
  return runCommand(args, 'claimReward', [rewardId], async (db, run, actor) => {
    const reward = await one(db, `SELECT r.*, a.stage_id, a.status AS attempt_status, s.tier FROM rewards r
      JOIN stage_attempts a ON a.id=r.attempt_id JOIN stages s ON s.id=a.stage_id
      WHERE r.id=? AND r.run_id=? FOR UPDATE OF r`, [rewardId, run.id]);
    ensure(reward, 404, 'REWARD_NOT_FOUND', '상자를 찾을 수 없습니다.');
    if (reward.status === 'CLAIMED') {
      const item = await one(db, 'SELECT id FROM inventory WHERE source_reward_id=?', [rewardId]);
      return { rewardId, kind: reward.kind, status: 'CLAIMED', recipientId: reward.recipient_id,
        classId: reward.class_id, itemId: reward.item_id, inventoryId: item?.id ?? null, version: reward.claimed_version ?? run.version };
    }
    state(run.status === 'REWARD' && run.current_stage_id === reward.stage_id && reward.attempt_status === 'CLEARED');
    const players = await query(db, 'SELECT id,class_id FROM run_players WHERE run_id=? ORDER BY seat_no FOR UPDATE', [run.id]);
    let recipientId, classId = null, itemId = null, inventoryId = null;
    if (reward.kind === 'CLASS') {
      recipientId = pick(players.filter(p => p.class_id === null)).id;
      const classes = await query(db, 'SELECT id FROM classes');
      classId = pick(classes.filter(c => players.every(p => p.class_id !== c.id))).id;
      await query(db, 'UPDATE run_players SET class_id=? WHERE id=?', [classId, recipientId]);
    } else {
      itemId = await drawItem(db, reward.tier);
      recipientId = pick(players).id;
      inventoryId = await insert(db, 'INSERT INTO inventory (run_id,owner_id,item_id,source_reward_id) VALUES (?,?,?,?)',
        [run.id, recipientId, itemId, rewardId]);
    }
    const version = await bump(db, run);
    await query(db, `UPDATE rewards SET status='CLAIMED',recipient_id=?,class_id=?,item_id=?,opened_by_id=?,
      claimed_version=?,claimed_at=UTC_TIMESTAMP(3) WHERE id=?`, [recipientId, classId, itemId, actor.id, version, rewardId]);
    return { rewardId, kind: reward.kind, status: 'CLAIMED', recipientId, classId, itemId, inventoryId, version };
  });
}

function equip(args) {
  const inventoryId = id(args.inventoryId);
  return runCommand(args, 'equip', [inventoryId], async (db, run, actor) => {
    state(run.status === 'REWARD');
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
