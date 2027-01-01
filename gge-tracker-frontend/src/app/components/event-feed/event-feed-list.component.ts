import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TimeAgoComponent } from '@ggetracker-components/time-ago/time-ago.component';
import { FormatNumberPipe } from '@ggetracker-pipes/format-number.pipe';
import { EventFeedService } from '@ggetracker-services/event-feed.service';
import { TranslatePipe } from '@ngx-translate/core';
import { toFeedEntry } from './event-feed-entry';

@Component({
  selector: 'app-event-feed-list',
  standalone: true,
  imports: [FormatNumberPipe, RouterLink, TimeAgoComponent, TranslatePipe],
  templateUrl: './event-feed-list.component.html',
  styleUrl: './event-feed-list.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventFeedListComponent {
  public readonly limit = input.required<number>();
  public readonly unreadIds = input.required<ReadonlySet<string>>();
  public readonly opened = output<void>();
  public readonly entries = computed(() =>
    (this.feed.items() ?? []).slice(0, this.limit()).map((item) => toFeedEntry(item, this.feed.game)),
  );

  private readonly feed = inject(EventFeedService);
}
