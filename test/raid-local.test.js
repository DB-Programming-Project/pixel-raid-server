import assert from 'node:assert/strict';
import { clampPosition, distance } from '../src/combat.js';
import { test } from 'node:test';
import { createRaid } from '../src/raid.js';
import { createMemoryStorage } from '../src/storage.js';

function makeParty(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const sockets = new Map();
  let onConnection;
  const send = (id, name, payload) => {
    for (const socket of sockets.values()) {
      if (socket.id === id || socket.rooms.has(id)) socket.events.set(name, payload);
    }
  };
  const io = {
    sockets: { sockets },
    on: (_, handler) => { onConnection = handler; },
    to: id => ({ emit: (name, payload) => send(id, name, payload) }),
    in: id => ({ socketsLeave: () => sockets.forEach(socket => socket.rooms.delete(id)) }),
  };
  const storage = createMemoryStorage();
  const raid = createRaid(io, storage, { random: () => 0.5 });
  t.after(() => raid.stop());
  function connect(userId) {
    const callbacks = new Map();
    const socket = {
      id: 'socket-' + userId,
      data: { user: { userId, nickname: 'Tester ' + userId }, tokenFingerprint: 'token-' + userId },
      rooms: new Set(),
      events: new Map(),
      on: (name, fn) => callbacks.set(name, fn),
      emit: (name, payload) => socket.events.set(name, payload),
      join: roomId => socket.rooms.add(roomId),
      leave: roomId => socket.rooms.delete(roomId),
      disconnect: async () => {
        await callbacks.get('disconnect')();
        sockets.delete(socket.id);
      },
      request: (name, payload) => new Promise(resolve => callbacks.get(name)(payload, resolve)),
      input: (name, payload) => callbacks.get(name)(payload),
    };
    sockets.set(socket.id, socket);
    onConnection(socket);
    return socket;
  }
  async function start() {
    const result = await raid.create({ userId: 1, nickname: 'Tester 1' });
    const roomId = result.data.roomId;
    const party = [1, 2, 3, 4].map(connect);
    for (const socket of party) {
      assert.equal((await socket.request('room:join', { roomId })).ok, true);
      assert.equal((await socket.request('lobby:ready', { ready: true })).ok, true);
    }
    assert.equal((await party[0].request('game:start')).ok, true);
    return { roomId, party, host: party[0] };
  }
  return { storage, raid, start, connect, step: () => t.mock.timers.tick(50) };
}

function exposed(tele, player) {
  if (!tele) return false;
  if (tele.shape === 'circle') return distance(player, tele) <= tele.r + 25;
  if (tele.shape === 'circles') return tele.pts.some(point => distance(player, point) <= point.r + 25);
  if (tele.shape !== 'lines') return false;
  const angle = tele.angles[0], dx = player.x - tele.x, dy = player.y - tele.y;
  const along = dx * Math.cos(angle) + dy * Math.sin(angle);
  return along >= -25 && along <= tele.len + 25 && Math.abs(dx * Math.sin(angle) - dy * Math.cos(angle)) <= tele.width / 2 + 25;
}

function combatTarget(player, enemy, index) {
  if (exposed(enemy.tele, player)) {
    const paths = [[-120,0],[120,0],[0,-120],[0,120]].map(([x,y]) => clampPosition(player.x + x, player.y + y));
    return paths.filter(pos => !exposed(enemy.tele, pos)).sort((a,b) => distance(a, enemy) - distance(b, enemy))[0] ?? player;
  }
  const ranged = player.classId === 'mage' || player.classId === 'archer';
  return clampPosition(enemy.x + (index % 2 ? -1 : 1) * (ranged ? 165 : 31), enemy.y);
}

test('online rooms expose unique four-character codes and accept them case-insensitively', async t => {
  const { raid, storage, connect } = makeParty(t);
  let finishCreate;
  storage.createRoom = () => new Promise(resolve => { finishCreate = resolve; });
  const pending = raid.create({ userId: 1, nickname: 'First' });
  storage.createRoom = async () => {};
  const second = await raid.create({ userId: 2, nickname: 'Second' }, 'Custom title');
  finishCreate();
  const first = await pending;
  for (const entry of [first, second]) {
    assert.match(entry.data.roomCode, /^[A-Z0-9]{4}$/);
    assert.match(entry.data.roomCode, /[A-Z]/);
    assert.match(entry.data.roomCode, /[0-9]/);
  }
  assert.notEqual(first.data.roomCode, second.data.roomCode);
  assert.equal(raid.list().find(room => room.roomId === first.data.roomId).title, first.data.roomCode);
  assert.equal(raid.list().find(room => room.roomId === second.data.roomId).title, 'Custom title');
  const host = connect(1);
  const guest = connect(3);
  assert.equal((await host.request('room:join', { roomId: first.data.roomId })).ok, true);
  assert.deepEqual((await guest.request('room:join', { roomCode: ' ' + first.data.roomCode.toLowerCase() + ' ' })).data, first.data);
  assert.equal(host.events.get('room:state').members.length, 2);
  await guest.request('room:leave', {});
  await host.request('room:leave', {});
  assert.equal((await guest.request('room:join', { roomCode: first.data.roomCode })).error.code, 'NOT_FOUND');
});

test('local raid rules support four players from 1-1 through 1-10 and into practice', async t => {
  const { start, step, storage, raid, connect } = makeParty(t);
  const { party, roomId } = await start();
  let host = party[0];
  assert.equal((await party[1].request('chat', { message: '  hello raid  ' })).ok, true);
  assert.equal(host.events.get('chat').message, 'hello raid');
  assert.equal((await party[1].request('chat', { message: 'too fast' })).error.code, 'RATE_LIMIT');
  for (let stage = 1; stage <= 10; stage++) {
    const startEvent = host.events.get('stage:start');
    assert.equal(startEvent.stage, stage);
    const { attemptId } = startEvent;
    let seq = 0;
    assert.equal(startEvent.spawnIn, 0);
    if (stage === 1) {
      step();
      const spawn = host.events.get('game:snapshot');
      assert.deepEqual(spawn.players.map(({x,y}) => [x,y]), [[250,260],[250,340],[250,420],[250,500]]);
      assert.ok(distance(spawn.boss, { x: 920, y: 410 }) < 5);
    }
    if (stage === 6) {
      const weapon = [...storage.loot.values()].find(entry => entry.kind === 'ITEM');
      const owner = party.find(socket => socket.data.user.userId === weapon.recipientId);
      assert.equal((await owner.request('loot:equip', { inventoryId: weapon.inventoryId })).ok, true);
    }
    if (stage === 5) {
      step();
      for (const socket of party) {
        const player = socket.events.get('game:snapshot').players.find(p => p.id === socket.data.user.userId);
        assert.deepEqual(player.skills, []);
      }
    }
    for (let frame = 0; frame < (stage === 10 ? 14000 : 1800); frame++) {
      const snap = host.events.get('game:snapshot');
      if (snap?.attemptId === attemptId && snap.phase === 'loot' &&
          (stage % 10 !== 0 || snap.players[0].cards)) break;
      if (frame % 4 === 0 && snap?.attemptId === attemptId && snap.boss.hp > 0) {
        const { x, y } = snap.boss;
        for (const [index, socket] of party.entries()) {
          const player = snap.players[index];
          if (!player.hp) continue;
          const target = stage === 10 ? combatTarget(player, snap.enemies[0], index) : { x, y };
          await socket.input('input:move', { attemptId, seq: ++seq, x: Math.round(target.x), y: Math.round(target.y) });
          await socket.input('input:attack', { attemptId, seq: ++seq, aimX: x, aimY: y });
        }
      }
      step();
    }
    const state = host.events.get('game:snapshot');
    assert.equal(state.phase, 'loot', 'stage ' + stage + ', remaining HP ' + state.boss.hp);
    if (stage <= 4) assert.equal(state.coop.gauge, 0);
    if (stage === 5) assert.ok(state.coop.gauge > 0);
    if (stage === 10) assert.equal(state.coop.gauge, 100);
    assert.equal(host.events.has('combo_started'), false);

    if (stage % 10 === 0) {
      assert.ok(state.players.every(p => p.lv === stage / 10 + 1 && Number.isInteger(p.maxHp)));
      assert.ok(state.players[0].cards.every(card => card.kind === 'LEARN'));
      for (const socket of party) {
        assert.equal((await socket.request('card:pick', { attemptId, index: 0 })).ok, true);
      }
    } else {
      const chest = host.events.get('chest:spawn');
      for (const socket of party) await socket.input('input:move', { attemptId, seq: ++seq, x: chest.x, y: chest.y });
      for (let i = 0; i < 90; i++) step();
      let reward;
      if (stage === 5) {
        storage.prepareGroundReward = async () => ({ rewardId: attemptId, attemptId });
        step(); await Promise.resolve(); await Promise.resolve();
        const request = { runId: 1, actorId: 1, rewardId: attemptId, attemptId };
        const interaction = raid.getRewardInteraction(request);
        assert.ok(interaction?.distancePx <= 60);
        assert.equal(raid.getRewardInteraction({ ...request, attemptId: 'stale' }), null);
        const classes = host.events.get('game:snapshot').players.filter(p => p.hp > 0).map(p => p.classId);
        reward = await storage.openGroundLoot({ attemptId, classes, userId: 1, random: () => 0.99 });
        // Keep this progression test independent of boss balance before the first skill offer.
        reward.weapon.atk = 800;
        storage.readGroundLoot = async () => reward;
        await raid.onRewardCommitted({ action: 'claimReward', runId: 1, result: reward });
        assert.equal(host.events.get('loot:dropped').rewardId, attemptId);
        delete storage.prepareGroundReward;
        delete storage.readGroundLoot;
      }
      for (const socket of reward ? [] : party) {
        const result = await socket.request('chest:open', { attemptId });
        if (result.ok) { reward = result.data; break; }
      }
      assert.ok(reward, 'shared chest at stage ' + stage);
      if (reward.kind === 'ITEM') {
        assert.equal(reward.status, 'DROPPED');
        const index = state.players.findIndex(p => p.classId === reward.weapon.classId);
        const owner = party[index];
        const wrong = party[(index + 1) % 4];
        assert.equal((await wrong.request('loot:pickup', { attemptId, rewardId: reward.rewardId })).error.code, 'CLASS_MISMATCH');
        const results = await Promise.all([owner.request('loot:pickup', { attemptId, rewardId: reward.rewardId }),
          owner.request('loot:pickup', { attemptId, rewardId: reward.rewardId })]);
        assert.ok(results.some(result => result.ok), JSON.stringify({ stage, results, players: host.events.get('game:snapshot').players.map(({classId,hp,x,y}) => ({classId,hp,x,y})) }));
        const claimed = results.find(result => result.ok).data;
        assert.equal(claimed.recipientId, index + 1);
        assert.equal((await owner.request('loot:equip', { inventoryId: claimed.inventoryId })).ok, true);
      }
    }
    if (stage < 10) {
      for (let i = 0; i < (stage <= 4 ? 124 : 48); i++) { step(); await Promise.resolve(); }
      assert.equal(host.events.get('stage:start').attemptId, attemptId, 'do not advance before the reward delay');
    }
    if (stage === 10) {
      for (let i = 0; i < 48; i++) { step(); await Promise.resolve(); }
      assert.equal(host.events.get('stage:start').attemptId, attemptId, 'wait at least 4.5 seconds from boss clear');
    }
    if (stage === 1) await host.disconnect();
    for (let i = 0; i < 23; i++) { step(); await Promise.resolve(); }
    if (stage === 1) {
      const advanced = party[1].events.get('stage:start');
      assert.equal(advanced.stage, 2, 'server advances while the host is disconnected');
      party[0] = host = connect(1);
      assert.equal((await host.request('room:join', { roomId })).ok, true);
      host.events.set('stage:start', advanced);
    }
    assert.notEqual(host.events.get('stage:start').attemptId, attemptId);
    assert.equal(host.events.has('portal:open'), false);
  }
  assert.equal(storage.loot.size, 9);
  const practice = host.events.get('game:snapshot');
  assert.equal(practice.mode, 'PRACTICE');
  assert.equal(practice.enemies.length, 4);
  assert.equal(new Set(practice.enemies.map(enemy => enemy.monsterId)).size, 4);
  assert.ok(practice.enemies.every(enemy => enemy.hp === 400 && !enemy.boss));
  assert.equal(practice.coop.gauge, 100);
  assert.equal(practice.coop.effect, null);
  await host.input('combo_start', { attemptId: practice.attemptId, seq: 1 });
  step();
  assert.equal(host.events.get('game:snapshot').coop.gauge, 0);
  assert.equal(host.events.get('game:snapshot').coop.effect.phase, 'guard');
  assert.ok(host.events.get('combo_started').comboId);
  for (let i = 0; i < 67; i++) step();
  assert.equal(host.events.get('combo_resolved').success, true);
  assert.equal(host.events.get('game:snapshot').coop.gauge, 0);
  for (let i = 0; i < 31; i++) step();
  const spawn = host.events.get('game:snapshot');
  for (const [classId, aimOffset] of [['archer', { x: 0, y: -200 }], ['mage', { x: -50, y: -200 }]]) {
    const index = spawn.players.findIndex(player => player.classId === classId);
    const player = spawn.players[index];
    assert.equal(player.anim, 'idle');
    await party[index].input('input:cast', {
      attemptId: practice.attemptId, seq: 2, slot: 'Q', aimX: player.x + aimOffset.x, aimY: player.y + aimOffset.y,
    });
    const cast = host.events.get('fx:cast');
    assert.equal(cast.userId, player.id);
    assert.ok(Math.abs(cast.aim - Math.atan2(aimOffset.y, Math.abs(aimOffset.x))) < 1e-9);
    assert.ok(cast.aimY < cast.y - 150);
    if (aimOffset.x === 0) assert.ok(Math.abs(cast.aimX - cast.x) < 1e-9);
    else assert.ok(cast.aimX < cast.x);
  }
  assert.equal((await party[3].request('room:leave', {})).ok, true);
  assert.equal(host.events.get('game:over').result, 'quit');
  assert.equal(storage.runs.get(1).result, undefined);
});

test('explicit leave during combat ends the raid for the whole party', async t => {
  const { start, storage } = makeParty(t);
  const { party, roomId } = await start();
  assert.equal((await party[2].request('room:leave', {})).ok, true);
  assert.ok(party.every(socket => socket.events.get('game:over')?.result === 'quit'));
  await Promise.resolve();
  assert.equal(storage.runs.get(1).result, 'quit');
  assert.equal((await party[1].request('room:join', { roomId })).error.code, 'NOT_FOUND');
});

test('a disconnected player can rejoin a failed stage and retry with a new sequence', async t => {
  const { start, step, connect } = makeParty(t);
  const { roomId, host, party } = await start();
  const { attemptId } = host.events.get('stage:start');
  for (const socket of party) await socket.input('input:move', { attemptId, seq: 7, x: 640, y: 330 });
  for (let frame = 0; frame < 1200 && !host.events.get('stage:failed'); frame++) step();
  assert.equal(host.events.get('stage:failed').attemptId, attemptId);
  await party[3].disconnect();
  assert.equal((await host.request('stage:retry', { attemptId })).ok, false);
  const reconnected = connect(4);
  assert.deepEqual((await reconnected.request('room:join', { roomId })).data, { attemptId, nextSeq: 8 });
  assert.equal((await host.request('stage:retry', { attemptId })).ok, true);
  assert.notEqual(host.events.get('stage:start').attemptId, attemptId);
  await reconnected.input('input:move', { attemptId, seq: 8, x: 640, y: 330 });
  assert.equal(reconnected.events.get('error').code, 'STALE_INPUT');
  step();
  assert.ok(host.events.get('game:snapshot').players.every(p => p.hp === p.maxHp));
});

test('Unity movement normalizes diagonals, stops on release and includes the enemy array', async t => {
  const { start, step } = makeParty(t);
  const { host } = await start();
  const { attemptId } = host.events.get('stage:start');
  for (let i = 0; i < 4; i++) step();
  const initial = host.events.get('game:snapshot');
  assert.equal(initial.enemies[0].monsterId, 1);
  assert.equal(initial.enemies[0].alive, true);
  await host.input('input:move', { attemptId, seq: 1, dx: 1, dy: -1 });
  for (let i = 0; i < 4; i++) step();
  const moved = host.events.get('game:snapshot').players[0];
  assert.ok(Math.abs(moved.x - initial.players[0].x + moved.y - initial.players[0].y) <= 1);
  assert.ok(moved.x > initial.players[0].x);
  await host.input('input:move', { attemptId, seq: 2, dx: 0, dy: 0 });
  for (let i = 0; i < 8; i++) step();
  const stopped = host.events.get('game:snapshot').players[0];
  assert.equal(stopped.x, moved.x);
  assert.equal(stopped.y, moved.y);
});
