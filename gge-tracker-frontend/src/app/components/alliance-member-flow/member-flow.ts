import { ApiUpdateAlliancePlayers } from '@ggetracker-interfaces/empire-ranking';

export type FlowDirection = 'joined' | 'left';
export type FlowPeriod = '7d' | '30d' | '90d' | '365d' | 'all' | 'custom';
export type FlowSort = 'recent' | 'might';
export type BucketUnit = 'day' | 'week' | 'month';

export type PresetPeriod = Exclude<FlowPeriod, 'custom'>;
export const FLOW_PERIODS: PresetPeriod[] = ['7d', '30d', '90d', '365d', 'all'];
export const NO_ALLIANCE_KEY = 'none';

const DAY_MS = 86_400_000;
const PERIOD_DAYS: Record<'7d' | '30d' | '90d' | '365d', number> = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 };
const MAX_DAY_BUCKETS = 62;
const MAX_WEEK_BUCKETS_DAYS = 400;

export interface FlowRange {
  start: number;
  end: number;
}

export interface FlowMove {
  key: string;
  at: number;
  direction: FlowDirection;
  playerId: string | null;
  playerName: string;
  searchName: string;
  level: number | null;
  legendaryLevel: number | null;
  might: number;
  counterpartKey: string;
  counterpartId: string | null;
  counterpartName: string | null;
  searchCounterpart: string;
  isReturn: boolean;
  stayMs: number | null;
}

export interface FlowCounterpart {
  key: string;
  id: string | null;
  name: string | null;
  count: number;
  might: number;
  share: number;
}

export interface FlowBucket {
  start: number;
  end: number;
  joins: number;
  leaves: number;
}

export interface FlowSummary {
  joins: number;
  leaves: number;
  net: number;
  mightIn: number;
  mightOut: number;
  returns: number;
}

export interface FlowFilter {
  direction: FlowDirection | null;
  query: string;
  counterpartKey: string | null;
  bucket: FlowBucket | null;
  returnsOnly: boolean;
}

export function toFlowMoves(updates: ApiUpdateAlliancePlayers[], allianceId: string): FlowMove[] {
  const moves = updates
    .filter((update) => String(update.old_alliance_id) !== String(update.new_alliance_id))
    .map((update, index) => toFlowMove(update, allianceId, index))
    .sort((a, b) => a.at - b.at);
  markHistory(moves);
  return moves.reverse();
}

function toFlowMove(update: ApiUpdateAlliancePlayers, allianceId: string, index: number): FlowMove {
  const direction: FlowDirection = String(update.new_alliance_id) === allianceId ? 'joined' : 'left';
  const counterpartId = direction === 'joined' ? update.old_alliance_id : update.new_alliance_id;
  const counterpartName = direction === 'joined' ? update.old_alliance_name : update.new_alliance_name;
  const playerName = update.player_name ?? '?';
  return {
    key: `${update.player_id}-${update.created_at}-${index}`,
    at: new Date(update.created_at).getTime(),
    direction,
    playerId: update.player_id ? String(update.player_id) : null,
    playerName,
    searchName: normalizeSearch(playerName),
    level: update.level,
    legendaryLevel: update.legendary_level,
    might: Number(update.might_current) || 0,
    counterpartKey: counterpartId ? String(counterpartId) : NO_ALLIANCE_KEY,
    counterpartId: counterpartId ? String(counterpartId) : null,
    counterpartName: counterpartId ? (counterpartName ?? null) : null,
    searchCounterpart: normalizeSearch(counterpartName ?? ''),
    isReturn: false,
    stayMs: null,
  };
}

function markHistory(chronological: FlowMove[]): void {
  const playersWhoLeft = new Set<string>();
  const joinedAt = new Map<string, number>();
  for (const move of chronological) {
    const player = move.playerId ?? move.playerName;
    if (move.direction === 'joined') {
      move.isReturn = playersWhoLeft.has(player);
      joinedAt.set(player, move.at);
      continue;
    }
    playersWhoLeft.add(player);
    const since = joinedAt.get(player);
    if (since !== undefined) move.stayMs = move.at - since;
    joinedAt.delete(player);
  }
}

export function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

export function periodRange(period: FlowPeriod, moves: FlowMove[], now: number, custom: FlowRange | null): FlowRange {
  if (period === 'custom' && custom) return custom;
  if (period === 'all' || period === 'custom') return { start: moves.at(-1)?.at ?? now, end: now + 1 };
  return { start: now - PERIOD_DAYS[period] * DAY_MS, end: now + 1 };
}

export function inRange(moves: FlowMove[], range: FlowRange): FlowMove[] {
  return moves.filter((move) => move.at >= range.start && move.at < range.end);
}

export function firstNonEmptyPeriod(moves: FlowMove[], now: number): FlowPeriod {
  return (
    FLOW_PERIODS.slice(1).find((period) => inRange(moves, periodRange(period, moves, now, null)).length > 0) ?? 'all'
  );
}

export function dayRange(firstDay: number, lastDay: number): FlowRange {
  const start = bucketStart(Math.min(firstDay, lastDay), 'day');
  return { start, end: nextBucket(bucketStart(Math.max(firstDay, lastDay), 'day'), 'day') };
}

export function summarize(moves: FlowMove[]): FlowSummary {
  const summary: FlowSummary = { joins: 0, leaves: 0, net: 0, mightIn: 0, mightOut: 0, returns: 0 };
  for (const move of moves) {
    if (move.direction === 'joined') {
      summary.joins++;
      summary.mightIn += move.might;
      if (move.isReturn) summary.returns++;
    } else {
      summary.leaves++;
      summary.mightOut += move.might;
    }
  }
  summary.net = summary.joins - summary.leaves;
  return summary;
}

export function counterparts(moves: FlowMove[], direction: FlowDirection): FlowCounterpart[] {
  const byKey = new Map<string, FlowCounterpart>();
  let total = 0;
  for (const move of moves) {
    if (move.direction !== direction) continue;
    total++;
    const entry = byKey.get(move.counterpartKey) ?? {
      key: move.counterpartKey,
      id: move.counterpartId,
      name: move.counterpartName,
      count: 0,
      might: 0,
      share: 0,
    };
    entry.count++;
    entry.might += move.might;
    byKey.set(move.counterpartKey, entry);
  }
  return [...byKey.values()]
    .map((entry) => ({ ...entry, share: total > 0 ? entry.count / total : 0 }))
    .sort((a, b) => b.count - a.count || b.might - a.might);
}

export function buckets(moves: FlowMove[], range: FlowRange, unit: BucketUnit): FlowBucket[] {
  const result: FlowBucket[] = [];
  let start = bucketStart(range.start, unit);
  while (start < range.end) {
    const end = nextBucket(start, unit);
    result.push({ start, end, joins: 0, leaves: 0 });
    start = end;
  }
  for (const move of moves) {
    const bucket = result.find((candidate) => move.at >= candidate.start && move.at < candidate.end);
    if (!bucket) continue;
    if (move.direction === 'joined') bucket.joins++;
    else bucket.leaves++;
  }
  return result;
}

export function bucketUnit(range: FlowRange): BucketUnit {
  const days = (range.end - range.start) / DAY_MS;
  if (days <= MAX_DAY_BUCKETS) return 'day';
  return days <= MAX_WEEK_BUCKETS_DAYS ? 'week' : 'month';
}

function bucketStart(instant: number, unit: BucketUnit): number {
  const date = new Date(instant);
  date.setHours(0, 0, 0, 0);
  if (unit === 'week') date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  if (unit === 'month') date.setDate(1);
  return date.getTime();
}

function nextBucket(start: number, unit: BucketUnit): number {
  const date = new Date(start);
  if (unit === 'day') date.setDate(date.getDate() + 1);
  if (unit === 'week') date.setDate(date.getDate() + 7);
  if (unit === 'month') date.setMonth(date.getMonth() + 1);
  return date.getTime();
}

export function matchesQuery(moves: FlowMove[], query: string): number {
  const needle = normalizeSearch(query);
  if (!needle) return 0;
  return moves.filter((move) => move.searchName.includes(needle) || move.searchCounterpart.includes(needle)).length;
}

export function applyFilter(moves: FlowMove[], filter: FlowFilter, sort: FlowSort): FlowMove[] {
  const query = normalizeSearch(filter.query);
  const filtered = moves.filter(
    (move) =>
      (!filter.direction || move.direction === filter.direction) &&
      (!filter.counterpartKey || move.counterpartKey === filter.counterpartKey) &&
      (!filter.bucket || (move.at >= filter.bucket.start && move.at < filter.bucket.end)) &&
      (!filter.returnsOnly || move.isReturn) &&
      (!query || move.searchName.includes(query) || move.searchCounterpart.includes(query)),
  );
  return sort === 'might' ? [...filtered].sort((a, b) => b.might - a.might) : filtered;
}
