import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { GameArtComponent } from './game-art.component';
import { PicturePreviewService } from './picture-preview.service';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-zoom-art',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GameArtComponent, TranslatePipe],
  standalone: true,
  template: `
    @if (art()) {
      <button
        type="button"
        class="zoom"
        [attr.aria-label]="'gameUpdates.viewPicture' | translate: { name: name() }"
        (click)="open()"
      >
        <app-game-art [art]="art()" [name]="name()" />
        <i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i>
      </button>
    } @else {
      <app-game-art />
    }
  `,
  styleUrl: './zoom-art.component.css',
})
export class ZoomArtComponent {
  public readonly art = input.required<string | null | undefined>();
  public readonly name = input.required<string>();

  private readonly preview = inject(PicturePreviewService);

  public open(): void {
    this.preview.current.set({
      title: this.name(),
      url: `${ApiRestService.apiUrl}assets/images/${this.art()}.png`,
    });
  }
}
