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

import { CastleMemory, MissingCastle, castleKey } from './castle-memory';
import { castleMovements } from './castle-movements';
import { QueryDb, readIdleFill } from './fill-state';
import { Castle, CastleMovement } from './interfaces';
import { LiveLootPlayer } from './live-loot';
import { isCapture, isInMonthlyReset } from './monthly-resets';
import { PLAYERS_WRITE_LOCK_KEY } from './players-write-lock';

const PEACE_DRIFT_MS = 5 * 60_000;
const MOVEMENT_DEDUPE_HOURS = 3;
const MAIN_CASTLE = 1;
const MIN_ABNORMAL_CHANGES = 100;
const ABNORMAL_SHARE = 0.02;
const GIVE_WAY_TO_FILL = `
  SET LOCAL lock_timeout = '5s';
  SET LOCAL statement_timeout = '20s';
  SET LOCAL idle_in_transaction_session_timeout = '20s'
`;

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

export interface Reappearance {
  honor: number;
  isRuin: boolean;
}

export interface CastlesUpdate {
  playerId: number;
  castles: Castle[];
  movements: CastleMovement[];
  reappeared: Reappearance | null;
}

export interface LivePromotion {
  peace: PeaceUpdate[];
  castles: CastlesUpdate[];
  missing: MissingCastle[];
  // Players whose castles or protection changed, without the monthly resets of the game
  changedPlayers: number;
}

export interface PromotionContext {
  readAt: number;
  timezone: string | null;
  memory: CastleMemory;
}

export type PromotionDb = QueryDb;

export type PromotionOutcome =
  | {
      promoted: true;
      changed: boolean;
      peace: number;
      stateRows: number;
      castles: number;
      movements: number;
    }
  | { promoted: false; refusedChanges?: number };

function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const at = new Date(value as string);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

function planPeace(stored: StoredPlayerState, live: LiveLootPlayer): PeaceUpdate | null {
  const liveProtected = live.peaceSeconds > 0;
  const storedProtected = stored.remainingPeace > 0;
  const liveUntil = liveProtected ? new Date(live.readAt + live.peaceSeconds * 1000).toISOString() : null;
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

type OwnerLookup = (playerId: number, type: number, key: string) => number | null;

function ownerLookup(stored: StoredPlayerState[], context: PromotionContext): OwnerLookup {
  const owners = new Map<string, number>();
  for (const player of stored) for (const castle of player.castles ?? []) owners.set(castleKey(castle), player.id);
  return (playerId, type, key) => {
    if (!isCapture(type, context.readAt, context.timezone)) return null;
    const owner = owners.get(key);
    return owner === undefined || owner === playerId ? null : owner;
  };
}

interface CastlesPlan {
  update: CastlesUpdate | null;
  missing: MissingCastle[];
  abnormal: boolean;
}

function planCastles(
  stored: StoredPlayerState,
  live: LiveLootPlayer,
  claimed: Set<string>,
  previousOwnerOf: OwnerLookup,
  context: PromotionContext,
): CastlesPlan | null {
  // Only the hourly fill decides that a player left the map
  if (!live.castles.some((castle) => castle[2] === MAIN_CASTLE)) return null;
  const { readAt, timezone, memory } = context;
  const current = stored.castles ?? [];
  const liveKeys = new Set(live.castles.map(castleKey));
  const currentKeys = new Set(current.map(castleKey));
  const lost = current.filter((castle) => !liveKeys.has(castleKey(castle)));
  const gained = live.castles.filter((castle) => !currentKeys.has(castleKey(castle)));
  if (lost.length === 0 && gained.length === 0) return null;
  const kept = lost.filter((castle) => {
    const key = castleKey(castle);
    if (claimed.has(key) || !isCapture(castle[2], readAt, timezone)) return false;
    return !memory.wasMissing({ playerId: stored.id, key }, readAt);
  });
  const castles = [...live.castles, ...kept];
  const changed = kept.length < lost.length || gained.length > 0;
  return {
    update: changed
      ? {
          playerId: stored.id,
          castles,
          movements: castleMovements(stored.id, current, castles, (type, key) => previousOwnerOf(stored.id, type, key)),
          // The fill compares honor as soon as a player has castles, so a wiped player gets its real one back with them
          reappeared: current.length === 0 ? { honor: live.honor, isRuin: live.isRuin } : null,
        }
      : null,
    missing: kept.map((castle) => ({ playerId: stored.id, key: castleKey(castle) })),
    abnormal: [...lost, ...gained].some((castle) => !isInMonthlyReset(castle[2], readAt, timezone)),
  };
}

export function planLivePromotion(
  stored: StoredPlayerState[],
  live: LiveLootPlayer[],
  context: PromotionContext,
): LivePromotion {
  const liveById = new Map(live.map((player) => [player.playerId, player]));
  const claimed = new Set(live.flatMap((player) => player.castles.map(castleKey)));
  const previousOwnerOf = ownerLookup(stored, context);
  const promotion: LivePromotion = { peace: [], castles: [], missing: [], changedPlayers: 0 };
  for (const player of stored) {
    const reading = liveById.get(player.id);
    if (!reading) continue;
    const peace = planPeace(player, reading);
    if (peace) promotion.peace.push(peace);
    const castles = planCastles(player, reading, claimed, previousOwnerOf, context);
    if (castles?.update) promotion.castles.push(castles.update);
    if (castles) promotion.missing.push(...castles.missing);
    if (castles?.abnormal || peace?.stateRow) promotion.changedPlayers++;
  }
  return promotion;
}

export function maxChangedPlayers(readPlayers: number): number {
  return Math.max(MIN_ABNORMAL_CHANGES, Math.floor(readPlayers * ABNORMAL_SHARE));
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

function placeOf(movement: CastleMovement): string {
  return [movement.position_x_old, movement.position_y_old, movement.position_x_new, movement.position_y_new]
    .map((value) => value || '')
    .join(',');
}

function touches(row: CastleMovement, movement: CastleMovement): boolean {
  if (row.player_id !== movement.player_id || row.castle_type !== movement.castle_type) return false;
  const places = (entry: CastleMovement): string[] =>
    [
      [entry.position_x_old, entry.position_y_old],
      [entry.position_x_new, entry.position_y_new],
    ]
      .filter(([x, y]) => x || y)
      .map(([x, y]) => `${x || 0},${y || 0}`);
  const wanted = new Set(places(movement));
  return places(row).some((place) => wanted.has(place));
}

export function withoutRecorded(movements: CastleMovement[], recent: CastleMovement[]): CastleMovement[] {
  return movements.filter((movement) => {
    const last = recent.filter((row) => touches(row, movement)).at(-1);
    return !last || last.movement_type !== movement.movement_type || placeOf(last) !== placeOf(movement);
  });
}

async function readRecentMovements(db: PromotionDb, playerIds: number[]): Promise<CastleMovement[]> {
  const { rows } = await db.query(
    `SELECT player_id, castle_type, movement_type, position_x_old, position_y_old, position_x_new, position_y_new
        FROM player_castle_movements_history
      WHERE player_id = ANY($1::int[]) AND created_at > NOW() - INTERVAL '${MOVEMENT_DEDUPE_HOURS} hours'
      ORDER BY created_at, id`,
    [playerIds],
  );
  return rows.map((row) => ({
    ...row,
    player_id: Number(row.player_id),
    castle_type: Number(row.castle_type),
  }));
}

async function writeCastles(db: PromotionDb, updates: CastlesUpdate[], fillDied: boolean): Promise<number> {
  if (updates.length === 0) return 0;
  const planned = updates.flatMap((update) => update.movements);
  const playerIds = updates.map((update) => update.playerId);
  const movements = fillDied ? withoutRecorded(planned, await readRecentMovements(db, playerIds)) : planned;
  for (const movement of movements) {
    await db.query(
      `INSERT INTO player_castle_movements_history
         (player_id, castle_type, movement_type, position_x_old, position_y_old, position_x_new, position_y_new,
          previous_owner_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        movement.player_id,
        movement.castle_type,
        movement.movement_type,
        movement.position_x_old || null,
        movement.position_y_old || null,
        movement.position_x_new || null,
        movement.position_y_new || null,
        movement.previous_owner_id ?? null,
      ],
    );
  }
  for (const { playerId, castles, reappeared } of updates) {
    await db.query(
      `UPDATE players SET castles = $1::jsonb, honor = COALESCE($2, honor), is_ruin = COALESCE($3, is_ruin)
        WHERE id = $4`,
      [JSON.stringify(castles), reappeared?.honor ?? null, reappeared?.isRuin ?? null, playerId],
    );
  }
  return movements.length;
}

export async function promoteLiveRead(
  db: PromotionDb,
  live: LiveLootPlayer[],
  context: PromotionContext,
): Promise<PromotionOutcome> {
  if (live.length === 0) {
    return { promoted: true, changed: false, peace: 0, stateRows: 0, castles: 0, movements: 0 };
  }
  await db.query('BEGIN');
  try {
    await db.query(GIVE_WAY_TO_FILL);
    const idleFill = (await playersAreLocked(db)) ? null : await readIdleFill(db);
    if (!idleFill) {
      await db.query('ROLLBACK');
      return { promoted: false };
    }
    // Every castle owner is read, in the ranking or not, to name who lost a captured castle
    const { rows } = await db.query(
      `SELECT id, honor, remaining_peace_time, peace_disabled_at, is_ruin, castles
         FROM players WHERE id = ANY($1::bigint[]) OR castles <> '[]'::jsonb`,
      [live.map((player) => player.playerId)],
    );
    const plan = planLivePromotion(rows.map(toStoredState), live, context);
    if (plan.changedPlayers > maxChangedPlayers(live.length)) {
      await db.query('ROLLBACK');
      return { promoted: false, refusedChanges: plan.changedPlayers };
    }
    const { rows: tables } = await db.query(`SELECT to_regclass('player_state_history') IS NOT NULL AS present`);
    const stateRows = await writePeace(db, plan.peace, tables[0]?.present === true);
    const movements = await writeCastles(db, plan.castles, idleFill.fillDied);
    await db.query('COMMIT');
    context.memory.replace(plan.missing, context.readAt);
    return {
      promoted: true,
      changed: plan.peace.length + plan.castles.length > 0,
      peace: plan.peace.length,
      stateRows,
      castles: plan.castles.length,
      movements,
    };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
