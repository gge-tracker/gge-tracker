import { ApiHelper } from '../helper/api-helper';

interface AccountClaims {
  gameId: number;
  networkId: number;
  instanceId: number;
  playerId: number;
}

/**
 * Trades a game account's store token for a browser shop session
 */
export abstract class StoreShopSession {
  private static readonly ACCOUNTS_URL = 'https://accounts.public.ggs-ep.com';
  private static readonly SHOP_ORIGIN = 'https://e4k.goodgamestudios.com';
  private static readonly CACHE_KEY = 'offers:shop-token';
  private static readonly EXPIRATION_MARGIN_SECONDS = 600;
  private static readonly FAILURE_PAUSE_SECONDS = 1800;
  private static readonly TIMEOUT_MS = 15_000;
  private static readonly pending = new Map<string, Promise<string | null>>();

  public static async getToken(
    accountName: string,
    accountToken: string,
    forceRefresh = false,
  ): Promise<string | null> {
    const cacheKey = `${this.CACHE_KEY}:${accountName}`;
    if (await ApiHelper.redisClient.get(`${cacheKey}:failed`)) return null;
    if (forceRefresh) await ApiHelper.redisClient.del(cacheKey);
    else {
      const cached = await ApiHelper.redisClient.get(cacheKey);
      if (cached) return cached;
    }
    let pending = this.pending.get(accountName);
    if (!pending) {
      pending = this.openSession(cacheKey, accountToken).finally(() => this.pending.delete(accountName));
      this.pending.set(accountName, pending);
    }
    return pending;
  }

  private static async openSession(cacheKey: string, accountToken: string): Promise<string | null> {
    const outcome = await this.tryOpenSession(accountToken).catch(() => ({ failedStep: 'network' }));
    if ('token' in outcome) {
      await ApiHelper.updateCache(cacheKey, outcome.token, outcome.timeToLive, true);
      return outcome.token;
    }
    console.warn(
      '[offers] browser shop session could not be opened (%s), retried in %ds',
      outcome.failedStep,
      this.FAILURE_PAUSE_SECONDS,
    );
    await ApiHelper.updateCache(`${cacheKey}:failed`, outcome.failedStep, this.FAILURE_PAUSE_SECONDS, true);
    return null;
  }

  private static async tryOpenSession(
    accountToken: string,
  ): Promise<{ token: string; timeToLive: number } | { failedStep: string }> {
    const claims = this.readClaims(accountToken);
    if (!claims) return { failedStep: 'token claims' };
    const code = await this.readShopCode(claims, accountToken);
    if (!code) return { failedStep: 'shop code' };
    const session = await this.logIn(code);
    if (!session) return { failedStep: 'login' };
    return { token: session.token, timeToLive: Math.max(60, session.maxAgeSeconds - this.EXPIRATION_MARGIN_SECONDS) };
  }

  private static async readShopCode(claims: AccountClaims, accountToken: string): Promise<string | null> {
    const player = `${claims.gameId}-${claims.networkId}-${claims.instanceId}-${claims.playerId}`;
    const response = await fetch(`${this.ACCOUNTS_URL}/players/${player}/gnip-phrase`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${accountToken}` },
      signal: AbortSignal.timeout(this.TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json().catch(() => null)) as { gnipPhrase?: unknown } | null;
    return typeof body?.gnipPhrase === 'string' && body.gnipPhrase.length > 0 ? body.gnipPhrase : null;
  }

  private static async logIn(code: string): Promise<{ token: string; maxAgeSeconds: number } | null> {
    const response = await fetch(`${this.ACCOUNTS_URL}/login/lemonstand`, {
      method: 'POST',
      headers: { Origin: this.SHOP_ORIGIN, Referer: `${this.SHOP_ORIGIN}/`, 'User-Agent': 'Mozilla/5.0' },
      body: new URLSearchParams({ gnipPhrase: code, errorUrl: `${this.SHOP_ORIGIN}/?lang=en` }),
      redirect: 'manual',
      signal: AbortSignal.timeout(this.TIMEOUT_MS),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const token = /^token=([^;]+)/.exec(cookie)?.[1];
      if (!token) continue;
      const maxAge = Number(/max-age=(\d+)/i.exec(cookie)?.[1]);
      return { token, maxAgeSeconds: Number.isFinite(maxAge) ? maxAge : 0 };
    }
    return null;
  }

  private static readClaims(token: string): AccountClaims | null {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (claims === null || typeof claims !== 'object') return null;
    const fields = [claims?.gameId, claims?.networkId, claims?.instanceId, claims?.playerId];
    if (!fields.every((value) => Number.isInteger(value))) return null;
    return {
      gameId: claims.gameId,
      networkId: claims.networkId,
      instanceId: claims.instanceId,
      playerId: claims.playerId,
    };
  }
}
