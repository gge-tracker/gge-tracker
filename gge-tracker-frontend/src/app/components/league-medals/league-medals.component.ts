import { DecimalPipe } from '@angular/common';
import { Component, input, ChangeDetectionStrategy } from '@angular/core';
import { ApiKingdomsLeagueMedals } from '@ggetracker-interfaces/empire-ranking';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-league-medals',
  standalone: true,
  imports: [DecimalPipe, TranslatePipe],
  templateUrl: './league-medals.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './league-medals.component.css',
})
export class LeagueMedalsComponent {
  public readonly medals = input.required<ApiKingdomsLeagueMedals>();
  public readonly gains = input<ApiKingdomsLeagueMedals | null>(null);
}
