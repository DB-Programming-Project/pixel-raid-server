import { damageBoss, insideBarrier } from './combat.js';

const barrierRadius = 145;
const barrierDuration = 5;
const comboWindow = 3;
const keys = ['Q', 'W', 'E', 'G'];

function remainingMs(end, now) {
  return Math.max(0, Math.ceil((end - now) * 1000));
}

function gaugeCost(room) {
  return Math.ceil(room.boss.maxHp * 0.3);
}

function gauge(room) {
  return Math.max(0, room.boss.maxHp - room.boss.hp - room.coopDamage - room.coopGaugeSpent);
}

function eligible(room) {
  return room.members.size === 4 && [...room.members.values()].every(player =>
    !player.left && player.socketId && player.hp > 0 && insideBarrier(room, player));
}

export function coopState(room) {
  const now = room.boss.elapsed;
  return {
    gauge: Math.min(100, Math.floor(100 * gauge(room) / gaugeCost(room))),
    barrier: room.barrier ? {
      ...room.barrier, active: true, durationMs: remainingMs(room.barrier.expiresAt, now),
    } : null,
    combo: room.combo ? {
      comboId: room.combo.id, keys, deadlineMs: remainingMs(room.combo.deadline, now),
      players: [...room.combo.progress].map(([userId, count]) => ({ userId, count })),
    } : null,
  };
}

export function activateBarrier(room, player, emit) {
  if (player.classId !== 'tank' || room.phase !== 'combat' || room.barrier) return false;
  room.barrier = { ownerId: player.userId, x: player.x, y: player.y, radius: barrierRadius,
    expiresAt: room.boss.elapsed + barrierDuration };
  emit('barrier_state', coopState(room).barrier);
  return true;
}

function resolve(room, emit, result) {
  const comboId = room.combo.id;
  room.combo = null;
  emit('combo_resolved', { comboId, ...result });
}

export function updateCoop(room, emit) {
  if (!room.barrier && !room.combo) return;
  const owner = room.members.get(room.barrier?.ownerId);
  if (room.barrier && (room.phase !== 'combat' || !owner?.socketId || owner.hp <= 0 ||
      room.boss.elapsed >= room.barrier.expiresAt)) {
    const { ownerId } = room.barrier;
    room.barrier = null;
    emit('barrier_state', { active: false, ownerId });
  }
  if (!room.combo) return;
  if (room.boss.elapsed >= room.combo.deadline) {
    resolve(room, emit, { success: false, reason: 'TIMEOUT' });
  } else if (room.phase !== 'combat' || !eligible(room)) {
    resolve(room, emit, { success: false, reason: 'CONDITIONS_LOST' });
  }
}

export function startCombo(room, comboId, emit) {
  updateCoop(room, emit);
  if (room.phase !== 'combat' || room.boss.elapsed < 3.5 || room.combo ||
      !eligible(room) || gauge(room) < gaugeCost(room)) return false;
  room.coopGaugeSpent += gaugeCost(room);
  room.combo = { id: comboId, deadline: Math.min(room.barrier.expiresAt, room.boss.elapsed + comboWindow),
    progress: new Map([...room.members.keys()].map(userId => [userId, 0])) };
  emit('combo_started', coopState(room).combo);
  return true;
}

export function inputCombo(room, player, { comboId, key }, emit) {
  updateCoop(room, emit);
  const combo = room.combo;
  if (!combo || combo.id !== comboId) return 'COMBO_INACTIVE';
  const progress = combo.progress.get(player.userId);
  if (progress === undefined || progress >= keys.length || keys[progress] !== key) return 'COMBO_KEY_INVALID';
  combo.progress.set(player.userId, progress + 1);
  emit('combo_progress', coopState(room).combo);
  if ([...combo.progress.values()].every(count => count === keys.length)) {
    const { x, y, hp } = room.boss;
    // Deal fixed server damage without applying one player's equipment or buffs.
    const strike = { userId: player.userId, x, y, hp: 0, totalDamage: 0, buffs: {} };
    damageBoss(room, strike, null, { damage: Math.ceil(room.boss.maxHp * 0.35), range: 0 }, emit);
    const damage = hp - room.boss.hp;
    room.coopDamage += damage;
    const share = Math.floor(damage / room.members.size);
    let remainder = damage % room.members.size;
    for (const member of room.members.values()) {
      member.totalDamage += share + (remainder > 0 ? 1 : 0);
      remainder--;
    }
    resolve(room, emit, { success: true, targetX: x, targetY: y, damage });
  }
  return null;
}
