import { ChangeDetectionStrategy, Component, ElementRef, inject, input, output, viewChildren } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { ServerService } from '@ggetracker-services/server.service';

export type RankingScope = 'server' | 'global' | 'viewed';

@Component({
  selector: 'app-scope-switch',
  standalone: true,
  imports: [TranslatePipe],
  templateUrl: './scope-switch.component.html',
  styleUrl: './scope-switch.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScopeSwitchComponent<T extends RankingScope> {
  public readonly scopes = input.required<readonly T[]>();
  public readonly scope = input.required<T>();
  public readonly panelId = input.required<string>();
  public readonly scopeChange = output<T>();
  protected readonly serverService = inject(ServerService);
  private readonly tabs = viewChildren<ElementRef<HTMLButtonElement>>('tab');

  protected select(scope: T): void {
    if (scope !== this.scope()) this.scopeChange.emit(scope);
  }

  protected moveFocus(event: KeyboardEvent, index: number): void {
    const last = this.scopes().length - 1;
    const targets: Record<string, number> = {
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowRight: index === last ? 0 : index + 1,
      Home: 0,
      End: last,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    this.tabs()[target].nativeElement.focus();
  }
}
