import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beginBoss, resetStage, tick } from '../src/combat.js';
import { activateBarrier, coopState, inputCombo, startCombo, updateCoop } from '../src/coop.js';

function encounter() {
  const players = [1, 2, 3, 4].map(userId => ({
    userId, classId: userId === 1 ? 'tank' : 'mage', socketId: String(userId),
    hp: 100, maxHp: 100, cd: {}, mp: null, totalDamage: 0, deaths: 0,
  }));
  const room = { stage: 5, tick: 0, stages: [], members: new Map(players.map(player => [player.userId, player])) };
  resetStage(room);
  beginBoss(room);
  room.boss.elapsed = 4;
  room.boss.nextAttack = Infinity;
  const events = [];
  return { players, room, events, emit: (type, data) => events.push({ type, ...data }) };
}

test('combo requires gauge, a tank barrier, and four connected heroes inside it', () => {
  const { players, room, emit } = encounter();
  assert.equal(activateBarrier(room, players[1], emit), false);
  assert.equal(activateBarrier(room, players[0], emit), true);
  assert.equal(startCombo(room, 'combo', emit), false);
  room.boss.hp -= Math.ceil(room.boss.maxHp * 0.3);
  players[3].x = 1200;
  assert.equal(startCombo(room, 'combo', emit), false);
  players[3].x = 800;
  players[3].socketId = null;
  assert.equal(startCombo(room, 'combo', emit), false);
  players[3].socketId = 'fourth';
  assert.equal(startCombo(room, 'combo', emit), true);
  assert.equal(coopState(room).gauge, 0);
});

test('wrong keys and combo IDs are rejected and four sequences deal damage exactly once', () => {
  const { players, room, events, emit } = encounter();
  activateBarrier(room, players[0], emit);
  room.boss.hp = 130;
  assert.equal(startCombo(room, 'combo', emit), true);
  const { keys } = coopState(room).combo;
  assert.equal(inputCombo(room, players[0], { comboId: 'old', key: keys[0] }, emit), 'COMBO_INACTIVE');
  assert.equal(inputCombo(room, players[0], { comboId: 'combo', key: keys[1] }, emit), 'COMBO_KEY_INVALID');
  for (const player of players) {
    for (const key of keys) assert.equal(inputCombo(room, player, { comboId: 'combo', key }, emit), null);
  }
  assert.equal(inputCombo(room, players[0], { comboId: 'combo', key: keys[0] }, emit), 'COMBO_INACTIVE');
  assert.equal(room.boss.hp, 0);
  assert.equal(room.stages.length, 1);
  assert.equal(players.reduce((sum, player) => sum + player.totalDamage, 0), 130);
  const resolved = events.filter(event => event.type === 'combo_resolved');
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].damage, 130);
});

test('successful combo damage does not fund another cast', () => {
  const { players, room, emit } = encounter();
  activateBarrier(room, players[0], emit);
  room.boss.hp -= Math.ceil(room.boss.maxHp * 0.3);
  assert.equal(startCombo(room, 'first', emit), true);
  const { keys } = coopState(room).combo;
  for (const player of players) {
    for (const key of keys) assert.equal(inputCombo(room, player, { comboId: 'first', key }, emit), null);
  }
  assert.equal(room.phase, 'combat');
  assert.equal(coopState(room).gauge, 0);
  assert.equal(startCombo(room, 'second', emit), false);
});

test('barrier blocks an attack inside its radius and leaving or timing out cancels the combo', () => {
  const { players, room, events, emit } = encounter();
  room.boss.x = 750;
  room.boss.y = 650;
  players[3].x = 900;
  activateBarrier(room, players[0], emit);
  room.boss.pattern = { kind: 'tail', nextHit: 4.01, end: 4.4 };
  tick(room, 0.05, emit, () => 0.5);
  assert.equal(players[0].hp, 100);
  assert.equal(players[3].hp, 75);
  players[3].x = 800;
  room.boss.hp = 110;
  assert.equal(startCombo(room, 'leaves', emit), true);
  players[3].x = 1200;
  updateCoop(room, emit);
  assert.equal(events.at(-1).reason, 'CONDITIONS_LOST');
  players[3].x = 800;
  assert.equal(startCombo(room, 'timeout', emit), true);
  room.boss.elapsed += 3;
  updateCoop(room, emit);
  assert.equal(events.at(-1).reason, 'TIMEOUT');
  assert.equal(room.boss.hp, 110);
});
