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

import { OuterRealmsEdition, outerRealmsAnnouncement, readOuterRealmsEnd } from '../../src/outer-realms-announcement';
import { outerRealmsGameOf, outerRealmsUniverse } from '../../src/outer-realms-universe';

const HOUR_MS = 3600 * 1000;
const END = Date.UTC(2026, 11, 27, 23, 40);

function edition(tsid: string | null, endsAt: number | null = END): OuterRealmsEdition {
  return { tsid, endsAt };
}

describe('outerRealmsAnnouncement', () => {
  it('records the first TSID it ever sees without posting, so a deploy never announces the running event', () => {
    assert.equal(outerRealmsAnnouncement(edition('21'), edition(null, null)), 'record');
  });

  it('records the end of an event announced before ends were kept, without posting it again', () => {
    assert.equal(outerRealmsAnnouncement(edition('21'), edition('21', null)), 'record');
  });

  it('stays silent while the event is the one already announced', () => {
    assert.equal(outerRealmsAnnouncement(edition('21', END + 2000), edition('21')), 'none');
    assert.equal(outerRealmsAnnouncement(edition('21', END + 14 * HOUR_MS), edition('21')), 'none');
  });

  it('stays silent when the game does not say when the event ends', () => {
    assert.equal(outerRealmsAnnouncement(edition('21', null), edition('21')), 'none');
  });

  it('announces a TSID that differs from the last one announced, with or without an end', () => {
    assert.equal(outerRealmsAnnouncement(edition('23'), edition('21')), 'announce');
    assert.equal(outerRealmsAnnouncement(edition('23', null), edition('21')), 'announce');
  });

  it('announces a second edition of the same variant', () => {
    assert.equal(outerRealmsAnnouncement(edition('21', END + 96 * HOUR_MS), edition('21')), 'announce');
  });

  it('does nothing while the bridge has stored no TSID', () => {
    assert.equal(outerRealmsAnnouncement(edition(null), edition('21')), 'none');
    assert.equal(outerRealmsAnnouncement(edition(null, null), edition(null, null)), 'none');
  });

  it('posts once per edition, a returning or repeated variant included', () => {
    const week = 168 * HOUR_MS;
    const minutes = [
      edition('21'),
      edition('21'),
      edition('23', END + week),
      edition('23', END + week),
      edition('23', null),
      edition('23', END + 2 * week),
      edition('23', END + 2 * week),
      edition('21', END + 3 * week),
    ];
    let announced = edition(null, null);
    const posted: number[] = [];
    for (const [index, current] of minutes.entries()) {
      const decision = outerRealmsAnnouncement(current, announced);
      if (decision === 'announce') posted.push(index);
      if (decision !== 'none') announced = current;
    }
    assert.deepEqual(posted, [2, 5, 7]);
  });
});

describe('readOuterRealmsEnd', () => {
  it('dates the end from the seconds the game says remain', () => {
    const content = {
      E: [
        { EID: 117, RS: 5 },
        { EID: 106, RS: 222_851, RD: 49_450, TSID: 21 },
      ],
    };
    assert.equal(readOuterRealmsEnd(content, 1000), 222_852_000);
  });

  it('answers nothing for an absent or finished event, or an unreadable answer', () => {
    assert.equal(readOuterRealmsEnd({ E: [{ EID: 117, RS: 5 }] }, 0), null);
    assert.equal(readOuterRealmsEnd({ E: [{ EID: 106, RS: 0 }] }, 0), null);
    assert.equal(readOuterRealmsEnd({ E: [{ EID: 106 }] }, 0), null);
    assert.equal(readOuterRealmsEnd(undefined, 0), null);
  });
});

describe('outerRealmsUniverse', () => {
  it('keeps the EP keys under the names a running deploy already reads', () => {
    const ep = outerRealmsUniverse('ep');
    assert.deepEqual(
      [ep.temporaryServerIdKey, ep.fetchErrorKey, ep.lastCheckTimeKey, ep.announcedTsidKey, ep.defaultLiveZone],
      [
        'temporaryServerData',
        'outerRealmsDataFetchError',
        'outerRealmsLastCheckTime',
        'outerRealmsAnnouncedTsid',
        'EmpireEx_42',
      ],
    );
  });

  it('gives E4K its own key for every piece of state, so the two events never share one', () => {
    const ep = outerRealmsUniverse('ep');
    const e4k = outerRealmsUniverse('e4k');
    const keys = (u: typeof ep): string[] => [
      u.temporaryServerIdKey,
      u.fetchErrorKey,
      u.lastCheckTimeKey,
      u.announcedTsidKey,
      u.announcedEndKey,
      u.liveZoneKey,
    ];
    for (const key of keys(e4k)) assert.ok(!keys(ep).includes(key), key);
    assert.equal(e4k.temporaryServerIdKey, 'temporaryServerData:e4k', 'the bridge writes this exact key');
  });

  it('reads the game off the server a job runs for', () => {
    assert.equal(outerRealmsGameOf('E4K_FR1'), 'e4k');
    assert.equal(outerRealmsGameOf('E4KFR1'), 'e4k');
    assert.equal(outerRealmsGameOf('FR1'), 'ep');
    assert.equal(outerRealmsGameOf(undefined), 'ep');
  });
});
