import type { CacheStore } from './cache-store';

export async function getCacheVersion(redis: CacheStore, language: string): Promise<string> {
  return (await redis.get(`fill-version:${language}`)) ?? '1';
}
