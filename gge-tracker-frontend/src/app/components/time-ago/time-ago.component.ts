import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { LanguageService } from '@ggetracker-services/language.service';

const TICK_MS = 15_000;

@Component({
  selector: 'app-time-ago',
  standalone: true,
  imports: [DatePipe],
  template: `<time [attr.datetime]="at()" [title]="at() | date: 'medium'">{{ label() }}</time>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimeAgoComponent {
  public readonly at = input.required<string>();
  public readonly tickMs = input(TICK_MS);
  public readonly label = computed(() => this.format(new Date(this.at()).getTime(), this.now()));

  private readonly language = inject(LanguageService);
  private readonly now = signal(Date.now());

  constructor() {
    effect((onCleanup) => {
      this.now.set(Date.now());
      const timer = setInterval(() => this.now.set(Date.now()), this.tickMs());
      onCleanup(() => clearInterval(timer));
    });
  }

  private format(instant: number, now: number): string {
    if (Number.isNaN(instant)) return '';
    const seconds = Math.round((instant - now) / 1000);
    const format = new Intl.RelativeTimeFormat(this.language.currentLang, { numeric: 'auto', style: 'short' });
    if (Math.abs(seconds) < 60) return format.format(Math.min(0, seconds), 'second');
    if (Math.abs(seconds) < 3600) return format.format(Math.round(seconds / 60), 'minute');
    if (Math.abs(seconds) < 86_400) return format.format(Math.round(seconds / 3600), 'hour');
    return format.format(Math.round(seconds / 86_400), 'day');
  }
}
