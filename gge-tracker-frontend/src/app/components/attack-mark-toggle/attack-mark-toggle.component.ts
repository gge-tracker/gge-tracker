import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { LucideDynamicIcon } from '@lucide/angular';
import { LucideCircle, LucideCircleCheck } from '@ggetracker-components/icon/lucide-icons';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-attack-mark-toggle',
  standalone: true,
  imports: [LucideDynamicIcon, TranslatePipe],
  templateUrl: './attack-mark-toggle.component.html',
  styleUrl: './attack-mark-toggle.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AttackMarkToggleComponent {
  public readonly attacked = input.required<boolean>();
  public readonly toggled = output();

  public readonly Circle = LucideCircle;
  public readonly CircleCheck = LucideCircleCheck;
}
