import { initSkeleton, stepSkeleton } from './skeletons.js';

const spawn = [[590, 560], [690, 560], [550, 540], [730, 540]];
export const mapSize = { width: 1280, height: 720 };
export const center = { x: 640, y: 420 };
export const clampPosition = (x, y) => ({
  x: Math.max(110, Math.min(1170, x)),
  y: Math.max(205, Math.min(610, y)),
});
export const heroStats = {
  unassigned: { hp: 100, mp: 40, speed: 175, range: 30, damage: 6 },
  swordsman: { hp: 140, mp: 50, speed: 185, range: 34, damage: 16 },
  tank: { hp: 200, mp: 50, speed: 165, range: 30, damage: 11 },
  mage: { hp: 95, mp: 110, speed: 170, range: 300, damage: 14, ranged: true },
  archer: { hp: 110, mp: 70, speed: 185, range: 340, damage: 12, ranged: true },
};
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const tiers = [
  { hp: 180, bossHp: 1200 },
  { hp: 350, bossHp: 1450, speed: 105, primary: 'slimeSlam', alternate: 'slimeAcid' },
  { hp: 515, bossHp: 1750, speed: 80, primary: 'golemQuake', alternate: 'golemRockfall' },
  { hp: 680, bossHp: 2050, speed: 135, primary: 'wolfPounce', alternate: 'wolfHowl' },
];
export const lastPlayableStage = tiers.length * 10;
export const isBossStage = stage => stage % 10 === 0;
export const patterns = {
  wolfPounce: { warn: 0.65, act: 0.35, range: 110, damage: 17, interval: 0.35, lunge: true },
  wolfHowl: { warn: 0.95, act: 0.35, range: 215, interval: 0.35, slow: 2.5 },
  golemQuake: { warn: 1.1, act: 0.35, range: 165, damage: 18, interval: 0.35 },
  golemRockfall: { warn: 1.0, act: 0.65, range: 115, damage: 10, interval: 0.3 },
  slimeSlam: { warn: 0.9, act: 0.35, range: 135, damage: 15, interval: 0.35 },
  slimeAcid: { warn: 0.8, act: 0.8, range: 125, damage: 6, interval: 0.25 },
  strike: { range: 135, damage: 8, interval: 0.4 },
  fire: { warn: 0.9, act: 1.2, range: 820, damage: 6, interval: 0.25 },
  tail: { warn: 0.8, act: 0.4, range: 330, damage: 25, interval: 0.4 },
  roar: { warn: 0.8, act: 1.4, range: 620, interval: 1.4, slow: 3 },
};

export function resetStage(room) {
  room.phase = 'combat';
  room.reward = null;
  room.boss = null;
  room.chest = null;
  room.combo = null;
  room.phaseTime = 0;
  [...room.members.values()].forEach((p, i) => {
    if (p.left) return;
    [p.x, p.y] = spawn[i];
    p.target = null;
    p.direction = null;
    p.hp = p.maxHp;
    p.seq = -1;
    p.inputs = [];
    p.attackCd = 0;
    p.attackMotion = 0;
    p.castLockedUntil = 0;
    p.castMotion = null;
    p.shield = 0;
    p.buffs = {};
    for (const slot of Object.keys(p.cd)) p.cd[slot] = 0;
    if (p.mp !== null) p.mp = p.maxMp ?? 100;
  });
}

export function beginBoss(room) {
  const tier = tiers[Math.floor((room.stage - 1) / 10)];
  const stageNo = (room.stage - 1) % 10 + 1;
  const maxHp = isBossStage(room.stage) ? tier.bossHp : tier.hp + 60 * (stageNo - 1);
  room.boss = { x: 640, y: 330, dir: 0, hp: maxHp, maxHp, state: 'spawn',
    anim: 'idle', elapsed: 0, nextAttack: 4, pattern: null };
  room.boss.id = 'boss';
  room.adds = [];
  room.addCount = 0;
  if (room.unityCombat && room.stage <= 10) initSkeleton(room.boss, room.stage);
  room.phase = 'combat';
  room.skillHits = [];
  room.projectiles = [];
  return { stage: room.stage, bossMaxHp: maxHp, spawnIn: 2.6 };
}

export function beginPractice(room, random) {
  const available = [1, 2, 3, 4, 5, 8, 9];
  room.practiceWave = (room.practiceWave ?? 0) + 1;
  const enemies = Array.from({ length: 4 }, (_, i) => {
    const [monsterId] = available.splice(Math.floor(random() * available.length), 1);
    const enemy = { id: 'practice-' + room.practiceWave + '-' + i, x: 820 + (i % 2) * 160,
      y: 280 + Math.floor(i / 2) * 180, elapsed: 0, state: 'idle', anim: 'idle' };
    initSkeleton(enemy, monsterId);
    Object.assign(enemy, { hp: 400, maxHp: 400, damage: Math.round(enemy.damage * 0.4), damageScale: 0.4 });
    return enemy;
  });
  [room.boss, ...room.adds] = enemies;
  room.skillHits = [];
  room.projectiles = [];
  room.phase = 'combat';
  room.phaseTime = 0;
  for (const player of room.members.values()) {
    player.castMotion = null;
    player.castLockedUntil = 0;
  }
  return { stage: room.stage, spawnIn: 0 };
}

const comboTiming = { beam: 2.4, damage: 3.3, end: 4.6, protection: 5.2 };

export function hasComboParty(room) {
  const party = [...room.members.values()].filter(player => !player.left);
  return party.length === 4 && new Set(party.map(player => player.classId)
    .filter(classId => classId && classId !== 'unassigned')).size === 4;
}

export function startCombo(room, player, comboId, emit) {
  if (!player.hp || room.phase !== 'combat' || room.combo ||
      (room.mode !== 'PRACTICE' && room.boss.elapsed < 3.5)) return 'INVALID_STATE';
  if (!hasComboParty(room)) return 'INVALID_STATE';
  const tank = [...room.members.values()].find(member => member.classId === 'tank' && member.hp > 0 && member.socketId);
  if (!tank) return 'INVALID_STATE';
  if ((room.comboGauge ?? 0) < 100) return 'GAUGE';

  room.comboGauge = 0;
  room.combo = { comboId, ownerId: tank.userId, cx: tank.x, cy: tank.y, elapsed: 0, phase: 'guard', player };
  for (const member of room.members.values()) {
    if (member.hp > 0) member.buffs.comboProtection = comboTiming.protection;
  }
  emit('combo_started', { comboId, ownerId: tank.userId, durationMs: comboTiming.end * 1000 });
  return null;
}

function updateCombo(room, dt, emit, random) {
  const combo = room.combo;
  if (!combo) return;
  if (room.phase !== 'combat') {
    room.combo = null;
    return;
  }
  combo.elapsed += dt;
  if (combo.elapsed + 1e-9 >= comboTiming.end) {
    room.combo = null;
    return;
  }
  if (combo.phase === 'guard' && combo.elapsed + 1e-9 >= comboTiming.beam) {
    const target = activeEnemies(room)[0];
    if (target) Object.assign(combo, { phase: 'fire', tx: target.x, ty: target.y });
  }
  if (combo.phase === 'fire' && !combo.hit && combo.elapsed + 1e-9 >= comboTiming.damage) {
    combo.hit = true;
    for (const enemy of activeEnemies(room)) {
      const boss = enemy === room.boss && room.mode !== 'PRACTICE' && isBossStage(room.stage);
      damageEnemy(room, enemy, combo.player, null, {
        damage: boss ? enemy.maxHp * 0.18 : 400, range: Infinity, raw: true, noComboCharge: true,
      }, emit, random);
    }
    emit('combo_resolved', { comboId: combo.comboId, success: true });
  }
}

function move(entity, to, amount) {
  const d = distance(entity, to);
  if (!d) return;
  entity.x += (to.x - entity.x) * Math.min(1, amount / d);
  entity.y += (to.y - entity.y) * Math.min(1, amount / d);
}

function advanceProjectiles(room, dt, emit, random) {
  const boss = room.boss;
  const flying = [];
  for (const shot of room.projectiles) {
    const step = Math.min(shot.remaining, shot.speed * dt);
    const offsetX = boss.x - shot.x;
    const offsetY = boss.y - shot.y;
    const closest = Math.max(0, Math.min(step, offsetX * shot.dx + offsetY * shot.dy));
    const hits = Math.hypot(offsetX - closest * shot.dx, offsetY - closest * shot.dy) <= shot.radius;
    const travel = hits ? closest : step;
    shot.x += shot.dx * travel;
    shot.y += shot.dy * travel;
    shot.remaining -= travel;

    if (!hits && shot.remaining > 0) {
      flying.push(shot);
      continue;
    }
    if (shot.explosion) emit('fx:explosion', { x: shot.x, y: shot.y, radius: shot.explosion });
    if (hits || (shot.explosion && distance(boss, shot) <= shot.explosion)) {
      damageBoss(room, shot.player, null, { damage: shot.damage, range: Infinity }, emit, random);
      if (room.phase !== 'combat') return;
    }
  }
  room.projectiles = flying;
}

export function tick(room, dt, emit, random = Math.random) {
  room.tick++;
  room.phaseTime += dt;
  for (const p of room.members.values()) {
    for (const key of Object.keys(p.cd)) p.cd[key] = Math.max(0, p.cd[key] - dt);
    for (const key of Object.keys(p.buffs)) p.buffs[key] = Math.max(0, p.buffs[key] - dt);
    p.attackCd = Math.max(0, p.attackCd - dt);
    p.attackMotion = Math.max(0, (p.attackMotion ?? 0) - dt);
    if (p.mp !== null) p.mp = Math.min(p.maxMp ?? 100, p.mp + 5 * dt);
    const cast = p.castMotion;
    if (cast && room.phase === 'combat' && p.hp > 0) {
      const elapsed = room.boss.elapsed - cast.at;
      const windows = cast.leaps.length ? cast.leaps : [[0.1, 0.55]];
      if (cast.leap) for (const [start, end] of windows) {
        const time = Math.max(0, Math.min(end, elapsed + dt) - Math.max(start, elapsed));
        const travel = time * cast.leap / (windows.length * (end - start));
        Object.assign(p, clampPosition(p.x - Math.cos(cast.angle) * travel, p.y - Math.sin(cast.angle) * travel));
      }
      if (elapsed >= cast.until) p.castMotion = null;
    }
    const canMove = p.socketId && p.hp > 0 &&
      (room.phase !== 'combat' || (room.boss?.elapsed ?? 0) >= (p.castLockedUntil ?? 0));
    if (canMove && p.direction) {
      const speed = (p.buffs.slow > 0 ? 0.4 : 1) * (p.speed ?? 175) *
        (1 + (p.weapon?.spd ?? 0) / 100) * (p.buffs.zerk > 0 ? 1.5 : 1);
      if (p.direction.x) p.face = Math.sign(p.direction.x);
      Object.assign(p, clampPosition(p.x + p.direction.x * speed * dt, p.y + p.direction.y * speed * dt));
    }
    if (canMove && p.target) {
      p.face = p.target.x >= p.x ? 1 : -1;
      move(p, p.target, (p.buffs.slow > 0 ? 0.4 : 1) * (p.speed ?? 280) * (1 + (p.weapon?.spd ?? 0) / 100) * (p.buffs.zerk > 0 ? 1.5 : 1) * dt);
      if (distance(p, p.target) < 1) p.target = null;
    }
  }
  updateCombo(room, dt, emit, random);
  if (room.phase === 'practice-rest') {
    if (room.phaseTime + 1e-9 >= 1.5) beginPractice(room, random);
    return;
  }
  if (room.phase === 'cleared' && room.phaseTime >= 1.4) {
    room.phase = 'loot';
    if (!isBossStage(room.stage)) {
      for (const player of room.members.values()) {
        if (player.left || player.hp > 0) continue;
        player.hp = Math.max(1, Math.ceil(player.maxHp * 0.4));
        emit('player:revived', { userId: player.userId, hp: player.hp });
      }
      room.chest = { ...center };
      emit('chest:spawn', room.chest);
    }
  }
  if (room.phase !== 'combat') return;
  const boss = room.boss;
  boss.elapsed += dt;
  while (room.skillHits[0]?.at <= boss.elapsed) {
    const hit = room.skillHits.shift();
    if (!hit.locked && hit.player.hp <= 0) continue;
    if (hit.apply) hit.apply(emit, random);
    else if (hit.aim) {
      const enemies = activeEnemies(room).sort((a, b) => distance(hit.player, a) - distance(hit.player, b));
      const targets = enemies.filter(enemy => basicAttackHits(enemy, hit.player, hit.aim, hit.stats));
      const pointed = hit.stats.ranged ? targets.filter(enemy => clickHitsBody(enemy, hit.aim)) : [];
      const selected = !hit.stats.ranged ? targets : pointed.length ? pointed.sort((a, b) =>
        bodyClickDistance(a, hit.aim) - bodyClickDistance(b, hit.aim)).slice(0, 1)
        : targets.sort((a, b) => rayContact(a, hit.player, hit.aim) - rayContact(b, hit.player, hit.aim)).slice(0, 1);
      for (const enemy of selected) damageEnemy(room, enemy, hit.player, null, hit, emit, random);
    } else damageBoss(room, hit.player, null, hit, emit, random);
    if (room.phase !== 'combat') return;
  }
  advanceProjectiles(room, dt, emit, random);
  if (room.phase !== 'combat' || (room.mode !== 'PRACTICE' && boss.elapsed < 2.6)) return;
  const targets = [...room.members.values()].filter(p => !p.left && p.hp > 0);
  if (room.unityCombat && room.stage <= 10) {
    const hurt = (player, amount, source) => hurtPlayer(room, player, amount, source, emit);
    for (const enemy of activeEnemies(room)) {
      if (enemy !== boss) enemy.elapsed += dt;
      stepSkeleton(room, enemy, dt, targets, hurt, emit, clampPosition, move);
    }
    if (room.mode === 'PRACTICE' ? !activeEnemies(room).length : boss.hp <= 0) finishCombat(room, emit);
    return;
  }
  if (boss.elapsed < (boss.stunUntil ?? 0)) return;
  const target = targets.sort((a, b) => distance(boss, a) - distance(boss, b))[0];
  if (!target) return;
  if (boss.pattern) {
    const p = boss.pattern;
    const spec = patterns[p.kind];
    if (boss.elapsed >= p.end) {
      boss.pattern = null;
      boss.nextAttack = boss.elapsed + 1.5 + random();
      boss.state = 'idle';
      boss.anim = 'idle';
      return;
    }
    if (boss.elapsed < p.nextHit) return;
    boss.state = 'attack';
    p.nextHit += spec.interval;
    if (spec.lunge && !p.lunged) {
      boss.x = p.impact.x;
      boss.y = p.impact.y;
      p.lunged = true;
      emit('boss:dash', { x: boss.x, y: boss.y });
    }
    for (const player of targets) {
      if (distance(p.impact ?? boss, player) > spec.range) continue;
      const angle = Math.atan2(player.y - boss.y, player.x - boss.x);
      if (p.kind === 'fire' && Math.cos(angle - p.angle) < Math.cos(Math.PI / 6)) continue;
      if (player.buffs.dashInvulnerable > 0 || player.buffs.comboProtection > 0) continue;
      if (spec.slow) {
        player.buffs.slow = Math.max(player.buffs.slow ?? 0, spec.slow);
        continue;
      }
      hurtPlayer(room, player, spec.damage, 'boss', emit);
    }
    return;
  }
  const angle = Math.atan2(target.y - boss.y, target.x - boss.x);
  boss.dir = (Math.round(angle * 4 / Math.PI) + 8) % 8;
  const tier = tiers[Math.floor((room.stage - 1) / 10)];
  if (tier.primary) {
    const slow = boss.elapsed < (boss.slowUntil ?? 0) ? 0.5 : 1;
    if (distance(boss, target) > 105) move(boss, target, tier.speed * slow * dt);
    if (boss.elapsed < boss.nextAttack) return;
    const kind = isBossStage(room.stage) && boss.lastPattern === tier.primary ? tier.alternate : tier.primary;
    const spec = patterns[kind];
    const point = kind === 'wolfHowl' ? boss : target;
    const impact = { x: point.x, y: point.y };
    boss.lastPattern = kind;
    boss.pattern = { kind, impact, nextHit: boss.elapsed + spec.warn, end: boss.elapsed + spec.warn + spec.act };
    boss.state = 'warn';
    boss.anim = kind;
    emit('boss:attack', { kind, warn: spec.warn, act: spec.act, ...impact, angle, range: spec.range });
    return;
  }
  if (!isBossStage(room.stage)) {
    if (distance(boss, target) > 100) move(boss, target, 105 * (boss.elapsed < (boss.slowUntil ?? 0) ? 0.5 : 1) * dt);
    if (boss.elapsed < boss.nextAttack) return;
    boss.pattern = { kind: 'strike', angle, nextHit: boss.elapsed + 0.65, end: boss.elapsed + 1.05 };
    boss.state = 'warn';
    boss.anim = 'strike';
    emit('boss:attack', { kind: 'strike', warn: 0.65, act: 0.4, x: boss.x, y: boss.y, angle, range: 135 });
    return;
  }
  if (distance(boss, target) > 150) move(boss, target, 115 * (boss.elapsed < (boss.slowUntil ?? 0) ? 0.5 : 1) * dt);
  if (boss.elapsed < boss.nextAttack) return;
  const roll = random();
  let kind = distance(boss, target) <= 380
    ? (roll < 0.4 ? 'fire' : roll < 0.78 ? 'tail' : 'roar')
    : (roll < 0.72 ? 'fire' : 'roar');
  if (kind === boss.lastPattern) kind = kind === 'fire' ? 'roar' : 'fire';
  const { warn, act, range } = patterns[kind];
  boss.lastPattern = kind;
  boss.pattern = { kind, angle, nextHit: boss.elapsed + warn, end: boss.elapsed + warn + act };
  boss.state = 'warn';
  boss.anim = kind;
  emit('boss:attack', { kind, warn, act, x: boss.x, y: boss.y, angle, range });
}

export function activeEnemies(room) {
  return [room.boss, ...(room.adds ?? [])].filter(enemy => enemy?.hp > 0);
}

function hurtPlayer(room, player, amount, sourceId, emit, linked = false) {
  if (player.buffs.dashInvulnerable > 0 || player.buffs.comboProtection > 0) return;
  const cast = player.castMotion;
  if (cast?.invuln.length) {
    const elapsed = room.boss.elapsed - cast.at;
    if (elapsed >= cast.invuln[0] && elapsed <= cast.invuln[1]) return;
  }
  if (!linked && player.buffs.link > 0) {
    const ally = room.members.get(player.linkTo);
    if (ally?.hp > 0 && ally !== player) {
      const shared = Math.round(amount * player.linkShare);
      hurtPlayer(room, ally, shared, sourceId, emit, true);
      amount -= shared;
    }
  }
  const source = activeEnemies(room).find(enemy => enemy.id === sourceId);
  if (source && player.buffs.reflect > 0) {
    damageEnemy(room, source, player, null, { damage: amount * player.reflect, range: Infinity, raw: true }, emit);
  }
  const reduction = player.buffs.zerk > 0 ? 0.5 : player.buffs.reduction > 0 ? 1 - player.reduction : 1;
  const absorbed = player.buffs.shield > 0 ? Math.min(player.shield, amount * reduction) : 0;
  if (absorbed) player.shield -= absorbed;
  const damage = Math.min(player.hp, amount * reduction - absorbed);
  if (damage <= 0) return;
  player.hp -= damage;
  emit('fx:hit', { sourceId, target: player.userId, hpAfter: Math.ceil(player.hp), amount: damage,
    crit: false, heal: false, x: player.x, y: player.y });
  if (player.hp > 0) return;
  player.deaths++;
  player.target = null;
  player.direction = null;
  emit('player:dead', { userId: player.userId });
}

function bodyClickDistance(enemy, aim) {
  return Math.hypot(aim.x - enemy.x, aim.y - Math.max(enemy.y - 72, Math.min(enemy.y, aim.y)));
}

function clickHitsBody(enemy, aim) {
  return bodyClickDistance(enemy, aim) <= (enemy.radius ?? 28) + 26;
}

function rayContact(enemy, player, aim) {
  const angle = Math.atan2(aim.y - (player.y - 32), aim.x - player.x);
  const dx = enemy.x - player.x, dy = enemy.y - player.y;
  const along = dx * Math.cos(angle) + dy * Math.sin(angle);
  const offset = dx * Math.sin(angle) - dy * Math.cos(angle);
  return Math.max(0, along - Math.sqrt(Math.max(0, (enemy.radius ?? 28) ** 2 - offset ** 2)));
}

function basicAttackHits(boss, player, aim, stats) {
  const radius = boss.radius ?? 28;
  if (!stats.ranged) {
    const angle = Math.atan2(aim.y - player.y, aim.x - player.x);
    const targetAngle = Math.atan2(boss.y - player.y, boss.x - player.x);
    const d = distance(player, boss);
    return d <= stats.range + 16 + 12 + radius && (d <= radius || Math.cos(angle - targetAngle) >= Math.cos(1));
  }
  if (distance(player, boss) > stats.range + radius) return false;
  if (clickHitsBody(boss, aim)) return true;
  const dy = aim.y - (player.y - 32);
  const dx = aim.x - player.x;
  const angle = Math.atan2(dy, dx);
  const bodyX = boss.x - player.x;
  const bodyOffsetY = boss.y - player.y;
  const along = bodyX * Math.cos(angle) + bodyOffsetY * Math.sin(angle);
  return along >= 0 && along <= stats.range + radius &&
    Math.abs(bodyX * Math.sin(angle) - bodyOffsetY * Math.cos(angle)) <= radius;
}

export function queueBasicAttack(room, player, aim) {
  const stats = heroStats[player.classId ?? 'unassigned'];
  const damage = stats.damage + (player.weapon?.atk ?? 0) * 0.45 + (player.level - 1) * 2;
  const unassigned = player.classId === null;
  player.attackCd = unassigned ? 0.95 : 0.7;
  player.attackMotion = unassigned ? 0.55 : 0.48;
  for (const delay of unassigned ? [0.2, 0.55] : [0.2]) {
    room.skillHits.push({ player, aim, stats, at: room.boss.elapsed + delay, damage, range: Infinity, basic: true });
  }
  room.skillHits.sort((a, b) => a.at - b.at);
}

export function castBossSkill(room, player, aim, spec, skillLevel, emit, random = Math.random) {
  if (spec.buff) {
    player.buffs.zerk = spec.buff;
    return;
  }

  if (spec.thirst) {
    player.buffs.thirst = spec.thirst;
    return;
  }

  const scale = 1 + (skillLevel - 1) * 0.15;
  const boss = room.boss;
  if (spec.dash) {
    move(player, clampPosition(aim.x, aim.y), spec.dash);
    player.target = null;
    player.direction = null;
    if (spec.invulnerable) player.buffs.dashInvulnerable = spec.invulnerable;
    emit('player:dash', { userId: player.userId, x: player.x, y: player.y });
  }

  if (spec.projectile) {
    const { speed, radius, count = 1, spread = 0, explosion } = spec.projectile;
    const direction = distance(player, aim) > 0
      ? Math.atan2(aim.y - player.y, aim.x - player.x)
      : player.face === -1 ? Math.PI : 0;
    const range = explosion ? Math.min(spec.range, distance(player, aim)) : spec.range;
    for (let index = 0; index < count; index++) {
      const angle = direction + (index - (count - 1) / 2) * spread;
      room.projectiles.push({ player, x: player.x, y: player.y, dx: Math.cos(angle), dy: Math.sin(angle),
        remaining: range, speed, radius, explosion, damage: spec.damage * scale / count });
      emit('fx:projectile', { userId: player.userId, skillId: spec.code, x: player.x, y: player.y,
        angle, speed, range });
    }
    return;
  }

  const damage = spec.damage * scale / (spec.spin?.count ?? 1);
  const landed = damageBoss(room, player, spec.spin ? null : aim, { damage, range: spec.range }, emit, random);
  if (room.phase !== 'combat') return;

  if (landed && spec.slow) {
    boss.slowUntil = Math.max(boss.slowUntil ?? 0, boss.elapsed + spec.slow);
    emit('boss:slowed', { duration: spec.slow });
  }

  if (landed && spec.stun) {
    boss.stunUntil = Math.max(boss.stunUntil ?? 0, boss.elapsed + spec.stun);
    boss.pattern = null;
    boss.state = 'idle';
    boss.anim = 'idle';
    boss.nextAttack = Math.max(boss.nextAttack, boss.stunUntil);
    emit('boss:stunned', { duration: spec.stun });
  }

  const followUp = spec.spin
    ? { count: spec.spin.count - 1, interval: spec.spin.interval, damage, range: spec.range, locked: false }
    : landed && spec.followUp && { ...spec.followUp, damage: spec.followUp.damage * scale, range: Infinity, locked: true };
  if (!followUp) return;
  for (let step = 1; step <= followUp.count; step++) {
    room.skillHits.push({ player, at: boss.elapsed + step * followUp.interval,
      damage: followUp.damage, range: followUp.range, locked: followUp.locked });
  }
  room.skillHits.sort((a, b) => a.at - b.at);
}

export function damageBoss(room, player, aim, spec, emit, random = Math.random) {
  return damageEnemy(room, room.boss, player, aim, spec, emit, random);
}

export function damageEnemy(room, boss, player, aim, spec, emit, random = Math.random) {
  if (room.phase !== 'combat' || boss.hp <= 0 || (room.mode !== 'PRACTICE' && room.boss.elapsed < 3.5) || distance(player, boss) > spec.range ||
      (aim && distance(boss, aim) > 110)) return false;
  const crit = random() < (player.weapon?.crit ?? 0) / 100;
  const damage = Math.min(boss.hp, Math.round(spec.damage * (1 - (boss.damageReduction ?? 0)) * (spec.raw || spec.basic ? 1 : 1 + (player.weapon?.atk ?? 0) / 100) *
    (player.buffs.zerk > 0 ? 1.8 : 1) * (crit ? 1.8 : 1)));
  boss.hp -= damage;
  player.totalDamage += damage;
  if (!spec.noComboCharge && damage > 0 && room.members?.get(player.userId) === player && hasComboParty(room)) {
    room.comboGauge = Math.min(100, (room.comboGauge ?? 0) + damage * 0.045);
  }
  const event = { target: boss.id ?? 'boss', amount: damage, crit, heal: false, x: boss.x, y: boss.y };
  if (room.unityCombat) Object.assign(event, { sourceId: player.userId, hpAfter: Math.ceil(boss.hp) });
  emit('fx:hit', event);
  const lifesteal = (player.weapon?.vamp ?? 0) + (player.buffs.thirst > 0 ? 25 : 0);
  const heal = player.hp > 0 ? Math.min(player.maxHp - player.hp, damage * lifesteal / 100) : 0;
  if (heal > 0) {
    player.hp += heal;
    emit('fx:hit', { target: player.userId, amount: heal, crit: false, heal: true, x: player.x, y: player.y });
  }
  if (boss.hp > 0) return true;
  Object.assign(boss, { state: 'dead', action: null, telegraph: null });
  if (room.mode === 'PRACTICE' ? !activeEnemies(room).length : boss === room.boss) finishCombat(room, emit);
  return true;
}

function finishCombat(room, emit) {
  if (room.mode === 'PRACTICE') {
    room.skillHits.length = 0;
    room.projectiles.length = 0;
    room.phase = 'practice-rest';
    room.phaseTime = 0;
    return;
  }
  const boss = room.boss;
  for (const add of room.adds ?? []) Object.assign(add, { hp: 0, state: 'dead', action: null, telegraph: null });
  room.skillHits.length = 0;
  room.projectiles.length = 0;
  room.phase = 'cleared';
  room.phaseTime = 0;
  const clear = { stage: room.stage, bossMaxHp: boss.maxHp, clearTimeSec: Math.ceil(boss.elapsed) };
  room.stages.push(clear);
  emit('boss:dead', { stage: room.stage, x: boss.x, y: boss.y, clearTimeSec: clear.clearTimeSec });
}
