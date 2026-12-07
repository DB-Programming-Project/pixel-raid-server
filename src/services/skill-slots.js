// 저장된 슬롯의 위치와 UNIQUE 제약을 보존하면서 A의 응답은 Unity 키로 표시한다.
const slots = [
  { key: 'Q', stored: 'Q' },
  { key: 'E', stored: 'W' },
  { key: 'C', stored: 'E' },
  { key: 'R', stored: 'R' },
];

export function storedSlot(key) {
  return slots.find(slot => slot.key === key)?.stored;
}

export function unitySkill(skill) {
  return { ...skill, slot: slots.find(slot => slot.stored === skill.slot)?.key ?? null };
}

export function firstFreeNormalSlot(occupied) {
  return slots.find(slot => slot.key !== 'R' && !occupied.has(slot.stored))?.stored;
}
