import { Injectable, inject, signal } from '@angular/core';
import { LocalStorageService } from '@ggetracker-services/local-storage.service';
import { ServerService } from '@ggetracker-services/server.service';

export type AttackMarkKind = 'storm' | 'dungeon';

export interface AttackMarkTarget {
  key: string;
  availableAt: number;
}

type MarksByKey = Record<string, number>;
type StoredMarks = Partial<Record<AttackMarkKind, Record<string, MarksByKey>>>;

const STORAGE_KEY = 'attackMarks';
const KINDS: AttackMarkKind[] = ['storm', 'dungeon'];
const MAX_MARK_AGE_MS = 40 * 24 * 3_600_000;

@Injectable({ providedIn: 'root' })
export class AttackMarksService {
  private readonly localStorage = inject(LocalStorageService);
  private readonly serverService = inject(ServerService);
  private readonly marks = signal<StoredMarks>(this.readStoredMarks());

  public isAttacked(kind: AttackMarkKind, target: AttackMarkTarget): boolean {
    const markedCycle = this.serverMarks(kind)[target.key];
    if (markedCycle === undefined) return false;
    return target.availableAt <= markedCycle || target.availableAt > Date.now();
  }

  public toggle(kind: AttackMarkKind, target: AttackMarkTarget): void {
    const server = this.serverService.currentServer?.name;
    if (!server) return;
    const serverMarks = { ...this.serverMarks(kind) };
    if (this.isAttacked(kind, target)) {
      delete serverMarks[target.key];
    } else {
      serverMarks[target.key] = target.availableAt;
    }
    this.marks.update((all) => ({ ...all, [kind]: { ...all[kind], [server]: serverMarks } }));
    this.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.marks()));
  }

  private serverMarks(kind: AttackMarkKind): MarksByKey {
    const server = this.serverService.currentServer?.name;
    return (server && this.marks()[kind]?.[server]) || {};
  }

  private readStoredMarks(): StoredMarks {
    try {
      const stored: unknown = JSON.parse(this.localStorage.getItem(STORAGE_KEY) ?? '{}');
      if (!this.isRecord(stored)) return {};
      const result: StoredMarks = {};
      for (const kind of KINDS) {
        const servers = stored[kind];
        if (!this.isRecord(servers)) continue;
        result[kind] = {};
        for (const [server, marks] of Object.entries(servers)) {
          const kept = this.recentMarks(marks);
          if (Object.keys(kept).length > 0) result[kind][server] = kept;
        }
      }
      return result;
    } catch {
      return {};
    }
  }

  private recentMarks(marks: unknown): MarksByKey {
    if (!this.isRecord(marks)) return {};
    const oldestKept = Date.now() - MAX_MARK_AGE_MS;
    return Object.fromEntries(
      Object.entries(marks).filter(([, cycle]) => typeof cycle === 'number' && cycle >= oldestKept),
    ) as MarksByKey;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}
