import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Meta, Title } from '@angular/platform-browser';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { GameUpdateReport } from '@ggetracker-interfaces/game-update';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { RankingService } from '@ggetracker-services/ranking.service';
import { map } from 'rxjs';
import { toFactSections } from './fact-sections';

const REPORTS_URL = 'https://github.com/gge-tracker/gge-source-code-versions/blob/main/reports';

@Component({
  selector: 'app-game-update-report',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, NgTemplateOutlet, RouterLink],
  standalone: true,
  templateUrl: './game-update-report.component.html',
  styleUrl: './game-update-report.component.css',
})
export class GameUpdateReportComponent {
  public readonly report = signal<GameUpdateReport | null>(null);
  public readonly hasFailed = signal(false);
  public readonly sections = computed(() => toFactSections(this.report()?.facts ?? []));
  public readonly sourceUrl = computed(() => `${REPORTS_URL}/${this.version()}.md`);

  private readonly route = inject(ActivatedRoute);
  private readonly apiRestService = inject(ApiRestService);
  private readonly rankingService = inject(RankingService);
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly version = toSignal(this.route.paramMap.pipe(map((parameters) => parameters.get('version') ?? '')), {
    initialValue: '',
  });

  constructor() {
    effect(() => void this.load(this.version()));
  }

  private async load(version: string): Promise<void> {
    this.report.set(null);
    this.hasFailed.set(false);
    const response = await this.apiRestService.getGameUpdate(version);
    if (version !== this.version()) return;
    this.rankingService.isInLoading = false;
    if (!response.success) {
      this.hasFailed.set(true);
      this.meta.updateTag({ name: 'robots', content: 'noindex' });
      return;
    }
    this.report.set(response.data);
    this.title.setTitle(`Goodgame Empire ${version}: ${response.data.summary.headline}`);
  }
}
