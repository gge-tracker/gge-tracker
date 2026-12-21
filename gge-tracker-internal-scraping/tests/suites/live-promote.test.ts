//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

export const PLAYER_STATE_RETENTION_DAYS = 35;

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { castleMovements } from '../../src/castle-movements';
import { Castle } from '../../src/interfaces';
import { LiveLootPlayer, toLiveLootPlayer } from '../../src/live-loot';
import { PromotionDb, StoredPlayerState, planLivePromotion, promoteLiveRead } from '../../src/live-promote';

const READ_AT = Date.UTC(2026, 11, 21, 12, 0, 0);
const HOUR = 3_600_000;

function stored(overrides: Partial<StoredPlayerState> = {}): StoredPlayerState {
  return {
    id: 901,
    honor: 150,
    remainingPeace: 0,
    peaceUntil: null,
    isRuin: false,
    castles: [
      [100, 200, 1],
      [300, 400, 4],
    ],
    ...overrides,
  };
}

function live(overrides: Partial<LiveLootPlayer> = {}): LiveLootPlayer {
  return {
    playerId: 901,
    rank: 1,
    raw: 1000,
    might: 1,
    allianceId: -1,
    honor: 150,
    peaceSeconds: 0,
    castles: [
      [100, 200, 1],
      [300, 400, 4],
    ],
    ...overrides,
  };
}

describe('live promotion: protection', () => {
  it('records a protection given up since the hourly fill, with its scheduled end', () => {
    const until = new Date(READ_AT + 20 * HOUR).toISOString();
    const plan = planLivePromotion([stored({ remainingPeace: 72_000, peaceUntil: until })], [live()], READ_AT);
    assert.equal(plan.peace.length, 1);
    assert.deepEqual(plan.peace[0], {
      playerId: 901,
      remainingPeace: 0,
      peaceUntil: null,
      stateRow: { honor: 150, peaceOld: true, peaceNew: false, peaceUntilOld: until, peaceUntilNew: null, ruin: false },
    });
  });

  it('records a protection that started, dated from the read', () => {
    const plan = planLivePromotion([stored()], [live({ peaceSeconds: 3600 })], READ_AT);
    assert.equal(plan.peace[0].peaceUntil, new Date(READ_AT + HOUR).toISOString());
    assert.equal(plan.peace[0].stateRow?.peaceNew, true);
  });

  it('moves an end time that drifted, without a history row, and ignores a small drift', () => {
    const until = new Date(READ_AT + HOUR).toISOString();
    const moved = planLivePromotion(
      [stored({ remainingPeace: 3600, peaceUntil: until })],
      [live({ peaceSeconds: 7200 })],
      READ_AT,
    );
    assert.equal(moved.peace.length, 1);
    assert.equal(moved.peace[0].stateRow, null);
    const steady = planLivePromotion(
      [stored({ remainingPeace: 3600, peaceUntil: until })],
      [live({ peaceSeconds: 3600 - 60 })],
      READ_AT,
    );
    assert.equal(steady.peace.length, 0);
  });

  it('never touches a player missing from the read', () => {
    const until = new Date(READ_AT + HOUR).toISOString();
    const plan = planLivePromotion([stored({ remainingPeace: 3600, peaceUntil: until })], [], READ_AT);
    assert.deepEqual(plan, { peace: [], moves: [] });
  });

  it('updates a player the fill would not record, but writes no history for it', () => {
    const plan = planLivePromotion([stored({ honor: null })], [live({ peaceSeconds: 600 })], READ_AT);
    assert.equal(plan.peace.length, 1);
    assert.equal(plan.peace[0].stateRow, null);
  });

  it('finds nothing more once the read is applied, so the next fill writes nothing either', () => {
    const first = planLivePromotion([stored()], [live({ peaceSeconds: 3600 })], READ_AT);
    const applied = stored({ remainingPeace: 3600, peaceUntil: first.peace[0].peaceUntil });
    assert.deepEqual(planLivePromotion([applied], [live({ peaceSeconds: 3000 })], READ_AT + 10 * 60_000), {
      peace: [],
      moves: [],
    });
  });
});

describe('live promotion: main castle moves', () => {
  it('records a move and replaces only the main castle', () => {
    const plan = planLivePromotion(
      [stored()],
      [
        live({
          castles: [
            [150, 250, 1],
            [300, 400, 4],
          ],
        }),
      ],
      READ_AT,
    );
    assert.equal(plan.moves.length, 1);
    assert.deepEqual(plan.moves[0].movement, {
      player_id: 901,
      castle_type: 1,
      movement_type: 'move',
      position_x_old: 100,
      position_y_old: 200,
      position_x_new: 150,
      position_y_new: 250,
    });
    assert.deepEqual(plan.moves[0].castles, [
      [150, 250, 1],
      [300, 400, 4],
    ]);
  });

  it('leaves outposts to the hourly fill and ignores a read without a main castle', () => {
    const outpostOnly = planLivePromotion([stored()], [live({ castles: [[100, 200, 1]] })], READ_AT);
    assert.equal(outpostOnly.moves.length, 0);
    const noMain = planLivePromotion([stored()], [live({ castles: [[300, 400, 4]] })], READ_AT);
    assert.equal(noMain.moves.length, 0);
  });

  it('reads castles in the shape the hourly fill stores, so the next fill sees no move', () => {
    const reading = toLiveLootPlayer([
      1,
      10,
      {
        OID: 901,
        AP: [
          [0, 7, 150, 250, 1],
          [0, 8, 300, 400, 4],
          [1, 9, 5, 5, 12],
        ],
      },
    ])!;
    const plan = planLivePromotion([stored()], [reading], READ_AT);
    const hourlyCastles: Castle[] = [
      [150, 250, 1],
      [300, 400, 4],
    ];
    assert.deepEqual(
      castleMovements(901, plan.moves[0].castles, hourlyCastles, () => null),
      [],
    );
  });
});

interface FlagState {
  value: number | null;
  expired: boolean;
  lockAware: boolean;
}

class FakeDb implements PromotionDb {
  public readonly statements: string[] = [];

  constructor(
    private readonly flag: FlagState | null,
    private readonly players: any[],
    private readonly lockFree = true,
  ) {}

  public async query(sql: string): Promise<{ rows: any[] }> {
    const statement = sql.replace(/\s+/g, ' ').trim();
    this.statements.push(statement);
    if (statement.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: this.lockFree }] };
    if (statement.includes('FROM parameters')) return { rows: this.parameterRows() };
    if (statement.startsWith('SELECT id, honor')) return { rows: this.players };
    if (statement.includes('to_regclass')) return { rows: [{ present: true }] };
    if (statement.includes('RETURNING 1')) return { rows: [{}] };
    return { rows: [] };
  }

  public get writes(): string[] {
    return this.statements.filter((statement) => statement.startsWith('UPDATE') || statement.startsWith('INSERT'));
  }

  private parameterRows(): any[] {
    if (!this.flag) return [];
    const rows: any[] = [{ identifier: 'is_currently_updating', value: this.flag.value, expired: this.flag.expired }];
    if (this.flag.lockAware) rows.push({ identifier: 'players_write_lock', value: 1, expired: false });
    return rows;
  }
}

const PROTECTED_ROW = {
  id: 901,
  honor: 150,
  remaining_peace_time: 72_000,
  peace_disabled_at: new Date(READ_AT + 20 * HOUR),
  is_ruin: false,
  castles: [[100, 200, 1]],
};

const MOVED = live({ castles: [[150, 250, 1]] });

const IDLE: FlagState = { value: 0, expired: false, lockAware: true };

describe('live promotion: never beside an hourly fill or another promotion', () => {
  for (const [label, flag] of [
    ['while a fill that predates the lock runs', { value: 1, expired: false, lockAware: false }],
    ['between such a fill clearing its flag and reading players', { value: null, expired: true, lockAware: false }],
    ['after such a fill died, until a fill completes', { value: 1, expired: true, lockAware: false }],
    [
      'within the longest a fill can run, even if its lock connection was lost',
      { value: 1, expired: false, lockAware: true },
    ],
    ['on a database without the flag', null],
  ] as const) {
    it(`writes nothing ${label}`, async () => {
      const db = new FakeDb(flag, [PROTECTED_ROW]);
      assert.deepEqual(await promoteLiveRead(db, [MOVED], READ_AT), { promoted: false });
      assert.equal(db.statements.at(-1), 'ROLLBACK');
      assert.deepEqual(db.writes, []);
    });
  }

  it('resumes once a fill that takes the lock died and no fill can still be running', async () => {
    for (const value of [1, null]) {
      const db = new FakeDb({ value, expired: true, lockAware: true }, [PROTECTED_ROW]);
      const outcome = await promoteLiveRead(db, [MOVED], READ_AT);
      assert.equal(outcome.promoted, true);
    }
  });

  it('writes nothing while a fill or another promotion holds the players write lock', async () => {
    const db = new FakeDb(IDLE, [PROTECTED_ROW], false);
    assert.deepEqual(await promoteLiveRead(db, [MOVED], READ_AT), { promoted: false });
    assert.deepEqual(db.writes, []);
  });

  it('takes the lock and the flag row before reading players', async () => {
    const db = new FakeDb(IDLE, [PROTECTED_ROW]);
    const outcome = await promoteLiveRead(db, [MOVED], READ_AT);
    assert.deepEqual(outcome, { promoted: true, changed: true, peace: 1, stateRows: 1, moves: 1 });
    assert.equal(db.statements[0], 'BEGIN');
    assert.match(db.statements[1], /pg_try_advisory_xact_lock/);
    assert.match(db.statements[2], /FOR UPDATE$/);
    assert.match(db.statements[3], /^SELECT id, honor/);
    assert.equal(db.statements.at(-1), 'COMMIT');
  });

  it('inserts a move only when the same move from the same place is not already there', async () => {
    const db = new FakeDb(IDLE, [PROTECTED_ROW]);
    await promoteLiveRead(db, [MOVED], READ_AT);
    const insert = db.statements.find((statement) =>
      statement.startsWith('INSERT INTO player_castle_movements_history'),
    );
    assert.match(
      insert!,
      /position_x_old = \$2 AND position_y_old = \$3 AND position_x_new = \$4 AND position_y_new = \$5/,
    );
  });
});
