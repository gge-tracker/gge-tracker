import { Method } from 'axios';
import { Seeds } from './bootstrap';
import { SnapshotMode } from './snapshot';

export interface Endpoint {
  id: string;
  method: Method;
  scope: 'public' | 'protected';
  bypass?: boolean;
  token?: boolean;
  /** Builds the request path (with valid seeds substituted) */
  path: (s: Seeds) => string;
  /** Body builder for POST/PUT path */
  body?: (s: Seeds) => unknown;
  /** Acceptable statuses for a valid request. Defaults to [200] */
  okStatuses?: number[];
  /** Keys expected in a 200 JSON object/array element */
  shapeKeys?: string[];
  /** Expected payload kind for a 200 */
  kind?: 'json' | 'binary' | 'any';
  needs?: ('server' | 'specialServer' | 'player' | 'alliance' | 'castle' | 'castlePlayer' | 'castlePlayerId')[];
  /** Path segment that the security suite should replace with malicious text */
  fuzzPathParamIndex?: number;
  /** Query param names the security suite should inject malicious text into */
  fuzzQuery?: string[];
  cases?: EndpointCase[];
  upstream?: { status: number; what: string };
  /** What the semantic suite can assert about the CONTENT of a 200 */
  semantic?: SemanticSpec;
  snapshot?: SnapshotMode;
}

export interface SemanticSpec {
  collection: string;
  idField: string;
  idOf?: (row: any) => string;
  nonEmpty?: boolean;
  paginated?: boolean;
  filters?: FilterCheck[];
  sorts?: SortCheck[];
  stableOrder?: Record<string, string | number>;
  filtersCompose?: boolean;
}

export interface FilterCheck {
  param: string;
  field: string;
  kind: 'min' | 'max' | 'eq' | 'contains' | 'excludes';
  /** A value that cannot match anything (equired for min/max) */
  impossible?: string | number;
  /** Derives the probe value from a row (default: the field itself) */
  probeValue?: (row: any) => string | number | undefined;
  noUnmatchableValue?: boolean;
  with?: Record<string, string | number>;
  matches?: (row: any, sent: string | number) => boolean;
}

export interface SortCheck {
  param: string;
  value: string;
  field: string;
  directionParam: string;
  ascending: string;
  descending: string;
}

export interface EndpointCase {
  label: string;
  path: (s: Seeds) => string;
  expect: number[];
  headers?: (s: Seeds) => Record<string, string> | undefined;
}

const q = (params: Record<string, string | number | undefined>): string => {
  const pairs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  return pairs.length ? '?' + pairs.join('&') : '';
};

/** Aquamarine metrics the stormy isles leaderboard can be sorted and filtered on */
const STORMY_ISLES_METRIC_IDS = [15, 16, 17, 18, 19, 20, 100];

const OUTER_REALMS_FILTER_PARAMS = [
  'player_name', 'server', 'min_level', 'max_level', 'min_might', 'max_might', 'min_score', 'max_score',
  'min_rank', 'max_rank', 'active', 'movement', 'near', 'radius', 'order_by', 'order_dir',
];

const KINGDOMS_LEAGUE_MEDAL_PARAMS = ['min_gold', 'max_gold', 'min_silver', 'max_silver', 'min_bronze', 'max_bronze'];
const KINGDOMS_LEAGUE_ALLIANCE_PARAMS = ['day', 'alliance_name', ...KINGDOMS_LEAGUE_MEDAL_PARAMS];
const KINGDOMS_LEAGUE_PLAYER_PARAMS = [
  ...KINGDOMS_LEAGUE_ALLIANCE_PARAMS, 'player_name', 'alliance_id', 'min_title', 'max_title',
];

const KINGDOMS_LEAGUE_GLOBAL_ALLIANCE_PARAMS = KINGDOMS_LEAGUE_ALLIANCE_PARAMS.concat('game', 'size');
const KINGDOMS_LEAGUE_GLOBAL_PLAYER_PARAMS = KINGDOMS_LEAGUE_GLOBAL_ALLIANCE_PARAMS.concat(
  'player_name', 'min_title', 'max_title',
);

/** Rejected by the storms routes: bad coordinates, out-of-range filters and malformed isle lists */
const stormRejectedCases = (base: '/storms/forts' | '/storms/isles'): EndpointCase[] => [
  { label: 'positionX out of map', path: () => base + q({ page: 1, positionX: 99_999, positionY: 640 }), expect: [400] },
  { label: 'negative position', path: () => base + q({ page: 1, positionX: -1, positionY: -1 }), expect: [400] },
  { label: 'positionX without positionY', path: () => base + q({ page: 1, positionX: 640 }), expect: [400] },
  { label: 'maxDistance zero', path: () => base + q({ page: 1, positionX: 640, positionY: 640, maxDistance: 0 }), expect: [400] },
  { label: 'maxDistance not a number', path: () => base + q({ page: 1, positionX: 640, positionY: 640, maxDistance: 'far' }), expect: [400] },
  { label: 'nearPlayerName too long', path: () => base + q({ page: 1, nearPlayerName: 'x'.repeat(61) }), expect: [400] },
  { label: 'nearPlayerName unknown', path: () => base + q({ page: 1, nearPlayerName: 'zz-no-such-player-zz' }), expect: [400] },
  { label: 'filterByIsleIds not json', path: () => base + q({ page: 1, filterByIsleIds: 'not-json' }), expect: [400] },
  { label: 'filterByIsleIds not an array', path: () => base + q({ page: 1, filterByIsleIds: '{"a":1}' }), expect: [400] },
  { label: 'filterByIsleIds out of range', path: () => base + q({ page: 1, filterByIsleIds: '[99999]' }), expect: [400] },
  { label: 'filterByIsleIds too many', path: () => base + q({ page: 1, filterByIsleIds: JSON.stringify(Array.from({ length: 51 }, (_, i) => i)) }), expect: [400] },
  { label: 'filterByIsleIds empty selection', path: () => base + q({ page: 1, filterByIsleIds: '[]' }), expect: [200] },
  { label: 'unknown orderBy ignored', path: () => base + q({ page: 1, orderBy: 'nope', orderDirection: 'sideways' }), expect: [200] },
  { label: 'size 0 means max page size', path: () => base + q({ page: 1, size: 0 }), expect: [200] },
  { label: 'page beyond the last one', path: () => base + q({ page: 999_999 }), expect: [200] },
  {
    label: 'rejects a server without storms',
    path: () => base + q({ page: 1 }),
    expect: [400],
    headers: (s) => (s.unsupportedServer ? { 'gge-server': s.unsupportedServer } : undefined),
  },
];

export const CATALOG: Endpoint[] = [
  // Documentation / status (public)
  { id: 'docs', method: 'GET', scope: 'public', path: () => '/docs', okStatuses: [200], kind: 'any', shapeKeys: ['openapi', 'info', 'paths'] },
  {
    id: 'status-root',
    snapshot: 'fields',
    method: 'GET',
    scope: 'protected',
    bypass: true,
    path: () => '/',
    okStatuses: [200],
    shapeKeys: ['server', 'server_code', 'version', 'generated_at', 'data', 'dataset', 'events', 'polling', 'rate_limit'],
    needs: ['server'],
    cases: [
      { label: 'If-None-Match * is answered 304', path: () => '/', expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
      { label: 'a stale ETag still returns the body', path: () => '/', expect: [200], headers: () => ({ 'If-None-Match': 'W/"nope"' }) },
      {
        label: 'the ETag it just handed out is answered 304',
        path: () => '/',
        expect: [304],
        headers: (s) => (s.statusEtag ? { 'If-None-Match': s.statusEtag } : undefined),
      },
      {
        label: 'a JSON-escaped ETag is still recognised',
        path: () => '/',
        expect: [304],
        headers: (s) => (s.statusEtag ? { 'If-None-Match': s.statusEtag.replaceAll('"', String.raw`\"`) } : undefined),
      },
    ],
  },
  { id: 'servers', method: 'GET', scope: 'public', path: () => '/servers', okStatuses: [200] },
  { id: 'servers-catalog', method: 'GET', scope: 'public', path: () => '/servers/catalog', okStatuses: [200], kind: 'any' },

  // Assets (public, rate-limit bypass)
  { id: 'assets-items', snapshot: 'external', method: 'GET', scope: 'public', bypass: true, path: () => '/assets/items', okStatuses: [200], kind: 'any', shapeKeys: ['buildings', 'constructionItems', 'effectCaps', 'effects', 'effecttypes', 'equipments', 'versionInfo', 'worldmapskins'] },
  { id: 'assets-image', method: 'GET', scope: 'public', bypass: true, path: () => '/assets/images/keepbuildinglevel8.jpg', okStatuses: [200, 404], kind: 'any', fuzzPathParamIndex: 3 },
  { id: 'assets-image-variant', method: 'GET', scope: 'public', bypass: true, path: () => '/assets/images/castlewall.jpg' + q({ level: '3', type: 'gate', quality: 'basic' }), okStatuses: [200, 404], kind: 'any', fuzzQuery: ['level', 'type', 'quality'] },
  { id: 'assets-common', method: 'GET', scope: 'public', bypass: true, path: () => '/assets/common/keepbuildinglevel8.json', okStatuses: [200, 404], kind: 'any', fuzzPathParamIndex: 3 },
  { id: 'assets-update', method: 'PUT', scope: 'public', token: true, path: () => '/assets/update/not-a-valid-token', okStatuses: [400, 401, 403, 404] },

  // Languages (public, bypass)
  { id: 'languages', snapshot: 'external', method: 'GET', scope: 'public', bypass: true, path: () => '/languages/en', okStatuses: [200], kind: 'any', shapeKeys: ['@metadata', 'kingdomName_Classic', 'kingdomName_Icecream'], fuzzPathParamIndex: 2 },

  // Mini-games (protected)
  { id: 'minigame-daily', snapshot: 'shape', method: 'GET', scope: 'protected', path: () => '/mini-games/daily', okStatuses: [200, 404], needs: ['server'] },
  { id: 'minigame-autocomplete', method: 'GET', scope: 'protected', path: () => '/mini-games/guesses/autocomplete' + q({ query: 'a' }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['query'] },
  { id: 'minigame-guess', method: 'POST', scope: 'protected', path: () => '/mini-games/guess', body: (s) => ({ guess: 'SomePlayer', requestGameId: s.miniGameId ?? 1 }), okStatuses: [200, 400, 404], needs: ['server'] },

  // Events (public)
  {
    id: 'events-feed',
    method: 'GET',
    scope: 'public',
    path: () => '/events/feed',
    okStatuses: [200],
    fuzzQuery: ['game'],
    snapshot: 'fields',
    cases: [
      { label: 'the E4K feed answers on its own', path: () => '/events/feed' + q({ game: 'e4k' }), expect: [200] },
      { label: 'an unknown game is refused', path: () => '/events/feed' + q({ game: 'gge' }), expect: [400] },
    ],
  },
  {
    id: 'events-list',
    method: 'GET',
    scope: 'public',
    path: () => '/events/list' + q({ page: 1 }),
    okStatuses: [200],
    fuzzQuery: ['type', 'game'],
    cases: [
      { label: 'the E4K list answers on its own', path: () => '/events/list' + q({ page: 1, game: 'e4k' }), expect: [200] },
      { label: 'an unknown game is refused', path: () => '/events/list' + q({ page: 1, game: 'gge' }), expect: [400] },
    ],
    semantic: {
      collection: 'events',
      idField: 'event_num',
      idOf: (row) => `${row.type}/${row.event_num}/${row.collect_date}`,
      nonEmpty: true,
      paginated: true,
      filters: [
        {
          param: 'type',
          field: 'type',
          kind: 'eq',
          probeValue: (row) => String(row.type).replaceAll('_', '-'),
          matches: (row, sent) => String(row.type).replaceAll('_', '-') === String(sent).replaceAll('_', '-'),
        },
      ],
    },
  },
  { id: 'events-list-typed', method: 'GET', scope: 'public', path: () => '/events/list' + q({ page: 1, type: 'outer-realms' }), okStatuses: [200] },
  {
    id: 'events-type-players',
    method: 'GET',
    scope: 'public',
    path: () => '/events/outer-realms/1/players' + q({ page: 1 }),
    okStatuses: [200, 400, 404],
    fuzzQuery: ['player_name', 'server', 'game'],
    cases: [
      { label: 'an E4K event is read from the E4K store', path: () => '/events/outer-realms/1/players' + q({ page: 1, game: 'e4k' }), expect: [200] },
      { label: 'an unknown game is refused', path: () => '/events/outer-realms/1/players' + q({ page: 1, game: 'gge' }), expect: [400] },
    ],
    semantic: {
      collection: 'players',
      idField: 'player_id',
      idOf: (row) => `rank:${row.rank}`,
      nonEmpty: true,
      paginated: true,
      filters: [
        { param: 'player_name', field: 'player_name', kind: 'eq' },
        { param: 'server', field: 'server', kind: 'eq' },
      ],
    },
  },
  { id: 'events-type-players-filtered', method: 'GET', scope: 'public', path: (s) => '/events/outer-realms/1/players' + q({ page: 1, player_name: s.eventPlayerName ?? s.playerName ?? 'a', server: s.server }), okStatuses: [200, 400, 404], needs: ['server', 'player'] },
  {
    id: 'events-type-data',
    method: 'GET',
    scope: 'public',
    path: () => '/events/outer-realms/1/data',
    okStatuses: [200, 400, 404],
    cases: [
      { label: 'an E4K event is read from the E4K store', path: () => '/events/outer-realms/1/data' + q({ game: 'e4k' }), expect: [200, 404] },
      { label: 'an unknown game is refused', path: () => '/events/outer-realms/1/data' + q({ game: 'gge' }), expect: [400] },
    ],
  },
  { id: 'events-player', method: 'GET', scope: 'public', path: (s) => `/events/player/${s.playerId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['player'] },

  // Grand Tournament (protected)
  { id: 'gt-dates', method: 'GET', scope: 'protected', path: () => '/grand-tournament/dates', okStatuses: [200], needs: ['server'] },
  { id: 'gt-dates-other-game', method: 'GET', scope: 'protected', path: () => '/grand-tournament/dates' + q({ game: 'e4k' }), okStatuses: [200], needs: ['server'], fuzzQuery: ['game'] },
  { id: 'gt-alliances', method: 'GET', scope: 'protected', path: () => '/grand-tournament/alliances' + q({ date: '2026-01-01T00:00:00.000Z', division_id: 5, page: 1 }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['date', 'division_id', 'subdivision_id'] },
  { id: 'gt-alliances-subdivision', method: 'GET', scope: 'protected', path: () => '/grand-tournament/alliances' + q({ date: '2026-01-01T00:00:00.000Z', division_id: 5, subdivision_id: 1, page: 1, game: 'ep' }), okStatuses: [200, 400], needs: ['server'] },
  { id: 'gt-alliance-analysis', method: 'GET', scope: 'protected', path: (s) => `/grand-tournament/alliance/${s.allianceId ?? '1'}/1`, okStatuses: [200, 400, 404], needs: ['server', 'alliance'] },
  { id: 'gt-search', method: 'GET', scope: 'protected', path: () => '/grand-tournament/search' + q({ date: '2026-01-01T00:00:00.000Z', alliance_name: 'a', page: 1, game: 'ep' }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['alliance_name', 'date'] },

  // Rift Tournament (protected)
  { id: 'rift-raid-dates', method: 'GET', scope: 'protected', path: () => '/rift-raid/dates', okStatuses: [200], needs: ['server'] },
  { id: 'rift-raid-dates-other-game', method: 'GET', scope: 'protected', path: () => '/rift-raid/dates' + q({ game: 'e4k' }), okStatuses: [200], needs: ['server'], fuzzQuery: ['game'] },
  { id: 'rift-raid-alliances', method: 'GET', scope: 'protected', path: () => '/rift-raid/alliances' + q({ date: '2026-09-19T17:00:00.000Z', division_id: 6, page: 1 }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['date', 'division_id', 'subdivision_id'] },
  { id: 'rift-raid-alliances-subdivision', method: 'GET', scope: 'protected', path: () => '/rift-raid/alliances' + q({ date: '2026-09-19T17:00:00.000Z', division_id: 1, subdivision_id: 1, page: 1, game: 'ep' }), okStatuses: [200, 400], needs: ['server'] },
  { id: 'rift-raid-search', method: 'GET', scope: 'protected', path: () => '/rift-raid/search' + q({ date: '2026-09-19T17:00:00.000Z', alliance_name: 'a', page: 1, game: 'ep' }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['alliance_name', 'date'] },
  { id: 'rift-raid-alliance-analysis', method: 'GET', scope: 'protected', path: (s) => `/rift-raid/alliance/${s.allianceId ?? '1'}/1`, okStatuses: [200, 400, 404], needs: ['server', 'alliance'] },
  { id: 'kingdoms-league-seasons', method: 'GET', scope: 'protected', path: () => '/kingdoms-league/seasons', okStatuses: [200], needs: ['server'] },
  {
    id: 'live-loot-ranking',
    method: 'GET',
    scope: 'protected',
    snapshot: 'fields',
    path: () => '/live-loot' + q({ page: 1, size: 15 }),
    okStatuses: [200],
    shapeKeys: ['server', 'enabled', 'last_read_at', 'players', 'pagination'],
    needs: ['server'],
    fuzzQuery: ['page', 'size'],
  },
  {
    id: 'most-viewed-players',
    method: 'GET',
    scope: 'protected',
    snapshot: 'fields',
    path: () => '/most-viewed/players',
    okStatuses: [200],
    shapeKeys: ['window_days', 'updated_on', 'players'],
    needs: ['server'],
  },
  {
    id: 'kingdoms-league-players',
    method: 'GET',
    scope: 'protected',
    path: () => '/kingdoms-league/players' + q({ page: 1, size: 12 }),
    okStatuses: [200, 400],
    needs: ['server'],
    fuzzQuery: KINGDOMS_LEAGUE_PLAYER_PARAMS.concat('size'),
    semantic: {
      collection: 'players',
      idField: 'player_id',
      paginated: true,
      filters: [
        { param: 'player_name', field: 'player_name', kind: 'contains' },
        { param: 'alliance_name', field: 'alliance_name', kind: 'contains' },
        { param: 'alliance_id', field: 'alliance_id', kind: 'eq', probeValue: (row) => row.alliance_id ?? undefined },
        { param: 'min_title', field: 'title', kind: 'min', noUnmatchableValue: true },
        { param: 'max_title', field: 'title', kind: 'max', noUnmatchableValue: true },
        { param: 'min_gold', field: 'gold', kind: 'min', impossible: 65_535 },
        { param: 'max_gold', field: 'gold', kind: 'max', impossible: 0 },
        { param: 'min_silver', field: 'silver', kind: 'min', impossible: 65_535 },
        { param: 'max_silver', field: 'silver', kind: 'max', noUnmatchableValue: true },
        { param: 'min_bronze', field: 'bronze', kind: 'min', impossible: 65_535 },
        { param: 'max_bronze', field: 'bronze', kind: 'max', noUnmatchableValue: true },
      ],
      filtersCompose: true,
    },
  },
  {
    id: 'kingdoms-league-alliances',
    method: 'GET',
    scope: 'protected',
    path: () => '/kingdoms-league/alliances' + q({ page: 1, size: 12 }),
    okStatuses: [200, 400],
    needs: ['server'],
    fuzzQuery: KINGDOMS_LEAGUE_ALLIANCE_PARAMS.concat('size'),
    semantic: {
      collection: 'alliances',
      idField: 'alliance_id',
      paginated: true,
      filters: [
        { param: 'alliance_name', field: 'alliance_name', kind: 'contains' },
        { param: 'min_gold', field: 'gold', kind: 'min', impossible: 65_535 },
        { param: 'max_gold', field: 'gold', kind: 'max', impossible: 0 },
        { param: 'min_silver', field: 'silver', kind: 'min', impossible: 65_535 },
        { param: 'max_silver', field: 'silver', kind: 'max', noUnmatchableValue: true },
        { param: 'min_bronze', field: 'bronze', kind: 'min', impossible: 65_535 },
        { param: 'max_bronze', field: 'bronze', kind: 'max', noUnmatchableValue: true },
      ],
    },
  },
  {
    id: 'kingdoms-league-players-export',
    method: 'GET',
    scope: 'protected',
    path: () => '/kingdoms-league/players/export',
    okStatuses: [200, 400],
    needs: ['server'],
    fuzzQuery: KINGDOMS_LEAGUE_PLAYER_PARAMS.concat('format'),
    cases: [
      { label: 'ndjson is served', path: () => '/kingdoms-league/players/export' + q({ format: 'ndjson' }), expect: [200] },
      { label: 'csv is served', path: () => '/kingdoms-league/players/export' + q({ format: 'csv' }), expect: [200] },
      { label: 'filters apply', path: () => '/kingdoms-league/players/export' + q({ min_title: 5, min_gold: 2 }), expect: [200] },
      { label: 'an unknown format is refused', path: () => '/kingdoms-league/players/export' + q({ format: 'xml' }), expect: [400] },
      { label: 'a title out of range is refused', path: () => '/kingdoms-league/players/export' + q({ min_title: 22 }), expect: [400] },
    ],
  },
  {
    id: 'kingdoms-league-alliances-export',
    method: 'GET',
    scope: 'protected',
    path: () => '/kingdoms-league/alliances/export',
    okStatuses: [200, 400],
    needs: ['server'],
    fuzzQuery: KINGDOMS_LEAGUE_ALLIANCE_PARAMS.concat('format'),
    cases: [
      { label: 'csv is served', path: () => '/kingdoms-league/alliances/export' + q({ format: 'csv' }), expect: [200] },
      { label: 'a negative medal count is refused', path: () => '/kingdoms-league/alliances/export' + q({ min_gold: -1 }), expect: [400] },
    ],
  },
  {
    id: 'kingdoms-league-global-days',
    method: 'GET',
    scope: 'public',
    path: () => '/kingdoms-league/global/days',
    okStatuses: [200, 400],
    fuzzQuery: ['game'],
    cases: [{ label: 'an unknown game is refused', path: () => '/kingdoms-league/global/days' + q({ game: 'gge' }), expect: [400] }],
  },
  {
    id: 'kingdoms-league-global-players',
    method: 'GET',
    scope: 'public',
    path: () => '/kingdoms-league/global/players' + q({ page: 1, size: 12 }),
    okStatuses: [200, 400],
    fuzzQuery: KINGDOMS_LEAGUE_GLOBAL_PLAYER_PARAMS,
    cases: [
      { label: 'one universe is served', path: () => '/kingdoms-league/global/players' + q({ game: 'ep' }), expect: [200] },
      { label: 'an unknown game is refused', path: () => '/kingdoms-league/global/players' + q({ game: 'gge' }), expect: [400] },
    ],
    semantic: {
      collection: 'players',
      idField: 'player_id',
      paginated: true,
      filters: [
        { param: 'player_name', field: 'player_name', kind: 'contains' },
        { param: 'alliance_name', field: 'alliance_name', kind: 'contains' },
        { param: 'min_title', field: 'title', kind: 'min', noUnmatchableValue: true },
        { param: 'max_title', field: 'title', kind: 'max', noUnmatchableValue: true },
        { param: 'min_gold', field: 'gold', kind: 'min', impossible: 65_535 },
        { param: 'max_gold', field: 'gold', kind: 'max', impossible: 0 },
        { param: 'min_silver', field: 'silver', kind: 'min', impossible: 65_535 },
        { param: 'max_silver', field: 'silver', kind: 'max', noUnmatchableValue: true },
        { param: 'min_bronze', field: 'bronze', kind: 'min', impossible: 65_535 },
        { param: 'max_bronze', field: 'bronze', kind: 'max', noUnmatchableValue: true },
      ],
      filtersCompose: true,
    },
  },
  {
    id: 'kingdoms-league-global-alliances',
    method: 'GET',
    scope: 'public',
    path: () => '/kingdoms-league/global/alliances' + q({ page: 1, size: 12 }),
    okStatuses: [200, 400],
    fuzzQuery: KINGDOMS_LEAGUE_GLOBAL_ALLIANCE_PARAMS,
    semantic: {
      collection: 'alliances',
      idField: 'alliance_id',
      paginated: true,
      filters: [
        { param: 'alliance_name', field: 'alliance_name', kind: 'contains' },
        { param: 'min_gold', field: 'gold', kind: 'min', impossible: 65_535 },
        { param: 'max_gold', field: 'gold', kind: 'max', impossible: 0 },
        { param: 'min_silver', field: 'silver', kind: 'min', impossible: 65_535 },
        { param: 'max_silver', field: 'silver', kind: 'max', noUnmatchableValue: true },
        { param: 'min_bronze', field: 'bronze', kind: 'min', impossible: 65_535 },
        { param: 'max_bronze', field: 'bronze', kind: 'max', noUnmatchableValue: true },
      ],
    },
  },
  { id: 'kingdoms-league-player', method: 'GET', scope: 'protected', path: (s) => `/kingdoms-league/player/${s.playerId ?? '1'}`, okStatuses: [200, 400], needs: ['server', 'player'], fuzzQuery: ['season_id'] },
  {
    id: 'alliance-tournaments',
    method: 'GET',
    scope: 'public',
    path: (s) => `/alliances/${s.allianceId ?? '1'}/tournaments`,
    okStatuses: [200, 400],
    shapeKeys: ['grand_tournament', 'rift_raid'],
    needs: ['server', 'alliance'],
    cases: [
      { label: 'an unparseable id is refused', path: () => '/alliances/not-an-id/tournaments', expect: [400] },
      { label: 'an id carrying an unknown server code is refused', path: () => '/alliances/12345999/tournaments', expect: [400] },
    ],
  },

  // Updates (public)
  { id: 'updates-alliance-players', method: 'GET', scope: 'public', path: (s) => `/updates/alliances/${s.allianceId ?? '1'}/players`, okStatuses: [200, 400, 404], needs: ['server', 'alliance'] },
  { id: 'updates-player-names', method: 'GET', scope: 'public', path: (s) => `/updates/players/${s.playerId ?? '1'}/names`, okStatuses: [200, 400, 404], needs: ['server', 'player'] },
  { id: 'updates-player-alliances', method: 'GET', scope: 'public', path: (s) => `/updates/players/${s.playerId ?? '1'}/alliances`, okStatuses: [200, 400, 404], needs: ['server', 'player'] },

  // Dungeons (protected + public player variant)
  {
    id: 'dungeons',
    method: 'GET',
    scope: 'protected',
    path: () => '/dungeons' + q({ page: 1, size: 15 }),
    okStatuses: [200, 400],
    needs: ['server'],
    fuzzQuery: ['filterByKid', 'filterByAttackCooldown', 'filterByPlayerName', 'positionX', 'positionY', 'nearPlayerName'],
    semantic: {
      collection: 'dungeons',
      idField: 'player_id',
      idOf: (row) => `${row.kid}/${row.position_x}/${row.position_y}`,
      nonEmpty: true,
      paginated: true,
      filters: [
        {
          param: 'filterByKid',
          field: 'kid',
          kind: 'eq',
          probeValue: (row) => JSON.stringify([row.kid]),
          matches: (row, sent) => {
            try {
              return (JSON.parse(String(sent)) as number[]).includes(Number(row.kid));
            } catch {
              return false;
            }
          },
        },
      ],
    },
  },
  { id: 'dungeons-meta', snapshot: 'shape', method: 'GET', scope: 'protected', path: () => '/dungeons/meta', okStatuses: [200, 400], shapeKeys: ['last_scan_at'], needs: ['server'] },
  { id: 'dungeons-attackers', snapshot: 'fields', method: 'GET', scope: 'protected', path: () => '/dungeons/attackers' + q({ lastDays: 365 }), okStatuses: [200, 400], shapeKeys: ['attackers'], needs: ['server'], fuzzQuery: ['lastDays'] },
  { id: 'dungeons-filtered', method: 'GET', scope: 'protected', path: (s) => '/dungeons' + q({ page: 1, size: 15, filterByKid: '[1,2,3]', filterByAttackCooldown: 1, filterByPlayerName: s.castlePlayerName ?? s.playerName ?? 'a', nearPlayerName: s.castlePlayerName ?? s.playerName ?? 'a' }), okStatuses: [200, 400], needs: ['server', 'player'] },
  { id: 'dungeons-at-position', method: 'GET', scope: 'protected', path: () => '/dungeons' + q({ page: 1, positionX: 640, positionY: 640 }), okStatuses: [200, 400], needs: ['server'] },
  { id: 'dungeons-player', method: 'GET', scope: 'public', path: (s) => `/dungeons/player/${s.playerId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['server', 'player'], fuzzQuery: ['lastDays'] },
  { id: 'dungeons-player-window', method: 'GET', scope: 'public', path: (s) => `/dungeons/player/${s.playerId ?? '1'}` + q({ lastDays: 30 }), okStatuses: [200, 400, 404], needs: ['server', 'player'] },

  // Server domain (protected)
  {
    id: 'server-movements',
    method: 'GET',
    scope: 'protected',
    path: () => '/server/movements' + q({ page: 1 }),
    okStatuses: [200, 400],
    needs: ['server'],
    fuzzQuery: ['search', 'searchType', 'castleType', 'movementType', 'allianceId'],
    semantic: {
      collection: 'movements',
      idField: 'player_name',
      idOf: (row) =>
        [
          row.player_name,
          row.created_at,
          row.movement_type,
          row.castle_type,
          row.position_x_old,
          row.position_y_old,
          row.position_x_new,
          row.position_y_new,
        ].join('/'),
      nonEmpty: true,
      paginated: true,
      filters: [
        { param: 'castleType', field: 'castle_type', kind: 'eq', impossible: 99 },
        { param: 'search', field: 'player_name', kind: 'eq', with: { searchType: 'player' } },
      ],
    },
  },
  { id: 'server-movements-filtered', method: 'GET', scope: 'protected', path: (s) => '/server/movements' + q({ page: 1, castleType: s.movementCastleType, movementType: s.movementType, search: s.movementPlayerName ?? 'a', searchType: 'player' }), okStatuses: [200, 400], needs: ['server', 'alliance'] },
  {
    id: 'server-renames',
    snapshot: 'fields',
    method: 'GET',
    scope: 'protected',
    path: () => '/server/renames' + q({ page: 1 }),
    okStatuses: [200, 400],
    needs: ['server'],
    fuzzQuery: ['search', 'searchType', 'showType', 'allianceId'],
    semantic: {
      collection: 'renames',
      idField: 'date',
      idOf: (row) => `${row.date}/${row.old_player_name}->${row.new_player_name}`,
      nonEmpty: true,
      paginated: true,
      filters: [
        {
          param: 'search',
          field: 'new_player_name',
          kind: 'eq',
          with: { searchType: 'player' },
          matches: (row, sent) =>
            String(row.old_player_name ?? '').toLowerCase() === String(sent).toLowerCase() ||
            String(row.new_player_name ?? '').toLowerCase() === String(sent).toLowerCase(),
        },
      ],
    },
  },
  { id: 'server-renames-filtered', snapshot: 'fields', method: 'GET', scope: 'protected', path: (s) => '/server/renames' + q({ page: 1, search: s.renamePlayerName ?? 'a', searchType: 'player', showType: 'players', allianceId: s.allianceId }), okStatuses: [200, 400], needs: ['server', 'alliance'] },
  { id: 'server-statistics', snapshot: 'fields', method: 'GET', scope: 'protected', path: () => '/server/statistics', okStatuses: [200], needs: ['server'] },

  // Event thresholds (protected): running and the live readings move with the clock
  { id: 'event-thresholds-live', snapshot: 'shape', method: 'GET', scope: 'protected', path: () => '/event-thresholds', okStatuses: [200], needs: ['server'] },
  { id: 'event-thresholds', snapshot: 'shape', method: 'GET', scope: 'protected', path: () => '/event-thresholds/nomad', okStatuses: [200], needs: ['server'], fuzzPathParamIndex: 2 },
  { id: 'event-thresholds-unknown', method: 'GET', scope: 'protected', path: () => '/event-thresholds/unknown-event', okStatuses: [400], needs: ['server'] },

  // Realtime events (protected): the live answers come from the bridge and move with the clock
  { id: 'realtime-overview', snapshot: 'none', method: 'GET', scope: 'protected', path: () => '/realtime/events', okStatuses: [200], needs: ['server'] },
  { id: 'realtime-ranking', snapshot: 'none', method: 'GET', scope: 'protected', path: () => '/realtime/events/nomad/ranking' + q({ bracket: 1, page: 1 }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['bracket', 'page'], fuzzPathParamIndex: 3 },
  { id: 'realtime-ranking-bad-bracket', method: 'GET', scope: 'protected', path: () => '/realtime/events/nomad/ranking' + q({ bracket: 9 }), okStatuses: [400], needs: ['server'] },
  { id: 'realtime-ranking-unknown', method: 'GET', scope: 'protected', path: () => '/realtime/events/unknown-event/ranking', okStatuses: [400], needs: ['server'] },
  { id: 'realtime-search', snapshot: 'none', method: 'GET', scope: 'protected', path: (s) => '/realtime/events/nomad/search' + q({ name: s.playerName ?? 'a' }), okStatuses: [200, 400], needs: ['server', 'player'], fuzzQuery: ['name'] },
  { id: 'realtime-search-missing-name', method: 'GET', scope: 'protected', path: () => '/realtime/events/nomad/search', okStatuses: [400], needs: ['server'] },
  { id: 'realtime-hourly', snapshot: 'shape', method: 'GET', scope: 'protected', path: () => '/realtime/events/nomad/hourly' + q({ level_min: 1, level_max: 70 }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['at', 'level_min', 'level_max', 'legendary_min', 'legendary_max', 'name', 'alliance_id', 'page'] },
  { id: 'realtime-hourly-bad-filter', method: 'GET', scope: 'protected', path: () => '/realtime/events/nomad/hourly' + q({ legendary_min: 'abc' }), okStatuses: [400], needs: ['server'] },
  { id: 'realtime-hourly-bad-reading', method: 'GET', scope: 'protected', path: () => '/realtime/events/nomad/hourly' + q({ at: '2001-01-01T00:00:00.000Z' }), okStatuses: [200, 400], needs: ['server'] },
  { id: 'realtime-occurrences', method: 'GET', scope: 'protected', path: () => '/realtime/events/nomad/occurrences', okStatuses: [200, 400], needs: ['server'], fuzzPathParamIndex: 3 },
  { id: 'realtime-occurrences-unknown-event', method: 'GET', scope: 'protected', path: () => '/realtime/events/unknown-event/occurrences', okStatuses: [400], needs: ['server'] },
  { id: 'realtime-world-ranking', method: 'GET', scope: 'protected', path: () => '/realtime/world/nomad/ranking' + q({ page: 1 }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['edition', 'page'], fuzzPathParamIndex: 3 },
  { id: 'realtime-world-ranking-unknown-edition', method: 'GET', scope: 'protected', path: () => '/realtime/world/nomad/ranking' + q({ edition: '2001-01-01T00:00:00.000Z' }), okStatuses: [400], needs: ['server'] },
  { id: 'realtime-world-ranking-unknown-event', method: 'GET', scope: 'protected', path: () => '/realtime/world/unknown-event/ranking', okStatuses: [400], needs: ['server'] },
  { id: 'realtime-world-hall-of-fame', method: 'GET', scope: 'protected', path: () => '/realtime/world/nomad/hall-of-fame' + q({ page: 1 }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['page'], fuzzPathParamIndex: 3 },

  // Cartography (protected + public id)
  { id: 'cartography-size', method: 'GET', scope: 'protected', path: () => '/cartography/size/100', okStatuses: [200, 400], needs: ['server'], fuzzPathParamIndex: 3 },
  { id: 'cartography-name', method: 'GET', scope: 'protected', path: (s) => `/cartography/name/${encodeURIComponent(s.allianceName ?? 'a')}`, okStatuses: [200, 400, 404], needs: ['server', 'alliance'], fuzzPathParamIndex: 3 },
  { id: 'cartography-id', method: 'GET', scope: 'public', path: (s) => `/cartography/id/${s.allianceId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['server', 'alliance'] },

  // Castle (mixed)
  { id: 'castle-analysis', method: 'GET', scope: 'public', path: (s) => `/castle/analysis/${s.castleId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['server', 'castle'], fuzzQuery: ['kingdomId'] },
  { id: 'castle-analysis-kingdom', method: 'GET', scope: 'public', path: (s) => `/castle/analysis/${s.castleId ?? '1'}` + q({ kingdomId: 0 }), okStatuses: [200, 400, 404], needs: ['server', 'castle'] },
  { id: 'castle-search', method: 'GET', scope: 'protected', path: (s) => `/castle/search/${encodeURIComponent(s.castlePlayerName ?? s.playerName ?? 'a')}`, okStatuses: [200, 400, 404], needs: ['server', 'castlePlayer'], fuzzPathParamIndex: 3 },
  { id: 'castle-player', method: 'GET', scope: 'public', path: (s) => `/castle/player/${s.castlePlayerId ?? s.playerId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['castlePlayerId'], fuzzPathParamIndex: 3 },
  { id: 'castle-random', snapshot: 'none', method: 'GET', scope: 'protected', path: () => '/castle/random', okStatuses: [200, 404], needs: ['server'] },

  // Offers (protected)
  { id: 'offers-catalog', snapshot: 'none', method: 'GET', scope: 'protected', path: () => '/offers' + q({ locale: 'en', currency: 'EUR', level: 70, legendaryLevel: 950 }), okStatuses: [200, 400, 503], needs: ['server'], fuzzQuery: ['locale', 'currency', 'level', 'legendaryLevel'], upstream: { status: 503, what: 'the official Goodgame Empire store' } },

  { id: 'offers-history', snapshot: 'none', method: 'GET', scope: 'protected', path: () => '/offers/history' + q({ level: 70, legendaryLevel: 950 }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['level', 'legendaryLevel'] },
  { id: 'offers-past', snapshot: 'none', method: 'GET', scope: 'protected', path: () => '/offers/past' + q({ level: 70, legendaryLevel: 950 }), okStatuses: [200, 400], needs: ['server'], fuzzQuery: ['level', 'legendaryLevel'] },

  // Alliances (mixed)
  {
    id: 'alliances-list',
    method: 'GET',
    scope: 'protected',
    path: () => '/alliances' + q({ page: 1 }),
    okStatuses: [200],
    needs: ['server'],
    fuzzQuery: ['orderBy', 'orderType'],
    semantic: {
      collection: 'alliances',
      idField: 'alliance_id',
      nonEmpty: true,
      paginated: true,
      sorts: [
        { param: 'orderBy', value: 'might_current', field: 'might_current', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'alliance_name', field: 'alliance_name', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
      ],
    },
  },
  { id: 'alliances-ordered', method: 'GET', scope: 'protected', path: () => '/alliances' + q({ page: 1, orderBy: 'might_current', orderType: 'DESC' }), okStatuses: [200], needs: ['server'] },
  { id: 'alliance-by-id', method: 'GET', scope: 'public', path: (s) => `/alliances/id/${s.allianceId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['server', 'alliance'], fuzzQuery: ['playerNameForDistance'] },
  { id: 'alliance-by-id-distance', method: 'GET', scope: 'public', path: (s) => `/alliances/id/${s.allianceId ?? '1'}` + q({ playerNameForDistance: s.playerName ?? 'a' }), okStatuses: [200, 400, 404], needs: ['server', 'alliance', 'player'] },
  { id: 'alliance-by-name', method: 'GET', scope: 'protected', path: (s) => `/alliances/name/${encodeURIComponent(s.allianceName ?? 'a')}`, okStatuses: [200, 400, 404], needs: ['server', 'alliance'], fuzzPathParamIndex: 3 },
  {
    id: 'alliances-search',
    method: 'GET',
    scope: 'protected',
    path: (s) => '/alliances/search' + q({ query: (s.allianceName ?? 'aa').slice(0, 2) }),
    okStatuses: [200, 400],
    shapeKeys: ['suggestions'],
    needs: ['server', 'alliance'],
    fuzzQuery: ['query'],
    cases: [
      { label: 'a one-character query is refused', path: () => '/alliances/search' + q({ query: 'a' }), expect: [400] },
      { label: 'a missing query is refused', path: () => '/alliances/search', expect: [400] },
      { label: 'a wildcard matches itself', path: () => '/alliances/search' + q({ query: '%%' }), expect: [200] },
      { label: 'a fields projection is accepted', path: (s) => '/alliances/search' + q({ query: (s.allianceName ?? 'aa').slice(0, 2), fields: 'id,name' }), expect: [200] },
      { label: 'an unknown field is refused', path: () => '/alliances/search' + q({ query: 'aa', fields: 'name,password' }), expect: [400] },
    ],
  },

  // Players (protected)
  {
    id: 'players-list',
    method: 'GET',
    scope: 'protected',
    path: () => '/players' + q({ page: 1 }),
    okStatuses: [200],
    needs: ['server'],
    fuzzQuery: ['orderBy', 'orderType', 'alliance', 'playerNameForDistance', 'allianceRankFilter', 'leftAllianceDays', 'switchedAllianceDays'],
    cases: [
      { label: 'a recent alliance departure filter answers', path: () => '/players' + q({ page: 1, leftAllianceDays: 7 }), expect: [200] },
      { label: 'a departure window past 30 days is ignored', path: () => '/players' + q({ page: 1, leftAllianceDays: 365 }), expect: [200] },
      { label: 'an alliance switch filter answers', path: () => '/players' + q({ page: 1, switchedAllianceDays: 7 }), expect: [200] },
      { label: 'a switch window past 30 days is ignored', path: () => '/players' + q({ page: 1, switchedAllianceDays: 365 }), expect: [200] },
    ],
    semantic: {
      collection: 'players',
      idField: 'player_id',
      nonEmpty: true,
      paginated: true,
      filters: [
        { param: 'minMight', field: 'might_current', kind: 'min', impossible: 2_000_000_000 },
        { param: 'maxMight', field: 'might_current', kind: 'max', impossible: 0 },
        { param: 'minHonor', field: 'honor', kind: 'min', impossible: 2_000_000_000 },
        { param: 'maxHonor', field: 'honor', kind: 'max', noUnmatchableValue: true },
        { param: 'minLoot', field: 'loot_current', kind: 'min', impossible: 2_000_000_000 },
        { param: 'maxLoot', field: 'loot_current', kind: 'max', noUnmatchableValue: true },
        { param: 'alliance', field: 'alliance_name', kind: 'eq' },
        { param: 'minLevel', field: 'level', kind: 'min' },
        { param: 'maxLevel', field: 'level', kind: 'max', impossible: 0 },
        {
          param: 'ruinFilter',
          field: 'is_ruin',
          kind: 'eq',
          noUnmatchableValue: true,
          probeValue: (row) => (row.is_ruin ? 1 : 0),
          matches: (row, sent) => row.is_ruin === (Number(sent) === 1),
        },
        {
          param: 'allianceRankFilter',
          field: 'alliance_rank',
          kind: 'excludes',
          noUnmatchableValue: true,
          matches: (row, sent) => row.alliance_rank === null || Number(row.alliance_rank) !== Number(sent),
        },
        {
          param: 'minLevel',
          field: 'level/legendary_level',
          kind: 'eq',
          noUnmatchableValue: true,
          probeValue: (row) => `${row.level}/${row.legendary_level}`,
          matches: (row, sent) => {
            const [level, legendary] = String(sent).split('/').map(Number);
            return Number(row.level) >= level && Number(row.legendary_level) >= legendary;
          },
        },
      ],
      sorts: [
        { param: 'orderBy', value: 'might_current', field: 'might_current', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'honor', field: 'honor', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'level', field: 'level', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'player_name', field: 'player_name', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
      ],
    },
  },
  {
    id: 'players-filtered',
    method: 'GET',
    scope: 'protected',
    path: (s) => '/players' + q({
      page: 1,
      orderBy: 'might_current',
      orderType: 'DESC',
      alliance: s.alliedPlayerAlliance ?? s.allianceName,
      minHonor: 0,
      maxHonor: 2_000_000_000,
      minMight: 0,
      maxMight: 2_000_000_000,
      minLoot: 0,
      maxLoot: 2_000_000_000,
      minLevel: '0/0',
      maxLevel: '70/950',
      minMightAllTime: 0,
      maxMightAllTime: 2_000_000_000,
      minFame: 0,
      maxFame: 2_000_000_000,
      minAllianceMight: 0,
      maxAllianceMight: 2_000_000_000,
      castleCountMin: 0,
      castleCountMax: 1000,
      kingdomFilter: '999',
      stormyIslandsFilter: -1,
      allianceFilter: 1,
      protectionFilter: -1,
      banFilter: 0,
      inactiveFilter: -1,
      ruinFilter: 0,
      allianceRankFilter: s.alliedPlayerRank ?? '5',
    }),
    okStatuses: [200],
    needs: ['server', 'alliance'],
  },
  {
    id: 'global-ranking-players',
    method: 'GET',
    scope: 'public',
    path: () => '/global-ranking/players' + q({ page: 1 }),
    okStatuses: [200],
    fuzzQuery: ['orderBy', 'orderType', 'playerName', 'servers', 'game', 'minLevel'],
    semantic: {
      collection: 'players',
      idField: 'player_id',
      nonEmpty: true,
      paginated: true,
      filters: [
        { param: 'minMight', field: 'might_current', kind: 'min', impossible: 2_000_000_000 },
        { param: 'maxMight', field: 'might_current', kind: 'max', impossible: 0 },
        { param: 'minLoot', field: 'loot_current', kind: 'min', impossible: 2_000_000_000 },
        { param: 'maxLoot', field: 'loot_current', kind: 'max', noUnmatchableValue: true },
        { param: 'minFame', field: 'current_fame', kind: 'min', impossible: 900_000_000_000 },
        { param: 'maxFame', field: 'current_fame', kind: 'max', noUnmatchableValue: true },
        { param: 'minLevel', field: 'level', kind: 'min' },
        { param: 'maxLevel', field: 'level', kind: 'max', impossible: 0 },
        { param: 'servers', field: 'server', kind: 'eq' },
        {
          param: 'playerName',
          field: 'player_name',
          kind: 'contains',
          matches: (row, sent) => String(row.player_name).toLowerCase().includes(String(sent).toLowerCase()),
        },
      ],
      sorts: [
        { param: 'orderBy', value: 'might_current', field: 'might_current', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'loot_current', field: 'loot_current', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'current_fame', field: 'current_fame', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'level', field: 'level', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
      ],
    },
    cases: [
      { label: 'unknown server', path: () => '/global-ranking/players' + q({ servers: 'NOPE1' }), expect: [400] },
      { label: 'unknown game', path: () => '/global-ranking/players' + q({ game: 'xyz' }), expect: [400] },
    ],
  },
  {
    id: 'global-ranking-players-filtered',
    method: 'GET',
    scope: 'public',
    path: (s) => '/global-ranking/players' + q({
      page: 1,
      orderBy: 'loot_current',
      orderType: 'DESC',
      game: 'ep',
      servers: s.server,
      playerName: (s.playerName ?? 'a').slice(0, 3),
      minMight: 0,
      maxMight: 2_000_000_000,
      minLoot: 0,
      maxLoot: 2_000_000_000,
      minFame: 0,
      maxFame: 900_000_000_000,
      minLevel: '1/0',
      maxLevel: '70/999',
    }),
    okStatuses: [200],
    needs: ['server', 'player'],
  },
  { id: 'alliances-page-size', method: 'GET', scope: 'protected', path: () => '/alliances' + q({ page: 2, size: 12, orderBy: 'might_current', orderType: 'DESC' }), okStatuses: [200], needs: ['server'] },
  { id: 'players-page-size', method: 'GET', scope: 'protected', path: () => '/players' + q({ page: 2, size: 7, orderBy: 'might_current', orderType: 'DESC' }), okStatuses: [200], needs: ['server'] },
  {
    id: 'global-ranking-alliances',
    method: 'GET',
    scope: 'public',
    path: () => '/global-ranking/alliances' + q({ page: 1 }),
    okStatuses: [200],
    fuzzQuery: ['orderBy', 'orderType', 'allianceName', 'servers', 'game', 'minPlayerCount'],
    semantic: {
      collection: 'alliances',
      idField: 'alliance_id',
      nonEmpty: true,
      paginated: true,
      filters: [
        { param: 'minMight', field: 'might_current', kind: 'min', impossible: 999_999_999_999 },
        { param: 'maxMight', field: 'might_current', kind: 'max', impossible: 0 },
        { param: 'minLoot', field: 'loot_current', kind: 'min', impossible: 999_999_999_999 },
        { param: 'maxLoot', field: 'loot_current', kind: 'max', noUnmatchableValue: true },
        { param: 'minFame', field: 'current_fame', kind: 'min', impossible: 999_999_999_999 },
        { param: 'maxFame', field: 'current_fame', kind: 'max', noUnmatchableValue: true },
        { param: 'minPlayerCount', field: 'player_count', kind: 'min', noUnmatchableValue: true },
        { param: 'maxPlayerCount', field: 'player_count', kind: 'max', impossible: 0 },
        { param: 'servers', field: 'server', kind: 'eq' },
        {
          param: 'allianceName',
          field: 'alliance_name',
          kind: 'contains',
          matches: (row, sent) => String(row.alliance_name).toLowerCase().includes(String(sent).toLowerCase()),
        },
      ],
      sorts: [
        { param: 'orderBy', value: 'might_current', field: 'might_current', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'loot_current', field: 'loot_current', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'current_fame', field: 'current_fame', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
        { param: 'orderBy', value: 'player_count', field: 'player_count', directionParam: 'orderType', ascending: 'ASC', descending: 'DESC' },
      ],
    },
    cases: [
      { label: 'unknown server', path: () => '/global-ranking/alliances' + q({ servers: 'NOPE1' }), expect: [400] },
      { label: 'unknown game', path: () => '/global-ranking/alliances' + q({ game: 'xyz' }), expect: [400] },
    ],
  },
  {
    id: 'global-ranking-alliances-filtered',
    method: 'GET',
    scope: 'public',
    path: (s) => '/global-ranking/alliances' + q({
      page: 1,
      orderBy: 'player_count',
      orderType: 'DESC',
      game: 'ep',
      servers: s.server,
      allianceName: (s.allianceName ?? 'a').slice(0, 3),
      minMight: 0,
      maxMight: 999_999_999_999,
      minLoot: 0,
      maxLoot: 999_999_999_999,
      minFame: 0,
      maxFame: 999_999_999_999,
      minPlayerCount: 1,
      maxPlayerCount: 65,
    }),
    okStatuses: [200],
    needs: ['server', 'alliance'],
  },
  { id: 'global-ranking-alliances-page-size', method: 'GET', scope: 'public', path: () => '/global-ranking/alliances' + q({ page: 2, size: 12 }), okStatuses: [200] },
  { id: 'global-ranking-players-page-size', method: 'GET', scope: 'public', path: () => '/global-ranking/players' + q({ page: 2, size: 7 }), okStatuses: [200] },
  { id: 'players-by-distance', method: 'GET', scope: 'protected', path: (s) => '/players' + q({ page: 1, orderBy: 'distance', orderType: 'ASC', playerNameForDistance: s.playerName ?? 'a' }), okStatuses: [200, 400], needs: ['server', 'player'] },
  {
    id: 'players-search',
    method: 'GET',
    scope: 'protected',
    path: (s) => '/players/search' + q({ query: (s.playerName ?? 'aa').slice(0, 2) }),
    okStatuses: [200, 400],
    shapeKeys: ['suggestions'],
    needs: ['server', 'player'],
    fuzzQuery: ['query'],
    cases: [
      { label: 'a one-character query is refused', path: () => '/players/search' + q({ query: 'a' }), expect: [400] },
      { label: 'a missing query is refused', path: () => '/players/search', expect: [400] },
      { label: 'a wildcard matches itself', path: () => '/players/search' + q({ query: '%%' }), expect: [200] },
      { label: 'a fields projection is accepted', path: (s) => '/players/search' + q({ query: (s.playerName ?? 'aa').slice(0, 2), fields: 'id,name' }), expect: [200] },
      { label: 'an unknown field is refused', path: () => '/players/search' + q({ query: 'aa', fields: 'name,password' }), expect: [400] },
    ],
  },
  { id: 'players-by-name', method: 'GET', scope: 'protected', path: (s) => `/players/${encodeURIComponent(s.playerName ?? 'a')}`, okStatuses: [200, 400, 404], needs: ['server', 'player'], fuzzPathParamIndex: 2 },
  { id: 'players-bulk', method: 'POST', scope: 'protected', path: () => '/players', body: (s) => [s.playerId ? Number.parseInt(String(s.playerId).replace(/\D/g, ''), 10) || 1 : 1], okStatuses: [200, 400], needs: ['server'] },
  { id: 'top-players', method: 'GET', scope: 'public', path: (s) => `/top-players/${s.playerId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['server', 'player'] },

  // Statistics (public)
  { id: 'stats-player', method: 'GET', scope: 'public', path: (s) => `/statistics/player/${s.playerId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['server', 'player'] },
  { id: 'stats-alliance', snapshot: 'fields', method: 'GET', scope: 'public', path: (s) => `/statistics/alliance/${s.allianceId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['server', 'alliance'] },
  { id: 'stats-alliance-trimmed', snapshot: 'fields', method: 'GET', scope: 'public', path: (s) => `/statistics/alliance/${s.allianceId ?? '1'}` + q({ events: 'player_might_history,player_loot_history', limit: 5 }), okStatuses: [200, 400, 404], needs: ['server', 'alliance'], fuzzQuery: ['events', 'limit'] },
  { id: 'stats-alliance-pulse', snapshot: 'fields', method: 'GET', scope: 'public', path: (s) => `/statistics/alliance/${s.allianceId ?? '1'}/pulse`, okStatuses: [200, 400, 404], needs: ['server', 'alliance'] },
  { id: 'stats-ranking-player', method: 'GET', scope: 'public', path: (s) => `/statistics/ranking/player/${s.playerId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['server', 'player'] },
  { id: 'stats-player-event-duration', snapshot: 'fields', method: 'GET', scope: 'public', path: (s) => `/statistics/player/${s.playerId ?? '1'}/player_event_nomad_history/30`, okStatuses: [200, 400, 404], needs: ['server', 'player'] },
  { id: 'stats-player-trimmed', snapshot: 'fields', method: 'GET', scope: 'public', path: (s) => `/statistics/player/${s.playerId ?? '1'}` + q({ events: 'player_might_history,player_loot_history', since: 30, limit: 50, dedup: 1 }), okStatuses: [200, 400, 404], needs: ['server', 'player'], fuzzQuery: ['events', 'since', 'limit', 'dedup'] },
  { id: 'stats-player-summary', snapshot: 'shape', method: 'GET', scope: 'public', path: (s) => `/statistics/player/${s.playerId ?? '1'}/summary`, okStatuses: [200, 400, 404], needs: ['server', 'player'], cases: [
    { label: 'accepts a visit from the most viewed list', path: (s) => `/statistics/player/${s.playerId ?? '1'}/summary?source=most-viewed`, expect: [200, 400, 404] },
  ] },
  { id: 'stats-player-event-occurrences', method: 'GET', scope: 'public', path: (s) => `/statistics/player/${s.playerId ?? '1'}/player_event_nomad_history/occurrences`, okStatuses: [200, 400, 404], needs: ['server', 'player'], cases: [
    { label: 'rejects an unknown event', path: (s) => `/statistics/player/${s.playerId ?? '1'}/not_an_event/occurrences`, expect: [400] },
    { label: 'rejects a continuously sampled table', path: (s) => `/statistics/player/${s.playerId ?? '1'}/player_might_history/occurrences`, expect: [400] },
    { label: 'groups the weekly loot reset into weeks', path: (s) => `/statistics/player/${s.playerId ?? '1'}/player_loot_history/occurrences`, expect: [200, 400, 404] },
  ] },

  // Live ranking (public)
  {
    id: 'live-outer-realms',
    method: 'GET',
    scope: 'public',
    path: () => '/live-ranking/outer-realms' + q({ page: 1 }),
    okStatuses: [200, 400, 403],
    fuzzQuery: OUTER_REALMS_FILTER_PARAMS.concat('size'),
    cases: [
      { label: 'filtered by server', path: () => '/live-ranking/outer-realms' + q({ page: 1, server: 'FR1' }), expect: [200, 403] },
      { label: 'filtered by several servers', path: () => '/live-ranking/outer-realms' + q({ page: 1, server: 'FR1,DE1' }), expect: [200, 403] },
      { label: 'filtered by level range', path: () => '/live-ranking/outer-realms' + q({ page: 1, min_level: 70, max_level: 120 }), expect: [200, 403] },
      { label: 'filtered by might, score and rank', path: () => '/live-ranking/outer-realms' + q({ page: 1, min_might: 1000, max_might: 5000000, min_score: 1, max_score: 9000000, min_rank: 1, max_rank: 500 }), expect: [200, 403] },
      { label: 'only active players', path: () => '/live-ranking/outer-realms' + q({ page: 1, active: 1 }), expect: [200, 403] },
      { label: 'only climbing players', path: () => '/live-ranking/outer-realms' + q({ page: 1, movement: 'up' }), expect: [200, 403] },
      { label: 'castles near a point, closest first', path: () => '/live-ranking/outer-realms' + q({ page: 1, near: '500,500', radius: 100, order_by: 'distance' }), expect: [200, 403] },
      { label: 'sorted by might ascending, 50 a page', path: () => '/live-ranking/outer-realms' + q({ page: 1, order_by: 'might', order_dir: 'asc', size: 50 }), expect: [200, 403] },
      { label: 'malformed server refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, server: 'FR-1;' }), expect: [400] },
      { label: 'negative level refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, min_level: -5 }), expect: [400] },
      { label: 'fractional might refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, min_might: 1.5 }), expect: [400] },
      { label: 'unknown movement refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, movement: 'sideways' }), expect: [400] },
      { label: 'malformed near refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, near: '12' }), expect: [400] },
      { label: 'radius above the cap refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, near: '1,1', radius: 5000 }), expect: [400] },
      { label: 'distance sort without near refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, order_by: 'distance' }), expect: [400] },
      { label: 'unknown sort field refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, order_by: 'castle_position' }), expect: [400] },
      { label: 'unknown sort direction refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, order_dir: 'up' }), expect: [400] },
      { label: 'page size above the cap refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, size: 101 }), expect: [400] },
      { label: 'the E4K ranking answers on its own', path: () => '/live-ranking/outer-realms' + q({ page: 1, game: 'e4k' }), expect: [200, 403] },
      { label: 'an unknown game is refused', path: () => '/live-ranking/outer-realms' + q({ page: 1, game: 'gge' }), expect: [400] },
    ],
  },
  {
    id: 'live-outer-realms-export',
    method: 'GET',
    scope: 'public',
    path: () => '/live-ranking/outer-realms/export',
    okStatuses: [200, 400, 403],
    fuzzQuery: OUTER_REALMS_FILTER_PARAMS.concat('format'),
    cases: [
      { label: 'ndjson is served', path: () => '/live-ranking/outer-realms/export' + q({ format: 'ndjson' }), expect: [200, 403] },
      { label: 'csv is served', path: () => '/live-ranking/outer-realms/export' + q({ format: 'csv' }), expect: [200, 403] },
      { label: 'filters and sort apply', path: () => '/live-ranking/outer-realms/export' + q({ server: 'FR1', min_level: 70, order_by: 'score' }), expect: [200, 403] },
      { label: 'an unknown format is refused', path: () => '/live-ranking/outer-realms/export' + q({ format: 'xml' }), expect: [400] },
      { label: 'an invalid filter is refused', path: () => '/live-ranking/outer-realms/export' + q({ movement: 'sideways' }), expect: [400] },
      { label: 'the E4K ranking is exported on its own', path: () => '/live-ranking/outer-realms/export' + q({ game: 'e4k' }), expect: [200, 403] },
      { label: 'an unknown game is refused', path: () => '/live-ranking/outer-realms/export' + q({ game: 'gge' }), expect: [400] },
    ],
  },
  { id: 'live-outer-realms-search', method: 'GET', scope: 'public', path: (s) => '/live-ranking/outer-realms' + q({ page: 1, player_name: s.playerName ?? 'a' }), okStatuses: [200, 400, 403], needs: ['player'] },
  {
    id: 'live-outer-realms-player',
    method: 'GET',
    scope: 'public',
    path: (s) => `/live-ranking/outer-realms/player/${s.playerId ?? '1'}`,
    okStatuses: [200, 400, 404],
    needs: ['player'],
    cases: [
      { label: 'an E4K history is read on its own', path: (s) => `/live-ranking/outer-realms/player/${s.playerId ?? '1'}` + q({ game: 'e4k' }), expect: [200, 404] },
      { label: 'an unknown game is refused', path: (s) => `/live-ranking/outer-realms/player/${s.playerId ?? '1'}` + q({ game: 'gge' }), expect: [400] },
    ],
  },

  // WoA (protected + public player)
  {
    id: 'woa-events',
    method: 'GET',
    scope: 'protected',
    path: () => '/woa/events' + q({ page: 1 }),
    okStatuses: [200],
    needs: ['server'],
    semantic: { collection: 'events', idField: 'id', nonEmpty: true, paginated: true },
  },
  {
    id: 'woa-events-by-date',
    method: 'GET',
    scope: 'protected',
    path: (s) => `/woa/events/date/${s.woaEventDate ?? '2026-01-01'}` + q({ page: 1 }),
    okStatuses: [200, 400, 404],
    needs: ['server'],
    fuzzQuery: ['player_name', 'alliance_name'],
    cases: [
      { label: 'filtered by player', path: (s) => `/woa/events/date/${s.woaEventDate ?? '2026-01-01'}` + q({ page: 1, player_name: s.playerName ?? 'a' }), expect: [200, 400, 404] },
      { label: 'filtered by alliance', path: (s) => `/woa/events/date/${s.woaEventDate ?? '2026-01-01'}` + q({ page: 1, alliance_name: s.allianceName ?? 'a' }), expect: [200, 400, 404] },
    ],
  },
  {
    id: 'woa-events-by-id',
    method: 'GET',
    scope: 'protected',
    path: (s) => `/woa/events/id/${s.woaEventId ?? '1'}` + q({ page: 1 }),
    okStatuses: [200, 400, 404],
    needs: ['server'],
    fuzzQuery: ['player_name', 'alliance_name'],
    semantic: {
      collection: 'players',
      idField: 'player_id',
      nonEmpty: true,
      paginated: true,
      filtersCompose: false,
      filters: [
        { param: 'player_name', field: 'player_name', kind: 'eq' },
        { param: 'alliance_name', field: 'alliance_name', kind: 'eq' },
      ],
    },
    cases: [
      { label: 'filtered by player', path: (s) => `/woa/events/id/${s.woaEventId ?? '1'}` + q({ page: 1, player_name: s.playerName ?? 'a' }), expect: [200, 400, 404] },
      { label: 'filtered by alliance', path: (s) => `/woa/events/id/${s.woaEventId ?? '1'}` + q({ page: 1, alliance_name: s.allianceName ?? 'a' }), expect: [200, 400, 404] },
    ],
  },
  {
    id: 'woa-events-player',
    method: 'GET',
    scope: 'public',
    path: (s) => `/woa/events/player/${s.woaPlayerId ?? s.playerId ?? '1'}`,
    okStatuses: [200, 400, 404],
    shapeKeys: ['events', 'player', 'coverage'],
    needs: ['server', 'player'],
    fuzzPathParamIndex: 4,
    cases: [
      { label: 'player with no WoA history', path: (s) => `/woa/events/player/${s.playerId ?? '1'}`, expect: [200] },
      { label: 'unparseable player id', path: () => '/woa/events/player/not-an-id', expect: [400] },
    ],
  },

  {
    id: 'storms-meta',
    method: 'GET',
    scope: 'protected',
    path: () => '/storms/meta',
    okStatuses: [200],
    shapeKeys: ['season_started_at', 'scan_radius', 'last_scan_at', 'forts_count', 'isles_count'],
    needs: ['specialServer'],
    cases: [
      {
        label: 'rejects a server without storms',
        path: () => '/storms/meta',
        expect: [400],
        headers: (s) => (s.unsupportedServer ? { 'gge-server': s.unsupportedServer } : undefined),
      },
    ],
  },
  {
    id: 'storms-forts',
    method: 'GET',
    scope: 'protected',
    path: () => '/storms/forts' + q({ page: 1 }),
    okStatuses: [200],
    shapeKeys: ['forts', 'pagination'],
    needs: ['specialServer'],
    fuzzQuery: ['filterByAvailability', 'minAttacksLeft', 'positionX', 'positionY', 'maxDistance', 'size', 'orderBy', 'orderDirection', 'filterByIsleIds', 'nearPlayerName'],
    semantic: {
      collection: 'forts',
      idField: 'isle_id',
      idOf: (row) => `${row.kid}/${row.position_x}/${row.position_y}`,
      nonEmpty: true,
      paginated: true,
      filters: [
        { param: 'minAttacksLeft', field: 'attacks_left', kind: 'min', impossible: 11 },
      ],
      sorts: [
        { param: 'orderBy', value: 'attacksLeft', field: 'attacks_left', directionParam: 'orderDirection', ascending: 'asc', descending: 'desc' },
      ],
    },
    cases: [
      ...stormRejectedCases('/storms/forts'),
      { label: 'minAttacksLeft above the cap', path: () => '/storms/forts' + q({ page: 1, minAttacksLeft: 99 }), expect: [400] },
      { label: 'minAttacksLeft negative', path: () => '/storms/forts' + q({ page: 1, minAttacksLeft: -1 }), expect: [400] },
      { label: 'minAttacksLeft not an integer', path: () => '/storms/forts' + q({ page: 1, minAttacksLeft: 1.5 }), expect: [400] },
      { label: 'minAttacksLeft at the cap', path: () => '/storms/forts' + q({ page: 1, minAttacksLeft: 10 }), expect: [200] },
      { label: 'unknown filterByAvailability ignored', path: () => '/storms/forts' + q({ page: 1, filterByAvailability: 9 }), expect: [200] },
      { label: 'orderBy attacksLeft', path: () => '/storms/forts' + q({ page: 1, orderBy: 'attacksLeft', orderDirection: 'desc' }), expect: [200] },
    ],
  },
  {
    id: 'storms-forts-filtered',
    method: 'GET',
    scope: 'protected',
    path: () => '/storms/forts' + q({ page: 1, size: 50, filterByAvailability: 1, minAttacksLeft: 3, filterByIsleIds: '[1,2,3]', positionX: 640, positionY: 640, maxDistance: 200, orderBy: 'distance', orderDirection: 'asc' }),
    okStatuses: [200],
    shapeKeys: ['forts', 'pagination'],
    needs: ['specialServer'],
  },
  {
    id: 'storms-forts-near-player',
    method: 'GET',
    scope: 'protected',
    path: (s) => '/storms/forts' + q({ page: 1, nearPlayerName: s.castlePlayerName ?? s.playerName ?? 'a', orderBy: 'availability', orderDirection: 'desc' }),
    okStatuses: [200, 400],
    needs: ['specialServer', 'castlePlayer'],
  },
  {
    id: 'storms-isles',
    method: 'GET',
    scope: 'protected',
    path: () => '/storms/isles' + q({ page: 1 }),
    okStatuses: [200],
    shapeKeys: ['isles', 'pagination'],
    needs: ['specialServer'],
    fuzzQuery: ['filterByState', 'filterByOccupierName', 'positionX', 'positionY', 'maxDistance', 'size', 'orderBy', 'orderDirection', 'filterByIsleIds', 'nearPlayerName'],
    semantic: {
      collection: 'isles',
      idField: 'object_id',
      idOf: (row) => `${row.kid}/${row.position_x}/${row.position_y}`,
      nonEmpty: true,
      paginated: true,
      filters: [
        { param: 'filterByState', field: 'state', kind: 'eq', noUnmatchableValue: true, probeValue: (row) => Number(row.state) + 1, matches: (row, sent) => Number(row.state) + 1 === Number(sent) },
        { param: 'filterByOccupierName', field: 'occupier_name', kind: 'eq', with: { filterByState: 2 } },
      ],
    },
    cases: [
      ...stormRejectedCases('/storms/isles'),
      { label: 'filterByOccupierName too long', path: () => '/storms/isles' + q({ page: 1, filterByOccupierName: 'x'.repeat(41) }), expect: [400] },
      { label: 'filterByOccupierName unknown', path: () => '/storms/isles' + q({ page: 1, filterByOccupierName: 'zz-no-such-player-zz' }), expect: [200] },
      { label: 'unknown filterByState ignored', path: () => '/storms/isles' + q({ page: 1, filterByState: 9 }), expect: [200] },
      { label: 'fort-only orderBy ignored', path: () => '/storms/isles' + q({ page: 1, orderBy: 'attacksLeft', orderDirection: 'desc' }), expect: [200] },
      { label: 'orderBy availability', path: () => '/storms/isles' + q({ page: 1, orderBy: 'availability', orderDirection: 'desc' }), expect: [200] },
    ],
  },
  {
    id: 'storms-isles-filtered',
    method: 'GET',
    scope: 'protected',
    path: () => '/storms/isles' + q({ page: 1, size: 50, filterByState: 2, filterByIsleIds: '[10,11]', positionX: 640, positionY: 640, maxDistance: 200, orderBy: 'position', orderDirection: 'desc' }),
    okStatuses: [200],
    shapeKeys: ['isles', 'pagination'],
    needs: ['specialServer'],
  },
  {
    id: 'storms-isles-occupier',
    method: 'GET',
    scope: 'protected',
    path: (s) => '/storms/isles' + q({ page: 1, filterByOccupierName: s.stormOccupierName ?? s.playerName ?? 'a' }),
    okStatuses: [200],
    shapeKeys: ['isles', 'pagination'],
    needs: ['specialServer', 'player'],
  },
  {
    id: 'storms-isles-near-player',
    method: 'GET',
    scope: 'protected',
    path: (s) => '/storms/isles' + q({ page: 1, nearPlayerName: s.castlePlayerName ?? s.playerName ?? 'a', orderBy: 'distance' }),
    okStatuses: [200, 400],
    needs: ['specialServer', 'castlePlayer'],
  },

  // Aquamarine / Stormy Isles (mixed)
  { id: 'aquamarine-player', method: 'GET', scope: 'public', path: (s) => `/aquamarine/player/${s.playerId ?? '1'}`, okStatuses: [200, 400, 404], needs: ['server', 'player'] },
  {
    id: 'aquamarine',
    method: 'GET',
    scope: 'protected',
    path: () => '/aquamarine' + q({ page: 1 }),
    okStatuses: [200, 400],
    needs: ['server'],
    fuzzQuery: ['order_by', 'order_dir'],
    semantic: {
      collection: 'players',
      idField: 'player_id',
      nonEmpty: true,
      paginated: true,
      sorts: [
        { param: 'order_by', value: 'collected_at', field: 'last_collected_at', directionParam: 'order_dir', ascending: 'ASC', descending: 'DESC' },
      ],
    },
  },
  { id: 'aquamarine-ordered', method: 'GET', scope: 'protected', path: () => '/aquamarine' + q({ page: 1, order_by: 'collected_at', order_dir: 'ASC' }), okStatuses: [200, 400], needs: ['server'] },
  {
    id: 'stormy-isles',
    method: 'GET',
    scope: 'protected',
    path: () => '/stormy-isles' + q({ page: 1 }),
    okStatuses: [200, 400],
    needs: ['server'],
    fuzzQuery: ['order_by', 'order_dir', 'size', 'player_name', 'alliance_name', 'alliance_filter'],
    semantic: {
      collection: 'players',
      idField: 'player_id',
      nonEmpty: true,
      paginated: true,
      stableOrder: { order_by: 'might_current', order_dir: 'ASC' },
      filters: [
        { param: 'min_might', field: 'might_current', kind: 'min', impossible: 2_000_000_000 },
        { param: 'max_might', field: 'might_current', kind: 'max', impossible: 0 },
        { param: 'player_name', field: 'player_name', kind: 'contains' },
        { param: 'alliance_name', field: 'alliance_name', kind: 'contains' },
        {
          param: 'min_level',
          field: 'level+legendary_level',
          kind: 'min',
          impossible: 30_000,
          probeValue: (row) => Number(row.level) + Number(row.legendary_level),
          matches: (row, sent) => Number(row.level) + Number(row.legendary_level) >= Number(sent),
        },
        {
          param: 'max_level',
          field: 'level+legendary_level',
          kind: 'max',
          impossible: 0,
          probeValue: (row) => Number(row.level) + Number(row.legendary_level),
          matches: (row, sent) => Number(row.level) + Number(row.legendary_level) <= Number(sent),
        },
        { param: 'min_alliance_might', field: 'alliance_might', kind: 'min', impossible: 999_999_999_999 },
        { param: 'max_alliance_might', field: 'alliance_might', kind: 'max', noUnmatchableValue: true },
        { param: 'min_alliance_players', field: 'alliance_player_count', kind: 'min', impossible: 10_000 },
        { param: 'max_alliance_players', field: 'alliance_player_count', kind: 'max', noUnmatchableValue: true },
      ],
      sorts: [
        { param: 'order_by', value: 'might_current', field: 'might_current', directionParam: 'order_dir', ascending: 'ASC', descending: 'DESC' },
        { param: 'order_by', value: 'level', field: 'level', directionParam: 'order_dir', ascending: 'ASC', descending: 'DESC' },
        { param: 'order_by', value: 'alliance_might', field: 'alliance_might', directionParam: 'order_dir', ascending: 'ASC', descending: 'DESC' },
      ],
    },
    cases: [
      { label: 'min_level above smallint', path: () => '/stormy-isles' + q({ page: 1, min_level: 99_999 }), expect: [200, 400] },
      { label: 'max_level above smallint', path: () => '/stormy-isles' + q({ page: 1, max_level: 99_999 }), expect: [200, 400] },
      { label: 'min_level at the smallint ceiling', path: () => '/stormy-isles' + q({ page: 1, min_level: 32_767 }), expect: [200, 400] },
    ],
  },
  { id: 'stormy-isles-filtered', method: 'GET', scope: 'protected', path: () => '/stormy-isles' + q({ page: 1, order_by: 'alliance_might', order_dir: 'DESC', min_might: 1, min_alliance_players: 1, alliance_filter: 1, min_metric_100: 1 }), okStatuses: [200, 400], needs: ['server'] },
  {
    id: 'stormy-isles-player-filters',
    method: 'GET',
    scope: 'protected',
    path: (s) => '/stormy-isles' + q({
      page: 1,
      size: 20,
      order_by: 'might_current',
      order_dir: 'ASC',
      player_name: (s.playerName ?? 'a').slice(0, 1),
      alliance_name: (s.allianceName ?? 'a').slice(0, 1),
      min_might: 0,
      max_might: 2_000_000_000,
      min_level: 0,
      max_level: 2000,
      min_alliance_might: 0,
      max_alliance_might: 2_000_000_000,
      min_alliance_players: 0,
      max_alliance_players: 200,
    }),
    okStatuses: [200, 400],
    shapeKeys: ['players', 'snapshot_date', 'pagination'],
    needs: ['server', 'player', 'alliance'],
  },
  {
    id: 'stormy-isles-metric-filters',
    method: 'GET',
    scope: 'protected',
    path: () => '/stormy-isles' + q(
      Object.fromEntries([
        ['page', 1],
        ...STORMY_ISLES_METRIC_IDS.flatMap((id) => [
          [`min_metric_${id}`, 0],
          [`max_metric_${id}`, 2_000_000_000],
        ]),
      ]) as Record<string, number>,
    ),
    okStatuses: [200, 400],
    shapeKeys: ['players', 'snapshot_date', 'pagination'],
    needs: ['server'],
  },
  {
    id: 'export-players',
    method: 'GET',
    scope: 'protected',
    path: () => '/export/players' + q({ limit: 50 }),
    okStatuses: [200],
    shapeKeys: ['server', 'data_version', 'fields', 'page', 'players'],
    needs: ['server'],
    fuzzQuery: ['cursor', 'fields', 'limit', 'updated_since', 'alliance_id', 'active', 'format'],
    cases: [
      { label: 'default projection is the id triple', path: () => '/export/players' + q({ limit: 5 }), expect: [200] },
      { label: 'every column at once', path: () => '/export/players' + q({ limit: 5, fields: 'all' }), expect: [200] },
      { label: 'an unknown field is refused', path: () => '/export/players' + q({ limit: 5, fields: 'player_id,nope' }), expect: [400] },
      { label: 'a forged cursor is refused', path: () => '/export/players' + q({ cursor: 'not-a-cursor' }), expect: [400] },
      { label: 'limit above the cap is refused', path: () => '/export/players' + q({ limit: 5001 }), expect: [400] },
      { label: 'limit below one is refused', path: () => '/export/players' + q({ limit: 0 }), expect: [400] },
      { label: 'a non-integer limit is refused', path: () => '/export/players' + q({ limit: 1.5 }), expect: [400] },
      { label: 'an unparseable updated_since is refused', path: () => '/export/players' + q({ updated_since: 'yesterday' }), expect: [400] },
      { label: 'an unknown format is refused', path: () => '/export/players' + q({ format: 'csv' }), expect: [400] },
      { label: 'ndjson is served', path: () => '/export/players' + q({ limit: 5, format: 'ndjson' }), expect: [200] },
      { label: 'active players only', path: () => '/export/players' + q({ limit: 5, active: 1 }), expect: [200] },
      { label: 'restricted to one alliance', path: (s) => '/export/players' + q({ limit: 5, alliance_id: s.allianceId }), expect: [200] },
      { label: 'a stale ETag still returns the body', path: () => '/export/players' + q({ limit: 5 }), expect: [200], headers: () => ({ 'If-None-Match': 'W/"nope"' }) },
      { label: 'If-None-Match * is answered 304', path: () => '/export/players' + q({ limit: 5 }), expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
    semantic: {
      collection: 'players',
      idField: 'player_id',
      nonEmpty: true,
    },
  },
  {
    id: 'export-alliances',
    method: 'GET',
    scope: 'protected',
    path: () => '/export/alliances' + q({ limit: 50 }),
    okStatuses: [200],
    shapeKeys: ['server', 'data_version', 'fields', 'page', 'alliances'],
    needs: ['server'],
    fuzzQuery: ['cursor', 'fields', 'limit', 'only_populated'],
    cases: [
      { label: 'aggregates are joined on request', path: () => '/export/alliances' + q({ limit: 5, fields: 'alliance_name,player_count,might_current' }), expect: [200] },
      { label: 'every column at once', path: () => '/export/alliances' + q({ limit: 5, fields: 'all' }), expect: [200] },
      { label: 'an unknown field is refused', path: () => '/export/alliances' + q({ limit: 5, fields: 'nope' }), expect: [400] },
      { label: 'empty alliances can be dropped', path: () => '/export/alliances' + q({ limit: 5, only_populated: 1 }), expect: [200] },
      { label: 'ndjson is served', path: () => '/export/alliances' + q({ limit: 5, format: 'ndjson' }), expect: [200] },
    ],
    semantic: {
      collection: 'alliances',
      idField: 'alliance_id',
      nonEmpty: true,
    },
  },
  {
    id: 'export-castles',
    method: 'GET',
    scope: 'protected',
    path: () => '/export/castles' + q({ limit: 50 }),
    okStatuses: [200],
    shapeKeys: ['server', 'page', 'castles'],
    needs: ['server'],
    fuzzQuery: ['cursor', 'limit'],
    cases: [
      { label: 'ndjson is served', path: () => '/export/castles' + q({ limit: 5, format: 'ndjson' }), expect: [200] },
      { label: 'a forged cursor is refused', path: () => '/export/castles' + q({ cursor: '!!!' }), expect: [400] },
    ],
  },
  {
    id: 'changes',
    snapshot: 'fields',
    method: 'GET',
    scope: 'protected',
    path: () => '/changes' + q({ since: '2000-01-01T00:00:00.000Z', limit: 50 }),
    okStatuses: [200],
    shapeKeys: ['server', 'types', 'page', 'changes'],
    needs: ['server'],
    fuzzQuery: ['cursor', 'since', 'types', 'player_ids', 'alliance_ids', 'limit'],
    cases: [
      { label: 'defaults to the last 24 hours', path: () => '/changes', expect: [200] },
      { label: 'one type only', path: () => '/changes' + q({ since: '2000-01-01T00:00:00.000Z', types: 'membership' }), expect: [200] },
      { label: 'an unknown type is refused', path: () => '/changes' + q({ types: 'membership,nope' }), expect: [400] },
      { label: 'a forged cursor is refused', path: () => '/changes' + q({ cursor: 'nope' }), expect: [400] },
      { label: 'an unparseable since is refused', path: () => '/changes' + q({ since: 'last tuesday' }), expect: [400] },
      { label: 'limit above the cap is refused', path: () => '/changes' + q({ limit: 1001 }), expect: [400] },
      { label: 'restricted to one player', path: (s) => '/changes' + q({ since: '2000-01-01T00:00:00.000Z', player_ids: s.playerId }), expect: [200] },
      { label: 'restricted to one alliance', path: (s) => '/changes' + q({ since: '2000-01-01T00:00:00.000Z', alliance_ids: s.allianceId }), expect: [200] },
      { label: 'a malformed subject id is refused', path: () => '/changes' + q({ player_ids: 'abc' }), expect: [400] },
    ],
  },
  {
    id: 'player-profile',
    method: 'GET',
    scope: 'public',
    path: (s) => `/players/${s.playerId ?? '1'}/profile`,
    okStatuses: [200, 400, 404],
    shapeKeys: ['server', 'player'],
    needs: ['server', 'player'],
    fuzzQuery: ['include'],
    cases: [
      { label: 'narrowed to one section', path: (s) => `/players/${s.playerId ?? '1'}/profile` + q({ include: 'rank' }), expect: [200, 400, 404] },
      { label: 'the player row alone', path: (s) => `/players/${s.playerId ?? '1'}/profile` + q({ include: 'none' }), expect: [200, 400, 404] },
      { label: 'an unknown section is refused', path: (s) => `/players/${s.playerId ?? '1'}/profile` + q({ include: 'nope' }), expect: [400] },
      { label: 'an unparseable id is refused', path: () => '/players/not-an-id/profile', expect: [400] },
      { label: 'If-None-Match * is answered 304', path: (s) => `/players/${s.playerId ?? '1'}/profile`, expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'player-vicinity',
    method: 'GET',
    scope: 'public',
    snapshot: 'fields',
    path: (s) => `/players/${s.castlePlayerId ?? s.playerId ?? '1'}/vicinity`,
    okStatuses: [200, 400, 404],
    shapeKeys: ['server', 'radius', 'origins', 'neighbours', 'events'],
    needs: ['server', 'player'],
    fuzzQuery: ['radius'],
    cases: [
      { label: 'the widest radius', path: (s) => `/players/${s.castlePlayerId ?? s.playerId ?? '1'}/vicinity` + q({ radius: 50 }), expect: [200, 404] },
      { label: 'a radius below 5 is refused', path: (s) => `/players/${s.playerId ?? '1'}/vicinity` + q({ radius: 4 }), expect: [400] },
      { label: 'a radius above 50 is refused', path: (s) => `/players/${s.playerId ?? '1'}/vicinity` + q({ radius: 51 }), expect: [400] },
      { label: 'a fractional radius is refused', path: (s) => `/players/${s.playerId ?? '1'}/vicinity` + q({ radius: '12.5' }), expect: [400] },
      { label: 'an unparseable id is refused', path: () => '/players/not-an-id/vicinity', expect: [400] },
      { label: 'If-None-Match * is answered 304', path: (s) => `/players/${s.castlePlayerId ?? s.playerId ?? '1'}/vicinity`, expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'player-live-loot',
    method: 'GET',
    scope: 'public',
    snapshot: 'fields',
    path: (s) => `/players/${s.playerId ?? '1'}/live-loot`,
    okStatuses: [200, 400],
    shapeKeys: ['server', 'enabled', 'week_start', 'readings', 'current'],
    needs: ['server', 'player'],
    cases: [
      { label: 'an unparseable id is refused', path: () => '/players/not-an-id/live-loot', expect: [400] },
      { label: 'an id of no known server is refused', path: () => '/players/1999/live-loot', expect: [400] },
    ],
  },
  {
    id: 'alliance-profile',
    method: 'GET',
    scope: 'public',
    path: (s) => `/alliances/${s.allianceId ?? '1'}/profile`,
    okStatuses: [200, 400, 404],
    shapeKeys: ['server', 'alliance', 'statistics'],
    needs: ['server', 'alliance'],
    fuzzQuery: ['include'],
    cases: [
      { label: 'members only', path: (s) => `/alliances/${s.allianceId ?? '1'}/profile` + q({ include: 'members' }), expect: [200, 400, 404] },
      { label: 'an unknown section is refused', path: (s) => `/alliances/${s.allianceId ?? '1'}/profile` + q({ include: 'nope' }), expect: [400] },
      { label: 'an unknown alliance is a 404', path: () => '/alliances/99999999999/profile', expect: [400, 404] },
      { label: 'an unparseable id is refused', path: () => '/alliances/not-an-id/profile', expect: [400] },
    ],
  },
  {
    id: 'alliance-activity',
    method: 'GET',
    scope: 'public',
    path: (s) => `/alliances/${s.allianceId ?? '1'}/activity`,
    okStatuses: [200, 400, 404],
    shapeKeys: ['server', 'alliance_id', 'as_of', 'weeks', 'editions', 'members'],
    needs: ['server', 'alliance'],
    cases: [
      { label: 'an unknown alliance is a 404', path: () => '/alliances/99999999999/activity', expect: [400, 404] },
      { label: 'an unparseable id is refused', path: () => '/alliances/not-an-id/activity', expect: [400] },
      { label: 'If-None-Match * is answered 304', path: (s) => `/alliances/${s.allianceId ?? '1'}/activity`, expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  { id: 'admin-keys-list', snapshot: 'none', method: 'GET', scope: 'public', token: true, path: () => '/admin/api-keys', okStatuses: [401, 404] },
  { id: 'admin-keys-limits', snapshot: 'none', method: 'GET', scope: 'public', token: true, path: () => '/admin/api-keys/limits', okStatuses: [401, 404] },
  { id: 'admin-keys-create', snapshot: 'none', method: 'POST', scope: 'public', token: true, path: () => '/admin/api-keys', body: () => ({ partner: 'harness' }), okStatuses: [401, 404] },
  { id: 'admin-keys-update', snapshot: 'none', method: 'PATCH', scope: 'public', token: true, path: () => '/admin/api-keys/1', body: () => ({ note: 'harness' }), okStatuses: [401, 404] },
  { id: 'admin-keys-revoke', snapshot: 'none', method: 'POST', scope: 'public', token: true, path: () => '/admin/api-keys/1/revoke', okStatuses: [401, 404] },
  {
    id: 'chronicle',
    snapshot: 'none',
    method: 'GET',
    scope: 'public',
    path: (s) => `/chronicle/2026/${s.playerId ?? '1'}`,
    okStatuses: [200, 404],
    needs: ['server', 'player'],
    cases: [
      { label: 'an unparseable id is refused', path: () => '/chronicle/2026/not-an-id', expect: [400] },
      { label: 'a year before the first Chronicle is refused', path: (s) => `/chronicle/1999/${s.playerId ?? '1'}`, expect: [400] },
      { label: 'an unknown player has no Chronicle', path: () => '/chronicle/2026/99999999020', expect: [404] },
    ],
  },
  {
    id: 'seo-chronicle-head',
    snapshot: 'none',
    method: 'GET',
    scope: 'public',
    path: (s) => `/seo/chronicle/2026/${s.playerId ?? '1'}`,
    okStatuses: [200],
    kind: 'any',
    needs: ['server', 'player'],
    cases: [
      { label: 'an unparseable id answers the generic preview', path: () => '/seo/chronicle/2026/not-an-id', expect: [200] },
      { label: 'the preview in a language', path: (s) => `/seo/chronicle/2026/${s.playerId ?? '1'}` + q({ lang: 'fr' }), expect: [200] },
      { label: 'an unknown language falls back to English', path: (s) => `/seo/chronicle/2026/${s.playerId ?? '1'}` + q({ lang: 'xx' }), expect: [200] },
    ],
  },
  {
    id: 'og-chronicle-card',
    snapshot: 'none',
    method: 'GET',
    scope: 'public',
    bypass: true,
    path: (s) => `/assets/og/chronicle/2026/${s.playerId ?? '1'}.jpg`,
    okStatuses: [200, 404],
    kind: 'binary',
    needs: ['server', 'player'],
    cases: [
      { label: 'an unparseable id has no card', path: () => '/assets/og/chronicle/2026/not-an-id.jpg', expect: [404] },
      { label: 'the vertical story image', path: (s) => `/assets/og/chronicle/2026/${s.playerId ?? '1'}.jpg` + q({ format: 'story' }), expect: [200, 404] },
      { label: 'the card in a language', path: (s) => `/assets/og/chronicle/2026/${s.playerId ?? '1'}.jpg` + q({ lang: 'fr' }), expect: [200, 404] },
    ],
  },
  {
    id: 'seo-player-head',
    snapshot: 'shape',
    method: 'GET',
    scope: 'public',
    path: (s) => `/seo/player/${s.playerId ?? '1'}`,
    okStatuses: [200],
    kind: 'any',
    needs: ['server', 'player'],
    fuzzPathParamIndex: 3,
    cases: [
      { label: 'an unparseable id answers the generic preview', path: () => '/seo/player/not-an-id', expect: [200] },
      { label: 'an unknown player answers the generic preview', path: () => '/seo/player/99999999020', expect: [200] },
      { label: 'If-None-Match * is answered 304', path: (s) => `/seo/player/${s.playerId ?? '1'}`, expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'seo-alliance-head',
    snapshot: 'shape',
    method: 'GET',
    scope: 'public',
    path: (s) => `/seo/alliance/${s.allianceId ?? '1'}`,
    okStatuses: [200],
    kind: 'any',
    needs: ['server', 'alliance'],
    fuzzPathParamIndex: 3,
    cases: [
      { label: 'an unparseable id answers the generic preview', path: () => '/seo/alliance/not-an-id', expect: [200] },
      { label: 'an unknown alliance answers the generic preview', path: () => '/seo/alliance/99999999020', expect: [200] },
    ],
  },
  {
    id: 'seo-page-head',
    method: 'GET',
    scope: 'public',
    path: () => '/seo/page' + q({ path: '/event-thresholds', event: 'nomad' }),
    okStatuses: [200],
    kind: 'any',
    cases: [
      { label: 'a ranking page answers its own preview', path: () => '/seo/page' + q({ path: '/players' }), expect: [200] },
      { label: 'the release notes answer the running release', path: () => '/seo/page' + q({ path: '/release-notes' }), expect: [200] },
      { label: 'a game version answers its own preview', path: () => '/seo/page' + q({ path: '/game-updates/791.04' }), expect: [200] },
      { label: 'an unknown game version answers the generic preview', path: () => '/seo/page' + q({ path: '/game-updates/1.01' }), expect: [200] },
      { label: 'an unknown path answers the generic preview', path: () => '/seo/page' + q({ path: '/not-a-page' }), expect: [200] },
      { label: 'a missing path answers the generic preview', path: () => '/seo/page', expect: [200] },
      { label: 'an unknown event answers the page preview', path: () => '/seo/page' + q({ path: '/event-thresholds', event: 'unknown' }), expect: [200] },
      { label: 'If-None-Match * is answered 304', path: () => '/seo/page' + q({ path: '/players' }), expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'og-player-card',
    snapshot: 'shape',
    method: 'GET',
    scope: 'public',
    bypass: true,
    path: (s) => `/assets/og/player/${s.playerId ?? '1'}.jpg`,
    okStatuses: [200],
    kind: 'binary',
    needs: ['server', 'player'],
    cases: [
      { label: 'an unparseable id answers the generic card', path: () => '/assets/og/player/not-an-id.jpg', expect: [200] },
      { label: 'a cache-busting version is ignored', path: (s) => `/assets/og/player/${s.playerId ?? '1'}.jpg` + q({ v: 'anything' }), expect: [200] },
      { label: 'If-None-Match * is answered 304', path: (s) => `/assets/og/player/${s.playerId ?? '1'}.jpg`, expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'og-alliance-card',
    snapshot: 'shape',
    method: 'GET',
    scope: 'public',
    bypass: true,
    path: (s) => `/assets/og/alliance/${s.allianceId ?? '1'}.jpg`,
    okStatuses: [200],
    kind: 'binary',
    needs: ['server', 'alliance'],
    cases: [
      { label: 'an unknown alliance answers the generic card', path: () => '/assets/og/alliance/99999999020.jpg', expect: [200] },
      { label: 'a cache-busting version is ignored', path: (s) => `/assets/og/alliance/${s.allianceId ?? '1'}.jpg` + q({ v: 'anything' }), expect: [200] },
    ],
  },
  {
    id: 'og-event-podium-card',
    snapshot: 'shape',
    method: 'GET',
    scope: 'public',
    bypass: true,
    path: (s) => `/assets/og/event/outer-realms/${s.outerRealmsEventNumber ?? 1}.jpg`,
    okStatuses: [200],
    kind: 'binary',
    cases: [
      { label: 'an unknown event type is refused', path: () => '/assets/og/event/grand-tournament/1.jpg', expect: [400] },
      { label: 'a non-numeric event number is refused', path: () => '/assets/og/event/outer-realms/1e3.jpg', expect: [400] },
      { label: 'an event never collected answers 404', path: () => '/assets/og/event/beyond-the-horizon/999999.jpg', expect: [404] },
      { label: 'a link code is read like the number it carries', path: () => '/assets/og/event/outer-realms/00cqply.jpg', expect: [200, 404] },
      { label: 'an E4K card is read from the E4K store', path: () => '/assets/og/event/outer-realms/1.jpg' + q({ game: 'e4k' }), expect: [200, 404] },
      { label: 'an unknown game is refused', path: () => '/assets/og/event/outer-realms/1.jpg' + q({ game: 'gge' }), expect: [400] },
      { label: 'If-None-Match * is answered 304', path: (s) => `/assets/og/event/outer-realms/${s.outerRealmsEventNumber ?? 1}.jpg`, expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'release-notes',
    snapshot: 'fields',
    method: 'GET',
    scope: 'public',
    path: () => '/release-notes',
    okStatuses: [200],
    shapeKeys: ['releases'],
    cases: [
      { label: 'If-None-Match * is answered 304', path: () => '/release-notes', expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'game-updates',
    method: 'GET',
    scope: 'public',
    path: () => '/game-updates',
    okStatuses: [200],
    shapeKeys: ['updates'],
    cases: [
      { label: 'If-None-Match * is answered 304', path: () => '/game-updates', expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'game-update',
    method: 'GET',
    scope: 'public',
    path: () => '/game-updates/791.04',
    okStatuses: [200],
    shapeKeys: ['version', 'summary', 'facts', 'images', 'cover', 'showcase', 'credit'],
    cases: [
      { label: 'If-None-Match * is answered 304', path: () => '/game-updates/791.04', expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
      { label: 'a version without a report answers 404', path: () => '/game-updates/1.01', expect: [404] },
      { label: 'a value that is no version is refused', path: () => '/game-updates/latest', expect: [400] },
      { label: 'a path escaping the folder is refused', path: () => '/game-updates/..%2F791.04', expect: [400] },
    ],
  },
  {
    id: 'videos',
    method: 'GET',
    scope: 'public',
    path: () => '/videos',
    okStatuses: [200],
    shapeKeys: ['communities', 'videos'],
    cases: [
      { label: 'If-None-Match * is answered 304', path: () => '/videos', expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'video-thumbnail',
    method: 'GET',
    scope: 'public',
    bypass: true,
    path: () => '/assets/videos/exampleVid0.webp',
    okStatuses: [200],
    kind: 'binary',
    cases: [
      { label: 'If-None-Match * is answered 304', path: () => '/assets/videos/exampleVid0.webp', expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
      { label: 'a video outside the catalog answers 404', path: () => '/assets/videos/aaaaaaaaaaa.webp', expect: [404] },
      { label: 'a path escaping the folder answers 404', path: () => '/assets/videos/..%2F..%2Fcatalog.webp', expect: [404] },
    ],
  },
  {
    id: 'datasets',
    snapshot: 'shape',
    method: 'GET',
    scope: 'public',
    path: () => '/datasets',
    okStatuses: [200],
    shapeKeys: ['retention_days', 'servers'],
    cases: [
      { label: 'If-None-Match * is answered 304', path: () => '/datasets', expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'datasets-file',
    snapshot: 'none',
    method: 'GET',
    scope: 'public',
    path: (s) => `/datasets/${s.server ?? 'FR1'}/2026-07-29/players.ndjson.gz`,
    okStatuses: [200, 404],
    kind: 'any',
    fuzzPathParamIndex: 2,
    cases: [
      { label: 'a malformed date is refused', path: (s) => `/datasets/${s.server ?? 'FR1'}/2026-7-29/players.ndjson.gz`, expect: [400] },
      { label: 'a file outside the set is refused', path: (s) => `/datasets/${s.server ?? 'FR1'}/2026-07-29/manifest.json`, expect: [400] },
      { label: 'a day never written answers 404', path: (s) => `/datasets/${s.server ?? 'FR1'}/2000-01-01/players.ndjson.gz`, expect: [404] },
      { label: 'a path escaping the folder answers 404', path: () => '/datasets/..%2F..%2Fetc/2026-07-29/players.ndjson.gz', expect: [404] },
    ],
  },
  {
    id: 'og-release-notes-card',
    snapshot: 'shape',
    method: 'GET',
    scope: 'public',
    bypass: true,
    path: () => '/assets/og/release-notes.jpg',
    okStatuses: [200],
    kind: 'binary',
    cases: [
      { label: 'a cache-busting version is ignored', path: () => '/assets/og/release-notes.jpg' + q({ v: 'anything' }), expect: [200] },
      { label: 'If-None-Match * is answered 304', path: () => '/assets/og/release-notes.jpg', expect: [304], headers: () => ({ 'If-None-Match': '*' }) },
    ],
  },
  {
    id: 'bulk-players',
    method: 'POST',
    scope: 'public',
    path: () => '/bulk/players',
    body: (s) => [s.playerId ?? '1'],
    okStatuses: [200, 400],
    shapeKeys: ['requested', 'resolved', 'servers', 'missing', 'players'],
    needs: ['server', 'player'],
  },
  {
    id: 'bulk-alliances',
    method: 'POST',
    scope: 'public',
    path: () => '/bulk/alliances',
    body: (s) => ({ ids: [s.allianceId ?? '1'] }),
    okStatuses: [200, 400],
    shapeKeys: ['requested', 'resolved', 'servers', 'missing', 'alliances'],
    needs: ['server', 'alliance'],
  },
];

export const BYPASS_ENDPOINTS = CATALOG.filter((e) => e.bypass);
export const RATE_LIMITED_PROBE: Endpoint = CATALOG.find((e) => e.id === 'servers')!;
