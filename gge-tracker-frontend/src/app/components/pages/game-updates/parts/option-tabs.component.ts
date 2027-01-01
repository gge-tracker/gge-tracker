import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { GameLabelPipe } from './game-label.pipe';

export interface OptionTab {
  label: string;
  tier?: string | null;
}

@Component({
  selector: 'app-option-tabs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GameLabelPipe],
  standalone: true,
  template: `
    <span class="label">{{ label() }}</span>
    <div class="tabs" role="group" [attr.aria-label]="label()">
      @for (option of options(); track option.label; let index = $index) {
        <button
          type="button"
          class="tab"
          [attr.data-tier]="option.tier"
          [attr.aria-pressed]="index === selected()"
          (click)="picked.emit(index)"
        >
          @if (option.tier) {
            <span class="metal" aria-hidden="true"></span>
          }
          {{ option.label | gameLabel }}
        </button>
      }
    </div>
  `,
  styleUrl: './option-tabs.component.css',
})
export class OptionTabsComponent {
  public readonly label = input.required<string>();
  public readonly options = input.required<OptionTab[]>();
  public readonly selected = input.required<number>();
  public readonly picked = output<number>();
}
