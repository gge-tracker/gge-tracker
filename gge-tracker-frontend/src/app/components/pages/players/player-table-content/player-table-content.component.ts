import { DatePipe, NgClass, NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, input, output, signal, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { Player } from '@ggetracker-interfaces/empire-ranking';
import { CountdownPipe } from '@ggetracker-pipes/countdown.pipe';
import { FormatNumberPipe } from '@ggetracker-pipes/format-number.pipe';
import { TranslatePipe } from '@ngx-translate/core';

const FIRST_ROWS = 15;
const ROWS_PER_IDLE_CHUNK = 10;
const addChunk = (rows: number): number => rows + ROWS_PER_IDLE_CHUNK;

@Component({
  selector: 'app-player-table-content',
  standalone: true,
  imports: [NgClass, TranslatePipe, DatePipe, CountdownPipe, FormatNumberPipe, RouterLink, NgTemplateOutlet],
  templateUrl: './player-table-content.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./player-table-content.component.css'],
})
export class PlayerTableContentComponent extends GenericComponent {
  public readonly players = input.required<Player[]>();
  public readonly distanceEnabled = input.required<boolean>();
  public readonly playersTableHeader =
    input.required<[string, string, (string | undefined)?, (boolean | undefined)?][]>();

  public readonly profileState = input<Record<string, boolean>>();

  public readonly clickOnAlliance = output<string>();
  public readonly toggleFavorite = output<Player>();

  public readonly visiblePlayers = computed(() =>
    this.staggering() ? this.players().slice(0, this.renderedRows()) : this.players(),
  );
  private readonly staggering = signal(true);
  private readonly renderedRows = signal(FIRST_ROWS);

  constructor() {
    super();
    effect(() => {
      const total = this.players().length;
      if (!this.staggering()) return;
      if (this.renderedRows() >= total) {
        if (total > 0) this.staggering.set(false);
        return;
      }
      requestIdleCallback(() => this.renderedRows.update(addChunk), { timeout: 500 });
    });
  }

  public get hasAllianceColumn(): boolean {
    return this.playersTableHeader().some((header) => header[0] === 'alliance_name');
  }

  public get hasAllianceRankColumn(): boolean {
    return this.playersTableHeader().some((header) => header[0] === 'alliance_rank');
  }
}
