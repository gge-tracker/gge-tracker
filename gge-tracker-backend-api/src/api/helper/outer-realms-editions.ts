import { ApiHelper } from './api-helper';
import { EventGame } from './event-game';
import { OUTER_REALMS_SNAPSHOTS_TABLE } from './outer-realms-tables';

/**
 * Finds when each Outer Realms edition started, from the gap its live readings leave before it
 */
export abstract class OuterRealmsEditions {
  public static readonly WINDOW_DAYS = 30;
  private static readonly GAP_HOURS = 4;

  public static async startedAt(game: EventGame): Promise<string[]> {
    const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const result = await clickhouseClient.query({
      query: `
        SELECT formatDateTime(fetch_date, '%Y-%m-%dT%H:%i:%S.000Z', 'UTC') AS started_at
        FROM (
          SELECT fetch_date,
            lagInFrame(fetch_date) OVER (ORDER BY fetch_date ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS previous
          FROM (
            SELECT DISTINCT fetch_date
            FROM ${OUTER_REALMS_SNAPSHOTS_TABLE}
            WHERE game = {game:String} AND fetch_date >= now() - INTERVAL {days:UInt32} DAY
          )
        )
        WHERE toUnixTimestamp(previous) > 0 AND fetch_date >= previous + INTERVAL {gap:UInt32} HOUR
        ORDER BY fetch_date DESC`,
      query_params: {
        game,
        days: OuterRealmsEditions.WINDOW_DAYS,
        gap: OuterRealmsEditions.GAP_HOURS,
      },
      format: 'JSONEachRow',
    });
    const rows = await result.json<{ started_at: string }>();
    return rows.map((row) => row.started_at);
  }
}
