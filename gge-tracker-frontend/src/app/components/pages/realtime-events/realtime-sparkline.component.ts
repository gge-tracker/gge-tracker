import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

const WIDTH = 72;
const HEIGHT = 22;

@Component({
  selector: 'app-realtime-sparkline',
  standalone: true,
  template: `
    @if (path(); as d) {
      <svg [attr.viewBox]="viewBox" [attr.width]="width" [attr.height]="height" aria-hidden="true">
        <path [attr.d]="d" />
      </svg>
    }
  `,
  styles: `
    :host {
      display: inline-flex;
    }
    path {
      fill: none;
      stroke: var(--rt-accent, #26c6da);
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.6;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RealtimeSparklineComponent {
  public readonly values = input.required<number[]>();
  public readonly width = WIDTH;
  public readonly height = HEIGHT;
  public readonly viewBox = `0 0 ${WIDTH} ${HEIGHT}`;

  public readonly path = computed(() => {
    const values = this.values();
    if (values.length < 2) return null;
    const min = Math.min(...values);
    const span = Math.max(...values) - min || 1;
    const step = WIDTH / (values.length - 1);
    return values
      .map((value, index) => {
        const x = (index * step).toFixed(1);
        const y = (HEIGHT - 2 - ((value - min) / span) * (HEIGHT - 4)).toFixed(1);
        return `${index === 0 ? 'M' : 'L'}${x},${y}`;
      })
      .join(' ');
  });
}
