import { createHash, randomUUID } from 'node:crypto';
import { createDatabasePool } from './db/pool.js';
export { mysqlConnectionOptions } from './db/pool.js';
import { advanceAfterReward, commitStageClear } from './services/progress.js';
import { openWeapon, pickupWeapon, readReward, rewardView } from './services/weapon-drops.js';
import { rollWeapon } from './storage.js';
import { starterSkills } from './skills.js';

export async function createMysqlStorage(env) {
  const pool = await createDatabasePool(env);

  async function transaction(work) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  }

  async function stageAvailable(db, stage) {
    const [[row]] = await db.execute('SELECT publish_status FROM stages WHERE id = ?', [stage]);
    return Boolean(row && (row.publish_status === 'ACTIVE' || env.DB_ALLOW_DRAFT === 'true'));
  }

  async function openAttempt(db, runId, stage, attemptNo) {
    await db.execute(
      `INSERT INTO stage_attempts (run_id, stage_id, attempt_no) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE id = id`, [runId, stage, attemptNo]);
  }

  async function recordClear(db, runId, stage) {
    await db.execute(
      `UPDATE stage_attempts SET status = 'CLEARED', ended_at = UTC_TIMESTAMP(3)
       WHERE run_id = ? AND stage_id = ? AND status = 'ACTIVE'`, [runId, stage]);
    const [[attempt]] = await db.execute(
      "SELECT id FROM stage_attempts WHERE run_id = ? AND cleared_stage_id = ?", [runId, stage]);
    if (!attempt) throw new Error('Cleared attempt missing');
    return attempt.id;
  }

  async function markFailed(db, runId, stage, attemptNo) {
    await db.execute(
      `UPDATE stage_attempts a JOIN runs r ON r.id = a.run_id
       SET a.status = 'FAILED', a.ended_at = UTC_TIMESTAMP(3),
           r.status = 'FAILED', r.version = r.version + 1
       WHERE a.run_id = ? AND a.stage_id = ? AND a.attempt_no = ? AND a.status = 'ACTIVE'`,
      [runId, stage, attemptNo]);
  }

  try {
    await pool.query('SELECT id FROM runs LIMIT 0');
    await pool.query('SELECT id FROM rewards LIMIT 0');
    await pool.query('SELECT id FROM inventory LIMIT 0');
  } catch (err) {
    await pool.end();
    throw err;
  }

  async function groundView(db, runId, rewardId) {
    const reward = await readReward(db, runId, rewardId);
    const drop = rewardView(reward);
    const [[item]] = await db.execute(
      'SELECT i.id AS weaponDefId,i.name,i.rarity,i.asset_key AS assetKey,i.stats,c.code AS classId ' +
      'FROM items i JOIN classes c ON c.id=i.class_id WHERE i.id=?', [drop.itemId]);
    return { ...drop, dbAttemptId: reward.attempt_id, weapon: item ? { ...item.stats, ...item } : null };
  }

  return {
    rollWeapon,
    close: () => pool.end(),
    checkReady: () => pool.query({ sql: 'SELECT 1', timeout: 2000 }),
    async findActiveLoginSession(userId, tokenHash) {
      const [[user]] = await pool.execute(
        'SELECT u.nickname FROM users u JOIN auth_sessions s ON s.user_id = u.id ' +
        'WHERE u.id = ? AND s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP(3)',
        [userId, tokenHash],
      );
      return user ? { userId, nickname: user.nickname } : null;
    },
    isStageAvailable: stage => stageAvailable(pool, stage),
    async failAttempt(runId, stage, attemptNo) {
      await transaction(async db => {
        await db.execute('SELECT id FROM runs WHERE id = ? FOR UPDATE', [runId]);
        await markFailed(db, runId, stage, attemptNo);
      });
    },
    async advanceRun(runId, stage, attemptNo = 1) {
      await transaction(async db => {
        await db.execute('SELECT id FROM runs WHERE id = ? FOR UPDATE', [runId]);
        if (attemptNo > 1) await markFailed(db, runId, stage, attemptNo - 1);
        await openAttempt(db, runId, stage, attemptNo);
        await db.execute("UPDATE runs SET current_stage_id = ?, status = 'COMBAT', version = version + 1 WHERE id = ?",
          [stage, runId]);
      });
    },
    async saveBossClear(runId, stage, players) {
      await transaction(async db => {
        await db.execute('SELECT id FROM runs WHERE id = ? FOR UPDATE', [runId]);
        const attempt = await recordClear(db, runId, stage);
        for (const player of players) {
          const [[participant]] = await db.execute('SELECT id FROM run_players WHERE run_id = ? AND user_id = ?',
            [runId, player.userId]);
          await db.execute('UPDATE run_players SET level = ? WHERE id = ?', [player.level, participant.id]);
          await db.execute(
            `INSERT INTO augment_offers (run_id, attempt_id, run_player_id) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE id = id`, [runId, attempt, participant.id]);
          const [[offer]] = await db.execute('SELECT id FROM augment_offers WHERE attempt_id = ? AND run_player_id = ?',
            [attempt, participant.id]);
          for (const [index, card] of player.cards.entries()) {
            await db.execute(
              `INSERT INTO augment_options (offer_id, option_no, kind, skill_id) VALUES (?, ?, ?, ?)
               ON DUPLICATE KEY UPDATE id = id`, [offer.id, index + 1, card.kind, card.skillId]);
          }
        }
        await db.execute("UPDATE runs SET status = 'REWARD', version = version + 1 WHERE id = ? AND status <> 'REWARD'",
          [runId]);
      });
    },
    async saveAugmentChoice({ runId, stage, userId, optionNo, skill }) {
      await transaction(async db => {
        const [[row]] = await db.execute(
          `SELECT o.id, o.run_player_id, opt.id AS option_id, opt.kind, opt.is_selected
           FROM augment_offers o
           JOIN stage_attempts a ON a.id = o.attempt_id
           JOIN run_players p ON p.id = o.run_player_id
           JOIN augment_options opt ON opt.offer_id = o.id
           WHERE o.run_id = ? AND a.cleared_stage_id = ? AND p.user_id = ?
             AND opt.option_no = ? AND opt.skill_id = ?
           FOR UPDATE`, [runId, stage, userId, optionNo, skill.skillId]);
        if (!row) throw new Error('Augment option missing');
        if (row.is_selected) return;
        if (row.kind === 'LEARN') {
          await db.execute('UPDATE player_skills SET slot = NULL WHERE run_player_id = ? AND slot = ?',
            [row.run_player_id, skill.slot]);
          await db.execute('INSERT INTO player_skills (run_player_id, skill_id, slot) VALUES (?, ?, ?)',
            [row.run_player_id, skill.skillId, skill.slot]);
        } else {
          await db.execute('UPDATE player_skills SET skill_level = ?, is_evolved = ? WHERE run_player_id = ? AND skill_id = ?',
            [skill.skillLevel, skill.isEvolved, row.run_player_id, skill.skillId]);
        }
        const [selected] = await db.execute(
          "UPDATE augment_offers SET status = 'SELECTED', selected_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = 'PENDING'",
          [row.id]);
        if (selected.affectedRows !== 1) throw new Error('Augment already selected');
        await db.execute('UPDATE augment_options SET is_selected = 1 WHERE id = ?', [row.option_id]);
      });
    },
    async saveSkillSlot({ runId, userId, skillId, slot }) {
      await transaction(async db => {
        const [[player]] = await db.execute(
          'SELECT id FROM run_players WHERE run_id = ? AND user_id = ? FOR UPDATE', [runId, userId]);
        const [[owned]] = await db.execute(
          `SELECT owned.id, spec.kind
           FROM player_skills owned JOIN skills spec ON spec.id = owned.skill_id
           WHERE owned.run_player_id = ? AND owned.skill_id = ?`, [player.id, skillId]);
        if (!owned) throw new Error('Cannot assign a skill the player does not own');
        const slots = owned.kind === 'ult' ? ['R'] : ['Q', 'E', 'C'];
        if (slot !== null && !slots.includes(slot)) throw new Error('Invalid skill slot');
        if (slot !== null) {
          await db.execute('UPDATE player_skills SET slot = NULL WHERE run_player_id = ? AND slot = ? AND id <> ?',
            [player.id, slot, owned.id]);
        }
        await db.execute('UPDATE player_skills SET slot = ? WHERE id = ?', [slot, owned.id]);
      });
    },
    async createRoom() {},
    async closeRoom() {},
    async startRun(roomId, players, hostUserId) {
      const roomCode = createHash('sha256').update(roomId).digest('base64url').slice(0, 12);
      return transaction(async db => {
        const [result] = await db.execute(
          "INSERT INTO runs (room_code, host_user_id, status) VALUES (?, ?, 'COMBAT')", [roomCode, hostUserId]);
        for (const [index, player] of players.entries()) {
          await db.execute(
            'INSERT INTO run_players (run_id, user_id, seat_no, is_ready) VALUES (?, ?, ?, ?)',
            [result.insertId, player.userId, index + 1, player.ready]);
        }
        await openAttempt(db, result.insertId, 1, 1);
        return result.insertId;
      });
    },
    async prepareGroundReward(runId, stage, serverResultId) {
      const [[attempt]] = await pool.execute(
        "SELECT id FROM stage_attempts WHERE run_id=? AND stage_id=? AND status IN ('ACTIVE','CLEARED') ORDER BY attempt_no DESC LIMIT 1",
        [runId, stage]);
      if (!attempt) throw new Error('Ground reward attempt missing');
      const saved = await commitStageClear({ runId: String(runId), attemptId: attempt.id, serverResultId });
      return { rewardId: saved.rewards[0].rewardId, attemptId: attempt.id };
    },
    readGroundLoot: (runId, rewardId) => groundView(pool, runId, rewardId),
    async advanceAfterReward(runId, stage) {
      const [[attempt]] = await pool.execute(
        'SELECT id FROM stage_attempts WHERE run_id=? AND cleared_stage_id=?', [runId, stage]);
      if (!attempt) throw new Error('Cleared attempt missing');
      return advanceAfterReward({ runId: String(runId), attemptId: attempt.id, allowDraft: env.DB_ALLOW_DRAFT === 'true' });
    },
    async openGroundLoot({ runId, stage, userId, distancePx }) {
      return transaction(async db => {
        const [[run]] = await db.execute('SELECT id, version, status FROM runs WHERE id=? FOR UPDATE', [runId]);
        const attempt = await recordClear(db, runId, stage);
        await db.execute("UPDATE runs SET current_stage_id=?,status='REWARD' WHERE id=?", [stage, runId]);
        const [[actor]] = await db.execute('SELECT id FROM run_players WHERE run_id=? AND user_id=?', [runId, userId]);
        await db.execute("INSERT INTO rewards (run_id,attempt_id,kind) VALUES (?,?,'ITEM') ON DUPLICATE KEY UPDATE id=id", [runId, attempt]);
        const [[entry]] = await db.execute('SELECT id FROM rewards WHERE attempt_id=?', [attempt]);
        const reward = await readReward(db, runId, entry.id);
        if (rewardView(reward).status === 'PENDING') {
          await openWeapon(db, { ...run, status: 'REWARD' }, actor, reward, { attemptId: attempt, distancePx });
        }
        return groundView(db, runId, entry.id);
      });
    },
    async pickupGroundLoot({ runId, userId, rewardId, dbAttemptId, distancePx }) {
      return pickupWeapon({ runId: String(runId), actorId: String(userId), requestId: randomUUID(), rewardId,
        interaction: { attemptId: dbAttemptId, distancePx } });
    },
    async saveLoot(reward) {
      return transaction(async db => {
        const { runId, stage, recipientId, openedBy, kind } = reward;
        await db.execute('SELECT id FROM runs WHERE id = ? FOR UPDATE', [runId]);
        const attempt = await recordClear(db, runId, stage);
        const [[saved]] = await db.execute(
          `SELECT r.id, recipient.user_id AS recipientId, opener.user_id AS openedBy,
                  c.code AS classId, i.id AS inventoryId, item.id AS itemId, item.name,
                  item.rarity, item.asset_key AS assetKey, item.stats, ic.code AS itemClass
           FROM rewards r
           JOIN run_players recipient ON recipient.id = r.recipient_id
           JOIN run_players opener ON opener.id = r.opened_by_id
           LEFT JOIN classes c ON c.id = r.class_id
           LEFT JOIN inventory i ON i.source_reward_id = r.id
           LEFT JOIN items item ON item.id = r.item_id
           LEFT JOIN classes ic ON ic.id = item.class_id
           WHERE r.attempt_id = ? AND r.status = 'CLAIMED'`, [attempt]);
        if (saved) {
          const restored = { ...reward, recipientId: Number(saved.recipientId), openedBy: Number(saved.openedBy),
            classId: saved.classId };
          if (kind === 'ITEM') {
            restored.itemId = saved.itemId;
            restored.inventoryId = String(saved.inventoryId);
            restored.weapon = { ...saved.stats, weaponDefId: saved.itemId, classId: saved.itemClass,
              name: saved.name, rarity: saved.rarity, assetKey: saved.assetKey };
          }
          return restored;
        }

        const [[recipient]] = await db.execute('SELECT id FROM run_players WHERE run_id = ? AND user_id = ?', [runId, recipientId]);
        const [[opener]] = await db.execute('SELECT id FROM run_players WHERE run_id = ? AND user_id = ?', [runId, openedBy]);
        const classId = kind === 'CLASS'
          ? (await db.execute('SELECT id FROM classes WHERE code = ?', [reward.classId]))[0][0].id
          : null;
        const itemId = reward.itemId ?? null;
        const [claim] = await db.execute(
          `INSERT INTO rewards (run_id, attempt_id, kind, status, recipient_id, class_id, item_id, opened_by_id, claimed_at)
           VALUES (?, ?, ?, 'CLAIMED', ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
          [runId, attempt, kind, recipient.id, classId, itemId, opener.id]);
        const result = { ...reward };
        if (kind === 'CLASS') {
          const [updated] = await db.execute('UPDATE run_players SET class_id = ? WHERE id = ? AND class_id IS NULL',
            [classId, recipient.id]);
          if (updated.affectedRows !== 1) throw new Error('Player already has a class');
          for (const skill of starterSkills(reward.classId, false)) {
            await db.execute('INSERT INTO player_skills (run_player_id, skill_id, slot) VALUES (?, ?, ?)',
              [recipient.id, skill.skillId, skill.slot]);
          }
        } else {
          const [item] = await db.execute(
            'INSERT INTO inventory (run_id, owner_id, item_id, source_reward_id) VALUES (?, ?, ?, ?)',
            [runId, recipient.id, itemId, claim.insertId]);
          result.inventoryId = String(item.insertId);
        }
        await db.execute("UPDATE runs SET current_stage_id = ?, status = 'REWARD', version = version + 1 WHERE id = ?", [stage, runId]);
        return result;
      });
    },
    async equipLoot({ runId, userId, inventoryId }) {
      await transaction(async db => {
        await db.execute('SELECT id FROM runs WHERE id = ? FOR UPDATE', [runId]);
        const [[owned]] = await db.execute(
          `SELECT i.owner_id FROM inventory i
           JOIN run_players p ON p.id = i.owner_id
           JOIN items item ON item.id = i.item_id AND item.class_id = p.class_id
           WHERE i.id = ? AND i.run_id = ? AND p.user_id = ?`, [inventoryId, runId, userId]);
        if (!owned) throw new Error('Inventory item is not owned by this player or class');
        await db.execute('UPDATE inventory SET is_equipped = 0 WHERE owner_id = ? AND is_equipped = 1', [owned.owner_id]);
        await db.execute('UPDATE inventory SET is_equipped = 1 WHERE id = ?', [inventoryId]);
      });
    },
    async finishRun({ runId, result, maxStage, players, stages }) {
      await transaction(async db => {
        const [[run]] = await db.execute('SELECT status FROM runs WHERE id = ? FOR UPDATE', [runId]);
        if (['COMPLETED', 'ABANDONED'].includes(run.status)) return;
        for (const clear of stages) await recordClear(db, runId, clear.stage);
        await db.execute(
          "UPDATE stage_attempts SET status = 'FAILED', ended_at = UTC_TIMESTAMP(3) WHERE run_id = ? AND status = 'ACTIVE'", [runId]);
        for (const player of players) {
          await db.execute('UPDATE run_players SET level = ? WHERE run_id = ? AND user_id = ?',
            [player.finalLevel, runId, player.userId]);
        }
        const status = result === 'quit' ? 'ABANDONED' : result === 'wipe' ? 'FAILED' : 'COMPLETED';
        await db.execute('UPDATE runs SET status = ?, current_stage_id = ?, version = version + 1 WHERE id = ?',
          [status, maxStage, runId]);
      });
    },
  };
}
