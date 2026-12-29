import { ApiHelper } from '../helper/api-helper';

export type PopularityLevel = 'often' | 'very_often';

export interface PopularProfile {
  playerId: string;
  level: PopularityLevel | null;
}

interface PopularitySnapshot {
  day: string;
  profiles: PopularProfile[];
  levels: Map<string, PopularityLevel | null>;
}

interface VisitedProfileRow {
  player_id: string;
  visitors: string;
}

/**
 * Tells which player profiles are often opened, from the request logs, once per UTC day
 */
export abstract class ProfilePopularity {
  public static readonly WINDOW_DAYS = 30;
  private static readonly LISTED_VISITORS = 3;
  private static readonly OFTEN_VISITORS = 5;
  private static readonly VERY_OFTEN_VISITORS = 10;
  private static readonly LIST_VISIT_MARK = 'source=most-viewed';
  private static readonly RETRY_DELAY_MS = 10 * 60_000;
  private static readonly QUERY_TIMEOUT_SECONDS = 20;

  private static snapshot: PopularitySnapshot | null = null;
  private static loading: Promise<void> | null = null;
  private static retryAt = 0;

  public static start(): void {
    void this.refresh();
  }

  // Never waits for the count: a profile page must not be slowed down by its badge
  public static levelOf(playerId: string | number): PopularityLevel | null {
    if (this.isOutdated()) void this.refresh();
    return this.snapshot?.levels.get(String(playerId)) ?? null;
  }

  public static async ofServer(code: string): Promise<{ day: string; profiles: PopularProfile[] } | null> {
    const snapshot = await this.current();
    if (!snapshot) return null;
    return { day: snapshot.day, profiles: snapshot.profiles.filter((profile) => profile.playerId.endsWith(code)) };
  }

  private static async current(): Promise<PopularitySnapshot | null> {
    if (this.isOutdated()) {
      const refresh = this.refresh();
      if (!this.snapshot) await refresh;
    }
    return this.snapshot;
  }

  private static isOutdated(): boolean {
    return this.snapshot?.day !== this.today();
  }

  private static refresh(): Promise<void> {
    if (this.loading === null && Date.now() < this.retryAt) return Promise.resolve();
    this.loading ??= this.load().finally(() => (this.loading = null));
    return this.loading;
  }

  private static async load(): Promise<void> {
    const day = this.today();
    try {
      const rows = await this.readVisitedProfiles(day);
      const profiles = rows.map((row) => ({ playerId: row.player_id, level: this.toLevel(Number(row.visitors)) }));
      const levels = new Map(profiles.map((profile) => [profile.playerId, profile.level]));
      this.snapshot = { day, profiles, levels };
    } catch (error) {
      this.retryAt = Date.now() + this.RETRY_DELAY_MS;
      ApiHelper.logError(error, 'ProfilePopularity.load');
    }
  }

  private static async readVisitedProfiles(day: string): Promise<VisitedProfileRow[]> {
    const clickhouseClient = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const result = await clickhouseClient.query({
      query: `
        WITH
          visits AS (
            SELECT
              toDate(timestamp, 'UTC') AS day,
              extract(url, '/player/([0-9]+)/summary') AS player_id,
              ip,
              user_agent,
              if(
                position(ip, ':') > 0,
                cutIPv6(toIPv6OrDefault(ip), 10, 0),
                arrayStringConcat(arraySlice(splitByChar('.', ip), 1, 2), '.')
              ) AS network
            FROM logs.logs
            WHERE job = 'ggetracker-api'
              AND timestamp >= toDateTime({day:Date}, 'UTC') - INTERVAL {window:UInt16} DAY
              AND timestamp < toDateTime({day:Date}, 'UTC')
              AND route = '/api/v1/statistics/player/:playerId/summary'
              AND page = '/player/:playerId'
              AND status IN (200, 304)
              AND ip != ''
              AND position(url, {listed:String}) = 0
              AND NOT match(user_agent, '(?i)bot|crawl|spider|slurp|headless')
          ),
          crawlers AS (
            SELECT user_agent
            FROM visits
            GROUP BY user_agent
            HAVING uniq(ip) >= 100 AND count() < 1.5 * uniq(ip)
          )
        SELECT player_id, uniqExact(network) AS visitors
        FROM visits
        WHERE player_id != '' AND user_agent NOT IN (SELECT user_agent FROM crawlers)
        GROUP BY player_id
        HAVING visitors >= {minimum:UInt16}
        ORDER BY visitors DESC, uniqExact(network, day) DESC, player_id`,
      query_params: { day, window: this.WINDOW_DAYS, minimum: this.LISTED_VISITORS, listed: this.LIST_VISIT_MARK },
      clickhouse_settings: { max_execution_time: this.QUERY_TIMEOUT_SECONDS },
      format: 'JSONEachRow',
    });
    return result.json<VisitedProfileRow>();
  }

  private static toLevel(visitors: number): PopularityLevel | null {
    if (visitors >= this.VERY_OFTEN_VISITORS) return 'very_often';
    return visitors >= this.OFTEN_VISITORS ? 'often' : null;
  }

  private static today(): string {
    return new Date().toISOString().slice(0, 10);
  }
}
