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
import { createClient } from 'redis';
import { isSocketDown, readBridgeStatus, reportDisconnectedAccount } from './bridge-status';
import { FailureStreaks } from './failure-streaks';
import { PgLiveDatabase } from './live-database';
import { LiveLootStore } from './live-loot-store';
import { LiveRefresher } from './live-refresher';
import { LiveScheduler, RunOutcome } from './live-scheduler';
import { ScrapingServer, readScrapingServers } from './servers-file';
import Utils from './utils';

const TICK_MS = Number(process.env.LIVE_LOOT_TICK_MS) || 15_000;
const MAX_RUNS = Math.max(1, Number(process.env.LIVE_LOOT_MAX_RUNS) || 8);
const BRIDGE_URL = process.env.LIVE_LOOT_BRIDGE_URL || 'http://empire-api:3000';

const CASTLES_READ_TTL_SECONDS = 24 * 3600;

let enabledServers = new Set<string>();

const failedReads = new FailureStreaks('Live loot read', '428');
const redis = createClient({ url: process.env.REDIS_URL || 'redis://redis-server:6379' });
redis.on('error', (error) => Utils.logWarning('Live loot: Redis error:', Utils.describeError(error)));

const refresher = new LiveRefresher({
  bridgeUrl: BRIDGE_URL,
  get: async (url): Promise<any> => (await axios.get(url, { timeout: 15_000 })).data,
  sleep,
  now: Date.now,
  store: new LiveLootStore({
    url: process.env.CLICKHOUSE_URL || 'http://clickhouse:8123',
    user: process.env.CLICKHOUSE_USER || 'default',
    password: process.env.CLICKHOUSE_PASSWORD || '',
  }),
  database: new PgLiveDatabase(
    {
      host: process.env.SQL_HOST || 'postgres',
      port: 5432,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
    },
    (database, error) => Utils.logWarning(`Live loot: connection to ${database} lost:`, Utils.describeError(error)),
  ),
  isEnabled: (server): boolean => enabledServers.has(server),
  bumpLiveVersion: async (server): Promise<void> => {
    if (!redis.isOpen) await redis.connect();
    await redis.incr(`live-version:${server}`);
  },
  recordCastlesRead: async (server, readAt): Promise<void> => {
    if (!redis.isOpen) await redis.connect();
    await redis.set(`live-castles-read-at:${server}`, new Date(readAt).toISOString(), { EX: CASTLES_READ_TTL_SECONDS });
  },
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readEnabledServers(): ScrapingServer[] | null {
  try {
    const servers = readScrapingServers().filter((server) => server.fastRefresh);
    enabledServers = new Set(servers.map((server) => server.server));
    return servers;
  } catch (error) {
    Utils.logWarning('Live loot: cannot read the servers file:', (error as Error).message);
    return null;
  }
}

async function refresh(server: ScrapingServer): Promise<RunOutcome> {
  try {
    const outcome = await refresher.refresh(server);
    if (outcome === 'done') failedReads.recordSuccess(server);
    return outcome;
  } catch (error) {
    const reason = Utils.describeError(error);
    Utils.logWarning(`Live loot read of ${server.server} failed: ${reason}`);
    failedReads.recordFailure(server, reason);
    return 'failed';
  }
}

async function main(): Promise<void> {
  Utils.logMessage('Live loot worker started');
  const scheduler = new LiveScheduler<ScrapingServer>(
    {
      servers: readEnabledServers,
      isDisconnected: async (): Promise<(server: ScrapingServer) => boolean> => {
        const bridge = await readBridgeStatus(BRIDGE_URL);
        return (server) => {
          if (!isSocketDown(bridge, server.zone)) return false;
          reportDisconnectedAccount(server.server, `${BRIDGE_URL}/${server.zone}/`, 'live loot');
          return true;
        };
      },
      run: refresh,
      now: Date.now,
    },
    MAX_RUNS,
  );
  while (true) {
    await scheduler.tick();
    await sleep(TICK_MS);
  }
}

void main();
