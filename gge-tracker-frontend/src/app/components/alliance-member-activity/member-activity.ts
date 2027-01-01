import {
  ApiAllianceActivity,
  ApiAllianceActivityEdition,
  ApiAllianceActivityMember,
  ApiRealtimeEventSlug,
} from '@ggetracker-interfaces/empire-ranking';

export type MarkState = 'played' | 'missed' | 'pending' | 'absent';
export type ActivitySignal = 'quiet' | 'missed' | 'newcomer' | 'climber';
export type SortKey = 'name' | 'level' | 'might' | 'loot' | 'gain' | 'last' | 'participation' | `edition-${number}`;

export interface MemberMark {
  index: number;
  edition: ApiAllianceActivityEdition;
  state: MarkState;
  score: number | null;
}

export interface MemberRow {
  member: ApiAllianceActivityMember;
  marks: MemberMark[];
  participation: number | null;
  signals: Set<ActivitySignal>;
}

const DAY_MS = 86_400_000;
const QUIET_DAYS = 7;
const NEWCOMER_DAYS = 30;
const CLIMBERS = 5;
// Under this many editions, playing none says nothing yet
const MIN_JUDGED_EDITIONS = 3;
export const MISSED_EDITIONS = 5;

export function toRows(activity: ApiAllianceActivity): MemberRow[] {
  const asOf = Date.parse(activity.as_of ?? '');
  const climbers = new Set(
    activity.members
      .filter((member) => (member.might_gain_7d ?? 0) > 0)
      .sort((a, b) => b.might_gain_7d! - a.might_gain_7d!)
      .slice(0, CLIMBERS)
      .map((member) => member.player_id),
  );
  return activity.members.map((member) => {
    const marks = activity.editions.map((edition, index) => ({
      index,
      edition,
      score: member.scores[index],
      state: markState(member, edition, index),
    }));
    const signals = new Set<ActivitySignal>();
    if (isQuiet(member, asOf)) signals.add('quiet');
    if (hasMissedLatest(marks)) signals.add('missed');
    if (ageInDays(member.member_since, asOf) < NEWCOMER_DAYS) signals.add('newcomer');
    if (climbers.has(member.player_id)) signals.add('climber');
    return { member, marks, participation: participationOf(marks), signals };
  });
}

export function participationOf(marks: MemberMark[]): number | null {
  const judged = marks.filter((mark) => !mark.edition.running && mark.state !== 'absent');
  if (judged.length === 0) return null;
  return judged.filter((mark) => mark.state === 'played').length / judged.length;
}

export function averageParticipation(rows: MemberRow[]): number | null {
  return participationOf(rows.flatMap((row) => row.marks));
}

export function marksOf(row: MemberRow, event: ApiRealtimeEventSlug): MemberMark[] {
  return row.marks.filter((mark) => mark.edition.event === event).reverse();
}

export function sortRows(rows: MemberRow[], key: SortKey, descending: boolean): MemberRow[] {
  const direction = descending ? -1 : 1;
  return [...rows].sort((a, b) => {
    if (key === 'name') return direction * a.member.player_name.localeCompare(b.member.player_name);
    const left = sortValue(a, key);
    const right = sortValue(b, key);
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    return direction * (left - right) || b.member.might_current - a.member.might_current;
  });
}

export function toCsv(headers: string[], rows: (string | number | null)[][]): string {
  return '\u{FEFF}' + [headers, ...rows].map((row) => row.map((cell) => csvCell(cell)).join(';')).join('\r\n');
}

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  // A spreadsheet runs a cell that starts with one of these as a formula
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

function sortValue(row: MemberRow, key: SortKey): number | null {
  switch (key) {
    case 'level': {
      return (row.member.level ?? 0) + (row.member.legendary_level ?? 0);
    }
    case 'might': {
      return row.member.might_current;
    }
    case 'loot': {
      return row.member.loot[0] ?? 0;
    }
    case 'gain': {
      return row.member.might_gain_7d;
    }
    case 'last': {
      return row.member.last_gain_at === null ? 0 : Date.parse(row.member.last_gain_at);
    }
    case 'participation': {
      return row.participation;
    }
    default: {
      return row.member.scores[Number(key.slice('edition-'.length))] ?? null;
    }
  }
}

function markState(member: ApiAllianceActivityMember, edition: ApiAllianceActivityEdition, index: number): MarkState {
  if (member.scores[index] !== null) return 'played';
  if (member.member_since !== null && member.member_since > edition.ended_at) return 'absent';
  return edition.running ? 'pending' : 'missed';
}

function ageInDays(at: string | null, asOf: number): number {
  return at === null ? Infinity : (asOf - Date.parse(at)) / DAY_MS;
}

function isQuiet(member: ApiAllianceActivityMember, asOf: number): boolean {
  return ageInDays(member.last_gain_at, asOf) >= QUIET_DAYS && ageInDays(member.member_since, asOf) >= QUIET_DAYS;
}

function hasMissedLatest(marks: MemberMark[]): boolean {
  const played = marks.some((mark) => mark.edition.running && mark.state === 'played');
  const latest = marks.filter((mark) => !mark.edition.running).slice(0, MISSED_EDITIONS);
  const judged = latest.filter((mark) => mark.state !== 'absent');
  return !played && judged.length >= MIN_JUDGED_EDITIONS && judged.every((mark) => mark.state === 'missed');
}
