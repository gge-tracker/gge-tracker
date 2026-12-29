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

import { FillStarted, FillState, FillWatch, QueryDb, readFillState } from '../../src/fill-state';
import { LiveLootPlayer, LiveLootSweep, unwrapLiveLoot, withoutEarlyResets } from '../../src/live-loot';
import { LivePassResult, LivePassSteps, runLivePass } from '../../src/live-pass';
import { endedBeforeReset, mayStartLootRead } from '../../src/live-reset-window';
import { lootWeekEnd, lootWeekStart, parseLootReset } from '../../src/loot-reset';

const PARIS = parseLootReset('Europe/Paris', 'MON 00:00')!;
const RESET = Date.UTC(2026, 11, 20, 23, 0, 0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;

function sweep(): LiveLootSweep {
  return { players: [], ranked: 1, complete: true, calls: 1, skippedRanks: 0 };
}

interface Harness {
  done: string[];
  run: () => Promise<LivePassResult>;
}

function pass(overrides: Partial<LivePassSteps> = {}, times: number[] = [RESET - 24 * 60 * MINUTE]): Harness {
  const done: string[] = [];
  const steps: LivePassSteps = {
    reset: PARIS,
    now: () => (times.length > 1 ? times.shift()! : times[0]),
    fillState: async () => 'idle',
    readLoot: async () => (done.push('read loot'), sweep()),
    storeLoot: async () => (done.push('store loot'), 1),
    readMight: async () => (done.push('read might'), { players: [], calls: 1, skippedRanks: 0 }),
    promote: async () => (done.push('promote'), { promoted: false }),
    ...overrides,
  };
  return { done, run: () => runLivePass(steps) };
}

describe('live pass: the weekly loot reset', () => {
  it('does not start a loot read from 5 minutes before the reset to 10 minutes after it', () => {
    for (const [offset, allowed] of [
      [-6 * MINUTE, true],
      [-5 * MINUTE, false],
      [-2 * MINUTE, false],
      [0, false],
      [9 * MINUTE, false],
      [10 * MINUTE, true],
    ] as const) {
      assert.equal(mayStartLootRead(RESET + offset, PARIS), allowed, `${offset / MINUTE} min`);
    }
    assert.equal(mayStartLootRead(RESET, null), true);
  });

  it('follows daylight saving', () => {
    const summerReset = Date.UTC(2026, 6, 5, 22, 0, 0);
    assert.equal(mayStartLootRead(summerReset - 2 * MINUTE, PARIS), false);
    assert.equal(mayStartLootRead(summerReset + 60 * MINUTE, PARIS), true);
    assert.equal(lootWeekEnd(lootWeekStart(summerReset - 1, PARIS), PARIS), summerReset);
  });

  it('still refreshes castles while loot is paused', async () => {
    const { done, run } = pass({}, [RESET - 2 * MINUTE]);
    const result = await run();
    assert.equal(result.loot, 'paused-for-reset');
    assert.deepEqual(done, ['read might', 'promote']);
  });

  it('drops a slow loot read that ended at the reset, and stores nothing of it', async () => {
    for (const end of [RESET - 30 * SECOND, RESET + 1, RESET + 10 * MINUTE]) {
      const { done, run } = pass({}, [RESET - 6 * MINUTE, end]);
      const result = await run();
      assert.equal(result.loot, 'dropped-at-reset');
      assert.equal(result.lootSweep, null);
      assert.ok(!done.includes('store loot'));
    }
    assert.equal(endedBeforeReset(RESET - 6 * MINUTE, RESET - 4 * MINUTE, PARIS), true);
  });

  it('leaves out a player the game reset ahead of the others, and keeps everyone else', () => {
    const at = RESET - 30 * MINUTE;
    const player = (playerId: number, raw: number): LiveLootPlayer => ({
      playerId,
      raw,
      rank: 1,
      might: 1,
      allianceId: -1,
      honor: 0,
      peaceSeconds: 0,
      isRuin: false,
      readAt: at,
      castles: [],
    });
    const recent = new Map([1, 2].map((id) => [id, [{ at: at - 15 * MINUTE, point: 900_000_000 }]]));
    const unwrapped = unwrapLiveLoot([player(1, 5000), player(2, 900_000_100)], recent, PARIS, at, at + 20 * SECOND);
    assert.deepEqual(
      withoutEarlyResets(unwrapped).map((entry) => [entry.player.playerId, entry.loot]),
      [[2, 900_000_100]],
    );
  });
});

describe('live pass: the hourly fill comes first', () => {
  it('reads nothing while a fill runs', async () => {
    const { done, run } = pass({ fillState: async () => 'running' });
    assert.equal((await run()).deferred, true);
    assert.deepEqual(done, []);
  });

  it('stops where it is when a fill starts, and writes nothing after', async () => {
    const stopped = async (): Promise<never> => {
      throw new FillStarted();
    };
    const duringLoot = pass({ readLoot: stopped });
    assert.equal((await duringLoot.run()).deferred, true);
    assert.deepEqual(duringLoot.done, []);
    const duringMight = pass({ readMight: stopped });
    assert.equal((await duringMight.run()).deferred, true);
    assert.deepEqual(duringMight.done, ['read loot', 'store loot']);
  });

  it('reads loot only when a fill died and left players in doubt', async () => {
    const { done, run } = pass({ fillState: async () => 'stale' });
    assert.equal((await run()).castles, 'fill-died');
    assert.deepEqual(done, ['read loot', 'store loot']);
  });

  it('keeps the castles when loot fails, and the loot when castles fail', async () => {
    const broken = async (): Promise<never> => {
      throw new Error('no answer');
    };
    const loot = await pass({ readLoot: broken }).run();
    assert.deepEqual([loot.loot, loot.castles, loot.errors.length], ['failed', 'fill-running', 1]);
    const might = pass({ readMight: broken });
    const result = await might.run();
    assert.deepEqual([result.loot, result.castles, result.errors.length], ['stored', 'failed', 1]);
    assert.ok(!might.done.includes('promote'));
  });

  it('checks for a fill every 3 seconds of a read, not on every page', async () => {
    let now = 0;
    let checks = 0;
    let state: FillState = 'idle';
    const watch = new FillWatch(
      async () => (checks++, state),
      3000,
      () => now,
    );
    for (; now < 9000; now += 50) await watch.stopIfFillRuns();
    assert.equal(checks, 3);
    state = 'running';
    await assert.rejects(watch.stopIfFillRuns(), FillStarted);
  });

  it('tells a running fill from a dead one', async () => {
    const db = (held: boolean, value: number | null, expired: boolean, aware: boolean): QueryDb => ({
      query: async (sql): Promise<{ rows: any[] }> => {
        if (sql.includes('pg_locks')) return { rows: [{ held }] };
        assert.doesNotMatch(sql, /FOR UPDATE/);
        const rows: any[] = [{ identifier: 'is_currently_updating', value, expired }];
        if (aware) rows.push({ identifier: 'players_write_lock', value: 1 });
        return { rows };
      },
    });
    assert.equal(await readFillState(db(true, 0, false, true)), 'running');
    assert.equal(await readFillState(db(false, 0, false, true)), 'idle');
    assert.equal(await readFillState(db(false, 1, false, false)), 'running');
    assert.equal(await readFillState(db(false, 1, false, true)), 'stale');
    assert.equal(await readFillState(db(false, null, true, true)), 'idle');
  });
});
