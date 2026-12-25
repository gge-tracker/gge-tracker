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

import { rankingWindow } from '../harness/fake-api';
import {
  LiveLootUnreadable,
  RankingPageReader,
  RankingRow,
  readLiveLootRanking,
  toLiveLootPlayer,
  toLiveLootRows,
  unwrapLiveLoot,
} from '../../src/live-loot';
import { fixtures } from '../harness/fixtures';
import { LOOT_COUNTER_RANGE, LootReading, unwrapLootRun } from '../../src/loot-counter';
import { parseLootReset } from '../../src/loot-reset';
import { readScrapingServers } from '../../src/servers-file';

const PARIS_MONDAY = parseLootReset('Europe/Paris', 'MON 00:00')!;
const WEDNESDAY_NOON = Date.UTC(2026, 10, 18, 12, 0, 0);

function row(rank: number, points: number, playerId = 900000 + rank): RankingRow {
  return [
    rank,
    points,
    {
      OID: playerId,
      MP: 1_000_000 + rank,
      AID: 500001,
      H: 120,
      RPT: 0,
      AP: [
        [0, 1, 100 + rank, 200, 1],
        [2, 2, 50, 60, 12],
      ],
    },
  ];
}

function ladder(positive: number, zeros: number, negative: number): RankingRow[] {
  const rows: RankingRow[] = [];
  for (let i = 0; i < positive; i++) rows.push(row(rows.length + 1, 2_000_000_000 - i * 1000));
  for (let i = 0; i < zeros; i++) rows.push(row(rows.length + 1, 0));
  for (let i = 0; i < negative; i++) rows.push(row(rows.length + 1, -1_000_000 - i * 1000));
  return rows;
}

function game(rows: RankingRow[], pageSize: number): { reader: RankingPageReader; asked: number[] } {
  const asked: number[] = [];
  const reader: RankingPageReader = async (sv) => {
    asked.push(sv);
    return { rows: rankingWindow(rows, pageSize, rows.length, sv), ranked: rows.length };
  };
  return { reader, asked };
}

function ranksOf(players: { rank: number }[]): number[] {
  return players.map((player) => player.rank).sort((a, b) => a - b);
}

describe('live loot: reading the weekly loot ranking', () => {
  for (const pageSize of [6, 10]) {
    it(`reads every positive looter and the wrapped tail, never the zeros (${pageSize} a page)`, async () => {
      const rows = ladder(47, 300, 4);
      const { reader } = game(rows, pageSize);
      const sweep = await readLiveLootRanking(reader, null);
      const expected = [...Array.from({ length: 47 }, (_, i) => i + 1), 348, 349, 350, 351];
      assert.deepEqual(ranksOf(sweep.players), expected);
      assert.equal(sweep.complete, true);
      assert.equal(sweep.ranked, 351);
      assert.ok(sweep.calls <= Math.ceil(47 / pageSize) + 2, `${sweep.calls} calls`);
    });
  }

  it('stops at the declared rank cap, says so, and still reads the wrapped tail', async () => {
    const { reader } = game(ladder(200, 50, 3), 10);
    const sweep = await readLiveLootRanking(reader, 25);
    assert.deepEqual(ranksOf(sweep.players), [...Array.from({ length: 25 }, (_, i) => i + 1), 251, 252, 253]);
    assert.equal(sweep.complete, false);
  });

  it('reads a ranking where everyone looted to the last rank without asking for a tail', async () => {
    const { reader, asked } = game(ladder(23, 0, 0), 10);
    const sweep = await readLiveLootRanking(reader, null);
    assert.equal(sweep.players.length, 23);
    assert.equal(asked.length, 3);
  });

  it('answers an empty read when nobody looted since the reset', async () => {
    const { reader, asked } = game([], 10);
    const sweep = await readLiveLootRanking(reader, null);
    assert.deepEqual(sweep.players, []);
    assert.equal(sweep.complete, true);
    assert.equal(asked.length, 1);
  });

  it('fails the whole read when a page never answers, so a partial ranking is never stored', async () => {
    const rows = ladder(40, 5, 0);
    const reader: RankingPageReader = async (sv) =>
      sv > 20 ? null : { rows: rankingWindow(rows, 10, rows.length, sv), ranked: rows.length };
    await assert.rejects(readLiveLootRanking(reader, null), LiveLootUnreadable);
  });
});

describe('live loot: what a row carries', () => {
  it('keeps kingdom 0 castles only, as [x, y, type]', () => {
    const player = toLiveLootPlayer(row(3, 10))!;
    assert.deepEqual(player.castles, [[103, 200, 1]]);
    assert.equal(player.might, 1_000_003);
    assert.equal(player.allianceId, 500001);
  });

  it('dates the end of peace from the read, and stores no end when there is no peace', () => {
    const peaceful = row(1, 10);
    peaceful[2].RPT = 3600;
    const players = [toLiveLootPlayer(peaceful)!, toLiveLootPlayer(row(2, 5))!];
    const rows = toLiveLootRows('CZ1', WEDNESDAY_NOON, unwrapLiveLoot(players, new Map(), null, 0, 0));
    assert.equal(rows[0].read_at, '2026-11-18 12:00:00');
    assert.equal(rows[0].peace_until, '2026-11-18 13:00:00');
    assert.equal(rows[1].peace_until, null);
    assert.equal(rows[0].server, 'CZ1');
    assert.deepEqual(rows[0].castles, [{ x: 101, y: 200, type: 1 }]);
  });

  it('ranks a counter past 2^31 by its real loot, not where the game put it', () => {
    const players = [
      toLiveLootPlayer(row(1, 1_500_000_000))!,
      toLiveLootPlayer(row(2, 900_000_000))!,
      toLiveLootPlayer(row(3200, -1_800_000_000))!,
      toLiveLootPlayer(row(3201, 900_000_000, 990001))!,
    ];
    const rows = toLiveLootRows('CZ1', WEDNESDAY_NOON, unwrapLiveLoot(players, new Map(), null, 0, 0));
    assert.deepEqual(
      rows.map((stored) => stored.rank),
      [2, 3, 1, 3],
    );
  });

  it('ignores a row without a player id', () => {
    assert.equal(toLiveLootPlayer([1, 10, {}]), null);
  });
});

describe('live loot: unwrapping against the latest reading of either job', () => {
  it('credits 2^32 to a counter that came back below the last reading 15 minutes earlier', () => {
    const player = toLiveLootPlayer(row(1, -2_000_000_000))!;
    const lastPoint = LOOT_COUNTER_RANGE - 300_000_000;
    const recent = new Map([[player.playerId, [{ at: WEDNESDAY_NOON - 15 * 60_000, point: lastPoint }]]]);
    const [result] = unwrapLiveLoot([player], recent, PARIS_MONDAY, WEDNESDAY_NOON, WEDNESDAY_NOON + 5000);
    assert.equal(result.kind, 'wrapped');
    assert.equal(result.loot, LOOT_COUNTER_RANGE + LOOT_COUNTER_RANGE - 2_000_000_000);
  });

  it('keeps the base of a player already past 2^32', () => {
    const player = toLiveLootPlayer(row(1, 100_000_000))!;
    const recent = new Map([[player.playerId, [{ at: WEDNESDAY_NOON - 3_600_000, point: LOOT_COUNTER_RANGE + 50 }]]]);
    const [result] = unwrapLiveLoot([player], recent, PARIS_MONDAY, WEDNESDAY_NOON, WEDNESDAY_NOON);
    assert.equal(result.loot, LOOT_COUNTER_RANGE + 100_000_000);
  });

  it('stores the raw counter when the server declares no reset', () => {
    const player = toLiveLootPlayer(row(1, -1))!;
    const [result] = unwrapLiveLoot([player], new Map(), null, WEDNESDAY_NOON, WEDNESDAY_NOON);
    assert.equal(result.loot, LOOT_COUNTER_RANGE - 1);
  });
});

describe('live loot: the rules of the hourly fill, on the same readings', () => {
  const { streams } = fixtures.lootStreams();
  for (const [name, stream] of Object.entries(streams)) {
    it(`gives the same scores on the stream ${name}`, () => {
      const reset = parseLootReset(stream.resetTimezone, stream.resetTime)!;
      const stored: LootReading[] = [];
      for (const [iso, raw] of stream.readings) {
        const at = Date.parse(iso);
        const recent = [...stored].reverse();
        const [hourly] = unwrapLootRun([{ raw, recent }], { at, finishedAt: at, reset });
        const player = toLiveLootPlayer(row(1, raw, 1))!;
        const [light] = unwrapLiveLoot([player], new Map([[1, recent]]), reset, at, at);
        assert.deepEqual([light.loot, light.kind], [hourly.point, hourly.kind], iso);
        stored.push({ at, point: hourly.point });
      }
    });
  }

  it('refuses more than 50 wraps in one read, as the fill does', () => {
    const players = Array.from({ length: 51 }, (_, i) => toLiveLootPlayer(row(i + 1, 5, i + 1))!);
    const last = { at: WEDNESDAY_NOON - 300_000, point: LOOT_COUNTER_RANGE - 10 };
    const recent = new Map(players.map((player) => [player.playerId, [last]]));
    const kinds = (count: number): Set<string> =>
      new Set(
        unwrapLiveLoot(players.slice(0, count), recent, PARIS_MONDAY, WEDNESDAY_NOON, WEDNESDAY_NOON).map(
          (entry) => entry.kind,
        ),
      );
    assert.deepEqual(kinds(51), new Set(['refused']));
    assert.deepEqual(kinds(50), new Set(['wrapped']));
  });
});

describe('live loot: turned on per server in servers.xml', () => {
  function serversFile(scraping: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'live-loot-'));
    const file = join(dir, 'servers.xml');
    writeFileSync(
      file,
      `<root><servers><server><name>CZ1</name><kind>ep</kind><zone>EmpireEx_CZ</zone>
        <databases><sql>empire_ranking_cz1</sql><olap>empire_ranking_cz1</olap></databases>
        <scraping><section>CZ1</section><connection-limit>1</connection-limit><dungeon>false</dungeon>
        <storm>false</storm>${scraping}</scraping></server></servers></root>`,
    );
    return file;
  }

  it('is off when the block names no interval', () => {
    const [server] = readScrapingServers(serversFile(''));
    assert.equal(server.fastRefresh, false);
    assert.equal(server.fastRefreshMinMinutes, 5);
    assert.equal(server.fastRefreshMaxRank, null);
  });

  it('reads the interval and the rank cap', () => {
    const file = serversFile(
      '<fast-refresh>true</fast-refresh><fast-refresh-min-minutes>15</fast-refresh-min-minutes><fast-refresh-max-rank>500</fast-refresh-max-rank>',
    );
    const [server] = readScrapingServers(file);
    assert.equal(server.fastRefresh, true);
    assert.equal(server.fastRefreshMinMinutes, 15);
    assert.equal(server.fastRefreshMaxRank, 500);
  });

  it('raises an interval below the floor to 5 minutes', () => {
    const [server] = readScrapingServers(serversFile('<fast-refresh-min-minutes>2</fast-refresh-min-minutes>'));
    assert.equal(server.fastRefreshMinMinutes, 5);
  });
});
