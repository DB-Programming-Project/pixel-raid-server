import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import { io } from 'socket.io-client';
import { closeApiPool, getApiPool } from '../src/db/pool.js';
import { one, query } from '../src/db/store.js';
import { createGameServer } from '../src/server.js';
import { createMemoryStorage } from '../src/storage.js';
import { authService } from '../src/services/auth.js';
import { create, join, setReady, leave } from '../src/services/lobby.js';
import { start, retry, advanceAfterReward, commitStageClear, commitStageFailure } from '../src/services/progress.js';
import { selectAugment } from '../src/services/augments.js';
import { pickupWeapon } from '../src/services/weapon-drops.js';
import { claimReward, equip } from '../src/services/rewards.js';
import { getRun, loadPlayerState } from '../src/services/state.js';

const secret = randomBytes(32).toString('hex');
const auth = authService({ secret });
const notifications = [];
const serverPositions = new Map();
let game, swaggerGame, origin, pool, fixtureDb;
const users = [];
const cmd = (actorId, runId, fields = {}) => ({ actorId, runId, requestId: randomUUID(), ...fields });
const expectError = (promise, code) => assert.rejects(promise, err => err.code === code);
const isolatedMysql = process.env.DB_NAME === 'raid_test' && /^\/tmp\/raid-test\.\w+\/db\.sock$/.test(process.env.DB_SOCKET ?? '');
const mysqlTest = isolatedMysql ? test : test.skip;

async function http(method, path, { token, key, body, headers = {} } = {}) {
  if (token) headers.Authorization = 'Bearer ' + token;
  if (key) headers['Idempotency-Key'] = key;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(origin + '/api/v1' + path, { method, headers, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  if (!isolatedMysql) return;
  fixtureDb = mysql.createPool({ socketPath: process.env.DB_SOCKET, user: 'root', database: 'raid_test' });
  pool = getApiPool();
  const storage = createMemoryStorage();
  storage.findActiveLoginSession = async (userId, tokenHash) => {
    const row = await one(pool, `SELECT u.nickname FROM users u JOIN auth_sessions s ON s.user_id=u.id
      WHERE u.id=? AND s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP(3)`, [userId, tokenHash]);
    return row ? { userId, nickname: row.nickname } : null;
  };
  game = createGameServer({ secret, storage, origins: ['https://unity.example'], api: { auth, onCommitted: event => notifications.push(event),
    getRewardInteraction: ({ actorId, rewardId }) => serverPositions.get(actorId + '/' + rewardId) } });
  game.http.listen(0, '127.0.0.1');
  await once(game.http, 'listening');
  origin = 'http://127.0.0.1:' + game.http.address().port;
  for (let i = 0; i < 6; i++) {
    const body = { loginId: 'player' + i, password: 'test-password', nickname: '참가자' + i };
    assert.equal((await http('POST', '/auth/register', { body })).status, 201);
    const login = await http('POST', '/auth/login', { body: { loginId: body.loginId, password: body.password } });
    assert.equal(login.status, 200);
    assert.equal(login.body.userId, String(9007199254740992n + BigInt(i)));
    users.push(login.body);
  }
});
after(async () => {
  await game?.close();
  await swaggerGame?.close();
  if (fixtureDb) await fixtureDb.end();
  await closeApiPool();
});

test('같은 서버에서 Swagger와 기존 Socket.IO 방 입장이 열려 있다', async t => {
  const server = createGameServer({ secret, api: {} });
  swaggerGame = server;
  server.http.listen(0, '127.0.0.1');
  await once(server.http, 'listening');
  const base = 'http://127.0.0.1:' + server.http.address().port;

  const ui = await fetch(base + '/api-docs/');
  assert.equal(ui.status, 200);
  assert.match(await ui.text(), /swagger-ui-bundle\.js/);
  const bundle = await fetch(base + '/api-docs/swagger-ui-bundle.js');
  assert.equal(bundle.status, 200);
  assert.match(bundle.headers.get('content-type'), /javascript/);
  await bundle.body.cancel();
  const init = await fetch(base + '/api-docs/swagger-ui-init.js');
  assert.match(await init.text(), /\/api-docs\/openapi\.json/);
  const spec = await fetch(base + '/api-docs/openapi.json');
  assert.equal(spec.status, 200);
  const doc = await spec.json();
  assert.equal(doc.servers[0].url, '/api/v1');
  assert.equal(Object.keys(doc.paths).length, 11);
  assert.equal(doc.components.securitySchemes.bearerAuth.scheme, 'bearer');
  assert.equal(doc.components.parameters.IdempotencyKey.required, true);

  const missingToken = await fetch(base + '/api/v1/me');
  assert.equal(missingToken.status, 401);
  assert.equal((await missingToken.json()).error.code, 'UNAUTHORIZED');

  const token = jwt.sign({ userId: 1, nickname: 'Socket.IO 테스트' }, secret);
  const room = await fetch(base + '/api/rooms', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '공용 서버 검증' }),
  });
  assert.equal(room.status, 201);
  const { data: { roomId } } = await room.json();
  const client = io(base, { auth: { token }, transports: ['websocket'], reconnection: false });
  t.after(() => client.disconnect());
  await once(client, 'connect', { signal: AbortSignal.timeout(3000) });
  assert.equal((await client.timeout(2500).emitWithAck('room:join', { roomId })).ok, true);
});

mysqlTest('Swagger와 같은 출처에서 로그인하고 JWT 요청을 보낼 수 있다', async () => {
  const login = await http('POST', '/auth/login', {
    body: { loginId: 'player0', password: 'test-password' },
    headers: { Origin: origin },
  });
  assert.equal(login.status, 200);
  const account = await http('GET', '/me', { token: login.body.accessToken, headers: { Origin: origin } });
  assert.equal(account.status, 200);
  assert.equal(account.body.userId, login.body.userId);
});

mysqlTest('WebGL 출처에서 REST 로그인한 토큰으로 방 생성과 Socket.IO 입장', async t => {
  const webOrigin = 'https://unity.example';
  // 기존 BIGINT 회귀 케이스와 별도로 소켓이 표현할 수 있는 실제 계정으로 로그인한다.
  await query(fixtureDb, `INSERT INTO users (id,login_id,nickname,password_hash)
    SELECT 42,'unity42','용사',password_hash FROM users WHERE login_id='player0'`);
  const login = await http('POST', '/auth/login', { headers: { Origin: webOrigin },
    body: { loginId: 'unity42', password: 'test-password' } });
  assert.equal(login.status, 200);
  const token = login.body.accessToken;
  const claims = jwt.verify(token, secret, { algorithms: ['HS256'], issuer: 'pixel-raid', audience: 'pixel-raid-client' });
  assert.equal(claims.sub, '42');
  assert.equal(claims.userId, 42);
  assert.equal(claims.nickname, '용사');
  assert.equal((await http('GET','/me', { token })).body.userId, '42');
  assert.equal(jwt.decode(users[0].accessToken).userId, undefined);

  const headers = { Authorization: 'Bearer ' + token, Origin: webOrigin, 'Content-Type': 'application/json' };
  const room = await fetch(origin + '/api/rooms', { method: 'POST', headers, body: JSON.stringify({ title: 'Unity' }) });
  assert.equal(room.status, 201);
  assert.equal(room.headers.get('access-control-allow-origin'), webOrigin);
  const { data: { roomId } } = await room.json();
  const client = io(origin, { auth: { token }, transports: ['websocket'], extraHeaders: { Origin: webOrigin }, reconnection: false });
  t.after(() => client.disconnect());
  await once(client, 'connect', { signal: AbortSignal.timeout(3000) });
  assert.equal((await client.timeout(2500).emitWithAck('room:join', { roomId })).ok, true);
});

mysqlTest('기존 게스트·마스터 보존, JWT 검증과 폐기, 입력·출처 검증', async () => {
  assert.equal((await one(pool, 'SELECT nickname FROM users WHERE login_id IS NULL')).nickname, '기존 게스트');
  const totals = await one(pool, `SELECT (SELECT COUNT(*) FROM stages WHERE publish_status='DRAFT') stages,
    (SELECT COUNT(*) FROM items) items,(SELECT COUNT(*) FROM skills) skills,(SELECT COUNT(*) FROM classes) classes`);
  assert.deepEqual(Object.values(totals).map(Number), [240,28,40,4]);
  const user = users[5];
  const stored = await one(pool, 'SELECT password_hash FROM users WHERE id=?', [user.userId]);
  assert.notEqual(stored.password_hash, 'test-password');
  const token = user.accessToken;
  assert.equal((await http('GET', '/me', { token })).body.userId, user.userId);
  assert.equal((await http('GET', '/me')).status, 401);
  assert.equal((await http('POST', '/auth/register', { body: { loginId: 'PLAYER0', password: 'password', nickname: 'a' } })).status, 409);
  assert.equal((await http('POST', '/auth/login', { body: { loginId: 'player0', password: 'x' } })).status, 401);
  const claims = jwt.decode(token);
  for (const changes of [{ exp: 1 }, { iss: 'invalid' }, { aud: 'invalid' }]) {
    const bad = jwt.sign({ ...claims, ...changes }, secret);
    assert.equal((await http('GET', '/me', { token: bad })).status, 401);
  }
  assert.equal((await http('GET', '/me', { token: jwt.sign(claims, 'wrong-key') })).status, 401);
  assert.equal((await http('GET', '/me', { token, headers: { Origin: 'https://unknown.example' } })).status, 403);
  const preflight = await fetch(origin + '/api/v1/runs', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://raid.example',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Authorization, Content-Type, Idempotency-Key',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://raid.example');
  assert.match(preflight.headers.get('access-control-allow-headers'), /Idempotency-Key/i);
  assert.equal((await http('POST', '/runs', { token, key: 'broken', body: {} })).status, 400);
  assert.equal((await http('GET', '/rankings?limit=101', { token })).status, 400);
  assert.equal((await http('POST', '/auth/logout', { token })).status, 200);
  assert.equal((await http('GET', '/me', { token })).status, 401);
  assert.equal((await fetch(origin + '/api/ready')).status, 200);
});

mysqlTest('4인 동시 입장, 준비, 반복 요청, 동시 보상, 증강, 실패·재도전 및 1-10 증강 후 연습장', async () => {
  const host = users[0];
  const key = randomUUID();
  const payload = { token: host.accessToken, key, body: {} };
  const [a,b] = await Promise.all([http('POST','/runs',payload), http('POST','/runs',payload)]);
  assert.equal(a.status, 201);
  assert.deepEqual(a, b);
  const { runId, roomCode } = a.body;
  const hostCmd = fields => cmd(host.userId, runId, fields);
  const conflicted = await http('POST','/runs/join', { ...payload, body: { roomCode } });
  assert.equal(conflicted.body.error.code, 'IDEMPOTENCY_CONFLICT');
  await expectError(start(hostCmd()), 'NOT_READY');
  const joined = await Promise.all(users.slice(1,5).map(u => http('POST','/runs/join',
    { token: u.accessToken, key: randomUUID(), body: { roomCode } })));
  assert.deepEqual(joined.map(r => r.status).sort(), [200,200,200,409]);
  const state = (await http('GET', '/runs/' + runId, { token: host.accessToken })).body;
  const team = state.players.map(p => users.find(u => u.userId === p.userId));
  const outsider = users.find(u => !team.includes(u) && u !== users[5]);
  assert.equal((await http('GET','/runs/' + runId, { token: outsider.accessToken })).status, 403);
  await Promise.all(team.map(u => setReady(cmd(u.userId, runId, { ready: true }))));
  const activeStages = await query(fixtureDb, "SELECT id FROM stages WHERE publish_status='ACTIVE' ORDER BY id");
  assert.deepEqual(activeStages.map(stage => Number(stage.id)), [1,2,3,4,5,6,7,8,9,10]);
  await query(fixtureDb, "UPDATE stages SET publish_status='DRAFT' WHERE id=1");
  await expectError(start(hostCmd()), 'STAGE_NOT_ACTIVE');
  await expectError(start(cmd(team[1].userId, runId)), 'NOT_HOST');
  await query(fixtureDb, "UPDATE stages SET publish_status='ACTIVE' WHERE id=1");
  let attempt = await start(hostCmd());
  const loss = { runId, attemptId: attempt.attemptId, serverResultId: randomUUID() };
  const failed = await commitStageFailure(loss);
  assert.deepEqual(await commitStageFailure(loss), failed);
  assert.equal((await http('GET','/rankings', { token: host.accessToken })).body.entries[0].status, 'FAILED');
  attempt = await retry(hostCmd({ expectedStageId: 1 }));
  assert.equal(attempt.attemptNo, 2);
  await expectError(commitStageClear({ ...loss, serverResultId: randomUUID() }), 'INVALID_STATE');

  let firstReward;
  for (let stage = 1; stage <= 10; stage++) {
    const clear = { runId, attemptId: attempt.attemptId, serverResultId: randomUUID() };
    const result = await commitStageClear(clear);
    if (stage === 1 || stage === 10) {
      assert.deepEqual(await commitStageClear(clear), result);
      await expectError(advanceAfterReward({ runId, attemptId: attempt.attemptId }), 'REWARD_PENDING');
    }
    if (result.rewards.length) {
      const { rewardId } = result.rewards[0];
      if (stage <= 4) {
        const path = '/runs/' + runId + '/rewards/' + rewardId + '/open';
        const opened = await Promise.all(team.map(u => http('POST',path,
          { token: u.accessToken, key: randomUUID(), body: {} })));
        assert.equal(opened[0].status, 200);
        for (const r of opened) assert.deepEqual(r, opened[0]);
        assert.equal(notifications.filter(e => e.action === 'claimReward' && e.result.rewardId === rewardId).length, 1);
        if (stage === 1) firstReward = opened[0].body;
      } else {
        const path = '/runs/' + runId + '/rewards/' + rewardId + '/open';
        const interaction = { attemptId: attempt.attemptId, distancePx: 60 };
        const httpOpen = body => http('POST', path, { token: host.accessToken, key: randomUUID(), body });
        assert.equal((await httpOpen({ distancePx: 0 })).status, 400);
        assert.equal((await httpOpen({})).body.error.code, 'POSITION_REQUIRED');
        await expectError(claimReward(hostCmd({ rewardId, interaction: { ...interaction, distancePx: 61 } })), 'OUT_OF_RANGE');
        for (const u of team) serverPositions.set(u.userId + '/' + rewardId, interaction);
        const responses = await Promise.all(team.map(u => http('POST', path, { token: u.accessToken, key: randomUUID(), body: {} })));
        assert.ok(responses.every(response => response.status === 200));
        const opens = responses.map(response => response.body);
        for (const opened of opens) assert.deepEqual(opened, opens[0]);
        const [drop] = opens;
        assert.equal(drop.status, 'DROPPED');
        assert.equal(drop.inventoryId, null);
        assert.equal(drop.rarity, result.rewards[0].rarity);
        assert.equal((await one(pool, 'SELECT id FROM inventory WHERE source_reward_id=?', [rewardId])), undefined);
        const snapshot = await loadPlayerState({ userId: host.userId, runId });
        assert.equal(snapshot.rewards[0].itemId, drop.itemId);
        await expectError(advanceAfterReward({ runId, attemptId: attempt.attemptId }), 'REWARD_PENDING');
        const owner = snapshot.players.find(p => p.classId === drop.weaponClassId);
        const other = team.find(u => u.userId !== owner.userId);
        const pickup = (actor, distancePx) => pickupWeapon(cmd(actor, runId, { rewardId, interaction: { ...interaction, distancePx } }));
        await expectError(pickup(other.userId, 50), 'CLASS_MISMATCH');
        await expectError(pickup(owner.userId, 51), 'OUT_OF_RANGE');
        const [first, duplicate] = await Promise.all([pickup(owner.userId, 50), pickup(owner.userId, 50)]);
        assert.equal(first.recipientId, owner.id);
        assert.deepEqual(first, duplicate);
      }
      if (stage === 4) {
        const { players } = await getRun({ userId: host.userId, runId });
        assert.deepEqual(players.map(p => p.classId).sort(), [1,2,3,4]);
      }
      if (stage === 5) {
        const item = await one(pool, 'SELECT * FROM inventory WHERE run_id=?', [runId]);
        const owner = state.players.find(p => p.id === item.owner_id);
        const other = team.find(u => u.userId !== owner.userId);
        await expectError(equip(cmd(other.userId, runId, { inventoryId: item.id })), 'NOT_OWNER');
        const equipped = await http('POST','/runs/' + runId + '/inventory/' + item.id + '/equip',
          { token: users.find(u => u.userId === owner.userId).accessToken, key: randomUUID(), body: {} });
        assert.equal(equipped.body.isEquipped, true);
      }
    } else {
      assert.equal(result.offers.length, 4);
      assert.ok(result.levelUps.every(p => p.level === 1 + stage / 10));
      for (const u of team) {
        const snapshot = await loadPlayerState({ runId, userId: u.userId });
        assert.equal(snapshot.offers.length, 1);
        const [offer] = snapshot.offers;
        assert.ok(offer.options.every(o => o.skillKind !== 'ult'));
        const option = offer.options[0];
        const args = { offerId: offer.offerId, optionId: option.id };
        const occupied = new Set(snapshot.skills.map(skill => skill.slot));
        if (option.kind === 'LEARN' && option.skillKind !== 'ult' && ['Q','E','C'].every(key => occupied.has(key))) {
          args.slot = 'Q';
        }
        if (stage === 10) {
          const other = team.find(p => p !== u);
          await expectError(selectAugment(cmd(other.userId, runId, args)), 'NOT_OWNER');
          const { offerId, ...body } = args;
          const response = await http('POST','/runs/' + runId + '/augments/' + offerId + '/select',
            { token: u.accessToken, key: randomUUID(), body });
          assert.equal(response.status, 200);
          await expectError(selectAugment(cmd(u.userId, runId, args)), 'ALREADY_SELECTED');
        } else {
          await selectAugment(cmd(u.userId, runId, args));
        }
      }
    }
    const clearedAttempt = { runId, attemptId: attempt.attemptId };
    if (stage < 10) {
      await expectError(advanceAfterReward(clearedAttempt), 'ADVANCE_DELAY');
      await query(fixtureDb, 'UPDATE rewards SET claimed_at=UTC_TIMESTAMP(3)-INTERVAL 7 SECOND WHERE attempt_id=?', [attempt.attemptId]);
    } else {
      await expectError(advanceAfterReward(clearedAttempt), 'ADVANCE_DELAY');
      await query(fixtureDb, 'UPDATE stage_attempts SET ended_at=UTC_TIMESTAMP(3)-INTERVAL 5 SECOND WHERE id=?', [attempt.attemptId]);
    }
    attempt = await advanceAfterReward(clearedAttempt);
    assert.deepEqual(await advanceAfterReward(clearedAttempt), attempt);
  }
  assert.equal(attempt.status, 'COMPLETED');
  const practice = await loadPlayerState({ runId, userId: host.userId });
  assert.equal(practice.mode, 'PRACTICE');
  assert.equal(practice.attempt, null);
  assert.deepEqual(practice.rewards, []);
  assert.deepEqual(practice.offers, []);
  assert.equal(await one(pool, 'SELECT id FROM stage_attempts WHERE run_id=? AND stage_id>10', [runId]), undefined);
  assert.equal(attempt.attemptId, null);
  assert.deepEqual(await claimReward(hostCmd({ rewardId: firstReward.rewardId })), firstReward);
  assert.equal(notifications.filter(e => e.action === 'claimReward' && e.result.rewardId === firstReward.rewardId).length, 1);
  const ranks = await http('GET', '/rankings?limit=1', { token: host.accessToken });
  assert.equal(ranks.body.entries[0].highestClearedStageId, 10);
  assert.equal(ranks.body.pagination.total, 1);
  assert.ok((await getRun({ runId, userId: host.userId })).players.every(p => p.level === 2));
});

mysqlTest('로비 퇴장 시 방장 승계와 빈 방 정리', async () => {
  const [first, second] = users;
  const room = await create(cmd(first.userId));
  await join(cmd(second.userId, room.runId, { roomCode: room.roomCode }));
  await leave(cmd(first.userId, room.runId));
  assert.equal((await getRun({ runId: room.runId, userId: second.userId })).hostUserId, second.userId);
  assert.equal((await leave(cmd(second.userId, room.runId))).status, 'ABANDONED');
});

mysqlTest('증강은 Q→E→C를 저장하고 R을 비워 두며 재접속·재요청에도 같은 키를 반환한다', async () => {
  const { userId, accessToken: token } = users[0];
  const runId = '240';
  await query(fixtureDb, "INSERT INTO runs (id,room_code,host_user_id,status) VALUES (?,'SLOTS1',?,'REWARD')", [runId, userId]);
  await query(fixtureDb, 'INSERT INTO run_players (run_id,user_id,seat_no,class_id) VALUES (?,?,1,1)', [runId, userId]);
  const { id: playerId } = await one(pool, 'SELECT id FROM run_players WHERE run_id=?', [runId]);
  const learns = [
    { skillId: 101, key: 'Q', stored: 'Q' },
    { skillId: 102, key: 'E', stored: 'E' },
    { skillId: 103, key: 'C', stored: 'C' },
    { skillId: 109, key: 'R', stored: 'R' },
    { skillId: 104, key: 'C', stored: 'C', replace: true },
  ];
  for (const [index, learn] of learns.entries()) {
    const stageId = (index + 1) * 10;
    await query(fixtureDb, 'UPDATE runs SET current_stage_id=? WHERE id=?', [stageId, runId]);
    const attempt = await query(fixtureDb, "INSERT INTO stage_attempts (run_id,stage_id,attempt_no,status) VALUES (?,?,1,'CLEARED')", [runId, stageId]);
    const offer = await query(fixtureDb, 'INSERT INTO augment_offers (run_id,attempt_id,run_player_id) VALUES (?,?,?)', [runId, attempt.insertId, playerId]);
    const option = await query(fixtureDb, "INSERT INTO augment_options (offer_id,option_no,skill_id,kind) VALUES (?,1,?,'LEARN')", [offer.insertId, learn.skillId]);
    const path = '/runs/' + runId + '/augments/' + offer.insertId + '/select';
    const body = { optionId: String(option.insertId) };
    const request = (fields, key = randomUUID()) => http('POST', path, { token, key, body: { ...body, ...fields } });
    assert.equal((await request({ slot: 'W' })).body.error.code, 'SLOT_INVALID');
    if (index === 0) assert.equal((await request({ slot: 'C' })).body.error.code, 'SLOT_INVALID');
    if (learn.replace) assert.equal((await request({})).body.error.code, 'SLOT_REQUIRED');
    if (learn.skillId === 109) {
      assert.equal((await request({})).body.error.code, 'INVALID_OPTION');
      continue;
    }
    assert.equal((await request({ slot: 'R' })).body.error.code, 'SLOT_INVALID');
    const fields = learn.replace ? { slot: learn.key } : {};
    const key = randomUUID();
    const selected = await request(fields, key);
    assert.equal(selected.status, 200);
    assert.equal(selected.body.slot, learn.key);
    assert.deepEqual(await request(fields, key), selected);
    assert.equal(notifications.at(-1).result.slot, learn.key);
    const saved = await one(pool, 'SELECT slot FROM player_skills WHERE run_player_id=? AND skill_id=?', [playerId, learn.skillId]);
    assert.equal(saved.slot, learn.stored);
    const snapshot = await loadPlayerState({ runId, userId });
    assert.equal(snapshot.skills.find(skill => skill.skillId === learn.skillId).slot, learn.key);
    if (learn.replace) assert.equal(snapshot.skills.find(skill => skill.skillId === 103).slot, null);
  }
});

mysqlTest('파티에 무기를 받을 직업이 없으면 지급 없이 즉시 다음 스테이지로 진행한다', async () => {
  const { userId } = users[0];
  const runId = '241';
  await query(fixtureDb, "INSERT INTO runs (id,room_code,host_user_id,status,current_stage_id) VALUES (?,'NODROP',?,'COMBAT',5)", [runId,userId]);
  await query(fixtureDb, 'INSERT INTO run_players (run_id,user_id,seat_no) VALUES (?,?,1)', [runId,userId]);
  const attempt = await query(fixtureDb, 'INSERT INTO stage_attempts (run_id,stage_id,attempt_no) VALUES (?,5,1)', [runId]);
  const attemptId = String(attempt.insertId);
  const clear = await commitStageClear({ runId, attemptId, serverResultId: randomUUID() });
  const { rewardId } = clear.rewards[0];
  const open = () => claimReward(cmd(userId, runId, { rewardId, interaction: { attemptId, distancePx: 60 } }));
  const skipped = await open();
  assert.equal(skipped.status, 'SKIPPED');
  assert.deepEqual(await open(), skipped);
  assert.equal((await advanceAfterReward({ runId, attemptId })).stageId, 6);
  assert.equal(await one(pool, 'SELECT id FROM inventory WHERE source_reward_id=?', [rewardId]), undefined);
});

mysqlTest('운영 데이터 갱신은 기존 습득 기록을 보존하고 미선택 궁극기 후보만 교체한다', async () => {
  const runId = '242';
  const { userId } = users[0];
  await query(fixtureDb, "INSERT INTO runs (id,room_code,host_user_id,current_stage_id,status) VALUES (?,'OLDULT',?,10,'REWARD')", [runId,userId]);
  const player = await query(fixtureDb, 'INSERT INTO run_players (run_id,user_id,seat_no,class_id) VALUES (?,?,1,1)', [runId,userId]);
  const playerId = player.insertId;
  const attempt = await query(fixtureDb, "INSERT INTO stage_attempts (run_id,stage_id,attempt_no,status) VALUES (?,10,1,'CLEARED')", [runId]);
  const offer = await query(fixtureDb, 'INSERT INTO augment_offers (run_id,attempt_id,run_player_id) VALUES (?,?,?)', [runId,attempt.insertId,playerId]);
  await query(fixtureDb, "INSERT INTO player_skills (run_player_id,skill_id,slot) VALUES (?,109,'R')", [playerId]);
  await query(fixtureDb, "INSERT INTO augment_options (offer_id,option_no,kind,skill_id) VALUES (?,1,'UPGRADE',109),(?,2,'LEARN',110),(?,3,'LEARN',101)",
    [offer.insertId,offer.insertId,offer.insertId]);
  const schemaUpdate = await readFile(new URL('../sql/007-unity-masters.sql', import.meta.url), 'utf8');
  const admin = await mysql.createConnection({ socketPath: process.env.DB_SOCKET, user: 'root', database: 'raid_test', multipleStatements: true });
  try {
    await admin.query(schemaUpdate);
    await admin.query(schemaUpdate);
  } finally {
    await admin.end();
  }
  const snapshot = await loadPlayerState({ runId, userId });
  assert.equal(snapshot.offers[0].options.length, 3);
  assert.equal(new Set(snapshot.offers[0].options.map(o => o.skillId)).size, 3);
  assert.ok(snapshot.offers[0].options.every(o => o.skillKind !== 'ult'));
  assert.deepEqual(await one(pool, 'SELECT slot FROM player_skills WHERE run_player_id=? AND skill_id=109', [playerId]), { slot: null });
  const names = await query(pool, 'SELECT name FROM monsters WHERE tier=1 ORDER BY id');
  assert.deepEqual(names.map(m => m.name), ['해골 검사','해골 방패병','해골 궁수','해골 마법사','해골 돌격병','해골 폭탄병','해골 사제','해골 기사','해골 암살자','해골 군주']);
  assert.equal((await one(pool, 'SELECT boss_name FROM monster_families WHERE tier=1')).boss_name, '해골 군주');
});
