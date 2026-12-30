import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface GameUpdateEntry {
  version: string;
  previousVersion: string;
  seenAt: string;
  official: { dates: string[]; url: string } | null;
  areNotesChecked: boolean;
  isNotable: boolean;
  counts: { added: number; changed: number; removed: number };
  headline: string;
  factCount: number;
  imageCount: number;
}

export type GameUpdateReport = { version: string; facts: unknown[]; images: unknown[] } & Record<string, unknown>;

/**
 * Reads the reports folder of the game versions repository
 */
export class GameUpdateReports {
  public static readonly shared = new GameUpdateReports();

  private static readonly RECHECK_MS = 30_000;
  private static readonly PICTURE = /"(?:art|background|figure|look)": ?"([\da-z]+)"/g;
  private static readonly VERSION = /^\d{1,5}\.\d{1,4}$/;

  private entries: GameUpdateEntry[] = [];
  private signature = '';
  private checkedAt = Number.NEGATIVE_INFINITY;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly directory: string = process.env.GAME_UPDATES_DIR || '/srv/game-updates') {}

  public static isVersion(value: string): boolean {
    return GameUpdateReports.VERSION.test(value);
  }

  private static parseIndex(raw: string): GameUpdateEntry[] {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) throw new TypeError('expected a list of versions');
    for (const entry of entries as GameUpdateEntry[]) {
      const isValid =
        typeof entry?.version === 'string' &&
        GameUpdateReports.isVersion(entry.version) &&
        typeof entry.headline === 'string' &&
        !Number.isNaN(Date.parse(entry.seenAt));
      if (!isValid) throw new TypeError(`invalid version ${entry?.version}`);
    }
    return entries as GameUpdateEntry[];
  }

  public async list(): Promise<GameUpdateEntry[]> {
    if (Date.now() - this.checkedAt >= GameUpdateReports.RECHECK_MS) {
      this.refreshing ??= this.refresh().finally(() => (this.refreshing = null));
      await this.refreshing;
    }
    return this.entries;
  }

  public async find(version: string): Promise<GameUpdateEntry | null> {
    const entries = await this.list();
    return entries.find((entry) => entry.version === version) ?? null;
  }

  public async read(version: string): Promise<GameUpdateReport | null> {
    const entry = await this.find(version);
    if (!entry) return null;
    const raw = await this.readIfPresent(`${entry.version}.json`);
    return raw === null ? null : (JSON.parse(raw) as GameUpdateReport);
  }

  public async pictures(): Promise<string[]> {
    const pictures = new Set<string>();
    for (const { version } of await this.list()) {
      const raw = (await this.readIfPresent(`${version}.json`)) ?? '';
      for (const [, picture] of raw.matchAll(GameUpdateReports.PICTURE)) pictures.add(picture);
    }
    return [...pictures];
  }

  private async refresh(): Promise<void> {
    try {
      const raw = (await this.readIfPresent('index.json')) ?? '';
      if (raw !== this.signature) {
        this.entries = raw === '' ? [] : GameUpdateReports.parseIndex(raw);
        this.signature = raw;
        console.log(`[GAME UPDATES] ${this.entries.length} versions read from ${this.directory}`);
      }
    } catch (error) {
      console.error(`[GAME UPDATES] ${this.directory} rejected, keeping the previous list:`, error);
    }
    this.checkedAt = Date.now();
  }

  private async readIfPresent(file: string): Promise<string | null> {
    try {
      return await fs.readFile(path.join(this.directory, file), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
}
