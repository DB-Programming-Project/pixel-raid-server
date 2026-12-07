import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import jwt from 'jsonwebtoken';
import { io } from 'socket.io-client';
import { createGameServer } from '../src/server.js';
import mysql from 'mysql2/promise';
import { createMysqlStorage, mysqlConnectionOptions } from '../src/mysql-storage.js';

const ack = (client, event, data = {}) => client.timeout(2500).emitWithAck(event, data);

async function playRaid({ storage, userIds, lastStage = 40, retryProbe = false, slotProbe = false, projectileProbe = false, hostSeatProbe = false }) {
  const secret = 'local-test-secret';
  const tokens = new Map();
  const token = id => {
    if (!tokens.has(id)) tokens.set(id, jwt.sign({ userId: id, nickname: 'player' + id }, secret));
    return tokens.get(id);
  };
  const server = createGameServer({ secret, storage, random: () => 0.5 });
  const clients = [];
  server.http.listen(0, '127.0.0.1');
  await once(server.http, 'listening');
  const url = 'http://127.0.0.1:' + server.http.address().port;
  const connect = async (id, authToken = token(id)) => {
    const client = io(url, { auth: { token: authToken }, transports: ['websocket'], reconnection: false });
    clients.push(client);
    await Promise.race([
      once(client, 'connect', { signal: AbortSignal.timeout(3000) }),
      once(client, 'connect_error', { signal: AbortSignal.timeout(3000) }).then(([err]) => { throw err; }),
    ]);
    return client;
  };
  try {
    const response = await fetch(url + '/api/rooms', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token(userIds[0]), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Raid' }),
    });
    assert.equal(response.status, 201);
    const { data: { roomId } } = await response.json();
    const group = await Promise.all(userIds.map(id => connect(id)));
    if (hostSeatProbe) {
      const listed = await fetch(url + '/api/rooms', { headers: { Authorization: 'Bearer ' + token(userIds[0]) } });
      const { data: { rooms } } = await listed.json();
      assert.equal(rooms.find(room => room.roomId === roomId).members, 1);
      assert.equal((await ack(group[1], 'room:join', { roomId })).ok, true);
      assert.equal((await ack(group[1], 'room:leave')).ok, true);
      for (const guest of group.slice(1)) {
        assert.equal((await ack(guest, 'room:join', { roomId })).ok, true);
      }
      const extra = await connect([1, 2, 3, 4, 5].find(id => !userIds.includes(id)));
      assert.equal((await ack(extra, 'room:join', { roomId })).error.code, 'ROOM_FULL');
      assert.equal((await ack(group[0], 'room:join', { roomId })).ok, true);
      for (const client of group) assert.equal((await ack(client, 'lobby:ready', { ready: true })).ok, true);
      assert.equal((await ack(group[0], 'game:start')).ok, true);
      assert.equal([...server.storage.runs.values()][0].players[0].userId, userIds[0]);
      return;
    }
    for (let i = 0; i < group.length; i++) {
      assert.equal((await ack(group[i], 'room:join', { roomId })).ok, true);
      if (i < 3) assert.equal((await ack(group[i], 'lobby:ready', { ready: true })).ok, true);
    }
    const extra = await connect([1, 2, 3, 4, 5].find(id => !userIds.includes(id)));
    assert.equal((await ack(extra, 'room:join', { roomId })).error.code, 'ROOM_FULL');
    assert.equal((await ack(group[0], 'game:start')).error.code, 'NOT_READY');
    await ack(group[3], 'lobby:ready', { ready: true });
    let snapshot;
    let chest;
    group[0].on('game:snapshot', state => { snapshot = state; });
    group[0].on('chest:spawn', state => { chest = state; });
    const classes = new Set();
    const recipients = new Set();
    let started = once(group[0], 'stage:start');
    assert.equal((await ack(group[1], 'game:start')).error.code, 'FORBIDDEN');
    assert.equal((await ack(group[0], 'game:start')).ok, true);
    let comboVerified = false;
    const verifiedSkillTiers = new Set();
    if (retryProbe) {
      const [{ attemptId }] = await started;
      const failed = once(group[0], 'stage:failed', { signal: AbortSignal.timeout(55_000) });
      for (const client of group) client.emit('input:move', { attemptId, seq: 7, x: 640, y: 330 });
      assert.equal((await failed)[0].attemptId, attemptId);
      assert.equal((await ack(group[1], 'stage:retry', { attemptId })).ok, false);
      group[3].disconnect();
      await wait(150);
      assert.equal((await ack(group[0], 'stage:retry', { attemptId })).ok, false);
      group[3] = await connect(userIds[3]);
      const resumed = await ack(group[3], 'room:join', { roomId });
      assert.deepEqual(resumed.data, { attemptId, nextSeq: 8 });
      const probe = once(group[3], 'error', { signal: AbortSignal.timeout(2500) });
      group[3].emit('input:move', { attemptId, seq: 7, x: 640, y: 330 });
      assert.equal((await probe)[0].code, 'STALE_INPUT');
      const restarted = once(group[0], 'stage:start', { signal: AbortSignal.timeout(2500) });
      assert.equal((await ack(group[0], 'stage:retry', { attemptId })).ok, true);
      const [next] = await restarted;
      assert.equal(next.stage, 1);
      assert.notEqual(next.attemptId, attemptId);
      const [state] = await once(group[0], 'game:snapshot', { signal: AbortSignal.timeout(2500) });
      assert.equal(state.attemptId, next.attemptId);
      assert.ok(state.players.every(player => player.hp === player.maxHp));
      assert.equal(state.players[0].lastInputSeq, -1);
      const stale = once(group[0], 'error', { signal: AbortSignal.timeout(2500) });
      group[0].emit('input:move', { attemptId, seq: 8, x: 640, y: 330 });
      assert.equal((await stale)[0].code, 'STALE_INPUT');
      return;
    }
    for (let stage = 1; stage <= lastStage; stage++) {
      const [{ attemptId }] = await started;
      let seq = 0;
      for (let i = 0; !chest && i < 320; i++) {
        if (snapshot?.attemptId === attemptId && snapshot.boss.hp > 0) {
          if (stage === 1) assert.ok(snapshot.players.every(p => p.classId === null && p.lv === 1));
          const { x, y } = snapshot.boss;
          for (const client of group) client.emit('input:move', { attemptId, seq: ++seq, x, y });
          if ((stage === 21 || stage === 31 || (stage === 11 && projectileProbe)) && !verifiedSkillTiers.has(stage)) {
            if (i < 33) {
              await wait(120);
              continue;
            }
            const skillsToCast = stage === 11 ? [['swordsman', 107], ['mage', 203], ['archer', 407]]
              : stage === 21 ? [['mage', 204], ['archer', 406]]
                : [['swordsman', 101], ['tank', 306]];
            for (const [classId, skillDefId] of skillsToCast) {
              const caster = snapshot.players.find(player => player.classId === classId);
              const cast = once(group[0], 'fx:cast', { signal: AbortSignal.timeout(2500) });
              const projectile = stage === 11 ? once(group[0], 'fx:projectile', { signal: AbortSignal.timeout(2500) }) : null;
              group[userIds.indexOf(caster.id)].emit('input:cast',
                { attemptId, seq: ++seq, slot: stage === 11 ? 'E' : 'C', aimX: x, aimY: y });
              assert.equal((await cast)[0].skillDefId, skillDefId);
              if (projectile) assert.equal((await projectile)[0].userId, caster.id);
            }
            verifiedSkillTiers.add(stage);
          }
          if (stage === 5 && !comboVerified) {
            const tank = snapshot.players.find(player => player.classId === 'tank');
            const inRange = snapshot.players.every(player => Math.hypot(player.x - tank.x, player.y - tank.y) <= 110);
            if (snapshot.coop.gauge === 100 && inRange) {
              const shield = once(group[0], 'barrier_state', { signal: AbortSignal.timeout(2500) });
              group[userIds.indexOf(tank.id)].emit('input:cast', { attemptId, seq: ++seq, slot: 'R', aimX: x, aimY: y });
              assert.equal((await shield)[0].ownerId, tank.id);
              const started = once(group[0], 'combo_started', { signal: AbortSignal.timeout(2500) });
              group[0].emit('combo_start', { attemptId, seq: ++seq });
              const [{ comboId, keys }] = await started;
              const resolved = once(group[0], 'combo_resolved', { signal: AbortSignal.timeout(3500) });
              for (const client of group) {
                for (const key of keys) client.emit('combo_input', { attemptId, seq: ++seq, comboId, key });
              }
              const [result] = await resolved;
              assert.equal(result.success, true);
              assert.equal(result.damage, Math.ceil(snapshot.boss.maxHp * 0.35));
              comboVerified = true;
            } else if (snapshot.coop.gauge < 100) {
              group[0].emit('input:attack', { attemptId, seq: ++seq, aimX: x, aimY: y });
            }
          } else {
            for (const client of group) {
              client.emit('input:attack', { attemptId, seq: ++seq, aimX: x, aimY: y });
              if (stage > 1 && i % 4 === 0) client.emit('input:cast', { attemptId, seq: ++seq, slot: 'Q', aimX: x, aimY: y });
            }
          }
        }
        if (stage % 10 === 0 && snapshot?.attemptId === attemptId && snapshot.players[0].cards?.length === 3) break;
        await wait(120);
      }
      if (stage % 10 === 0) {
        assert.ok(snapshot.players.every(player => player.lv === 1 + stage / 10));
        assert.equal((await ack(group[0], 'portal:enter', { attemptId })).ok, false);
        assert.ok(['EVOLVE', 'UPGRADE', 'LEARN'].includes(snapshot.players[0].cards[0].kind));
        assert.equal(Object.hasOwn(snapshot.players[1], 'cards'), false);
        assert.equal(Object.hasOwn(snapshot.players[1], 'skills'), false);
        for (const [index, client] of group.entries()) {
          const tank = snapshot.players[index].classId === 'tank';
          const ranged = ['mage', 'archer'].includes(snapshot.players[index].classId);
          const selection = projectileProbe && stage === 10 && !tank ? { attemptId, index: snapshot.players[index].classId === 'mage' ? 2 : 1, slot: 'E' }
            : stage === 20 && ranged ? { attemptId, index: 2, slot: 'C' }
            : stage === 30 && !ranged ? { attemptId, index: 1, slot: 'C' }
            : index === 0 || stage >= 20 ? { attemptId, index: 0 }
              : { attemptId, index: tank ? 2 : 1, slot: tank ? 'R' : index === 1 ? 'Q' : 'E' };
          const invalidSelection = { ...selection, slot: selection.slot === 'R' ? 'Q' : 'R' };
          assert.equal((await ack(client, 'card:pick', invalidSelection)).error.code, 'SLOT_INVALID');
          const changed = once(client, 'skill:changed');
          const picked = await ack(client, 'card:pick', selection);
          assert.equal(picked.ok, true);
          if (selection.slot) assert.equal(picked.data.slot, selection.slot);
          if (selection.slot) assert.equal(picked.data.skillLevel, 1);
          else assert.ok(picked.data.skillLevel >= 1);
          const [{ skills }] = await changed;
          if (selection.slot === 'Q') assert.equal(skills.filter(skill => skill.slot === null).length, 1);
          assert.deepEqual((await ack(client, 'card:pick', selection)).data, picked.data);
          assert.equal((await ack(client, 'card:pick', { ...selection, index: 9 })).error.code, 'ALREADY_SELECTED');
        }
        const deadline = Date.now() + 4_000;
        while (snapshot.phase !== 'portal' && Date.now() < deadline) await wait(50);
        if (stage === lastStage) {
          if (stage === 40) assert.equal((await ack(group[0], 'portal:enter', { attemptId })).error.code, 'STAGE_DRAFT');
          break;
        }
        started = once(group[0], 'stage:start');
        assert.equal((await ack(group[0], 'portal:enter', { attemptId })).ok, true);
        continue;
      }
      assert.ok(chest, 'shared chest spawned at stage ' + stage);
      if (stage === 1) {
        group[3].disconnect();
        const differentToken = jwt.sign({ userId: userIds[3], nickname: 'player' + userIds[3] }, secret, { jwtid: 'new-login' });
        const otherSession = await connect(userIds[3], differentToken);
        assert.equal((await ack(otherSession, 'room:join', { roomId })).error.code, 'UNAUTHORIZED');
        otherSession.disconnect();
        group[3] = await connect(userIds[3]);
        assert.equal((await ack(group[3], 'room:join', { roomId })).ok, true);
      }
      for (const client of group) client.emit('input:move', { attemptId, seq: ++seq, x: chest.x, y: chest.y });
      for (let i = 0; i < 25 && snapshot.players.some(p => p.hp > 0 &&
        Math.hypot(p.x - chest.x, p.y - chest.y) > 130); i++) await wait(100);
      const claims = await Promise.all(group.map(client => ack(client, 'chest:open', { attemptId })));
      const reward = claims.find(claim => claim.ok)?.data;
      assert.ok(reward);
      const repeated = await ack(group[0], 'chest:open', { attemptId });
      assert.deepEqual(repeated.data, reward);
      if (!storage) assert.equal(server.storage.loot.size, stage - Math.floor(stage / 10));
      if (slotProbe && stage === 1) {
        assert.equal(reward.classId, 'tank');
        const tankIndex = userIds.indexOf(reward.recipientId);
        const tank = group[tankIndex];
        const assign = (skillId, slot) => ack(tank, 'skill:slot', { attemptId, skillId, slot });
        assert.equal((await assign(305, 'R')).error.code, 'SLOT_INVALID');
        assert.equal((await assign(309, 'E')).error.code, 'SLOT_INVALID');
        assert.equal((await assign(201, 'E')).error.code, 'SKILL_NOT_FOUND');
        assert.equal((await ack(group[(tankIndex + 1) % 4], 'skill:slot', { attemptId, skillId: 305, slot: 'E' }))
          .error.code, 'SKILL_NOT_FOUND');
        const changed = once(tank, 'skill:changed', { signal: AbortSignal.timeout(2500) });
        assert.deepEqual((await assign(305, 'E')).data, { skillId: 305, slot: 'E' });
        assert.equal((await changed)[0].skills.find(skill => skill.skillId === 305).slot, 'E');
        assert.deepEqual((await assign(305, null)).data, { skillId: 305, slot: null });
        assert.deepEqual((await assign(305, 'C')).data, { skillId: 305, slot: 'C' });
        tank.disconnect();
        group[tankIndex] = await connect(reward.recipientId);
        const recovered = once(group[tankIndex], 'game:snapshot', { signal: AbortSignal.timeout(2500) });
        assert.equal((await ack(group[tankIndex], 'room:join', { roomId })).ok, true);
        const [state] = await recovered;
        assert.equal(state.players[tankIndex].skills.find(skill => skill.skillId === 305).slot, 'C');
        assert.equal(Object.hasOwn(state.players[(tankIndex + 1) % 4], 'skills'), false);
        const next = once(group[0], 'stage:start', { signal: AbortSignal.timeout(2500) });
        assert.equal((await ack(group[0], 'portal:enter', { attemptId })).ok, true);
        const [{ attemptId: nextAttempt }] = await next;
        assert.equal((await ack(group[tankIndex], 'skill:slot', { attemptId: nextAttempt, skillId: 305, slot: 'Q' }))
          .error.code, 'INVALID_STATE');
        const cast = once(group[0], 'fx:cast', { signal: AbortSignal.timeout(2500) });
        group[tankIndex].emit('input:cast', { attemptId: nextAttempt, seq: 1, slot: 'C', aimX: 640, aimY: 330 });
        assert.equal((await cast)[0].skillDefId, 305);
        return { roomId, userId: reward.recipientId };
      }
      if (stage <= 4) {
        assert.equal(reward.kind, 'CLASS');
        classes.add(reward.classId);
        recipients.add(reward.recipientId);
      } else {
        assert.equal(reward.kind, 'ITEM');
        const index = userIds.indexOf(reward.recipientId);
        assert.ok(index >= 0);
        assert.equal((await ack(group[(index + 1) % 4], 'loot:equip', { inventoryId: reward.inventoryId })).ok, false);
        assert.equal((await ack(group[index], 'loot:equip', { inventoryId: reward.inventoryId })).ok, true);
      }
      assert.equal((await ack(group[1], 'portal:enter', { attemptId })).ok, false);
      if (stage === lastStage) break;
      chest = null;
      started = once(group[0], 'stage:start');
      assert.equal((await ack(group[0], 'portal:enter', { attemptId })).ok, true);
    }
    assert.ok(comboVerified, 'all four players completed the cooperative combo');
    if (projectileProbe) assert.ok(verifiedSkillTiers.has(11));
    if (lastStage >= 21) assert.ok(verifiedSkillTiers.has(21));
    if (lastStage >= 31) assert.ok(verifiedSkillTiers.has(31));
    assert.equal(classes.size, 4);
    assert.equal(recipients.size, 4);
    return roomId;
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
}

test('four players awaken distinct classes, claim items, reconnect and defeat the wolf king', { timeout: 780_000 }, async () => {
  await playRaid({ userIds: [1, 2, 3, 4] });
});

test('four players wipe, reconnect and retry while stale input stays rejected', { timeout: 70_000 }, async () => {
  await playRaid({ userIds: [1, 2, 3, 4], retryProbe: true });
});

test('skill slots can be moved and cleared in rewards and restored on reconnect', { timeout: 25_000 }, async () => {
  await playRaid({ userIds: [1, 2, 3, 4], slotProbe: true });
});

test('four players learn and fire projectile skills in the next tier', { timeout: 240_000 }, async () => {
  await playRaid({ userIds: [1, 2, 3, 4], lastStage: 11, projectileProbe: true });
});

test('room creation reserves a seat for a host who joins last', { timeout: 10_000 }, async () => {
  await playRaid({ userIds: [1, 2, 3, 4], hostSeatProbe: true });
});

const mysqlTestEnabled = process.env.DB_TEST_USER_IDS !== undefined;
test('MySQL stores slot edits and clears an occupied slot without removing its skill', {
  skip: !mysqlTestEnabled,
  timeout: 30_000,
}, async () => {
  const userIds = process.env.DB_TEST_USER_IDS.split(',').map(Number);
  const storage = await createMysqlStorage(process.env);
  const { roomId, userId } = await playRaid({ storage, userIds, slotProbe: true });
  const roomCode = createHash('sha256').update(roomId).digest('base64url').slice(0, 12);
  const db = await mysql.createConnection(await mysqlConnectionOptions(process.env));
  const reopenedStorage = await createMysqlStorage(process.env);
  try {
    const [[p]] = await db.execute(
      'SELECT p.id, p.run_id FROM run_players p JOIN runs r ON r.id = p.run_id WHERE r.room_code = ? AND p.user_id = ?',
      [roomCode, userId]);
    const [[moved]] = await db.execute('SELECT slot FROM player_skills WHERE run_player_id = ? AND skill_id = 305', [p.id]);
    assert.equal(moved.slot, 'C');
    await db.execute("INSERT INTO player_skills (run_player_id, skill_id, slot) VALUES (?, 304, 'E')", [p.id]);
    await reopenedStorage.saveSkillSlot({ runId: p.run_id, userId, skillId: 305, slot: 'E' });
    const [slots] = await db.execute('SELECT skill_id, slot FROM player_skills WHERE run_player_id = ? ORDER BY skill_id', [p.id]);
    assert.deepEqual(slots.map(row => [row.skill_id, row.slot]), [[304, null], [305, 'E'], [309, 'R']]);
  } finally {
    await reopenedStorage.close();
    await db.end();
  }
});

test('MySQL persists rewards, inventory and augments after the game server closes', {
  skip: !mysqlTestEnabled,
  timeout: 160_000,
}, async () => {
  const userIds = process.env.DB_TEST_USER_IDS.split(',').map(value => Number(value.trim()));
  assert.equal(userIds.length, 4, 'DB_TEST_USER_IDS must list four existing development accounts');
  assert.equal(new Set(userIds).size, 4);
  assert.ok(userIds.every(id => Number.isSafeInteger(id) && id > 0));

  const options = await mysqlConnectionOptions(process.env);
  const preflight = await mysql.createConnection(options);
  try {
    const [users] = await preflight.execute('SELECT id FROM users WHERE id IN (?, ?, ?, ?)', userIds);
    assert.equal(users.length, 4, 'All four test accounts must exist before playing');
    const [stages] = await preflight.query('SELECT publish_status FROM stages WHERE id BETWEEN 1 AND 10');
    assert.equal(stages.length, 10, 'Load the current schema and seeds before playing');
    assert.ok(stages.every(stage => stage.publish_status === 'ACTIVE' || process.env.DB_ALLOW_DRAFT === 'true'),
      'The first ten stages must be active or DB_ALLOW_DRAFT=true must be set for this development run');
  } finally {
    await preflight.end();
  }

  const storage = await createMysqlStorage(process.env);
  const roomId = await playRaid({ storage, userIds, lastStage: 10 });
  const roomCode = createHash('sha256').update(roomId).digest('base64url').slice(0, 12);
  const db = await mysql.createConnection(options);
  try {
    const [[run]] = await db.execute('SELECT id, current_stage_id FROM runs WHERE room_code = ?', [roomCode]);
    assert.ok(run, 'The raid should survive closing its original connection pool');
    assert.equal(run.current_stage_id, 10);
    const [rows] = await db.execute(
      `SELECT a.stage_id, a.status AS attempt_status, r.status AS reward_status, r.kind,
              r.recipient_id, r.class_id, p.class_id AS player_class_id,
              r.item_id, i.item_id AS inventory_item, i.owner_id, i.is_equipped
       FROM stage_attempts a
       JOIN rewards r ON r.attempt_id = a.id
       JOIN run_players p ON p.id = r.recipient_id
       LEFT JOIN inventory i ON i.source_reward_id = r.id
       WHERE a.run_id = ?
       ORDER BY a.stage_id`, [run.id]);
    assert.deepEqual(rows.map(row => row.stage_id), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.ok(rows.every(row => row.attempt_status === 'CLEARED' && row.reward_status === 'CLAIMED'));
    const classRewards = rows.slice(0, 4);
    assert.ok(classRewards.every(row => row.kind === 'CLASS' && row.class_id === row.player_class_id));
    assert.equal(new Set(classRewards.map(row => row.class_id)).size, 4);
    assert.equal(new Set(classRewards.map(row => row.recipient_id)).size, 4);
    const items = rows.slice(4);
    assert.ok(items.every(item => item.kind === 'ITEM' && item.owner_id === item.recipient_id && item.inventory_item === item.item_id));
    const equipped = items.filter(item => item.is_equipped === 1);
    const latestPerOwner = new Map(items.map(item => [item.owner_id, item]));
    assert.deepEqual(equipped, [...latestPerOwner.values()].sort((a, b) => a.stage_id - b.stage_id));
    const [augments] = await db.execute(
      `SELECT p.level, o.status, opt.kind, s.skill_level, s.slot
       FROM augment_offers o
       JOIN run_players p ON p.id = o.run_player_id
       JOIN augment_options opt ON opt.offer_id = o.id AND opt.is_selected = 1
       JOIN player_skills s ON s.run_player_id = p.id AND s.skill_id = opt.skill_id
       WHERE o.run_id = ?`, [run.id]);
    assert.equal(augments.length, 4);
    assert.ok(augments.every(augment => augment.level === 2 && augment.status === 'SELECTED'));
    assert.equal(augments.filter(augment => augment.kind === 'UPGRADE' && augment.skill_level === 2).length, 1);
    assert.equal(augments.filter(augment => augment.kind === 'LEARN' && augment.skill_level === 1).length, 3);
    assert.ok(augments.some(augment => augment.slot === 'R'));
    console.log('Verified persisted MySQL run ID:', run.id);
  } finally {
    await db.end();
  }
});

test('MySQL keeps failed and retried attempts separate and ignores late failures', {
  skip: !mysqlTestEnabled,
}, async () => {
  const userIds = process.env.DB_TEST_USER_IDS.split(',').map(Number);
  const players = userIds.map(userId => ({ userId, ready: true }));
  const storage = await createMysqlStorage(process.env);
  let runId;
  try {
    runId = await storage.startRun(crypto.randomUUID(), players, userIds[0]);
    await storage.failAttempt(runId, 1, 1);
    await storage.advanceRun(runId, 1, 2);
    await storage.failAttempt(runId, 1, 1);
    await storage.saveLoot({ runId, stage: 1, attemptId: 'attempt-2', recipientId: userIds[1],
      openedBy: userIds[0], kind: 'CLASS', classId: 'tank' });
    const db = await mysql.createConnection(await mysqlConnectionOptions(process.env));
    try {
      const [attempts] = await db.execute(
        `SELECT a.attempt_no, a.status, r.kind FROM stage_attempts a
         LEFT JOIN rewards r ON r.attempt_id = a.id WHERE a.run_id = ? ORDER BY a.attempt_no`, [runId]);
      assert.deepEqual(attempts.map(row => [row.attempt_no, row.status, row.kind]), [
        [1, 'FAILED', null], [2, 'CLEARED', 'CLASS'],
      ]);
    } finally {
      await db.end();
    }
  } finally {
    try {
      if (runId) await storage.finishRun({ runId, result: 'quit', maxStage: 1, players: [], stages: [] });
    } finally {
      await storage.close();
    }
  }
});
