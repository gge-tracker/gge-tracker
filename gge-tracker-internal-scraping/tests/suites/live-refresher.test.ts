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

import { FillStarted } from '../../src/fill-state';
import { MAX_PASS_MS } from '../../src/live-refresher';
import { RESET_SETTLE_MS } from '../../src/game-schedule';
import { PAUSE_BEFORE_RESET_MS } from '../../src/live-reset-window';
import { LOOT_COUNTER_RANGE } from '../../src/loot-counter';
import { parseLootReset } from '../../src/loot-reset';
import { HOUR, HourlyFill, MINUTE, Rig, SERVER, World, rig } from '../harness/live-world';
import { withLogSpy } from '../harness/log-spy';

const RESET = Date.UTC(2026, 11, 20, 23, 0, 0);
const WEDNESDAY = RESET - 4.5 * 24 * HOUR;
const BILLION = 1_000_000_000;

function filled(at: number, players = 60, pageSize = 10): Rig {
  const bench = rig(new World(at, pageSize).populate(players));
  new HourlyFill(bench).run();
  bench.world.now += MINUTE;
  return bench;
}

function hourlyFinals(bench: Rig, point: number): void {
  bench.store.hourly.length = 0;
  for (const id of bench.world.players.keys())
    bench.store.hourly.push({ playerId: id, at: RESET - 50 * MINUTE, point });
}

describe('light read: a normal pass', () => {
  for (const pageSize of [6, 10]) {
    it(`stores the loot and every castle change of the server (${pageSize} a page)`, async () => {
      const bench = filled(WEDNESDAY, 137, pageSize);
      bench.world.players.get(12)!.castles = [[500, 500, 1]];
      assert.equal(await bench.refresh(), 'done');
      assert.equal(bench.store.live.length, 137);
      assert.deepEqual(bench.db.players.get(12)!.castles, [[500, 500, 1]]);
      assert.equal(bench.db.movements.length, 1);
      assert.equal(bench.versions.length, 1);
      assert.equal(bench.db.leased, false);
    });
  }

  it('does not move the live version when nothing changed', async () => {
    const bench = filled(WEDNESDAY);
    await bench.refresh();
    assert.deepEqual(bench.versions, []);
  });

  it('dates the castles at the start of the read, even when nothing moved', async () => {
    const bench = filled(WEDNESDAY);
    const startedAt = bench.world.now;
    await bench.refresh();
    assert.equal(bench.castleReads.length, 1);
    assert.ok(bench.castleReads[0] >= startedAt && bench.castleReads[0] <= bench.world.now);
  });
});

describe('light read: the weekly reset, worst cases', () => {
  for (const [label, finish] of [
    ['1 second before', -1000],
    ['exactly at', 0],
    ['20 minutes after', 20 * MINUTE],
  ] as const) {
    it(`stores no loot of a read slowed down until ${label} the reset`, async () => {
      const bench = filled(RESET - PAUSE_BEFORE_RESET_MS - 2 * MINUTE);
      bench.world.now = RESET - PAUSE_BEFORE_RESET_MS - 1000;
      bench.world.onCall = (lt, call): void => {
        if (lt === 2 && call === 3) bench.world.now = RESET + finish - 4 * bench.world.pageMs;
      };
      await bench.refresh().catch(() => undefined);
      assert.deepEqual(bench.store.live, []);
    });
  }

  it('stores nothing when the game resets between two pages, before the declared time', async () => {
    const bench = filled(RESET - 20 * MINUTE);
    bench.world.onCall = (lt, call): void => {
      if (lt === 2 && call === 4) bench.world.resetLoot();
    };
    await bench.refresh().catch(() => undefined);
    assert.deepEqual(bench.store.live, []);
  });

  it('dates a read that was complete before the reset in the week that ended', async () => {
    const bench = filled(RESET - 8 * MINUTE);
    const write = bench.store.write.bind(bench.store);
    bench.store.write = async (read): Promise<void> => {
      bench.world.now = RESET + MINUTE;
      await write(read);
    };
    await bench.refresh();
    assert.ok(bench.store.live.length > 0);
    assert.ok(bench.store.live.every((row) => row.at < RESET));
  });

  for (const [label, late] of [
    ['on time', 0],
    ['2 minutes late', 2 * MINUTE],
    ['2 minutes early', -2 * MINUTE],
  ] as const) {
    it(`never mixes two weeks when the host clock is ${label}`, async () => {
      for (let offset = -10 * MINUTE; offset <= 14 * MINUTE; offset += 20_000) {
        const bench = filled(RESET - 40 * MINUTE);
        hourlyFinals(bench, 1);
        bench.world.players.forEach((player) => (player.loot = 2 * BILLION));
        bench.world.pageMs = 4000;
        bench.world.now = RESET + offset;
        let done = false;
        const resetWhenDue = (): void => {
          if (done || bench.world.now + late < RESET) return;
          done = true;
          bench.world.players.forEach((player) => (player.loot = 5000));
        };
        resetWhenDue();
        bench.world.onCall = resetWhenDue;
        await bench.refresh().catch(() => undefined);
        for (const row of bench.store.live) {
          assert.equal(row.point, row.at < RESET ? 2 * BILLION : 5000, `read started ${offset / 1000}s from the reset`);
        }
      }
    });
  }

  it('drops a read where the game still shows last week after the pause, and never adds 2^32 to anyone', async () => {
    const bench = filled(RESET - 60 * MINUTE);
    bench.world.players.forEach((player) => (player.loot = 3 * BILLION));
    hourlyFinals(bench, 3 * BILLION);
    bench.world.now = RESET + RESET_SETTLE_MS;
    assert.equal(await bench.refresh(), 'done');
    assert.equal(bench.store.live.length, 0);
    bench.world.players.forEach((player) => (player.loot = 50_000_000));
    bench.world.now = RESET + 12 * MINUTE;
    await bench.refresh();
    assert.equal(bench.store.live.length, 60);
    assert.ok(bench.store.live.every((row) => row.point === 50_000_000));
  });

  it('drops a read of last week also when every score is small', async () => {
    const bench = filled(RESET - 60 * MINUTE);
    hourlyFinals(bench, 100_000);
    bench.world.players.forEach((player) => (player.loot = 100_000));
    bench.world.now = RESET + 11 * MINUTE;
    await bench.refresh();
    assert.equal(bench.store.live.length, 0);
  });

  it('leaves out only the few players the game has not reset yet', async () => {
    const bench = filled(RESET - 60 * MINUTE);
    bench.world.players.forEach((player) => (player.loot = 3 * BILLION));
    hourlyFinals(bench, 3 * BILLION);
    bench.world.players.forEach((player) => (player.loot = player.id <= 3 ? 3 * BILLION : 1000));
    bench.world.now = RESET + 11 * MINUTE;
    await bench.refresh();
    assert.deepEqual(new Set(bench.store.live.map((row) => row.point)), new Set([1000]));
    assert.equal(bench.store.live.length, 57);
  });

  it('accepts a player who beats a small last week in the first minutes', async () => {
    const bench = filled(RESET - 60 * MINUTE);
    hourlyFinals(bench, 100_000);
    bench.world.players.forEach((player) => (player.loot = player.id === 1 ? 9_000_000 : 500));
    bench.world.now = RESET + 11 * MINUTE;
    await bench.refresh();
    assert.equal(bench.store.lastLive(1)!.point, 9_000_000);
  });

  it('is not an error when nobody looted yet, and still updates castles', async () => {
    const bench = filled(RESET - 60 * MINUTE);
    bench.world.resetLoot();
    bench.world.now = RESET + 11 * MINUTE;
    bench.world.players.get(1)!.castles = [[900, 900, 1]];
    assert.equal(await bench.refresh(), 'done');
    assert.equal(bench.db.movements.length, 1);
  });

  it('keeps the total of the players a WORLD server resets early, and stores the others', async () => {
    const bench = filled(RESET - 90 * MINUTE);
    bench.world.players.forEach((player) => (player.loot = 900_000_000));
    await bench.refresh();
    bench.world.players.forEach((player) => (player.loot = player.id <= 5 ? 10 : 900_000_050));
    bench.world.now = RESET - 50 * MINUTE;
    await bench.refresh();
    assert.equal(bench.store.lastLive(5)!.point, 900_000_000);
    assert.equal(bench.store.lastLive(6)!.point, 900_000_050);
  });

  it('starts every week from zero in Paris, London and Sydney, across clock changes', async () => {
    for (const [zone, local, instants] of [
      ['Europe/Paris', 'MON 00:00', [Date.UTC(2026, 9, 25, 23), Date.UTC(2026, 2, 29, 22)]],
      ['Europe/London', 'MON 00:00', [Date.UTC(2026, 9, 26, 0), Date.UTC(2026, 2, 29, 23)]],
      ['Australia/Sydney', 'MON 00:00', [Date.UTC(2026, 9, 4, 13), Date.UTC(2026, 3, 5, 14)]],
    ] as const) {
      for (const reset of instants) {
        const server = { ...SERVER, lootReset: parseLootReset(zone, local) };
        const bench = rig(
          new World(reset - 30 * MINUTE).populate(40, () => 4 * BILLION),
          server,
        );
        await bench.refresh();
        assert.equal(bench.store.live.length, 40, `${zone} before`);
        bench.world.now = reset - 2 * MINUTE;
        await bench.refresh();
        bench.world.players.forEach((player) => (player.loot = 70_000));
        bench.world.now = reset + 2 * MINUTE;
        await bench.refresh();
        assert.equal(bench.store.live.length, 40, `${zone} during the pause`);
        bench.world.now = reset + 11 * MINUTE;
        await bench.refresh();
        assert.equal(bench.store.live.length, 80, `${zone} after`);
        assert.equal(bench.store.lastLive(1)!.point, 70_000);
      }
    }
  });

  it('stores the plain counter of a server without a declared reset', async () => {
    const bench = rig(
      new World(RESET).populate(12, () => 3 * BILLION),
      { ...SERVER, lootReset: null },
    );
    await bench.refresh();
    assert.ok(bench.store.live.every((row) => row.point === 3 * BILLION));
  });
});

describe('light read: wraps seen every 5 minutes', () => {
  it('adds 2^32 once when the light read sees the wrap first, then the fill, and the reverse', async () => {
    for (const lightFirst of [true, false]) {
      const bench = filled(WEDNESDAY, 30);
      const fill = new HourlyFill(bench);
      const player = bench.world.players.get(1)!;
      const reads = [(): void => fill.run(), (): Promise<unknown> => bench.refresh()];
      if (lightFirst) reads.reverse();
      for (const total of [4 * BILLION, 4.2 * BILLION, 4.5 * BILLION, 5 * BILLION, 8.5 * BILLION, 8.8 * BILLION]) {
        for (let gap = player.loot + BILLION; gap < total; gap += BILLION) {
          bench.world.now += 30 * MINUTE;
          player.loot = gap;
          for (const read of reads) await read();
          bench.world.now += MINUTE;
        }
        bench.world.now += 30 * MINUTE;
        player.loot = total;
        for (const read of reads) await read();
        assert.equal(bench.store.lastLive(1)!.point, total);
        assert.equal(bench.store.hourly.filter((row) => row.playerId === 1).at(-1)!.point, total);
      }
    }
  });

  it('keeps a real wrap in the last 2 hours of the week, reading every 5 minutes', async () => {
    const bench = rig(new World(RESET - 5 * HOUR).populate(20));
    const player = bench.world.players.get(1)!;
    player.loot = 2.2 * BILLION;
    while (bench.world.now < RESET - 20 * MINUTE) {
      bench.world.now += 5 * MINUTE;
      const burst = bench.world.now > RESET - 60 * MINUTE && player.loot < LOOT_COUNTER_RANGE;
      player.loot += burst ? 600_000_000 : 25_000_000;
      await bench.refresh();
      assert.equal(bench.store.lastLive(1)!.point, player.loot, new Date(bench.world.now).toISOString());
    }
    assert.ok(player.loot > LOOT_COUNTER_RANGE);
  });

  it('never writes to the loot the hourly fill owns', async () => {
    const bench = filled(WEDNESDAY);
    const hourly = structuredClone(bench.store.hourly);
    const statements: string[] = [];
    bench.db.onStatement = (sql): void => void statements.push(sql);
    bench.world.players.get(1)!.castles = [[900, 900, 1]];
    await bench.refresh();
    assert.deepEqual(bench.store.hourly, hourly);
    assert.ok(statements.length > 0);
    assert.ok(statements.every((sql) => !/loot/.test(sql)));
  });
});

describe('light read: the hourly fill always comes first', () => {
  it('gives way whichever page the fill starts at, and leaves nothing half written', async () => {
    const pages = await (async (): Promise<number> => {
      const bench = filled(WEDNESDAY);
      await bench.refresh();
      return bench.world.calls;
    })();
    for (let start = 1; start <= pages; start++) {
      const bench = filled(WEDNESDAY);
      const fill = new HourlyFill(bench);
      bench.world.pageMs = 3100;
      bench.world.players.get(7)!.castles = [[700, 700, 1]];
      const before = structuredClone(bench.db.players);
      bench.world.onCall = (_, call): void => {
        if (call === start) fill.begin();
      };
      assert.equal(await bench.refresh(), start === pages ? 'done' : 'deferred', `page ${start} of ${pages}`);
      assert.deepEqual(bench.db.players, before);
      assert.equal(bench.db.commits, 0);
      assert.ok(bench.store.live.length === 0 || bench.store.live.length === 60);
      assert.ok(bench.world.calls <= start + 1, 'stops reading at once');
      fill.end();
      assert.equal(bench.db.movements.length, 1);
      bench.world.onCall = (): void => undefined;
      assert.equal(await bench.refresh(), 'done');
      assert.equal(bench.db.movements.length, 1);
    }
  });

  it('writes no loot when the fill starts between the last page and the write', async () => {
    const bench = filled(WEDNESDAY);
    const recent = bench.store.readRecentLoot.bind(bench.store);
    bench.store.readRecentLoot = async (...args): Promise<any> => {
      new HourlyFill(bench).begin();
      return recent(...args);
    };
    assert.equal(await bench.refresh(), 'deferred');
    assert.deepEqual(bench.store.live, []);
  });

  it('does not touch the game while a fill runs', async () => {
    const bench = filled(WEDNESDAY);
    new HourlyFill(bench).begin();
    assert.equal(await bench.refresh(), 'deferred');
    assert.equal(bench.world.calls, 0);
  });

  it('reads loot only after a fill died, then everything once its flag is old', async () => {
    const bench = filled(WEDNESDAY);
    bench.world.players.get(7)!.castles = [[700, 700, 1]];
    bench.db.flag = { value: 1, expired: false };
    assert.equal(await bench.refresh(), 'done');
    assert.equal(bench.store.live.length, 60);
    assert.equal(bench.db.movements.length, 0);
    assert.deepEqual(bench.castleReads, []);
    bench.db.flag = { value: 1, expired: true };
    await bench.refresh();
    assert.equal(bench.db.movements.length, 1);
    assert.equal(bench.castleReads.length, 1);
  });

  it('does not record again what a dead fill wrote before it stopped', async () => {
    const bench = filled(WEDNESDAY);
    bench.world.players.get(7)!.castles = [[700, 700, 1]];
    const before = structuredClone(bench.db.players);
    new HourlyFill(bench).run();
    bench.db.players.set(7, before.get(7)!);
    bench.db.flag = { value: 1, expired: true };
    bench.world.now += MINUTE;
    await bench.refresh();
    assert.equal(bench.db.movements.length, 1);
    assert.deepEqual(bench.db.players.get(7)!.castles, [[700, 700, 1]]);
  });

  it('leaves nothing for the next fill to record again: castles, protection or honor', async () => {
    const bench = filled(WEDNESDAY);
    const world = bench.world;
    world.players.get(1)!.castles.push([300, 300, 4]);
    world.players.get(2)!.castles = [[222, 222, 1]];
    world.players.get(3)!.protectedUntil = world.now + 48 * HOUR;
    await bench.refresh();
    const [movements, states] = [bench.db.movements.length, bench.db.states.length];
    assert.deepEqual([movements, states], [2, 1]);
    world.now += 10 * MINUTE;
    new HourlyFill(bench).run();
    assert.deepEqual([bench.db.movements.length, bench.db.states.length], [movements, states]);
  });
});

describe('light read: one reader per server', () => {
  it('does not read a server another process is reading', async () => {
    const bench = filled(WEDNESDAY);
    let second: string | undefined;
    bench.world.onCall = async (_, call): Promise<void> => {
      if (call === 5) second = await rig(bench.world, SERVER, { database: bench.db }).refresh();
    };
    assert.equal(await bench.refresh(), 'done');
    assert.equal(second, 'busy');
    assert.equal(bench.store.reads.length, 1);
    assert.equal(bench.db.leases, 1);
  });

  it('stops when its lock is lost, and writes nothing after', async () => {
    const bench = filled(WEDNESDAY);
    bench.world.onCall = (lt): void => {
      if (lt === 6) bench.db.loseLease();
    };
    bench.world.players.get(7)!.castles = [[700, 700, 1]];
    await assert.rejects(bench.refresh(), /lock of this read was lost/);
    assert.equal(bench.db.movements.length, 0);
  });

  it('stops asking the game as soon as its lock is lost', async () => {
    const bench = filled(WEDNESDAY, 300);
    bench.world.onCall = (_, call): void => {
      if (call === 2) bench.db.loseLease();
    };
    await assert.rejects(bench.refresh(), /lock of this read was lost/);
    assert.equal(bench.world.calls, 2);
    assert.equal(bench.store.live.length, 0);
  });

  it('gives its lock back however the read ends', async () => {
    const bench = filled(WEDNESDAY);
    bench.world.tamper = (): Error => new Error('ECONNRESET');
    await assert.rejects(bench.refresh());
    assert.equal(bench.db.leased, false);
    bench.world.tamper = (): undefined => undefined;
    new HourlyFill(bench).begin();
    await bench.refresh();
    assert.equal(bench.db.leased, false);
  });
});

describe('light read: turned off while it runs', () => {
  it('stops at the next page, writes nothing and is not a failure', async () => {
    let enabled = true;
    const bench = rig(new World(WEDNESDAY).populate(300), SERVER, { isEnabled: () => enabled });
    new HourlyFill(bench).run();
    bench.world.players.get(7)!.castles = [[700, 700, 1]];
    bench.world.onCall = (_, call): void => {
      if (call === 3) enabled = false;
    };
    assert.equal(await bench.refresh(), 'deferred');
    assert.equal(bench.world.calls, 3);
    assert.equal(bench.store.live.length, 0);
    assert.equal(bench.db.movements.length, 0);
    assert.equal(bench.db.leased, false);
  });
});

describe('light read: captures', () => {
  const KEY = '300,300,4';
  // Six level brackets: a player of bracket 1 is read long before one of bracket 6
  const [EARLY, LATE] = [12, 11];

  function withOutpost(owner: number): Rig {
    const bench = rig(new World(WEDNESDAY).populate(60));
    bench.world.players.get(owner)!.castles.push([300, 300, 4]);
    new HourlyFill(bench).run();
    bench.world.now += MINUTE;
    return bench;
  }

  function captureDuringMight(bench: Rig, from: number, to: number): void {
    let mightCalls = 0;
    bench.world.onCall = (lt): void => {
      if (lt === 6 && ++mightCalls === 3) bench.world.move(KEY, from, to);
    };
  }

  function ownersOf(bench: Rig): [number, number | null | undefined][] {
    return bench.db.movements
      .filter((movement) => movement.castle_type === 4 && movement.movement_type === 'add')
      .map((movement) => [movement.player_id, movement.previous_owner_id]);
  }

  it('names the loser when the capture falls between the two halves of a sweep', async () => {
    const bench = withOutpost(LATE);
    captureDuringMight(bench, LATE, EARLY);
    await bench.refresh();
    assert.deepEqual(ownersOf(bench), []);
    bench.world.onCall = (): void => undefined;
    bench.world.now += 5 * MINUTE;
    await bench.refresh();
    assert.deepEqual(ownersOf(bench), [[EARLY, LATE]]);
    assert.equal(bench.db.movements.filter((movement) => movement.movement_type === 'remove').length, 1);
  });

  it('names the loser when a fill runs between those two reads', async () => {
    const bench = withOutpost(LATE);
    captureDuringMight(bench, LATE, EARLY);
    await bench.refresh();
    bench.world.now += 2 * MINUTE;
    new HourlyFill(bench).run();
    assert.deepEqual(ownersOf(bench), [[EARLY, LATE]]);
  });

  it('records an abandoned outpost at the second read, once', async () => {
    const bench = withOutpost(LATE);
    bench.world.players.get(LATE)!.castles.pop();
    for (let i = 0; i < 4; i++) {
      await bench.refresh();
      bench.world.now += 5 * MINUTE;
      assert.equal(bench.db.movements.length, i === 0 ? 0 : 1);
    }
  });

  it('follows a chain of captures between two fills, naming each loser', async () => {
    const bench = withOutpost(1);
    for (const [from, to] of [
      [1, 2],
      [2, 3],
      [3, 1],
      [1, 2],
    ]) {
      bench.world.now += 6 * MINUTE;
      bench.world.move(KEY, from, to);
      await bench.refresh();
    }
    bench.world.now += 6 * MINUTE;
    new HourlyFill(bench).run();
    assert.deepEqual(ownersOf(bench), [
      [2, 1],
      [3, 2],
      [1, 3],
      [2, 1],
    ]);
  });

  it('records a retake within 2 hours even when the loss was not logged, the loser still having outposts', async () => {
    const bench = withOutpost(1);
    bench.world.players.get(1)!.castles.push([310, 310, 4]);
    bench.world.players.get(2)!.castles.push([320, 320, 4]);
    await bench.refresh();
    for (const [from, to] of [
      [1, 2],
      [2, 1],
      [1, 2],
    ]) {
      bench.world.now += 6 * MINUTE;
      bench.world.move(KEY, from, to);
      await bench.refresh();
    }
    assert.deepEqual(ownersOf(bench).slice(2), [
      [2, 1],
      [1, 2],
      [2, 1],
    ]);
  });

  it('leaves unknown, unranked and castleless players to the fill', async () => {
    const bench = filled(WEDNESDAY);
    const before = structuredClone(bench.db.players);
    bench.world.players.delete(4);
    bench.world.players.get(5)!.castles = [];
    Object.assign(bench.world.players.get(6)!, { might: 0, loot: 0, castles: [[600, 600, 1]] });
    bench.world.add(5000);
    assert.equal(await bench.refresh(), 'done');
    assert.deepEqual(bench.db.players, before);
    assert.equal(bench.db.movements.length, 0);
  });

  it('refuses a read where the outposts of the whole server vanished, and says so', async () => {
    const bench = rig(new World(WEDNESDAY).populate(400));
    bench.world.players.forEach((player) => player.castles.push([player.id, 700, 4]));
    new HourlyFill(bench).run();
    bench.world.players.forEach((player) => player.castles.pop());
    bench.world.now += MINUTE;
    for (let i = 0; i < 3; i++) await assert.rejects(bench.refresh(), /400 players changed at once/);
    assert.equal(bench.db.movements.length, 0);
    assert.equal(bench.store.reads.length, 3);
  });

  it('accepts the monthly reset of every monument at once', async () => {
    const monthly = Date.UTC(2026, 11, 1, 23, 30, 0);
    const bench = rig(new World(monthly - HOUR).populate(400));
    bench.world.players.forEach((player) => player.castles.push([player.id, 700, 26]));
    new HourlyFill(bench).run();
    bench.world.players.forEach((player) => player.castles.pop());
    bench.world.now = monthly;
    assert.equal(await bench.refresh(), 'done');
    assert.equal(bench.db.movements.length, 400);
  });
});

describe('light read: failures', () => {
  const broken: [string, (bench: Rig) => void, RegExp][] = [
    [
      'the game never answers',
      (b): void => void (b.world.tamper = (): unknown => ({ error: 'Timeout' })),
      /did not answer/,
    ],
    [
      'the bridge is down',
      (b): void => void (b.world.tamper = (): Error => new Error('ECONNREFUSED')),
      /did not answer/,
    ],
    [
      'the answer is not JSON',
      (b): void => void (b.world.tamper = (): unknown => '<html>502</html>'),
      /did not answer/,
    ],
    [
      'the answer belongs to another ranking',
      (b): void => void (b.world.tamper = (lt, bracket, sv): unknown => b.world.answer(lt === 2 ? 6 : 2, bracket, sv)),
      /did not answer/,
    ],
    [
      'the rows are broken',
      (b): void => void (b.world.tamper = (): unknown => ({ return_code: 0, content: { LR: 9, L: [null, 'x'] } })),
      /did not answer/,
    ],
    [
      'the same page comes back for ever',
      (b): void => void (b.world.tamper = (lt, bracket): unknown => b.world.answer(lt, bracket, 1)),
      /keeps answering/,
    ],
  ];
  for (const [label, breakIt, message] of broken) {
    it(`stores and writes nothing when ${label}`, async () => {
      const bench = filled(WEDNESDAY, 300);
      bench.world.players.get(7)!.castles = [[700, 700, 1]];
      breakIt(bench);
      await assert.rejects(bench.refresh(), message);
      assert.deepEqual(bench.store.live, []);
      assert.equal(bench.db.movements.length, 0);
    });
  }

  it('recovers from single failures anywhere in the read', async () => {
    const bench = filled(WEDNESDAY, 300);
    bench.world.tamper = (lt, bracket, _, call): unknown => {
      if (call % 5 === 0) return new Error('ECONNRESET');
      if (call % 7 === 0) return { error: 'Timeout' };
      return call % 11 === 0 ? bench.world.answer(lt, bracket, 1) : undefined;
    };
    assert.equal(await bench.refresh(), 'done');
    assert.equal(bench.store.live.length, 300);
  });

  it('gives up on a game so slow the read passes 15 minutes', async () => {
    const bench = filled(WEDNESDAY, 300);
    bench.world.pageMs = 29_000;
    const startedAt = bench.world.now;
    await assert.rejects(bench.refresh(), /more than 15 minutes/);
    assert.ok(bench.world.now - startedAt < MAX_PASS_MS + 2 * MINUTE);
  });

  for (const down of ['read', 'write'] as const) {
    it(`still updates castles when ClickHouse cannot ${down}, and reports it`, async () => {
      const bench = filled(WEDNESDAY);
      bench.world.players.get(7)!.castles = [[700, 700, 1]];
      bench.store.down = down;
      await assert.rejects(bench.refresh(), /clickhouse/);
      assert.equal(bench.db.movements.length, 1);
      bench.store.down = null;
      assert.equal(await bench.refresh(), 'done');
      assert.equal(bench.db.movements.length, 1);
    });
  }

  it('writes nothing when Postgres goes down at any statement of the write, then recovers', async () => {
    for (let failing = 1; failing <= 8; failing++) {
      const bench = filled(WEDNESDAY);
      bench.world.players.get(7)!.castles = [[700, 700, 1]];
      let statement = 0;
      bench.db.onStatement = (): void => {
        if (++statement === failing) bench.db.down = true;
      };
      await assert.rejects(bench.refresh(), /postgres/);
      assert.equal(bench.db.commits, 0);
      bench.db.down = false;
      bench.db.onStatement = (): void => undefined;
      assert.equal(await bench.refresh(), 'done');
      assert.equal(bench.db.movements.length, 1);
    }
  });

  it('does not read the game when Postgres is down before the read', async () => {
    const bench = filled(WEDNESDAY);
    bench.db.down = true;
    await assert.rejects(bench.refresh(), /postgres/);
    assert.equal(bench.world.calls, 0);
  });

  it('counts a write as done when Redis is down or never answers', async () => {
    for (const bump of [
      async (): Promise<void> => {
        throw new Error('ECONNREFUSED redis');
      },
      (): Promise<void> => new Promise(() => undefined),
    ]) {
      await withLogSpy(async (spy) => {
        const bench = rig(new World(WEDNESDAY).populate(30), SERVER, { bumpLiveVersion: bump });
        new HourlyFill(bench).run();
        bench.world.players.get(7)!.castles = [[700, 700, 1]];
        assert.equal(await bench.refresh(), 'done');
        assert.equal(bench.db.movements.length, 1);
        assert.match(String(spy.calls.logWarning.at(-1)), /not moved/);
        assert.deepEqual(bench.castleReads, []);
      });
    }
  });

  it('tells a fill from a failure', () => {
    assert.ok(new FillStarted() instanceof Error);
  });
});
