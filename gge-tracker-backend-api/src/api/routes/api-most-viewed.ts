import * as express from 'express';
import * as pg from 'pg';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { PopularProfile, ProfilePopularity } from '../services/profile-popularity';

interface ViewedPlayerRow {
  player_id: string;
  alliance_id: string | null;
  [column: string]: unknown;
}

export abstract class ApiMostViewed implements ApiHelper {
  private static readonly LIST_SIZE = 12;

  public static async getMostViewedPlayers(request: express.Request, response: express.Response): Promise<void> {
    try {
      const server = String(request['language']);
      const code = String(request['code']);
      const popularity = await ProfilePopularity.ofServer(code);
      if (!popularity) {
        response
          .status(ApiHelper.HTTP_SERVICE_UNAVAILABLE)
          .send({ error: RouteErrorMessagesEnum.MostViewedUnavailable });
        return;
      }
      const fillVersion = await ApiHelper.getCacheVersion(ApiHelper.redisClient, server);
      const key = `most-viewed:players:${server}:${fillVersion}:${popularity.day}`;
      const cached = await ApiHelper.redisClient.get(key);
      if (cached) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cached));
        return;
      }
      const players = await ApiMostViewed.readPlayers(request['pg_pool'] as pg.Pool, code, popularity.profiles);
      const body = { window_days: ProfilePopularity.WINDOW_DAYS, updated_on: popularity.day, players };
      void ApiHelper.updateCache(key, body);
      response.status(ApiHelper.HTTP_OK).send(body);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getMostViewedPlayers', request);
    }
  }

  private static async readPlayers(pool: pg.Pool, code: string, profiles: PopularProfile[]): Promise<object[]> {
    if (profiles.length < ApiMostViewed.LIST_SIZE) return [];
    const { rows } = await pool.query<ViewedPlayerRow>(
      `SELECT P.id AS player_id, P.name AS player_name, A.id AS alliance_id, A.name AS alliance_name,
          P.alliance_rank, P.might_current, P.might_all_time, P.loot_current, P.loot_all_time,
          P.current_fame, P.highest_fame, P.honor, P.max_honor, P.peace_disabled_at,
          P.level, P.legendary_level, P.updated_at
        FROM players P LEFT JOIN alliances A ON A.id = P.alliance_id
        WHERE P.id = ANY($1::bigint[]) AND P.might_current > 0`,
      [profiles.map((profile) => ApiHelper.removeCountryCode(profile.playerId))],
    );
    const playersById = new Map(rows.map((row) => [ApiHelper.addCountryCode(row.player_id, code), row]));
    const players = profiles
      .filter((profile) => playersById.has(profile.playerId))
      .slice(0, ApiMostViewed.LIST_SIZE)
      .map((profile) => {
        const row = playersById.get(profile.playerId) as ViewedPlayerRow;
        return {
          ...row,
          player_id: profile.playerId,
          alliance_id: ApiHelper.addCountryCode(row.alliance_id as string, code),
        };
      });
    return players.length === ApiMostViewed.LIST_SIZE ? players : [];
  }
}
