import rules from './unity-rules.json' with { type: 'json' };

const species = rules.monsters;
const info = rules.monsterSkills;
const canon = (kind, basic) => rules.canon[basic && kind === 'ritual' ? 'magic' : kind];
const directions = [[0, 1, 'down'], [0, -1, 'up'], [-1, 0, 'left'], [1, 0, 'right']];
const snapDirection = (dx, dy) => Math.abs(dx) >= Math.abs(dy) * 1.47 ? (dx >= 0 ? 3 : 2) : (dy >= 0 ? 0 : 1);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const horizontalOffsets = [-72, 72, 0];

export function initSkeleton(enemy, monsterId, mini = false) {
  const data = species[monsterId - 1];
  const hp = mini ? 80 : data.hp;
  Object.assign(enemy, { monsterId, hp, maxHp: hp, name: data.name, kind: data.kind,
    speed: mini ? 70 : data.speed, damage: mini ? 6 : data.basicDmg, cooldown: data.basicCd,
    radius: mini ? Math.round(data.r * 0.61) : data.r, damageReduction: data.dr, mini,
    direction: 'down', lockUntil: 0, nextBasic: 1.2, basicWait: 0,
    nextSkills: data.skills.map((_, index) => 3 + index * 2.5) });
}

export function enemyAction(enemy) {
  const a = enemy.action;
  if (!a) return null;
  const { sk, basic, t, d, ux, uy, tx, ty, fs } = a;
  return { sk, basic, t, d, ux, uy, tx, ty, fs };
}

function shapeFor(enemy, action, i, group = false) {
  const h = action.hits[i];
  const { tx, ty, ux, uy } = action;
  const point = hit => ({ x: hit.at === 'self' ? enemy.x : tx + (hit.ox ?? 0),
    y: hit.at === 'self' ? enemy.y : ty, r: hit.r * (enemy.mini ? 0.8 : 1) });
  if (h.kind === 'circle') {
    const hits = group ? action.hits.slice(i).filter(q => q.kind === 'circle' && q.p === h.p) : [h];
    return { shape: 'circles', pts: hits.map(point) };
  }
  if (h.kind === 'line') return { shape: 'lines', x: enemy.x, y: enemy.y, width: h.width,
    len: h.len < 0 ? Math.hypot(tx - enemy.x, ty - enemy.y) + 20 : h.len, angles: [Math.atan2(uy, ux)] };
  if (h.kind === 'ring') return { shape: 'circle', x: enemy.x, y: enemy.y, r: 89 * 1.05 };
  return { shape: 'cast' };
}

function inShape(tele, player) {
  const r = 16;
  if (tele.shape === 'circles') return tele.pts.some(point => dist(point, player) <= point.r + r);
  if (tele.shape !== 'lines') return false;
  const dx = player.x - tele.x;
  const dy = player.y - tele.y;
  const [angle] = tele.angles;
  const ux = Math.cos(angle), uy = Math.sin(angle);
  const along = dx * ux + dy * uy;
  return along > -r && along <= tele.len + r && Math.abs(dx * uy - dy * ux) <= tele.width / 2 + r;
}

function begin(enemy, sk, basic, d, fs, emit, hits) {
  const kind = info[sk].kind;
  const distance = canon(kind, basic) * (enemy.mini ? 0.61 : 1) * fs;
  const [ux, uy, direction] = directions[d];
  const duration = basic ? 1 : info[sk].dur;
  const action = { sk, basic, t: 0, d, ux, uy, fs, duration, hits, next: 0,
    tx: enemy.x + ux * distance, ty: enemy.y + uy * distance * 0.68 };
  Object.assign(enemy, { action, direction, dir: [2, 6, 4, 0][d], state: 'warn', anim: 'attack', lockUntil: 0, basicWait: 0 });
  enemy.telegraph = shapeFor(enemy, action, 0, true);
  emit('monster:action', { enemyId: enemy.id, act: enemyAction(enemy), tele: enemy.telegraph });
  emit('boss:attack', { kind, enemyId: enemy.id, x: action.tx, y: action.ty,
    basic, sk, originX: enemy.x, originY: enemy.y, angle: Math.atan2(uy, ux), warn: duration * hits[0].p,
    act: duration * (1 - hits[0].p), range: hits[0].r ?? (hits[0].width ?? 0) / 2 });
}

function summon(room, enemy, count, clamp, emit) {
  const spots = [[-72,-13],[72,-13],[-45,24],[45,24],[0,35]];
  const ids = spots.slice(0, count).map(([x,y], i) => {
    const add = { id: 'add-' + (++room.addCount), elapsed: 0, state: 'idle', ...clamp(enemy.x + x, enemy.y + y) };
    initSkeleton(add, i + 1, true);
    room.adds.push(add);
    return add.id;
  });
  if (ids.length) emit('boss:summon', { enemyId: enemy.id, name: enemy.name, ids });
}

function stepAction(room, enemy, action, dt, players, hurt, emit, clamp) {
  action.t += dt;
  const progress = action.t / action.duration;
  while (action.next < action.hits.length && progress >= action.hits[action.next].p) {
    const i = action.next++;
    const hit = action.hits[i];
    if (hit.kind === 'summon') summon(room, enemy, hit.count, clamp, emit);
    else if (hit.kind === 'selfdestruct') {
      emit('fx:hit', { sourceId: enemy.id, target: enemy.id, hpAfter: 0, amount: enemy.hp, x: enemy.x, y: enemy.y });
      Object.assign(enemy, { hp: 0, state: 'dead', action: null, telegraph: null });
      return;
    } else if (hit.kind !== 'ring') {
      const shape = shapeFor(enemy, action, i);
      for (const player of players) {
        if (player.hp <= 0 || !inShape(shape, player)) continue;
        hurt(player, hit.dmg, enemy.id);
        if (hit.push) Object.assign(player, clamp(player.x + action.ux * hit.push, player.y + action.uy * hit.push));
      }
    }
  }
  for (const hit of action.hits) {
    if (hit.kind !== 'ring') continue;
    const u = (progress - hit.p) / 0.38;
    if (u <= 0 || u >= 1) continue;
    action.ringHits ??= new Set();
    for (const player of players) {
      const key = hit.ring + ':' + player.userId;
      const radius = Math.hypot(player.x - enemy.x, (player.y - enemy.y) / 0.49);
      if (player.hp <= 0 || action.ringHits.has(key) || Math.abs(radius - (12 + 77 * u)) > 20) continue;
      action.ringHits.add(key);
      hurt(player, hit.dmg, enemy.id);
    }
  }
  const next = action.hits[action.next];
  enemy.telegraph = next ? { ...shapeFor(enemy, action, action.next, true), progress: Math.min(1, progress / next.p) } : null;
  if (progress >= 1) Object.assign(enemy, { action: null, state: 'idle', anim: 'idle', recoverUntil: enemy.elapsed + 0.3 });
}

function attackSpot(enemy, target, preferred, range, clamp) {
  for (const d of [preferred, preferred ^ 1, preferred < 2 ? 2 : 0, preferred < 2 ? 3 : 1]) {
    const [ux, uy] = directions[d];
    const x = target.x - ux * range;
    const y = target.y - uy * range * 0.68;
    const point = clamp(x, y);
    if (point.x === x && point.y === y) return { ...point, d };
  }
  return { ...clamp(target.x, target.y), d: preferred };
}

export function stepSkeleton(room, enemy, dt, players, hurt, emit, clamp, move) {
  if (enemy.hp <= 0) return;
  if (enemy.elapsed < (enemy.stunUntil ?? 0)) {
    enemy.action = null;
    enemy.telegraph = null;
    return;
  }
  if (enemy.action) return stepAction(room, enemy, enemy.action, dt, players, hurt, emit, clamp);
  if (enemy.elapsed < (enemy.recoverUntil ?? 0)) return;
  let target = players.find(player => player.userId === enemy.targetId && enemy.elapsed < enemy.lockUntil);
  if (!target || target.hp <= 0) {
    target = players.reduce((best, player) => !best || dist(enemy, player) < dist(enemy, best) ? player : best, null);
    if (!target) return;
    enemy.targetId = target.userId;
    enemy.lockUntil = enemy.elapsed + 3;
    enemy.lockDir = snapDirection(target.x - enemy.x, target.y - enemy.y);
  }
  const deltaX = target.x - enemy.x, deltaY = target.y - enemy.y;
  const data = species[enemy.monsterId - 1];
  const scale = enemy.mini ? 0.61 : 1;
  const range = canon(enemy.kind, true) * scale;
  const spot = attackSpot(enemy, target, enemy.lockDir, range, clamp);
  if (!enemy.mini) {
    for (const [index, special] of data.skills.entries()) {
      if (enemy.elapsed < enemy.nextSkills[index] || (special.hpBelow && enemy.hp > enemy.maxHp * special.hpBelow)) continue;
      const gap = canon(info[special.sk].kind, false);
      const specialSpot = attackSpot(enemy, target, enemy.lockDir, gap, clamp);
      const summon = special.hits.some(hit => hit.kind === 'summon');
      if (summon && room.adds.filter(add => add.hp > 0).length >= 3) continue;
      if (!summon && (gap ? dist(enemy, specialSpot) > 26 : dist(enemy, target) > special.range)) continue;
      enemy.nextSkills[index] = enemy.elapsed + special.cd * (enemy.monsterId === 10 && enemy.hp < enemy.maxHp / 2 ? 0.7 : 1);
      return begin(enemy, special.sk, false, specialSpot.d, 1, emit, special.hits);
    }
  }
  if (enemy.elapsed >= enemy.nextBasic) {
    enemy.basicWait += dt;
    const d = snapDirection(deltaX, deltaY);
    const far = range >= 120;
    const actual = dist(enemy, target);
    const along = d >= 2 ? Math.abs(deltaX) : Math.abs(deltaY) / 0.68;
    const force = far && enemy.basicWait >= 1.6 && actual >= range * 0.65 && actual <= range + 120;
    const close = far && enemy.basicWait >= 0.8 && actual < range * 0.65 && along >= range * 0.35;
    if (dist(enemy, spot) <= Math.max(22, 0.3 * range) || force || close) {
      enemy.nextBasic = enemy.elapsed + enemy.cooldown + 1;
      return begin(enemy, enemy.monsterId - 1, true, force || close ? d : spot.d,
        close ? Math.max(0.4, Math.min(1, along / range)) : 1, emit,
        [{ p: 0.58, kind: 'circle', r: data.basicR, dmg: enemy.damage }]);
    }
  }
  enemy.direction = directions[spot.d][2];
  enemy.dir = [2, 6, 4, 0][spot.d];
  enemy.state = dist(enemy, spot) > 6 ? 'chase' : 'idle';
  enemy.anim = enemy.state === 'chase' ? 'walk' : 'idle';
  if (enemy.state === 'chase') move(enemy, spot, enemy.speed * (enemy.elapsed < (enemy.slowUntil ?? 0) ? 0.5 : 1) * dt);
}
