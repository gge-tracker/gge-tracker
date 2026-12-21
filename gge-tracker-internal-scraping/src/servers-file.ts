//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import { readFileSync } from 'node:fs';
import { XMLParser } from 'fast-xml-parser';
import { LootReset, parseLootReset } from './loot-reset';

export const SERVERS_FILE = process.env.SERVERS_FILE || '/app/config/servers.xml';

export interface ScrapingServer {
  name: string;
  server: string;
  outerName: string;
  zone: string;
  sql: string;
  olap: string;
  limit: number;
  dungeon: boolean;
  storm: boolean;
  stormAccount: string | null;
  alertAfterFailures: number | null;
  fastRefreshMinutes: number | null;
  fastRefreshMaxRank: number | null;
  kind: string;
  lootReset: LootReset | null;
  enabledBeta: boolean;
  enabledPublic: boolean;
}

const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true });

function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim();
}

function flag(value: unknown): boolean {
  return text(value).toLowerCase() === 'true';
}

export const FAST_REFRESH_MIN_MINUTES = 10;

function fastRefreshMinutes(value: unknown): number | null {
  const minutes = Number(text(value));
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  return Math.max(FAST_REFRESH_MIN_MINUTES, minutes);
}

function apiEnabled(row: Record<string, unknown>, channel: 'beta' | 'public'): boolean {
  const api = (row.api || {}) as Record<string, Record<string, unknown> | undefined>;
  return flag(api[channel]?.enabled);
}

function toServer(row: Record<string, unknown>): ScrapingServer | null {
  const scraping = row.scraping as Record<string, unknown> | undefined;
  if (!scraping) return null;
  const databases = (row.databases || {}) as Record<string, unknown>;
  return {
    name: text(scraping.section),
    server: text(row.name),
    outerName: text(row['outer-name']),
    zone: text(row.zone),
    sql: text(databases.sql),
    olap: text(databases.olap),
    limit: Number(text(scraping['connection-limit'])) || 1,
    dungeon: flag(scraping.dungeon),
    storm: flag(scraping.storm),
    stormAccount: text(scraping['storm-account']) || null,
    alertAfterFailures: Number(text(scraping['alert-after-failures'])) || null,
    fastRefreshMinutes: fastRefreshMinutes(scraping['fast-refresh']),
    fastRefreshMaxRank: Number(text(scraping['fast-refresh-max-rank'])) || null,
    kind: text(row.kind),
    lootReset: parseLootReset(text(row['reset-timezone']), text(row['reset-time'])),
    enabledBeta: apiEnabled(row, 'beta'),
    enabledPublic: apiEnabled(row, 'public'),
  };
}

function readServerRows(file: string): Record<string, unknown>[] {
  const rows = parser.parse(readFileSync(file, 'utf8'))?.root?.servers?.server;
  if (!rows) throw new Error(`No root > servers > server element in ${file}`);
  return Array.isArray(rows) ? rows : [rows];
}

export function readScrapingServers(file: string = process.env.SERVERS_FILE || SERVERS_FILE): ScrapingServer[] {
  return readServerRows(file)
    .map((row: Record<string, unknown>) => toServer(row))
    .filter((server: ScrapingServer | null): server is ScrapingServer => server !== null && server.name !== '');
}

/**
 * Resolves by section first so a cron line written for servers.conf keeps working, then by the
 * server name, which is what a new one would use
 */
export function findScrapingServer(
  wanted: string,
  file: string = process.env.SERVERS_FILE || SERVERS_FILE,
): ScrapingServer | null {
  const servers = readScrapingServers(file);
  const target = wanted.trim().toUpperCase();
  return (
    servers.find((server) => server.name.toUpperCase() === target) ||
    servers.find((server) => server.server.toUpperCase() === target) ||
    null
  );
}

export function readPublicPlayerIdCodes(file: string = SERVERS_FILE): Map<string, string> {
  const codes = new Map<string, string>();
  for (const row of readServerRows(file)) {
    const outerName = text(row['outer-name']).toUpperCase();
    const code = text(row.code);
    if (outerName && code && apiEnabled(row, 'public')) codes.set(outerName, code);
  }
  return codes;
}

export interface EventServer {
  database: string;
  code: string | null;
}

export function readE4kEventServers(file: string = process.env.SERVERS_FILE || SERVERS_FILE): Map<string, EventServer> {
  const rows = readServerRows(file);
  const epOuterNames = new Map(
    rows.filter((row) => text(row.kind) === 'ep').map((row) => [text(row.name), text(row['outer-name']).toUpperCase()]),
  );
  const servers = new Map<string, EventServer>();
  for (const row of rows.filter((candidate) => text(candidate.kind) === 'e4k')) {
    const baseName = text(row.name).replace(/^E4K_/, '');
    const suffix = epOuterNames.get(baseName) || baseName.toUpperCase();
    const databases = (row.databases || {}) as Record<string, unknown>;
    servers.set(suffix, {
      database: text(databases.sql),
      code: apiEnabled(row, 'public') ? text(row.code) || null : null,
    });
  }
  return servers;
}

export function readUniverseServerNames(
  game: 'ep' | 'e4k',
  file: string = process.env.SERVERS_FILE || SERVERS_FILE,
): Map<number, string> {
  const servers = readServerRows(file)
    .filter((row) => text(row.kind) === game)
    .map((row) => ({ name: text(row.name).replace(/^E4K_/, ''), ...splitZone(text(row.zone)) }));
  const family = servers.find((server) => server.serverId === 1)?.family;
  const names = new Map<number, string>();
  for (const server of servers) {
    if (server.family === family) names.set(server.serverId, server.name);
  }
  return names;
}

function splitZone(zone: string): { family: string; serverId: number } {
  const match = /^(.*?)(?:_(\d+))?$/.exec(zone);
  return { family: match?.[1] ?? zone, serverId: match?.[2] ? Number(match[2]) : 1 };
}
