//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
export const ANNOUNCED_TSID_KEY = 'outerRealmsAnnouncedTsid';
export const ANNOUNCED_END_KEY = 'outerRealmsAnnouncedEndsAt';

const OUTER_REALMS_EVENT_ID = 106;
const NEW_EDITION_AFTER_MS = 24 * 3600 * 1000;

export type OuterRealmsAnnouncement = 'none' | 'record' | 'announce';

export interface OuterRealmsEdition {
  tsid: string | null;
  endsAt: number | null;
}

export function readOuterRealmsEnd(seiContent: unknown, now: number): number | null {
  const events = (seiContent as { E?: unknown } | null | undefined)?.E;
  if (!Array.isArray(events)) return null;
  const event = events.find((entry) => Number(entry?.EID) === OUTER_REALMS_EVENT_ID);
  const remainingSeconds = Number(event?.RS);
  return remainingSeconds > 0 ? now + remainingSeconds * 1000 : null;
}

export function outerRealmsAnnouncement(
  current: OuterRealmsEdition,
  announced: OuterRealmsEdition,
): OuterRealmsAnnouncement {
  if (!current.tsid) return 'none';
  if (announced.tsid === null) return 'record';
  if (current.tsid !== announced.tsid) return 'announce';
  if (current.endsAt === null) return 'none';
  if (announced.endsAt === null) return 'record';
  return current.endsAt - announced.endsAt > NEW_EDITION_AFTER_MS ? 'announce' : 'none';
}
