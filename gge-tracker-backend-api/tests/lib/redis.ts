/**
 * Redis access to the mocked backend's cache database
 */
import { createClient, RedisClientType } from 'redis';

export type CacheClient = RedisClientType;

// strict is off, so node-redis types a missing value as {} instead of null.
export async function readKey(
  client: CacheClient,
  key: string,
): Promise<string | null> {
  return (await client.get(key)) as string | null;
}

export async function openMockedCache(): Promise<CacheClient> {
  const client = createClient({
    url: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1',
    socket: { connectTimeout: 3000, reconnectStrategy: false },
  });
  client.on('error', () => undefined);
  await client.connect();
  return client;
}
