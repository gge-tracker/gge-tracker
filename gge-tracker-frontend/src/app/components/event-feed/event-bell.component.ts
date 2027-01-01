import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { IconComponent } from '@ggetracker-components/icon/icon.component';
import { EventFeedService } from '@ggetracker-services/event-feed.service';
import { TranslatePipe } from '@ngx-translate/core';
import { EventFeedListComponent } from './event-feed-list.component';

const POLL_MS = 5 * 60 * 1000;

@Component({
  selector: 'app-event-bell',
  standalone: true,
  imports: [EventFeedListComponent, IconComponent, TranslatePipe],
  templateUrl: './event-bell.component.html',
  styleUrl: './event-bell.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:pointerdown)': 'closeFromOutside($event)',
    '(document:visibilitychange)': 'refresh()',
    '(keydown.escape)': 'closeWithFocus()',
  },
})
export class EventBellComponent {
  public readonly feed = inject(EventFeedService);
  public readonly isOpen = signal(false);
  public readonly freshIds = signal<ReadonlySet<string>>(new Set());
  public readonly bellInset = signal(0);
  public readonly unreadCount = computed(() => this.feed.unreadIds().size);
  public readonly maxEntries = 8;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly toggleButton = viewChild.required<ElementRef<HTMLButtonElement>>('toggleButton');

  constructor() {
    this.refresh();
    const timer = setInterval(() => this.refresh(), POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  public toggle(): void {
    this.isOpen.update((open) => !open);
    if (!this.isOpen()) return;
    this.bellInset.set(this.measureBellInset());
    this.freshIds.set(this.feed.unreadIds());
    this.feed.markAllSeen();
  }

  public close(): void {
    this.isOpen.set(false);
  }

  public closeWithFocus(): void {
    if (!this.isOpen()) return;
    this.close();
    this.toggleButton().nativeElement.focus();
  }

  public closeFromOutside(event: Event): void {
    if (!this.host.nativeElement.contains(event.target as Node)) this.close();
  }

  public refresh(): void {
    if (!document.hidden) void this.feed.load();
  }

  private measureBellInset(): number {
    const { left, width } = this.toggleButton().nativeElement.getBoundingClientRect();
    return document.documentElement.clientWidth - (left + width / 2);
  }
}
