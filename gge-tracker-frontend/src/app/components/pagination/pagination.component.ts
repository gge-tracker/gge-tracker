import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { TranslatePipe } from '@ngx-translate/core';
import { LucideDynamicIcon } from '@lucide/angular';
import { LucideChevronLeft, LucideChevronRight } from '@ggetracker-components/icon/lucide-icons';

type PageSlot = { kind: 'page'; page: number } | { kind: 'gap'; id: 'start' | 'end' };

const SLOT_COUNT = 7;

function pageSlots(page: number, pageCount: number): PageSlot[] {
  const pages = (from: number, to: number): PageSlot[] =>
    Array.from({ length: to - from + 1 }, (_, index) => ({ kind: 'page', page: from + index }));
  if (pageCount <= SLOT_COUNT) return pages(1, pageCount);
  const first: PageSlot = { kind: 'page', page: 1 };
  const last: PageSlot = { kind: 'page', page: pageCount };
  if (page <= 4) return [...pages(1, 5), { kind: 'gap', id: 'end' }, last];
  if (page >= pageCount - 3) return [first, { kind: 'gap', id: 'start' }, ...pages(pageCount - 4, pageCount)];
  return [first, { kind: 'gap', id: 'start' }, ...pages(page - 1, page + 1), { kind: 'gap', id: 'end' }, last];
}

@Component({
  selector: 'app-pagination',
  imports: [NgTemplateOutlet, TranslatePipe, LucideDynamicIcon],
  templateUrl: './pagination.component.html',
  styleUrl: './pagination.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PaginationComponent {
  public readonly page = input.required<number>();
  public readonly pageCount = input.required<number>();
  public readonly loading = input(false);
  public readonly variant = input<'full' | 'compact'>('full');
  public readonly pageChange = output<number>();

  public readonly ChevronLeft = LucideChevronLeft;
  public readonly ChevronRight = LucideChevronRight;
  public readonly editing = signal<'start' | 'end' | 'indicator' | null>(null);
  public readonly slots = computed(() => pageSlots(this.page(), this.pageCount()));

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  public go(target: number): void {
    if (this.loading() || !Number.isInteger(target)) return;
    if (target < 1 || target > this.pageCount() || target === this.page()) return;
    this.pageChange.emit(target);
  }

  public openJump(editor: 'start' | 'end' | 'indicator'): void {
    if (this.loading()) return;
    this.editing.set(editor);
    afterNextRender({ write: () => this.focusJumpInput() }, { injector: this.injector });
  }

  public commitJump(value: string): void {
    this.editing.set(null);
    const requested = Number.parseInt(value, 10);
    if (Number.isNaN(requested)) return;
    this.go(Math.min(this.pageCount(), Math.max(1, requested)));
  }

  public cancelJump(): void {
    this.editing.set(null);
  }

  private focusJumpInput(): void {
    const field = this.host.nativeElement.querySelector<HTMLInputElement>('.pager-jump');
    field?.focus();
    field?.select();
  }
}
