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

import { LiveScheduler, MAX_CYCLE_MS, MIN_REST_MS, RETRY_MS, RunOutcome, cycleMs } from '../../src/live-scheduler';

const MINUTE = 60_000;

interface Job {
  server: string;
  fastRefreshMinMinutes: number;
}

class Bench {
  public now = 0;
  public servers: Job[] | null;
  public readonly started: [string, number][] = [];
  public readonly open = new Map<string, (outcome: RunOutcome | Error) => void>();
  public readonly down = new Set<string>();
  public readonly scheduler: LiveScheduler<Job>;

  constructor(names: string[], maxRuns = 8) {
    this.servers = names.map((server) => ({ server, fastRefreshMinMinutes: 5 }));
    this.scheduler = new LiveScheduler<Job>(
      {
        servers: (): Job[] | null => this.servers,
        isDisconnected: async (): Promise<(server: Job) => boolean> => (server) => this.down.has(server.server),
        now: (): number => this.now,
        run: (server): Promise<RunOutcome> => {
          assert.ok(!this.open.has(server.server), `${server.server} was started twice at once`);
          this.started.push([server.server, this.now]);
          return new Promise((resolve, reject) => {
            this.open.set(server.server, (outcome) => {
              this.open.delete(server.server);
              if (outcome instanceof Error) reject(outcome);
              else resolve(outcome);
            });
          });
        },
      },
      maxRuns,
    );
  }

  public async at(ms: number): Promise<void> {
    this.now = ms;
    await this.scheduler.tick();
  }

  public async end(server: string, outcome: RunOutcome | Error = 'done'): Promise<void> {
    this.open.get(server)!(outcome);
    await new Promise((resolve) => setImmediate(resolve));
  }

  public startsOf(server: string): number[] {
    return this.started.filter(([name]) => name === server).map(([, at]) => at);
  }
}

describe('live scheduler: never two reads of one server', () => {
  it('waits for a read longer than its cycle, then rests a minute and catches nothing up', async () => {
    const bench = new Bench(['DE1']);
    for (let at = 0; at <= 27 * MINUTE; at += 15_000) await bench.at(at);
    assert.deepEqual(bench.startsOf('DE1'), [0]);
    await bench.end('DE1');
    await bench.at(27 * MINUTE + MIN_REST_MS - 1);
    assert.equal(bench.started.length, 1);
    await bench.at(27 * MINUTE + MIN_REST_MS);
    await bench.end('DE1');
    await bench.at(28 * MINUTE + 15_000);
    assert.equal(bench.started.length, 2);
  });

  it('starts nothing more when two ticks overlap', async () => {
    const bench = new Bench(['FR1']);
    await Promise.all([bench.scheduler.tick(), bench.scheduler.tick(), bench.scheduler.tick()]);
    assert.equal(bench.started.length, 1);
  });

  it('does not start a second read when the server is removed and added back during the first', async () => {
    const bench = new Bench(['FR1']);
    await bench.at(0);
    const listed = bench.servers;
    bench.servers = [];
    await bench.at(MINUTE);
    bench.servers = [{ server: 'FR1', fastRefreshMinMinutes: 7 }];
    await bench.at(10 * MINUTE);
    assert.equal(bench.started.length, 1);
    await bench.end('FR1');
    bench.servers = listed;
    await bench.at(20 * MINUTE);
    assert.equal(bench.started.length, 2);
  });

  it('forgets a removed server and stops reading it', async () => {
    const bench = new Bench(['FR1', 'CZ1']);
    await bench.at(0);
    await bench.end('FR1');
    await bench.end('CZ1');
    bench.servers = [{ server: 'CZ1', fastRefreshMinMinutes: 5 }];
    for (let at = MINUTE; at < 30 * MINUTE; at += MINUTE) await bench.at(at);
    assert.deepEqual(bench.startsOf('FR1'), [0]);
    assert.equal(bench.scheduler.trackedServers, 1);
  });

  it('keeps every timer when servers.xml cannot be read for a moment', async () => {
    const bench = new Bench(['FR1']);
    await bench.at(0);
    await bench.end('FR1');
    const listed = bench.servers;
    bench.servers = null;
    await bench.at(MINUTE);
    bench.servers = listed;
    await bench.at(2 * MINUTE);
    assert.equal(bench.started.length, 1);
  });
});

describe('live scheduler: servers do not wait for each other', () => {
  it('keeps the pace of a small server while another one hangs for ever', async () => {
    const bench = new Bench(['DE1', 'CZ1']);
    for (let at = 0; at < 60 * MINUTE; at += 15_000) {
      await bench.at(at);
      if (bench.open.has('CZ1')) await bench.end('CZ1');
    }
    assert.equal(bench.startsOf('DE1').length, 1);
    assert.equal(bench.startsOf('CZ1').length, 12);
  });

  it('keeps going when a server fails or throws every time', async () => {
    const bench = new Bench(['BAD', 'CZ1']);
    for (let at = 0; at < 30 * MINUTE; at += 15_000) {
      await bench.at(at);
      if (bench.open.has('BAD')) await bench.end('BAD', new Error('boom'));
      if (bench.open.has('CZ1')) await bench.end('CZ1');
    }
    assert.equal(bench.startsOf('BAD').length, 6);
    assert.equal(bench.startsOf('CZ1').length, 6);
  });

  it('never runs more reads at once than allowed, and serves the longest waiting first', async () => {
    const bench = new Bench(['A', 'B', 'C', 'D'], 2);
    await bench.at(0);
    assert.deepEqual([...bench.open.keys()], ['A', 'B']);
    await bench.end('A');
    await bench.at(5 * MINUTE);
    assert.deepEqual([...bench.open.keys()], ['B', 'C']);
  });

  it('retries a disconnected server a minute later without holding the others', async () => {
    const bench = new Bench(['OFF', 'CZ1']);
    bench.down.add('OFF');
    await bench.at(0);
    assert.deepEqual([...bench.open.keys()], ['CZ1']);
    bench.down.clear();
    await bench.at(MIN_REST_MS);
    assert.ok(bench.open.has('OFF'));
  });
});

describe('live scheduler: the cycle', () => {
  it('is five times the last read, from the declared minimum to 20 minutes', () => {
    assert.equal(cycleMs(5, 0), 5 * MINUTE);
    assert.equal(cycleMs(5, 30_000), 5 * MINUTE);
    assert.equal(cycleMs(5, 90_000), 7.5 * MINUTE);
    assert.equal(cycleMs(5, 10 * MINUTE), MAX_CYCLE_MS);
    assert.equal(cycleMs(15, 90_000), 15 * MINUTE);
    assert.equal(cycleMs(30, 10 * MINUTE), 30 * MINUTE);
  });

  it('follows the last full read, not one that failed or gave way to a fill', async () => {
    const bench = new Bench(['FR1']);
    await bench.at(0);
    bench.now = 2 * MINUTE;
    await bench.end('FR1');
    await bench.at(9.9 * MINUTE);
    assert.equal(bench.started.length, 1);
    await bench.at(10 * MINUTE);
    bench.now = 10 * MINUTE + 1000;
    await bench.end('FR1', 'failed');
    await bench.at(19.9 * MINUTE);
    assert.equal(bench.started.length, 2);
    await bench.at(20 * MINUTE);
    assert.equal(bench.started.length, 3);
  });

  for (const outcome of ['deferred', 'busy'] as const) {
    it(`tries again 30 seconds after a read that was ${outcome}`, async () => {
      const bench = new Bench(['FR1']);
      await bench.at(0);
      await bench.end('FR1', outcome);
      await bench.at(RETRY_MS - 1);
      assert.equal(bench.started.length, 1);
      await bench.at(RETRY_MS);
      assert.equal(bench.started.length, 2);
    });
  }
});

describe('live scheduler: the nightly restart of the game', () => {
  it('starts no read from 02:27 to 02:35 UTC, then reads at once', async () => {
    const bench = new Bench(['FR1']);
    const night = Date.UTC(2026, 11, 29, 2, 0);
    for (const minute of [27, 30, 34]) await bench.at(night + minute * MINUTE);
    assert.equal(bench.started.length, 0);
    await bench.at(night + 35 * MINUTE);
    assert.deepEqual(bench.startsOf('FR1'), [night + 35 * MINUTE]);
  });

  it('still reads right before the pause', async () => {
    const bench = new Bench(['FR1']);
    await bench.at(Date.UTC(2026, 11, 29, 2, 26, 59));
    assert.equal(bench.started.length, 1);
  });
});
