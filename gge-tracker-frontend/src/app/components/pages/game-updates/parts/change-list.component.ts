import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { GameArtComponent } from './game-art.component';
import { MergedChange, readable } from './update-view';
import { GameLabelPipe } from './game-label.pipe';
import { TranslatePipe } from '@ngx-translate/core';

const SHOWN_GROUPS = 9;
const SHOWN_ROWS = 4;

@Component({
  selector: 'app-change-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GameArtComponent, GameLabelPipe, TranslatePipe],
  standalone: true,
  templateUrl: './change-list.component.html',
  styleUrl: './change-list.component.css',
})
export class ChangeListComponent {
  public readonly groups = input.required<MergedChange[]>();
  public readonly isOpen = signal(false);
  public readonly openCards = signal<ReadonlySet<MergedChange>>(new Set());
  public readonly readable = readable;

  public readonly shown = computed(() => {
    const groups = this.groups();
    const visible = this.isOpen() || groups.length <= SHOWN_GROUPS ? groups : groups.slice(0, SHOWN_GROUPS - 1);
    return visible.map((group) => {
      const isWhole = this.openCards().has(group) || group.rows.length <= SHOWN_ROWS + 1;
      const rows = isWhole ? group.rows : group.rows.slice(0, SHOWN_ROWS);
      return { group, rows, hiddenRows: group.rows.length - rows.length };
    });
  });
  public readonly hidden = computed(() => this.groups().slice(this.shown().length));

  public openCard(group: MergedChange): void {
    this.openCards.update((cards) => new Set([...cards, group]));
  }
}
