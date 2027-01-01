import * as express from 'express';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { EventOccurrence, EventOccurrences } from '../helper/event-occurrences';
import { HttpCache } from '../helper/http-cache';
import { DEFAULT_LOOT_RESET, lootWeekEnd, lootWeekStart } from '../helper/loot-reset';
import { RankingUniverse } from '../helper/ranking-universe';
import { RealtimeEvent, RealtimeEventCatalog } from '../helper/realtime-event-catalog';
import { ApiProfiles, ProfileContext } from './api-profiles';

interface Member {
  id: number;
  name: string;
  allianceRank: number | null;
  level: number | null;
  legendaryLevel: number | null;
  might: number;
  memberSince: string | null;
}

interface MightTrend {
  gain7d: number | null;
  gain30d: number | null;
  lastRiseAt: number | null;
}

interface LootTrend {
  byWeek: Map<number, number>;
  lastRiseAt: number | null;
}

interface Edition {
  event: string;
  occurrence: EventOccurrence;
  scores: Map<number, number>;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const CACHE_TTL_SECONDS = 3600;
const WEEKS = 5;
const EDITIONS_PER_EVENT = 5;
const WINDOW_DAYS = 30;
const WINDOW_START_MARGIN_MS = DAY_MS;

/**
 * What each current member of an alliance did lately: weekly loot, might gained, scores in the kingdom events
 */
export abstract class ApiAllianceActivity implements ApiHelper {
  public static async getAllianceActivity(request: express.Request, response: express.Response): Promise<void> {
    const id = ApiHelper.verifyIdWithCountryCode(request.params.allianceId);
    const context = id === false ? null : ApiProfiles.contextFor(id, new Set());
    const olapDatabase = context && ApiHelper.ggeTrackerManager.getOlapDatabase(context.server);
    if (!context || !olapDatabase) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidAllianceId });
      return;
    }
    try {
      const dataVersion = await ApiHelper.getCacheVersion(ApiHelper.redisClient, context.server);
      const key = `alliance-activity:${context.server}:${dataVersion}:${context.id}`;
      const caching = { etag: HttpCache.etagFromCacheKey(key), dataVersion, maxAgeSeconds: CACHE_TTL_SECONDS };
      if (HttpCache.handleConditional(request, response, caching)) return;
      const cached = await ApiHelper.redisClient.get(key);
      if (cached) {
        response.status(ApiHelper.HTTP_OK).send(JSON.parse(cached));
        return;
      }
      const allianceName = await this.readAllianceName(context);
      if (allianceName === null) {
        response.status(ApiHelper.HTTP_NOT_FOUND).send({ error: RouteErrorMessagesEnum.AllianceNotFound });
        return;
      }
      const activity = await this.build(context, olapDatabase);
      const body = {
        server: context.server,
        alliance_id: String(context.id),
        alliance_name: allianceName,
        ...activity,
      };
      void ApiHelper.updateCache(key, body, CACHE_TTL_SECONDS);
      response.status(ApiHelper.HTTP_OK).send(body);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getAllianceActivity', request);
    }
  }

  private static async build(context: ProfileContext, olapDatabase: string): Promise<Record<string, unknown>> {
    const members = await this.readMembers(context);
    const ids = members.map((member) => member.id);
    // Everything is measured from the last stored reading, so a late fill never makes a member look inactive
    const asOf = ids.length === 0 ? null : await this.readLastReading(olapDatabase, ids);
    if (asOf === null) return { as_of: null, weeks: [], editions: [], members: [] };

    const weekStarts = this.weekStartsBefore(asOf, context.code);
    const [might, loot, editions] = await Promise.all([
      this.readMight(olapDatabase, ids, asOf),
      this.readLoot(olapDatabase, ids, weekStarts, asOf),
      this.readEditions(context.server, olapDatabase, ids),
    ]);
    const weeks = this.collectedWeeks(weekStarts, loot);
    return {
      as_of: new Date(asOf).toISOString(),
      weeks: weeks.map((start) => this.describeWeek(start, asOf, context.code, loot)),
      editions: editions.map((edition) => this.describeEdition(edition, members, asOf)),
      members: members.map((member) => ({
        player_id: ApiHelper.addCountryCode(String(member.id), context.code),
        player_name: member.name,
        alliance_rank: member.allianceRank,
        level: member.level,
        legendary_level: member.legendaryLevel,
        might_current: member.might,
        member_since: member.memberSince,
        might_gain_7d: might.get(member.id)?.gain7d ?? null,
        might_gain_30d: might.get(member.id)?.gain30d ?? null,
        last_gain_at: this.lastGainAt(might.get(member.id), loot.get(member.id)),
        loot: weeks.map((start) => loot.get(member.id)?.byWeek.get(start) ?? 0),
        scores: editions.map((edition) => edition.scores.get(member.id) ?? null),
      })),
    };
  }

  private static lastGainAt(might: MightTrend | undefined, loot: LootTrend | undefined): string | null {
    const last = Math.max(might?.lastRiseAt ?? 0, loot?.lastRiseAt ?? 0);
    return last === 0 ? null : new Date(last).toISOString();
  }

  private static describeWeek(
    start: number,
    asOf: number,
    code: string,
    loot: Map<number, LootTrend>,
  ): Record<string, unknown> {
    const end = lootWeekEnd(start, this.lootResetOf(code));
    const totals = [...loot.values()].map((trend) => trend.byWeek.get(start) ?? 0);
    return {
      started_at: new Date(start).toISOString(),
      ended_at: new Date(end).toISOString(),
      running: end > asOf,
      looters: totals.filter((total) => total > 0).length,
      loot: totals.reduce((sum, total) => sum + total, 0),
    };
  }

  private static describeEdition(edition: Edition, members: Member[], asOf: number): Record<string, unknown> {
    const { started_at: startedAt, ended_at: endedAt } = edition.occurrence;
    const eligible = members.filter((member) => member.memberSince === null || member.memberSince <= endedAt);
    const scores = eligible.flatMap((member) => edition.scores.get(member.id) ?? []);
    return {
      event: edition.event,
      started_at: startedAt,
      ended_at: endedAt,
      running: asOf - Date.parse(endedAt) < EventOccurrences.RUNNING_WINDOW_MS,
      eligible: eligible.length,
      played: scores.length,
      points: scores.reduce((sum, score) => sum + score, 0),
    };
  }

  private static lootResetOf(code: string): typeof DEFAULT_LOOT_RESET {
    return ApiHelper.ggeTrackerManager.getServerLootResetByCode(code) ?? DEFAULT_LOOT_RESET;
  }

  private static weekStartsBefore(asOf: number, code: string): number[] {
    const reset = this.lootResetOf(code);
    const starts = [lootWeekStart(asOf, reset)];
    while (starts.length < WEEKS) starts.push(lootWeekStart(starts.at(-1)! - HOUR_MS, reset));
    return starts;
  }

  private static collectedWeeks(starts: number[], loot: Map<number, LootTrend>): number[] {
    const trends = [...loot.values()];
    const oldest = starts.findLastIndex((start) => trends.some((trend) => trend.byWeek.has(start)));
    return starts.slice(0, Math.max(1, oldest + 1));
  }

  private static async readAllianceName(context: ProfileContext): Promise<string | null> {
    const { rows } = await context.pool.query<{ name: string }>('SELECT name FROM alliances WHERE id = $1', [
      context.localId,
    ]);
    return rows[0]?.name ?? null;
  }

  private static async readMembers(context: ProfileContext): Promise<Member[]> {
    const { rows } = await context.pool.query(
      `SELECT P.id, P.name, P.alliance_rank, P.level, P.legendary_level, P.might_current,
          to_char(GREATEST(J.joined_at, P.first_seen_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS member_since
        FROM players P
        LEFT JOIN LATERAL (
          SELECT MAX(U.created_at) AS joined_at FROM player_alliance_update U
          WHERE U.player_id = P.id AND U.new_alliance_id = P.alliance_id
        ) J ON TRUE
        WHERE P.alliance_id = $1
        ORDER BY P.might_current DESC NULLS LAST, P.id`,
      [context.localId],
    );
    return rows.map((row: any) => ({
      id: Number(row.id),
      name: row.name,
      allianceRank: row.alliance_rank,
      level: row.level,
      legendaryLevel: row.legendary_level,
      might: Number(row.might_current ?? 0),
      memberSince: row.member_since,
    }));
  }

  private static async readLastReading(olapDatabase: string, ids: number[]): Promise<number | null> {
    const [row] = await this.query(
      `SELECT toUnixTimestamp(max(created_at)) AS at FROM ${olapDatabase}.player_might_history
        WHERE player_id IN {ids:Array(UInt32)}`,
      { ids },
    );
    return Number(row?.at ?? 0) * 1000 || null;
  }

  private static async readMight(olapDatabase: string, ids: number[], asOf: number): Promise<Map<number, MightTrend>> {
    const weekAgo = asOf - 7 * DAY_MS;
    const monthAgo = asOf - WINDOW_DAYS * DAY_MS;
    const rows = await this.query(
      `SELECT player_id,
          argMax(point, created_at) AS latest,
          argMinIf(point, created_at, created_at >= {weekAgo:DateTime}) AS week_base,
          argMin(point, created_at) AS month_base,
          toUnixTimestamp(min(created_at)) AS first_at,
          toUnixTimestamp(maxIf(created_at, point > previous)) AS last_rise_at
        FROM (${this.readingsWithPrevious(olapDatabase, 'player_might_history')})
        GROUP BY player_id`,
      { ids, from: this.seconds(monthAgo), to: this.seconds(asOf), weekAgo: this.seconds(weekAgo) },
    );
    return new Map(
      rows.map((row) => {
        const firstAt = Number(row.first_at) * 1000;
        const latest = Number(row.latest);
        const covers = (from: number): boolean => firstAt <= from + WINDOW_START_MARGIN_MS;
        return [
          Number(row.player_id),
          {
            gain7d: covers(weekAgo) ? latest - Number(row.week_base) : null,
            gain30d: covers(monthAgo) ? latest - Number(row.month_base) : null,
            lastRiseAt: Number(row.last_rise_at) * 1000 || null,
          },
        ];
      }),
    );
  }

  private static async readLoot(
    olapDatabase: string,
    ids: number[],
    weekStarts: number[],
    asOf: number,
  ): Promise<Map<number, LootTrend>> {
    const rows = await this.query(
      `SELECT player_id, arrayCount(start -> start <= created_at, {starts:Array(DateTime)}) AS week,
          max(point) AS best, toUnixTimestamp(maxIf(created_at, point > previous)) AS last_rise_at
        FROM (${this.readingsWithPrevious(olapDatabase, 'player_loot_history')})
        GROUP BY player_id, week`,
      {
        ids,
        starts: weekStarts.map((start) => this.seconds(start)),
        from: this.seconds(weekStarts.at(-1)!),
        to: this.seconds(asOf),
      },
    );
    const trends = new Map<number, LootTrend>();
    for (const row of rows) {
      const id = Number(row.player_id);
      const trend = trends.get(id) ?? { byWeek: new Map<number, number>(), lastRiseAt: null };
      trend.byWeek.set(weekStarts[weekStarts.length - Number(row.week)], Number(row.best));
      trend.lastRiseAt = Math.max(trend.lastRiseAt ?? 0, Number(row.last_rise_at) * 1000) || null;
      trends.set(id, trend);
    }
    return trends;
  }

  private static async readEditions(server: string, olapDatabase: string, ids: number[]): Promise<Edition[]> {
    const events = RealtimeEventCatalog.eventsOf(RankingUniverse.gameOfServerName(server));
    const editions = await Promise.all(events.map((event) => this.readEventEditions(server, olapDatabase, event, ids)));
    return editions
      .flat()
      .sort((a, b) => b.occurrence.ended_at.localeCompare(a.occurrence.ended_at) || a.event.localeCompare(b.event));
  }

  private static async readEventEditions(
    server: string,
    olapDatabase: string,
    event: RealtimeEvent,
    ids: number[],
  ): Promise<Edition[]> {
    const stored = await EventOccurrences.list(server, olapDatabase, event);
    const occurrences = stored.slice(0, EDITIONS_PER_EVENT);
    if (occurrences.length === 0) return [];
    const rows = await this.query(
      `SELECT player_id, arrayCount(start -> start <= created_at, {starts:Array(DateTime)}) AS edition,
          max(point) AS best
        FROM ${olapDatabase}.${event.table}
        WHERE player_id IN {ids:Array(UInt32)} AND point > 0
          AND created_at >= {from:DateTime} AND created_at <= {to:DateTime}
        GROUP BY player_id, edition`,
      {
        ids,
        starts: occurrences.map((occurrence) => this.startingHour(occurrence)),
        from: this.startingHour(occurrences.at(-1)!),
        to: this.seconds(Date.parse(occurrences[0].ended_at)),
      },
    );
    const editions = occurrences.map((occurrence) => ({
      event: event.slug,
      occurrence,
      scores: new Map<number, number>(),
    }));
    for (const row of rows) {
      editions[editions.length - Number(row.edition)].scores.set(Number(row.player_id), Number(row.best));
    }
    return editions;
  }

  private static readingsWithPrevious(olapDatabase: string, table: string): string {
    return `
      SELECT player_id, created_at, point,
        lagInFrame(point, 1, point) OVER (
          PARTITION BY player_id ORDER BY created_at ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS previous
      FROM ${olapDatabase}.${table}
      WHERE player_id IN {ids:Array(UInt32)} AND created_at >= {from:DateTime} AND created_at <= {to:DateTime}`;
  }

  // A score is stored a few seconds away from the reading time of its edition
  private static startingHour(occurrence: EventOccurrence): number {
    return this.seconds(new Date(occurrence.started_at).setUTCMinutes(0, 0, 0));
  }

  private static seconds(instant: number): number {
    return Math.floor(instant / 1000);
  }

  private static async query(query: string, parameters: Record<string, unknown>): Promise<any[]> {
    const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const result = await clickhouse.query({ query, query_params: parameters });
    const { data } = (await result.json()) as { data: any[] };
    return data;
  }
}
