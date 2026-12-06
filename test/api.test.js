import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import mysql from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import { io } from 'socket.io-client';
import { closeApiPool, getApiPool } from '../src/db/pool.js';
import { one, query } from '../src/db/store.js';
import { createGameServer } from '../src/server.js';
import { authService } from '../src/services/auth.js';
import { create, join, setReady, leave } from '../src/services/lobby.js';
import { start, retry, advance, commitStageClear, commitStageFailure } from '../src/services/progress.js';
import { selectAugment } from '../src/services/augments.js';
import { claimReward, equip } from '../src/services/rewards.js';
import { getRun, loadPlayerState } from '../src/services/state.js';

const secret = randomBytes(32).toString('hex');
const auth = authService({ secret });
const notifications = [];
let game, origin, pool, fixtureDb;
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
  game = createGameServer({ secret, api: { auth, onCommitted: event => notifications.push(event) } });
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
  if (fixtureDb) await fixtureDb.end();
  await closeApiPool();
});

test('같은 서버에서 Swagger와 기존 Socket.IO 방 입장이 열려 있다', async t => {
  const server = createGameServer({ secret, api: {} });
  t.after(() => server.close());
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

mysqlTest('기존 게스트·마스터 보존, JWT 검증과 폐기, 입력·출처 검증', async () => {
  assert.equal((await one(pool, 'SELECT nickname FROM users WHERE login_id IS NULL')).nickname, '기존 게스트');
  const totals = await one(pool, `SELECT (SELECT COUNT(*) FROM stages WHERE publish_status='DRAFT') stages,
    (SELECT COUNT(*) FROM items) items,(SELECT COUNT(*) FROM skills) skills,(SELECT COUNT(*) FROM classes) classes`);
  assert.deepEqual(Object.values(totals).map(Number), [250,28,40,4]);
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

mysqlTest('4인 동시 입장, 준비, 반복 요청, 동시 보상, 증강, 실패·재도전 및 250단계 완료', async () => {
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
  await expectError(start(hostCmd()), 'STAGE_NOT_ACTIVE');
  await expectError(start(cmd(team[1].userId, runId)), 'NOT_HOST');
  await query(fixtureDb, "UPDATE stages SET publish_status='ACTIVE'"); // 테스트용 DB에서만 활성화한다.
  let attempt = await start(hostCmd());
  const loss = { runId, attemptId: attempt.attemptId, serverResultId: randomUUID() };
  const failed = await commitStageFailure(loss);
  assert.deepEqual(await commitStageFailure(loss), failed);
  assert.equal((await http('GET','/rankings', { token: host.accessToken })).body.entries[0].status, 'FAILED');
  attempt = await retry(hostCmd({ expectedStageId: 1 }));
  assert.equal(attempt.attemptNo, 2);
  await expectError(commitStageClear({ ...loss, serverResultId: randomUUID() }), 'INVALID_STATE');

  let firstReward;
  for (let stage = 1; stage <= 250; stage++) {
    const clear = { runId, attemptId: attempt.attemptId, serverResultId: randomUUID() };
    const result = await commitStageClear(clear);
    if (stage === 1 || stage === 10) {
      assert.deepEqual(await commitStageClear(clear), result);
      await expectError(advance(hostCmd({ expectedStageId: stage })), 'REWARD_PENDING');
    }
    if (result.rewards.length) {
      const { rewardId } = result.rewards[0];
      if (stage <= 5) {
        const path = '/runs/' + runId + '/rewards/' + rewardId + '/open';
        const opened = await Promise.all(team.map(u => http('POST',path,
          { token: u.accessToken, key: randomUUID(), body: {} })));
        assert.equal(opened[0].status, 200);
        for (const r of opened) assert.deepEqual(r, opened[0]);
        assert.equal(notifications.filter(e => e.action === 'claimReward' && e.result.rewardId === rewardId).length, 1);
        if (stage === 1) firstReward = opened[0].body;
      } else {
        await claimReward(hostCmd({ rewardId }));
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
        // 직업별 장비 성공 경로는 랜덤 드랍과 독립적인 테스트 데이터로 보장한다.
        const weapon = await one(pool, `SELECT m.id FROM items m JOIN run_players p ON m.class_id=p.class_id
          WHERE p.id=? LIMIT 1`, [owner.id]);
        await query(fixtureDb, 'UPDATE inventory SET item_id=? WHERE id=?', [weapon.id, item.id]);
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
        const option = offer.options[0];
        const args = { offerId: offer.offerId, optionId: option.id };
        if (option.kind === 'LEARN') args.slot = option.skillKind === 'ult' ? 'R' : 'Q';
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
    attempt = await advance(hostCmd({ expectedStageId: stage }));
  }
  assert.equal(attempt.status, 'COMPLETED');
  assert.equal(attempt.attemptId, null);
  assert.deepEqual(await claimReward(hostCmd({ rewardId: firstReward.rewardId })), firstReward);
  assert.equal(notifications.filter(e => e.action === 'claimReward' && e.result.rewardId === firstReward.rewardId).length, 1);
  const ranks = await http('GET', '/rankings?limit=1', { token: host.accessToken });
  assert.equal(ranks.body.entries[0].highestClearedStageId, 250);
  assert.equal(ranks.body.pagination.total, 1);
  assert.ok((await getRun({ runId, userId: host.userId })).players.every(p => p.level === 26));
});

mysqlTest('로비 퇴장 시 방장 승계와 빈 방 정리', async () => {
  const [first, second] = users;
  const room = await create(cmd(first.userId));
  await join(cmd(second.userId, room.runId, { roomCode: room.roomCode }));
  await leave(cmd(first.userId, room.runId));
  assert.equal((await getRun({ runId: room.runId, userId: second.userId })).hostUserId, second.userId);
  assert.equal((await leave(cmd(second.userId, room.runId))).status, 'ABANDONED');
});
