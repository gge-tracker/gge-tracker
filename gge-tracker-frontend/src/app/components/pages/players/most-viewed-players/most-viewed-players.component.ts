import { ChangeDetectionStrategy, Component, computed, inject, OnInit, output, signal } from '@angular/core';
import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { TableComponent } from '@ggetracker-components/table/table.component';
import { ErrorType, Player } from '@ggetracker-interfaces/empire-ranking';
import { FollowService } from '@ggetracker-services/follow.service';
import { TranslatePipe } from '@ngx-translate/core';
import { toPlayerRow } from '../player-row';
import { PlayerTableContentComponent } from '../player-table-content/player-table-content.component';

const DEFAULT_WINDOW_DAYS = 30;

@Component({
  selector: 'app-most-viewed-players',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, TableComponent, PlayerTableContentComponent],
  templateUrl: './most-viewed-players.component.html',
  styleUrl: './most-viewed-players.component.css',
})
export class MostViewedPlayersComponent extends GenericComponent implements OnInit {
  public readonly clickOnAlliance = output<string>();
  public readonly loaded = output<void>();
  public readonly headers: [string, string, string?, boolean?][] = [
    ['', 'Pseudonyme', undefined, true],
    ['', 'Niveau', '/assets/lvl.png', true],
    ['', 'Points de puissance', '/assets/pp1.png', true],
    ['', 'Points de pillage hebdomadaire', '/assets/loot.png', true],
    ['', 'Points de gloire', '/assets/glory.png', true],
    ['', 'Honneur', '/assets/honor.png', true],
    ['alliance_name', 'Alliance', '/assets/min-alliance.png', true],
    ['', '', undefined, true],
  ];
  public readonly players = signal<Player[]>([]);
  public readonly windowDays = signal(DEFAULT_WINDOW_DAYS);
  public readonly loading = signal(true);
  public readonly failed = signal(false);
  public readonly isEmpty = computed(() => !this.loading() && !this.failed() && this.players().length === 0);
  public readonly profileState = { fromMostViewed: true };
  private readonly followService = inject(FollowService);

  public ngOnInit(): void {
    if (globalThis.window === undefined) return;
    void this.load();
  }

  public toggleFavorite(player: Player): void {
    this.followService.togglePlayer(player.playerId);
    const isFavorite = this.followService.isFollowingPlayer(player.playerId);
    this.players.update((players) => players.map((row) => (row === player ? { ...row, isFavorite } : row)));
  }

  private async load(): Promise<void> {
    const response = await this.apiRestService.getMostViewedPlayers();
    if (response.success) {
      this.windowDays.set(response.data.window_days);
      this.players.set(
        response.data.players.map((player, index) =>
          toPlayerRow(player, index + 1, this.followService.isFollowingPlayer(player.player_id)),
        ),
      );
    } else {
      this.failed.set(true);
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000);
    }
    this.loading.set(false);
    this.loaded.emit();
  }
}
