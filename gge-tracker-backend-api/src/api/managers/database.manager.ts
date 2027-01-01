import { createClient } from '@clickhouse/client';
import { NodeClickHouseClient } from '@clickhouse/client/dist/client';
import * as pg from 'pg';

/**
 * Manages the creation and organization of PostgreSQL and ClickHouse connections for multiple databases
 *
 * @remarks
 * This class provides utility methods to create and manage PostgreSQL connection pools
 * It also maintains a list of SQL event table names relevant to the application's domain
 */
export class DatabaseManager {
  /**
   * List of SQL table names that store historical event data for players
   *
   * These tables track various event histories such as Berimond Invasion, Berimond Kingdom,
   * Bloodcrow, Nomad, Samurai, War Realms, as well as player loot and might history
   *
   * @readonly
   */
  public readonly SQL_EVENT_TABLES = [
    'player_event_berimond_invasion_history',
    'player_event_berimond_kingdom_history',
    'player_event_bloodcrow_history',
    'player_event_nomad_history',
    'player_event_samurai_history',
    'player_event_war_realms_history',
    'player_glory_history',
    'player_loot_history',
    'player_might_history',
  ];

  /**
   * Creates and returns a new PostgreSQL connection pool for the specified database
   *
   * @param dbName - The name of the PostgreSQL database to connect to
   * @returns A new instance of `pg.Pool` configured with the provided database name and environment variables for connection details
   */
  protected createPostgresPool(databaseName: string): pg.Pool {
    const pool = new pg.Pool({
      host: process.env.POSTGRES_HOST,
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      database: databaseName,
      port: 5432,
      max: Number(process.env.POSTGRES_POOL_MAX) || 20,
      idleTimeoutMillis: (Number(process.env.POSTGRES_POOL_IDLE_SECONDS) || 300) * 1000,
      connectionTimeoutMillis: 10 * 1000,
      keepAlive: true,
    });
    pool.on('error', (error) => {
      console.warn(`[DB] Idle PostgreSQL client of ${databaseName} discarded:`, error.message);
    });
    return pool;
  }

  /**
   * Creates and returns a ClickHouse client instance configured with environment variables
   *
   * @returns A `NodeClickHouseClient` instance for interacting with the ClickHouse database
   */
  protected createClickhouseClient(): NodeClickHouseClient {
    return createClient({
      url: `http://${process.env.CLICKHOUSE_HOST}:8123`,
      username: process.env.CLICKHOUSE_USER,
      password: process.env.CLICKHOUSE_PASSWORD,
      // ClickHouse 25.8 stopped quoting 64-bit integers in JSON by default; the API keeps answering strings.
      clickhouse_settings: { output_format_json_quote_64bit_integers: 1 },
    });
  }

  /**
   * Creates and initializes PostgreSQL connection pools for the provided database names
   *
   * @param dbNames - An object mapping pool keys to database names
   * @returns An object containing the PostgreSQL pools keyed the same way, and a ClickHouse client
   */
  protected createConnectionPools(databaseNames: { [key: string]: string }): {
    postgres: { [key: string]: pg.Pool };
    clickhouse: NodeClickHouseClient;
  } {
    const postgresPools: { [key: string]: pg.Pool } = {};
    console.log('[DB] Creating connection pools...');
    for (const [key, databaseName] of Object.entries(databaseNames)) {
      try {
        postgresPools[key] = this.createPostgresPool(databaseName);
        console.log(`[DB] Postgres connection pool created for ${key} with database ${databaseName}`);
      } catch (error) {
        console.error(`[DB] Error creating connection pools for ${key}:`, error);
      }
    }
    return {
      postgres: postgresPools,
      clickhouse: this.createClickhouseClient(),
    };
  }
}
