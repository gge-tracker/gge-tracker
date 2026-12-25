//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import { LootReset, lootWeekEnd, lootWeekStart } from './loot-reset';

const MINUTE_MS = 60_000;

export const PAUSE_BEFORE_RESET_MS = 5 * MINUTE_MS;
export const PAUSE_AFTER_RESET_MS = 5 * MINUTE_MS;
export const RESET_MARGIN_MS = 3 * MINUTE_MS;
export const OLD_WEEK_CHECK_MS = 120 * MINUTE_MS;

export function mayHoldOldWeek(at: number, reset: LootReset | null): boolean {
  return reset !== null && at - lootWeekStart(at, reset) < OLD_WEEK_CHECK_MS;
}

export function mayStartLootRead(at: number, reset: LootReset | null): boolean {
  if (reset === null) return true;
  const weekStart = lootWeekStart(at, reset);
  return at - weekStart >= PAUSE_AFTER_RESET_MS && lootWeekEnd(weekStart, reset) - at > PAUSE_BEFORE_RESET_MS;
}

export function endedBeforeReset(startedAt: number, finishedAt: number, reset: LootReset | null): boolean {
  if (reset === null) return true;
  return finishedAt < lootWeekEnd(lootWeekStart(startedAt, reset), reset) - RESET_MARGIN_MS;
}
