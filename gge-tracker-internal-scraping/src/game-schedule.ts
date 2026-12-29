//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import { LootReset, lootWeekStart } from './loot-reset';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

// The game starts its weekly reset after about 6 minutes, so choosing 10
export const RESET_SETTLE_MS = 10 * MINUTE_MS;

const RESTART_FROM_MS = (2 * 60 + 27) * MINUTE_MS;
const RESTART_UNTIL_MS = (2 * 60 + 35) * MINUTE_MS;

export function resetSettleLeftMs(at: number, reset: LootReset | null): number {
  if (reset === null) return 0;
  return Math.max(0, lootWeekStart(at, reset) + RESET_SETTLE_MS - at);
}

export function isNightlyRestart(at: number): boolean {
  const timeOfDay = at % DAY_MS;
  return timeOfDay >= RESTART_FROM_MS && timeOfDay < RESTART_UNTIL_MS;
}
