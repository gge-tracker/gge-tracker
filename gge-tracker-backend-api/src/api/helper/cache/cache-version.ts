import type { CacheStore } from './cache-store';

export async function getCacheVersion(redis: CacheStore, language: string): Promise<string> {
  return (await redis.get(`fill-version:${language}`)) ?? '1';
}

export async function getLiveAwareVersion(redis: CacheStore, language: string): Promise<string> {
  const [fill, live] = await Promise.all([getCacheVersion(redis, language), redis.get(`live-version:${language}`)]);
  return live ? `${fill}.${live}` : fill;
}
