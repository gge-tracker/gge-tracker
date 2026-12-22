//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import { FillState, ReadStopped } from './fill-state';
import { LiveLootPlayer, LiveLootSweep } from './live-loot';
import { LiveMightSweep, mergeLivePlayers } from './live-might';
import { PromotionOutcome } from './live-promote';
import { endedBeforeReset, mayStartLootRead } from './live-reset-window';
import { LootReset } from './loot-reset';

export type LootStatus = 'stored' | 'paused-for-reset' | 'dropped-at-reset' | 'old-week' | 'failed';
export type CastleStatus = 'promoted' | 'fill-running' | 'fill-died' | 'refused' | 'failed';

export interface LivePassSteps {
  reset: LootReset | null;
  now(): number;
  fillState(): Promise<FillState>;
  readLoot(): Promise<LiveLootSweep>;
  // Answers null when the game still showed the scores of last week
  storeLoot(sweep: LiveLootSweep, startedAt: number, finishedAt: number): Promise<number | null>;
  readMight(): Promise<LiveMightSweep>;
  promote(players: LiveLootPlayer[], readAt: number): Promise<PromotionOutcome>;
}

export interface LivePassResult {
  deferred: boolean;
  loot: LootStatus | null;
  storedLoot: number;
  lootSweep: LiveLootSweep | null;
  castles: CastleStatus | null;
  mightSweep: LiveMightSweep | null;
  promotion: PromotionOutcome | null;
  errors: unknown[];
}

export async function runLivePass(steps: LivePassSteps): Promise<LivePassResult> {
  const result: LivePassResult = {
    deferred: false,
    loot: null,
    storedLoot: 0,
    lootSweep: null,
    castles: null,
    mightSweep: null,
    promotion: null,
    errors: [],
  };
  const state = await steps.fillState();
  if (state === 'running') return { ...result, deferred: true };
  try {
    await refreshLoot(steps, result);
    if (state === 'stale') result.castles = 'fill-died';
    else await refreshCastles(steps, result);
  } catch (error) {
    if (!(error instanceof ReadStopped)) throw error;
    result.deferred = true;
  }
  return result;
}

async function refreshLoot(steps: LivePassSteps, result: LivePassResult): Promise<void> {
  const startedAt = steps.now();
  if (!mayStartLootRead(startedAt, steps.reset)) {
    result.loot = 'paused-for-reset';
    return;
  }
  try {
    const sweep = await steps.readLoot();
    const finishedAt = steps.now();
    if (!endedBeforeReset(startedAt, finishedAt, steps.reset)) {
      result.loot = 'dropped-at-reset';
      return;
    }
    result.lootSweep = sweep;
    const stored = await steps.storeLoot(sweep, startedAt, finishedAt);
    result.storedLoot = stored ?? 0;
    result.loot = stored === null ? 'old-week' : 'stored';
  } catch (error) {
    if (error instanceof ReadStopped) throw error;
    result.loot = 'failed';
    result.errors.push(error);
  }
}

async function refreshCastles(steps: LivePassSteps, result: LivePassResult): Promise<void> {
  try {
    const sweep = await steps.readMight();
    result.mightSweep = sweep;
    const players = mergeLivePlayers(sweep.players, result.lootSweep?.players ?? []);
    result.promotion = await steps.promote(players, steps.now());
    if (result.promotion.promoted) result.castles = 'promoted';
    else if (result.promotion.refusedChanges === undefined) result.castles = 'fill-running';
    else {
      result.castles = 'refused';
      result.errors.push(new Error(`${result.promotion.refusedChanges} players changed at once, castles not written`));
    }
  } catch (error) {
    if (error instanceof ReadStopped) throw error;
    result.castles = 'failed';
    result.errors.push(error);
  }
}
