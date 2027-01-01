import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { GeneralView } from '@ggetracker-interfaces/game-update';
import { BlockTitleComponent } from './block-title.component';
import { SkillTreeComponent } from './skill-tree.component';
import { NamedView } from './update-view';
import { ZoomArtComponent } from './zoom-art.component';
import { GameLabelPipe } from './game-label.pipe';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-general-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BlockTitleComponent, SkillTreeComponent, ZoomArtComponent, GameLabelPipe, TranslatePipe],
  standalone: true,
  templateUrl: './general-card.component.html',
  styleUrl: './general-card.component.css',
})
export class GeneralCardComponent {
  public readonly general = input.required<NamedView<GeneralView>>();
  public readonly stats = computed(() => this.general().content.stats.filter(({ label }) => label !== 'Rarity'));
  public readonly rarity = computed(() => this.general().content.stats.find(({ label }) => label === 'Rarity')?.value);
  public readonly skillCount = computed(() =>
    this.general().content.tree.reduce((total, { skills }) => total + skills.length, 0),
  );
}
