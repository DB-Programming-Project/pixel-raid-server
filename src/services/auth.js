import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { transaction, one, query, insert } from '../db/store.js';
import { ensure, valid } from '../errors.js';

const derive = promisify(scrypt);
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const dummyHash = '0'.repeat(32) + '.' + '0'.repeat(128);

function authService({ secret, issuer = 'pixel-raid', audience = 'pixel-raid-client' }) {
  if (!secret || Buffer.byteLength(secret) < 32) throw new Error('JWT_SECRET에 32바이트 이상의 비밀값이 필요합니다.');
  function credentials(loginId, password, minimumLength) {
    valid(typeof loginId === 'string' && /^[A-Za-z0-9_.-]{3,40}$/.test(loginId), '로그인 ID는 영문, 숫자, _, ., - 3~40자입니다.');
    valid(typeof password === 'string' && password.length >= minimumLength && Buffer.byteLength(password) <= 128,
      `비밀번호는 ${minimumLength}자 이상, UTF-8 128바이트 이하여야 합니다.`);
  }

  async function register({ loginId, password, nickname }) {
    credentials(loginId, password, 8);
    valid(typeof nickname === 'string' && nickname.trim().length && [...nickname.trim()].length <= 32);
    const salt = randomBytes(16).toString('hex');
    const key = await derive(password, salt, 64);
    try {
      return await transaction(async db => ({
        userId: await insert(db, 'INSERT INTO users (login_id,password_hash,nickname) VALUES (?,?,?)',
          [loginId, salt + '.' + key.toString('hex'), nickname.trim()]),
      }));
    } catch (error) {
      ensure(error.code !== 'ER_DUP_ENTRY', 409, 'LOGIN_ID_EXISTS', '이미 사용 중인 로그인 ID입니다.');
      throw error;
    }
  }

  async function login({ loginId, password }) {
    credentials(loginId, password, 1);
    const user = await transaction(db => one(db, 'SELECT id, nickname, password_hash FROM users WHERE login_id=?', [loginId]));
    const storedHash = user?.password_hash;
    const hasHash = typeof storedHash === 'string' && /^[0-9a-f]{32}\.[0-9a-f]{128}$/.test(storedHash);
    const [salt, stored] = (hasHash ? storedHash : dummyHash).split('.');
    const hash = await derive(password, salt, 64);
    const matches = timingSafeEqual(hash, Buffer.from(stored, 'hex'));
    ensure(hasHash && matches, 401, 'UNAUTHORIZED', '로그인 정보를 확인해 주세요.');
    // 소켓은 숫자 ID를 요구한다. BIGINT를 반올림해 다른 계정으로 접속하는 일을 막는다.
    const gameUserId = Number(user.id);
    const gameClaims = Number.isSafeInteger(gameUserId) && gameUserId > 0
      ? { userId: gameUserId, nickname: user.nickname }
      : {};
    const accessToken = jwt.sign(gameClaims, secret, { algorithm: 'HS256', subject: user.id, jwtid: randomUUID(),
      issuer, audience, expiresIn: '1h' });
    const expiresAt = new Date(jwt.decode(accessToken).exp * 1000);
    await transaction(db => query(db, 'INSERT INTO auth_sessions (user_id,token_hash,expires_at) VALUES (?,?,?)',
      [user.id, tokenHash(accessToken), expiresAt]));
    return { userId: user.id, accessToken, expiresAt: expiresAt.toISOString() };
  }

  // REST와 향후 실시간 연결이 공유하는 토큰 검증 진입점.
  async function verifyToken(token) {
    let claims;
    try {
      claims = jwt.verify(token, secret, { algorithms: ['HS256'], issuer, audience });
    } catch {
      ensure(false, 401, 'UNAUTHORIZED', '유효한 인증 토큰이 필요합니다.');
    }
    ensure(typeof claims.sub === 'string' && typeof claims.exp === 'number' && typeof claims.jti === 'string',
      401, 'UNAUTHORIZED', '유효한 인증 토큰이 필요합니다.');
    const user = await transaction(db => one(db,
      `SELECT u.id AS userId, u.nickname FROM users u JOIN auth_sessions s ON s.user_id=u.id
       WHERE u.id=? AND s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>UTC_TIMESTAMP(3)`,
      [claims.sub, tokenHash(token)]));
    ensure(user, 401, 'UNAUTHORIZED', '인증 세션이 만료되었습니다.');
    return user;
  }

  async function logout(token) {
    await transaction(db => query(db, 'UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE token_hash=?', [tokenHash(token)]));
    return { revoked: true };
  }
  return { register, login, verifyToken, logout };
}

export { authService };
