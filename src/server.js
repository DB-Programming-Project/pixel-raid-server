import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { mountApi } from './app.js';
import { closeApiPool } from './db/pool.js';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { createRaid } from './raid.js';
import { createMemoryStorage } from './storage.js';

export function createGameServer({ secret, storage = createMemoryStorage(), origins = [], api, ...options } = {}) {
  if (!secret) throw new Error('JWT_SECRET is required');
  const app = express();
  const http = createServer(app);
  const allowed = origin => !origin || origins.includes(origin);
  const io = new Server(http, {
    maxHttpBufferSize: 8192,
    cors: { origin: (origin, callback) => callback(null, allowed(origin)) },
    allowRequest: (req, callback) => callback(null, allowed(req.headers.origin)),
  });
  const authenticate = async token => {
    try {
      const { sub, userId, nickname, iss, aud, exp, jti } = jwt.verify(token, secret, { algorithms: ['HS256'] });
      if (typeof sub === 'string' && /^[1-9][0-9]*$/.test(sub)) {
        if (iss !== 'pixel-raid' || aud !== 'pixel-raid-client' || typeof exp !== 'number' ||
          typeof jti !== 'string' || !jti) return null;
        const accountId = Number(sub);
        if (!Number.isSafeInteger(accountId) || (userId !== undefined && userId !== accountId)) return null;
        return await storage.findActiveLoginSession?.(accountId, createHash('sha256').update(token).digest('hex')) ?? null;
      }
      if (Number.isSafeInteger(userId) && userId > 0 && typeof nickname === 'string' && nickname) return { userId, nickname };
    } catch {}
    return null;
  };
  const unauthorized = { ok: false, error: { code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' } };
  io.use(async (socket, next) => {
    const { token } = socket.handshake.auth;
    const user = await authenticate(token);
    if (!user) {
      const err = new Error(unauthorized.error.message);
      err.data = unauthorized.error;
      return next(err);
    }
    socket.data.user = user;
    socket.data.tokenFingerprint = createHash('sha256').update(token).digest('hex');
    next();
  });
  const raid = createRaid(io, storage, options);
  app.disable('x-powered-by');
  if (api) mountApi(app, { secret, getRewardInteraction: raid.getRewardInteraction,
    onCommitted: raid.onRewardCommitted, ...api });
  app.use(express.json({ limit: '8kb' }));
  app.get('/health', (_, res) => res.json({ ok: true, status: 'ok' }));
  app.get('/ready', async (_, res) => {
    try {
      await storage.checkReady?.();
      res.json({ ok: true, status: 'ready' });
    } catch {
      res.status(503).json({ ok: false, status: 'unavailable' });
    }
  });
  app.use('/api/rooms', async (req, res, next) => {
    const origin = req.get('origin');
    if (allowed(origin) && origin) {
      res.set('Access-Control-Allow-Origin', origin).vary('Origin');
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    req.user = await authenticate(req.get('authorization')?.match(/^Bearer (.+)$/i)?.[1]);
    if (!req.user) return res.status(401).json(unauthorized);
    next();
  });
  app.get('/api/rooms', (_, res) => res.json({ ok: true, data: { rooms: raid.list() } }));
  app.post('/api/rooms', async (req, res) => {
    const result = await raid.create(req.user, req.body?.title);
    res.status(result.ok ? 201 : result.error.code === 'BAD_REQUEST' ? 400 : 409).json(result);
  });
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const badRequest = err.status >= 400 && err.status < 500;
    if (!badRequest) console.error(err);
    res.status(badRequest ? err.status : 500).json({
      ok: false, error: { code: badRequest ? 'BAD_REQUEST' : 'SERVER_ERROR',
        message: badRequest ? '요청 데이터를 확인하세요.' : '서버 오류가 발생했습니다.' },
    });
  });
  return { app, http, io, storage, close: async () => {
    raid.stop();
    await io.close();
    await storage.close?.();
    if (api) await closeApiPool();
  } };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const origins = (process.env.CLIENT_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is required');
  const storageMode = process.env.DB_STORAGE ?? 'memory';
  if (!['memory', 'mysql'].includes(storageMode)) throw new Error('DB_STORAGE must be memory or mysql');
  const storage = storageMode === 'mysql'
    ? await (await import('./mysql-storage.js')).createMysqlStorage(process.env)
    : undefined;
  const server = createGameServer({ secret: process.env.JWT_SECRET, origins, storage, api: storageMode === 'mysql' ? {} : undefined });
  server.http.listen(Number(process.env.PORT ?? 3000), process.env.BIND_HOST || undefined, () => {
    console.log('Raid server listening on', server.http.address().port);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => void server.close().catch(error => {
      console.error('Server shutdown failed:', error.code || error.name);
      process.exitCode = 1;
    }));
  }
}
