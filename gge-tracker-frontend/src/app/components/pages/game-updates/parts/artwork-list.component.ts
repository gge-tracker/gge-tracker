import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { GameUpdateImage } from '@ggetracker-interfaces/game-update';
import { BlockTitleComponent } from './block-title.component';
import { PicturePreviewService } from './picture-preview.service';
import { ShowMoreComponent } from './show-more.component';
import { TranslatePipe } from '@ngx-translate/core';

const SHOWN_UPDATED = 6;
const SHOWN_NEW = 18;

@Component({
  selector: 'app-artwork-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BlockTitleComponent, ShowMoreComponent, TranslatePipe],
  standalone: true,
  templateUrl: './artwork-list.component.html',
  styleUrl: './artwork-list.component.css',
})
export class ArtworkListComponent {
  public readonly images = input.required<GameUpdateImage[]>();
  public readonly areAllUpdatedShown = signal(false);
  public readonly areAllNewShown = signal(false);
  public readonly updatedLimit = SHOWN_UPDATED;
  public readonly addedLimit = SHOWN_NEW;

  public readonly updated = computed(() => this.images().filter(({ previousUrl }) => previousUrl));
  public readonly added = computed(() => this.images().filter(({ previousUrl }) => !previousUrl));
  public readonly shownUpdated = computed(() =>
    this.areAllUpdatedShown() ? this.updated() : this.updated().slice(0, SHOWN_UPDATED),
  );
  public readonly shownAdded = computed(() =>
    this.areAllNewShown() ? this.added() : this.added().slice(0, SHOWN_NEW),
  );

  private readonly preview = inject(PicturePreviewService);

  public open({ name, url, previousUrl }: GameUpdateImage): void {
    this.preview.current.set({ title: name, url, previousUrl, isOriginal: true });
  }
}
