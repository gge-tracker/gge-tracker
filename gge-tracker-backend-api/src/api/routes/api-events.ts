import { NodeClickHouseClient } from '@clickhouse/client/dist/client';
import * as express from 'express';
import * as pg from 'pg';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { EventTypes } from '../enums/event-types.enums';
import { ApiHelper } from '../helper/api-helper';
import { CacheKeyBuilder } from '../helper/cache/cache-key-builder';
import { CachedResponse } from '../helper/cache/cached-response';
import { EventsCatalogCache } from '../helper/cache/events-catalog';
import { EventGame, EventGames } from '../helper/event-game';
import { EventVariants, VariantEventType } from '../helper/event-variants';
import { OuterRealmsBoard, OuterRealmsBoardCache } from '../helper/cache/outer-realms-board';
import { WoaEventsCatalogCache } from '../helper/cache/woa-events-catalog';
import { HttpCache } from '../helper/http-cache';
import { RunningEvents } from '../helper/running-events';
import { OuterRealmsExport, OuterRealmsExportFormat } from '../helper/outer-realms-export';
import { OuterRealmsQuery, OuterRealmsQueryParser } from '../helper/outer-realms-query';
import { qFlag, qNumber } from '../helper/parse-query';
import { TemporaryServerSetting, TemporaryServerSettings } from '../helper/temporary-server-settings';
import { ApiInputErrorType, ApiInvalidInputType } from '../types/parameter.types';

interface StormyIslesPgRow {
  id: number;
  player_name: string | null;
  alliance_id: number | null;
  alliance_name: string | null;
  might_current: number;
  might_all_time: number;
  level: number;
  legendary_level: number;
  alliance_might: number;
  alliance_player_count: number;
}

interface StormyIslesClickhouseRow {
  player_id: number;
  metric_ids: number[];
  metric_values: number[];
  latest_collected_at: string;
}

interface WoaPlayerEventRow {
  point: number;
  created_at: string;
  rank: string;
  participants: string;
}

interface WoaCoverageRow {
  first_tracked_event: string;
  tracked_events_count: string;
  tracked_events_since_player: string;
  recent_events: string[];
}

interface WoaPlayerTotals {
  total_points: number;
  events_count: number;
  first_event: string | null;
  best_point: number;
  best_point_date: string | null;
  best_rank: number | null;
  best_rank_date: string | null;
}

interface WoaTrackingCoverage {
  first_tracked_event: string | null;
  tracked_events_count: number;
  tracked_events_since_player: number;
  recent_events: { id: string; date: string }[];
}

interface VariantRow {
  event_num: number;
  setting_id: string | null;
  scoring: string | null;
}

interface EventWinnerRow {
  event_num: number;
  player_id: number | null;
  player_name: string;
  server: string;
  point: string;
}

interface EventWinner {
  player_id: string | null;
  player_name: string;
  server: string;
  point: string;
}

const EVENT_TABLE_PREFIXES: Record<string, string> = {
  [EventTypes.OUTER_REALMS]: 'outer_realms',
  [EventTypes.BEYOND_THE_HORIZON]: 'beyond_the_horizon',
};

/**
 * Abstract class providing API endpoints for event-related data (BTH, OR, GT, ...)
 *
 * The `ApiEvents` class implements the `ApiHelper` interface and exposes static methods to handle
 * HTTP requests for retrieving event lists, event player rankings, and detailed event statistics
 *
 * @abstract
 * @implements {ApiHelper}
 */
export abstract class ApiEvents implements ApiHelper {
  public static readonly CLICKHOUSE_WOA_TABLE_NAME = 'wheel_unimaginable_affluence';
  public static readonly CLICKHOUSE_PLAYER_METRICS_TABLE_NAME = 'player_metrics';

  private static readonly EVENT_LIST_ITEMS_PER_PAGE = 8;
  private static readonly EVENT_LIST_MAX_AGE_SECONDS = 60;

  private static readonly WOA_EVENT_LIST_ITEMS_PER_PAGE = 8;
  private static readonly WOA_EVENT_LIST_MAX_AGE_SECONDS = 60;

  private static readonly AQUAMARINE_ITEMS_PER_PAGE = 15;
  private static readonly AQUAMARINE_CACHE_TTL_LEADERBOARD = 60 * 60;
  private static readonly AQUAMARINE_CACHE_TTL_PLAYER = 10 * 60;
  private static readonly AQUAMARINE_ALLOWED_ORDER_DIRS = new Set(['ASC', 'DESC']);

  private static readonly WOA_PLAYER_EVENTS_LIMIT = 100;
  private static readonly WOA_RECENT_EVENTS_LIMIT = 60;
  private static readonly WOA_CACHE_TTL = 60 * 60;

  private static readonly OUTER_REALMS_ITEMS_PER_PAGE = 10;
  private static readonly OUTER_REALMS_CACHE_TTL_PLAYER = 2 * 60;
  private static readonly OUTER_REALMS_MAX_ITEMS_PER_PAGE = 100;

  private static readonly SMALLINT_MAX = 32_767;
  private static readonly STORMY_ISLES_ITEMS_PER_PAGE = 15;
  private static readonly STORMY_ISLES_CACHE_TTL_LEADERBOARD = 60 * 60;
  private static readonly STORMY_ISLES_CACHE_TTL_SNAPSHOT_DATE = 5 * 60;
  private static readonly STORMY_ISLES_ALLOWED_METRIC_IDS = new Set([15, 16, 17, 18, 19, 20, 100]);
  private static readonly STORMY_ISLES_PG_SORT_EXPRESSIONS: Record<string, string> = {
    player_name: 'P.name',
    level: '(P.level + P.legendary_level)',
    might_current: 'P.might_current',
    might_all_time: 'P.might_all_time',
    alliance_name: 'A.name',
    alliance_might: 'COALESCE(AGG.alliance_might, 0)',
    alliance_player_count: 'COALESCE(AGG.alliance_player_count, 0)',
  };
  private static readonly STORMY_ISLES_ALLIANCE_AGGREGATE_JOIN = `
    LEFT JOIN (
      SELECT alliance_id,
        SUM(might_current) AS alliance_might,
        COUNT(*)           AS alliance_player_count
      FROM players
      WHERE alliance_id IN (
        SELECT alliance_id FROM players WHERE id = ANY($1) AND alliance_id IS NOT NULL
      )
      GROUP BY alliance_id
    ) AGG ON AGG.alliance_id = P.alliance_id`;
  private static readonly STORMY_ISLES_PG_COLUMNS = `
    P.id,
    P.name         AS player_name,
    P.alliance_id,
    A.name         AS alliance_name,
    P.might_current,
    P.might_all_time,
    P.level,
    P.legendary_level,
    COALESCE(AGG.alliance_might, 0)        AS alliance_might,
    COALESCE(AGG.alliance_player_count, 0) AS alliance_player_count`;

  /**
   * Retrieves a page of the combined "outer realms" and "beyond the horizon" event list
   *
   * @param request - The Express request object
   * @param response - The Express response object
   * @param eventPgDbpool - The PostgreSQL connection pool used for querying event data
   * @returns A Promise that resolves when the response has been sent
   */
  public static async getEvents(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate request
       * --------------------------------- */
      const game = EventGames.fromRequest(request, response);
      if (game === null) return;
      const eventPgDbpool = EventGames.pool(game);
      const eventType = String(request.query.type || '').toLowerCase();
      if (eventType && !Object.values(EventTypes).includes(eventType as EventTypes)) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidEventType });
        return;
      }
      const page = ApiHelper.validatePageNumber(request.query.page);

      /* ---------------------------------
       * Read the catalog, filter it by type
       * --------------------------------- */
      if (!eventPgDbpool) {
        response.status(ApiHelper.HTTP_OK).send(ApiEvents.emptyEventList(page));
        return;
      }
      const catalog = await EventsCatalogCache.of(game).current(eventPgDbpool);
      if (catalog === null) {
        response
          .status(ApiHelper.HTTP_INTERNAL_SERVER_ERROR)
          .send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }
      const requestedType = EVENT_TABLE_PREFIXES[eventType];
      const selected = requestedType ? catalog.filter((entry) => entry.type === requestedType) : catalog;
      const totalCount = selected.length;
      if (totalCount === 0) {
        response.status(ApiHelper.HTTP_OK).send(ApiEvents.emptyEventList(page));
        return;
      } else if (totalCount < (page - 1) * ApiEvents.EVENT_LIST_ITEMS_PER_PAGE) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.PageOutOfRange });
        return;
      }

      /* ---------------------------------
       * Slice the requested page
       * --------------------------------- */
      const offset = (page - 1) * ApiEvents.EVENT_LIST_ITEMS_PER_PAGE;
      const pageEntries = selected
        .filter((entry) => entry.player_count !== '0')
        .slice(offset, offset + ApiEvents.EVENT_LIST_ITEMS_PER_PAGE);
      const winners = await ApiEvents.readEventWinners(eventPgDbpool, pageEntries, game);
      const events = pageEntries.map((entry) => ({
        ...entry,
        winner: winners.get(`${entry.type}:${entry.event_num}`) ?? null,
      }));
      const pagination = {
        current_page: page,
        total_pages: Math.ceil(totalCount / ApiEvents.EVENT_LIST_ITEMS_PER_PAGE),
        current_items_count: events.length,
        total_items_count: totalCount,
      };

      /* ---------------------------------
       * Send response
       * --------------------------------- */
      const body = { events, pagination };
      if (
        HttpCache.handleConditional(request, response, {
          etag: HttpCache.etagFromPayload(body),
          maxAgeSeconds: ApiEvents.EVENT_LIST_MAX_AGE_SECONDS,
        })
      ) {
        return;
      }
      response.status(ApiHelper.HTTP_OK).send(body);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getEvents', request);
    }
  }

  public static async getEventByPlayerId(request: express.Request, response: express.Response): Promise<void> {
    try {
      const playerId = ApiHelper.verifyIdWithCountryCode(String(request.params.playerId));
      let eventType = String(request.params.eventType).toLowerCase();
      if (eventType !== EventTypes.OUTER_REALMS && eventType !== EventTypes.BEYOND_THE_HORIZON && eventType !== 'all') {
        eventType = 'all';
      }
      if (!playerId) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
        return;
      }
      const realPlayerId = ApiHelper.removeCountryCode(playerId);
      const game = EventGames.ofPlayerCode(ApiHelper.getCountryCode(String(playerId)));
      const pgPool = EventGames.pool(game);
      if (!pgPool) {
        response.status(ApiHelper.HTTP_OK).send({ game, events: [] });
        return;
      }
      let query: string;
      if (eventType === 'all') {
        query = `
          SELECT O.event_num, O.collect_date, R.rank, R.point, R.server, '${EventTypes.OUTER_REALMS}' AS type
          FROM outer_realms_event O
          INNER JOIN outer_realms_ranking R
            ON O.event_num = R.event_num
          WHERE R.player_id = $1
          UNION ALL
          SELECT O.event_num, O.collect_date, R.rank, R.point, R.server, '${EventTypes.BEYOND_THE_HORIZON}' AS type
          FROM beyond_the_horizon_event O
          INNER JOIN beyond_the_horizon_ranking R
            ON O.event_num = R.event_num
          WHERE R.player_id = $1
          ORDER BY collect_date DESC
        `;
      } else {
        const tablePrefix = EVENT_TABLE_PREFIXES[eventType];
        query = `
          SELECT O.event_num, O.collect_date, R.rank, R.point, R.server
          FROM ${tablePrefix}_event O
          INNER JOIN ${tablePrefix}_ranking R
            ON O.event_num = R.event_num
          WHERE R.player_id = $1
          ORDER BY O.collect_date DESC
        `;
      }
      pgPool.query(query, [realPlayerId], (error, results) => {
        if (error) {
          response
            .status(ApiHelper.HTTP_INTERNAL_SERVER_ERROR)
            .send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
          ApiHelper.logError(error, 'getEventByPlayerId', request);
        } else {
          const events = results.rows.map((result: any) => ({
            type: result.type || eventType,
            event_num: result.event_num,
            collect_date: new Date(result.collect_date).toISOString(),
            rank: result.rank,
            point: result.point,
            server: result.server,
          }));
          response.status(ApiHelper.HTTP_OK).send({ game, events });
        }
      });
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getEventByPlayerId', request);
    }
  }

  /**
   * Retrieves a paginated list of players for a specific event, with optional filtering by player name and server
   *
   * @param request - The Express request object, containing route parameters and query parameters:
   *   - `params.id`: The event ID (must be a valid number)
   *   - `params.eventType`: The event type ("outer-realms" or "beyond-the-horizon")
   *   - `query.page`: (Optional) The page number for pagination (defaults to 1)
   *   - `query.player_name`: (Optional) Filter for player names (case-insensitive, max 50 chars)
   *   - `query.server`: (Optional) Filter for server code (max 10 chars)
   * @param response - The Express response object used to send the result or error
   * @param eventPgDbpool - The PostgreSQL connection pool for querying event data
   *
   * @returns A Promise that resolves when the response is sent. Responds with a JSON object containing:
   *   - `players`: An array of player objects (with player_id, player_name, rank, point, level, legendary_level, server)
   *   - `pagination`: Pagination metadata (current_page, total_pages, current_items_count, total_items_count)
   */
  public static async getEventPlayers(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate and parse parameters
       * --------------------------------- */
      const game = EventGames.fromRequest(request, response);
      if (game === null) return;
      const PAGINATION_LIMIT = 15;
      const id = ApiHelper.validatePageNumber(request.params.id, null);
      let page = ApiHelper.validatePageNumber(request.query.page);
      let playerNameFilter = ApiHelper.validateSearchAndSanitize(request.query.player_name, { toLowerCase: false });
      let serverFilter = ApiHelper.validateSearchAndSanitize(request.query.server, { maxLength: 20 });
      let eventType = ApiHelper.validateSearchAndSanitize(request.params.eventType);
      if (eventType !== EventTypes.OUTER_REALMS && eventType !== EventTypes.BEYOND_THE_HORIZON) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidEventType });
        return;
      }
      const sqlTable = EVENT_TABLE_PREFIXES[eventType] + '_ranking';
      if (!id) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidEventId });
        return;
      }
      if (playerNameFilter === ApiInvalidInputType) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerName });
        return;
      }
      if (serverFilter === ApiInvalidInputType) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidServer });
        return;
      }
      const cachedKey = `events${EventGames.keySuffix(game)}:${eventType}:${id}:players:${page}:${String(playerNameFilter)}:${String(serverFilter)}`;
      const cachedData = await ApiHelper.redisClient.get(cachedKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }
      const eventPgDbpool = EventGames.pool(game);
      if (!eventPgDbpool) {
        response.status(ApiHelper.HTTP_OK).send(ApiEvents.emptyEventPlayers());
        return;
      }

      const isValidPlayerNameFilter = ApiHelper.isValidInput(playerNameFilter);
      const isValidServerFilter = ApiHelper.isValidInput(serverFilter);
      /* ---------------------------------
       * Count total items for pagination
       * --------------------------------- */
      let index = 1;
      let countQuery = `
        SELECT COUNT(*) AS total
        FROM ${sqlTable} O
        WHERE O.event_num = $${index++}
        ${isValidPlayerNameFilter ? `AND LOWER(player_name) LIKE LOWER($${index++})` : ''}
        ${isValidServerFilter ? `AND O.server = $${index++}` : ''}
        `;
      const parameters: (string | number)[] = [id];
      if (isValidPlayerNameFilter) {
        parameters.push(`%${playerNameFilter}%`);
      }
      if (isValidServerFilter) {
        parameters.push(serverFilter.toUpperCase());
      }

      /* ---------------------------------
       * Query paginated results
       * --------------------------------- */
      const countResult = await new Promise<{ total: number }>((resolve, reject) => {
        eventPgDbpool.query(countQuery, parameters, (error, results) => {
          if (error) {
            ApiHelper.logError(error, 'getEventPlayers_countQuery', request);
            reject(new Error(RouteErrorMessagesEnum.GenericInternalServerError));
          } else {
            resolve(results.rows[0]);
          }
        });
      });
      const total = countResult.total;
      if (total == 0) {
        response.status(ApiHelper.HTTP_OK).send(ApiEvents.emptyEventPlayers());
        return;
      }

      /* ---------------------------------
       * Construct main query
       * --------------------------------- */
      let parameterIndex = 1;
      const offset = (page - 1) * PAGINATION_LIMIT;
      const query = `
        SELECT player_id, player_name, rank, point, server, alliance_name
        FROM ${sqlTable}
        WHERE event_num = $${parameterIndex++}
        ${isValidPlayerNameFilter ? `AND LOWER(player_name) LIKE LOWER($${parameterIndex++})` : ''}
        ${isValidServerFilter ? `AND server = $${parameterIndex++}` : ''}
        ORDER BY rank
        LIMIT $${parameterIndex++} OFFSET $${parameterIndex++}
        `;
      parameters.push(PAGINATION_LIMIT, offset);
      /* ---------------------------------
       * Query from DB
       * --------------------------------- */
      const results = await new Promise<any[]>((resolve, reject) => {
        eventPgDbpool.query(query, parameters, (error, results) => {
          if (error) {
            ApiHelper.logError(error, 'getEventPlayers_query', request);
            reject(new Error(RouteErrorMessagesEnum.GenericInternalServerError));
          } else {
            resolve(results.rows);
          }
        });
      });

      /* ---------------------------------
       * Format results
       * --------------------------------- */
      const players = results.map((result: any) => ({
        player_id: result.player_id ? result.player_id + EventGames.serverOfSuffix(result.server, game)?.code : null,
        player_name: result.player_name,
        rank: result.rank,
        point: result.point,
        level: result.level,
        legendary_level: result.legendary_level,
        server: result.server,
        alliance_name: result.alliance_name,
      }));
      const totalPages = Math.ceil(total / PAGINATION_LIMIT);
      const pagination = {
        current_page: page,
        total_pages: totalPages,
        current_items_count: players.length,
        total_items_count: total,
      };
      const responseData = {
        players,
        pagination,
      };

      /* ---------------------------------
       * Update cache and send response
       * --------------------------------- */
      const cacheTtl = 60 * 60 * 12; // 12 hours
      await ApiHelper.redisClient.setEx(cachedKey, cacheTtl, JSON.stringify(responseData));
      response.status(ApiHelper.HTTP_OK).send(responseData);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getEventPlayers', request);
    }
  }

  /**
   * Handles the retrieval and aggregation of event ranking data for a specified event type and event ID
   *
   * This endpoint supports only "outer-realms" and "beyond-the-horizon" event types. It performs multiple
   * database queries in parallel to gather statistics such as server rankings, top scores, rank distributions,
   * score statistics, level distributions, and more for the given event. Results are cached in Redis for performance
   *
   * @param request - Express request object, expects `eventType` and `id` as route parameters
   * @param response - Express response object used to send the aggregated event data or error messages
   * @param eventPgDbpool - PostgreSQL connection pool for executing queries
   *
   * @returns JSON response containing aggregated event data
   *
   * @throws 400 - If the event type or event ID is invalid
   * @throws 500 - If a database or internal error occurs
   */
  public static async getDataEventType(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate and parse parameters
       * --------------------------------- */
      const game = EventGames.fromRequest(request, response);
      if (game === null) return;
      let eventType = request.params.eventType;
      if (eventType !== 'outer-realms' && eventType !== 'beyond-the-horizon') {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidEventType });
        return;
      }
      const sqlTable = EVENT_TABLE_PREFIXES[eventType] + '_ranking';
      const id = ApiHelper.routeParam(request, 'id');
      if (!/^\d+$/.test(id) || Number(id) <= 0 || Number(id) > 2_147_483_647) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidEventId });
        return;
      }

      /* ---------------------------------
       * Cache check
       * --------------------------------- */
      const cachedKey = `events${EventGames.keySuffix(game)}:${eventType}:${id}:data`;
      const cachedData = await ApiHelper.redisClient.get(cachedKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }
      const eventPgDbpool = EventGames.pool(game);
      if (!eventPgDbpool) {
        response.status(ApiHelper.HTTP_NOT_FOUND).send({ error: RouteErrorMessagesEnum.GenericNotFound });
        return;
      }

      /* ---------------------------------
       * Construct queries
       * --------------------------------- */
      // # [1] => Number of players in top 100 by server
      const query_nb_in_top_100 = `
        SELECT server, COUNT(*) AS nb_in_top_100
        FROM ${sqlTable}
        WHERE event_num = $1 AND rank <= 100
        GROUP BY server
        ORDER BY nb_in_top_100 DESC;
        `;
      // # [2] => Top scores (for comparison)
      const query_top_scores = `
        SELECT rank, point
        FROM ${sqlTable}
        WHERE event_num = $1 AND rank IN (1,2,3,100,1000,10000)
        ORDER BY rank;
        `;
      // # [3] => Rank distribution by server
      const query_rank_distribution = `
          SELECT server,
            SUM(CASE WHEN rank <= 100 THEN 1 ELSE 0 END) AS top_100,
            SUM(CASE WHEN rank > 100 AND rank <= 1000 THEN 1 ELSE 0 END) AS top_1000,
            SUM(CASE WHEN rank > 1000 AND rank <= 10000 THEN 1 ELSE 0 END) AS top_10000
          FROM ${sqlTable}
          WHERE event_num = $1
          GROUP BY server
          ORDER BY server;
      `;

      // # [4] => Score statistics (average, median, max)
      const query_score_stats = `
        SELECT
          AVG(point) AS avg_score,
          PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY point) AS median_score,
          MAX(point) AS max_score
        FROM ${sqlTable}
        WHERE event_num = $1;
      `;

      // # [5] => Score standard deviation
      const query_score_stddev = `
        SELECT STDDEV(point) AS score_stddev
        FROM ${sqlTable}
        WHERE event_num = $1;
      `;

      // # [6] => Level distribution
      const query_level_distribution = `
        SELECT level, COUNT(*) AS nb_players, AVG(point) AS avg_score
        FROM ${sqlTable}
        WHERE event_num = $1
        GROUP BY level
        ORDER BY level;
      `;

      // # [7] => Average score by server
      const query_server_avg_score = `
        SELECT
          server,
          AVG(point) AS avg_score,
          PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY point) AS median_score,
          COUNT(*) AS nb_players
        FROM ${sqlTable}
        WHERE event_num = $1
        GROUP BY server
        ORDER BY avg_score DESC;
      `;

      // # [8] => Ratio of players in top 100 by server
      const query_top_100_ratio = `
        WITH server_counts AS (
          SELECT server,
            COUNT(*) AS total,
            COUNT(*) FILTER (WHERE rank <= 100) AS in_top_100
          FROM ${sqlTable}
          WHERE event_num = $1
          GROUP BY server
        )
        SELECT server,
          in_top_100::float / total AS ratio_top_100
        FROM server_counts
        ORDER BY ratio_top_100 DESC;
      `;

      // # [9] => Event info (collect date, player count)
      const sqlTableWithoutRanked = sqlTable.replace(/_ranking$/, '') + '_event';
      const query_event_info = `
        SELECT collect_date, to_jsonb(e) ->> 'setting_id' AS setting_id, to_jsonb(e) ->> 'scoring' AS scoring
        FROM ${sqlTableWithoutRanked} e
        WHERE event_num = $1
      `;

      // # [10] => Variant of every earlier edition, to compare with the last one played the same way
      const query_earlier_variants = `
        SELECT event_num, to_jsonb(e) ->> 'setting_id' AS setting_id, to_jsonb(e) ->> 'scoring' AS scoring
        FROM ${sqlTableWithoutRanked} e
        WHERE event_num < $1
        ORDER BY event_num DESC
      `;

      /* ---------------------------------
       * Execute queries in parallel
       * --------------------------------- */
      const requests = [
        { query: query_nb_in_top_100, params: [id] },
        { query: query_top_scores, params: [id] },
        { query: query_rank_distribution, params: [id] },
        { query: query_score_stats, params: [id] },
        { query: query_score_stddev, params: [id] },
        { query: query_level_distribution, params: [id] },
        { query: query_server_avg_score, params: [id] },
        { query: query_top_100_ratio, params: [id] },
        { query: query_event_info, params: [id] },
        { query: query_earlier_variants, params: [id] },
      ];
      const results = await Promise.all(
        requests.map((request_) => {
          return new Promise((resolve, reject) => {
            eventPgDbpool.query(request_.query, request_.params, (error, result) => {
              if (error) {
                ApiHelper.logError(error, 'getDataEventType', request);
                reject(new Error(RouteErrorMessagesEnum.GenericInternalServerError));
              } else {
                resolve(result.rows);
              }
            });
          });
        }),
      );

      /* ---------------------------------
       * Format results
       * --------------------------------- */
      const [
        nbInTop100,
        topScores,
        rankDistribution,
        scoreStats,
        scoreStddev,
        levelDistribution,
        serverAvgScore,
        top100Ratio,
        eventInfo,
        earlierVariants,
      ] = results;
      if (!Array.isArray(eventInfo) || eventInfo.length === 0 || !eventInfo[0]?.collect_date) {
        response.status(ApiHelper.HTTP_NOT_FOUND).send({ error: RouteErrorMessagesEnum.GenericNotFound });
        return;
      }
      const variantType = EVENT_TABLE_PREFIXES[eventType] as VariantEventType;
      const variant = await EventVariants.resolve(variantType, eventInfo[0].setting_id, eventInfo[0].scoring);
      const previousSameVariant = await ApiEvents.previousEditionOf(
        variantType,
        variant,
        earlierVariants as VariantRow[],
      );
      const responseData = {
        event_id: id,
        event_type: eventType,
        collect_date: new Date(eventInfo[0]?.collect_date).toISOString(),
        player_count: eventInfo[0]?.player_count || 0,
        variant,
        previous_same_variant: previousSameVariant,
        nb_in_top_100: nbInTop100,
        top_scores: {
          top_1: topScores[0]?.point || 0,
          top_2: topScores[1]?.point || 0,
          top_3: topScores[2]?.point || 0,
          top_100: topScores[3]?.point || 0,
          top_1000: topScores[4]?.point || 0,
          top_10000: topScores[5]?.point || 0,
        },
        rank_distribution: rankDistribution,
        score_stats: {
          avg_score: scoreStats[0]?.avg_score || 0,
          median_score: scoreStats[0]?.median_score || 0,
          max_score: scoreStats[0]?.max_score || 0,
        },
        score_stddev: scoreStddev[0]?.score_stddev || 0,
        level_distribution: levelDistribution,
        server_avg_score: serverAvgScore,
        top_100_ratio: top100Ratio,
      };

      /* ---------------------------------
       * Update cache and send response
       * --------------------------------- */
      const cacheTtl = 60 * 60;
      void ApiHelper.updateCache(cachedKey, responseData, cacheTtl);
      response.status(ApiHelper.HTTP_OK).send(responseData);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getDataEventType', request);
    }
  }

  /**
   * Retrieves the live Outer Realms ranking data for a specific player
   *
   * This endpoint returns historical ranking data for a player in the Outer Realms event,
   * including their score, rank, level, legendary level, might, and castle position over time
   *
   * @param request - Express request object containing the playerId in params
   * @param request.params.playerId - The player ID with country code to look up
   * @param response - Express response object
   *
   * @returns A Promise that resolves when the response is sent
   *
   * @throws {400} If the player ID is invalid or missing country code
   * @throws {500} If there's an error querying the database or processing the request
   */
  public static async getLiveOuterRealmsRankingSpecificPlayer(
    request: express.Request,
    response: express.Response,
  ): Promise<void> {
    try {
      /* ---------------------------------
       * Validate and parse parameters
       * --------------------------------- */
      const game = EventGames.fromRequest(request, response);
      if (game === null) return;
      const playerId = ApiHelper.verifyIdWithCountryCode(request.params.playerId);
      if (!playerId) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
        return;
      }

      const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();

      const cachedKey = new CacheKeyBuilder(`outer-realms:live-ranking:player${EventGames.keySuffix(game)}`)
        .with(playerId)
        .build();
      if (await CachedResponse.serveCached(response, cachedKey)) return;

      /* ---------------------------------
       * Database query for player data
       * --------------------------------- */
      const board = await OuterRealmsBoardCache.of(game).current(clickhouseClient);
      const json = await ApiEvents.readOuterRealmsPlayerHistory(
        clickhouseClient,
        game,
        playerId,
        board?.serverOf(playerId) ?? null,
      );

      if (json.data.length === 0) {
        response.status(ApiHelper.HTTP_NOT_FOUND).send({ player: null });
        return;
      }
      const firstEntry: any = json.data[0];
      const finalEntry = {
        // PlayerID is a global playerID, so we do not need to append country code
        player_id: firstEntry.player_id,
        player_name: firstEntry.player_name,
        server: firstEntry.server,
        castle_position: [firstEntry.castle_position_x, firstEntry.castle_position_y],
        data: json.data.map((row: any) => ({
          timestamp: new Date(row.fetch_date).toISOString(),
          might: row.might,
          level: row.level,
          legendary_level: row.legendary_level,
          score: row.score,
          rank: row.rank,
        })),
      };

      /* ---------------------------------
       * Update cache and send response
       * --------------------------------- */

      const currentOuterRealmsEvent = await this.getCurrentOuterRealmsEvent(game);
      const responseData = { player: finalEntry, current_event: currentOuterRealmsEvent };
      await CachedResponse.serve(response, cachedKey, responseData, ApiEvents.OUTER_REALMS_CACHE_TTL_PLAYER);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getLiveOuterRealmsRankingSpecificPlayer', request);
    }
  }

  public static async getLiveOuterRealmsRanking(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate and parse parameters
       * --------------------------------- */
      const game = EventGames.fromRequest(request, response);
      if (game === null) return;
      const page = ApiHelper.validatePageNumber(request.query.page) || 1;
      const sizePerPage = ApiEvents.parseOuterRealmsPageSize(request.query.size);
      if (sizePerPage === null) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPageSize });
        return;
      }
      const query = ApiEvents.parseOuterRealmsQuery(request);
      if (typeof query === 'string') {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: query });
        return;
      }
      const offset = (page - 1) * sizePerPage;

      /* ---------------------------------
       * Whole ranking of the current collection instant
       * --------------------------------- */
      const board = await OuterRealmsBoardCache.of(game).current(
        await ApiHelper.ggeTrackerManager.getClickHouseInstance(),
      );
      if (!board) {
        response.status(ApiHelper.HTTP_FORBIDDEN).send({ error: RouteErrorMessagesEnum.EventNotActive });
        return;
      }
      const { players, totalItems } = board.slice(query.filter, query.sort, offset, sizePerPage);

      /* ---------------------------------
       * Event active verification
       * --------------------------------- */
      if (ApiEvents.isOuterRealmsRankingStale(board, players.length, !OuterRealmsQueryParser.isDefault(query))) {
        response.status(ApiHelper.HTTP_FORBIDDEN).send({ error: RouteErrorMessagesEnum.EventNotActive });
        return;
      }

      const etag = HttpCache.etagFromCacheKey(
        new CacheKeyBuilder(`outer-realms:live-ranking${EventGames.keySuffix(game)}`)
          .with(board.snapshot)
          .with(page)
          .with(sizePerPage)
          .with(OuterRealmsQueryParser.describe(query))
          .build(),
      );
      if (HttpCache.handleConditional(request, response, { etag, maxAgeSeconds: 0, lastModified: board.collectedAt })) {
        return;
      }

      response.status(ApiHelper.HTTP_OK).send({
        players,
        ...(await ApiEvents.describeOuterRealmsBoard(board, game)),
        pagination: {
          current_page: page,
          total_pages: Math.ceil(totalItems / sizePerPage),
          current_items_count: players.length,
          total_items_count: totalItems,
        },
      });
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getLiveOuterRealmsRanking', request);
    }
  }

  public static async getLiveOuterRealmsExport(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate and parse parameters
       * --------------------------------- */
      const game = EventGames.fromRequest(request, response);
      if (game === null) return;
      const format = ApiEvents.parseOuterRealmsExportFormat(request);
      if (format === null) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidLiveExportFormat });
        return;
      }
      const query = ApiEvents.parseOuterRealmsQuery(request);
      if (typeof query === 'string') {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: query });
        return;
      }
      // The body depends on Accept when format is absent, so a shared cache must not mix them
      response.vary('Accept');

      /* ---------------------------------
       * Whole ranking of the current collection instant
       * --------------------------------- */
      const board = await OuterRealmsBoardCache.of(game).current(
        await ApiHelper.ggeTrackerManager.getClickHouseInstance(),
      );
      if (!board) {
        response.status(ApiHelper.HTTP_FORBIDDEN).send({ error: RouteErrorMessagesEnum.EventNotActive });
        return;
      }
      const players = board.list(query.filter, query.sort);
      if (ApiEvents.isOuterRealmsRankingStale(board, players.length, !OuterRealmsQueryParser.isDefault(query))) {
        response.status(ApiHelper.HTTP_FORBIDDEN).send({ error: RouteErrorMessagesEnum.EventNotActive });
        return;
      }

      const etag = HttpCache.etagFromCacheKey(
        new CacheKeyBuilder(`outer-realms:live-export${EventGames.keySuffix(game)}`)
          .with(board.snapshot)
          .with(format)
          .with(OuterRealmsQueryParser.describe(query))
          .build(),
      );
      if (HttpCache.handleConditional(request, response, { etag, maxAgeSeconds: 0, lastModified: board.collectedAt })) {
        return;
      }

      /* ---------------------------------
       * Serialize in the requested format
       * --------------------------------- */
      response.setHeader('Content-Type', OuterRealmsExport.CONTENT_TYPES[format]);
      response.setHeader(
        'Content-Disposition',
        `attachment; filename="${OuterRealmsExport.fileName(board.collectedAt, format)}"`,
      );
      response.setHeader('X-Item-Count', String(players.length));
      if (format === 'ndjson') {
        response.status(ApiHelper.HTTP_OK).send(OuterRealmsExport.toNdjson(players));
        return;
      }
      if (format === 'csv') {
        response.status(ApiHelper.HTTP_OK).send(OuterRealmsExport.toCsv(players, query.filter.near !== null));
        return;
      }
      response.status(ApiHelper.HTTP_OK).send({
        ...(await ApiEvents.describeOuterRealmsBoard(board, game)),
        count: players.length,
        players,
      });
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getLiveOuterRealmsExport', request);
    }
  }

  public static async getWoaEventsByPlayerId(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate and parse parameters
       * --------------------------------- */
      const playerId = ApiHelper.verifyIdWithCountryCode(String(request.params.playerId));
      if (!playerId) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
        return;
      }
      const realPlayerId = ApiHelper.removeCountryCode(playerId);
      const code = ApiHelper.getCountryCode(String(playerId));
      const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
      const database = ApiHelper.ggeTrackerManager.getOlapDatabaseFromRequestId(playerId);
      if (!database) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }

      /* ---------------------------------
       * Cache check
       * --------------------------------- */
      const cachedKey = new CacheKeyBuilder('woa_player_events:v2').with(code).with(realPlayerId).build();
      const cachedData = await ApiHelper.redisClient.get(cachedKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }

      /* ---------------------------------
       * Query database for WOA events of the player
       * --------------------------------- */
      const query = `
        SELECT
          point,
          created_at,
          RANK() OVER (
            PARTITION BY created_at
            ORDER BY point DESC
          ) AS rank,
          COUNT() OVER (PARTITION BY created_at) AS participants
        FROM ${database}.${ApiEvents.CLICKHOUSE_WOA_TABLE_NAME}
        QUALIFY player_id = {playerId:UInt32}
        ORDER BY created_at DESC
      `;
      const rawResult = await clickhouseClient.query({
        query,
        query_params: {
          playerId: realPlayerId,
        },
      });
      const json = await rawResult.json();
      const history = json.data as WoaPlayerEventRow[];

      /* ---------------------------------
       * Format results
       * --------------------------------- */
      const events = history.slice(0, ApiEvents.WOA_PLAYER_EVENTS_LIMIT).map((row) => ({
        ...this.identifyWoaEvent(row.created_at),
        point: row.point,
        rank: row.rank,
        participants: Number(row.participants),
      }));
      const player = this.aggregateWoaPlayerHistory(history);
      const coverage = await this.fetchWoaTrackingCoverage(
        clickhouseClient,
        database,
        code,
        history.at(-1)?.created_at ?? null,
      );
      const payload = { events, player, coverage };
      void ApiHelper.updateCache(cachedKey, payload, ApiEvents.WOA_CACHE_TTL);
      response.status(ApiHelper.HTTP_OK).send(payload);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getWoaEventsByPlayerId', request);
    }
  }

  public static async getWoaEventDataByEvent(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate and parse parameters
       * --------------------------------- */
      const parameters = this.parseWoaEventSharedParams(request, response);
      if (!parameters) return;
      const { code, page, searchPlayerName, searchAllianceName } = parameters;
      const dateParameter = ApiHelper.routeParam(request, 'date');
      let dateObject: Date;
      if (this.validateDate(dateParameter, true)) {
        dateObject = new Date(dateParameter);
      } else {
        try {
          dateObject = ApiHelper.decodeDate(dateParameter);
        } catch {
          response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidFlatDateFormat });
          return;
        }
      }
      if (Number.isNaN(dateObject.getTime()) || dateObject > new Date()) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidFlatDateFormat });
        return;
      }

      /* ---------------------------------
       * Fetch and return WOA event data
       * --------------------------------- */
      await this.fetchWoaEventData(
        response,
        code,
        dateObject,
        page,
        searchPlayerName,
        searchAllianceName,
        request['pg_pool'] as pg.Pool,
      );
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getWoaEventDataByEvent', request);
    }
  }

  public static async getWoaEventDataById(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate and parse parameters
       * --------------------------------- */
      const parameters = this.parseWoaEventSharedParams(request, response);
      if (!parameters) return;
      const { code, page, searchPlayerName, searchAllianceName } = parameters;
      let dateObject: Date;
      try {
        dateObject = ApiHelper.decodeDate(ApiHelper.routeParam(request, 'id'));
      } catch {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidInput });
        return;
      }
      if (Number.isNaN(dateObject.getTime()) || dateObject > new Date()) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidInput });
        return;
      }

      /* ---------------------------------
       * Fetch and return WOA event data
       * --------------------------------- */
      await this.fetchWoaEventData(
        response,
        code,
        dateObject,
        page,
        searchPlayerName,
        searchAllianceName,
        request['pg_pool'] as pg.Pool,
      );
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getWoaEventDataById', request);
    }
  }

  public static async getWoaEventList(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate and parse parameters
       * --------------------------------- */
      const code = request['code'];
      const page = ApiHelper.validatePageNumber(request.query.page) || 1;
      if (!ApiHelper.ggeTrackerManager.isValidCode(code)) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }
      const database = ApiHelper.ggeTrackerManager.getOlapDatabaseFromCode(code);
      if (!database) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }

      /* ---------------------------------
       * Read the catalog of this server
       * --------------------------------- */
      const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
      const snapshots = await WoaEventsCatalogCache.current(code, database, clickhouseClient);
      if (snapshots === null) {
        response
          .status(ApiHelper.HTTP_INTERNAL_SERVER_ERROR)
          .send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }
      const total = snapshots.length;
      if (total === 0) {
        response.status(ApiHelper.HTTP_OK).send({
          events: [],
          stats: WoaEventsCatalogCache.stats(snapshots),
          pagination: { current_page: page, total_pages: 1, current_items_count: 0, total_items_count: 0 },
        });
        return;
      }

      /* ---------------------------------
       * Slice the requested page
       * --------------------------------- */
      const offset = (page - 1) * ApiEvents.WOA_EVENT_LIST_ITEMS_PER_PAGE;
      const events = WoaEventsCatalogCache.page(snapshots, offset, ApiEvents.WOA_EVENT_LIST_ITEMS_PER_PAGE);
      const pagination = {
        current_page: page,
        total_pages: Math.ceil(total / ApiEvents.WOA_EVENT_LIST_ITEMS_PER_PAGE),
        current_items_count: events.length,
        total_items_count: total,
      };

      /* ---------------------------------
       * Send response
       * --------------------------------- */
      const body = { events, stats: WoaEventsCatalogCache.stats(snapshots), pagination };
      if (
        HttpCache.handleConditional(request, response, {
          etag: HttpCache.etagFromPayload(body),
          maxAgeSeconds: ApiEvents.WOA_EVENT_LIST_MAX_AGE_SECONDS,
        })
      ) {
        return;
      }
      response.status(ApiHelper.HTTP_OK).send(body);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getWoaEventList', request);
    }
  }

  public static async getAquamarinePointsByPlayerId(
    request: express.Request,
    response: express.Response,
  ): Promise<void> {
    try {
      /* ---------------------------------
       * Validate parameters
       * --------------------------------- */
      const playerId = ApiHelper.verifyIdWithCountryCode(String(request.params.playerId));
      if (!playerId) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
        return;
      }
      const realPlayerId = Number(ApiHelper.removeCountryCode(playerId));

      const database = ApiHelper.ggeTrackerManager.getOlapDatabaseFromRequestId(playerId);
      if (!database) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
        return;
      }

      /* ---------------------------------
       * Cache check
       * --------------------------------- */
      const cachedKey = `aquamarine:player:${playerId}`;
      const cachedData = await ApiHelper.redisClient.get(cachedKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }

      /* ---------------------------------
       * ClickHouse query
       * --------------------------------- */
      const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
      const rawResult = await clickhouseClient.query({
        query: `
          SELECT
            metric_id,
            value,
            collected_at
          FROM ${database}.${ApiEvents.CLICKHOUSE_PLAYER_METRICS_TABLE_NAME}
          WHERE player_id = {playerId:UInt32}
          ORDER BY collected_at DESC
        `,
        query_params: { playerId: realPlayerId },
      });
      const json = await rawResult.json();

      if (json.data.length === 0) {
        response.status(ApiHelper.HTTP_OK).send({ metrics: [] });
        return;
      }

      /* ---------------------------------
       * Format results into snapshots
       * grouped by collected_at timestamp
       * --------------------------------- */
      const snapshotMap = new Map<string, { metric_id: number; value: number }[]>();
      for (const row of json.data as Array<{ metric_id: number; value: number; collected_at: string }>) {
        const ts = new Date(row.collected_at).toISOString();
        if (!snapshotMap.has(ts)) snapshotMap.set(ts, []);
        snapshotMap.get(ts).push({ metric_id: Number(row.metric_id), value: Number(row.value) });
      }
      const snapshots = [...snapshotMap.entries()].map(([collected_at, metrics]) => ({
        collected_at,
        metrics,
      }));

      /* ---------------------------------
       * Update cache and send response
       * --------------------------------- */
      const responseData = { player_id: String(playerId), snapshots };
      void ApiHelper.updateCache(cachedKey, responseData, ApiEvents.AQUAMARINE_CACHE_TTL_PLAYER);
      response.status(ApiHelper.HTTP_OK).send(responseData);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getAquamarinePointsByPlayerId', request);
    }
  }

  public static async getAquamarinePointsData(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate parameters
       * --------------------------------- */
      const code = request['code'] as string;
      const pgPool = request['pg_pool'] as pg.Pool;
      if (!ApiHelper.ggeTrackerManager.isValidCode(code)) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }
      const database = ApiHelper.ggeTrackerManager.getOlapDatabaseFromCode(code);
      if (!database) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }
      const page = ApiHelper.validatePageNumber(request.query.page);
      const rawOrderDirection = String(request.query.order_dir || 'DESC').toUpperCase();
      const orderDirection = ApiEvents.AQUAMARINE_ALLOWED_ORDER_DIRS.has(rawOrderDirection)
        ? rawOrderDirection
        : 'DESC';
      const rawOrderBy = request.query.order_by;
      let orderByMetricId: number | null = null;
      let orderByDate = false;
      if (rawOrderBy === 'collected_at') {
        orderByDate = true;
      } else {
        const parsed = Number.parseInt(String(rawOrderBy ?? 100));
        orderByMetricId = Number.isNaN(parsed) || parsed < 0 ? 100 : parsed;
      }

      /* ---------------------------------
       * Cache check
       * --------------------------------- */
      const orderKey = orderByDate ? 'collected_at' : String(orderByMetricId);
      const cachedKey = `aquamarine:leaderboard:${code}:page:${page}:order:${orderKey}:${orderDirection}`;
      const cachedData = await ApiHelper.redisClient.get(cachedKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }

      /* ---------------------------------
       * ClickHouse query to get paginated
       * player metrics with sorting
       * --------------------------------- */
      const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
      const table = `${database}.${ApiEvents.CLICKHOUSE_PLAYER_METRICS_TABLE_NAME}`;
      const limit = ApiEvents.AQUAMARINE_ITEMS_PER_PAGE;
      const offset = (page - 1) * limit;

      const [rawCount, rawData] = await Promise.all([
        clickhouseClient.query({
          query: `SELECT COUNT(DISTINCT player_id) AS total FROM ${table}`,
        }),
        clickhouseClient.query({
          // Inner query: argMax per (player_id, metric_id) to pick the latest value
          // Outer query: pivot into arrays and extract the sort column
          query: `
            SELECT
              player_id,
              groupArray(metric_id)    AS metric_ids,
              groupArray(latest_value) AS latest_values,
              max(last_collected_at)   AS last_collected_at,
              sumIf(latest_value, metric_id = {orderMetricId:Int64}) AS order_metric_value
            FROM (
              SELECT
                player_id,
                metric_id,
                argMax(value, collected_at) AS latest_value,
                max(collected_at)           AS last_collected_at
              FROM ${table}
              GROUP BY player_id, metric_id
            )
            GROUP BY player_id
            ORDER BY ${orderByDate ? 'last_collected_at' : 'order_metric_value'} ${orderDirection}, player_id
            LIMIT ${limit} OFFSET ${offset}
          `,
          query_params: { orderMetricId: orderByMetricId ?? 100 },
        }),
      ]);
      const jsonCount = await rawCount.json();
      const total_items = Number((jsonCount.data as Array<{ total: number }>)[0]?.total ?? 0);
      if (total_items === 0) {
        const empty = {
          players: [],
          pagination: { current_page: page, total_pages: 1, current_items_count: 0, total_items_count: 0 },
        };
        response.status(ApiHelper.HTTP_OK).send(empty);
        return;
      }

      /* ---------------------------------
       * Format ClickHouse results and
       * enrich with PostgreSQL player data
       * --------------------------------- */
      const jsonData = await rawData.json();
      const rows = jsonData.data as Array<{
        player_id: number;
        metric_ids: number[];
        latest_values: number[];
        last_collected_at: string;
      }>;
      const playerIds = rows.map((r) => r.player_id);
      const pgResult = await pgPool.query(
        `SELECT id, name AS player_name, alliance_id, might_current AS player_current_might
          FROM players WHERE id = ANY($1)`,
        [playerIds],
      );
      const pgById = new Map(pgResult.rows.map((r: any) => [r.id, r]));

      /* ---------------------------------
       * Construct final player data with metrics
       * --------------------------------- */
      const players = rows.map((row) => {
        const metrics: Record<number, number> = {};
        for (let index = 0; index < row.metric_ids.length; index++) {
          metrics[Number(row.metric_ids[index])] = Number(row.latest_values[index]);
        }
        const pg = pgById.get(row.player_id);
        return {
          player_id: ApiHelper.addCountryCode(String(row.player_id), code),
          player_name: pg?.player_name ?? null,
          alliance_id: pg?.alliance_id ? ApiHelper.addCountryCode(String(pg.alliance_id), code) : null,
          player_current_might: pg?.player_current_might ?? 0,
          metrics,
          last_collected_at: new Date(row.last_collected_at).toISOString(),
        };
      });

      const total_pages = Math.ceil(total_items / limit);
      const responseData = {
        players,
        pagination: {
          current_page: page,
          total_pages,
          current_items_count: players.length,
          total_items_count: total_items,
        },
      };
      void ApiHelper.updateCache(cachedKey, responseData, ApiEvents.AQUAMARINE_CACHE_TTL_LEADERBOARD);
      response.status(ApiHelper.HTTP_OK).send(responseData);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getAquamarinePointsData', request);
    }
  }

  public static async getStormyIslesLeaderboard(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate parameters
       * --------------------------------- */
      const pgPool = request['pg_pool'] as pg.Pool;
      const code = request['code'] as string;
      if (!ApiHelper.ggeTrackerManager.isValidCode(code)) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }
      const database = ApiHelper.ggeTrackerManager.getOlapDatabaseFromCode(code);
      if (!database) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }
      const { page, orderDirection, orderMetricId, limit } = ApiEvents.parseStormyIslesQuery(request);
      const playerFilter = ApiEvents.buildStormyIslesPlayerFilter(request);
      const metricFilter = ApiEvents.buildStormyIslesMetricFilter(request);

      /* ---------------------------------
       * Cache check
       * --------------------------------- */
      const cachedKey = `stormy-isles:lb:${code}:l:${limit}:p:${page}:o:${orderMetricId}:${orderDirection}:${playerFilter.cacheKey}:${metricFilter.cacheKey}`;
      if (await CachedResponse.serveCached(response, cachedKey)) return;

      const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
      const table = `${database}.${ApiEvents.CLICKHOUSE_PLAYER_METRICS_TABLE_NAME}`;
      const offset = (page - 1) * limit;

      const latestDate = await ApiEvents.readStormyIslesSnapshotDate(clickhouseClient, table, code);
      if (!latestDate) {
        response.status(ApiHelper.HTTP_OK).send(ApiEvents.emptyStormyIslesLeaderboard(page, null));
        return;
      }

      /* ---------------------------------
       * Resolve the eligible player ids
       * --------------------------------- */
      const sortsOnPgColumn = typeof orderMetricId === 'string';
      let eligiblePlayerIds: number[] | null = null;
      if (sortsOnPgColumn || playerFilter.isActive) {
        eligiblePlayerIds = await ApiEvents.resolveEligibleStormyIslesPlayers(
          clickhouseClient,
          pgPool,
          table,
          latestDate,
          playerFilter,
          metricFilter,
        );
        if (eligiblePlayerIds.length === 0) {
          response.status(ApiHelper.HTTP_OK).send(ApiEvents.emptyStormyIslesLeaderboard(page, latestDate));
          return;
        }
      }

      /* ---------------------------------
       * Branch: sort by a PostgreSQL player/alliance field
       * (player_name, level, might_current, alliance_might, ...)
       * --------------------------------- */
      if (sortsOnPgColumn) {
        const totalItems = eligiblePlayerIds.length;
        const pgPageResult = await pgPool.query(
          `SELECT ${ApiEvents.STORMY_ISLES_PG_COLUMNS}
            FROM players P
            LEFT JOIN alliances A ON P.alliance_id = A.id
            ${ApiEvents.STORMY_ISLES_ALLIANCE_AGGREGATE_JOIN}
            WHERE P.id = ANY($1)
            ORDER BY ${ApiEvents.STORMY_ISLES_PG_SORT_EXPRESSIONS[orderMetricId as string]} ${orderDirection}, P.id
            LIMIT $2 OFFSET $3`,
          [eligiblePlayerIds, limit, offset],
        );
        const pgRows = pgPageResult.rows as StormyIslesPgRow[];
        const pagePlayerIds = pgRows.map((r) => Number(r.id));

        const metricsByPlayerId = await ApiEvents.readStormyIslesMetrics(
          clickhouseClient,
          table,
          latestDate,
          pagePlayerIds,
        );

        const players = pgRows.map((row, index) => {
          const chRow = metricsByPlayerId.get(Number(row.id));
          return ApiEvents.formatStormyIslesPlayer(
            row,
            offset + index + 1,
            code,
            chRow?.metrics ?? {},
            chRow ? new Date(chRow.collectedAt).toISOString() : null,
          );
        });
        const responseData = {
          players,
          snapshot_date: latestDate,
          pagination: {
            current_page: page,
            total_pages: Math.ceil(totalItems / limit),
            current_items_count: players.length,
            total_items_count: totalItems,
          },
        };
        await CachedResponse.serve(response, cachedKey, responseData, ApiEvents.STORMY_ISLES_CACHE_TTL_LEADERBOARD);
        return;
      }

      /* ---------------------------------
       * ClickHouse query to get paginated, sorted
       * player metrics (metric_id sort)
       * --------------------------------- */
      const playerIdClause = eligiblePlayerIds ? 'AND player_id IN ({eligiblePlayerIds:Array(Int64)})' : '';
      const chQueryParameters = {
        latestDate,
        orderMetricId,
        ...metricFilter.queryParameters,
        ...(eligiblePlayerIds ? { eligiblePlayerIds } : {}),
      };

      /* ---------------------------------
       * Rank the whole board once
       * --------------------------------- */
      const orderCacheKey = `stormy-isles:order:${code}:${latestDate}:${orderMetricId}:${orderDirection}:${playerFilter.cacheKey}:${metricFilter.cacheKey}`;
      const orderedPlayerIds = await ApiEvents.resolveStormyIslesOrder(orderCacheKey, async () => {
        const rawOrder = await clickhouseClient.query({
          query: `
            SELECT player_id
            FROM (${ApiEvents.stormyIslesLatestReadings(table, playerIdClause)})
            GROUP BY player_id
            ${metricFilter.having}
            ORDER BY sumIf(value, metric_id = {orderMetricId:Int64}) ${orderDirection}, player_id
          `,
          query_params: chQueryParameters,
          format: 'JSONCompact',
        });
        const jsonOrder = await rawOrder.json();
        return (jsonOrder.data as Array<[number]>).map((r) => Number(r[0]));
      });

      const total_items = orderedPlayerIds.length;
      if (total_items === 0) {
        response.status(ApiHelper.HTTP_OK).send(ApiEvents.emptyStormyIslesLeaderboard(page, latestDate));
        return;
      }
      const pagePlayerIds = orderedPlayerIds.slice(offset, offset + limit);

      /* ---------------------------------
       * The metrics and the player rows are independent lookups of the same ids
       * --------------------------------- */
      const [metricsByPlayerId, pgResult] = await Promise.all([
        ApiEvents.readStormyIslesMetrics(clickhouseClient, table, latestDate, pagePlayerIds),
        pgPool.query(
          `SELECT ${ApiEvents.STORMY_ISLES_PG_COLUMNS}
            FROM players P
            LEFT JOIN alliances A ON P.alliance_id = A.id
            ${ApiEvents.STORMY_ISLES_ALLIANCE_AGGREGATE_JOIN}
            WHERE P.id = ANY($1)`,
          [pagePlayerIds],
        ),
      ]);
      const pgById = new Map<number, StormyIslesPgRow>(
        (pgResult.rows as StormyIslesPgRow[]).map((r) => [Number(r.id), r]),
      );

      const players = pagePlayerIds.map((playerId, index) => {
        const chRow = metricsByPlayerId.get(playerId);
        return ApiEvents.formatStormyIslesPlayer(
          pgById.get(playerId),
          offset + index + 1,
          code,
          chRow?.metrics ?? {},
          chRow ? new Date(chRow.collectedAt).toISOString() : null,
          playerId,
        );
      });

      const responseData = {
        players,
        snapshot_date: latestDate,
        pagination: {
          current_page: page,
          total_pages: Math.ceil(total_items / limit),
          current_items_count: players.length,
          total_items_count: total_items,
        },
      };
      await CachedResponse.serve(response, cachedKey, responseData, ApiEvents.STORMY_ISLES_CACHE_TTL_LEADERBOARD);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getStormyIslesLeaderboard', request);
    }
  }

  /**
   * Builds the empty payload returned when no stormy isles entry matches the request
   * @param page requested page number
   * @param snapshotDate date of the latest snapshot, or null when no snapshot exists yet
   * @returns an empty leaderboard payload
   */
  private static emptyStormyIslesLeaderboard(page: number, snapshotDate: string | null): object {
    return {
      players: [],
      snapshot_date: snapshotDate,
      pagination: { current_page: page, total_pages: 0, current_items_count: 0, total_items_count: 0 },
    };
  }

  /**
   * Flattens the parallel metric_ids / metric_values arrays returned into a metric id keyed record
   * @param row raw ClickHouse aggregated row
   * @returns a record mapping each metric id to its value
   */
  private static mapStormyIslesMetrics(row: StormyIslesClickhouseRow): Record<number, number> {
    const metrics: Record<number, number> = {};
    for (const [index, metricId] of row.metric_ids.entries()) {
      metrics[Number(metricId)] = Number(row.metric_values[index]);
    }
    return metrics;
  }

  /**
   * Formats a single stormy isles leaderboard entry from its PostgreSQL and ClickHouse parts
   * @param pgRow PostgreSQL player row, may be undefined when the player is no longer tracked
   * @param rank rank of the entry within the whole leaderboard
   * @param code game code, used to suffix player/alliance ids
   * @param metrics aquamarine metrics of the player
   * @param collectedAt ISO date of the metrics collection, or null when unknown
   * @param fallbackPlayerId player id to use when the PostgreSQL row is missing
   * @returns the formatted leaderboard entry
   */
  private static formatStormyIslesPlayer(
    pgRow: StormyIslesPgRow | undefined,
    rank: number,
    code: string,
    metrics: Record<number, number>,
    collectedAt: string | null,
    fallbackPlayerId?: number,
  ): object {
    const playerId = pgRow ? Number(pgRow.id) : fallbackPlayerId;
    return {
      rank,
      player_id: ApiHelper.addCountryCode(String(playerId), code),
      player_name: pgRow?.player_name ?? null,
      alliance_id: pgRow?.alliance_id ? ApiHelper.addCountryCode(String(pgRow.alliance_id), code) : null,
      alliance_name: pgRow?.alliance_name ?? null,
      might_current: Number(pgRow?.might_current ?? 0),
      might_all_time: Number(pgRow?.might_all_time ?? 0),
      level: Number(pgRow?.level ?? 0),
      legendary_level: Number(pgRow?.legendary_level ?? 0),
      alliance_might: Number(pgRow?.alliance_might ?? 0),
      alliance_player_count: Number(pgRow?.alliance_player_count ?? 0),
      metrics,
      collected_at: collectedAt,
    };
  }

  /**
   * Builds the PostgreSQL conditions narrowing the stormy isles leaderboard to the players
   * matching the advanced filters (name, might, level, alliance name/might/member count)
   *
   * @param request express.Request object containing the query parameters
   * @returns the SQL fragment, its bound values, whether any filter is active and a cache discriminator
   */
  private static buildStormyIslesPlayerFilter(request: express.Request): {
    where: string;
    values: unknown[];
    isActive: boolean;
    cacheKey: string;
  } {
    const conditions: string[] = [];
    const values: unknown[] = [];
    const cacheParts: string[] = [];
    const parameterOffset = 1; // $1 is reserved for the candidate player ids of the caller query
    const numberField = qNumber({ min: 0, max: ApiHelper.MAX_BIG_VALUE });

    const addRange = (name: string, expression: string, ceiling: number = ApiHelper.MAX_BIG_VALUE): void => {
      for (const bound of ['min', 'max'] as const) {
        const parsed = numberField.parse(request.query[`${bound}_${name}`]);
        if (parsed === undefined) continue;
        const value = Math.min(parsed, ceiling);
        values.push(value);
        conditions.push(`${expression} ${bound === 'min' ? '>=' : '<='} $${values.length + parameterOffset}`);
        cacheParts.push(`${bound}_${name}:${value}`);
      }
    };

    for (const [queryName, column] of [
      ['player_name', 'P.name'],
      ['alliance_name', 'A.name'],
    ] as const) {
      const rawValue = ApiHelper.validateSearchAndSanitize(request.query[queryName], { toLowerCase: false });
      if (!ApiHelper.isValidInput(rawValue)) continue;
      values.push(`%${rawValue}%`);
      conditions.push(`${column} ILIKE $${values.length + parameterOffset}`);
      cacheParts.push(`${queryName}:${rawValue}`);
    }
    addRange('might', 'P.might_current');
    addRange('level', '(P.level + P.legendary_level)', ApiEvents.SMALLINT_MAX);
    addRange('alliance_might', 'COALESCE(AGG.alliance_might, 0)');
    addRange('alliance_players', 'COALESCE(AGG.alliance_player_count, 0)');
    const allianceFilter = qFlag().parse(request.query.alliance_filter);
    if (allianceFilter !== undefined) {
      conditions.push(`P.alliance_id IS ${allianceFilter === 1 ? 'NOT NULL' : 'NULL'}`);
      cacheParts.push(`alliance_filter:${allianceFilter}`);
    }
    return {
      where: conditions.length > 0 ? `AND ${conditions.join(' AND ')}` : '',
      values,
      isActive: conditions.length > 0,
      cacheKey: cacheParts.join('|'),
    };
  }

  /**
   * Builds the ClickHouse HAVING clause narrowing the stormy isles leaderboard to the players
   * whose aquamarine metrics fall within the requested `min_metric_<id>` / `max_metric_<id>` bounds
   * @param request express.Request object containing the query parameters
   * @returns the HAVING clause, its named query parameters and a cache discriminator
   */
  private static buildStormyIslesMetricFilter(request: express.Request): {
    having: string;
    queryParameters: Record<string, number>;
    cacheKey: string;
  } {
    const havingParts: string[] = [];
    const queryParameters: Record<string, number> = {};
    const cacheParts: string[] = [];
    const numberField = qNumber({ min: 0, max: ApiHelper.MAX_BIG_VALUE });

    for (const metricId of ApiEvents.STORMY_ISLES_ALLOWED_METRIC_IDS) {
      for (const bound of ['min', 'max'] as const) {
        const value = numberField.parse(request.query[`${bound}_metric_${metricId}`]);
        if (value === undefined) continue;
        const parameterName = `${bound}Metric${metricId}`;
        queryParameters[parameterName] = value;
        havingParts.push(
          `sumIf(value, metric_id = ${metricId}) ${bound === 'min' ? '>=' : '<='} {${parameterName}:Int64}`,
        );
        cacheParts.push(`${bound}m${metricId}:${value}`);
      }
    }
    return {
      having: havingParts.length > 0 ? `HAVING ${havingParts.join(' AND ')}` : '',
      queryParameters,
      cacheKey: cacheParts.join('|'),
    };
  }

  /**
   * Parses and validates shared parameters for WoA event requests
   * @param request express.Request object containing the request parameters
   * @param response express.Response object to send the response in case of errors
   * @returns An object containing the parsed parameters or null if validation fails
   */
  private static aggregateWoaPlayerHistory(history: WoaPlayerEventRow[]): WoaPlayerTotals {
    return history.reduce<WoaPlayerTotals>(
      (totals, row) => {
        const point = Number(row.point);
        const rank = Number(row.rank);
        const date = new Date(row.created_at).toISOString();
        totals.total_points += point;
        totals.events_count += 1;
        totals.first_event = date;
        if (point >= totals.best_point) {
          totals.best_point = point;
          totals.best_point_date = date;
        }
        if (totals.best_rank === null || rank <= totals.best_rank) {
          totals.best_rank = rank;
          totals.best_rank_date = date;
        }
        return totals;
      },
      {
        total_points: 0,
        events_count: 0,
        first_event: null,
        best_point: 0,
        best_point_date: null,
        best_rank: null,
        best_rank_date: null,
      },
    );
  }

  private static identifyWoaEvent(collectedAt: string): { id: string; date: string } {
    const date = new Date(collectedAt).toISOString();
    return { id: ApiHelper.encodeDate(date), date };
  }

  private static async fetchWoaTrackingCoverage(
    clickhouseClient: NodeClickHouseClient,
    database: string,
    code: string,
    playerFirstEvent: string | null,
  ): Promise<WoaTrackingCoverage> {
    /* ---------------------------------
     * Cache check
     * --------------------------------- */
    const cachedKey = new CacheKeyBuilder('woa_coverage:v2')
      .with(code)
      .withParams({ since: playerFirstEvent ?? undefined })
      .build();
    const cachedData = await ApiHelper.redisClient.get(cachedKey);
    if (cachedData) {
      return JSON.parse(cachedData) as WoaTrackingCoverage;
    }

    /* ---------------------------------
     * Query database for the tracking window of the server
     * --------------------------------- */
    const trackedSincePlayer = playerFirstEvent
      ? 'uniqExactIf(created_at, created_at >= toDateTime({since:String}))'
      : '0';
    const rawResult = await clickhouseClient.query({
      query: `
        SELECT
          min(created_at) AS first_tracked_event,
          uniqExact(created_at) AS tracked_events_count,
          ${trackedSincePlayer} AS tracked_events_since_player,
          arraySlice(arrayReverseSort(groupUniqArray(created_at)), 1, {recentLimit:UInt32}) AS recent_events
        FROM ${database}.${ApiEvents.CLICKHOUSE_WOA_TABLE_NAME}
      `,
      query_params: {
        since: playerFirstEvent ?? '',
        recentLimit: ApiEvents.WOA_RECENT_EVENTS_LIMIT,
      },
    });
    const json = await rawResult.json();

    /* ---------------------------------
     * Format results
     * --------------------------------- */
    const row = (json.data as WoaCoverageRow[])[0];
    const trackedEventsCount = row ? Number(row.tracked_events_count) : 0;
    const coverage: WoaTrackingCoverage = {
      first_tracked_event: trackedEventsCount > 0 ? new Date(row.first_tracked_event).toISOString() : null,
      tracked_events_count: trackedEventsCount,
      tracked_events_since_player: row ? Number(row.tracked_events_since_player) : 0,
      recent_events: (row?.recent_events ?? []).map((collectedAt) => this.identifyWoaEvent(collectedAt)),
    };
    void ApiHelper.updateCache(cachedKey, coverage, ApiEvents.WOA_CACHE_TTL);
    return coverage;
  }

  private static parseWoaEventSharedParams(
    request: express.Request,
    response: express.Response,
  ): {
    code: string;
    page: number;
    searchPlayerName: ApiInputErrorType | string;
    searchAllianceName: ApiInputErrorType | string;
  } | null {
    const code = request['code'];
    const page = ApiHelper.validatePageNumber(request.query.page) || 1;
    const searchPlayerName = ApiHelper.validateSearchAndSanitize(request.query.player_name, {
      maxLength: 50,
      toLowerCase: false,
    });
    const searchAllianceName = ApiHelper.validateSearchAndSanitize(request.query.alliance_name, {
      maxLength: 50,
      toLowerCase: false,
    });
    if (!ApiHelper.ggeTrackerManager.isValidCode(code)) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
      return null;
    }
    if (searchPlayerName === ApiInvalidInputType) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerName });
      return null;
    }
    if (searchAllianceName === ApiInvalidInputType) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidAllianceName });
      return null;
    }
    return { code, page, searchPlayerName, searchAllianceName };
  }

  /**
   * Core WoA event data fetcher: runs the ClickHouse leaderboard query for the given date
   * and enriches results with PostgreSQL player details; Sends the final response directly
   * @param response express.Response object to send the response
   * @param code game code
   * @param dateObject Date object representing the event date
   * @param page pagination page number
   * @param searchPlayerName optional player name filter (takes precedence over alliance filter)
   * @param searchAllianceName optional alliance name filter
   * @param pgPool PostgreSQL connection pool for player data enrichment
   */
  private static async fetchWoaEventData(
    response: express.Response,
    code: string,
    dateObject: Date,
    page: number,
    searchPlayerName: ApiInputErrorType | string,
    searchAllianceName: ApiInputErrorType | string,
    pgPool: pg.Pool,
  ): Promise<void> {
    const sizePerPage = 15;
    const emptyResponse = {
      players: [],
      event_date: dateObject.toISOString(),
      pagination: { current_page: page, total_pages: 1, current_items_count: 0, total_items_count: 0 },
    };

    const cachedKey = `woa_event_data:${code}:${dateObject.toISOString()}:${page}:${String(searchPlayerName)}:${String(searchAllianceName)}`;
    const cachedData = await ApiHelper.redisClient.get(cachedKey);
    if (cachedData) {
      response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
      return;
    }

    // Note: player_name and alliance_name filters are mutually
    // exclusive; but player_name takes precedence
    let idsToFilter: number[] = [];
    try {
      if (ApiHelper.isValidInput(searchPlayerName)) {
        const results = await pgPool.query(
          `SELECT P.id FROM players P WHERE LOWER(P.name) = LOWER($1) AND P.castles <> '[]';`,
          [searchPlayerName],
        );
        if (results.rows.length === 0) throw new Error('No player found');
        idsToFilter = results.rows.map((row) => row.id);
      } else if (ApiHelper.isValidInput(searchAllianceName)) {
        const results = await pgPool.query(
          `SELECT P.id FROM players P LEFT JOIN active_alliances A ON A.id = P.alliance_id WHERE LOWER(A.name) = LOWER($1) AND P.castles <> '[]';`,
          [searchAllianceName],
        );
        if (results.rows.length === 0) throw new Error('No alliance found');
        idsToFilter = results.rows.map((row) => row.id);
      }
    } catch {
      response.status(ApiHelper.HTTP_OK).send(emptyResponse);
      return;
    }

    const database = ApiHelper.ggeTrackerManager.getOlapDatabaseFromCode(code);
    if (!database) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
      return;
    }

    const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const dateParameter = dateObject.toISOString().slice(0, 19).replace('T', ' ');
    const playerFilter = idsToFilter.length > 0 ? `AND player_id IN (${idsToFilter.join(',')})` : '';

    const rawCountResult = await clickhouseClient.query({
      query: `
        SELECT COUNT(*) AS total_items
        FROM ${database}.${ApiEvents.CLICKHOUSE_WOA_TABLE_NAME}
        WHERE created_at = toDateTime({date:String})
        ${playerFilter}
      `,
      query_params: { date: dateParameter },
    });
    const jsonCount = await rawCountResult.json();
    const total_items = (jsonCount.data as Array<{ total_items: number }>)[0]
      ? Number((jsonCount.data as Array<{ total_items: number }>)[0].total_items)
      : 0;
    if (total_items === 0) {
      response.status(ApiHelper.HTTP_OK).send(emptyResponse);
      return;
    }

    const rawResult = await clickhouseClient.query({
      query: `
        SELECT
          player_id,
          point,
        FROM ${database}.${ApiEvents.CLICKHOUSE_WOA_TABLE_NAME}
        WHERE
          created_at = toDateTime({date:String})
          ${playerFilter}
        ORDER BY point DESC, player_id
        LIMIT ${sizePerPage} OFFSET ${(page - 1) * sizePerPage}
      `,
      query_params: { date: dateParameter },
    });
    const json = await rawResult.json();
    if (json.data.length === 0) {
      response.status(ApiHelper.HTTP_OK).send(emptyResponse);
      return;
    }

    const playerIds = json.data.map((row: any) => row.player_id);
    const pgResult = await pgPool.query(
      `
      SELECT
        P.id,
        P.name AS player_name,
        P.alliance_rank AS player_alliance_rank,
        P.might_current AS player_current_might,
        P.might_all_time AS player_all_time_might,
        P.level AS player_level,
        P.legendary_level AS player_legendary_level,
        P.alliance_id,
        A.name AS alliance_name
      FROM players P LEFT JOIN alliances A ON A.id = P.alliance_id
      WHERE P.id = ANY($1)
      `,
      [playerIds],
    );
    const playersData = pgResult.rows;
    const players = json.data.map((row: any) => {
      const playerInfo = playersData.find((player: any) => player.id === row.player_id);
      return {
        player_id: row.player_id ? ApiHelper.addCountryCode(row.player_id, code) : null,
        player_name: playerInfo?.player_name || 'Unknown',
        alliance_id: playerInfo?.alliance_id ? ApiHelper.addCountryCode(playerInfo.alliance_id, code) : null,
        alliance_name: playerInfo?.alliance_name || null,
        alliance_rank: playerInfo?.player_alliance_rank || null,
        player_current_might: playerInfo?.player_current_might || 0,
        player_all_time_might: playerInfo?.player_all_time_might || 0,
        player_level: playerInfo?.player_level || 0,
        player_legendary_level: playerInfo?.player_legendary_level || 0,
        point: row.point,
      };
    });
    const total_pages = Math.ceil(total_items / sizePerPage);
    const responseData = {
      players,
      event_date: dateObject.toISOString(),
      pagination: {
        current_page: page,
        total_pages,
        current_items_count: players.length,
        total_items_count: total_items,
      },
    };
    void ApiHelper.updateCache(cachedKey, responseData, 60 * 60);
    response.status(ApiHelper.HTTP_OK).send(responseData);
  }

  /**
   * Validates that the provided value is a date-time string with hour precision
   * in strict UTC ISO-8601 form: YYYY-MM-DDTHH:00:00.000Z (if hourPrecision is true)
   * or YYYY-MM-DDTHH:mm:ss.000Z (if hourPrecision is false or not provided)
   *
   * @upgrade This method should be replaced with a more robust date-time validation library if needed
   * @param dateString - The value to validate as a date-time string
   * @param hourPrecision - Whether to validate for hour precision (true) or second precision (false, default)
   * @returns True if the value is a valid date-time string in the expected format, false otherwise
   */
  private static validateDate(dateString: any, hourPrecision: boolean = false): boolean {
    if (typeof dateString !== 'string') {
      return false;
    }
    let dateRegex: RegExp;
    if (hourPrecision) {
      dateRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/;
    } else {
      dateRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/;
    }
    if (!dateRegex.test(dateString)) {
      return false;
    }
    return true;
  }

  /**
   * Reads a player's whole Outer Realms history
   */
  private static async readOuterRealmsPlayerHistory(
    clickhouseClient: NodeClickHouseClient,
    game: EventGame,
    playerId: number,
    server: string | null,
  ): Promise<{ data: unknown[] }> {
    const rawResult = await clickhouseClient.query({
      query: `
        SELECT
          player_id,
          player_name,
          server,
          score,
          rank,
          level,
          legendary_level,
          might,
          fetch_date,
          castle_position_x,
          castle_position_y
        FROM ${EventGames.liveRankingTable(game)}
        WHERE ${server === null ? '' : 'server = {server:String} AND '}player_id = {playerId:UInt32}
        ORDER BY fetch_date DESC
      `,
      query_params: { playerId, ...(server === null ? {} : { server }) },
    });
    return (await rawResult.json()) as { data: unknown[] };
  }

  /**
   * The event is over once the newest instant stops being refreshed
   */
  private static isOuterRealmsRankingStale(board: OuterRealmsBoard, pageSize: number, isFiltered: boolean): boolean {
    const collectedRecently =
      board.collectedAt.getTime() >= Date.now() - RunningEvents.OUTER_REALMS_WINDOW_MINUTES * 60 * 1000;
    if (isFiltered) return pageSize > 0 && !collectedRecently;
    return pageSize === 0 || !collectedRecently;
  }

  /**
   * Retrieves the current active Outer Realms event's scoring system from Redis
   *
   * @returns The scoring system of the current active Outer Realms event, or null if not found or in case of an error
   */
  private static async getCurrentOuterRealmsEvent(game: EventGame): Promise<string | null> {
    const setting = await ApiEvents.getCurrentOuterRealmsSetting(game);
    return setting?.scoringSystem ?? null;
  }

  private static async getCurrentOuterRealmsSetting(game: EventGame): Promise<TemporaryServerSetting | null> {
    try {
      const temporaryServerData = await ApiHelper.redisClient.get(EventGames.temporaryServerIdKey(game));
      const temporaryServerSetting = await TemporaryServerSettings.find(temporaryServerData);
      if (temporaryServerSetting) return temporaryServerSetting;
      throw new Error('No temporary server data found in Redis');
    } catch (error) {
      ApiHelper.logError(error, 'getCurrentOuterRealmsEvent', null);
      return null;
    }
  }

  private static parseOuterRealmsQuery(request: express.Request): OuterRealmsQuery | RouteErrorMessagesEnum {
    const searchPlayerName = ApiHelper.validateSearchAndSanitize(request.query.player_name, {
      maxLength: 50,
      toLowerCase: false,
    });
    const nameFilter = ApiHelper.isValidInput(searchPlayerName) ? searchPlayerName.toLowerCase() : null;
    return OuterRealmsQueryParser.parse(request, nameFilter);
  }

  private static parseOuterRealmsPageSize(raw: unknown): number | null {
    if (raw === undefined || raw === '') return ApiEvents.OUTER_REALMS_ITEMS_PER_PAGE;
    if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw)) return null;
    const size = Number(raw);
    return size >= 1 && size <= ApiEvents.OUTER_REALMS_MAX_ITEMS_PER_PAGE ? size : null;
  }

  private static parseOuterRealmsExportFormat(request: express.Request): OuterRealmsExportFormat | null {
    const format = request.query.format;
    if (format === undefined || format === '') {
      const accept = String(request.headers.accept || '');
      if (accept.includes('application/x-ndjson')) return 'ndjson';
      return accept.includes('text/csv') ? 'csv' : 'json';
    }
    return OuterRealmsExport.FORMATS.find((candidate) => candidate === format) ?? null;
  }

  private static async describeOuterRealmsBoard(
    board: OuterRealmsBoard,
    game: EventGame,
  ): Promise<Record<string, unknown>> {
    const currentSetting = await ApiEvents.getCurrentOuterRealmsSetting(game);
    return {
      current_event: currentSetting?.scoringSystem ?? null,
      event_rules: currentSetting
        ? {
            peace_duration_minutes: Math.round(Number(currentSetting.peaceDuration) / 60),
            daily_ranking: currentSetting.hasDailyRanking === '1',
          }
        : null,
      collected_at: board.collectedAt.toISOString(),
      previous_collected_at: board.previousCollectedAt.toISOString(),
      servers: board.servers,
    };
  }

  private static parseStormyIslesQuery(request: express.Request): {
    page: number;
    orderDirection: string;
    orderMetricId: number | string;
    limit: number;
  } {
    const rawOrderDirection = String(request.query.order_dir || 'DESC').toUpperCase();
    const rawOrderBy = String(request.query.order_by);
    let orderMetricId: number | string = 100;
    if (ApiEvents.STORMY_ISLES_ALLOWED_METRIC_IDS.has(Number(rawOrderBy))) {
      orderMetricId = Number(rawOrderBy);
    } else if (rawOrderBy in ApiEvents.STORMY_ISLES_PG_SORT_EXPRESSIONS) {
      orderMetricId = rawOrderBy;
    }
    const sizeValue = Number(request.query.size);
    const sizeIsUsable = !Number.isNaN(sizeValue) && sizeValue > 0 && sizeValue < 9999;
    return {
      page: ApiHelper.validatePageNumber(request.query.page),
      orderDirection: ['ASC', 'DESC'].includes(rawOrderDirection) ? rawOrderDirection : 'DESC',
      orderMetricId,
      limit: sizeIsUsable ? sizeValue : ApiEvents.STORMY_ISLES_ITEMS_PER_PAGE,
    };
  }

  private static async readStormyIslesSnapshotDate(
    clickhouseClient: any,
    table: string,
    code: string,
  ): Promise<string | null> {
    const cacheKey = `stormy-isles:snapshot-date:${code}`;
    const cached = await ApiHelper.redisClient.get(cacheKey).catch(() => null);
    if (cached !== null) return cached === '' ? null : cached;

    const result = await clickhouseClient.query({
      query: `SELECT toDate(MAX(collected_at)) AS latest_date FROM ${table}`,
    });
    const json = await result.json();
    const latestDate = (json.data as Array<{ latest_date: string }>)[0]?.latest_date ?? null;
    void ApiHelper.updateCache(cacheKey, latestDate ?? '', ApiEvents.STORMY_ISLES_CACHE_TTL_SNAPSHOT_DATE, true);
    return latestDate;
  }

  private static async resolveEligibleStormyIslesPlayers(
    clickhouseClient: any,
    pgPool: pg.Pool,
    table: string,
    latestDate: string,
    playerFilter: { where: string; values: any[] },
    metricFilter: { having: string; queryParameters: Record<string, unknown> },
  ): Promise<number[]> {
    const chIdsResult = await clickhouseClient.query({
      query: `
        SELECT player_id
        FROM (${ApiEvents.stormyIslesLatestReadings(table, '')})
        GROUP BY player_id
        ${metricFilter.having}
      `,
      query_params: { latestDate, ...metricFilter.queryParameters },
    });
    const chIdsJson = await chIdsResult.json();
    const candidateIds = (chIdsJson.data as Array<{ player_id: number }>).map((r) => Number(r.player_id));
    if (candidateIds.length === 0) return [];

    const pgFilterResult = await pgPool.query(
      `SELECT P.id
        FROM players P
        LEFT JOIN alliances A ON P.alliance_id = A.id
        ${ApiEvents.STORMY_ISLES_ALLIANCE_AGGREGATE_JOIN}
        WHERE P.id = ANY($1) ${playerFilter.where}`,
      [candidateIds, ...playerFilter.values],
    );
    return pgFilterResult.rows.map((r: { id: number }) => Number(r.id));
  }

  private static stormyIslesLatestReadings(table: string, playerIdClause: string): string {
    return `
      SELECT player_id, metric_id,
        argMax(value, collected_at) AS value,
        max(collected_at)           AS reading_at
      FROM ${table}
      WHERE toDate(collected_at) = {latestDate:String}
      ${playerIdClause}
      GROUP BY player_id, metric_id`;
  }

  private static async resolveStormyIslesOrder(cacheKey: string, rank: () => Promise<number[]>): Promise<number[]> {
    const cached = await ApiHelper.redisClient.get(cacheKey).catch(() => null);
    if (cached !== null) return JSON.parse(cached) as number[];
    const orderedPlayerIds = await rank();
    void ApiHelper.updateCache(cacheKey, orderedPlayerIds, ApiEvents.STORMY_ISLES_CACHE_TTL_LEADERBOARD);
    return orderedPlayerIds;
  }

  private static async readStormyIslesMetrics(
    clickhouseClient: any,
    table: string,
    latestDate: string,
    pagePlayerIds: number[],
  ): Promise<Map<number, { metrics: Record<number, number>; collectedAt: string }>> {
    const metricsByPlayerId = new Map<number, { metrics: Record<number, number>; collectedAt: string }>();
    if (pagePlayerIds.length === 0) return metricsByPlayerId;

    const chMetricsResult = await clickhouseClient.query({
      query: `
        SELECT
          player_id,
          groupArray(metric_id) AS metric_ids,
          groupArray(value) AS metric_values,
          max(reading_at) AS latest_collected_at
        FROM (${ApiEvents.stormyIslesLatestReadings(table, 'AND player_id IN ({pagePlayerIds:Array(Int64)})')})
        GROUP BY player_id
      `,
      query_params: { latestDate, pagePlayerIds },
    });
    const chMetricsJson = await chMetricsResult.json();
    for (const row of chMetricsJson.data as StormyIslesClickhouseRow[]) {
      metricsByPlayerId.set(Number(row.player_id), {
        metrics: ApiEvents.mapStormyIslesMetrics(row),
        collectedAt: row.latest_collected_at,
      });
    }
    return metricsByPlayerId;
  }

  private static emptyEventList(page: number): Record<string, unknown> {
    return {
      events: [],
      pagination: { current_page: page, total_pages: 0, current_items_count: 0, total_items_count: 0 },
    };
  }

  private static emptyEventPlayers(): Record<string, unknown> {
    return {
      players: [],
      pagination: { current_page: 1, total_pages: 1, current_items_count: 0, total_items_count: 0 },
    };
  }

  private static async previousEditionOf(
    eventType: VariantEventType,
    variant: string | null,
    earlier: VariantRow[],
  ): Promise<number | null> {
    if (!variant) return null;
    for (const row of earlier) {
      if ((await EventVariants.resolve(eventType, row.setting_id, row.scoring)) === variant)
        return Number(row.event_num);
    }
    return null;
  }

  private static async readEventWinners(
    eventPgDbpool: pg.Pool,
    entries: { type: string; event_num: number }[],
    game: EventGame,
  ): Promise<Map<string, EventWinner>> {
    const winners = new Map<string, EventWinner>();
    for (const tablePrefix of Object.values(EVENT_TABLE_PREFIXES)) {
      const eventNumbers = entries.filter((entry) => entry.type === tablePrefix).map((entry) => entry.event_num);
      if (eventNumbers.length === 0) continue;
      const { rows } = await eventPgDbpool.query<EventWinnerRow>(
        `SELECT DISTINCT ON (event_num) event_num, player_id, player_name, server, point
          FROM ${tablePrefix}_ranking
          WHERE event_num = ANY($1::int[]) AND rank = 1
          ORDER BY event_num, point DESC`,
        [eventNumbers],
      );
      for (const row of rows) {
        const code = row.player_id ? EventGames.serverOfSuffix(row.server, game)?.code : undefined;
        winners.set(`${tablePrefix}:${row.event_num}`, {
          player_id: code ? `${row.player_id}${code}` : null,
          player_name: row.player_name,
          server: row.server,
          point: row.point,
        });
      }
    }
    return winners;
  }
}
