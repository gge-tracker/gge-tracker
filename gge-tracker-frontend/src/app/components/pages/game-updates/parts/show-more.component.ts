import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-show-more',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  standalone: true,
  template: `
    @if (total() > limit()) {
      <button type="button" class="more" [attr.aria-expanded]="isOpen()" (click)="isOpen.set(!isOpen())">
        @if (isOpen()) {
          {{ 'gameUpdates.showFewer' | translate }}
          <i class="fa-solid fa-chevron-up" aria-hidden="true"></i>
        } @else {
          {{ 'Tout afficher' | translate }} ({{ total() }})
          <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
        }
      </button>
    }
  `,
  styleUrl: './show-more.component.css',
})
export class ShowMoreComponent {
  public readonly total = input.required<number>();
  public readonly limit = input.required<number>();
  public readonly isOpen = model(false);
}
