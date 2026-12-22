import * as express from 'express';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { DEFAULT_LOOT_RESET, lootWeekStart } from '../helper/loot-reset';
import { ApiProfiles } from './api-profiles';

interface LiveReadingRow {
  at: number;
  rank: number;
  loot: string;
  might: string;
  honor: number;
  peace_until: number | null;
  castles: { x: number; y: number; type: number }[];
}

interface LiveRankingRow {
  player_id: number;
  rank: number;
  loot: string;
  previous_loot: string | null;
  might: string;
  peace_until: number | null;
}

interface ReadTimes {
  latest: number | null;
  previous: number | null;
  complete: boolean;
}

type QueryParameters = Record<string, string | number>;

export abstract class ApiLiveLoot implements ApiHelper {
  private static readonly CACHE_TTL_SECONDS = 60;
  // Mirrors the scraper's floor, so an interval below it reads as the one actually run
  private static readonly MIN_INTERVAL_MINUTES = 5;
  private static readonly MISSING_SCHEMA_ERRORS = new Set(['UNKNOWN_TABLE', 'UNKNOWN_DATABASE']);

  public static async getPlayerLiveLoot(request: express.Request, response: express.Response): Promise<void> {
    const id = ApiHelper.verifyIdWithCountryCode(request.params.playerId);
    const context = id === false ? null : ApiProfiles.contextFor(id, new Set());
    if (!context) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
      return;
    }
    try {
      const key = `live-loot:player:${context.server}:${context.localId}`;
      const cached = await ApiHelper.redisClient.get(key);
      if (cached) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cached));
        return;
      }
      const weekStart = ApiLiveLoot.weekStartOf(context.code);
      const [readings, reads] = await Promise.all([
        ApiLiveLoot.select<LiveReadingRow>(
          `SELECT toUnixTimestamp(read_at) AS at, rank, loot, might, honor,
              toUnixTimestamp(peace_until) AS peace_until, castles
            FROM ggetracker_global.player_live_loot
            WHERE server = {server:String} AND player_id = {player:UInt32}
              AND read_at >= toDateTime({since:UInt32})
            ORDER BY read_at`,
          { server: context.server, player: context.localId, since: Math.floor(weekStart / 1000) },
        ),
        ApiLiveLoot.readTimes(context.server),
      ]);
      const latest = readings.at(-1);
      const body = {
        ...ApiLiveLoot.describeServer(context.server),
        week_start: new Date(weekStart).toISOString(),
        last_read_at: ApiLiveLoot.isoOrNull(reads.latest),
        readings: readings.map((row) => ({
          read_at: ApiLiveLoot.isoOrNull(row.at),
          loot: Number(row.loot),
          rank: row.rank,
        })),
        current: latest
          ? {
              read_at: ApiLiveLoot.isoOrNull(latest.at),
              loot: Number(latest.loot),
              rank: latest.rank,
              might: Number(latest.might),
              honor: latest.honor,
              peace_until: ApiLiveLoot.isoOrNull(latest.peace_until),
              castles: latest.castles,
            }
          : null,
      };
      void ApiHelper.updateCache(key, body, ApiLiveLoot.CACHE_TTL_SECONDS);
      response.status(ApiHelper.HTTP_OK).send(body);
    } catch (error) {
      ApiLiveLoot.fail(request, response, error, 'getPlayerLiveLoot');
    }
  }

  public static async getLiveLootRanking(request: express.Request, response: express.Response): Promise<void> {
    try {
      const server = String(request['language']);
      const code = String(request['code']);
      const page = ApiHelper.validatePageNumber(request.query.page);
      const size = ApiHelper.parsePageSize(request.query.size);
      const key = `live-loot:ranking:${server}:${page}:${size}`;
      const cached = await ApiHelper.redisClient.get(key);
      if (cached) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cached));
        return;
      }
      const reads = await ApiLiveLoot.readTimes(server);
      const { rows, total } = await ApiLiveLoot.readRankingPage(server, reads, page, size);
      const names = await ApiLiveLoot.readNames(server, rows);
      const body = {
        ...ApiLiveLoot.describeServer(server),
        last_read_at: ApiLiveLoot.isoOrNull(reads.latest),
        previous_read_at: ApiLiveLoot.isoOrNull(reads.previous),
        complete: reads.complete,
        players: rows.map((row) => ({
          player_id: ApiHelper.addCountryCode(String(row.player_id), code),
          player_name: names.get(row.player_id)?.name ?? null,
          alliance_name: names.get(row.player_id)?.alliance_name ?? null,
          rank: row.rank,
          loot: Number(row.loot),
          gain: row.previous_loot === null ? null : Number(row.loot) - Number(row.previous_loot),
          might: Number(row.might),
          peace_until: ApiLiveLoot.isoOrNull(row.peace_until),
        })),
        pagination: {
          current_page: page,
          total_pages: Math.ceil(total / size),
          current_items_count: rows.length,
          total_items_count: total,
        },
      };
      void ApiHelper.updateCache(key, body, ApiLiveLoot.CACHE_TTL_SECONDS);
      response.status(ApiHelper.HTTP_OK).send(body);
    } catch (error) {
      ApiLiveLoot.fail(request, response, error, 'getLiveLootRanking');
    }
  }

  private static describeServer(server: string): { server: string; enabled: boolean; interval_minutes: number | null } {
    const scraping = ApiHelper.ggeTrackerManager.getServerDefinition(server)?.scraping;
    const enabled = scraping?.fastRefresh === true;
    return {
      server,
      enabled,
      interval_minutes: enabled
        ? Math.max(ApiLiveLoot.MIN_INTERVAL_MINUTES, scraping.fastRefreshMinMinutes ?? 0)
        : null,
    };
  }

  private static weekStartOf(code: string): number {
    const reset = ApiHelper.ggeTrackerManager.getServerLootResetByCode(code) ?? DEFAULT_LOOT_RESET;
    return lootWeekStart(Date.now(), reset);
  }

  private static async readTimes(server: string): Promise<ReadTimes> {
    const rows = await ApiLiveLoot.select<{ at: number; complete: boolean }>(
      `SELECT toUnixTimestamp(read_at) AS at, complete
        FROM ggetracker_global.live_loot_reads
        WHERE server = {server:String}
        ORDER BY read_at DESC
        LIMIT 2`,
      { server },
    );
    return { latest: rows[0]?.at ?? null, previous: rows[1]?.at ?? null, complete: rows[0]?.complete ?? true };
  }

  private static async readRankingPage(
    server: string,
    reads: ReadTimes,
    page: number,
    size: number,
  ): Promise<{ rows: LiveRankingRow[]; total: number }> {
    if (reads.latest === null) return { rows: [], total: 0 };
    const parameters = { server, latest: reads.latest, previous: reads.previous ?? 0 };
    const [rows, counts] = await Promise.all([
      ApiLiveLoot.select<LiveRankingRow>(
        `SELECT current.player_id AS player_id, current.rank AS rank, current.loot AS loot,
            if(previous.player_id = 0, NULL, previous.loot) AS previous_loot,
            current.might AS might, toUnixTimestamp(current.peace_until) AS peace_until
          FROM (
            SELECT player_id, rank, loot, might, peace_until
            FROM ggetracker_global.player_live_loot
            WHERE server = {server:String} AND read_at = toDateTime({latest:UInt32})
          ) AS current
          LEFT JOIN (
            SELECT player_id, loot
            FROM ggetracker_global.player_live_loot
            WHERE server = {server:String} AND read_at = toDateTime({previous:UInt32})
          ) AS previous ON previous.player_id = current.player_id
          ORDER BY current.loot DESC, current.player_id
          LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
        { ...parameters, limit: size, offset: (page - 1) * size },
      ),
      ApiLiveLoot.select<{ total: number }>(
        `SELECT count() AS total FROM ggetracker_global.player_live_loot
          WHERE server = {server:String} AND read_at = toDateTime({latest:UInt32})`,
        parameters,
      ),
    ]);
    return { rows, total: Number(counts[0]?.total ?? 0) };
  }

  private static async readNames(
    server: string,
    rows: LiveRankingRow[],
  ): Promise<Map<number, { name: string; alliance_name: string | null }>> {
    const pool = ApiHelper.ggeTrackerManager.getPgSqlPool(server);
    if (!pool || rows.length === 0) return new Map();
    const { rows: names } = await pool.query<{ id: number; name: string; alliance_name: string | null }>(
      `SELECT P.id, P.name, A.name AS alliance_name
        FROM players P LEFT JOIN alliances A ON A.id = P.alliance_id
        WHERE P.id = ANY($1)`,
      [rows.map((row) => row.player_id)],
    );
    return new Map(names.map((row) => [Number(row.id), { name: row.name, alliance_name: row.alliance_name }]));
  }

  private static async select<T>(query: string, parameters: QueryParameters): Promise<T[]> {
    const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    try {
      const result = await clickhouseClient.query({ query, query_params: parameters, format: 'JSONEachRow' });
      return await result.json<T>();
    } catch (error) {
      if (ApiLiveLoot.MISSING_SCHEMA_ERRORS.has((error as { type?: string }).type ?? '')) return [];
      throw error;
    }
  }

  private static isoOrNull(seconds: number | null | undefined): string | null {
    return seconds ? new Date(Number(seconds) * 1000).toISOString() : null;
  }

  private static fail(request: express.Request, response: express.Response, error: unknown, origin: string): void {
    const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
    response.status(code).send({ error: message });
    ApiHelper.logError(error, origin, request);
  }
}
