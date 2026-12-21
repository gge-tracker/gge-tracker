//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import axios from 'axios';
import { Pool } from 'pg';
import { createClient } from 'redis';
import { isSocketDown, readBridgeStatus, reportDisconnectedAccount } from './bridge-status';
import { FailureStreaks } from './failure-streaks';
import { lootWeekStart } from './loot-reset';
import {
  LiveLootPlayer,
  RankingPage,
  WEEKLY_LOOT_LT,
  readLiveLootRanking,
  toLiveLootRows,
  unwrapLiveLoot,
} from './live-loot';
import { LiveLootStore } from './live-loot-store';
import { PromotionOutcome, promoteLiveRead } from './live-promote';
import { ScrapingServer, readScrapingServers } from './servers-file';
import Utils from './utils';
import { WORKER_LANES, runInLanes } from './worker-lanes';

const TICK_MS = Number(process.env.LIVE_LOOT_TICK_MS) || 60_000;
const BRIDGE_URL = process.env.LIVE_LOOT_BRIDGE_URL || 'http://empire-api:3000';
const PAGE_ATTEMPTS = 3;
const PAGE_RETRY_MS = 2000;
const DUE_SLACK_MS = 30_000;

const failedReads = new FailureStreaks('Live loot read', '428');
const pools = new Map<string, Pool>();
const redis = createClient({ url: process.env.REDIS_URL || 'redis://redis-server:6379' });
redis.on('error', (error) => Utils.logWarning('Live loot: Redis error:', Utils.describeError(error)));
const lastStartedAt = new Map<string, number>();
const store = new LiveLootStore({
  url: process.env.CLICKHOUSE_URL || 'http://clickhouse:8123',
  user: process.env.CLICKHOUSE_USER || 'default',
  password: process.env.CLICKHOUSE_PASSWORD || '',
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function serverUrl(server: ScrapingServer): string {
  return `${BRIDGE_URL}/${server.zone}/`;
}

async function readRankingPage(server: ScrapingServer, sv: number): Promise<RankingPage | null> {
  const url = encodeURI(`${serverUrl(server)}hgh/"LT":${WEEKLY_LOOT_LT},"LID":1,"SV":"${sv}"`);
  for (let attempt = 0; attempt < PAGE_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(PAGE_RETRY_MS);
    try {
      const { data } = await axios.get(url, { timeout: 15_000 });
      if (String(data?.return_code) !== '0') continue;
      return {
        rows: data?.content?.L ?? [],
        ranked: Number(data?.content?.LR) || 0,
      };
    } catch {
      continue;
    }
  }
  return null;
}

function poolOf(server: ScrapingServer): Pool {
  let pool = pools.get(server.server);
  if (!pool) {
    pool = new Pool({
      host: process.env.SQL_HOST || 'postgres',
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: server.sql,
      port: 5432,
      max: 1,
    });
    pools.set(server.server, pool);
  }
  return pool;
}

async function bumpLiveVersion(server: ScrapingServer): Promise<void> {
  if (!redis.isOpen) await redis.connect();
  await redis.incr(`live-version:${server.server}`);
}

async function promote(
  server: ScrapingServer,
  players: LiveLootPlayer[],
  readAt: number,
): Promise<PromotionOutcome | null> {
  if (!process.env.SQL_USER) return null;
  try {
    const client = await poolOf(server).connect();
    try {
      const outcome = await promoteLiveRead(client, players, readAt);
      if (outcome.promoted && outcome.changed) await bumpLiveVersion(server);
      return outcome;
    } finally {
      client.release();
    }
  } catch (error) {
    Utils.logWarning(`Live loot promotion of ${server.server} failed: ${Utils.describeError(error)}`);
    return null;
  }
}

async function refreshServer(server: ScrapingServer): Promise<void> {
  const startedAt = Date.now();
  const sweep = await readLiveLootRanking((sv) => readRankingPage(server, sv), server.fastRefreshMaxRank);
  const finishedAt = Date.now();
  const recent = server.lootReset
    ? await store.readRecentLoot(server.server, server.olap, lootWeekStart(startedAt, server.lootReset))
    : new Map();
  const unwrapped = unwrapLiveLoot(sweep.players, recent, server.lootReset, startedAt, finishedAt);
  const rows = toLiveLootRows(server.server, startedAt, unwrapped);
  await store.write({
    server: server.server,
    readAt: startedAt,
    ranked: sweep.ranked,
    rows,
    complete: sweep.complete,
  });
  const promotion = await promote(server, sweep.players, startedAt);
  const wraps = unwrapped.filter((entry) => entry.kind === 'wrapped').length;
  Utils.logRecord(
    'info',
    {
      event: 'live_loot',
      server: server.server,
      ranked: sweep.ranked,
      stored: rows.length,
      complete: sweep.complete,
      calls: sweep.calls,
      skippedRanks: sweep.skippedRanks,
      wraps,
      promoted: promotion?.promoted ?? false,
      peaceChanges: promotion?.promoted ? promotion.peace : 0,
      stateRows: promotion?.promoted ? promotion.stateRows : 0,
      castleMoves: promotion?.promoted ? promotion.moves : 0,
      durationMs: Date.now() - startedAt,
    },
    `${server.server}: ${rows.length} looters read in ${sweep.calls} calls`,
  );
}

function isDue(server: ScrapingServer, now: number): boolean {
  const last = lastStartedAt.get(server.server);
  if (last === undefined) return true;
  return now - last >= (server.fastRefreshMinutes ?? 0) * 60_000 - DUE_SLACK_MS;
}

function readEnabledServers(): ScrapingServer[] {
  try {
    return readScrapingServers().filter((server) => server.fastRefreshMinutes !== null);
  } catch (error) {
    Utils.logWarning('Live loot: cannot read the servers file:', (error as Error).message);
    return [];
  }
}

async function tick(): Promise<void> {
  const now = Date.now();
  const due = readEnabledServers().filter((server) => isDue(server, now));
  if (due.length === 0) return;
  const bridge = await readBridgeStatus(BRIDGE_URL);
  await runInLanes(due, WORKER_LANES, async (server) => {
    if (isSocketDown(bridge, server.zone)) {
      reportDisconnectedAccount(server.server, serverUrl(server), 'live loot');
      return;
    }
    lastStartedAt.set(server.server, Date.now());
    try {
      await refreshServer(server);
      failedReads.recordSuccess(server);
    } catch (error) {
      const reason = Utils.describeError(error);
      Utils.logWarning(`Live loot read of ${server.server} failed: ${reason}`);
      failedReads.recordFailure(server, reason);
    }
  });
}

async function main(): Promise<void> {
  Utils.logMessage('Live loot worker started');
  while (true) {
    const start = Date.now();
    await tick();
    await sleep(Math.max(1000, TICK_MS - (Date.now() - start)));
  }
}

void main();
