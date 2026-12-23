import * as express from 'express';
import * as pg from 'pg';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { CacheKeyBuilder } from '../helper/cache/cache-key-builder';

/**
 * Provides API endpoints for retrieving dungeon data with various filters and sorting options
 */
export abstract class ApiDungeons implements ApiHelper {
  private static readonly LIVE_CACHE_TTL_SECONDS = 30;
  private static readonly PLAYER_COOLDOWN_EXPRESSION = `GREATEST(D.global_available_at, DPC.available_at)`;
  private static readonly PLAYER_COOLDOWN_JOIN_CONDITION = `
    ON D.kid = DPC.kid
    AND D.position_x = DPC.position_x
    AND D.position_y = DPC.position_y`;
  private static readonly WITHOUT_PLAYER_COOLDOWN = {
    cteSql: '',
    joinSql: '',
    cooldownExpr: `D.global_available_at`,
  };
  private static readonly SCAN_CACHE_TTL_SECONDS = 900;
  private static readonly META_CACHE_TTL_SECONDS = 60;
  private static readonly ATTACK_HISTORY_CACHE_TTL_SECONDS = 300;
  private static readonly DEFAULT_PAGE_SIZE = 15;
  private static readonly MAX_PAGE_SIZE = 4000;
  private static readonly DEFAULT_PLAYER_HISTORY_DAYS = 30;

  /**
   * Handles the retrieval of dungeon data with various filters, sorting, and pagination options
   *
   * This endpoint supports filtering dungeons by server, player, cooldown status, position, and other criteria
   * It also supports sorting by distance to a given player's castle and paginating the results
   *
   * @param request - Express request object, expected to contain query parameters for filtering and sorting:
   *   - `page`: (string) The page number for pagination (required, must be a positive integer)
   *   - `filterByKid`: (string) JSON array of filters types by kingdom ID to filter by (default: "[2]")
   *   - `filterByAttackCooldown`: (string) Filter by attack cooldown status ("1", "2", or "3")
   *   - `filterByPlayerName`: (string) Filter dungeons by player name (max 60 chars)
   *   - `positionX`, `positionY`: (string) Coordinates to sort dungeons by proximity
   *   - `nearPlayerName`: (string) Player name to sort dungeons by proximity to their castle
   *   - `size`: (string) Number of results per page (default: 15, max: 4000)
   * @param response - Express response object used to send the result or error
   * @returns A promise that resolves when the response is sent
   */
  public static async getDungeons(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Parse and validate input parameters
       * --------------------------------- */
      const page = ApiHelper.validatePageNumber(request.query.page);
      const filterByKid = ApiHelper.getParsedString(request.query.filterByKid, '[2]');
      if (!this.validateRequest(request, response, filterByKid)) return;

      const parameters_ = this.constructDungeonsInitialParameters(filterByKid, request);
      let { filtersKids } = parameters_;
      const { sortByPositionX, sortByPositionY, filterByAttackCooldown, filterByPlayerName, nearPlayerName, size } =
        parameters_;

      if (!this.validateDungeonQueryParams(response, filtersKids, filterByAttackCooldown, filterByPlayerName, size))
        return;

      /* ---------------------------------
       * Cache validation
       * --------------------------------- */
      const cacheKey = this.buildCacheKey(request, 'list', await this.scanVersion(request));
      if (await this.serveCached(response, cacheKey)) return;

      /* ---------------------------------
       * Resolve nearPlayerName to castle
       * sort coordinates and filter kids
       * --------------------------------- */
      let customParameterValues: number[] = [];
      if (nearPlayerName) {
        const sortResult = await this.resolveNearPlayerSortPosition(request, response, nearPlayerName, filtersKids);
        if (sortResult === null) return;
        ({ filtersKids, customParameterValues } = sortResult);
      }
      if (filtersKids.length === 0) {
        response.status(ApiHelper.HTTP_OK).send(this.defaultResponseContent([], 1, 1, 0, 0));
        return;
      }

      /* ---------------------------------
       * Validate sort coordinates
       * --------------------------------- */
      const isSorted = Boolean(nearPlayerName) || this.resolveSortState(response, sortByPositionX, sortByPositionY);
      if (isSorted === null) return;

      const viewPerPage = this.resolvePageSize(size);

      /* ---------------------------------
       * Resolve filterByPlayerName to a
       * player ID for personalised cooldown
       * --------------------------------- */
      const { playerId, notFound: playerNotFound } = filterByPlayerName
        ? await this.resolvePlayerIdByName(request['pg_pool'] as pg.Pool, filterByPlayerName, request)
        : { playerId: null, notFound: false };

      /* ---------------------------------
       * Count matching dungeons for pagination
       * --------------------------------- */
      const dungeonsCount = await this.countDungeons(
        request['pg_pool'] as pg.Pool,
        filtersKids,
        playerId,
        playerNotFound,
        filterByAttackCooldown,
        request,
      );
      const totalPages = Math.ceil(dungeonsCount / viewPerPage);
      if (page > totalPages) {
        response.status(ApiHelper.HTTP_OK).send(this.defaultResponseContent([], page, totalPages, dungeonsCount, 0));
        return;
      }

      /* ---------------------------------
       * Fetch the dungeons page
       * --------------------------------- */
      const { query, parameters } = this.buildDungeonsMainQuery({
        filtersKids,
        playerId,
        isSorted,
        nearPlayerName,
        sortByPositionX,
        sortByPositionY,
        customParameterValues,
        filterByAttackCooldown,
        viewPerPage,
        page,
      });
      const dungeonRows = await this.executePgQuery(
        request['pg_pool'] as pg.Pool,
        query,
        parameters,
        'getDungeons_mainQuery',
        request,
      );

      /* ---------------------------------
       * Map rows to response shape
       * --------------------------------- */
      const dungeons = this.mapDungeonRows(dungeonRows, request['code']);
      const responseContent = this.defaultResponseContent(dungeons, page, totalPages, dungeonsCount, dungeons.length);
      const listTtl = this.isClockDependentView(filterByAttackCooldown)
        ? this.LIVE_CACHE_TTL_SECONDS
        : this.SCAN_CACHE_TTL_SECONDS;
      void ApiHelper.updateCache(cacheKey, responseContent, listTtl);
      response.status(ApiHelper.HTTP_OK).send(responseContent);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getDungeons', request);
    }
  }

  /**
   * Returns when the dungeons of the current server were last scanned
   */
  public static async getDungeonsMeta(request: express.Request, response: express.Response): Promise<void> {
    try {
      if (!this.validateRequest(request, response)) return;

      const cacheKey = this.buildCacheKey(request, 'meta', await this.scanVersion(request));
      if (await this.serveCached(response, cacheKey)) return;

      const rows = await this.executePgQuery(
        request['pg_pool'] as pg.Pool,
        `SELECT updated_at FROM parameters WHERE identifier = 'dungeons_scan' LIMIT 1`,
        [],
        'getDungeonsMeta',
        request,
      );
      const responseContent = { last_scan_at: rows.length === 0 ? null : rows[0].updated_at };
      void ApiHelper.updateCache(cacheKey, responseContent, this.META_CACHE_TTL_SECONDS);
      response.status(ApiHelper.HTTP_OK).send(responseContent);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getDungeonsMeta', request);
    }
  }

  /**
   * Returns every player who attacked a dungeon of the current server in the last days, latest attack first
   */
  public static async getDungeonAttackers(request: express.Request, response: express.Response): Promise<void> {
    try {
      if (!this.validateRequest(request, response)) return;
      const lastDays = this.parseLastDays(request.query.lastDays);
      if (lastDays === null) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidLastDaysParameter });
        return;
      }

      const cacheKey = `${request['language']}:dungeons:attackers:lastDays:${lastDays}`;
      if (await this.serveCached(response, cacheKey)) return;

      const rows = await this.executePgQuery(
        request['pg_pool'] as pg.Pool,
        `
          WITH attackers AS (
            SELECT
              player_id,
              COUNT(*)::int AS attack_count,
              LEAST(COUNT(DISTINCT attacked_at::date), $1::int)::int AS active_days,
              MAX(attacked_at) AS last_attack_at
            FROM dungeons_history
            WHERE attacked_at >= NOW() - make_interval(days => $1)
            GROUP BY player_id
          )
          SELECT
            P.id,
            P.name,
            P.level,
            P.legendary_level,
            P.might_current,
            AL.name AS alliance_name,
            A.attack_count,
            A.active_days,
            A.last_attack_at
          FROM attackers A
          JOIN players P ON P.id = A.player_id
          LEFT JOIN alliances AL ON AL.id = P.alliance_id
          ORDER BY A.last_attack_at DESC, P.id ASC
        `,
        [lastDays],
        'getDungeonAttackers',
        request,
      );
      const attackers = rows.map((row) => ({
        player_id: ApiHelper.addCountryCode(row.id, request['code']),
        player_name: row.name,
        player_level: row.level,
        player_legendary_level: row.legendary_level,
        player_might: row.might_current,
        alliance_name: row.alliance_name,
        attack_count: row.attack_count,
        active_days: row.active_days,
        last_attack_at: row.last_attack_at,
      }));
      void ApiHelper.updateCache(cacheKey, { attackers }, this.ATTACK_HISTORY_CACHE_TTL_SECONDS);
      response.status(ApiHelper.HTTP_OK).send({ attackers });
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getDungeonAttackers', request);
    }
  }

  public static async getDungeonsByPlayer(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate parameters
       * --------------------------------- */
      const playerId = ApiHelper.verifyIdWithCountryCode(String(request.params.playerId));
      const lastDays = this.parseLastDays(request.query.lastDays);
      if (!playerId) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
        return;
      } else if (lastDays === null) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidLastDaysParameter });
        return;
      }

      /* ---------------------------------
       * Cache validation
       * --------------------------------- */
      const cacheKey = `dungeons:player:${playerId}:lastDays:${lastDays}`;
      const cachedData = await ApiHelper.redisClient.get(cacheKey);
      if (cachedData) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cachedData));
        return;
      }

      /* ---------------------------------
       * Build and execute query
       * --------------------------------- */
      const pool = ApiHelper.ggeTrackerManager.getPgSqlPoolFromRequestId(playerId);
      const code = ApiHelper.getCountryCode(String(playerId));
      if (!pool || !code) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerId });
        return;
      }
      const query = `
        SELECT
          DH.kid,
          DH.position_x,
          DH.position_y,
          DH.attacked_at
        FROM dungeons_history DH
        WHERE DH.player_id = $1
          AND DH.attacked_at >= NOW() - INTERVAL '${lastDays} days'
        ORDER BY DH.attacked_at DESC
      `;

      const dungeonRows = await this.executePgQuery(
        pool,
        query,
        [ApiHelper.removeCountryCode(playerId)],
        'getDungeonsByPlayer',
        request,
      );

      const dungeons = dungeonRows.map((result: any) => ({
        kid: result.kid,
        position_x: result.position_x,
        position_y: result.position_y,
        attacked_at: result.attacked_at,
      }));
      await ApiHelper.updateCache(cacheKey, { dungeons }, this.ATTACK_HISTORY_CACHE_TTL_SECONDS);
      response.status(ApiHelper.HTTP_OK).send({ dungeons });
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getDungeonsByPlayer', request);
    }
  }

  private static parseLastDays(value: unknown): number | null {
    if (value === undefined) return this.DEFAULT_PLAYER_HISTORY_DAYS;
    const text = String(value).trim();
    if (!/^\d+$/.test(text)) return null;
    const days = Number(text);
    return days >= 1 && days <= 365 ? days : null;
  }

  /**
   * Validates inline constraints on dungeon query parameters after initial parsing
   * Sends the appropriate error response and returns false on the first failing check
   */
  private static validateDungeonQueryParams(
    response: express.Response,
    filtersKids: number[],
    filterByAttackCooldown: string | null,
    filterByPlayerName: string | null,
    size: string | null,
  ): boolean {
    for (const kid of filtersKids) {
      if (Number(kid) < 0 || Number(kid) > 9) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidKingdomId });
        return false;
      }
    }
    if (filtersKids.length === 0) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send(this.defaultResponseContent([], 1, 1, 0, 0));
      return false;
    }
    if ((filterByAttackCooldown && Number(filterByAttackCooldown) < 0) || Number(filterByAttackCooldown) > 99_999_999) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidAttackCooldown });
      return false;
    }
    if (filterByPlayerName && ApiHelper.isInvalidInput(ApiHelper.validateSearchAndSanitize(filterByPlayerName))) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerName });
      return false;
    }
    if (size !== null && size.length > 30) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidInput });
      return false;
    }
    return true;
  }

  /**
   * Looks up the realm castles of a given player name, one per kingdom
   * Narrows `filtersKids` to the kingdoms where the player has a realm castle:
   * each dungeon is then sorted by its distance to the castle of its own kingdom
   *
   * Returns `null` and sends an error response if the player is not found or has no castles
   */
  private static async resolveNearPlayerSortPosition(
    request: express.Request,
    response: express.Response,
    nearPlayerName: string,
    filtersKids: number[],
  ): Promise<{
    filtersKids: number[];
    customParameterValues: number[];
  } | null> {
    if (nearPlayerName.length > 60) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerName });
      return null;
    }

    const playerRows = await this.executePgQuery(
      request['pg_pool'] as pg.Pool,
      `SELECT castles_realm FROM players WHERE LOWER(name) = $1 LIMIT 1`,
      [nearPlayerName.trim().toLowerCase()],
      'getDungeons_nearPlayerName',
      request,
    );

    if (playerRows.length === 0) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerName });
      return null;
    }

    const target: { castles_realm: number[][] } = playerRows[0];
    if (!target.castles_realm || target.castles_realm.length === 0) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.PlayerNotFound });
      return null;
    }

    const sortJsonPositionKid1 = target.castles_realm.find((c) => c[3] === 12 && c[0] === 1);
    const sortJsonPositionKid2 = target.castles_realm.find((c) => c[3] === 12 && c[0] === 2);
    const sortJsonPositionKid3 = target.castles_realm.find((c) => c[3] === 12 && c[0] === 3);

    const sortPositionKid1 =
      sortJsonPositionKid1?.length === 4 ? [sortJsonPositionKid1[1], sortJsonPositionKid1[2]] : null;
    const sortPositionKid2 =
      sortJsonPositionKid2?.length === 4 ? [sortJsonPositionKid2[1], sortJsonPositionKid2[2]] : null;
    const sortPositionKid3 =
      sortJsonPositionKid3?.length === 4 ? [sortJsonPositionKid3[1], sortJsonPositionKid3[2]] : null;

    const resolvedKids = filtersKids.filter((kid) =>
      target.castles_realm.some((castle) => castle[0] === kid && castle[3] === 12),
    );

    // Parameters for distance calculation across the three possible kingdoms (kid 1, 2, 3)
    const s1 = sortPositionKid1 ?? [0, 0];
    const s2 = sortPositionKid2 ?? [0, 0];
    const s3 = sortPositionKid3 ?? [0, 0];

    return {
      filtersKids: resolvedKids,
      customParameterValues: [s1[0], s1[0], s1[1], s2[0], s2[0], s2[1], s3[0], s3[0], s3[1]],
    };
  }

  /**
   * Validates sort coordinates and determines whether results should be distance-sorted
   *
   * @returns `true` if sorting is active, `false` if no sort coordinates were provided,
   *          or `null` if the coordinates are invalid (error response already sent)
   */
  private static resolveSortState(
    response: express.Response,
    sortByPositionX: string | null,
    sortByPositionY: string | null,
  ): boolean | null {
    if (sortByPositionX === null && sortByPositionY === null) return false;
    if (
      Number.isNaN(Number.parseInt(sortByPositionX)) ||
      Number.isNaN(Number.parseInt(sortByPositionY)) ||
      Number.parseInt(sortByPositionX) < 0 ||
      Number.parseInt(sortByPositionY) < 0 ||
      Number.parseInt(sortByPositionX) > 1286 ||
      Number.parseInt(sortByPositionY) > 1286
    ) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPosition });
      return null;
    }
    return true;
  }

  /**
   * Looks up a player's numeric ID by name
   * The ID is used to personalise the effective cooldown expression via `dungeon_player_cooldowns`,
   * not to filter dungeons by owner
   */
  private static async resolvePlayerIdByName(
    pool: pg.Pool,
    playerName: string,
    request: express.Request,
  ): Promise<{ playerId: number | null; notFound: boolean }> {
    const rows = await this.executePgQuery(
      pool,
      `SELECT id FROM players WHERE LOWER(name) = LOWER($1) LIMIT 1`,
      [playerName.trim()],
      'getDungeons_resolvePlayerByName',
      request,
    );
    if (rows.length === 0) return { playerId: null, notFound: true };
    return { playerId: rows[0].id, notFound: false };
  }

  /**
   * Builds the WHERE conditions for the attack cooldown filter
   *
   * filterByAttackCooldown values:
   *   1 = dungeons attackable now (cooldown expired)
   *   2 = attackable within the next 5 minutes
   *   3 = attackable within the next 60 minutes
   */
  private static buildCooldownConditions(cooldownExpression: string, filterByAttackCooldown: string | null): string[] {
    if (!filterByAttackCooldown) return [];
    switch (filterByAttackCooldown) {
      case '1': {
        return [`(${cooldownExpression} <= NOW())`];
      }
      case '2': {
        return [`(${cooldownExpression} > NOW())`, `EXTRACT(EPOCH FROM (${cooldownExpression} - NOW())) <= 300`];
      }
      case '3': {
        return [`(${cooldownExpression} > NOW())`, `EXTRACT(EPOCH FROM (${cooldownExpression} - NOW())) <= 3600`];
      }
      default: {
        return [];
      }
    }
  }

  private static buildPlayerCooldownJoin(
    playerId: number | null,
    parameter: (value: any) => string,
  ): { cteSql: string; joinSql: string; cooldownExpr: string } {
    if (playerId === null) return this.WITHOUT_PLAYER_COOLDOWN;

    return {
      cteSql: '',
      joinSql: `
        LEFT JOIN dungeon_player_cooldowns DPC
          ${this.PLAYER_COOLDOWN_JOIN_CONDITION}
          AND DPC.player_id = ${parameter(playerId)}
      `,
      cooldownExpr: this.PLAYER_COOLDOWN_EXPRESSION,
    };
  }

  private static buildPlayerCooldownCte(
    playerId: number | null,
    parameter: (value: any) => string,
  ): { cteSql: string; joinSql: string; cooldownExpr: string } {
    if (playerId === null) return this.WITHOUT_PLAYER_COOLDOWN;

    return {
      cteSql: `DPC AS MATERIALIZED (
        SELECT kid, position_x, position_y, available_at
        FROM dungeon_player_cooldowns
        WHERE player_id = ${parameter(playerId)}
      )`,
      joinSql: `LEFT JOIN DPC ${this.PLAYER_COOLDOWN_JOIN_CONDITION}`,
      cooldownExpr: this.PLAYER_COOLDOWN_EXPRESSION,
    };
  }

  /**
   * Builds and executes the COUNT query used for pagination
   * When `playerNotFound` is true, forces an empty result
   */
  private static async countDungeons(
    pool: pg.Pool,
    filtersKids: number[],
    playerId: number | null,
    playerNotFound: boolean,
    filterByAttackCooldown: string | null,
    request: express.Request,
  ): Promise<number> {
    const parameters: any[] = [];
    const parameter = (v: any): string => {
      parameters.push(v);
      return `$${parameters.length}`;
    };

    const { cteSql, joinSql, cooldownExpr } = this.buildPlayerCooldownJoin(playerId, parameter);

    const conditions: string[] = [`D.kid IN (${filtersKids.map((k) => parameter(k)).join(', ')})`];
    if (playerNotFound) {
      // Player name was provided but not found: force empty result
      conditions.push('1 = 0');
    }
    conditions.push(...this.buildCooldownConditions(cooldownExpr, filterByAttackCooldown));

    const query = `
      ${cteSql ? `WITH ${cteSql}` : ''}
      SELECT COUNT(*) AS dungeons_count
      FROM dungeons D${joinSql}
      WHERE ${conditions.join(' AND ')}
    `;

    const rows = await this.executePgQuery(pool, query, parameters, 'getDungeons_countQuery', request);
    return Number.parseInt(rows[0]['dungeons_count'], 10);
  }

  /**
   * Builds the main SELECT query for fetching a page of dungeons
   *
   * Distance params must be declared first in the parameter list because they appear
   * in SELECT, which determines the $N offset for all subsequent params
   */
  private static buildDungeonsMainQuery(options: {
    filtersKids: number[];
    playerId: number | null;
    isSorted: boolean;
    nearPlayerName: string | null;
    sortByPositionX: string | null;
    sortByPositionY: string | null;
    customParameterValues: number[];
    filterByAttackCooldown: string | null;
    viewPerPage: number;
    page: number;
  }): { query: string; parameters: any[] } {
    const {
      filtersKids,
      playerId,
      isSorted,
      nearPlayerName,
      sortByPositionX,
      sortByPositionY,
      customParameterValues,
      filterByAttackCooldown,
      viewPerPage,
      page,
    } = options;

    const parameters: any[] = [];
    const parameter = (v: any): string => {
      parameters.push(v);
      return `$${parameters.length}`;
    };

    /* ---------------------------------
     * Player-specific cooldown
     * --------------------------------- */
    const { cteSql, joinSql, cooldownExpr } = this.buildPlayerCooldownCte(playerId, parameter);

    /* ---------------------------------
     * Distance SELECT expression
     * --------------------------------- */
    let distanceSelectSql = '';
    if (isSorted) {
      if (nearPlayerName) {
        const startIndex = parameters.length + 1;
        const { sql } = this.getCalculatedDistanceSql(startIndex);
        distanceSelectSql = `, ${sql}`;
        customParameterValues.forEach((v) => parameters.push(v));
      } else {
        const px = Number.parseInt(sortByPositionX);
        const py = Number.parseInt(sortByPositionY);
        const p1 = parameter(px);
        const p2 = parameter(px);
        const p3 = parameter(py);
        distanceSelectSql = `, (
          POWER(LEAST(ABS(D.position_x::int - ${p1}), 1287 - ABS(D.position_x::int - ${p2})), 2) +
          POWER(ABS(D.position_y::int - ${p3}), 2)
        ) AS calculated_distance`;
      }
    }

    const conditions: string[] = [
      `D.kid IN (${filtersKids.map((k) => parameter(k)).join(', ')})`,
      ...this.buildCooldownConditions(cooldownExpr, filterByAttackCooldown),
    ];

    // Default: attackable now first, then by shortest remaining cooldown
    // The primary key breaks ties so paging is total: without it a tied row can be on two pages
    const pageOrdering = isSorted
      ? `calculated_distance ASC, D.kid ASC, D.position_x ASC, D.position_y ASC`
      : `${cooldownExpr} <= NOW() DESC, ${cooldownExpr} ASC, D.kid ASC, D.position_x ASC, D.position_y ASC`;
    const rowOrdering = isSorted
      ? `page.calculated_distance ASC, page.kid ASC, page.position_x ASC, page.position_y ASC`
      : `page.effective_cooldown_until <= NOW() DESC, page.effective_cooldown_until ASC, page.kid ASC, page.position_x ASC, page.position_y ASC`;

    const pageCte = `page AS (
        SELECT
          D.kid,
          D.position_x,
          D.position_y,
          D.global_available_at,
          D.attack_count,
          D.last_attack_at,
          D.previous_attack_at,
          D.last_attacker_id,
          ${cooldownExpr} AS effective_cooldown_until
          ${distanceSelectSql}
        FROM dungeons D
        ${joinSql}
        WHERE ${conditions.join(' AND ')}
        ORDER BY ${pageOrdering}
        LIMIT ${parameter(viewPerPage)} OFFSET ${parameter((page - 1) * viewPerPage)}
      )`;

    const query = `
      WITH ${[cteSql, pageCte].filter(Boolean).join(',\n')}
      SELECT
        page.kid,
        page.position_x,
        page.position_y,
        page.global_available_at,
        page.last_attack_at AS last_attack,
        NULLIF(page.attack_count, 0)::bigint AS total_attack_count,
        page.last_attacker_id AS player_id,
        EXTRACT(EPOCH FROM (page.last_attack_at - page.previous_attack_at)) AS seconds_between_last_two_attacks,
        P.id,
        P.name,
        P.might_current AS player_might,
        P.level AS player_level,
        P.legendary_level AS player_legendary_level,
        page.effective_cooldown_until
        ${isSorted ? ', page.calculated_distance' : ''}
      FROM page
      LEFT JOIN players P
      ON P.id = page.last_attacker_id
      ORDER BY ${rowOrdering}
    `;
    return { query, parameters };
  }

  private static executePgQuery(
    pool: pg.Pool,
    query: string,
    parameters: any[],
    context: string,
    request: express.Request,
  ): Promise<any[]> {
    return new Promise((resolve, reject) => {
      pool.query(query, parameters, (error, results) => {
        if (error) {
          ApiHelper.logError(error, context, request);
          reject(new Error(RouteErrorMessagesEnum.GenericInternalServerError));
        } else {
          resolve(results.rows);
        }
      });
    });
  }

  private static mapDungeonRows(rows: any[], code: string): any[] {
    return rows.map((result) => ({
      kid: result.kid,
      position_x: result.position_x,
      position_y: result.position_y,
      player_id: result.player_id ? ApiHelper.addCountryCode(result.player_id, code) : null,
      player_name: result.name,
      player_might: result.player_might,
      player_level: result.player_level,
      player_legendary_level: result.player_legendary_level,
      total_attack_count: result.total_attack_count,
      available_duration_seconds: this.calculateAvailableDuration(result.seconds_between_last_two_attacks),
      global_available_at: result.global_available_at,
      effective_cooldown_until: result.effective_cooldown_until,
      last_attack: result.last_attack,
      distance:
        result.calculated_distance === undefined
          ? null
          : Number.parseFloat(Math.sqrt(result.calculated_distance).toFixed(1)),
    }));
  }

  private static resolvePageSize(size: string | null): number {
    if (size === null) return this.DEFAULT_PAGE_SIZE;
    const requested = Number.parseInt(size);
    if (requested === 0) return this.MAX_PAGE_SIZE;
    return Math.min(Math.max(requested || this.DEFAULT_PAGE_SIZE, 1), this.MAX_PAGE_SIZE);
  }

  private static calculateAvailableDuration(secondsBetweenAttacks: number | null): number {
    if (secondsBetweenAttacks === null) return 0;
    const cooldown = 24 * 3600;
    const availableIn = secondsBetweenAttacks - cooldown;
    return Math.round(Math.max(availableIn, 0));
  }

  /**
   * Validates the incoming request for dungeon-related operations, ensuring that
   * the specified server is authorized and that any provided filters are correctly formatted
   *
   * @param request - The Express request object containing the language information
   * @param response - The Express response object used to send error responses
   * @param filterByKid - Optional string parameter that should contain a JSON array of kingdom IDs
   * @returns `true` if the request is valid, `false` otherwise. When `false`, an error response is sent automatically
   */
  private static validateRequest(request: express.Request, response: express.Response, filterByKid?: string): boolean {
    try {
      if (!ApiHelper.ggeTrackerManager.hasFeature(request['language'], 'fortress')) {
        const authorizedServers = ApiHelper.ggeTrackerManager.getFeatureServerNames('fortress');
        response
          .status(ApiHelper.HTTP_BAD_REQUEST)
          .send({ error: 'Invalid server. Currently, only ' + authorizedServers.join(', ') + ' are supported.' });
        return false;
      }
      if (filterByKid && !Array.isArray(JSON.parse(filterByKid))) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: 'Invalid kid' });
        return false;
      }
      return true;
    } catch {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: 'Invalid parameters' });
      return false;
    }
  }

  /**
   * Creates a standardized response object containing dungeons data and pagination information
   *
   * @param dungeons - Array of dungeon objects to include in the response. Defaults to empty array if falsy
   * @param currentPage - The current page number in the pagination. Defaults to 1 if falsy
   * @param totalPages - The total number of pages available. Defaults to 1 if falsy
   * @param totalItemsCount - The total count of items across all pages. Defaults to 0 if falsy
   * @param currentItemsCount - The count of items in the current page. Defaults to 0 if falsy
   * @returns An object containing the dungeons array and pagination metadata with current page, total pages, and item counts
   */
  private static defaultResponseContent(
    dungeons: any[],
    currentPage: number,
    totalPages: number,
    totalItemsCount: number,
    currentItemsCount: number,
  ): {
    dungeons: any[];
    pagination: {
      current_page: number;
      total_pages: number;
      current_items_count: number;
      total_items_count: number;
    };
  } {
    return {
      dungeons: dungeons || [],
      pagination: {
        current_page: currentPage || 1,
        total_pages: totalPages || 1,
        current_items_count: currentItemsCount || 0,
        total_items_count: totalItemsCount || 0,
      },
    };
  }

  /**
   * Get the SQL expression for the squared distance between a dungeon and the player's realm castle
   * of the same kingdom, the x axis wrapping around the 1287 wide map
   * Dungeons of a kingdom where the player has no castle are filtered out before this is used
   *
   * @returns The SQL query string
   */
  private static getCalculatedDistanceSql(startIndex: number): { sql: string; paramCount: number } {
    const index = startIndex;
    const sql = `
      CASE D.kid
        WHEN 1 THEN
          POWER(LEAST(ABS(D.position_x::int - $${index}),     1287 - ABS(D.position_x::int - $${index + 1})), 2) +
          POWER(ABS(D.position_y::int - $${index + 2}), 2)
        WHEN 2 THEN
          POWER(LEAST(ABS(D.position_x::int - $${index + 3}), 1287 - ABS(D.position_x::int - $${index + 4})), 2) +
          POWER(ABS(D.position_y::int - $${index + 5}), 2)
        WHEN 3 THEN
          POWER(LEAST(ABS(D.position_x::int - $${index + 6}), 1287 - ABS(D.position_x::int - $${index + 7})), 2) +
          POWER(ABS(D.position_y::int - $${index + 8}), 2)
      END AS calculated_distance
    `;
    return { sql, paramCount: 9 };
  }

  /**
   * Constructs and parses the initial parameters for dungeon filtering and sorting from the request
   *
   * @param filterByKid - A JSON string representing an array of filter Kingdom IDs (kids)
   * @param request - The Express request object containing query parameters for filtering and sorting
   * @returns An object containing:
   * - `filtersKids`: Array of filter Kingdom IDs parsed from `filterByKid`
   * - `filterByAttackCooldown`: The attack cooldown filter value from the query, or `null`
   * - `filterByPlayerName`: The player name filter value from the query, or `null`
   * - `sortByPositionX`: The X position sort value from the query, or `null`
   * - `sortByPositionY`: The Y position sort value from the query, or `null`
   * - `nearPlayerName`: The nearby player name filter value from the query, or `null`
   * - `sizeValue`: The numeric value of the `size` query parameter
   * - `size`: The string representation of `sizeValue` if valid, otherwise `null`
   */
  private static constructDungeonsInitialParameters(
    filterByKid: string,
    request: express.Request,
  ): {
    filtersKids: any[];
    filterByAttackCooldown: string | null;
    filterByPlayerName: string | null;
    sortByPositionX: string | null;
    sortByPositionY: string | null;
    nearPlayerName: string | null;
    sizeValue: number;
    size: string | null;
  } {
    const filtersKids = JSON.parse(filterByKid);
    for (let index = 0; index < filtersKids.length; index++) {
      const kid = Number(filtersKids[index]);
      if (Number.isNaN(kid) || kid < 0 || kid > 9) {
        filtersKids.splice(index, 1);
        index--;
      } else {
        filtersKids[index] = kid;
      }
    }
    const filterByAttackCooldown = request.query.filterByAttackCooldown
      ? String(request.query.filterByAttackCooldown)
      : null;
    const filterByPlayerName = ApiHelper.getParsedString(request.query.filterByPlayerName, null);
    const sortByPositionX = ApiHelper.getParsedString(request.query.positionX, null);
    const sortByPositionY = ApiHelper.getParsedString(request.query.positionY, null);
    const nearPlayerName = ApiHelper.getParsedString(request.query.nearPlayerName, null);
    const sizeValue = request.query.size === '' ? Number.NaN : Number(request.query.size);
    const size = !Number.isNaN(sizeValue) && sizeValue >= 0 ? String(sizeValue) : null;
    return {
      filtersKids,
      filterByAttackCooldown,
      filterByPlayerName,
      sortByPositionX,
      sortByPositionY,
      nearPlayerName,
      sizeValue,
      size,
    };
  }

  private static async scanVersion(request: express.Request): Promise<string> {
    return (await ApiHelper.redisClient.get(`dungeon-version:${request['language']}`).catch(() => null)) ?? '0';
  }

  private static buildCacheKey(request: express.Request, route: string, version: string): string {
    return new CacheKeyBuilder(request['language'])
      .with(version)
      .with('dungeons')
      .with(route)
      .withQuery(request.query)
      .build();
  }

  private static isClockDependentView(filterByAttackCooldown: string | null): boolean {
    return this.buildCooldownConditions('NOW()', filterByAttackCooldown).length > 0;
  }

  private static async serveCached(response: express.Response, cacheKey: string): Promise<boolean> {
    const cached = await ApiHelper.redisClient.get(cacheKey).catch(() => null);
    if (!cached) return false;
    response.status(ApiHelper.HTTP_OK).send(JSON.parse(cached));
    return true;
  }
}
