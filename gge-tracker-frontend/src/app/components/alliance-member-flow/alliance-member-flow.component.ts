import { DatePipe, formatDate } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { LucideDynamicIcon } from '@lucide/angular';

import {
  LucideChevronLeft,
  LucideCalendarRange,
  LucideChevronRight,
  LucideLogIn,
  LucideLogOut,
  LucideSearch,
  LucideZoomIn,
  LucideX,
} from '@ggetracker-components/icon/lucide-icons';
import { ApiUpdateAlliancePlayers } from '@ggetracker-interfaces/empire-ranking';
import { FormatNumberPipe } from '@ggetracker-pipes/format-number.pipe';
import { LanguageService } from '@ggetracker-services/language.service';
import {
  FLOW_PERIODS,
  FlowBucket,
  FlowCounterpart,
  FlowDirection,
  FlowPeriod,
  FlowRange,
  FlowSort,
  PresetPeriod,
  applyFilter,
  bucketUnit,
  buckets,
  counterparts,
  firstNonEmptyPeriod,
  dayRange,
  inRange,
  periodRange,
  matchesQuery,
  summarize,
  toFlowMoves,
} from './member-flow';

const PAGE_SIZE = 20;
const HOUR_MS = 3_600_000;
const COUNTERPARTS_SHOWN = 6;

const TIMELINE_TITLES = { day: 'Par jour', week: 'Par semaine', month: 'Par mois' };

const PERIOD_LABELS: Record<PresetPeriod, string> = {
  '7d': 'Derniers 7 jours',
  '30d': 'Derniers 30 jours',
  '90d': 'Derniers 90 jours',
  '365d': 'Derniers 365 jours',
  all: "Tout l'historique",
};

@Component({
  selector: 'app-alliance-member-flow',
  standalone: true,
  imports: [DatePipe, FormsModule, RouterLink, TranslatePipe, LucideDynamicIcon, FormatNumberPipe],
  templateUrl: './alliance-member-flow.component.html',
  styleUrl: './alliance-member-flow.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AllianceMemberFlowComponent {
  public readonly updates = input<ApiUpdateAlliancePlayers[]>([]);
  public readonly allianceId = input.required<string | number>();
  public readonly allianceName = input('');

  public readonly periods = FLOW_PERIODS;
  public readonly periodLabels = PERIOD_LABELS;
  public readonly ChevronLeft = LucideChevronLeft;
  public readonly ChevronRight = LucideChevronRight;
  public readonly LogIn = LucideLogIn;
  public readonly LogOut = LucideLogOut;
  public readonly Search = LucideSearch;
  public readonly Close = LucideX;
  public readonly CalendarRange = LucideCalendarRange;
  public readonly ZoomIn = LucideZoomIn;

  public readonly period = signal<FlowPeriod>('30d');
  public readonly customRange = signal<FlowRange | null>(null);
  public readonly direction = signal<FlowDirection | null>(null);
  public readonly query = signal('');
  public readonly counterpart = signal<FlowCounterpart | null>(null);
  public readonly bucket = signal<FlowBucket | null>(null);
  public readonly hoveredBucket = signal<FlowBucket | null>(null);
  public readonly returnsOnly = signal(false);
  public readonly sort = signal<FlowSort>('recent');
  public readonly page = signal(1);
  public readonly expanded = signal<Record<FlowDirection, boolean>>({ joined: false, left: false });

  public readonly allMoves = computed(() => toFlowMoves(this.updates(), String(this.allianceId())));
  public readonly range = computed(() => periodRange(this.period(), this.allMoves(), Date.now(), this.customRange()));
  public readonly unit = computed(() => bucketUnit(this.range()));
  public readonly periodMoves = computed(() => inRange(this.allMoves(), this.range()));
  public readonly firstDay = computed(() => this.toDateInput(this.allMoves().at(-1)?.at ?? Date.now()));
  public readonly today = computed(() => this.toDateInput(Date.now()));
  public readonly rangeFrom = computed(() => this.toDateInput(this.range().start));
  public readonly rangeTo = computed(() => this.toDateInput(this.range().end - 1));
  public readonly focusMoves = computed(() => {
    const bucket = this.bucket();
    return bucket ? inRange(this.periodMoves(), bucket) : this.periodMoves();
  });
  public readonly summary = computed(() => summarize(this.focusMoves()));
  public readonly sources = computed(() => counterparts(this.focusMoves(), 'joined'));
  public readonly destinations = computed(() => counterparts(this.focusMoves(), 'left'));
  public readonly flowColumns = computed(() => [
    { direction: 'joined' as FlowDirection, list: this.sources() },
    { direction: 'left' as FlowDirection, list: this.destinations() },
  ]);
  public readonly timeline = computed(() => buckets(this.periodMoves(), this.range(), this.unit()));
  public readonly timelinePeak = computed(() =>
    Math.max(1, ...this.timeline().map((bucket) => Math.max(bucket.joins, bucket.leaves))),
  );
  public readonly filtered = computed(() =>
    applyFilter(
      this.periodMoves(),
      {
        direction: this.direction(),
        query: this.query(),
        counterpartKey: this.counterpart()?.key ?? null,
        bucket: this.bucket(),
        returnsOnly: this.returnsOnly(),
      },
      this.sort(),
    ),
  );
  public readonly pageCount = computed(() => Math.max(1, Math.ceil(this.filtered().length / PAGE_SIZE)));
  public readonly pageMoves = computed(() => {
    const start = (this.page() - 1) * PAGE_SIZE;
    return this.filtered().slice(start, start + PAGE_SIZE);
  });
  public readonly pageLabel = computed(() => {
    const total = this.filtered().length;
    const from = total === 0 ? 0 : (this.page() - 1) * PAGE_SIZE + 1;
    const to = Math.min(total, this.page() * PAGE_SIZE);
    return this.translate.instant('{{from}}-{{to}} sur {{total}}', { from, to, total });
  });
  public readonly matchesOutsidePeriod = computed(() =>
    this.period() === 'all'
      ? 0
      : matchesQuery(this.allMoves(), this.query()) - matchesQuery(this.periodMoves(), this.query()),
  );
  public readonly searchAllHistoryLabel = computed(() =>
    this.translate.instant("Chercher dans tout l'historique ({{count}})", { count: this.matchesOutsidePeriod() }),
  );
  public readonly timelineTitle = computed(() => TIMELINE_TITLES[this.unit()]);
  public readonly zoomableBucket = computed(() => (this.unit() === 'day' ? null : this.bucket()));

  private readonly language = inject(LanguageService);
  private readonly translate = inject(TranslateService);
  private periodChosenByUser = false;

  constructor() {
    effect(() => {
      const moves = this.allMoves();
      if (!this.periodChosenByUser) this.period.set(firstNonEmptyPeriod(moves, Date.now()));
    });
  }

  public selectPeriod(period: FlowPeriod): void {
    this.periodChosenByUser = true;
    this.period.set(period);
    if (period !== 'custom') this.customRange.set(null);
    this.counterpart.set(null);
    this.bucket.set(null);
    this.page.set(1);
  }

  public setRangeDate(edge: 'from' | 'to', value: string): void {
    const day = this.fromDateInput(value);
    if (day === null) return;
    const from = edge === 'from' ? day : this.range().start;
    const to = edge === 'to' ? day : this.range().end - 1;
    this.customRange.set(dayRange(from, to));
    this.selectPeriod('custom');
  }

  public zoomOnBucket(bucket: FlowBucket): void {
    this.customRange.set({ start: bucket.start, end: bucket.end });
    this.selectPeriod('custom');
  }

  public selectDirection(direction: FlowDirection | null): void {
    this.direction.set(direction);
    if (direction === 'left') this.returnsOnly.set(false);
    this.page.set(1);
  }

  public toggleReturnsOnly(): void {
    this.returnsOnly.update((value) => !value);
    if (this.returnsOnly() && this.direction() === 'left') this.direction.set(null);
    this.page.set(1);
  }

  public selectCounterpart(entry: FlowCounterpart, direction: FlowDirection): void {
    const isSame = this.counterpart()?.key === entry.key && this.direction() === direction;
    this.counterpart.set(isSame ? null : entry);
    this.direction.set(isSame ? null : direction);
    if (direction === 'left') this.returnsOnly.set(false);
    this.page.set(1);
  }

  public isCounterpartSelected(entry: FlowCounterpart, direction: FlowDirection): boolean {
    return this.counterpart()?.key === entry.key && this.direction() === direction;
  }

  public selectBucket(bucket: FlowBucket): void {
    if (bucket.joins + bucket.leaves === 0) return;
    this.bucket.set(this.bucket()?.start === bucket.start ? null : bucket);
    this.page.set(1);
  }

  public setQuery(value: string): void {
    this.query.set(value);
    this.page.set(1);
  }

  public setSort(sort: FlowSort): void {
    this.sort.set(sort);
    this.page.set(1);
  }

  public clearFilters(): void {
    this.direction.set(null);
    this.query.set('');
    this.counterpart.set(null);
    this.bucket.set(null);
    this.returnsOnly.set(false);
    this.page.set(1);
  }

  public searchAllHistory(): void {
    const query = this.query();
    this.clearFilters();
    this.query.set(query);
    this.selectPeriod('all');
  }

  public goToPage(page: number): void {
    this.page.set(Math.min(this.pageCount(), Math.max(1, page)));
  }

  public toggleExpanded(direction: FlowDirection): void {
    this.expanded.update((current) => ({ ...current, [direction]: !current[direction] }));
  }

  public shownCounterparts(direction: FlowDirection): FlowCounterpart[] {
    const list = direction === 'joined' ? this.sources() : this.destinations();
    return this.expanded()[direction] ? list : list.slice(0, COUNTERPARTS_SHOWN);
  }

  public hiddenCounterparts(direction: FlowDirection): number {
    const list = direction === 'joined' ? this.sources() : this.destinations();
    return Math.max(0, list.length - COUNTERPARTS_SHOWN);
  }

  public barHeight(value: number): number {
    return value === 0 ? 0 : Math.max(6, (value / this.timelinePeak()) * 100);
  }

  public bucketLabel(bucket: FlowBucket): string {
    const unit = this.unit();
    const format = new Intl.DateTimeFormat(
      this.language.getCurrentLocale(),
      unit === 'month' ? { month: 'long', year: 'numeric' } : { day: 'numeric', month: 'short' },
    );
    const label = format.format(bucket.start);
    if (unit !== 'week') return label;
    return this.translate.instant('Semaine du {{date}}', { date: label });
  }

  public bucketTitle(bucket: FlowBucket): string {
    return this.translate.instant('{{date}} : {{joins}} arrivées, {{leaves}} départs', {
      date: this.bucketLabel(bucket),
      joins: bucket.joins,
      leaves: bucket.leaves,
    });
  }

  public stayLabel(stayMs: number): string {
    const hours = Math.max(1, Math.round(stayMs / HOUR_MS));
    if (hours < 24) return this.translate.instant('Resté {{hours}} h', { hours });
    return this.translate.instant('Resté {{days}} j', { days: Math.round(hours / 24) });
  }

  public allianceLabel(id: string | null, name: string | null): string {
    if (name) return name;
    if (id) return `#${id}`;
    return this.translate.instant('Sans alliance');
  }

  private toDateInput(instant: number): string {
    return formatDate(instant, 'yyyy-MM-dd', 'en-US');
  }

  private fromDateInput(value: string): number | null {
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return null;
    return new Date(year, month - 1, day).getTime();
  }
}
