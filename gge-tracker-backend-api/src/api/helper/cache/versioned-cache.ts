import { ApiHelper } from '../api-helper';

interface Versioned<T> {
  version: string;
  value: T;
}

/**
 * Keeps one Redis entry per key and replaces it when its version changes
 */
export abstract class VersionedCache {
  private static readonly pending = new Map<string, Promise<unknown>>();

  public static async remember<T>(
    key: string,
    version: string,
    ttlSeconds: number,
    produce: () => Promise<T>,
  ): Promise<T> {
    const stored = await ApiHelper.redisClient.get(key);
    const entry = stored ? (JSON.parse(stored) as Versioned<T>) : null;
    if (entry?.version === version) return entry.value;
    return this.shared(`${key}:${version}`, async () => {
      const value = await produce();
      void ApiHelper.updateCache(key, { version, value }, ttlSeconds);
      return value;
    });
  }

  private static async shared<T>(key: string, produce: () => Promise<T>): Promise<T> {
    const inFlight = this.pending.get(key) as Promise<T> | undefined;
    if (inFlight !== undefined) return inFlight;
    const computation = produce().finally(() => this.pending.delete(key));
    this.pending.set(key, computation);
    return computation;
  }
}
