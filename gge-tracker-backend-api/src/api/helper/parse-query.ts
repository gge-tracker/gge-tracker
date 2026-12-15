import { QueryField } from '../interfaces/interfaces';

type QueryFlagValue = 0 | 1 | undefined;

/**
 * Anything that is not a primitive or a list of primitives is rejected instead of being coerced
 */
export const toQueryText = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    const parts = value.map((entry) => toQueryText(entry));
    return parts.includes(undefined) ? undefined : parts.join(',');
  }
  return undefined;
};

export const qNumber = (
  options: {
    min?: number;
    max?: number;
    default?: number;
  } = {},
): QueryField<number | undefined> => ({
  parse: (value): number | undefined => {
    const text = toQueryText(value);
    if (text === undefined) return options.default;

    const n = Number.parseInt(text, 10);
    if (Number.isNaN(n)) return options.default;
    if (options.min !== undefined && n < options.min) return options.default;
    if (options.max !== undefined && n > options.max) return options.default;

    return n;
  },
});

export const qString = (options: { max?: number } = {}): QueryField<string | undefined> => ({
  parse: (value): string | undefined => {
    const text = toQueryText(value);
    if (text === undefined) return;
    const s = text.trim();
    if (options.max !== undefined && s.length > options.max) return undefined;
    return s.length > 0 ? s : undefined;
  },
});

export const qLowerString = (): QueryField<string | undefined> => ({
  parse: (value): string | undefined => {
    const text = toQueryText(value);
    if (text === undefined) return;
    const s = text.trim().toLowerCase();
    return s.length > 0 ? s : undefined;
  },
});

export const qFlag = (): QueryField<QueryFlagValue> => ({
  parse: (value): QueryFlagValue => {
    if (value === '0' || value === 0) return 0;
    if (value === '1' || value === 1) return 1;
    return undefined;
  },
});

export const qLevelPair = (options: {
  maxLevel: number;
  maxLegendaryLevel: number;
}): QueryField<[number | undefined, number | undefined]> => ({
  parse: (value): [number | undefined, number | undefined] => {
    const text = toQueryText(value);
    if (!text) return [undefined, undefined];

    const [a, b] = text.split('/');
    return [
      qNumber({ min: 0, max: options.maxLevel }).parse(a),
      qNumber({ min: 0, max: options.maxLegendaryLevel }).parse(b),
    ];
  },
});

export const qOrderType = (): QueryField<'ASC' | 'DESC'> => ({
  parse: (value): 'ASC' | 'DESC' | undefined => {
    if (typeof value !== 'string') return 'ASC';
    const s = value.trim().toUpperCase();
    return s === 'ASC' || s === 'DESC' ? s : 'ASC';
  },
});

export const qNumberArray = (): QueryField<number[] | undefined> => ({
  parse: (value): number[] | undefined => {
    const text = toQueryText(value);
    if (!text) return;

    const array = text
      .split(',')
      .map((v) => Number.parseInt(v, 10))
      .filter((v) => !Number.isNaN(v));

    return array.length > 0 ? array : undefined;
  },
});

export const qKingdomArray = (): QueryField<number[] | undefined> => ({
  parse: (value): number[] | undefined => {
    const text = toQueryText(value);
    if (!text) return;
    const authorizedKingdoms = new Set([1, 2, 3, 999]);
    const array = text
      .split(',')
      .map((v) => Number.parseInt(v, 10))
      .filter((v) => !Number.isNaN(v) && authorizedKingdoms.has(v));
    return array.length > 0 ? array : undefined;
  },
});

export const qOrderBy = (allowedValues: string[], defaultValue?: string): QueryField<string | undefined> => ({
  parse: (value): string | undefined => {
    if (typeof value !== 'string') return defaultValue;
    const s = value.trim();
    return allowedValues.includes(s) ? s : defaultValue;
  },
});

export const qSearchType = (): QueryField<string | undefined> => ({
  parse: (value): string | undefined => {
    if (typeof value !== 'string') return;
    const s = value.trim().toLowerCase();
    return s === 'player' || s === 'alliance' ? s : undefined;
  },
});

export interface QuerySchema {
  page: QueryField<number | undefined>;
  minHonor: QueryField<number | undefined>;
  maxHonor: QueryField<number | undefined>;
  minMight: QueryField<number | undefined>;
  maxMight: QueryField<number | undefined>;
  minAllianceMight: QueryField<number | undefined>;
  maxAllianceMight: QueryField<number | undefined>;
  minMightAllTime: QueryField<number | undefined>;
  maxMightAllTime: QueryField<number | undefined>;
  minLoot: QueryField<number | undefined>;
  maxLoot: QueryField<number | undefined>;
  minLevel: QueryField<[number | undefined, number | undefined]>;
  maxLevel: QueryField<[number | undefined, number | undefined]>;
  minFame: QueryField<number | undefined>;
  maxFame: QueryField<number | undefined>;
  castleCountMin: QueryField<number | undefined>;
  castleCountMax: QueryField<number | undefined>;
  orderBy: QueryField<string | undefined>;
  allianceFilter: QueryField<QueryFlagValue>;
  protectionFilter: QueryField<QueryFlagValue>;
  banFilter: QueryField<QueryFlagValue>;
  inactiveFilter: QueryField<QueryFlagValue>;
  ruinFilter: QueryField<QueryFlagValue>;
  playerNameForDistance: QueryField<string | undefined>;
  allianceRankFilter: QueryField<number[] | undefined>;
  orderType: QueryField<string | undefined>;
  alliance: QueryField<string | undefined>;
  castleType: QueryField<number | undefined>;
  movementType: QueryField<number | undefined>;
  searchType: QueryField<string | undefined>;
  search: QueryField<string | undefined>;
  allianceId: QueryField<number | undefined>;
  minPlayerCount: QueryField<number | undefined>;
  maxPlayerCount: QueryField<number | undefined>;
  minActivePlayerCount: QueryField<number | undefined>;
  maxActivePlayerCount: QueryField<number | undefined>;
  kingdomFilter: QueryField<number[] | undefined>;
  stormyIslandsFilter: QueryField<number | undefined>;
  leftAllianceDays: QueryField<number | undefined>;
  switchedAllianceDays: QueryField<number | undefined>;
}

export const querySchema = (limits: {
  maxBigValue?: number;
  orderByValues?: string[];
  orderByDefault?: string;
}): QuerySchema => ({
  page: qNumber({ min: 1, max: limits.maxBigValue, default: 1 }),
  minHonor: qNumber({ max: limits.maxBigValue }),
  maxHonor: qNumber({ max: limits.maxBigValue }),
  minMight: qNumber({ max: limits.maxBigValue }),
  maxMight: qNumber({ max: limits.maxBigValue }),
  minAllianceMight: qNumber({ max: limits.maxBigValue }),
  maxAllianceMight: qNumber({ max: limits.maxBigValue }),
  minMightAllTime: qNumber({ max: limits.maxBigValue }),
  maxMightAllTime: qNumber({ max: limits.maxBigValue }),
  minLoot: qNumber({ max: limits.maxBigValue }),
  maxLoot: qNumber({ max: limits.maxBigValue }),
  minLevel: qLevelPair({ maxLevel: 70, maxLegendaryLevel: 950 }),
  maxLevel: qLevelPair({ maxLevel: 70, maxLegendaryLevel: 950 }),
  castleCountMin: qNumber({ max: limits.maxBigValue }),
  castleCountMax: qNumber({ max: limits.maxBigValue }),
  minFame: qNumber({ max: limits.maxBigValue }),
  maxFame: qNumber({ max: limits.maxBigValue }),
  orderBy: qOrderBy(limits.orderByValues, limits.orderByDefault),
  allianceFilter: qFlag(),
  alliance: qString({ max: 100 }),
  allianceId: qNumber({ max: limits.maxBigValue }),
  protectionFilter: qFlag(),
  banFilter: qFlag(),
  inactiveFilter: qFlag(),
  ruinFilter: qFlag(),
  stormyIslandsFilter: qNumber({ min: -1, max: 1 }),
  kingdomFilter: qKingdomArray(),
  playerNameForDistance: qLowerString(),
  allianceRankFilter: qNumberArray(),
  orderType: qOrderType(),
  castleType: qNumber({ min: -1, max: 100 }),
  movementType: qNumber({ min: -1, max: 3 }),
  searchType: qSearchType(),
  minPlayerCount: qNumber({ min: 0, max: 65 }),
  maxPlayerCount: qNumber({ min: 0, max: 65 }),
  minActivePlayerCount: qNumber({ min: 0, max: 65 }),
  maxActivePlayerCount: qNumber({ min: 0, max: 65 }),
  search: qString({ max: 40 }),
  leftAllianceDays: qNumber({ min: 1, max: 30 }),
  switchedAllianceDays: qNumber({ min: 1, max: 30 }),
});

type InferSchema<T> = {
  [K in keyof T]: T[K] extends QueryField<infer R> ? R : never;
};

export const parseQuery = (query: Record<string, unknown>, schema: QuerySchema): InferSchema<QuerySchema> => {
  const result = {} as InferSchema<QuerySchema>;

  for (const key in schema) {
    result[key] = schema[key].parse(query[key]);
  }

  return result;
};
