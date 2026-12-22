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

import { rankingWindow } from '../harness/fake-api';
import { RankingRow, toLiveLootPlayer } from '../../src/live-loot';
import { LiveMightUnreadable, MightPageReader, mergeLivePlayers, readLiveMightRanking } from '../../src/live-might';

function row(rank: number, might: number, playerId: number): RankingRow {
  return [rank, might, { OID: playerId, MP: might, H: 1, RPT: 0, AP: [[0, 1, rank, 200, 1]] }];
}

function bracketOf(bracket: number, size: number, zeros = 0): RankingRow[] {
  return Array.from({ length: size + zeros }, (_, i) =>
    row(i + 1, i < size ? 1_000_000 - i : 0, bracket * 10_000 + i + 1),
  );
}

function game(brackets: RankingRow[][], pageSize: number): MightPageReader {
  return async (bracket, sv) => {
    const rows = brackets[bracket - 1];
    return { rows: rows.length > 0 ? rankingWindow(rows, pageSize, rows.length, sv) : [], ranked: rows.length };
  };
}

const SIZES = [43, 10, 1, 0, 26, 87];

describe('live might: reading every level bracket', () => {
  for (const pageSize of [6, 10]) {
    it(`reads every ranked player once (${pageSize} a page)`, async () => {
      const brackets = SIZES.map((size, i) => bracketOf(i + 1, size));
      const sweep = await readLiveMightRanking(game(brackets, pageSize));
      const expected = brackets.flat().map((entry) => entry[2].OID);
      assert.deepEqual(
        sweep.players.map((player) => player.playerId).sort((a, b) => a - b),
        expected,
      );
      assert.equal(sweep.skippedRanks, 0);
    });
  }

  it('stops at the players without might and leaves them out', async () => {
    const brackets = SIZES.map((_, i) => bracketOf(i + 1, 12, 300));
    const sweep = await readLiveMightRanking(game(brackets, 10));
    assert.equal(sweep.players.length, 72);
    assert.equal(sweep.calls, 12);
  });

  it('fails as a whole when a page never answers or a bracket stops early', async () => {
    const reader = game(
      SIZES.map((_, i) => bracketOf(i + 1, 40)),
      10,
    );
    const silent: MightPageReader = async (bracket, sv) => (bracket === 3 && sv > 20 ? null : reader(bracket, sv));
    await assert.rejects(readLiveMightRanking(silent), LiveMightUnreadable);
    const cut: MightPageReader = async (bracket, sv) =>
      bracket === 3 && sv > 20 ? { rows: [], ranked: 40 } : reader(bracket, sv);
    await assert.rejects(readLiveMightRanking(cut), LiveMightUnreadable);
  });

  it('merges both rankings without duplicates, the might row winning', () => {
    const might = [toLiveLootPlayer(row(1, 10, 1))!, toLiveLootPlayer(row(2, 9, 2))!];
    const loot = [toLiveLootPlayer(row(50, 10, 1))!, toLiveLootPlayer(row(60, 5, 3))!];
    const merged = mergeLivePlayers(might, loot);
    assert.deepEqual(merged.map((player) => player.playerId).sort(), [1, 2, 3]);
    assert.equal(
      merged.find((player) => player.playerId === 1),
      might[0],
    );
  });
});
