import { query, one, insert } from '../db/store.js';
import { runCommand, bump, state } from './commands.js';
import { id, ensure } from '../errors.js';
import { storedSlot, unitySkill, firstFreeNormalSlot } from './skill-slots.js';
import { drawAugmentCards } from '../skills.js';

// 전투 계산 없이 직업 마스터와 이미 보유한 스킬로 개인별 선택지를 만든다.
async function createOffers(db, runId, attemptId) {
  const players = await query(db, 'SELECT id, class_id, level FROM run_players WHERE run_id=? ORDER BY seat_no', [runId]);
  const offers = [];
  for (const player of players) {
    const choices = await query(db, `SELECT s.id AS skillId, s.evolved_name, p.skill_level, p.is_evolved, p.slot
      FROM skills s LEFT JOIN player_skills p ON p.skill_id=s.id AND p.run_player_id=? WHERE s.class_id=? AND s.kind<>'ult'`,
      [player.id, player.class_id]);
    const occupied = new Set(choices.map(choice => choice.slot).filter(Boolean));
    const candidates = [];
    for (const choice of choices) {
      if (!choice.skill_level && firstFreeNormalSlot(occupied)) {
        candidates.push({ kind: 'LEARN', skillId: choice.skillId });
      } else if (choice.slot && !choice.is_evolved && choice.evolved_name) {
        candidates.push({ kind: 'EVOLVE', skillId: choice.skillId });
      }
    }
    const cards = drawAugmentCards(candidates);
    if (!cards.length) continue;
    const offerId = await insert(db, 'INSERT INTO augment_offers (run_id,attempt_id,run_player_id) VALUES (?,?,?)',
      [runId, attemptId, player.id]);
    const options = [];
    for (const { kind, skillId } of cards) {
      const optionNo = options.length + 1;
      const optionId = await insert(db, 'INSERT INTO augment_options (offer_id,option_no,kind,skill_id) VALUES (?,?,?,?)',
        [offerId, optionNo, kind, skillId]);
      options.push({ id: optionId, optionNo, kind, skillId });
    }
    offers.push({ playerId: player.id, offerId, options });
  }
  return { offers, levelUps: players.map(p => ({ playerId: p.id, level: p.level })) };
}

async function learnSlot(db, playerId, requested) {
  state(requested !== 'R', 'SLOT_INVALID');
  const equipped = await query(db, 'SELECT slot FROM player_skills WHERE run_player_id=? AND slot IS NOT NULL', [playerId]);
  const free = firstFreeNormalSlot(new Set(equipped.map(skill => skill.slot)));
  if (free) {
    state(requested === null || requested === free, 'SLOT_INVALID');
    return free;
  }
  state(requested !== null, 'SLOT_REQUIRED');
  return requested;
}

async function selectAugment(args) {
  const { offerId, optionId, slot = null } = args;
  const requested = slot === null ? null : storedSlot(slot);
  state(requested !== undefined, 'SLOT_INVALID');
  // 요청 기록은 기존 DB 표기로 유지하고 응답과 커밋 알림에 같은 변환을 적용한다.
  const onCommitted = args.onCommitted && (event => args.onCommitted({ ...event, result: unitySkill(event.result) }));
  const result = await runCommand({ ...args, onCommitted }, 'selectAugment', [id(offerId), id(optionId), requested], async (db, run, actor) => {
    state(run.status === 'REWARD');
    const offer = await one(db, `SELECT o.*, a.stage_id FROM augment_offers o JOIN stage_attempts a ON a.id=o.attempt_id
      WHERE o.id=? AND o.run_id=? FOR UPDATE OF o`, [offerId, run.id]);
    ensure(offer, 404, 'OFFER_NOT_FOUND', '증강을 찾을 수 없습니다.');
    ensure(offer.run_player_id === actor.id, 403, 'NOT_OWNER', '본인의 증강만 선택할 수 있습니다.');
    state(offer.stage_id === run.current_stage_id);
    state(offer.status === 'PENDING', 'ALREADY_SELECTED');
    const option = await one(db, `SELECT o.kind, o.skill_id, s.kind AS skill_kind FROM augment_options o
      JOIN skills s ON s.id=o.skill_id WHERE o.id=? AND o.offer_id=? AND s.class_id=?`, [optionId, offerId, actor.class_id]);
    state(option && option.skill_kind !== 'ult', 'INVALID_OPTION');
    const params = [actor.id, option.skill_id];
    const current = await one(db, 'SELECT * FROM player_skills WHERE run_player_id=? AND skill_id=?', params);
    if (option.kind === 'LEARN') {
      state(!current, 'INVALID_OPTION');
      const target = await learnSlot(db, actor.id, requested);
      await query(db, 'UPDATE player_skills SET slot=NULL WHERE run_player_id=? AND slot=?', [actor.id, target]);
      await query(db, 'INSERT INTO player_skills (run_player_id,skill_id,slot) VALUES (?,?,?)', [...params, target]);
    } else {
      state(slot === null, 'SLOT_INVALID');
      state(current, 'INVALID_OPTION');
      if (option.kind === 'EVOLVE') {
        state(!current.is_evolved, 'INVALID_OPTION');
        await query(db, 'UPDATE player_skills SET is_evolved=1 WHERE id=?', [current.id]);
      } else {
        await query(db, 'UPDATE player_skills SET skill_level=skill_level+1 WHERE id=?', [current.id]);
      }
    }
    await query(db, 'UPDATE augment_options SET is_selected=1 WHERE id=?', [optionId]);
    await query(db, "UPDATE augment_offers SET status='SELECTED',selected_at=UTC_TIMESTAMP(3) WHERE id=?", [offerId]);
    const skill = await one(db, 'SELECT skill_level,slot,is_evolved FROM player_skills WHERE run_player_id=? AND skill_id=?', params);
    return { offerId, optionId, skillId: option.skill_id, skillLevel: skill.skill_level, slot: skill.slot,
      isEvolved: Boolean(skill.is_evolved), version: await bump(db, run) };
  });
  return unitySkill(result);
}

export { createOffers, selectAugment };
