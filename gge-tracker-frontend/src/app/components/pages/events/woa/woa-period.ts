import { WoaPeriod } from '@ggetracker-interfaces/empire-ranking';

const DAY_START_HOUR = 6;
const NIGHT_START_HOUR = 18;

export function woaPeriodOf(from: Date, to: Date): WoaPeriod {
  const middle = new Date((from.getTime() + to.getTime()) / 2);
  const hour = middle.getHours();
  return hour >= DAY_START_HOUR && hour < NIGHT_START_HOUR ? 'day' : 'night';
}
