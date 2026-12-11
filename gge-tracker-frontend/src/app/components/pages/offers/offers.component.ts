import { NgClass } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  ElementRef,
  inject,
  OnDestroy,
  OnInit,
  QueryList,
  ViewChild,
  ViewChildren,
  ChangeDetectionStrategy,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { SearchbarComponent } from '@ggetracker-components/searchbar/searchbar.component';
import { SelectComponent } from '@ggetracker-components/select/select.component';
import {
  ApiOffer,
  ApiOfferCategory,
  ApiOfferHistory,
  ApiOfferReward,
  ApiOffersCatalogResponse,
  ApiPastOffer,
  ErrorType,
} from '@ggetracker-interfaces/empire-ranking';
import { FormatNumberPipe } from '@ggetracker-pipes/format-number.pipe';
import { LocalStorageService } from '@ggetracker-services/local-storage.service';
import { ServerService } from '@ggetracker-services/server.service';
import { CurrencyPickerComponent } from './currency-picker/currency-picker.component';
import { buildCurrencyOptions, currencyForServer, OfferCurrencyOption, OFFER_CURRENCIES } from './offer-currencies';
import { OfferAvailability, OfferAvailabilityKind, resolveOfferAvailability } from './offer-availability';
import { OfferEffect, parseRewardDescription } from './offer-effects';
import { TranslatePipe } from '@ngx-translate/core';
import { LucideDynamicIcon } from '@lucide/angular';
import {
  LucideChevronLeft,
  LucideChevronRight,
  LucideClock,
  LucideGem,
  LucideRefreshCw,
  LucideSearch,
  LucideSparkles,
  LucideX,
} from '@ggetracker-components/icon/lucide-icons';
import { PunctuationPipe } from '@ggetracker-pipes/punctuation.pipe';

interface OfferReward {
  title: string;
  description: string | null;
  quantity: string | null;
  iconUrl: string | null;
  effects: OfferEffect[];
  notes: string[];
  size: string | null;
  isDetailed: boolean;
}

interface OfferAvailabilityBadge {
  kind: OfferAvailabilityKind | 'past';
  isUrgent: boolean;
  label: string;
  detail: string | null;
  previousRun: string | null;
}

interface OfferCard {
  id: string;
  name: string;
  description: string | null;
  image: string | null;
  price: number;
  formattedPrice: string;
  currency: string;
  isFree: boolean;
  isApproximate: boolean;
  bonusPercent: number | null;
  rubies: number | null;
  rubiesPerUnit: number | null;
  rewards: OfferReward[];
  isSpecial: boolean;
  isPurchased: boolean;
  requiresPurchase: boolean;
  availability: OfferAvailabilityBadge | null;
}

interface OfferCategory {
  key: string;
  label: string;
  offers: OfferCard[];
}

interface OfferTab {
  special: boolean;
  key: string;
  label: string;
  count: number;
}

interface OfferSkeleton {
  lines: number[];
}

type OfferSort = '' | 'price-asc' | 'price-desc';

@Component({
  selector: 'app-offers',
  imports: [
    PunctuationPipe,
    NgClass,
    FormsModule,
    TranslatePipe,
    LucideDynamicIcon,
    SearchbarComponent,
    SelectComponent,
    CurrencyPickerComponent,
    FormatNumberPipe,
  ],
  standalone: true,
  templateUrl: './offers.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './offers.component.css',
})
export class OffersComponent extends GenericComponent implements OnInit, AfterViewInit, OnDestroy {
  public readonly Search = LucideSearch;
  public readonly X = LucideX;
  public readonly RefreshCw = LucideRefreshCw;
  public readonly Sparkles = LucideSparkles;
  public readonly Gem = LucideGem;
  public readonly ChevronLeft = LucideChevronLeft;
  public readonly ChevronRight = LucideChevronRight;
  public readonly Clock = LucideClock;

  public readonly maxLevel = 70;
  public readonly maxLegendaryLevel = 950;
  public readonly minimumEffectsForDetail = 2;
  public readonly allCategoryKey = '__all__';
  public readonly defaultSkeletonCount = 8;
  public readonly maxSkeletonCount = 12;

  public categories: OfferCategory[] = [];
  public tabs: OfferTab[] = [];
  public displayedOffers: OfferCard[] = [];
  public selectedCategory: string = this.allCategoryKey;
  public failedCategories: string[] = [];
  public expandedOffers = new Set<string>();
  public overflowingOffers = new Set<string>();
  public canScrollTabsBack = false;
  public canScrollTabsForward = false;

  public level = 70;
  public legendaryLevel = 950;
  public currency = '';
  public search: string | null = null;
  public orderBy: OfferSort = '';
  public refreshDataAnimationSpinner = false;
  public isRefreshing = false;
  public skeletonCards: OfferSkeleton[] = [];
  public updatedAgo: string | null = null;
  public updatedAt: string | null = null;
  public pricedIn: string | null = null;
  public showPast = false;

  public sorts: { label: string; value: string }[] = [];
  public currencyOptions: OfferCurrencyOption[] = [];
  public serverCurrency = '';

  private readonly offerHistoryTimeoutMs = 2000;
  private readonly sortLabels: Record<OfferSort, string> = {
    '': 'Ordre de la boutique',
    'price-asc': 'Prix croissant',
    'price-desc': 'Prix décroissant',
  };

  private readonly categoryLabels: Record<string, string> = {
    cashoffers: "Lots d'avantages",
    supersale: 'Super offre',
    hcbundles: 'Lots de rubis',
    eventoffers: "Lots d'événement",
    promos: 'Packs de promotion',
    hardCurrency: 'Rubis',
    dailybundles: 'Lots du jour',
    piggybank: 'Événement de fidélité',
    'growth-fund': 'Lots de croissance',
    subscriptions: 'Abonnements',
  };

  @ViewChildren('cardContent') private readonly cardContents!: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('cardFlow') private readonly cardFlows!: QueryList<ElementRef<HTMLElement>>;

  private allOffers: OfferCard[] = [];
  private liveCategories: OfferCategory[] = [];
  private pastCategories: OfferCategory[] | null = null;
  private tabStrip?: HTMLElement;
  private tabsObserver?: ResizeObserver;

  private readonly localStorage = inject(LocalStorageService);
  private readonly serverService = inject(ServerService);
  private readonly cdr = inject(ChangeDetectorRef);
  private flowObserver?: ResizeObserver;
  private measureScheduled = false;

  constructor() {
    super();
    this.level = this.readStoredNumber('offersLevel', this.level, 1, this.maxLevel);
    this.legendaryLevel = this.readStoredNumber('offersLegendaryLevel', this.legendaryLevel, 0, this.maxLegendaryLevel);
    this.serverCurrency = currencyForServer(this.serverService.currentServer?.name);
    this.currencyOptions = buildCurrencyOptions(this.langageService.getCurrentLocale());
    this.currency = this.readStoredCurrency();
  }

  public ngOnInit(): void {
    void this.getData();
  }

  @ViewChild('tabStrip')
  public set tabStripElement(reference: ElementRef<HTMLElement> | undefined) {
    this.tabStrip = reference?.nativeElement;
    this.observeTabStrip();
  }

  public ngAfterViewInit(): void {
    if (!this.isBrowser) return;
    if (typeof ResizeObserver !== 'undefined') {
      this.flowObserver = new ResizeObserver(() => this.scheduleOverflowMeasure());
    }
    this.cardFlows.changes.subscribe(() => this.observeFlows());
    this.observeFlows();
  }

  public ngOnDestroy(): void {
    this.flowObserver?.disconnect();
    this.tabsObserver?.disconnect();
  }

  public get totalOffersCount(): number {
    return this.allOffers.length;
  }

  public get hasEstimatedPrices(): boolean {
    return this.allOffers.some((offer) => offer.isApproximate);
  }

  public get hasEstimatedDurations(): boolean {
    return this.allOffers.some(
      (offer) => offer.availability?.kind === 'remaining' || offer.availability?.kind === 'ending',
    );
  }

  public get isBusy(): boolean {
    return this.isInLoading || this.isRefreshing;
  }

  public async getData(withSkeletons = false): Promise<void> {
    if (withSkeletons) {
      this.buildSkeletons();
      this.isRefreshing = true;
    } else {
      this.isInLoading = true;
    }
    this.sorts = Object.entries(this.sortLabels).map(([value, label]) => ({
      label: this.translateService.instant(label),
      value,
    }));
    const [response, history] = await Promise.all([
      this.apiRestService.getOffers(this.level, this.legendaryLevel, this.currentLang, this.currency),
      this.readOfferHistory(),
    ]);
    this.isInLoading = false;
    this.isRefreshing = false;
    this.refreshDataAnimationSpinner = false;
    this.pastCategories = null;
    if (!response.success) {
      this.liveCategories = [];
      this.showCategories();
      this.toastService.add(response.error || ErrorType.ERROR_OCCURRED, 5000);
      return;
    }
    const { catalog, fetchedAt, pricedIn } = response.data;
    this.setFreshness(fetchedAt);
    this.pricedIn = pricedIn && pricedIn !== this.currency ? pricedIn : null;
    this.liveCategories = this.buildCategories(catalog, history);
    this.failedCategories = Object.keys(catalog._failed ?? {});
    if (this.showPast) await this.loadPastOffers();
    this.showCategories();
  }

  public async setPastMode(showPast: boolean): Promise<void> {
    if (showPast === this.showPast || this.isBusy) return;
    this.showPast = showPast;
    if (showPast && this.pastCategories === null) await this.loadPastOffers();
    this.showCategories();
  }

  public applyFilters(): void {
    const source =
      this.selectedCategory === this.allCategoryKey
        ? this.allOffers
        : this.categories.find((entry) => entry.key === this.selectedCategory)?.offers;
    if (!source) {
      this.displayedOffers = [];
      return;
    }
    const offers = this.matchingSearch(source);
    switch (this.orderBy) {
      case 'price-asc': {
        offers.sort((a, b) => a.price - b.price);
        break;
      }
      case 'price-desc': {
        offers.sort((a, b) => b.price - a.price);
        break;
      }
    }
    this.displayedOffers = offers;
  }

  public refresh(): void {
    this.refreshDataAnimationSpinner = true;
    void this.getData(true);
  }

  public scrollTabs(direction: -1 | 1): void {
    const strip = this.tabStrip;
    if (!strip) return;
    strip.scrollBy({ left: direction * Math.max(strip.clientWidth * 0.7, 180), behavior: 'smooth' });
  }

  public updateTabsOverflow(): void {
    const strip = this.tabStrip;
    if (!strip) return;
    const remaining = strip.scrollWidth - strip.clientWidth - strip.scrollLeft;
    const back = strip.scrollLeft > 1;
    const forward = remaining > 1;
    if (back === this.canScrollTabsBack && forward === this.canScrollTabsForward) return;
    this.canScrollTabsBack = back;
    this.canScrollTabsForward = forward;
    this.cdr.detectChanges();
  }

  public selectCategory(key: string, event?: Event): void {
    (event?.currentTarget as HTMLElement | undefined)?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'nearest',
    });
    if (this.selectedCategory === key) return;
    this.selectedCategory = key;
    this.expandedOffers.clear();
    this.applyFilters();
  }

  public changeSort(value: string | null): void {
    this.orderBy = (value ?? '') as OfferSort;
    this.applyFilters();
  }

  public changeCurrency(value: string): void {
    const currency = OFFER_CURRENCIES.find((entry) => entry.code === value)?.code;
    if (!currency || currency === this.currency) return;
    this.currency = currency;
    this.localStorage.setItem('offersCurrency', currency);
    void this.getData(true);
  }

  public onSearchChange(value: string): void {
    this.search = value;
    this.tabs = this.buildTabs(this.categories);
    this.applyFilters();
  }

  public onLevelChange(value: string): void {
    this.level = this.clamp(Number.parseInt(value), 1, this.maxLevel, this.level);
    this.localStorage.setItem('offersLevel', String(this.level));
  }

  public onLegendLevelChange(value: string): void {
    this.legendaryLevel = this.clamp(Number.parseInt(value), 0, this.maxLegendaryLevel, this.legendaryLevel);
    this.localStorage.setItem('offersLegendaryLevel', String(this.legendaryLevel));
  }

  public resetSearch(): void {
    this.search = null;
    this.tabs = this.buildTabs(this.categories);
    this.applyFilters();
  }

  public toggleCard(offerId: string): void {
    if (this.expandedOffers.has(offerId)) {
      this.expandedOffers.delete(offerId);
    } else {
      this.expandedOffers.add(offerId);
    }
  }

  public isExpanded(offerId: string): boolean {
    return this.expandedOffers.has(offerId);
  }

  public isClipped(offerId: string): boolean {
    return this.overflowingOffers.has(offerId);
  }

  public categoryLabel(key: string): string {
    return this.categoryLabels[key] ?? key;
  }

  private readOfferHistory(): Promise<ApiOfferHistory | null> {
    const request = this.apiRestService
      .getOfferHistory(this.level, this.legendaryLevel)
      .then((response) => (response.success ? response.data : null));
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), this.offerHistoryTimeoutMs));
    return Promise.race([request, timeout]);
  }

  private showCategories(): void {
    this.categories = this.showPast ? (this.pastCategories ?? []) : this.liveCategories;
    this.allOffers = this.buildAllOffers(this.categories);
    this.tabs = this.buildTabs(this.categories);
    this.expandedOffers.clear();
    if (!this.tabs.some((tab) => tab.key === this.selectedCategory)) {
      this.selectedCategory = this.allCategoryKey;
    }
    this.applyFilters();
    this.scheduleTabsOverflowUpdate();
  }

  private async loadPastOffers(): Promise<void> {
    this.buildSkeletons();
    this.isRefreshing = true;
    const response = await this.apiRestService.getPastOffers(this.level, this.legendaryLevel);
    this.isRefreshing = false;
    if (!response.success) {
      this.pastCategories = [];
      this.toastService.add(response.error || ErrorType.ERROR_OCCURRED, 5000);
      return;
    }
    this.pastCategories = this.buildPastCategories(response.data.offers);
  }

  private buildPastCategories(pastOffers: ApiPastOffer[]): OfferCategory[] {
    const liveIds = new Set(this.liveCategories.flatMap((category) => category.offers.map((offer) => offer.id)));
    const categories = new Map<string, OfferCard[]>();
    for (const past of pastOffers) {
      if (liveIds.has(past.id)) continue;
      const card = {
        ...this.buildOffer(past.offer, null),
        isPurchased: false,
        availability: this.buildPastBadge(past),
      };
      const offers = categories.get(past.category) ?? [];
      offers.push(card);
      categories.set(past.category, offers);
    }
    return [...categories].map(([key, offers]) => ({ key, label: this.categoryLabel(key), offers }));
  }

  private buildPastBadge(past: ApiPastOffer): OfferAvailabilityBadge {
    const lastSeen = Date.parse(past.last_seen_at);
    const locale = this.langageService.getCurrentLocale();
    return {
      kind: 'past',
      isUrgent: false,
      label: this.translateService.instant('offers-availability-past', {
        time: this.formatElapsed(Date.now() - lastSeen, locale),
      }),
      detail: new Date(lastSeen).toLocaleString(locale),
      previousRun: null,
    };
  }

  private buildSkeletons(): void {
    const shown = this.displayedOffers.length > 0 ? this.displayedOffers.length : this.defaultSkeletonCount;
    const count = Math.min(Math.max(shown, 4), this.maxSkeletonCount);
    this.skeletonCards = Array.from({ length: count }, (_, index) => ({
      lines: Array.from({ length: 2 + (index % 2) }, (_, line) => line),
    }));
  }

  private buildCategories(catalog: ApiOffersCatalogResponse, history: ApiOfferHistory | null): OfferCategory[] {
    const historyById = new Map(history?.offers.map((entry) => [entry.id, entry]));
    const now = Date.now();
    const categories: OfferCategory[] = [];
    for (const [key, value] of Object.entries(catalog)) {
      if (key === '_failed') continue;
      const offers = (value as ApiOfferCategory)?.data?.offers;
      if (!Array.isArray(offers) || offers.length === 0) continue;
      categories.push({
        key,
        label: this.categoryLabel(key),
        offers: offers.map((offer) => {
          const availability = history && resolveOfferAvailability(historyById.get(String(offer.id)), history, now);
          return this.buildOffer(offer, availability ?? null);
        }),
      });
    }
    return categories;
  }

  private matchingSearch(offers: OfferCard[]): OfferCard[] {
    const search = this.search?.trim().toLowerCase();
    if (!search) return [...offers];
    return offers.filter(
      (offer) =>
        offer.name.toLowerCase().includes(search) ||
        offer.rewards.some((reward) => reward.title.toLowerCase().includes(search)),
    );
  }

  private buildAllOffers(categories: OfferCategory[]): OfferCard[] {
    const offers = new Map<string, OfferCard>();
    for (const category of categories) {
      for (const offer of category.offers) {
        if (!offers.has(offer.id)) offers.set(offer.id, offer);
      }
    }
    return [...offers.values()];
  }

  private buildTabs(categories: OfferCategory[]): OfferTab[] {
    if (categories.length === 0) return [];
    return [
      { key: this.allCategoryKey, label: 'Tous', special: false, count: this.matchingSearch(this.allOffers).length },
      ...categories
        .map((category) => ({
          key: category.key,
          label: category.label,
          special: category.key === 'promos',
          count: this.matchingSearch(category.offers).length,
        }))
        .sort((n) => (n.key === 'promos' ? -1 : 1)),
    ];
  }

  private buildOffer(offer: ApiOffer, availability: OfferAvailability | null): OfferCard {
    const currency = offer.currencyCode ?? offer.currency ?? '';
    const price = Number(offer.price) || 0;
    const rubies = this.getRubies(offer);
    const rewards = (offer.rewards ?? []).map((reward) => this.buildReward(reward));
    return {
      id: String(offer.id),
      name: (offer.name ?? offer.title ?? '').replaceAll('\n', ' ').trim(),
      description: offer.desc ?? null,
      image: offer.teaserImg ?? offer.headerImageUrl ?? null,
      price,
      formattedPrice: offer.priceUnknown
        ? this.translateService.instant('Prix inconnu')
        : (offer.approximatePrice ? '≈ ' : '') + this.formatPrice(price, currency),
      currency,
      isFree: price === 0 && !offer.priceUnknown,
      isApproximate: offer.approximatePrice === true,
      bonusPercent: offer.bonus && offer.bonus > 0 ? offer.bonus : null,
      rubies,
      rubiesPerUnit: rubies && price > 0 && !offer.priceUnknown ? Math.round(rubies / (price / 100)) : null,
      rewards,
      isSpecial: offer.special === true,
      isPurchased: offer.purchased === true,
      requiresPurchase: offer.requirements?.includes('purchaseHistory') === true,
      availability: availability && this.buildAvailabilityBadge(availability),
    };
  }

  private buildAvailabilityBadge(availability: OfferAvailability): OfferAvailabilityBadge {
    const { kind, days, remainingHours, usualRunHours, previousRunEndedAt } = availability;
    const duration = remainingHours === null ? this.formatDuration(days * 24) : this.formatDuration(remainingHours);
    return {
      kind,
      isUrgent: remainingHours !== null && remainingHours < 24,
      label: this.translateService.instant(`offers-availability-${kind}`, { duration }),
      detail:
        usualRunHours === null
          ? null
          : this.translateService.instant('offers-availability-usual', {
              duration: this.formatDuration(usualRunHours),
            }),
      previousRun:
        previousRunEndedAt === null
          ? null
          : this.translateService.instant('offers-availability-previous', {
              time: this.formatElapsed(Date.now() - previousRunEndedAt, this.langageService.getCurrentLocale()),
            }),
    };
  }

  private formatDuration(hours: number): string {
    const inDays = hours >= 24;
    const value = inDays ? Math.round(hours / 24) : Math.max(Math.round(hours / 6) * 6, 6);
    return new Intl.NumberFormat(this.langageService.getCurrentLocale(), {
      style: 'unit',
      unit: inDays ? 'day' : 'hour',
      unitDisplay: 'long',
    }).format(value);
  }

  private buildReward(reward: ApiOfferReward): OfferReward {
    const description = reward.desc?.trim() || null;
    const parsed = description
      ? parseRewardDescription(description, this.langageService.getCurrentLocale())
      : { effects: [], notes: [], size: null };
    const quantity = reward.details ?? (reward.qty && reward.qty > 1 ? `x${reward.qty}` : null);
    return {
      title: reward.title ?? '',
      description,
      quantity: parsed.effects.some((effect) => this.sameNumber(effect.value, quantity)) ? null : quantity,
      iconUrl: reward.iconUrl || null,
      effects: parsed.effects,
      notes: parsed.notes,
      size: parsed.size,
      isDetailed: parsed.effects.length >= this.minimumEffectsForDetail,
    };
  }

  private sameNumber(left: string, right: string | null): boolean {
    if (!right) return false;
    const leftDigits = left.replaceAll(/\D/g, '');
    return leftDigits.length > 0 && leftDigits === right.replaceAll(/\D/g, '');
  }

  private getRubies(offer: ApiOffer): number | null {
    if (offer.hardCurrencyAmount) return offer.hardCurrencyAmount;
    if (offer.bonusHCValue) return offer.bonusHCValue;
    const premium = (offer.rewards ?? []).find((reward) => reward.type === 'currencyPremium');
    return premium?.qty ?? null;
  }

  private setFreshness(fetchedAt: string | null): void {
    const date = fetchedAt ? new Date(fetchedAt) : null;
    if (!date || Number.isNaN(date.getTime())) {
      this.updatedAgo = null;
      this.updatedAt = null;
      return;
    }
    const locale = this.langageService.getCurrentLocale();
    this.updatedAt = date.toLocaleString(locale);
    this.updatedAgo = this.formatElapsed(Date.now() - date.getTime(), locale);
  }

  private formatElapsed(elapsedMs: number, locale: string): string {
    const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    const minutes = Math.max(0, Math.floor(elapsedMs / 60_000));
    if (minutes < 60) return format.format(-minutes, 'minute');
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return format.format(-hours, 'hour');
    return format.format(-Math.floor(hours / 24), 'day');
  }

  private formatPrice(price: number, currency: string): string {
    if (price === 0) return this.translateService.instant('Gratuit');
    try {
      return new Intl.NumberFormat(this.langageService.getCurrentLocale(), {
        style: 'currency',
        currency,
      }).format(price / 100);
    } catch {
      return `${(price / 100).toFixed(2)} ${currency}`.trim();
    }
  }

  private observeTabStrip(): void {
    this.tabsObserver?.disconnect();
    if (!this.isBrowser || !this.tabStrip || typeof ResizeObserver === 'undefined') return;
    this.tabsObserver ??= new ResizeObserver(() => this.updateTabsOverflow());
    this.tabsObserver.observe(this.tabStrip);
    this.scheduleTabsOverflowUpdate();
  }

  private scheduleTabsOverflowUpdate(): void {
    if (!this.isBrowser) return;
    setTimeout(() => this.updateTabsOverflow());
  }

  private observeFlows(): void {
    this.flowObserver?.disconnect();
    for (const flow of this.cardFlows) this.flowObserver?.observe(flow.nativeElement);
    this.scheduleOverflowMeasure();
  }

  private scheduleOverflowMeasure(): void {
    if (!this.isBrowser || this.measureScheduled) return;
    this.measureScheduled = true;
    setTimeout(() => {
      this.measureScheduled = false;
      this.measureOverflow();
    });
  }

  private measureOverflow(): void {
    const overflowing = new Set<string>();
    const windows = new Map<string, HTMLElement>();
    for (const content of this.cardContents) {
      const offerId = content.nativeElement.dataset['offer'];
      if (offerId) windows.set(offerId, content.nativeElement);
    }
    for (const flow of this.cardFlows) {
      const element = flow.nativeElement;
      const offerId = element.dataset['offer'];
      const window = offerId ? windows.get(offerId) : undefined;
      if (!offerId || !window) continue;
      const clipped = this.expandedOffers.has(offerId)
        ? this.overflowingOffers.has(offerId)
        : element.offsetHeight - window.clientHeight > 2;
      if (clipped) overflowing.add(offerId);
    }
    if (overflowing.size === this.overflowingOffers.size && [...overflowing].every((id) => this.isClipped(id))) {
      return;
    }
    this.overflowingOffers = overflowing;
    this.cdr.detectChanges();
  }

  private readStoredCurrency(): string {
    const stored = this.localStorage.getItem('offersCurrency');
    if (stored && OFFER_CURRENCIES.some((entry) => entry.code === stored)) return stored;
    return this.serverCurrency;
  }

  private readStoredNumber(key: string, fallback: number, min: number, max: number): number {
    return this.clamp(Number.parseInt(this.localStorage.getItem(key) ?? ''), min, max, fallback);
  }

  private clamp(value: number, min: number, max: number, fallback: number): number {
    if (Number.isNaN(value)) return fallback;
    return Math.min(Math.max(value, min), max);
  }
}
