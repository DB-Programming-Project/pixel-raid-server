import assert from 'node:assert/strict';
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
  return { storage, start, connect, step: () => t.mock.timers.tick(50) };
}

test('local raid rules support four players from 1-1 through the 4-10 reward', async t => {
  const { start, step, storage } = makeParty(t);
  const { party, host } = await start();
  assert.equal((await party[1].request('chat', { message: '  hello raid  ' })).ok, true);
  assert.equal(host.events.get('chat').message, 'hello raid');
  assert.equal((await party[1].request('chat', { message: 'too fast' })).error.code, 'RATE_LIMIT');
  for (let stage = 1; stage <= 40; stage++) {
    const startEvent = host.events.get('stage:start');
    assert.equal(startEvent.stage, stage);
    const { attemptId } = startEvent;
    let seq = 0;
    for (let frame = 0; frame < 450; frame++) {
      const snap = host.events.get('game:snapshot');
      if (snap?.attemptId === attemptId && snap.phase === 'loot' &&
          (stage % 10 !== 0 || snap.players[0].cards)) break;
      if (frame % 4 === 0 && snap?.attemptId === attemptId && snap.boss.hp > 0) {
        const { x, y } = snap.boss;
        for (const socket of party) {
          await socket.input('input:move', { attemptId, seq: ++seq, x, y });
          await socket.input('input:attack', { attemptId, seq: ++seq, aimX: x, aimY: y });
        }
      }
      step();
    }
    const state = host.events.get('game:snapshot');
    assert.equal(state.phase, 'loot', 'stage ' + stage);
    if (stage % 10 === 0) {
      assert.ok(state.players.every(p => p.lv === stage / 10 + 1));
      for (const socket of party) {
        assert.equal((await socket.request('card:pick', { attemptId, index: 0 })).ok, true);
      }
    } else {
      let reward;
      for (const socket of party) {
        const result = await socket.request('chest:open', { attemptId });
        if (result.ok) { reward = result.data; break; }
      }
      assert.ok(reward, 'shared chest at stage ' + stage);
      if (reward.kind === 'ITEM') {
        const owner = party[reward.recipientId - 1];
        assert.equal((await owner.request('loot:equip', { inventoryId: reward.inventoryId })).ok, true);
      }
    }
    const next = await host.request('portal:enter', { attemptId });
    if (stage < 40) assert.equal(next.ok, true, 'advance from stage ' + stage);
    else assert.equal(next.error.code, 'STAGE_DRAFT');
  }
  assert.equal(storage.loot.size, 36);
});

test('a disconnected player can rejoin a failed stage and retry with a new sequence', async t => {
  const { start, step, connect } = makeParty(t);
  const { roomId, host, party } = await start();
  const { attemptId } = host.events.get('stage:start');
  for (const socket of party) await socket.input('input:move', { attemptId, seq: 7, x: 800, y: 380 });
  for (let frame = 0; frame < 1200 && !host.events.get('stage:failed'); frame++) step();
  assert.equal(host.events.get('stage:failed').attemptId, attemptId);
  await party[3].disconnect();
  assert.equal((await host.request('stage:retry', { attemptId })).ok, false);
  const reconnected = connect(4);
  assert.deepEqual((await reconnected.request('room:join', { roomId })).data, { attemptId, nextSeq: 8 });
  assert.equal((await host.request('stage:retry', { attemptId })).ok, true);
  assert.notEqual(host.events.get('stage:start').attemptId, attemptId);
  await reconnected.input('input:move', { attemptId, seq: 8, x: 800, y: 380 });
  assert.equal(reconnected.events.get('error').code, 'STALE_INPUT');
  step();
  assert.ok(host.events.get('game:snapshot').players.every(p => p.hp === p.maxHp));
});
