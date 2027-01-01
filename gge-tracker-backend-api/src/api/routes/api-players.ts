import { toDate } from 'date-fns-tz';
import * as express from 'express';
import * as pg from 'pg';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { parseQuery, querySchema } from '../helper/parse-query';
import { CacheKeyBuilder } from '../helper/cache/cache-key-builder';
import { PaginationCount } from '../helper/cache/pagination-count';
import { QueryFilterBuilder } from '../helper/filters/impl/query-filter-builder';

/**
 * Abstract class providing API endpoints for player-related operations
 *
 * This class implements methods to handle HTTP requests for retrieving player data,
 * including paginated player lists with filtering and sorting, fetching player details
 * by name, and retrieving top players by player ID. It utilizes caching for performance
 * and supports various query parameters for flexible data retrieval
 *
 * @implements {ApiHelper}
 * @abstract
 */
export abstract class ApiPlayers implements ApiHelper {
  public static async getPlayers(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate parameters
       * --------------------------------- */
      const orderByValues = [
        'player_name',
        'loot_current',
        'loot_all_time',
        'might_current',
        'might_all_time',
        'honor',
        'level',
        'highest_fame',
        'current_fame',
        'remaining_relocation_time',
        'distance',
        'remaining_peace_time',
      ];
      const parsedQuery = parseQuery(
        request.query,
        querySchema({
          maxBigValue: ApiHelper.MAX_BIG_VALUE,
          orderByValues,
          orderByDefault: 'player_name',
        }),
      );
      const {
        minHonor,
        maxHonor,
        minMight,
        maxMight,
        minAllianceMight,
        maxAllianceMight,
        minMightAllTime,
        maxMightAllTime,
        minLoot,
        maxLoot,
        minLevel,
        maxLevel,
        minFame,
        maxFame,
        castleCountMin,
        castleCountMax,
        alliance,
        allianceFilter,
        protectionFilter,
        stormyIslandsFilter,
        banFilter,
        inactiveFilter,
        ruinFilter,
        allianceRankFilter,
        kingdomFilter,
        playerNameForDistance,
        leftAllianceDays,
        switchedAllianceDays,
        orderBy,
        orderType,
      } = parsedQuery;
      let { page } = parsedQuery;
      const pageSize = ApiHelper.parsePageSize(request.query.size);

      /* ---------------------------------
       * Cache validation
       * --------------------------------- */
      const cacheVersion = await ApiHelper.getCacheVersion(ApiHelper.redisClient, request['language']);
      const cacheKey = ApiPlayers.buildPlayersCacheKey(request['language'], cacheVersion, page, pageSize, parsedQuery);
      const cachedData = await ApiHelper.redisClient.get(cacheKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }

      /* ---------------------------------
       * Build query
       * --------------------------------- */
      let totalPages = 0;
      let playerCount = 0;
      let countQuery: string;
      let parameterIndex = 0;
      let query: string = `
        SELECT
          P.id AS player_id,
          P.name AS player_name,
          A.name AS alliance_name,
          A.id AS alliance_id,
          P.might_current,
          P.might_all_time,
          P.loot_current,
          P.loot_all_time,
          P.honor,
          P.max_honor,
          P.highest_fame,
          P.current_fame,
          P.remaining_relocation_time,
          P.peace_disabled_at,
          P.is_ruin,
          P.castles,
          P.updated_at,
          P.alliance_rank,
          P.level,
          P.legendary_level`;
      const playerNameDistanceFilterActive = playerNameForDistance && playerNameForDistance !== '';

      /* ---------------------------------
       * Distance calculation
       * --------------------------------- */
      if (playerNameDistanceFilterActive) {
        query += `,
          (
            POWER(
              LEAST(
                ABS(CAST(MC.castle_x AS INTEGER) - $${++parameterIndex}),
                1287 - ABS(CAST(MC.castle_x AS INTEGER) - $${++parameterIndex})
              ),
              2
              ) +
              POWER(
              ABS(CAST(MC.castle_y AS INTEGER) - $${++parameterIndex}),
              2
            )
          ) AS calculated_distance`;
      }
      query += `
        FROM
          players P
        LEFT JOIN
          alliances A ON P.alliance_id = A.id
        `;

      if (playerNameDistanceFilterActive) {
        query += `
          LEFT JOIN LATERAL (
          SELECT
            (castle_elem->>0)::int AS castle_x,
            (castle_elem->>1)::int AS castle_y,
            (castle_elem->>2)::int AS is_main
          FROM jsonb_array_elements(P.castles) AS castle_elem
          WHERE (castle_elem->>2)::int = 1
          LIMIT 1
          ) AS MC ON true
        `;
      }

      /* ---------------------------------
       * Filter results
       * --------------------------------- */
      const qb = new QueryFilterBuilder(parameterIndex + 1);

      qb.alliance().name(alliance).excludeRanks(allianceRankFilter).mightSubquery(minAllianceMight, maxAllianceMight);

      qb.player()
        .name(alliance)
        .honor(minHonor, maxHonor)
        .might(minMight, maxMight)
        .mightAllTime(minMightAllTime, maxMightAllTime)
        .loot(minLoot, maxLoot)
        .level(minLevel[0], maxLevel[0])
        .legendaryLevel(minLevel[1], maxLevel[1])
        .fame(minFame, maxFame)
        .allianceStatus(allianceFilter)
        .leftAllianceWithin(leftAllianceDays)
        .switchedAllianceWithin(switchedAllianceDays)
        .stormyIslandsFilter(stormyIslandsFilter)
        .kingdom(kingdomFilter)
        .activity(inactiveFilter)
        .ruin(ruinFilter);

      qb.castle().count(castleCountMin, castleCountMax);

      qb.protection().status(protectionFilter, banFilter).ban(banFilter);

      const { where, values } = qb.build();
      parameterIndex = qb.getLastParameterIndex();
      const parameters: any[] = [...values, pageSize, (page - 1) * pageSize];
      /* ---------------------------------
       * Execute count query (pagination)
       * --------------------------------- */
      countQuery = `SELECT COUNT(P.id) AS player_count FROM players P LEFT JOIN alliances A ON P.alliance_id = A.id `;
      countQuery += where;
      if (playerNameDistanceFilterActive) {
        // Tricky part, we need to re-index the $ parameters for the count query
        countQuery = countQuery.replaceAll(/\$(\d+)/g, (_, p1) => {
          return `$${Number.parseInt(p1) - 3}`;
        });
      }
      const countCacheKey = ApiPlayers.buildPlayersCountCacheKey(request['language'], cacheVersion, parsedQuery);
      /* ---------------------------------
       * Finalize query
       * --------------------------------- */
      query += `${where} `;
      const ordering = ApiPlayers.buildPlayerOrdering(orderBy, orderType, playerNameForDistance);
      if (ordering === null) {
        response
          .status(ApiHelper.HTTP_BAD_REQUEST)
          .send({ error: 'Player name for distance is required when ordering by distance' });
        return;
      }
      query += ordering;
      query += ` LIMIT $${parameterIndex++} OFFSET $${parameterIndex++}`;
      // Performance issue
      const sqlDuration = Date.now();
      let playerX = null;
      let playerY = null;
      if (playerNameForDistance && playerNameForDistance !== '') {
        const origin = await ApiPlayers.locateDistanceOrigin(request, playerNameForDistance);
        if (origin === null) {
          response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerName });
          return;
        }
        playerX = origin.x;
        playerY = origin.y;
        parameters.unshift(playerX, playerX, playerY);
      }

      /* ---------------------------------
       * Execute the count and the rows together
       * --------------------------------- */
      const [resolvedCount, results] = await Promise.all([
        PaginationCount.resolve(countCacheKey, () => ApiPlayers.countPlayers(request, countQuery, values)),
        (request['pg_pool'] as pg.Pool).query(query, parameters),
      ]).catch((error_: unknown) => {
        ApiHelper.logError(error_, 'getPlayers_mainQuery', request);
        return [null, null] as [null, null];
      });

      if (resolvedCount === null || results === null) {
        response
          .status(ApiHelper.HTTP_INTERNAL_SERVER_ERROR)
          .send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        return;
      }

      playerCount = resolvedCount;
      totalPages = Math.ceil(playerCount / pageSize);
      if (page > totalPages) page = totalPages;

      const pagination = {
        current_page: page,
        total_pages: totalPages,
        current_items_count: results.rowCount,
        total_items_count: playerCount,
      };
      const sqlDurationEnd = Date.now();
      const durationMs = sqlDurationEnd - sqlDuration;

      /* ---------------------------------
       * Retrieve player alliance history
       * --------------------------------- */
      const ids = results.rows.map((row: any) => row.player_id);
      const allianceQuery = `
        SELECT player_id, old_alliance_id, new_alliance_id, created_at
        FROM player_alliance_update
        WHERE player_id = ANY($1::bigint[])
      `;
      const allianceHistoryMap: Record<string, any[]> = {};
      const [allianceError, allianceResults] = await new Promise<[null, pg.QueryResult]>((resolve, reject) => {
        (request['pg_pool'] as pg.Pool).query(allianceQuery, [ids], (allianceError, allianceResults) => {
          if (allianceError) {
            reject(allianceError);
          } else {
            resolve([null, allianceResults]);
          }
        });
      });
      if (!allianceError) {
        allianceResults.rows.forEach((row: any) => {
          if (!allianceHistoryMap[row.player_id]) {
            allianceHistoryMap[row.player_id] = [];
          }
          allianceHistoryMap[row.player_id].push({
            old_alliance_id: ApiHelper.addCountryCode(row.old_alliance_id, request['code']),
            new_alliance_id: ApiHelper.addCountryCode(row.new_alliance_id, request['code']),
            date: new Date(row.created_at).toISOString(),
          });
        });
      }

      /* ---------------------------------
       * Format results
       * --------------------------------- */
      const responseContent = {
        duration: durationMs / 1000 + 's',
        pagination,
        players: results.rows.map((result: any) => {
          return {
            player_id: ApiHelper.addCountryCode(result.player_id, request['code']),
            player_name: result.player_name,
            alliance_name: result.alliance_name,
            alliance_id: ApiHelper.addCountryCode(result.alliance_id, request['code']),
            alliance_rank: result.alliance_rank,
            might_current: result.might_current,
            might_all_time: result.might_all_time,
            loot_current: result.loot_current,
            loot_all_time: result.loot_all_time,
            honor: result.honor,
            max_honor: result.max_honor,
            highest_fame: result.highest_fame,
            current_fame: result.current_fame,
            castles: result.castles,
            remaining_relocation_time: result.remaining_relocation_time,
            peace_disabled_at: result.peace_disabled_at,
            is_ruin: result.is_ruin,
            updated_at: new Date(result.updated_at).toISOString(),
            level: result.level,
            legendary_level: result.legendary_level,
            calculated_distance:
              result.calculated_distance === undefined
                ? null
                : Number.parseFloat(Math.sqrt(result.calculated_distance).toFixed(1)),
            alliance_history: allianceHistoryMap[result.player_id] || [],
          };
        }),
      };

      /* ---------------------------------
       * Update cache
       * --------------------------------- */
      void ApiHelper.updateCache(cacheKey, responseContent, 3600);
      response.status(ApiHelper.HTTP_OK).send(responseContent);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getPlayers', request);
    }
  }

  /**
   * Handles the retrieval of player information by player name
   *
   * This method validates the provided player name, checks for cached results,
   * and queries the database for player details if not cached. The result is
   * cached for future requests and returned to the client. If the player is not
   * found, an appropriate error message is returned
   *
   * @param request - The Express request object, expected to contain the player name in `params.playerName`,
   *                  a Redis client in `ApiHelper.redisClient`, a PostgreSQL pool in `request["pg_pool"]`,
   *                  and a language code in `request["language"]`
   * @param response - The Express response object used to send the result or error message
   * @returns A Promise that resolves when the response has been sent
   *
   * @remarks
   * - Responds with HTTP 400 if the username is invalid
   * - Responds with HTTP 200 and an error message if the player is not found
   * - Responds with HTTP 500 if a database or internal error occurs
   * - Caches successful responses for improved performance
   */
  public static async getPlayersByPlayerName(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate parameters
       * --------------------------------- */
      const playerName = ApiHelper.validateSearchAndSanitize(request.params.playerName, { toLowerCase: false });
      if (ApiHelper.isInvalidInput(playerName)) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerName });
        return;
      }

      /* ---------------------------------
       * Cache validation
       * --------------------------------- */
      const encodedPlayerName = encodeURIComponent(playerName);
      const cacheVersion = (await ApiHelper.redisClient.get(`fill-version:${request['language']}`)) || '1';
      const cachedKey = request['language'] + `:${cacheVersion}:` + `players:${encodedPlayerName}`;
      const cachedData = await ApiHelper.redisClient.get(cachedKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }

      /* ---------------------------------
       * Build query
       * --------------------------------- */
      let parameterIndex = 1;
      const query: string = `
        SELECT
          P.id AS player_id,
          P.name AS player_name,
          A.name AS alliance_name,
          A.id AS alliance_id,
          P.alliance_rank,
          P.might_current,
          P.might_all_time,
          P.loot_current,
          P.loot_all_time,
          P.honor,
          P.max_honor,
          P.peace_disabled_at,
          P.updated_at,
          P.level,
          P.legendary_level,
          P.highest_fame,
          P.current_fame
        FROM
          players P
        LEFT JOIN
          alliances A ON P.alliance_id = A.id
        WHERE
          LOWER(P.name) = LOWER($${parameterIndex++})
        LIMIT 1;
      `;

      /* ---------------------------------
       * Execute query
       * --------------------------------- */
      (request['pg_pool'] as pg.Pool).query(query, [playerName], async (error, results) => {
        if (error) {
          response
            .status(ApiHelper.HTTP_INTERNAL_SERVER_ERROR)
            .send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        } else {
          if (!results.rows || results.rows.length === 0) {
            // Trick: we return 200 for frontend compatibility, but with an error message
            response.status(ApiHelper.HTTP_OK).send({ error: RouteErrorMessagesEnum.PlayerNotFound });
            return;
          }

          /* ---------------------------------
           * Retrieve player alliance history
           * --------------------------------- */
          const playerId = results.rows[0].player_id;
          const allianceHistoryQuery = `
            SELECT old_alliance_id, new_alliance_id, created_at
            FROM player_alliance_update
            WHERE player_id = $1::bigint
          `;
          const allianceHistoryResults: any[] = await new Promise((resolve, reject) => {
            (request['pg_pool'] as pg.Pool).query(
              allianceHistoryQuery,
              [playerId],
              (allianceError, allianceResults) => {
                if (allianceError) {
                  reject(allianceError);
                } else {
                  resolve(allianceResults.rows);
                }
              },
            );
          });
          const allianceHistory = allianceHistoryResults.map((row: any) => ({
            old_alliance_id: ApiHelper.addCountryCode(row.old_alliance_id, request['code']),
            new_alliance_id: ApiHelper.addCountryCode(row.new_alliance_id, request['code']),
            date: new Date(row.created_at).toISOString(),
          }));

          /* ---------------------------------
           * Format results
           * --------------------------------- */
          const result = results.rows[0] ?? {};
          const resultMapped = {
            player_id: ApiHelper.addCountryCode(result.player_id, request['code']),
            player_name: result.player_name,
            alliance_name: result.alliance_name,
            alliance_id: ApiHelper.addCountryCode(result.alliance_id, request['code']),
            alliance_rank: result.alliance_rank,
            might_current: result.might_current,
            might_all_time: result.might_all_time,
            loot_current: result.loot_current,
            loot_all_time: result.loot_all_time,
            honor: result.honor,
            max_honor: result.max_honor,
            peace_disabled_at: result.peace_disabled_at,
            updated_at: new Date(result.updated_at).toISOString(),
            level: result.level,
            legendary_level: result.legendary_level,
            highest_fame: result.highest_fame,
            current_fame: result.current_fame,
            alliance_history: allianceHistory,
          };

          /* ---------------------------------
           * Update cache
           * --------------------------------- */
          void ApiHelper.updateCache(cachedKey, resultMapped);
          response.status(ApiHelper.HTTP_OK).send(resultMapped);
        }
      });
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getPlayersByPlayerName', request);
    }
  }

  /**
   * Handles the API request to retrieve the top players associated with a given player ID
   *
   * This method performs the following steps:
   * 1. Validates the provided player ID from the request parameters
   * 2. Attempts to retrieve cached results for the top players; if found, returns the cached data
   * 3. Determines the appropriate PostgreSQL pool and country code based on the player ID
   * 4. Executes a SQL query to fetch records from the `server_statistics` table where the `events_top_3_names`
   *    JSONB column contains the country code
   * 5. Formats the results, converting the `created_at` timestamp to the application's timezone
   * 6. Caches the response and sends the formatted data to the client
   *
   * @param request - The Express request object, containing the player ID in the route parameters
   * @param response - The Express response object used to send the result or error
   * @returns A Promise that resolves when the response is sent
   *
   * @throws 400 Bad Request if the player ID or server is invalid
   * @throws 500 Internal Server Error if a database or unexpected error occurs
   */
  public static async getTopPlayersByPlayerId(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate parameters
       * --------------------------------- */
      const playerId = ApiHelper.verifyIdWithCountryCode(request.params.playerId);
      if (!playerId) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
        return;
      }

      /* ---------------------------------
       * Cache validation
       * --------------------------------- */
      const cachedKey = `top-player:${playerId}`;
      const cachedData = await ApiHelper.redisClient.get(cachedKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }

      /* ---------------------------------
       * Build query
       * --------------------------------- */
      const pool = ApiHelper.ggeTrackerManager.getPgSqlPoolFromRequestId(playerId);
      const code = ApiHelper.getCountryCode(String(playerId));
      if (!pool || !code) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
        return;
      }
      const query = `
        SELECT
          created_at,
          events_top_3_names
        FROM
          server_statistics
        WHERE
          events_top_3_names IS NOT NULL
        AND
          events_top_3_names::jsonb ? $1;
      `;

      /* ---------------------------------
       * Execute query
       * --------------------------------- */
      pool.query(query, [code], (error, results) => {
        if (error) {
          response
            .status(ApiHelper.HTTP_INTERNAL_SERVER_ERROR)
            .send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
        } else {
          const topPlayers = results.rows.map((result: any) => {
            const utcDate = toDate(result['created_at']);
            const localDate = new Date(utcDate).toISOString();
            return {
              date: localDate,
              top_players: result.events_top_3_names,
            };
          });

          /* ---------------------------------
           * Update cache and respond
           * --------------------------------- */
          void ApiHelper.updateCache(cachedKey, { topPlayers });
          response.status(ApiHelper.HTTP_OK).send({ topPlayers });
        }
      });
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getTopPlayersByPlayerId', request);
    }
  }

  /**
   * Handles bulk retrieval of player data by playerIDs
   *
   * @param request - Express request object, expects an array of player IDs in the request body
   * @param response - Express response object. Sends JSON responses, with the following structure:
   *   {
   *     players: [
   *       {
   *         player_id: string,
   *         player_name: string,
   *         alliance_id: string | null,
   *         alliance_name: string | null,
   *         might_current: number,
   *         might_all_time: number,
   *         loot_current: number,
   *         loot_all_time: number,
   *         honor: number,
   *         max_honor: number,
   *         peace_disabled_at: string | null,
   *         updated_at: string,
   *         level: number,
   *         legendary_level: number,
   *         highest_fame: number,
   *         current_fame: number
   *       },
   *       ...
   *     ]
   *   }
   * @returns A promise that resolves when the response has been sent
   */
  public static async getPlayerBulkData(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate parameters
       * --------------------------------- */
      const body = request.body;
      if (!Array.isArray(body)) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: 'Request body must be an array of player IDs' });
        return;
      }
      // Sanitize and validate IDs
      let ids = [
        ...new Set(
          body
            .map((v) => Number.parseInt(ApiHelper.removeCountryCode(String(v)), 10))
            .filter((n) => Number.isSafeInteger(n) && n > 0),
        ),
      ];
      if (ids.length === 0) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: 'No valid player IDs provided' });
        return;
      } else if (ids.length > ApiHelper.BULK_REQUEST_MAX_IDS) {
        response
          .status(ApiHelper.HTTP_BAD_REQUEST)
          .send({ error: `Maximum of ${ApiHelper.BULK_REQUEST_MAX_IDS} player IDs allowed per request` });
        return;
      }

      /* ---------------------------------
       * Cache validation
       * --------------------------------- */
      const cacheVersion = (await ApiHelper.redisClient.get(`fill-version:${request['language']}`)) || '1';
      const encodedIds = ids.map((id) => encodeURIComponent(String(id))).join(',');
      const cachedKey = request['language'] + `:${cacheVersion}:` + `player-bulk-data:ids-[${encodedIds}]`;
      const cachedData = await ApiHelper.redisClient.get(cachedKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }

      /* ---------------------------------
       * Build query
       * --------------------------------- */
      // We use ANY($1) with an integer array as a parameter
      const query = `
        SELECT
          P.id AS player_id,
          P.name AS player_name,
          A.id AS alliance_id,
          A.name AS alliance_name,
          P.might_current,
          P.might_all_time,
          P.loot_current,
          P.loot_all_time,
          P.honor,
          P.max_honor,
          P.peace_disabled_at,
          P.updated_at,
          P.level,
          P.legendary_level,
          P.highest_fame,
          P.current_fame
        FROM
          players P
        LEFT JOIN
          alliances A ON P.alliance_id = A.id
        WHERE
          P.id = ANY($1::bigint[]);
      `;
      const pool = request['pg_pool'] as pg.Pool;

      /* ---------------------------------
       * Execute query
       * --------------------------------- */
      pool.query(query, [ids], (error, results) => {
        if (error) {
          response
            .status(ApiHelper.HTTP_INTERNAL_SERVER_ERROR)
            .send({ error: RouteErrorMessagesEnum.GenericInternalServerError });
          ApiHelper.logError(error, 'getPlayerBulkData', request);
          return;
        }

        const players = results.rows.map((row: any) => ({
          player_id: ApiHelper.addCountryCode(row.player_id, request['code']),
          player_name: row.player_name,
          alliance_id: ApiHelper.addCountryCode(row.alliance_id, request['code']),
          alliance_name: row.alliance_name,
          might_current: row.might_current,
          might_all_time: row.might_all_time,
          loot_current: row.loot_current,
          loot_all_time: row.loot_all_time,
          highest_fame: row.highest_fame,
          current_fame: row.current_fame,
          honor: row.honor,
          max_honor: row.max_honor,
          peace_disabled_at: row.peace_disabled_at,
          level: row.level,
          legendary_level: row.legendary_level,
          updated_at: row.updated_at,
        }));

        /* ---------------------------------
         * Update cache and respond
         * --------------------------------- */
        void ApiHelper.updateCache(cachedKey, { players });
        response.status(ApiHelper.HTTP_OK).send({ players });
      });
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getPlayerBulkData', request);
    }
  }

  /**
   * Handles the retrieval of players with advanced filtering, sorting, and pagination
   *
   * This endpoint supports multiple query parameters for filtering players by alliance, honor, might, loot, level,
   * legendary level, alliance membership, protection status, ban status, inactivity, and distance from a specific player
   * It also supports sorting by various fields and paginates the results
   *
   * Query Parameters:
   * - `page`: The page number for pagination (default: 1)
   * - `orderBy`: The field to order by (default: "player_name"). Allowed values: "player_name", "loot_current", "loot_all_time", "might_current", "might_all_time", "honor", "level", "highest_fame", "current_fame", "remaining_relocation_time", "distance", "remaining_peace_time"
   * - `orderType`: The order direction, either "ASC" or "DESC" (default: "ASC")
   * - `alliance`: Filter by alliance name
   * - `minHonor`, `maxHonor`: Minimum and maximum honor values
   * - `minMight`, `maxMight`: Minimum and maximum might values
   * - `minLoot`, `maxLoot`: Minimum and maximum loot values
   * - `minLevel`, `maxLevel`: Minimum and maximum player level, in the format "level/legendaryLevel"
   * - `allianceFilter`: Filter by alliance membership (0: no alliance, 1: has alliance)
   * - `protectionFilter`: Filter by protection status (0: not protected, 1: protected)
   * - `banFilter`: Filter by ban status (0: not banned, 1: banned)
   * - `inactiveFilter`: Filter by activity (0: inactive, 1: active)
   * - `ruinFilter`: Filter by the game's ruin flag (0: not in ruins, 1: castles in ruins)
   * - `playerNameForDistance`: Player name to calculate distance from (required if ordering by distance)
   * - `allianceRankFilter`: Comma-separated list of alliance ranks to exclude
   *
   * Caches results based on query parameters for performance
   *
   * @param request - Express request object, expects query parameters for filtering, sorting, and pagination
   * @param response - Express response object, sends paginated and filtered player data or error messages
   * @returns A Promise that resolves when the response is sent
   */
  private static buildPlayersCacheKey(
    language: string,
    cacheVersion: string,
    page: number,
    pageSize: number,
    query: ReturnType<typeof parseQuery>,
  ): string {
    return new CacheKeyBuilder(language)
      .with(cacheVersion)
      .with('players')
      .withParams({
        page,
        size: pageSize,
        orderBy: query.orderBy,
        orderType: query.orderType,
      })
      .withParams(ApiPlayers.playerFilterCacheParams(query))
      .build();
  }

  private static buildPlayersCountCacheKey(
    language: string,
    cacheVersion: string,
    query: ReturnType<typeof parseQuery>,
  ): string {
    return new CacheKeyBuilder(language)
      .with(cacheVersion)
      .with('players')
      .with('count')
      .withParams(ApiPlayers.playerFilterCacheParams(query))
      .build();
  }

  private static playerFilterCacheParams(
    query: ReturnType<typeof parseQuery>,
  ): Record<string, string | number | boolean | null | undefined> {
    return {
      alliance: query.alliance,
      minHonor: query.minHonor,
      maxHonor: query.maxHonor,
      minMight: query.minMight,
      maxMight: query.maxMight,
      minAllianceMight: query.minAllianceMight,
      maxAllianceMight: query.maxAllianceMight,
      minMightAllTime: query.minMightAllTime,
      maxMightAllTime: query.maxMightAllTime,
      minLoot: query.minLoot,
      maxLoot: query.maxLoot,
      minLevel: query.minLevel ? query.minLevel.join('/') : undefined,
      maxLevel: query.maxLevel ? query.maxLevel.join('/') : undefined,
      minFame: query.minFame,
      maxFame: query.maxFame,
      castleCountMin: query.castleCountMin,
      castleCountMax: query.castleCountMax,
      stormyIslandsFilter: query.stormyIslandsFilter,
      allianceFilter: query.allianceFilter,
      protectionFilter: query.protectionFilter,
      banFilter: query.banFilter,
      inactiveFilter: query.inactiveFilter,
      ruinFilter: query.ruinFilter,
      kingdomFilter: Array.isArray(query.kingdomFilter) ? query.kingdomFilter.join('-') : undefined,
      leftAllianceDays: query.leftAllianceDays,
      switchedAllianceDays: query.switchedAllianceDays,
      playerNameForDistance: query.playerNameForDistance,
      allianceRankFilter: Array.isArray(query.allianceRankFilter) ? query.allianceRankFilter.join('-') : undefined,
    };
  }

  private static async countPlayers(request: express.Request, countQuery: string, values: any[]): Promise<number> {
    return new Promise((resolve, reject) => {
      (request['pg_pool'] as pg.Pool).query(countQuery, values, (error, results) => {
        if (error) {
          ApiHelper.logError(error, 'getPlayers_countQuery', request);
          reject(new Error(RouteErrorMessagesEnum.GenericInternalServerError));
        } else {
          resolve(results.rows[0]['player_count']);
        }
      });
    });
  }

  private static buildPlayerOrdering(
    orderBy: string,
    orderType: string,
    playerNameForDistance: string | undefined,
  ): string | null {
    // Always ends on player_id so the paging order is total
    if (orderBy === 'distance') {
      if (!playerNameForDistance) return null;
      return `ORDER BY calculated_distance ${orderType}, player_id ASC`;
    }
    const legendaryTiebreak = orderBy === 'level' ? `, legendary_level ${orderType}` : '';
    return `ORDER BY ${orderBy} ${orderType}${legendaryTiebreak}, player_id ASC`;
  }

  private static async locateDistanceOrigin(
    request: express.Request,
    playerName: string,
  ): Promise<{ x: number | null; y: number | null } | null> {
    const playerQuery = `SELECT castles FROM players WHERE LOWER(name) = $1 LIMIT 1`;
    const playerResults: any[] = await new Promise((resolve, reject) => {
      (request['pg_pool'] as pg.Pool).query(playerQuery, [playerName], (error, results) => {
        if (error) {
          ApiHelper.logError(error, 'getPlayer_castles_query', request);
          reject(new Error(RouteErrorMessagesEnum.GenericInternalServerError));
        } else {
          resolve(results.rows);
        }
      });
    });
    if (playerResults.length === 0) return null;
    const castles = playerResults[0].castles ?? [];
    const mainCastle = castles.filter((kid: any) => kid[2] === 1);
    if (mainCastle.length === 0) return { x: null, y: null };
    return { x: mainCastle[0][0], y: mainCastle[0][1] };
  }
}
