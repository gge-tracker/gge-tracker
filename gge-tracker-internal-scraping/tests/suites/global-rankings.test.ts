//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { pgError } from '../harness/fake-postgres';
import { Sandbox, withSandbox } from '../harness/sandbox';

const TABLE_PRESENT = /to_regclass\('public.global_players'\)/;
const FOREIGN_TABLES = /FROM pg_foreign_table/;
const PRUNE = /DELETE FROM global_players WHERE NOT \(region = ANY/;
const INSERT = /INSERT INTO global_players/;
const COPY_STEP =
  /^(BEGIN|COMMIT|DELETE FROM global_players WHERE region = \$1|INSERT INTO global_players|SELECT postgres_fdw_disconnect_all)/;

function mapRegions(sandbox: Sandbox, relnames: string[], present = true, unmapped: string[] = []): void {
  sandbox.db.when(TABLE_PRESENT, { rows: [{ present }] });
  sandbox.db.when(FOREIGN_TABLES, {
    rows: relnames.map((relname) => ({ relname, mapped: !unmapped.includes(relname), role: 'scraper' })),
  });
}

function statements(sandbox: Sandbox): string[] {
  return sandbox.db.queries.map((query) => query.sql);
}

describe('refreshGlobalRankings', () => {
  it('copies each region in its own transaction and drops its fdw connection before the next one', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1', 'players_de1']);
      await sandbox.call('refreshGlobalRankings');

      const copy = statements(sandbox).filter((sql) => COPY_STEP.test(sql));
      const perRegion = ['BEGIN', 'DELETE', 'INSERT', 'COMMIT', 'SELECT postgres_fdw_disconnect_all'];
      assert.deepEqual(
        copy.map((sql) => perRegion.find((prefix) => sql.startsWith(prefix))),
        [...perRegion, ...perRegion],
      );
      assert.deepEqual(
        sandbox.db.matching(INSERT).map((query) => [query.params[0], /FROM "players_(\w+)"/.exec(query.sql)?.[1]]),
        [
          ['fr1', 'fr1'],
          ['de1', 'de1'],
        ],
      );
      assert.equal(sandbox.state<any>('DB_UPDATES').criticalErrors, 0);
    });
  });

  it('writes only the players that changed and deletes only those gone from the server', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1']);
      await sandbox.call('refreshGlobalRankings');

      const insert = sandbox.db.one(INSERT).sql;
      assert.match(
        insert,
        /WHERE G\.id IS NULL OR ROW\(G\.name, .*G\.active\) IS DISTINCT FROM ROW\(S\.name, .*S\.active\)/,
      );
      assert.match(
        insert,
        /ON CONFLICT \(region, id\) DO UPDATE SET name = EXCLUDED\.name, .*active = EXCLUDED\.active/,
      );
      const gone = sandbox.db.one(/DELETE FROM global_players WHERE region = \$1/);
      assert.match(gone.sql, /NOT EXISTS \(SELECT 1 FROM "players_fr1" P WHERE P\.id = global_players\.id\)/);
      assert.deepEqual(gone.params, ['fr1']);
    });
  });

  it('never rebuilds the ranking of every player', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1', 'players_de1']);
      await sandbox.call('refreshGlobalRankings');
      assert.deepEqual(sandbox.db.matching(/REFRESH MATERIALIZED VIEW/), []);
    });
  });

  it('copies the profile with the alliance name of the same region and flags players holding a castle', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1']);
      await sandbox.call('refreshGlobalRankings');

      const insert = sandbox.db.one(INSERT).sql;
      assert.match(insert, /LEFT JOIN "alliances_fr1" A ON A\.id = P\.alliance_id/);
      assert.match(insert, /COALESCE\(jsonb_array_length\(P\.castles\) > 0, false\)/);
      assert.match(insert, /alliance_id, alliance_name, alliance_rank, level, legendary_level/);
    });
  });

  it('publishes a new cache version once the players are copied, and none when the copy cannot start', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1']);
      await sandbox.call('refreshGlobalRankings');
      assert.equal(sandbox.redis.store.get('global-ranking:version'), '1');
    });
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1'], false);
      await sandbox.call('refreshGlobalRankings');
      assert.equal(sandbox.redis.store.has('global-ranking:version'), false);
    });
  });

  it('removes the rows of regions no longer mapped', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1', 'players_de1']);
      await sandbox.call('refreshGlobalRankings');

      const prune = sandbox.db.one(PRUNE);
      assert.deepEqual(prune.params, [['fr1', 'de1']]);
    });
  });

  it('copies nothing when global_players is missing', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1'], false);
      await sandbox.call('refreshGlobalRankings');

      assert.equal(sandbox.db.matching(PRUNE).length, 0);
      assert.equal(sandbox.db.matching(INSERT).length, 0);
      assert.equal(sandbox.state<any>('DB_UPDATES').criticalErrors, 1);
      assert.match(sandbox.state<any>('jobFailure').failureReason, /global_players is missing/);
    });
  });

  it('keeps copying the other regions when one region cannot be read', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1', 'players_de1']);
      sandbox.db.when(/FROM "players_fr1"/, { error: pgError('08001', 'could not connect to server "fr1_server"') });
      await sandbox.call('refreshGlobalRankings');

      const sql = statements(sandbox);
      const failedAt = sql.findIndex((statement) => /FROM "players_fr1"/.test(statement));
      assert.equal(sql[failedAt + 1], 'ROLLBACK');
      assert.equal(sql[failedAt + 2], 'SELECT postgres_fdw_disconnect_all()');
      assert.equal(sandbox.db.matching(/FROM "players_de1" P\s+LEFT JOIN/).length, 1);
      assert.equal(sandbox.db.matching(PRUNE).length, 1);
      assert.equal(sandbox.state<any>('jobFailure').failureStep, 'global players copy of fr1');
    });
  });

  it('reports every region the session role has no user mapping for as one failure, and keeps their rows', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_ae1', 'players_ar1', 'players_fr1'], true, ['players_ae1', 'players_ar1']);
      await sandbox.call('refreshGlobalRankings');

      assert.deepEqual(
        sandbox.db.matching(INSERT).map((query) => query.params[0]),
        ['fr1'],
      );
      assert.equal(sandbox.state<any>('DB_UPDATES').criticalErrors, 1);
      assert.equal(
        sandbox.state<any>('jobFailure').failureReason,
        'no user mapping for role scraper on ae1, ar1, run map_global_ranking.sh',
      );
      assert.deepEqual(sandbox.db.one(/WHERE NOT \(region = ANY/).params, [['ae1', 'ar1', 'fr1']]);
      assert.equal(sandbox.db.matching(PRUNE).length, 1);
    });
  });

  it('checks the mapping of the session role, which is the one a foreign scan uses', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1']);
      await sandbox.call('refreshGlobalRankings');

      assert.match(
        sandbox.db.one(FOREIGN_TABLES).sql,
        /m\.umuser IN \(0, \(SELECT oid FROM pg_roles WHERE rolname = current_user\)\)/,
      );
    });
  });

  it('ignores a foreign table whose suffix could not be a region name', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1', 'players_x"; DROP TABLE players; --']);
      await sandbox.call('refreshGlobalRankings');

      assert.deepEqual(
        sandbox.db.matching(INSERT).map((query) => query.params[0]),
        ['fr1'],
      );
    });
  });

  it('returns the dedicated client to the pool', async () => {
    await withSandbox({ clickhouse: false }, async (sandbox) => {
      mapRegions(sandbox, ['players_fr1']);
      await sandbox.call('refreshGlobalRankings');

      assert.deepEqual(
        sandbox.db.pools.map((pool) => pool.checkedOut),
        sandbox.db.pools.map(() => 0),
      );
    });
  });
});
