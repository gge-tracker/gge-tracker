//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import axios from 'axios';
import { LootReading } from './loot-counter';
import { LiveLootRow, toClickHouseDateTime } from './live-loot';

export interface ClickHouseTarget {
  url: string;
  user: string;
  password: string;
}

export interface LiveLootRead {
  server: string;
  readAt: number;
  ranked: number;
  rows: LiveLootRow[];
  complete: boolean;
}

// The pace of a player is a gain per hour: its two readings must be about an hour apart
const PACE_GAP_SECONDS = 50 * 60;
const PACE_WINDOW_SECONDS = 4 * 3600;
const LAST_WEEK_SECONDS = 3 * 3600;

const SAFE_IDENTIFIER = /^[A-Za-z0-9_-]+$/;

export class LiveLootStore {
  constructor(private readonly target: ClickHouseTarget) {}

  // The hourly history and the live table both hold unwrapped totals, so the latest of either is the base
  public async readRecentLoot(
    server: string,
    olapDatabase: string,
    since: number,
    at: number,
  ): Promise<Map<number, LootReading[]>> {
    const until = Math.floor(at / 1000);
    const rows = await this.select<{
      player_id: string;
      last: [string, string];
      earlier: [string, string];
    }>(`
      SELECT
        player_id,
        max((at, point)) AS last,
        arrayFirst(
          reading -> reading.1 <= last.1 - ${PACE_GAP_SECONDS},
          arrayReverseSort(groupArrayIf((at, point), at >= ${until - PACE_WINDOW_SECONDS}))
        ) AS earlier
      FROM (${this.readings(server, olapDatabase, Math.floor(since / 1000), until)})
      GROUP BY player_id
    `);
    return new Map(
      rows.map((row) => [
        Number(row.player_id),
        [row.last, row.earlier]
          .filter(([readAt]) => Number(readAt) > 0)
          .map(([readAt, point]) => ({ at: Number(readAt) * 1000, point: Number(point) })),
      ]),
    );
  }

  public async readFinalLoot(server: string, olapDatabase: string, weekStart: number): Promise<Map<number, number>> {
    const until = Math.floor(weekStart / 1000);
    const rows = await this.select<{ player_id: string; point: string }>(`
      SELECT player_id, argMax(point, at) AS point
      FROM (${this.readings(server, olapDatabase, until - LAST_WEEK_SECONDS, until)})
      GROUP BY player_id
    `);
    return new Map(rows.map((row) => [Number(row.player_id), Number(row.point)]));
  }

  public async write(read: LiveLootRead): Promise<void> {
    await this.insert('player_live_loot', read.rows);
    await this.insert('live_loot_reads', [
      {
        server: read.server,
        read_at: toClickHouseDateTime(read.readAt),
        ranked: read.ranked,
        stored: read.rows.length,
        complete: read.complete,
      },
    ]);
  }

  private readings(server: string, olapDatabase: string, since: number, until: number): string {
    if (!SAFE_IDENTIFIER.test(server) || !SAFE_IDENTIFIER.test(olapDatabase)) {
      throw new Error(`Refusing an unsafe server or database name: ${server} ${olapDatabase}`);
    }
    return `
        SELECT player_id, toUnixTimestamp(created_at) AS at, point
        FROM \`${olapDatabase}\`.player_loot_history
        WHERE created_at >= toDateTime(${since}) AND created_at < toDateTime(${until})
        UNION ALL
        SELECT player_id, toUnixTimestamp(read_at) AS at, loot AS point
        FROM ggetracker_global.player_live_loot
        WHERE server = '${server}' AND read_at >= toDateTime(${since}) AND read_at < toDateTime(${until})
    `;
  }

  private async insert(table: string, rows: object[]): Promise<void> {
    if (rows.length === 0) return;
    const query = `INSERT INTO ggetracker_global.${table} FORMAT JSONEachRow`;
    await axios.post(
      this.url(query, { async_insert: '1', wait_for_async_insert: '1' }),
      rows.map((row) => JSON.stringify(row)).join('\n'),
      {
        headers: { 'Content-Type': 'text/plain' },
        auth: { username: this.target.user, password: this.target.password },
        timeout: 30_000,
      },
    );
  }

  private async select<T>(query: string): Promise<T[]> {
    const { data } = await axios.post(
      this.url(`${query} FORMAT JSONEachRow`, {
        output_format_json_quote_64bit_integers: '1',
      }),
      '',
      {
        headers: { 'Content-Type': 'text/plain' },
        auth: { username: this.target.user, password: this.target.password },
        responseType: 'text',
        timeout: 30_000,
      },
    );
    return String(data ?? '')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as T);
  }

  private url(query: string, params: Record<string, string>): string {
    return `${this.target.url}/?${new URLSearchParams({ query, ...params }).toString()}`;
  }
}
