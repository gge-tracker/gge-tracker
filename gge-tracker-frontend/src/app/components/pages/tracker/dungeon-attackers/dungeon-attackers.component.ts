import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { ModalTableColumn, ModalTableComponent } from '@ggetracker-components/modal-table/modal-table.component';
import { TimeAgoComponent } from '@ggetracker-components/time-ago/time-ago.component';
import { ApiDungeonAttacker } from '@ggetracker-interfaces/empire-ranking';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { TranslatePipe } from '@ngx-translate/core';
import { AttackPeriodSwitchComponent } from '../attack-period-switch/attack-period-switch.component';

@Component({
  selector: 'app-dungeon-attackers',
  standalone: true,
  imports: [TranslatePipe, ModalTableComponent, TimeAgoComponent, AttackPeriodSwitchComponent],
  templateUrl: './dungeon-attackers.component.html',
  styleUrl: './dungeon-attackers.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DungeonAttackersComponent {
  public readonly openCount = input.required<number>();
  public readonly period = model.required<number>();
  public readonly attackerSelected = output<{ playerId: string; playerName: string }>();

  public readonly attackers = signal<ApiDungeonAttacker[]>([]);
  public readonly loading = signal(true);
  public readonly failed = signal(false);
  public readonly searchableFields: (keyof ApiDungeonAttacker)[] = ['player_name', 'alliance_name'];
  public readonly columns: ModalTableColumn[] = [
    { label: 'Joueur', sortKey: 'player_name' },
    { label: 'Attaques', sortKey: 'attack_count' },
    { label: 'Jours actifs', sortKey: 'active_days' },
    { label: 'Dernière attaque', sortKey: 'last_attack_at' },
  ];

  private readonly api = inject(ApiRestService);
  private requestId = 0;

  constructor() {
    effect(() => {
      this.openCount();
      const period = this.period();
      untracked(() => void this.load(period));
    });
  }

  public select(attacker: ApiDungeonAttacker): void {
    this.attackerSelected.emit({ playerId: attacker.player_id, playerName: attacker.player_name });
  }

  private async load(period: number): Promise<void> {
    const requestId = ++this.requestId;
    this.loading.set(true);
    this.failed.set(false);
    const response = await this.api.getDungeonAttackers(period);
    if (requestId !== this.requestId) return;
    this.attackers.set(response.success ? response.data.attackers : []);
    this.failed.set(!response.success);
    this.loading.set(false);
  }
}
