import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { tierOf } from './update-view';

@Component({
  selector: 'app-game-art',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  template: `
    @if (source(); as url) {
      <img
        [src]="url"
        [alt]="alt()"
        [attr.loading]="isEager() ? 'eager' : 'lazy'"
        decoding="async"
        (error)="missing.set(art())"
      />
    } @else {
      <i class="fa-solid fa-chess-rook" aria-hidden="true"></i>
    }
  `,
  styleUrl: './game-art.component.css',
  host: { '[attr.data-tier]': 'tier()' },
})
export class GameArtComponent {
  public readonly art = input<string | null | undefined>(null);
  public readonly name = input('');
  public readonly alt = input('');
  public readonly isEager = input(false);
  public readonly missing = signal<string | null | undefined>(undefined);

  public readonly tier = computed(() => tierOf(this.name()));
  public readonly source = computed(() => {
    const art = this.art();
    return art && art !== this.missing() ? `${ApiRestService.apiUrl}assets/images/${art}.png` : null;
  });
}
