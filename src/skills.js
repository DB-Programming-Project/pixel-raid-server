export const classes = {
  swordsman: [
    { id: 102, code: 'spin', name: '회전베기', cooldown: 6, damage: 110, range: 190, spin: { count: 4, interval: 0.25 } },
    { id: 107, code: 'wave', name: '검기', cooldown: 3, damage: 65, range: 380, projectile: { speed: 650, radius: 35 } },
    { id: 108, code: 'iaido', name: '일섬', cooldown: 10, damage: 165, range: 280 },
    { id: 101, code: 'dashslash', name: '돌진 베기', cooldown: 5, damage: 120, range: 105, dash: 180, invulnerable: 0.3 },
  ],
  mage: [
    { id: 201, code: 'fireball', name: '파이어볼', cooldown: 2.5, mana: 10, damage: 73, range: 550, followUp: { damage: 4, count: 3, interval: 1 } },
    { id: 202, code: 'chain', name: '체인 라이트닝', cooldown: 5, mana: 18, damage: 42, range: 500, followUp: { damage: 42, count: 2, interval: 0.22 } },
    { id: 203, code: 'dark', name: '다크 오브', cooldown: 7, mana: 25, damage: 175, range: 460, projectile: { speed: 235, radius: 42 } },
    { id: 204, code: 'ice', name: '아이스 스피어', cooldown: 3.5, mana: 12, damage: 85, range: 530, slow: 2 },
  ],
  tank: [
    { id: 305, code: 'axe', name: '도끼 휘두르기', cooldown: 3, damage: 85, range: 170 },
    { id: 304, code: 'bash', name: '방패 돌진', cooldown: 6, damage: 115, range: 110, dash: 160, stun: 1.5 },
    { id: 310, code: 'zerk', name: '버서커 모드', cooldown: 45, ultimate: true, buff: 8 },
    { id: 309, code: 'aegis', name: '절대 방어', cooldown: 40, ultimate: true, barrier: true },
    { id: 306, code: 'thirst', name: '피의 갈증', cooldown: 12, thirst: 6 },
  ],
  archer: [
    { id: 401, code: 'pierce', name: '관통 사격', cooldown: 3, damage: 100, range: 650 },
    { id: 407, code: 'multi', name: '다발 사격', cooldown: 4, damage: 115, range: 400, projectile: { speed: 850, radius: 24, count: 5, spread: Math.PI / 15 } },
    { id: 408, code: 'bomb', name: '폭탄 화살', cooldown: 6, damage: 155, range: 520, projectile: { speed: 600, radius: 24, explosion: 125 } },
    { id: 406, code: 'poison', name: '독화살', cooldown: 4, damage: 55, range: 580, followUp: { damage: 9, count: 6, interval: 1 } },
  ],
};

export function starterSkills(classId) {
  const specs = classes[classId];
  const skills = [{ skillId: specs[0].id, slot: 'Q', skillLevel: 1, isEvolved: false }];
  if (classId === 'tank') skills.push({ skillId: 309, slot: 'R', skillLevel: 1, isEvolved: false });
  return skills;
}

export function augmentOptions(player) {
  const specs = classes[player.classId];
  const candidates = specs.slice(0, 3);
  if (player.level >= 3 && (player.classId === 'mage' || player.classId === 'archer')) {
    candidates[2] = specs[3];
  }
  if (player.level >= 4 && (player.classId === 'swordsman' || player.classId === 'tank')) {
    candidates[1] = specs.at(-1);
  }
  return candidates.map(spec => {
    const owned = player.skills.find(skill => skill.skillId === spec.id);
    return {
      kind: owned ? 'UPGRADE' : 'LEARN',
      skillId: spec.id,
      name: spec.name,
      skillLevel: owned ? owned.skillLevel + 1 : 1,
      slots: spec.ultimate ? ['R'] : ['Q', 'W', 'E'],
    };
  });
}
