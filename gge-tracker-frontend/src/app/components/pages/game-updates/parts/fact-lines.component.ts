import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

const SHOWN_LINES = 3;

@Component({
  selector: 'app-fact-lines',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  standalone: true,
  template: `
    <ul>
      @for (line of shown(); track $index) {
        <li>
          {{ line.label }}
          @if (line.after) {
            <span class="values">
              {{ line.before }}
              <i class="fa-solid fa-arrow-right" [attr.aria-label]="'gameUpdates.now' | translate"></i>
              <strong>{{ line.after }}</strong>
            </span>
          }
        </li>
      }
    </ul>
    @if (!isOpen() && lines().length > shown().length) {
      <button type="button" (click)="isOpen.set(true)">
        {{ 'gameUpdates.showMore' | translate: { count: lines().length - shown().length } }}
      </button>
    } @else if (hiddenLines() > 0) {
      <p>
        <a [href]="detailsUrl()" target="_blank" rel="noopener">{{
          'gameUpdates.onGithub' | translate: { count: hiddenLines() }
        }}</a>
      </p>
    }
  `,
  styleUrl: './fact-lines.component.css',
})
export class FactLinesComponent {
  public readonly lines = input.required<string[]>();
  public readonly hiddenLines = input(0);
  public readonly detailsUrl = input('');
  public readonly isOpen = signal(false);
  public readonly shown = computed(() =>
    (this.isOpen() || this.lines().length <= SHOWN_LINES + 1 ? this.lines() : this.lines().slice(0, SHOWN_LINES)).map(
      (line) => splitLine(line),
    ),
  );
}

/** Reads "Level 7, Stack size: 150 → 200" as a label and its two values */
function splitLine(line: string): { label: string; before: string; after: string } {
  const [, label, before, after] = /^(.*?): (.+) → (.+)$/.exec(line) ?? [];
  return after && !after.includes(': ') ? { label, before, after } : { label: line, before: '', after: '' };
}
