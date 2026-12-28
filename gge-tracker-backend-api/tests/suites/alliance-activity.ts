import { Report, Section } from '../lib/report';
import { Seeds } from '../lib/bootstrap';
import { request } from '../lib/http';
import { ServerEntry, discoverServers } from '../lib/servers-source';
import { FixtureDatabase, fixtureHost, isLocalHost, openFixtureDatabase } from '../lib/postgres';
import { localTarget, query } from '../lib/clickhouse';
import { DEFAULT_LOOT_RESET, lootWeekEnd, lootWeekStart } from '../../src/api/helper/loot-reset';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const EVENTS: Record<string, string> = {
  nomad: 'player_event_nomad_history',
  samurai: 'player_event_samurai_history',
  bloodcrow: 'player_event_bloodcrow_history',
  'war-realms': 'player_event_war_realms_history',
  'berimond-kingdom': 'player_event_berimond_kingdom_history',
};
const EDITIONS_PER_EVENT = 5;
const WEEKS = 5;
const LISTED_PROBLEMS = 5;

interface Reading {
  at: number;
  point: number;
}

interface Edition {
  event: string;
  start: number;
  end: number;
  scores: Map<number, number>;
}

interface Truth {
  asOf: number;
  members: { id: number; name: string; since: number | null }[];
  might: Map<number, Reading[]>;
  loot: Map<number, Reading[]>;
  editions: Edition[];
}

interface Context {
  section: Section;
  server: ServerEntry;
  db: FixtureDatabase;
}

async function readings(ctx: Context, table: string, ids: number[]): Promise<Map<number, Reading[]>> {
  const result = await query(
    localTarget(),
    `SELECT player_id, toUnixTimestamp(created_at), point FROM ${ctx.server.olapDatabase}.${table}
      WHERE player_id IN (${ids.join(',')}) ORDER BY player_id, created_at`,
    table,
  );
  if (!result.ok) throw new Error(`${table}: ${result.error}`);
  const byPlayer = new Map<number, Reading[]>();
  for (const [player, at, point] of result.rows) {
    const list = byPlayer.get(Number(player)) ?? [];
    list.push({ at: Number(at) * 1000, point: Number(point) });
    byPlayer.set(Number(player), list);
  }
  return byPlayer;
}

async function editionsOf(ctx: Context, event: string, ids: number[]): Promise<Edition[]> {
  const table = EVENTS[event];
  const dates = await query(
    localTarget(),
    `SELECT DISTINCT toUnixTimestamp(created_at) AS at FROM ${ctx.server.olapDatabase}.event_dates
      WHERE table_name = '${table}' ORDER BY at`,
    `${table} dates`,
  );
  if (!dates.ok) throw new Error(`${table} dates: ${dates.error}`);
  const editions: Edition[] = [];
  for (const [raw] of dates.rows) {
    const at = Number(raw) * 1000;
    const last = editions.at(-1);
    if (last && at - last.end <= DAY_MS) last.end = at;
    else editions.push({ event, start: at, end: at, scores: new Map() });
  }
  const kept = editions.slice(-EDITIONS_PER_EVENT);
  for (const [player, list] of await readings(ctx, table, ids)) {
    for (const { at, point } of list) {
      const edition = kept.find(({ start, end }) => at >= start - HOUR_MS && at <= end);
      if (edition && point > 0) edition.scores.set(player, Math.max(point, edition.scores.get(player) ?? 0));
    }
  }
  return kept;
}

async function readTruth(ctx: Context, allianceId: number): Promise<Truth> {
  const members = await ctx.db.query<{ id: number; name: string; first_seen: string | null }>(
    `SELECT id, name, EXTRACT(EPOCH FROM first_seen_at) * 1000 AS first_seen FROM players
      WHERE alliance_id = $1 ORDER BY might_current DESC NULLS LAST, id`,
    [allianceId],
    'members',
  );
  const joins = await ctx.db.query<{ player_id: number; at: string }>(
    `SELECT player_id, EXTRACT(EPOCH FROM created_at) * 1000 AS at FROM player_alliance_update WHERE new_alliance_id = $1`,
    [allianceId],
    'joins',
  );
  const ids = members.map((member) => Number(member.id));
  const [might, loot, ...editions] = await Promise.all([
    readings(ctx, 'player_might_history', ids),
    readings(ctx, 'player_loot_history', ids),
    ...Object.keys(EVENTS).map((event) => editionsOf(ctx, event, ids)),
  ]);
  return {
    asOf: Math.max(...[...might.values()].flat().map((reading) => reading.at)),
    members: members.map((member) => {
      const known = joins.filter((join) => join.player_id === member.id).map((join) => Number(join.at));
      if (member.first_seen !== null) known.push(Number(member.first_seen));
      return { id: Number(member.id), name: member.name, since: known.length > 0 ? Math.max(...known) : null };
    }),
    might,
    loot,
    editions: editions.flat(),
  };
}

function gain(list: Reading[], asOf: number, days: number): number | null {
  const from = asOf - days * DAY_MS;
  const window = list.filter((reading) => reading.at >= from && reading.at <= asOf);
  if (window.length === 0 || window[0].at > from + DAY_MS) return null;
  return window.at(-1)!.point - window[0].point;
}

function lastRise(list: Reading[], from: number, asOf: number): number {
  const window = list.filter((reading) => reading.at >= from && reading.at <= asOf);
  return window.reduce((last, reading, index) => (index > 0 && reading.point > window[index - 1].point ? reading.at : last), 0);
}

function same(problems: string[], label: string, actual: unknown, expected: unknown): void {
  if (actual !== expected) problems.push(`${label}: ${String(actual)}, expected ${String(expected)}`);
}

function judge(section: Section, name: string, problems: string[], compared: number): void {
  const failure = `${problems.length} problems: ${problems.slice(0, LISTED_PROBLEMS).join('; ')}`;
  const detail = problems.length === 0 ? `${compared} values compared` : failure;
  section.expect(name, { ok: problems.length === 0 && compared > 0, detail, expected: 'the values worked out from the raw rows', actual: detail });
}

function time(value: string | null): number | null {
  return value === null ? null : Date.parse(value);
}

function judgeAlliance(ctx: Context, label: string, body: any, truth: Truth): void {
  const reset = ctx.server.lootReset ?? DEFAULT_LOOT_RESET;
  const weekFrom = (count: number): number =>
    Array.from({ length: count - 1 }).reduce<number>((start) => lootWeekStart(start - HOUR_MS, reset), lootWeekStart(truth.asOf, reset));

  const order: string[] = [];
  same(order, 'as_of', time(body.as_of), truth.asOf);
  same(order, 'members', body.members.map((row: any) => row.player_id).join(), truth.members.map(({ id }) => `${id}${ctx.server.code}`).join());
  judge(ctx.section, `${label}: every current member once, strongest first`, order, body.members.length);
  if (order.length > 0) return;

  const weeks: string[] = [];
  let lootCompared = 0;
  for (const [index, week] of body.weeks.entries()) {
    const start = weekFrom(index + 1);
    const end = lootWeekEnd(start, reset);
    same(weeks, `week ${index} start`, time(week.started_at), start);
    same(weeks, `week ${index} running`, week.running, end > truth.asOf);
    let total = 0;
    let looters = 0;
    for (const [row, member] of truth.members.entries()) {
      const best = Math.max(0, ...(truth.loot.get(member.id) ?? []).filter(({ at }) => at >= start && at < end).map(({ point }) => point));
      same(weeks, `${member.name} week ${index}`, body.members[row].loot[index], best);
      total += best;
      looters += best > 0 ? 1 : 0;
      lootCompared += 1;
    }
    same(weeks, `week ${index} loot`, week.loot, total);
    same(weeks, `week ${index} looters`, week.looters, looters);
  }
  judge(ctx.section, `${label}: weekly loot`, weeks, lootCompared);

  const trends: string[] = [];
  for (const [row, member] of truth.members.entries()) {
    const answer = body.members[row];
    const might = truth.might.get(member.id) ?? [];
    const rise = Math.max(
      lastRise(might, truth.asOf - 30 * DAY_MS, truth.asOf),
      lastRise(truth.loot.get(member.id) ?? [], weekFrom(WEEKS), truth.asOf),
    );
    same(trends, `${member.name} 7 days`, answer.might_gain_7d, gain(might, truth.asOf, 7));
    same(trends, `${member.name} 30 days`, answer.might_gain_30d, gain(might, truth.asOf, 30));
    same(trends, `${member.name} last gain`, time(answer.last_gain_at) ?? 0, rise);
    const since = time(answer.member_since);
    const drift = since === null || member.since === null ? (since === member.since ? 0 : Infinity) : Math.abs(since - member.since);
    if (drift > 1) trends.push(`${member.name} member since ${answer.member_since}, expected ${member.since}`);
  }
  judge(ctx.section, `${label}: might gained, last gain and arrival`, trends, truth.members.length * 4);

  const scores: string[] = [];
  same(scores, 'editions', body.editions.length, truth.editions.length);
  let scoresCompared = 0;
  for (const [index, edition] of body.editions.entries()) {
    const wanted = truth.editions.find(({ event, start }) => event === edition.event && start === time(edition.started_at));
    if (!wanted) {
      scores.push(`${edition.event} ${edition.started_at} is not an edition`);
      continue;
    }
    const eligible = truth.members.filter(({ since }) => since === null || since <= wanted.end);
    const played = eligible.filter(({ id }) => wanted.scores.has(id));
    const name = `${edition.event} ${edition.started_at}`;
    same(scores, `${name} end`, time(edition.ended_at), wanted.end);
    same(scores, `${name} eligible`, edition.eligible, eligible.length);
    same(scores, `${name} played`, edition.played, played.length);
    same(scores, `${name} points`, edition.points, played.reduce((sum, { id }) => sum + wanted.scores.get(id)!, 0));
    for (const [row, member] of truth.members.entries()) {
      same(scores, `${member.name} ${name}`, body.members[row].scores[index], wanted.scores.get(member.id) ?? null);
      scoresCompared += 1;
    }
  }
  judge(ctx.section, `${label}: scores and participation per edition`, scores, scoresCompared);
}

export async function runAllianceActivity(report: Report, seeds: Seeds): Promise<void> {
  const section = report.section('alliance-activity');
  const server = discoverServers().find((entry) => entry.key === seeds.server);
  if (!server?.sqlDatabase || !isLocalHost(fixtureHost())) {
    section.skip('alliance activity', 'needs the local fixture databases');
    return;
  }
  const db = openFixtureDatabase(server.sqlDatabase);
  const ctx: Context = { section, server, db };
  try {
    const alliances = await db.query<{ id: number; joins: string }>(
      `SELECT P.alliance_id AS id, COUNT(U.id) AS joins FROM players P
        LEFT JOIN player_alliance_update U ON U.player_id = P.id AND U.new_alliance_id = P.alliance_id
        WHERE P.alliance_id IS NOT NULL GROUP BY P.alliance_id ORDER BY joins DESC, COUNT(*) DESC, P.alliance_id LIMIT 3`,
      [],
      'alliances with arrivals',
    );
    section.expect('the fixture has an alliance with arrivals', Number(alliances[0]?.joins ?? 0) > 0);
    for (const { id } of alliances) {
      const [result, truth] = await Promise.all([request({ path: `/alliances/${id}${server.code}/activity` }), readTruth(ctx, id)]);
      if (section.expect(`alliance ${id} answers 200`, result.status === 200, result.ms)) {
        judgeAlliance(ctx, `alliance ${id}`, result.body, truth);
      }
    }
  } catch (error) {
    section.expect('the fixture databases can be read', { ok: false, detail: String(error) });
  } finally {
    await db.close();
  }
}
