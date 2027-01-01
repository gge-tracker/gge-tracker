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

import { DungeonDiscoveryBacklog } from '../../src/dungeon-discovery-backlog';
import {
  buildDungeonScanPlan,
  formatDuration,
  parseDungeonInitOptions,
  totalDurationMs,
} from '../../src/dungeon-scan-plan';
import { ExclusiveTask } from '../../src/exclusive-task';
import { ApiRequest } from '../harness/fake-api';
import { Sandbox, withSandbox } from '../harness/sandbox';

const WORLD = 1;
const DUNGEON_OBJECT_ID = '11';
const CASTLES = /SELECT castles_realm FROM players/;
const READY_DUNGEONS = /SELECT kid, position_x, position_y, global_available_at FROM dungeons/;
const INSERT_DUNGEONS = /INSERT INTO dungeons \(kid, position_x, position_y, global_available_at\)/;
const UPDATE_DUNGEONS = /UPDATE dungeons d/;
const INSERT_HISTORY = /INSERT INTO dungeons_history/;
const INSERT_COOLDOWNS = /INSERT INTO dungeon_player_cooldowns/;
const SCAN_PARAMETER = /INSERT INTO parameters|UPDATE parameters/;
const TRY_LOCK = /pg_try_advisory_lock/;
const UNLOCK = /pg_advisory_unlock/;
const PLAYER_COOLDOWN_SECONDS = 4 * 24 * 60 * 60;
const GLOBAL_COOLDOWN_SECONDS = 24 * 60 * 60;

const CURRENT_BOUNDARY_HOURS = 496539;
const PREVIOUS_BOUNDARY_HOURS = CURRENT_BOUNDARY_HOURS - 168;
const LONE_TILE_CASTLE = 555;
const LONE_TILE_ORIGIN = 505;

function realmCastles(...positions: [number, number][]): { rows: { castles_realm: unknown }[] } {
  return { rows: positions.map(([x, y]) => ({ castles_realm: [[WORLD, x, y, 12]] })) };
}

function discoveryStamp(sandbox: Sandbox): number | undefined {
  const written = sandbox.db.matching(SCAN_PARAMETER).find((query) => query.params[0] === 'dungeons_discovery');
  return written?.params[1] as number | undefined;
}

function scannedTiles(sandbox: Sandbox): [number, number][] {
  return sandbox.api
    .callsFor('gaa')
    .map((call): [number, number] => [Number(call.parameters.AX1), Number(call.parameters.AY1)]);
}

function runUnattended(sandbox: Sandbox): void {
  sandbox.setState('askConfirmation', async () => true);
}

function areaResponse(dungeons: unknown[][]): Record<string, unknown> {
  return { return_code: '0', content: { AI: dungeons } };
}

function dungeonAt(x: number, y: number, cooldown: number, playerId: number): unknown[] {
  return [DUNGEON_OBJECT_ID, x, y, 0, 0, cooldown, playerId];
}

const INIT_OPTIONS = { auto: true, zone: 101 };

function recordSleeps(sandbox: Sandbox): number[] {
  const sleeps: number[] = [];
  sandbox.setState('sleep', async (milliseconds: number) => void sleeps.push(milliseconds));
  return sleeps;
}

function castlesInKingdoms(...kids: number[]): {
  rows: { castles_realm: unknown }[];
} {
  return {
    rows: kids.map((kid) => ({ castles_realm: [[kid, 640, 640, 12]] })),
  };
}

function scannedKingdoms(sandbox: Sandbox): number[] {
  return [...new Set(sandbox.api.callsFor('gaa').map((call) => Number(call.parameters.KID)))];
}

function requestedArea(request: ApiRequest): [number, number, number, number] {
  const { AX1, AY1, AX2, AY2 } = request.parameters;
  return [Number(AX1), Number(AY1), Number(AX2), Number(AY2)];
}

function mapHolding(objects: unknown[][]): (request: ApiRequest) => Record<string, unknown> {
  return (request) => {
    const [x1, y1, x2, y2] = requestedArea(request);
    return areaResponse(
      objects.filter(([, x, y]) => Number(x) >= x1 && Number(x) <= x2 && Number(y) >= y1 && Number(y) <= y2),
    );
  };
}

function fortressOnEveryPosition(center: number, radius: number): unknown[][] {
  const side = Array.from({ length: 2 * radius + 1 }, (_, index) => center - radius + index);
  return side.flatMap((x) => side.map((y) => dungeonAt(x, y, 60, 1)));
}

function positionsOf(fortresses: unknown[][]): string[] {
  return fortresses.map(([, x, y]) => `${x}:${y}`).sort();
}

function storedPositions(sandbox: Sandbox): string[] {
  const stored: string[] = [];
  for (const { params } of sandbox.db.matching(INSERT_DUNGEONS)) {
    for (let index = 0; index < params.length; index += 4) stored.push(`${params[index + 1]}:${params[index + 2]}`);
  }
  return stored.sort();
}

describe('initDungeons', () => {
  it('does nothing when no player has a castle of realm 12', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, {
        rows: [{ castles_realm: [[WORLD, 500, 500, 3]] }, { castles_realm: [[WORLD, 5, 5]] }, { castles_realm: null }],
      });
      await sandbox.call('initDungeons', INIT_OPTIONS);
      assert.deepEqual(sandbox.api.callsFor('gaa'), []);
      assert.deepEqual(sandbox.db.matching(INSERT_DUNGEONS), []);
    });
  });

  it('stops before scanning when the operator declines, even in auto mode', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.setState('askConfirmation', async () => false);
      sandbox.db.when(CASTLES, castlesInKingdoms(1, 2, 3));
      await sandbox.call('initDungeons', INIT_OPTIONS);
      assert.deepEqual(sandbox.api.callsFor('gaa'), []);
      assert.deepEqual(sandbox.db.matching(INSERT_DUNGEONS), []);
    });
  });

  it('scans a margin of 202 tiles around the castles, in 101x101 squares by default', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(WORLD));
      sandbox.api.on('gaa', () => areaResponse([]));
      await sandbox.call('initDungeons', INIT_OPTIONS);

      const tiles = scannedTiles(sandbox);
      assert.equal(Math.min(...tiles.map(([x]) => x)), 404, '640 - 202 rounded down to a multiple of 101');
      assert.equal(Math.min(...tiles.map(([, y]) => y)), 404);
      for (const call of sandbox.api.callsFor('gaa')) {
        assert.equal(Number(call.parameters.AX2) - Number(call.parameters.AX1), 100);
      }
    });
  });

  it('asks once in auto mode, and once per kingdom otherwise', async () => {
    for (const [auto, expected] of [
      [true, 1],
      [false, 3],
    ] as const) {
      await withSandbox({}, async (sandbox) => {
        let questions = 0;
        sandbox.setState('askConfirmation', async () => ++questions > 0);
        const sleeps = recordSleeps(sandbox);
        sandbox.db.when(CASTLES, castlesInKingdoms(1, 2, 3));
        sandbox.api.on('gaa', () => areaResponse([]));
        await sandbox.call('initDungeons', { auto, zone: 101 });
        assert.equal(questions, expected);
        assert.deepEqual(scannedKingdoms(sandbox), [2, 1, 3]);
        assert.equal(sleeps.filter((ms) => ms === 60_000).length, 2, 'one cooldown between two kingdoms');
      });
    }
  });

  it('keeps the scanned kingdoms when the operator declines the next one', async () => {
    await withSandbox({}, async (sandbox) => {
      let questions = 0;
      sandbox.setState('askConfirmation', async () => ++questions === 1);
      sandbox.db.when(CASTLES, castlesInKingdoms(1, 2));
      sandbox.api.on('gaa', mapHolding([dungeonAt(700, 710, 60, 1)]));
      await sandbox.call('initDungeons', { auto: false, zone: 101 });
      assert.deepEqual(scannedKingdoms(sandbox), [2]);
      assert.equal(sandbox.db.one(INSERT_DUNGEONS).params[0], 2);
    });
  });

  it('keeps only object 11 and dates its cooldown from the moment it was read', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(WORLD));
      sandbox.api.on('gaa', mapHolding([dungeonAt(700, 710, 3600, 42), ['12', 701, 711, 0, 0, 60, 43]]));
      await sandbox.call('initDungeons', INIT_OPTIONS);
      const insert = sandbox.db.one(INSERT_DUNGEONS);
      assert.deepEqual(insert.params, [WORLD, 700, 710, new Date(sandbox.now.getTime() + 3600 * 1000)]);
    });
  });

  it('marks the week as discovered once every kingdom is stored, so the worker does not scan it all again', async () => {
    for (const [answers, expected] of [
      [[true, true], CURRENT_BOUNDARY_HOURS],
      [[true, false], undefined],
    ] as const) {
      await withSandbox({}, async (sandbox) => {
        let question = 0;
        sandbox.setState('askConfirmation', async () => answers[question++]);
        sandbox.db.when(CASTLES, castlesInKingdoms(1, 2));
        sandbox.api.on('gaa', mapHolding([dungeonAt(700, 710, 60, 1)]));
        await sandbox.call('initDungeons', { auto: false, zone: 101 });
        assert.equal(discoveryStamp(sandbox), expected);
      });
    }
  });

  it('stops at the first bridge error and stores nothing, finished kingdoms included', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(1, 2, 3));
      let failures = 0;
      sandbox.api.on('gaa', (request: ApiRequest) => {
        if (Number(request.parameters.KID) === 2) return mapHolding([dungeonAt(700, 710, 60, 1)])(request);
        failures++;
        throw new Error('Request failed with status code 500');
      });
      await assert.rejects(async () => sandbox.call('initDungeons', INIT_OPTIONS), /status code 500/);
      assert.equal(failures, 1);
      assert.deepEqual(scannedKingdoms(sandbox), [2, 1]);
      assert.deepEqual(sandbox.db.matching(INSERT_DUNGEONS), []);
      assert.equal(sandbox.db.matching(UNLOCK).length, 1, 'the lock is released');
    });
  });

  it('asks a silent tile once, then gives up on the first quarter that stays silent twice', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(WORLD));
      sandbox.api.on('gaa', (_request: ApiRequest, callIndex: number) =>
        callIndex === 1 ? areaResponse([]) : { return_code: '-1' },
      );
      await assert.rejects(async () => sandbox.call('initDungeons', INIT_OPTIONS), /never answered/);
      const tiles = scannedTiles(sandbox);
      assert.deepEqual(tiles, [
        [404, 404],
        [404, 404],
        [455, 404],
        [455, 404],
      ]);
      assert.deepEqual(sandbox.db.matching(INSERT_DUNGEONS), []);
    });
  });

  it('reads a tile that never answers whole as four quarters covering it exactly', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(WORLD));
      const quarters: number[][] = [];
      sandbox.api.on('gaa', (request: ApiRequest) => {
        const [x1, y1, x2, y2] = ['AX1', 'AY1', 'AX2', 'AY2'].map((key) => Number(request.parameters[key]));
        const isInsideTile = x1 >= 505 && x2 <= 605 && y1 >= 505 && y2 <= 605;
        if (!isInsideTile) return areaResponse([]);
        if (x2 - x1 === 100) return { return_code: '-1' };
        quarters.push([x1, y1, x2, y2]);
        return areaResponse([dungeonAt(x1, y1, 60, 1)]);
      });
      await sandbox.call('initDungeons', INIT_OPTIONS);
      assert.deepEqual(quarters, [
        [505, 505, 555, 555],
        [556, 505, 605, 555],
        [505, 556, 555, 605],
        [556, 556, 605, 605],
      ]);
      assert.equal(sandbox.db.one(INSERT_DUNGEONS).params.length / 4, 4, 'one dungeon stored per quarter');
    });
  });

  it('rolls everything back when a kingdom cannot be stored', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(1, 2));
      sandbox.db.when(INSERT_DUNGEONS, { error: new Error('disk full') });
      sandbox.api.on('gaa', mapHolding([dungeonAt(700, 710, 60, 1)]));
      await assert.rejects(async () => sandbox.call('initDungeons', INIT_OPTIONS), /disk full/);
      assert.equal(sandbox.db.matching(/^ROLLBACK$/).length, 1);
      assert.equal(sandbox.db.matching(/^COMMIT$/).length, 0);
    });
  });

  it('refuses to run while another dungeon job holds the lock', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(WORLD));
      sandbox.db.when(TRY_LOCK, { rows: [{ acquired: false }] });
      await assert.rejects(async () => sandbox.call('initDungeons', INIT_OPTIONS), /another dungeon job/);
      assert.deepEqual(sandbox.api.callsFor('gaa'), []);
    });
  });
});

describe('initDungeons never forgets a fortress', () => {
  const CASTLE = 640;
  const fortresses = fortressOnEveryPosition(CASTLE, 60);
  const everyPosition = positionsOf(fortresses);
  const answer = mapHolding(fortresses);

  for (const zone of [33, 50, 101, 200]) {
    it(`stores a fortress on every position around a castle, once each, in ${zone}x${zone} squares`, async () => {
      await withSandbox({}, async (sandbox) => {
        runUnattended(sandbox);
        sandbox.db.when(CASTLES, castlesInKingdoms(WORLD));
        sandbox.api.on('gaa', answer);
        await sandbox.call('initDungeons', { auto: true, zone });
        assert.deepEqual(storedPositions(sandbox), everyPosition);
      });
    });

    it(`stores them all when no ${zone}x${zone} square ever answers whole`, async () => {
      await withSandbox({}, async (sandbox) => {
        runUnattended(sandbox);
        sandbox.db.when(CASTLES, castlesInKingdoms(WORLD));
        sandbox.api.on('gaa', (request: ApiRequest) => {
          const [x1, , x2] = requestedArea(request);
          return x2 - x1 + 1 === zone ? { return_code: '-1' } : answer(request);
        });
        await sandbox.call('initDungeons', { auto: true, zone });
        assert.deepEqual(storedPositions(sandbox), everyPosition);
      });
    });
  }

  it('stores the fortresses of all three kingdoms', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(1, 2, 3));
      sandbox.api.on('gaa', (request: ApiRequest) => {
        const kid = Number(request.parameters.KID);
        return mapHolding([dungeonAt(600 + kid, 650, 60, 1)])(request);
      });
      await sandbox.call('initDungeons', INIT_OPTIONS);
      const stored = sandbox.db.matching(INSERT_DUNGEONS).map(({ params }) => params.slice(0, 3));
      assert.deepEqual(stored.sort(), [
        [1, 601, 650],
        [2, 602, 650],
        [3, 603, 650],
      ]);
    });
  });

  it('asks again when it receives the late answer of another square', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(WORLD));
      let previous: ApiRequest | null = null;
      let misdelivered = 0;
      sandbox.api.on('gaa', (request: ApiRequest) => {
        const late = previous;
        previous = request;
        const isNewSquare = late !== null && late.url !== request.url;
        const lateAnswer = isNewSquare ? answer(late) : null;
        if (!lateAnswer || (lateAnswer.content as { AI: unknown[] }).AI.length === 0) return answer(request);
        misdelivered++;
        return lateAnswer;
      });
      await sandbox.call('initDungeons', INIT_OPTIONS);
      assert.ok(misdelivered > 0);
      assert.deepEqual(storedPositions(sandbox), everyPosition);
    });
  });

  it('stores nothing rather than an incomplete map when an answer carries no object list', async () => {
    await withSandbox({}, async (sandbox) => {
      runUnattended(sandbox);
      sandbox.db.when(CASTLES, castlesInKingdoms(WORLD));
      sandbox.api.on('gaa', (request: ApiRequest) => {
        const [x1, y1] = requestedArea(request);
        return x1 >= 606 && x1 <= 706 && y1 >= 606 && y1 <= 706 ? { return_code: '0', content: {} } : answer(request);
      });
      await assert.rejects(async () => sandbox.call('initDungeons', INIT_OPTIONS), /tile 606:606/);
      assert.deepEqual(storedPositions(sandbox), []);
    });
  });
});

function assertCovers(starts: number[], castlePositions: number[], zone: number, label: string): void {
  const first = Math.max(0, Math.min(...castlePositions) - 202);
  const last = Math.min(1286, Math.max(...castlePositions) + 202);
  for (let position = first; position <= last; position++) {
    const readers = starts.filter((start) => position >= start && position < start + zone).length;
    assert.equal(readers, 1, `${label}: position ${position} is read ${readers} times`);
  }
}

describe('dungeon scan plan', () => {
  const castles = [
    { x: 506, y: 493 },
    { x: 760, y: 773 },
  ];

  it('draws a pause of 1 to 5 seconds for each tile and announces their exact sum', () => {
    const plan = buildDungeonScanPlan(2, castles, 101);
    assert.equal(plan.tiles.length, 56);
    assert.ok(plan.tiles.every(({ intervalMs }) => intervalMs >= 1000 && intervalMs <= 5000));
    assert.ok(new Set(plan.tiles.slice(0, 7).map(({ intervalMs }) => intervalMs)).size > 1, 'not one pause per row');
    const sum = plan.tiles.reduce((total, { intervalMs }) => total + intervalMs, 0);
    assert.equal(plan.durationMs, sum);
    assert.equal(totalDurationMs([plan, plan, plan]), 3 * sum + 120_000);
  });

  it('covers the same ground with another zone', () => {
    const plan = buildDungeonScanPlan(2, castles, 50);
    assert.ok(plan.minX <= 304 && plan.maxX >= 962 && plan.minY <= 291 && plan.maxY >= 975);
    assert.equal(plan.tiles.length, ((plan.maxX - plan.minX) / 50) * ((plan.maxY - plan.minY) / 50));
  });

  it('reads every position within 202 tiles of the outermost castles exactly once, for every zone', () => {
    const layouts = [
      castles,
      [{ x: 640, y: 640 }],
      [{ x: 303, y: 404 }],
      [
        { x: 0, y: 0 },
        { x: 1286, y: 1286 },
      ],
    ];
    for (const layout of layouts) {
      for (let zone = 10; zone <= 200; zone++) {
        const { tiles } = buildDungeonScanPlan(1, layout, zone);
        const columns = [...new Set(tiles.map(({ x }) => x))];
        const rows = [...new Set(tiles.map(({ y }) => y))];
        const label = `zone ${zone}, castles ${JSON.stringify(layout)}`;
        assert.equal(
          new Set(tiles.map(({ x, y }) => `${x}:${y}`)).size,
          tiles.length,
          `${label}: a tile is read twice`,
        );
        assert.equal(tiles.length, columns.length * rows.length, `${label}: the grid has a hole`);
        assertCovers(
          columns,
          layout.map(({ x }) => x),
          zone,
          `${label}, x`,
        );
        assertCovers(
          rows,
          layout.map(({ y }) => y),
          zone,
          `${label}, y`,
        );
      }
    }
  });

  it('writes durations the way an operator reads them', () => {
    assert.deepEqual([0, 41_000, 60_000, 185_400, 3_605_000].map(formatDuration), [
      '0s',
      '41s',
      '1m 0s',
      '3m 5s',
      '1h 0m 5s',
    ]);
  });

  it('reads its options and refuses anything else', () => {
    assert.deepEqual(parseDungeonInitOptions([]), { auto: false, zone: 101 });
    assert.deepEqual(parseDungeonInitOptions(['auto', 'zone=50']), {
      auto: true,
      zone: 50,
    });
    assert.deepEqual(parseDungeonInitOptions(['--zone=80', '--auto']), {
      auto: true,
      zone: 80,
    });
    for (const wrong of ['atuo', 'zone=5', 'zone=abc', 'zone=500']) {
      assert.throws(() => parseDungeonInitOptions([wrong]));
    }
  });
});

describe('dungeon discovery backlog', () => {
  const HOUR = 60 * 60 * 1000;
  const squares = [{ kid: 1, x: 606, y: 606 }];

  it('waits an hour, then hands back only the squares left', () => {
    const backlog = new DungeonDiscoveryBacklog();
    assert.equal(backlog.isWaiting('E4KAR1', 0), false);
    backlog.postpone('E4KAR1', 10, squares, 0);
    assert.equal(backlog.isWaiting('E4KAR1', HOUR - 1), true);
    assert.equal(backlog.isWaiting('E4KAR1', HOUR), false);
    assert.equal(backlog.isWaiting('FR1', 0), false);
    assert.deepEqual(backlog.squaresLeft('E4KAR1', 10), squares);
  });

  it('forgets them when a new week starts or the pass completed', () => {
    const backlog = new DungeonDiscoveryBacklog();
    backlog.postpone('E4KAR1', 10, squares, 0);
    assert.deepEqual(backlog.squaresLeft('E4KAR1', 178), [], 'a new week reads the whole area');
    backlog.clear('E4KAR1');
    assert.equal(backlog.isWaiting('E4KAR1', 0), false);
    assert.deepEqual(backlog.squaresLeft('E4KAR1', 10), []);
  });
});

describe('updateDungeonsList', () => {
  const readyRow = { kid: WORLD, position_x: 700, position_y: 710, global_available_at: new Date(0) };

  it('does nothing when no dungeon has come off cooldown', async () => {
    await withSandbox({}, async (sandbox) => {
      await sandbox.call('updateDungeonsList');
      assert.deepEqual(sandbox.api.callsFor('gaa'), []);
      assert.deepEqual(sandbox.db.matching(UPDATE_DUNGEONS), []);
    });
  });

  it('writes the global cooldown, the history and the per-player cooldown together', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 7200, 55)]));
      await sandbox.call('updateDungeonsList');

      const globalAvailable = new Date(sandbox.now.getTime() + 7200 * 1000);
      const playerAvailable = new Date(sandbox.now.getTime() + (7200 + PLAYER_COOLDOWN_SECONDS) * 1000);
      const attackedAt = new Date(sandbox.now.getTime() - (GLOBAL_COOLDOWN_SECONDS - 7200) * 1000);
      assert.deepEqual(sandbox.db.one(UPDATE_DUNGEONS).params, [globalAvailable, WORLD, 700, 710]);
      assert.deepEqual(sandbox.db.one(INSERT_HISTORY).params, [WORLD, 700, 710, 55, attackedAt]);
      assert.deepEqual(sandbox.db.one(INSERT_COOLDOWNS).params, [WORLD, 700, 710, 55, playerAvailable]);
    });
  });

  it('asks the game for the single tile of each dungeon by default', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 7200, 55)]));
      await sandbox.call('updateDungeonsList');
      const { KID, AX1, AY1, AX2, AY2 } = sandbox.api.callsFor('gaa')[0].parameters;
      assert.deepEqual([KID, AX1, AY1, AX2, AY2].map(Number), [WORLD, 700, 710, 700, 710]);
    });
  });

  it('asks for the 13x13 square around each dungeon when the single tile scan is off', async () => {
    await withSandbox({ env: { DUNGEON_SINGLE_TILE_SCAN: 'false' } }, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 7200, 55)]));
      await sandbox.call('updateDungeonsList');
      const { KID, AX1, AY1, AX2, AY2 } = sandbox.api.callsFor('gaa')[0].parameters;
      assert.deepEqual([KID, AX1, AY1, AX2, AY2].map(Number), [WORLD, 689, 702, 701, 714]);
    });
  });

  it('counts a dungeon it saw but skips one that is already available', async () => {
    await withSandbox({ env: { DUNGEON_SINGLE_TILE_SCAN: 'false' } }, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 0, 55), dungeonAt(701, 711, 60, 56)]));
      await sandbox.call('updateDungeonsList');

      assert.equal(sandbox.state('DB_UPDATES').playersCreated, 2, 'both dungeons were observed');
      assert.deepEqual(
        sandbox.db.one(INSERT_HISTORY).params,
        [WORLD, 701, 711, 56, new Date(sandbox.now.getTime() - (GLOBAL_COOLDOWN_SECONDS - 60) * 1000)],
        'only the one on cooldown is written',
      );
    });
  });

  it('dates the attack at the sweep when the timer runs past the 24h global cooldown', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, GLOBAL_COOLDOWN_SECONDS + 600, 55)]));
      await sandbox.call('updateDungeonsList');
      assert.equal((sandbox.db.one(INSERT_HISTORY).params[4] as Date).getTime(), sandbox.now.getTime());
    });
  });

  it('dates the attack at the sweep when the timer puts it before the dungeon came off cooldown', async () => {
    await withSandbox({}, async (sandbox) => {
      const cameBackAt = new Date(sandbox.now.getTime() - 60 * 1000);
      sandbox.db.when(READY_DUNGEONS, { rows: [{ ...readyRow, global_available_at: cameBackAt }] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 7200, 55)]));
      await sandbox.call('updateDungeonsList');
      assert.equal((sandbox.db.one(INSERT_HISTORY).params[4] as Date).getTime(), sandbox.now.getTime());
    });
  });

  it('dates the attack at the return from cooldown when the timer is a few seconds early', async () => {
    await withSandbox({}, async (sandbox) => {
      const remaining = GLOBAL_COOLDOWN_SECONDS - 60;
      const cameBackAt = new Date(sandbox.now.getTime() - 58 * 1000);
      sandbox.db.when(READY_DUNGEONS, { rows: [{ ...readyRow, global_available_at: cameBackAt }] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, remaining, 55)]));
      await sandbox.call('updateDungeonsList');
      assert.equal((sandbox.db.one(INSERT_HISTORY).params[4] as Date).getTime(), cameBackAt.getTime());
    });
  });

  it('records how many dungeons the scan is about to write', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 60, 1), dungeonAt(701, 711, 60, 2)]));
      await sandbox.call('updateDungeonsList');
      const parameter = sandbox.db.matching(SCAN_PARAMETER).at(-1);
      assert.ok(parameter, 'the scan size is stored as a parameter');
      assert.ok(parameter!.params.includes(2));
    });
  });

  it('stops the whole sweep and warns Discord when the game answers -1', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow, { ...readyRow, position_x: 800 }] });
      sandbox.api.on('gaa', () => ({ return_code: '-1', content: {} }));
      await sandbox.call('updateDungeonsList');

      assert.equal(sandbox.api.callsFor('gaa').length, 1, 'the sweep stops at the first bad answer');
      const warnings = sandbox.outbound.filter((call) => call.url === 'http://discord.test/webhook');
      assert.equal(warnings.length, 1);
      assert.deepEqual(sandbox.db.matching(UPDATE_DUNGEONS), []);
    });
  });

  it('counts a critical error on a bad answer when no webhook is configured', async () => {
    await withSandbox({ env: { WEBHOOK_URL: '' } }, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => ({ return_code: '-1', content: {} }));
      await sandbox.call('updateDungeonsList');
      assert.equal(sandbox.state('DB_UPDATES').criticalErrors, 1);
      assert.deepEqual(
        sandbox.outbound.filter((call) => call.url === 'http://discord.test/webhook'),
        [],
      );
    });
  });

  it('counts a critical error and writes nothing when the game cannot be reached', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => {
        throw new Error('the bridge is down');
      });
      await sandbox.call('updateDungeonsList');
      assert.equal(sandbox.state('DB_UPDATES').criticalErrors, 1);
      assert.deepEqual(sandbox.db.matching(UPDATE_DUNGEONS), []);
    });
  });

  it('bumps the scan version so the API drops what it cached for this server', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 60, 1)]));
      await sandbox.call('updateDungeonsList');
      assert.equal(sandbox.redis.store.get('dungeon-version:TEST1'), '1');
    });
  });

  it('bumps the scan version under the API server name, not the scraping section', async () => {
    const serversFile = join(mkdtempSync(join(tmpdir(), 'dungeon-version-')), 'servers.xml');
    writeFileSync(
      serversFile,
      `<root><servers><server><name>E4K_DE1</name><kind>e4k</kind><zone>EmpirefourkingdomsExGG</zone>
        <scraping><section>E4KDE1</section><dungeon>true</dungeon></scraping></server></servers></root>`,
    );
    await withSandbox({ server: 'E4KDE1', env: { SERVERS_FILE: serversFile } }, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow] });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 60, 1)]));
      await sandbox.call('updateDungeonsList');
      assert.equal(sandbox.redis.store.get('dungeon-version:E4K_DE1'), '1');
      assert.equal(sandbox.redis.store.get('dungeon-version:E4KDE1'), undefined);
    });
  });

  it('leaves the scan version alone when the sweep aborted', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, { rows: [readyRow, { ...readyRow, position_x: 800 }] });
      sandbox.api.on('gaa', () => ({ return_code: '-1', content: {} }));
      await sandbox.call('updateDungeonsList');
      assert.equal(sandbox.redis.store.get('dungeon-version:TEST1'), undefined);
    });
  });
});

describe('isDungeonDiscoveryDue', () => {
  it('is due when the server has never run a discovery', async () => {
    await withSandbox({}, async (sandbox) => {
      assert.equal(await sandbox.call('isDungeonDiscoveryDue'), true);
    });
  });

  it('is due when the stamp predates the current weekly boundary', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(/SELECT value FROM parameters/, { rows: [{ value: PREVIOUS_BOUNDARY_HOURS }] });
      assert.equal(await sandbox.call('isDungeonDiscoveryDue'), true);
    });
  });

  it('is not due again inside the same week', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(/SELECT value FROM parameters/, { rows: [{ value: CURRENT_BOUNDARY_HOURS }] });
      assert.equal(await sandbox.call('isDungeonDiscoveryDue'), false);
    });
  });

  it('reads the stamp of this server only', async () => {
    await withSandbox({}, async (sandbox) => {
      await sandbox.call('isDungeonDiscoveryDue');
      assert.deepEqual(sandbox.db.one(/SELECT value FROM parameters/).params, ['dungeons_discovery']);
    });
  });
});

describe('discoverNewDungeons', () => {
  it('rescans settled territory, so a dungeon spawned next to a known one is still found', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([LONE_TILE_CASTLE, LONE_TILE_CASTLE]));
      sandbox.api.on('gaa', () =>
        areaResponse([dungeonAt(LONE_TILE_CASTLE + 5, LONE_TILE_CASTLE, 60, 7), dungeonAt(570, 540, 60, 8)]),
      );
      await sandbox.call('discoverNewDungeons');
      assert.deepEqual(scannedTiles(sandbox), [[LONE_TILE_ORIGIN, LONE_TILE_ORIGIN]]);
      const inserted = sandbox.db.one(INSERT_DUNGEONS).params;
      assert.deepEqual([inserted[5], inserted[6]], [570, 540], 'the new dungeon is inserted next to the known one');
      assert.match(
        sandbox.db.one(INSERT_DUNGEONS).sql,
        /ON CONFLICT DO NOTHING/,
        'a dungeon already stored is left as it is',
      );
    });
  });

  it('asks for a 100-wide window on the realm of the castle', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([LONE_TILE_CASTLE, LONE_TILE_CASTLE]));
      sandbox.api.on('gaa', () => areaResponse([]));
      await sandbox.call('discoverNewDungeons');
      const call = sandbox.api.callsFor('gaa')[0];
      assert.equal(Number(call.parameters.KID), WORLD);
      assert.equal(Number(call.parameters.AX2) - Number(call.parameters.AX1), 100);
      assert.equal(Number(call.parameters.AY2) - Number(call.parameters.AY1), 100);
    });
  });

  it('scans a tile once when several castles share it', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([550, 550], [560, 560], [545, 552]));
      sandbox.api.on('gaa', () => areaResponse([]));
      await sandbox.call('discoverNewDungeons');
      const tiles = scannedTiles(sandbox).map((tile) => tile.join(','));
      assert.deepEqual([...new Set(tiles)].sort(), tiles.sort(), 'no tile is requested twice');
    });
  });

  it('inserts what it finds and keeps the cooldown the game reports', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([LONE_TILE_CASTLE, LONE_TILE_CASTLE]));
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(560, 550, 3600, 42), ['12', 561, 551, 0, 0, 60, 43]]));
      await sandbox.call('discoverNewDungeons');
      const insert = sandbox.db.one(INSERT_DUNGEONS);
      assert.deepEqual(insert.params, [WORLD, 560, 550, new Date(sandbox.now.getTime() + 3600 * 1000)]);
    });
  });

  it('covers every settled tile of a server that was never initialised', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([200, 200], [900, 900]));
      sandbox.api.on('gaa', () => areaResponse([]));
      await sandbox.call('discoverNewDungeons');
      const tiles = scannedTiles(sandbox);
      assert.ok(tiles.some(([x, y]) => x === 101 && y === 101));
      assert.ok(tiles.some(([x, y]) => x === 909 && y === 909));
      assert.equal(tiles.length, 8, 'four tiles around each of the two castles');
    });
  });

  it('ignores castles of another realm or another kind', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, {
        rows: [
          { castles_realm: [[4, 555, 555, 12]] },
          { castles_realm: [[WORLD, 555, 555, 3]] },
          { castles_realm: [[WORLD, 555, 555]] },
          { castles_realm: null },
        ],
      });
      await sandbox.call('discoverNewDungeons');
      assert.deepEqual(sandbox.api.callsFor('gaa'), []);
    });
  });

  it('stamps the weekly boundary it just completed', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([LONE_TILE_CASTLE, LONE_TILE_CASTLE]));
      sandbox.api.on('gaa', () => areaResponse([]));
      assert.equal(await sandbox.call('discoverNewDungeons'), true);
      assert.equal(discoveryStamp(sandbox), CURRENT_BOUNDARY_HOURS);
    });
  });

  it('leaves the stamp alone when the bridge never answered, so the next cycle retries', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([200, 200], [900, 900]));
      sandbox.api.on('gaa', () => {
        throw new Error('the bridge is down');
      });
      assert.equal(await sandbox.call('discoverNewDungeons'), false, 'the caller is told the week is not done');
      assert.equal(discoveryStamp(sandbox), undefined);
      assert.deepEqual(sandbox.db.matching(INSERT_DUNGEONS), []);
      assert.equal(sandbox.state<{ criticalErrors: number }>('DB_UPDATES').criticalErrors, 1);
    });
  });

  it('reads a silent square as four quarters and keeps what they hold', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([LONE_TILE_CASTLE, LONE_TILE_CASTLE]));
      const answer = mapHolding([dungeonAt(560, 550, 120, 7)]);
      sandbox.api.on('gaa', (request: ApiRequest, callIndex: number) =>
        callIndex === 0 ? { return_code: '-1', content: {} } : answer(request),
      );
      assert.equal(await sandbox.call('discoverNewDungeons'), true);
      assert.equal(sandbox.api.callsFor('gaa').length, 5, 'the whole square once, then its quarters');
      assert.equal(sandbox.db.one(INSERT_DUNGEONS).params[1], 560);
      assert.equal(discoveryStamp(sandbox), CURRENT_BOUNDARY_HOURS);
    });
  });

  it('pauses 1 to 3 seconds between two squares', async () => {
    await withSandbox({}, async (sandbox) => {
      const sleeps = recordSleeps(sandbox);
      sandbox.db.when(CASTLES, realmCastles([200, 200], [900, 900]));
      sandbox.api.on('gaa', () => areaResponse([]));
      await sandbox.call('discoverNewDungeons');
      assert.equal(sleeps.length, 7, 'eight squares');
      assert.ok(sleeps.every((milliseconds) => milliseconds >= 1000 && milliseconds <= 3000));
    });
  });

  it('pauses 4 to 7 seconds on E4K, between squares and between the quarters of a silent one', async () => {
    await withSandbox({ server: 'E4KDE1' }, async (sandbox) => {
      const sleeps = recordSleeps(sandbox);
      sandbox.db.when(CASTLES, realmCastles([200, 200], [900, 900]));
      sandbox.api.on('gaa', (request: ApiRequest, callIndex: number) =>
        callIndex <= 1 ? { return_code: '-1' } : areaResponse([]),
      );
      assert.equal(await sandbox.call('discoverNewDungeons'), true);
      assert.equal(sleeps.length, 12, 'seven between squares, four before quarters, one before the retry');
      assert.ok(sleeps.every((milliseconds) => milliseconds >= 4000 && milliseconds <= 7000));
    });
  });

  it('asks only for the squares it is given, then stamps the week', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.api.on('gaa', () => areaResponse([]));
      assert.equal(await sandbox.call('discoverNewDungeons', [{ kid: 2, x: 606, y: 505 }]), true);
      assert.deepEqual(scannedTiles(sandbox), [[606, 505]]);
      assert.deepEqual(scannedKingdoms(sandbox), [2]);
      assert.equal(discoveryStamp(sandbox), CURRENT_BOUNDARY_HOURS);
    });
  });

  it('stops at once when the account is disconnected, and leaves the rest for later', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([200, 200], [900, 900]));
      const answer = mapHolding([dungeonAt(110, 110, 60, 7)]);
      sandbox.api.on('gaa', (request: ApiRequest, callIndex: number) => {
        if (callIndex > 0) throw new Error('Request failed with status code 500');
        return answer(request);
      });
      assert.equal(await sandbox.call('discoverNewDungeons'), false);
      assert.equal(sandbox.api.callsFor('gaa').length, 2);
      assert.equal(sandbox.db.one(INSERT_DUNGEONS).params[1], 110, 'what answered is stored');
      assert.equal(sandbox.state<unknown[]>('dungeonSquaresLeft').length, 7);
    });
  });

  it('stops after three silent squares in a row, and puts them behind the unread ones', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([200, 200], [900, 900]));
      sandbox.api.on('gaa', () => ({ return_code: '-1' }));
      assert.equal(await sandbox.call('discoverNewDungeons'), false);
      assert.equal(sandbox.api.callsFor('gaa').length, 9, 'one whole square and one quarter twice, three times');
      const left = sandbox.state<{ x: number; y: number }[]>('dungeonSquaresLeft').map(({ x, y }) => `${x}:${y}`);
      const [first] = scannedTiles(sandbox).map(([x, y]) => `${x}:${y}`);
      assert.equal(left.length, 8);
      assert.equal(left.indexOf(first), 5);
    });
  });

  it('writes what answered but stays due when one tile did not', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([200, 200], [900, 900]));
      sandbox.api.on('gaa', (request: ApiRequest) => {
        if (Number(request.parameters.AX1) === 909) return { return_code: '-1', content: {} };
        return mapHolding([dungeonAt(210, 210, 60, 7)])(request);
      });
      assert.equal(await sandbox.call('discoverNewDungeons'), false);
      assert.equal(sandbox.db.one(INSERT_DUNGEONS).params[1], 210, 'the tiles that answered are kept');
      assert.equal(discoveryStamp(sandbox), undefined, 'the week is only stamped by a complete pass');
    });
  });

  it('does nothing at all while another dungeon job holds the lock', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(TRY_LOCK, { rows: [{ acquired: false }] });
      sandbox.db.when(CASTLES, realmCastles([LONE_TILE_CASTLE, LONE_TILE_CASTLE]));
      assert.equal(await sandbox.call('discoverNewDungeons'), false, 'a skipped pass is not a completed one');
      assert.deepEqual(sandbox.api.callsFor('gaa'), []);
      assert.deepEqual(sandbox.db.matching(CASTLES), [], 'the castles are not even read');
      assert.equal(discoveryStamp(sandbox), undefined);
      assert.deepEqual(sandbox.db.matching(UNLOCK), [], 'a lock that was not taken is not released');
    });
  });

  it('releases the lock and the client it was taken on', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([LONE_TILE_CASTLE, LONE_TILE_CASTLE]));
      sandbox.api.on('gaa', () => areaResponse([]));
      await sandbox.call('discoverNewDungeons');
      assert.equal(sandbox.db.matching(UNLOCK).length, 1);
      assert.deepEqual(sandbox.db.one(TRY_LOCK).params, sandbox.db.one(UNLOCK).params);
      assert.deepEqual(
        sandbox.db.pools.map((pool) => pool.checkedOut),
        sandbox.db.pools.map(() => 0),
      );
    });
  });
});

describe('the dungeon lock', () => {
  it('stops the cooldown sweep while a scan is running', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(TRY_LOCK, { rows: [{ acquired: false }] });
      sandbox.db.when(READY_DUNGEONS, {
        rows: [{ kid: WORLD, position_x: 700, position_y: 710, global_available_at: new Date(0) }],
      });
      await sandbox.call('updateDungeonsList');
      assert.deepEqual(sandbox.api.callsFor('gaa'), []);
      assert.deepEqual(sandbox.db.matching(UPDATE_DUNGEONS), []);
    });
  });

  it('releases it once the sweep is over', async () => {
    await withSandbox({}, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, {
        rows: [{ kid: WORLD, position_x: 700, position_y: 710, global_available_at: new Date(0) }],
      });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 7200, 55)]));
      await sandbox.call('updateDungeonsList');
      assert.equal(sandbox.db.matching(UNLOCK).length, 1);
    });
  });

  it('is held outside the pool, so a discovery still runs on the single connection the worker allows', async () => {
    await withSandbox({ connectionLimit: 1 }, async (sandbox) => {
      sandbox.db.when(CASTLES, realmCastles([LONE_TILE_CASTLE, LONE_TILE_CASTLE]));
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(LONE_TILE_CASTLE, LONE_TILE_CASTLE, 7200, 55)]));
      assert.equal(await sandbox.call('discoverNewDungeons'), true);
      assert.equal(sandbox.db.matching(INSERT_DUNGEONS).length, 1);
      assert.equal(discoveryStamp(sandbox), CURRENT_BOUNDARY_HOURS);
    });
  });

  it('leaves that single connection free for the sweep to write through', async () => {
    await withSandbox({ connectionLimit: 1 }, async (sandbox) => {
      sandbox.db.when(READY_DUNGEONS, {
        rows: [{ kid: WORLD, position_x: 700, position_y: 710, global_available_at: new Date(0) }],
      });
      sandbox.api.on('gaa', () => areaResponse([dungeonAt(700, 710, 7200, 55)]));
      await sandbox.call('updateDungeonsList');
      assert.equal(sandbox.db.matching(UPDATE_DUNGEONS).length, 1);
      assert.equal(sandbox.db.matching(UNLOCK).length, 1);
    });
  });
});

describe('the map scan lock of an E4K account', () => {
  const MAP_LOCK = /pg_try_advisory_lock\(\$1::int, hashtext\(\$2\)\)/;
  const MAP_UNLOCK = /pg_advisory_unlock\(\$1::int, hashtext\(\$2\)\)/;

  function oneSquare(sandbox: Sandbox): void {
    sandbox.db.when(CASTLES, realmCastles([LONE_TILE_CASTLE, LONE_TILE_CASTLE]));
    sandbox.api.on('gaa', () => areaResponse([]));
  }

  it('makes a discovery wait for the running storm sweep, then is released', async () => {
    await withSandbox({ server: 'E4KDE1' }, async (sandbox) => {
      const sleeps = recordSleeps(sandbox);
      sandbox.db.when(MAP_LOCK, { rows: [{ acquired: false }], onCall: 0 });
      oneSquare(sandbox);
      assert.equal(await sandbox.call('discoverNewDungeons'), true);
      assert.deepEqual(sleeps, [5000]);
      assert.equal(sandbox.db.matching(MAP_LOCK).length, 2);
      assert.deepEqual(sandbox.db.one(MAP_UNLOCK).params, sandbox.db.matching(MAP_LOCK)[0].params);
    });
  });

  it('gives the discovery up, still due, when the storm sweep never ends', async () => {
    await withSandbox({ server: 'E4KDE1' }, async (sandbox) => {
      sandbox.db.when(MAP_LOCK, { rows: [{ acquired: false }] });
      oneSquare(sandbox);
      assert.equal(await sandbox.call('discoverNewDungeons'), false);
      assert.deepEqual(sandbox.api.callsFor('gaa'), []);
      assert.equal(discoveryStamp(sandbox), undefined);
      assert.equal(sandbox.state<unknown[]>('dungeonSquaresLeft').length, 1);
    });
  });

  it('is held by a dungeon init too', async () => {
    await withSandbox({ server: 'E4KDE1' }, async (sandbox) => {
      runUnattended(sandbox);
      oneSquare(sandbox);
      await sandbox.call('initDungeons', INIT_OPTIONS);
      assert.equal(sandbox.db.matching(MAP_LOCK).length, 1);
      assert.equal(sandbox.db.matching(MAP_UNLOCK).length, 1);
    });
  });

  it('is never taken on EP', async () => {
    await withSandbox({}, async (sandbox) => {
      oneSquare(sandbox);
      await sandbox.call('discoverNewDungeons');
      assert.deepEqual(sandbox.db.matching(MAP_LOCK), []);
    });
  });
});

describe('a discovery in the background', () => {
  it('runs one server at a time, and frees the place even after a failure', async () => {
    const task = new ExclusiveTask();
    const errors: unknown[] = [];
    let fail: (error: Error) => void = () => undefined;
    const work = (): Promise<void> => new Promise((_, reject) => (fail = reject));
    assert.equal(
      task.start('E4KDE1', work, (error) => errors.push(error)),
      true,
    );
    assert.equal(
      task.start('E4KFR1', work, () => undefined),
      false,
    );
    assert.equal(task.runningFor, 'E4KDE1');
    fail(new Error('lost'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(errors.length, 1);
    assert.equal(task.runningFor, null);
  });
});
