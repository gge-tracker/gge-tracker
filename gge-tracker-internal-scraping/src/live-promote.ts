//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

export const PLAYER_STATE_RETENTION_DAYS = 35;

import { mainCastleMove } from './castle-movements';
import { Castle, CastleMovement } from './interfaces';
import { LiveLootPlayer } from './live-loot';
import { FILL_MAX_RUN_MINUTES, PLAYERS_WRITE_LOCK_KEY, PLAYERS_WRITE_LOCK_PARAMETER } from './players-write-lock';

const PEACE_DRIFT_MS = 5 * 60_000;
const MOVE_DEDUPE_HOURS = 2;
export interface StoredPlayerState {
  id: number;
  honor: number | null;
  remainingPeace: number;
  peaceUntil: string | null;
  isRuin: boolean;
  castles: Castle[] | null;
}

export interface PeaceUpdate {
  playerId: number;
  remainingPeace: number;
  peaceUntil: string | null;
  stateRow: StateRow | null;
}

export interface StateRow {
  honor: number;
  peaceOld: boolean;
  peaceNew: boolean;
  peaceUntilOld: string | null;
  peaceUntilNew: string | null;
  ruin: boolean;
}

export interface CastleMoveUpdate {
  movement: CastleMovement;
  castles: Castle[];
}

export interface LivePromotion {
  peace: PeaceUpdate[];
  moves: CastleMoveUpdate[];
}

export interface PromotionDb {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

export type PromotionOutcome =
  { promoted: true; changed: boolean; peace: number; stateRows: number; moves: number } | { promoted: false };

function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const at = new Date(value as string);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

function planPeace(stored: StoredPlayerState, live: LiveLootPlayer, readAt: number): PeaceUpdate | null {
  const liveProtected = live.peaceSeconds > 0;
  const storedProtected = stored.remainingPeace > 0;
  const liveUntil = liveProtected ? new Date(readAt + live.peaceSeconds * 1000).toISOString() : null;
  const update = { playerId: stored.id, remainingPeace: live.peaceSeconds, peaceUntil: liveUntil };
  if (liveProtected !== storedProtected) {
    // Same rule as the hourly fill: no history for a player it never saw with honor and a castle
    const recordable = stored.honor !== null && (stored.castles?.length ?? 0) > 0;
    const stateRow: StateRow = {
      honor: stored.honor ?? 0,
      peaceOld: storedProtected,
      peaceNew: liveProtected,
      peaceUntilOld: stored.peaceUntil,
      peaceUntilNew: liveUntil,
      ruin: stored.isRuin,
    };
    return { ...update, stateRow: recordable ? stateRow : null };
  }
  if (!liveProtected || stored.peaceUntil === null) return null;
  const drift = Math.abs(Date.parse(liveUntil!) - Date.parse(stored.peaceUntil));
  return drift > PEACE_DRIFT_MS ? { ...update, stateRow: null } : null;
}

function planMove(stored: StoredPlayerState, live: LiveLootPlayer): CastleMoveUpdate | null {
  if (!stored.castles || stored.castles.length === 0) return null;
  const movement = mainCastleMove(stored.id, stored.castles, live.castles);
  if (!movement) return null;
  const castles = stored.castles.map((castle): Castle =>
    castle[2] === 1 ? [movement.position_x_new!, movement.position_y_new!, 1] : castle,
  );
  return { movement, castles };
}

export function planLivePromotion(stored: StoredPlayerState[], live: LiveLootPlayer[], readAt: number): LivePromotion {
  const liveById = new Map(live.map((player) => [player.playerId, player]));
  const promotion: LivePromotion = { peace: [], moves: [] };
  for (const player of stored) {
    const reading = liveById.get(player.id);
    if (!reading) continue;
    const peace = planPeace(player, reading, readAt);
    if (peace) promotion.peace.push(peace);
    const move = planMove(player, reading);
    if (move) promotion.moves.push(move);
  }
  return promotion;
}

function toStoredState(row: any): StoredPlayerState {
  return {
    id: Number(row.id),
    honor: row.honor === null || row.honor === undefined ? null : Number(row.honor),
    remainingPeace: Number(row.remaining_peace_time ?? 0),
    peaceUntil: isoOrNull(row.peace_disabled_at),
    isRuin: row.is_ruin === true,
    castles: Array.isArray(row.castles) ? row.castles : null,
  };
}

async function playersAreLocked(db: PromotionDb): Promise<boolean> {
  const { rows } = await db.query('SELECT pg_try_advisory_xact_lock($1) AS acquired', [PLAYERS_WRITE_LOCK_KEY]);
  return rows[0]?.acquired !== true;
}

// The fill sets the flag to NULL, reads players, sets 1, and writes 0 only once every write is done
async function fillIsIdle(db: PromotionDb): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT identifier, value, updated_at < NOW() - INTERVAL '${FILL_MAX_RUN_MINUTES} minutes' AS expired
       FROM parameters WHERE identifier = ANY($1::text[]) FOR UPDATE`,
    [['is_currently_updating', PLAYERS_WRITE_LOCK_PARAMETER]],
  );
  const flag = rows.find((row) => row.identifier === 'is_currently_updating');
  if (!flag) return false;
  if (flag.value !== null && Number(flag.value) === 0) return true;
  // A fill that takes the lock is not running here, so a flag left set is a dead fill once no fill can still run
  const lockAware = rows.some((row) => row.identifier === PLAYERS_WRITE_LOCK_PARAMETER && Number(row.value) === 1);
  return lockAware && flag.expired === true;
}

async function writePeace(db: PromotionDb, updates: PeaceUpdate[], withHistory: boolean): Promise<number> {
  let stateRows = 0;
  for (const update of updates) {
    await db.query(`UPDATE players SET remaining_peace_time = $1, peace_disabled_at = $2 WHERE id = $3`, [
      update.remainingPeace,
      update.peaceUntil,
      update.playerId,
    ]);
    if (!withHistory || !update.stateRow) continue;
    const row = update.stateRow;
    await db.query(
      `INSERT INTO player_state_history (
         player_id, honor_old, honor_new, peace_old, peace_new, peace_until_old, peace_until_new, ruin_old, ruin_new
       ) VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $7)`,
      [update.playerId, row.honor, row.peaceOld, row.peaceNew, row.peaceUntilOld, row.peaceUntilNew, row.ruin],
    );
    stateRows++;
  }
  return stateRows;
}

async function writeMoves(db: PromotionDb, moves: CastleMoveUpdate[]): Promise<number> {
  let written = 0;
  for (const { movement, castles } of moves) {
    const { rows } = await db.query(
      `INSERT INTO player_castle_movements_history
         (player_id, castle_type, movement_type, position_x_old, position_y_old, position_x_new, position_y_new)
       SELECT $1, 1, 'move', $2, $3, $4, $5
       WHERE NOT EXISTS (
         SELECT 1 FROM player_castle_movements_history
          WHERE player_id = $1 AND castle_type = 1 AND movement_type = 'move'
            AND position_x_old = $2 AND position_y_old = $3
            AND position_x_new = $4 AND position_y_new = $5
            AND created_at > NOW() - INTERVAL '${MOVE_DEDUPE_HOURS} hours'
       )
       RETURNING 1`,
      [
        movement.player_id,
        movement.position_x_old,
        movement.position_y_old,
        movement.position_x_new,
        movement.position_y_new,
      ],
    );
    await db.query(`UPDATE players SET castles = $1::jsonb WHERE id = $2`, [
      JSON.stringify(castles),
      movement.player_id,
    ]);
    written += rows.length;
  }
  return written;
}

export async function promoteLiveRead(
  db: PromotionDb,
  live: LiveLootPlayer[],
  readAt: number,
): Promise<PromotionOutcome> {
  if (live.length === 0) return { promoted: true, changed: false, peace: 0, stateRows: 0, moves: 0 };
  await db.query('BEGIN');
  try {
    // The fill takes this lock before clearing its flag, so it never reads players half promoted
    if ((await playersAreLocked(db)) || !(await fillIsIdle(db))) {
      await db.query('ROLLBACK');
      return { promoted: false };
    }
    const { rows } = await db.query(
      `SELECT id, honor, remaining_peace_time, peace_disabled_at, is_ruin, castles FROM players WHERE id = ANY($1::bigint[])`,
      [live.map((player) => player.playerId)],
    );
    const plan = planLivePromotion(rows.map(toStoredState), live, readAt);
    const { rows: tables } = await db.query(`SELECT to_regclass('player_state_history') IS NOT NULL AS present`);
    const stateRows = await writePeace(db, plan.peace, tables[0]?.present === true);
    const moves = await writeMoves(db, plan.moves);
    await db.query('COMMIT');
    const changed = plan.peace.length + plan.moves.length > 0;
    return { promoted: true, changed, peace: plan.peace.length, stateRows, moves };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
