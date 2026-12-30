import * as express from 'express';
import { ApiHelper } from '../helper/api-helper';
import { CachedValue } from '../helper/cache/cached-value';
import { EventCatalogEntry, EventsCatalogCache } from '../helper/cache/events-catalog';
import { EventGame, EventGames } from '../helper/event-game';
import { HttpCache } from '../helper/http-cache';
import { OuterRealmsEditions } from '../helper/outer-realms-editions';
import { RunningEvents } from '../helper/running-events';
import { TemporaryServerSettings } from '../helper/temporary-server-settings';
import { TournamentEdition, TournamentEditions, TournamentType } from '../helper/tournament-editions';
import { GameUpdateReports } from '../services/game-update-reports';
import { ApiEvents } from './api-events';

type FeedEventType = TournamentType | 'outer_realms' | 'beyond_the_horizon' | 'game_update';

interface FeedWinner {
  id: string | null;
  name: string;
  server: string | null;
  score: number;
}

interface FeedItem {
  id: string;
  type: FeedEventType;
  status: 'started' | 'finished' | 'published';
  at: string;
  event_id: number | null;
  last_reading: string | null;
  variant: string | null;
  winner: FeedWinner | null;
  update: { version: string; headline: string } | null;
}

const HOUR_MS = 3600 * 1000;
const TOURNAMENTS: readonly TournamentType[] = ['rift_raid', 'grand_tournament'];

/**
 * The latest starts and results of the cross-server events
 */
export abstract class ApiEventFeed implements ApiHelper {
  private static readonly MAX_ITEMS = 12;
  private static readonly MAX_GAME_UPDATES = 4;
  private static readonly CACHE_TTL_SECONDS = 120;
  private static readonly SHORTEST_EDITION_MS = 12 * HOUR_MS;

  public static async getFeed(request: express.Request, response: express.Response): Promise<void> {
    try {
      const game = EventGames.fromRequest(request, response);
      if (game === null) return;
      const items = await CachedValue.remember(`event-feed:${game}`, ApiEventFeed.CACHE_TTL_SECONDS, () =>
        ApiEventFeed.build(game),
      );
      const body = { game, items };
      const caching = { etag: HttpCache.etagFromPayload(body), maxAgeSeconds: ApiEventFeed.CACHE_TTL_SECONDS };
      if (HttpCache.handleConditional(request, response, caching)) return;
      response.status(ApiHelper.HTTP_OK).send(body);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getEventFeed', request);
    }
  }

  private static async build(game: EventGame): Promise<FeedItem[]> {
    const eventPool = EventGames.pool(game);
    const [catalog, startedAt, tournaments, gameUpdates] = await Promise.all([
      eventPool ? EventsCatalogCache.of(game).current(eventPool) : null,
      OuterRealmsEditions.startedAt(game),
      Promise.all(TOURNAMENTS.map(async (type) => ({ type, editions: await TournamentEditions.latest(type, game) }))),
      game === 'ep' ? ApiEventFeed.gameUpdates() : [],
    ]);
    const finals = (catalog ?? []).filter((entry) => entry.player_count !== '0').slice(0, ApiEventFeed.MAX_ITEMS);
    const items = [
      ...finals.map((entry) => ApiEventFeed.finalRanking(entry)),
      ...(await ApiEventFeed.outerRealmsStarts(game, startedAt, finals)),
      ...tournaments.flatMap(({ type, editions }) =>
        editions.flatMap((edition) => ApiEventFeed.tournamentItems(type, edition)),
      ),
      ...gameUpdates,
    ]
      .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
      .slice(0, ApiEventFeed.MAX_ITEMS);
    return ApiEventFeed.withWinners(game, items);
  }

  private static async gameUpdates(): Promise<FeedItem[]> {
    const updates = await GameUpdateReports.shared.list();
    return updates
      .filter((update) => update.isNotable)
      .slice(0, ApiEventFeed.MAX_GAME_UPDATES)
      .map(({ version, headline, seenAt }) => ({
        id: `game_update:${version}`,
        type: 'game_update',
        status: 'published',
        at: seenAt,
        event_id: null,
        last_reading: null,
        variant: null,
        winner: null,
        update: { version, headline },
      }));
  }

  private static finalRanking(entry: EventCatalogEntry): FeedItem {
    return {
      id: `${entry.type}:${entry.event_num}:finished`,
      type: entry.type as FeedEventType,
      status: 'finished',
      at: entry.collect_date,
      event_id: entry.event_num,
      last_reading: null,
      variant: entry.variant,
      winner: null,
      update: null,
    };
  }

  private static async outerRealmsStarts(
    game: EventGame,
    startedAt: string[],
    finals: EventCatalogEntry[],
  ): Promise<FeedItem[]> {
    const oldestFirst = finals.filter((entry) => entry.type === 'outer_realms').reverse();
    const current = await ApiEventFeed.currentVariant(game);
    return startedAt.map((at, index) => {
      const endsAfter = Date.parse(at) + ApiEventFeed.SHORTEST_EDITION_MS;
      const final = oldestFirst.find((entry) => Date.parse(entry.collect_date) > endsAfter);
      return {
        id: `outer_realms:${at}:started`,
        type: 'outer_realms',
        status: 'started',
        at,
        event_id: null,
        last_reading: null,
        variant: final ? final.variant : index === 0 ? current : null,
        winner: null,
        update: null,
      };
    });
  }

  private static async currentVariant(game: EventGame): Promise<string | null> {
    const settingId = await ApiHelper.redisClient.get(EventGames.temporaryServerIdKey(game)).catch(() => null);
    const setting = await TemporaryServerSettings.find(settingId);
    return setting?.scoringSystem ?? null;
  }

  private static tournamentItems(type: TournamentType, edition: TournamentEdition): FeedItem[] {
    const common = { type, event_id: edition.event_id, variant: null, winner: null, update: null };
    const started: FeedItem = {
      ...common,
      id: `${type}:${edition.event_id}:started`,
      status: 'started',
      at: edition.first_hour,
      last_reading: null,
    };
    const lastHour = Date.parse(edition.last_hour);
    if (Date.now() - lastHour < RunningEvents.TOURNAMENT_WINDOW_HOURS * HOUR_MS) return [started];
    const finished: FeedItem = {
      ...common,
      id: `${type}:${edition.event_id}:finished`,
      status: 'finished',
      at: new Date(lastHour + HOUR_MS).toISOString(),
      last_reading: edition.last_hour,
    };
    return [finished, started];
  }

  private static async withWinners(game: EventGame, items: FeedItem[]): Promise<FeedItem[]> {
    const pool = EventGames.pool(game);
    const rankings = items
      .filter((item) => item.status === 'finished' && item.last_reading === null)
      .map((item) => ({ type: item.type, event_num: item.event_id! }));
    const winners = pool ? await ApiEvents.readEventWinners(pool, rankings, game) : new Map();
    return Promise.all(
      items.map(async (item) => {
        if (item.status !== 'finished') return item;
        if (item.last_reading !== null) {
          const type = item.type as TournamentType;
          return { ...item, winner: await TournamentEditions.leader(type, game, item.last_reading) };
        }
        const winner = winners.get(`${item.type}:${item.event_id}`);
        if (!winner) return item;
        return {
          ...item,
          winner: {
            id: winner.player_id,
            name: winner.player_name,
            server: winner.server,
            score: Number(winner.point),
          },
        };
      }),
    );
  }
}
