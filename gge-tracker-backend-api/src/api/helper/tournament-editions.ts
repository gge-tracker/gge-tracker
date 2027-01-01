import { GgeTrackerServersEnum } from '../enums/gge-tracker-servers.enums';
import { ApiHelper } from './api-helper';
import { EventGame } from './event-game';
import { RankingUniverse } from './ranking-universe';

export type TournamentType = 'rift_raid' | 'grand_tournament';

export interface TournamentEdition {
  event_id: number;
  first_hour: string;
  last_hour: string;
}

export interface TournamentLeader {
  id: string | null;
  name: string;
  server: string | null;
  score: number;
}

interface LeaderRow {
  alliance_id: number;
  alliance_name: string;
  server_id: number;
  score: string;
}

const TOP_DIVISIONS: Record<TournamentType, number> = { rift_raid: 6, grand_tournament: 5 };

/**
 * The latest editions of each tournament, with the hours they were read and who led the top division
 */
export abstract class TournamentEditions {
  private static readonly EDITIONS = 6;

  public static async latest(type: TournamentType, game: EventGame): Promise<TournamentEdition[]> {
    if (type === 'rift_raid') {
      return TournamentEditions.selectClickHouse<TournamentEdition>(
        `SELECT event_id,
            formatDateTime(min(hour), '%Y-%m-%dT%H:00:00.000Z', 'UTC') AS first_hour,
            formatDateTime(max(hour), '%Y-%m-%dT%H:00:00.000Z', 'UTC') AS last_hour
          FROM ggetracker_global.rift_raid_hours
          WHERE game = {game:String}
          GROUP BY event_id
          ORDER BY event_id DESC
          LIMIT {limit:UInt32}`,
        { game, limit: TournamentEditions.EDITIONS },
      );
    }
    return TournamentEditions.selectPostgres<TournamentEdition>(
      `SELECT event_id,
          to_char(MIN(hour), 'YYYY-MM-DD"T"HH24:00:00.000"Z"') AS first_hour,
          to_char(MAX(hour), 'YYYY-MM-DD"T"HH24:00:00.000"Z"') AS last_hour
        FROM grand_tournament_hours
        WHERE game = $1
        GROUP BY event_id
        ORDER BY event_id DESC
        LIMIT $2`,
      [game, TournamentEditions.EDITIONS],
    );
  }

  public static async leader(
    type: TournamentType,
    game: EventGame,
    lastHour: string,
  ): Promise<TournamentLeader | null> {
    const hour = lastHour.slice(0, 19).replace('T', ' ');
    const division = TOP_DIVISIONS[type];
    const [row] =
      type === 'rift_raid'
        ? await TournamentEditions.selectClickHouse<LeaderRow>(
            `SELECT alliance_id, alliance_name, server_id, toString(score) AS score
              FROM ggetracker_global.rift_raid_ranking
              WHERE game = {game:String} AND created_at >= {hour:DateTime}
                AND created_at < {hour:DateTime} + INTERVAL 1 HOUR AND division_id = {division:UInt8}
              ORDER BY rift_raid_ranking.score DESC
              LIMIT 1`,
            { game, hour, division },
          )
        : await TournamentEditions.selectPostgres<LeaderRow>(
            `SELECT alliance_id, alliance_name, server_id, score
              FROM grand_tournament
              WHERE game = $1 AND created_at >= $2::timestamp AND created_at < $2::timestamp + INTERVAL '1 hour'
                AND division_id = $3
              ORDER BY score DESC
              LIMIT 1`,
            [game, hour, division],
          );
    if (!row) return null;
    const server = RankingUniverse.serversOf(game).get(row.server_id);
    return {
      id: server?.code ? `${row.alliance_id}${server.code}` : null,
      name: row.alliance_name,
      server: server?.outerName ?? null,
      score: Number(row.score),
    };
  }

  private static async selectClickHouse<T>(query: string, parameters: Record<string, string | number>): Promise<T[]> {
    const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const result = await clickhouseClient.query({
      query,
      query_params: parameters,
      format: 'JSONEachRow',
      // ClickHouse fails any ORDER BY ... LIMIT on a table with a projection while this is on
      clickhouse_settings: { query_plan_optimize_lazy_materialization: 0 },
    });
    return result.json<T>();
  }

  private static async selectPostgres<T>(query: string, parameters: (string | number)[]): Promise<T[]> {
    const pool = ApiHelper.ggeTrackerManager.getPgSqlPool(GgeTrackerServersEnum.GLOBAL);
    const { rows } = await pool.query(query, parameters);
    return rows as T[];
  }
}
