//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2025-2026 - gge-tracker.com & gge-tracker contributors
//
import axios, { AxiosError, AxiosResponse } from 'axios';
import { format } from 'date-fns';
import * as mysql from 'mysql2/promise';
import pLimit from 'p-limit';
import * as pg from 'pg';
import { randomInt } from 'node:crypto';
import * as readline from 'node:readline';
import { createClient, RedisClientType } from 'redis';
import { HIGHSCORES_CONFIG } from './definitions/highest_scores.config';
import { SWAP_RANK_POINTS_TABLE } from './definitions/swap-rank-points.config';
import {
  AllianceDatabase,
  Castle,
  CastleMovement,
  DungeonMap,
  HighScoreKey,
  PlayerDatabase,
  StormFort,
  StormIsle,
  StormIsleState,
  StormMeta,
  StormOwnIsle,
  StormScanResult,
  StormSeasonReport,
} from './interfaces';
import Utils from './utils';
import { isSocketDown, readBridgeStatus, reportDisconnectedAccount, zoneOf } from './bridge-status';
import { LootReading, LootReadingKind, lootCounterValue, unwrapLootRun } from './loot-counter';
import { LootReset, lootWeekStart } from './loot-reset';
import { resetSettleLeftMs } from './game-schedule';
import { castleMovements } from './castle-movements';
import { PLAYERS_WRITE_LOCK_KEY, PLAYERS_WRITE_LOCK_PARAMETER } from './players-write-lock';
import { isCapture } from './monthly-resets';
import { PRUNE_PLAYER_STATE_HISTORY, RECORD_PLAYER_STATE_CHANGES } from './player-state-history';
import {
  KINGDOMS_LEAGUE_ALLIANCE_LT,
  KINGDOMS_LEAGUE_PLAYER_LT,
  KINGDOMS_LEAGUE_VERSION_KEY,
  LeagueAlliance,
  LeagueClock,
  LeagueHead,
  LeaguePlayer,
  StoredLeagueDay,
  decideLeagueDay,
  hasPackedScore,
  headOf,
  isInCollectionWindow,
  isLastCollectionHour,
  leagueClock,
  pageValues,
  parseAllianceEntry,
  parsePlayerEntry,
} from './kingdoms-league';
import {
  EventServer,
  findScrapingServer,
  readE4kEventServers,
  readPublicPlayerIdCodes,
  readScrapingServers,
} from './servers-file';
import {
  DIVISION_ROUND_EVENT_IDS,
  DivisionRoundSighting,
  DivisionRoundTournament,
  findDivisionRound,
  isKnownDivisionRound,
  KNOWN_DIVISION_ROUNDS_KEY,
} from './division-round';
import { DungeonSquare } from './dungeon-discovery-backlog';
import {
  buildDungeonScanPlan,
  describeKingdomScan,
  describeWholeScan,
  DungeonInitOptions,
  DungeonScanPlan,
  DungeonScanTile,
  formatDuration,
  KINGDOM_COOLDOWN_MS,
} from './dungeon-scan-plan';
import { CustomEventName, PREVIOUS_RUN_COMMAND, readPreviousRunSettingId } from './event-variant';
import { findTempServerSetting } from './temp-server-settings';
import { scheduleDiscordPost } from './discord-schedule';
import { fromDiscord, maskedLink } from './discord-link';
import { encodeEventLinkCode } from './event-link-code';
import {
  announceTournamentResults,
  announceTournamentStart,
  endedJustNow,
  resultsChannel,
  tournamentAlertsEnabled,
  TournamentEventSpan,
  TournamentKind,
  TournamentResults,
  TournamentStanding,
} from './tournament-alerts';
import { readUniverseServerNames } from './servers-file';
import {
  OUTER_REALMS_LIVE_TABLE,
  OUTER_REALMS_SNAPSHOTS_TABLE,
  OuterRealmsGame,
  OuterRealmsUniverse,
  outerRealmsGameOf,
  outerRealmsUniverse,
} from './outer-realms-universe';
import { RankingCursor, ReverseRankingCursor } from './ranking-cursor';

interface LootMove {
  player: number;
  kind: LootReadingKind;
  before: number | undefined;
  after: number;
}

export interface PlayerUpsertInput {
  playerId: number;
  playerName: string;
  allianceId: any;
  allianceName: any;
  might_current: any;
  might_all_time: any;
  loot_current: any;
  loot_all_time: any;
  castles?: any;
  minimalist?: boolean;
}

interface OuterRealmsEntry {
  OID: number;
  N: string;
  server: string;
  score: number;
  rank: number;
  level: number;
  legendaryLevel: number;
  might: number;
  castlePositionX: number;
  castlePositionY: number;
}

interface OuterRealmsSweep {
  entries: Map<number, OuterRealmsEntry>;
  announced: number;
  rankingShifts: number;
}

type GameUniverse = 'ep' | 'e4k';
// ClickHouse 25.8 stopped quoting 64-bit integers in JSON by default; the readers expect the old strings.
const JSON_INTEGER_FORMAT = { output_format_json_quote_64bit_integers: '1' };
type RedisClient = RedisClientType<{}, {}, {}, 3, {}>;

interface ResolvedEvent {
  eventId: number;
  opened: boolean;
}

interface GrandTournamentSnapshot {
  game: GameUniverse;
  currentEventId: number;
  dateStr: string;
}

interface RiftRaidSnapshot {
  game: GameUniverse;
  eventId: number;
  createdAt: string;
}

interface StandingRow {
  division_id: number;
  alliance_name: string;
  server_id: number;
  score: number | string;
  read_at: string | Date;
}

interface RiftRaidHoursRow {
  event_id: number;
  last_seen: number;
  last_hour: string;
}

interface RiftRaidReport {
  subdivisions: number;
  partialSubdivisions: number;
  missingEntries: number;
  unreadableDivisions: number;
}

type KingdomsLeagueOutcome = 'collected' | 'unchanged' | 'empty' | 'failed' | 'missed';

interface KingdomsLeagueReport {
  server: string;
  day: string;
  outcome: KingdomsLeagueOutcome;
  seasonId: number | null;
  newSeason: boolean;
  rankedPlayers: number;
  rankedAlliances: number;
  playersStored: number;
  alliancesStored: number;
  missingRanks: number;
  scoreMismatches: number;
  requests: number;
  failureReason?: string;
}

interface LeaguePage {
  total: number;
  entries: unknown[];
}

interface RiftRaidRow extends Record<string, unknown> {
  game: GameUniverse;
  event_id: number;
  created_at: string;
  division_id: number;
  subdivision_id: number;
  rank: number;
  server_id: number;
  alliance_id: number;
  alliance_name: string;
  score: number;
}

interface GlobalRegion {
  name: string;
  mapped: boolean;
  role: string;
}

interface DungeonCooldownUpdate {
  kid: number;
  position_x: number;
  position_y: number;
  global_available_at: Date;
  player_available_at: Date;
  player_id: number;
  attacked_at: Date;
}

interface MapPosition {
  x: number;
  y: number;
}

interface EventHistoryEntity {
  playerId: number;
  playerName: string;
  category: number;
  point: number;
  allianceId: number;
  allianceName: string;
}

interface LootRankingPlayer {
  uid: number;
  rank: number;
  name: string;
  points: number;
  allianceID: number;
  allianceName?: string;
  mightPoints: number;
}

interface MightRankingPlayer {
  uid: number;
  name: string;
  allianceID: number;
  allianceName?: string;
  mightPoints: number;
}

export interface JobFailure {
  failureStep: string;
  failureReason: string;
  failureIdentifier?: string;
}

export type StormSweepHealth = 'refreshed' | 'blind' | 'closed' | 'paused';

interface DungeonSquareAnswer {
  dungeons: DungeonMap[];
  silentQuarter: MapArea | null;
}

interface DungeonSquareScan {
  dungeonsByKid: Map<number, DungeonMap[]>;
  left: DungeonSquare[];
  stopReason: string | null;
}

interface MapArea {
  AX1: number;
  AY1: number;
  AX2: number;
  AY2: number;
}

export interface DiscordApiMessageBody {
  channelId: string;
  publish?: boolean;
  embeds: {
    title: string;
    url?: string;
    description?: string;
    color: number;
    fields: {
      name: string;
      value: string;
      inline: boolean;
    }[];
    thumbnail?: {
      url: string;
    };
    image?: {
      url: string;
    };
    footer?: {
      text: string;
    };
    timestamp: string;
  }[];
}

/**
 * This class provides a comprehensive backend service for fetching, processing,
 * and storing game-related data from various APIs and databases. It supports operations for player and alliance
 * management, event history tracking, server statistics calculation, cache management, and health checks.
 *
 * @remarks
 * This class is intended for internal backend use in the gge-tracker project and is not exposed to the public.
 * This class is instantiated for each server each time a fill is requested (every ~1 hour).
 *
 * @todo
 * This file should be divided into smaller, more manageable modules in the future.
 * Each module should handle a specific aspect of the functionality, such as:
 * - Database interactions
 * - API communications
 * - Data processing
 * - Logging and error handling
 * - Configuration management
 * - Utility functions
 * This file contains a lot of legacy code that needs to be refactored and cleaned up.
 * Comments and logs should be standardized to English.
 */
const GLORY_HISTORY_MIN_LEVEL = 70;

export class GenericFetchAndSaveBackend {
  private static readonly GLOBAL_REGION_PATTERN = /^[a-z0-9_]+$/;
  private static readonly GLOBAL_PLAYER_COLUMNS = [
    'name',
    'alliance_id',
    'alliance_name',
    'alliance_rank',
    'level',
    'legendary_level',
    'might_current',
    'might_all_time',
    'loot_current',
    'loot_all_time',
    'current_fame',
    'highest_fame',
    'honor',
    'max_honor',
    'peace_disabled_at',
    'active',
  ];
  private static readonly PG_TRANSIENT_ERRORS = [
    'Connection terminated unexpectedly',
    'Connection terminated due to connection timeout',
    'timeout exceeded when trying to connect',
    'sorry, too many clients already',
    'the database system is starting up',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'EPIPE',
  ];
  private static readonly CLICKHOUSE_RETRYABLE_CODES: ReadonlySet<number> = new Set([
    159, // TIMEOUT_EXCEEDED
    202, // TOO_MANY_SIMULTANEOUS_QUERIES
    203, // NO_FREE_CONNECTION
    209, // SOCKET_TIMEOUT
    210, // NETWORK_ERROR
    241, // MEMORY_LIMIT_EXCEEDED
    252, // TOO_MANY_PARTS
    394, // QUERY_WAS_CANCELLED
    425, // SYSTEM_ERROR
    745, // SERVER_OVERLOADED
  ]);

  private static readonly EMPTY_LOOT_RANKING_AFTER_RESET_MS = 6 * 60 * 60 * 1000;
  private static readonly LOOT_MOVES_REPORTED = 20;
  private static readonly CLICKHOUSE_INSERT_CHUNK_SIZE = 50000;
  private static readonly CLICKHOUSE_MAX_ATTEMPTS = 6;
  private static readonly CLICKHOUSE_BASE_BACKOFF_MS = 2000;
  private static readonly CLICKHOUSE_MAX_BACKOFF_MS = 60000;
  private static readonly OUTER_REALMS_MIN_COVERAGE = 0.95;

  public playerRenamedList: { [key: string]: any } = {};
  public allianceRenamedList: { [key: string]: any } = {};
  public DB_UPDATES = {
    alliancesCreated: 0,
    playersCreated: 0,
    playersAllianceUpdated: 0,
    alliancesUpdated: 0,
    criticalErrors: 0,
  };
  public connection!: mysql.Pool;
  public pgSqlConnection!: pg.Pool;
  public allianceUpdated: { [key: string]: boolean } = {};
  public deferFailureAlerts = false;
  public dungeonSquaresLeft: DungeonSquare[] = [];
  private jobFailure: JobFailure | null = null;
  private pgSqlPoolEnded: boolean = false;
  private readonly WEBHOOK_URL: string = process.env.WEBHOOK_URL || '';
  private readonly CURRENT_ENV: string = process.env.ENVIRONMENT || 'development';
  private readonly DISCORD_OR_API_URL: string = process.env.DISCORD_OR_API_URL || '';
  private readonly SITE_URL: string = 'https://gge-tracker.com';
  private readonly EVENT_THUMBNAILS: Record<'Beyond the Horizon' | 'Outer Realms', string> = {
    'Outer Realms': 'https://i.imgur.com/FcLmF5K.png',
    'Beyond the Horizon': 'https://i.imgur.com/dlkPT1S.png',
  };
  private readonly GGE_TRACKER_API_URL: string =
    process.env.GGE_TRACKER_API_URL || 'https://api.gge-tracker.com/api/v1';
  private readonly MAP_SIZE = 1286;
  private readonly DUNGEON_REALM_KIDS = [1, 2, 3];
  private readonly DUNGEON_INIT_KIDS = [2, 1, 3];
  private readonly DUNGEON_SCAN_STEP = 100;
  private readonly DUNGEON_SCAN_ZONE = 101;
  private readonly DUNGEON_SPAWN_RADIUS = 30;
  private readonly DUNGEON_DISCOVERY_MARGIN = 20;
  // Note: a gaa answer names its kingdom and not its box, so two tiles of one kingdom are interchangeable
  private readonly DUNGEON_DISCOVERY_PAUSE_MIN_MS = 1000;
  private readonly DUNGEON_DISCOVERY_PAUSE_MAX_MS = 3000;
  private readonly E4K_DUNGEON_PAUSE_MIN_MS = 4000;
  private readonly E4K_DUNGEON_PAUSE_MAX_MS = 7000;
  private readonly E4K_STORM_FAST_TILES = 9;
  private readonly E4K_STORM_TILE_PAUSE_MS = 5000;
  private readonly DUNGEON_DISCOVERY_MAX_SILENT_SQUARES = 3;
  private readonly DUNGEON_DISCOVERY_WEEKDAY_UTC = 1;
  private readonly DUNGEON_DISCOVERY_HOUR_UTC = 3;
  private readonly DUNGEON_DISCOVERY_PARAMETER = 'dungeons_discovery';
  private readonly DUNGEON_RETRY_DELAY_MS = 3000;
  private readonly DUNGEON_SCAN_PARAMETER = 'dungeons_scan';
  private readonly DUNGEON_LOCK_KEY = 4242001;
  private readonly MAP_SCAN_LOCK_KEY = 4242002;
  private readonly MAP_SCAN_LOCK_POLL_MS = 5000;
  private readonly MAP_SCAN_LOCK_ATTEMPTS = 120;
  private readonly DUNGEON_GLOBAL_COOLDOWN_SECONDS = 24 * 60 * 60;
  private readonly DUNGEON_TIMER_TOLERANCE_MS = 5000;
  private readonly DUNGEON_SINGLE_TILE_SCAN = process.env.DUNGEON_SINGLE_TILE_SCAN !== 'false';
  private readonly STORM_KID = 4;
  private readonly GDI_PLAYER_NOT_FOUND = 21;
  private readonly STORM_CENTER_X = 644;
  private readonly STORM_CENTER_Y = 644;
  private readonly STORM_TILE_SPAN = 100;
  private readonly STORM_TILE_HALF_SPAN = 50;
  private readonly STORM_TILE_SPACING = 101;
  private readonly STORM_MAX_RINGS = 5;
  private readonly STORM_FORT_OBJECT_ID = 25;
  private readonly STORM_ISLE_OBJECT_ID = 24;
  private readonly STORM_BORDER_OBJECT_ID = 31;
  private readonly STORM_RESET_HOUR_UTC = 0;
  private readonly STORM_RESET_MINUTE_UTC = 30;
  private readonly STORM_CHUNK_SIZE = 500;
  private readonly STORM_ENTRY_EVENT_ID = 16;
  private readonly STORM_SEASON_CHECK_BACKOFF_MINUTES = 15;
  private readonly STORM_HELD_ISLE_CHECK_MINUTES = 60;
  private readonly STORM_MAX_FAILED_TILES = 10;
  private readonly STORM_QUARTER_RETRY_DELAY_MS = 1000;
  private readonly FILL_BRIDGE_WAIT_ATTEMPTS = 24;
  private readonly FILL_BRIDGE_POLL_MS = 20_000;
  private readonly RANKING_FIRST_PAGE_RETRIES = 10;
  private readonly RIFT_RAID_LT = 89;
  private readonly RIFT_RAID_DIVISIONS = 6;
  private readonly RIFT_RAID_PAGE_SIZE = 1000;
  private readonly RIFT_RAID_MIN_PAGE_SIZE = 10;
  private readonly RIFT_RAID_PAGE_SHRINK_FACTOR = 4;
  private readonly RIFT_RAID_MAX_PAGES = 12;
  private readonly RIFT_RAID_MAX_SUBDIVISIONS = 64;
  private readonly RIFT_RAID_FETCH_ATTEMPTS = 3;
  private readonly RIFT_RAID_RETRY_DELAY_MS = 2000;
  private readonly RIFT_RAID_NEW_EVENT_AFTER_HOURS = 24;
  private readonly KINGDOMS_LEAGUE_FETCH_ATTEMPTS = 3;
  private readonly KINGDOMS_LEAGUE_RETRY_DELAY_MS = 2000;
  private readonly KINGDOMS_LEAGUE_PAUSE_EVERY_PAGES = 50;
  private kingdomsLeagueRequests = 0;
  private readonly BASE_API_URL: string;
  private readonly CLICKHOUSE_CONFIG: { [key: string]: string | number | undefined } | undefined;
  private readonly PGSQL_CONFIG: pg.PoolConfig | undefined;
  private readonly server: string;
  private playerLootAndMightPointHistoryList: { [key: string]: any[] } = {};
  private lootReset: LootReset | null | undefined;
  private serverKind: string | undefined;
  private apiServerName: string | undefined;
  private playerEventPointHistoryList: { [key: string]: { [key: string]: number | null } } = {};
  private customPlayersAttributesList: { [key: string]: any } = {};
  private currentPlayers: PlayerDatabase[] = [];
  private castleOwners = new Map<string, number>();
  private castleOwnersSource: PlayerDatabase[] | null = null;
  private movementsHavePreviousOwner = true;
  private currentAlliances: AllianceDatabase[] = [];
  private readonly isE4KServer: boolean = false;
  private e4kEventServers: Map<string, EventServer> | null = null;
  private readonly ENV_LT = {
    war_realms: 44,
    samurai: 51,
    nomad: 46,
    berimondKingdom: 30,
    bloodcrow: 58,
    outerRealms: 76,
    beyondTheHorizon: 78,
    allianceBeyondTheHorizon: 79,
  };

  constructor(
    BASE_API_URL: string,
    CLICKHOUSE_CONFIG: { [key: string]: string | number | undefined } | null,
    PGSQL_CONFIG: pg.PoolConfig | null,
    server: string | undefined,
  ) {
    this.BASE_API_URL = BASE_API_URL;
    this.CLICKHOUSE_CONFIG = CLICKHOUSE_CONFIG || undefined;
    if (PGSQL_CONFIG) {
      this.PGSQL_CONFIG = PGSQL_CONFIG;
    }
    this.server = server || 'unknown';
    this.isE4KServer = String(server).toLowerCase().startsWith('e4k');
    if (PGSQL_CONFIG) {
      this.createNewPool();
    }
  }

  private static parseClickHouseErrorCode(error: unknown): number | undefined {
    const response = (error as AxiosError)?.response;
    if (!response) return undefined;
    const body = typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? '');
    const match = /Code:\s*(\d+)/.exec(body);
    return match ? Number(match[1]) : undefined;
  }

  private static isClickHouseRetryable(error: unknown): boolean {
    const response = (error as AxiosError)?.response;
    if (!response) return true;
    if (response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504) {
      return true;
    }
    const code = GenericFetchAndSaveBackend.parseClickHouseErrorCode(error);
    return code !== undefined && GenericFetchAndSaveBackend.CLICKHOUSE_RETRYABLE_CODES.has(code);
  }

  private static nullIfNotPositive(value: any): any {
    return !value || Number(value) <= 0 ? null : value;
  }

  private static isMissingAllianceError(error: any): boolean {
    return error?.code === 'ER_NO_REFERENCED_ROW_2' || error?.code == '23503';
  }

  private static e4kEventPlayerIdCodes(): Map<string, string> {
    const codes = new Map<string, string>();
    for (const [suffix, server] of readE4kEventServers()) {
      if (server.code) codes.set(suffix, server.code);
    }
    return codes;
  }

  private static eventServerDatabaseName(server: string): string {
    switch (server) {
      case 'WLD1':
      case 'LIVE':
        return 'empire-ranking-world1';
      case 'WLD2':
      case 'LIVE2':
        return 'empire-ranking-world2';
      case 'HANT':
        return 'empire-ranking-hant1';
      default:
        return `empire-ranking-${server.toLowerCase()}`;
    }
  }

  private static appendDungeons(data: any, dungeonMaps: DungeonMap[]): void {
    const dungeons = data.content?.AI ?? [];
    for (const dungeon of dungeons) {
      if (dungeon[0] == '11') {
        dungeonMaps.push({
          coordinates: [dungeon[1], dungeon[2]],
          time: dungeon[5],
          playerId: dungeon[6],
          updatedAt: new Date(),
        });
      }
    }
  }

  private static renderScanProgress(done: number, totalRequests: number): void {
    // clearLine and cursorTo only exist on a terminal; the scrapers also run with a pipe.
    if (!process.stdout.isTTY) return;
    const percent = (done / totalRequests) * 100;
    const barWidth = 40;
    const filled = Math.round(barWidth * (done / totalRequests));
    const bar =
      '[' + '█'.repeat(filled) + '-'.repeat(barWidth - filled) + `] ${percent.toFixed(1)}% (${done}/${totalRequests})`;
    process.stdout.clearLine(0);
    process.stdout.cursorTo(0);
    process.stdout.write(bar);
  }

  private static async abortOuterRealmsFetch(redisClient: RedisClient, universe: OuterRealmsUniverse): Promise<void> {
    await redisClient.set(universe.fetchErrorKey, 'No active event found with known LT codes');
    await redisClient.quit();
  }

  private static isOuterRealmsSweepComplete(sweep: OuterRealmsSweep): boolean {
    return sweep.entries.size >= sweep.announced * GenericFetchAndSaveBackend.OUTER_REALMS_MIN_COVERAGE;
  }

  private static collectOuterRealmsBatch(
    content: any[],
    LT: number,
    playerEntries: Map<number, OuterRealmsEntry>,
  ): number {
    const outerRealmType = Object.keys(HIGHSCORES_CONFIG).find(
      (key) => HIGHSCORES_CONFIG[key as keyof typeof HIGHSCORES_CONFIG] === LT,
    ) as HighScoreKey;
    let duplicatesInThisBatch = 0;
    for (const entry of content) {
      const playerData = entry[2];
      const OID = Number(playerData.OID);
      if (playerEntries.has(OID)) {
        duplicatesInThisBatch++;
        continue;
      }
      const parts = String(playerData.N).split('_');
      const castleEntry = playerData.AP.find((ap: number[]) => ap[0] === 0 && ap[4] === 1);
      const { rank, score } = GenericFetchAndSaveBackend.resolveOuterRealmsScore(outerRealmType, entry);
      playerEntries.set(OID, {
        OID,
        N: parts.slice(0, -1).join('_'),
        server: parts.at(-1) ?? '',
        score: score ?? Number(entry[1]),
        rank: rank,
        level: Number(playerData.L),
        legendaryLevel: Number(playerData.LL),
        might: Number(playerData.MP),
        castlePositionX: Number(castleEntry ? castleEntry[2] : null),
        castlePositionY: Number(castleEntry ? castleEntry[3] : null),
      });
    }
    return duplicatesInThisBatch;
  }

  private static resolveOuterRealmsScore(outerRealmType: HighScoreKey, entry: any[]): { rank: number; score?: number } {
    if (outerRealmType === 'TEMP_SERVER_DAILY_MIGHT_POINTS_BUILDINGS') {
      return { rank: Number(entry[4]) };
    }
    if (outerRealmType === 'TEMP_SERVER_DAILY_RANK_SWAP') {
      const rank = Number(entry[0]);
      const rankPointsEntry = SWAP_RANK_POINTS_TABLE.find((rp) => rank >= rp.maxRank && rank <= rp.minRank);
      return { rank, score: rankPointsEntry ? rankPointsEntry.rankPoints : 0 };
    }
    return { rank: Number(entry[0]) };
  }

  public async sleep(numberMs: number = 1500): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, numberMs));
  }

  public async closePool(): Promise<void> {
    if (!this.pgSqlConnection || this.pgSqlPoolEnded) {
      return;
    }
    this.pgSqlPoolEnded = true;
    await this.pgSqlConnection.end().catch((error) => {
      Utils.logMessage('An error occurred while closing the PostgreSQL pool:', error);
    });
  }

  public async getOuterRealmsCode(): Promise<{
    TLT: string;
    ZID: string;
    IID: string;
    TSIP: string;
    TSP: string;
    TSZ: string;
    ICS: number;
  } | null> {
    Utils.logMessage('Try getting TLT token for Outer Realms...');
    let response = await this.genericFetchData('glt', { GST: 2 });
    if (!response.data.content) {
      const responseTsh = await this.genericFetchData('tsh', null);
      if (!responseTsh.data.content) {
        Utils.logMessage(' No content received from tsh endpoint. Aborting Outer Realms entry.');
        Utils.logMessage('Content received:', JSON.stringify(responseTsh.data));
        return null;
      }
      await this.genericFetchData('qsc', { QID: 3490 });
      await this.genericFetchData('dcl', { CD: 1 });
      await this.sleep(500);
      Utils.logMessage('Selecting free castle in Outer Realms...');
      await this.genericFetchData('tsc', { ID: 31, OC2: 1, PWR: 0, GST: 2 });
      await this.sleep(500);
      response = await this.genericFetchData('glt', { GST: 2 });
      if (!response.data.content) {
        Utils.logMessage(' No content received from glt endpoint. Aborting Outer Realms entry.');
        return null;
      }
    }
    const content = response.data.content;
    Utils.logMessage('[debug] Outer Realms tokens received:', JSON.stringify(content));
    const { TLT, ZID, IID, TSIP, TSP, TSZ, ICS } = content;
    if (
      TLT === undefined ||
      ZID === undefined ||
      IID === undefined ||
      TSIP === undefined ||
      TSP === undefined ||
      TSZ === undefined ||
      ICS === undefined
    ) {
      Utils.logMessage(' Missing one or more required tokens for Outer Realms entry. Aborting.');
      return null;
    }
    Utils.logMessage('Successfully retrieved Outer Realms tokens.');
    return { TLT, ZID, IID, TSIP, TSP, TSZ, ICS };
  }

  public async fetchUrl(url: string, method: 'POST' | 'GET' | 'DELETE', body: any): Promise<AxiosResponse<any>> {
    if (method.toUpperCase() === 'POST') {
      return await axios.post(url, body, { headers: { 'Content-Type': 'application/json' } });
    } else if (method.toUpperCase() === 'DELETE') {
      return await axios.delete(url);
    } else {
      return await axios.get(url);
    }
  }

  public async getRedisValue(key: string): Promise<string | null> {
    const redisClient = createClient({
      url: 'redis://redis-server:6379',
    });
    await redisClient.connect();
    const value = await redisClient.get(key);
    await redisClient.quit();
    return value;
  }

  public async setRedisValue(key: string, value: string): Promise<void> {
    const redisClient = createClient({
      url: 'redis://redis-server:6379',
    });
    await redisClient.connect();
    await redisClient.set(key, value);
    await redisClient.quit();
  }

  public async bumpScanVersion(key: string): Promise<void> {
    try {
      const redisClient = createClient({
        url: 'redis://redis-server:6379',
      });
      await redisClient.connect();
      await redisClient.incr(key);
      await redisClient.quit();
    } catch (error) {
      console.error('Unable to publish the scan version for', key, error);
    }
  }

  public async fillGrandTournamentResults(game: GameUniverse): Promise<void> {
    const start = new Date();
    let eventId = 0;
    let recordsInserted = 0;
    let subdivisions = 0;
    let divisionRoundId: number | null = null;
    try {
      Utils.logMessage('=====================================');
      Utils.logMessage(' Starting global rankings refresh');
      Utils.logMessage(' Current environment:', this.CURRENT_ENV);
      Utils.logMessage('=====================================');
      Utils.logMessage('Refreshing Grand Tournament results...');

      const { eventId: currentEventId, opened } = await this.resolveGrandTournamentEventId(game);
      let answeredEmpty = true;
      eventId = currentEventId;
      Utils.logMessage('Current eventId: ', currentEventId);
      const maxLevelCategory = 5;
      const alliances: { [key: string]: any } = {};
      const runAt = new Date();
      const dateStr = format(runAt, 'yyyy-MM-dd HH:mm:ss');
      for (let lc = 1; lc <= maxLevelCategory; lc++) {
        Utils.logMessage(' Processing level category:', lc);
        const division = await this.collectGrandTournamentDivision(lc, { game, currentEventId, dateStr }, alliances);
        const subDivisionCount = division.subdivisions;
        answeredEmpty = answeredEmpty && division.answeredEmpty;
        subdivisions += subDivisionCount;
        Utils.logMessage(' Total subdivisions processed for level category', lc + ':', subDivisionCount);
      }
      const insertValues: any[] = Object.values(alliances);
      recordsInserted = insertValues.length;
      Utils.logMessage('Inserting ', insertValues.length, 'records into the database...');
      const errorsBeforeInsert = this.DB_UPDATES.criticalErrors;
      if (insertValues.length > 0) {
        await this.insertGrandTournamentRows(insertValues);
      }
      const stored = insertValues.length > 0 && this.DB_UPDATES.criticalErrors === errorsBeforeInsert;
      if (stored) divisionRoundId = await this.recordGrandTournamentDivisionRound(game, eventId);
      Utils.logMessage('Grand Tournament results updated successfully');
      // If there is more that 1 record inserted, we increment the redis-fill version
      if (insertValues.length > 1) {
        const redisClient = createClient({
          url: 'redis://redis-server:6379',
        });
        await this.recordGrandTournamentHours(game);
        await redisClient.connect();
        await redisClient.incr(`grand-tournament:event-dates:version`);
      }
      if (tournamentAlertsEnabled(game)) {
        const runHour = this.hourOf(runAt);
        if (stored) await this.alertTournamentStart('grand-tournament', game, { eventId, opened });
        else if (insertValues.length === 0)
          await this.alertTournamentEnd('grand-tournament', game, { hour: runHour, answeredEmpty });
      }
      const end = new Date();
      const duration = end.getTime() - start.getTime();
      const durationInSeconds = Math.floor(duration / 1000);
      Utils.logMessage(
        'Duration of Grand Tournament results update:',
        durationInSeconds + ' seconds, with ' + insertValues.length + ' records inserted',
      );
      for (let i = 0; i < 9; i++) {
        Utils.logMessage('.');
      }
    } catch (error) {
      this.recordJobFailure('grand tournament results refresh', error, '411');
    }
    await this.closePool();
    Utils.flushRunSummary(this.DB_UPDATES.criticalErrors, this.server);

    await this.logToLoki({
      job: 'grand-tournament',
      level: this.DB_UPDATES.criticalErrors > 0 ? 'error' : 'info',
      data: {
        server: this.server,
        game,
        eventId,
        subdivisions,
        divisionRoundId,
        grandTournamentRecordsInserted: recordsInserted,
        criticalErrors: this.DB_UPDATES.criticalErrors,
        durationMs: Date.now() - start.getTime(),
        ...this.jobFailure,
      },
    });
  }

  public async fillRiftRaidResults(game: GameUniverse): Promise<void> {
    const start = new Date();
    let eventId = 0;
    let recordsInserted = 0;
    let divisionRoundId: number | null = null;
    const report: RiftRaidReport = {
      subdivisions: 0,
      partialSubdivisions: 0,
      missingEntries: 0,
      unreadableDivisions: 0,
    };
    try {
      Utils.logMessage('=====================================');
      Utils.logMessage(' Starting Rift Raid results refresh');
      Utils.logMessage(' Current environment:', this.CURRENT_ENV);
      Utils.logMessage('=====================================');

      const resolved = await this.resolveRiftRaidEventId(game);
      eventId = resolved.eventId;
      Utils.logMessage('Current eventId: ', eventId);
      const runAt = new Date();
      const createdAt = format(runAt, 'yyyy-MM-dd HH:mm:ss');
      const alliances = new Map<string, RiftRaidRow>();
      for (let divisionId = 1; divisionId <= this.RIFT_RAID_DIVISIONS; divisionId++) {
        Utils.logMessage(' Processing division:', divisionId);
        const read = await this.collectRiftRaidDivision(divisionId, { game, eventId, createdAt }, alliances, report);
        Utils.logMessage(' Subdivisions read for division', divisionId + ':', read);
      }

      const rows = [...alliances.values()];
      recordsInserted = rows.length;
      Utils.logMessage('Inserting ', rows.length, 'records into ClickHouse...');
      if (rows.length > 0) {
        await this.insertRowsClickHouse('rift_raid_ranking', rows);
        await this.insertRowsClickHouse('rift_raid_hours', [
          { game, event_id: eventId, hour: format(runAt, 'yyyy-MM-dd HH:00:00') },
        ]);
        divisionRoundId = await this.recordRiftRaidDivisionRound(game, eventId);
        await this.bumpScanVersion('rift-raid:event-dates:version');
        Utils.logMessage('Rift Raid results updated successfully');
        if (tournamentAlertsEnabled(game)) {
          await this.alertTournamentStart('rift-raid', game, { eventId, opened: resolved.opened });
        }
      } else {
        Utils.logMessage('Rift Raid is not running, nothing was stored');
        if (tournamentAlertsEnabled(game)) {
          const answeredEmpty = report.unreadableDivisions === 0;
          await this.alertTournamentEnd('rift-raid', game, { hour: this.hourOf(runAt), answeredEmpty });
        }
      }

      const durationInSeconds = Math.floor((Date.now() - start.getTime()) / 1000);
      Utils.logMessage(
        'Duration of Rift Raid results update:',
        durationInSeconds + ' seconds, with ' + rows.length + ' records inserted',
      );
      for (let i = 0; i < 9; i++) {
        Utils.logMessage('.');
      }
    } catch (error) {
      this.recordJobFailure('rift raid results refresh', error, '412');
    }
    await this.closePool();
    Utils.flushRunSummary(this.DB_UPDATES.criticalErrors, this.server);

    await this.logToLoki({
      job: 'rift-raid',
      level: this.DB_UPDATES.criticalErrors > 0 ? 'error' : 'info',
      data: {
        server: this.server,
        game,
        eventId,
        ...report,
        divisionRoundId,
        riftRaidRecordsInserted: recordsInserted,
        criticalErrors: this.DB_UPDATES.criticalErrors,
        durationMs: Date.now() - start.getTime(),
        ...this.jobFailure,
      },
    });
  }

  /**
   * Stores the Kingdoms League season ranking once a day, between the medal payout and the end of the league event
   *
   * @param server The servers.xml name of the server
   */
  public async fillKingdomsLeague(server: string): Promise<void> {
    const clock = leagueClock(new Date());
    if (!isInCollectionWindow(clock)) return;
    if (!/^\w+$/.test(server)) throw new Error(`Invalid server name for the Kingdoms League: ${server}`);
    const start = Date.now();
    this.kingdomsLeagueRequests = 0;
    const report: KingdomsLeagueReport = {
      server,
      day: clock.day,
      outcome: 'failed',
      seasonId: null,
      newSeason: false,
      rankedPlayers: 0,
      rankedAlliances: 0,
      playersStored: 0,
      alliancesStored: 0,
      missingRanks: 0,
      scoreMismatches: 0,
      requests: 0,
    };
    try {
      const previous = await this.readLastLeagueDay(server);
      if (previous?.day === clock.day) return;
      report.outcome = await this.collectKingdomsLeague(clock, previous, report);
    } catch (error) {
      report.outcome = isLastCollectionHour(clock) ? 'missed' : 'failed';
      report.failureReason = Utils.describeError(error).slice(0, 300) || 'no reason reported';
      Utils.logTolerated('413', error, `Kingdoms League collection ${report.outcome} on ${server}`);
    }
    report.requests = this.kingdomsLeagueRequests;
    await this.logToLoki({
      job: 'kingdoms-league',
      level: report.outcome === 'missed' ? 'error' : report.outcome === 'failed' ? 'warn' : 'info',
      data: { ...report, durationMs: Date.now() - start },
    });
  }

  /**
   * Copies the players that changed on every server into global_players
   *
   * @returns {Promise<void>} A promise that resolves when the refresh operation is complete.
   */
  public async refreshGlobalRankings(): Promise<void> {
    const start = new Date();
    try {
      Utils.logMessage('=====================================');
      Utils.logMessage(' Starting global rankings refresh');
      Utils.logMessage(' Current environment:', this.CURRENT_ENV);
      Utils.logMessage('=====================================');
      Utils.logMessage('Refreshing global rankings...');
      await this.copyRegionsIntoGlobalPlayers();
      await this.bumpScanVersion('global-ranking:version');
      Utils.logMessage('Global rankings refreshed successfully');
    } catch (error) {
      this.recordJobFailure('global rankings refresh', error, '100');
    }
    const end = new Date();
    const duration = end.getTime() - start.getTime();
    const durationInSeconds = Math.floor(duration / 1000);
    Utils.logMessage('Duration of global rankings refresh:', durationInSeconds + ' seconds');
    for (let i = 0; i < 9; i++) {
      Utils.logMessage('.');
    }
    await this.closePool();
    Utils.flushRunSummary(this.DB_UPDATES.criticalErrors, 'GLOBAL_RANKING');
    await this.logToLoki({
      job: 'global-rankings-refresh',
      level: this.DB_UPDATES.criticalErrors > 0 ? 'error' : 'info',
      data: {
        server: this.server,
        criticalErrors: this.DB_UPDATES.criticalErrors,
        durationMs: Date.now() - start.getTime(),
        ...this.jobFailure,
      },
    });
  }

  /** Scans every realm, then stores all of it at once: a scan that fails stores nothing */
  public async initDungeons(options: DungeonInitOptions): Promise<void> {
    const plans = await this.planDungeonScans(options.zone);
    if (plans.length === 0) {
      Utils.logMessage('No realm castles found in the database. Aborting dungeon retrieval.');
      return;
    }
    const isLockFree = await this.withDungeonLock('full realm scan', async () => {
      const dungeonsByKid = await this.withStormPaused(() => this.scanDungeonKingdoms(plans, options.auto));
      await this.storeDungeonKingdoms(dungeonsByKid, dungeonsByKid.size === plans.length);
      return true;
    });
    if (!isLockFree) throw new Error('another dungeon job is running on this server');
  }

  public async isDungeonDiscoveryDue(): Promise<boolean> {
    const { rows } = await this.pgSqlQuery('SELECT value FROM parameters WHERE identifier = $1', [
      this.DUNGEON_DISCOVERY_PARAMETER,
    ]);
    const completed = rows.length > 0 && rows[0].value !== null ? Number(rows[0].value) : null;
    return completed === null || completed < this.dungeonDiscoveryWeek;
  }

  /**
   * Finds the dungeons that appeared since the last pass and adds them to the table
   *
   * @param squaresToRetry The squares an earlier pass of this week left, the whole area when empty
   */
  public async discoverNewDungeons(squaresToRetry: DungeonSquare[] = []): Promise<boolean> {
    const start = new Date();
    let tilesScanned = 0;
    let dungeonsFound = 0;
    this.dungeonSquaresLeft = squaresToRetry;
    try {
      const stamped = await this.withDungeonLock('dungeon discovery', async () => {
        const squares = squaresToRetry.length > 0 ? squaresToRetry : await this.planDungeonDiscovery();
        this.dungeonSquaresLeft = squares;
        const scan = await this.withStormPaused(() => this.scanDungeonSquares(squares));
        this.dungeonSquaresLeft = scan.left;
        tilesScanned = squares.length - scan.left.length;
        for (const [kid, dungeons] of scan.dungeonsByKid) {
          dungeonsFound += dungeons.length;
          await this.insertDungeonRows(kid, dungeons);
        }
        if (scan.left.length > 0) {
          const reason = scan.stopReason ? `, stopped early: ${scan.stopReason}` : '';
          throw new Error(`${scan.left.length} of ${squares.length} tile(s) left to read${reason}`);
        }
        await this.upsertParameter(this.DUNGEON_DISCOVERY_PARAMETER, this.dungeonDiscoveryWeek);
        return true;
      });
      console.log(
        `Dungeon discovery on ${this.server}: ${tilesScanned} tile(s) scanned, ${dungeonsFound} dungeon(s) seen`,
      );
      return stamped === true;
    } catch (error) {
      this.recordJobFailure('dungeon discovery', error, '431');
      return false;
    } finally {
      await this.logToLoki({
        job: 'discover-new-dungeons',
        level: this.DB_UPDATES.criticalErrors > 0 ? 'error' : 'info',
        data: {
          server: this.server,
          criticalErrors: this.DB_UPDATES.criticalErrors,
          durationMs: Date.now() - start.getTime(),
          tilesScanned,
          tilesFailed: this.dungeonSquaresLeft.length,
          dungeonsFound,
          ...this.jobFailure,
        },
      });
    }
  }

  public async fillGenericEventHistory(dryRunInsertBTH = false, dryRunInsertOR = false): Promise<void> {
    const start = new Date();
    Utils.logMessage('Execution of the event history for Outer Realms + BTH');
    try {
      await this.executeCustomEventHistory(
        'Outer Realms',
        'outer_realms_event',
        'outer_realms_ranking',
        this.ENV_LT.outerRealms,
        10,
        6,
        dryRunInsertOR,
      );
      await this.executeCustomEventHistory(
        'Beyond the Horizon',
        'beyond_the_horizon_event',
        'beyond_the_horizon_ranking',
        this.ENV_LT.beyondTheHorizon,
        10,
        6,
        dryRunInsertBTH,
      );
      const end = new Date();
      Utils.logMessage('Duration of processing:', Math.floor((end.getTime() - start.getTime()) / 1000), 'seconds');
      Utils.logMessage('+ + + + + + + +');
      Utils.logMessage('');
      Utils.logMessage('');
      Utils.logMessage('');
      Utils.logMessage('');
      Utils.logMessage('');
      Utils.logMessage('=====================================');
      Utils.logMessage('.');
    } catch (error) {
      this.recordJobFailure('outer realms and beyond the horizon event history', error, '101');
    } finally {
      if (!dryRunInsertOR || !dryRunInsertBTH) {
        await this.closePool();
        await this.logToLoki({
          job: 'outer-realms-and-beyond-the-horizon-event-history',
          level: this.DB_UPDATES.criticalErrors > 0 ? 'error' : 'info',
          data: {
            server: this.server,
            criticalErrors: this.DB_UPDATES.criticalErrors,
            durationMs: Date.now() - start.getTime(),
            ...this.jobFailure,
          },
        });
        Utils.flushRunSummary(this.DB_UPDATES.criticalErrors, 'OUTER_REALMS_AND_BEYOND_THE_HORIZON_EVENT_HISTORY');
      }
    }
  }

  public async executeHealthCheck(): Promise<void> {
    try {
      try {
        await this.getPool().query('SELECT 1');
        Utils.logMessage(' [info] PostgreSQL database connection is operational');
      } catch {
        Utils.logMessage(' [error] PostgreSQL database connection failed');
      }
      try {
        await this.connection.execute('SELECT 1');
        Utils.logMessage(' [info] MariaDB database connection is operational');
      } catch {
        Utils.logMessage(' [error] MariaDB database connection failed');
      }
      try {
        await this.pingClickHouse();
        Utils.logMessage(' [info] ClickHouse database connection is operational');
      } catch {
        Utils.logMessage(' [error] ClickHouse database connection failed');
      }
      try {
        const res = await this.fetchDataAndReturn(6, 1, 5);
        Utils.logMessage(' [info] Data retrieved successfully:', res);
      } catch {
        Utils.logMessage(' [error] Data retrieval failed');
      }
    } catch (error) {
      Utils.logCritical('000', error, ' [error] Database connection failed');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  public get lastJobFailure(): JobFailure | null {
    return this.jobFailure;
  }

  public async executeFillInOrder(): Promise<boolean> {
    if (!(await this.waitForBridgeSocket())) {
      reportDisconnectedAccount(this.server, this.BASE_API_URL, 'hourly fill');
      await this.closePool();
      return false;
    }
    await this.waitForLootReset();
    const start = new Date();
    let playersWriteLock: pg.Client | null = null;
    try {
      Utils.logMessage('=====================================');
      Utils.logMessage(' [info] Starting fill process');
      Utils.logMessage(' [info] Current environment:', this.CURRENT_ENV);
      Utils.logMessage(' [info] Target server:', this.server);
      Utils.logMessage(' [info] isE4KServer:', this.isE4KServer ? 'Yes' : 'No');
      Utils.logMessage('=====================================');
      await new Promise((resolve) => setTimeout(resolve, 3000));
      playersWriteLock = await this.holdPlayersWriteLock();
      // Request a full clear of parameters
      await this.clearParameters();
      Utils.logMessage(' [info] Retrieving player data from the database...');
      const { players, alliances } = await this.getDatabasePlayers();
      this.currentPlayers = players;
      this.currentAlliances = alliances;
      Utils.logMessage('* Processing loot (1/9)');
      await this.updateParameter('is_currently_updating', 1);
      await this.fillLootHistory();
      await this.updateParameter('loot', 1);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      Utils.logMessage('* Processing War realms (2/9)');
      await this.fillWarRealmsHistory();
      await this.updateParameter('war_realms', 1);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      Utils.logMessage('* Processing Samurai (3/9)');
      await this.fillSamuraiHistory();
      await this.updateParameter('samurai', 1);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      Utils.logMessage('* Processing Berimond kingdoms (5/9)');
      await this.fillBerimondKingdomHistory();
      await this.updateParameter('berimond_kingdom', 1);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      Utils.logMessage('* Processing Bloodcrows (6/9)');
      await this.fillBloodcrowHistory();
      await this.updateParameter('bloodcrow', 1);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      Utils.logMessage('* Processing Nomads (7/9)');
      await this.fillNomadsHistory();
      await this.updateParameter('nomad', 1);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      Utils.logMessage('* Processing Might points (8/9)');
      await this.fillMightPointsHistory();
      await this.updateParameter('might', 1);
      await this.fillGloryHistory();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      Utils.logMessage('* Updating player might and loot current/total (9/9)');
      await this.updatePlayersMightAndLoot();
      Utils.logMessage('* Updating player aquamarine data');
      await this.fillPlayerAquamarineData();
      Utils.logMessage('* Updating server statistics');
      await this.updateServerStatistics();
      Utils.logMessage('* Updating inactive players');
      await this.updateInactivePlayers();
      const end = new Date();
      const redisClient = createClient({
        url: 'redis://redis-server:6379',
      });
      await redisClient.connect();
      await redisClient.incr(`fill-version:${this.resolveApiServerName()}`);
      await this.updateParameter('is_currently_updating', 0);
      await this.updateParameter('duration', Math.round((end.getTime() - start.getTime()) / 1000));
      Utils.logMessage('');
      Utils.logMessage('=====================================');
      Utils.logMessage('End of fill process');
      const durationSeconds = (end.getTime() - start.getTime()) / 1000;
      const durationMinutes = durationSeconds / 60;
      if (durationMinutes >= 1) {
        Utils.logMessage(
          'Processing time:',
          Math.floor(durationMinutes),
          'minute(s) and',
          Math.floor(durationSeconds % 60),
          'second(s)',
        );
      } else {
        Utils.logMessage('Processing time:', Math.floor(durationSeconds), 'second(s)');
      }
      Utils.logMessage('+ + + + + + + +');
      Utils.logMessage('Number of alliances created:', this.DB_UPDATES.alliancesCreated);
      Utils.logMessage('Number of players created:', this.DB_UPDATES.playersCreated);
      Utils.logMessage('Number of players whose alliance has been updated:', this.DB_UPDATES.playersAllianceUpdated);
      Utils.logMessage('Number of alliances updated:', this.DB_UPDATES.alliancesUpdated);
      Utils.logMessage('Number of critical errors:', this.DB_UPDATES.criticalErrors);
      Utils.logMessage('=====================================');
      Utils.logMessage('.');
    } catch (error) {
      Utils.logCritical('999', error, ' [CRITICAL] Unhandled error occurred while processing fills');
      this.DB_UPDATES.criticalErrors++;
    } finally {
      await this.releasePlayersWriteLock(playersWriteLock);
      const end = new Date();
      try {
        await this.logToClickHouse({
          server: this.server,
          startTime: new Date(start),
          endTime: new Date(end),
          alliancesCreated: this.DB_UPDATES.alliancesCreated,
          playersCreated: this.DB_UPDATES.playersCreated,
          playersAllianceUpdated: this.DB_UPDATES.playersAllianceUpdated,
          alliancesUpdated: this.DB_UPDATES.alliancesUpdated,
          criticalErrors: this.DB_UPDATES.criticalErrors,
          playerCount: Object.keys(this.playerLootAndMightPointHistoryList).length || 0,
          allianceCount: this.customPlayersAttributesList['alliances_count'] || 0,
        });
      } catch {}
      const criticalErrors = this.DB_UPDATES.criticalErrors;
      this.DB_UPDATES.alliancesCreated = 0;
      this.DB_UPDATES.playersCreated = 0;
      this.DB_UPDATES.playersAllianceUpdated = 0;
      this.DB_UPDATES.alliancesUpdated = 0;
      this.DB_UPDATES.criticalErrors = 0;
      this.playerLootAndMightPointHistoryList = {};
      this.customPlayersAttributesList = {};
      this.playerEventPointHistoryList = {};
      this.currentPlayers = [];
      await this.closePool();
      Utils.flushRunSummary(criticalErrors, this.server);
    }
    return true;
  }

  public async updateDungeonsList(): Promise<void> {
    const squares: { [key: string]: { AX1: number; AY1: number; AX2: number; AY2: number } } = {};
    const start = new Date();
    const pgPool = this.getPool();
    try {
      console.log('Connection to the database successful');
      await this.withDungeonLock('cooldown sweep', async () => {
        const { rows } = await pgPool.query(
          `
          SELECT kid, position_x, position_y, global_available_at
          FROM dungeons
          WHERE global_available_at <= NOW()
          `,
        );
        const totalRequests = rows.length;
        console.log('Total dungeons to check:', totalRequests);
        const dungeonsToUpdate: DungeonCooldownUpdate[] = [];
        const scanned = await this.scanDungeonCooldowns(rows, squares, totalRequests, dungeonsToUpdate);
        if (!scanned) return;

        await this.upsertParameter(this.DUNGEON_SCAN_PARAMETER, dungeonsToUpdate.length);
        await this.persistDungeonUpdates(pgPool, dungeonsToUpdate);
        await this.bumpScanVersion(`dungeon-version:${this.resolveApiServerName()}`);
      });
    } catch (error) {
      this.recordJobFailure('dungeon cooldown sweep', error, '430');
    } finally {
      await this.closePool();
      const end = new Date();
      const elapsedTime = end.getTime() - start.getTime();
      const elapsedTimeInSeconds = Math.floor(elapsedTime / 1000);
      const elapsedTimeInMinutes = Math.floor(elapsedTimeInSeconds / 60);
      console.log(
        'Time taken to retrieve dungeons:',
        elapsedTimeInSeconds,
        'seconds (',
        elapsedTimeInMinutes,
        'minutes)',
      );
      console.log('Dungeons list updated successfully');
      console.log('Squares count:', Object.keys(squares).length);
      await this.logToLoki({
        job: 'update-dungeons-list',
        level: this.DB_UPDATES.criticalErrors > 0 ? 'error' : 'info',
        data: {
          server: this.server,
          criticalErrors: this.DB_UPDATES.criticalErrors,
          durationMs: elapsedTime,
          squaresCount: Object.keys(squares).length,
          dungeonsUpdated: this.DB_UPDATES.playersCreated,
          ...this.jobFailure,
        },
      });
    }
  }

  /**
   * Scans the Storm Islands kingdom and refreshes the current state of every storm fort and
   * resource isle for this server
   *
   * @returns Whether the map was refreshed, so the worker can tell a blind server from a closed event
   */
  public async updateStormMap(): Promise<StormSweepHealth> {
    if (!this.isE4KServer) return this.sweepStormMap();
    // On E4K a sweep steps aside while a dungeon scan uses the same account
    return (await this.withMapScanLock(1, () => this.sweepStormMap())) ?? 'paused';
  }

  private async sweepStormMap(): Promise<StormSweepHealth> {
    const start = new Date();
    let scan: StormScanResult | null = null;
    let season: StormSeasonReport = { state: 'settled', ownIsle: null };
    try {
      const meta = await this.readStormMeta();
      season = await this.resolveStormSeason(meta);
      if (season.state === 'closed') return 'closed';
      if (season.state === 'unreachable') return 'blind';

      const wiped = season.state === 'entered' || season.state === 'rolled';
      scan = await this.scanStormMap(wiped ? this.STORM_TILE_HALF_SPAN : meta.scanRadius);
      console.log(
        `Storm scan done for ${this.server}: ${scan.forts.length} forts, ${scan.isles.length} isles, ` +
          `radius ${scan.radius}${scan.borderReached ? ' (border reached)' : ''}`,
      );

      await this.persistStormForts(scan.forts);
      await this.persistStormIsles(scan.isles);
      await this.finishStormScan(scan, meta.databaseNow);
      const answeredNothing = scan.failedTiles > 0 && scan.forts.length + scan.isles.length === 0;
      if (answeredNothing && meta.ownIsle) await this.forgetStormIsle();
      return answeredNothing ? 'blind' : 'refreshed';
    } catch (error) {
      this.recordJobFailure('storm map sweep', error, '420');
      throw error;
    } finally {
      const elapsedTime = Date.now() - start.getTime();
      await this.logToLoki({
        job: 'update-storm-map',
        level: this.stormRunLevel(season),
        data: {
          server: this.server,
          criticalErrors: this.DB_UPDATES.criticalErrors,
          durationMs: elapsedTime,
          seasonState: season.state,
          seasonRollover: season.state === 'entered' || season.state === 'rolled',
          ...(season.ownIsle
            ? {
                ownIsleObjectId: season.ownIsle.objectId,
                ownIsle: `${season.ownIsle.positionX}:${season.ownIsle.positionY}`,
              }
            : {}),
          ...(scan
            ? {
                forts: scan.forts.length,
                isles: scan.isles.length,
                occupiedIsles: scan.isles.filter((isle) => (isle.occupierId ?? 0) > 0).length,
                lockedForts: scan.forts.filter((fort) => !fort.isVisible).length,
                radius: scan.radius,
                borderReached: scan.borderReached,
                failedTiles: scan.failedTiles,
              }
            : {}),
          ...this.jobFailure,
        },
      });
    }
  }

  public getCorrespondigLtByOuterRealmsType(type: string): string | null {
    switch (type) {
      case 'collector':
        return HIGHSCORES_CONFIG.TEMP_SERVER_DAILY_COLLECTOR_POINTS as unknown as string;
      case 'might':
        return HIGHSCORES_CONFIG.TEMP_SERVER_DAILY_MIGHT_POINTS_BUILDINGS as unknown as string;
      case 'rankSwap':
        return HIGHSCORES_CONFIG.TEMP_SERVER_DAILY_RANK_SWAP as unknown as string;
      default:
        return null;
    }
  }

  public async startOuterRealmsDataFetch(
    game: OuterRealmsGame = 'ep',
  ): Promise<'collector' | 'might' | 'rankSwap' | null> {
    const universe = outerRealmsUniverse(game);
    const start = new Date();
    let LT: number | null = null;
    let scoringSystemType: 'collector' | 'might' | 'rankSwap' | null = null;
    let sweep: OuterRealmsSweep | null = null;
    let stored = false;
    try {
      Utils.logMessage('=====================================');
      Utils.logMessage(' Starting Outer Realms data fetch for', game);
      Utils.logMessage(' Current environment:', this.CURRENT_ENV);
      Utils.logMessage('=====================================');
      const redisClient = createClient({
        url: 'redis://redis-server:6379',
      });
      await redisClient.connect();
      const temporaryServerData = await redisClient.get(universe.temporaryServerIdKey);
      if (!temporaryServerData) {
        Utils.logMessage(' No temporary server setting found in Redis. Exiting temporary server LT check.');
        await GenericFetchAndSaveBackend.abortOuterRealmsFetch(redisClient, universe);
        throw new Error('No temporary server setting found in Redis');
      }

      const scoring = await this.resolveOuterRealmsScoring(temporaryServerData, redisClient);
      scoringSystemType = scoring.scoringSystemType;
      LT = scoring.LT;

      const initialResponse = await this.genericFetchData('hgh', { LT: Number(LT), LID: 1, SV: '1' });
      if (initialResponse.data.return_code == '0' && initialResponse.data.content?.L?.length > 0) {
        Utils.logMessage(` Active Outer Realms event found with last known LT=${LT}. Proceeding with data fetch.`);
      } else {
        Utils.logMessage(
          ` No active Outer Realms event found with last known LT=${LT}. Exiting temporary server LT check.`,
        );
        await GenericFetchAndSaveBackend.abortOuterRealmsFetch(redisClient, universe);
        throw new Error(`No active Outer Realms event found with last known LT=${LT}`);
      }
      if (!LT) {
        Utils.logMessage(' No active Outer Realms event found with any known LT code. Aborting data fetch.');
        await GenericFetchAndSaveBackend.abortOuterRealmsFetch(redisClient, universe);
        throw new Error('No active Outer Realms event found with known LT codes');
      }
      await redisClient.del(universe.fetchErrorKey);
      await redisClient.quit();

      sweep = await this.collectOuterRealmsEntries(LT, initialResponse);
      Utils.logMessage(' Total unique player entries fetched:', sweep.entries.size);
      if (GenericFetchAndSaveBackend.isOuterRealmsSweepComplete(sweep)) {
        await this.storeOuterRealmsEntries(sweep.entries, game);
        stored = true;
      } else {
        Utils.logWarning(
          ` Outer Realms sweep read ${sweep.entries.size} of ${sweep.announced} announced entries. Nothing stored, the previous reading stays current.`,
        );
      }
    } catch (error) {
      this.recordJobFailure('outer realms data fetch', error, '450');
    } finally {
      const end = new Date();
      const duration = end.getTime() - start.getTime();
      const durationInSeconds = Math.floor(duration / 1000);
      Utils.logMessage('Duration of Outer Realms data fetch:', durationInSeconds + ' seconds');
      for (let i = 0; i < 9; i++) {
        Utils.logMessage('.');
      }
      Utils.flushRunSummary(this.DB_UPDATES.criticalErrors, 'LIVE_OUTER_REALMS');
      await this.logToLoki({
        job: 'outer-realms-data-fetch',
        level: this.DB_UPDATES.criticalErrors > 0 ? 'error' : 'info',
        data: {
          server: this.server,
          game,
          criticalErrors: this.DB_UPDATES.criticalErrors,
          playersCreated: this.DB_UPDATES.playersCreated,
          playersCollected: sweep?.entries.size ?? 0,
          playersAnnounced: sweep?.announced ?? 0,
          rankingShifts: sweep?.rankingShifts ?? 0,
          stored,
          LT,
          durationMs: duration,
          ...this.jobFailure,
        },
      });
    }
    return scoringSystemType || null;
  }

  public async sendDiscordNotification(messageBody: DiscordApiMessageBody): Promise<void> {
    if (!this.DISCORD_OR_API_URL) {
      console.error('Missing Discord API URL or Channel ID environment variables');
      throw new Error('Missing Discord API URL or Channel ID environment variables');
    }
    void scheduleDiscordPost(this.DISCORD_OR_API_URL, messageBody, 'Event ranking');
  }

  public getDiscordApiMessageBody(
    eventType: 'Beyond the Horizon' | 'Outer Realms',
    playersAdded: number,
    eventNum: number,
    players: {
      server: string;
      level: number;
      legendaryLevel: number;
      point: number;
      rank: number;
      realPlayerId: number;
      playerName: string;
      allianceName: string;
    }[],
    playerIdCodes: Map<string, string> = new Map(),
  ): DiscordApiMessageBody {
    const channelId = outerRealmsUniverse(this.eventGame).resultsChannelId();
    if (!channelId) {
      console.error('Missing Discord Channel ID environment variable');
      throw new Error('Missing Discord Channel ID environment variable');
    }
    const eventSlug = eventType.toLowerCase().replace(/\s/g, '-');
    const eventCode = encodeEventLinkCode(this.eventGame, eventNum);
    const eventUrl = fromDiscord(`${this.SITE_URL}/events/${eventSlug}/${eventCode}`);
    const ranking = players
      .slice(0, 10)
      .map(
        (p, index) =>
          `**${index + 1}. ${Utils.medalForRank(index)}${this.discordPlayerName(p, playerIdCodes)} ${this.transformServerNameToEmoji(p.server)}** (Level: ${p.legendaryLevel ? p.level + '/' + p.legendaryLevel : p.level}, Alliance: _${this.formatValueForDiscord(p.allianceName) || '-'}_)`,
      )
      .join('\n');
    return {
      channelId,
      embeds: [
        {
          title: `${eventType} Leaderboard Update`,
          url: eventUrl,
          color: 11027200,
          description: `:trophy: The final ranking for '${eventType}' event is available!\n\n**Top 10 Players:**\n${ranking}`,
          fields: [
            {
              name: 'Full ranking',
              value: `:arrow_right: ${maskedLink('See the full ranking', eventUrl)}`,
              inline: false,
            },
          ],
          thumbnail: {
            url: this.EVENT_THUMBNAILS[eventType],
          },
          image: {
            url: `${this.GGE_TRACKER_API_URL}/assets/og/event/${eventSlug}/${eventCode}.jpg`,
          },
          footer: {
            text: 'gge-tracker.com - ' + playersAdded + ' players',
          },
          timestamp: new Date().toISOString(),
        },
      ],
    };
  }

  public async insertWheelOfUnimaginableAffluenceData(retry = 0): Promise<void> {
    const LT = 72;
    const LID = 1;
    const start = new Date();
    let eventActive = false;
    let entriesStored = 0;
    let entriesAnnounced = 0;
    let delegatedToRetry = false;
    Utils.logMessage('Start fetching Wheel of Unimaginable Affluence data with LT =', LT);
    try {
      const response = await this.genericFetchData('hgh', { LT, LID, SV: '1' });
      if (response.data.return_code == '0' && response.data.content?.L?.length > 0) {
        eventActive = true;
        Utils.logMessage('Wheel of Unimaginable Affluence event is active. Start fetching data...');
        const entriesPerPage = response.data.content.L.length;
        const totalEntries = response.data.content.LR || 0;
        entriesAnnounced = Number(totalEntries) || 0;
        const wheelData = await this.fetchWheelEntries(LT, LID, entriesPerPage, totalEntries);
        entriesStored = wheelData.length;
        const now = new Date();
        Utils.logMessage(
          'Finished fetching Wheel of Unimaginable Affluence data. Total entries:',
          wheelData.length,
          ', at time:',
          now.toISOString(),
        );
        await this.storeWheelEntries(wheelData);
      } else {
        Utils.logMessage('Wheel of Unimaginable Affluence event is not active. No data to fetch.');
      }
    } catch (error) {
      if (retry < 3) {
        Utils.logMessage(`Error fetching Wheel of Unimaginable Affluence data. Retrying... (Attempt ${retry + 1}/3)`);
        await new Promise((resolve) => setTimeout(resolve, 5000));
        delegatedToRetry = true;
        await this.insertWheelOfUnimaginableAffluenceData(retry + 1);
        return;
      }
      this.recordJobFailure('wheel of affluence collection', error, '440');
    } finally {
      Utils.logMessage('Finished processing Wheel of Unimaginable Affluence data.');
      if (this.DB_UPDATES.criticalErrors > 0) {
        Utils.logMessage(
          'Number of critical errors during Wheel of Unimaginable Affluence data fetch:',
          this.DB_UPDATES.criticalErrors,
        );
      }
      if (delegatedToRetry) return;
      Utils.flushRunSummary(this.DB_UPDATES.criticalErrors, this.server);
      await this.logToLoki({
        job: 'wheel-of-affluence',
        level: this.DB_UPDATES.criticalErrors > 0 ? 'error' : 'info',
        data: {
          server: this.server,
          criticalErrors: this.DB_UPDATES.criticalErrors,
          durationMs: Date.now() - start.getTime(),
          eventActive,
          entriesStored,
          entriesAnnounced,
          ...this.jobFailure,
        },
      });
    }
  }

  private async recordGrandTournamentDivisionRound(game: GameUniverse, eventId: number): Promise<number | null> {
    try {
      const sighting = await this.readDivisionRound('grand-tournament', game, eventId);
      if (!sighting) return null;
      await this.pgSqlQuery(
        `INSERT INTO grand_tournament_division_rounds (game, event_id, division_round_id, server, seen_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (game, event_id)
         DO UPDATE SET division_round_id = EXCLUDED.division_round_id, server = EXCLUDED.server, seen_at = NOW()`,
        [game, eventId, sighting.divisionRoundId, sighting.server],
      );
      return sighting.divisionRoundId;
    } catch (error) {
      Utils.logMessage(' [WARN] Grand Tournament division round not recorded:', (error as Error)?.message ?? error);
      return null;
    }
  }

  private async recordRiftRaidDivisionRound(game: GameUniverse, eventId: number): Promise<number | null> {
    try {
      const sighting = await this.readDivisionRound('rift-raid', game, eventId);
      if (!sighting) return null;
      await this.insertRowsClickHouse(
        'rift_raid_division_rounds',
        [
          {
            game,
            event_id: eventId,
            division_round_id: sighting.divisionRoundId,
            server: sighting.server,
            seen_at: format(new Date(), 'yyyy-MM-dd HH:mm:ss'),
          },
        ],
        { maxAttempts: 1 },
      );
      return sighting.divisionRoundId;
    } catch (error) {
      Utils.logMessage(' [WARN] Rift Raid division round not recorded:', (error as Error)?.message ?? error);
      return null;
    }
  }

  private async readDivisionRound(
    tournament: DivisionRoundTournament,
    game: GameUniverse,
    eventId: number,
  ): Promise<DivisionRoundSighting | null> {
    const sighting = await findDivisionRound(game, DIVISION_ROUND_EVENT_IDS[tournament], readScrapingServers(), (url) =>
      axios.get(url),
    );
    if (!sighting) {
      Utils.logMessage(' [WARN] No account was sent the', tournament, 'division round');
      return null;
    }
    Utils.logMessage(tournament, 'division round:', sighting.divisionRoundId, 'seen by', sighting.server);
    await this.reportUnknownDivisionRound(tournament, game, eventId, sighting);
    return sighting;
  }

  private async reportUnknownDivisionRound(
    tournament: DivisionRoundTournament,
    game: GameUniverse,
    eventId: number,
    sighting: DivisionRoundSighting,
  ): Promise<void> {
    const redisClient = createClient({ url: 'redis://redis-server:6379' });
    await redisClient.connect();
    try {
      const known = isKnownDivisionRound(
        await redisClient.get(KNOWN_DIVISION_ROUNDS_KEY),
        game,
        sighting.divisionRoundId,
      );
      if (known !== false) return;
      Utils.logRecord(
        'warn',
        {
          event: 'division_round_unknown',
          tournament,
          game,
          eventId,
          divisionRoundId: sighting.divisionRoundId,
          server: sighting.server,
        },
        `${tournament} division round ${sighting.divisionRoundId} is not in the ${game} divisionRounds`,
      );
    } finally {
      await redisClient.quit();
    }
  }

  private async resolveGrandTournamentEventId(game: GameUniverse): Promise<ResolvedEvent> {
    const getLastEventQuery = `
        SELECT event_id, created_at
        FROM grand_tournament
        WHERE game = $1
        ORDER BY created_at DESC
        LIMIT 1;
      `;
    const result = await this.pgSqlQuery(getLastEventQuery, [game]);
    const lastEvent = result.rows[0];
    if (!lastEvent) return { eventId: 1, opened: false };

    const lastDate = new Date(lastEvent.created_at);
    const now = new Date();
    const diffHours = (now.getTime() - lastDate.getTime()) / (1000 * 60 * 60);
    const opened = diffHours > 24;
    return { eventId: opened ? lastEvent.event_id + 1 : lastEvent.event_id, opened };
  }

  private async collectGrandTournamentDivision(
    lc: number,
    snapshot: GrandTournamentSnapshot,
    alliances: { [key: string]: any },
  ): Promise<{ subdivisions: number; answeredEmpty: boolean }> {
    const key = 'llsp';
    const lt = 84;
    let answeredEmpty = false;
    const maxResult = 1000;
    let subdivisionId = 1;
    let hasMore = true;
    let subDivisionCount = 0;
    while (hasMore && subdivisionId <= 9999) {
      try {
        const url: string = encodeURI(
          this.BASE_API_URL + key + `/"LT":${lt},"LID":${lc},"M":${maxResult},"R":1,"SDI":${subdivisionId}`,
        );
        const response = await this.fetchGrandTournamentSubdivision(url);
        const data = response?.data;
        if (data.content?.L) {
          this.collectSubdivisionAlliances(data.content.L || [], { ...snapshot, lc, subdivisionId, alliances });
        } else {
          answeredEmpty = subdivisionId === 1 && data.content !== undefined && data.error === undefined;
          hasMore = false;
        }
        subdivisionId++;
        subDivisionCount++;
      } catch (error) {
        console.error('=====================================');
        console.error('[Error] ', error);
        console.error('=====================================');
        hasMore = false;
      }
    }
    return { subdivisions: subDivisionCount, answeredEmpty };
  }

  private async fetchGrandTournamentSubdivision(url: string): Promise<AxiosResponse<any> | undefined> {
    let response: AxiosResponse<any> | undefined;
    let tryCount = 0;
    while (tryCount < 3) {
      try {
        response = await axios.get(url);
        if (response?.data.content?.L) {
          break;
        } else {
          tryCount++;
        }
      } catch {
        tryCount++;
        Utils.logMessage('   Error fetching URL:', url);
        Utils.logMessage('   Retry count:', tryCount);
        if (tryCount === 3) {
          Utils.logMessage('   Max retries reached. Giving up.');
        }
      }
    }
    return response;
  }

  private collectSubdivisionAlliances(
    results: any[],
    context: GrandTournamentSnapshot & {
      lc: number;
      subdivisionId: number;
      alliances: { [key: string]: any };
    },
  ): void {
    const { game, lc, subdivisionId, currentEventId, dateStr, alliances } = context;
    for (const result of results) {
      const SIelements = String(result.SI).trim().split('-');
      const allianceId = Number.parseInt(String(SIelements.at(-1)));
      const token = String(allianceId) + '_' + String(result.I);
      if (allianceId && !alliances[token]) {
        alliances[token] = {
          game,
          server_id: Number.parseInt(String(result.I)),
          alliance_name: String(result.A),
          subdivision_id: subdivisionId,
          division_id: lc,
          alliance_id: allianceId,
          rank: Number.parseInt(String(result.R)),
          created_at: dateStr,
          score: Number.parseInt(String(result.S)),
          event_id: currentEventId,
        };
      }
    }
  }

  private async recordGrandTournamentHours(game: GameUniverse): Promise<void> {
    const { rows } = await this.pgSqlQuery(
      `SELECT to_char(max(hour), 'YYYY-MM-DD HH24:MI:SS') AS hour FROM grand_tournament_hours WHERE game = $1`,
      [game],
    );
    await this.pgSqlQuery(
      `INSERT INTO grand_tournament_hours (game, event_id, hour)
        SELECT DISTINCT game, event_id, date_trunc('hour', created_at)
        FROM grand_tournament WHERE game = $1 AND created_at >= $2::timestamp
        ON CONFLICT DO NOTHING`,
      [game, rows[0]?.hour ?? '-infinity'],
    );
  }

  private async insertGrandTournamentRows(insertValues: any[]): Promise<void> {
    const tableName = 'grand_tournament';
    const batchSize = 50;
    const requiredKeys = [
      'game',
      'server_id',
      'alliance_name',
      'subdivision_id',
      'division_id',
      'alliance_id',
      'created_at',
      'rank',
      'score',
      'event_id',
    ] as const;
    for (let i = 0; i < insertValues.length; i += batchSize) {
      const batch = insertValues.slice(i, i + batchSize);
      const values: any[] = [];
      const placeholders = batch
        .map((row, rowIndex) => {
          for (const key of requiredKeys) {
            if (!(key in row) || row[key] === undefined || row[key] === null) {
              throw new Error(`Missing or invalid property '${key}' in row: ${JSON.stringify(row)}`);
            }
          }
          const rowValues = requiredKeys.map((k) => row[k]);
          const baseIndex = rowIndex * requiredKeys.length;
          values.push(...rowValues);
          const params = Array.from({ length: requiredKeys.length }, (_, j) => `$${baseIndex + j + 1}`);
          return `(${params.join(', ')})`;
        })
        .join(', ');
      const queryText = `
            INSERT INTO ${tableName}
            (${requiredKeys.join(', ')})
            VALUES ${placeholders};
          `;
      try {
        await this.pgSqlQuery(queryText, values);
      } catch (error) {
        Utils.logCritical('', error, 'Error executing query:');
        Utils.logMessage('Query text:', queryText);
        Utils.logMessage('Values:', values);
        this.DB_UPDATES.criticalErrors++;
      }
    }
  }

  private async readLastLeagueDay(server: string): Promise<StoredLeagueDay | null> {
    const rows = await this.selectRowsClickHouse<StoredLeagueDay>(
      `SELECT season_id, toString(day) AS day, ranked_players, top_signature FROM kingdoms_league_days
        WHERE server = '${server}' ORDER BY day DESC LIMIT 1`,
    );
    return rows.at(0) ?? null;
  }

  /**
   * Seasons reset on the same day everywhere, so a server collected for the first time takes the number of the others
   */
  private async readRunningLeagueSeason(): Promise<number> {
    const rows = await this.selectRowsClickHouse<{ season_id: number }>(
      `SELECT season_id FROM kingdoms_league_days ORDER BY day DESC, season_id DESC LIMIT 1`,
    );
    return Number(rows.at(0)?.season_id ?? 1);
  }

  private async collectKingdomsLeague(
    clock: LeagueClock,
    previous: StoredLeagueDay | null,
    report: KingdomsLeagueReport,
  ): Promise<KingdomsLeagueOutcome> {
    const firstPage = await this.fetchLeaguePage(KINGDOMS_LEAGUE_PLAYER_LT, 1);
    const leaders = this.parseLeagueEntries(firstPage.entries, parsePlayerEntry);
    const head = headOf(firstPage.total, leaders);
    report.rankedPlayers = firstPage.total;
    const runningSeasonId = previous ? undefined : await this.readRunningLeagueSeason();
    const decision = decideLeagueDay(previous, head, runningSeasonId);
    if (decision.kind !== 'collect') return decision.kind;
    report.seasonId = decision.seasonId;
    report.newSeason = decision.newSeason;

    const players = await this.readLeagueRanking(KINGDOMS_LEAGUE_PLAYER_LT, firstPage, parsePlayerEntry);
    const firstAlliancePage = await this.fetchLeaguePage(KINGDOMS_LEAGUE_ALLIANCE_LT, 1);
    report.rankedAlliances = firstAlliancePage.total;
    const alliances = await this.readLeagueRanking(KINGDOMS_LEAGUE_ALLIANCE_LT, firstAlliancePage, parseAllianceEntry);
    report.missingRanks = firstPage.total - players.length + (firstAlliancePage.total - alliances.length);
    report.scoreMismatches = players.filter((player) => !hasPackedScore(player)).length;

    await this.storeKingdomsLeagueDay(report.server, clock.day, decision.seasonId, {
      players,
      alliances,
      head,
      rankedAlliances: firstAlliancePage.total,
    });
    report.playersStored = players.length;
    report.alliancesStored = alliances.length;
    return 'collected';
  }

  private async storeKingdomsLeagueDay(
    server: string,
    day: string,
    seasonId: number,
    snapshot: { players: LeaguePlayer[]; alliances: LeagueAlliance[]; head: LeagueHead; rankedAlliances: number },
  ): Promise<void> {
    const collectedAt = format(new Date(), 'yyyy-MM-dd HH:mm:ss');
    const key = { server, season_id: seasonId, day };
    await this.insertRowsClickHouse(
      'kingdoms_league_players',
      snapshot.players.map((player) => ({
        ...key,
        rank: player.rank,
        player_id: player.playerId,
        player_name: player.playerName,
        alliance_id: player.allianceId,
        alliance_name: player.allianceName,
        title: player.title,
        gold: player.gold,
        silver: player.silver,
        bronze: player.bronze,
        collected_at: collectedAt,
      })),
    );
    await this.insertRowsClickHouse(
      'kingdoms_league_alliances',
      snapshot.alliances.map((alliance) => ({
        ...key,
        rank: alliance.rank,
        alliance_id: alliance.allianceId,
        alliance_name: alliance.allianceName,
        gold: alliance.gold,
        silver: alliance.silver,
        bronze: alliance.bronze,
        collected_at: collectedAt,
      })),
    );
    await this.insertRowsClickHouse('kingdoms_league_days', [
      {
        ...key,
        ranked_players: snapshot.head.rankedPlayers,
        ranked_alliances: snapshot.rankedAlliances,
        top_gold: snapshot.head.topGold,
        top_signature: snapshot.head.signature,
        collected_at: collectedAt,
      },
    ]);
    await this.bumpScanVersion(KINGDOMS_LEAGUE_VERSION_KEY + server);
  }

  private async readLeagueRanking<T extends { rank: number }>(
    lt: number,
    firstPage: LeaguePage,
    parse: (entry: unknown) => T | null,
  ): Promise<T[]> {
    const byRank = new Map<number, T>();
    const values = pageValues(firstPage.total, firstPage.entries.length);
    for (const [index, value] of values.entries()) {
      const page = await this.fetchLeaguePage(lt, value);
      for (const row of this.parseLeagueEntries(page.entries, parse)) byRank.set(row.rank, row);
      if ((index + 1) % this.KINGDOMS_LEAGUE_PAUSE_EVERY_PAGES === 0) await this.sleep(150);
    }
    return [...byRank.values()].sort((a, b) => a.rank - b.rank);
  }

  private parseLeagueEntries<T>(entries: unknown[], parse: (entry: unknown) => T | null): T[] {
    return entries.map((entry) => parse(entry)).filter((row): row is T => row !== null);
  }

  private async fetchLeaguePage(lt: number, value: number): Promise<LeaguePage> {
    for (let attempt = 1; attempt <= this.KINGDOMS_LEAGUE_FETCH_ATTEMPTS; attempt++) {
      this.kingdomsLeagueRequests++;
      const page = await this.readLeaguePage(lt, value);
      if (page) return page;
      if (attempt < this.KINGDOMS_LEAGUE_FETCH_ATTEMPTS) await this.sleep(this.KINGDOMS_LEAGUE_RETRY_DELAY_MS);
    }
    throw new Error(`hgh LT ${lt} SV ${value} did not answer after ${this.KINGDOMS_LEAGUE_FETCH_ATTEMPTS} attempts`);
  }

  private async readLeaguePage(lt: number, value: number): Promise<LeaguePage | null> {
    try {
      const response = await this.genericFetchData('hgh', { LT: lt, SV: String(value) });
      if (String(response.data?.return_code) !== '0') return null;
      const content = response.data?.content ?? {};
      const entries = Array.isArray(content.L) ? content.L : [];
      return { total: Math.max(Number(content.LR) || 0, 0), entries };
    } catch {
      return null;
    }
  }

  private riftRaidLastEventQuery(game: GameUniverse): string {
    return `SELECT event_id, toUnixTimestamp(max(hour)) AS last_seen, toString(max(hour)) AS last_hour FROM rift_raid_hours
       WHERE game = '${game}' GROUP BY event_id ORDER BY last_seen DESC LIMIT 1`;
  }

  private riftRaidSpan(row: RiftRaidHoursRow): TournamentEventSpan {
    return {
      eventId: Number(row.event_id),
      lastHour: this.localHour(row.last_hour),
    };
  }

  // The stored hour is the local wall-clock text format() wrote, so it is read back the same way.
  private localHour(text: string | undefined): Date {
    return new Date(String(text ?? '').replace(' ', 'T'));
  }

  private hourOf(date: Date): Date {
    const hour = new Date(date.getTime());
    hour.setMinutes(0, 0, 0);
    return hour;
  }

  private async readTournamentLastEvent(kind: TournamentKind, game: GameUniverse): Promise<TournamentEventSpan | null> {
    if (kind === 'rift-raid') {
      const rows = await this.selectRowsClickHouse<RiftRaidHoursRow>(this.riftRaidLastEventQuery(game));
      return rows.length > 0 ? this.riftRaidSpan(rows[0]) : null;
    }
    const result = await this.pgSqlQuery(
      `SELECT event_id, max(hour) AS last_hour
       FROM grand_tournament_hours WHERE game = $1 GROUP BY event_id ORDER BY max(hour) DESC LIMIT 1`,
      [game],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      eventId: Number(row.event_id),
      lastHour: new Date(row.last_hour),
    };
  }

  private async alertTournamentStart(
    kind: TournamentKind,
    game: GameUniverse,
    run: { eventId: number; opened: boolean },
  ): Promise<void> {
    if (run.opened) await announceTournamentStart(kind, game);
  }

  private async alertTournamentEnd(
    kind: TournamentKind,
    game: GameUniverse,
    run: { hour: Date; answeredEmpty: boolean },
  ): Promise<void> {
    if (!resultsChannel(game)) return;
    try {
      const last = await this.readTournamentLastEvent(kind, game);
      if (!last || !endedJustNow(last, run.hour)) return;
      if (!run.answeredEmpty && !(await this.gameStillAnswers())) {
        Utils.logWarning(`The game answers nothing, the ${kind} results (${game}) are not posted`);
        return;
      }
      const rows = await this.readTournamentStandings(kind, game, last.eventId);
      if (rows.length > 0) await announceTournamentResults(this.toTournamentResults(kind, game, last.eventId, rows));
    } catch (error) {
      Utils.logWarning(`Unable to post the ${kind} results`, error);
    }
  }

  private async gameStillAnswers(): Promise<boolean> {
    const might = await this.fetchDataAndReturn(Number(HIGHSCORES_CONFIG.PLAYER_MIGHT_POINTS), 1, 1);
    return Array.isArray(might?.content?.L) && might.content.L.length > 0;
  }

  private async readTournamentStandings(
    kind: TournamentKind,
    game: GameUniverse,
    eventId: number,
  ): Promise<StandingRow[]> {
    if (kind === 'rift-raid') {
      return this.selectRowsClickHouse<StandingRow>(
        `SELECT division_id, alliance_name, server_id, score, toString(created_at) AS read_at FROM rift_raid_ranking
         WHERE game = '${game}' AND event_id = ${eventId} AND created_at = (
           SELECT max(created_at) FROM rift_raid_ranking WHERE game = '${game}' AND event_id = ${eventId})
         ORDER BY score DESC LIMIT 3 BY division_id
         SETTINGS query_plan_optimize_lazy_materialization = 0`,
      );
    }
    const result = await this.pgSqlQuery(
      `SELECT division_id, alliance_name, server_id, score, created_at AS read_at FROM (
         SELECT division_id, alliance_name, server_id, score, created_at,
           ROW_NUMBER() OVER (PARTITION BY division_id ORDER BY score DESC) AS place
         FROM grand_tournament WHERE game = $1 AND event_id = $2 AND created_at = (
           SELECT max(created_at) FROM grand_tournament WHERE game = $1 AND event_id = $2)
       ) ranked WHERE place <= 3`,
      [game, eventId],
    );
    return result.rows;
  }

  private toTournamentResults(
    kind: TournamentKind,
    game: GameUniverse,
    eventId: number,
    rows: StandingRow[],
  ): TournamentResults {
    const names = this.readUniverseNames(game);
    const standings: TournamentStanding[] = rows.map((row) => ({
      divisionId: Number(row.division_id),
      allianceName: String(row.alliance_name),
      server: names.get(Number(row.server_id)) ?? null,
      score: Number(row.score),
    }));
    const readAt = typeof rows[0].read_at === 'string' ? this.localHour(rows[0].read_at) : new Date(rows[0].read_at);
    return { kind, game, eventId, readAt, standings };
  }

  private readUniverseNames(game: GameUniverse): Map<number, string> {
    try {
      return readUniverseServerNames(game);
    } catch (error) {
      Utils.logMessage(' [WARN] Servers file unreadable, the results will carry no server names:', error);
      return new Map();
    }
  }

  private async resolveRiftRaidEventId(game: GameUniverse): Promise<ResolvedEvent> {
    const rows = await this.selectRowsClickHouse<RiftRaidHoursRow>(this.riftRaidLastEventQuery(game));
    const lastEvent = rows.at(0);
    if (!lastEvent) return { eventId: 1, opened: false };
    const elapsedHours = (Date.now() - Number(lastEvent.last_seen) * 1000) / (1000 * 60 * 60);
    const eventId = Number(lastEvent.event_id);
    const opened = elapsedHours > this.RIFT_RAID_NEW_EVENT_AFTER_HOURS;
    return { eventId: opened ? eventId + 1 : eventId, opened };
  }

  private async collectRiftRaidDivision(
    divisionId: number,
    snapshot: RiftRaidSnapshot,
    alliances: Map<string, RiftRaidRow>,
    report: RiftRaidReport,
  ): Promise<number> {
    let subdivisions = 0;
    for (let subdivisionId = 1; subdivisionId <= this.RIFT_RAID_MAX_SUBDIVISIONS; subdivisionId++) {
      const read = await this.collectRiftRaidSubdivision(divisionId, subdivisionId, {
        ...snapshot,
        alliances,
      });
      if (!read) {
        report.unreadableDivisions++;
        break;
      }
      if (!read.found) break;
      subdivisions++;
      report.subdivisions++;
      const missing = Math.max(read.total - read.collected, 0);
      if (missing > 0) {
        report.partialSubdivisions++;
        report.missingEntries += missing;
      }
    }
    return subdivisions;
  }

  private async collectRiftRaidSubdivision(
    divisionId: number,
    subdivisionId: number,
    context: RiftRaidSnapshot & { alliances: Map<string, RiftRaidRow> },
  ): Promise<{ found: boolean; collected: number; total: number } | null> {
    const ranksRead = new Set<number>();
    let pageSize = this.RIFT_RAID_PAGE_SIZE;
    let total = 0;
    let startRank = 1;
    for (let page = 0; page < this.RIFT_RAID_MAX_PAGES; page++) {
      const answer = await this.fetchRiftRaidPage(divisionId, subdivisionId, page === 0 ? null : startRank, pageSize);
      if (!answer) return page === 0 ? null : { found: true, collected: ranksRead.size, total };
      if (answer.entries.length === 0) return { found: page > 0, collected: ranksRead.size, total };
      pageSize = answer.pageSize;
      total = answer.total || total;
      this.collectRiftRaidEntries(answer.entries, { divisionId, subdivisionId, ...context });
      const ranks = answer.entries.map((entry) => Number(entry.R));
      for (const rank of ranks) ranksRead.add(rank);
      const lastRank = Math.max(...ranks);
      if (lastRank >= total) break;
      startRank = lastRank + 1;
    }
    return { found: true, collected: ranksRead.size, total };
  }

  private async fetchRiftRaidPage(
    divisionId: number,
    subdivisionId: number,
    startRank: number | null,
    pageSize: number,
  ): Promise<{ entries: any[]; total: number; pageSize: number } | null> {
    let size = pageSize;
    for (let attempt = 1; attempt <= this.RIFT_RAID_FETCH_ATTEMPTS; attempt++) {
      const answer = await this.readRiftRaidPage(divisionId, subdivisionId, startRank, size);
      if (answer) return { ...answer, pageSize: size };
      const page = `${divisionId}-${subdivisionId}@${startRank ?? 1}`;
      Utils.logMessage('   Unreadable Rift Raid page', page, 'of', size, '- attempt', attempt);
      size = Math.max(Math.floor(size / this.RIFT_RAID_PAGE_SHRINK_FACTOR), this.RIFT_RAID_MIN_PAGE_SIZE);
      if (attempt < this.RIFT_RAID_FETCH_ATTEMPTS) await this.sleep(this.RIFT_RAID_RETRY_DELAY_MS);
    }
    return null;
  }

  private async readRiftRaidPage(
    divisionId: number,
    subdivisionId: number,
    startRank: number | null,
    pageSize: number,
  ): Promise<{ entries: any[]; total: number } | null> {
    try {
      const response = await this.genericFetchData('llsp', {
        LT: this.RIFT_RAID_LT,
        LID: divisionId,
        M: pageSize,
        ...(startRank === null ? {} : { R: startRank }),
        SDI: subdivisionId,
      });
      const content = response.data?.content;
      const entries = content?.L;
      return Array.isArray(entries) ? { entries, total: Number(content.T) || 0 } : null;
    } catch {
      return null;
    }
  }

  private collectRiftRaidEntries(
    entries: any[],
    context: RiftRaidSnapshot & { divisionId: number; subdivisionId: number; alliances: Map<string, RiftRaidRow> },
  ): void {
    const { divisionId, subdivisionId, game, eventId, createdAt, alliances } = context;
    for (const entry of entries) {
      const allianceId = Number.parseInt(String(entry.SI).trim().split('-').at(-1) ?? '');
      const serverId = Number.parseInt(String(entry.I));
      const token = `${serverId}_${allianceId}`;
      if (!allianceId || alliances.has(token)) continue;
      alliances.set(token, {
        game,
        event_id: eventId,
        created_at: createdAt,
        division_id: divisionId,
        subdivision_id: subdivisionId,
        rank: Number.parseInt(String(entry.R)),
        server_id: serverId,
        alliance_id: allianceId,
        alliance_name: String(entry.A),
        score: Number.parseInt(String(entry.S)),
      });
    }
  }

  private async planDungeonScans(zone: number): Promise<DungeonScanPlan[]> {
    const castlesByKid = await this.collectRealmCastlesByKid();
    return this.DUNGEON_INIT_KIDS.map((kid) => ({
      kid,
      castles: castlesByKid.get(kid) ?? [],
    }))
      .filter(({ castles }) => castles.length > 0)
      .map(({ kid, castles }) => buildDungeonScanPlan(kid, castles, zone));
  }

  private async scanDungeonKingdoms(plans: DungeonScanPlan[], auto: boolean): Promise<Map<number, DungeonMap[]>> {
    const dungeonsByKid = new Map<number, DungeonMap[]>();
    for (const [index, plan] of plans.entries()) {
      if (index === 0) {
        console.log(describeWholeScan(plans));
      } else {
        console.log(`Waiting ${formatDuration(KINGDOM_COOLDOWN_MS)} before world ${plan.kid}...`);
        await this.sleep(KINGDOM_COOLDOWN_MS);
      }
      console.log(describeKingdomScan(plan));
      const isConfirmed = (auto && index > 0) || (await this.askConfirmation('Do you want to proceed? (yes/no) '));
      if (!isConfirmed) {
        Utils.logMessage(`Stopped by the operator before world ${plan.kid}. Scanned worlds: ${dungeonsByKid.size}.`);
        break;
      }
      dungeonsByKid.set(plan.kid, await this.scanDungeonKingdom(plan));
    }
    return dungeonsByKid;
  }

  private async scanDungeonKingdom(plan: DungeonScanPlan): Promise<DungeonMap[]> {
    const dungeons: DungeonMap[] = [];
    const start = Date.now();
    for (const [index, tile] of plan.tiles.entries()) {
      const sentAt = Date.now();
      dungeons.push(...(await this.fetchDungeonInitTile(plan, tile)));
      GenericFetchAndSaveBackend.renderScanProgress(index + 1, plan.tiles.length);
      await this.sleep(Math.max(0, tile.intervalMs - (Date.now() - sentAt)));
    }
    console.log(`\nWorld ${plan.kid}: ${dungeons.length} dungeons found in ${formatDuration(Date.now() - start)}`);
    return dungeons;
  }

  private async fetchDungeonInitTile(plan: DungeonScanPlan, { x, y }: DungeonScanTile): Promise<DungeonMap[]> {
    const step = plan.zone - 1;
    const answer = await this.readDungeonSquare(plan.kid, { AX1: x, AY1: y, AX2: x + step, AY2: y + step });
    if (!answer.silentQuarter) return answer.dungeons;
    const { AX1, AY1, AX2, AY2 } = answer.silentQuarter;
    throw new Error(
      `world ${plan.kid}, tile ${x}:${y} was refused or never answered, nor was its quarter ${AX1}:${AY1} to ${AX2}:${AY2}`,
    );
  }

  private async readDungeonSquare(kid: number, square: MapArea): Promise<DungeonSquareAnswer> {
    const whole = await this.fetchDungeonArea(kid, square);
    if (whole) return { dungeons: whole, silentQuarter: null };

    // Asking the same square again mostly fails again, a quarter of it is a smaller answer
    const dungeons: DungeonMap[] = [];
    for (const quarter of this.splitMapArea(square)) {
      await this.sleep(this.dungeonQuarterPause());
      let part = await this.fetchDungeonArea(kid, quarter);
      if (!part) {
        await this.sleep(this.dungeonQuarterPause());
        part = await this.fetchDungeonArea(kid, quarter);
      }
      if (!part) return { dungeons: [], silentQuarter: quarter };
      dungeons.push(...part);
    }
    return { dungeons, silentQuarter: null };
  }

  private async fetchDungeonArea(kid: number, area: MapArea): Promise<DungeonMap[] | null> {
    const json = `"KID":${kid},"AX1":${area.AX1},"AY1":${area.AY1},"AX2":${area.AX2},"AY2":${area.AY2}`;
    const { data } = await axios.get(encodeURI(this.BASE_API_URL + 'gaa/' + json));
    const objects = data?.content?.AI;
    const isOwnAnswer = Array.isArray(objects) && !this.holdsObjectOutside(objects, area);
    if (data?.['return_code'] != '0' || !isOwnAnswer) return null;
    const dungeons: DungeonMap[] = [];
    GenericFetchAndSaveBackend.appendDungeons(data, dungeons);
    return dungeons;
  }

  private async storeDungeonKingdoms(
    dungeonsByKid: Map<number, DungeonMap[]>,
    isWholeServerScanned: boolean,
  ): Promise<void> {
    if (dungeonsByKid.size === 0) return;
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      for (const [kid, dungeons] of dungeonsByKid) {
        await this.insertDungeonRows(kid, dungeons, (sql, params) => client.query(sql, params));
      }
      if (isWholeServerScanned) {
        await this.upsertParameter(this.DUNGEON_DISCOVERY_PARAMETER, this.dungeonDiscoveryWeek, (sql, params) =>
          client.query(sql, params),
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    const total = [...dungeonsByKid.values()].reduce((sum, dungeons) => sum + dungeons.length, 0);
    console.log(`${total} dungeons stored for worlds ${[...dungeonsByKid.keys()].join(', ')}`);
  }

  private async insertDungeonRows(
    worldNumber: number,
    dungeonMaps: DungeonMap[],
    runQuery: (sql: string, params: any[]) => Promise<unknown> = (sql, params) => this.pgSqlQuery(sql, params),
  ): Promise<void> {
    const CHUNK_SIZE = 500;
    const chunks = this.chunkArray(dungeonMaps, CHUNK_SIZE);
    for (const chunk of chunks) {
      const values: any[] = [];
      const placeholders = chunk
        .map((dungeon, i) => {
          const baseIndex = i * 4;
          const coordinates = dungeon.coordinates;
          const global_available_at = new Date(dungeon.updatedAt.getTime() + dungeon.time * 1000);

          values.push(worldNumber, coordinates[0], coordinates[1], global_available_at);

          return `($${baseIndex + 1}, $${baseIndex + 2}, $${baseIndex + 3}, $${baseIndex + 4})`;
        })
        .join(', ');

      await runQuery(
        `INSERT INTO dungeons (kid, position_x, position_y, global_available_at) VALUES ${placeholders} ON CONFLICT DO NOTHING`,
        values,
      );
    }
  }

  private async collectRealmCastlesByKid(): Promise<Map<number, MapPosition[]>> {
    const { rows } = await this.pgSqlQuery('SELECT castles_realm FROM players WHERE castles IS NOT NULL');
    const byKid = new Map<number, MapPosition[]>();
    for (const kid of this.DUNGEON_REALM_KIDS) byKid.set(kid, []);
    for (const { castles_realm } of rows) {
      if (!Array.isArray(castles_realm)) continue;
      for (const castleData of castles_realm) {
        if (!Array.isArray(castleData) || castleData.length !== 4 || castleData[3] !== 12) continue;
        byKid.get(castleData[0])?.push({ x: castleData[1], y: castleData[2] });
      }
    }
    return byKid;
  }

  private computeDungeonDiscoveryTiles(castles: MapPosition[]): MapPosition[] {
    const radius = this.DUNGEON_SPAWN_RADIUS + this.DUNGEON_DISCOVERY_MARGIN;
    const lastTile = Math.floor(this.MAP_SIZE / this.DUNGEON_SCAN_ZONE);
    const tiles = new Map<string, MapPosition>();

    for (const castle of castles) {
      const firstX = Math.max(0, Math.floor((castle.x - radius) / this.DUNGEON_SCAN_ZONE));
      const lastX = Math.min(lastTile, Math.floor((castle.x + radius) / this.DUNGEON_SCAN_ZONE));
      const firstY = Math.max(0, Math.floor((castle.y - radius) / this.DUNGEON_SCAN_ZONE));
      const lastY = Math.min(lastTile, Math.floor((castle.y + radius) / this.DUNGEON_SCAN_ZONE));
      for (let tileX = firstX; tileX <= lastX; tileX++) {
        for (let tileY = firstY; tileY <= lastY; tileY++) {
          const key = `${tileX}-${tileY}`;
          if (tiles.has(key)) continue;
          tiles.set(key, { x: tileX * this.DUNGEON_SCAN_ZONE, y: tileY * this.DUNGEON_SCAN_ZONE });
        }
      }
    }
    return [...tiles.values()];
  }

  private async planDungeonDiscovery(): Promise<DungeonSquare[]> {
    const castlesByKid = await this.collectRealmCastlesByKid();
    return this.DUNGEON_REALM_KIDS.flatMap((kid) =>
      this.computeDungeonDiscoveryTiles(castlesByKid.get(kid) ?? []).map(({ x, y }) => ({ kid, x, y })),
    );
  }

  private async scanDungeonSquares(squares: DungeonSquare[]): Promise<DungeonSquareScan> {
    const dungeonsByKid = new Map<number, DungeonMap[]>();
    const silent: DungeonSquare[] = [];
    let silentInARow = 0;
    // The silent squares go last, so they never keep the others from being read
    const stopAt = (index: number, stopReason: string): DungeonSquareScan => ({
      dungeonsByKid,
      left: [...squares.slice(index), ...silent],
      stopReason,
    });
    for (const [index, { kid, x, y }] of squares.entries()) {
      if (index > 0) {
        await this.sleep(this.dungeonSquarePause());
      }
      const step = this.DUNGEON_SCAN_STEP;
      try {
        const answer = await this.readDungeonSquare(kid, { AX1: x, AY1: y, AX2: x + step, AY2: y + step });
        silentInARow = answer.silentQuarter ? silentInARow + 1 : 0;
        if (answer.silentQuarter) silent.push({ kid, x, y });
        else dungeonsByKid.set(kid, [...(dungeonsByKid.get(kid) ?? []), ...answer.dungeons]);
      } catch (error) {
        return stopAt(index, error instanceof Error ? error.message : String(error));
      }
      if (silentInARow >= this.DUNGEON_DISCOVERY_MAX_SILENT_SQUARES) {
        return stopAt(index + 1, `${silentInARow} squares in a row never answered`);
      }
    }
    return { dungeonsByKid, left: silent, stopReason: null };
  }

  private dungeonSquarePause(): number {
    return this.isE4KServer
      ? randomInt(this.E4K_DUNGEON_PAUSE_MIN_MS, this.E4K_DUNGEON_PAUSE_MAX_MS + 1)
      : randomInt(this.DUNGEON_DISCOVERY_PAUSE_MIN_MS, this.DUNGEON_DISCOVERY_PAUSE_MAX_MS + 1);
  }

  private dungeonQuarterPause(): number {
    return this.isE4KServer ? this.dungeonSquarePause() : this.DUNGEON_RETRY_DELAY_MS;
  }

  private async withDungeonLock<T>(label: string, action: () => Promise<T>): Promise<T | null> {
    const result = await this.withAdvisoryLock('$1', [this.DUNGEON_LOCK_KEY], 1, action);
    if (result === null) console.log(`Skipping ${label} on ${this.server}: another dungeon job holds the lock`);
    return result;
  }

  private async withStormPaused<T>(action: () => Promise<T>): Promise<T> {
    if (!this.isE4KServer) return action();
    const result = await this.withMapScanLock(this.MAP_SCAN_LOCK_ATTEMPTS, action);
    if (result === null) throw new Error('the storm sweep of this account never ended');
    return result;
  }

  private async withMapScanLock<T>(attempts: number, action: () => Promise<T>): Promise<T | null> {
    return this.withAdvisoryLock(
      '$1::int, hashtext($2)',
      [this.MAP_SCAN_LOCK_KEY, this.BASE_API_URL],
      attempts,
      action,
    );
  }

  private async withAdvisoryLock<T>(
    key: string,
    params: (string | number)[],
    attempts: number,
    action: () => Promise<T>,
  ): Promise<T | null> {
    const client = new pg.Client(this.PGSQL_CONFIG);
    client.on('error', (error) => Utils.logMessage(' [WARN] Advisory lock connection lost:', error.message));
    await client.connect();
    try {
      for (let attempt = 1; ; attempt++) {
        const { rows } = await client.query(`SELECT pg_try_advisory_lock(${key}) AS acquired`, params);
        if (rows[0]?.acquired === true) break;
        if (attempt >= attempts) return null;
        await this.sleep(this.MAP_SCAN_LOCK_POLL_MS);
      }
      try {
        return await action();
      } finally {
        await client.query(`SELECT pg_advisory_unlock(${key})`, params);
      }
    } finally {
      await client.end();
    }
  }

  /** The weekly boundary, as whole hours since the epoch */
  public get dungeonDiscoveryWeek(): number {
    return Math.floor(this.getLastDungeonDiscoveryBoundary().getTime() / 3600000);
  }

  private getLastDungeonDiscoveryBoundary(): Date {
    const now = new Date();
    const boundary = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), this.DUNGEON_DISCOVERY_HOUR_UTC, 0, 0, 0),
    );
    boundary.setUTCDate(boundary.getUTCDate() - ((boundary.getUTCDay() - this.DUNGEON_DISCOVERY_WEEKDAY_UTC + 7) % 7));
    if (now < boundary) {
      boundary.setUTCDate(boundary.getUTCDate() - 7);
    }
    return boundary;
  }

  private async scanDungeonCooldowns(
    rows: any[],
    squares: { [key: string]: { AX1: number; AY1: number; AX2: number; AY2: number } },
    totalRequests: number,
    dungeonsToUpdate: DungeonCooldownUpdate[],
  ): Promise<boolean> {
    let done = 0;
    const availableSince = new Map<string, Date>(
      rows.map((row) => [`${row.kid}-${row.position_x}-${row.position_y}`, new Date(row.global_available_at)]),
    );
    for (const row of rows) {
      const { kid, position_x, position_y } = row;
      const square = await this.dungeonCooldownSquare(position_x, position_y);
      if (!square) continue;

      squares[`${kid}-${position_x}-${position_y}`] = square;
      const { AX1, AY1, AX2, AY2 } = square;
      const json = `"KID":${kid},"AX1":${AX1},"AY1":${AY1},"AX2":${AX2},"AY2":${AY2}`;
      const url: string = encodeURI(this.BASE_API_URL + 'gaa/' + json);

      const keepScanning = await this.refreshDungeonSquare(row, url, availableSince, dungeonsToUpdate);
      if (!keepScanning) return false;

      if (done % 20 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      done++;
      if (process.stdout.isTTY) {
        GenericFetchAndSaveBackend.renderScanProgress(done, totalRequests);
      }
    }
    return true;
  }

  private async dungeonCooldownSquare(
    x: number,
    y: number,
  ): Promise<{ AX1: number; AY1: number; AX2: number; AY2: number } | null> {
    if (this.DUNGEON_SINGLE_TILE_SCAN) return { AX1: x, AY1: y, AX2: x, AY2: y };
    return this.getCorrespondingSquare(x, y, this.MAP_SIZE);
  }

  private async refreshDungeonSquare(
    row: any,
    url: string,
    availableSince: Map<string, Date>,
    dungeonsToUpdate: DungeonCooldownUpdate[],
  ): Promise<boolean> {
    try {
      const response = await axios.get(url);
      const currentTime = new Date();
      const data = response.data;
      if (data?.['return_code'] == '0') {
        this.collectDungeonCooldowns(data, row.kid, currentTime, availableSince, dungeonsToUpdate);
        return true;
      }
      if (data['return_code'] && data['return_code'] !== '-1') return true;

      if (this.WEBHOOK_URL) {
        const message = {
          content: 'An error occurred: ' + JSON.stringify(row),
          username: 'Dungeon Fetcher',
        };
        await axios.post(this.WEBHOOK_URL, message);
        console.log('Message sent to Discord webhook');
        return false;
      }
      this.DB_UPDATES.criticalErrors++;
      console.error('Invalid response for URL:', url, data);
      return true;
    } catch (err: any) {
      if (err instanceof AxiosError) {
        console.error('Axios error on URL:', url, err.message);
        throw new Error(`Fetch error: ${err.message}`);
      }
      console.error('Error on URL:', url);
      throw new Error('Terminating due to error while fetching dungeon data.');
    }
  }

  private collectDungeonCooldowns(
    data: any,
    kid: number,
    currentTime: Date,
    availableSince: Map<string, Date>,
    dungeonsToUpdate: DungeonCooldownUpdate[],
  ): void {
    const PLAYER_COOLDOWN_SECONDS = 4 * 24 * 60 * 60;
    const dungeons = data.content?.AI ?? [];
    for (const dungeon of dungeons) {
      if (dungeon[0] != '11') continue;

      // We calculate the date of the last attack
      this.DB_UPDATES.playersCreated++;
      const remainingCooldown24h = dungeon[5];
      if (remainingCooldown24h <= 0) {
        // Skipping cooldown update if the dungeon is already available
        continue;
      }
      dungeonsToUpdate.push({
        kid,
        position_x: dungeon[1],
        position_y: dungeon[2],
        global_available_at: new Date(currentTime.getTime() + remainingCooldown24h * 1000),
        player_available_at: new Date(currentTime.getTime() + (remainingCooldown24h + PLAYER_COOLDOWN_SECONDS) * 1000),
        player_id: dungeon[6],
        attacked_at: this.dungeonAttackTime(
          currentTime,
          remainingCooldown24h,
          availableSince.get(`${kid}-${dungeon[1]}-${dungeon[2]}`),
        ),
      });
    }
  }

  // The global cooldown always starts at 24h, so the timer dates the attack to the second, not to the sweep
  private dungeonAttackTime(observedAt: Date, remainingSeconds: number, availableSince: Date | undefined): Date {
    const attackedAt = new Date(
      observedAt.getTime() - (this.DUNGEON_GLOBAL_COOLDOWN_SECONDS - remainingSeconds) * 1000,
    );
    if (attackedAt > observedAt) return observedAt;
    if (!availableSince || attackedAt >= availableSince) return attackedAt;
    if (availableSince.getTime() - attackedAt.getTime() <= this.DUNGEON_TIMER_TOLERANCE_MS) return availableSince;
    return observedAt;
  }

  private async persistDungeonUpdates(pgPool: pg.Pool, dungeonsToUpdate: DungeonCooldownUpdate[]): Promise<void> {
    try {
      const updateValues: (Date | number)[] = [];
      const updatePlaceholders: string[] = [];
      const historyValues: (number | Date)[] = [];
      const historyPlaceholders: string[] = [];
      const cooldownValues: (number | Date)[] = [];
      const cooldownPlaceholders: string[] = [];

      dungeonsToUpdate.forEach((dungeon, index) => {
        const updateOffset = index * 4;
        updatePlaceholders.push(
          `(
              $${updateOffset + 1}::timestamp,
              $${updateOffset + 2}::smallint,
              $${updateOffset + 3}::smallint,
              $${updateOffset + 4}::smallint
            )`,
        );
        updateValues.push(dungeon.global_available_at, dungeon.kid, dungeon.position_x, dungeon.position_y);

        const historyOffset = index * 5;
        historyPlaceholders.push(
          `(
              $${historyOffset + 1}::smallint,
              $${historyOffset + 2}::smallint,
              $${historyOffset + 3}::smallint,
              $${historyOffset + 4}::integer,
              $${historyOffset + 5}::timestamp
            )`,
        );
        historyValues.push(dungeon.kid, dungeon.position_x, dungeon.position_y, dungeon.player_id, dungeon.attacked_at);

        const cooldownOffset = index * 5;
        cooldownPlaceholders.push(
          `(
                $${cooldownOffset + 1}::smallint,
                $${cooldownOffset + 2}::smallint,
                $${cooldownOffset + 3}::smallint,
                $${cooldownOffset + 4}::integer,
                $${cooldownOffset + 5}::timestamp
              )`,
        );

        cooldownValues.push(
          dungeon.kid,
          dungeon.position_x,
          dungeon.position_y,
          dungeon.player_id,
          dungeon.player_available_at,
        );
      });

      if (updatePlaceholders.length === 0) {
        console.log('No dungeons to update in PostgreSQL');
        return;
      }
      console.log('\nUpdating dungeons...');
      await pgPool.query(
        `
          UPDATE dungeons d
          SET global_available_at = v.global_available_at
          FROM (
            VALUES
              ${updatePlaceholders.join(',')}
          ) AS v(global_available_at, kid, position_x, position_y)
          WHERE d.kid = v.kid
            AND d.position_x = v.position_x
            AND d.position_y = v.position_y
          `,
        updateValues,
      );

      console.log('Inserting dungeon history...');
      await pgPool.query(
        `
          INSERT INTO dungeons_history (
            kid,
            position_x,
            position_y,
            player_id,
            attacked_at
          )
          VALUES
            ${historyPlaceholders.join(',')}
          `,
        historyValues,
      );

      console.log('Updating dungeon cooldowns...');
      await pgPool.query(
        `
          INSERT INTO dungeon_player_cooldowns (
            kid,
            position_x,
            position_y,
            player_id,
            available_at
          )
          VALUES ${cooldownPlaceholders.join(',')}
          ON CONFLICT (kid, position_x, position_y, player_id)
          DO UPDATE SET available_at = EXCLUDED.available_at
          `,
        cooldownValues,
      );
    } catch (error) {
      console.log(error);
      throw new Error(
        'Error while updating dungeon data in the PostgreSQL database: ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  private async resolveOuterRealmsScoring(
    temporaryServerData: string,
    redisClient: RedisClient,
  ): Promise<{
    scoringSystemType: 'collector' | 'might' | 'rankSwap';
    LT: number | null;
  }> {
    const tempServerSetting = await findTempServerSetting(temporaryServerData, redisClient);
    if (!tempServerSetting) {
      throw new Error(
        `No matching temporary server setting found for temporaryServerData value: ${temporaryServerData}`,
      );
    }
    if (!['collector', 'might', 'rankSwap'].includes(tempServerSetting.scoringSystem)) {
      throw new Error(
        `Unrecognized scoring system type '${tempServerSetting.scoringSystem}' in temporary server settings.`,
      );
    }
    const scoringSystemType = tempServerSetting.scoringSystem as 'collector' | 'might' | 'rankSwap';
    const correspondingLt = this.getCorrespondigLtByOuterRealmsType(scoringSystemType);
    if (!correspondingLt) return { scoringSystemType, LT: null };

    const LT = Number(correspondingLt);
    Utils.logMessage(
      ` Temporary server setting found with scoring system '${scoringSystemType}' corresponding to LT=${LT}. Proceeding with data fetch using this LT.`,
    );
    return { scoringSystemType, LT };
  }

  private async collectOuterRealmsEntries(LT: number, initialResponse: AxiosResponse<any>): Promise<OuterRealmsSweep> {
    const entriesByPage = initialResponse.data.content?.L?.length || 0;
    const increment = Math.ceil(Number(entriesByPage) / 2);
    const maxItemLimit = Number(initialResponse.data.content?.LR) || 0;
    const playerEntries = new Map<number, OuterRealmsEntry>();
    let rankingShifts = 0;
    let hasMore = true;
    let item = increment;

    while (hasMore && item < maxItemLimit + increment) {
      const { response, exhausted } = await this.fetchOuterRealmsPage(LT, item);
      if (exhausted) hasMore = false;
      if (response.data.return_code == '0' && response.data.content) {
        const content = response.data.content.L || [];
        if (content.length === 0) {
          Utils.logMessage(' No more data to fetch. Ending Outer Realms data fetch.');
          break;
        }
        const duplicatesInThisBatch = GenericFetchAndSaveBackend.collectOuterRealmsBatch(content, LT, playerEntries);
        if (duplicatesInThisBatch === content.length) {
          // The game clamps the last window, so a repeated page only means the end once SV reaches LR
          if (item + entriesByPage >= maxItemLimit) {
            Utils.logMessage(` Last page reached (SV=${item}). Ending Outer Realms data fetch.`);
            break;
          }
          // The game re-ranks every 15s: overtaken players slide into the next window, already read
          rankingShifts++;
          Utils.logMessage(` Page SV=${item} only repeats read entries: the ranking moved during the sweep.`);
        }
      }
      item += increment;
    }
    return { entries: playerEntries, announced: maxItemLimit, rankingShifts };
  }

  private async fetchOuterRealmsPage(
    LT: number,
    item: number,
  ): Promise<{ response: AxiosResponse<any>; exhausted: boolean }> {
    let response: AxiosResponse<any>;
    let tryCount = 0;
    do {
      response = await this.genericFetchData('hgh', { LT, LID: 1, SV: String(item) });
      if (response.data.return_code == '0' && response.data.content) {
        return { response, exhausted: false };
      }
      tryCount++;
      Utils.logMessage(`   Error fetching Outer Realms data for SV=${item}. Retry count: ${tryCount}`);
      if (tryCount === 3) {
        Utils.logMessage('   Max retries reached. Ending Outer Realms data fetch.');
        return { response, exhausted: true };
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    } while (tryCount < 3);
    return { response, exhausted: false };
  }

  private async storeOuterRealmsEntries(
    playerEntries: Map<number, OuterRealmsEntry>,
    game: OuterRealmsGame,
  ): Promise<void> {
    try {
      const playerArray = Array.from(playerEntries.values());
      this.DB_UPDATES.playersCreated = playerArray.length;

      const fetchDateStr = new Date().toISOString().slice(0, 19).replace('T', ' ');
      const rows = playerArray.map((p) => ({
        player_id: p.OID,
        player_name: p.N,
        server: p.server,
        score: p.score,
        rank: p.rank,
        level: p.level,
        legendary_level: p.legendaryLevel,
        might: p.might,
        castle_position_x: p.castlePositionX,
        castle_position_y: p.castlePositionY,
        fetch_date: fetchDateStr,
      }));

      await this.insertRowsClickHouse(outerRealmsUniverse(game).liveRankingTable, rows);
      Utils.logMessage('Outer Realms data fetch and database update completed successfully');

      if (game === 'ep') await this.insertRowsClickHouse('latest_fetch_date', [{ fetch_date: fetchDateStr }]);

      await this.insertRowsClickHouse(
        OUTER_REALMS_LIVE_TABLE,
        rows.map((row) => ({ game, ...row })),
      );
      await this.insertRowsClickHouse(OUTER_REALMS_SNAPSHOTS_TABLE, [
        { game, fetch_date: fetchDateStr, players: rows.length },
      ]);
    } catch (error) {
      Utils.logCritical('', error, 'Error executing query:');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  /**
   * This method fetches data for the "Wheel of Unimaginable Affluence"
   *  event (LT: 72) and inserts it into the ClickHouse database.
   */
  private async fetchWheelEntries(
    LT: number,
    LID: number,
    entriesPerPage: number,
    totalEntries: number,
  ): Promise<{ playerId: number; points: number }[]> {
    const wheelData: { playerId: number; points: number }[] = [];
    const seen = new Set<number>();
    let SV = Math.ceil(entriesPerPage / 2);
    let hasMore = true;

    while (hasMore) {
      const pageResponse = await this.genericFetchData('hgh', { LT, LID, SV: String(SV) });
      if (pageResponse.data.return_code != '0' || (pageResponse.data.content?.L?.length ?? 0) <= 0) break;

      for (const entry of pageResponse.data.content.L) {
        const OID = Number(entry[2].OID);
        if (seen.has(OID)) {
          // This is unexpected but we log it just in case
          Utils.logMessage(`Duplicate entry found for player ID ${OID} at SV=${SV}. Skipping.`);
          continue;
        }
        seen.add(OID);
        wheelData.push({ playerId: OID, points: Number(entry[1]) });
      }
      Utils.logMessage(`Fetched ${wheelData.length}/${totalEntries} entries...`);

      SV += entriesPerPage;
      hasMore = SV <= totalEntries + entriesPerPage;
    }
    return wheelData;
  }

  private async storeWheelEntries(wheelData: { playerId: number; points: number }[]): Promise<void> {
    try {
      const fetchDateStr = new Date().toISOString().slice(0, 19).replace('T', ' ');
      await this.insertRowsClickHouse(
        'wheel_unimaginable_affluence',
        wheelData.map((entry) => ({
          player_id: entry.playerId,
          point: entry.points,
          created_at: fetchDateStr,
        })),
      );
    } catch (error) {
      Utils.logCritical('', error, 'Error executing query:');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private clickhouseBaseUrl(): string {
    if (!this.CLICKHOUSE_CONFIG) throw new Error('ClickHouse configuration is missing.');
    return (this.CLICKHOUSE_CONFIG.url as string) + ':' + this.CLICKHOUSE_CONFIG.port;
  }

  private clickhouseAuth(): { username: string; password: string } {
    if (!this.CLICKHOUSE_CONFIG) throw new Error('ClickHouse configuration is missing.');
    return {
      username: this.CLICKHOUSE_CONFIG.user as string,
      password: this.CLICKHOUSE_CONFIG.password as string,
    };
  }

  private clickhouseUrl(query: string, extraParams: Record<string, string> = {}): string {
    if (!this.CLICKHOUSE_CONFIG) throw new Error('ClickHouse configuration is missing.');
    const params = new URLSearchParams({
      query,
      database: this.CLICKHOUSE_CONFIG.database as string,
      ...extraParams,
    });
    return this.clickhouseBaseUrl() + '/?' + params.toString();
  }

  private async clickhousePost(
    url: string,
    payload: string,
    description: string,
    maxAttempts: number = GenericFetchAndSaveBackend.CLICKHOUSE_MAX_ATTEMPTS,
  ): Promise<void> {
    let delay = GenericFetchAndSaveBackend.CLICKHOUSE_BASE_BACKOFF_MS;
    for (let attempt = 1; ; attempt++) {
      try {
        await axios.post(url, payload, {
          headers: { 'Content-Type': 'text/plain' },
          auth: this.clickhouseAuth(),
          timeout: 120000,
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
        });
        return;
      } catch (error) {
        const retryable = GenericFetchAndSaveBackend.isClickHouseRetryable(error);
        if (!retryable || attempt >= maxAttempts) {
          throw error;
        }
        const code = GenericFetchAndSaveBackend.parseClickHouseErrorCode(error);
        const wait = delay + randomInt(delay);
        Utils.logMessage(
          ' [retry] ClickHouse',
          description,
          'failed (code',
          code ?? 'network',
          ') - attempt',
          attempt + '/' + maxAttempts + ', retrying in',
          wait + 'ms',
        );
        await this.sleep(wait);
        delay = Math.min(delay * 2, GenericFetchAndSaveBackend.CLICKHOUSE_MAX_BACKOFF_MS);
      }
    }
  }

  /**
   * The single entry point for every ClickHouse insert
   *
   * @param table Target table, optionally database-qualified
   * @param rows Rows to insert; an empty array is a no-op
   * @param options `chunkSize`, `database`, or a smaller `maxAttempts` budget
   */
  private async insertRowsClickHouse(
    table: string,
    rows: Array<Record<string, unknown>>,
    options: { chunkSize?: number; database?: string; maxAttempts?: number } = {},
  ): Promise<void> {
    if (!this.CLICKHOUSE_CONFIG) throw new Error('ClickHouse configuration is missing.');
    if (rows.length === 0) return;

    const chunkSize = options.chunkSize ?? GenericFetchAndSaveBackend.CLICKHOUSE_INSERT_CHUNK_SIZE;
    const extraParams: Record<string, string> = {
      async_insert: '1',
      wait_for_async_insert: '1',
    };
    if (options.database) extraParams.database = options.database;

    const url = this.clickhouseUrl(`INSERT INTO ${table} FORMAT JSONEachRow`, extraParams);

    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize);
      const payload = chunk.map((row) => JSON.stringify(row)).join('\n');
      await this.clickhousePost(url, payload, `insert into ${table}`, options.maxAttempts);
      Utils.logMessage(' [info] Inserted', chunk.length, 'rows into', table);
    }
  }

  private async selectRowsClickHouse<T>(query: string): Promise<T[]> {
    if (!this.CLICKHOUSE_CONFIG) throw new Error('ClickHouse configuration is missing.');
    const { data } = await axios.post(this.clickhouseUrl(`${query} FORMAT JSONEachRow`, JSON_INTEGER_FORMAT), '', {
      headers: { 'Content-Type': 'text/plain' },
      auth: this.clickhouseAuth(),
      responseType: 'text',
      timeout: 30000,
    });
    return String(data ?? '')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as T);
  }

  private async pingClickHouse(): Promise<void> {
    await axios.post(this.clickhouseUrl('SELECT 1'), '', {
      headers: { 'Content-Type': 'text/plain' },
      auth: this.clickhouseAuth(),
      timeout: 15000,
    });
  }

  private createNewPool(): void {
    this.pgSqlConnection = new pg.Pool({
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 15_000,
      allowExitOnIdle: true,
      ...this.PGSQL_CONFIG,
    });
    this.pgSqlPoolEnded = false;
    this.pgSqlConnection.on('error', (error) => {
      Utils.logMessage(' [WARN] Idle PostgreSQL client discarded by the pool:', error.message);
    });
  }

  private getPool(): pg.Pool {
    if (!this.pgSqlConnection || this.pgSqlPoolEnded) {
      this.createNewPool();
    }
    return this.pgSqlConnection;
  }

  private async copyRegionsIntoGlobalPlayers(): Promise<void> {
    const client = await this.getPool().connect();
    try {
      const { rows } = await client.query("SELECT to_regclass('public.global_players') IS NOT NULL AS present");
      if (rows[0]?.present !== true) {
        throw new Error('global_players is missing, run map_global_ranking.sh first');
      }
      const regions = await this.listGlobalRegions(client);
      this.reportUnmappedRegions(regions);
      for (const region of regions.filter((candidate) => candidate.mapped)) {
        await this.copyRegionIntoGlobalPlayers(client, region.name);
      }
      await client.query('DELETE FROM global_players WHERE NOT (region = ANY($1::text[]))', [
        regions.map((region) => region.name),
      ]);
    } finally {
      client.release();
    }
  }

  private async listGlobalRegions(client: pg.PoolClient): Promise<GlobalRegion[]> {
    const { rows } = await client.query<{ relname: string; mapped: boolean; role: string }>(
      `SELECT
        c.relname,
        EXISTS (
          SELECT 1 FROM pg_user_mappings m
          WHERE m.srvid = f.ftserver
          AND m.umuser IN (0, (SELECT oid FROM pg_roles WHERE rolname = current_user))
        ) AS mapped,
        current_user AS role
      FROM pg_foreign_table f
      JOIN pg_class c ON c.oid = f.ftrelid
      WHERE c.relname LIKE 'players\\_%'
      ORDER BY c.relname`,
    );
    return rows
      .map((row) => ({ name: row.relname.slice('players_'.length), mapped: row.mapped, role: row.role }))
      .filter((region) => GenericFetchAndSaveBackend.GLOBAL_REGION_PATTERN.test(region.name));
  }

  private reportUnmappedRegions(regions: GlobalRegion[]): void {
    const unmapped = regions.filter((region) => !region.mapped);
    if (unmapped.length === 0) return;
    const names = unmapped.map((region) => region.name).join(', ');
    this.recordJobFailure(
      'global players copy',
      new Error(`no user mapping for role ${unmapped[0].role} on ${names}, run map_global_ranking.sh`),
      '100',
    );
  }

  private async copyRegionIntoGlobalPlayers(client: pg.PoolClient, region: string): Promise<void> {
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM global_players WHERE region = $1
          AND NOT EXISTS (SELECT 1 FROM "players_${region}" P WHERE P.id = global_players.id)`,
        [region],
      );
      await client.query(this.changedGlobalPlayersQuery(region), [region]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      this.recordJobFailure(`global players copy of ${region}`, error, '100');
    } finally {
      await client.query('SELECT postgres_fdw_disconnect_all()').catch(() => undefined);
    }
  }

  private changedGlobalPlayersQuery(region: string): string {
    const columns = GenericFetchAndSaveBackend.GLOBAL_PLAYER_COLUMNS;
    const prefixed = (prefix: string): string => columns.map((column) => `${prefix}.${column}`).join(', ');
    return `INSERT INTO global_players (region, id, ${columns.join(', ')})
      SELECT S.region, S.id, ${prefixed('S')}
      FROM (
        SELECT
          $1::text AS region, P.id, P.name, P.alliance_id, A.name AS alliance_name, P.alliance_rank,
          P.level, P.legendary_level, P.might_current, P.might_all_time, P.loot_current, P.loot_all_time,
          P.current_fame, P.highest_fame, P.honor, P.max_honor, P.peace_disabled_at,
          COALESCE(jsonb_array_length(P.castles) > 0, false) AS active
        FROM "players_${region}" P
        LEFT JOIN "alliances_${region}" A ON A.id = P.alliance_id
      ) S
      LEFT JOIN global_players G ON G.region = S.region AND G.id = S.id
      WHERE G.id IS NULL OR ROW(${prefixed('G')}) IS DISTINCT FROM ROW(${prefixed('S')})
      ON CONFLICT (region, id) DO UPDATE SET ${columns.map((column) => `${column} = EXCLUDED.${column}`).join(', ')}`;
  }

  private async scanStormRing(
    ring: number,
    forts: Map<string, StormFort>,
    isles: Map<string, StormIsle>,
    requestsSoFar: number,
  ): Promise<{
    ringHasObjects: boolean;
    borderReached: boolean;
    requests: number;
    failedTiles: number;
  }> {
    let ringHasObjects = false;
    let borderReached = false;
    let failedTiles = 0;
    let done = requestsSoFar;
    for (const tile of this.getStormRingTiles(ring)) {
      const area = await this.fetchStormArea(tile);
      if (area.failed) failedTiles++;
      const currentTime = new Date();

      for (const object of area.objects) {
        const objectType = Number(object[0]);
        if (objectType === this.STORM_BORDER_OBJECT_ID) {
          borderReached = true;
          continue;
        }
        if (objectType === this.STORM_FORT_OBJECT_ID) {
          const fort = this.parseStormFort(object, currentTime);
          forts.set(`${fort.positionX}:${fort.positionY}`, fort);
          ringHasObjects = true;
        } else if (objectType === this.STORM_ISLE_OBJECT_ID) {
          const isle = this.parseStormIsle(object, currentTime);
          isles.set(`${isle.positionX}:${isle.positionY}`, isle);
          ringHasObjects = true;
        }
      }

      done++;
      await this.sleep(30);
      if (this.isE4KServer && done >= this.E4K_STORM_FAST_TILES) {
        await this.sleep(this.E4K_STORM_TILE_PAUSE_MS);
      } else if (done % 5 === 0) {
        await this.sleep(1000);
      }
    }
    return { ringHasObjects, borderReached, requests: done, failedTiles };
  }

  private async scanStormMap(knownRadius: number): Promise<StormScanResult> {
    const forts = new Map<string, StormFort>();
    const isles = new Map<string, StormIsle>();
    const knownRings = this.stormRadiusToRings(knownRadius);
    let borderReached = false;
    let ring = 0;
    let reachedRings = knownRings;
    let done = 0;
    let failedTiles = 0;

    while (ring <= this.STORM_MAX_RINGS) {
      const scan = await this.scanStormRing(ring, forts, isles, done);
      done = scan.requests;
      failedTiles += scan.failedTiles;
      borderReached = borderReached || scan.borderReached;
      const ringHasObjects = scan.ringHasObjects;

      if (ringHasObjects && ring > reachedRings) {
        reachedRings = ring;
      }
      if (failedTiles >= this.STORM_MAX_FAILED_TILES) {
        throw new Error('Too many errors encountered while scanning the storm map.');
      }
      if (scan.failedTiles > 0 && !ringHasObjects) {
        console.log('Storm ring answered nothing, stopping scan.');
        break;
      }
      // Keep growing only while the frontier still yields
      // storm objects and the edge is not met
      if (ring >= knownRings && (!ringHasObjects || borderReached)) {
        console.log('Border reached for current ring, stopping scan.');
        break;
      }
      ring++;
    }

    return {
      forts: [...forts.values()],
      isles: [...isles.values()],
      radius: this.stormRingsToRadius(reachedRings),
      borderReached,
      failedTiles,
      complete: failedTiles === 0,
    };
  }

  /**
   * Reads one storm tile, asking again for its quarters when the whole tile did not answer
   *
   * @param tile The area to read
   * @returns The AI array of the area, and whether part of it never answered
   */
  private async fetchStormArea(tile: MapArea): Promise<{ objects: any[]; failed: boolean }> {
    const whole = await this.requestStormArea(tile);
    if (!whole.failed) return whole;
    // A quarter frame is a quarter the size, so it survives the losses that time out a full tile on far servers
    const objects: any[] = [];
    let answered = false;
    for (const quarter of this.splitMapArea(tile)) {
      let area = await this.requestStormArea(quarter, tile);
      if (area.answeredWholeTile) return this.keepLateWholeTile(area.objects);
      if (area.failed && !answered) {
        console.error('Storm tile and its first quarter both failed, giving up the tile:', tile);
        return { objects, failed: true };
      }
      if (area.failed) {
        await this.sleep(this.STORM_QUARTER_RETRY_DELAY_MS);
        area = await this.requestStormArea(quarter, tile);
        if (area.answeredWholeTile) return this.keepLateWholeTile(area.objects);
      }
      if (area.failed) {
        console.error('Storm quarter failed twice:', quarter);
        return { objects, failed: true };
      }
      answered = true;
      objects.push(...area.objects);
    }
    return { objects, failed: false };
  }

  // The quarter's own answer is still on its way: let it arrive while nothing waits, or it reaches the next tile
  private async keepLateWholeTile(objects: any[]): Promise<{ objects: any[]; failed: boolean }> {
    console.log('Storm tile answered late, keeping its answer');
    await this.sleep(this.STORM_QUARTER_RETRY_DELAY_MS);
    return { objects, failed: false };
  }

  private splitMapArea(tile: MapArea): MapArea[] {
    const midX = Math.floor((tile.AX1 + tile.AX2) / 2);
    const midY = Math.floor((tile.AY1 + tile.AY2) / 2);
    return [
      { AX1: tile.AX1, AY1: tile.AY1, AX2: midX, AY2: midY },
      { AX1: midX + 1, AY1: tile.AY1, AX2: tile.AX2, AY2: midY },
      { AX1: tile.AX1, AY1: midY + 1, AX2: midX, AY2: tile.AY2 },
      { AX1: midX + 1, AY1: midY + 1, AX2: tile.AX2, AY2: tile.AY2 },
    ];
  }

  private async requestStormArea(
    tile: MapArea,
    wholeTile?: MapArea,
  ): Promise<{ objects: any[]; failed: boolean; answeredWholeTile?: boolean }> {
    const json = `"KID":${this.STORM_KID},"AX1":${tile.AX1},"AY1":${tile.AY1},"AX2":${tile.AX2},"AY2":${tile.AY2}`;
    console.log('Fetching zone: ' + json);
    const url: string = encodeURI(this.BASE_API_URL + 'gaa/' + json);
    try {
      const response = await axios.get(url);
      if (response.data?.['return_code'] == '0') {
        const objects: any[] = response.data.content?.AI ?? [];
        if (this.holdsObjectOutside(objects, tile)) {
          if (wholeTile && !this.holdsObjectOutside(objects, wholeTile)) {
            return { objects, failed: false, answeredWholeTile: true };
          }
          console.error('Storm answer belongs to another area, dropping it:', url);
          return { objects: [], failed: true };
        }
        return { objects, failed: false };
      }
      console.error('Invalid storm response for URL:', url, response.data);
    } catch (error: any) {
      console.error('Error on storm URL:', url, error instanceof AxiosError ? error.message : error);
    }
    return { objects: [], failed: true };
  }

  // The bridge matches a gaa answer on KID only, so a late answer to the previous tile can reach this request
  private holdsObjectOutside(objects: any[], area: MapArea): boolean {
    return objects.some((object) => {
      const x = Number(object[1]);
      const y = Number(object[2]);
      return x < area.AX1 || x > area.AX2 || y < area.AY1 || y > area.AY2;
    });
  }

  /**
   * Parses a raw AI row of type 25 into a storm fort
   *
   * @param row The raw AI entry
   * @param observedAt Timestamp of the scan
   */
  private parseStormFort(row: any[], observedAt: Date): StormFort {
    const cooldownSeconds = Number(row[6]) || 0;
    return {
      positionX: Number(row[1]),
      positionY: Number(row[2]),
      isleId: Number(row[5]),
      victoryCount: Number(row[7]) || 0,
      isVisible: Number(row[8]) === 0,
      availableAt: cooldownSeconds > 0 ? new Date(observedAt.getTime() + cooldownSeconds * 1000) : observedAt,
    };
  }

  /**
   * Parses a raw AI row of type 24 into a resource isle
   *
   * @param row The raw AI entry
   * @param observedAt Timestamp of the scan
   */
  private parseStormIsle(row: any[], observedAt: Date): StormIsle {
    const occupierId = Number(row[4]);
    const remainingSeconds = Number(row[9]) || 0;
    const isOccupied = occupierId > 0;
    let state = StormIsleState.FREE;
    if (isOccupied) state = StormIsleState.OCCUPIED;
    else if (remainingSeconds > 0) state = StormIsleState.RESPAWNING;

    return {
      positionX: Number(row[1]),
      positionY: Number(row[2]),
      objectId: Number(row[3]),
      isleId: Number(row[8]),
      occupierId: isOccupied ? occupierId : null,
      state,
      availableAt: remainingSeconds > 0 ? new Date(observedAt.getTime() + remainingSeconds * 1000) : observedAt,
    };
  }

  /**
   * Upserts the scanned forts, refreshing existing coordinates in place
   *
   * @param forts The forts collected by the scan
   */
  private async persistStormForts(forts: StormFort[]): Promise<void> {
    if (forts.length === 0) return;
    for (const chunk of this.chunkArray(forts, this.STORM_CHUNK_SIZE)) {
      const values: (number | boolean | Date)[] = [];
      const placeholders = chunk
        .map((fort, index) => {
          const offset = index * 6;
          values.push(fort.positionX, fort.positionY, fort.isleId, fort.victoryCount, fort.isVisible, fort.availableAt);
          return `($${offset + 1}::smallint, $${offset + 2}::smallint, $${offset + 3}::smallint,
                  $${offset + 4}::smallint, $${offset + 5}::boolean, $${offset + 6}::timestamptz)`;
        })
        .join(', ');

      await this.pgSqlQuery(
        `INSERT INTO storm_forts (position_x, position_y, isle_id, victory_count, is_visible, available_at)
        VALUES ${placeholders}
        ON CONFLICT (position_x, position_y) DO UPDATE SET
          isle_id       = EXCLUDED.isle_id,
          victory_count = EXCLUDED.victory_count,
          is_visible    = EXCLUDED.is_visible,
          ${this.stormAvailabilityAssignments('storm_forts', 'EXCLUDED.available_at <= NOW()', 'storm_forts.available_at <= storm_forts.updated_at')},
          updated_at    = NOW()`,
        values,
      );
    }
  }

  /**
   * Upserts the scanned resource isles, refreshing existing coordinates in place
   *
   * @param isles - The isles collected by the scan.
   */
  private async persistStormIsles(isles: StormIsle[]): Promise<void> {
    if (isles.length === 0) return;
    for (const chunk of this.chunkArray(isles, this.STORM_CHUNK_SIZE)) {
      const values: (number | Date | null)[] = [];
      const placeholders = chunk
        .map((isle, index) => {
          const offset = index * 7;
          values.push(
            isle.positionX,
            isle.positionY,
            isle.objectId,
            isle.isleId,
            isle.occupierId,
            isle.state,
            isle.availableAt,
          );
          return `($${offset + 1}::smallint, $${offset + 2}::smallint, $${offset + 3}::integer,
                  $${offset + 4}::smallint, $${offset + 5}::integer, $${offset + 6}::smallint,
                  $${offset + 7}::timestamptz)`;
        })
        .join(', ');

      await this.pgSqlQuery(
        `INSERT INTO storm_isles (position_x, position_y, object_id, isle_id, occupier_id, state, available_at)
        VALUES ${placeholders}
        ON CONFLICT (position_x, position_y) DO UPDATE SET
          object_id    = EXCLUDED.object_id,
          isle_id      = EXCLUDED.isle_id,
          occupier_id  = EXCLUDED.occupier_id,
          state        = EXCLUDED.state,
          ${this.stormAvailabilityAssignments('storm_isles', `EXCLUDED.state = ${StormIsleState.FREE}`, `storm_isles.state = ${StormIsleState.FREE}`)},
          updated_at   = NOW()`,
        values,
      );
    }
  }

  private stormAvailabilityAssignments(table: string, isAvailable: string, wasAvailable: string): string {
    return `available_at = CASE
            WHEN ${isAvailable} AND ${table}.available_at <= EXCLUDED.available_at THEN ${table}.available_at
            ELSE EXCLUDED.available_at
          END,
          available_since_observed = CASE
            WHEN NOT (${isAvailable}) THEN FALSE
            WHEN ${wasAvailable} THEN ${table}.available_since_observed
            ELSE TRUE
          END,
          last_available_seconds = CASE
            WHEN NOT (${isAvailable}) AND ${wasAvailable} AND ${table}.available_since_observed
              THEN ROUND(EXTRACT(EPOCH FROM ${table}.updated_at + (NOW() - ${table}.updated_at) / 2 - ${table}.available_at))::integer
            ELSE ${table}.last_available_seconds
          END`;
  }

  private stormRunLevel(season: StormSeasonReport): 'info' | 'warn' | 'error' {
    if (this.DB_UPDATES.criticalErrors > 0) return 'error';
    if (season.state === 'closed' || season.state === 'unreachable') return 'warn';
    return 'info';
  }

  /**
   * Stamps the scan on storm_meta and retires the objects it no longer found
   *
   * @param scan The result of the sweep that just ran
   * @param scanStartedAt The database clock read before the sweep started
   */
  private async finishStormScan(scan: StormScanResult, scanStartedAt: Date): Promise<void> {
    if (scan.failedTiles > 0) {
      this.recordJobFailure('storm map scan', new Error(`${scan.failedTiles} tile(s) never answered`), '421');
    }
    if (scan.forts.length === 0 && scan.isles.length === 0) return;
    // Only a sweep that answered everywhere proves an absent object is gone rather than unseen
    if (scan.complete) await this.pruneVanishedStormObjects(scanStartedAt);
    await this.pgSqlQuery('UPDATE storm_meta SET scan_radius = $1, last_scan_at = NOW() WHERE id = TRUE', [
      scan.radius,
    ]);
    await this.bumpScanVersion(`storm-version:${this.resolveApiServerName()}`);
  }

  private async pruneVanishedStormObjects(scanStartedAt: Date): Promise<void> {
    const { rowCount: forts } = await this.pgSqlQuery('DELETE FROM storm_forts WHERE updated_at < $1', [scanStartedAt]);
    const { rowCount: isles } = await this.pgSqlQuery('DELETE FROM storm_isles WHERE updated_at < $1', [scanStartedAt]);
    if ((forts ?? 0) + (isles ?? 0) > 0) {
      console.log(`Retired ${forts} fort(s) and ${isles} isle(s) the storm map no longer holds on ${this.server}`);
    }
  }

  /**
   * Reads everything a sweep needs to decide what to do, on one database clock
   *
   * @returns The stored season state, whether the map is empty, and the database time
   */
  private async readStormMeta(): Promise<StormMeta> {
    const { rows } = await this.pgSqlQuery(
      `SELECT NOW() AS database_now,
          NOT EXISTS (SELECT 1 FROM storm_forts) AS map_is_empty,
          M.scan_radius, M.season_started_at, M.season_checked_at,
          M.own_isle_object_id, M.own_isle_x, M.own_isle_y
      FROM (SELECT TRUE) AS anchor
      LEFT JOIN storm_meta AS M ON M.id = TRUE`,
    );
    const row = rows[0] ?? {};
    return {
      scanRadius:
        row.scan_radius === null || row.scan_radius === undefined ? this.STORM_TILE_HALF_SPAN : Number(row.scan_radius),
      seasonStartedAt: row.season_started_at ? new Date(row.season_started_at) : null,
      seasonCheckedAt: row.season_checked_at ? new Date(row.season_checked_at) : null,
      ownIsle:
        row.own_isle_object_id === null || row.own_isle_object_id === undefined
          ? null
          : {
              objectId: Number(row.own_isle_object_id),
              positionX: Number(row.own_isle_x),
              positionY: Number(row.own_isle_y),
            },
      mapIsEmpty: row.map_is_empty !== false,
      databaseNow: row.database_now ? new Date(row.database_now) : new Date(),
    };
  }

  /**
   * Decides where this server stands in the storm season, asking the game only when the
   * stored state leaves a doubt
   *
   * @param meta The storm state read at the start of the sweep
   * @returns The season state and the isle it was read from
   */
  private async resolveStormSeason(meta: StormMeta): Promise<StormSeasonReport> {
    if (!this.stormSeasonCheckIsDue(meta)) {
      return meta.ownIsle ? { state: 'settled', ownIsle: meta.ownIsle } : { state: 'closed', ownIsle: null };
    }

    const playerId = await this.fetchScraperPlayerId();
    if (playerId === null) {
      console.log(`Storm season check skipped on ${this.server}: the bridge did not answer`);
      return { state: 'unreachable', ownIsle: meta.ownIsle };
    }

    const probe = await this.fetchOwnStormIsle(playerId);
    if (probe.failed) return { state: 'unreachable', ownIsle: meta.ownIsle };
    if (probe.isle === null) {
      if (meta.ownIsle && !this.stormSeasonRollsMonthly()) this.reportLostStormIsle(meta.ownIsle);
      return this.enterStormSeason(playerId);
    }

    if (meta.ownIsle && !this.isSameStormIsle(meta.ownIsle, probe.isle)) {
      await this.startNewStormSeason(probe.isle);
      return { state: 'rolled', ownIsle: probe.isle };
    }
    await this.recordStormSeasonCheck(probe.isle);
    return { state: 'running', ownIsle: probe.isle };
  }

  /**
   * The scan can only see the storm kingdom while the account holds an isle there, so an empty
   * map is the one state worth re-asking the game about - and the backoff keeps that cheap
   *
   * @param meta The storm state read at the start of the sweep
   */
  private stormSeasonCheckIsDue(meta: StormMeta): boolean {
    const sinceLastCheck = meta.seasonCheckedAt
      ? meta.databaseNow.getTime() - meta.seasonCheckedAt.getTime()
      : Number.POSITIVE_INFINITY;
    if (sinceLastCheck < this.STORM_SEASON_CHECK_BACKOFF_MINUTES * 60_000) return false;
    if (meta.mapIsEmpty || meta.ownIsle === null) return true;
    if (!this.stormSeasonRollsMonthly()) return sinceLastCheck >= this.STORM_HELD_ISLE_CHECK_MINUTES * 60_000;
    return meta.seasonStartedAt === null || meta.seasonStartedAt < this.getLastStormSeasonBoundary();
  }

  private stormSeasonRollsMonthly(): boolean {
    return this.resolveServerKind() !== 'partner';
  }

  private reportLostStormIsle(isle: StormOwnIsle): void {
    Utils.logPersistentFailure(
      this.server,
      '423',
      `Storm isle lost on ${this.server}: the scraper account no longer holds a castle in the storm kingdom`,
      `last held isle ${isle.objectId} at ${isle.positionX}:${isle.positionY}, trying to enter the event again`,
    );
  }

  private isSameStormIsle(stored: StormOwnIsle, observed: StormOwnIsle): boolean {
    return (
      stored.objectId === observed.objectId &&
      stored.positionX === observed.positionX &&
      stored.positionY === observed.positionY
    );
  }

  /**
   * Takes an isle in the storm kingdom, which the game only grants while a season is open
   *
   * @param playerId The scraper account id on this server
   * @returns 'entered' with the isle the season was dated from, or 'closed'
   */
  private async enterStormSeason(playerId: number): Promise<StormSeasonReport> {
    await this.recordStormSeasonCheck(null);
    if (!(await this.enterStormEvent())) return { state: 'closed', ownIsle: null };

    await this.sleep(1000);
    const probe = await this.fetchOwnStormIsle(playerId);
    if (probe.isle === null) return { state: 'unreachable', ownIsle: null };
    await this.startNewStormSeason(probe.isle);
    return { state: 'entered', ownIsle: probe.isle };
  }

  private async fetchScraperPlayerId(): Promise<number | null> {
    const response = await this.genericFetchData('gpi', null).catch(() => null);
    const playerId = Number(response?.data?.content?.PID);
    return Number.isFinite(playerId) && playerId > 0 ? playerId : null;
  }

  /**
   * Reads the scraper's own castle list and picks the storm kingdom entry
   *
   * @param playerId The scraper account id on this server
   * @returns The isle, or null when the account is out of the event; failed when nothing answered
   */
  private async fetchOwnStormIsle(playerId: number): Promise<{ isle: StormOwnIsle | null; failed: boolean }> {
    const response = await this.genericFetchData('gdi', { PID: playerId }).catch(() => null);
    const castles = response?.data?.content?.gcl?.C;
    if (!Array.isArray(castles)) return { isle: null, failed: true };

    const castle = castles.find((entry: any) => Number(entry?.KID) === this.STORM_KID);
    const row = castle?.AI?.[0]?.AI;
    if (!Array.isArray(row)) return { isle: null, failed: false };
    return {
      isle: { positionX: Number(row[1]), positionY: Number(row[2]), objectId: Number(row[3]) },
      failed: false,
    };
  }

  private async enterStormEvent(): Promise<boolean> {
    const response = await this.genericFetchData('ksc', {
      ID: this.STORM_ENTRY_EVENT_ID,
      D: 0,
      PWR: 0,
      OC2: 0,
      SID: this.STORM_KID,
    }).catch(() => null);
    const returnCode = response?.data?.return_code;
    const entered = returnCode !== undefined && Number(returnCode) === 0;
    console.log(
      entered
        ? `Entered the storm islands event on ${this.server}`
        : `The game refused the storm islands entry on ${this.server} (code ${returnCode ?? 'none'}): event closed or entry cost not affordable`,
    );
    return entered;
  }

  private async recordStormSeasonCheck(isle: StormOwnIsle | null): Promise<void> {
    await this.pgSqlQuery(
      `INSERT INTO storm_meta (id, season_checked_at, own_isle_object_id, own_isle_x, own_isle_y)
      VALUES (TRUE, NOW(), $1, $2, $3)
      ON CONFLICT (id) DO UPDATE SET
        season_checked_at  = EXCLUDED.season_checked_at,
        own_isle_object_id = EXCLUDED.own_isle_object_id,
        own_isle_x         = EXCLUDED.own_isle_x,
        own_isle_y         = EXCLUDED.own_isle_y`,
      [isle?.objectId ?? null, isle?.positionX ?? null, isle?.positionY ?? null],
    );
  }

  private async forgetStormIsle(): Promise<void> {
    await this.pgSqlQuery(
      `UPDATE storm_meta SET season_checked_at = NULL,
        own_isle_object_id = NULL, own_isle_x = NULL, own_isle_y = NULL
      WHERE id = TRUE`,
    );
  }

  private async startNewStormSeason(isle: StormOwnIsle | null): Promise<void> {
    console.log(`New storm season detected for ${this.server}, wiping the previous map...`);
    const pool = this.getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('TRUNCATE storm_forts, storm_isles');
      await client.query(
        `INSERT INTO storm_meta (id, season_started_at, season_checked_at, scan_radius, last_scan_at,
          own_isle_object_id, own_isle_x, own_isle_y)
        VALUES (TRUE, NOW(), NOW(), $1, NULL, $2, $3, $4)
        ON CONFLICT (id) DO UPDATE SET
          season_started_at  = EXCLUDED.season_started_at,
          season_checked_at  = EXCLUDED.season_checked_at,
          scan_radius        = EXCLUDED.scan_radius,
          last_scan_at       = NULL,
          own_isle_object_id = EXCLUDED.own_isle_object_id,
          own_isle_x         = EXCLUDED.own_isle_x,
          own_isle_y         = EXCLUDED.own_isle_y`,
        [this.STORM_TILE_HALF_SPAN, isle?.objectId ?? null, isle?.positionX ?? null, isle?.positionY ?? null],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private getLastStormSeasonBoundary(): Date {
    const now = new Date();
    const boundary = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        1,
        this.STORM_RESET_HOUR_UTC,
        this.STORM_RESET_MINUTE_UTC,
        0,
        0,
      ),
    );
    if (now < boundary) {
      boundary.setUTCMonth(boundary.getUTCMonth() - 1);
    }
    return boundary;
  }

  private getStormRingTiles(ring: number): MapArea[] {
    const tiles: MapArea[] = [];
    for (let tileY = -ring; tileY <= ring; tileY++) {
      for (let tileX = -ring; tileX <= ring; tileX++) {
        if (ring > 0 && Math.abs(tileX) !== ring && Math.abs(tileY) !== ring) continue;
        const AX1 = this.STORM_CENTER_X - this.STORM_TILE_HALF_SPAN + tileX * this.STORM_TILE_SPACING;
        const AY1 = this.STORM_CENTER_Y - this.STORM_TILE_HALF_SPAN + tileY * this.STORM_TILE_SPACING;
        const AX2 = AX1 + this.STORM_TILE_SPAN;
        const AY2 = AY1 + this.STORM_TILE_SPAN;
        if (AX1 < 0 || AY1 < 0 || AX2 > this.MAP_SIZE || AY2 > this.MAP_SIZE) continue;
        tiles.push({ AX1, AY1, AX2, AY2 });
      }
    }
    return tiles;
  }

  private stormRadiusToRings(radius: number): number {
    const rings = Math.ceil((radius - this.STORM_TILE_HALF_SPAN) / this.STORM_TILE_SPACING);
    return Math.min(Math.max(rings, 0), this.STORM_MAX_RINGS);
  }

  private stormRingsToRadius(rings: number): number {
    return this.STORM_TILE_HALF_SPAN + rings * this.STORM_TILE_SPACING;
  }

  private async getCorrespondingSquare(
    x: number,
    y: number,
    mapSize: number,
  ): Promise<{ AX1: number; AY1: number; AX2: number; AY2: number } | null> {
    const step = 12;
    const spacing = step + 1;
    const xIndex = Math.floor(x / spacing);
    const yIndex = Math.floor(y / spacing);
    const AX1 = xIndex * spacing;
    const AY1 = yIndex * spacing;
    const AX2 = AX1 + step;
    const AY2 = AY1 + step;
    if (AX1 >= 0 && AX2 <= mapSize && AY1 >= 0 && AY2 <= mapSize) {
      return { AX1, AY1, AX2, AY2 };
    } else {
      return null;
    }
  }

  private async genericFetchData(
    type: string,
    parameters: { [key: string]: string | number } | null,
  ): Promise<AxiosResponse<any>> {
    let paramString = '';
    if (parameters) {
      const paramEntries = Object.entries(parameters);
      paramEntries.forEach(([key, value], index) => {
        const serialized = typeof value === 'string' ? `"${value}"` : value;
        paramString += `"${key}":${serialized}`;
        if (index < paramEntries.length - 1) {
          paramString += ',';
        }
      });
    } else {
      paramString = 'null';
    }
    const url: string = encodeURI(this.BASE_API_URL + type + '/' + paramString);
    return await axios.get(url);
  }

  private async fetchDataAndReturn(
    lt: string | number,
    lid: string | number,
    sv: string | number,
    type: string = 'hgh',
  ): Promise<any> {
    try {
      const response = await this.genericFetchData(type, { LT: Number(lt), LID: Number(lid), SV: String(sv) });
      const data = response.data;
      return data;
    } catch (error: any) {
      console.error('=====================================');
      console.error('[Error] ', error.message);
      console.error('=====================================');
      return null;
    }
  }

  private async waitForBridgeSocket(): Promise<boolean> {
    const zone = zoneOf(this.BASE_API_URL);
    for (let attempt = 0; attempt < this.FILL_BRIDGE_WAIT_ATTEMPTS; attempt++) {
      if (!isSocketDown(await readBridgeStatus(this.BASE_API_URL), zone)) return true;
      Utils.logWarning(`The bridge socket of ${zone} is down, waiting before the fill`);
      await this.sleep(this.FILL_BRIDGE_POLL_MS);
    }
    return !isSocketDown(await readBridgeStatus(this.BASE_API_URL), zone);
  }

  private async waitForLootReset(): Promise<void> {
    const left = resetSettleLeftMs(Date.now(), this.resolveLootReset());
    if (left === 0) return;
    Utils.logMessage(` [info] The weekly loot reset is under way, the fill starts in ${Math.ceil(left / 1000)}s`);
    await this.sleep(left);
  }

  private async fetchFirstRankingPage(lt: number, levelCategory: number, sv: number): Promise<any> {
    let data = await this.fetchDataAndReturn(lt, levelCategory, sv);
    for (let retry = 0; retry < this.RANKING_FIRST_PAGE_RETRIES && data?.['return_code'] != '0'; retry++) {
      await new Promise((resolve) => setTimeout(resolve, 10000));
      data = await this.fetchDataAndReturn(lt, levelCategory, sv);
    }
    return data;
  }

  private rankingPageUrl(lt: string | number, levelCategory: string | number, sv: string | number): string {
    return this.BASE_API_URL + 'hgh' + `/"LT":${lt},"LID":${levelCategory},"SV":"${sv}"`;
  }

  private async fetchRankingPage(
    lt: string | number,
    levelCategory: string | number,
    sv: string | number,
    attempts: number,
    retryDelayMs: number,
    onRetry?: (response: any, attempt: number) => void,
  ): Promise<{ response: any; players: any[] }> {
    let response = await this.fetchDataAndReturn(lt, levelCategory, sv);
    let players = response?.content?.L ?? [];
    let attempt = 0;
    while (attempt < attempts && (response?.['return_code'] != '0' || !players || players.length === 0)) {
      onRetry?.(response, attempt);
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      response = await this.fetchDataAndReturn(lt, levelCategory, sv);
      players = response?.content?.L ?? [];
      attempt++;
    }
    return { response, players };
  }

  private mergeRankingSnapshot(infos: any): any[] {
    const key = infos['OID'].toString();
    this.playerLootAndMightPointHistoryList[key] = this.playerLootAndMightPointHistoryList[key] || [];
    const history = this.playerLootAndMightPointHistoryList[key];
    history[2] = infos['AID'];
    history[3] = infos['AN'];
    const AP = infos['AP'];
    if (AP && AP.length > 0) {
      history[4] = structuredClone(AP.filter((ap: number[]) => ap[0] === 0).map((ap: any[]) => [ap[2], ap[3], ap[4]]));
      history[13] = structuredClone(
        AP.filter((ap: number[]) => [1, 2, 3, 4].includes(ap[0])).map((ap: any[]) => [ap[0], ap[2], ap[3], ap[4]]),
      );
    }
    history[5] = infos['H'];
    history[6] = infos['RPT'];
    const now = new Date();
    history[14] = new Date(now.getTime() + Number(infos['RPT']) * 1000).toISOString();
    history[7] = infos['N'];
    history[8] = infos['L'];
    history[9] = infos['LL'];
    history[10] = infos['HF'];
    history[11] = infos['CF'];
    history[12] = infos['RRD'];
    history[15] = infos['AR'];
    history[16] = Number(infos['R']) === 1;
    return history;
  }

  private async genericFillHistory(
    args: { lt: number; increment: number; tableName: string; query: string; levelCategorySize: number },
    date: Date,
    eventName: string,
    successCallback: () => void | Promise<void>,
  ): Promise<void> {
    try {
      if (!this.CLICKHOUSE_CONFIG) throw new Error('ClickHouse configuration is missing.');
      const { lt, tableName, levelCategorySize } = args;
      const entities: { [key: string]: EventHistoryEntity } = {};
      Utils.logMessage('Database connection successful (' + eventName + ')');
      const currentDateFormatted = format(date, 'yyyy-MM-dd HH:mm:ss');

      for (let levelCategory = 1; levelCategory <= levelCategorySize; levelCategory++) {
        const outcome = await this.collectEventCategory(lt, levelCategory, levelCategorySize, eventName, entities);
        if (outcome === 'abort') return;
      }
      Utils.logMessage('Finished searching for all categories, starting insertion into the database for', eventName);

      const rows = this.buildEventHistoryRows(entities, lt.toString(), currentDateFormatted);

      try {
        await this.insertRowsClickHouse(tableName, rows);
      } catch (error) {
        Utils.logCritical('004', error, 'Error while inserting into player table for', eventName);
        this.DB_UPDATES.criticalErrors++;
        return;
      }

      await successCallback();
    } catch (error) {
      Utils.logCritical('007', error, 'Final error while processing statistics');
    }
  }

  private async collectEventCategory(
    lt: number,
    levelCategory: number,
    levelCategorySize: number,
    eventName: string,
    entities: { [key: string]: EventHistoryEntity },
  ): Promise<'abort' | 'next'> {
    Utils.logMessage('Starting to retrieve statistics for category', levelCategory, '(of', levelCategorySize + ')');
    let data = await this.fetchDataAndReturn(lt, levelCategory, 1);
    if (data?.['return_code'] != '0') {
      if (levelCategory == 1) {
        Utils.logMessage(' [info] No event active (0)');
        return 'abort';
      }
      const attempts = 3;
      let k = 0;
      while (k < attempts && data?.['return_code'] != '0') {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        data = await this.fetchDataAndReturn(lt, levelCategory, 1);
        k++;
      }
    }
    if (data?.['return_code'] != '0' || !data?.content?.LR) {
      /*
       * [PATCH #2512091]
       * In some cases, levelCategorySize can start at 2 (issue observed with bloodcrows)
       * Thus, we need to skip levelCategory 1 to avoid missing the entire event data...
       * [PATCH #2512161]
       * Same for war realms
       */
      if ((eventName === 'bloodcrows' || eventName === 'war realms') && levelCategory <= 2) {
        return 'next';
      }
      Utils.logMessage(' [info] No event active (1)');
      return 'abort';
    }
    const increment = (data?.content?.L ?? []).length;
    const startSV = Math.ceil(increment / 2);
    const max = data?.content?.LR ?? 50000;
    if (!max || Number(max) < 0) return 'next';

    if (!data?.content?.L) {
      Utils.logMessage('Url :', this.rankingPageUrl(lt, levelCategory, startSV));
      Utils.logMessage(JSON.stringify(data));
      Utils.logCritical('005', undefined, 'No players found for category', levelCategory);
      this.DB_UPDATES.criticalErrors++;
      return 'next';
    }

    const completed = await this.scanEventPages(lt, levelCategory, startSV, max, eventName, entities);
    if (!completed) return 'abort';
    Utils.logMessage('Finished searching for category', levelCategory, 'for', eventName);
    return 'next';
  }

  private async scanEventPages(
    lt: number,
    levelCategory: number,
    startSV: number,
    max: number,
    eventName: string,
    entities: { [key: string]: EventHistoryEntity },
  ): Promise<boolean> {
    const cursor = new RankingCursor(startSV);
    let j = 0;
    while (true) {
      const sv = cursor.sv;
      const { response, players } = await this.fetchRankingPage(lt, levelCategory, sv, 7, 2000);
      if (!players || players.length === 0) {
        Utils.logMessage('Url :', this.rankingPageUrl(lt, levelCategory, sv));
        Utils.logMessage('Nb:', j + ' players found on', max);
        Utils.logMessage('p:', JSON.stringify(response));
        Utils.logCritical('002-' + eventName, undefined, String.raw`/!\ No players found, but status is OK`);
        this.DB_UPDATES.criticalErrors++;
        return false;
      }
      if (!cursor.advance(players)) continue;
      const ids: number[] = [];
      for (const singleData of players) {
        if (this.CURRENT_ENV === 'development') Utils.stdoudInfo(j, max);
        try {
          ids.push(singleData[0]);
          const playerId = singleData[2]['OID'];
          entities[playerId.toString()] = {
            playerId: playerId,
            playerName: singleData[2]['N'],
            category: levelCategory,
            point: singleData[1],
            allianceId: singleData[2]['AID'],
            allianceName: singleData[2]['AN'],
          };
        } catch (error) {
          Utils.logMessage('Error while migrating to genericFillHistory', JSON.stringify(singleData));
          console.error(error);
          this.DB_UPDATES.criticalErrors++;
        }
        j++;
      }
      if (j >= max || ids.includes(max) || cursor.stalled) {
        Utils.logMessage(
          'Finished searching for category',
          levelCategory + ', ' + j + ' players found on',
          max + ' for',
          eventName,
        );
        this.warnSkippedRanks(cursor, eventName + ' category ' + levelCategory);
        return true;
      }
      if (j % 50 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
  }

  private warnSkippedRanks(cursor: RankingCursor, ranking: string): void {
    if (cursor.skippedRanks === 0) return;
    Utils.logWarning(` ${ranking}: ${cursor.skippedRanks} ranks were never answered and are missing`);
  }

  private buildEventHistoryRows(
    entities: { [key: string]: EventHistoryEntity },
    ltString: string,
    currentDateFormatted: string,
  ): Array<Record<string, unknown>> {
    const rows: Array<Record<string, unknown>> = [];
    for (const entity of Object.values(entities)) {
      if (!entity?.playerId) continue;
      const playerKey = entity.playerId.toString();
      this.playerEventPointHistoryList[playerKey] = this.playerEventPointHistoryList[playerKey] || {};
      this.playerEventPointHistoryList[playerKey][ltString] = entity.point;
      rows.push({ player_id: entity.playerId, point: entity.point, created_at: currentDateFormatted });
    }
    return rows;
  }

  private async fillMightPointsHistory(): Promise<void> {
    try {
      if (!this.CLICKHOUSE_CONFIG) throw new Error('ClickHouse configuration is missing.');
      const levelCategorySize: number = 6;
      const playerList: { [key: string]: MightRankingPlayer } = {};
      const currentDate = new Date();
      const currentDateFormatted = format(currentDate, 'yyyy-MM-dd HH:mm:ss');
      for (let levelCategory = 1; levelCategory <= levelCategorySize; levelCategory++) {
        const completed = await this.collectMightForCategory(levelCategory, levelCategorySize, playerList);
        if (!completed) return;
      }
      Utils.logMessage('Finished searching for all categories for might points, starting insertion into database');
      if (this.DB_UPDATES.criticalErrors > 0) {
        Utils.logMessage(' [KO] Error while retrieving data for might points');
        Utils.logMessage(
          'There were',
          this.DB_UPDATES.criticalErrors,
          'critical errors while retrieving data, skipping insertion to avoid corrupting the database',
        );
        return;
      }
      const rows: Array<Record<string, unknown>> = [];
      for (const player of Object.values(playerList)) {
        if (player?.uid && player.name) {
          rows.push({ player_id: player.uid, point: player.mightPoints, created_at: currentDateFormatted });
        }
      }
      try {
        await this.insertRowsClickHouse('player_might_history', rows);
      } catch (error) {
        Utils.logCritical('728', error, ' [KO] Error while adding mightPoints to ClickHouse');
        this.DB_UPDATES.criticalErrors++;
      }
    } catch (error) {
      Utils.logCritical('012', error, ' [KO] Final error occurred while processing statistics');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private async fillGloryHistory(): Promise<void> {
    if (this.DB_UPDATES.criticalErrors > 0) return;
    const createdAt = format(new Date(), 'yyyy-MM-dd HH:mm:ss');
    const rows = Object.entries(this.playerLootAndMightPointHistoryList).flatMap(([playerId, history]) => {
      if (!(Number(history[8]) >= GLORY_HISTORY_MIN_LEVEL)) return [];
      const currentFame = Number(history[11]) || 0;
      const highestFame = Number(history[10]) || 0;
      if (currentFame <= 0 && highestFame <= 0) return [];
      return [{ player_id: Number(playerId), point: currentFame, created_at: createdAt }];
    });
    try {
      await this.insertRowsClickHouse('player_glory_history', rows, { maxAttempts: 1 });
    } catch (error) {
      Utils.logMessage(' [warn] Glory history not stored:', String(error));
    }
  }

  private async collectMightForCategory(
    levelCategory: number,
    levelCategorySize: number,
    playerList: { [key: string]: MightRankingPlayer },
  ): Promise<boolean> {
    Utils.logMessage(
      'Starting to retrieve statistics for category',
      levelCategory + '(out of ' + levelCategorySize + ')',
    );
    const startSV = 1;
    const data = await this.fetchFirstRankingPage(6, levelCategory, startSV);
    if (data?.['return_code'] != '0') {
      Utils.logMessage(' [KO] Request failed for category', levelCategory);
      const messages = ['Url : ' + this.rankingPageUrl(6, levelCategory, startSV), JSON.stringify(data)];
      void this.stackTraceError('008', messages, true);
      return false;
    }
    const max = data?.content?.LR ?? 50000;
    Utils.logMessage('Request succeeded:', max, 'players found');
    if (!data?.content?.L || !max || Number(max) < 0) {
      Utils.logMessage('Url : ', this.rankingPageUrl(6, levelCategory, startSV));
      Utils.logMessage(JSON.stringify(data));
      Utils.logCritical('011', undefined, ' [KO] No players found for category', levelCategory);
      return true;
    }
    await this.scanMightPages(levelCategory, startSV, max, playerList);
    return true;
  }

  private async scanMightPages(
    levelCategory: number,
    startSV: number,
    max: number,
    playerList: { [key: string]: MightRankingPlayer },
  ): Promise<void> {
    const cursor = new RankingCursor(startSV);
    let j = 0;
    let c = true;
    while (c) {
      const sv = cursor.sv;
      const { response, players } = await this.fetchRankingPage(6, levelCategory, sv, 10, 10000);
      if (!players || players.length === 0) {
        this.reportEmptyMightPage(levelCategory, sv, j, max, players, response);
        c = false;
      } else if (cursor.advance(players)) {
        const ids = this.storeMightPage(players, playerList, j, max);
        j += players.length;
        if (j >= max || ids.includes(max) || cursor.stalled) {
          Utils.logMessage('Finished searching for category', levelCategory + ', ' + j + ' players found out of', max);
          c = false;
        }
        if (j % 100 === 0) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      if (this.isUncleanedLowMightPage(levelCategory, players)) {
        Utils.logMessage('Search stopped for IN1, level=' + levelCategory);
        c = false;
      }
    }
    this.warnSkippedRanks(cursor, 'might category ' + levelCategory);
  }

  // Specific issue on IN1 : server is not cleaned at all, so low players aren't taken into account
  private isUncleanedLowMightPage(levelCategory: number, players: any[]): boolean {
    return levelCategory === 1 && this.server === 'IN1' && players.length > 0 && players[0][2]['MP'] <= 35;
  }

  private reportEmptyMightPage(
    levelCategory: number,
    sv: number,
    scannedCount: number,
    max: number,
    players: any[],
    response: any,
  ): void {
    Utils.logMessage('Url : ', this.rankingPageUrl(6, levelCategory, sv));
    Utils.logMessage('Nb:', scannedCount + 'players found out of', max);
    if (players) Utils.logMessage('Players.length:' + players.length);
    Utils.logMessage(JSON.stringify(response));
    Utils.logCritical('009', undefined, ' [KO] No players found, but status is OK');
    this.DB_UPDATES.criticalErrors++;
  }

  private storeMightPage(
    players: any[],
    playerList: { [key: string]: MightRankingPlayer },
    scannedCount: number,
    max: number,
  ): number[] {
    const ids: number[] = [];
    let j = scannedCount;
    for (const player of players) {
      if (this.CURRENT_ENV === 'development') Utils.stdoudInfo(j, max);
      try {
        ids.push(player[0]);
        this.storeMightPlayer(player[2], playerList);
      } catch (error) {
        Utils.logCritical('052', error, ' [KO] Error while storing in playerMightHistoryList', JSON.stringify(player));
        this.DB_UPDATES.criticalErrors++;
      }
      j++;
    }
    return ids;
  }

  private storeMightPlayer(infos: any, playerList: { [key: string]: MightRankingPlayer }): void {
    const uid: number = infos['OID'];
    const mightPoints: number = infos['MP'];
    if (!mightPoints || mightPoints <= 0) return;

    const AP = infos['AP'];
    if (AP && AP.length > 0) {
      playerList[uid.toString()] = {
        uid: uid,
        name: infos['N'],
        allianceID: infos['AID'],
        allianceName: infos['AN'],
        mightPoints: mightPoints,
      };
    }
    this.mergeRankingSnapshot(infos)[1] = mightPoints;
  }

  private transformServerNameToEmoji(serverName: string): string {
    const server = serverName.toLowerCase().trim().replace(/\d*/g, '');
    return Utils.getDiscordEmojis().find((flagName) => flagName === ':flag_' + server + ':') || '(' + serverName + ')';
  }

  private formatValueForDiscord(value?: string | number): string {
    if (value === undefined || value === null) return '';
    const strValue = value.toString();
    return strValue.replace(/([\\_*~`>|@#[\]])/g, String.raw`\$1`);
  }

  private async fillLootHistory(): Promise<void> {
    try {
      if (!this.CLICKHOUSE_CONFIG) throw new Error('ClickHouse configuration is missing.');
      const levelCategorySize: number = 1;
      const playerList: { [key: string]: LootRankingPlayer } = {};
      Utils.logMessage(' Database connection successful (Loot Points)');
      const currentDate = new Date();
      const currentDateFormatted = format(currentDate, 'yyyy-MM-dd HH:mm:ss');

      for (let levelCategory = 1; levelCategory <= levelCategorySize; levelCategory++) {
        const completed = await this.collectLootForCategory(levelCategory, levelCategorySize, playerList);
        if (!completed) return;
      }
      Utils.logMessage(' End of search for all categories for loot');

      Utils.logMessage(' Beginning insertion of loot for players into the database');
      const rows: Array<Record<string, unknown>> = [];
      try {
        await this.unwrapLootCounters(playerList, currentDate);
        for (const player of Object.values(playerList)) {
          if (player?.uid && player.name) {
            rows.push({ player_id: player.uid, point: player.points, created_at: currentDateFormatted });
          }
        }
        await this.insertRowsClickHouse('player_loot_history', rows);
      } catch (error) {
        Utils.logCritical('726', error, ' [KO] Error while adding loot to ClickHouse');
        this.DB_UPDATES.criticalErrors++;
      }
    } catch (error) {
      Utils.logCritical('018', error, ' [KO] Final error while processing statistics');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private resolveServerKind(): string {
    if (this.serverKind === undefined) {
      try {
        this.serverKind = findScrapingServer(this.server)?.kind ?? '';
      } catch (error) {
        Utils.logMessage(' [warn] Cannot read the servers file:', (error as Error).message);
        this.serverKind = '';
      }
    }
    return this.serverKind;
  }

  private resolveApiServerName(): string {
    if (this.apiServerName === undefined) {
      try {
        this.apiServerName = findScrapingServer(this.server)?.server || this.server;
      } catch (error) {
        Utils.logMessage(' [warn] Cannot read the servers file:', (error as Error).message);
        this.apiServerName = this.server;
      }
    }
    return this.apiServerName;
  }

  private resolveLootReset(): LootReset | null {
    if (this.lootReset === undefined) {
      try {
        this.lootReset = findScrapingServer(this.server)?.lootReset ?? null;
      } catch (error) {
        Utils.logMessage(' [warn] Cannot read the servers file:', (error as Error).message);
        this.lootReset = null;
      }
    }
    return this.lootReset;
  }

  private async readRecentLoot(since: number): Promise<Map<number, LootReading[]>> {
    const rows = await this.selectRowsClickHouse<{ player_id: number; recent: [number, string][] }>(`
      SELECT player_id, arraySlice(arrayReverseSort(groupArray((toUnixTimestamp(created_at), point))), 1, 2) AS recent
      FROM player_loot_history
      WHERE created_at >= toDateTime(${Math.floor(since / 1000)})
      GROUP BY player_id
    `);
    return new Map(
      rows.map((row) => [
        Number(row.player_id),
        row.recent.map(([at, point]) => ({ at: Number(at) * 1000, point: Number(point) })),
      ]),
    );
  }

  private async unwrapLootCounters(playerList: { [key: string]: LootRankingPlayer }, now: Date): Promise<void> {
    const reset = this.resolveLootReset();
    if (reset === null) {
      Utils.logMessage(' [warn] No loot reset declared for', this.server, '- loot past 2^32 is stored modulo 2^32');
      return;
    }
    const recent = await this.readRecentLoot(lootWeekStart(now.getTime(), reset));
    const players = Object.values(playerList);
    const run = { at: now.getTime(), finishedAt: Date.now(), reset };
    const results = unwrapLootRun(
      players.map((player) => ({ raw: player.points, recent: recent.get(player.uid) ?? [] })),
      run,
    );
    const counts: Record<LootReadingKind, number> = {
      fresh: 0,
      counted: 0,
      wrapped: 0,
      'early-reset': 0,
      decreased: 0,
      refused: 0,
    };
    const moves: LootMove[] = [];
    for (const [index, player] of players.entries()) {
      const unwrapped = results[index];
      counts[unwrapped.kind]++;
      if (unwrapped.kind !== 'fresh' && unwrapped.kind !== 'counted') {
        const before = recent.get(player.uid)?.[0]?.point;
        moves.push({ player: player.uid, kind: unwrapped.kind, before, after: unwrapped.point });
      }
      player.points = unwrapped.point;
      this.playerLootAndMightPointHistoryList[player.uid.toString()][0] = unwrapped.point;
    }
    this.reportLootCounters(counts, moves);
  }

  private reportLootCounters(counts: Record<LootReadingKind, number>, moves: LootMove[]): void {
    const { 'early-reset': earlyReset, ...others } = counts;
    const record = {
      event: 'loot_counters',
      ...others,
      earlyReset,
      ...(moves.length > 0 ? { moves: moves.slice(0, GenericFetchAndSaveBackend.LOOT_MOVES_REPORTED) } : {}),
    };
    if (counts.refused === 0) {
      Utils.logRecord('info', record, 'Loot counters unwrapped');
      return;
    }
    Utils.logRecord(
      'warn',
      record,
      `${counts.refused} players would have gained 2^32 at once: wraps refused, check the declared loot reset`,
    );
  }

  private async collectLootForCategory(
    levelCategory: number,
    levelCategorySize: number,
    playerList: { [key: string]: LootRankingPlayer },
  ): Promise<boolean> {
    Utils.logMessage(
      ' Beginning retrieval of statistics for category ',
      levelCategory + '(out of ' + levelCategorySize + ')',
    );
    const startSV = 1;
    const data = await this.fetchFirstRankingPage(2, levelCategory, startSV);
    const max = data?.content?.LR ?? 50000;
    Utils.logMessage(' Request successful: ', max, 'players found');
    if (this.isEmptyLootRankingAfterReset(data)) {
      Utils.logMessage(' [warn] Nobody has looted since the weekly reset, no loot stored this hour');
      return true;
    }
    if (!data?.content?.L) {
      Utils.logMessage('Url : ', this.rankingPageUrl(2, levelCategory, startSV));
      Utils.logMessage(JSON.stringify(data));
      Utils.logCritical('017', undefined, ' [KO] No players found for category', levelCategory);
      return true;
    }

    const scanned = await this.scanPositiveLootPages(levelCategory, startSV, max, playerList);
    if (scanned === null) return false;

    try {
      await this.scanNegativeLootPages(levelCategory, scanned, playerList);
    } catch (error) {
      Utils.logCritical('027', error, 'Error while retrieving negative loot points');
    }
    return true;
  }

  private isEmptyLootRankingAfterReset(data: any): boolean {
    const reset = this.resolveLootReset();
    if (!reset || data?.['return_code'] != '0' || Number(data?.content?.LR) !== 0) return false;
    const now = Date.now();
    return now - lootWeekStart(now, reset) < GenericFetchAndSaveBackend.EMPTY_LOOT_RANKING_AFTER_RESET_MS;
  }

  private async scanPositiveLootPages(
    levelCategory: number,
    startSV: number,
    max: number,
    playerList: { [key: string]: LootRankingPlayer },
  ): Promise<number | null> {
    const cursor = new RankingCursor(startSV);
    let j = 0;
    let c = true;
    while (c) {
      const sv = cursor.sv;
      const { response, players } = await this.fetchRankingPage(2, levelCategory, sv, 10, 3000, (previous, attempt) =>
        this.logLootRetry(previous, levelCategory, sv, attempt),
      );
      if (!players || players.length === 0) {
        Utils.logMessage('Url : ', this.rankingPageUrl(2, levelCategory, sv));
        Utils.logMessage(JSON.stringify(response));
        Utils.logCritical('014', undefined, String.raw` /!\ There are no players found, but the status is OK`);
        this.DB_UPDATES.criticalErrors++;
        return null;
      }
      if (!cursor.advance(players)) continue;
      const ids = this.storeLootPage(players, playerList, j, max);
      j += players.length;
      c = !this.lootScanReachedEnd(players, ids, j, max, levelCategory) && !cursor.stalled;
      if (j % 50 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
    this.warnSkippedRanks(cursor, 'loot category ' + levelCategory);
    return j;
  }

  private storeLootPage(
    players: any[],
    playerList: { [key: string]: LootRankingPlayer },
    scannedCount: number,
    max: number,
  ): number[] {
    const ids: number[] = [];
    let j = scannedCount;
    for (const player of players) {
      if (this.CURRENT_ENV === 'development') Utils.stdoudInfo(j, max);
      try {
        ids.push(player[0]);
        this.storeLootPlayer(player, player[0], playerList);
      } catch (error) {
        Utils.logCritical('063', error, ' [KO] Error while storing in playerLootHistoryList', JSON.stringify(player));
        this.DB_UPDATES.criticalErrors++;
      }
      j++;
    }
    return ids;
  }

  private lootScanReachedEnd(
    players: any[],
    ids: number[],
    scannedCount: number,
    max: number,
    levelCategory: number,
  ): boolean {
    let reachedEnd = false;
    const lastPoints = players.at(-1)?.[1];
    if (players.length <= 0 || !lastPoints || lastPoints == 0) {
      reachedEnd = true;
      Utils.logMessage('Search for loot stopped due to a player with 0 points, players: ', scannedCount);
    }
    if (scannedCount >= max || ids.includes(max)) {
      Utils.logMessage(
        ' End of search for category',
        levelCategory + ', ' + scannedCount + 'players found out of',
        max,
      );
      reachedEnd = true;
    }
    return reachedEnd;
  }

  private async scanNegativeLootPages(
    levelCategory: number,
    scannedCount: number,
    playerList: { [key: string]: LootRankingPlayer },
  ): Promise<void> {
    Utils.logMessage(' [Info] Processing loot for players with negative points');
    const lastRank = await this.resolveNegativeLootStart(levelCategory);
    if (lastRank === null) return;
    const cursor = new ReverseRankingCursor(lastRank);
    let c = true;
    while (c) {
      const sv = cursor.sv;
      const { response, players } = await this.fetchRankingPage(2, levelCategory, sv, 3, 3000);
      if (!players || players.length === 0) {
        c = false;
        Utils.logMessage('Url : ', this.rankingPageUrl(2, levelCategory, sv));
        Utils.logMessage(JSON.stringify(response));
        Utils.logCritical('023', undefined, ' [KO] No players found');
      } else {
        c = this.storeNegativeLootPage(players, playerList, scannedCount, sv);
        cursor.advance(players);
        if (cursor.stalled) c = false;
      }
    }
  }

  private async resolveNegativeLootStart(levelCategory: number): Promise<number | null> {
    let data = await this.fetchDataAndReturn(2, levelCategory, 1);
    if (data?.['return_code'] != '0') {
      const attempts = 3;
      let k = 0;
      while (k < attempts && data?.['return_code'] != '0') {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        data = await this.fetchDataAndReturn(2, levelCategory, 1);
        k++;
      }
    }
    const maxNegative = data?.content?.LR;
    if (data?.['return_code'] != '0' || !maxNegative) {
      Utils.logMessage('Url : ', this.rankingPageUrl(2, levelCategory, maxNegative));
      Utils.logMessage(JSON.stringify(data));
      Utils.logCritical('026', undefined, ' [KO] The request failed for category', levelCategory);
      console.error('[KO] The request failed for category', levelCategory);
      return null;
    }
    return maxNegative;
  }

  private storeNegativeLootPage(
    players: any[],
    playerList: { [key: string]: LootRankingPlayer },
    scannedCount: number,
    maxNegative: number,
  ): boolean {
    let keepScanning = true;
    for (const player of players) {
      if (this.CURRENT_ENV === 'development') Utils.stdoudInfo(scannedCount, maxNegative);
      try {
        if (Number(player[1]) < 0) {
          const infos: any = player[2];
          Utils.logMessage(' [Info] Player with negative points found', infos['OID'], '(', infos['N'], ')');
          this.storeLootPlayer(player, -1, playerList);
        } else if (keepScanning) {
          keepScanning = false;
          Utils.logMessage('Stopping search for negative loot due to player with 0 points: ', scannedCount);
        }
      } catch (error) {
        Utils.logCritical('064', error, ' [KO] Error while storing in playerLootHistoryList', JSON.stringify(player));
      }
    }
    return keepScanning;
  }

  private storeLootPlayer(player: any[], rank: number, playerList: { [key: string]: LootRankingPlayer }): void {
    const points: number = lootCounterValue(Number(player[1]));
    const infos: any = player[2];
    const uid: number = infos['OID'];
    const mightPoints: number = infos['MP'];
    if (!mightPoints || mightPoints < 0) return;

    const AP = infos['AP'];
    if (AP && AP.length > 0) {
      playerList[uid.toString()] = {
        rank: rank,
        uid: uid,
        name: infos['N'],
        points: points,
        allianceID: infos['AID'],
        allianceName: infos['AN'],
        mightPoints: mightPoints,
      };
    }
    this.mergeRankingSnapshot(infos)[0] = points;
  }

  private logLootRetry(response: any, levelCategory: number, sv: number, attempt: number): void {
    if (this.CURRENT_ENV !== 'development') return;
    Utils.logMessage('Debug:');
    Utils.logMessage('Try n°', attempt + 1, 'for category', levelCategory, 'with i =', sv);
    Utils.logMessage('Url :', this.rankingPageUrl(2, levelCategory, sv));
    Utils.logMessage('Data :', JSON.stringify(response));
  }

  private async removePlayerFromDatabase(playerId: number): Promise<void> {
    const pgSqlQuery = `
      UPDATE players SET
        castles = '[]'::jsonb,
        castles_realm = '[]'::jsonb,
        alliance_id = NULL,
        might_current = 0,
        loot_current = 0,
        alliance_rank = NULL,
        honor = 0,
        current_fame = 0
      WHERE id = $1`;
    Utils.logMessage(' [Info] Deleting player', playerId);
    try {
      await this.pgSqlQuery(pgSqlQuery, [playerId]);
      Utils.logMessage(' [OK] Player deletion successful', playerId);
    } catch (error) {
      Utils.logCritical('019', error, ' [KO] Error while deleting player', playerId);
    }
  }

  private async updateAllianceName(
    allianceId: any,
    allianceName: any,
    currentAllianceName: string | null,
  ): Promise<void> {
    this.allianceUpdated[allianceId] = true;
    this.DB_UPDATES.alliancesUpdated++;
    const pgSqlQueryUpdateAllianceName = 'UPDATE alliances SET name = $1 WHERE id = $2';
    await this.pgSqlQuery(pgSqlQueryUpdateAllianceName, [allianceName, allianceId]);
    const pgSqlQueryInsertAllianceUpdateHistory = `
      INSERT INTO alliance_update_history (alliance_id, old_name, new_name)
      VALUES ($1, $2, $3)
    `;
    await this.pgSqlQuery(pgSqlQueryInsertAllianceUpdateHistory, [allianceId, currentAllianceName, allianceName]);
    this.customPlayersAttributesList['alliance_name_update_count'] =
      this.customPlayersAttributesList['alliance_name_update_count'] || 0;
    this.customPlayersAttributesList['alliance_name_update_count']++;
  }

  private async updatePlayerAlliance(
    playerId: number,
    allianceId: any,
    currentAllianceId: any,
    allianceName: any,
    currentAllianceName: any,
  ): Promise<void> {
    const pgSqlQueryUpdatePlayerAlliance = 'UPDATE players SET alliance_id = $1 WHERE id = $2';
    await this.pgSqlQuery(pgSqlQueryUpdatePlayerAlliance, [allianceId, playerId]);
    const pgSqlQueryInsertAllianceUpdateHistory = `
            INSERT INTO player_alliance_update (player_id, old_alliance_id, new_alliance_id, old_alliance_name, new_alliance_name)
            VALUES ($1, $2, $3, $4, $5)
        `;
    await this.pgSqlQuery(pgSqlQueryInsertAllianceUpdateHistory, [
      playerId,
      currentAllianceId,
      allianceId,
      currentAllianceName,
      allianceName,
    ]);
    this.customPlayersAttributesList['player_alliance_update_count'] =
      this.customPlayersAttributesList['player_alliance_update_count'] || 0;
    this.customPlayersAttributesList['player_alliance_update_count']++;
    this.DB_UPDATES.playersAllianceUpdated++;
  }

  private async addPlayerInDatabase(input: PlayerUpsertInput): Promise<void> {
    const { playerId, minimalist = false } = input;
    const allianceId = GenericFetchAndSaveBackend.nullIfNotPositive(input.allianceId);
    const player = this.currentPlayers.find((p) => p.playerId == playerId);

    if (!player) {
      await this.insertNewPlayer(input, allianceId);
      return;
    }
    await this.updateExistingPlayer(player, input, allianceId, minimalist);
  }

  private async insertNewPlayer(input: PlayerUpsertInput, allianceId: any): Promise<void> {
    const { playerId, playerName, allianceName } = input;
    const pgSqlQueryPlayer = `
      INSERT INTO players (id, name, alliance_id, might_current, might_all_time, loot_current, loot_all_time)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
    `;
    const values = [
      playerId,
      playerName,
      allianceId,
      GenericFetchAndSaveBackend.nullIfNotPositive(input.might_current),
      GenericFetchAndSaveBackend.nullIfNotPositive(input.might_all_time),
      GenericFetchAndSaveBackend.nullIfNotPositive(input.loot_current),
      GenericFetchAndSaveBackend.nullIfNotPositive(input.loot_all_time),
    ];
    try {
      await this.pgSqlQuery(pgSqlQueryPlayer, values);
      this.DB_UPDATES.playersCreated++;
    } catch (error: any) {
      if (error.code != '23503') return;
      try {
        await this.addAllianceInDatabase(allianceId, allianceName);
        await this.pgSqlQuery(pgSqlQueryPlayer, values);
        this.DB_UPDATES.playersCreated++;
      } catch (error) {
        Utils.logMessage('PlayerId:', playerId);
        Utils.logMessage('PlayerName:', playerName);
        Utils.logCritical('838', error, ' [KO] Error while adding player', playerId, '(name :', playerName, ')');
        this.DB_UPDATES.criticalErrors++;
      }
    }
  }

  private async updateExistingPlayer(
    player: PlayerDatabase,
    input: PlayerUpsertInput,
    allianceId: any,
    minimalist: boolean,
  ): Promise<void> {
    const { playerId, playerName, allianceName } = input;
    const currentAllianceId = GenericFetchAndSaveBackend.nullIfNotPositive(player.allianceId);
    const currentAllianceName = player.allianceName || null;

    await this.updatePlayerCastlesSafely(playerId, playerName, player.castles, input.castles ?? null);
    await this.renamePlayerIfChanged(playerId, playerName, player.playerName);
    if (minimalist) return;
    await this.movePlayerAllianceIfChanged(input, allianceId, currentAllianceId, currentAllianceName);

    if (
      allianceId &&
      currentAllianceId == allianceId &&
      currentAllianceName != allianceName &&
      !this.allianceUpdated[allianceId]
    ) {
      await this.renameAllianceSafely(
        playerId,
        playerName,
        allianceId,
        currentAllianceId,
        allianceName,
        currentAllianceName,
      );
    }
  }

  private async updatePlayerCastlesSafely(
    playerId: number,
    playerName: string,
    currentCastles: Castle[] | [],
    castles: any,
  ): Promise<void> {
    try {
      await this.updatePlayerCastles(playerId, currentCastles, castles || []);
    } catch (error) {
      Utils.logMessage('PlayerId:', playerId);
      Utils.logMessage('PlayerName:', playerName);
      Utils.logMessage('currentCastles:', currentCastles);
      Utils.logMessage('castles:', castles);
      Utils.logCritical(
        '077',
        error,
        ' [KO] Error while updating player castles',
        playerId,
        '(name :',
        playerName,
        ')',
      );
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private async renamePlayerIfChanged(playerId: number, playerName: string, currentPlayerName: string): Promise<void> {
    if (currentPlayerName == playerName || this.playerRenamedList[playerId]) return;
    try {
      this.playerRenamedList[playerId] = true;
      Utils.logMessage(
        ' [Info] Update player name',
        playerId,
        '(name :',
        playerName,
        ') - Old name :',
        currentPlayerName,
      );
      const pgSqlQueryUpdatePlayerName = 'UPDATE players SET name = $1 WHERE id = $2';
      const pgSqlQueryInsertPlayerNameUpdateHistory = `
        INSERT INTO player_name_update_history (player_id, old_name, new_name)
        VALUES ($1, $2, $3)
      `;
      await Promise.all([
        this.pgSqlQuery(pgSqlQueryUpdatePlayerName, [playerName, playerId]),
        this.pgSqlQuery(pgSqlQueryInsertPlayerNameUpdateHistory, [playerId, currentPlayerName, playerName]),
      ]);
      this.customPlayersAttributesList['player_name_update_count'] =
        this.customPlayersAttributesList['player_name_update_count'] || 0;
      this.customPlayersAttributesList['player_name_update_count']++;
    } catch (error) {
      Utils.logMessage('PlayerId:', playerId);
      Utils.logMessage('PlayerName:', playerName);
      Utils.logMessage('currentPlayerName:', currentPlayerName);
      Utils.logCritical('010', error, ' [KO] Error while updating player name', playerId, '(name :', playerName, ')');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private async movePlayerAllianceIfChanged(
    input: PlayerUpsertInput,
    allianceId: any,
    currentAllianceId: any,
    currentAllianceName: any,
  ): Promise<void> {
    const { playerId, playerName, allianceName } = input;
    if (currentAllianceId == allianceId) return;
    try {
      Utils.logMessage(
        ' [Info] Update player alliance',
        playerId,
        '(name :',
        playerName,
        ') - Old alliance :',
        currentAllianceId,
        'New alliance :',
        allianceId,
      );
      await this.updatePlayerAlliance(playerId, allianceId, currentAllianceId, allianceName, currentAllianceName);
    } catch (error: any) {
      if (!GenericFetchAndSaveBackend.isMissingAllianceError(error)) {
        this.DB_UPDATES.criticalErrors++;
        this.logAllianceMoveFailure('019', error, playerId, playerName, currentAllianceId, allianceId);
        return;
      }
      await this.retryAllianceMoveAfterCreation(input, allianceId, currentAllianceId, currentAllianceName);
    }
  }

  private async retryAllianceMoveAfterCreation(
    input: PlayerUpsertInput,
    allianceId: any,
    currentAllianceId: any,
    currentAllianceName: any,
  ): Promise<void> {
    const { playerId, playerName, allianceName } = input;
    try {
      await this.addAllianceInDatabase(allianceId, allianceName);
      await this.updatePlayerAlliance(playerId, allianceId, currentAllianceId, allianceName, currentAllianceName);
    } catch (error: any) {
      if (!GenericFetchAndSaveBackend.isMissingAllianceError(error)) return;
      this.logAllianceMoveFailure('091', error, playerId, playerName, currentAllianceId, allianceId);
    }
  }

  private logAllianceMoveFailure(
    identifier: string,
    error: unknown,
    playerId: number,
    playerName: string,
    currentAllianceId: any,
    allianceId: any,
  ): void {
    Utils.logMessage('PlayerId:', playerId);
    Utils.logMessage('PlayerName:', playerName);
    Utils.logMessage('OldAllianceId:', currentAllianceId);
    Utils.logMessage('NewAllianceId:', allianceId);
    Utils.logCritical(
      identifier,
      error,
      ' [KO] Error while updating player alliance',
      playerId,
      '(name :',
      playerName,
      ')',
    );
  }

  private async renameAllianceSafely(
    playerId: number,
    playerName: string,
    allianceId: any,
    currentAllianceId: any,
    allianceName: any,
    currentAllianceName: any,
  ): Promise<void> {
    try {
      Utils.logMessage(
        ' [Info] Update alliance name',
        playerId,
        '(name :',
        playerName,
        ') - Old name :',
        currentAllianceName,
        'New name :',
        allianceName,
      );
      await this.updateAllianceName(allianceId, allianceName, currentAllianceName);
    } catch (error) {
      Utils.logMessage('PlayerId:', playerId);
      Utils.logMessage('PlayerName:', playerName);
      Utils.logMessage('currentAllianceId:', currentAllianceId);
      Utils.logMessage('allianceId:', allianceId);
      Utils.logMessage('currentAllianceName:', currentAllianceName);
      Utils.logMessage('allianceName:', allianceName);
      Utils.logCritical('020', error, ' [KO] Error while updating alliance name', playerId, '(name :', playerName, ')');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private async addAllianceInDatabase(allianceId: any, allianceName: any): Promise<void> {
    const pgSqlQueryAlliance = 'INSERT INTO alliances (id, name) VALUES ($1, $2)';
    try {
      await this.pgSqlQuery(pgSqlQueryAlliance, [allianceId, allianceName]);
    } catch (error: any) {
      if (error.code != '23505') {
        this.DB_UPDATES.criticalErrors++;
        Utils.logCritical(
          '021',
          error,
          ' [KO] Error while inserting alliance',
          allianceId,
          '(name :',
          allianceName,
          ')',
        );
      }
    }
  }

  private async fillWarRealmsHistory(): Promise<void> {
    if (this.DB_UPDATES.criticalErrors > 0) {
      Utils.logMessage(' [KO] There are critical errors, stopping process');
      return;
    }
    const args = {
      lt: this.ENV_LT.war_realms,
      increment: 8,
      query: `
        INSERT INTO player_event_war_realms_history (player_id, category, point, created_at)
        VALUES (?, ?, ?, ?)
      `,
      tableName: 'player_event_war_realms_history',
      levelCategorySize: 5,
    };
    const date = new Date();
    const successCallback = async (): Promise<void> => {
      Utils.logMessage('War history inserted successfully');
      if (this.DB_UPDATES.criticalErrors === 0) await this.addEventTimestamp(date, 'player_event_war_realms_history');
    };
    await this.genericFillHistory(args, date, 'war realms', successCallback);
  }

  private async fillSamuraiHistory(): Promise<void> {
    if (this.DB_UPDATES.criticalErrors > 0) {
      Utils.logMessage(' [KO] There are critical errors, stopping process');
      return;
    }
    const args = {
      lt: this.ENV_LT.samurai,
      increment: 8,
      query: `
        INSERT INTO player_event_samurai_history (player_id, category, point, created_at)
        VALUES (?, ?, ?, ?)
      `,
      tableName: 'player_event_samurai_history',
      levelCategorySize: 5,
    };
    const date = new Date();
    const successCallback = async (): Promise<void> => {
      Utils.logMessage('Samurai history inserted successfully');
      if (this.DB_UPDATES.criticalErrors === 0) await this.addEventTimestamp(date, 'player_event_samurai_history');
    };
    await this.genericFillHistory(args, date, 'samurai', successCallback);
  }

  private async fillNomadsHistory(): Promise<void> {
    if (this.DB_UPDATES.criticalErrors > 0) {
      Utils.logMessage(' [KO] There are critical errors, stopping process');
      return;
    }
    const args = {
      lt: this.ENV_LT.nomad,
      increment: 8,
      query: `
        INSERT INTO player_event_nomad_history (player_id, category, point, created_at)
        VALUES (?, ?, ?, ?)
      `,
      tableName: 'player_event_nomad_history',
      levelCategorySize: 5,
    };
    const date = new Date();
    const successCallback = async (): Promise<void> => {
      Utils.logMessage('History of nomads inserted successfully');
      if (this.DB_UPDATES.criticalErrors === 0) await this.addEventTimestamp(date, 'player_event_nomad_history');
    };
    await this.genericFillHistory(args, date, 'nomads', successCallback);
  }

  private async fillBerimondKingdomHistory(): Promise<void> {
    if (this.DB_UPDATES.criticalErrors > 0) {
      Utils.logMessage(' [KO] There are critical errors, stopping process');
      return;
    }
    const args = {
      lt: this.ENV_LT.berimondKingdom,
      increment: 5,
      query: `
        INSERT INTO player_event_berimond_kingdom_history (player_id, category, point, created_at)
        VALUES (?, ?, ?, ?)
      `,
      tableName: 'player_event_berimond_kingdom_history',
      levelCategorySize: 4,
    };
    const date = new Date();
    const successCallback = async (): Promise<void> => {
      Utils.logMessage('History of berimond kingdoms inserted successfully');
      if (this.DB_UPDATES.criticalErrors === 0)
        await this.addEventTimestamp(date, 'player_event_berimond_kingdom_history');
    };
    await this.genericFillHistory(args, date, 'berimond kingdoms', successCallback);
  }

  /**
   * Fetches the details of a single alliance
   *
   * @param allianceId - The alliance to fetch
   * @returns The `ain` response, or null if every attempt failed
   */
  private async fetchAllianceInfo(allianceId: number): Promise<AxiosResponse<any> | null> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.genericFetchData('ain', { AID: allianceId });
      } catch (error) {
        Utils.logMessage(
          ' [KO] Error fetching alliance',
          allianceId,
          '- attempt',
          attempt + '/' + maxAttempts,
          ':',
          String(error),
        );
        if (attempt === maxAttempts) {
          return null;
        }
        await this.sleep(1000 * attempt);
      }
    }
    return null;
  }

  private async bulkUpdateAlliance(allianceIds: Set<number>): Promise<void> {
    Utils.logMessage('Starting bulkUpdateAlliance insertions...');
    const allianceToUpdates = [];
    const batchSize = 25;
    const currentAlliancesMap = new Map(this.currentAlliances.map((a) => [a.allianceId, a]));

    for (const allianceId of allianceIds) {
      const response = await this.fetchAllianceInfo(allianceId);
      if (!response?.data?.content?.A) {
        Utils.logMessage(' [KO] No alliance data for alliance', allianceId);
        continue;
      }
      const data = response.data.content.A;
      const allianceDescription: string = data.D;
      const allianceLanguage: string = data.ALL;
      const autoJoinEnabled: boolean = data.IA !== 0;
      const isIslandKingAlliance: boolean = data.KA !== 0;
      const isSearchingAlliance: boolean = data.IS !== 0;
      const currentAlliance = currentAlliancesMap.get(allianceId);

      if (
        currentAlliance?.auto_join_enabled !== autoJoinEnabled ||
        currentAlliance.description !== allianceDescription ||
        currentAlliance.language !== allianceLanguage ||
        currentAlliance.is_island_king !== isIslandKingAlliance ||
        currentAlliance.is_searching_alliance !== isSearchingAlliance
      ) {
        allianceToUpdates.push({
          allianceId,
          oldDescription: currentAlliance?.description ?? null,
          new: !currentAlliance,
          autoJoinEnabled,
          isIslandKingAlliance,
          isSearchingAlliance,
          allianceLanguage,
          allianceDescription,
        });
      }
    }

    const createdAt = new Date();

    Utils.logMessage('Preparing database bulk insertion of ' + allianceToUpdates.length + 'items...');

    for (let i = 0; i < allianceToUpdates.length; i += batchSize) {
      const batch = allianceToUpdates.slice(i, i + batchSize);
      try {
        Utils.logMessage('[bulkUpdateAlliance] : Insert new batch : ' + i);
        await Promise.all(
          batch.map(async (allianceToUpdate) => {
            const pgSqlAllianceUpdateQuery = `
              UPDATE alliances
              SET
                is_searching_alliance = $1,
                auto_join_enabled = $2,
                is_island_king = $3,
                language = $4,
                description = $5
              WHERE id = $6
            `;

            await this.pgSqlQuery(pgSqlAllianceUpdateQuery, [
              allianceToUpdate.isSearchingAlliance,
              allianceToUpdate.autoJoinEnabled,
              allianceToUpdate.isIslandKingAlliance,
              allianceToUpdate.allianceLanguage,
              allianceToUpdate.allianceDescription,
              allianceToUpdate.allianceId,
            ]);

            if (
              currentAlliancesMap.get(allianceToUpdate.allianceId) &&
              allianceToUpdate.oldDescription !== allianceToUpdate.allianceDescription
            ) {
              const pgSqlAllianceHistoryQuery = `
                INSERT INTO alliance_description_history
                (
                  alliance_id,
                  old_description,
                  new_description,
                  created_at
                )
                VALUES
                ($1, $2, $3, $4)
              `;

              await this.pgSqlQuery(pgSqlAllianceHistoryQuery, [
                allianceToUpdate.allianceId,
                allianceToUpdate.oldDescription,
                allianceToUpdate.allianceDescription,
                createdAt,
              ]);
            }
          }),
        );
      } catch (error) {
        Utils.logMessage('Error during bulkUpdateAlliance : ' + error);
        Utils.logMessage('Skipping');
      }
    }

    Utils.logMessage('Finished bulkUpdateAlliance insertions');
  }

  private async fillBloodcrowHistory(): Promise<void> {
    if (this.DB_UPDATES.criticalErrors > 0) {
      Utils.logMessage(' [KO] There are critical errors, stopping process');
      return;
    }
    const args = {
      lt: this.ENV_LT.bloodcrow,
      increment: 8,
      query: `
        INSERT INTO player_event_bloodcrow_history (player_id, category, point, created_at)
        VALUES (?, ?, ?, ?)
      `,
      tableName: 'player_event_bloodcrow_history',
      levelCategorySize: 5,
    };
    const date = new Date();
    const successCallback = async (): Promise<void> => {
      Utils.logMessage('History of bloodcrows inserted successfully');
      if (this.DB_UPDATES.criticalErrors === 0) await this.addEventTimestamp(date, 'player_event_bloodcrow_history');
    };
    await this.genericFillHistory(args, date, 'bloodcrows', successCallback);
  }

  private async addEventTimestamp(date: Date, tableName: string): Promise<void> {
    if (!this.CLICKHOUSE_CONFIG) throw new Error('ClickHouse configuration is missing.');
    try {
      await this.insertRowsClickHouse('event_dates', [
        { table_name: tableName, created_at: format(date, 'yyyy-MM-dd HH:mm:ss') },
      ]);
    } catch (error) {
      Utils.logCritical('467', error, 'Error while adding event timestamp for table', tableName);
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private askConfirmation(question: string): Promise<boolean> {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    return new Promise((resolve) => {
      rl.question(question, (answer) => {
        resolve(answer.trim().toLowerCase() === 'y' || answer.trim().toLowerCase() === 'yes');
        rl.close();
      });
      rl.on('close', () => resolve(false));
    });
  }

  private async bulkUpdatePlayers(updates: Record<number, any[]>): Promise<void> {
    await this.pgSqlQuery(`
      CREATE TEMP TABLE tmp_players_update (
        id INTEGER PRIMARY KEY,
        might_current BIGINT,
        loot_current BIGINT,
        might_all_time BIGINT,
        loot_all_time BIGINT,
        alliance_rank SMALLINT,
        castles JSONB,
        castles_realm JSONB,
        honor INTEGER,
        max_honor INTEGER,
        remaining_peace_time INTEGER,
        level SMALLINT,
        legendary_level SMALLINT,
        highest_fame NUMERIC(20, 0),
        current_fame NUMERIC(20, 0),
        remaining_relocation_time INTEGER,
        peace_disabled_at TIMESTAMP DEFAULT NULL,
        is_ruin BOOLEAN NOT NULL DEFAULT FALSE
      );
    `);
    const CHUNK_SIZE = 3000;
    const columns = [
      'id',
      'might_current',
      'loot_current',
      'might_all_time',
      'loot_all_time',
      'alliance_rank',
      'castles',
      'castles_realm',
      'honor',
      'max_honor',
      'remaining_peace_time',
      'level',
      'legendary_level',
      'highest_fame',
      'current_fame',
      'remaining_relocation_time',
      'peace_disabled_at',
      'is_ruin',
    ];
    const nbColumns = columns.length;
    const insertValues: any[][] = [];
    for (const [key, data] of Object.entries(updates)) {
      const playerId = Number(key);
      const loot_current = data[0] || 0;
      const might_current = data[1] || 0;
      const castles = data[4] ? JSON.stringify(data[4]) : null;
      const castles_realm = data[13] ? JSON.stringify(data[13]) : null;
      const honor = data[5] || 0;
      const remaining_peace_time = data[6] || 0;
      const level = data[8] || 0;
      const legendaryLevel = data[9] || 0;
      const highestFame = data[10] || 0;
      const currentFame = data[11] || 0;
      const remainingRelocationTime = data[12] || 0;
      const peaceDisabledAt = Number(remaining_peace_time) > 0 ? (data[14] ?? null) : null;
      const alliance_rank = Number(data[15]) >= 0 && Number(data[15]) <= 100 ? Number(data[15]) : null;
      const isRuin = data[16] === true;
      insertValues.push([
        playerId,
        might_current,
        loot_current,
        might_current,
        loot_current,
        alliance_rank,
        castles,
        castles_realm,
        honor,
        honor,
        remaining_peace_time,
        level,
        legendaryLevel,
        highestFame,
        currentFame,
        remainingRelocationTime,
        peaceDisabledAt,
        isRuin,
      ]);
    }
    Utils.logMessage('Chunk array...');
    const chunks = this.chunkArray(insertValues, CHUNK_SIZE);
    Utils.logMessage('Loop chunks...');
    for (const chunk of chunks) {
      const valuesClause = chunk
        .map((_, rowIndex) => {
          const start = rowIndex * nbColumns + 1;
          const placeholders = new Array(nbColumns).fill(0).map((_, colIndex) => `$${start + colIndex}`);
          return `(${placeholders.join(', ')})`;
        })
        .join(', ');
      const flatValues = chunk.flat();
      const query = `
        INSERT INTO tmp_players_update (${columns.join(', ')})
        VALUES ${valuesClause}
      `;
      Utils.logMessage('Inserting chunk of size', chunk.length);
      await this.pgSqlQuery(query, flatValues);
    }
    await this.recordPlayerStateChanges();
    Utils.logMessage('Update players table with temporary data');
    await this.pgSqlQuery(`
      UPDATE players p
      SET
        loot_current = tmp.loot_current,
        might_current = tmp.might_current,
        loot_all_time = GREATEST(COALESCE(p.loot_all_time, 0), tmp.loot_all_time),
        might_all_time = GREATEST(COALESCE(p.might_all_time, 0), tmp.might_all_time),
        alliance_rank = tmp.alliance_rank,
        castles = tmp.castles,
        castles_realm = tmp.castles_realm,
        honor = tmp.honor,
        max_honor = GREATEST(COALESCE(p.max_honor, 0), tmp.max_honor),
        remaining_peace_time = tmp.remaining_peace_time,
        level = GREATEST(COALESCE(p.level, 0), tmp.level),
        legendary_level = GREATEST(COALESCE(p.legendary_level, 0), tmp.legendary_level),
        highest_fame = GREATEST(COALESCE(p.highest_fame, 0), tmp.highest_fame),
        current_fame = tmp.current_fame,
        remaining_relocation_time = tmp.remaining_relocation_time,
        peace_disabled_at = tmp.peace_disabled_at,
        is_ruin = tmp.is_ruin,
        updated_at = CURRENT_TIMESTAMP
      FROM tmp_players_update tmp
      WHERE p.id = tmp.id
        `);
  }

  private async recordPlayerStateChanges(): Promise<void> {
    try {
      const recorded = await this.pgSqlQuery(RECORD_PLAYER_STATE_CHANGES);
      await this.pgSqlQuery(PRUNE_PLAYER_STATE_HISTORY);
      Utils.logMessage('Player state changes recorded:', recorded?.rowCount ?? 0);
    } catch (error) {
      Utils.logWarning('Player state changes not recorded:', Utils.describeError(error));
    }
  }

  private async fillPlayerAquamarineData(): Promise<void> {
    try {
      if (this.DB_UPDATES.criticalErrors > 0) {
        Utils.logMessage(' [KO] There are critical errors, stopping the process');
        return;
      }

      if (!this.CLICKHOUSE_CONFIG) {
        throw new Error('ClickHouse configuration is missing.');
      }

      // Only process players that have aquamarine realm AP data (index 4)
      const eligiblePlayerIds = Object.keys(this.playerLootAndMightPointHistoryList)
        .map(Number)
        .filter((playerId) => {
          const realmAp = this.playerLootAndMightPointHistoryList[playerId][13];
          return realmAp?.length > 0 && realmAp.some((ap: any[]) => ap[0] === 4);
        });

      Utils.logMessage('Number of players to update with aquamarine', eligiblePlayerIds.length);

      const EID = 102;

      const fetchDate = new Date();
      const collected_at = new Date(fetchDate).toISOString().slice(0, 19).replace('T', ' ');
      const allRows: any[] = [];
      const limit = pLimit(5);

      await Promise.all(
        eligiblePlayerIds.map((playerId) =>
          limit(async () => {
            try {
              const response = await this.genericFetchData('gpe', {
                PID: playerId,
                EID,
              });

              if (!response?.data?.content) {
                Utils.logMessage(' [KO] No data returned for player', playerId);
                return;
              }
              const { PST = [], AMT: cargoAmt = 0, PE = 0 } = response.data.content;
              if (PE !== 1) {
                Utils.logMessage(' [KO] Player has not entered', playerId);
                return;
              }

              for (const item of PST) {
                if (!item) continue;
                allRows.push({
                  player_id: playerId,
                  metric_id: Number(item.PSI),
                  value: Number(item.AMT ?? 0),
                  collected_at,
                });
              }

              // Cargo points
              allRows.push({
                player_id: playerId,
                metric_id: 100,
                value: Number(cargoAmt ?? 0),
                collected_at,
              });
            } catch (error) {
              Utils.logMessage(`Error while fetching aquamarine data for player ${playerId}`);
              console.error(error);
            }
          }),
        ),
      );

      if (allRows.length === 0) {
        Utils.logMessage('No player_metrics rows to insert');
        return;
      }
      try {
        await this.insertRowsClickHouse('player_metrics', allRows);
        Utils.logMessage(`Inserted ${allRows.length} player_metrics rows for ${eligiblePlayerIds.length} players`);
      } catch (error) {
        Utils.logCritical('104', error, 'Error while bulk-inserting player metrics');
        this.DB_UPDATES.criticalErrors++;
      }
    } catch (error) {
      Utils.logCritical('103', error, 'Error updating player aquamarine data');

      this.DB_UPDATES.criticalErrors++;
    }
  }

  private async updatePlayersMightAndLoot(): Promise<void> {
    try {
      if (this.DB_UPDATES.criticalErrors > 0) {
        Utils.logMessage(' [KO] There are critical errors, stopping the process');
        return;
      }
      Utils.logMessage(' Database connection successful');
      const keys = Object.keys(this.playerLootAndMightPointHistoryList);
      const length = keys.length;
      let j = 0;
      const dbConnectionLimit = Number(this.PGSQL_CONFIG?.['max']) || 5;
      let targetLimit: number = 1;
      if (dbConnectionLimit > 20) {
        targetLimit = 20;
      } else if (dbConnectionLimit > 10) {
        targetLimit = 10;
      } else {
        targetLimit = 5;
      }
      const limit = pLimit(targetLimit);
      const insertionPromises: Promise<void>[] = [];
      const updates: Record<number, any[]> = {};
      const allianceIds: Set<number> = new Set<number>();
      for (const key of keys) {
        const playerId = Number(key);
        const loot_current = this.playerLootAndMightPointHistoryList[key][0] || 0;
        const might_current = this.playerLootAndMightPointHistoryList[key][1] || 0;
        const allianceId = this.playerLootAndMightPointHistoryList[key][2] || null;
        allianceIds.add(allianceId);
        const allianceName = this.playerLootAndMightPointHistoryList[key][3] || null;
        let ap = this.playerLootAndMightPointHistoryList[key][4] || null;
        let realmAp = this.playerLootAndMightPointHistoryList[key][13] || null;
        const honor = this.playerLootAndMightPointHistoryList[key][5] || 0;
        const rpt = this.playerLootAndMightPointHistoryList[key][6] || 0;
        const playerName = this.playerLootAndMightPointHistoryList[key][7] || null;
        const level = this.playerLootAndMightPointHistoryList[key][8] || 0;
        const legendaryLevel = this.playerLootAndMightPointHistoryList[key][9] || 0;
        const highestFame = this.playerLootAndMightPointHistoryList[key][10] || 0;
        const currentFame = this.playerLootAndMightPointHistoryList[key][11] || 0;
        const remainingRelocationTime = this.playerLootAndMightPointHistoryList[key][12];
        const peaceDisabledAt = Number(rpt) > 0 ? this.playerLootAndMightPointHistoryList[key][14] : null;
        const allianceRank = this.playerLootAndMightPointHistoryList[key][15];
        const isRuin = this.playerLootAndMightPointHistoryList[key][16];
        updates[playerId] = [
          loot_current, // loot_current
          might_current, // might_current
          allianceId, // alliance_id
          allianceName, // alliance_name
          ap, // castles/outposts
          honor, // honor
          rpt, // rpt
          playerName, // player_name
          level, // level
          legendaryLevel, // legendary_level
          highestFame, // highest_fame
          currentFame, // current_fame
          remainingRelocationTime, // remaining_relocation_time
          realmAp, // realm castles
          peaceDisabledAt, // peace_disabled_at
          allianceRank, // alliance rank
          isRuin, // is_ruin
        ];
        const targetedPlayer = this.currentPlayers.find((p) => p.playerId == playerId);
        const shouldInsert =
          !targetedPlayer ||
          (targetedPlayer && targetedPlayer.allianceId != allianceId) ||
          (targetedPlayer && targetedPlayer.allianceName != allianceName) ||
          (targetedPlayer && targetedPlayer.playerName != playerName) ||
          (targetedPlayer &&
            this.getCastleMovements(
              playerId,
              targetedPlayer.castles,
              this.playerLootAndMightPointHistoryList[key][4] || null,
            ).length > 0);
        if (shouldInsert) {
          const promise = limit(() =>
            this.addPlayerInDatabase({
              playerId,
              playerName,
              allianceId,
              allianceName,
              might_current,
              might_all_time: null,
              loot_current,
              loot_all_time: null,
              castles: ap,
            }),
          );
          insertionPromises.push(promise);
          j++;
        }
      }
      Utils.logMessage('Number of players to update (1):', j);
      Utils.logMessage('Updating players...');
      await Promise.all(insertionPromises);
      Utils.logMessage('Number of players to update (2):', length);
      Utils.logMessage('Updating players...');
      await this.bulkUpdatePlayers(updates);
      Utils.logMessage('Player updates completed successfully!');
      Utils.logMessage('Power and loot points updates completed successfully');
      Utils.logMessage('Number of players updated:', j);
      Utils.logMessage('Updating alliance history...');
      await this.bulkUpdateAlliance(allianceIds);
    } catch (error) {
      Utils.logCritical('099', error, 'Error updating player power and loot points');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private async refreshInactivePlayer(id: number): Promise<void> {
    try {
      const url: string = encodeURI(this.BASE_API_URL + 'gdi' + `/"PID":${id}`);
      const response = await axios.get(url);
      const data = response.data;
      if (data?.content) {
        const player = data.content;
        if (player?.['O']) {
          await this.applyInactivePlayerRefresh(id, player['O']);
        } else {
          await this.removePlayerFromDatabase(id);
        }
      } else if (Number(data?.return_code) === this.GDI_PLAYER_NOT_FOUND) {
        Utils.logMessage(' [Info] The game no longer knows this player, removing it from database', id);
        await this.removePlayerFromDatabase(id);
      } else if (data?.error === 'Timeout') {
        Utils.logWarning('Inactive player refresh skipped, the game did not answer in time:', id);
      }
    } catch (error) {
      Utils.logWarning('Inactive player refresh skipped, the bridge did not answer:', id, Utils.describeError(error));
    }
  }

  private async applyInactivePlayerRefresh(id: number, o: Record<string, any>): Promise<void> {
    const allianceId = o['AID'] || null;
    const allianceName = o['AN'] || null;
    const might_current = o['MP'] || 0;
    const loot_current = o['P'] || 0;
    const playerName = o['N'];
    const rpt = o['RPT'] || 0;
    const level = o['L'] || 0;
    const legendaryLevel = o['LL'] || 0;
    const honor = o['H'] || 0;
    const targetDateISO = new Date(Date.now() + rpt * 1000).toISOString();
    let ap = o['AP'] || null;
    if (ap && ap.length > 0) {
      ap = o['AP'].filter((entry: number[]) => entry[0] === 0).map((entry: any[]) => [entry[2], entry[3], entry[4]]);
    }
    if (!ap) ap = null;

    await this.addPlayerInDatabase({
      playerId: id,
      playerName,
      allianceId,
      allianceName,
      might_current,
      might_all_time: null,
      loot_current,
      loot_all_time: null,
      castles: ap,
    });

    const pgQuery = `
      UPDATE players
      SET
        might_current = $1,
        loot_current = $2,
        might_all_time = GREATEST(COALESCE(might_all_time, 0), $3),
        loot_all_time = GREATEST(COALESCE(loot_all_time, 0), $4),
        castles = $5,
        honor = $6,
        max_honor = GREATEST(COALESCE(max_honor, 0), $7),
        remaining_peace_time = $8,
        level = GREATEST(COALESCE(level, 0), $9),
        legendary_level = GREATEST(COALESCE(legendary_level, 0), $10),
        peace_disabled_at = $11,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $12
    `;
    await this.pgSqlQuery(pgQuery, [
      might_current,
      loot_current,
      might_current,
      loot_current,
      JSON.stringify(ap),
      honor,
      honor,
      rpt,
      level,
      legendaryLevel,
      targetDateISO,
      id,
    ]);
  }

  private async updateInactivePlayers(): Promise<void> {
    try {
      if (Object.keys(this.playerLootAndMightPointHistoryList).length < 100) {
        Utils.logMessage(' [-1] Not enough players to update inactive players');
        return;
      } else if (this.DB_UPDATES.criticalErrors > 0) {
        Utils.logMessage(' [KO] There are critical errors, stopping the process updateInactivePlayers');
        return;
      }

      Utils.logMessage(' Database connection successful');
      const pgPoolForIn1 = this.server === 'IN1' ? 'AND might_current > 35' : '';
      const pgSqlQuery = `
        SELECT id
        FROM players
        WHERE updated_at < NOW() - INTERVAL '24 hours'
        AND castles IS NOT NULL
        ${pgPoolForIn1}
      `;
      const result = await this.pgSqlQuery(pgSqlQuery);
      const ids = result.rows.map((row: { id: any }) => row.id);
      Utils.logMessage('Number of inactive players to update:', ids.length);
      for (const id of ids) {
        await this.refreshInactivePlayer(id);
      }
    } catch (error) {
      Utils.logCritical('100', error, 'Error updating inactive players');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private async updateServerStatistics(): Promise<void> {
    try {
      if (this.DB_UPDATES.criticalErrors > 0) {
        Utils.logMessage('There are critical errors, stopping the process updateServerStatistics');
        return;
      }
      if (
        !this.playerLootAndMightPointHistoryList ||
        Object.keys(this.playerLootAndMightPointHistoryList).length === 0
      ) {
        this.DB_UPDATES.criticalErrors++;
        Utils.logMessage('There is no player data, stopping the process updateServerStatistics');
        return;
      }
      Utils.logMessage(' Connection to the database successful');
      const query = `SELECT * FROM server_statistics ORDER BY created_at DESC LIMIT 1`;
      const result = await this.pgSqlQuery(query);
      const lastStats = result.rows[0];
      const playerLootAndMightPointHistoryListWithMoreThanOneCastle = Object.fromEntries(
        Object.entries(this.playerLootAndMightPointHistoryList).filter(
          ([, val]) => val[4] && val[4].length > 0 && (!val[6] || val[6] < 60 * 60 * 24 * 63),
        ),
      );
      const playersCount = Object.keys(playerLootAndMightPointHistoryListWithMoreThanOneCastle).length;
      const playerLootMightEntries: [number, any[]][] = Object.entries(
        playerLootAndMightPointHistoryListWithMoreThanOneCastle,
      ).map(([key, val]) => [Number(key), val]);
      const playerEventValues = Object.values(this.playerEventPointHistoryList);
      const avgMight = (
        playerLootMightEntries.reduce((acc, [, val]) => Number(acc ?? 0) + Number(val[1] ?? 0), 0) / playersCount
      ).toFixed(8);
      const avgLoot = (
        playerLootMightEntries.reduce((acc, [, val]) => Number(acc ?? 0) + Number(val[0] ?? 0), 0) / playersCount
      ).toFixed(8);
      const avgHonor = (
        playerLootMightEntries.reduce((acc, [, val]) => Number(acc ?? 0) + Number(val[5] ?? 0), 0) / playersCount
      ).toFixed(8);
      const avgLevel = (
        playerLootMightEntries.reduce(
          (acc, [, val]) => Number(acc ?? 0) + Number(val[8] ?? 0) + Number(val[9] ?? 0),
          0,
        ) / playersCount
      ).toFixed(8);
      const alliancesCount = new Set(
        playerLootMightEntries.map(([, val]) => val[2]).filter((id) => id !== undefined && id !== -1),
      ).size;
      this.customPlayersAttributesList['alliances_count'] = alliancesCount;
      // We get the number of players who are in protection and who are not new players (level >= 11)
      const playersInPeace = playerLootMightEntries.filter(
        ([, val]) => val[6] && val[6] > 0 && val[6] < 60 * 60 * 24 * 63 && val[8] && val[8] >= 11,
      ).length;
      const playersWhoChangedAlliance = this.customPlayersAttributesList['player_alliance_update_count'] || 0;
      const playersWhoChangedName = this.customPlayersAttributesList['player_name_update_count'] || 0;
      const totalMight = playerLootMightEntries.reduce((acc, [, val]) => Number(acc ?? 0) + Number(val[1] ?? 0), 0);
      const totalLoot = playerLootMightEntries.reduce((acc, [, val]) => Number(acc ?? 0) + Number(val[0] ?? 0), 0);
      const totalHonor = playerLootMightEntries.reduce((acc, [, val]) => Number(acc ?? 0) + Number(val[5] ?? 0), 0);
      // Might
      const maxMightEntry = playerLootMightEntries
        .filter(
          ([, val]) =>
            val?.[1] !== undefined && val[1] !== null && !Number.isNaN(Number(val[1])) && Number(val[1]) >= 0,
        )
        .reduce<[number, any[]]>(
          (maxEntry, currentEntry) => (Number(currentEntry[1][1]) > Number(maxEntry[1][1]) ? currentEntry : maxEntry),
          [0, [0, 0]],
        );
      const maxMight = Number(maxMightEntry[1][1]);
      const maxMightPlayerId = maxMightEntry[0] || null;
      // Loot
      const maxLootEntry = playerLootMightEntries
        .filter(
          ([, val]) => val[0] !== undefined && val[0] !== null && !Number.isNaN(Number(val[0])) && Number(val[0]) >= 0,
        )
        .reduce<[number, any[]]>(
          (maxEntry, currentEntry) => (Number(currentEntry[1][0]) > Number(maxEntry[1][0]) ? currentEntry : maxEntry),
          [0, [0, 0]],
        );
      const maxLoot = Number(maxLootEntry[1][0]);
      const maxLootPlayerId = maxLootEntry[0] || null;
      const variationMight = totalMight - (lastStats ? lastStats.total_might : 0);
      const variationLoot = totalLoot - (lastStats ? lastStats.total_loot : 0);
      const variationHonor = totalHonor - (lastStats ? lastStats.total_honor : 0);
      const alliancesChangedName = this.customPlayersAttributesList['alliance_name_update_count'] || 0;
      const LtEventsSet = new Set(playerEventValues.flatMap((event) => Object.keys(event)));
      const eventsCount = LtEventsSet.size;
      const eventsTop3Names: Record<string, { id: string; point: number }[]> = {};
      for (const event of LtEventsSet) {
        const eventPlayers: { id: string; point: number | null }[] = Object.entries(this.playerEventPointHistoryList)
          .map(([playerId, events]) => ({ id: playerId, point: events[event] ?? null }))
          .filter((player) => player.point !== null)
          .sort((a, b) => (b.point ?? 0) - (a.point ?? 0));
        const p: { id: string; point: number }[] = eventPlayers.slice(0, 3).map((player) => ({
          id: player.id,
          point: player.point ?? 0,
        }));
        eventsTop3Names[event] = p;
      }
      const eventsParticipationRate: Record<string, [number, number]> = {};
      for (const event of LtEventsSet) {
        const eventPlayers = Object.entries(this.playerEventPointHistoryList)
          .map(([playerId, events]) => ({ id: playerId, point: events[event] ?? null }))
          .filter((player) => player.point !== null && player.point > 0);
        eventsParticipationRate[event] = [eventPlayers.length, eventPlayers.length / playersCount];
      }
      const eventNomadPoints = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.nomad] || 0),
        0,
      );
      const eventWarRealmsPoints = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.war_realms] || 0),
        0,
      );
      const eventBloodcrowPoints = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.bloodcrow] || 0),
        0,
      );
      const eventSamuraiPoints = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.samurai] || 0),
        0,
      );
      //const eventBerimondInvasionPoints = Object.values(this.playerEventPointHistoryList).reduce((acc, val) => acc + (val[this.ENV_LT.berimondInvasion] || 0), 0);
      const eventBerimondKingdomPoints = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.berimondKingdom] || 0),
        0,
      );
      const eventNomadPlayers = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.nomad] ? 1 : 0),
        0,
      );
      const eventWarRealmsPlayers = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.war_realms] ? 1 : 0),
        0,
      );
      const eventBloodcrowPlayers = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.bloodcrow] ? 1 : 0),
        0,
      );
      const eventSamuraiPlayers = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.samurai] ? 1 : 0),
        0,
      );
      //const eventBerimondInvasionPlayers = Object.values(this.playerEventPointHistoryList).reduce((acc, val) => acc + (val[this.ENV_LT.berimondInvasion] ? 1 : 0), 0);
      const eventBerimondKingdomPlayers = playerEventValues.reduce(
        (acc, val) => Number(acc ?? 0) + (val[this.ENV_LT.berimondKingdom] ? 1 : 0),
        0,
      );
      // SQL Query
      const pgServerStatsQuery = `
        INSERT INTO server_statistics (
          avg_might,
          avg_loot,
          avg_honor,
          avg_level,
          players_count,
          alliance_count,
          players_in_peace,
          players_who_changed_alliance,
          players_who_changed_name,
          total_might,
          total_loot,
          total_honor,
          variation_might,
          variation_loot,
          variation_honor,
          alliances_changed_name,
          events_count,
          events_top_3_names,
          events_participation_rate,
          event_nomad_points,
          event_war_realms_points,
          event_bloodcrow_points,
          event_samurai_points,
          event_berimond_kingdom_points,
          event_nomad_players,
          event_war_realms_players,
          event_bloodcrow_players,
          event_samurai_players,
          event_berimond_kingdom_players,
          max_might,
          max_loot,
          max_might_player_id,
          max_loot_player_id
        )
        VALUES ($1, $2, $3, $4,
          $5, $6, $7, $8,
          $9, $10, $11, $12,
          $13, $14, $15, $16,
          $17, $18, $19, $20,
          $21, $22, $23, $24,
          $25, $26, $27, $28,
          $29, $30, $31, $32,
          $33)
        `;
      const params = [
        avgMight,
        avgLoot,
        avgHonor,
        avgLevel,
        playersCount,
        alliancesCount,
        playersInPeace,
        playersWhoChangedAlliance,
        playersWhoChangedName,
        totalMight,
        totalLoot,
        totalHonor,
        variationMight,
        variationLoot,
        variationHonor,
        alliancesChangedName,
        eventsCount,
        JSON.stringify(eventsTop3Names),
        JSON.stringify(eventsParticipationRate),
        eventNomadPoints,
        eventWarRealmsPoints,
        eventBloodcrowPoints,
        eventSamuraiPoints,
        eventBerimondKingdomPoints,
        eventNomadPlayers,
        eventWarRealmsPlayers,
        eventBloodcrowPlayers,
        eventSamuraiPlayers,
        eventBerimondKingdomPlayers,
        maxMight || 0,
        maxLoot || 0,
        maxMightPlayerId || null,
        maxLootPlayerId || null,
      ];
      Utils.logMessage('[debug] Server statistics params:', params);
      Utils.logMessage('maxMightPlayerId:', maxMightPlayerId);
      Utils.logMessage('maxLootPlayerId:', maxLootPlayerId);
      Utils.logMessage('[end debug] Server statistics params');
      //await this.connection.execute(ServerStatsQuery, params);
      await this.pgSqlQuery(pgServerStatsQuery, params);
      Utils.logMessage('PostgreSQL: Updating server statistics...');
    } catch (error) {
      Utils.logCritical('103', error, 'Error updating server statistics');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private getCastleMovements(
    playerId: number,
    parsedCurrentCastles: Castle[],
    parsedNewCastles: Castle[],
  ): CastleMovement[] {
    return castleMovements(playerId, parsedCurrentCastles, parsedNewCastles, (type, key) =>
      this.isCapture(type) ? this.previousCastleOwner(key, playerId) : null,
    );
  }

  private isCapture(castleType: number): boolean {
    return isCapture(castleType, Date.now(), this.resolveLootReset()?.timezone ?? null);
  }

  private previousCastleOwner(castleKey: string, playerId: number): number | null {
    if (this.castleOwnersSource !== this.currentPlayers) {
      this.castleOwners = new Map();
      for (const player of this.currentPlayers) {
        if (!Array.isArray(player.castles)) continue;
        for (const [x, y, type] of player.castles) this.castleOwners.set(`${x},${y},${type}`, player.playerId);
      }
      this.castleOwnersSource = this.currentPlayers;
    }
    const owner = this.castleOwners.get(castleKey);
    return owner !== undefined && owner !== playerId ? owner : null;
  }

  private async updatePlayerCastles(
    playerId: number,
    parsedCurrentCastles: Castle[],
    parsedNewCastles: Castle[],
  ): Promise<void> {
    const movements = this.getCastleMovements(playerId, parsedCurrentCastles, parsedNewCastles);
    if (movements.length > 0) {
      Utils.logMessage('Castle movements detected for player', playerId, ':', movements);
      await this.insertMovements(movements);
    }
  }

  private async insertMovements(movements: CastleMovement[]): Promise<void> {
    try {
      for (const move of movements) await this.insertMovement(move);
    } catch (error) {
      Utils.logCritical('104', error, 'Error inserting castle movements');
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private async insertMovement(move: CastleMovement): Promise<void> {
    const values = [
      move.player_id,
      move.castle_type,
      move.movement_type,
      move.position_x_old || null,
      move.position_y_old || null,
      move.position_x_new || null,
      move.position_y_new || null,
    ];
    if (this.movementsHavePreviousOwner) {
      try {
        await this.pgSqlQuery(
          `INSERT INTO player_castle_movements_history (player_id, castle_type, movement_type, position_x_old, position_y_old, position_x_new, position_y_new, previous_owner_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [...values, move.previous_owner_id ?? null],
        );
        return;
      } catch (error: any) {
        if (error?.code !== '42703') throw error;
        this.movementsHavePreviousOwner = false;
        Utils.logMessage('[warn] player_castle_movements_history has no previous_owner_id column, writing without it');
      }
    }
    await this.pgSqlQuery(
      `INSERT INTO player_castle_movements_history (player_id, castle_type, movement_type, position_x_old, position_y_old, position_x_new, position_y_new)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      values,
    );
  }

  private async getDatabasePlayers(): Promise<{ players: PlayerDatabase[]; alliances: AllianceDatabase[] }> {
    if (this.DB_UPDATES.criticalErrors > 0) {
      Utils.logMessage(' [KO] There are critical errors, stopping the process getDatabasePlayers');
      return { players: [], alliances: [] };
    }
    Utils.logMessage('Database connection successful');
    const pgQuery = `
      SELECT
        P.id as player_id,
        P.alliance_id,
        P.name AS player_name,
        P.castles,
        A.name AS alliance_name,
        A.is_searching_alliance,
        A.auto_join_enabled,
        A.is_island_king,
        A.language,
        A.description
      FROM players P
      LEFT JOIN alliances A
      ON P.alliance_id = A.id
    `;

    const result = await this.pgSqlQuery(pgQuery);
    const rows = result.rows;

    const players: PlayerDatabase[] = [];
    const alliancesMap = new Map<number, AllianceDatabase>();

    rows.forEach((row: any) => {
      // Player
      players.push({
        playerId: row.player_id,
        allianceId: row.alliance_id,
        playerName: row.player_name,
        allianceName: row.alliance_name,
        castles: row.castles ?? [],
      });

      // Alliance
      if (row.alliance_id !== null && !alliancesMap.has(row.alliance_id)) {
        alliancesMap.set(row.alliance_id, {
          allianceId: row.alliance_id,
          is_searching_alliance: row.is_searching_alliance,
          auto_join_enabled: row.auto_join_enabled,
          language: row.language,
          description: row.description,
          is_island_king: row.is_island_king,
        });
      }
    });
    const alliances = Array.from(alliancesMap.values());
    return { players, alliances };
  }

  private async clearParameters(): Promise<void> {
    Utils.logMessage('Database connection successful');
    const pgQuery = `
      UPDATE parameters
      SET value = NULL
      WHERE identifier <> ALL($1::text[])
    `;
    await this.pgSqlQuery(pgQuery, [
      [this.DUNGEON_DISCOVERY_PARAMETER, this.DUNGEON_SCAN_PARAMETER, PLAYERS_WRITE_LOCK_PARAMETER],
    ]);
  }

  private async holdPlayersWriteLock(): Promise<pg.Client | null> {
    if (!this.PGSQL_CONFIG) return null;
    const client = new pg.Client(this.PGSQL_CONFIG);
    client.on('error', (error) => Utils.logMessage(' [WARN] Players write lock connection lost:', error.message));
    await client.connect();
    await client.query('SELECT pg_advisory_lock($1)', [PLAYERS_WRITE_LOCK_KEY]);
    await this.upsertParameter(PLAYERS_WRITE_LOCK_PARAMETER, 1);
    return client;
  }

  private async releasePlayersWriteLock(client: pg.Client | null): Promise<void> {
    if (!client) return;
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [PLAYERS_WRITE_LOCK_KEY]);
    } catch {}
    await client.end().catch(() => undefined);
  }

  /**
   * Records a parameter whose row is not part of the seeded set, creating it on first run
   */
  private async upsertParameter(
    identifier: string,
    value: number,
    runQuery: (sql: string, params: any[]) => Promise<unknown> = (sql, params) => this.pgSqlQuery(sql, params),
  ): Promise<void> {
    const pgQuery = `
      INSERT INTO parameters (id, identifier, value, updated_at)
      SELECT COALESCE(MAX(id), 0) + 1, $1, $2, NOW() FROM parameters
      ON CONFLICT (identifier)
      DO UPDATE SET value = EXCLUDED.value,
        updated_at = NOW()
    `;
    await runQuery(pgQuery, [identifier, value]);
  }

  private async updateParameter(identifier: string, value: number): Promise<void> {
    const pgQuery = `
      UPDATE parameters
      SET value = $1,
        updated_at = NOW()
      WHERE identifier = $2
    `;
    await this.pgSqlQuery(pgQuery, [value, identifier]);
  }

  private async executeCustomEventHistory(
    eventName: 'Beyond the Horizon' | 'Outer Realms',
    tableEventName: string,
    tableEventHistoryName: string,
    lt: number,
    increment: number = 10,
    levelCategory: number = 6,
    dryRunInsert: boolean = false,
  ): Promise<number> {
    try {
      Utils.logMessage(' Executing custom event history for', eventName);
      if (!this.PGSQL_CONFIG) {
        Utils.logMessage(' [KO] No database connection, stopping the process executeCustomEventHistory');
        return -1;
      }
      const start = Date.now();
      const pgQuery = `
        SELECT event_num, player_name, level, point, rank
        FROM ${tableEventHistoryName}
        WHERE event_num = (
          SELECT MAX(event_num)
          FROM ${tableEventHistoryName}
        )
        ORDER BY point DESC
        LIMIT 10
      `;
      const result = await this.pgSqlQuery(pgQuery);
      const lastEventNum = result.rows.length > 0 ? result.rows[0].event_num : 0;
      const eventNum = lastEventNum + 1;
      const startSV = Math.ceil(increment / 2);

      const data = await this.fetchCustomEventHeader(lt, levelCategory, startSV);
      if (!data) return -1;

      const max = data?.content?.LR ?? 50000;
      if (!max || Number(max) < 0 || !data?.content?.L) {
        Utils.logMessage(' [info] No data found for event ' + eventName);
        return -1;
      }
      const content = data.content.L;
      if ((await this.checkEventAlreadyExists(content, result.rows, 'trace')) && !dryRunInsert) {
        Utils.logMessage(' [info] No new event to fill');
        return -1;
      }
      Utils.logMessage(' [info] New event to fill');
      if (!dryRunInsert) {
        await this.pgSqlQuery(
          `
              INSERT INTO ${tableEventName} (event_num, collect_date, fr, igh, top1_player_id, top1_player_score)
              VALUES ($1, $2, $3, $4, $5, $6)
            `,
          [eventNum, new Date(), data?.content?.FR, data?.content?.IGH, content[0][2]['OID'], content[0][1]],
        );
        await this.recordEventVariant(tableEventName, eventNum, eventName);
      }

      const entities: Record<string, any> = {};
      const playersFound = await this.scanCustomEventPages(lt, levelCategory, startSV, max, eventName, entities);
      if (playersFound === null) return -1;
      Utils.logMessage(' [info] Total players found for the event of ' + eventName + ': ' + playersFound);

      const entries = Object.entries(entities);
      if (!dryRunInsert) await this.resolveRealPlayerIds(entries);

      Utils.logMessage(' [info] Insertion of players into the database for event ' + eventName);
      const invalidPlayerIdCount = await this.insertCustomEventRows(
        tableEventHistoryName,
        entries,
        eventNum,
        dryRunInsert,
      );

      if (!dryRunInsert) {
        Utils.logMessage(' [info] Insertion of event data for ' + eventName + ' completed successfully');
        await this.logToLoki({
          job: 'event-history-scraper-' + eventName.toLowerCase().replace(/\s/g, '-'),
          level: 'info',
          data: {
            game: this.eventGame,
            playersAdded: entries.length,
            invalidPlayerIds: invalidPlayerIdCount,
            eventNum: eventNum,
            durationMs: Date.now() - start,
          },
        });
      }
      await this.notifyCustomEventOnDiscord(eventName, entities, entries.length, eventNum);
      return 0;
    } catch (error) {
      Utils.logCritical('099', error, 'Error while filling event history for ' + eventName);
      this.DB_UPDATES.criticalErrors++;
      return -1;
    }
  }

  private async recordEventVariant(
    tableEventName: string,
    eventNum: number,
    eventName: CustomEventName,
  ): Promise<void> {
    try {
      const response = await this.genericFetchData(PREVIOUS_RUN_COMMAND, null);
      const settingId =
        Number(response.data?.return_code) === 0 ? readPreviousRunSettingId(response.data?.content, eventName) : null;
      if (settingId === null) {
        Utils.logWarning(` [warn] No previous run setting for ${eventName}, event ${eventNum} keeps no variant`);
        return;
      }
      await this.pgSqlQuery(`UPDATE ${tableEventName} SET setting_id = $1 WHERE event_num = $2`, [settingId, eventNum]);
    } catch (error) {
      Utils.logWarning(` [warn] Could not record the variant of ${eventName} event ${eventNum}:`, error);
    }
  }

  private async fetchCustomEventHeader(lt: number, levelCategory: number, sv: number): Promise<any> {
    let data = await this.fetchDataAndReturn(lt, levelCategory, sv);
    if (data?.['return_code'] != '0') {
      if (sv < 10) {
        Utils.logMessage(' [info] Invalid event');
        return null;
      }
      const attempts = 3;
      let k = 0;
      while (k < attempts && data?.['return_code'] != '0') {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        data = await this.fetchDataAndReturn(lt, levelCategory, sv);
        k++;
      }
    }
    if (data?.['return_code'] != '0' || !data?.content?.LR) {
      Utils.logMessage(' [info] Invalid event');
      return null;
    }
    return data;
  }

  private async scanCustomEventPages(
    lt: number,
    levelCategory: number,
    startSV: number,
    max: number,
    eventName: string,
    entities: Record<string, any>,
  ): Promise<number | null> {
    const cursor = new RankingCursor(startSV);
    let pages = 0;
    while (true) {
      const sv = cursor.sv;
      const { response, players } = await this.fetchRankingPage(lt, levelCategory, sv, 7, 2000);
      if (!players || players.length === 0) {
        Utils.logMessage('Url :', this.rankingPageUrl(lt, levelCategory, sv));
        Utils.logMessage('Nb:', Object.keys(entities).length + 'players found on', max);
        Utils.logMessage('p:', JSON.stringify(response));
        Utils.logCritical('002-' + eventName, undefined, String.raw`/!\ No players found, but status OK`);
        this.DB_UPDATES.criticalErrors++;
        return null;
      }
      if (!cursor.advance(players)) continue;
      for (const singleData of players) {
        this.collectCustomEventEntry(singleData, entities);
      }
      const collected = Object.keys(entities).length;
      if (this.CURRENT_ENV === 'development') Utils.stdoudInfo(collected, max);
      const reachedLast = players.some((row: any[]) => Number(row[0]) >= max);
      if (collected >= max || reachedLast || cursor.stalled) {
        Utils.logMessage(
          ' [info] End of search for category',
          levelCategory + ', ' + collected + 'players found on',
          max + 'for',
          eventName,
        );
        this.warnSkippedRanks(cursor, eventName);
        return collected;
      }
      if (++pages % 5 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
  }

  private collectCustomEventEntry(singleData: any, entities: Record<string, any>): void {
    try {
      const playerId = singleData[2]['OID'];
      const parts = String(singleData[2]['N']).split('_');
      entities[playerId.toString()] = {
        rank: singleData[0],
        playerId: playerId,
        playerName: parts.slice(0, -1).join('_'),
        point: singleData[1],
        server: parts.at(-1),
        level: singleData[2]['L'],
        legendaryLevel: singleData[2]['LL'],
        allianceName: singleData[2]['AN'] || null,
      };
    } catch (error) {
      Utils.logMessage(' [error] Migration error:', JSON.stringify(singleData));
      console.error(error);
      this.DB_UPDATES.criticalErrors++;
    }
  }

  private async resolveRealPlayerIds(entries: [string, any][]): Promise<void> {
    const serverEntities = new Map<string, any[]>();
    for (const [, entity] of entries) {
      if (!serverEntities.has(entity.server)) {
        serverEntities.set(entity.server, []);
      }
      serverEntities.get(entity.server)?.push(entity);
    }
    for (const [server, entitiesForServer] of serverEntities.entries()) {
      Utils.logMessage(' [info] Processing server:', server);
      await this.attachRealPlayerIds(server, entitiesForServer);
    }
  }

  private async attachRealPlayerIds(server: string, entitiesForServer: any[]): Promise<void> {
    if (!this.PGSQL_CONFIG) return;
    let dbConn: pg.Pool | null = server === 'FR1' ? this.getPool() : null;
    let tempPool: pg.Pool | null = null;
    try {
      if (!dbConn) {
        const dbName = this.eventDatabaseName(server);
        if (!dbName) return;
        const exists = await this.pgSqlQuery('SELECT 1 FROM pg_database WHERE datname=$1', [dbName]);
        if (!exists.rowCount) return;
        tempPool = new pg.Pool({
          user: this.PGSQL_CONFIG.user,
          password: this.PGSQL_CONFIG.password,
          host: this.PGSQL_CONFIG.host,
          port: this.PGSQL_CONFIG.port,
          database: dbName,
          max: 1,
          idleTimeoutMillis: 10_000,
          connectionTimeoutMillis: 15_000,
          allowExitOnIdle: true,
        });
        dbConn = tempPool;
        Utils.logMessage(' [info] Connected to database for server:', server);
      }
      const names = entitiesForServer.map((e: { playerName: any }) => e.playerName);
      Utils.logMessage(' [info] Count: ' + names.length + ' players to process for server ' + server);
      const res = await dbConn.query(
        `SELECT n AS name, MIN(p.id) AS id FROM unnest($1::text[]) n LEFT JOIN players p ON p.name = n GROUP BY n;`,
        [names],
      );
      Utils.logMessage(' [info] Retrieval of real player_ids completed');
      const nameToId = new Map(res.rows.map((r) => [r.name, r.id]));
      Utils.logMessage(' [info] Number of real player_ids retrieved:', nameToId.size);
      for (const entity of entitiesForServer) {
        entity.realPlayerId = nameToId.get(entity.playerName);
      }
    } finally {
      if (tempPool) {
        await tempPool.end().catch((error) => {
          Utils.logMessage(' [WARN] Error closing temporary PostgreSQL pool for ' + server + ':', error);
        });
      }
    }
  }

  private async insertCustomEventRows(
    tableEventHistoryName: string,
    entries: [string, any][],
    eventNum: number,
    dryRunInsert: boolean,
  ): Promise<number> {
    const batchSize = 3000;
    let invalidPlayerIdCount = 0;
    for (let i = 0; i < entries.length; i += batchSize) {
      const chunk = entries.slice(i, i + batchSize);
      const insertValues: any[] = [];
      const valuesPlaceholders: string[] = [];
      let paramIndex = 1;
      for (const [playerId, entity] of chunk) {
        if (Number.isNaN(Number(playerId))) {
          Utils.logMessage(' [info] Invalid player ID:', playerId);
          invalidPlayerIdCount++;
          continue;
        }
        const { server, level, legendaryLevel, point, rank, realPlayerId, playerName, allianceName } = entity;
        valuesPlaceholders.push(
          `($${paramIndex}, $${paramIndex + 1}, $${paramIndex + 2}, $${paramIndex + 3}, $${paramIndex + 4}, $${paramIndex + 5}, $${paramIndex + 6}, $${paramIndex + 7}, $${paramIndex + 8})`,
        );
        insertValues.push(eventNum, realPlayerId, server, level, legendaryLevel, point, rank, playerName, allianceName);
        paramIndex += 9;
      }
      if (!dryRunInsert && insertValues.length > 0) {
        const insertQuery = `
                INSERT INTO ${tableEventHistoryName}
                  (event_num, player_id, server, level, legendary_level, point, rank, player_name, alliance_name)
                VALUES
                  ${valuesPlaceholders.join(',\n')}
              `;
        Utils.logMessage(
          ` [info] Insertion of batch of ${insertValues.length / 9} players (batch ${Math.floor(i / batchSize) + 1})`,
        );
        await this.pgSqlQuery(insertQuery, insertValues);
      }
    }
    return invalidPlayerIdCount;
  }

  private async notifyCustomEventOnDiscord(
    eventName: 'Beyond the Horizon' | 'Outer Realms',
    entities: Record<string, any>,
    playersCount: number,
    eventNum: number,
  ): Promise<void> {
    try {
      const top10Players = Object.values(entities)
        .sort((a, b) => b.point - a.point)
        .slice(0, 10);
      const discordMessage = this.getDiscordApiMessageBody(
        eventName,
        playersCount,
        eventNum,
        top10Players,
        this.readPlayerIdCodes(),
      );
      await this.sendDiscordNotification(discordMessage);
    } catch (error) {
      Utils.logMessage('Error while sending Discord notification for event ' + eventName);
      Utils.logMessage(error);
    }
  }

  private discordPlayerName(
    player: { server: string; realPlayerId: number; playerName: string },
    playerIdCodes: Map<string, string>,
  ): string {
    const name = this.formatValueForDiscord(player.playerName);
    const code = playerIdCodes.get(String(player.server).toUpperCase());
    if (!player.realPlayerId || !code) return name;
    return maskedLink(name, fromDiscord(`${this.SITE_URL}/player/${player.realPlayerId}${code}`));
  }

  private get eventGame(): OuterRealmsGame {
    return outerRealmsGameOf(this.server);
  }

  private eventDatabaseName(server: string): string | null {
    if (this.eventGame === 'ep') return GenericFetchAndSaveBackend.eventServerDatabaseName(server);
    this.e4kEventServers ??= readE4kEventServers();
    return this.e4kEventServers.get(server.toUpperCase())?.database || null;
  }

  private readPlayerIdCodes(): Map<string, string> {
    try {
      if (this.eventGame === 'e4k') return GenericFetchAndSaveBackend.e4kEventPlayerIdCodes();
      return readPublicPlayerIdCodes();
    } catch (error) {
      Utils.logMessage(' [WARN] Servers file unreadable, the Discord ranking will carry no player links:', error);
      return new Map();
    }
  }

  private async checkEventAlreadyExists(
    fetchedData: any[],
    existingEntries: { event_num: number; player_name: string; level: number; point: number; rank: number }[],
    logLevel: string,
  ): Promise<boolean> {
    const existingSet = new Set(
      existingEntries.map((entry) => `${entry.player_name}|${entry.level}|${entry.point}|${entry.rank}`),
    );
    if (logLevel === 'trace')
      Utils.logMessage(' [trace] Existing entries:', JSON.stringify(Array.from(existingSet).slice(0, 10)));
    const comparable = fetchedData.filter((entry) => Number(entry[0]) <= existingEntries.length);
    if (comparable.length === 0) return false;
    for (const entry of comparable) {
      const playerName = entry[2]['N'].split('_').slice(0, -1).join('_');
      const level = entry[2]['L'];
      const point = entry[1];
      const rank = entry[0];
      const key = `${playerName}|${level}|${point}|${rank}`;
      if (logLevel === 'trace') Utils.logMessage(' [trace] Checking entry:', key);
      if (!existingSet.has(key)) {
        if (logLevel === 'trace') {
          Utils.logMessage(` [trace] Entry not found in existing records: ${key}`);
        }
        return false; // Found a non-matching entry
      }
    }
    if (logLevel === 'trace') Utils.logMessage(' [trace] All entries match existing records');
    return true; // All entries match
  }

  private isTransientPgError(error: any): boolean {
    const message = String(error?.message ?? '');
    return GenericFetchAndSaveBackend.PG_TRANSIENT_ERRORS.some((pattern) => message.includes(pattern));
  }

  private async pgSqlQuery(query: string, params: any[] = [], attempts: number = 3): Promise<any> {
    let lastError: any;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await this.getPool().query(query, params);
      } catch (error: any) {
        lastError = error;
        if (!this.isTransientPgError(error) || attempt === attempts) {
          break;
        }
        const delayMs = 5000 * attempt;
        Utils.logMessage(
          ` [WARN] Transient PostgreSQL error (attempt ${attempt}/${attempts}), retrying in ${delayMs}ms:`,
          error.message,
        );
        await this.sleep(delayMs);
      }
    }
    if (this.isTransientPgError(lastError)) {
      Utils.logCritical('999', lastError, ' [CRITICAL] PostgreSQL query failed after all retries');
      this.DB_UPDATES.criticalErrors++;
    }
    throw lastError;
  }

  private generateTraceId(): string {
    return crypto.randomUUID().replace(/-/g, '');
  }

  private generateSpanId(): string {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }

  private formatAttribute(value: any): {
    stringValue?: string;
    intValue?: number;
    doubleValue?: number;
    boolValue?: boolean;
  } {
    if (typeof value === 'number') {
      if (Number.isInteger(value)) {
        return { intValue: value };
      }
      return { doubleValue: value };
    }
    if (typeof value === 'boolean') {
      return { boolValue: value };
    }
    return { stringValue: String(value) };
  }

  private async logToClickHouse({
    server,
    startTime,
    endTime,
    playersCreated = 0,
    alliancesCreated = 0,
    playersAllianceUpdated = 0,
    alliancesUpdated = 0,
    criticalErrors = 0,
    playerCount = 0,
    allianceCount = 0,
  }: {
    server: string;
    startTime: Date;
    endTime: Date;
    playersCreated?: number;
    alliancesCreated?: number;
    playersAllianceUpdated?: number;
    alliancesUpdated?: number;
    criticalErrors?: number;
    playerCount?: number;
    allianceCount?: number;
  }): Promise<void> {
    const durationMs = endTime.getTime() - startTime.getTime();
    try {
      await this.insertRowsClickHouse(
        'logs.scrapes',
        [
          {
            server,
            timestamp: Math.floor(endTime.getTime() / 1000),
            durationMs,
            playersCreated,
            alliancesCreated,
            playersAllianceUpdated,
            alliancesUpdated,
            criticalErrors,
            playerCount,
            allianceCount,
          },
        ],
        { maxAttempts: 2 },
      );
    } catch (err: any) {
      console.error('ClickHouse insert error:', err.message);
    }
  }

  private async logToTempo({
    name = 'scrape',
    server,
    startTime,
    endTime,
    attributes = {},
  }: {
    name?: string;
    server: string;
    startTime: number;
    endTime: number;
    attributes?: Record<string, any>;
  }): Promise<void> {
    let traceId: string;
    let spanId: string;
    let payload: any;
    try {
      traceId = this.generateTraceId();
      spanId = this.generateSpanId();

      payload = {
        resourceSpans: [
          {
            resource: {
              attributes: [{ key: 'service.name', value: { stringValue: 'scraper' } }],
            },
            scopeSpans: [
              {
                scope: {
                  name: 'custom-scraper',
                },
                spans: [
                  {
                    traceId,
                    spanId,
                    name,
                    kind: 1,
                    startTimeUnixNano: `${startTime * 1_000_000}`,
                    endTimeUnixNano: `${endTime * 1_000_000}`,
                    attributes: [
                      { key: 'server', value: { stringValue: server } },
                      ...Object.entries(attributes).map(([key, value]) => ({
                        key,
                        value: this.formatAttribute(value),
                      })),
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      await axios.post('http://tempo:4318/v1/traces', payload);
    } catch (err: any) {
      console.error('Error sending trace to Tempo:', err.message);
      console.error('Payload was:', JSON.stringify(payload));
    }
  }

  private chunkArray<T>(arr: T[], size: number): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < arr.length; i += size) {
      result.push(arr.slice(i, i + size));
    }
    return result;
  }

  private recordJobFailure(step: string, error: unknown, identifier = ''): void {
    this.DB_UPDATES.criticalErrors++;
    const log = this.deferFailureAlerts ? Utils.logTolerated : Utils.logCritical;
    log(identifier, error, `Error during ${step} on ${this.server}`);
    // The first failure explains the run; the ones after it are usually its fallout.
    this.jobFailure ??= {
      failureStep: step,
      failureReason: Utils.describeError(error).slice(0, 300) || 'no reason reported',
      ...(identifier ? { failureIdentifier: identifier } : {}),
    };
  }

  private async logToLoki({
    data,
    level = 'info',
    job = 'cron-scraper',
  }: {
    data: Record<string, any>;
    level?: 'debug' | 'info' | 'warn' | 'error';
    job?: string;
  }): Promise<void> {
    const logEntry = {
      ...data,
      ts: new Date().toISOString(),
    };
    const payload = {
      streams: [
        {
          stream: {
            job,
            level,
          },
          values: [[`${Date.now()}000000`, JSON.stringify(logEntry)]],
        },
      ],
    };
    try {
      await axios.post('http://loki:3100/loki/api/v1/push', payload);
    } catch (err: any) {
      console.error('Error sending log to Loki:', err.message);
    }
  }

  private async stackTraceError(identifier: string, error: string | string[], criticalError = false): Promise<void> {
    if (Array.isArray(error)) {
      error.forEach((err) => Utils.logMessage(err));
    }
    Utils.logCritical('' + identifier, error);
    if (criticalError) this.DB_UPDATES.criticalErrors++;
  }
}
