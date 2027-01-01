import { RankingGame } from './ranking-universe';

export interface RealtimeEvent {
  slug: string;
  highscoreType: number;
  brackets: number;
  table: string;
}

const KINGDOM_EVENTS: readonly RealtimeEvent[] = [
  { slug: 'nomad', highscoreType: 46, brackets: 5, table: 'player_event_nomad_history' },
  { slug: 'samurai', highscoreType: 51, brackets: 5, table: 'player_event_samurai_history' },
  { slug: 'bloodcrow', highscoreType: 58, brackets: 5, table: 'player_event_bloodcrow_history' },
  { slug: 'war-realms', highscoreType: 44, brackets: 5, table: 'player_event_war_realms_history' },
  { slug: 'berimond-kingdom', highscoreType: 30, brackets: 4, table: 'player_event_berimond_kingdom_history' },
];

const EVENTS_BY_GAME: Record<RankingGame, readonly RealtimeEvent[]> = {
  ep: KINGDOM_EVENTS,
  e4k: KINGDOM_EVENTS,
};

export abstract class RealtimeEventCatalog {
  public static eventsOf(game: RankingGame): readonly RealtimeEvent[] {
    return EVENTS_BY_GAME[game];
  }

  public static find(game: RankingGame, slug: string): RealtimeEvent | null {
    return EVENTS_BY_GAME[game].find((event) => event.slug === slug) ?? null;
  }

  public static slugsOf(game: RankingGame): string[] {
    return EVENTS_BY_GAME[game].map((event) => event.slug);
  }
}
