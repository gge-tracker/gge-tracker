//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

import { castleKey } from '../../src/castle-memory';
import { castleMovements } from '../../src/castle-movements';
import { FillState, QueryDb, readFillState } from '../../src/fill-state';
import { Castle, CastleMovement } from '../../src/interfaces';
import { LiveDatabase, LiveLease } from '../../src/live-database';
import { LiveLootRead } from '../../src/live-loot-store';
import { RankingRow } from '../../src/live-loot';
import { LiveRefresher, LiveServer, RefresherSteps } from '../../src/live-refresher';
import { LOOT_COUNTER_RANGE, LootReading, unwrapLootRun } from '../../src/loot-counter';
import { lootWeekStart, parseLootReset } from '../../src/loot-reset';
import { PLAYERS_WRITE_LOCK_KEY } from '../../src/players-write-lock';
import { rankingWindow } from './fake-api';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export const PARIS = parseLootReset('Europe/Paris', 'MON 00:00')!;
export const SERVER: LiveServer = {
  server: 'FR1',
  zone: 'EmpireEx_3',
  sql: 'fr1',
  olap: 'fr1',
  lootReset: PARIS,
  fastRefreshMinMinutes: 5,
  fastRefreshMaxRank: null,
};

export interface WorldPlayer {
  id: number;
  might: number;
  // The real total of the week, which the game only shows modulo 2^32
  loot: number;
  honor: number;
  protectedUntil: number;
  castles: Castle[];
}

export class World {
  public readonly players = new Map<number, WorldPlayer>();
  public now: number;
  public pageMs = 50;
  public calls = 0;
  public onCall: (lt: number, call: number) => void | Promise<void> = () => undefined;
  public tamper: (lt: number, bracket: number, sv: number, call: number) => unknown = () => undefined;

  constructor(
    now: number,
    public readonly pageSize = 10,
  ) {
    this.now = now;
  }

  public add(id: number, overrides: Partial<WorldPlayer> = {}): WorldPlayer {
    const player: WorldPlayer = {
      id,
      might: 1_000_000 + id,
      loot: 0,
      honor: 100,
      protectedUntil: 0,
      castles: [[id, 10, 1]],
      ...overrides,
    };
    this.players.set(id, player);
    return player;
  }

  public populate(count: number, loot: (id: number) => number = (id) => id * 1000): this {
    for (let id = 1; id <= count; id++) this.add(id, { loot: loot(id) });
    return this;
  }

  public move(key: string, from: number, to: number): void {
    const loser = this.players.get(from)!;
    const castle = loser.castles.find((candidate) => castleKey(candidate) === key)!;
    loser.castles = loser.castles.filter((candidate) => candidate !== castle);
    this.players.get(to)!.castles.push(castle);
  }

  public resetLoot(): void {
    for (const player of this.players.values()) player.loot = 0;
  }

  public readonly get = async (url: string): Promise<any> => {
    const [, lt, bracket, sv] = /"LT":(\d+),"LID":(\d+),"SV":"(\d+)"/.exec(decodeURI(url))!.map(Number);
    this.calls++;
    this.now += this.pageMs;
    await this.onCall(lt, this.calls);
    const tampered = this.tamper(lt, bracket, sv, this.calls);
    if (tampered instanceof Error) throw tampered;
    if (tampered !== undefined) return tampered;
    return this.answer(lt, bracket, sv);
  };

  public answer(lt: number, bracket: number, sv: number): any {
    const rows = lt === 2 ? this.lootRanking() : this.mightRanking(bracket);
    return {
      return_code: 0,
      content: { LT: lt, LID: bracket, LR: rows.length, L: rankingWindow(rows as any, this.pageSize, rows.length, sv) },
    };
  }

  private lootRanking(): RankingRow[] {
    return [...this.players.values()]
      .filter((player) => player.loot > 0)
      .map((player) => ({ player, counter: signed(player.loot) }))
      .sort((a, b) => b.counter - a.counter)
      .map(({ player, counter }, index) => [index + 1, counter, this.infos(player)]);
  }

  private mightRanking(bracket: number): RankingRow[] {
    return [...this.players.values()]
      .filter((player) => (player.id % 6) + 1 === bracket)
      .sort((a, b) => b.might - a.might)
      .map((player, index) => [index + 1, player.might, this.infos(player)]);
  }

  private infos(player: WorldPlayer): Record<string, any> {
    return {
      OID: player.id,
      MP: player.might,
      AID: -1,
      H: player.honor,
      R: 0,
      RPT: Math.max(0, Math.round((player.protectedUntil - this.now) / 1000)),
      AP: player.castles.map(([x, y, type]) => [0, 1, x, y, type]),
    };
  }
}

function signed(loot: number): number {
  const counter = loot % LOOT_COUNTER_RANGE;
  return counter >= 2 ** 31 ? counter - LOOT_COUNTER_RANGE : counter;
}

export interface PlayerRow {
  id: number;
  honor: number | null;
  remaining_peace_time: number;
  peace_disabled_at: string | null;
  is_ruin: boolean;
  castles: Castle[] | null;
}

export interface RecordedMovement extends CastleMovement {
  at: number;
  by: 'fill' | 'live';
}

export class MemoryDatabase implements LiveDatabase {
  public readonly players = new Map<number, PlayerRow>();
  public readonly movements: RecordedMovement[] = [];
  public readonly states: unknown[][] = [];
  public fillHoldsLock = false;
  public flag: { value: number | null; expired: boolean } = { value: 0, expired: false };
  public down = false;
  public leases = 0;
  public commits = 0;
  public onStatement: (sql: string) => void = () => undefined;
  private lease_: { lost: boolean } | null = null;

  constructor(private readonly clock: { now: number }) {}

  public loseLease(): void {
    if (this.lease_) this.lease_.lost = true;
  }

  public async lease(): Promise<LiveLease | null> {
    this.checkUp();
    if (this.lease_) return null;
    this.leases++;
    const lease = { lost: false };
    this.lease_ = lease;
    return {
      get lost(): boolean {
        return lease.lost;
      },
      release: async (): Promise<void> => {
        this.lease_ = null;
      },
    };
  }

  public get leased(): boolean {
    return this.lease_ !== null;
  }

  public fillState(): Promise<FillState> {
    return readFillState({ query: (sql, params) => this.run(sql, params ?? [], this.players, [], []) });
  }

  public async withConnection<T>(_: string, work: (db: QueryDb) => Promise<T>): Promise<T> {
    this.checkUp();
    let players = new Map(this.players);
    let movements: RecordedMovement[] = [];
    let states: unknown[][] = [];
    return work({
      query: async (sql, params = []) => {
        this.onStatement(sql);
        this.checkUp();
        const statement = sql.trim();
        if (statement === 'BEGIN' || statement === 'ROLLBACK') {
          players = new Map(this.players);
          movements = [];
          states = [];
          return { rows: [] };
        }
        if (statement === 'COMMIT') {
          for (const [id, row] of players) this.players.set(id, row);
          this.movements.push(...movements);
          this.states.push(...states);
          this.commits++;
          return { rows: [] };
        }
        return this.run(sql, params, players, movements, states);
      },
    });
  }

  private checkUp(): void {
    if (this.down) throw new Error('ECONNREFUSED postgres');
  }

  private async run(
    sql: string,
    params: any[],
    players: Map<number, PlayerRow>,
    movements: RecordedMovement[],
    states: unknown[][],
  ): Promise<{ rows: any[] }> {
    this.checkUp();
    if (sql.includes('SET LOCAL')) return { rows: [] };
    if (sql.includes('pg_locks')) return { rows: [{ held: this.fillHoldsLock }] };
    if (sql.includes('pg_try_advisory_xact_lock')) {
      if (params[0] !== PLAYERS_WRITE_LOCK_KEY) throw new Error('wrong lock');
      return { rows: [{ acquired: !this.fillHoldsLock }] };
    }
    if (sql.includes('FROM parameters')) {
      return {
        rows: [
          { identifier: 'is_currently_updating', ...this.flag },
          { identifier: 'players_write_lock', value: 1, expired: false },
        ],
      };
    }
    if (sql.includes('to_regclass')) return { rows: [{ present: true }] };
    if (sql.includes('FROM players')) {
      return { rows: [...players.values()].filter((row) => params[0].includes(row.id) || row.castles?.length) };
    }
    if (sql.includes('FROM player_castle_movements_history')) {
      return { rows: this.movements.filter((row) => params[0].includes(row.player_id)) };
    }
    if (sql.includes('INSERT INTO player_castle_movements_history')) {
      const [player_id, castle_type, movement_type, xo, yo, xn, yn, previous] = params;
      movements.push({
        player_id,
        castle_type,
        movement_type,
        position_x_old: xo,
        position_y_old: yo,
        position_x_new: xn,
        position_y_new: yn,
        previous_owner_id: previous,
        at: this.clock.now,
        by: 'live',
      });
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO player_state_history')) {
      states.push(params);
      return { rows: [] };
    }
    if (sql.includes('SET remaining_peace_time')) {
      const row = players.get(params[2])!;
      players.set(row.id, { ...row, remaining_peace_time: params[0], peace_disabled_at: params[1] });
      return { rows: [] };
    }
    if (sql.includes('SET castles')) {
      const row = players.get(params[3])!;
      players.set(row.id, {
        ...row,
        castles: JSON.parse(params[0]),
        honor: params[1] ?? row.honor,
        is_ruin: params[2] ?? row.is_ruin,
      });
      return { rows: [] };
    }
    throw new Error(`Unexpected statement: ${sql}`);
  }
}

interface StoredReading extends LootReading {
  playerId: number;
}

export class MemoryLootStore {
  public readonly hourly: StoredReading[] = [];
  public readonly live: StoredReading[] = [];
  public reads: LiveLootRead[] = [];
  public down: 'read' | 'write' | null = null;

  public async readRecentLoot(_: string, __: string, since: number, at: number): Promise<Map<number, LootReading[]>> {
    if (this.down === 'read') throw new Error('ECONNREFUSED clickhouse');
    return this.recent([...this.hourly, ...this.live], since, at);
  }

  public async readFinalLoot(_: string, __: string, weekStart: number): Promise<Map<number, number>> {
    if (this.down === 'read') throw new Error('ECONNREFUSED clickhouse');
    const rows = [...this.hourly, ...this.live].filter((row) => row.at < weekStart && row.at >= weekStart - 3 * HOUR);
    return new Map(rows.sort((a, b) => a.at - b.at).map((row) => [row.playerId, row.point]));
  }

  public async write(read: LiveLootRead): Promise<void> {
    if (this.down === 'write') throw new Error('ECONNREFUSED clickhouse');
    this.reads.push({ ...read, rows: [] });
    for (const row of read.rows) this.live.push({ playerId: row.player_id, at: read.readAt, point: row.loot });
  }

  public prune(before: number): void {
    for (const rows of [this.hourly, this.live]) {
      rows.splice(0, rows.length, ...rows.filter((row) => row.at >= before));
    }
    this.reads = this.reads.filter((read) => read.readAt >= before);
  }

  public lastLive(playerId: number): StoredReading | undefined {
    return this.live.filter((row) => row.playerId === playerId).at(-1);
  }

  private recent(rows: StoredReading[], since: number, at: number): Map<number, LootReading[]> {
    const byPlayer = new Map<number, StoredReading[]>();
    for (const row of rows) {
      if (row.at < since || row.at >= at) continue;
      if (!byPlayer.has(row.playerId)) byPlayer.set(row.playerId, []);
      byPlayer.get(row.playerId)!.push(row);
    }
    const result = new Map<number, LootReading[]>();
    for (const [playerId, readings] of byPlayer) {
      readings.sort((a, b) => b.at - a.at);
      const earlier = readings.find((row) => row.at <= readings[0].at - 50 * MINUTE && row.at >= at - 4 * HOUR);
      result.set(playerId, earlier ? [readings[0], earlier] : [readings[0]]);
    }
    return result;
  }
}

export interface Rig {
  world: World;
  db: MemoryDatabase;
  store: MemoryLootStore;
  versions: number[];
  castleReads: number[];
  steps: RefresherSteps;
  refresher: LiveRefresher;
  refresh(): ReturnType<LiveRefresher['refresh']>;
}

export function rig(world: World, server: LiveServer = SERVER, overrides: Partial<RefresherSteps> = {}): Rig {
  const db = new MemoryDatabase(world);
  const store = new MemoryLootStore();
  const versions: number[] = [];
  const castleReads: number[] = [];
  const steps: RefresherSteps = {
    bridgeUrl: 'http://bridge',
    get: world.get,
    sleep: async (ms) => {
      world.now += ms;
    },
    now: () => world.now,
    store,
    database: db,
    isEnabled: () => true,
    bumpLiveVersion: async () => void versions.push(world.now),
    recordCastlesRead: async (_server, readAt) => void castleReads.push(readAt),
    versionTimeoutMs: 20,
    ...overrides,
  };
  const refresher = new LiveRefresher(steps);
  return { world, db, store, versions, castleReads, steps, refresher, refresh: () => refresher.refresh(server) };
}

export class HourlyFill {
  private owners = new Map<string, number>();

  constructor(private readonly rig: Rig) {}

  public begin(): void {
    const { db } = this.rig;
    db.fillHoldsLock = true;
    db.flag = { value: 1, expired: false };
    this.owners = new Map();
    for (const row of db.players.values())
      for (const castle of row.castles ?? []) this.owners.set(castleKey(castle), row.id);
  }

  public end(): void {
    const { db } = this.rig;
    this.writeLoot();
    this.writePlayers();
    db.flag = { value: 0, expired: false };
    db.fillHoldsLock = false;
  }

  public run(): void {
    this.begin();
    this.end();
  }

  private writeLoot(): void {
    const { world, store } = this.rig;
    const at = world.now;
    const since = lootWeekStart(at, PARIS);
    const looters = [...world.players.values()].filter((player) => player.loot > 0);
    const recent = new Map<number, LootReading[]>();
    for (let i = store.hourly.length - 1; i >= 0; i--) {
      const row = store.hourly[i];
      if (row.at < since) continue;
      const readings = recent.get(row.playerId) ?? [];
      if (readings.length < 2) recent.set(row.playerId, [...readings, row]);
    }
    const results = unwrapLootRun(
      looters.map((player) => ({ raw: signed(player.loot), recent: recent.get(player.id) ?? [] })),
      { at, finishedAt: at, reset: PARIS },
    );
    looters.forEach((player, index) => store.hourly.push({ playerId: player.id, at, point: results[index].point }));
  }

  private writePlayers(): void {
    const { world, db } = this.rig;
    for (const player of world.players.values()) {
      const stored = db.players.get(player.id);
      const found = stored
        ? castleMovements(player.id, stored.castles, player.castles, (type, key) => {
            const owner = this.owners.get(key);
            return type === 1 || owner === undefined || owner === player.id ? null : owner;
          })
        : [];
      db.movements.push(...found.map((movement) => ({ ...movement, at: world.now, by: 'fill' as const })));
      const peace = Math.max(0, Math.round((player.protectedUntil - world.now) / 1000));
      if (stored?.castles?.length && stored.remaining_peace_time > 0 !== peace > 0) db.states.push(['fill', player.id]);
      db.players.set(player.id, {
        id: player.id,
        honor: player.honor,
        remaining_peace_time: peace,
        peace_disabled_at: peace > 0 ? new Date(player.protectedUntil).toISOString() : null,
        is_ruin: false,
        castles: structuredClone(player.castles),
      });
    }
  }
}
