import { RESP_TYPES, RedisClientType } from 'redis';
import type { CacheStore } from './cache-store';

// Keys another service writes or reads, or that describe what both backends share (the assets volume, the store proxy budget)
const SHARED_KEY_PREFIXES = [
  'fill-version:',
  'live-version:',
  'live-castles-read-at:',
  'dungeon-version:',
  'storm-version:',
  'global-ranking:version',
  'grand-tournament:event-dates:version',
  'rift-raid:event-dates:version',
  'kingdoms-league-version:',
  'temporaryServerData',
  'outerRealms',
  'temp-server-settings',
  'division-rounds:',
  'offers:',
  'gge_build_version',
  'ItemsVersion',
];

const KEYED_COMMANDS = new Set([
  'get',
  'set',
  'setEx',
  'del',
  'exists',
  'expire',
  'ttl',
  'incr',
  'hGet',
  'hSet',
  'hmGet',
  'mGet',
  'hGetAll',
  'sAdd',
  'sMembers',
]);

export function isSharedKey(key: string): boolean {
  return SHARED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function namespacedKey(key: string, namespace: string): string {
  return isSharedKey(key) ? key : `${namespace}:${key}`;
}

export function createCacheStore(client: RedisClientType, namespace: string | undefined): CacheStore {
  const rename = (key: unknown): unknown => {
    if (!namespace) return key;
    if (typeof key === 'string') return namespacedKey(key, namespace);
    if (Array.isArray(key)) return key.map((entry) => rename(entry));
    return key;
  };
  const buffers = client.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
  return new Proxy(client, {
    get(target, property): unknown {
      if (property === 'getBuffer') return (key: string) => buffers.get(rename(key) as string);
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function' || property === 'constructor') return value;
      if (!KEYED_COMMANDS.has(String(property))) return value.bind(target);
      return (...parameters: unknown[]) => {
        parameters[0] = rename(parameters[0]);
        return value.apply(target, parameters);
      };
    },
  }) as unknown as CacheStore;
}
