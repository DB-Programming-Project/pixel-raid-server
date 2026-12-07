import express from 'express';
import { rateLimit } from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import openapi from './openapi.js';
import { ApiError, ensure, valid } from './errors.js';
import { getApiPool } from './db/pool.js';
import { authService } from './services/auth.js';
import * as lobby from './services/lobby.js';
import * as rewards from './services/rewards.js';
import { selectAugment } from './services/augments.js';
import { getRun, rankings } from './services/state.js';

export function mountApi(app, { secret = process.env.JWT_SECRET, auth = authService({ secret }), onCommitted, getRewardInteraction } = {}) {
  const origins = [process.env.CORS_ORIGINS, process.env.CLIENT_ORIGINS]
    .filter(Boolean).flatMap(list => list.split(',')).map(origin => origin.trim()).filter(Boolean);
  app.set('trust proxy', 'loopback');
  app.get('/api-docs/openapi.json', (_req, res) => res.json(openapi));
  const docsOptions = { swaggerOptions: { url: '/api-docs/openapi.json', validatorUrl: null } };
  app.use('/api-docs', swaggerUi.serveFiles(null, docsOptions), swaggerUi.setup(null, docsOptions));

  app.get('/api/ready', async (_req, res) => {
    try {
      await getApiPool().query(`SELECT u.login_id,u.password_hash,r.ended_at,a.server_result_id,a.result_body,a.advance_body,w.claimed_version,w.drop_rarity,w.ground_item_id,w.drop_opened_by,w.drop_open_version
        FROM users u,runs r,stage_attempts a,rewards w LIMIT 0`);
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  const api = express.Router();
  app.use('/api/v1', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.vary('Origin');
    const origin = req.get('Origin');
    if (origin) {
      // 같은 서버의 Swagger UI 호출과 허용 목록에 등록된 WebGL 출처를 허용한다.
      const apiOrigin = `${req.protocol}://${req.get('Host')}`;
      ensure(origin === apiOrigin || origins.includes(origin), 403, 'FORBIDDEN', '허용되지 않은 웹 출처입니다.');
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key');
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  api.use(express.json({ limit: '8kb' }));
  const authLimit = rateLimit({ windowMs: 60_000, limit: 25, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (_req, _res, next) => next(new ApiError(429, 'RATE_LIMIT', '잠시 후 다시 시도해 주세요.')) });

  function body(req, allowed) {
    const value = req.body === undefined ? {} : req.body;
    valid(!Array.isArray(value) && value !== null && typeof value === 'object' && Object.keys(value).every(k => allowed.includes(k)));
    valid(!req.headers['content-length'] || req.headers['content-length'] === '0' || req.is('application/json'));
    return value;
  }

  api.post('/auth/register', authLimit, async (req, res) => {
    res.status(201).json(await auth.register(body(req, ['loginId','password','nickname'])));
  });
  api.post('/auth/login', authLimit, async (req, res) => {
    res.json(await auth.login(body(req, ['loginId','password'])));
  });
  api.use(async (req, _res, next) => {
    const match = /^Bearer ([^\s]+)$/i.exec(req.get('Authorization') || '');
    ensure(match, 401, 'UNAUTHORIZED', 'Bearer 토큰이 필요합니다.');
    req.token = match[1];
    req.user = await auth.verifyToken(req.token);
    next();
  });
  api.post('/auth/logout', async (req, res) => {
    body(req, []);
    res.json(await auth.logout(req.token));
  });
  api.get('/me', (req, res) => res.json(req.user));
  api.get('/runs/:runId', async (req, res) => res.json(await getRun({ ...req.params, userId: req.user.userId })));
  api.get('/rankings', async (req, res) => res.json(await rankings(req.query)));

  function post(path, fields, service, status = 200) {
    api.post(path, async (req, res) => {
      const result = await service({ ...body(req, fields), ...req.params, actorId: req.user.userId,
        requestId: req.get('Idempotency-Key'), onCommitted });
      res.status(status).json(result);
    });
  }
  post('/runs', [], lobby.create, 201);
  post('/runs/join', ['roomCode'], lobby.join);
  post('/runs/:runId/rewards/:rewardId/open', [], args => rewards.claimReward({ ...args, getInteraction: getRewardInteraction }));
  post('/runs/:runId/inventory/:inventoryId/equip', [], rewards.equip);
  post('/runs/:runId/augments/:offerId/select', ['optionId','slot'], selectAugment);

  // 오류 응답과 본문 파싱은 A의 REST 경로에서만 적용한다.
  api.use((_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', '경로를 찾을 수 없습니다.')));
  api.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ApiError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: {} } });
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: { code: 'INVALID_INPUT', message: '요청 본문을 확인해 주세요.', details: {} } });
    }
    console.error(JSON.stringify({ event: 'request_failed', code: err.code || 'UNEXPECTED_ERROR' }));
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: '요청 처리 중 오류가 발생했습니다.', details: {} } });
  });
}
