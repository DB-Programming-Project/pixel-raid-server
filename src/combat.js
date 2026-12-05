const spawn = [[750, 690], [850, 690], [710, 670], [890, 670]];
export const center = { x: 800, y: 550 };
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

export function insideBarrier(room, player) {
  if (!room.barrier || room.boss.elapsed >= room.barrier.expiresAt) return false;
  const owner = room.members.get(room.barrier.ownerId);
  return Boolean(owner?.socketId && owner.hp > 0 && distance(room.barrier, player) <= room.barrier.radius);
}

export function resetStage(room) {
  room.phase = 'combat';
  room.reward = null;
  room.boss = null;
  room.chest = null;
  room.barrier = null;
  room.combo = null;
  room.coopGaugeSpent = 0;
  room.coopDamage = 0;
  room.phaseTime = 0;
  [...room.members.values()].forEach((p, i) => {
    if (p.left) return;
    [p.x, p.y] = spawn[i];
    p.target = null;
    p.hp = p.maxHp;
    p.seq = -1;
    p.inputs = [];
    p.attackCd = 0;
    p.buffs = {};
    for (const slot of Object.keys(p.cd)) p.cd[slot] = 0;
    if (p.mp !== null) p.mp = 100;
  });
}

export function beginBoss(room) {
  const tier = tiers[Math.floor((room.stage - 1) / 10)];
  const stageNo = (room.stage - 1) % 10 + 1;
  const maxHp = isBossStage(room.stage) ? tier.bossHp : tier.hp + 60 * (stageNo - 1);
  room.boss = { x: 800, y: 380, dir: 0, hp: maxHp, maxHp, state: 'spawn',
    anim: 'idle', elapsed: 0, nextAttack: 4, pattern: null };
  room.phase = 'combat';
  room.skillHits = [];
  room.projectiles = [];
  return { stage: room.stage, bossMaxHp: maxHp, spawnIn: 2.6 };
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
    if (p.mp !== null) p.mp = Math.min(100, p.mp + 5 * dt);
    if (p.socketId && p.hp > 0 && p.target) {
      p.face = p.target.x >= p.x ? 1 : -1;
      move(p, p.target, (p.buffs.slow > 0 ? 112 : 280) * (1 + (p.weapon?.spd ?? 0) / 100) * (p.buffs.zerk > 0 ? 1.5 : 1) * dt);
      if (distance(p, p.target) < 1) p.target = null;
    }
  }
  if (room.phase === 'cleared' && room.phaseTime >= 1.4) {
    room.phase = 'loot';
    if (!isBossStage(room.stage)) {
      room.chest = { x: room.boss.x, y: room.boss.y };
      emit('chest:spawn', room.chest);
    }
  }
  if (room.phase !== 'combat') return;
  const boss = room.boss;
  boss.elapsed += dt;
  while (room.skillHits[0]?.at <= boss.elapsed) {
    const hit = room.skillHits.shift();
    if (!hit.locked && hit.player.hp <= 0) continue;
    damageBoss(room, hit.player, null, hit, emit, random);
    if (room.phase !== 'combat') return;
  }
  advanceProjectiles(room, dt, emit, random);
  if (room.phase !== 'combat' || boss.elapsed < 2.6 || boss.elapsed < (boss.stunUntil ?? 0)) return;
  const targets = [...room.members.values()].filter(p => !p.left && p.hp > 0);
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
      if (insideBarrier(room, player) || player.buffs.dashInvulnerable > 0) continue;
      if (spec.slow) {
        player.buffs.slow = Math.max(player.buffs.slow ?? 0, spec.slow);
        continue;
      }
      const damage = Math.min(player.hp, spec.damage * (player.buffs.zerk > 0 ? 0.5 : 1));
      player.hp -= damage;
      emit('fx:hit', { target: player.userId, amount: damage, crit: false, heal: false, x: player.x, y: player.y });
      if (player.hp === 0) {
        player.deaths++;
        player.target = null;
        emit('player:dead', { userId: player.userId });
      }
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
    move(player, { x: Math.max(40, Math.min(1560, aim.x)), y: Math.max(80, Math.min(1060, aim.y)) }, spec.dash);
    player.target = null;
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
  const boss = room.boss;
  if (room.phase !== 'combat' || boss.elapsed < 3.5 || distance(player, boss) > spec.range ||
      (aim && distance(boss, aim) > 110)) return false;
  const crit = random() < (player.weapon?.crit ?? 0) / 100;
  const damage = Math.min(boss.hp, Math.round(spec.damage * (1 + (player.weapon?.atk ?? 0) / 100) *
    (player.buffs.zerk > 0 ? 1.8 : 1) * (crit ? 1.8 : 1)));
  boss.hp -= damage;
  player.totalDamage += damage;
  emit('fx:hit', { target: 'boss', amount: damage, crit, heal: false, x: boss.x, y: boss.y });
  const lifesteal = (player.weapon?.vamp ?? 0) + (player.buffs.thirst > 0 ? 25 : 0);
  const heal = player.hp > 0 ? Math.min(player.maxHp - player.hp, damage * lifesteal / 100) : 0;
  if (heal > 0) {
    player.hp += heal;
    emit('fx:hit', { target: player.userId, amount: heal, crit: false, heal: true, x: player.x, y: player.y });
  }
  if (boss.hp > 0) return true;
  boss.state = 'dead';
  room.skillHits.length = 0;
  room.projectiles.length = 0;
  room.phase = 'cleared';
  room.phaseTime = 0;
  const clear = { stage: room.stage, bossMaxHp: boss.maxHp, clearTimeSec: Math.ceil(boss.elapsed) };
  room.stages.push(clear);
  emit('boss:dead', { stage: room.stage, x: boss.x, y: boss.y, clearTimeSec: clear.clearTimeSec });
  return true;
}
