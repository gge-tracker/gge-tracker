//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import { LiveLootPlayer, MAX_STALLS, RankingPage, toLiveLootPlayer } from './live-loot';
import { RankingCursor } from './ranking-cursor';

export const MIGHT_LT = 6;
export const MIGHT_BRACKETS = 6;
const MAX_PAGES = 10_000;

export type MightPageReader = (bracket: number, sv: number) => Promise<RankingPage | null>;

export interface LiveMightSweep {
  players: LiveLootPlayer[];
  calls: number;
  skippedRanks: number;
}

export class LiveMightUnreadable extends Error {}

export async function readLiveMightRanking(readPage: MightPageReader): Promise<LiveMightSweep> {
  const sweep: LiveMightSweep = { players: [], calls: 0, skippedRanks: 0 };
  const byId = new Map<number, LiveLootPlayer>();
  for (let bracket = 1; bracket <= MIGHT_BRACKETS; bracket++) await readBracket(readPage, bracket, sweep, byId);
  sweep.players = [...byId.values()];
  return sweep;
}

async function readBracket(
  readPage: MightPageReader,
  bracket: number,
  sweep: LiveMightSweep,
  byId: Map<number, LiveLootPlayer>,
): Promise<void> {
  const cursor = new RankingCursor(1);
  let lastRank = 0;
  let stalls = 0;
  while (true) {
    if (sweep.calls >= MAX_PAGES) throw new LiveMightUnreadable(`gave up after ${MAX_PAGES} pages`);
    sweep.calls++;
    const page = await readPage(bracket, cursor.sv);
    if (!page) throw new LiveMightUnreadable(`might bracket ${bracket} did not answer at SV ${cursor.sv}`);
    if (page.rows.length === 0) {
      if (lastRank < page.ranked) throw new LiveMightUnreadable(`might bracket ${bracket} stopped at ${lastRank}`);
      break;
    }
    if (!cursor.advance(page.rows)) continue;
    const players = page.rows.map((row) => toLiveLootPlayer(row, page.readAt)).filter((player) => player !== null);
    for (const player of players) if (player.might > 0) byId.set(player.playerId, player);
    lastRank = Math.max(lastRank, ...page.rows.map((row) => Number(row[0])));
    if (lastRank >= page.ranked || players.some((player) => player.might === 0)) break;
    stalls = cursor.stalled ? stalls + 1 : 0;
    if (stalls >= MAX_STALLS) {
      throw new LiveMightUnreadable(`might bracket ${bracket} keeps answering rank ${lastRank}`);
    }
  }
  sweep.skippedRanks += cursor.skippedRanks;
}

export function mergeLivePlayers(might: LiveLootPlayer[], loot: LiveLootPlayer[]): LiveLootPlayer[] {
  const byId = new Map(loot.filter((player) => player.might > 0).map((player) => [player.playerId, player]));
  for (const player of might) byId.set(player.playerId, player);
  return [...byId.values()];
}
