import { DatePipe, LowerCasePipe, TitleCasePipe } from '@angular/common';
import { Component, input, ChangeDetectionStrategy } from '@angular/core';
import { FormatNumberPipe } from '@ggetracker-pipes/format-number.pipe';
import { TranslatePipe } from '@ngx-translate/core';
import { LucideDynamicIcon } from '@lucide/angular';
import { LucideCalendarDays, LucideUsers } from '@ggetracker-components/icon/lucide-icons';

@Component({
  standalone: true,
  selector: 'app-events-header',
  imports: [TranslatePipe, DatePipe, TitleCasePipe, FormatNumberPipe, LowerCasePipe, LucideDynamicIcon],
  templateUrl: './events-header.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './events-header.component.css',
})
export class EventsHeaderComponent {
  public eventName = input.required<string>();
  public from = input.required<Date>();
  public to = input.required<Date>();
  public dateFormat = input<string>('Date_7');
  public nbPlayers = input.required<number>();
  public eventType = input.required<string>();

  public readonly CalendarDays = LucideCalendarDays;
  public readonly Users = LucideUsers;
}
