import { DatePipe, PercentPipe, formatDate } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { LucideDynamicIcon } from '@lucide/angular';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';

import { LucideDownload, LucideSearch } from '@ggetracker-components/icon/lucide-icons';
import { TableComponent } from '@ggetracker-components/table/table.component';
import { TimeAgoComponent } from '@ggetracker-components/time-ago/time-ago.component';
import {
  ApiAllianceActivity,
  ApiAllianceActivityEdition,
  ApiRealtimeEventSlug,
} from '@ggetracker-interfaces/empire-ranking';
import { FormatNumberPipe } from '@ggetracker-pipes/format-number.pipe';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { LanguageService } from '@ggetracker-services/language.service';
import {
  ActivitySignal,
  MISSED_EDITIONS,
  MemberMark,
  MemberRow,
  SortKey,
  averageParticipation,
  marksOf,
  sortRows,
  toCsv,
  toRows,
} from './member-activity';

interface ActivityEvent {
  slug: ApiRealtimeEventSlug;
  label: string;
  icon: string;
}

interface SignalCard {
  key: ActivitySignal;
  label: string;
  icon: string;
  hint: string;
  count: number;
}

type TableHeader = [string, string, string?, boolean?];

const PAGE_SIZE = 25;

const BASE_HEADERS: TableHeader[] = [
  ['name', 'Joueur', '/assets/icon_name.png'],
  ['level', 'Niveau', '/assets/lvl.png'],
  ['might', 'Puissance', '/assets/pp1.png'],
  ['gain', 'Gain sur 7 jours', '/assets/icon_points.png'],
  ['loot', 'Pillage de la semaine', '/assets/loot.png'],
  ['last', 'Dernier gain', '/assets/date.png'],
];

const EVENTS: ActivityEvent[] = [
  { slug: 'nomad', label: 'Nomades', icon: '/assets/event-logo-id-46.png' },
  { slug: 'samurai', label: 'Samouraïs', icon: '/assets/event-logo-id-51.png' },
  { slug: 'bloodcrow', label: 'Corbeaux de sang', icon: '/assets/event-logo-id-58.png' },
  { slug: 'war-realms', label: 'Guerre des royaumes', icon: '/assets/event-logo-id-44.png' },
  { slug: 'berimond-kingdom', label: 'Royaume de Berimond', icon: '/assets/event-logo-id-30.png' },
];

const MARK_LABELS: Record<MemberMark['state'], string> = {
  played: 'A joué',
  missed: 'Aucun score enregistré',
  pending: 'En cours',
  absent: 'Pas encore membre',
};

@Component({
  selector: 'app-alliance-member-activity',
  standalone: true,
  imports: [
    DatePipe,
    PercentPipe,
    FormsModule,
    RouterLink,
    TranslatePipe,
    LucideDynamicIcon,
    FormatNumberPipe,
    TableComponent,
    TimeAgoComponent,
  ],
  templateUrl: './alliance-member-activity.component.html',
  styleUrl: './alliance-member-activity.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AllianceMemberActivityComponent {
  public readonly allianceId = input.required<string | number>();
  public readonly allianceName = input('');

  public readonly Download = LucideDownload;
  public readonly Search = LucideSearch;
  public readonly pageSize = PAGE_SIZE;
  public readonly skeletonRows = Array.from({ length: 8 });

  public readonly state = signal<'loading' | 'loaded' | 'error'>('loading');
  public readonly activity = signal<ApiAllianceActivity | null>(null);
  public readonly event = signal<ApiRealtimeEventSlug | null>(null);
  public readonly signalFilter = signal<ActivitySignal | null>(null);
  public readonly query = signal('');
  public readonly page = signal(1);
  public readonly sortKey = signal<SortKey>('might');
  public readonly descending = signal(true);
  public readonly hovered = signal<ApiAllianceActivityEdition | null>(null);

  public readonly rows = computed(() => {
    const activity = this.activity();
    return activity ? toRows(activity) : [];
  });
  public readonly events = computed(() =>
    EVENTS.filter((event) => this.activity()?.editions.some((edition) => edition.event === event.slug)),
  );
  public readonly trend = computed(() =>
    (this.activity()?.editions ?? [])
      .filter((edition) => edition.eligible > 0 && (this.event() === null || edition.event === this.event()))
      .reverse(),
  );
  public readonly headers = computed((): TableHeader[] => {
    const event = this.event();
    if (event === null) {
      return [
        ...BASE_HEADERS,
        ['participation', 'Participation', '/assets/member-list-activity.png'],
        ...this.events().map(({ slug, label, icon }): TableHeader => [slug, label, icon, true]),
      ];
    }
    const icon = EVENTS.find(({ slug }) => slug === event)?.icon;
    const editions = (this.activity()?.editions ?? [])
      .map((edition, index) => ({ edition, index }))
      .filter(({ edition }) => edition.event === event)
      .reverse();
    return [
      ...BASE_HEADERS,
      ...editions.map(({ edition, index }): TableHeader => [`edition-${index}`, this.day(edition.started_at), icon]),
    ];
  });
  public readonly visibleRows = computed(() => {
    const filter = this.signalFilter();
    const query = this.query().trim().toLowerCase();
    const rows = this.rows().filter(
      (row) => (filter === null || row.signals.has(filter)) && row.member.player_name.toLowerCase().includes(query),
    );
    return sortRows(rows, this.sortKey(), this.descending());
  });
  public readonly pageCount = computed(() => Math.max(1, Math.ceil(this.visibleRows().length / PAGE_SIZE)));
  public readonly pageRows = computed(() =>
    this.visibleRows().slice((this.page() - 1) * PAGE_SIZE, this.page() * PAGE_SIZE),
  );
  public readonly cards = computed(() => this.buildCards());

  private readonly api = inject(ApiRestService);
  private readonly translate = inject(TranslateService);
  private readonly language = inject(LanguageService);
  private requestToken = 0;

  constructor() {
    effect(() => {
      void this.load(this.allianceId());
    });
  }

  public retry(): void {
    void this.load(this.allianceId());
  }

  public selectEvent(event: ApiRealtimeEventSlug | null): void {
    this.event.set(event);
    this.hovered.set(null);
    if (this.sortKey().startsWith('edition-')) this.sortBy('might');
  }

  public toggleSignal(signal: ActivitySignal): void {
    this.signalFilter.update((current) => (current === signal ? null : signal));
    this.page.set(1);
  }

  public clearFilters(): void {
    this.signalFilter.set(null);
    this.search('');
  }

  public search(query: string): void {
    this.query.set(query);
    this.page.set(1);
  }

  public sortBy(key: string): void {
    this.descending.set(this.sortKey() === key ? !this.descending() : key !== 'name');
    this.sortKey.set(key as SortKey);
    this.page.set(1);
  }

  public marks(row: MemberRow, event: ApiRealtimeEventSlug): MemberMark[] {
    return marksOf(row, event);
  }

  public marksSummary(row: MemberRow, event: ActivityEvent): string {
    const marks = this.marks(row, event.slug).filter((mark) => mark.state !== 'absent');
    const played = marks.filter((mark) => mark.state === 'played').length;
    return `${this.translate.instant(event.label)} ${played}/${marks.length}`;
  }

  public markTitle(mark: MemberMark): string {
    const detail = mark.score === null ? this.translate.instant(MARK_LABELS[mark.state]) : this.count(mark.score);
    return `${this.editionLabel(mark.edition)} · ${detail}`;
  }

  public editionLabel(edition: ApiAllianceActivityEdition): string {
    const event = EVENTS.find(({ slug }) => slug === edition.event);
    return `${this.translate.instant(event?.label ?? '')} · ${this.day(edition.started_at)}`;
  }

  public eventIcon(edition: ApiAllianceActivityEdition): string {
    return EVENTS.find(({ slug }) => slug === edition.event)?.icon ?? '';
  }

  public rate(edition: ApiAllianceActivityEdition): number {
    return edition.eligible === 0 ? 0 : edition.played / edition.eligible;
  }

  public lootBars(row: MemberRow): { height: number; title: string }[] {
    const weeks = this.activity()?.weeks ?? [];
    const best = Math.max(1, ...row.member.loot);
    return row.member.loot
      .map((loot, index) => ({
        height: loot === 0 ? 0 : Math.max(8, (loot / best) * 100),
        title: `${this.day(weeks[index].started_at)} · ${this.count(loot)}`,
      }))
      .reverse();
  }

  public exportCsv(): void {
    const activity = this.activity();
    if (!activity) return;
    const labels = [
      'Joueur',
      'Niveau',
      'Niveau légendaire',
      'Puissance actuelle',
      'Puissance gagnée (7 jours)',
      'Puissance gagnée (30 jours)',
      'Dernier gain',
      'Membre depuis',
      'Participation',
    ].map((key) => this.translate.instant(key) as string);
    const loot = this.translate.instant('Pillage') as string;
    const headers = [
      ...labels,
      ...activity.weeks.map((week) => `${loot} · ${this.day(week.started_at)}`),
      ...activity.editions.map((edition) => this.editionLabel(edition)),
    ];
    const rows = this.visibleRows().map(({ member, participation }) => [
      member.player_name,
      member.level,
      member.legendary_level,
      member.might_current,
      member.might_gain_7d,
      member.might_gain_30d,
      member.last_gain_at,
      member.member_since,
      participation === null ? null : `${Math.round(participation * 100)}%`,
      ...member.loot,
      ...member.scores,
    ]);
    this.download(toCsv(headers, rows), `${this.allianceName() || activity.alliance_name}.csv`);
  }

  private async load(allianceId: string | number): Promise<void> {
    const token = ++this.requestToken;
    this.state.set('loading');
    this.page.set(1);
    const response = await this.api.getAllianceActivity(allianceId);
    if (token !== this.requestToken) return;
    this.activity.set(response.success ? response.data : null);
    this.state.set(response.success ? 'loaded' : 'error');
  }

  private buildCards(): SignalCard[] {
    const rows = this.rows();
    const count = (signal: ActivitySignal): number => rows.filter((row) => row.signals.has(signal)).length;
    return [
      {
        key: 'quiet',
        label: 'Sans progression',
        icon: '/assets/compass.png',
        hint: this.translate.instant('alliance-activity-quiet-hint'),
        count: count('quiet'),
      },
      {
        key: 'missed',
        label: 'Absents des événements',
        icon: '/assets/date.png',
        hint: this.translate.instant('alliance-activity-missed-hint', { count: MISSED_EDITIONS }),
        count: count('missed'),
      },
      {
        key: 'newcomer',
        label: 'Nouveaux membres',
        icon: '/assets/icon_friends.png',
        hint: this.newcomerHint(rows),
        count: count('newcomer'),
      },
      {
        key: 'climber',
        label: 'Meilleures progressions',
        icon: '/assets/pp1.png',
        hint: this.translate.instant('alliance-activity-climber-hint'),
        count: count('climber'),
      },
    ];
  }

  private newcomerHint(rows: MemberRow[]): string {
    const newcomers = averageParticipation(rows.filter((row) => row.signals.has('newcomer')));
    const others = averageParticipation(rows.filter((row) => !row.signals.has('newcomer')));
    if (newcomers === null || others === null) return this.translate.instant('alliance-activity-new-hint');
    return this.translate.instant('alliance-activity-new-compared', {
      rate: Math.round(newcomers * 100),
      others: Math.round(others * 100),
    });
  }

  private day(at: string): string {
    return formatDate(at, 'dd/MM', 'en-GB');
  }

  private count(value: number): string {
    return value.toLocaleString(this.language.currentLang);
  }

  private download(content: string, fileName: string): void {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  }
}
