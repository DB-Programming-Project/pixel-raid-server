import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createGameServer } from '../src/server.js';
import { createMemoryStorage } from '../src/storage.js';
import { mysqlConnectionOptions } from '../src/db/pool.js';

function requestLocally(app, url) {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.url = url;
    req.method = 'GET';
    const res = new ServerResponse(req);
    res.end = chunk => {
      socket.destroy();
      resolve({ code: res.statusCode, body: JSON.parse(String(chunk)) });
    };
    app.handle(req, res, reject);
  });
}

test('liveness keeps both health fields and readiness follows the store', async t => {
  const storage = createMemoryStorage();
  storage.checkReady = async () => { throw new Error('private endpoint'); };
  const server = createGameServer({ secret: 'fixture', storage });
  t.after(() => server.close());
  assert.deepEqual(await requestLocally(server.app, '/health'), { code: 200, body: { ok: true, status: 'ok' } });
  assert.deepEqual(await requestLocally(server.app, '/ready'), { code: 503, body: { ok: false, status: 'unavailable' } });
  storage.checkReady = async () => {};
  assert.deepEqual(await requestLocally(server.app, '/ready'), { code: 200, body: { ok: true, status: 'ready' } });
});

test('MySQL configuration requires TLS identity checks and validates the port', async () => {
  const config = {
    DB_HOST: 'fixture.invalid', DB_USER: 'fixture', DB_PASSWORD: 'fixture', DB_NAME: 'the_last_raid',
    DB_SSL_CA: fileURLToPath(new URL('../package.json', import.meta.url)),
  };
  await assert.rejects(mysqlConnectionOptions({ ...config, DB_SSL_CA: '' }), /DB_SSL_CA/);
  await assert.rejects(mysqlConnectionOptions({ ...config, DB_PORT: 'invalid' }), /DB_PORT/);
  const options = await mysqlConnectionOptions(config);
  assert.equal(options.port, 3306);
  assert.equal(options.connectTimeout, 5000);
  assert.ok(Buffer.isBuffer(options.ssl.ca));
  assert.equal(options.ssl.verifyIdentity, true);
  assert.equal(options.ssl.rejectUnauthorized, true);
});
