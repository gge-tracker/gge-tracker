import * as pg from 'pg';
import type { CacheStore } from './cache/cache-store';

export const LIVE_CASTLES_KEY_PREFIX = 'live-castles-read-at:';

export abstract class CastlesFreshness {
  public static async readLivePass(redis: CacheStore, server: string): Promise<string | null> {
    return this.toIso(await redis.get(`${LIVE_CASTLES_KEY_PREFIX}${server}`));
  }

  public static async readStored(pool: pg.Pool): Promise<string | null> {
    const { rows } = await pool.query<{ stored_at: Date | null }>(
      `SELECT GREATEST(
          (SELECT updated_at FROM parameters WHERE identifier = 'might'),
          (SELECT MAX(created_at) FROM player_castle_movements_history)
        ) AS stored_at`,
    );
    return this.toIso(rows[0]?.stored_at);
  }

  public static latest(first: string | null, second: string | null): string | null {
    if (!first || !second) return first ?? second;
    return first > second ? first : second;
  }

  private static toIso(value: string | Date | null | undefined): string | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
}
