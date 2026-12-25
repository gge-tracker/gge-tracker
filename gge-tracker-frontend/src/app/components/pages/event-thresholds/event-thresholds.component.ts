import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, ElementRef, inject, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { GuideVideosComponent } from '@ggetracker-components/guide-videos/guide-videos.component';
import { LayeredSceneComponent } from '@ggetracker-components/layered-scene/layered-scene.component';
import {
  ApiEventThresholdSlug,
  ApiEventThresholdsResponse,
  ApiPlayerStatsType,
  ErrorType,
} from '@ggetracker-interfaces/empire-ranking';
import { ChartsWrapperComponent } from '@ggetracker-modules/charts-client/charts-wrapper.component';
import { KINGDOM_EVENTS } from '@ggetracker-pages/compare/compare-events/compare-events.component';
import { ServerService } from '@ggetracker-services/server.service';
import { ResponseMemory } from '@ggetracker-services/response-memory';
import { formatThousands } from '@ggetracker-services/text-format.utilities';
import { TranslatePipe } from '@ngx-translate/core';
import { ApexAxisChartSeries, ApexLegend, ApexOptions } from 'ng-apexcharts';
import { PunctuationPipe } from '@ggetracker-pipes/punctuation.pipe';

interface ThresholdEvent {
  slug: ApiEventThresholdSlug;
  label: string;
  icon: string;
  crest: string;
  banner: string | null;
}

interface EventArt {
  crest: string;
  banner: string;
}

interface LadderRow {
  index: number;
  rank: number;
  current: number | null;
  target: number | null;
  low: number | null;
  high: number | null;
  progress: number | null;
}

interface EditionRow {
  startedAt: string;
  participants: number;
  value: number;
  share: number;
}

interface PaceTrend {
  key: 'event-thresholds-ahead' | 'event-thresholds-behind' | 'event-thresholds-on-pace';
  percent: number;
}

interface ChartLine {
  series: ApexAxisChartSeries[number];
  color: string;
  width: number;
  dash: number;
  opacity: number;
}

type ApexMarkerHtml = NonNullable<NonNullable<ApexLegend['markers']>['customHTML']>;
type HourlyCurve = (number | null)[];

export const THRESHOLD_SLUG_BY_TABLE: Partial<Record<ApiPlayerStatsType, ApiEventThresholdSlug>> = {
  [ApiPlayerStatsType.nomad]: 'nomad',
  [ApiPlayerStatsType.samurai]: 'samurai',
  [ApiPlayerStatsType.bloodcrow]: 'bloodcrow',
  [ApiPlayerStatsType.war_realms]: 'war-realms',
  [ApiPlayerStatsType.berimond_kingdom]: 'berimond-kingdom',
};

const EVENT_ART: Partial<Record<ApiEventThresholdSlug, EventArt>> = {
  nomad: { crest: '/assets/nomads.png', banner: '/assets/banner-nomad.png' },
  samurai: { crest: '/assets/samurai.png', banner: '/assets/banner-samurai.png' },
  bloodcrow: { crest: '/assets/bloodcrow.png', banner: '/assets/banner-bloodcrow.png' },
  'war-realms': { crest: '/assets/war_realms.png', banner: '/assets/banner-realm.png' },
  'berimond-kingdom': { crest: '/assets/berimond.png', banner: '/assets/banner-berimond.png' },
};

const RANK_MEDALS: Record<number, string> = {
  1: '/assets/kleague/gold_medal.webp',
  3: '/assets/kleague/silver_medal.webp',
  10: '/assets/kleague/bronze_medal.webp',
};

const THRESHOLD_EVENTS: ThresholdEvent[] = KINGDOM_EVENTS.flatMap((event) => {
  const slug = THRESHOLD_SLUG_BY_TABLE[event.table];
  if (!slug) return [];
  const art = EVENT_ART[slug];
  return [{ slug, label: event.label, icon: event.icon, crest: art?.crest ?? event.icon, banner: art?.banner ?? null }];
});

const OFFICIAL_CALENDAR_URLS = {
  ep: 'https://communityhub.goodgamestudios.com/newshubempire?utm_source=ggetracker',
  e4k: 'https://communityhub.goodgamestudios.com/newshube4k/?utm_source=ggetracker',
};

const DEFAULT_RANK = 100;
const THRESHOLDS_LIFETIME_MS = 10 * 60_000;
const ON_PACE_TOLERANCE = 0.03;
const COLORS = { band: '#5b7186', median: '#a9b7c4', last: '#e2b45a', current: '#26c6da' };

@Component({
  selector: 'app-event-thresholds',
  standalone: true,
  imports: [
    PunctuationPipe,
    DatePipe,
    DecimalPipe,
    TranslatePipe,
    ChartsWrapperComponent,
    LayeredSceneComponent,
    GuideVideosComponent,
  ],
  templateUrl: './event-thresholds.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './event-thresholds.component.css',
})
export class EventThresholdsComponent extends GenericComponent implements OnInit {
  public readonly events = THRESHOLD_EVENTS;
  public selectedEvent: ApiEventThresholdSlug = THRESHOLD_EVENTS[0].slug;
  public data: ApiEventThresholdsResponse | null = null;
  public liveEvents = new Set<ApiEventThresholdSlug>();
  public rankIndex = 0;
  public ladder: LadderRow[] = [];
  public editions: EditionRow[] = [];
  public trend: PaceTrend | null = null;
  public chart: ApexOptions | null = null;
  public showAllRanks = false;
  public isEventChosen = false;
  private loadToken = 0;
  private readonly thresholds = new ResponseMemory<ApiEventThresholdsResponse>(
    THRESHOLDS_LIFETIME_MS,
    THRESHOLD_EVENTS.length,
  );

  @ViewChild('detail') private readonly detail?: ElementRef<HTMLElement>;
  private compactFormatter = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
  private readonly serverService = inject(ServerService);

  public get officialCalendarUrl(): string {
    return this.serverService.isE4kServer() ? OFFICIAL_CALENDAR_URLS.e4k : OFFICIAL_CALENDAR_URLS.ep;
  }

  public get selectedEventInfo(): ThresholdEvent {
    return this.events.find((event) => event.slug === this.selectedEvent) ?? this.events[0];
  }

  public medalOf(rank: number): string | null {
    return RANK_MEDALS[rank] ?? null;
  }

  public get selectedRank(): number {
    return this.data?.ranks[this.rankIndex] ?? DEFAULT_RANK;
  }

  public get selectedRow(): LadderRow | undefined {
    return this.ladder.find((row) => row.index === this.rankIndex);
  }

  public get lastEdition(): EditionRow | undefined {
    return this.editions[0];
  }

  public get typicalDurationHours(): number | null {
    const durations = this.completedPace().map((occurrence) => occurrence.points.at(-1)!.hour);
    return durations.length > 0 ? this.median(durations) : null;
  }

  public get liveProgress(): number | null {
    const duration = this.typicalDurationHours;
    if (!this.data?.current || !duration) return null;
    return Math.min(100, Math.round((this.data.current.hour / duration) * 100));
  }

  public ngOnInit(): void {
    this.compactFormatter = new Intl.NumberFormat(this.langageService.getCurrentLang() || 'en', {
      notation: 'compact',
      maximumFractionDigits: 1,
    });
    const parameters = this.route.snapshot.queryParamMap;
    const event = parameters.get('event');
    const rank = Number(parameters.get('rank')) || DEFAULT_RANK;
    const requested = this.events.find((candidate) => candidate.slug === event);
    if (!requested) {
      void this.openLiveEvent(rank);
      return;
    }
    this.selectedEvent = requested.slug;
    this.isEventChosen = true;
    void this.load(rank);
  }

  public selectEvent(slug: ApiEventThresholdSlug): void {
    if (this.isEventChosen && slug === this.selectedEvent) return;
    this.isEventChosen = true;
    this.selectedEvent = slug;
    this.showAllRanks = false;
    void this.load(this.selectedRank);
  }

  public selectRank(index: number): void {
    this.rankIndex = index;
    this.refreshRankViews();
    this.syncUrl();
    this.revealDetail();
  }

  public compact(value: number | null | undefined): string {
    return value ? this.compactFormatter.format(value) : '-';
  }

  public full(value: number | null | undefined): string {
    return value ? formatThousands(value) : '';
  }

  public deltaToMedian(value: number): string {
    const median = this.data?.typical?.median[this.rankIndex];
    if (!median) return '';
    const delta = Math.round((value / median - 1) * 100);
    if (delta === 0) return '';
    return `${delta > 0 ? '+' : ''}${delta}%`;
  }

  private async load(preferredRank: number): Promise<void> {
    const token = ++this.loadToken;
    this.isInLoading = true;
    this.syncUrl(preferredRank);
    const data = await this.readThresholds(this.selectedEvent);
    if (token !== this.loadToken) return;
    this.isInLoading = false;
    if (!data) {
      this.data = null;
      this.ladder = [];
      this.editions = [];
      this.chart = null;
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000);
      return;
    }
    this.liveEvents = new Set(data.live_events ?? (data.running ? [data.event] : []));
    this.data = data;
    this.ladder = this.buildLadder(this.data);
    const preferred =
      this.ladder.find((row) => row.rank === preferredRank) ?? this.ladder.find((row) => row.rank === DEFAULT_RANK);
    this.rankIndex = (preferred ?? this.ladder.at(-1))?.index ?? 0;
    this.refreshRankViews();
    this.syncUrl();
  }

  private async openLiveEvent(preferredRank: number): Promise<void> {
    this.isInLoading = true;
    const response = await this.apiRestService.getLiveEvents();
    if (this.isEventChosen) return;
    const liveEvents = new Set(response.success ? response.data.live_events : []);
    this.liveEvents = liveEvents;
    this.selectedEvent = this.events.find((event) => liveEvents.has(event.slug))?.slug ?? this.selectedEvent;
    this.isEventChosen = true;
    await this.load(preferredRank);
  }

  private async readThresholds(event: ApiEventThresholdSlug): Promise<ApiEventThresholdsResponse | null> {
    const remembered = this.thresholds.get(event);
    if (remembered) return remembered;
    const response = await this.apiRestService.getEventThresholds(event);
    if (!response.success) return null;
    this.thresholds.set(event, response.data);
    return response.data;
  }

  private refreshRankViews(): void {
    this.editions = this.buildEditions();
    this.trend = this.buildTrend();
    this.chart = this.buildChart();
  }

  private revealDetail(): void {
    const element = this.detail?.nativeElement;
    if (!element || element.getBoundingClientRect().top < window.innerHeight * 0.6) return;
    element.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  private syncUrl(rank = this.selectedRank): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { event: this.selectedEvent, rank },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private buildLadder(data: ApiEventThresholdsResponse): LadderRow[] {
    const range = data.current ? data.current.projected : data.typical;
    return data.ranks
      .map((rank, index) => {
        const current = data.current ? data.current.thresholds[index] || null : null;
        const target = range?.median[index] || null;
        return {
          index,
          rank,
          current,
          target,
          low: range?.low[index] || null,
          high: range?.high[index] || null,
          progress: current && target ? Math.min(100, Math.round((current / target) * 100)) : null,
        };
      })
      .filter((row) => row.current || row.target);
  }

  private buildEditions(): EditionRow[] {
    const occurrences = this.data?.occurrences ?? [];
    const values = occurrences.map((occurrence) => occurrence.thresholds[this.rankIndex] ?? 0);
    const max = Math.max(1, ...values);
    return occurrences.map((occurrence, index) => ({
      startedAt: occurrence.started_at,
      participants: occurrence.participants,
      value: values[index],
      share: Math.round((values[index] / max) * 100),
    }));
  }

  private buildTrend(): PaceTrend | null {
    const current = this.data?.current;
    const value = current?.thresholds[this.rankIndex];
    if (!current || !value) return null;
    const usual = this.median(this.pastCurves().flatMap((curve) => curve[current.hour] ?? []));
    if (!usual) return null;
    const ratio = value / usual - 1;
    const percent = Math.round(Math.abs(ratio) * 100);
    if (Math.abs(ratio) < ON_PACE_TOLERANCE) return { key: 'event-thresholds-on-pace', percent };
    return { key: ratio > 0 ? 'event-thresholds-ahead' : 'event-thresholds-behind', percent };
  }

  private completedPace(): ApiEventThresholdsResponse['pace'] {
    return (this.data?.pace ?? []).filter((occurrence) => !occurrence.running && occurrence.points.length > 0);
  }

  private pastCurves(): HourlyCurve[] {
    const completed = this.completedPace();
    const lastHour = Math.max(0, ...completed.map((occurrence) => occurrence.points.at(-1)!.hour));
    return completed.map(({ points }) => {
      const curve: HourlyCurve = [];
      let next = 0;
      let value: number | null = null;
      for (let hour = 0; hour <= lastHour; hour++) {
        while (next < points.length && points[next].hour <= hour) value = points[next++].thresholds[this.rankIndex];
        curve.push(value);
      }
      return curve;
    });
  }

  private buildChart(): ApexOptions | null {
    if (!this.data || this.data.pace.length === 0) return null;
    const curves = this.pastCurves();
    const hours = curves[0]?.map((_, hour) => hour) ?? [];
    const valuesAt = (hour: number): number[] => curves.flatMap((curve) => curve[hour] ?? []);
    const lastCompleted = this.completedPace().at(-1);
    const running = this.data.pace.find((occurrence) => occurrence.running);
    const lines: ChartLine[] = [];
    if (curves.length > 1) {
      lines.push(
        {
          series: {
            type: 'rangeArea',
            name: this.translateService.instant('Écart des éditions passées'),
            data: hours.map((hour) => {
              const values = valuesAt(hour);
              return { x: hour, y: values.length > 0 ? [Math.min(...values), Math.max(...values)] : null };
            }),
          },
          color: COLORS.band,
          width: 0,
          dash: 0,
          opacity: 0.28,
        },
        {
          series: {
            type: 'line',
            name: this.translateService.instant('Médiane'),
            data: hours.map((hour) => ({ x: hour, y: this.median(valuesAt(hour)) })),
          },
          color: COLORS.median,
          width: 2,
          dash: 5,
          opacity: 1,
        },
      );
    }
    if (lastCompleted) lines.push(this.paceLine('Dernière édition', lastCompleted.points, COLORS.last, 2));
    if (running) lines.push(this.paceLine('En cours', running.points, COLORS.current, 3.5));

    const hourLabel = this.translateService.instant('Heure');
    return {
      series: lines.map((line) => line.series),
      colors: lines.map((line) => line.color),
      chart: {
        type: 'rangeArea',
        height: 320,
        background: 'transparent',
        foreColor: '#c8d0c8',
        fontFamily: 'inherit',
        animations: { enabled: false },
        toolbar: { show: false },
        zoom: { enabled: false },
      },
      stroke: { width: lines.map((line) => line.width), dashArray: lines.map((line) => line.dash), curve: 'smooth' },
      markers: { size: 0, hover: { size: 4 } },
      dataLabels: { enabled: false },
      grid: { borderColor: 'rgba(255,255,255,0.07)', strokeDashArray: 3, padding: { right: 16 } },
      legend: {
        show: true,
        position: 'top',
        horizontalAlign: 'left',
        fontSize: '12.5px',
        fontWeight: 500,
        labels: { colors: 'rgba(255, 255, 255, 0.72)' },
        itemMargin: { horizontal: 8, vertical: 2 },
        markers: { size: 12, strokeWidth: 0, customHTML: this.legendKeys(lines) },
      },
      xaxis: {
        type: 'numeric',
        tickAmount: 8,
        labels: { formatter: (value: string) => `${Math.round(Number(value))}h` },
        tooltip: { enabled: false },
      },
      yaxis: { labels: { formatter: (value: number) => this.compact(value) } },
      tooltip: {
        theme: 'dark',
        shared: true,
        intersect: false,
        x: { formatter: (value: number) => `${hourLabel} ${value}` },
        y: { formatter: (value: number) => this.full(value) },
      },
      fill: { type: 'solid', opacity: lines.map((line) => line.opacity) },
      title: { text: '' },
      plotOptions: {},
    };
  }

  private legendKeys(lines: ChartLine[]): ApexMarkerHtml {
    const keys = lines.map((line) => (): string => this.legendKey(line));
    return keys as unknown as ApexMarkerHtml;
  }

  private legendKey({ color, width, dash, opacity }: ChartLine): string {
    const shape =
      width === 0
        ? `<rect y="7" width="18" height="10" rx="2" fill="${color}" fill-opacity="${opacity * 2}"/>`
        : `<path d="M1 12H17" stroke="${color}" stroke-width="${width}" stroke-dasharray="${dash > 0 ? '4 2' : 'none'}"/>`;
    return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">${shape}</svg>`;
  }

  private paceLine(
    label: string,
    points: ApiEventThresholdsResponse['pace'][number]['points'],
    color: string,
    width: number,
  ): ChartLine {
    const data = points.map((point) => ({ x: point.hour, y: point.thresholds[this.rankIndex] }));
    return {
      series: { type: 'line', name: this.translateService.instant(label), data },
      color,
      width,
      dash: 0,
      opacity: 1,
    };
  }

  private median(values: number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }
}
