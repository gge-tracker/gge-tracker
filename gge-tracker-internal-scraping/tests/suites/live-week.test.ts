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

import { castleKey } from '../../src/castle-memory';
import { LiveServer } from '../../src/live-refresher';
import { LiveScheduler, RunOutcome } from '../../src/live-scheduler';
import { HOUR, HourlyFill, MINUTE, PARIS, Rig, SERVER, World, rig } from '../harness/live-world';

const START = Date.UTC(2026, 11, 16, 12, 0, 0);
const RESET = Date.UTC(2026, 11, 20, 23, 0, 0);
const END = START + 7 * 24 * HOUR;
const PLAYERS = 90;

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

class Week {
  public readonly bench: Rig;
  public captures = 0;
  public passes = 0;
  public readonly wrong: string[] = [];
  private readonly next = random(7);
  private resetDone = false;
  private minute = START;

  constructor() {
    const world = new World(START).populate(PLAYERS, (id) => id * 1_000_000);
    for (let id = 1; id <= PLAYERS; id++) world.players.get(id)!.castles.push([id, 700, 4], [id, 800, 4]);
    this.bench = rig(world);
    new HourlyFill(this.bench).run();
    world.onCall = (): void => this.live();
  }

  // The world keeps moving while a read walks its pages
  public live(): void {
    const { world } = this.bench;
    while (this.minute + MINUTE <= world.now) {
      this.minute += MINUTE;
      if (!this.resetDone && this.minute >= RESET) {
        this.resetDone = true;
        world.resetLoot();
      }
      this.act();
    }
  }

  private pick(): number {
    return 1 + Math.floor(this.next() * PLAYERS);
  }

  private act(): void {
    const { world } = this.bench;
    for (let id = 1; id <= PLAYERS; id++) {
      if (this.next() < 0.3) world.players.get(id)!.loot += Math.floor(this.next() * (id <= 4 ? 25_000_000 : 40_000));
    }
    if (this.next() < 0.05) this.capture();
    if (this.next() < 0.02) {
      const main = world.players.get(this.pick())!.castles.find((castle) => castle[2] === 1)!;
      main[0] = 1000 + Math.floor(this.next() * 200);
      main[1] = 1 + ((this.minute / MINUTE) % 1200);
    }
    if (this.next() < 0.01) {
      const player = world.players.get(this.pick())!;
      player.protectedUntil = player.protectedUntil > world.now ? 0 : world.now + 24 * HOUR;
    }
  }

  private capture(): void {
    const { players } = this.bench.world;
    const [from, to] = [this.pick(), this.pick()];
    const outpost = players.get(from)!.castles.find((castle) => castle[2] === 4);
    if (!outpost || from === to) return;
    this.captures++;
    this.bench.world.move(castleKey(outpost), from, to);
  }
}

let simulated: Promise<Week> | undefined;

function simulate(): Promise<Week> {
  simulated ??= runWeek();
  return simulated;
}

async function runWeek(): Promise<Week> {
  const week = new Week();
  const { world, db, store } = week.bench;
  const scheduler = new LiveScheduler(
    {
      servers: (): LiveServer[] => [SERVER],
      isDisconnected: async (): Promise<() => boolean> => () => false,
      now: (): number => world.now,
      run: async (): Promise<RunOutcome> => {
        week.passes++;
        const stored = store.live.length;
        const outcome = await week.bench.refresh();
        for (const row of store.live.slice(stored)) {
          const real = world.players.get(row.playerId)!.loot;
          if (row.point > real || row.point < real - 100_000_000)
            week.wrong.push(`${row.playerId} ${row.point} ${real}`);
        }
        return outcome;
      },
    },
    1,
  );
  let nextFill = START + HOUR;
  while (world.now < END) {
    week.live();
    if (world.now >= nextFill) {
      nextFill += HOUR;
      const fill = new HourlyFill(week.bench);
      fill.begin();
      world.now += 4 * MINUTE;
      week.live();
      fill.end();
      store.prune(world.now - 26 * HOUR);
    }
    await scheduler.tick();
    await scheduler.settled();
    world.now += 15_000;
  }
  week.live();
  assert.equal(db.leased, false);
  assert.equal(scheduler.trackedServers, 1);
  return week;
}

describe('one week of light reads every 5 minutes beside hourly fills', () => {
  it('matches the simulated game exactly', async () => {
    const week = await simulate();
    const { world, db, store } = week.bench;
    assert.ok(week.passes > 1500, `${week.passes} passes`);
    assert.ok(week.captures > 300, `${week.captures} captures`);
    assert.deepEqual(week.wrong, []);

    new HourlyFill(week.bench).run();
    for (const player of world.players.values()) {
      assert.deepEqual(
        new Set(db.players.get(player.id)!.castles!.map(castleKey)),
        new Set(player.castles.map(castleKey)),
      );
      assert.equal(store.hourly.filter((row) => row.playerId === player.id).at(-1)!.point, player.loot);
    }

    const live = db.movements.filter((movement) => movement.by === 'live').length;
    assert.ok(live > 0.8 * db.movements.length, `${live} of ${db.movements.length} movements found by the light read`);
  });

  it('records a history that replays without a hole or a double', async () => {
    const { db } = (await simulate()).bench;
    const owner = new Map<string, number>();
    for (let id = 1; id <= PLAYERS; id++) for (const y of [700, 800]) owner.set(`${id},${y}`, id);
    for (const movement of db.movements.filter((row) => row.castle_type === 4 && row.movement_type === 'add')) {
      const place = `${movement.position_x_new},${movement.position_y_new}`;
      assert.equal(movement.previous_owner_id, owner.get(place), `${place} at ${new Date(movement.at).toISOString()}`);
      assert.notEqual(owner.get(place), movement.player_id, `${place} recorded twice`);
      owner.set(place, movement.player_id);
    }
    const mains = new Map<number, string>();
    for (const row of db.movements.filter((movement) => movement.movement_type === 'move')) {
      const from = `${row.position_x_old},${row.position_y_old}`;
      if (mains.has(row.player_id)) assert.equal(mains.get(row.player_id), from);
      mains.set(row.player_id, `${row.position_x_new},${row.position_y_new}`);
    }
  });

  it('declares the reset the simulation uses', () => {
    assert.equal(PARIS.timezone, 'Europe/Paris');
  });
});
