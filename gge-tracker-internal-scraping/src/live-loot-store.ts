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

const SAFE_IDENTIFIER = /^[A-Za-z0-9_-]+$/;

export class LiveLootStore {
  constructor(private readonly target: ClickHouseTarget) {}

  // The hourly history and the live table both hold unwrapped totals, so the latest of either is the base
  public async readRecentLoot(
    server: string,
    olapDatabase: string,
    since: number,
  ): Promise<Map<number, LootReading[]>> {
    if (!SAFE_IDENTIFIER.test(server) || !SAFE_IDENTIFIER.test(olapDatabase)) {
      throw new Error(`Refusing an unsafe server or database name: ${server} ${olapDatabase}`);
    }
    const sinceSeconds = Math.floor(since / 1000);
    const rows = await this.select<{
      player_id: string;
      recent: [string, string][];
    }>(`
      SELECT player_id, arraySlice(arrayReverseSort(groupArray((at, point))), 1, 2) AS recent
      FROM (
        SELECT player_id, toUnixTimestamp(created_at) AS at, point
        FROM \`${olapDatabase}\`.player_loot_history
        WHERE created_at >= toDateTime(${sinceSeconds})
        UNION ALL
        SELECT player_id, toUnixTimestamp(read_at) AS at, loot AS point
        FROM ggetracker_global.player_live_loot
        WHERE server = '${server}' AND read_at >= toDateTime(${sinceSeconds})
      )
      GROUP BY player_id
    `);
    return new Map(
      rows.map((row) => [
        Number(row.player_id),
        row.recent.map(([at, point]) => ({
          at: Number(at) * 1000,
          point: Number(point),
        })),
      ]),
    );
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
