//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import { randomInt } from 'node:crypto';

const MAP_SIZE = 1286;
const CASTLE_MARGIN = 202;
const PAUSE_MIN_MS = 1000;
const PAUSE_MAX_MS = 5000;
const DEFAULT_ZONE = 101;
const MIN_ZONE = 10;
const MAX_ZONE = 200;

export const KINGDOM_COOLDOWN_MS = 60_000;

export interface DungeonInitOptions {
  auto: boolean;
  zone: number;
}

export interface DungeonScanTile {
  x: number;
  y: number;
  intervalMs: number;
}

export interface DungeonScanPlan {
  kid: number;
  zone: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  tiles: DungeonScanTile[];
  durationMs: number;
}

export function parseDungeonInitOptions(args: string[]): DungeonInitOptions {
  const options: DungeonInitOptions = { auto: false, zone: DEFAULT_ZONE };
  for (const argument of args) {
    const zone = /^(?:--)?zone=(\d+)$/.exec(argument);
    if (argument === 'auto' || argument === '--auto') options.auto = true;
    else if (zone) options.zone = Number(zone[1]);
    else throw new Error(`Unknown option "${argument}". Options: auto, zone=<${MIN_ZONE}-${MAX_ZONE}>`);
  }
  if (options.zone < MIN_ZONE || options.zone > MAX_ZONE) {
    throw new Error(`The zone must be between ${MIN_ZONE} and ${MAX_ZONE}, got ${options.zone}`);
  }
  return options;
}

export function buildDungeonScanPlan(kid: number, castles: { x: number; y: number }[], zone: number): DungeonScanPlan {
  const xs = castles.map(({ x }) => x);
  const ys = castles.map(({ y }) => y);
  const minX = firstEdge(xs, zone);
  const minY = firstEdge(ys, zone);
  const maxX = lastEdge(xs, zone);
  const maxY = lastEdge(ys, zone);

  const tiles: DungeonScanTile[] = [];
  let isReversedRow = false;
  for (let y = minY; y < maxY; y += zone) {
    const row: DungeonScanTile[] = [];
    for (let x = minX; x < maxX; x += zone) {
      row.push({ x, y, intervalMs: randomInt(PAUSE_MIN_MS, PAUSE_MAX_MS + 1) });
    }
    if (isReversedRow) row.reverse();
    tiles.push(...row);
    isReversedRow = !isReversedRow;
  }
  const durationMs = tiles.reduce((total, { intervalMs }) => total + intervalMs, 0);
  return { kid, zone, minX, minY, maxX, maxY, tiles, durationMs };
}

export function totalDurationMs(plans: DungeonScanPlan[]): number {
  const cooldowns = Math.max(0, plans.length - 1) * KINGDOM_COOLDOWN_MS;
  return plans.reduce((total, { durationMs }) => total + durationMs, cooldowns);
}

export function formatDuration(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const units = ['h', 'm', 's'];
  const firstUnit = seconds === 0 ? 2 : parts.findIndex((part) => part > 0);
  return parts
    .slice(firstUnit)
    .map((part, index) => `${part}${units[firstUnit + index]}`)
    .join(' ');
}

export function describeWholeScan(plans: DungeonScanPlan[]): string {
  const kingdoms = plans.map(
    ({ kid, tiles, durationMs }) => `  - world ${kid}: ${tiles.length} requests, ${formatDuration(durationMs)}`,
  );
  const cooldowns = `${plans.length - 1} x ${formatDuration(KINGDOM_COOLDOWN_MS)}`;
  return [
    'Whole scan:',
    ...kingdoms,
    `  - cooldowns between worlds: ${cooldowns}`,
    `  Total time: ${formatDuration(totalDurationMs(plans))}`,
    '',
  ].join('\n');
}

export function describeKingdomScan(plan: DungeonScanPlan): string {
  return [
    `About to retrieve dungeons for world ${plan.kid} with the following parameters:`,
    `  - x: ${plan.minX} to ${plan.maxX}`,
    `  - y: ${plan.minY} to ${plan.maxY}`,
    `  - zone: ${plan.zone}x${plan.zone}`,
    `  - requests: ${plan.tiles.length}`,
    `  - time: ${formatDuration(plan.durationMs)}`,
    '',
  ].join('\n');
}

function firstEdge(positions: number[], zone: number): number {
  const lowest = positions.reduce((low, position) => Math.min(low, position), Infinity);
  return Math.floor(Math.max(0, lowest - CASTLE_MARGIN) / zone) * zone;
}

function lastEdge(positions: number[], zone: number): number {
  const highest = positions.reduce((high, position) => Math.max(high, position), -Infinity);
  return Math.ceil((Math.min(MAP_SIZE, highest + CASTLE_MARGIN) + 1) / zone) * zone;
}
