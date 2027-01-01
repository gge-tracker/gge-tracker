import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { GameItem } from '@ggetracker-interfaces/game-update';
import { GameArtComponent } from './game-art.component';
import { ItemDetailsComponent } from './item-details.component';
import { OptionTabsComponent } from './option-tabs.component';
import { readable, SetFamily } from './update-view';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-equipment-set',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GameArtComponent, ItemDetailsComponent, OptionTabsComponent, TranslatePipe],
  standalone: true,
  templateUrl: './equipment-set.component.html',
  styleUrl: './equipment-set.component.css',
})
export class EquipmentSetComponent {
  public readonly set = input.required<SetFamily>();
  public readonly tierIndex = linkedSignal(() => this.set().tiers.length - 1);
  public readonly pieceIndex = linkedSignal<SetFamily, number | null>({ source: this.set, computation: () => null });
  public readonly tabs = computed(() => this.set().tiers.map(({ tier, family }) => ({ label: tier ?? family, tier })));
  public readonly tier = computed(() => this.set().tiers[this.tierIndex()]);
  public readonly piece = computed(() => {
    const index = this.pieceIndex();
    return index === null ? null : (this.tier().pieces[index] ?? null);
  });
  public readonly hasOwnBonuses = computed(() => this.tier().pieces.some((piece) => this.hasDetails(piece)));
  public readonly readable = readable;

  public hasDetails({ effects }: GameItem): boolean {
    return Boolean(effects?.length);
  }

  public toggle(index: number): void {
    this.pieceIndex.update((current) => (current === index ? null : index));
  }
}
