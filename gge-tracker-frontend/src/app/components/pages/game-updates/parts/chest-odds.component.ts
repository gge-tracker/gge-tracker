import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { ChestPull, OddsMove } from '@ggetracker-interfaces/game-update';
import { GameArtComponent } from './game-art.component';
import { OptionTabsComponent } from './option-tabs.component';
import { biggestMove, NamedView, ratioOf } from './update-view';
import { TranslatePipe } from '@ngx-translate/core';

const SHOWN_MOVES = 7;

@Component({
  selector: 'app-chest-odds',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GameArtComponent, OptionTabsComponent, TranslatePipe],
  standalone: true,
  templateUrl: './chest-odds.component.html',
  styleUrl: './chest-odds.component.css',
})
export class ChestOddsComponent {
  public readonly chest = input.required<NamedView<ChestPull[]>>();
  public readonly selected = linkedSignal(() => this.mostChangedPull());
  public readonly tabs = computed(() => this.chest().content.map(({ range }) => ({ label: range })));
  public readonly selectedIndex = computed(() => this.chest().content.findIndex((pull) => pull === this.selected()));
  public readonly areAllShown = linkedSignal({ source: this.selected, computation: () => false });

  public readonly moves = computed(() => {
    const moves = this.selected()?.moves ?? [];
    return this.areAllShown() || moves.length <= SHOWN_MOVES + 1 ? moves : moves.slice(0, SHOWN_MOVES);
  });
  public readonly hiddenMoves = computed(() => (this.selected()?.moves ?? []).slice(this.moves().length));
  private readonly widest = computed(() =>
    Math.max(
      ...(this.selected()?.moves ?? []).flatMap(({ before, after }) => [before, after].map(Number.parseFloat)),
      0.01,
    ),
  );

  public widthOf(chance: string): number {
    return Math.max(1.5, (Number.parseFloat(chance) / this.widest()) * 100);
  }

  public timesOf(move: OddsMove): string {
    const ratio = ratioOf(move);
    return ratio >= 1 ? `×${ratio.toFixed(ratio < 10 ? 1 : 0)}` : `÷${(1 / ratio).toFixed(ratio > 0.1 ? 1 : 0)}`;
  }

  private mostChangedPull(): ChestPull | undefined {
    const pulls = this.chest().content;
    const biggest = biggestMove(pulls.flatMap(({ moves }) => moves));
    return pulls.find(({ moves }) => biggest && moves.includes(biggest)) ?? pulls[0];
  }
}
