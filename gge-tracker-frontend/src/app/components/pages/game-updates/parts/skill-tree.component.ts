import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { GeneralSkill, SkillTier } from '@ggetracker-interfaces/game-update';
import { GameArtComponent } from './game-art.component';
import { GameLabelPipe } from './game-label.pipe';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-skill-tree',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GameArtComponent, GameLabelPipe, TranslatePipe],
  standalone: true,
  templateUrl: './skill-tree.component.html',
  styleUrl: './skill-tree.component.css',
})
export class SkillTreeComponent {
  public readonly tiers = input.required<SkillTier[]>();
  public readonly selected = linkedSignal<GeneralSkill | null>(() => this.tiers()[0]?.skills[0] ?? null);
  public readonly sides = computed(() =>
    (['attack', 'defense'] as const)
      .map((side) => ({ side, levels: this.levelsOf(side) }))
      .filter(({ levels }) => levels.length > 0),
  );

  public toggle(skill: GeneralSkill): void {
    this.selected.update((current) => (current === skill ? null : skill));
  }

  private levelsOf(side: 'attack' | 'defense'): { level: number; text: string }[] {
    const levels = this.selected()?.levels ?? [];
    return levels.flatMap((entry) => {
      const text = entry[side];
      return text ? [{ level: entry.level, text }] : [];
    });
  }
}
