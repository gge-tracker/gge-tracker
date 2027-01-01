import { ApiHelper } from './api-helper';
import { VersionedCache } from './cache/versioned-cache';
import { EventReadings } from './event-readings';
import { RealtimeEvent } from './realtime-event-catalog';

export interface EventOccurrence {
  started_at: string;
  ended_at: string;
  readings: string[];
}

const TTL_SECONDS = 7 * 86_400;
const GAP_SECONDS = 86_400;

/**
 * Every stored edition of a kingdom event on one server, newest first
 */
export abstract class EventOccurrences {
  // Hourly fills
  public static readonly RUNNING_WINDOW_MS = 3 * 3600 * 1000;

  public static async list(server: string, olapDatabase: string, event: RealtimeEvent): Promise<EventOccurrence[]> {
    const lastReadings = await EventReadings.lastByTable(server, olapDatabase);
    const key = `realtime:${server}:${event.slug}:occurrences`;
    return VersionedCache.remember(key, lastReadings[event.table] ?? 'none', TTL_SECONDS, () =>
      this.read(olapDatabase, event.table),
    );
  }

  private static async read(olapDatabase: string, table: string): Promise<EventOccurrence[]> {
    const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const result = await clickhouse.query({
      query: `
        SELECT min(created_at) AS started_at, max(created_at) AS ended_at, groupArray(created_at) AS readings
        FROM (
          SELECT created_at,
            sum(is_new_occurrence) OVER (ORDER BY created_at ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
              AS occurrence
          FROM (
            SELECT created_at,
              if(dateDiff('second', lagInFrame(created_at, 1, created_at) OVER (ORDER BY created_at ASC), created_at)
                > {gap:UInt32}, 1, 0) AS is_new_occurrence
            FROM ${olapDatabase}.event_dates
            WHERE table_name = {table:String}
            ORDER BY created_at ASC
          )
        )
        GROUP BY occurrence
        ORDER BY started_at DESC
      `,
      query_params: { gap: GAP_SECONDS, table },
    });
    const { data } = (await result.json()) as { data: any[] };
    return data.map((row) => ({
      started_at: this.toIso(row.started_at),
      ended_at: this.toIso(row.ended_at),
      readings: [...new Set((row.readings as string[]).map((at) => this.toIso(at)))].sort(),
    }));
  }

  private static toIso(clickhouseDate: string): string {
    return new Date(clickhouseDate.replace(' ', 'T') + 'Z').toISOString();
  }
}
