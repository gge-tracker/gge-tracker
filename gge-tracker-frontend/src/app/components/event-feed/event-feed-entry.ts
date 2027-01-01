import { eventVariantKey } from '@ggetracker-pages/events/event-variant';
import { EventType } from '@ggetracker-interfaces/empire-ranking';
import { EventFeedItem, EventFeedType, EventFeedWinner } from '@ggetracker-interfaces/event-feed';
import { EventGame, eventGameQueryParameters } from '@ggetracker-services/event-game.utilities';
import { encodeEventLinkCode } from '@ggetracker-services/event-link-code.utilities';

export interface EventFeedEntry {
  id: string;
  at: string;
  label: string;
  icon: string;
  status: EventFeedItem['status'];
  variantKey: string | null;
  winner: EventFeedWinner | null;
  headline: string | null;
  link: string[];
  queryParams: Record<string, string>;
}

const LABELS: Record<EventFeedType, string> = {
  outer_realms: 'temp_server_name_tooltip',
  beyond_the_horizon: 'Lacis',
  rift_raid: 'Tournoi de la Faille',
  grand_tournament: 'Le Grand Tournoi',
  game_update: 'Nouveautés du jeu',
};

const ICONS: Record<EventFeedType, string> = {
  outer_realms: '/assets/tools/or.webp',
  beyond_the_horizon: '/assets/tools/events.webp',
  rift_raid: '/assets/tools/rift.webp',
  grand_tournament: '/assets/tools/gt.webp',
  game_update: '/assets/icon_analyze.png',
};

const TOURNAMENT_ROUTES: Partial<Record<EventFeedType, string>> = {
  rift_raid: '/rift-raid',
  grand_tournament: '/grand-tournament',
};

export function toFeedEntry(item: EventFeedItem, game: EventGame): EventFeedEntry {
  const rankingType = item.type === 'beyond_the_horizon' ? EventType.BEYOND_THE_HORIZON : EventType.OUTER_REALM;
  return {
    id: item.id,
    at: item.at,
    label: LABELS[item.type],
    icon: ICONS[item.type],
    status: item.status,
    variantKey: eventVariantKey(rankingType, item.variant),
    winner: item.winner,
    headline: item.update?.headline ?? null,
    link: linkOf(item, game, rankingType),
    queryParams: {
      ...eventGameQueryParameters(game),
      ...(item.last_reading ? { date: item.last_reading } : {}),
    },
  };
}

function linkOf(item: EventFeedItem, game: EventGame, rankingType: EventType): string[] {
  if (item.update) return ['/game-updates', item.update.version];
  const tournamentRoute = TOURNAMENT_ROUTES[item.type];
  if (tournamentRoute) return [tournamentRoute];
  if (item.event_id === null) return ['/live/outer-realms'];
  return ['/events', rankingType, encodeEventLinkCode(game, item.event_id)];
}
