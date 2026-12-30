import { computed, inject, Injectable, signal } from '@angular/core';
import { EventFeedItem } from '@ggetracker-interfaces/event-feed';
import { ApiRestService } from './api-rest.service';
import { EventGame, resolveEventGame } from './event-game.utilities';
import { LocalStorageService } from './local-storage.service';
import { ServerService } from './server.service';

const REFRESH_MS = 5 * 60 * 1000;
const SEEN_KEY = 'eventFeedSeen';
const MAX_SEEN_IDS = 60;

@Injectable({ providedIn: 'root' })
export class EventFeedService {
  public readonly items = signal<EventFeedItem[] | null>(null);
  public readonly hasFailed = signal(false);
  public readonly unreadIds = computed<ReadonlySet<string>>(() => {
    const seen = new Set(this.seenIds());
    return new Set((this.items() ?? []).filter((item) => !seen.has(item.id)).map((item) => item.id));
  });

  private readonly api = inject(ApiRestService);
  private readonly serverService = inject(ServerService);
  private readonly localStorage = inject(LocalStorageService);
  private readonly seenIds = signal<string[]>([]);
  private requestedAt = 0;

  public get game(): EventGame {
    return resolveEventGame(undefined, this.serverService.isE4kServer());
  }

  public async load(): Promise<void> {
    if (Date.now() - this.requestedAt < REFRESH_MS) return;
    this.requestedAt = Date.now();
    const response = await this.api.getEventFeed(this.game);
    this.hasFailed.set(!response.success);
    if (!response.success) return;
    const { items } = response.data;
    const seen = this.readSeen();
    this.items.set(items);
    if (seen) this.seenIds.set(seen);
    else this.markAllSeen();
  }

  public markAllSeen(): void {
    const items = this.items();
    if (!items) return;
    const ids = [...new Set([...items.map((item) => item.id), ...this.seenIds()])].slice(0, MAX_SEEN_IDS);
    this.seenIds.set(ids);
    this.localStorage.setItem(this.storageKey(), JSON.stringify(ids));
  }

  private readSeen(): string[] | null {
    try {
      const stored: unknown = JSON.parse(this.localStorage.getItem(this.storageKey()) ?? 'null');
      return Array.isArray(stored) ? stored.map(String) : null;
    } catch {
      return null;
    }
  }

  private storageKey(): string {
    return `${SEEN_KEY}:${this.game}`;
  }
}
