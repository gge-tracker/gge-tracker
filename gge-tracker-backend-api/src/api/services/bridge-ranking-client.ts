import { RateLimiterQueue, RateLimiterRedis } from 'rate-limiter-flexible';
import { ApiHelper } from '../helper/api-helper';

export type GameRankingRow = [number, number, Record<string, any>];

export interface GameRankingPage {
  total: number;
  rows: GameRankingRow[];
}

export type BridgeFailure = 'game_unreachable' | 'no_answer' | 'busy';

export interface BridgeAnswer<T> {
  ok: boolean;
  value?: T;
  failure?: BridgeFailure;
}

const positiveInteger = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const BRIDGE_CALLS_PER_SECOND = positiveInteger(process.env.REALTIME_BRIDGE_CALLS_PER_SECOND, 100);
const QUEUE_SIZE = positiveInteger(process.env.REALTIME_BRIDGE_QUEUE_SIZE, 500);
const QUEUE_WAIT_SECONDS = 2;
const CALL_TIMEOUT_MS = 5000;
const STATUS_TTL_MS = 10_000;
const STATUS_TIMEOUT_MS = 2000;
const DEFAULT_WINDOW = 8;
const MAX_CALLS_PER_RANGE = 8;

export class BridgeRankingClient {
  private static instance: BridgeRankingClient | null = null;

  private readonly queue: RateLimiterQueue;
  private status: { readAt: number; zones: Record<string, boolean> | null } = { readAt: 0, zones: null };
  private pendingStatus: Promise<Record<string, boolean> | null> | null = null;

  private constructor(private readonly baseUrl: string) {
    const limiter = new RateLimiterRedis({
      storeClient: ApiHelper.redisClient,
      useRedisPackage: true,
      keyPrefix: 'realtime-bridge-calls',
      points: BRIDGE_CALLS_PER_SECOND,
      duration: 1,
    });
    this.queue = new RateLimiterQueue(limiter, { maxQueueSize: QUEUE_SIZE });
  }

  public static get(): BridgeRankingClient {
    BridgeRankingClient.instance ??= new BridgeRankingClient(String(process.env.GGE_API_URL ?? ''));
    return BridgeRankingClient.instance;
  }

  public async isZoneConnected(zone: string): Promise<boolean | null> {
    const zones = await this.readStatus();
    if (!zones) return null;
    return zones[zone] === true;
  }

  public async readPage(
    zone: string,
    highscoreType: number,
    bracket: number,
    sv: string,
  ): Promise<BridgeAnswer<GameRankingPage>> {
    if (!(await this.acquire())) return { ok: false, failure: 'busy' };
    const url = `${this.baseUrl}/${zone}/hgh/${encodeURIComponent(`"LT":${highscoreType},"LID":${bracket},"SV":"${sv}"`)}`;
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
      if (!answer.ok) return { ok: false, failure: 'game_unreachable' };
      const data = await answer.json();
      if (String(data?.return_code) !== '0' || !data?.content) return { ok: false, failure: 'no_answer' };
      return {
        ok: true,
        value: { total: Number(data.content.LR) || 0, rows: Array.isArray(data.content.L) ? data.content.L : [] },
      };
    } catch {
      return { ok: false, failure: 'game_unreachable' };
    }
  }

  public async readRanks(
    zone: string,
    highscoreType: number,
    bracket: number,
    first: number,
    count: number,
  ): Promise<BridgeAnswer<GameRankingPage>> {
    const byRank = new Map<number, GameRankingRow>();
    let window = DEFAULT_WINDOW;
    let total = Number.POSITIVE_INFINITY;
    let next = first;
    for (let call = 0; call < MAX_CALLS_PER_RANGE; call++) {
      const last = Math.min(first + count - 1, total);
      if (next > last) break;
      const answer = await this.readPage(zone, highscoreType, bracket, String(next + Math.floor(window / 2) - 1));
      if (!answer.ok) return answer;
      total = answer.value.total;
      if (answer.value.rows.length === 0) break;
      window = answer.value.rows.length;
      for (const row of answer.value.rows) {
        if (row[0] >= first && row[0] <= first + count - 1) byRank.set(row[0], row);
      }
      const missing = this.firstMissingRank(byRank, next, Math.min(first + count - 1, total));
      if (missing === next && !answer.value.rows.some((row) => row[0] >= next)) break;
      next = missing;
    }
    const rows = [...byRank.values()].sort((a, b) => a[0] - b[0]);
    return { ok: true, value: { total: Number.isFinite(total) ? total : 0, rows } };
  }

  private firstMissingRank(byRank: Map<number, GameRankingRow>, from: number, to: number): number {
    for (let rank = from; rank <= to; rank++) {
      if (!byRank.has(rank)) return rank;
    }
    return to + 1;
  }

  private async acquire(): Promise<boolean> {
    try {
      await this.queue.removeTokens(1, 'bridge', Math.floor(Date.now() / 1000) + QUEUE_WAIT_SECONDS);
      return true;
    } catch {
      return false;
    }
  }

  private async readStatus(): Promise<Record<string, boolean> | null> {
    if (Date.now() - this.status.readAt < STATUS_TTL_MS) return this.status.zones;
    this.pendingStatus ??= this.fetchStatus().finally(() => (this.pendingStatus = null));
    return this.pendingStatus;
  }

  private async fetchStatus(): Promise<Record<string, boolean> | null> {
    let zones: Record<string, boolean> | null = null;
    try {
      const answer = await fetch(`${this.baseUrl}/status`, { signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
      if (answer.ok) zones = (await answer.json()) as Record<string, boolean>;
    } catch {
      zones = null;
    }
    this.status = { readAt: Date.now(), zones };
    return zones;
  }
}
