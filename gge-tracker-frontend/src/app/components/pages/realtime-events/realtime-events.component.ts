import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { GuideVideosComponent } from '@ggetracker-components/guide-videos/guide-videos.component';
import { TimeAgoComponent } from '@ggetracker-components/time-ago/time-ago.component';
import { PeriodOption, PeriodPickerComponent } from '@ggetracker-components/period-picker/period-picker.component';
import {
  ApiPlayerStatsType,
  ApiRealtimeEventOverview,
  ApiRealtimeEventSlug,
  ApiRealtimeFailure,
  ApiRealtimeHallOfFameResponse,
  ApiRealtimeHourlyFilters,
  ApiRealtimeHourlyResponse,
  ApiRealtimeOccurrence,
  ApiRealtimeRankingResponse,
  ApiRealtimeRow,
  ApiRealtimeWorldRankingResponse,
  ApiRealtimeWorldRow,
  ErrorType,
} from '@ggetracker-interfaces/empire-ranking';
import { KINGDOM_EVENTS } from '@ggetracker-pages/compare/compare-events/compare-events.component';
import { ResponseMemory } from '@ggetracker-services/response-memory';
import { formatThousands } from '@ggetracker-services/text-format.utilities';
import { TranslatePipe } from '@ngx-translate/core';
import { PunctuationPipe } from '@ggetracker-pipes/punctuation.pipe';
import { TableComponent } from '@ggetracker-components/table/table.component';
import { ServerService } from '@ggetracker-services/server.service';
import { RealtimeSparklineComponent } from './realtime-sparkline.component';
import { TweenNumberDirective } from './tween-number.directive';

type View = 'live' | 'hourly' | 'world' | 'hall';

const VIEWS: ReadonlySet<string> = new Set<View>(['live', 'hourly', 'world', 'hall']);
type TableHeader = [string, string, string?, boolean?];

interface RealtimeEventTab {
  slug: ApiRealtimeEventSlug;
  label: string;
  icon: string;
}

interface HourlyForm {
  levelMin: number | null;
  levelMax: number | null;
  legendaryMin: number | null;
  legendaryMax: number | null;
  name: string;
}

const SLUG_BY_TABLE: Partial<Record<ApiPlayerStatsType, ApiRealtimeEventSlug>> = {
  [ApiPlayerStatsType.war_realms]: 'war-realms',
  [ApiPlayerStatsType.nomad]: 'nomad',
  [ApiPlayerStatsType.samurai]: 'samurai',
  [ApiPlayerStatsType.bloodcrow]: 'bloodcrow',
  [ApiPlayerStatsType.berimond_kingdom]: 'berimond-kingdom',
};

const EVENT_TABS: RealtimeEventTab[] = KINGDOM_EVENTS.flatMap((event) => {
  const slug = SLUG_BY_TABLE[event.table];
  return slug ? [{ slug, label: event.label, icon: event.icon }] : [];
});

const FAILURE_KEYS: Record<Exclude<ApiRealtimeFailure, 'not_running'>, string> = {
  game_unreachable: 'realtime-failure-unreachable',
  no_answer: 'realtime-failure-no-answer',
  busy: 'realtime-failure-busy',
};

const LEVEL_ICON = '/assets/lvl.png';
const MIGHT_ICON = '/assets/pp1.png';
const READING_LIFETIME_MS = 15_000;
const REFRESH_MARGIN_MS = 1000;
const MIN_REFRESH_MS = 3000;
const STORED_LIFETIME_MS = 10 * 60_000;
const MAX_REMEMBERED_PAGES = 100;

@Component({
  selector: 'app-realtime-events',
  standalone: true,
  imports: [
    DatePipe,
    DecimalPipe,
    FormsModule,
    RouterLink,
    PeriodPickerComponent,
    TranslatePipe,
    PunctuationPipe,
    TimeAgoComponent,
    RealtimeSparklineComponent,
    TweenNumberDirective,
    TableComponent,
    GuideVideosComponent,
  ],
  templateUrl: './realtime-events.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './realtime-events.component.css',
})
export class RealtimeEventsComponent extends GenericComponent implements OnInit {
  public readonly events = EVENT_TABS;
  public selectedEvent: ApiRealtimeEventSlug = EVENT_TABS[0].slug;
  public view: View = 'live';
  public bracket = 1;
  public page = 1;
  public overview = new Map<ApiRealtimeEventSlug, ApiRealtimeEventOverview>();
  public overviewLoaded = false;
  public ranking: ApiRealtimeRankingResponse | null = null;
  public hourly: ApiRealtimeHourlyResponse | null = null;
  public occurrences: ApiRealtimeOccurrence[] = [];
  public world: ApiRealtimeWorldRankingResponse | null = null;
  public hallOfFame: ApiRealtimeHallOfFameResponse | null = null;
  public worldEdition: string | null = null;
  public hourlyForm: HourlyForm = { levelMin: null, levelMax: null, legendaryMin: null, legendaryMax: null, name: '' };
  public hourlyAt: string | null = null;
  public hourlyOccurrenceStart: string | null = null;
  public searchName = '';
  public searchMessage: string | null = null;
  public highlightedPlayerId: string | null = null;
  public autoRefresh = true;
  public readonly serverService = inject(ServerService);

  private readonly periodOptions = new WeakMap<object, PeriodOption[]>();
  private readonly hourlyPages = new ResponseMemory<ApiRealtimeHourlyResponse>(
    STORED_LIFETIME_MS,
    MAX_REMEMBERED_PAGES,
  );
  private readonly occurrenceLists = new ResponseMemory<ApiRealtimeOccurrence[]>(STORED_LIFETIME_MS, EVENT_TABS.length);
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private loadToken = 0;
  private compactFormatter = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => this.stopRefresh());
  }

  public readonly compactFormat = (value: number): string => this.compact(value);
  public readonly signedCompactFormat = (value: number): string => this.signedCompact(value);

  public get selectedTab(): RealtimeEventTab {
    return this.events.find((event) => event.slug === this.selectedEvent) ?? this.events[0];
  }

  public get selectedOverview(): ApiRealtimeEventOverview | null {
    return this.overview.get(this.selectedEvent) ?? null;
  }

  public get rows(): ApiRealtimeRow[] {
    if (this.view === 'live') return this.ranking?.rows ?? [];
    return this.view === 'hourly' ? (this.hourly?.rows ?? []) : [];
  }

  public get worldRows(): ApiRealtimeWorldRow[] {
    if (this.view === 'world') return this.world?.rows ?? [];
    return this.view === 'hall' ? (this.hallOfFame?.rows ?? []) : [];
  }

  public get currentServerName(): string | null {
    return this.serverService.currentServer?.name ?? null;
  }

  public get isWorldView(): boolean {
    return this.view === 'world' || this.view === 'hall';
  }

  public get maxPage(): number {
    const pagination = {
      live: this.ranking?.pagination,
      hourly: this.hourly?.pagination,
      world: this.world?.pagination,
      hall: this.hallOfFame?.pagination,
    }[this.view];
    return pagination?.total_pages ?? 1;
  }

  public get isFallback(): boolean {
    return this.view === 'live' && this.ranking?.source === 'hourly';
  }

  public get bracketsStrongestFirst(): ApiRealtimeEventOverview['brackets'] {
    const brackets = this.selectedOverview?.brackets;
    return brackets ? [...brackets].reverse() : null;
  }

  public get isLiveAvailable(): boolean {
    return this.isEventLive(this.selectedEvent);
  }

  public get showProgress(): boolean {
    return this.view === 'live' && !this.isFallback;
  }

  public get tableHeaders(): TableHeader[] {
    const level: TableHeader = ['level', 'Niveau', LEVEL_ICON, true];
    const might: TableHeader = ['might', 'Puissance', MIGHT_ICON, true];
    const points: TableHeader = [
      'points',
      this.view === 'hall' ? 'Meilleur score' : 'Points',
      this.selectedTab.icon,
      true,
    ];
    if (this.view === 'world') {
      return [['player', 'Joueur', '', true], ['server', 'Serveur', '', true], level, might, points];
    }
    if (this.view === 'hall') {
      return [
        ['player', 'Joueur', '', true],
        ['server', 'Serveur', '', true],
        level,
        might,
        points,
        ['edition', 'Édition', '', true],
      ];
    }
    return [
      ['player', 'Joueur', '', true],
      level,
      might,
      points,
      ...(this.showProgress ? [['pace', 'realtime-col-pace', '', true] as TableHeader] : []),
      ['record', 'Record', '', true],
    ];
  }

  public get failureKey(): string | null {
    const failure = this.ranking?.failure ?? this.selectedOverview?.failure;
    return failure && failure !== 'not_running' ? FAILURE_KEYS[failure] : null;
  }

  public get occurrenceOptions(): PeriodOption[] {
    return this.memoizedOptions(this.occurrences, () =>
      this.occurrences.map((occurrence) => ({
        value: occurrence.started_at,
        start: occurrence.started_at,
        end: occurrence.ended_at,
        live: occurrence.running,
      })),
    );
  }

  public get readingOptions(): PeriodOption[] {
    const occurrence = this.selectedOccurrence;
    if (!occurrence) return [];
    const latest = occurrence.readings.at(-1);
    return this.memoizedOptions(occurrence.readings, () =>
      occurrence.readings.map((reading) => ({
        value: reading,
        start: reading,
        live: occurrence.running && reading === latest,
      })),
    );
  }

  public get worldEditionOptions(): PeriodOption[] {
    const listed = this.world?.editions ?? [];
    const selected = this.world?.edition;
    return this.memoizedOptions(this.world ?? listed, () => {
      const editions =
        selected && !listed.some((edition) => edition.started_at === selected.started_at)
          ? [...listed, selected]
          : listed;
      return editions.map((edition) => ({
        value: edition.started_at,
        start: edition.started_at,
        end: edition.ended_at,
        live: edition.running,
      }));
    });
  }

  public get selectedOccurrence(): ApiRealtimeOccurrence | null {
    const selected = this.occurrences.find((occurrence) => occurrence.started_at === this.hourlyOccurrenceStart);
    return selected ?? this.occurrences[0] ?? null;
  }

  public ngOnInit(): void {
    this.compactFormatter = new Intl.NumberFormat(this.langageService.getCurrentLang() || 'en', {
      notation: 'compact',
      maximumFractionDigits: 1,
    });
    const parameters = this.route.snapshot.queryParamMap;
    const event = parameters.get('event');
    const followRunning = !this.events.some((candidate) => candidate.slug === event);
    if (!followRunning) this.selectedEvent = event as ApiRealtimeEventSlug;
    const view = parameters.get('view') as View | null;
    this.view = view && VIEWS.has(view) ? view : 'live';
    this.worldEdition = parameters.get('edition');
    this.bracket = Math.max(1, Number(parameters.get('bracket')) || 1);
    this.page = Math.max(1, Number(parameters.get('page')) || 1);
    void this.start(followRunning);
  }

  public selectEvent(slug: ApiRealtimeEventSlug): void {
    if (slug === this.selectedEvent) return;
    this.selectedEvent = slug;
    this.occurrences = [];
    this.bracket = this.strongestFilledBracket();
    if (!this.isWorldView) this.view = this.isEventLive(slug) ? 'live' : 'hourly';
    this.resetSelection();
    void this.loadView();
  }

  public selectView(view: View): void {
    if (view === this.view || (view === 'live' && !this.isLiveAvailable)) return;
    this.view = view;
    this.resetSelection();
    void this.loadView();
  }

  public selectBracket(bracket: number): void {
    if (bracket === this.bracket && this.view === 'live') return;
    this.bracket = bracket;
    this.resetSelection();
    void this.loadView();
  }

  public goToPage(page: number): void {
    if (page < 1 || page > this.maxPage || page === this.page) return;
    this.page = page;
    void this.loadView();
  }

  public toggleAutoRefresh(): void {
    this.autoRefresh = !this.autoRefresh;
    if (this.autoRefresh) this.startRefresh();
    else this.stopRefresh();
  }

  public async search(): Promise<void> {
    const name = this.searchName.trim();
    if (!name) return;
    this.searchMessage = null;
    this.isInLoading = true;
    const response = await this.apiRestService.searchRealtimePlayer(this.selectedEvent, name);
    this.isInLoading = false;
    if (!response.success) {
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000);
      return;
    }
    const result = response.data;
    if (result.source === 'live' && result.found && result.bracket && result.page) {
      const match = result.rows.find((row) => row.player_name.toLowerCase() === name.toLowerCase());
      this.view = 'live';
      this.bracket = result.bracket;
      this.page = result.page;
      this.highlightedPlayerId = match?.player_id ?? null;
      await this.loadView();
      return;
    }
    this.view = 'hourly';
    this.hourlyForm = { ...this.hourlyForm, name };
    this.searchMessage = result.found ? 'realtime-search-stored' : 'realtime-search-none';
    this.page = 1;
    await this.loadView();
  }

  public applyHourlyFilters(): void {
    this.page = 1;
    void this.loadView();
  }

  public clearHourlyFilters(): void {
    this.hourlyForm = { levelMin: null, levelMax: null, legendaryMin: null, legendaryMax: null, name: '' };
    this.searchMessage = null;
    this.applyHourlyFilters();
  }

  public selectOccurrence(startedAt: string): void {
    this.hourlyOccurrenceStart = startedAt;
    this.hourlyAt = this.selectedOccurrence?.readings.at(-1) ?? null;
    this.applyHourlyFilters();
  }

  public selectReading(at: string): void {
    this.hourlyAt = at;
    this.applyHourlyFilters();
  }

  public selectWorldEdition(startedAt: string): void {
    this.worldEdition = startedAt;
    this.page = 1;
    void this.loadView();
  }

  public openWorldEdition(startedAt: string): void {
    this.view = 'world';
    this.resetSelection();
    this.worldEdition = startedAt;
    void this.loadView();
    globalThis.scrollTo({ top: 0, behavior: 'smooth' });
  }

  public serverLabel(server: string): string {
    return server.replace(/^(E4K|PARTNER)_/, '').replace(/_BETA$/, ' β');
  }

  public podiumClass(rank: number): string {
    return rank <= 3 ? `realtime-world-rank is-podium is-rank-${rank}` : 'realtime-world-rank';
  }

  public sparklineOf(row: ApiRealtimeRow): number[] {
    return [...(row.progress?.series ?? []).map((reading) => reading.points), row.points];
  }

  public bestOf(row: ApiRealtimeRow): number | null {
    return row.past?.best_points ?? null;
  }

  public recordShare(row: ApiRealtimeRow): number {
    const best = this.bestOf(row);
    return best ? Math.min(100, Math.round((row.points / best) * 100)) : 0;
  }

  public mightShare(row: Pick<ApiRealtimeRow, 'might' | 'might_all_time'>): number {
    const peak = row.might_all_time ?? row.might;
    return row.might && peak ? Math.min(100, (row.might / peak) * 100) : 0;
  }

  public isPersonalBest(row: ApiRealtimeRow): boolean {
    const best = this.bestOf(row);
    return best !== null && row.points > best;
  }

  public compact(value: number | null | undefined): string {
    return value ? this.compactFormatter.format(value) : '-';
  }

  public full(value: number | null | undefined): string {
    return value ? formatThousands(value) : '';
  }

  public signedCompact(value: number | null | undefined): string {
    if (value === null || value === undefined) return '';
    if (value === 0) return '0';
    return `${value > 0 ? '+' : '-'}${this.compactFormatter.format(Math.abs(value))}`;
  }

  private memoizedOptions(source: object, build: () => PeriodOption[]): PeriodOption[] {
    let options = this.periodOptions.get(source);
    if (!options) {
      options = build();
      this.periodOptions.set(source, options);
    }
    return options;
  }

  private async start(followRunning: boolean): Promise<void> {
    await this.loadOverview();
    if (followRunning) this.followRunningEvent();
    if (this.view === 'live' && !this.isLiveAvailable) this.view = 'hourly';
    await this.loadView();
    this.startRefresh();
  }

  private isEventLive(slug: ApiRealtimeEventSlug): boolean {
    const overview = this.overview.get(slug);
    return overview ? overview.running : true;
  }

  private followRunningEvent(): void {
    const running = this.events.find((event) => this.overview.get(event.slug)?.running);
    if (!running) return;
    this.selectedEvent = running.slug;
    this.bracket = this.strongestFilledBracket();
  }

  private strongestFilledBracket(): number {
    const brackets = this.overview.get(this.selectedEvent)?.brackets ?? [];
    for (let index = brackets.length - 1; index >= 0; index--) {
      if ((brackets[index].participants ?? 0) > 0) return brackets[index].bracket;
    }
    return Math.max(1, brackets.length);
  }

  private async loadOverview(): Promise<void> {
    const response = await this.apiRestService.getRealtimeOverview();
    this.overviewLoaded = true;
    if (!response.success) return;
    this.overview = new Map(response.data.events.map((event) => [event.event, event]));
  }

  private async loadView(quiet = false): Promise<void> {
    const token = ++this.loadToken;
    if (!quiet) this.isInLoading = true;
    this.syncUrl();
    switch (this.view) {
      case 'live': {
        await this.loadRanking(token);
        break;
      }
      case 'hourly': {
        await this.loadHourly(token);
        break;
      }
      case 'world': {
        await this.loadWorld(token);
        break;
      }
      case 'hall': {
        await this.loadHallOfFame(token);
        break;
      }
    }
    if (token === this.loadToken) this.isInLoading = false;
  }

  private async loadRanking(token: number): Promise<void> {
    const response = await this.apiRestService.getRealtimeRanking(this.selectedEvent, this.bracket, this.page);
    if (token !== this.loadToken) return;
    if (!response.success) {
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000);
      return;
    }
    if (response.data.failure === 'not_running') {
      this.view = 'hourly';
      await this.loadView();
      return;
    }
    this.ranking = response.data;
  }

  private async loadHourly(token: number): Promise<void> {
    const event = this.selectedEvent;
    const occurrencesLoaded = this.loadOccurrences(event);
    const hourly = await this.readHourly(event, this.hourlyFilters());
    if (token !== this.loadToken) return;
    if (!hourly) {
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000);
      return;
    }
    this.hourly = hourly;
    this.hourlyAt = hourly.read_at;
    this.hourlyOccurrenceStart = hourly.occurrence?.started_at ?? null;
    await occurrencesLoaded;
    if (token === this.loadToken && !this.isListed(hourly.read_at)) void this.loadOccurrences(event, true);
  }

  private hourlyFilters(): ApiRealtimeHourlyFilters {
    const form = this.hourlyForm;
    return {
      at: this.hourlyAt ?? undefined,
      level_min: form.levelMin ?? undefined,
      level_max: form.levelMax ?? undefined,
      legendary_min: form.legendaryMin ?? undefined,
      legendary_max: form.legendaryMax ?? undefined,
      name: form.name.trim() || undefined,
      page: this.page,
    };
  }

  private async readHourly(
    event: ApiRealtimeEventSlug,
    filters: ApiRealtimeHourlyFilters,
  ): Promise<ApiRealtimeHourlyResponse | null> {
    const keyAt = (at: string | undefined): string => `${event}:${JSON.stringify({ ...filters, at: at ?? null })}`;
    const remembered = this.hourlyPages.get(keyAt(filters.at));
    if (remembered) return remembered;
    const response = await this.apiRestService.getRealtimeHourly(event, filters);
    if (!response.success) return null;
    this.hourlyPages.set(keyAt(response.data.read_at ?? undefined), response.data);
    return response.data;
  }

  private isListed(reading: string | null): boolean {
    return reading === null || this.occurrences.some((occurrence) => occurrence.readings.includes(reading));
  }

  private async loadOccurrences(event: ApiRealtimeEventSlug, skipMemory = false): Promise<void> {
    const remembered = skipMemory ? null : this.occurrenceLists.get(event);
    if (remembered) {
      this.occurrences = remembered;
      return;
    }
    const response = await this.apiRestService.getRealtimeOccurrences(event);
    if (!response.success) return;
    this.occurrenceLists.set(event, response.data.occurrences);
    if (event === this.selectedEvent) this.occurrences = response.data.occurrences;
  }

  private async loadWorld(token: number): Promise<void> {
    const response = await this.apiRestService.getRealtimeWorldRanking(
      this.selectedEvent,
      this.worldEdition,
      this.page,
    );
    if (token !== this.loadToken) return;
    if (!response.success) {
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000);
      return;
    }
    this.world = response.data;
    this.worldEdition = response.data.edition?.started_at ?? null;
  }

  private async loadHallOfFame(token: number): Promise<void> {
    const response = await this.apiRestService.getRealtimeHallOfFame(this.selectedEvent, this.page);
    if (token !== this.loadToken) return;
    if (!response.success) {
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000);
      return;
    }
    this.hallOfFame = response.data;
  }

  private startRefresh(): void {
    this.stopRefresh();
    if (!this.autoRefresh) return;
    this.refreshTimer = setTimeout(async () => {
      await this.refresh();
      if (this.refreshTimer !== null) this.startRefresh();
    }, this.nextRefreshDelay());
  }

  private stopRefresh(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = null;
  }

  private nextRefreshDelay(): number {
    const readAt = this.view === 'live' ? Date.parse(this.ranking?.read_at ?? '') : Number.NaN;
    if (Number.isNaN(readAt)) return READING_LIFETIME_MS;
    const untilExpiry = readAt + READING_LIFETIME_MS + REFRESH_MARGIN_MS - Date.now();
    return Math.min(READING_LIFETIME_MS, Math.max(MIN_REFRESH_MS, untilExpiry));
  }

  private async refresh(): Promise<void> {
    if (document.visibilityState !== 'visible' || this.view !== 'live' || this.isInLoading) return;
    await this.loadOverview();
    await this.loadView(true);
  }

  private resetSelection(): void {
    this.page = 1;
    this.highlightedPlayerId = null;
    this.searchMessage = null;
    this.hourlyAt = null;
    this.hourlyOccurrenceStart = null;
    this.worldEdition = null;
  }

  private syncUrl(): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        event: this.selectedEvent,
        view: this.view === 'live' ? null : this.view,
        bracket: this.view === 'live' ? this.bracket : null,
        edition: this.view === 'world' ? this.worldEdition : null,
        page: this.page > 1 ? this.page : null,
      },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }
}
