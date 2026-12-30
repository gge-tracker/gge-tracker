import { EventGame } from '@ggetracker-services/event-game.utilities';

export type EventFeedType = 'outer_realms' | 'beyond_the_horizon' | 'rift_raid' | 'grand_tournament';

export interface EventFeedWinner {
  id: string | null;
  name: string;
  server: string | null;
  score: number;
}

export interface EventFeedItem {
  id: string;
  type: EventFeedType;
  status: 'started' | 'finished';
  at: string;
  event_id: number | null;
  last_reading: string | null;
  variant: string | null;
  winner: EventFeedWinner | null;
}

export interface ApiEventFeed {
  game: EventGame;
  items: EventFeedItem[];
}
