//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

import { Pool, PoolClient } from 'pg';
import { FillState, readFillState } from './fill-state';
import { PromotionDb } from './live-promote';

export const LIVE_READ_LOCK_KEY = 7_265_005;

export interface LiveLease {
  readonly lost: boolean;
  release(): Promise<void>;
}

export interface LiveDatabase {
  // Answers null when another process already reads this server
  lease(database: string): Promise<LiveLease | null>;
  fillState(database: string): Promise<FillState>;
  withConnection<T>(database: string, work: (db: PromotionDb) => Promise<T>): Promise<T>;
}

class PgLease implements LiveLease {
  public lost = false;

  constructor(private readonly client: PoolClient) {
    client.on('error', this.markLost);
  }

  public async release(): Promise<void> {
    this.client.release(true);
  }

  private readonly markLost = (): void => {
    this.lost = true;
  };
}

export class PgLiveDatabase implements LiveDatabase {
  private readonly pools = new Map<string, Pool>();

  constructor(
    private readonly connection: { host: string; port: number; user?: string; password?: string },
    private readonly onError: (database: string, error: Error) => void,
  ) {}

  public async lease(database: string): Promise<LiveLease | null> {
    const client = await this.poolOf(database).connect();
    try {
      const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [LIVE_READ_LOCK_KEY]);
      if (rows[0]?.acquired === true) return new PgLease(client);
      client.release();
      return null;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }

  public fillState(database: string): Promise<FillState> {
    return readFillState(this.poolOf(database));
  }

  public async withConnection<T>(database: string, work: (db: PromotionDb) => Promise<T>): Promise<T> {
    const client = await this.poolOf(database).connect();
    let failed = false;
    const onError = (): void => {
      failed = true;
    };
    client.on('error', onError);
    try {
      return await work(client);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      client.off('error', onError);
      client.release(failed);
    }
  }

  public async end(): Promise<void> {
    await Promise.all([...this.pools.values()].map((pool) => pool.end()));
  }

  private poolOf(database: string): Pool {
    let pool = this.pools.get(database);
    if (!pool) {
      // One connection keeps the lease, the other checks the fill and writes
      pool = new Pool({ ...this.connection, database, max: 2, connectionTimeoutMillis: 10_000 });
      pool.on('error', (error) => this.onError(database, error));
      this.pools.set(database, pool);
    }
    return pool;
  }
}
