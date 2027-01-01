import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { BuildItemFrame } from '@ggetracker-interfaces/game-update';
import { ApiRestService } from '@ggetracker-services/api-rest.service';

@Component({
  selector: 'app-build-item-box',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  template: `
    @if (art(); as picture) {
      <img [src]="imagesUrl + picture + '.png'" alt="" loading="lazy" decoding="async" />
    }
    <span class="level">{{ frame().level }}</span>
  `,
  styleUrl: './build-item-box.component.css',
  host: { '[style.background-image]': 'box()' },
})
export class BuildItemBoxComponent {
  public readonly art = input<string | null>(null);
  public readonly frame = input.required<BuildItemFrame>();
  public readonly imagesUrl = `${ApiRestService.apiUrl}assets/images/`;
  public readonly box = computed(() => `url("/assets/ci/ci_${this.frame().slot}_${this.frame().rarity}.png")`);
}
