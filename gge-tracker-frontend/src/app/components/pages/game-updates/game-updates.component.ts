import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GameUpdateEntry } from '@ggetracker-interfaces/game-update';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { RankingService } from '@ggetracker-services/ranking.service';

@Component({
  selector: 'app-game-updates',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink],
  standalone: true,
  templateUrl: './game-updates.component.html',
  styleUrl: './game-updates.component.css',
})
export class GameUpdatesComponent {
  public readonly updates = signal<GameUpdateEntry[] | null>(null);
  public readonly hasFailed = signal(false);

  private readonly apiRestService = inject(ApiRestService);
  private readonly rankingService = inject(RankingService);

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    const response = await this.apiRestService.getGameUpdates();
    if (response.success) this.updates.set(response.data.updates);
    else this.hasFailed.set(true);
    this.rankingService.isInLoading = false;
  }
}
