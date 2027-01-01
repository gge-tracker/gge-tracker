import { ApiRunningEvents } from '@ggetracker-interfaces/empire-ranking';
import { ServerEntry } from '@ggetracker-services/server.service';

export type NavigationStatusSource = 'realtime' | 'storm' | 'fortress' | keyof ApiRunningEvents;

export interface NavigationStatus {
  state: 'on' | 'unavailable' | 'inactive';
  label: string;
}

const REALTIME: NavigationStatus = { state: 'on', label: 'Temps réel' };
const RUNNING: NavigationStatus = { state: 'on', label: 'En cours' };
const UNAVAILABLE: NavigationStatus = { state: 'unavailable', label: 'castle-roster-unavailable' };
const INACTIVE: NavigationStatus = { state: 'inactive', label: "Cet événement n'est pas actif actuellement" };

export function navigationStatusOf(
  source: NavigationStatusSource | undefined,
  server: ServerEntry | undefined,
  events: ApiRunningEvents | undefined,
): NavigationStatus | null {
  switch (source) {
    case undefined: {
      return null;
    }
    case 'realtime': {
      return REALTIME;
    }
    case 'storm':
    case 'fortress': {
      if (!server) return null;
      return server[source] ? REALTIME : UNAVAILABLE;
    }
    case 'outer_realms': {
      const running = events?.outer_realms ?? null;
      if (running === null) return null;
      return running ? RUNNING : INACTIVE;
    }
    case 'rift_raid':
    case 'grand_tournament': {
      return events?.[source] ? RUNNING : null;
    }
  }
}
