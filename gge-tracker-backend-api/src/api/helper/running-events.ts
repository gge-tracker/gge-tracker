import { GgeTrackerServersEnum } from '../enums/gge-tracker-servers.enums';
import { ApiHelper } from './api-helper';
import { CachedValue } from './cache/cached-value';
import { EventGame } from './event-game';
import { OUTER_REALMS_SNAPSHOTS_TABLE } from './outer-realms-tables';

export interface RunningEventsState {
  outer_realms: boolean | null;
  rift_raid: boolean | null;
  grand_tournament: boolean | null;
}

/**
 * Tells which cross-server events are running, from the last reading each one stored
 */
export abstract class RunningEvents {
  public static readonly OUTER_REALMS_WINDOW_MINUTES = 10;
  public static readonly TOURNAMENT_WINDOW_HOURS = 3;
  private static readonly CACHE_TTL_SECONDS = 60;
  private static readonly READ_TIMEOUT_MS = 2000;

  public static async of(game: EventGame): Promise<RunningEventsState> {
    return CachedValue.remember(`running-events:${game}`, RunningEvents.CACHE_TTL_SECONDS, async () => {
      const [outerRealms, riftRaid, grandTournament] = await Promise.all([
        RunningEvents.orUnknown(RunningEvents.isOuterRealmsRunning(game), 'outer_realms'),
        RunningEvents.orUnknown(RunningEvents.isRiftRaidRunning(game), 'rift_raid'),
        RunningEvents.orUnknown(RunningEvents.isGrandTournamentRunning(game), 'grand_tournament'),
      ]);
      return { outer_realms: outerRealms, rift_raid: riftRaid, grand_tournament: grandTournament };
    });
  }

  private static async isOuterRealmsRunning(game: EventGame): Promise<boolean> {
    return RunningEvents.hasClickHouseRow(
      `SELECT 1 FROM ${OUTER_REALMS_SNAPSHOTS_TABLE}
        WHERE game = {game:String} AND fetch_date >= now() - INTERVAL {window:UInt32} MINUTE
        LIMIT 1`,
      { game, window: RunningEvents.OUTER_REALMS_WINDOW_MINUTES },
    );
  }

  private static async isRiftRaidRunning(game: EventGame): Promise<boolean> {
    return RunningEvents.hasClickHouseRow(
      `SELECT 1 FROM ggetracker_global.rift_raid_hours
        WHERE game = {game:String} AND hour >= now() - INTERVAL {window:UInt32} HOUR
        LIMIT 1`,
      { game, window: RunningEvents.TOURNAMENT_WINDOW_HOURS },
    );
  }

  private static async isGrandTournamentRunning(game: EventGame): Promise<boolean> {
    const pool = ApiHelper.ggeTrackerManager.getPgSqlPool(GgeTrackerServersEnum.GLOBAL);
    const { rows } = await pool.query(
      `SELECT 1 FROM grand_tournament_hours
        WHERE game = $1 AND hour >= (now() AT TIME ZONE 'UTC') - make_interval(hours => $2)
        LIMIT 1`,
      [game, RunningEvents.TOURNAMENT_WINDOW_HOURS],
    );
    return rows.length > 0;
  }

  private static async hasClickHouseRow(query: string, parameters: Record<string, string | number>): Promise<boolean> {
    const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const result = await clickhouseClient.query({ query, query_params: parameters, format: 'JSONEachRow' });
    const rows = await result.json();
    return rows.length > 0;
  }

  private static async orUnknown(reading: Promise<boolean>, event: string): Promise<boolean | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), RunningEvents.READ_TIMEOUT_MS);
    });
    const guarded = reading.catch((error) => {
      ApiHelper.logError(error, `RunningEvents.${event}`);
      return null;
    });
    // The status route also tells whether the API is up, so a slow store must not hold it
    return Promise.race([guarded, timeout]).finally(() => clearTimeout(timer));
  }
}
