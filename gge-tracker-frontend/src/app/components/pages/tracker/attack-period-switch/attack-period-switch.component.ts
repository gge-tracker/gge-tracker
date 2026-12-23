import { ChangeDetectionStrategy, Component, model } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

export const DEFAULT_ATTACK_PERIOD = 30;

const PERIODS = [7, 30, 90, 365];

@Component({
  selector: 'app-attack-period-switch',
  standalone: true,
  imports: [TranslatePipe],
  templateUrl: './attack-period-switch.component.html',
  styleUrl: './attack-period-switch.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AttackPeriodSwitchComponent {
  public readonly period = model.required<number>();
  public readonly periods = PERIODS;
}
