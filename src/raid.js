import { randomInt, randomUUID } from 'node:crypto';
import { enemyAction } from './skeletons.js';
import { queueUnitySkill, unitySkill } from './unity-skills.js';
import { beginBoss, castBossSkill, center, clampPosition, distance, heroStats, isBossStage, mapSize, queueBasicAttack, beginPractice, hasComboParty, resetStage, startCombo, tick } from './combat.js';
import { augmentOptions, classes } from './skills.js';
import { classRewardDelayMs, weaponRewardDelayMs, finalBossDelayMs } from './reward-timing.js';

const error = (code, message) => ({ ok: false, error: { code, message } });
const waiting = p => ({ userId: p.userId, nickname: p.nickname, classId: p.classId, ready: p.ready, weapon: p.weapon });
const point = (x, y) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x <= mapSize.width && y >= 0 && y <= mapSize.height;
const invalid = () => error('INVALID_STATE', '지금은 할 수 없는 행동입니다.');
const tooFar = () => error('TOO_FAR', '대상에 더 가까이 이동하세요.');
const ok = { ok: true };
const maxHealth = player => Math.round(
  (heroStats[player.classId ?? 'unassigned'].hp + (player.weapon?.hp ?? 0)) * 1.12 ** (player.level - 1));
const roomCodeAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const roomCodePattern = /^[A-Z0-9]{4}$/;

function generateRoomCode(reservedCodes) {
  for (let attempt = 0; attempt < 64; attempt++) {
    const code = Array.from({ length: 4 }, () => roomCodeAlphabet[randomInt(roomCodeAlphabet.length)]).join('');
    if (/[A-Z]/.test(code) && /[0-9]/.test(code) && !reservedCodes.has(code)) return code;
  }
  return null;
}

export function createRaid(io, storage, { random = Math.random, reconnectMs = 30_000 } = {}) {
  const rooms = new Map();
  const roomIdsByCode = new Map();
  const membership = new Map();
  const emit = (room, event, payload) => io.to(room.id).emit(event, payload);
  const maxMembers = 4;
  const hasReservedHost = room => !room.members.has(room.host);
  const occupiedSeats = room => room.members.size + Number(hasReservedHost(room));
  const allReady = room => room.members.size === maxMembers &&
    [...room.members.values()].every(member => member.ready && member.socketId);
  const broadcast = room => emit(room, 'room:state', {
    roomId: room.id, roomCode: room.code, status: room.status === 'waiting' && allReady(room) ? 'ready' : room.status, hostUserId: room.host, members: [...room.members.values()].map(waiting),
  });
  const active = room => [...room.members.values()].filter(p => !p.left && p.hp > 0);

  function prepareAugments(room) {
    if (room.mode === 'PRACTICE' || room.phase !== 'cleared' || !isBossStage(room.stage) || room.reward) return;
    room.reward = { kind: 'AUGMENT' };
    if (room.stage === 10) room.advanceAt = Date.now() + finalBossDelayMs;
    for (const member of room.members.values()) {
      member.level++;
      member.maxHp = maxHealth(member);
      member.maxMp = Math.round(heroStats[member.classId ?? 'unassigned'].mp * 1.1 ** (member.level - 1));
      member.hp = member.maxHp;
      member.mp = member.maxMp;
      const cards = augmentOptions(member, random);
      member.cards = cards.length ? cards : null;
    }
  }

  function applyGroundDrop(room, drop) {
    if (room.groundDrop) return;
    room.groundDrop = { ...drop, ...room.chest, attemptId: room.attemptId };
    if (drop.status === 'SKIPPED') {
      room.reward = room.groundDrop;
    } else if (drop.status === 'DROPPED') emit(room, 'loot:dropped', room.groundDrop);
  }

  function prepareGroundReward(room) {
    if (!storage.prepareGroundReward || room.phase !== 'loot' || room.stage < 5 || room.stage >= 10 ||
      room.groundReward || room.pendingReward || Date.now() < (room.groundSaveAt ?? 0)) return;
    room.pendingReward = true;
    storage.prepareGroundReward(room.runId, room.stage, room.attemptId).then(value => {
      room.groundReward = value;
    }).catch(err => {
      room.groundSaveAt = Date.now() + 1000;
      console.error('prepareGroundReward failed', err.code || err.name);
    }).finally(() => { room.pendingReward = false; });
  }

  function rewardRoom(runId) {
    return [...rooms.values()].find(room => String(room.runId ?? '') === String(runId));
  }

  function transition(room) {
    if (room.phase !== 'loot' || !room.reward) return;
    if (isBossStage(room.stage) && storage.saveBossClear && !room.bossClearSaved) {
      if (room.pendingReward || Date.now() < (room.bossSaveRetryAt ?? 0)) return;
      room.pendingReward = true;
      storage.saveBossClear(room.runId, room.stage, [...room.members.values()]).then(() => {
        room.bossClearSaved = true;
      }).catch(err => {
        room.bossSaveRetryAt = Date.now() + 1000;
        console.error('saveBossClear failed', err);
      }).finally(() => {
        room.pendingReward = false;
      });
      return;
    }
    if (isBossStage(room.stage) && !room.augmentsAnnounced) {
      room.augmentsAnnounced = true;
      for (const member of room.members.values()) {
        if (member.socketId) io.to(member.socketId).emit('player:levelup', { level: member.level, cards: member.cards });
      }
    }
    if ([...room.members.values()].some(p => p.cards)) return;
    if (room.pendingReward || room.advanceBlocked) return;
    const delay = room.reward.kind === 'CLASS' ? classRewardDelayMs
      : room.reward.kind === 'ITEM' && room.reward.status !== 'SKIPPED' ? weaponRewardDelayMs : 0;
    room.advanceAt ??= Date.now() + delay;
    if (Date.now() < room.advanceAt) return;
    room.pendingReward = true;
    Promise.resolve().then(() => storage.advanceAfterReward?.(room.runId, room.stage)
      ?? { stageId: room.stage === 10 ? 10 : room.stage + 1, mode: room.stage === 10 ? 'PRACTICE' : 'CAMPAIGN' })
      .then(next => {
        if (room.quitRequested) return;
        room.stage = next.stageId;
        room.mode = next.mode ?? 'CAMPAIGN';
        startStage(room, next.attemptNo ?? 1);
      }).catch(err => {
        if (err.code === 'STAGE_NOT_ACTIVE' || err.code === 'STALE_STAGE') {
          room.advanceBlocked = true;
          emit(room, 'error', { code: err.code, message: err.message });
        } else {
          room.advanceAt = Date.now() + (err.retryAfterMs ?? 250);
          if (err.code !== 'ADVANCE_DELAY') console.error('advanceAfterReward failed', err.code || err.name);
        }
      }).finally(() => { room.pendingReward = false; });
  }

  function startStage(room, attemptNo = 1) {
    room.attemptNo = attemptNo;
    room.groundDrop = null;
    room.groundReward = null;
    room.advanceAt = null;
    room.advanceBlocked = false;
    room.failedAttemptSaved = false;
    room.failSaveRetryAt = 0;
    resetStage(room);
    room.bossClearSaved = false;
    room.bossSaveRetryAt = 0;
    room.augmentsAnnounced = false;
    for (const member of room.members.values()) {
      member.cards = null;
      member.augmentChoice = null;
    }
    room.attemptId = randomUUID();
    const started = room.mode === 'PRACTICE' ? beginPractice(room, random) : beginBoss(room, random);
    emit(room, 'stage:start', { ...started, mode: room.mode ?? 'CAMPAIGN', attemptId: room.attemptId });
  }

  async function finish(room, result) {
    if (room.phase === 'ending' || room.status === 'closed') return;
    if (room.mode === 'PRACTICE') {
      announceGameOver(room, result);
      return closeRoom(room);
    }
    room.phase = 'ending';
    room.result = result;
    try {
      await storage.finishRun({
        runId: room.runId, result, maxStage: room.stage, endedAt: new Date().toISOString(), stages: room.stages,
        players: [...room.members.values()].map(p => ({
          userId: p.userId, classId: p.classId, finalLevel: p.level, totalDamage: p.totalDamage,
          deaths: p.deaths, builds: p.builds,
        })),
      });
    } catch (err) {
      room.retryAt = Date.now() + 1000;
      console.error('finishRun failed', err);
      return;
    }
    announceGameOver(room, result);
    closeRoom(room);
  }

  function announceGameOver(room, result) {
    if (room.gameOverSent) return;
    room.gameOverSent = true;
    emit(room, 'game:over', { runId: room.runId, result, maxStage: room.stage });
  }

  function closeRoom(room) {
    room.status = 'closed';
    rooms.delete(room.id);
    roomIdsByCode.delete(room.code);
    for (const p of room.members.values()) {
      if (membership.get(p.userId) === room.id) membership.delete(p.userId);
    }
    if (membership.get(room.host) === room.id) membership.delete(room.host);
    io.in(room.id).socketsLeave(room.id);
    Promise.resolve().then(() => storage.closeRoom(room.id)).catch(err => console.error('closeRoom failed', err));
  }

  function leave(room, p) {
    if (room.phase === 'starting') return invalid();
    if (room.status === 'waiting') {
      if (membership.get(p.userId) === room.id) membership.delete(p.userId);
      p.socketId = null;
      room.members.delete(p.userId);
      if (!room.members.size) {
        if (room.host === p.userId) closeRoom(room);
      } else {
        if (room.host === p.userId) room.host = room.members.keys().next().value;
        broadcast(room);
      }
    } else {
      p.left = true;
      p.hp = 0;
      room.quitRequested = true;
      announceGameOver(room, 'quit');
      finishQuit(room);
    }
    return ok;
  }

  function finishQuit(room) {
    if (!room.pendingReward && ![...room.members.values()].some(member => member.augmentPending)) {
      void finish(room, 'quit');
    }
  }

  function snapshot(room) {
    const boss = room.boss;
    const players = [...room.members.values()].filter(p => !p.left);
    const combo = room.combo;
    const coop = {
      gauge: hasComboParty(room) ? Math.floor(room.comboGauge ?? 0) : 0,
      effect: combo ? {
        comboId: combo.comboId, ownerId: combo.ownerId, elapsed: combo.elapsed, phase: combo.phase,
        cx: combo.cx, cy: combo.cy, tx: combo.tx, ty: combo.ty,
      } : null,
    };
    const enemies = boss ? [boss, ...room.adds].map(enemy => ({
      id: enemy.id, monsterId: enemy.monsterId ?? room.stage, name: enemy.name,
      x: enemy.x, y: enemy.y, hp: Math.ceil(enemy.hp), maxHp: enemy.maxHp,
      dir: enemy.direction ?? 'down', direction: enemy.direction ?? 'down',
      phase: enemy.state, alive: enemy.hp > 0, mini: Boolean(enemy.mini), boss: room.mode !== 'PRACTICE' && enemy === boss,
      stunned: enemy.elapsed < (enemy.stunUntil ?? 0),
      act: enemyAction(enemy), tele: enemy.telegraph ?? null,
    })) : [];
    for (const recipient of players) {
      if (!recipient.socketId) continue;
      io.to(recipient.socketId).emit('game:snapshot', {
        attemptId: room.attemptId, stage: room.stage, phase: room.phase, reward: room.reward, tick: room.tick, t: room.tick / 20,
        players: players.map(p => ({
          id: p.userId, classId: p.classId, x: Math.round(p.x), y: Math.round(p.y), face: p.face,
          hp: Math.round(p.hp), maxHp: p.maxHp, lv: p.level,
          anim: p.hp === 0 ? 'dead' : p.attackMotion > 0 ? 'attack' : (p.target || p.direction) ? 'walk' : 'idle',
          buffs: p.buffs, ...(p === recipient ? { lastInputSeq: p.seq, skills: p.skills, cards: room.augmentsAnnounced ? p.cards ?? null : null, weapon: p.weapon, inventory: p.inventory, mp: p.mp === null ? null : Math.round(p.mp), maxMp: p.maxMp,
            cd: Object.fromEntries(p.skills.filter(skill => skill.slot).map(skill => [skill.slot, p.cd[skill.skillId] ?? 0])) } : {}),
        })),
        boss: boss && { x: Math.round(boss.x), y: Math.round(boss.y), hp: boss.hp, maxHp: boss.maxHp,
          monsterId: room.stage, isBoss: isBossStage(room.stage), dir: boss.dir, state: boss.state, anim: boss.anim, stun: Math.max(0, (boss.stunUntil ?? 0) - boss.elapsed), slow: Math.max(0, (boss.slowUntil ?? 0) - boss.elapsed), dots: [] },
        enemies,
        mode: room.mode ?? 'CAMPAIGN',
        groundDrop: room.reward ? null : room.groundDrop,
        coop,
        objects: [],
      });
    }
  }

  const timer = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (room.status === 'waiting' && hasReservedHost(room) && now - room.createdAt > 30_000) {
        if (!room.members.size) closeRoom(room);
        else {
          if (membership.get(room.host) === room.id) membership.delete(room.host);
          room.host = room.members.keys().next().value;
          broadcast(room);
        }
      }
      if (room.status !== 'playing') continue;
      if (room.phase === 'ending') {
        if (room.retryAt && now >= room.retryAt) {
          room.retryAt = 0;
          room.phase = 'retrying';
          void finish(room, room.result);
        }
        continue;
      }
      if (room.quitRequested) {
        finishQuit(room);
        continue;
      }
      for (const p of room.members.values()) {
        if (!p.left && !p.socketId && p.expires <= now) leave(room, p);
        if (room.status === 'closed' || room.phase === 'ending') break;
      }
      if (room.status === 'closed' || room.phase === 'ending' || room.quitRequested) continue;
      tick(room, 0.05, (event, payload) => emit(room, event, payload), random);
      if (room.mode === 'PRACTICE') {
        if (room.phase === 'combat' && !active(room).length) startStage(room);
        snapshot(room);
        continue;
      }
      prepareAugments(room);
      prepareGroundReward(room);
      transition(room);
      if (room.phase === 'combat' && !active(room).length) {
        room.phase = 'failed';
        emit(room, 'stage:failed', { attemptId: room.attemptId, stage: room.stage });
      }
      if (room.phase === 'failed' && storage.failAttempt && !room.failedAttemptSaved &&
          !room.pendingReward && now >= room.failSaveRetryAt) {
        room.pendingReward = true;
        storage.failAttempt(room.runId, room.stage, room.attemptNo).then(() => {
          room.failedAttemptSaved = true;
        }).catch(err => {
          room.failSaveRetryAt = Date.now() + 1000;
          console.error('failAttempt failed', err);
        }).finally(() => {
          room.pendingReward = false;
        });
      }
      snapshot(room);
    }
  }, 50).unref();

  io.on('connection', socket => {
    const { userId, nickname } = socket.data.user;
    const { tokenFingerprint } = socket.data;
    const roomForUser = () => rooms.get(membership.get(userId));
    const playerFor = room => room?.members.get(userId);
    const bind = (name, handler, input = false) => {
      socket.on(name, async (data, ack) => {
        if (typeof data === 'function') { ack = data; data = {}; }
        try {
          const result = await handler(data ?? {});
          if (!result) return;
          if (!input && typeof ack === 'function') ack(result);
          else if (!result.ok) socket.emit('error', { ...result.error, event: name });
        } catch (err) {
          console.error(name, err);
          const failure = error('SERVER_ERROR', '서버 오류가 발생했습니다.');
          if (!input && typeof ack === 'function') ack(failure);
          else socket.emit('error', { ...failure.error, event: name });
        }
      });
    };

    bind('room:join', ({ roomId, roomCode }) => {
      const entered = roomId ?? roomCode;
      if (typeof entered !== 'string') return error('NOT_FOUND', '방을 찾을 수 없습니다.');
      const code = entered.trim().toUpperCase();
      const room = rooms.get(roomCodePattern.test(code) ? roomIdsByCode.get(code) : entered.trim());
      if (!room) return error('NOT_FOUND', '방을 찾을 수 없습니다.');
      if (room.status === 'starting' || room.quitRequested) return invalid();
      if (roomForUser() && roomForUser() !== room) return invalid();
      let p = playerFor(room);
      if (room.status === 'playing' && (!p || p.left || (!p.socketId && p.expires <= Date.now()))) {
        return error('ROOM_PLAYING', '이미 게임 중입니다.');
      }
      if (room.status === 'playing' && p.tokenFingerprint !== tokenFingerprint) {
        return error('UNAUTHORIZED', '게임을 시작할 때 사용한 토큰으로 다시 연결하세요.');
      }
      if (!p) {
        const hasHostSeat = userId === room.host && hasReservedHost(room);
        if (occupiedSeats(room) >= maxMembers && !hasHostSeat) return error('ROOM_FULL', '방이 가득 찼습니다.');
        p = { userId, nickname, classId: null, ready: false, weapon: null };
        room.members.set(userId, p);
      }
      const previous = p.socketId;
      p.socketId = socket.id;
      p.tokenFingerprint = tokenFingerprint;
      if (previous && previous !== socket.id) io.sockets.sockets.get(previous)?.disconnect(true);
      membership.set(userId, room.id);
      socket.join(room.id);
      broadcast(room);
      if (room.status === 'playing') {
        snapshot(room);
        if (p.cards && room.augmentsAnnounced) socket.emit('player:levelup', { level: p.level, cards: p.cards });
        if (room.phase === 'loot' && room.chest) {
          socket.emit('chest:spawn', room.chest);
          if (room.reward) socket.emit('loot:result', room.reward);
          else if (room.groundDrop) socket.emit('loot:dropped', room.groundDrop);
        }
        return { ok: true, data: { attemptId: room.attemptId, nextSeq: p.seq + 1 } };
      }
      return { ok: true, data: { roomId: room.id, roomCode: room.code } };
    });

    function action(name, handler, input = false) {
      bind(name, data => {
        const room = roomForUser();
        const p = playerFor(room);
        if (!p || p.socketId !== socket.id || p.left || room.quitRequested || ['starting', 'ending'].includes(room.phase)) return invalid();
        if (input) {
          if (data.attemptId !== room.attemptId || !Number.isSafeInteger(data.seq) || data.seq <= p.seq) {
            return error('STALE_INPUT', '시도 ID와 입력 순서를 확인하세요.');
          }
          const now = Date.now();
          p.inputs = (p.inputs ?? []).filter(t => now - t < 1000);
          if (p.inputs.length >= 30) return;
          p.inputs.push(now);
          p.seq = data.seq;
        }
        return handler(room, p, data);
      }, input);
    }

    action('room:leave', (room, p) => {
      const waitingRoom = room.status === 'waiting';
      const result = leave(room, p);
      if (result.ok && waitingRoom) socket.leave(room.id);
      return result;
    });
    action('lobby:ready', (room, p, { ready }) => {
      if (room.status !== 'waiting') return invalid();
      if (typeof ready !== 'boolean') return error('BAD_REQUEST', '준비 상태를 확인하세요.');
      p.ready = ready;
      broadcast(room);
      return ok;
    });
    action('game:start', async (room, p) => {
      if (room.status === 'waiting') {
        if (!allReady(room)) return error('NOT_READY', '전원이 준비해야 합니다.');
        if (room.host !== userId) return error('FORBIDDEN', '방장이 시작할 수 있습니다.');
        room.status = 'starting';
        room.phase = 'starting';
        const restoreLobby = () => {
          room.status = 'waiting';
          room.phase = null;
          for (const member of room.members.values()) {
            if (!member.socketId) leave(room, member);
          }
        };
        const players = [p, ...[...room.members.values()].filter(member => member !== p)];
        try {
          if (storage.isStageAvailable && !(await storage.isStageAvailable(1))) {
            restoreLobby();
            return error('STAGE_DRAFT', '첫 스테이지가 아직 발행되지 않았습니다.');
          }
          room.runId = await storage.startRun(room.id, players.map(waiting), room.host);
        } catch (err) {
          restoreLobby();
          throw err;
        }
        room.members = new Map(players.map(member => [member.userId, member]));
        room.status = 'playing';
        for (const member of players) {
          Object.assign(member, { level: 1, totalDamage: 0, deaths: 0, maxHp: 100, maxMp: 40, speed: 175, inventory: [],
            mp: 40, face: 1, cd: {}, skills: [],
            buffs: {}, attackCd: 0, builds: [] });
        }
        startStage(room);
        broadcast(room);
        return ok;
      }
      return invalid();
    });
    action('stage:retry', async (room, p, { attemptId }) => {
      if (room.pendingReward || room.host !== p.userId || room.phase !== 'failed' || attemptId !== room.attemptId ||
          [...room.members.values()].some(member => !member.socketId || member.left)) return invalid();
      const attemptNo = room.attemptNo + 1;
      room.pendingReward = true;
      try {
        await storage.advanceRun?.(room.runId, room.stage, attemptNo);
        startStage(room, attemptNo);
      } finally {
        room.pendingReward = false;
      }
      return ok;
    });
    action('input:move', (room, p, { dx, dy, x, y }) => {
      if (room.status !== 'playing' || !p.hp || room.phase === 'failed') return invalid();
      if (dx !== undefined || dy !== undefined) {
        if (![-1, 0, 1].includes(dx) || ![-1, 0, 1].includes(dy)) {
          return error('BAD_REQUEST', '이동 방향은 -1, 0, 1 중 하나여야 합니다.');
        }
        const length = Math.hypot(dx, dy);
        p.direction = length ? { x: dx / length, y: dy / length } : null;
        p.target = null;
        return;
      }
      if (point(x, y)) {
        p.direction = null;
        p.target = clampPosition(x, y);
      }
    }, true);
    action('input:attack', (room, p, { aimX, aimY }) => {
      if (!p.hp || room.phase !== 'combat' || p.attackCd > 0 || !point(aimX, aimY)) return;
      if (room.boss.elapsed < (p.castLockedUntil ?? 0)) return invalid();
      queueBasicAttack(room, p, { x: aimX, y: aimY });
      emit(room, 'fx:attack', { attackerId: userId, hit: 0, angle: Math.atan2(aimY - p.y, aimX - p.x) });
    }, true);
    action('input:cast', (room, p, { slot, aimX, aimY }) => {
      if (!p.hp || room.phase !== 'combat' || !p.classId) return invalid();
      if (!['Q', 'E', 'C'].includes(slot) || !point(aimX, aimY)) {
        return error('BAD_REQUEST', '스킬 슬롯과 조준 좌표를 확인하세요.');
      }
      const owned = p.skills.find(skill => skill.slot === slot);
      if (!owned) return error('SKILL_NOT_EQUIPPED', '해당 슬롯에 장착된 스킬이 없습니다.');
      const spec = classes[p.classId].find(skill => skill.id === owned.skillId);
      if (room.boss.elapsed < (p.castLockedUntil ?? 0)) return error('CAST_LOCKED', '다른 스킬 시전 중입니다.');
      const def = unitySkill(spec.id, owned.isEvolved);
      const mana = def?.mp ?? spec.mana ?? 0;
      if (p.cd[spec.id] > 0) return error('COOLDOWN', '재사용 대기 중입니다.');
      if (p.mp < mana) return error('NO_MANA', '마나가 부족합니다.');
      const send = (event, data) => emit(room, event, data);
      p.cd[spec.id] = Math.max(0.1, (def?.cd ?? spec.cooldown) * (1 - (p.weapon?.cdr ?? 0) / 100));
      p.mp -= mana;
      const dx = aimX - p.x;
      const dy = aimY - p.y;
      const flip = dx < 0;
      const cursorAngle = Math.atan2(dy, Math.abs(dx));
      const aim = heroStats[p.classId].ranged ? cursorAngle : Math.max(-0.35, Math.min(0.35, cursorAngle));
      const target = { x: p.x + (flip ? -1 : 1) * 172 * Math.cos(aim), y: p.y + 172 * Math.sin(aim) };
      emit(room, 'fx:cast', { userId, skillId: spec.id, skillDefId: spec.id, slot, skillLevel: owned.skillLevel,
        isEvolved: owned.isEvolved, evolved: owned.isEvolved, aim, flip, x: p.x, y: p.y, aimX: target.x, aimY: target.y });
      if (!queueUnitySkill(room, p, target, spec, owned, send)) {
        castBossSkill(room, p, target, spec, owned.skillLevel, send, random);
      }
      prepareAugments(room);
    }, true);

    action('combo_start', (room, p) => {
      const code = startCombo(room, p, randomUUID(), (event, payload) => emit(room, event, payload));
      if (code === 'GAUGE') return error(code, '합동 게이지가 부족합니다.');
      if (code) return error(code, '네 직업을 모두 얻고 탱커가 살아 있는 전투 중에 발동할 수 있습니다.');
    }, true);

    action('card:pick', async (room, p, { attemptId, index, slot }) => {
      if (attemptId !== room.attemptId) return invalid();
      if (p.augmentChoice) {
        const { selectedIndex, selectedSlot } = p.augmentChoice;
        return index === selectedIndex && slot === selectedSlot
          ? { ok: true, data: p.augmentChoice.skill }
          : error('ALREADY_SELECTED', '이미 증강을 선택했습니다.');
      }
      if (room.phase !== 'loot' || !p.cards || p.augmentPending ||
          (storage.saveBossClear && !room.bossClearSaved)) return invalid();
      if (!Number.isInteger(index) || !p.cards[index]) return error('BAD_REQUEST', '카드 번호를 확인하세요.');
      const card = p.cards[index];
      const skills = p.skills.map(owned => ({ ...owned }));
      let skill = skills.find(owned => owned.skillId === card.skillId);
      const requestedSlot = slot;
      if (card.kind === 'LEARN') {
        slot ??= card.slots.find(candidate => !skills.some(owned => owned.slot === candidate));
        if (!card.slots.includes(slot)) return error('SLOT_INVALID', '스킬에 맞는 슬롯을 선택하세요.');
        if (skills.some(owned => owned.slot === slot)) return error('SLOT_INVALID', '빈 스킬 슬롯을 선택하세요.');
        skill = { skillId: card.skillId, skillLevel: 1, slot, isEvolved: false };
        skills.push(skill);
      } else {
        if (!skill?.slot || skill.isEvolved || (slot !== undefined && slot !== skill.slot)) {
          return error('SLOT_INVALID', '진화할 스킬의 기존 슬롯을 확인하세요.');
        }
        skill.skillLevel = card.skillLevel;
        if (card.kind === 'EVOLVE') skill.isEvolved = true;
      }
      p.augmentPending = true;
      try {
        await storage.saveAugmentChoice?.({ runId: room.runId, stage: room.stage, userId,
          optionNo: index + 1, skill });
      } finally {
        p.augmentPending = false;
      }
      p.skills = skills;
      p.augmentChoice = { selectedIndex: index, selectedSlot: requestedSlot, skill: { ...skill } };
      p.builds.push(p.augmentChoice.skill);
      p.cards = null;
      socket.emit('skill:changed', { skills: p.skills });
      transition(room);
      return { ok: true, data: p.augmentChoice.skill };
    });
    action('skill:slot', async (room, p, { attemptId, skillId, slot }) => {
      if (attemptId !== room.attemptId || room.pendingReward || p.augmentPending || p.cards ||
          !['loot', 'portal'].includes(room.phase)) return invalid();
      if (typeof skillId !== 'number' || !Number.isSafeInteger(skillId)) {
        return error('BAD_REQUEST', '스킬 ID를 확인하세요.');
      }
      const skills = p.skills.map(owned => ({ ...owned }));
      const skill = skills.find(owned => owned.skillId === skillId);
      if (!skill) return error('SKILL_NOT_FOUND', '보유한 스킬을 선택하세요.');
      const spec = classes[p.classId].find(candidate => candidate.id === skillId);
      const slots = spec.ultimate ? [] : ['Q', 'E', 'C'];
      if (slot !== null && !slots.includes(slot)) return error('SLOT_INVALID', '스킬에 맞는 슬롯을 선택하세요.');
      if (skill.slot === slot) return { ok: true, data: { skillId, slot } };

      const replaced = slot === null ? null : skills.find(owned => owned.slot === slot);
      if (replaced) replaced.slot = null;
      skill.slot = slot;

      p.augmentPending = true;
      try {
        await storage.saveSkillSlot?.({ runId: room.runId, userId, skillId, slot });
        p.skills = skills;
        if (p.socketId) io.to(p.socketId).emit('skill:changed', { skills });
      } finally {
        p.augmentPending = false;
      }
      return { ok: true, data: { skillId, slot } };
    });
    action('chest:open', async (room, p, { attemptId }) => {
      if (attemptId !== room.attemptId || !p.hp) return invalid();
      if (room.reward && room.reward.kind !== 'AUGMENT') return { ok: true, data: room.reward };
      if (room.phase !== 'loot' || isBossStage(room.stage) || room.pendingReward) return invalid();
      if (storage.openGroundLoot && room.stage >= 5) {
        if (room.groundDrop) return { ok: true, data: room.groundDrop };
        const distancePx = distance(p, room.chest);
        if (distancePx > 60) return tooFar();
        room.pendingReward = true;
        try {
          const classes = [...new Set([...room.members.values()].filter(member => !member.left && member.classId)
            .map(member => member.classId))];
          const drop = await storage.openGroundLoot({ runId: room.runId, stage: room.stage, userId,
            attemptId, distancePx, classes, random });
          applyGroundDrop(room, drop);
          return { ok: true, data: room.groundDrop };
        } finally { room.pendingReward = false; }
      }
      if (distance(p, room.chest) > 140) return tooFar();
      const players = [...room.members.values()].filter(member => !member.left);
      const classIds = Object.keys(classes).filter(id => !players.some(member => member.classId === id));
      const eligible = room.stage <= 4 ? players.filter(member => member.classId === null) : players;
      if (!eligible.length || (room.stage <= 4 && !classIds.length)) return invalid();
      const selected = eligible[Math.floor(random() * eligible.length)];
      let reward = { runId: room.runId, stage: room.stage, attemptId, recipientId: selected.userId,
        openedBy: p.userId };
      if (room.stage <= 4) {
        reward.kind = 'CLASS';
        reward.classId = classIds[Math.floor(random() * classIds.length)];
      } else {
        reward.kind = 'ITEM';
        reward.weapon = storage.rollWeapon(selected.classId, random);
        reward.classId = null;
        reward.itemId = reward.weapon.weaponDefId;
        reward.inventoryId = attemptId;
      }
      room.pendingReward = true;
      try {
        reward = await storage.saveLoot(reward);
        const recipient = room.members.get(reward.recipientId);
        if (reward.kind === 'CLASS') {
          recipient.classId = reward.classId;
          recipient.skills = [];
          const stats = heroStats[recipient.classId];
          Object.assign(recipient, { maxHp: stats.hp, hp: stats.hp, maxMp: stats.mp, mp: stats.mp, speed: stats.speed });
        } else {
          recipient.inventory.push({ ...reward.weapon, inventoryId: reward.inventoryId });
        }
        room.reward = reward;
        emit(room, 'loot:result', reward);
        transition(room);
        return { ok: true, data: reward };
      } finally {
        room.pendingReward = false;
      }
    });
    action('loot:pickup', async (room, p, { attemptId, rewardId }) => {
      if (attemptId !== room.attemptId || !p.hp || !room.groundDrop || String(rewardId) !== String(room.groundDrop.rewardId)) return invalid();
      if (room.reward?.kind === 'ITEM' && room.reward.recipientId === p.userId) return { ok: true, data: room.reward };
      if (room.phase !== 'loot' || room.pendingReward || room.reward) return invalid();
      const drop = room.groundDrop;
      if (drop.weapon?.classId !== p.classId) return error('CLASS_MISMATCH', '같은 직업만 무기를 주울 수 있습니다.');
      const distancePx = distance(p, drop);
      if (distancePx > 50) return tooFar();
      room.pendingReward = true;
      try {
        const claimed = await storage.pickupGroundLoot({ runId: room.runId, userId, rewardId: drop.rewardId, dbAttemptId: drop.dbAttemptId, distancePx });
        room.reward = { ...drop, ...claimed, recipientId: userId, openedBy: drop.openedBy ?? userId, inventoryId: String(claimed.inventoryId) };
        p.inventory.push({ ...drop.weapon, inventoryId: room.reward.inventoryId });
        emit(room, 'loot:result', room.reward);
        transition(room);
        return { ok: true, data: room.reward };
      } finally { room.pendingReward = false; }
    });

    action('loot:equip', async (room, p, { inventoryId }) => {
      if (room.pendingReward || !['combat', 'portal', 'loot'].includes(room.phase)) return invalid();
      const weapon = p.inventory.find(item => item.inventoryId === inventoryId);
      if (!weapon) return invalid();
      room.pendingReward = true;
      try {
        if (room.mode !== 'PRACTICE') await storage.equipLoot?.({ runId: room.runId, userId, inventoryId });
      } finally {
        room.pendingReward = false;
      }
      p.weapon = weapon;
      p.maxHp = maxHealth(p);
      p.hp = Math.min(p.hp, p.maxHp);
      return ok;
    });
    action('chat', (room, p, { message }) => {
      if (typeof message !== 'string' || !message.trim() || message.trim().length > 140) {
        return error('BAD_REQUEST', '채팅은 1~140자로 입력하세요.');
      }
      const now = Date.now();
      if (now - (p.lastChatAt ?? 0) < 700) return error('RATE_LIMIT', '잠시 후 다시 보내세요.');
      p.lastChatAt = now;
      emit(room, 'chat', { userId: p.userId, nick: p.nickname, message: message.trim() });
      return ok;
    });
    bind('ping', ({ t }) => { socket.emit('pong', { t, serverTime: Date.now() }); });
    socket.on('disconnect', () => {
      const room = roomForUser();
      const p = playerFor(room);
      if (p?.socketId !== socket.id) return;
      if (room.status === 'waiting') leave(room, p);
      else {
        p.socketId = null;
        p.target = null;
        p.direction = null;
        p.expires = Date.now() + reconnectMs;
      }
    });
  });

  return {
    getRewardInteraction({ runId, actorId, rewardId, attemptId }) {
      const room = rewardRoom(runId);
      const player = room?.members.get(Number(actorId));
      if (!player?.socketId || player.hp <= 0 || room.phase !== 'loot' || !room.chest ||
        String(room.groundReward?.rewardId) !== String(rewardId) ||
        String(room.groundReward?.attemptId) !== String(attemptId)) return null;
      return { attemptId, distancePx: distance(player, room.chest) };
    },
    async onRewardCommitted({ action, runId, result }) {
      const room = rewardRoom(runId);
      if (action !== 'claimReward' || !room || room.phase !== 'loot' || result.kind !== 'ITEM' ||
        !['DROPPED', 'SKIPPED'].includes(result.status) ||
        String(room.groundReward?.rewardId) !== String(result.rewardId)) return;
      const attempt = room.attemptId;
      const drop = await storage.readGroundLoot(runId, result.rewardId);
      if (room.attemptId === attempt) applyGroundDrop(room, drop);
    },
    stop: () => clearInterval(timer),
    list: () => [...rooms.values()].filter(r => r.status === 'waiting' && occupiedSeats(r) < maxMembers).map(r => ({
      roomId: r.id, roomCode: r.code, title: r.title, hostNickname: r.members.get(r.host)?.nickname ?? r.hostNickname,
      members: occupiedSeats(r), maxMembers, classes: [...r.members.values()].map(p => p.classId).filter(Boolean),
      createdAt: new Date(r.createdAt).toISOString(),
    })),
    async create(user, title) {
      if (membership.has(user.userId)) return invalid();
      if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.trim().length > 20)) {
        return error('BAD_REQUEST', '방 제목은 1~20자입니다.');
      }
      const code = generateRoomCode(roomIdsByCode);
      if (!code) return error('ROOM_CODE_UNAVAILABLE', '방 코드를 만들 수 없습니다. 다시 시도하세요.');
      const id = 'r_' + randomUUID();
      const room = { id, code, unityCombat: true, title: title?.trim() ?? code, host: user.userId,
        hostNickname: user.nickname, createdAt: Date.now(), members: new Map(), status: 'waiting', tick: 0, stage: 1, stages: [] };
      membership.set(user.userId, id);
      roomIdsByCode.set(code, id);
      try {
        await storage.createRoom({ roomId: id, hostUserId: user.userId, createdAt: new Date(room.createdAt).toISOString() });
      } catch (err) {
        membership.delete(user.userId);
        roomIdsByCode.delete(code);
        throw err;
      }
      rooms.set(id, room);
      return { ok: true, data: { roomId: id, roomCode: code } };
    },
  };
}
