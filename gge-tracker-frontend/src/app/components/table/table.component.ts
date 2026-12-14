import { NgClass, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { LucideDynamicIcon } from '@lucide/angular';
import { LucideChevronsDown, LucideChevronsUp, LucideChevronsUpDown } from '@ggetracker-components/icon/lucide-icons';

const HEADER_ICON_SIZES: Record<string, { width: number; height: number }> = {
  '/assets/glory.png': { width: 37, height: 49 },
  '/assets/honor.png': { width: 26, height: 35 },
  '/assets/loot.png': { width: 36, height: 41 },
  '/assets/lvl.png': { width: 40, height: 38 },
  '/assets/member-list-activity.png': { width: 40, height: 39 },
  '/assets/member-list.png': { width: 40, height: 39 },
  '/assets/min-alliance.png': { width: 60, height: 41 },
  '/assets/pp1.png': { width: 46, height: 44 },
  '/assets/aquamarine_15.webp': { width: 39, height: 35 },
  '/assets/aquamarine_16.webp': { width: 156, height: 135 },
  '/assets/aquamarine_17.webp': { width: 110, height: 101 },
  '/assets/aquamarine_18.webp': { width: 41, height: 34 },
  '/assets/aquamarine_19.webp': { width: 40, height: 25 },
  '/assets/aquamarine_20.webp': { width: 39, height: 39 },
  '/assets/aquamarine_100.webp': { width: 40, height: 40 },
};

const DIM_DELAY_MS = 150;
const DIMMED_OPACITY = 0.45;
const UNDIMMED_SWAP_OPACITY = 0.7;
const SWAP_DURATION_MS = 180;
const SWAP_SHIFT_PX = 8;
const SWAP_EASING = 'cubic-bezier(0.2, 0.9, 0.2, 1)';

@Component({
  selector: 'app-table',
  imports: [NgTemplateOutlet, NgClass, TranslatePipe, LucideDynamicIcon],
  standalone: true,
  templateUrl: './table.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './table.component.css',
})
export class TableComponent {
  public sort = input.required<string>();
  public reverse = input.required<boolean>();
  public page = input.required<number>();
  public search = input.required<string>();
  public maxPage = input.required<number>();
  public isInLoading = input.required<boolean>();
  public isPaginationHidden = input<boolean>();
  public headers = input.required<[string, string, string?, boolean?][]>();
  public iconCaptions = input<boolean>(false);
  public columnWidths = input<(string | null)[]>([]);
  public sortOutput = output<string>();
  public previousPage = output<void>();
  public nextPage = output<void>();
  public navigateToPage = output<number>();
  public readonly ChevronsUpDown = LucideChevronsUpDown;
  public readonly ChevronsUp = LucideChevronsUp;
  public readonly ChevronsDown = LucideChevronsDown;
  public readonly dimmed = signal(false);
  public readonly settled = signal(false);

  private readonly body = viewChild<ElementRef<HTMLTableSectionElement>>('body');
  private readonly injector = inject(Injector);
  private hasLoaded = false;
  private displayedPage = 0;
  private dimTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    effect(() => {
      const loading = this.isInLoading();
      untracked(() => (loading ? this.startLoading() : this.finishLoading()));
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.dimTimer));
  }

  public headerIconSize(source: string): { width: number; height: number } | undefined {
    return HEADER_ICON_SIZES[source];
  }

  public mobileSortHeaders(): [string, string, string?, boolean?][] {
    if (!this.sort()) return [];
    const sortable = this.headers().filter((header) => header[0] && header[1] && !header[3]);
    return sortable.length > 1 ? sortable : [];
  }

  public sortAlliances(sort: string): void {
    this.sortOutput.emit(sort);
  }

  public visiblePages(): number[] {
    const maxPage = this.maxPage();
    const page = this.page();
    if (!maxPage) return [];
    let pageCutLow = Math.max(1, page - 1);
    let pageCutHigh = Math.min(maxPage, page + 1);
    if (page === 1) pageCutHigh += 2;
    if (page === 2) pageCutHigh += 1;
    if (page === maxPage) pageCutLow -= 2;
    if (page === maxPage) pageCutLow -= 1;
    return Array.from({ length: pageCutHigh - pageCutLow + 1 }, (_, index) => pageCutLow + index);
  }

  public allPages(): number[] {
    return Array.from({ length: this.maxPage() || 1 }, (_, index) => index + 1);
  }

  private startLoading(): void {
    if (this.hasLoaded) this.settled.set(true);
    clearTimeout(this.dimTimer);
    this.dimTimer = setTimeout(() => this.dimmed.set(true), DIM_DELAY_MS);
  }

  private finishLoading(): void {
    clearTimeout(this.dimTimer);
    const wasDimmed = this.dimmed();
    this.dimmed.set(false);
    const direction = Math.sign(this.page() - this.displayedPage);
    this.displayedPage = this.page();
    if (!this.hasLoaded) {
      this.hasLoaded = true;
      return;
    }
    afterNextRender({ write: () => this.playSwap(wasDimmed, direction) }, { injector: this.injector });
  }

  private playSwap(fromDimmed: boolean, direction: number): void {
    const body = this.body()?.nativeElement;
    if (!body?.animate) return;
    const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const shift = reducedMotion ? 0 : direction * SWAP_SHIFT_PX;
    body.animate(
      [
        { opacity: fromDimmed ? DIMMED_OPACITY : UNDIMMED_SWAP_OPACITY, transform: `translateX(${shift}px)` },
        { opacity: 1, transform: 'none' },
      ],
      { duration: SWAP_DURATION_MS, easing: SWAP_EASING },
    );
  }
}
