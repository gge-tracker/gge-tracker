import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'app-block-title',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  template: `
    <h3 class="title">
      {{ title() }}
      @if (count(); as total) {
        <span class="count">{{ total }}</span>
      }
    </h3>
    @if (hint()) {
      <p class="hint">{{ hint() }}</p>
    }
  `,
  styleUrl: './block-title.component.css',
})
export class BlockTitleComponent {
  public readonly title = input.required<string>();
  public readonly count = input<number | null>(null);
  public readonly hint = input<string | undefined>();
}
