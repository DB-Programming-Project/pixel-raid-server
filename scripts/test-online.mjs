import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createGameServer } from '../pixel-raid-server/src/server.js';

const edge = process.env.RAID_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = await mkdtemp(join(tmpdir(), 'raid-browser-'));
const secret = randomBytes(32);
const origins = [];
const server = createGameServer({ secret, origins, random: () => 0.5 });
const clientRoot = fileURLToPath(new URL('../pixel-raid-client/', import.meta.url));
server.app.use(express.static(clientRoot, { dotfiles: 'deny' }));
let browser;
let bridge;

async function until(probe, label, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await probe();
    if (result) return result;
    await wait(50);
  }
  throw new Error('Timed out: ' + label);
}

try {
  server.http.listen(0, '127.0.0.1');
  await once(server.http, 'listening');
  const url = 'http://127.0.0.1:' + server.http.address().port;
  origins.push(url);
  browser = spawn(edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let launchError;
  browser.on('error', error => { launchError = error; });
  const activePort = await until(async () => {
    if (launchError) throw launchError;
    return readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => null);
  }, 'headless browser', 15000);
  const [port, route] = activePort.trim().split(/\r?\n/);
  bridge = new WebSocket('ws://127.0.0.1:' + port + route);
  await once(bridge, 'open', { signal: AbortSignal.timeout(5000) });
  const pending = new Map(), failures = [];
  let nextId = 1;
  bridge.addEventListener('message', event => {
    const packet = JSON.parse(event.data);
    if (packet.method === 'Runtime.exceptionThrown') failures.push(packet.params.exceptionDetails.exception?.description);
    if (!packet.id) return;
    const call = pending.get(packet.id);
    if (!call) return;
    pending.delete(packet.id);
    if (packet.error) call.reject(new Error(packet.error.message));
    else call.resolve(packet.result);
  });
  const send = (method, params = {}, sessionId) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Browser did not respond to ' + method));
      }, 8000);
      pending.set(id, { resolve: result => { clearTimeout(timer); resolve(result); },
        reject: err => { clearTimeout(timer); reject(err); } });
      bridge.send(JSON.stringify({ id, method, params, sessionId }));
    });
  };
  async function open(path) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Runtime.enable', {}, sessionId);
    const page = async expression => {
      const { result, exceptionDetails } = await send('Runtime.evaluate',
        { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    await send('Page.navigate', { url: url + path }, sessionId);
    await until(() => page("document.querySelector('#loginForm')?.hidden === false"), 'client assets');
    return { page, targetId };
  }
  const offline = await open('/');
  await offline.page("document.querySelector('#btnEnter').click()");
  await until(() => offline.page("document.querySelector('#screen-lobby').classList.contains('active')"), 'offline lobby');
  assert.equal(await offline.page('TLR_DEBUG.T.mode'), 'local');
  await send('Target.closeTarget', { targetId: offline.targetId });

  const tabs = await Promise.all(Array.from({ length: 4 }, () => open('/?online=1')));
  const tokens = new Map();
  async function enter(tab, userId, roomCode = '') {
    if (!tokens.has(userId)) tokens.set(userId, jwt.sign({ userId, nickname: 'Tester ' + userId }, secret));
    const token = tokens.get(userId);
    await tab.page(`document.querySelector('input[value=online]').click();
      document.querySelector('#accessToken').value=${JSON.stringify(token)};
      document.querySelector('#roomCodeIn').value=${JSON.stringify(roomCode)};
      document.querySelector('#btnEnter').click()`);
    await until(async () => {
      if (await tab.page("TLR_DEBUG.T?.mode === 'online'")) return true;
      const error = await tab.page("document.querySelector('#loginErr').textContent");
      if (error) throw new Error(error);
      return false;
    }, 'online lobby');
  }
  await enter(tabs[0], 1);
  const roomId = await tabs[0].page('TLR_DEBUG.T.roomCode');
  await Promise.all(tabs.slice(1).map((tab, index) => enter(tab, index + 2, roomId)));
  await Promise.all(tabs.map(tab => tab.page("document.querySelector('#btnReady').click()")));
  await until(() => tabs[0].page("!document.querySelector('#btnStart').disabled"), 'four ready players');
  assert.ok(await tabs[1].page("document.querySelector('#btnStart').disabled"));
  await tabs[0].page("document.querySelector('#btnStart').click()");
  await Promise.all(tabs.map(tab => until(() => tab.page(
    "document.querySelector('#screen-game').classList.contains('active') && TLR_DEBUG.V.snap?.players.length === 4"), 'combat snapshot')));
  await tabs[0].page(`(() => {
    const canvas = document.querySelector('#cv'), bounds = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, clientX: bounds.left + bounds.width * .36,
      clientY: bounds.top + bounds.height * .7, bubbles: true }));
  })()`);
  const locate = "TLR_DEBUG.V.snap.players.find(player => player.id === 1).x";
  await Promise.all(tabs.map(tab => until(async () => (await tab.page(locate)) < 358, 'shared position')));
  await tabs[1].page("TLR_DEBUG.T.send('chat', { message: 'local smoke test' })");
  await until(() => tabs[0].page("document.body.textContent.includes('local smoke test')"), 'room chat');
  const attack = `(() => {
    const enemy = TLR_DEBUG.V.snap.enemies[0];
    if (!enemy.dead) {
      TLR_DEBUG.T.send('move', { x: enemy.x, y: enemy.y });
      TLR_DEBUG.T.send('basic_attack', { targetId: enemy.id });
      if (TLR_DEBUG.V.snap.stageNo !== 5 || TLR_DEBUG.V.snap.barrier) {
        TLR_DEBUG.T.send('cast_skill', { slot: 'Q', targetX: enemy.x, targetY: enemy.y });
      }
    }
  })()`;
  await until(async () => {
    const chest = await tabs[0].page('TLR_DEBUG.V.snap.chests[0] || null');
    await Promise.all(tabs.map(tab => tab.page(attack)));
    return chest;
  }, '1-1 clear and chest', 15000);
  await until(async () => tabs[0].page(`(() => {
    const snap = TLR_DEBUG.V.snap, chest = snap.chests[0], hero = snap.players[0];
    if (!chest) return false;
    TLR_DEBUG.T.send('move', chest);
    return Math.hypot(hero.x - chest.x, hero.y - chest.y) < 45;
  })()`), 'reach the reward chest');
  await tabs[0].page("TLR_DEBUG.T.api.openReward()");
  await until(() => tabs[1].page('TLR_DEBUG.V.snap.players.some(player => player.classId)'), 'shared class reward');
  await until(() => tabs[0].page('Boolean(TLR_DEBUG.V.snap.portal)'), 'next stage portal');
  await tabs[0].page("TLR_DEBUG.T.send('advance')");
  await Promise.all(tabs.map(tab => until(() => tab.page('TLR_DEBUG.V.snap?.stageNo === 2'), 'stage 1-2')));
  await send('Target.closeTarget', { targetId: tabs[3].targetId });
  tabs[3] = await open('/?online=1');
  await enter(tabs[3], 4, roomId);
  await until(() => tabs[3].page("document.querySelector('#screen-game').classList.contains('active') && TLR_DEBUG.V.snap?.stageNo === 2"),
    'reconnect to the active stage');

  for (let stage = 2; stage <= 10; stage++) {
    if (stage === 5) {
      const party = await tabs[0].page('TLR_DEBUG.V.snap.players');
      const tank = tabs[party.find(player => player.classId === 'tank').id - 1];
      await until(async () => {
        const state = await tabs[0].page('TLR_DEBUG.V.snap');
        await Promise.all(tabs.map(tab => tab.page(`TLR_DEBUG.T.send('move', ${JSON.stringify(state.enemies[0])})`)));
        if (state.gauge < 100) await tabs[0].page(attack);
        return state.gauge === 100 && state.players.every(player =>
          Math.hypot(player.x - state.players[tabs.indexOf(tank)].x, player.y - state.players[tabs.indexOf(tank)].y) < 40);
      }, 'combo gauge and party gathering', 24000);
      await tank.page("TLR_DEBUG.T.send('cast_skill', { slot: 'R', targetX: 480, targetY: 275 })");
      await until(() => tabs[0].page("Boolean(TLR_DEBUG.V.snap.barrier)"), 'active barrier');
      await tabs[0].page("TLR_DEBUG.T.send('combo_start')");
      await Promise.all(tabs.map(tab => until(() => tab.page("!document.querySelector('#comboHint').hidden"), 'combo prompt')));
      for (const key of ['Q', 'W', 'E', 'G']) {
        await Promise.all(tabs.map(tab => tab.page(`document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Key${key}', key: '${key}' }))`)));
      }
      await until(() => tabs[0].page("document.body.textContent.includes('결속의 대섬광 성공!')"), 'combo success toast', 3500);
    }
    if (stage === 10) {
      await until(async () => {
        await Promise.all(tabs.map(tab => tab.page(attack)));
        return tabs[0].page("!document.querySelector('#augmentModal').hidden");
      }, 'skeleton boss and first augment', 42000);
      for (const tab of tabs) {
        await until(() => tab.page("!document.querySelector('#augmentModal').hidden"), 'personal augment');
        await tab.page("document.querySelector('#augCards button').click()");
      }
    } else {
      await until(async () => {
        const chest = await tabs[0].page('TLR_DEBUG.V.snap.chests[0] || null');
        await Promise.all(tabs.map(tab => tab.page(attack)));
        return chest;
      }, 'chest at stage ' + stage, 18000);
      await until(async () => tabs[0].page(`(() => {
    const snap = TLR_DEBUG.V.snap, chest = snap.chests[0], hero = snap.players[0];
    if (!chest) return false;
    TLR_DEBUG.T.send('move', chest);
    return Math.hypot(hero.x - chest.x, hero.y - chest.y) < 45;
  })()`), 'reach the reward chest');
  await tabs[0].page("TLR_DEBUG.T.api.openReward()");
      if (stage === 5) {
        const recipient = await until(async () => {
          const hasItem = await Promise.all(tabs.map(tab => tab.page("!document.querySelector('#itemModal').hidden")));
          const index = hasItem.indexOf(true);
          return index >= 0 ? tabs[index] : null;
        }, 'weapon dialog');
        await recipient.page("document.querySelector('#btnEquip').click()");
        await until(() => recipient.page('TLR_DEBUG.V.snap.players.find(p => p.id === TLR_DEBUG.T.playerId).weapon'), 'equipped item');
      }
    }
    await until(() => tabs[0].page('Boolean(TLR_DEBUG.V.snap.portal)'), 'next portal at ' + stage);
    await tabs[0].page("TLR_DEBUG.T.send('advance')");
    await Promise.all(tabs.map(tab => until(() => tab.page(`TLR_DEBUG.V.snap?.stageNo === ${stage === 10 ? 1 : stage + 1} && TLR_DEBUG.V.snap.tier === ${stage === 10 ? 2 : 1}`), 'next stage')));
  }
  assert.deepEqual(failures, []);
  console.log('PASS: offline lobby, four real online browser tabs, movement, chat, reconnect, co-op combo, item equip, 1-10 clear and augment, 2-1 transition');
} finally {
  bridge?.close();
  if (browser?.pid) {
    const stopped = once(browser, 'exit');
    browser.kill();
    await Promise.race([stopped, wait(1500)]).catch(() => {});
  }
  await server.close();
  if (dirname(resolve(profile)) === resolve(tmpdir())) {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
