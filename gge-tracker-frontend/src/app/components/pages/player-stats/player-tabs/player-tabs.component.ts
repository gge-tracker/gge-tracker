import { ChangeDetectionStrategy, Component, ElementRef, input, output, viewChildren } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

export interface PlayerTab<T extends string> {
  key: T;
  label: string;
  title?: string;
  assetIcon: string;
  iconScale?: number;
}

@Component({
  selector: 'app-player-tabs',
  standalone: true,
  imports: [TranslatePipe],
  templateUrl: './player-tabs.component.html',
  styleUrl: './player-tabs.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayerTabsComponent<T extends string> {
  public readonly tabs = input.required<readonly PlayerTab<T>[]>();
  public readonly current = input.required<T>();
  public readonly label = input.required<string>();
  public readonly currentChange = output<T>();
  private readonly buttons = viewChildren<ElementRef<HTMLButtonElement>>('button');

  protected select(key: T): void {
    if (key !== this.current()) this.currentChange.emit(key);
  }

  protected moveFocus(event: KeyboardEvent, index: number): void {
    const last = this.tabs().length - 1;
    const targets: Record<string, number> = {
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowRight: index === last ? 0 : index + 1,
      Home: 0,
      End: last,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    this.buttons()[target].nativeElement.focus();
  }
}
