import { Component, input, ChangeDetectionStrategy } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { LucideDynamicIcon } from '@lucide/angular';
import { LucideFunnel } from '@ggetracker-components/icon/lucide-icons';

@Component({
  selector: 'app-filter',
  imports: [LucideDynamicIcon, TranslatePipe],
  templateUrl: './filter.component.html',
  styleUrl: './filter.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: true,
})
export class FilterComponent {
  public countFilterActivated = input.required<number>();
  public modalId = input<string>('filtersModal');

  public readonly Funnel = LucideFunnel;
}
