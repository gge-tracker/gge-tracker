import { ApiHelper } from './api-helper';
import { getCacheVersion } from './cache/cache-version';
import { VersionedCache } from './cache/versioned-cache';

const TTL_SECONDS = 3600;

/**
 * The last stored reading of every event table of a server
 */
export abstract class EventReadings {
  public static async lastByTable(server: string, olapDatabase: string): Promise<Record<string, string>> {
    const fillVersion = await getCacheVersion(ApiHelper.redisClient, server);
    return VersionedCache.remember(`event-readings:${server}`, fillVersion, TTL_SECONDS, async () => {
      const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
      const result = await clickhouse.query({
        query: `SELECT table_name, max(created_at) AS read_at FROM ${olapDatabase}.event_dates GROUP BY table_name`,
      });
      const { data } = (await result.json()) as { data: { table_name: string; read_at: string }[] };
      return Object.fromEntries(
        data.map((row) => [row.table_name, new Date(row.read_at.replace(' ', 'T') + 'Z').toISOString()]),
      );
    });
  }
}
