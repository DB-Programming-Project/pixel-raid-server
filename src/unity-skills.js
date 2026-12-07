import { readFileSync } from 'node:fs';
import rules from './unity-rules.json' with { type: 'json' };
import { activeEnemies, clampPosition, damageEnemy, distance } from './combat.js';

export const skillTimings = JSON.parse(readFileSync(new URL('./unity-skill-timings.json', import.meta.url)));
export const unitySkill = (id, evolved) => rules.skills[id]?.[evolved ? 1 : 0];
const repeatable = new Set(['cone', 'line', 'fan', 'chain', 'nearest', 'shatter', 'marked']);
const nearby = (point, entities, radius) => entities.filter(e => distance(point, e) <= radius + (e.radius ?? 0));
const nearest = (point, entities) => [...entities].sort((a, b) => distance(point, a) - distance(point, b))[0];

function lineTargets(origin, enemies, angle, shape) {
  const ux = Math.cos(angle), uy = Math.sin(angle);
  return enemies.map(enemy => {
    const x = enemy.x - origin.x, y = enemy.y - origin.y;
    return { enemy, along: x * ux + y * uy, off: Math.abs(x * uy - y * ux) };
  }).filter(({ enemy, along, off }) => along > -10 && along <= shape.len + (enemy.radius ?? 28) &&
    off <= shape.width / 2 + (enemy.radius ?? 28)).sort((a, b) => a.along - b.along).map(t => t.enemy);
}

function dot(room, player, enemy, dps, duration) {
  const damage = dps / 2;
  for (let elapsed = 0.5; elapsed <= duration; elapsed += 0.5) {
    room.skillHits.push({ player, at: room.boss.elapsed + elapsed, locked: true, dotEnemy: enemy, dotDamage: damage,
      apply: (send, random) => damageEnemy(room, enemy, player, null,
        { damage, range: Infinity, raw: true, periodic: true }, send, random) });
  }
}

function heal(player, amount, source, emit) {
  const recovery = Math.min(amount, player.maxHp - player.hp);
  if (recovery <= 0) return;
  player.hp += recovery;
  emit('fx:hit', { sourceId: source.userId, target: player.userId, amount: recovery, hpAfter: Math.ceil(player.hp),
    heal: true, x: player.x, y: player.y });
}

function damage(room, player, enemy, hit, emit, random) {
  if (!enemy?.hp || !hit.dmg) return;
  let amount = hit.dmg * (player.buffs.power > 0 ? player.power : 1) + ((player.level ?? 1) - 1) * 2;
  if (hit.detonate) {
    const dots = room.skillHits.filter(q => q.dotEnemy === enemy);
    amount += dots.reduce((sum, q) => sum + q.dotDamage, 0) * 1.5;
    room.skillHits = room.skillHits.filter(q => q.dotEnemy !== enemy);
  }
  if (!damageEnemy(room, enemy, player, null, { damage: amount, range: Infinity, raw: true }, emit, random)) return;
  if (hit.stun) enemy.stunUntil = Math.max(enemy.stunUntil ?? 0, enemy.elapsed + hit.stun);
  if (enemy.hp > 0 && hit.dot) dot(room, player, enemy, hit.dot, 4.5);
  if (hit.lifesteal) heal(player, amount * hit.lifesteal, player, emit);
}

function apply(room, player, cast, hit, index, emit, random) {
  const enemies = activeEnemies(room);
  const allies = [...room.members.values()].filter(p => p.hp > 0);
  const hurt = (enemy, spec = hit) => damage(room, player, enemy, spec, emit, random);
  const { point, angle } = cast;
  const origin = player;
  const around = (entities, r) => nearby(origin, entities, r);
  const shield = ally => { ally.shield = hit.absorb; ally.buffs.shield = hit.t; };
  const pull = (enemy, toward, amount, minimum) => {
    if (enemy === room.boss) return;
    const d = Math.max(1, distance(enemy, toward));
    const k = Math.max(0, Math.min(amount, d - minimum)) / d;
    Object.assign(enemy, clampPosition(enemy.x + (toward.x - enemy.x) * k, enemy.y + (toward.y - enemy.y) * k));
  };
  switch (hit.kind) {
    case 'circle': {
      const center = hit.at === 'aim' ? point : origin;
      const spot = { x: center.x + Math.cos(angle) * (hit.along ?? 0), y: center.y + Math.sin(angle) * (hit.along ?? 0) };
      if (hit.pull) for (const enemy of nearby(spot, enemies, hit.r + hit.pull)) pull(enemy, spot, hit.pull, 10);
      for (const enemy of nearby(spot, enemies, hit.r)) hurt(enemy);
      if (hit.heal) for (const ally of nearby(spot, allies, hit.r + 16)) heal(ally, hit.heal, player, emit);
      break;
    }
    case 'cone':
      for (const enemy of around(enemies, hit.r)) {
        if (Math.cos(Math.atan2(enemy.y - origin.y, enemy.x - origin.x) - angle) >= Math.cos(hit.half)) hurt(enemy);
      }
      break;
    case 'line': {
      const direction = angle + (hit.angOff ?? 0);
      const targets = lineTargets(origin, enemies, direction, hit);
      const landed = hit.pierce ? targets : targets.slice(0, 1);
      for (const enemy of landed) {
        hurt(enemy);
        if (hit.push && enemy !== room.boss) Object.assign(enemy,
          clampPosition(enemy.x + Math.cos(direction) * hit.push, enemy.y + Math.sin(direction) * hit.push));
      }
      if (hit.mark && landed[0]) cast.chain = [landed[0]];
      if (hit.cloudR && landed[0]) for (const enemy of nearby(landed[0], activeEnemies(room), hit.cloudR)) dot(room, player, enemy, hit.cloudDot, 5);
      break;
    }
    case 'fan':
      for (let i = 0; i < hit.count; i++) {
        const dir = angle + (i - (hit.count - 1) / 2) * hit.spread;
        hurt(lineTargets(origin, activeEnemies(room), dir, hit)[0]);
      }
      break;
    case 'chain': {
      const last = cast.chain.at(-1);
      const enemy = index > 0 && last
        ? nearest(last, nearby(last, enemies.filter(q => !cast.chain.includes(q)), hit.jump)) ?? last
        : nearest(point, nearby(point, enemies, hit.r));
      if (enemy?.hp > 0) { cast.chain.push(enemy); hurt(enemy); }
      break;
    }
    case 'nearest':
      hurt(nearest(point, nearby(point, enemies, hit.r)) ?? nearest(origin, around(enemies, hit.r)));
      break;
    case 'marked':
      if (cast.chain[0]) for (const enemy of nearby(cast.chain[0], enemies, hit.r)) hurt(enemy);
      break;
    case 'shatter':
      for (const enemy of around(enemies, hit.r)) if (enemy.stunUntil > enemy.elapsed) hurt(enemy);
      break;
    case 'shield': {
      const ally = nearest(point, allies);
      if (ally) shield(ally);
      break;
    }
    case 'shieldAll':
      for (const ally of around(allies, hit.r)) shield(ally);
      break;
    case 'party':
      for (const ally of around(allies, hit.r)) {
        ally.mp = Math.min(ally.maxMp, ally.mp + hit.mp);
        ally.power = Math.max(ally.buffs.power > 0 ? ally.power : 1, hit.dmgMul);
        ally.buffs.power = hit.t;
      }
      break;
    case 'self':
      if (hit.dr) { player.reduction = hit.dr; player.buffs.reduction = hit.t; }
      if (hit.dmgMul) { player.power = hit.dmgMul; player.buffs.power = hit.t; }
      if (hit.reflect) { player.reflect = hit.reflect; player.buffs.reflect = hit.t; }
      break;
    case 'taunt':
      for (const enemy of around(enemies, hit.r)) {
        enemy.targetId = player.userId;
        enemy.lockUntil = enemy.elapsed + hit.t;
        enemy.lockDir = undefined;
        if (hit.pull) pull(enemy, origin, hit.pull, 50);
      }
      player.reduction = hit.dr;
      player.buffs.reduction = hit.t;
      break;
    case 'link': {
      const others = allies.filter(ally => ally !== player);
      const targets = hit.all ? around(others, hit.all) : [nearest(point, others)].filter(Boolean);
      for (const ally of targets) { ally.linkTo = player.userId; ally.linkShare = hit.share; ally.buffs.link = hit.t; }
      break;
    }
  }
  room.skillHits.sort((a, b) => a.at - b.at);
}

export function queueUnitySkill(room, player, point, spec, owned, emit) {
  const def = unitySkill(spec.id, owned.isEvolved);
  if (!def) return false;
  if (def.castPower) {
    player.power = def.castPower.multiplier;
    player.buffs.power = def.castPower.duration;
  }
  const at = room.boss.elapsed;
  const angle = Math.atan2(point.y - player.y, point.x - player.x);
  const cast = { point, angle, chain: [] };
  const kind = def.hit[0].kind;
  const repeat = repeatable.has(kind) || (kind === 'circle' && def.hit[0].dmg > 0);
  const times = repeat && def.hits.length ? def.hits : [def.applyAt];
  player.castLockedUntil = at + def.lockT;
  player.castMotion = { at, angle, leap: def.leap, invuln: def.invuln, leaps: def.leaps, until: Math.max(def.lockT, def.invuln[1] ?? 0) };
  if (spec.projectile) emit('fx:projectile', { userId: player.userId, skillId: spec.code, x: player.x, y: player.y, angle,
    speed: 172 / Math.max(0.1, times[0]), range: 172 });
  for (const [i, time] of times.entries()) {
    room.skillHits.push({ at: at + time, player, apply: (out, random) =>
      apply(room, player, cast, def.hit[Math.min(i, def.hit.length - 1)], i, out, random) });
  }
  room.skillHits.sort((a, b) => a.at - b.at);
  return true;
}
