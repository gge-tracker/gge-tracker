import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { TranslatePipe } from '@ngx-translate/core';
import { LucideDynamicIcon } from '@lucide/angular';
import {
  LucideCalendarDays,
  LucideCalendarRange,
  LucideCheck,
  LucideChevronDown,
  LucideChevronLeft,
  LucideChevronRight,
  LucideClock,
} from '@ggetracker-components/icon/lucide-icons';

export type PeriodPrecision = 'range' | 'day' | 'hour';

export interface PeriodOption {
  value: string;
  start: string;
  end?: string;
  live?: boolean;
  caption?: string;
}

interface PeriodGroup {
  key: string;
  anchor: string;
  options: PeriodEntry[];
}

interface PeriodEntry extends PeriodOption {
  index: number;
}

const GRID_COLUMNS = 4;
const STICKY_HEADER_PX = 30;
const PANEL_GAP_PX = 6;
const VIEWPORT_MARGIN_PX = 8;

let nextPickerId = 0;

const localDayKey = (date: Date): string => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

const timeOf = (option: PeriodOption): number => Date.parse(option.start) || 0;

const newestFirst = (a: PeriodOption, b: PeriodOption): number => timeOf(b) - timeOf(a);

function groupKey(option: PeriodOption, precision: PeriodPrecision): string {
  const date = new Date(option.start);
  return precision === 'hour' ? localDayKey(date) : String(date.getFullYear());
}

function groupOptions(options: PeriodOption[], precision: PeriodPrecision): PeriodGroup[] {
  const groups: PeriodGroup[] = [];
  for (const option of [...options].sort(newestFirst)) {
    const key = groupKey(option, precision);
    let group = groups.at(-1);
    if (group?.key !== key) {
      group = { key, anchor: option.start, options: [] };
      groups.push(group);
    }
    group.options.push({ ...option, index: 0 });
  }
  if (precision === 'hour') for (const group of groups) group.options.reverse();
  let index = 0;
  for (const group of groups) for (const option of group.options) option.index = index++;
  return groups;
}

@Component({
  selector: 'app-period-picker',
  standalone: true,
  imports: [DatePipe, TranslatePipe, LucideDynamicIcon],
  templateUrl: './period-picker.component.html',
  styleUrl: './period-picker.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PeriodPickerComponent {
  public readonly Check = LucideCheck;
  public readonly ChevronDown = LucideChevronDown;
  public readonly ChevronLeft = LucideChevronLeft;
  public readonly ChevronRight = LucideChevronRight;

  public readonly options = input.required<PeriodOption[]>();
  public readonly value = input.required<string | null | undefined>();
  public readonly label = input.required<string>();
  public readonly precision = input<PeriodPrecision>('range');
  public readonly stepper = input(false);
  public readonly disabled = input(false);
  public readonly valueChange = output<string>();

  public readonly id = `period-picker-${nextPickerId++}`;
  public readonly isOpen = signal(false);
  public readonly activeIndex = signal(0);

  public readonly groups = computed(() => groupOptions(this.options(), this.precision()));
  public readonly entries = computed(() => this.groups().flatMap((group) => group.options));
  public readonly current = computed(() => this.entries().find((entry) => entry.value === this.value()) ?? null);
  public readonly icon = computed(
    () => ({ range: LucideCalendarRange, day: LucideCalendarDays, hour: LucideClock })[this.precision()],
  );

  public readonly chronological = computed(() => [...this.options()].sort(newestFirst).reverse());
  public readonly older = computed(() => this.chronological()[this.chronologicalIndex() - 1] ?? null);
  public readonly newer = computed(() => {
    const index = this.chronologicalIndex();
    return index < 0 ? null : (this.chronological()[index + 1] ?? null);
  });

  public readonly activeOptionId = computed(() => (this.isOpen() ? `${this.id}-option-${this.activeIndex()}` : null));

  private readonly chronologicalIndex = computed(() =>
    this.chronological().findIndex((option) => option.value === this.value()),
  );
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly followAnchor = this.onAnchorMoved.bind(this);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopFollowingAnchor());
  }

  @HostListener('document:pointerdown', ['$event'])
  public onDocumentPointerDown(event: PointerEvent): void {
    if (this.isOpen() && !this.host.nativeElement.contains(event.target as Node)) this.close();
  }

  public isToday(date: string): boolean {
    return localDayKey(new Date(date)) === localDayKey(new Date());
  }

  public isCurrentYear(date: string): boolean {
    return new Date(date).getFullYear() === new Date().getFullYear();
  }

  public toggle(): void {
    if (this.disabled()) return;
    if (this.isOpen()) this.close();
    else this.open();
  }

  public open(): void {
    this.activeIndex.set(this.current()?.index ?? 0);
    this.isOpen.set(true);
    setTimeout(() => {
      this.place();
      this.revealActive(true);
    });
    globalThis.addEventListener('scroll', this.followAnchor, true);
    globalThis.addEventListener('resize', this.followAnchor);
  }

  public close(): void {
    this.isOpen.set(false);
    this.stopFollowingAnchor();
  }

  public pick(value: string): void {
    this.close();
    this.trigger()?.nativeElement.focus();
    if (value !== this.value()) this.valueChange.emit(value);
  }

  public step(option: PeriodOption | null): void {
    if (option && !this.disabled()) this.valueChange.emit(option.value);
  }

  public onKeydown(event: KeyboardEvent): void {
    const vertical = this.precision() === 'hour' ? GRID_COLUMNS : 1;
    const moves: Record<string, number> = {
      ArrowDown: vertical,
      ArrowUp: -vertical,
      ArrowRight: this.precision() === 'hour' ? 1 : 0,
      ArrowLeft: this.precision() === 'hour' ? -1 : 0,
    };
    if (event.key in moves && moves[event.key] !== 0) {
      event.preventDefault();
      if (this.isOpen()) this.moveTo(this.activeIndex() + moves[event.key]);
      else this.open();
      return;
    }
    if (!this.isOpen()) return;
    switch (event.key) {
      case 'Home':
      case 'End': {
        event.preventDefault();
        this.moveTo(event.key === 'Home' ? 0 : this.entries().length - 1);
        return;
      }
      case 'Enter':
      case ' ': {
        event.preventDefault();
        const entry = this.entries()[this.activeIndex()];
        if (entry) this.pick(entry.value);
        return;
      }
      case 'Escape': {
        event.preventDefault();
        this.close();
        this.trigger()?.nativeElement.focus();
        return;
      }
      case 'Tab': {
        this.close();
      }
    }
  }

  // The panel lives in the top layer, so no card's stacking context or overflow can cover or clip it.
  private place(): void {
    const panel = this.list()?.nativeElement;
    const anchor = this.trigger()?.nativeElement;
    if (!panel || !anchor) return;
    if (!panel.matches(':popover-open')) panel.showPopover();
    const box = anchor.getBoundingClientRect();
    panel.style.setProperty('--pp-anchor-width', `${box.width}px`);
    const spaceBelow = innerHeight - box.bottom - PANEL_GAP_PX - VIEWPORT_MARGIN_PX;
    const spaceAbove = box.top - PANEL_GAP_PX - VIEWPORT_MARGIN_PX;
    const opensAbove = panel.offsetHeight > spaceBelow && spaceAbove > spaceBelow;
    const top = opensAbove ? box.top - PANEL_GAP_PX - panel.offsetHeight : box.bottom + PANEL_GAP_PX;
    const left = Math.min(box.left, innerWidth - panel.offsetWidth - VIEWPORT_MARGIN_PX);
    panel.style.top = `${Math.max(VIEWPORT_MARGIN_PX, top)}px`;
    panel.style.left = `${Math.max(VIEWPORT_MARGIN_PX, left)}px`;
  }

  private onAnchorMoved(event: Event): void {
    const insidePanel = event.target instanceof Node && this.list()?.nativeElement.contains(event.target);
    if (!insidePanel) this.place();
  }

  private stopFollowingAnchor(): void {
    globalThis.removeEventListener('scroll', this.followAnchor, true);
    globalThis.removeEventListener('resize', this.followAnchor);
  }

  private moveTo(index: number): void {
    const last = this.entries().length - 1;
    this.activeIndex.set(Math.min(Math.max(index, 0), last));
    this.revealActive(false);
  }

  // Scrolls the list only: scrollIntoView would also scroll the page behind the panel.
  private revealActive(centred: boolean): void {
    const list = this.list()?.nativeElement;
    const option = list?.querySelector<HTMLElement>(`#${this.id}-option-${this.activeIndex()}`);
    if (!list || !option) return;
    const top = option.offsetTop - STICKY_HEADER_PX;
    const bottom = option.offsetTop + option.offsetHeight;
    if (centred) list.scrollTop = option.offsetTop - (list.clientHeight - option.offsetHeight) / 2;
    else if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }
}
