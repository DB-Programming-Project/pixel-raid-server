const weaponCatalog = [
  {"weaponDefId": 101, "classId": "swordsman", "name": "강철 검", "rarity": "COMMON", "assetKey": "weapon.swordsman.01", "atk": 10},
  {"weaponDefId": 102, "classId": "swordsman", "name": "기사의 장검", "rarity": "COMMON", "assetKey": "weapon.swordsman.02", "atk": 12, "hp": 10},
  {"weaponDefId": 103, "classId": "swordsman", "name": "바람의 검", "rarity": "RARE", "assetKey": "weapon.swordsman.03", "atk": 16, "spd": 10},
  {"weaponDefId": 104, "classId": "swordsman", "name": "피의 검", "rarity": "RARE", "assetKey": "weapon.swordsman.04", "atk": 14, "vamp": 5},
  {"weaponDefId": 105, "classId": "swordsman", "name": "용살검", "rarity": "EPIC", "assetKey": "weapon.swordsman.05", "atk": 28, "crit": 10},
  {"weaponDefId": 106, "classId": "swordsman", "name": "폭풍 쌍검", "rarity": "EPIC", "assetKey": "weapon.swordsman.06", "atk": 24, "spd": 12},
  {"weaponDefId": 107, "classId": "swordsman", "name": "여명의 성검", "rarity": "LEGENDARY", "assetKey": "weapon.swordsman.07", "atk": 45, "crit": 15, "vamp": 5},
  {"weaponDefId": 201, "classId": "mage", "name": "견습생의 지팡이", "rarity": "COMMON", "assetKey": "weapon.mage.01", "atk": 8},
  {"weaponDefId": 202, "classId": "mage", "name": "떡갈나무 지팡이", "rarity": "COMMON", "assetKey": "weapon.mage.02", "atk": 10, "hp": 10},
  {"weaponDefId": 203, "classId": "mage", "name": "불꽃 지팡이", "rarity": "RARE", "assetKey": "weapon.mage.03", "atk": 15, "crit": 5},
  {"weaponDefId": 204, "classId": "mage", "name": "서리 마법봉", "rarity": "RARE", "assetKey": "weapon.mage.04", "atk": 12, "cdr": 8},
  {"weaponDefId": 205, "classId": "mage", "name": "대마도사의 지팡이", "rarity": "EPIC", "assetKey": "weapon.mage.05", "atk": 25, "cdr": 10},
  {"weaponDefId": 206, "classId": "mage", "name": "별빛 홀", "rarity": "EPIC", "assetKey": "weapon.mage.06", "atk": 22, "crit": 12},
  {"weaponDefId": 207, "classId": "mage", "name": "세계수 지팡이", "rarity": "LEGENDARY", "assetKey": "weapon.mage.07", "atk": 40, "cdr": 15, "hp": 30},
  {"weaponDefId": 301, "classId": "tank", "name": "철 방패", "rarity": "COMMON", "assetKey": "weapon.tank.01", "atk": 6, "hp": 20},
  {"weaponDefId": 302, "classId": "tank", "name": "떡갈나무 도끼", "rarity": "COMMON", "assetKey": "weapon.tank.02", "atk": 10, "hp": 10},
  {"weaponDefId": 303, "classId": "tank", "name": "가시 방패", "rarity": "RARE", "assetKey": "weapon.tank.03", "atk": 12, "hp": 30},
  {"weaponDefId": 304, "classId": "tank", "name": "전쟁 도끼", "rarity": "RARE", "assetKey": "weapon.tank.04", "atk": 18, "hp": 15},
  {"weaponDefId": 305, "classId": "tank", "name": "용비늘 방패", "rarity": "EPIC", "assetKey": "weapon.tank.05", "atk": 18, "hp": 60},
  {"weaponDefId": 306, "classId": "tank", "name": "파괴자의 도끼", "rarity": "EPIC", "assetKey": "weapon.tank.06", "atk": 30, "hp": 30},
  {"weaponDefId": 307, "classId": "tank", "name": "수호신의 방패", "rarity": "LEGENDARY", "assetKey": "weapon.tank.07", "atk": 25, "hp": 100, "cdr": 10},
  {"weaponDefId": 401, "classId": "archer", "name": "사냥꾼의 활", "rarity": "COMMON", "assetKey": "weapon.archer.01", "atk": 9},
  {"weaponDefId": 402, "classId": "archer", "name": "단궁", "rarity": "COMMON", "assetKey": "weapon.archer.02", "atk": 8, "spd": 6},
  {"weaponDefId": 403, "classId": "archer", "name": "엘프 장궁", "rarity": "RARE", "assetKey": "weapon.archer.03", "atk": 16, "crit": 8},
  {"weaponDefId": 404, "classId": "archer", "name": "독사의 활", "rarity": "RARE", "assetKey": "weapon.archer.04", "atk": 14, "cdr": 8},
  {"weaponDefId": 405, "classId": "archer", "name": "폭풍의 활", "rarity": "EPIC", "assetKey": "weapon.archer.05", "atk": 26, "spd": 10},
  {"weaponDefId": 406, "classId": "archer", "name": "매사냥꾼의 활", "rarity": "EPIC", "assetKey": "weapon.archer.06", "atk": 22, "crit": 14},
  {"weaponDefId": 407, "classId": "archer", "name": "천공의 활", "rarity": "LEGENDARY", "assetKey": "weapon.archer.07", "atk": 42, "crit": 15, "spd": 10},
];
const lootWeights = [55, 30, 12, 3];
const rarities = ['COMMON', 'RARE', 'EPIC', 'LEGENDARY'];

export function rollWeapon(classId, random) {
  let roll = random() * 100;
  const rarity = rarities[lootWeights.findIndex(weight => (roll -= weight) < 0)];
  const items = weaponCatalog.filter(item => item.classId === classId && item.rarity === rarity);
  return { ...items[Math.floor(random() * items.length)] };
}

export function createMemoryStorage() {
  let nextRun = 1;
  const runs = new Map();
  const loot = new Map();
  const groundDrops = new Map();
  return {
    runs, loot,
    async createRoom() {},
    async closeRoom() {},
    async startRun(roomId, players) {
      const runId = nextRun++;
      runs.set(runId, { roomId, players });
      return runId;
    },
    async advanceAfterReward(_runId, stage) {
      return stage === 10 ? { mode: 'PRACTICE', stageId: 10 } : { mode: 'CAMPAIGN', stageId: stage + 1 };
    },
    async finishRun(result) {
      runs.set(result.runId, { ...runs.get(result.runId), ...result });
    },
    async saveLoot(reward) {
      if (!loot.has(reward.attemptId)) loot.set(reward.attemptId, reward);
      return loot.get(reward.attemptId);
    },
    async openGroundLoot({ attemptId, classes, userId, random }) {
      if (groundDrops.has(attemptId)) return groundDrops.get(attemptId);
      const classId = classes[Math.floor(random() * classes.length)];
      const weapon = classId ? rollWeapon(classId, random) : null;
      const drop = { rewardId: attemptId, kind: 'ITEM', status: weapon ? 'DROPPED' : 'SKIPPED',
        weapon, itemId: weapon?.weaponDefId, openedBy: userId };
      groundDrops.set(attemptId, drop);
      return drop;
    },
    async pickupGroundLoot({ userId, rewardId }) {
      if (loot.has(rewardId)) return loot.get(rewardId);
      const drop = groundDrops.get(rewardId);
      if (!drop || drop.status !== 'DROPPED') throw new Error('Ground weapon is unavailable');
      const claimed = { ...drop, status: 'CLAIMED', recipientId: userId, inventoryId: rewardId };
      loot.set(rewardId, claimed);
      return claimed;
    },
    rollWeapon,
  };
}
