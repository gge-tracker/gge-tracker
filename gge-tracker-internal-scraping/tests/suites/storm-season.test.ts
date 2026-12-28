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

import {
  stormBorder,
  misdeliveredStormArea,
  STORM_BORDER_OBJECT,
  ownCastles,
  ownPlayerInfo,
  stormArea,
  stormFort,
  stormIsle,
} from '../harness/fake-api';
import { withLogSpy } from '../harness/log-spy';
import { Sandbox, withSandbox } from '../harness/sandbox';

const STORM_STATE = /NOT EXISTS \(SELECT 1 FROM storm_forts\)/;
const TRUNCATE = /TRUNCATE storm_forts, storm_isles/;
const SEASON_START = /INSERT INTO storm_meta \(id, season_started_at, season_checked_at/;
const SEASON_CHECK = /INSERT INTO storm_meta \(id, season_checked_at/;
const PRUNE_FORTS = /DELETE FROM storm_forts WHERE updated_at/;
const PRUNE_ISLES = /DELETE FROM storm_isles WHERE updated_at/;
const SCAN_STAMP = /UPDATE storm_meta SET scan_radius/;
const FORGET_ISLE = /UPDATE storm_meta SET season_checked_at = NULL,\s+own_isle_object_id = NULL/;
const UPSERT_FORTS = /INSERT INTO storm_forts/;
const UPSERT_ISLES = /INSERT INTO storm_isles/;

const OWN_ISLE = { x: 619, y: 609, objectId: 515 };
const BACKOFF_MINUTES = 15;

function stormState(now: Date, fields: Record<string, unknown> = {}): { rows: Record<string, unknown>[] } {
  return {
    rows: [
      {
        database_now: now,
        map_is_empty: false,
        scan_radius: 50,
        season_started_at: now,
        season_checked_at: now,
        own_isle_object_id: OWN_ISLE.objectId,
        own_isle_x: OWN_ISLE.x,
        own_isle_y: OWN_ISLE.y,
        ...fields,
      },
    ],
  };
}

function minutesBefore(now: Date, minutes: number): Date {
  return new Date(now.getTime() - minutes * 60_000);
}

function dueStorm(now: Date, fields: Record<string, unknown> = {}): { rows: Record<string, unknown>[] } {
  return stormState(now, {
    season_started_at: new Date('2026-07-01T00:30:00.000Z'),
    season_checked_at: minutesBefore(now, BACKOFF_MINUTES + 1),
    ...fields,
  });
}

function inEvent(sandbox: Sandbox, isle = OWN_ISLE): void {
  sandbox.api.on('gpi', () => ownPlayerInfo());
  sandbox.api.on('gdi', () => ownCastles([{ kid: 0 }, { kid: 4, ...isle }]));
}

function outOfEvent(sandbox: Sandbox): void {
  sandbox.api.on('gpi', () => ownPlayerInfo());
  sandbox.api.on('gdi', () => ownCastles([{ kid: 0 }]));
}

function servesOneFort(sandbox: Sandbox): void {
  sandbox.api.on('gaa', () => stormArea([stormFort(644, 644), stormIsle(645, 644), stormBorder()]));
}

describe('storm season', () => {
  describe('when the game is asked at all', () => {
    it('asks nothing while the map is filled and the season is fresh', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.api.callsFor('gpi').length, 0);
        assert.equal(sandbox.api.callsFor('gdi').length, 0);
        assert.equal(sandbox.api.callsFor('gaa').length, 1);
      });
    });

    it('asks when the map is empty, the one state the scan cannot explain by itself', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(
          STORM_STATE,
          stormState(sandbox.now, { map_is_empty: true, season_checked_at: minutesBefore(sandbox.now, 60) }),
        );
        inEvent(sandbox);
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.api.callsFor('gpi').length, 1);
        assert.equal(Number(sandbox.api.callsFor('gdi')[0].parameters.PID), 5_500_473);
      });
    });

    it('asks once the calendar month rolled over, even on a map that still holds objects', async () => {
      await withSandbox({ now: new Date('2026-09-02T04:00:00.000Z') }, async (sandbox) => {
        sandbox.db.when(
          STORM_STATE,
          stormState(sandbox.now, {
            season_started_at: new Date('2026-08-01T00:30:00.000Z'),
            season_checked_at: new Date('2026-08-20T00:00:00.000Z'),
          }),
        );
        inEvent(sandbox);
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.api.callsFor('gpi').length, 1);
      });
    });

    it('holds the question for the backoff window, so a closed event is not asked every two minutes', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(
          STORM_STATE,
          stormState(sandbox.now, {
            map_is_empty: true,
            season_checked_at: minutesBefore(sandbox.now, BACKOFF_MINUTES - 1),
          }),
        );
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.api.callsFor('gpi').length, 0);
        assert.equal(sandbox.api.callsFor('ksc').length, 0);
      });
    });
  });

  describe('when the account holds no isle', () => {
    it('enters the event and starts a season dated from the isle the game granted', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now, { map_is_empty: true, season_checked_at: null }));
        sandbox.api.on('gpi', () => ownPlayerInfo());
        sandbox.api.on('gdi', (request, callIndex) =>
          callIndex === 0
            ? ownCastles([{ kid: 0 }])
            : ownCastles([{ kid: 0 }, { kid: 4, x: 700, y: 688, objectId: 1969 }]),
        );
        sandbox.api.on('ksc', () => ({ return_code: 0 }));
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        const entry = sandbox.api.callsFor('ksc')[0];
        assert.equal(Number(entry.parameters.ID), 16);
        assert.equal(Number(entry.parameters.SID), 4);
        assert.equal(sandbox.db.matching(TRUNCATE).length, 1);
        assert.deepEqual(sandbox.db.one(SEASON_START).params, [50, 1969, 700, 688]);
      });
    });

    it('leaves the stored map alone when the event refuses the entry', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, dueStorm(sandbox.now));
        outOfEvent(sandbox);
        sandbox.api.on('ksc', () => ({ return_code: 21 }));
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.db.matching(TRUNCATE).length, 0);
        assert.equal(sandbox.api.callsFor('gaa').length, 0);
      });
    });

    it('sends nothing to the game until the next season check once the entry was refused', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(
          STORM_STATE,
          stormState(sandbox.now, {
            map_is_empty: true,
            season_checked_at: minutesBefore(sandbox.now, 2),
            own_isle_object_id: null,
            own_isle_x: null,
            own_isle_y: null,
          }),
        );
        servesOneFort(sandbox);

        assert.equal(await sandbox.call('updateStormMap'), 'closed');
        assert.deepEqual(sandbox.api.requests, []);
      });
    });

    it('does not scan when the entry was accepted but no isle shows up', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, dueStorm(sandbox.now));
        outOfEvent(sandbox);
        sandbox.api.on('ksc', () => ({ return_code: 0 }));
        servesOneFort(sandbox);

        assert.equal(await sandbox.call('updateStormMap'), 'blind');
        assert.deepEqual(sandbox.api.callsFor('gaa'), []);
        assert.equal(sandbox.db.matching(TRUNCATE).length, 0);
      });
    });

    it('names the code the game refused the entry with', async () => {
      await withSandbox({}, async (sandbox) => {
        const lines: string[] = [];
        const original = console.log;
        console.log = (...parts: unknown[]): void => void lines.push(parts.join(' '));
        try {
          sandbox.db.when(STORM_STATE, dueStorm(sandbox.now));
          outOfEvent(sandbox);
          sandbox.api.on('ksc', () => ({ return_code: 21 }));
          await sandbox.call('updateStormMap');
        } finally {
          console.log = original;
        }
        assert.ok(lines.some((line) => line.includes('refused') && line.includes('code 21')));
      });
    });

    it('stamps the attempt before sending it, so a crash cannot turn the retry into a burst', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, dueStorm(sandbox.now));
        outOfEvent(sandbox);
        sandbox.api.on('ksc', () => ({ return_code: 21 }));

        await sandbox.call('updateStormMap');

        assert.deepEqual(sandbox.db.one(SEASON_CHECK).params, [null, null, null]);
      });
    });
  });

  describe('when the account holds an isle', () => {
    it('records the isle it saw without wiping anything', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now, { map_is_empty: true, season_checked_at: null }));
        inEvent(sandbox);
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.db.matching(TRUNCATE).length, 0);
        assert.deepEqual(sandbox.db.one(SEASON_CHECK).params, [OWN_ISLE.objectId, OWN_ISLE.x, OWN_ISLE.y]);
      });
    });

    it('starts a new season when the game handed out a different isle', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, dueStorm(sandbox.now));
        inEvent(sandbox, { x: 640, y: 678, objectId: 525 });
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.db.matching(TRUNCATE).length, 1);
        assert.deepEqual(sandbox.db.one(SEASON_START).params, [50, 525, 640, 678]);
      });
    });

    it('takes the first isle it ever sees as the season it is already in', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(
          STORM_STATE,
          stormState(sandbox.now, {
            own_isle_object_id: null,
            own_isle_x: null,
            own_isle_y: null,
            season_checked_at: null,
          }),
        );
        inEvent(sandbox);
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.db.matching(TRUNCATE).length, 0);
        assert.equal(sandbox.db.matching(SEASON_CHECK).length, 1);
      });
    });
  });

  describe('on a partner server, whose season never rolls over', () => {
    function partnerStorm(now: Date, minutesSinceCheck: number): { rows: Record<string, unknown>[] } {
      return dueStorm(now, { season_checked_at: minutesBefore(now, minutesSinceCheck) });
    }

    it('ignores the calendar month while the account holds its isle', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.setState('serverKind', 'partner');
        sandbox.db.when(STORM_STATE, partnerStorm(sandbox.now, 59));
        inEvent(sandbox);
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.api.callsFor('gpi').length, 0);
        assert.equal(sandbox.api.callsFor('gaa').length, 1);
      });
    });

    it('checks the isle is still held once an hour, without wiping anything', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.setState('serverKind', 'partner');
        sandbox.db.when(STORM_STATE, partnerStorm(sandbox.now, 61));
        inEvent(sandbox);
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.api.callsFor('gdi').length, 1);
        assert.equal(sandbox.db.matching(TRUNCATE).length, 0);
      });
    });

    it('reports an error when the account lost its isle, then tries to enter again', async () => {
      await withLogSpy(async (logs) => {
        await withSandbox({}, async (sandbox) => {
          sandbox.backend.deferFailureAlerts = true;
          sandbox.setState('serverKind', 'partner');
          sandbox.db.when(STORM_STATE, partnerStorm(sandbox.now, 61));
          outOfEvent(sandbox);
          sandbox.api.on('ksc', () => ({ return_code: 21 }));

          await sandbox.call('updateStormMap');

          assert.equal(logs.calls.logPersistentFailure.length, 1);
          assert.equal(logs.calls.logPersistentFailure[0][1], '423');
          assert.equal(sandbox.api.callsFor('ksc').length, 1);
        });
      });
    });

    it('does not report it again once the loss is recorded', async () => {
      await withLogSpy(async (logs) => {
        await withSandbox({}, async (sandbox) => {
          sandbox.setState('serverKind', 'partner');
          sandbox.db.when(
            STORM_STATE,
            dueStorm(sandbox.now, { own_isle_object_id: null, own_isle_x: null, own_isle_y: null }),
          );
          outOfEvent(sandbox);
          sandbox.api.on('ksc', () => ({ return_code: 21 }));

          await sandbox.call('updateStormMap');

          assert.equal(logs.calls.logPersistentFailure.length, 0);
        });
      });
    });

    it('says nothing on a regular server, where losing the isle is the monthly reset', async () => {
      await withLogSpy(async (logs) => {
        await withSandbox({}, async (sandbox) => {
          sandbox.setState('serverKind', 'ep');
          sandbox.db.when(STORM_STATE, dueStorm(sandbox.now));
          outOfEvent(sandbox);
          sandbox.api.on('ksc', () => ({ return_code: 21 }));

          await sandbox.call('updateStormMap');

          assert.equal(logs.calls.logPersistentFailure.length, 0);
        });
      });
    });
  });

  describe('when the bridge does not answer', () => {
    it('scans nothing and touches nothing', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now, { map_is_empty: true, season_checked_at: null }));
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.api.callsFor('gaa').length, 0);
        assert.equal(sandbox.db.matching(TRUNCATE).length, 0);
        assert.equal(sandbox.db.matching(SEASON_CHECK).length, 0);
        assert.equal(sandbox.db.matching(SCAN_STAMP).length, 0);
      });
    });
  });

  describe('retiring what the map no longer holds', () => {
    it('deletes the objects a complete sweep did not see again', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        assert.equal((sandbox.db.one(PRUNE_FORTS).params[0] as Date).getTime(), sandbox.now.getTime());
        assert.equal((sandbox.db.one(PRUNE_ISLES).params[0] as Date).getTime(), sandbox.now.getTime());
      });
    });

    it('keeps them when a tile never answered, since absent is not the same as gone', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now, { scan_radius: 151 }));
        sandbox.api.on('gaa', (request, callIndex) =>
          callIndex === 0
            ? stormArea([stormFort(644, 644), stormIsle(645, 644)])
            : { return_code: -1, error: 'Timeout' },
        );

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.db.matching(PRUNE_FORTS).length, 0);
        assert.equal(sandbox.db.matching(PRUNE_ISLES).length, 0);
      });
    });

    it('retries a tile the bridge refused while its socket was down, not only a timed-out one', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        sandbox.api.on('gaa', (request, callIndex) => {
          if (callIndex === 0) throw new Error('Request failed with status code 500');
          return stormArea([stormFort(644, 644), stormIsle(645, 644), stormBorder()]);
        });

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.api.callsFor('gaa').length, 5);
        assert.equal(sandbox.db.matching(PRUNE_FORTS).length, 1);
        assert.equal(sandbox.db.matching(SCAN_STAMP).length, 1);
      });
    });
  });

  describe('a tile that did not answer', () => {
    const TIMEOUT = { return_code: -1, error: 'Timeout' };

    function boxesAsked(sandbox: Sandbox): number[][] {
      return sandbox.api
        .callsFor('gaa')
        .map((call) => ['AX1', 'AY1', 'AX2', 'AY2'].map((key) => Number(call.parameters[key])));
    }

    it('is asked again as four quarters that cover it without overlap', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        sandbox.api.on('gaa', (request, callIndex) =>
          callIndex === 0 ? TIMEOUT : stormArea([stormFort(600 + callIndex, 600), stormBorder()]),
        );

        assert.equal(await sandbox.call('updateStormMap'), 'refreshed');

        assert.deepEqual(boxesAsked(sandbox), [
          [594, 594, 694, 694],
          [594, 594, 644, 644],
          [645, 594, 694, 644],
          [594, 645, 644, 694],
          [645, 645, 694, 694],
        ]);
        assert.equal(sandbox.db.matching(PRUNE_FORTS).length, 1, 'four answered quarters are a complete tile');
      });
    });

    it('is given up at once when its first quarter fails too, so a silent server costs two requests', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        sandbox.api.on('gaa', () => TIMEOUT);

        assert.equal(await sandbox.call('updateStormMap'), 'blind');
        assert.equal(sandbox.api.callsFor('gaa').length, 2);
      });
    });

    it('retries a later quarter once, and keeps what the others answered when it fails again', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        sandbox.api.on('gaa', (request, callIndex) =>
          callIndex === 0 || callIndex >= 3 ? TIMEOUT : stormArea([stormFort(600 + callIndex, 600), stormBorder()]),
        );

        assert.equal(await sandbox.call('updateStormMap'), 'refreshed');
        assert.equal(sandbox.api.callsFor('gaa').length, 5, 'the tile, two quarters, the third twice');
        assert.equal(sandbox.db.matching(PRUNE_FORTS).length, 0, 'a missing quarter cancels the prune');
      });
    });

    it('prunes after a crowded tile, since a 100x100 area always answers about a thousand objects', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        const crowded = Array.from({ length: 1200 }, (unused, index) => stormFort(600 + (index % 90), 600));
        sandbox.api.on('gaa', () => stormArea([...crowded, stormBorder()]));

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.db.matching(PRUNE_FORTS).length, 1);
      });
    });

    it('drops an answer that belongs to another area and reads the tile again by quarters', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        sandbox.api.on('gaa', (request, callIndex) =>
          callIndex === 0
            ? misdeliveredStormArea([stormFort(10, 10)])
            : stormArea([stormFort(644, 644), stormBorder()]),
        );

        assert.equal(await sandbox.call('updateStormMap'), 'refreshed');

        const areas = sandbox.api.callsFor('gaa').map((request) => request.parameters.AX2);
        assert.deepEqual(areas.slice(0, 2), [694, 644], 'the tile, then its first quarter');
        const storedForts = sandbox.db.matching(/INSERT INTO storm_forts/).flatMap((call) => call.params);
        assert.ok(storedForts.includes(644), 'the tile is read from its quarters');
        assert.ok(!storedForts.includes(10), 'the misdelivered fort is never stored');
      });
    });

    it('keeps the late answer of the whole tile when it reaches the first quarter request', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        sandbox.api.on('gaa', (request, callIndex) =>
          callIndex === 0
            ? { return_code: -1, error: 'Timeout' }
            : misdeliveredStormArea([stormFort(600, 600), stormFort(690, 690), [STORM_BORDER_OBJECT, 594, 594]]),
        );

        assert.equal(await sandbox.call('updateStormMap'), 'refreshed');

        assert.equal(sandbox.api.callsFor('gaa').length, 2, 'the tile, then one quarter that got the whole answer');
        const storedForts = sandbox.db.matching(/INSERT INTO storm_forts/).flatMap((call) => call.params);
        assert.ok(storedForts.includes(690), 'objects outside the quarter but inside the tile are kept');
        assert.equal(sandbox.db.matching(PRUNE_FORTS).length, 1, 'the whole tile answered, so the sweep is complete');
      });
    });

    it('cancels the prune when a quarter answer belongs to another area too', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        sandbox.api.on('gaa', (request, callIndex) =>
          callIndex <= 1 ? misdeliveredStormArea([stormFort(10, 10)]) : stormArea([stormFort(644, 644), stormBorder()]),
        );

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.db.matching(PRUNE_FORTS).length, 0);
      });
    });

    it('keeps the radius it had when the frontier ring answered nothing', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now, { scan_radius: 151 }));
        sandbox.api.on('gaa', (request, callIndex) =>
          callIndex === 0 ? stormArea([stormFort(644, 644)]) : { return_code: -1, error: 'Timeout' },
        );

        await sandbox.call('updateStormMap');

        assert.equal(sandbox.db.one(SCAN_STAMP).params[0], 151);
      });
    });
  });

  describe('on an E4K account, which the game bans for asking too much', () => {
    const MAP_LOCK = /pg_try_advisory_lock/;

    async function sleepsOf(server: string): Promise<number[]> {
      const sleeps: number[] = [];
      await withSandbox({ server }, async (sandbox) => {
        sandbox.setState('sleep', async (milliseconds: number) => void sleeps.push(milliseconds));
        sandbox.db.when(STORM_STATE, stormState(sandbox.now, { scan_radius: 252 }));
        servesOneFort(sandbox);
        assert.equal(await sandbox.call('updateStormMap'), 'refreshed');
        assert.equal(sandbox.api.callsFor('gaa').length, 25);
      });
      return sleeps;
    }

    it('slows down after nine tiles, and only on E4K', async () => {
      const e4k = await sleepsOf('E4KDE1');
      assert.equal(e4k.filter((milliseconds) => milliseconds === 5000).length, 17);
      assert.equal(e4k.indexOf(5000), 10, 'the first nine tiles keep their pace');
      assert.ok(!(await sleepsOf('DE1')).includes(5000));
    });

    it('sends nothing and reports paused while a dungeon scan holds the account', async () => {
      await withSandbox({ server: 'E4KDE1' }, async (sandbox) => {
        sandbox.db.when(MAP_LOCK, { rows: [{ acquired: false }] });
        assert.equal(await sandbox.call('updateStormMap'), 'paused');
        for (const command of ['gpi', 'gdi', 'gaa']) assert.deepEqual(sandbox.api.callsFor(command), []);
        assert.deepEqual(sandbox.db.matching(/storm_/), []);
      });
    });

    it('locks its own account, so a second account is never paused by the first', async () => {
      await withSandbox({ server: 'E4KDE2' }, async (sandbox) => {
        const account = 'http://bridge.test/EmpirefourkingdomsExGG_28-storm/';
        sandbox.setState('BASE_API_URL', account);
        sandbox.db.when(MAP_LOCK, { rows: [{ acquired: false }] });
        await sandbox.call('updateStormMap');
        assert.equal(sandbox.db.one(MAP_LOCK).params[1], account);
      });
    });
  });

  describe('tracking how long an object stays available', () => {
    it('keeps the moment a fort became attackable, and judges it on its timer', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        const sql = sandbox.db.one(UPSERT_FORTS).sql;
        assert.match(
          sql,
          /available_at = CASE WHEN EXCLUDED\.available_at <= NOW\(\) AND storm_forts\.available_at <= EXCLUDED\.available_at THEN storm_forts\.available_at/,
        );
        assert.match(
          sql,
          /WHEN storm_forts\.available_at <= storm_forts\.updated_at THEN storm_forts\.available_since_observed ELSE TRUE/,
        );
      });
    });

    it('judges an isle on its state, and measures its free time only when it was seen becoming free', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        servesOneFort(sandbox);

        await sandbox.call('updateStormMap');

        const sql = sandbox.db.one(UPSERT_ISLES).sql;
        assert.match(
          sql,
          /available_at = CASE WHEN EXCLUDED\.state = 0 AND storm_isles\.available_at <= EXCLUDED\.available_at/,
        );
        assert.match(
          sql,
          /last_available_seconds = CASE WHEN NOT \(EXCLUDED\.state = 0\) AND storm_isles\.state = 0 AND storm_isles\.available_since_observed THEN/,
        );
      });
    });
  });

  describe('what a sweep tells the worker', () => {
    it('reports a sweep that stored the map as refreshed', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        servesOneFort(sandbox);

        assert.equal(await sandbox.call('updateStormMap'), 'refreshed');
        assert.equal(sandbox.backend.lastJobFailure, null);
      });
    });

    it('still reports refreshed when only some tiles missed, and keeps the miss below the alert', async () => {
      await withLogSpy(async (logs) => {
        await withSandbox({}, async (sandbox) => {
          sandbox.backend.deferFailureAlerts = true;
          sandbox.db.when(STORM_STATE, stormState(sandbox.now, { scan_radius: 151 }));
          sandbox.api.on('gaa', (request, callIndex) =>
            callIndex === 0 ? stormArea([stormFort(644, 644)]) : { return_code: -1, error: 'Timeout' },
          );

          assert.equal(await sandbox.call('updateStormMap'), 'refreshed');
          assert.deepEqual(logs.calls.logCritical, []);
          assert.equal(logs.calls.logTolerated.length, 1);
          assert.equal(logs.calls.logTolerated[0][0], '421');
        });
      });
    });

    it('reports blind when not a single tile answered', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        sandbox.api.on('gaa', () => ({ return_code: -1, error: 'Timeout' }));

        assert.equal(await sandbox.call('updateStormMap'), 'blind');
        assert.equal(sandbox.backend.lastJobFailure?.failureReason, '1 tile(s) never answered');
      });
    });

    it('forgets the stored isle after a blind sweep, so the next check asks the game which isle the account holds', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now, { scan_radius: 252 }));
        sandbox.api.on('gaa', () => ({ return_code: -1, error: 'Timeout' }));

        assert.equal(await sandbox.call('updateStormMap'), 'blind');
        assert.equal(sandbox.db.matching(FORGET_ISLE).length, 1);
      });
    });

    it('keeps the stored isle when the map answered', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, stormState(sandbox.now));
        sandbox.api.on('gaa', () => stormArea([stormFort(644, 644), stormBorder()]));

        assert.equal(await sandbox.call('updateStormMap'), 'refreshed');
        assert.equal(sandbox.db.matching(FORGET_ISLE).length, 0);
      });
    });

    it('reports blind when the season probe went unanswered', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(
          STORM_STATE,
          stormState(sandbox.now, {
            map_is_empty: true,
            season_checked_at: null,
          }),
        );

        assert.equal(await sandbox.call('updateStormMap'), 'blind');
      });
    });

    it('reports closed when the event is not open, which is not a failure', async () => {
      await withSandbox({}, async (sandbox) => {
        sandbox.db.when(STORM_STATE, dueStorm(sandbox.now));
        outOfEvent(sandbox);
        sandbox.api.on('ksc', () => ({ return_code: 21 }));

        assert.equal(await sandbox.call('updateStormMap'), 'closed');
      });
    });

    it('raises the failure as an error when nothing defers it, as the one-shot jobs expect', async () => {
      await withLogSpy(async (logs) => {
        await withSandbox({}, async (sandbox) => {
          sandbox.db.when(STORM_STATE, stormState(sandbox.now));
          sandbox.api.on('gaa', () => ({ return_code: -1, error: 'Timeout' }));

          await sandbox.call('updateStormMap');
          assert.equal(logs.calls.logCritical.length, 1);
          assert.deepEqual(logs.calls.logTolerated, []);
        });
      });
    });
  });
});
