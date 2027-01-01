import { ApiWoaEventReference, WoaEventList } from '@ggetracker-interfaces/empire-ranking';

const MIN_BAR_PERCENT = 10;

export interface WoaAttendanceBar {
  id: string;
  date: Date;
  played: WoaEventList | null;
  height: number;
}

export function woaAttendance(recentEvents: ApiWoaEventReference[], played: WoaEventList[]): WoaAttendanceBar[] {
  const playedById = new Map(played.map((event) => [event.id, event]));
  const bars = recentEvents.map(({ id, date }) => ({ id, date: new Date(date), played: playedById.get(id) ?? null }));
  const best = bestScore(bars.flatMap((bar) => bar.played ?? []));
  return bars.map((bar) => ({ ...bar, height: bar.played ? scorePercent(bar.played, best) : 0 })).reverse();
}

export function bestScore(events: WoaEventList[]): number {
  return Math.max(1, ...events.map((event) => Number(event.point)));
}

export function scorePercent(event: WoaEventList, best: number): number {
  return Math.max(MIN_BAR_PERCENT, Math.round((Number(event.point) / best) * 100));
}
