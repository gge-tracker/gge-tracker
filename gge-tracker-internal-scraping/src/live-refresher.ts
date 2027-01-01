//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

import { CastleMemory } from './castle-memory';
import { FillStarted, FillWatch, ReadStopped } from './fill-state';
import { LiveDatabase, LiveLease } from './live-database';
import {
  LiveLootPlayer,
  LiveLootSweep,
  RankingPage,
  WEEKLY_LOOT_LT,
  readLiveLootRanking,
  toLiveLootRows,
  unwrapLiveLoot,
  withoutEarlyResets,
  withoutOldWeek,
} from './live-loot';
import { LiveLootStore } from './live-loot-store';
import { MIGHT_LT, readLiveMightRanking } from './live-might';
import { readRankingPage } from './live-page-reader';
import { LivePassResult, runLivePass } from './live-pass';
import { PromotionOutcome, promoteLiveRead } from './live-promote';
import { mayHoldOldWeek } from './live-reset-window';
import { RunOutcome } from './live-scheduler';
import { lootWeekStart } from './loot-reset';
import { ScrapingServer } from './servers-file';
import Utils from './utils';

export const MAX_PASS_MS = 15 * 60_000;
const VERSION_TIMEOUT_MS = 5000;

export type LiveServer = Pick<
  ScrapingServer,
  'server' | 'zone' | 'sql' | 'olap' | 'lootReset' | 'fastRefreshMinMinutes' | 'fastRefreshMaxRank'
>;

export interface RefresherSteps {
  bridgeUrl: string;
  get(url: string): Promise<any>;
  sleep(ms: number): Promise<void>;
  now(): number;
  store: Pick<LiveLootStore, 'readRecentLoot' | 'readFinalLoot' | 'write'>;
  database: LiveDatabase;
  isEnabled(server: string): boolean;
  bumpLiveVersion(server: string): Promise<void>;
  recordCastlesRead(server: string, readAt: number): Promise<void>;
  versionTimeoutMs?: number;
}

function logPass(server: LiveServer, result: LivePassResult, durationMs: number): void {
  const written = result.promotion?.promoted ? result.promotion : null;
  Utils.logRecord(
    'info',
    {
      event: 'live_loot',
      server: server.server,
      deferred: result.deferred,
      loot: result.loot,
      ranked: result.lootSweep?.ranked ?? 0,
      stored: result.storedLoot,
      complete: result.lootSweep?.complete ?? false,
      calls: (result.lootSweep?.calls ?? 0) + (result.mightSweep?.calls ?? 0),
      skippedRanks: (result.lootSweep?.skippedRanks ?? 0) + (result.mightSweep?.skippedRanks ?? 0),
      castles: result.castles,
      refusedChanges:
        written === null && result.promotion?.promoted === false ? result.promotion.refusedChanges : undefined,
      players: result.mightSweep?.players.length ?? 0,
      promoted: written !== null,
      peaceChanges: written?.peace ?? 0,
      stateRows: written?.stateRows ?? 0,
      castleChanges: written?.castles ?? 0,
      castleMoves: written?.movements ?? 0,
      durationMs,
    },
    result.deferred
      ? `${server.server}: live read stopped for the hourly fill, or because it was turned off`
      : `${server.server}: ${result.storedLoot} looters stored, ${written?.movements ?? 0} movements`,
  );
}

export class LiveRefresher {
  private readonly memories = new Map<string, CastleMemory>();

  constructor(private readonly steps: RefresherSteps) {}

  public async refresh(server: LiveServer): Promise<RunOutcome> {
    const lease = await this.steps.database.lease(server.sql);
    if (lease === null) {
      Utils.logWarning(`Live read of ${server.server} skipped: another process already reads it`);
      return 'busy';
    }
    const startedAt = this.steps.now();
    try {
      const result = await this.pass(server, lease, startedAt);
      logPass(server, result, this.steps.now() - startedAt);
      if (result.deferred) return 'deferred';
      if (result.errors.length > 0) throw result.errors[0];
      return 'done';
    } finally {
      await lease.release();
    }
  }

  private pass(server: LiveServer, lease: LiveLease, startedAt: number): Promise<LivePassResult> {
    const { now } = this.steps;
    const watch = new FillWatch(() => this.steps.database.fillState(server.sql), undefined, now);
    const beforeEachCall = async (): Promise<void> => {
      if (lease.lost) throw new Error('the lock of this read was lost');
      if (now() - startedAt > MAX_PASS_MS) throw new Error(`the read took more than ${MAX_PASS_MS / 60_000} minutes`);
      if (!this.steps.isEnabled(server.server)) throw new ReadStopped('the fast refresh was turned off');
      await watch.stopIfFillRuns();
    };
    const page = (lt: number, bracket: number, sv: number): Promise<RankingPage | null> =>
      readRankingPage({ ...this.steps, beforeEachCall }, `${this.steps.bridgeUrl}/${server.zone}/`, lt, bracket, sv);
    return runLivePass({
      reset: server.lootReset,
      now,
      fillState: () => this.steps.database.fillState(server.sql),
      readLoot: () => readLiveLootRanking((sv) => page(WEEKLY_LOOT_LT, 1, sv), server.fastRefreshMaxRank),
      storeLoot: (sweep, from, to) => this.storeLoot(server, sweep, from, to),
      readMight: () => readLiveMightRanking((bracket, sv) => page(MIGHT_LT, bracket, sv)),
      promote: async (players, readAt) => {
        if (lease.lost) throw new Error('the lock of this read was lost');
        return this.promote(server, players, readAt);
      },
    });
  }

  private async storeLoot(
    server: LiveServer,
    sweep: LiveLootSweep,
    startedAt: number,
    finishedAt: number,
  ): Promise<number | null> {
    const { store, database } = this.steps;
    let players: LiveLootPlayer[] | null = sweep.players;
    let recent = new Map();
    if (server.lootReset) {
      const weekStart = lootWeekStart(startedAt, server.lootReset);
      if (mayHoldOldWeek(startedAt, server.lootReset)) {
        players = withoutOldWeek(players, await store.readFinalLoot(server.server, server.olap, weekStart));
        if (players === null) return null;
      }
      recent = await store.readRecentLoot(server.server, server.olap, weekStart, startedAt);
    }
    const unwrapped = withoutEarlyResets(unwrapLiveLoot(players, recent, server.lootReset, startedAt, finishedAt));
    if ((await database.fillState(server.sql)) === 'running') throw new FillStarted('the hourly fill started');
    const rows = toLiveLootRows(server.server, startedAt, unwrapped);
    await store.write({
      server: server.server,
      readAt: startedAt,
      ranked: sweep.ranked,
      rows,
      complete: sweep.complete,
    });
    return rows.length;
  }

  private async promote(server: LiveServer, players: LiveLootPlayer[], readAt: number): Promise<PromotionOutcome> {
    const context = { readAt, timezone: server.lootReset?.timezone ?? null, memory: this.memoryOf(server) };
    const outcome = await this.steps.database.withConnection(server.sql, (db) => promoteLiveRead(db, players, context));
    if (outcome.promoted && players.length > 0) await this.publishCastles(server, outcome.changed, readAt);
    return outcome;
  }

  private async publishCastles(server: LiveServer, changed: boolean, readAt: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Redis did not answer')),
        this.steps.versionTimeoutMs ?? VERSION_TIMEOUT_MS,
      );
    });
    try {
      if (changed) await Promise.race([this.steps.bumpLiveVersion(server.server), timeout]);
      await Promise.race([this.steps.recordCastlesRead(server.server, readAt), timeout]);
    } catch (error) {
      Utils.logWarning(`Live version or read date of ${server.server} not moved: ${Utils.describeError(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private memoryOf(server: LiveServer): CastleMemory {
    const memory = this.memories.get(server.server) ?? new CastleMemory();
    this.memories.set(server.server, memory);
    return memory;
  }
}
