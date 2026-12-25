import { NodeClickHouseClient } from '@clickhouse/client/dist/client';
import * as express from 'express';
import * as pg from 'pg';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { VersionedCache } from '../helper/cache/versioned-cache';
import { EventReadings } from '../helper/event-readings';
import { RankingUniverse } from '../helper/ranking-universe';
import { RealtimeEvent, RealtimeEventCatalog } from '../helper/realtime-event-catalog';
import {
  BridgeAnswer,
  BridgeFailure,
  BridgeRankingClient,
  GameRankingPage,
  GameRankingRow,
} from '../services/bridge-ranking-client';

type Source = 'live' | 'hourly';
type RealtimeFailure = BridgeFailure | 'not_running';

interface ServerContext {
  server: string;
  zone: string;
  code: string;
  olap: string;
  pool: pg.Pool;
}

interface Occurrence {
  started_at: string;
  ended_at: string;
  readings: string[];
}

interface Reading {
  at: string;
  points: number;
}

interface StoredProgress {
  last_reading_at: string;
  last_reading_points: number;
  series: Reading[];
}

interface PlayerProgress extends StoredProgress {
  points_per_hour: number | null;
  pace_since: string | null;
}

interface PlayerPast {
  best_points: number;
  occurrences_played: number;
  occurrences_count: number;
}

interface RankingRow {
  rank: number;
  points: number;
  player_id: string;
  player_name: string;
  level: number | null;
  legendary_level: number | null;
  might: number | null;
  might_all_time: number | null;
  alliance_id: string | null;
  alliance_name: string | null;
  castle: { x: number; y: number } | null;
  tracked: boolean;
  gained_since_reading: number | null;
  progress: PlayerProgress | null;
  past: PlayerPast | null;
}

interface StoredParticipant {
  id: number;
  points: number;
  previous: number | null;
  name: string | null;
  level: number | null;
  legendary_level: number | null;
  might: number | null;
  might_all_time: number | null;
  alliance_id: number | null;
  alliance_name: string | null;
}

interface HourlyFilters {
  levelMin: number | null;
  levelMax: number | null;
  legendaryMin: number | null;
  legendaryMax: number | null;
  name: string | null;
  allianceId: number | null;
}

function isWithin(value: number | null, min: number | null, max: number | null): boolean {
  return (min === null || (value !== null && value >= min)) && (max === null || (value !== null && value <= max));
}

const LIVE_TTL_SECONDS = 15;
const STORED_TTL_SECONDS = 3600;
const OCCURRENCES_TTL_SECONDS = 7 * 86_400;
const PAST_TTL_SECONDS = 86_400;
const PAGE_SIZE = 10;
const LISTED_OCCURRENCES = 13;
const OCCURRENCE_GAP_SECONDS = 86_400;
// The fill runs hourly: an event whose last reading is older than this has ended
const RUNNING_WINDOW_MS = 3 * 3600 * 1000;
// A silent event the stored readings call ended is asked again at most this often, so a start still shows quickly
const SILENT_RECHECK_SECONDS = 300;
const MAX_NAME_LENGTH = 40;
const PACE_WINDOW_MS = 3 * 3600 * 1000;
// Under this the live gain is too short a sample to call a pace
const MIN_PACE_WINDOW_MS = 15 * 60 * 1000;
const MAIN_CASTLE_TYPE = 1;

/**
 * The kingdom events as the game ranks them right now, with the hourly readings GGE Tracker stored as fallback
 */
export abstract class ApiRealtimeEvents implements ApiHelper {
  private static readonly pending = new Map<string, Promise<unknown>>();

  public static async getOverview(request: express.Request, response: express.Response): Promise<void> {
    try {
      const context = this.contextOf(request, response);
      if (!context) return;
      const game = RankingUniverse.gameOfServerName(context.server);
      const events = RealtimeEventCatalog.eventsOf(game);
      const data = await this.cached(`realtime:${context.server}:overview`, LIVE_TTL_SECONDS, async () => {
        const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
        const connected = await BridgeRankingClient.get().isZoneConnected(context.zone);
        const lastReadings = await this.readLastReadings(clickhouse, context.olap, events);
        const overview = await Promise.all(
          events.map((event) => this.overviewOf(context, event, connected, lastReadings[event.table] ?? null)),
        );
        return { server: context.server, game, read_at: new Date().toISOString(), events: overview };
      });
      response.status(ApiHelper.HTTP_OK).send(data);
    } catch (error) {
      this.fail(response, request, error, 'getRealtimeOverview');
    }
  }

  public static async getRanking(request: express.Request, response: express.Response): Promise<void> {
    try {
      const context = this.contextOf(request, response);
      if (!context) return;
      const event = this.eventOf(request, response, context);
      if (!event) return;
      const bracket = this.integerParameter(request.query.bracket, 1, event.brackets);
      const page = ApiHelper.validatePageNumber(request.query.page);
      if (bracket === null) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidRealtimeBracket });
        return;
      }
      const key = `realtime:${context.server}:${event.slug}:ranking:${bracket}:${page}`;
      const data = await this.cached(key, LIVE_TTL_SECONDS, () => this.buildRanking(context, event, bracket, page));
      response.status(ApiHelper.HTTP_OK).send(data);
    } catch (error) {
      this.fail(response, request, error, 'getRealtimeRanking');
    }
  }

  public static async searchPlayer(request: express.Request, response: express.Response): Promise<void> {
    try {
      const context = this.contextOf(request, response);
      if (!context) return;
      const event = this.eventOf(request, response, context);
      if (!event) return;
      const name = typeof request.query.name === 'string' ? request.query.name.trim() : '';
      if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidPlayerName });
        return;
      }
      const key = `realtime:${context.server}:${event.slug}:search:${ApiHelper.hashValue(name.toLowerCase())}`;
      const data = await this.cached(key, LIVE_TTL_SECONDS, () => this.buildSearch(context, event, name));
      response.status(ApiHelper.HTTP_OK).send(data);
    } catch (error) {
      this.fail(response, request, error, 'searchRealtimePlayer');
    }
  }

  public static async getHourly(request: express.Request, response: express.Response): Promise<void> {
    try {
      const context = this.contextOf(request, response);
      if (!context) return;
      const event = this.eventOf(request, response, context);
      if (!event) return;
      const filters = this.hourlyFiltersOf(request, response);
      if (!filters) return;
      const page = ApiHelper.validatePageNumber(request.query.page);
      const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
      const occurrences = await this.readOccurrences(clickhouse, context, event);
      const current = occurrences[0];
      if (!current) {
        response.status(ApiHelper.HTTP_OK).send(this.emptyHourly(event));
        return;
      }
      const requestedAt = typeof request.query.at === 'string' ? request.query.at : null;
      const at = requestedAt === null ? current.ended_at : this.readingOf(occurrences, requestedAt);
      if (!at) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidRealtimeReading });
        return;
      }
      const occurrence = occurrences.find((candidate) => candidate.readings.includes(at)) ?? current;
      const participants = await this.readParticipants(clickhouse, context, event, occurrence, at);
      const hourly = await this.hourlyPage(context, event, occurrences, participants, filters, page);
      response.status(ApiHelper.HTTP_OK).send({
        event: event.slug,
        source: 'hourly' as Source,
        read_at: at,
        running: this.isRunning(current.ended_at),
        occurrence: this.describeOccurrence(occurrence),
        ...hourly,
      });
    } catch (error) {
      this.fail(response, request, error, 'getRealtimeHourly');
    }
  }

  public static async getOccurrences(request: express.Request, response: express.Response): Promise<void> {
    try {
      const context = this.contextOf(request, response);
      if (!context) return;
      const event = this.eventOf(request, response, context);
      if (!event) return;
      const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
      const occurrences = await this.readOccurrences(clickhouse, context, event);
      response.status(ApiHelper.HTTP_OK).send({
        event: event.slug,
        occurrences: occurrences.slice(0, LISTED_OCCURRENCES).map((occurrence) => ({
          ...this.describeOccurrence(occurrence),
          readings: occurrence.readings,
        })),
      });
    } catch (error) {
      this.fail(response, request, error, 'getRealtimeOccurrences');
    }
  }

  private static async overviewOf(
    context: ServerContext,
    event: RealtimeEvent,
    connected: boolean | null,
    lastReading: string | null,
  ): Promise<Record<string, unknown>> {
    const storedRunning = lastReading !== null && this.isRunning(lastReading);
    const base = { event: event.slug, last_reading_at: lastReading };
    if (connected !== true) {
      return { ...base, running: storedRunning, source: 'hourly', failure: 'game_unreachable', brackets: null };
    }
    if (!storedRunning && (await this.isKnownSilent(context, event))) {
      return { ...base, running: false, source: 'live', brackets: null };
    }
    const client = BridgeRankingClient.get();
    const answers = await Promise.all(
      this.bracketsOf(event).map((bracket) => client.readPage(context.zone, event.highscoreType, bracket, '1')),
    );
    if (answers.every((answer) => !answer.ok)) {
      // The game answers nothing at all for an event that is not running
      const failure = answers.find((answer) => answer.failure !== 'no_answer')?.failure;
      if (!storedRunning && !failure) {
        await this.markSilent(context, event);
        return { ...base, running: false, source: 'live', brackets: null };
      }
      return { ...base, running: storedRunning, source: 'hourly', failure: failure ?? 'no_answer', brackets: null };
    }
    if (!storedRunning && this.allEmpty(answers)) {
      await this.markSilent(context, event);
      return { ...base, running: false, source: 'live', brackets: null };
    }
    const brackets = answers.map((answer, index) => {
      const leader = answer.ok ? answer.value.rows.find((row) => row[0] === 1) : undefined;
      return {
        bracket: index + 1,
        participants: answer.ok ? answer.value.total : null,
        leader: leader ? { player_name: String(leader[2].N ?? ''), points: Number(leader[1]) } : null,
      };
    });
    return { ...base, running: true, source: 'live', brackets };
  }

  private static async buildRanking(
    context: ServerContext,
    event: RealtimeEvent,
    bracket: number,
    page: number,
  ): Promise<Record<string, unknown>> {
    const client = BridgeRankingClient.get();
    if (await this.isKnownSilent(context, event)) return this.hourlyFallback(context, event, page, 'not_running');
    const connected = await client.isZoneConnected(context.zone);
    let failure: BridgeFailure = 'game_unreachable';
    if (connected === true) {
      const first = (page - 1) * PAGE_SIZE + 1;
      const answer = await client.readRanks(context.zone, event.highscoreType, bracket, first, PAGE_SIZE);
      if (answer.ok && answer.value!.total === 0 && (await this.storedEnded(context, event))) {
        await this.markSilent(context, event);
        return this.hourlyFallback(context, event, page, 'not_running');
      }
      if (answer.ok) {
        const rows = await this.enrichLiveRows(context, event, answer.value.rows);
        return {
          event: event.slug,
          source: 'live' as Source,
          read_at: new Date().toISOString(),
          bracket,
          pagination: this.pagination(page, answer.value.total),
          rows,
        };
      }
      failure = answer.failure ?? 'no_answer';
    }
    return this.hourlyFallback(context, event, page, failure);
  }

  private static async buildSearch(
    context: ServerContext,
    event: RealtimeEvent,
    name: string,
  ): Promise<Record<string, unknown>> {
    const client = BridgeRankingClient.get();
    let failure: RealtimeFailure = 'game_unreachable';
    if (await this.isKnownSilent(context, event)) {
      failure = 'not_running';
    } else if ((await client.isZoneConnected(context.zone)) === true) {
      const answers = await Promise.all(
        this.bracketsOf(event).map((bracket) => client.readPage(context.zone, event.highscoreType, bracket, name)),
      );
      const wanted = name.toLowerCase();
      for (const [index, answer] of answers.entries()) {
        if (!answer.ok) continue;
        const match = answer.value.rows.find((row) => String(row[2].N ?? '').toLowerCase() === wanted);
        if (!match) continue;
        const rows = await this.enrichLiveRows(context, event, answer.value.rows);
        return {
          event: event.slug,
          source: 'live' as Source,
          read_at: new Date().toISOString(),
          found: true,
          bracket: index + 1,
          rank: match[0],
          page: Math.ceil(match[0] / PAGE_SIZE),
          rows,
        };
      }
      if (answers.some((answer) => answer.ok)) {
        return { event: event.slug, source: 'live' as Source, found: false, rows: [] };
      }
      // A name the game does not rank in a bracket goes unanswered, so no answer at all means no exact match
      failure = answers.find((answer) => answer.failure !== 'no_answer')?.failure ?? 'no_answer';
    }
    const fallback = await this.hourlyFallback(context, event, 1, failure, name);
    return { ...fallback, found: (fallback.rows as RankingRow[]).length > 0 };
  }

  private static async hourlyFallback(
    context: ServerContext,
    event: RealtimeEvent,
    page: number,
    failure: RealtimeFailure,
    name: string | null = null,
  ): Promise<Record<string, unknown>> {
    const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const occurrences = await this.readOccurrences(clickhouse, context, event);
    const current = occurrences[0];
    const ended = !current || !this.isRunning(current.ended_at);
    // A search is no proof: the game also stays silent for a name it does not rank
    if (failure === 'no_answer' && ended && name === null) {
      await this.markSilent(context, event);
      failure = 'not_running';
    }
    if (!current) return { ...this.emptyHourly(event), failure };
    const participants = await this.readParticipants(clickhouse, context, event, current, current.ended_at);
    const filters: HourlyFilters = {
      levelMin: null,
      levelMax: null,
      legendaryMin: null,
      legendaryMax: null,
      name,
      allianceId: null,
    };
    const hourly = await this.hourlyPage(context, event, occurrences, participants, filters, page);
    return {
      event: event.slug,
      source: 'hourly' as Source,
      failure,
      read_at: current.ended_at,
      running: this.isRunning(current.ended_at),
      bracket: null,
      ...hourly,
    };
  }

  private static async enrichLiveRows(
    context: ServerContext,
    event: RealtimeEvent,
    rows: GameRankingRow[],
  ): Promise<RankingRow[]> {
    const ids = rows.map((row) => Number(row[2].OID)).filter((id) => Number.isInteger(id) && id > 0);
    const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const occurrences = await this.readOccurrences(clickhouse, context, event);
    const [progress, past, tracked] = await Promise.all([
      this.readProgress(clickhouse, context, event, ids, occurrences[0] ?? null),
      this.readPast(clickhouse, context, event, ids, occurrences),
      this.readTrackedMight(context.pool, ids),
    ]);
    return rows.map((row) => {
      const info = row[2];
      const id = Number(info.OID);
      const points = Number(row[1]);
      const stored = progress.get(id) ?? null;
      const playerProgress = stored ? this.withPace(stored, points) : null;
      const allianceId = Number(info.AID);
      return {
        rank: Number(row[0]),
        points,
        player_id: ApiHelper.addCountryCode(String(id), context.code) ?? String(id),
        player_name: String(info.N ?? ''),
        level: this.numberOrNull(info.L),
        legendary_level: this.numberOrNull(info.LL),
        might: this.numberOrNull(info.MP),
        might_all_time: this.allTimeMight(this.numberOrNull(info.MP), tracked.get(id)),
        alliance_id: allianceId > 0 ? ApiHelper.addCountryCode(String(allianceId), context.code) : null,
        alliance_name: allianceId > 0 && info.AN ? String(info.AN) : null,
        castle: this.mainCastleOf(info.AP),
        tracked: tracked.has(id),
        gained_since_reading: playerProgress ? points - playerProgress.last_reading_points : null,
        progress: playerProgress,
        past: past.get(id) ?? null,
      };
    });
  }

  private static async hourlyPage(
    context: ServerContext,
    event: RealtimeEvent,
    occurrences: Occurrence[],
    participants: StoredParticipant[],
    filters: HourlyFilters,
    page: number,
  ): Promise<{ pagination: Record<string, number>; total_participants: number; rows: RankingRow[] }> {
    const overallRank = new Map(participants.map((participant, index) => [participant.id, index + 1]));
    const kept = participants.filter((participant) => this.matches(participant, filters));
    const slice = kept.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const past = await this.readPast(
      clickhouse,
      context,
      event,
      slice.map((participant) => participant.id),
      occurrences,
    );
    const rows = slice.map((participant, index) => ({
      rank: (page - 1) * PAGE_SIZE + index + 1,
      overall_rank: overallRank.get(participant.id) ?? null,
      points: participant.points,
      player_id: ApiHelper.addCountryCode(String(participant.id), context.code) ?? String(participant.id),
      player_name: participant.name ?? '',
      level: participant.level,
      legendary_level: participant.legendary_level,
      might: participant.might,
      might_all_time: participant.might_all_time ?? null,
      alliance_id: participant.alliance_id
        ? ApiHelper.addCountryCode(String(participant.alliance_id), context.code)
        : null,
      alliance_name: participant.alliance_name,
      castle: null,
      tracked: participant.name !== null,
      gained_since_reading: participant.previous === null ? null : participant.points - participant.previous,
      progress: null,
      past: past.get(participant.id) ?? null,
    }));
    return { pagination: this.pagination(page, kept.length), total_participants: participants.length, rows };
  }

  private static matches(participant: StoredParticipant, filters: HourlyFilters): boolean {
    if (!isWithin(participant.level, filters.levelMin, filters.levelMax)) return false;
    if (!isWithin(participant.legendary_level, filters.legendaryMin, filters.legendaryMax)) return false;
    if (filters.allianceId !== null && participant.alliance_id !== filters.allianceId) return false;
    if (filters.name !== null && !(participant.name ?? '').toLowerCase().includes(filters.name.toLowerCase())) {
      return false;
    }
    return true;
  }

  private static async readParticipants(
    clickhouse: NodeClickHouseClient,
    context: ServerContext,
    event: RealtimeEvent,
    occurrence: Occurrence,
    at: string,
  ): Promise<StoredParticipant[]> {
    const fillVersion = (await ApiHelper.redisClient.get(`fill-version:${context.server}`)) || '1';
    const key = `realtime:${context.server}:${event.slug}:participants:${fillVersion}:${at}`;
    return this.cached(key, STORED_TTL_SECONDS, async () => {
      const index = occurrence.readings.indexOf(at);
      const previous = index > 0 ? occurrence.readings[index - 1] : null;
      const result = await clickhouse.query({
        query: `
          SELECT player_id, argMaxIf(point, created_at, created_at = {at:DateTime}) AS points,
            argMaxIf(point, created_at, created_at = {previous:DateTime}) AS previous_points,
            countIf(created_at = {previous:DateTime}) AS has_previous
          FROM ${context.olap}.${event.table}
          WHERE created_at IN ({at:DateTime}, {previous:DateTime})
          GROUP BY player_id
          HAVING countIf(created_at = {at:DateTime}) > 0 AND points > 0
          ORDER BY points DESC, player_id ASC
        `,
        query_params: { at: this.toClickHouse(at), previous: this.toClickHouse(previous ?? at) },
      });
      const fetched = await this.rowsOf(result);
      const stored = fetched.map((row) => ({
        id: Number(row.player_id),
        points: Number(row.points),
        previous: previous !== null && Number(row.has_previous) > 0 ? Number(row.previous_points) : null,
      }));
      const players = await this.readPlayers(
        context.pool,
        stored.map((row) => row.id),
      );
      return stored.map((row) => ({ ...row, ...this.playerFields(players.get(row.id)) }));
    });
  }

  private static playerFields(row: any): Omit<StoredParticipant, 'id' | 'points' | 'previous'> {
    return {
      name: row?.name ?? null,
      level: this.numberOrNull(row?.level),
      legendary_level: this.numberOrNull(row?.legendary_level),
      might: this.numberOrNull(row?.might_current),
      might_all_time: this.numberOrNull(row?.might_all_time),
      alliance_id: this.numberOrNull(row?.alliance_id),
      alliance_name: row?.alliance_name ?? null,
    };
  }

  private static async readPlayers(pool: pg.Pool, ids: number[]): Promise<Map<number, any>> {
    if (ids.length === 0) return new Map();
    const result = await pool.query(
      `SELECT P.id, P.name, P.level, P.legendary_level, P.might_current, P.might_all_time, P.alliance_id, A.name AS alliance_name
       FROM players P LEFT JOIN alliances A ON A.id = P.alliance_id
       WHERE P.id = ANY($1::int[])`,
      [ids],
    );
    return new Map(result.rows.map((row) => [Number(row.id), row]));
  }

  private static async readTrackedMight(pool: pg.Pool, ids: number[]): Promise<Map<number, number | null>> {
    if (ids.length === 0) return new Map();
    const result = await pool.query('SELECT id, might_all_time FROM players WHERE id = ANY($1::int[])', [ids]);
    return new Map(result.rows.map((row) => [Number(row.id), this.numberOrNull(row.might_all_time)]));
  }

  // The stored peak lags the live might by up to an hour
  private static allTimeMight(live: number | null, stored: number | null | undefined): number | null {
    if (stored === null || stored === undefined) return live;
    return live === null ? stored : Math.max(live, stored);
  }

  private static async readProgress(
    clickhouse: NodeClickHouseClient,
    context: ServerContext,
    event: RealtimeEvent,
    ids: number[],
    current: Occurrence | null,
  ): Promise<Map<number, StoredProgress>> {
    if (ids.length === 0 || !current || !this.isRunning(current.ended_at)) return new Map();
    const result = await clickhouse.query({
      query: `
        SELECT player_id, groupArray((created_at, point)) AS readings
        FROM (
          SELECT player_id, created_at, point FROM ${context.olap}.${event.table}
          WHERE player_id IN {ids:Array(UInt32)} AND created_at >= {start:DateTime}
          ORDER BY created_at ASC
        )
        GROUP BY player_id
      `,
      query_params: { ids, start: this.toClickHouse(current.started_at) },
    });
    const progress = new Map<number, StoredProgress>();
    for (const row of await this.rowsOf(result)) {
      const series = (row.readings as [string, string | number][]).map(([at, points]) => ({
        at: this.toIso(at),
        points: Number(points),
      }));
      const last = series.at(-1);
      if (!last) continue;
      progress.set(Number(row.player_id), { last_reading_at: last.at, last_reading_points: last.points, series });
    }
    return progress;
  }

  private static withPace(stored: StoredProgress, livePoints: number): PlayerProgress {
    const now = Date.now();
    const windowStart = now - PACE_WINDOW_MS;
    const baseline = stored.series.findLast((reading) => Date.parse(reading.at) <= windowStart) ?? stored.series[0];
    const elapsedMs = now - Date.parse(baseline.at);
    if (elapsedMs < MIN_PACE_WINDOW_MS) return { ...stored, points_per_hour: null, pace_since: null };
    const perHour = Math.round(((livePoints - baseline.points) / elapsedMs) * 3_600_000);
    return { ...stored, points_per_hour: perHour, pace_since: baseline.at };
  }

  private static async readPast(
    clickhouse: NodeClickHouseClient,
    context: ServerContext,
    event: RealtimeEvent,
    ids: number[],
    occurrences: Occurrence[],
  ): Promise<Map<number, PlayerPast>> {
    const finished = occurrences.filter((occurrence) => !this.isRunning(occurrence.ended_at));
    const newest = finished[0];
    if (ids.length === 0 || !newest) return new Map();
    const keyOf = (id: number): string =>
      `realtime:${context.server}:${event.slug}:past:${newest.ended_at}:${finished.length}:${id}`;
    const stored = await ApiHelper.redisClient.mGet(ids.map((id) => keyOf(id)));
    const past = new Map<number, PlayerPast>();
    const missing: number[] = [];
    for (const [index, id] of ids.entries()) {
      const entry = stored[index];
      if (!entry) {
        missing.push(id);
        continue;
      }
      const known = JSON.parse(entry) as PlayerPast | null;
      if (known) past.set(id, known);
    }
    if (missing.length === 0) return past;
    const computed = await this.computePast(clickhouse, context, event, missing, finished);
    for (const id of missing) {
      const playerPast = computed.get(id) ?? null;
      if (playerPast) past.set(id, playerPast);
      void ApiHelper.updateCache(keyOf(id), playerPast, PAST_TTL_SECONDS);
    }
    return past;
  }

  private static async computePast(
    clickhouse: NodeClickHouseClient,
    context: ServerContext,
    event: RealtimeEvent,
    ids: number[],
    finished: Occurrence[],
  ): Promise<Map<number, PlayerPast>> {
    const result = await clickhouse.query({
      query: `
        SELECT player_id, max(best) AS best_points, count() AS played
        FROM (
          SELECT player_id, arrayCount(start -> start <= created_at, {starts:Array(DateTime)}) AS occurrence,
            max(point) AS best
          FROM ${context.olap}.${event.table}
          WHERE player_id IN {ids:Array(UInt32)}
            AND created_at >= {from:DateTime} AND created_at <= {to:DateTime} AND point > 0
          GROUP BY player_id, occurrence
        )
        GROUP BY player_id
      `,
      query_params: {
        ids,
        starts: finished.map((occurrence) => this.toClickHouse(occurrence.started_at)),
        from: this.toClickHouse(finished.at(-1)!.started_at),
        to: this.toClickHouse(finished[0].ended_at),
      },
    });
    const past = new Map<number, PlayerPast>();
    for (const row of await this.rowsOf(result)) {
      past.set(Number(row.player_id), {
        best_points: Number(row.best_points),
        occurrences_played: Number(row.played),
        occurrences_count: finished.length,
      });
    }
    return past;
  }

  private static async readOccurrences(
    clickhouse: NodeClickHouseClient,
    context: ServerContext,
    event: RealtimeEvent,
  ): Promise<Occurrence[]> {
    const lastReadings = await EventReadings.lastByTable(context.server, context.olap);
    const key = `realtime:${context.server}:${event.slug}:occurrences`;
    return VersionedCache.remember(key, lastReadings[event.table] ?? 'none', OCCURRENCES_TTL_SECONDS, async () => {
      const result = await clickhouse.query({
        query: `
          SELECT min(created_at) AS started_at, max(created_at) AS ended_at, groupArray(created_at) AS readings
          FROM (
            SELECT created_at,
              sum(is_new_occurrence) OVER (ORDER BY created_at ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
                AS occurrence
            FROM (
              SELECT created_at,
                if(dateDiff('second', lagInFrame(created_at, 1, created_at) OVER (ORDER BY created_at ASC), created_at)
                  > {gap:UInt32}, 1, 0) AS is_new_occurrence
              FROM ${context.olap}.event_dates
              WHERE table_name = {table:String}
              ORDER BY created_at ASC
            )
          )
          GROUP BY occurrence
          ORDER BY started_at DESC
        `,
        query_params: { gap: OCCURRENCE_GAP_SECONDS, table: event.table },
      });
      const fetched = await this.rowsOf(result);
      return fetched.map((row) => ({
        started_at: this.toIso(row.started_at),
        ended_at: this.toIso(row.ended_at),
        readings: [...new Set((row.readings as string[]).map((at) => this.toIso(at)))].sort(),
      }));
    });
  }

  private static async readLastReadings(
    clickhouse: NodeClickHouseClient,
    olap: string,
    events: readonly RealtimeEvent[],
  ): Promise<Record<string, string>> {
    if (events.length === 0) return {};
    const result = await clickhouse.query({
      query: `
        SELECT table_name, max(created_at) AS read_at FROM ${olap}.event_dates
        WHERE table_name IN {tables:Array(String)}
        GROUP BY table_name
      `,
      query_params: { tables: events.map((event) => event.table) },
    });
    const fetched = await this.rowsOf(result);
    return Object.fromEntries(fetched.map((row) => [row.table_name, this.toIso(row.read_at)]));
  }

  private static describeOccurrence(occurrence: Occurrence): Record<string, unknown> {
    return {
      started_at: occurrence.started_at,
      ended_at: occurrence.ended_at,
      running: this.isRunning(occurrence.ended_at),
    };
  }

  private static emptyHourly(event: RealtimeEvent): Record<string, unknown> {
    return {
      event: event.slug,
      source: 'hourly' as Source,
      read_at: null,
      running: false,
      bracket: null,
      occurrence: null,
      pagination: this.pagination(1, 0),
      total_participants: 0,
      rows: [],
    };
  }

  private static readingOf(occurrences: Occurrence[], requested: string): string | null {
    const time = Date.parse(requested);
    if (Number.isNaN(time)) return null;
    const iso = new Date(time).toISOString();
    return occurrences.some((occurrence) => occurrence.readings.includes(iso)) ? iso : null;
  }

  private static hourlyFiltersOf(request: express.Request, response: express.Response): HourlyFilters | null {
    const bound = (name: string, max: number): number | null | false => {
      const raw = request.query[name];
      if (raw === undefined || raw === '') return null;
      const parsed = this.integerParameter(raw, 0, max);
      return parsed === null ? false : parsed;
    };
    const levelMin = bound('level_min', 70);
    const levelMax = bound('level_max', 70);
    const legendaryMin = bound('legendary_min', 2000);
    const legendaryMax = bound('legendary_max', 2000);
    const rawAlliance = request.query.alliance_id;
    const allianceId =
      rawAlliance === undefined || rawAlliance === '' ? null : ApiHelper.verifyIdWithCountryCode(rawAlliance);
    const rawName = request.query.name;
    const name = typeof rawName === 'string' && rawName.trim() !== '' ? rawName.trim() : null;
    if (
      levelMin === false ||
      levelMax === false ||
      legendaryMin === false ||
      legendaryMax === false ||
      allianceId === false ||
      (rawName !== undefined && typeof rawName !== 'string') ||
      (name !== null && name.length > MAX_NAME_LENGTH)
    ) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidRealtimeFilter });
      return null;
    }
    return {
      levelMin,
      levelMax,
      legendaryMin,
      legendaryMax,
      name,
      allianceId: allianceId === null ? null : Number(ApiHelper.removeCountryCode(String(rawAlliance))),
    };
  }

  private static contextOf(request: express.Request, response: express.Response): ServerContext | null {
    const server = String(request['language']);
    const token = ApiHelper.ggeTrackerManager.get(server);
    const olap = ApiHelper.ggeTrackerManager.getOlapDatabase(server);
    const pool = request['pg_pool'] as pg.Pool | undefined;
    if (!token || !olap || !pool) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidServer });
      return null;
    }
    return { server, zone: token.zone, code: token.code, olap, pool };
  }

  private static eventOf(
    request: express.Request,
    response: express.Response,
    context: ServerContext,
  ): RealtimeEvent | null {
    const game = RankingUniverse.gameOfServerName(context.server);
    const event = RealtimeEventCatalog.find(game, ApiHelper.routeParam(request, 'eventName'));
    if (!event) {
      response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidEventName });
    }
    return event;
  }

  private static bracketsOf(event: RealtimeEvent): number[] {
    return Array.from({ length: event.brackets }, (_, index) => index + 1);
  }

  private static mainCastleOf(castles: unknown): { x: number; y: number } | null {
    if (!Array.isArray(castles)) return null;
    const main = castles.find(
      (castle) => Array.isArray(castle) && castle[0] === 0 && castle[4] === MAIN_CASTLE_TYPE,
    ) as number[] | undefined;
    return main ? { x: Number(main[2]), y: Number(main[3]) } : null;
  }

  private static pagination(page: number, total: number): Record<string, number> {
    return {
      current_page: page,
      total_pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      current_items_count: PAGE_SIZE,
      total_items_count: total,
    };
  }

  private static integerParameter(raw: unknown, min: number, max: number): number | null {
    const text = typeof raw === 'string' ? raw : raw === undefined ? '1' : '';
    if (!/^\d{1,6}$/.test(text)) return null;
    const value = Number(text);
    return value >= min && value <= max ? value : null;
  }

  private static silentKey(context: ServerContext, event: RealtimeEvent): string {
    return `realtime:${context.server}:${event.slug}:silent`;
  }

  private static async isKnownSilent(context: ServerContext, event: RealtimeEvent): Promise<boolean> {
    return (await ApiHelper.redisClient.get(this.silentKey(context, event))) !== null;
  }

  private static async markSilent(context: ServerContext, event: RealtimeEvent): Promise<void> {
    await ApiHelper.updateCache(this.silentKey(context, event), true, SILENT_RECHECK_SECONDS);
  }

  private static allEmpty(answers: BridgeAnswer<GameRankingPage>[]): boolean {
    return answers.every((answer) => !answer.ok || answer.value!.total === 0);
  }

  private static async storedEnded(context: ServerContext, event: RealtimeEvent): Promise<boolean> {
    const clickhouse = await ApiHelper.ggeTrackerManager.getClickHouseInstance();
    const lastReadings = await this.readLastReadings(clickhouse, context.olap, [event]);
    const lastReading = lastReadings[event.table] ?? null;
    return lastReading === null || !this.isRunning(lastReading);
  }

  private static isRunning(lastReading: string): boolean {
    return Date.now() - Date.parse(lastReading) < RUNNING_WINDOW_MS;
  }

  private static numberOrNull(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private static toIso(clickhouseDate: string): string {
    return new Date(clickhouseDate.replace(' ', 'T') + 'Z').toISOString();
  }

  private static toClickHouse(iso: string): string {
    return iso.slice(0, 19).replace('T', ' ');
  }

  private static async rowsOf(result: { json: () => Promise<unknown> }): Promise<any[]> {
    const json = (await result.json()) as { data: any[] };
    return json.data;
  }

  private static async cached<T>(key: string, ttlSeconds: number, produce: () => Promise<T>): Promise<T> {
    const stored = await ApiHelper.redisClient.get(key);
    if (stored) return JSON.parse(stored) as T;
    return this.shared(key, async () => {
      const value = await produce();
      void ApiHelper.updateCache(key, value, ttlSeconds);
      return value;
    });
  }

  private static async shared<T>(key: string, produce: () => Promise<T>): Promise<T> {
    const inFlight = this.pending.get(key) as Promise<T> | undefined;
    if (inFlight !== undefined) return inFlight;
    const computation = produce().finally(() => this.pending.delete(key));
    this.pending.set(key, computation);
    return computation;
  }

  private static fail(response: express.Response, request: express.Request, error: unknown, method: string): void {
    const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
    response.status(code).send({ error: message });
    ApiHelper.logError(error, method, request);
  }
}
