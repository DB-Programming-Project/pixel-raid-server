import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createGameServer } from '../src/server.js';

const host = '127.0.0.1';
const port = Number(process.env.RAID_LOCAL_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('RAID_LOCAL_PORT must be a valid TCP port');
const origin = `http://${host}:${port}`;
const secret = randomBytes(32);
const server = createGameServer({ secret, origins: [origin] });
const clientRoot = process.env.RAID_CLIENT_DIR || fileURLToPath(new URL('../../pixel-raid-client/', import.meta.url));
server.app.use(express.static(clientRoot, { dotfiles: 'deny' }));

server.http.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `포트 ${port}가 사용 중입니다.` : error.message);
  void server.close().then(() => { process.exitCode = 1; });
});
server.http.listen(port, host, () => {
  console.log(`온라인 연습 URL  ${origin}/?online=1`);
  console.log('브라우저 탭 4개를 열고 각 탭에 서로 다른 토큰을 사용하세요. 토큰은 이번 실행에서만 유효합니다.');
  for (let userId = 1; userId <= 4; userId++) {
    const token = jwt.sign({ userId, nickname: `테스트 ${userId}` }, secret, { expiresIn: '4h' });
    console.log(`테스트 ${userId}  ${token}`);
  }
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { void server.close(); });
}
