import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { UnitView } from '@ggetracker-interfaces/game-update';
import { GameArtComponent } from './game-art.component';
import { NamedView } from './update-view';
import { ZoomArtComponent } from './zoom-art.component';
import { GameLabelPipe } from './game-label.pipe';
import { TranslatePipe } from '@ngx-translate/core';

const STAT_ICONS: Record<string, string> = {
  Speed: 'fa-solid fa-gauge-high',
  Might: 'fa-solid fa-star',
};

@Component({
  selector: 'app-unit-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GameArtComponent, ZoomArtComponent, GameLabelPipe, TranslatePipe],
  standalone: true,
  templateUrl: './unit-card.component.html',
  styleUrl: './unit-card.component.css',
})
export class UnitCardComponent {
  public readonly unit = input.required<NamedView<UnitView>>();
  public readonly stats = computed(() => {
    const { stats } = this.unit().content;
    const best = Math.max(...stats.filter(({ art }) => art).map(({ value }) => amountOf(value)));
    return stats.map((stat) => ({
      ...stat,
      icon: STAT_ICONS[stat.label] ?? 'fa-solid fa-chess-rook',
      isBest: Boolean(stat.art) && stat.label !== 'Loot' && amountOf(stat.value) === best,
    }));
  });
}

function amountOf(value: string): number {
  return Number.parseFloat(value.replaceAll(',', ''));
}
