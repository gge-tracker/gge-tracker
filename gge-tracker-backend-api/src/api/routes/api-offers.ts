import * as express from 'express';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { HttpCache } from '../helper/http-cache';
import { RankingGame, RankingUniverse } from '../helper/ranking-universe';
import { OfferPackagePrices, PackagePrices } from '../services/offer-package-prices';
import { OfferPriceTables } from '../services/offer-price-tables';
import { StoreAccountRegistry } from '../services/store-account-registry';
import { CatalogProfile, StoreCatalogClient } from '../services/store-catalog-client';

interface StoredReference {
  fetchedAt: number;
  catalog: unknown;
  hash?: string;
  storePriced?: boolean;
  incomplete?: boolean;
}

export interface PricedCatalogOptions {
  requireFresh?: boolean;
  game?: RankingGame;
}

export interface PricedCatalog {
  catalog: unknown;
  pricedIn: string;
  fetchedAt: number;
  pricesLearnedAt: number | null;
  etag: string;
}

/**
 * Abstract class providing API endpoints related to offers
 *
 * @implements {ApiHelper}
 */
export abstract class ApiOffers implements ApiHelper {
  public static readonly MAX_LEVEL = 70;
  public static readonly MAX_LEGEND_LEVEL = 950;
  public static readonly LEVEL_RANGE_BOUNDS = [6, 9, 10, 13, 17, 19, 29, 49, 55, 69, 70];
  public static readonly LEGENDARY_RANGE_BOUNDS = [0, 9, 29, 149, 199, 349, 399, 549, 659, 949, 950];
  public static readonly CURRENCY_REGIONS = StoreCatalogClient.CURRENCY_REGIONS;

  private static readonly REFERENCE_KEY_PREFIX = 'offers:reference:v2:';
  private static readonly REFERENCE_FRESH_MS = 1800 * 1000;
  private static readonly INCOMPLETE_FRESH_MS = 60 * 1000;
  private static readonly REFERENCE_KEEP_SECONDS = 2 * 24 * 3600;
  private static readonly DEGRADED_KEEP_PREVIOUS_MS = 6 * 3600 * 1000;
  private static readonly DEGRADED_OFFER_RATIO = 0.5;
  private static readonly DEFAULT_CURRENCY = 'EUR';
  private static readonly CLIENT_MAX_AGE_SECONDS = 60;

  private static readonly pendingReferences = new Map<string, Promise<StoredReference | null>>();

  public static async getOffers(request: express.Request, response: express.Response): Promise<void> {
    try {
      /* ---------------------------------
       * Validate parameters
       * --------------------------------- */
      const locale = ApiHelper.validateSearchAndSanitize(request.query.locale ?? 'en', {
        toLowerCase: false,
        maxLength: 5,
      });
      const currency = String(request.query.currency ?? this.DEFAULT_CURRENCY).toUpperCase();
      const level = Number.parseInt(String(request.query.level ?? this.MAX_LEVEL));
      const legendaryLevel = Number.parseInt(String(request.query.legendaryLevel ?? 0));
      if (ApiHelper.isInvalidInput(locale) || !ApiHelper.GGE_SUPPORTED_LANGUAGES.includes(locale)) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidLanguage });
        return;
      } else if (!Object.hasOwn(this.CURRENCY_REGIONS, currency)) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidCurrency });
        return;
      }
      const invalidLevel = this.findLevelError(level, legendaryLevel);
      if (invalidLevel) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: invalidLevel });
        return;
      }

      /* ---------------------------------
       * Read the reference catalog and price it
       * --------------------------------- */
      const game = RankingUniverse.gameOfServerName(String(request['language']));
      const priced = await this.readPricedCatalog(currency, locale, level, legendaryLevel, { game });
      if (!priced) {
        response
          .status(ApiHelper.HTTP_SERVICE_UNAVAILABLE)
          .send({ error: RouteErrorMessagesEnum.OffersStoreUnavailable });
        return;
      }

      /* ---------------------------------
       * Send response
       * --------------------------------- */
      this.setFreshnessHeaders(response, priced);
      const caching = { etag: priced.etag, maxAgeSeconds: this.CLIENT_MAX_AGE_SECONDS };
      if (HttpCache.handleConditional(request, response, caching)) return;
      response.status(ApiHelper.HTTP_OK).send(priced.catalog);
    } catch (error) {
      const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
      response.status(code).send({ error: message });
      ApiHelper.logError(error, 'getOffers', request);
    }
  }

  /** Prices the reference catalog in the currency asked for, or in its own when that currency is not learned yet */
  public static async readPricedCatalog(
    currency: string,
    locale: string,
    level: number,
    legendaryLevel: number,
    { requireFresh = false, game = 'ep' }: PricedCatalogOptions = {},
  ): Promise<PricedCatalog | null> {
    const profile: CatalogProfile = {
      locale,
      level: this.roundUpToRange(level, this.LEVEL_RANGE_BOUNDS),
      legendaryLevel: this.roundUpToRange(legendaryLevel, this.LEGENDARY_RANGE_BOUNDS),
    };
    const reference = await this.readReference(profile, game, requireFresh);
    if (!reference) return null;
    const { fetchedAt, hash } = reference;
    const packagePrices = game === 'ep' || reference.storePriced ? null : await this.readPackagePrices();
    const requirements = await StoreAccountRegistry.readOfferRequirements(game);
    const storeCatalog = packagePrices ? OfferPackagePrices.apply(reference.catalog, packagePrices) : reference.catalog;
    const referenceCatalog = StoreAccountRegistry.applyRequirements(storeCatalog, requirements);
    const requirementIds = [...requirements.keys()].sort();
    const referenceHash = [game, hash ?? HttpCache.etagFromPayload(reference.catalog), packagePrices, requirementIds];
    const base = StoreCatalogClient.REFERENCE_CURRENCY;
    const unpriced: PricedCatalog = {
      catalog: referenceCatalog,
      pricedIn: base,
      fetchedAt,
      pricesLearnedAt: null,
      etag: HttpCache.etagFromPayload([referenceHash, base]),
    };
    if (currency === base) return unpriced;
    const table = await OfferPriceTables.read(currency);
    if (!table || table.base !== base) {
      OfferPriceTables.requestRefresh(currency);
      return unpriced;
    }
    // E4K accounts never follow their IP, so E4K borrows the EP tiers and every converted price is an estimate
    const estimated = game !== 'ep';
    const { catalog, approximate } = OfferPriceTables.apply(referenceCatalog, table, estimated);
    if (approximate && !estimated) OfferPriceTables.requestRefresh(currency, profile);
    // A relearned table with the same tiers prices the same catalog : it keeps the same ETag
    const etag = HttpCache.etagFromPayload([referenceHash, currency, table.fixedCategories, table.tiers]);
    return { catalog, pricedIn: currency, fetchedAt, pricesLearnedAt: table.learnedAt, etag };
  }

  /**
   * Rounds a level up to the highest level serving the same catalog
   *
   * @param value The level asked for
   * @param bounds The upper bound of every range, in ascending order
   * @returns The upper bound of the range the level falls in
   */
  public static roundUpToRange(value: number, bounds: number[]): number {
    return bounds.find((bound) => value <= bound) ?? bounds.at(-1) ?? value;
  }

  public static findLevelError(level: number, legendaryLevel: number): RouteErrorMessagesEnum | null {
    if (Number.isNaN(level) || level < 1 || level > this.MAX_LEVEL) return RouteErrorMessagesEnum.InvalidLevel;
    if (Number.isNaN(legendaryLevel) || legendaryLevel < 0 || legendaryLevel > this.MAX_LEGEND_LEVEL) {
      return RouteErrorMessagesEnum.InvalidLegendaryLevel;
    }
    return null;
  }

  private static async readPackagePrices(): Promise<PackagePrices> {
    const prices = await OfferPackagePrices.read();
    if (Object.keys(prices).length > 0) return prices;
    const fullShop = { locale: 'en', level: this.MAX_LEVEL, legendaryLevel: this.MAX_LEGEND_LEVEL };
    const reference = await this.readReference(fullShop, 'ep', false);
    return reference ? OfferPackagePrices.learn(reference.catalog) : {};
  }

  private static setFreshnessHeaders(response: express.Response, priced: PricedCatalog): void {
    response.setHeader('X-Offers-Fetched-At', new Date(priced.fetchedAt).toISOString());
    response.setHeader('X-Offers-Currency', priced.pricedIn);
    if (priced.pricesLearnedAt !== null) {
      response.setHeader('X-Offers-Prices-Learned-At', new Date(priced.pricesLearnedAt).toISOString());
    }
  }

  private static async readReference(
    profile: CatalogProfile,
    game: RankingGame,
    requireFresh: boolean,
  ): Promise<StoredReference | null> {
    const gamePrefix = game === 'ep' ? '' : `${game}:`;
    const key = `${this.REFERENCE_KEY_PREFIX}${gamePrefix}${profile.locale}:${profile.level}:${profile.legendaryLevel}`;
    const stored = await this.readStoredReference(key);
    if (stored && this.isFresh(stored) && !(requireFresh && stored.incomplete)) return stored;
    const refreshing = this.refreshReference(key, profile, game);
    if (stored && !requireFresh) return stored;
    if (!requireFresh) return refreshing;
    const refreshed = await refreshing;
    return refreshed && !refreshed.incomplete && this.isFresh(refreshed) ? refreshed : null;
  }

  private static isFresh(reference: StoredReference): boolean {
    const freshFor = reference.incomplete ? this.INCOMPLETE_FRESH_MS : this.REFERENCE_FRESH_MS;
    return Date.now() - reference.fetchedAt < freshFor;
  }

  private static lacksCashOffers(catalog: unknown, profile: CatalogProfile, game: RankingGame): boolean {
    if (game === 'e4k' && profile.level < this.MAX_LEVEL) return false;
    let hasCashOffers = false;
    StoreCatalogClient.forEachOffer(catalog, (category) => {
      if (category === 'cashoffers') hasCashOffers = true;
    });
    return !hasCashOffers;
  }

  private static async readStoredReference(key: string): Promise<StoredReference | null> {
    const stored = await ApiHelper.redisClient.get(key);
    if (!stored) return null;
    try {
      return JSON.parse(stored) as StoredReference;
    } catch {
      return null;
    }
  }

  private static isDegradedReplacement(candidate: unknown, previous: StoredReference | null): boolean {
    // GGE issue: a store hiccup answers most categories empty, so keeping a recent complete catalog
    if (!previous || Date.now() - previous.fetchedAt > this.DEGRADED_KEEP_PREVIOUS_MS) return false;
    if (StoreCatalogClient.hasFailedCategories(candidate)) return true;
    const previousCount = StoreCatalogClient.countOffers(previous.catalog);
    return StoreCatalogClient.countOffers(candidate) < previousCount * this.DEGRADED_OFFER_RATIO;
  }

  private static refreshReference(
    key: string,
    profile: CatalogProfile,
    game: RankingGame,
  ): Promise<StoredReference | null> {
    const pending = this.pendingReferences.get(key);
    if (pending !== undefined) return pending;
    const refresh = StoreAccountRegistry.fetchReferenceCatalog(profile, game)
      .then(async (reference) => {
        if (!reference) {
          console.warn('[offers] reference catalog unreadable for %s', key);
          return null;
        }
        const previous = await this.readStoredReference(key);
        if (this.isDegradedReplacement(reference.catalog, previous)) {
          console.warn('[offers] partial reference catalog for %s refused, previous one kept', key);
          return previous;
        }
        if (!reference.storePriced)
          console.warn('[offers] %s read without a browser shop session, prices estimated', key);
        const stripped = StoreCatalogClient.withCurrencyCodes(StoreCatalogClient.stripPrivateFields(reference.catalog));
        const stored: StoredReference = {
          fetchedAt: Date.now(),
          catalog: stripped,
          hash: HttpCache.etagFromPayload(stripped),
          storePriced: reference.storePriced,
          incomplete: this.lacksCashOffers(stripped, profile, game),
        };
        await ApiHelper.updateCache(key, stored, this.REFERENCE_KEEP_SECONDS);
        if (game === 'ep') await OfferPackagePrices.learn(stripped);
        return stored;
      })
      .catch((error: unknown) => {
        ApiHelper.logError(error, 'ApiOffers.refreshReference');
        return null;
      })
      .finally(() => this.pendingReferences.delete(key));
    this.pendingReferences.set(key, refresh);
    return refresh;
  }
}
