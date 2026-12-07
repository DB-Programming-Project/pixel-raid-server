import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beginBoss, beginPractice, castBossSkill, damageBoss, damageEnemy, startCombo, tick } from '../src/combat.js';
import { augmentOptions, classes } from '../src/skills.js';
import { queueUnitySkill, skillTimings } from '../src/unity-skills.js';

test('weapon lifesteal heals only missing HP and sends the actual healing amount', () => {
  const room = { stage: 1 };
  beginBoss(room);
  room.boss.elapsed = 4;
  const player = {
    userId: 1, x: 920, y: 480, hp: 95, maxHp: 100, totalDamage: 0,
    weapon: { vamp: 10 }, buffs: {},
  };
  const events = [];
  const emit = (name, event) => events.push([name, event]);
  const aim = { x: room.boss.x, y: room.boss.y };
  assert.equal(damageBoss(room, player, aim, { damage: 100, range: 200 }, emit, () => 0.5), true);
  assert.equal(player.hp, 100);
  assert.deepEqual(events.map(([name, event]) => [name, event.target, event.amount, event.heal]), [
    ['fx:hit', 'boss', 100, false],
    ['fx:hit', 1, 5, true],
  ]);
});

function encounter() {
  const player = { userId: 1, socketId: 'player', x: 640, y: 455, hp: 100, maxHp: 100, mp: null,
    totalDamage: 0, deaths: 0, buffs: {}, cd: {}, attackCd: 0 };
  const room = { stage: 1, tick: 0, phaseTime: 0, stages: [], members: new Map([[player.userId, player]]) };
  beginBoss(room);
  Object.assign(room.boss, { x: 800, y: 380 });
  player.x = 800;
  room.boss.elapsed = 4;
  room.boss.nextAttack = Infinity;
  const events = [];
  const emit = (type, payload) => events.push({ type, ...payload });
  const advance = seconds => {
    for (let step = 0; step < Math.round(seconds * 20); step++) tick(room, 0.05, emit, () => 0.5);
  };
  const cast = (spec, aim = { x: 800, y: 380 }) => castBossSkill(room, player, aim, spec, 1, emit, () => 0.5);
  return { player, room, events, advance, cast, emit };
}

test('fireball burn can finish the stage exactly once after its caster dies', () => {
  const { player, room, events, advance, cast } = encounter();
  room.boss.hp = 80;
  player.weapon = { vamp: 50 };
  cast(classes.mage[0]);
  assert.equal(room.boss.hp, 7);
  player.hp = 0;
  advance(3.1);
  assert.equal(player.hp, 0);
  assert.equal(room.boss.hp, 0);
  assert.equal(room.phase, 'cleared');
  assert.equal(room.skillHits.length, 0);
  assert.equal(room.stages.length, 1);
  assert.equal(events.filter(event => event.type === 'boss:dead').length, 1);
});

test('chain lightning schedules two follow-up hits only after the first hit lands', () => {
  const { room, events, advance, cast } = encounter();
  cast(classes.mage[1], { x: 1300, y: 900 });
  assert.equal(room.skillHits.length, 0);
  cast(classes.mage[1]);
  assert.equal(room.boss.hp, room.boss.maxHp - 42);
  advance(0.5);
  const hits = events.filter(event => event.type === 'fx:hit');
  assert.deepEqual(hits.map(hit => hit.amount), [42, 42, 42]);
});

test('spin checks proximity on each hit', () => {
  const { player, room, events, advance, cast } = encounter();
  cast(classes.swordsman[0]);
  player.x = 1450;
  advance(0.8);
  assert.equal(events.filter(event => event.type === 'fx:hit').length, 1);
  assert.equal(room.skillHits.length, 0);
});

test('shield bash dashes before striking, cancels the attack and briefly stuns', () => {
  const { player, room, events, advance, cast } = encounter();
  player.y = 620;
  room.boss.pattern = { kind: 'strike', nextHit: 4.1, end: 4.5 };
  room.boss.nextAttack = 4.1;
  cast(classes.tank[1]);
  assert.equal(player.y, 460);
  assert.equal(room.boss.hp, room.boss.maxHp - 115);
  assert.equal(room.boss.pattern, null);
  assert.equal(room.boss.stunUntil, 5.5);
  assert.ok(events.some(event => event.type === 'boss:stunned'));
  advance(1.4);
  assert.equal(player.hp, 100);
  assert.equal(room.boss.pattern, null);
  advance(0.2);
  assert.ok(room.boss.pattern);
});

test('berserker mode boosts attack and movement until the buff expires', () => {
  const { player, room, advance, cast } = encounter();
  cast(classes.tank[2]);
  player.target = { x: 1000, y: 455 };
  advance(0.1);
  assert.equal(player.x, 842);
  cast(classes.tank[0]);
  assert.equal(room.boss.hp, room.boss.maxHp - 153);
  advance(8);
  assert.equal(player.buffs.zerk, 0);
});

test('slime attacks use the announced ground target and the lord alternates attack and acid', () => {
  const { player, room, events, advance } = encounter();
  room.stage = 20;
  beginBoss(room);
  Object.assign(room.boss, { x: 800, y: 380 });
  player.x = 800;
  room.boss.elapsed = 4;
  room.boss.nextAttack = 4;
  advance(0.05);
  const first = events.find(event => event.type === 'boss:attack');
  assert.equal(first.kind, 'slimeSlam');
  assert.deepEqual([first.x, first.y], [player.x, player.y]);
  player.x += 200;
  advance(1.3);
  assert.equal(player.hp, 100);
  room.boss.nextAttack = room.boss.elapsed;
  advance(0.05);
  assert.equal(events.filter(event => event.type === 'boss:attack').at(-1).kind, 'slimeAcid');
});

test('four classes unlock the damage gauge and a manual combo consumes it once', () => {
  const { room, events, advance, player, emit } = encounter();
  room.stage = 10;
  room.boss.elapsed = 0;
  player.classId = 'swordsman';
  const addMember = (userId, classId) => {
    room.members.set(userId, { ...player, userId, classId, socketId: 'member-' + userId, buffs: {}, cd: {} });
  };
  addMember(2, 'tank');
  addMember(3, 'mage');
  Object.assign(room.boss, { hp: 5000, maxHp: 5000 });
  const hit = damage => damageBoss(room, player, null, { damage, range: 100 }, emit, () => 0.5);
  hit(100);
  assert.equal(room.comboGauge, undefined);
  addMember(4, 'archer');
  assert.equal(startCombo(room, player, 'combo-1', emit), 'GAUGE');
  hit(2500);
  assert.equal(room.comboGauge, 100);
  advance(0.5);
  assert.equal(events.some(event => event.type === 'combo_started'), false);
  assert.equal(startCombo(room, player, 'combo-1', emit), null);
  assert.equal(startCombo(room, player, 'combo-2', emit), 'INVALID_STATE');
  assert.equal(room.comboGauge, 0);
  advance(3.35);
  assert.equal(room.boss.hp, 1500);
  assert.equal(room.comboGauge, 0);
  assert.equal(events.filter(event => event.type === 'combo_resolved' && event.success).length, 1);
});

test('random augments offer three choices and include an evolution when available', () => {
  const mage = { classId: 'mage', skills: [{ skillId: 204, slot: 'Q', skillLevel: 1 }] };
  const cards = augmentOptions(mage, () => 0);
  assert.equal(cards.length, 3);
  assert.equal(cards.at(-1).kind, 'EVOLVE');
  assert.equal(cards.at(-1).skillId, 204);
  assert.equal(cards.at(-1).skillLevel, 1);
  assert.ok(cards.slice(0, 2).every(card => card.kind === 'LEARN' && card.slots.join(',') === 'E,C'));
  mage.skills.push({ skillId: 201, slot: 'E', isEvolved: true }, { skillId: 202, slot: 'C', isEvolved: true });
  assert.deepEqual(augmentOptions(mage, () => 0).map(card => card.kind), ['EVOLVE']);
  mage.skills[0].isEvolved = true;
  assert.deepEqual(augmentOptions(mage), []);
});

test('Unity bleed applies nine half-damage ticks over 4.5 seconds', () => {
  const { player, room, events, advance, emit } = encounter();
  const bleed = classes.swordsman.find(skill => skill.id === 103);
  assert.ok(queueUnitySkill(room, player, room.boss, bleed, { isEvolved: false }, emit));
  advance(0.25);
  const dots = room.skillHits.filter(hit => hit.dotEnemy);
  assert.equal(dots.length, 9);
  assert.equal(dots[1].at - dots[0].at, 0.5);
  assert.ok(Math.abs(dots.at(-1).at - dots[0].at - 4) < 1e-9);
  advance(4.55);
  assert.equal(events.filter(event => event.type === 'fx:hit' && event.amount === 3.5).length, 9);
});

test('rage powers basic attacks immediately and glacial prison sets up shatter', () => {
  const rage = encounter();
  const rageSkill = classes.tank.find(skill => skill.id === 307);
  assert.ok(queueUnitySkill(rage.room, rage.player, rage.room.boss, rageSkill, { isEvolved: false }, rage.emit));
  assert.equal(rage.player.power, 1.4);
  assert.equal(rage.player.buffs.power, 6);
  const hp = rage.room.boss.hp;
  assert.ok(damageBoss(rage.room, rage.player, null, { damage: 10, range: 100, basic: true }, rage.emit));
  assert.equal(rage.room.boss.hp, hp - 14);
  assert.ok(queueUnitySkill(rage.room, rage.player, rage.room.boss, rageSkill, { isEvolved: true }, rage.emit));
  assert.equal(rage.player.power, 1.5);
  assert.equal(rage.player.buffs.power, 8);

  const ice = encounter();
  const iceSkill = classes.mage.find(skill => skill.id === 204);
  const initialHp = ice.room.boss.hp;
  assert.ok(queueUnitySkill(ice.room, ice.player, ice.room.boss, iceSkill, { isEvolved: true }, ice.emit));
  ice.advance(0.4);
  assert.ok(ice.room.boss.stunUntil - ice.room.boss.elapsed > 1.29);
  const beforeShatter = ice.room.boss.hp;
  assert.ok(beforeShatter < initialHp);
  ice.advance(1.25);
  assert.equal(ice.room.boss.hp, beforeShatter - 70);
});

test('a downed weapon recipient revives as the reward chest appears', () => {
  const { room, events, advance, player, emit } = encounter();
  room.stage = 5;
  const archer = { ...player, userId: 2, classId: 'archer', hp: 0, buffs: {}, cd: {} };
  room.members.set(archer.userId, archer);
  room.boss.hp = 1;
  assert.equal(damageBoss(room, player, null, { damage: 10, range: 100 }, emit), true);
  assert.equal(archer.hp, 0);
  advance(1.5);
  assert.equal(room.phase, 'loot');
  assert.equal(archer.hp, 50);
  assert.equal(player.hp, 100);
  assert.deepEqual(events.filter(event => ['player:revived', 'chest:spawn'].includes(event.type)), [
    { type: 'player:revived', userId: archer.userId, hp: 50 },
    { type: 'chest:spawn', ...room.chest },
  ]);
});

test('the second boss tier opens an augment window without spawning a standard chest', () => {
  const { room, events, advance, player, emit } = encounter();
  room.stage = 20;
  beginBoss(room);
  Object.assign(room.boss, { x: 800, y: 380, elapsed: 4 });
  room.boss.hp = 1;
  assert.equal(damageBoss(room, player, null, { damage: 10, range: 100 }, emit), true);
  advance(1.5);
  assert.equal(room.phase, 'loot');
  assert.equal(events.some(event => event.type === 'chest:spawn'), false);
});

test('the third-tier golem lord uses both rock patterns', () => {
  const { player, room, events, advance } = encounter();
  room.stage = 30;
  beginBoss(room);
  assert.equal(room.boss.maxHp, 1750);
  Object.assign(room.boss, { x: 800, y: 380 });
  player.x = 800;
  room.boss.elapsed = 4;
  room.boss.nextAttack = 4;
  advance(0.05);
  const first = events.find(event => event.type === 'boss:attack');
  assert.equal(first.kind, 'golemQuake');
  player.x += 200;
  advance(1.6);
  assert.equal(player.hp, 100);
  room.boss.nextAttack = room.boss.elapsed;
  advance(0.05);
  assert.equal(events.filter(event => event.type === 'boss:attack').at(-1).kind, 'golemRockfall');
});

test('ice spear slows movement on a hit and poison arrow ticks six times', () => {
  const { room, player, events, advance, cast } = encounter();
  room.stage = 21;
  beginBoss(room);
  Object.assign(room.boss, { x: 800, y: 380 });
  player.x = 800;
  room.boss.elapsed = 4;
  room.boss.nextAttack = Infinity;
  player.y = 680;
  cast(classes.mage.find(skill => skill.id === 204));
  assert.equal(room.boss.slowUntil, 6);
  advance(1);
  assert.equal(room.boss.y, 420);
  cast(classes.archer.find(skill => skill.id === 406), room.boss);
  advance(6.1);
  assert.deepEqual(events.filter(event => event.type === 'fx:hit').map(event => event.amount),
    [85, 55, 9, 9, 9, 9, 9, 9]);
});

test('wolf king pounces at the announced point and howls without damaging nearby players', () => {
  const { player, room, events, advance } = encounter();
  room.stage = 40;
  beginBoss(room);
  assert.equal(room.boss.maxHp, 2050);
  Object.assign(room.boss, { x: 800, y: 380 });
  player.x = 800;
  room.boss.elapsed = 4;
  room.boss.nextAttack = 4;
  player.y = 560;
  advance(0.05);
  const pounce = events.find(event => event.type === 'boss:attack');
  assert.equal(pounce.kind, 'wolfPounce');
  player.x += 160;
  advance(0.75);
  assert.deepEqual([room.boss.x, room.boss.y], [pounce.x, pounce.y]);
  assert.equal(player.hp, 100);
  assert.equal(events.filter(event => event.type === 'boss:dash').length, 1);
  advance(0.35);
  room.boss.nextAttack = room.boss.elapsed;
  advance(1.05);
  assert.equal(events.filter(event => event.type === 'boss:attack').at(-1).kind, 'wolfHowl');
  assert.ok(player.buffs.slow > 0);
  assert.equal(player.hp, 100);
});

test('dash slash grants brief protection during the dash', () => {
  const { player, room, events, advance, cast } = encounter();
  player.y = 610;
  room.boss.pattern = { kind: 'tail', nextHit: 4.05, end: 4.8 };
  cast(classes.swordsman.find(skill => skill.id === 101));
  assert.equal(player.y, 430);
  assert.equal(room.boss.hp, room.boss.maxHp - 120);
  advance(0.15);
  assert.equal(player.hp, 100);
  advance(0.35);
  assert.equal(player.hp, 75);
  assert.equal(events.filter(event => event.type === 'player:dash').length, 1);
});

test('blood thirst heals one quarter of actual damage for six seconds', () => {
  const { player, room, emit, advance, cast } = encounter();
  player.hp = 60;
  cast(classes.tank.find(skill => skill.id === 306));
  damageBoss(room, player, null, { damage: 80, range: 100 }, emit);
  assert.equal(player.hp, 80);
  advance(6.1);
  room.boss.hp = 20;
  damageBoss(room, player, null, { damage: 80, range: 100 }, emit);
  assert.equal(player.hp, 80);
});

test('dark orb takes time to travel and can miss a target that moves aside', () => {
  const { player, room, advance, cast } = encounter();
  player.y = 680;
  cast(classes.mage.find(skill => skill.id === 203));
  assert.equal(room.boss.hp, room.boss.maxHp);
  advance(0.4);
  assert.equal(room.boss.hp, room.boss.maxHp);
  room.boss.x += 200;
  advance(1.6);
  assert.equal(room.boss.hp, room.boss.maxHp);
  assert.equal(room.projectiles.length, 0);
});

test('sword wave hits a stationary target as it crosses the hit radius', () => {
  const { player, room, advance, cast } = encounter();
  player.y = 600;
  cast(classes.swordsman.find(skill => skill.id === 107));
  assert.equal(room.boss.hp, room.boss.maxHp);
  advance(0.4);
  assert.equal(room.boss.hp, room.boss.maxHp - 65);
  assert.equal(room.projectiles.length, 0);
});

test('multishot fires five spread arrows but applies damage only for actual hits', () => {
  const { player, room, events, advance, cast } = encounter();
  player.y = 720;
  cast(classes.archer.find(skill => skill.id === 407));
  const arrows = events.filter(event => event.type === 'fx:projectile');
  assert.equal(arrows.length, 5);
  assert.equal(new Set(arrows.map(arrow => arrow.angle)).size, 5);
  advance(0.55);
  assert.equal(room.boss.hp, room.boss.maxHp - 23);
  assert.equal(room.projectiles.length, 0);
});

test('bomb arrow explodes at its destination and hits once within its radius', () => {
  const { room, events, advance, cast } = encounter();
  cast(classes.archer.find(skill => skill.id === 408), { x: 870, y: 380 });
  advance(0.3);
  const explosions = events.filter(event => event.type === 'fx:explosion');
  assert.equal(explosions.length, 1);
  assert.equal(explosions[0].x, 870);
  assert.equal(room.boss.hp, room.boss.maxHp - 155);
});


test('skeleton actions lock their landing point and the telegraph governs damage', () => {
  const { player, room, advance, events } = encounter();
  room.unityCombat = true;
  beginBoss(room);
  Object.assign(room.boss, { elapsed: 3.5, nextSkills: [Infinity] });
  Object.assign(player, { x: room.boss.x + 48, y: room.boss.y });
  advance(0.05);
  const attack = events.find(event => event.type === 'monster:action');
  assert.equal(attack.enemyId, 'boss');
  assert.ok(room.boss.lockUntil > room.boss.elapsed + 2);
  assert.deepEqual(attack.act, { sk: 0, basic: true, t: 0, d: 3, ux: 1, uy: 0,
    tx: player.x, ty: player.y, fs: 1 });
  assert.equal(attack.tele.pts[0].x, attack.act.tx);
  advance(0.5);
  assert.equal(player.hp, 100);
  advance(0.1);
  assert.equal(player.hp, 94);
  assert.equal(events.filter(event => event.type === 'fx:hit' && event.target === player.userId).length, 1);
});

test('skeleton priest summons limited minions with independent identities', () => {
  const { player, room, advance, events } = encounter();
  room.unityCombat = true;
  room.stage = 7;
  beginBoss(room);
  Object.assign(room.boss, { elapsed: 5, nextBasic: Infinity });
  Object.assign(player, { x: room.boss.x + 60, y: room.boss.y });
  advance(1.55);
  const summon = events.find(event => event.type === 'boss:summon');
  assert.equal(summon.ids.length, 5);
  assert.equal(new Set(summon.ids).size, 5);
  assert.deepEqual(room.adds.map(add => [add.monsterId, add.mini, add.hp]), [[1, true, 80], [2, true, 80], [3, true, 80], [4, true, 80], [5, true, 80]]);
  advance(8);
  assert.equal(room.adds.length, 5);
});

test('Unity skill timings cover baked base and evolution IDs and use the selected hit frame', () => {
  assert.equal(Object.keys(skillTimings).length, 40);
  const { player, room, advance, emit } = encounter();
  const fireball = classes.mage.find(skill => skill.id === 201);
  const there = { x: room.boss.x, y: room.boss.y };
  room.boss.hp = 500;
  assert.equal(queueUnitySkill(room, player, there, fireball, { skillLevel: 1, isEvolved: true }, emit), true);
  const first = skillTimings[201][1].hits[0];
  advance(first - 0.1);
  assert.equal(room.boss.hp, 500);
  advance(0.15);
  assert.ok(room.boss.hp < 500);
});


test('practice waves contain four distinct enemies and refill without recording rewards or clears', () => {
  const { room, player, emit, events } = encounter();
  room.mode = 'PRACTICE';
  room.unityCombat = true;
  beginPractice(room, () => 0.5);
  const first = [room.boss, ...room.adds];
  assert.equal(new Set(first.map(enemy => enemy.monsterId)).size, 4);
  assert.ok(first.every(enemy => enemy.hp === 400 && enemy.damageScale === 0.4));
  const attack = { damage: 1000, range: Infinity };
  for (const enemy of first) damageEnemy(room, enemy, player, null, attack, emit, () => 0.5);
  assert.equal(room.phase, 'practice-rest');
  assert.equal(room.stages.length, 0);
  assert.equal(events.some(event => event.type === 'chest:spawn' || event.type === 'boss:dead'), false);
  const step = () => tick(room, 0.05, emit, () => 0.25);
  for (let i = 0; i < 29; i++) step();
  assert.deepEqual([room.boss, ...room.adds].map(e => e.id), first.map(e => e.id));
  step();
  assert.ok([room.boss, ...room.adds].every(enemy => enemy.hp === 400 && !first.some(old => old.id === enemy.id)));
});
