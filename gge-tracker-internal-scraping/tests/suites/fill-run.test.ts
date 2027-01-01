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
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { parseLootReset } from '../../src/loot-reset';
import { fixtures, ranking } from '../harness/fixtures';
import { pgError } from '../harness/fake-postgres';
import { withLogSpy } from '../harness/log-spy';
import { Sandbox, withSandbox } from '../harness/sandbox';

function serveQuietHour(sandbox: Sandbox): void {
  sandbox.api.serveRanking(
    fixtures.lootHead(),
    fixtures.might(),
    ranking('hgh-might-lt6-lid2'),
    ranking('hgh-might-lt6-lid3'),
  );
}

function parameterTrail(sandbox: Sandbox): [string, unknown][] {
  return sandbox.db
    .matching(/UPDATE parameters SET value = \$1/)
    .map((query) => [String(query.params[1]), query.params[0]] as [string, unknown]);
}

describe('executeFillInOrder', () => {
  it('sweeps the rankings in order and flags each one as it lands', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      await sandbox.backend.executeFillInOrder();
      assert.deepEqual(parameterTrail(sandbox), [
        ['is_currently_updating', 1],
        ['loot', 1],
        ['war_realms', 1],
        ['samurai', 1],
        ['berimond_kingdom', 1],
        ['bloodcrow', 1],
        ['nomad', 1],
        ['might', 1],
        ['is_currently_updating', 0],
        ['duration', 0],
      ]);
    });
  });

  it('clears the parameters and loads the current players before anything else', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      await sandbox.backend.executeFillInOrder();
      const statements = sandbox.db.queries.map((query) => query.sql);
      assert.equal(statements[0], 'SELECT pg_advisory_lock($1)', 'live promotions are locked out first');
      assert.match(statements[1], /^INSERT INTO parameters/);
      assert.deepEqual(sandbox.db.queries[1].params, ['players_write_lock', 1]);
      assert.equal(statements[2], 'UPDATE parameters SET value = NULL WHERE identifier <> ALL($1::text[])');
      assert.ok(
        /FROM players P LEFT JOIN alliances A/.test(statements[3]),
        'the run compares against the database as it was before the sweep',
      );
      assert.ok(
        statements.findIndex((sql) => /UPDATE parameters SET value = \$1/.test(sql)) > 3,
        'the in-progress flag is raised only once that snapshot is taken',
      );
    });
  });

  it('holds the players write lock on its own connection until the run flag is back to 0', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      await sandbox.backend.executeFillInOrder();
      const statements = sandbox.db.queries.map((query) => query.sql);
      const flagDown = statements.findLastIndex((sql) => /UPDATE parameters SET value = \$1/.test(sql));
      const unlock = statements.indexOf('SELECT pg_advisory_unlock($1)');
      assert.ok(unlock > flagDown, 'the lock outlives every write of the run');
      assert.deepEqual(sandbox.db.queries[unlock].params, [7_265_004]);
      const lockClient = sandbox.db.clients.find((client) => client.ended);
      assert.ok(lockClient, 'the lock connection is closed, which frees the lock even if the unlock failed');
    });
  });

  it('frees the players write lock when the run dies', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      sandbox.db.when(/FROM players P LEFT JOIN alliances A/, { error: new Error('database gone') });
      await sandbox.backend.executeFillInOrder();
      const statements = sandbox.db.queries.map((query) => query.sql);
      assert.ok(statements.includes('SELECT pg_advisory_unlock($1)'));
      assert.ok(!statements.some((sql) => /UPDATE parameters SET value = \$1/.test(sql)), 'the run never got going');
    });
  });

  it('reads each ranking the game publishes and leaves the stopped events alone', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      await sandbox.backend.executeFillInOrder();
      const swept = [...new Set(sandbox.api.callsFor('hgh').map((call) => Number(call.parameters.LT)))].sort(
        (a, b) => a - b,
      );
      assert.deepEqual(swept, [2, 6, 30, 44, 46, 51, 58]);
      assert.deepEqual(
        sandbox.clickhouse.tables.sort(),
        ['logs.scrapes', 'player_glory_history', 'player_loot_history', 'player_might_history'],
        'the two rankings that were up, the glory they carry, and the record of the run itself',
      );
    });
  });

  it('bumps the fill version so the API knows the data moved', async () => {
    await withSandbox({ server: 'FR1' }, async (sandbox) => {
      serveQuietHour(sandbox);
      await sandbox.backend.executeFillInOrder();
      assert.equal(sandbox.redis.store.get('fill-version:FR1'), '1');
    });
  });

  it('bumps the fill version under the API server name, not the scraping section', async () => {
    const serversFile = join(mkdtempSync(join(tmpdir(), 'fill-version-')), 'servers.xml');
    writeFileSync(
      serversFile,
      `<root><servers><server><name>WORLD1</name><kind>ep</kind><zone>EmpireEx_1</zone>
        <scraping><section>LIVE</section></scraping></server></servers></root>`,
    );
    await withSandbox({ server: 'LIVE', env: { SERVERS_FILE: serversFile } }, async (sandbox) => {
      serveQuietHour(sandbox);
      await sandbox.backend.executeFillInOrder();
      assert.equal(sandbox.redis.store.get('fill-version:WORLD1'), '1');
      assert.equal(sandbox.redis.store.get('fill-version:LIVE'), undefined);
    });
  });

  it('records the run in ClickHouse with the counters it accumulated', async () => {
    await withSandbox({ server: 'FR1' }, async (sandbox) => {
      serveQuietHour(sandbox);
      await sandbox.backend.executeFillInOrder();
      const [row] = sandbox.clickhouse.rows('logs.scrapes');
      const state = sandbox.state<Record<string, any[]>>('playerLootAndMightPointHistoryList');
      assert.equal(row.server, 'FR1');
      assert.equal(row.durationMs, 0, 'the clock is frozen for the test, so the run takes no time');
      assert.equal(row.timestamp, Math.floor(sandbox.now.getTime() / 1000));
      assert.ok(Number(row.playersCreated) > 100, 'against an empty database every player is created');
      assert.equal(row.criticalErrors, 0);
      assert.deepEqual(state, {}, 'and the counters are taken before the state is cleared');
    });
  });

  it('clears the run state and closes the pool when it is done', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      await sandbox.backend.executeFillInOrder();
      assert.deepEqual(sandbox.state('DB_UPDATES'), {
        alliancesCreated: 0,
        playersCreated: 0,
        playersAllianceUpdated: 0,
        alliancesUpdated: 0,
        criticalErrors: 0,
      });
      assert.deepEqual(sandbox.state('playerLootAndMightPointHistoryList'), {});
      assert.deepEqual(sandbox.state('playerEventPointHistoryList'), {});
      assert.deepEqual(sandbox.state('customPlayersAttributesList'), {});
      assert.deepEqual(sandbox.state('currentPlayers'), []);
      assert.deepEqual(sandbox.db.endedDatabases, ['empire-ranking-test']);
    });
  });

  it('still closes the run down when a step throws', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      sandbox.db.when(/FROM players P LEFT JOIN alliances A/, { error: pgError('42501', 'permission denied') });
      await sandbox.backend.executeFillInOrder();
      assert.equal(sandbox.clickhouse.rows('logs.scrapes').length, 1, 'the run is still recorded');
      assert.deepEqual(sandbox.db.endedDatabases, ['empire-ranking-test'], 'and the pool is still closed');
      assert.deepEqual(
        parameterTrail(sandbox).map(([identifier]) => identifier),
        [],
        'nothing is flagged as done',
      );
    });
  });

  it('counts an unhandled failure as a critical error', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      sandbox.db.when(/FROM players P LEFT JOIN alliances A/, { error: pgError('42501', 'permission denied') });
      await sandbox.backend.executeFillInOrder();
      assert.equal(sandbox.clickhouse.rows('logs.scrapes')[0].criticalErrors, 1);
    });
  });

  it('stops writing history as soon as a sweep reports a critical error', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.api.serveRanking(ranking('hgh-warrealms-lt44-lid1', { lt: 2, lid: 1 }), fixtures.might());
      await sandbox.backend.executeFillInOrder();
      assert.deepEqual(
        sandbox.clickhouse.tables,
        ['logs.scrapes'],
        'no history is written once the run is known to be incomplete',
      );
      assert.equal(sandbox.clickhouse.rows('logs.scrapes')[0].criticalErrors, 1, 'one failure is counted once');
      assert.deepEqual(
        parameterTrail(sandbox).map(([identifier]) => identifier),
        [
          'is_currently_updating',
          'loot',
          'war_realms',
          'samurai',
          'berimond_kingdom',
          'bloodcrow',
          'nomad',
          'might',
          'is_currently_updating',
          'duration',
        ],
        'the steps are still flagged even though they did nothing',
      );
    });
  });
});

describe('executeFillInOrder, when the bridge socket is down', () => {
  it('waits for the socket to come back, then runs the whole fill', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      sandbox.bridge.status = (read): Record<string, boolean> => ({ EmpireEx_TEST: read > 3 });
      assert.equal(await sandbox.backend.executeFillInOrder(), true);
      assert.equal(sandbox.bridge.statusReads, 4, 'three reads find it down, the fourth finds it back');
      assert.ok(
        parameterTrail(sandbox).some(([name]) => name === 'might'),
        'the fill ran to the end',
      );
    });
  });

  it('skips the hour without touching the database when the socket stays down', async () => {
    await withLogSpy(async (logs) => {
      await withSandbox({}, async (sandbox) => {
        sandbox.bridge.status = { EmpireEx_TEST: false };
        const ran = await sandbox.backend.executeFillInOrder();
        assert.equal(ran, false);
        assert.equal(sandbox.bridge.statusReads, 25, 'one read per poll of the eight-minute wait, plus the last');
        assert.deepEqual(sandbox.api.requests, [], 'nothing is asked of a game server the bridge cannot reach');
        assert.deepEqual(sandbox.db.queries, []);
        assert.deepEqual(sandbox.clickhouse.tables, [], 'a skipped hour is not recorded as a run');
        assert.deepEqual(logs.calls.logCritical, [], 'a world restart is the healthcheck to report, not the fill');
        assert.deepEqual(logs.calls.flushRunSummary, []);
      });
    });
  });

  it('runs as before when the bridge status cannot be read', async () => {
    await withSandbox({}, async (sandbox) => {
      serveQuietHour(sandbox);
      sandbox.bridge.status = null;
      assert.equal(await sandbox.backend.executeFillInOrder(), true);
      assert.equal(sandbox.bridge.statusReads, 1);
      assert.ok(parameterTrail(sandbox).some(([name]) => name === 'might'));
    });
  });
});

describe('executeFillInOrder: the weekly loot reset', () => {
  const PARIS_MIDNIGHT = Date.UTC(2026, 11, 27, 23, 0);

  async function waitBefore(at: number): Promise<number[]> {
    const waits: number[] = [];
    await withSandbox({ now: new Date(at) }, async (sandbox) => {
      serveQuietHour(sandbox);
      sandbox.setState('lootReset', parseLootReset('Europe/Paris', 'MON 00:00'));
      sandbox.setState('sleep', async (ms: number) => {
        assert.equal(sandbox.db.queries.length, 0, 'the players lock is not held while waiting');
        waits.push(ms);
      });
      sandbox.setState('holdPlayersWriteLock', async () => {
        throw new Error('stop here');
      });
      await sandbox.backend.executeFillInOrder().catch(() => undefined);
    });
    return waits;
  }

  it('waits until 10 minutes after the reset before it reads anything', async () => {
    assert.deepEqual(await waitBefore(PARIS_MIDNIGHT + 2 * 60_000), [8 * 60_000]);
  });

  it('does not wait at any other hour', async () => {
    for (const minutes of [-10, 10, 62]) assert.deepEqual(await waitBefore(PARIS_MIDNIGHT + minutes * 60_000), []);
  });
});
