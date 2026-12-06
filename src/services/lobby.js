import { randomBytes } from 'node:crypto';
import { query, one, insert } from '../db/store.js';
import { command, runCommand, bump, state } from './commands.js';
import { ensure, valid } from '../errors.js';

async function assertAvailable(db, userId) {
  const active = await one(db, `SELECT p.id FROM run_players p JOIN runs r ON r.id=p.run_id
    WHERE p.user_id=? AND r.status NOT IN ('COMPLETED','ABANDONED') LIMIT 1`, [userId]);
  state(!active, 'RUN_EXISTS');
}

function create({ actorId, requestId }) {
  return command(actorId, requestId, 'create', [], async db => {
    await assertAvailable(db, actorId);
    let roomCode, runId;
    for (let attempt = 0; ; attempt++) {
      roomCode = randomBytes(3).toString('hex').toUpperCase();
      try {
        runId = await insert(db, 'INSERT INTO runs (room_code,host_user_id,version) VALUES (?,?,1)', [roomCode, actorId]);
        break;
      } catch (error) {
        if (error.code !== 'ER_DUP_ENTRY' || attempt >= 5) throw error;
      }
    }
    const playerId = await insert(db, 'INSERT INTO run_players (run_id,user_id,seat_no) VALUES (?,?,1)', [runId, actorId]);
    return { runId, roomCode, playerId, status: 'LOBBY', version: '1' };
  }, 201);
}

function join({ actorId, requestId, roomCode }) {
  valid(typeof roomCode === 'string' && /^[A-Z0-9]{6,12}$/i.test(roomCode));
  roomCode = roomCode.toUpperCase();
  return command(actorId, requestId, 'join', [roomCode], async db => {
    const run = await one(db, 'SELECT * FROM runs WHERE room_code=? FOR UPDATE', [roomCode]);
    ensure(run, 404, 'RUN_NOT_FOUND', '방 코드를 확인해 주세요.');
    const players = await query(db, 'SELECT * FROM run_players WHERE run_id=? ORDER BY seat_no', [run.id]);
    const existing = players.find(player => player.user_id === actorId);
    if (existing) return { runId: run.id, playerId: existing.id, seatNo: existing.seat_no,
      classId: existing.class_id, level: existing.level, version: run.version };
    state(players.length < 4, 'ROOM_FULL');
    state(run.status === 'LOBBY');
    await assertAvailable(db, actorId);
    const seatNo = [1, 2, 3, 4].find(seat => players.every(p => p.seat_no !== seat));
    const playerId = await insert(db, 'INSERT INTO run_players (run_id,user_id,seat_no) VALUES (?,?,?)', [run.id, actorId, seatNo]);
    return { runId: run.id, playerId, seatNo, classId: null, level: 1, version: await bump(db, run) };
  });
}

function setReady(args) {
  valid(typeof args.ready === 'boolean');
  return runCommand(args, 'setReady', [args.ready], async (db, run, actor) => {
    state(['LOBBY','READY'].includes(run.status));
    await query(db, 'UPDATE run_players SET is_ready=? WHERE id=?', [args.ready, actor.id]);
    const { count } = await one(db, 'SELECT COUNT(*) AS count FROM run_players WHERE run_id=? AND is_ready=1', [run.id]);
    const status = Number(count) === 4 ? 'READY' : 'LOBBY';
    return { playerId: actor.id, isReady: args.ready, status, version: await bump(db, run, status) };
  });
}

function leave(args) {
  return runCommand(args, 'leave', [], async (db, run, actor) => {
    state(['LOBBY','READY'].includes(run.status));
    await query(db, 'DELETE FROM run_players WHERE id=?', [actor.id]);
    const next = await one(db, 'SELECT user_id FROM run_players WHERE run_id=? ORDER BY seat_no LIMIT 1', [run.id]);
    if (next && run.host_user_id === actor.user_id) {
      await query(db, 'UPDATE runs SET host_user_id=? WHERE id=?', [next.user_id, run.id]);
    }
    if (!next) await query(db, 'UPDATE runs SET ended_at=UTC_TIMESTAMP(3) WHERE id=?', [run.id]);
    const status = next ? 'LOBBY' : 'ABANDONED';
    return { left: true, status, version: await bump(db, run, status) };
  });
}

export { create, join, setReady, leave };
