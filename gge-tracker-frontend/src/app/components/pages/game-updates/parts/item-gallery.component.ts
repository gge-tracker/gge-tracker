import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, signal } from '@angular/core';
import { GameItem } from '@ggetracker-interfaces/game-update';
import { BlockTitleComponent } from './block-title.component';
import { BuildItemBoxComponent } from './build-item-box.component';
import { GameArtComponent } from './game-art.component';
import { ItemDetailsComponent } from './item-details.component';
import { Gallery } from './update-view';
import { GameLabelPipe } from './game-label.pipe';
import { TranslatePipe } from '@ngx-translate/core';

const SHOWN_ITEMS = 12;

@Component({
  selector: 'app-item-gallery',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BlockTitleComponent,
    BuildItemBoxComponent,
    GameArtComponent,
    ItemDetailsComponent,
    GameLabelPipe,
    TranslatePipe,
  ],
  standalone: true,
  templateUrl: './item-gallery.component.html',
  styleUrl: './item-gallery.component.css',
})
export class ItemGalleryComponent {
  public readonly gallery = input.required<Gallery>();
  public readonly isOpen = signal(false);
  public readonly selected = linkedSignal<Gallery, GameItem | null>({ source: this.gallery, computation: () => null });
  public readonly shown = computed(() => {
    const { entries } = this.gallery();
    return this.isOpen() || entries.length <= SHOWN_ITEMS ? entries : entries.slice(0, SHOWN_ITEMS - 1);
  });
  public readonly hidden = computed(() => this.gallery().entries.slice(this.shown().length));

  public hasDetails({ effects, stats, text, items }: GameItem): boolean {
    return Boolean(effects?.length || stats?.length || text || items);
  }

  public moreEffects({ lead, effects = [] }: GameItem): number {
    return effects.includes(lead ?? '') ? effects.length - 1 : 0;
  }

  public toggle(item: GameItem): void {
    this.selected.update((current) => (current === item ? null : item));
  }
}
