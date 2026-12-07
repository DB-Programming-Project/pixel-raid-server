const evolvedNames = {
  101: "섬광일섬",
  102: "칼날 폭풍",
  103: "피의 축제",
  104: "백열섬",
  105: "완벽한 반격",
  106: "명경지수",
  107: "천검",
  108: "무명",
  109: "그림자 군단",
  110: "검신 강림",
  201: "메테오",
  202: "뇌신의 심판",
  203: "블랙홀",
  204: "빙하 감옥",
  205: "생명의 성역",
  206: "수호의 결계",
  207: "마나 각성",
  208: "신성 폭발",
  209: "아카식 레코드",
  210: "부활의 빛",
  301: "절대 도발",
  302: "반사 방패",
  303: "희생의 사슬",
  304: "철벽 돌격",
  305: "대회전 참격",
  306: "피의 군주",
  307: "분노 폭발",
  308: "지진",
  309: "신의 방벽",
  310: "분노의 화신",
  401: "레일 애로우",
  402: "사냥꾼의 표식",
  403: "명경 사격",
  404: "바람걸음",
  405: "폭발 덫",
  406: "역병 화살",
  407: "화살비",
  408: "집속탄",
  409: "헤드샷",
  410: "폭풍의 왕",
};

export const classes = {
  swordsman: [
    { id: 102, code: 'spin', name: '회전베기', cooldown: 6, damage: 110, range: 190, spin: { count: 4, interval: 0.25 } },
    { id: 107, code: 'wave', name: '검기', cooldown: 3, damage: 65, range: 380, projectile: { speed: 650, radius: 35 } },
    { id: 108, code: 'iaido', name: '일섬', cooldown: 10, damage: 165, range: 280 },
    { id: 101, code: 'dashslash', name: '돌진 베기', cooldown: 5, damage: 120, range: 105, dash: 180, invulnerable: 0.3 },
    {"id": 103, "code": "bleed", "name": "출혈 일격", "cooldown": 5.0, "mana": 0},
    {"id": 104, "code": "stab", "name": "연속 찌르기", "cooldown": 4.0, "mana": 0},
    {"id": 105, "code": "parry", "name": "패링", "cooldown": 6.0, "mana": 0},
    {"id": 106, "code": "stance", "name": "반격의 자세", "cooldown": 12.0, "mana": 0},
  ],
  mage: [
    { id: 201, code: 'fireball', name: '파이어볼', cooldown: 2.5, mana: 10, damage: 73, range: 550, followUp: { damage: 4, count: 3, interval: 1 } },
    { id: 202, code: 'chain', name: '체인 라이트닝', cooldown: 5, mana: 18, damage: 42, range: 500, followUp: { damage: 42, count: 2, interval: 0.22 } },
    { id: 203, code: 'dark', name: '다크 오브', cooldown: 7, mana: 25, damage: 175, range: 460, projectile: { speed: 235, radius: 42 } },
    { id: 204, code: 'ice', name: '아이스 스피어', cooldown: 3.5, mana: 12, damage: 85, range: 530, slow: 2 },
    {"id": 205, "code": "heal", "name": "힐링 서클", "cooldown": 12.0, "mana": 25},
    {"id": 206, "code": "shield", "name": "아케인 실드", "cooldown": 10.0, "mana": 20},
    {"id": 207, "code": "burst", "name": "마나 버스트", "cooldown": 14.0, "mana": 30},
    {"id": 208, "code": "purify", "name": "정화의 빛", "cooldown": 9.0, "mana": 15},
  ],
  tank: [
    { id: 305, code: 'axe', name: '도끼 휘두르기', cooldown: 3, damage: 85, range: 170 },
    { id: 304, code: 'bash', name: '방패 돌진', cooldown: 6, damage: 115, range: 110, dash: 160, stun: 1.5 },
    { id: 310, code: 'zerk', name: '버서커 모드', cooldown: 45, ultimate: true, buff: 8 },
    { id: 309, code: 'aegis', name: '절대 방어', cooldown: 40, ultimate: true, barrier: true },
    { id: 306, code: 'thirst', name: '피의 갈증', cooldown: 12, thirst: 6 },
    {"id": 301, "code": "taunt", "name": "도발", "cooldown": 8.0, "mana": 0},
    {"id": 302, "code": "guard", "name": "방패 들기", "cooldown": 3.0, "mana": 0},
    {"id": 303, "code": "link", "name": "수호 연결", "cooldown": 12.0, "mana": 0},
    {"id": 307, "code": "rage", "name": "분노 축적", "cooldown": 14.0, "mana": 0},
    {"id": 308, "code": "slam", "name": "대지 강타", "cooldown": 7.0, "mana": 0},
  ],
  archer: [
    { id: 401, code: 'pierce', name: '관통 사격', cooldown: 3, damage: 100, range: 650 },
    { id: 407, code: 'multi', name: '다발 사격', cooldown: 4, damage: 115, range: 400, projectile: { speed: 850, radius: 24, count: 5, spread: Math.PI / 15 } },
    { id: 408, code: 'bomb', name: '폭탄 화살', cooldown: 6, damage: 155, range: 520, projectile: { speed: 600, radius: 24, explosion: 125 } },
    { id: 406, code: 'poison', name: '독화살', cooldown: 4, damage: 55, range: 580, followUp: { damage: 9, count: 6, interval: 1 } },
    {"id": 402, "code": "eagle", "name": "매의 눈", "cooldown": 10.0, "mana": 0},
    {"id": 403, "code": "focus", "name": "집중 사격", "cooldown": 12.0, "mana": 0},
    {"id": 404, "code": "vault", "name": "후방 도약", "cooldown": 6.0, "mana": 0},
    {"id": 405, "code": "trap", "name": "덫 설치", "cooldown": 5.0, "mana": 0},
  ],
};

export function starterSkills(classId, enableUltimate = true) {
  const specs = classes[classId];
  const skills = [{ skillId: specs[0].id, slot: 'Q', skillLevel: 1, isEvolved: false }];
  if (enableUltimate && classId === 'tank') skills.push({ skillId: 309, slot: 'R', skillLevel: 1, isEvolved: false });
  return skills;
}

export function augmentOptions(player, enableUltimate = true) {
  const specs = classes[player.classId];
  const candidates = specs.filter(spec => enableUltimate || !spec.ultimate).slice(0, 3);
  if (player.level >= 3 && (player.classId === 'mage' || player.classId === 'archer')) {
    candidates[2] = specs[3];
  }
  if (player.level >= 4 && (player.classId === 'swordsman' || player.classId === 'tank')) {
    candidates[1] = specs.find(spec => spec.id === (player.classId === 'swordsman' ? 101 : 306));
  }
  if (player.level >= 2 && ['Q', 'E', 'C'].some(slot => !player.skills.some(skill => skill.slot === slot))) {
    const alternative = specs.find(spec => !spec.ultimate && !candidates.includes(spec) &&
      !player.skills.some(skill => skill.skillId === spec.id));
    if (alternative && player.skills.some(skill => skill.isEvolved)) candidates[0] = alternative;
  }
  return candidates.map(spec => {
    const owned = player.skills.find(skill => skill.skillId === spec.id);
    const evolves = owned && !owned.isEvolved && !spec.ultimate && (enableUltimate || owned.skillLevel >= 2);
    return {
      kind: owned ? (evolves ? 'EVOLVE' : 'UPGRADE') : 'LEARN',
      skillId: spec.id,
      name: evolves ? evolvedNames[spec.id] : spec.name,
      skillLevel: owned ? owned.skillLevel + (evolves && !enableUltimate ? 0 : 1) : 1,
      isEvolved: Boolean(evolves || owned?.isEvolved),
      slots: spec.ultimate ? ['R'] : ['Q', 'E', 'C'],
    };
  });
}
