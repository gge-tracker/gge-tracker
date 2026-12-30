import { randomBytes } from 'node:crypto';
import axios from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { GgeTrackerServersEnum } from '../enums/gge-tracker-servers.enums';
import { ApiHelper } from '../helper/api-helper';
import { RankingGame, RankingUniverse } from '../helper/ranking-universe';
import { StoreShopSession } from './store-shop-session';

export interface CatalogProfile {
  locale: string;
  level: number;
  legendaryLevel: number;
}

export interface StoreOffer {
  id?: unknown;
  price?: unknown;
  currencyCode?: unknown;
  currency?: unknown;
  [field: string]: unknown;
}

type StoreCatalog = Record<string, { data?: { offers?: unknown } } | undefined>;

export interface ReferenceCatalog {
  catalog: unknown;
  storePriced: boolean;
}

export interface AccountCatalog extends ReferenceCatalog {
  account: string;
}

export interface StoreAccount {
  name: string;
  server: string;
  zoneId: number;
  game: RankingGame;
}

export interface StoreCustomer {
  country: string | null;
  lastProviderId: string | null;
}

/**
 * Reads the GGS cash offers catalog, with one reference account per role
 */
export abstract class StoreCatalogClient {
  // E4K accounts never follow their IP, so E4K has a reference only
  public static readonly REFERENCE_SERVERS: Readonly<Record<RankingGame, GgeTrackerServersEnum>> = {
    ep: GgeTrackerServersEnum.NL1,
    e4k: GgeTrackerServersEnum.E4K_FR1,
  };
  public static readonly PRICE_SERVER = GgeTrackerServersEnum.ASIA;
  public static readonly REFERENCE_CURRENCY = 'EUR';
  // Mock, dev only
  public static readonly MOCK_CURRENCY = 'GGS-mock';
  public static readonly CURRENCY_REGIONS: Readonly<Record<string, string>> = {
    EUR: 'de',
    USD: 'us',
    GBP: 'gb',
    BRL: 'br',
    TRY: 'tr',
    PLN: 'pl',
    CZK: 'cz',
    HUF: 'hu',
    RON: 'ro',
    SEK: 'se',
    AUD: 'au',
    JPY: 'jp',
    KRW: 'kr',
    INR: 'in',
    SAR: 'sa',
    AED: 'ae',
    TWD: 'tw',
  };

  private static readonly CASH_OFFERS_URL = 'https://api-ggs-canvas.public.ggs-ep.com/cashoffers/catalogs';
  private static readonly TOKEN_CACHE_KEY = 'offers:token';
  private static readonly TOKEN_EXPIRATION_MARGIN = 60;
  private static readonly CATALOG_TIMEOUT = 15_000;
  private static readonly PLATFORM_CONTEXTS: Readonly<Record<RankingGame, Record<string, unknown>>> = {
    ep: {
      gamePlatform: ['web'],
      gameDistributionChannel: ['goodgamestudios'],
      storePaymentService: 'ggs_payment',
      storeIntegrationType: 'embedded',
    },
    e4k: {
      gamePlatform: ['ios', 'android'],
      gameDistributionChannel: ['googleplay', 'itunes', 'huawei', 'amazon', 'samsung'],
      storePaymentService: 'ggs_payment',
      storeIntegrationType: 'standalone',
    },
  };
  private static readonly PRIVATE_FIELDS = new Set([
    'customer',
    'transactionId',
    'settings',
    '_failed',
    'header',
    'hardCurrencyBalance',
  ]);

  // Measured: the country the store reports changes at most every ~10s, whichever account asks
  private static readonly REGION_SETTLE_MS = 15_000;
  private static readonly REFERENCE_ATTEMPTS = 2;
  private static readonly REFERENCE_MAX_ACCOUNTS = 3;
  private static readonly LAST_CALL_KEY = 'offers:store:last-call';
  private static readonly LAST_CALL_SECONDS = 120;
  private static readonly QUIET_ATTEMPTS = 8;

  private static lastRegionalCallAt = 0;
  private static readonly pendingTokens = new Map<string, Promise<string | null>>();
  private static readonly egressAgents = new Map<string, { session: string; agent: HttpsProxyAgent<string> }>();

  public static isEgressConfigured(): boolean {
    const { STORE_EGRESS_HOST, STORE_EGRESS_PORT, STORE_EGRESS_USER, STORE_EGRESS_PASSWORD } = process.env;
    return Boolean(STORE_EGRESS_HOST && STORE_EGRESS_PORT && STORE_EGRESS_USER && STORE_EGRESS_PASSWORD);
  }

  public static accountOf(serverName: string): StoreAccount | null {
    const server = ApiHelper.ggeTrackerManager.get(serverName);
    if (!server?.zone || !server?.zoneId) return null;
    return {
      name: server.zone,
      server: serverName,
      zoneId: server.zoneId,
      game: RankingUniverse.gameOfServerName(serverName),
    };
  }

  public static defaultReferenceAccount(game: RankingGame): StoreAccount | null {
    return this.accountOf(this.REFERENCE_SERVERS[game]);
  }

  public static async fetchReferenceCatalog(
    profile: CatalogProfile,
    accounts: StoreAccount[],
  ): Promise<AccountCatalog | null> {
    let partial: AccountCatalog | null = null;
    let calls = 0;
    for (const account of accounts.slice(0, this.REFERENCE_MAX_ACCOUNTS)) {
      for (let attempt = 0; attempt < this.REFERENCE_ATTEMPTS; attempt++) {
        if (calls++ > 0) await this.wait(this.REGION_SETTLE_MS);
        const answer = await this.fetchCatalogAnswer(account, profile, null);
        if (!answer.catalog) break;
        if (this.readCurrency(answer.catalog) !== this.REFERENCE_CURRENCY) continue;
        if (!this.hasFailedCategories(answer.catalog)) return { ...answer, account: account.name };
        partial ??= { ...answer, account: account.name };
      }
    }
    return partial;
  }

  public static async fetchIsolatedAccountCatalog(
    account: StoreAccount,
    profile: CatalogProfile,
  ): Promise<ReferenceCatalog | null> {
    if (!(await this.waitForQuietStore())) return null;
    const stamp = `${Date.now()}:${randomBytes(4).toString('hex')}`;
    const answer = await this.fetchCatalogAnswer(account, profile, null, stamp);
    await this.wait(this.REGION_SETTLE_MS);
    const lastCall = await ApiHelper.redisClient.get(this.LAST_CALL_KEY).catch(() => null);
    return lastCall === stamp ? answer : null;
  }

  public static async readAccountPlayerId(account: StoreAccount): Promise<number | null> {
    const token = await this.getBearerToken(account.name);
    const playerId = token ? Number(this.readClaims(token)?.playerId) : Number.NaN;
    return Number.isSafeInteger(playerId) ? playerId : null;
  }

  public static readCustomer(catalog: unknown): StoreCustomer | null {
    if (catalog === null || typeof catalog !== 'object') return null;
    for (const entry of Object.values(catalog as Record<string, { data?: { customer?: Record<string, unknown> } }>)) {
      const customer = entry?.data?.customer;
      if (!customer || typeof customer !== 'object') continue;
      const { country, lastProviderId } = customer;
      return {
        country: typeof country === 'string' && country.length > 0 ? country.toUpperCase() : null,
        lastProviderId: lastProviderId === undefined || lastProviderId === null ? null : String(lastProviderId),
      };
    }
    return null;
  }

  public static hasFailedCategories(catalog: unknown): boolean {
    if (catalog === null || typeof catalog !== 'object') return false;
    const failed = (catalog as { _failed?: unknown })._failed;
    return failed !== null && typeof failed === 'object' && Object.keys(failed).length > 0;
  }

  public static countOffers(catalog: unknown): number {
    let count = 0;
    this.forEachOffer(catalog, () => count++);
    return count;
  }

  public static async fetchRegionalCatalog(profile: CatalogProfile, region: string, session: string): Promise<unknown> {
    if (!this.isEgressConfigured()) return null;
    await this.wait(this.lastRegionalCallAt + this.REGION_SETTLE_MS - Date.now());
    try {
      const account = this.accountOf(this.PRICE_SERVER);
      if (!account) return null;
      const answer = await this.fetchCatalogAnswer(account, profile, { region, session });
      return answer.catalog;
    } finally {
      this.lastRegionalCallAt = Date.now();
    }
  }

  public static readCountry(catalog: unknown): string | null {
    if (catalog === null || typeof catalog !== 'object') return null;
    for (const entry of Object.values(catalog as Record<string, { data?: { customer?: { country?: unknown } } }>)) {
      const country = entry?.data?.customer?.country;
      if (typeof country === 'string' && country.length > 0) return country.toUpperCase();
    }
    return null;
  }

  public static readCurrency(catalog: unknown): string | null {
    const counts = new Map<string, number>();
    this.forEachOffer(catalog, (_category, offer) => {
      const currency = this.readOfferCurrency(offer);
      if (currency && currency !== this.MOCK_CURRENCY) counts.set(currency, (counts.get(currency) ?? 0) + 1);
    });
    let best: string | null = null;
    for (const [currency, count] of counts) {
      if (best === null || count > (counts.get(best) ?? 0)) best = currency;
    }
    return best;
  }

  public static readOfferCurrency(offer: StoreOffer): string | null {
    const currency = offer.currencyCode ?? offer.currency;
    return typeof currency === 'string' && currency.length > 0 ? currency : null;
  }

  public static forEachOffer(catalog: unknown, visit: (category: string, offer: StoreOffer) => void): void {
    if (catalog === null || typeof catalog !== 'object') return;
    for (const [category, entry] of Object.entries(catalog as StoreCatalog)) {
      const offers = entry?.data?.offers;
      if (!Array.isArray(offers)) continue;
      for (const offer of offers as StoreOffer[]) {
        if (offer && typeof offer === 'object') visit(category, offer);
      }
    }
  }

  public static withCurrencyCodes(catalog: unknown): unknown {
    const coded = structuredClone(catalog);
    this.forEachOffer(coded, (_category, offer) => {
      offer.currencyCode ??= this.readOfferCurrency(offer);
    });
    return coded;
  }

  public static stripPrivateFields(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((entry) => this.stripPrivateFields(entry));
    if (value === null || typeof value !== 'object') return value;
    const stripped: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (this.PRIVATE_FIELDS.has(key)) continue;
      stripped[key] = this.stripPrivateFields(entry);
    }
    return stripped;
  }

  private static async wait(milliseconds: number): Promise<void> {
    if (milliseconds > 0) await new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  private static async waitForQuietStore(): Promise<boolean> {
    for (let attempt = 0; attempt < this.QUIET_ATTEMPTS; attempt++) {
      const lastCall = await ApiHelper.redisClient.get(this.LAST_CALL_KEY).catch(() => null);
      const lastCallAt = Number(lastCall?.split(':')[0] ?? 0);
      const quietFor = Date.now() - lastCallAt;
      if (quietFor >= this.REGION_SETTLE_MS) return true;
      await this.wait(this.REGION_SETTLE_MS - quietFor);
    }
    return false;
  }

  private static async stampStoreCall(stamp: string): Promise<void> {
    await ApiHelper.redisClient.set(this.LAST_CALL_KEY, stamp, { EX: this.LAST_CALL_SECONDS }).catch(() => null);
  }

  private static async fetchCatalogAnswer(
    account: StoreAccount,
    profile: CatalogProfile,
    egress: { region: string; session: string } | null,
    stamp = `${Date.now()}:${randomBytes(4).toString('hex')}`,
  ): Promise<ReferenceCatalog> {
    const unread: ReferenceCatalog = { catalog: null, storePriced: false };
    const { game } = account;
    const url = this.buildCatalogUrl(profile, account.zoneId, game);
    const agent = egress ? this.getEgressAgent(egress.region, egress.session) : undefined;
    let token = await this.getCatalogToken(account.name, game, false);
    if (!token.value) return unread;
    if (!egress) await this.stampStoreCall(stamp);
    let response = await this.request(url, token.value, agent);
    if (response?.status === ApiHelper.HTTP_UNAUTHORIZED || response?.status === ApiHelper.HTTP_FORBIDDEN) {
      token = await this.getCatalogToken(account.name, game, true);
      if (!token.value) return unread;
      if (!egress) await this.stampStoreCall(stamp);
      response = await this.request(url, token.value, agent);
    }
    if (response?.status !== ApiHelper.HTTP_OK || !response.data) return unread;
    return { catalog: response.data, storePriced: game === 'ep' || token.shopSession };
  }

  private static async getCatalogToken(
    accountName: string,
    game: RankingGame,
    forceRefresh: boolean,
  ): Promise<{ value: string | null; shopSession: boolean }> {
    const accountToken = await this.getBearerToken(accountName, forceRefresh);
    if (!accountToken || game === 'ep') return { value: accountToken, shopSession: false };
    const shopToken = await StoreShopSession.getToken(accountName, accountToken, forceRefresh);
    return shopToken ? { value: shopToken, shopSession: true } : { value: accountToken, shopSession: false };
  }

  private static async request(
    url: string,
    token: string,
    agent: HttpsProxyAgent<string> | undefined,
  ): Promise<{ status: number; data: unknown } | null> {
    try {
      return await axios.get(url, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        httpsAgent: agent,
        proxy: false,
        timeout: this.CATALOG_TIMEOUT,
        validateStatus: () => true,
      });
    } catch {
      return null;
    }
  }

  private static buildCatalogUrl(profile: CatalogProfile, zoneId: number, game: RankingGame): string {
    const criteria = {
      legendaryLevel: profile.legendaryLevel,
      level: profile.level,
      ...this.PLATFORM_CONTEXTS[game],
    };
    const parameters = new URLSearchParams({
      locale: profile.locale,
      category: 'cashoffers',
      zoneId: String(zoneId),
      criteria: JSON.stringify(criteria),
    });
    return `${this.CASH_OFFERS_URL}?${parameters.toString()}`;
  }

  private static getEgressAgent(region: string, session: string): HttpsProxyAgent<string> {
    const cached = this.egressAgents.get(region);
    if (cached?.session === session) return cached.agent;
    const { STORE_EGRESS_HOST, STORE_EGRESS_PORT, STORE_EGRESS_USER, STORE_EGRESS_PASSWORD } = process.env;
    const account = String(STORE_EGRESS_USER).replace(/(-country-[a-z]{2}|-session-\w+)+$/i, '');
    const identity = `${account}-country-${region}-session-${session}`;
    const credentials = `${encodeURIComponent(identity)}:${encodeURIComponent(String(STORE_EGRESS_PASSWORD))}`;
    const agent = new HttpsProxyAgent<string>(`http://${credentials}@${STORE_EGRESS_HOST}:${STORE_EGRESS_PORT}`);
    cached?.agent.destroy();
    this.egressAgents.set(region, { session, agent });
    return agent;
  }

  private static async getBearerToken(accountName: string, forceRefresh = false): Promise<string | null> {
    const cacheKey = `${this.TOKEN_CACHE_KEY}:${accountName}`;
    if (forceRefresh) {
      await ApiHelper.redisClient.del(cacheKey);
    } else {
      const cachedToken = await ApiHelper.redisClient.get(cacheKey);
      if (cachedToken) return cachedToken;
    }
    let pending = this.pendingTokens.get(accountName);
    if (!pending) {
      pending = this.requestBearerToken(accountName, cacheKey).finally(() => this.pendingTokens.delete(accountName));
      this.pendingTokens.set(accountName, pending);
    }
    return pending;
  }

  private static async requestBearerToken(accountName: string, cacheKey: string): Promise<string | null> {
    const response = await fetch(`${process.env.GGE_API_URL_REALTIME}/${accountName}/ato/null`, {
      headers: { Accept: 'application/json' },
    }).catch(() => null);
    if (!response?.ok) return null;
    const data = await response.json().catch(() => null);
    const token = data?.content?.ABT;
    if (typeof token !== 'string' || token.length === 0) return null;
    const cacheTTL = this.getTokenTimeToLive(token);
    if (cacheTTL > 0) void ApiHelper.updateCache(cacheKey, token, cacheTTL, true);
    return token;
  }

  private static readClaims(token: string): Record<string, unknown> | null {
    try {
      const payload = token.split('.')[1];
      if (!payload) return null;
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return claims !== null && typeof claims === 'object' ? claims : null;
    } catch {
      return null;
    }
  }

  private static getTokenTimeToLive(token: string): number {
    try {
      const claims = this.readClaims(token);
      const expiration = Number(claims?.exp);
      if (!Number.isFinite(expiration)) return 0;
      return Math.max(0, Math.floor(expiration - Date.now() / 1000 - this.TOKEN_EXPIRATION_MARGIN));
    } catch {
      return 0;
    }
  }
}
