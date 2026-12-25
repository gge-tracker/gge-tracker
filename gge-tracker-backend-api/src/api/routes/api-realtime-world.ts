import * as crypto from 'node:crypto';
import { NodeClickHouseClient } from '@clickhouse/client/dist/client';
import * as express from 'express';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { RankingGame, RankingUniverse } from '../helper/ranking-universe';
import { RealtimeEvent, RealtimeEventCatalog } from '../helper/realtime-event-catalog';
import { IServerDefinition } from '../interfaces/interfaces';

interface WorldUniverse {
  game: RankingGame;
  servers: IServerDefinition[];
  byDatabase: Map<string, IServerDefinition>;
  databasePattern: string;
}

interface Edition {
  started_at: string;
  ended_at: string;
  running: boolean;
  servers: number;
}

interface ScoredPlayer {
  database: string;
  player_id: number;
  points: number;
  rank: number;
  server_rank?: number;
  edition_started_at?: string;
}

interface PlayerDetails {
  name: string | null;
  level: number | null;
  legendary_level: number | null;
  might: number | null;
  might_all_time: number | null;
  alliance_id: number | null;
  alliance_name: string | null;
}

const UNIVERSE_KINDS: Record<RankingGame, string[]> = {
  ep: ['ep', 'partner'],
  e4k: ['e4k'],
};

const PAGE_SIZE = 15;
const LISTED_EDITIONS = 13;
const EDITION_GAP_SECONDS = 86_400;
// Every server runs a kingdom event on the same days: an hourly fill older than this means it ended everywhere
const RUNNING_WINDOW_MS = 3 * 3600 * 1000;
const LIVE_TTL_SECONDS = 3600;
const FINISHED_TTL_SECONDS = 7 * 86_400;
const HALL_OF_FAME_SIZE = 1000;
const SAFE_DATABASE = /^\w+$/;
const THRESHOLD_WINDOW_MS = 30 * 86_400_000;

/**
 * Kingdom events ranked across every server of a game, from the hourly readings each server stores
 */
export abstract class ApiRealtimeWorld implements ApiHelper {
  private static readonly pending = new Map<string, Promise<unknown>>();

  public static async getRanking(request: express.Request, response: express.Response): Promise<void> {
    try {
      const universe = this.universeOf(request, response);
      const event = universe && this.eventOf(request, response, universe.game);
      if (!universe || !event) return;
      const page = ApiHelper.validatePageNumber(request.query.page);
      const fingerprint = await this.fillFingerprint(universe);
      const editions = await this.readEditions(universe, event, fingerprint);
      const edition = this.editionOf(editions, request.query.edition);
      if (edition === undefined) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidRealtimeEdition });
        return;
      }
      const base = {
        event: event.slug,
        game: universe.game,
        edition,
        editions: editions.slice(0, LISTED_EDITIONS),
      };
      if (!edition) {
        response.status(ApiHelper.HTTP_OK).send({ ...base, pagination: this.pagination(page, 0), rows: [] });
        return;
      }
      const version = edition.running ? fingerprint : 'final';
      const key = `realtime:world:${universe.game}:${event.slug}:ranking:${edition.started_at}:${page}:${version}`;
      const ttl = edition.running ? LIVE_TTL_SECONDS : FINISHED_TTL_SECONDS;
      const data = await this.cached(key, ttl, () => this.buildRankingPage(universe, event, edition, page));
      response.status(ApiHelper.HTTP_OK).send({ ...base, ...data });
    } catch (error) {
      this.fail(response, request, error, 'getRealtimeWorldRanking');
    }
  }

  public static async getHallOfFame(request: express.Request, response: express.Response): Promise<void> {
    try {
      const universe = this.universeOf(request, response);
      const event = universe && this.eventOf(request, response, universe.game);
      if (!universe || !event) return;
      const page = ApiHelper.validatePageNumber(request.query.page);
      const fingerprint = await this.fillFingerprint(universe);
      const editions = await this.readEditions(universe, event, fingerprint);
      const counted = editions.filter((edition) => !edition.running);
      const editionsKey = this.hash(counted.map((edition) => edition.started_at).join(','));
      const key = `realtime:world:${universe.game}:${event.slug}:hall-of-fame:${page}:${editionsKey}:${this.hash(universe.databasePattern)}`;
      const data = await this.cached(key, FINISHED_TTL_SECONDS, () =>
        this.buildHallOfFamePage(universe, event, counted, page),
      );
      response.status(ApiHelper.HTTP_OK).send({
        event: event.slug,
        game: universe.game,
        since: counted.at(-1)?.started_at ?? null,
        editions_count: counted.length,
        ...data,
      });
    } catch (error) {
      this.fail(response, request, error, 'getRealtimeWorldHallOfFame');
    }
  }

  private static async buildRankingPage(
    universe: WorldUniverse,
    event: RealtimeEvent,
    edition: Edition,
    page: number,
  ): Promise<Record<string, unknown>> {
    const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const window = { from: this.toClickHouse(edition.started_at), to: this.toClickHouse(edition.ended_at) };
    const [scored, total] = await Promise.all([
      this.readRankingSlice(clickhouse, universe, event, window, page),
      this.countParticipants(clickhouse, universe, event, window),
    ]);
    return {
      pagination: this.pagination(page, total),
      total_participants: total,
      rows: await this.present(scored, universe),
    };
  }

  private static async readRankingSlice(
    clickhouse: NodeClickHouseClient,
    universe: WorldUniverse,
    event: RealtimeEvent,
    window: { from: string; to: string },
    page: number,
  ): Promise<ScoredPlayer[]> {
    const rows = await this.select(
      clickhouse,
      `SELECT database, player_id, points,
          row_number() OVER (ORDER BY points DESC, database, player_id) AS rank,
          row_number() OVER (PARTITION BY database ORDER BY points DESC, player_id) AS server_rank
        FROM (${this.bestScoresSql(universe, event)})
        ORDER BY rank
        LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
      { ...window, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
    );
    return rows.map((row) => ({
      database: String(row.database),
      player_id: Number(row.player_id),
      points: Number(row.points),
      rank: Number(row.rank),
      server_rank: Number(row.server_rank),
    }));
  }

  private static async countParticipants(
    clickhouse: NodeClickHouseClient,
    universe: WorldUniverse,
    event: RealtimeEvent,
    window: { from: string; to: string },
  ): Promise<number> {
    const rows = await this.select(
      clickhouse,
      `SELECT uniqExact(_database, player_id) AS total FROM ${this.mergeOf(universe, event.table)}
        WHERE created_at BETWEEN {from:DateTime} AND {to:DateTime} AND point > 0`,
      window,
    );
    return Number(rows[0]?.total ?? 0);
  }

  // max rather than the last reading: a player missing from the final reading still keeps their score
  private static bestScoresSql(universe: WorldUniverse, event: RealtimeEvent): string {
    return `SELECT _database AS database, player_id, max(point) AS points FROM ${this.mergeOf(universe, event.table)}
      WHERE created_at BETWEEN {from:DateTime} AND {to:DateTime} AND point > 0
      GROUP BY database, player_id`;
  }

  private static async buildHallOfFamePage(
    universe: WorldUniverse,
    event: RealtimeEvent,
    editions: Edition[],
    page: number,
  ): Promise<Record<string, unknown>> {
    const ranked = await this.hallOfFame(universe, event, editions);
    const slice = ranked.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    return { pagination: this.pagination(page, ranked.length), rows: await this.present(slice, universe) };
  }

  private static async hallOfFame(
    universe: WorldUniverse,
    event: RealtimeEvent,
    editions: Edition[],
  ): Promise<ScoredPlayer[]> {
    if (editions.length === 0) return [];
    const editionsKey = this.hash(editions.map((edition) => edition.started_at).join(','));
    const key = `realtime:world:${universe.game}:${event.slug}:hall-of-fame-top:${this.hash(universe.databasePattern)}:${editionsKey}`;
    return this.cached(key, FINISHED_TTL_SECONDS, () => this.readHallOfFame(universe, event, editions));
  }

  private static async readHallOfFame(
    universe: WorldUniverse,
    event: RealtimeEvent,
    editions: Edition[],
  ): Promise<ScoredPlayer[]> {
    const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const ascending = [...editions].sort((a, b) => a.started_at.localeCompare(b.started_at));
    const threshold = await this.hallOfFameThreshold(clickhouse, universe, event, ascending);
    const rows = await this.select(
      clickhouse,
      `SELECT _database AS database, player_id, max(point) AS points, argMax(created_at, point) AS reached_at
        FROM ${this.mergeOf(universe, event.table)}
        PREWHERE point >= {threshold:UInt64}
        WHERE created_at BETWEEN {from:DateTime} AND {to:DateTime}
        GROUP BY database, player_id
        ORDER BY points DESC, database, player_id
        LIMIT {size:UInt32}`,
      {
        from: this.toClickHouse(ascending[0].started_at),
        to: this.toClickHouse(ascending.at(-1)!.ended_at),
        threshold,
        size: HALL_OF_FAME_SIZE,
      },
    );
    return rows.map((row, index) => {
      const reachedAt = this.toIso(String(row.reached_at));
      const edition = ascending.findLast((candidate) => candidate.started_at <= reachedAt) ?? ascending[0];
      return {
        database: String(row.database),
        player_id: Number(row.player_id),
        points: Number(row.points),
        rank: index + 1,
        edition_started_at: edition.started_at,
      };
    });
  }

  private static async hallOfFameThreshold(
    clickhouse: NodeClickHouseClient,
    universe: WorldUniverse,
    event: RealtimeEvent,
    ascending: Edition[],
  ): Promise<number> {
    const newest = ascending.at(-1)!;
    const since = Date.parse(newest.ended_at) - THRESHOLD_WINDOW_MS;
    const recent = ascending.find((edition) => Date.parse(edition.started_at) >= since) ?? newest;
    const rows = await this.select(
      clickhouse,
      `SELECT if(count() < {size:UInt32}, 1, min(points)) AS threshold FROM (
          SELECT max(point) AS points FROM ${this.mergeOf(universe, event.table)}
          WHERE created_at BETWEEN {from:DateTime} AND {to:DateTime} AND point > 0
          GROUP BY _database, player_id
          ORDER BY points DESC
          LIMIT {size:UInt32}
        )`,
      { from: this.toClickHouse(recent.started_at), to: this.toClickHouse(newest.ended_at), size: HALL_OF_FAME_SIZE },
    );
    return Math.max(1, Number(rows[0]?.threshold ?? 1));
  }

  private static async readEditions(
    universe: WorldUniverse,
    event: RealtimeEvent,
    fingerprint: string,
  ): Promise<Edition[]> {
    const key = `realtime:world:${universe.game}:${event.slug}:editions:${fingerprint}`;
    const editions = await this.cached(key, LIVE_TTL_SECONDS, async () => {
      const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
      const rows = await this.select(
        clickhouse,
        `SELECT min(created_at) AS started_at, max(created_at) AS ended_at, uniqExact(database) AS servers
          FROM (
            SELECT created_at, database,
              sum(is_new) OVER (ORDER BY created_at ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS edition
            FROM (
              SELECT created_at, _database AS database,
                if(dateDiff('second', lagInFrame(created_at, 1, created_at) OVER (ORDER BY created_at ASC), created_at)
                  > {gap:UInt32}, 1, 0) AS is_new
              FROM ${this.mergeOf(universe, 'event_dates')}
              WHERE table_name = {table:String}
              ORDER BY created_at ASC
            )
          )
          GROUP BY edition
          ORDER BY started_at DESC`,
        { gap: EDITION_GAP_SECONDS, table: event.table },
      );
      return rows.map((row) => ({
        started_at: this.toIso(String(row.started_at)),
        ended_at: this.toIso(String(row.ended_at)),
        servers: Number(row.servers),
      }));
    });
    return editions.map((edition) => ({
      ...edition,
      running: Date.now() - Date.parse(edition.ended_at) < RUNNING_WINDOW_MS,
    }));
  }

  // null: no edition stored yet; undefined: the requested one is unknown
  private static editionOf(editions: Edition[], requested: unknown): Edition | null | undefined {
    if (requested === undefined || requested === '') return editions[0] ?? null;
    if (typeof requested !== 'string') return undefined;
    const time = Date.parse(requested);
    if (Number.isNaN(time)) return undefined;
    const iso = new Date(time).toISOString();
    return editions.find((edition) => edition.started_at === iso);
  }

  private static async present(scored: ScoredPlayer[], universe: WorldUniverse): Promise<Record<string, unknown>[]> {
    const details = await this.readDetails(scored, universe);
    return scored.map((player) => {
      const server = universe.byDatabase.get(player.database);
      const code = server?.code ?? '';
      const found = details.get(`${player.database}:${player.player_id}`);
      return {
        rank: player.rank,
        ...(player.server_rank === undefined ? {} : { server_rank: player.server_rank }),
        ...(player.edition_started_at === undefined ? {} : { edition_started_at: player.edition_started_at }),
        points: player.points,
        server: server?.name ?? null,
        player_id: ApiHelper.addCountryCode(String(player.player_id), code) ?? String(player.player_id),
        player_name: found?.name ?? null,
        level: found?.level ?? null,
        legendary_level: found?.legendary_level ?? null,
        might: found?.might ?? null,
        might_all_time: found?.might_all_time ?? null,
        alliance_id: found?.alliance_id ? ApiHelper.addCountryCode(String(found.alliance_id), code) : null,
        alliance_name: found?.alliance_id ? found.alliance_name : null,
        tracked: found !== undefined,
      };
    });
  }

  private static async readDetails(
    scored: ScoredPlayer[],
    universe: WorldUniverse,
  ): Promise<Map<string, PlayerDetails>> {
    const idsByDatabase = new Map<string, number[]>();
    for (const player of scored) {
      idsByDatabase.set(player.database, [...(idsByDatabase.get(player.database) ?? []), player.player_id]);
    }
    const details = new Map<string, PlayerDetails>();
    await Promise.all(
      [...idsByDatabase].map(async ([database, ids]) => {
        const server = universe.byDatabase.get(database);
        const pool = server ? ApiHelper.ggeTrackerManager.getPgSqlPool(server.name) : null;
        if (!pool) return;
        const result = await pool.query(
          `SELECT P.id, P.name, P.level, P.legendary_level, P.might_current, P.might_all_time, P.alliance_id, A.name AS alliance_name
            FROM players P LEFT JOIN alliances A ON A.id = P.alliance_id
            WHERE P.id = ANY($1::int[])`,
          [ids],
        );
        for (const row of result.rows) {
          details.set(`${database}:${row.id}`, {
            name: row.name ?? null,
            level: this.numberOrNull(row.level),
            legendary_level: this.numberOrNull(row.legendary_level),
            might: this.numberOrNull(row.might_current),
            might_all_time: this.numberOrNull(row.might_all_time),
            alliance_id: this.numberOrNull(row.alliance_id),
            alliance_name: row.alliance_name ?? null,
          });
        }
      }),
    );
    return details;
  }

  private static universeOf(request: express.Request, response: express.Response): WorldUniverse | null {
    const server = String(request['language']);
    if (!ApiHelper.ggeTrackerManager.getServerDefinition(server)) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidServer });
      return null;
    }
    const game = RankingUniverse.gameOfServerName(server);
    const servers = ApiHelper.ggeTrackerManager
      .getPublicServerDefinitions()
      .filter(
        (definition) =>
          definition.api.enabled &&
          UNIVERSE_KINDS[game].includes(definition.kind) &&
          SAFE_DATABASE.test(definition.databases.olap),
      );
    const byDatabase = new Map(servers.map((definition) => [definition.databases.olap, definition]));
    const databasePattern = `^(${[...byDatabase.keys()].sort().join('|')})$`;
    return { game, servers, byDatabase, databasePattern };
  }

  private static eventOf(
    request: express.Request,
    response: express.Response,
    game: RankingGame,
  ): RealtimeEvent | null {
    const event = RealtimeEventCatalog.find(game, ApiHelper.routeParam(request, 'eventName'));
    if (!event) response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidEventName });
    return event;
  }

  // merge() skips a database that lacks the table, so a server collected without events costs nothing
  private static mergeOf(universe: WorldUniverse, table: string): string {
    return `merge(REGEXP('${universe.databasePattern}'), '^${table}$')`;
  }

  private static async fillFingerprint(universe: WorldUniverse): Promise<string> {
    const names = universe.servers.map((server) => server.name).sort();
    const versions = await ApiHelper.redisClient
      .mGet(names.map((name) => `fill-version:${name}`))
      .catch(() => [] as (string | null)[]);
    return this.hash(names.map((name, index) => `${name}=${versions[index] ?? '-1'}`).join(','));
  }

  private static pagination(page: number, total: number): Record<string, number> {
    return {
      current_page: page,
      total_pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      current_items_count: PAGE_SIZE,
      total_items_count: total,
    };
  }

  private static async select(
    clickhouse: NodeClickHouseClient,
    query: string,
    parameters: Record<string, unknown>,
  ): Promise<any[]> {
    const result = await clickhouse.query({ query, query_params: parameters, format: 'JSON' });
    const json = (await result.json()) as { data: any[] };
    return json.data;
  }

  private static async cached<T>(key: string, ttlSeconds: number, produce: () => Promise<T>): Promise<T> {
    const stored = await ApiHelper.redisClient.get(key);
    if (stored) return JSON.parse(stored) as T;
    return this.single(key, async () => {
      const value = await produce();
      void ApiHelper.updateCache(key, value, ttlSeconds);
      return value;
    });
  }

  // One computation per key across concurrent requests of this process
  private static single<T>(key: string, produce: () => Promise<T>): Promise<T> {
    const inFlight = this.pending.get(key) as Promise<T> | undefined;
    if (inFlight !== undefined) return inFlight;
    const computation = produce().finally(() => this.pending.delete(key));
    this.pending.set(key, computation);
    return computation;
  }

  private static hash(text: string): string {
    return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
  }

  private static numberOrNull(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private static toIso(clickhouseDate: string): string {
    return new Date(clickhouseDate.replace(' ', 'T') + 'Z').toISOString();
  }

  private static toClickHouse(iso: string): string {
    return iso.slice(0, 19).replace('T', ' ');
  }

  private static fail(response: express.Response, request: express.Request, error: unknown, method: string): void {
    const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
    response.status(code).send({ error: message });
    ApiHelper.logError(error, method, request);
  }
}
