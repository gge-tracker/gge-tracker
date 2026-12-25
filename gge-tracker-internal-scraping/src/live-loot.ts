//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import { LootReading, LootReadingKind, lootCounterValue, unwrapLootRun } from './loot-counter';
import { LootReset } from './loot-reset';
import { RankingCursor, ReverseRankingCursor } from './ranking-cursor';

export const WEEKLY_LOOT_LT = 2;
const MAX_PAGES = 5000;
export const MAX_STALLS = 3;

export type RankingRow = [number, number, Record<string, any>];

export interface RankingPage {
  rows: RankingRow[];
  ranked: number;
  readAt?: number;
}

type RowKeeper = (row: RankingRow, readAt: number | undefined) => void;

export type RankingPageReader = (sv: number) => Promise<RankingPage | null>;

export interface LiveLootPlayer {
  playerId: number;
  rank: number;
  raw: number;
  might: number;
  allianceId: number;
  honor: number;
  peaceSeconds: number;
  isRuin: boolean;
  readAt: number;
  castles: [number, number, number][];
}

export interface LiveLootSweep {
  players: LiveLootPlayer[];
  ranked: number;
  complete: boolean;
  calls: number;
  skippedRanks: number;
}

export interface LiveLootRow {
  server: string;
  player_id: number;
  read_at: string;
  rank: number;
  loot: number;
  might: number;
  alliance_id: number;
  honor: number;
  peace_until: string | null;
  castles: { x: number; y: number; type: number }[];
}

export class LiveLootUnreadable extends Error {}

export function toLiveLootPlayer(row: RankingRow, readAt = Date.now()): LiveLootPlayer | null {
  const infos = row[2];
  const playerId = Number(infos?.OID);
  if (!Number.isInteger(playerId) || playerId <= 0) return null;
  const castles = Array.isArray(infos.AP) ? infos.AP : [];
  return {
    playerId,
    rank: Number(row[0]),
    raw: Number(row[1]),
    might: Math.max(0, Number(infos.MP) || 0),
    allianceId: Number.isInteger(Number(infos.AID)) ? Number(infos.AID) : -1,
    honor: Number(infos.H) || 0,
    peaceSeconds: Math.max(0, Number(infos.RPT) || 0),
    isRuin: Number(infos.R) === 1,
    readAt,
    castles: castles
      .filter((castle: number[]) => castle[0] === 0)
      .map((castle: number[]): [number, number, number] => [castle[2], castle[3], castle[4]]),
  };
}

export async function readLiveLootRanking(readPage: RankingPageReader, maxRank: number | null): Promise<LiveLootSweep> {
  const sweep: LiveLootSweep = {
    players: [],
    ranked: 0,
    complete: true,
    calls: 0,
    skippedRanks: 0,
  };
  const seen = new Set<number>();
  const keep: RowKeeper = (row, readAt) => {
    const player = toLiveLootPlayer(row, readAt);
    if (player && !seen.has(player.playerId)) {
      seen.add(player.playerId);
      sweep.players.push(player);
    }
  };
  const reachedEnd = await readPositiveHead(readPage, maxRank, sweep, keep);
  if (!reachedEnd && sweep.ranked > 0) await readWrappedTail(readPage, sweep, keep);
  return sweep;
}

async function readPage(readPage: RankingPageReader, sv: number, sweep: LiveLootSweep): Promise<RankingPage> {
  if (sweep.calls >= MAX_PAGES) throw new LiveLootUnreadable(`gave up after ${MAX_PAGES} pages`);
  sweep.calls++;
  const page = await readPage(sv);
  if (!page) throw new LiveLootUnreadable(`the loot ranking did not answer at SV ${sv}`);
  sweep.ranked = Math.max(sweep.ranked, page.ranked);
  return page;
}

async function readPositiveHead(
  reader: RankingPageReader,
  maxRank: number | null,
  sweep: LiveLootSweep,
  keep: RowKeeper,
): Promise<boolean> {
  const cursor = new RankingCursor(1);
  let lastRank = 0;
  let stalls = 0;
  while (true) {
    const page = await readPage(reader, cursor.sv, sweep);
    if (page.rows.length === 0) {
      // A ranking that empties while it is read was reset by the game
      if (lastRank > 0) throw new LiveLootUnreadable(`the loot ranking stopped at rank ${lastRank}`);
      return true;
    }
    if (!cursor.advance(page.rows)) continue;
    for (const row of page.rows) {
      if (Number(row[1]) <= 0) return false;
      if (maxRank !== null && Number(row[0]) > maxRank) {
        sweep.complete = false;
        return false;
      }
      keep(row, page.readAt);
    }
    sweep.skippedRanks = cursor.skippedRanks;
    lastRank = Math.max(lastRank, ...page.rows.map((row) => Number(row[0])));
    if (lastRank >= page.ranked) return true;
    stalls = cursor.stalled ? stalls + 1 : 0;
    if (stalls >= MAX_STALLS) {
      throw new LiveLootUnreadable(`the loot ranking keeps answering rank ${lastRank}`);
    }
  }
}

async function readWrappedTail(reader: RankingPageReader, sweep: LiveLootSweep, keep: RowKeeper): Promise<void> {
  const cursor = new ReverseRankingCursor(sweep.ranked);
  let stalls = 0;
  // A counter past 2^31 reads negative, so the biggest looters of the week sort last
  while (true) {
    const page = await readPage(reader, cursor.sv, sweep);
    if (page.rows.length === 0) throw new LiveLootUnreadable('the end of the loot ranking did not answer');
    const wrapped = page.rows.filter((row) => Number(row[1]) < 0);
    for (const row of wrapped) keep(row, page.readAt);
    if (wrapped.length < page.rows.length) return;
    cursor.advance(page.rows);
    if (page.rows.some((row) => Number(row[0]) <= 1)) return;
    stalls = cursor.stalled ? stalls + 1 : 0;
    if (stalls >= MAX_STALLS) {
      throw new LiveLootUnreadable('the end of the loot ranking keeps answering the same ranks');
    }
  }
}

export interface UnwrappedLiveLoot {
  player: LiveLootPlayer;
  loot: number;
  kind: LootReadingKind;
}

export function unwrapLiveLoot(
  players: LiveLootPlayer[],
  recent: Map<number, LootReading[]>,
  reset: LootReset | null,
  startedAt: number,
  finishedAt: number,
): UnwrappedLiveLoot[] {
  if (reset === null) {
    return players.map((player) => ({
      player,
      loot: lootCounterValue(player.raw),
      kind: 'fresh',
    }));
  }
  const results = unwrapLootRun(
    players.map((player) => ({
      raw: player.raw,
      recent: recent.get(player.playerId) ?? [],
    })),
    { at: startedAt, finishedAt, reset },
  );
  return players.map((player, index) => ({
    player,
    loot: results[index].point,
    kind: results[index].kind,
  }));
}

const OLD_WEEK_SHARE = 0.25;
const OLD_WEEK_MIN_PLAYERS = 10;
const OLD_WEEK_MIN_LOOT = 500_000_000;

export function withoutOldWeek(players: LiveLootPlayer[], finals: Map<number, number>): LiveLootPlayer[] | null {
  const known = players.filter((player) => finals.has(player.playerId));
  const atLeastFinal = known.filter(
    (player) => lootCounterValue(player.raw) >= lootCounterValue(finals.get(player.playerId)!),
  );
  if (known.length >= OLD_WEEK_MIN_PLAYERS && atLeastFinal.length >= known.length * OLD_WEEK_SHARE) return null;
  const old = new Set(atLeastFinal.filter((player) => lootCounterValue(player.raw) >= OLD_WEEK_MIN_LOOT));
  return players.filter((player) => !old.has(player));
}

// A counter that restarted before the declared reset would end the player's week on a score near 0
export function withoutEarlyResets(unwrapped: UnwrappedLiveLoot[]): UnwrappedLiveLoot[] {
  return unwrapped.filter((entry) => entry.kind !== 'early-reset');
}

export function toClickHouseDateTime(at: number): string {
  return new Date(at).toISOString().slice(0, 19).replace('T', ' ');
}

// The game ranks a counter past 2^31 last; every skipped rank holds less loot than any stored player
export function rankByLoot(unwrapped: UnwrappedLiveLoot[]): number[] {
  const sorted = unwrapped.map(({ loot }) => loot).sort((a, b) => b - a);
  const firstRankOf = new Map<number, number>();
  sorted.forEach((loot, index) => {
    if (!firstRankOf.has(loot)) firstRankOf.set(loot, index + 1);
  });
  return unwrapped.map(({ loot }) => firstRankOf.get(loot)!);
}

export function toLiveLootRows(server: string, readAt: number, unwrapped: UnwrappedLiveLoot[]): LiveLootRow[] {
  const ranks = rankByLoot(unwrapped);
  return unwrapped.map(({ player, loot }, index) => ({
    server,
    player_id: player.playerId,
    read_at: toClickHouseDateTime(readAt),
    rank: ranks[index],
    loot,
    might: player.might,
    alliance_id: player.allianceId,
    honor: player.honor,
    peace_until: player.peaceSeconds > 0 ? toClickHouseDateTime(readAt + player.peaceSeconds * 1000) : null,
    castles: player.castles.map(([x, y, type]) => ({ x, y, type })),
  }));
}
