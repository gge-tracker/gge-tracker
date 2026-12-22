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

import { CastleMemory } from '../../src/castle-memory';
import { castleMovements } from '../../src/castle-movements';
import { Castle, CastleMovement } from '../../src/interfaces';
import { LiveLootPlayer, toLiveLootPlayer } from '../../src/live-loot';
import {
  PromotionContext,
  PromotionDb,
  StoredPlayerState,
  planLivePromotion,
  promoteLiveRead,
  withoutRecorded,
} from '../../src/live-promote';

const READ_AT = Date.UTC(2026, 11, 21, 12, 0, 0);
const HOUR = 3_600_000;

function context(overrides: Partial<PromotionContext> = {}): PromotionContext {
  return { readAt: READ_AT, timezone: 'Europe/Paris', memory: new CastleMemory(), ...overrides };
}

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
    isRuin: false,
    readAt: READ_AT,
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
    const plan = planLivePromotion([stored({ remainingPeace: 72_000, peaceUntil: until })], [live()], context());
    assert.equal(plan.peace.length, 1);
    assert.deepEqual(plan.peace[0], {
      playerId: 901,
      remainingPeace: 0,
      peaceUntil: null,
      stateRow: { honor: 150, peaceOld: true, peaceNew: false, peaceUntilOld: until, peaceUntilNew: null, ruin: false },
    });
  });

  it('records a protection that started, dated from the read', () => {
    const plan = planLivePromotion([stored()], [live({ peaceSeconds: 3600 })], context());
    assert.equal(plan.peace[0].peaceUntil, new Date(READ_AT + HOUR).toISOString());
    assert.equal(plan.peace[0].stateRow?.peaceNew, true);
  });

  it('moves an end time that drifted, without a history row, and ignores a small drift', () => {
    const until = new Date(READ_AT + HOUR).toISOString();
    const moved = planLivePromotion(
      [stored({ remainingPeace: 3600, peaceUntil: until })],
      [live({ peaceSeconds: 7200 })],
      context(),
    );
    assert.equal(moved.peace.length, 1);
    assert.equal(moved.peace[0].stateRow, null);
    const steady = planLivePromotion(
      [stored({ remainingPeace: 3600, peaceUntil: until })],
      [live({ peaceSeconds: 3600 - 60 })],
      context(),
    );
    assert.equal(steady.peace.length, 0);
  });

  it('never touches a player missing from the read', () => {
    const until = new Date(READ_AT + HOUR).toISOString();
    const plan = planLivePromotion([stored({ remainingPeace: 3600, peaceUntil: until })], [], context());
    assert.deepEqual(plan, { peace: [], castles: [], missing: [], changedPlayers: 0 });
  });

  it('updates a player the fill would not record, but writes no history for it', () => {
    const plan = planLivePromotion([stored({ honor: null })], [live({ peaceSeconds: 600 })], context());
    assert.equal(plan.peace.length, 1);
    assert.equal(plan.peace[0].stateRow, null);
  });

  it('finds nothing more once the read is applied, so the next fill writes nothing either', () => {
    const first = planLivePromotion([stored()], [live({ peaceSeconds: 3600 })], context());
    const applied = stored({ remainingPeace: 3600, peaceUntil: first.peace[0].peaceUntil });
    assert.deepEqual(
      planLivePromotion([applied], [live({ peaceSeconds: 3000, readAt: READ_AT + 10 * 60_000 })], context()),
      { peace: [], castles: [], missing: [], changedPlayers: 0 },
    );
  });
});

describe('live promotion: castles', () => {
  const MAIN: Castle = [100, 200, 1];
  const OUTPOST: Castle = [300, 400, 4];

  it('records a main castle move and stores the castles as read', () => {
    const plan = planLivePromotion([stored()], [live({ castles: [[150, 250, 1], OUTPOST] })], context());
    assert.deepEqual(plan.castles[0].movements, [
      {
        player_id: 901,
        castle_type: 1,
        movement_type: 'move',
        position_x_old: 100,
        position_y_old: 200,
        position_x_new: 150,
        position_y_new: 250,
      },
    ]);
    assert.deepEqual(plan.castles[0].castles, [[150, 250, 1], OUTPOST]);
  });

  it('sees nothing when the same castles come in another order', () => {
    assert.deepEqual(planLivePromotion([stored()], [live({ castles: [OUTPOST, MAIN] })], context()).castles, []);
  });

  it('records a capture from both sides and names who lost the castle', () => {
    const loser = stored({ id: 902, castles: [[1, 1, 1], OUTPOST] });
    const winner = stored({ castles: [MAIN] });
    const plan = planLivePromotion([winner, loser], [live(), live({ playerId: 902, castles: [[1, 1, 1]] })], context());
    const movements = plan.castles.flatMap((update) => update.movements);
    assert.deepEqual(
      movements.map(({ player_id, movement_type, previous_owner_id }) => [player_id, movement_type, previous_owner_id]),
      [
        [901, 'add', 902],
        [902, 'remove', undefined],
      ],
    );
  });

  it('names the loser even when it is not in the ranking', () => {
    const loser = stored({ id: 902, castles: [[1, 1, 1], OUTPOST] });
    const plan = planLivePromotion([stored({ castles: [MAIN] }), loser], [live()], context());
    assert.equal(plan.castles.length, 1);
    assert.equal(plan.castles[0].movements[0].previous_owner_id, 902);
  });

  it('keeps a castle nobody claimed until a second read misses it too', () => {
    const memory = new CastleMemory();
    const reading = [live({ castles: [MAIN] })];
    const first = planLivePromotion([stored()], reading, context({ memory }));
    assert.deepEqual(first.castles, []);
    assert.deepEqual(first.missing, [{ playerId: 901, key: '300,400,4' }]);
    memory.replace(first.missing, READ_AT);
    const second = planLivePromotion([stored()], reading, context({ memory, readAt: READ_AT + HOUR / 4 }));
    assert.deepEqual(second.castles[0].castles, [MAIN]);
    assert.equal(second.castles[0].movements[0].movement_type, 'remove');
    const tooLate = planLivePromotion([stored()], reading, context({ memory, readAt: READ_AT + 2 * HOUR }));
    assert.deepEqual(tooLate.castles, []);
  });

  it('names no loser for a monument taken in its monthly reset', () => {
    const monument: Castle = [500, 500, 26];
    const readAt = Date.UTC(2026, 11, 2, 0, 0, 0);
    const players = [stored({ castles: [MAIN] }), stored({ id: 902, castles: [[1, 1, 1], monument] })];
    const reading = [live({ castles: [MAIN, monument] })];
    const during = planLivePromotion(players, reading, context({ readAt }));
    assert.equal(during.castles[0].movements[0].previous_owner_id, null);
    const after = planLivePromotion(players, reading, context());
    assert.equal(after.castles[0].movements[0].previous_owner_id, 902);
  });

  it('never removes a player read without a main castle or not read at all', () => {
    assert.deepEqual(planLivePromotion([stored()], [live({ castles: [] })], context()).castles, []);
    assert.deepEqual(planLivePromotion([stored()], [live({ castles: [OUTPOST] })], context()).castles, []);
    assert.deepEqual(planLivePromotion([stored()], [], context()).castles, []);
  });

  it('gives a player back on the map its honor and ruin state, which the fill compares next', () => {
    for (const castles of [null, []]) {
      const plan = planLivePromotion([stored({ honor: 0, castles })], [live({ honor: 77 })], context());
      assert.deepEqual(plan.castles[0].reappeared, { honor: 77, isRuin: false });
      assert.deepEqual(
        plan.castles[0].movements.map((movement) => movement.movement_type),
        ['add', 'add'],
      );
    }
    assert.equal(
      planLivePromotion([stored()], [live({ castles: [[1, 2, 1], OUTPOST] })], context()).castles[0].reappeared,
      null,
    );
  });

  it('stores castles in the shape of the hourly fill, so the next fill records nothing', () => {
    const reading = toLiveLootPlayer([
      1,
      10,
      { OID: 901, AP: [[0, 7, 150, 250, 1], [0, 8, 300, 400, 4], [1, 9, 5, 5, 12], [[10, 352, 1321, 52]]] },
    ])!;
    const plan = planLivePromotion([stored()], [reading], context());
    const hourlyCastles: Castle[] = [[150, 250, 1], OUTPOST];
    assert.deepEqual(plan.castles[0].castles, hourlyCastles);
    assert.deepEqual(
      castleMovements(901, plan.castles[0].castles, hourlyCastles, () => null),
      [],
    );
  });
});

describe('live promotion: a movement a dead fill already recorded', () => {
  const add: CastleMovement = {
    player_id: 901,
    castle_type: 4,
    movement_type: 'add',
    position_x_new: 300,
    position_y_new: 400,
  };
  const remove: CastleMovement = {
    player_id: 901,
    castle_type: 4,
    movement_type: 'remove',
    position_x_old: 300,
    position_y_old: 400,
  };

  it('is not recorded twice', () => {
    assert.deepEqual(withoutRecorded([add], [add]), []);
    assert.deepEqual(withoutRecorded([remove], [add, remove]), []);
  });

  it('is recorded again when the castle changed hands in between', () => {
    assert.deepEqual(withoutRecorded([add], [add, remove]), [add]);
  });

  it('is not confused with another castle or another player', () => {
    assert.deepEqual(
      withoutRecorded(
        [add],
        [
          { ...add, position_x_new: 301 },
          { ...add, player_id: 902 },
        ],
      ),
      [add],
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
      assert.deepEqual(await promoteLiveRead(db, [MOVED], context()), { promoted: false });
      assert.equal(db.statements.at(-1), 'ROLLBACK');
      assert.deepEqual(db.writes, []);
    });
  }

  it('resumes once a fill that takes the lock died and no fill can still be running', async () => {
    for (const value of [1, null]) {
      const db = new FakeDb({ value, expired: true, lockAware: true }, [PROTECTED_ROW]);
      const outcome = await promoteLiveRead(db, [MOVED], context());
      assert.equal(outcome.promoted, true);
    }
  });

  it('writes nothing while a fill or another promotion holds the players write lock', async () => {
    const db = new FakeDb(IDLE, [PROTECTED_ROW], false);
    assert.deepEqual(await promoteLiveRead(db, [MOVED], context()), { promoted: false });
    assert.deepEqual(db.writes, []);
  });

  it('takes the lock and the flag row before reading players', async () => {
    const db = new FakeDb(IDLE, [PROTECTED_ROW]);
    const outcome = await promoteLiveRead(db, [MOVED], context());
    assert.deepEqual(outcome, { promoted: true, changed: true, peace: 1, stateRows: 1, castles: 1, movements: 1 });
    assert.equal(db.statements[0], 'BEGIN');
    assert.match(db.statements[1], /lock_timeout.*statement_timeout.*idle_in_transaction_session_timeout/);
    assert.match(db.statements[2], /pg_try_advisory_xact_lock/);
    assert.match(db.statements[3], /FOR UPDATE$/);
    assert.match(db.statements[4], /^SELECT id, honor/);
    assert.equal(db.statements.at(-1), 'COMMIT');
  });
});
