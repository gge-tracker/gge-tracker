import { ApiHelper } from '../helper/api-helper';
import { RankingGame } from '../helper/ranking-universe';
import {
  AccountCatalog,
  CatalogProfile,
  ReferenceCatalog,
  StoreAccount,
  StoreCatalogClient,
  StoreCustomer,
} from './store-catalog-client';

export type OfferRequirement = 'purchaseHistory';

export interface AccountProbe {
  name: string;
  server: string;
  game: RankingGame;
  checkedAt: number;
  loggedInAt: number | null;
  readable: boolean;
  level: number | null;
  legendaryLevel: number | null;
  paid: boolean | null;
  country: string | null;
  currencies: string[];
  offerIds: string[];
}

interface AccountReading {
  customer: StoreCustomer | null;
  currencies: string[];
  offerIds: string[];
}

interface ConnectedAccount {
  account: StoreAccount;
  loggedInAt: number | null;
}

export abstract class StoreAccountRegistry {
  private static readonly PROBES_KEY = 'offers:accounts:v1';
  private static readonly LOCK_KEY = 'offers:accounts:lock';
  private static readonly LOCK_SECONDS = 900;
  private static readonly PROBES_KEEP_SECONDS = 14 * 24 * 3600;
  private static readonly CHECK_INTERVAL_MS = 10 * 60 * 1000;
  private static readonly FIRST_CHECK_DELAY_MS = 60_000;
  private static readonly MAX_PROBES_PER_RUN = 6;
  private static readonly REPROBE_AFTER_MS = 24 * 3600 * 1000;
  private static readonly UNREADABLE_RETRY_MS = 3600 * 1000;
  private static readonly PROBE_USABLE_MS = 3 * 24 * 3600 * 1000;
  private static readonly LOGIN_MARGIN_MS = 60_000;
  private static readonly MEMORY_TTL_MS = 60_000;
  private static readonly MAX_LEVEL = 70;
  private static readonly FULL_SHOP: CatalogProfile = { locale: 'en', level: 70, legendaryLevel: 950 };
  private static readonly CONNECTED_SECONDS_LINE =
    /^empire_api_socket_connected_seconds\{server="([^"]+)"[^}]*\}\s+([\d.]+)$/;

  private static timer: ReturnType<typeof setInterval> | null = null;
  private static memory: { readAt: number; probes: AccountProbe[] } | null = null;

  public static start(): void {
    if (this.timer || process.env.STORE_ACCOUNT_PROBES !== '1' || !process.env.GGE_API_URL_REALTIME) return;
    this.timer = setInterval(() => void this.runOnce(), this.CHECK_INTERVAL_MS);
    setTimeout(() => void this.runOnce(), this.FIRST_CHECK_DELAY_MS);
  }

  public static async fetchReferenceCatalog(
    profile: CatalogProfile,
    game: RankingGame,
  ): Promise<AccountCatalog | null> {
    return StoreCatalogClient.fetchReferenceCatalog(profile, await this.referenceAccounts(game));
  }

  public static async referenceAccounts(game: RankingGame): Promise<StoreAccount[]> {
    const probes = await this.readUsableProbes();
    const candidates = probes
      .filter((probe) => probe.game === game && this.isReferenceCandidate(probe))
      .sort((a, b) => b.offerIds.length - a.offerIds.length || (b.legendaryLevel ?? 0) - (a.legendaryLevel ?? 0));
    const accounts = candidates
      .map((probe) => this.accountOfProbe(probe))
      .filter((account): account is StoreAccount => account !== null);
    const fallback = StoreCatalogClient.defaultReferenceAccount(game);
    if (fallback && !accounts.some((account) => account.name === fallback.name)) accounts.push(fallback);
    return accounts;
  }

  public static async readOfferRequirements(game: RankingGame): Promise<Map<string, OfferRequirement[]>> {
    const usable = await this.readUsableProbes();
    const probes = usable.filter((probe) => probe.game === game && probe.level === this.MAX_LEVEL);
    const requirements = new Map<string, OfferRequirement[]>();
    const unpaid = probes.filter((probe) => probe.paid === false);
    /** An offer some paying account sees and no maxed account without a purchase does */
    if (unpaid.length === 0) return requirements;
    const seenWithoutPurchase = new Set(unpaid.flatMap((probe) => probe.offerIds));
    for (const probe of probes.filter((entry) => entry.paid === true)) {
      for (const id of probe.offerIds) {
        if (!seenWithoutPurchase.has(id)) requirements.set(id, ['purchaseHistory']);
      }
    }
    return requirements;
  }

  public static applyRequirements(catalog: unknown, requirements: Map<string, OfferRequirement[]>): unknown {
    if (requirements.size === 0) return catalog;
    const labelled = structuredClone(catalog);
    StoreCatalogClient.forEachOffer(labelled, (_category, offer) => {
      const required = requirements.get(String(offer.id));
      if (required) offer.requirements = required;
    });
    return labelled;
  }

  public static async readProbes(): Promise<AccountProbe[]> {
    if (this.memory && Date.now() - this.memory.readAt < this.MEMORY_TTL_MS) return this.memory.probes;
    const stored = await ApiHelper.redisClient.get(this.PROBES_KEY).catch(() => null);
    let probes: AccountProbe[] = [];
    try {
      const parsed = stored ? JSON.parse(stored) : [];
      probes = Array.isArray(parsed) ? parsed : [];
    } catch {
      probes = [];
    }
    this.memory = { readAt: Date.now(), probes };
    return probes;
  }

  private static async readUsableProbes(): Promise<AccountProbe[]> {
    const now = Date.now();
    const probes = await this.readProbes();
    return probes.filter((probe) => probe.readable && now - probe.checkedAt < this.PROBE_USABLE_MS);
  }

  private static isReferenceCandidate(probe: AccountProbe): boolean {
    const referenceOnly =
      probe.currencies.length === 1 && probe.currencies[0] === StoreCatalogClient.REFERENCE_CURRENCY;
    return probe.paid === true && probe.level === this.MAX_LEVEL && referenceOnly;
  }

  private static accountOfProbe(probe: AccountProbe): StoreAccount | null {
    const server = StoreCatalogClient.accountOf(probe.server);
    return server ? { ...server, name: probe.name } : null;
  }

  private static async runOnce(): Promise<void> {
    try {
      const locked = await ApiHelper.redisClient.set(this.LOCK_KEY, '1', { NX: true, EX: this.LOCK_SECONDS });
      if (!locked) return;
      try {
        await this.probeDueAccounts();
      } finally {
        await ApiHelper.redisClient.del(this.LOCK_KEY).catch(() => null);
      }
    } catch (error) {
      ApiHelper.logError(error, 'StoreAccountRegistry.runOnce');
    }
  }

  private static async probeDueAccounts(): Promise<void> {
    this.memory = null;
    const stored = await this.readProbes();
    const probes = new Map(stored.map((probe) => [probe.name, probe]));
    const due = this.queueDueAccounts(await this.readConnectedAccounts(), probes);
    let probed = 0;
    for (const connected of due.slice(0, this.MAX_PROBES_PER_RUN)) {
      probed++;
      const probe = await this.probe(connected);
      probes.set(probe.name, probe);
      await this.storeProbes([...probes.values()]);
    }
    if (probed > 0) {
      const usable = [...probes.values()].filter((probe) => probe.readable);
      const [epReference] = await this.referenceAccounts('ep');
      const [fourKingdomsReference] = await this.referenceAccounts('e4k');
      console.info(
        '[offers-accounts] probed %d of %d due accounts, %d paying, references ep=%s e4k=%s',
        probed,
        due.length,
        usable.filter((probe) => probe.paid === true).length,
        epReference?.name ?? '-',
        fourKingdomsReference?.name ?? '-',
      );
    }
  }

  private static queueDueAccounts(
    connected: ConnectedAccount[],
    probes: Map<string, AccountProbe>,
  ): ConnectedAccount[] {
    const now = Date.now();
    const urgency = (entry: ConnectedAccount): number | null => {
      const probe = probes.get(entry.account.name);
      if (!probe) return 0;
      if (entry.loggedInAt !== null && entry.loggedInAt > probe.checkedAt + this.LOGIN_MARGIN_MS) return 1;
      const retryAfter = probe.readable ? this.REPROBE_AFTER_MS : this.UNREADABLE_RETRY_MS;
      return now - probe.checkedAt > retryAfter ? 2 : null;
    };
    return connected
      .map((entry) => ({ entry, urgency: urgency(entry) }))
      .filter((item): item is { entry: ConnectedAccount; urgency: number } => item.urgency !== null)
      .sort(
        (a, b) =>
          a.urgency - b.urgency ||
          (probes.get(a.entry.account.name)?.checkedAt ?? 0) - (probes.get(b.entry.account.name)?.checkedAt ?? 0),
      )
      .map((item) => item.entry);
  }

  private static async probe({ account, loggedInAt }: ConnectedAccount): Promise<AccountProbe> {
    const first = this.readAnswer(await StoreCatalogClient.fetchIsolatedAccountCatalog(account, this.FULL_SHOP));
    const second = first
      ? this.readAnswer(await StoreCatalogClient.fetchIsolatedAccountCatalog(account, this.FULL_SHOP))
      : null;
    const agreed = first !== null && second !== null && this.sameReading(first, second) ? first : null;
    const levels = await this.readAccountLevels(account);
    // Two isolated readings must agree, or the account is left unknown and retried later
    return {
      name: account.name,
      server: account.server,
      game: account.game,
      checkedAt: Date.now(),
      loggedInAt,
      readable: agreed !== null,
      level: levels?.level ?? null,
      legendaryLevel: levels?.legendaryLevel ?? null,
      paid: agreed ? this.hasPaid(agreed.customer) : null,
      country: agreed?.customer?.country ?? null,
      currencies: agreed?.currencies ?? [],
      offerIds: agreed?.offerIds ?? [],
    };
  }

  private static readAnswer(answer: ReferenceCatalog | null): AccountReading | null {
    if (!answer?.catalog || StoreCatalogClient.hasFailedCategories(answer.catalog)) return null;
    const offerIds = new Set<string>();
    const currencies = new Set<string>();
    StoreCatalogClient.forEachOffer(answer.catalog, (_category, offer) => {
      offerIds.add(String(offer.id));
      const currency = StoreCatalogClient.readOfferCurrency(offer);
      if (currency) currencies.add(currency);
    });
    if (offerIds.size === 0) return null;
    return {
      customer: StoreCatalogClient.readCustomer(answer.catalog),
      currencies: [...currencies].sort(),
      offerIds: [...offerIds].sort(),
    };
  }

  private static sameReading(first: AccountReading, second: AccountReading): boolean {
    return (
      first.customer?.lastProviderId === second.customer?.lastProviderId &&
      first.offerIds.join(',') === second.offerIds.join(',')
    );
  }

  private static hasPaid(customer: StoreCustomer | null): boolean | null {
    const provider = customer?.lastProviderId;
    if (provider === null || provider === undefined || provider === '') return null;
    return provider !== '0';
  }

  private static async readAccountLevels(
    account: StoreAccount,
  ): Promise<{ level: number; legendaryLevel: number } | null> {
    const playerId = await StoreCatalogClient.readAccountPlayerId(account);
    const pool = ApiHelper.ggeTrackerManager.getPgSqlPool(account.server);
    if (playerId === null || !pool) return null;
    const { rows } = await pool
      .query('SELECT level, legendary_level FROM players WHERE id = $1', [playerId])
      .catch(() => ({ rows: [] }));
    const row = rows[0];
    if (!row) return null;
    return { level: Number(row.level), legendaryLevel: Number(row.legendary_level) };
  }

  private static async readConnectedAccounts(): Promise<ConnectedAccount[]> {
    const loginTimes = await this.readLoginTimes();
    const statuses = await this.readBridgeJson('/status');
    if (statuses === null || typeof statuses !== 'object') return [];
    const zones = this.serversByZone();
    const connected: ConnectedAccount[] = [];
    for (const [name, isConnected] of Object.entries(statuses as Record<string, unknown>)) {
      if (isConnected !== true) continue;
      const server = zones.get(name.split('-')[0]);
      const account = server ? StoreCatalogClient.accountOf(server) : null;
      if (account) connected.push({ account: { ...account, name }, loggedInAt: loginTimes.get(name) ?? null });
    }
    return connected;
  }

  private static serversByZone(): Map<string, string> {
    const zones = new Map<string, string>();
    for (const [name, server] of ApiHelper.ggeTrackerManager.getActivatedServerEntries()) {
      const kind = ApiHelper.ggeTrackerManager.getServerDefinition(name)?.kind;
      if (server.zone && (kind === 'ep' || kind === 'e4k' || kind === 'partner') && !zones.has(server.zone)) {
        zones.set(server.zone, name);
      }
    }
    return zones;
  }

  private static async readLoginTimes(): Promise<Map<string, number>> {
    const loginTimes = new Map<string, number>();
    const metrics = await this.readBridgeText('/metrics');
    if (!metrics) return loginTimes;
    const now = Date.now();
    for (const line of metrics.split('\n')) {
      const match = this.CONNECTED_SECONDS_LINE.exec(line.trim());
      if (match) loginTimes.set(match[1], now - Number(match[2]) * 1000);
    }
    return loginTimes;
  }

  private static async readBridgeJson(path: string): Promise<unknown> {
    const text = await this.readBridgeText(path);
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  private static async readBridgeText(path: string): Promise<string | null> {
    const response = await fetch(`${process.env.GGE_API_URL_REALTIME}${path}`, {
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    return response?.ok ? response.text().catch(() => null) : null;
  }

  private static async storeProbes(probes: AccountProbe[]): Promise<void> {
    await ApiHelper.updateCache(this.PROBES_KEY, probes, this.PROBES_KEEP_SECONDS);
    this.memory = { readAt: Date.now(), probes };
  }
}
