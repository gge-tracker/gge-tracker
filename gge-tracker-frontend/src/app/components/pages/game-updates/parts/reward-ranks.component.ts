import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { RewardRow } from '@ggetracker-interfaces/game-update';
import { GameArtComponent } from './game-art.component';
import { toRankReward } from './reward-pairs';
import { ShowMoreComponent } from './show-more.component';
import { GameLabelPipe } from './game-label.pipe';
import { TranslatePipe } from '@ngx-translate/core';

const SHOWN_RANKS = 5;

@Component({
  selector: 'app-reward-ranks',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GameArtComponent, ShowMoreComponent, GameLabelPipe, TranslatePipe],
  standalone: true,
  templateUrl: './reward-ranks.component.html',
  styleUrl: './reward-ranks.component.css',
})
export class RewardRanksComponent {
  public readonly rows = input.required<RewardRow[]>();
  public readonly isOpen = signal(false);
  public readonly limit = SHOWN_RANKS;
  public readonly shown = computed(() =>
    (this.isOpen() ? this.rows() : this.rows().slice(0, SHOWN_RANKS)).map((row) => toRankReward(row)),
  );
}
