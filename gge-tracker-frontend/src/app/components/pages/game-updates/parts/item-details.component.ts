import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { GameItem } from '@ggetracker-interfaces/game-update';
import { BuildItemBoxComponent } from './build-item-box.component';
import { GameArtComponent } from './game-art.component';
import { ZoomArtComponent } from './zoom-art.component';
import { GameLabelPipe } from './game-label.pipe';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-item-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BuildItemBoxComponent, GameArtComponent, ZoomArtComponent, GameLabelPipe, TranslatePipe],
  standalone: true,
  templateUrl: './item-details.component.html',
  styleUrl: './item-details.component.css',
})
export class ItemDetailsComponent {
  public readonly item = input.required<GameItem>();
  public readonly closed = output();
}
