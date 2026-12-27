import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TimeAgoComponent } from '@ggetracker-components/time-ago/time-ago.component';
import { ApiWoaEventReference, WoaEventList } from '@ggetracker-interfaces/empire-ranking';
import { EventCardComponent } from '@ggetracker-pages/events/event-card/event-card.component';
import { FormatNumberPipe } from '@ggetracker-pipes/format-number.pipe';
import { LanguageService } from '@ggetracker-services/language.service';
import { UtilitiesService } from '@ggetracker-services/utilities.service';
import { TranslatePipe } from '@ngx-translate/core';
import { bestScore, scorePercent, woaAttendance } from './woa-attendance';

type WoaSort = 'date' | 'score' | 'rank';

interface WoaMonth {
  label: string | null;
  events: WoaEventList[];
}

const EVENTS_PER_STEP = 20;
const PHONE_WHEELS = 30;
const PHONE_QUERY = '(max-width: 576px)';
const PLAYERS_PER_PAGE = 15;

function newestFirst(a: WoaEventList, b: WoaEventList): number {
  return b.date.getTime() - a.date.getTime();
}

function highestFirst(a: WoaEventList, b: WoaEventList): number {
  return Number(b.point) - Number(a.point);
}

@Component({
  selector: 'app-woa-history',
  standalone: true,
  imports: [EventCardComponent, FormatNumberPipe, NgTemplateOutlet, RouterLink, TimeAgoComponent, TranslatePipe],
  templateUrl: './woa-history.component.html',
  styleUrl: './woa-history.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WoaHistoryComponent {
  public readonly events = input.required<WoaEventList[]>();
  public readonly recentEvents = input.required<ApiWoaEventReference[]>();
  public readonly failed = input(false);

  public readonly sorts: { key: WoaSort; label: string }[] = [
    { key: 'date', label: 'Plus récents' },
    { key: 'score', label: 'Meilleur score' },
    { key: 'rank', label: 'Meilleur classement' },
  ];
  public readonly sort = signal<WoaSort>('date');
  public readonly visibleCount = signal(EVENTS_PER_STEP);

  public readonly attendance = computed(() => {
    const recentEvents = this.recentEvents();
    return woaAttendance(this.isPhone() ? recentEvents.slice(0, PHONE_WHEELS) : recentEvents, this.events());
  });
  public readonly attendedCount = computed(() => this.attendance().filter((bar) => bar.played).length);
  public readonly selectedIndex = computed(() => {
    const index = this.attendance().findIndex((bar) => bar.id === this.selectedId());
    return index === -1 ? this.attendance().length - 1 : index;
  });
  public readonly selectedBar = computed(() => this.attendance()[this.selectedIndex()]);
  public readonly months = computed(() => this.groupByMonth(this.sortedEvents().slice(0, this.visibleCount())));
  public readonly hasMore = computed(() => this.events().length > this.visibleCount());

  private readonly phoneMedia = globalThis.matchMedia(PHONE_QUERY);
  private readonly isPhone = signal(this.phoneMedia.matches);
  private readonly selectedId = signal<string | null>(null);
  private readonly best = computed(() => bestScore(this.events()));
  private readonly utilities = inject(UtilitiesService);
  private readonly language = inject(LanguageService).getCurrentLang();
  private readonly dayFormat = new Intl.DateTimeFormat(this.language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  private readonly datedDayFormat = new Intl.DateTimeFormat(this.language, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  private readonly timeFormat = new Intl.DateTimeFormat(this.language, { hour: 'numeric', minute: '2-digit' });
  private readonly monthFormat = new Intl.DateTimeFormat(this.language, { month: 'long', year: 'numeric' });

  private readonly sortedEvents = computed(() => {
    const events = [...this.events()];
    switch (this.sort()) {
      case 'score': {
        return events.sort((a, b) => highestFirst(a, b) || newestFirst(a, b));
      }
      case 'rank': {
        return events.sort((a, b) => Number(a.rank) - Number(b.rank) || highestFirst(a, b) || newestFirst(a, b));
      }
      default: {
        return events.sort(newestFirst);
      }
    }
  });

  constructor() {
    const follow = (event: MediaQueryListEvent): void => this.isPhone.set(event.matches);
    this.phoneMedia.addEventListener('change', follow);
    inject(DestroyRef).onDestroy(() => this.phoneMedia.removeEventListener('change', follow));
  }

  public selectAt(event: PointerEvent): void {
    if (event.buttons === 0) return;
    const { left, width } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.selectIndex(Math.floor(((event.clientX - left) / width) * this.attendance().length));
  }

  public selectWithKey(event: KeyboardEvent): void {
    const targets: Record<string, number> = {
      ArrowLeft: this.selectedIndex() - 1,
      ArrowDown: this.selectedIndex() - 1,
      ArrowRight: this.selectedIndex() + 1,
      ArrowUp: this.selectedIndex() + 1,
      Home: 0,
      End: this.attendance().length - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    this.selectIndex(target);
  }

  public scoreWidth(event: WoaEventList): number {
    return scorePercent(event, this.best());
  }

  public selectSort(sort: WoaSort): void {
    this.sort.set(sort);
    this.visibleCount.set(EVENTS_PER_STEP);
  }

  public showMore(): void {
    this.visibleCount.update((count) => count + EVENTS_PER_STEP);
  }

  public days(from: Date, to: Date): string {
    const format = to.getFullYear() === new Date().getFullYear() ? this.dayFormat : this.datedDayFormat;
    return format.formatRange(from, to);
  }

  public hours(from: Date, to: Date): string {
    return `${this.timeFormat.format(from)} – ${this.timeFormat.format(to)}`;
  }

  public day(date: Date): string {
    return this.dayFormat.format(date);
  }

  public wheelPeriod(collectedAt: Date): string {
    const from = this.utilities.calculateWoaEventBeginTime(new Date(collectedAt));
    const to = this.utilities.calculateWoaEventEndTime(new Date(collectedAt));
    return `${this.days(from, to)}, ${this.hours(from, to)}`;
  }

  public rankingPage(event: WoaEventList): Record<string, number> {
    const page = Math.ceil(Number(event.rank) / PLAYERS_PER_PAGE);
    return page > 1 ? { page } : {};
  }

  private selectIndex(index: number): void {
    const bars = this.attendance();
    this.selectedId.set(bars[Math.min(bars.length - 1, Math.max(0, index))].id);
  }

  private groupByMonth(events: WoaEventList[]): WoaMonth[] {
    if (this.sort() !== 'date') return [{ label: null, events }];
    const months = new Map<string, WoaEventList[]>();
    for (const event of events) {
      const label = this.monthFormat.format(event.to);
      months.set(label, [...(months.get(label) ?? []), event]);
    }
    return [...months].map(([label, monthEvents]) => ({ label, events: monthEvents }));
  }
}
