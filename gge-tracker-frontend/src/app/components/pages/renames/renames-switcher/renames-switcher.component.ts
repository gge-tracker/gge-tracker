import { TitleCasePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

export type RenameSubject = 'players' | 'alliances';

@Component({
  imports: [TranslatePipe, TitleCasePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  selector: 'app-renames-switcher',
  templateUrl: './renames-switcher.component.html',
  styleUrls: ['./renames-switcher.component.css'],
})
export class RenamesSwitcherComponent {
  public readonly current = input.required<RenameSubject>();

  private readonly router = inject(Router);

  public go(subject: RenameSubject): void {
    void this.router.navigate(['/renames', subject]);
  }
}
