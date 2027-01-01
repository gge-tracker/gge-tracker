import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Meta, Title } from '@angular/platform-browser';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { GameUpdateFact, GameUpdateReport } from '@ggetracker-interfaces/game-update';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { LanguageService } from '@ggetracker-services/language.service';
import { RankingService } from '@ggetracker-services/ranking.service';
import { map } from 'rxjs';
import { ArtworkListComponent } from '../parts/artwork-list.component';
import { BlockTitleComponent } from '../parts/block-title.component';
import { ChangeListComponent } from '../parts/change-list.component';
import { ChestOddsComponent } from '../parts/chest-odds.component';
import { EnglishNoticeComponent } from '../parts/english-notice.component';
import { EquipmentSetComponent } from '../parts/equipment-set.component';
import { FactLinesComponent } from '../parts/fact-lines.component';
import { GameArtComponent } from '../parts/game-art.component';
import { GeneralCardComponent } from '../parts/general-card.component';
import { ItemGalleryComponent } from '../parts/item-gallery.component';
import { PicturePreviewComponent } from '../parts/picture-preview.component';
import { PicturePreviewService } from '../parts/picture-preview.service';
import { RewardRanksComponent } from '../parts/reward-ranks.component';
import { ShowMoreComponent } from '../parts/show-more.component';
import { UnitCardComponent } from '../parts/unit-card.component';
import { toUpdateView, UpdateView } from '../parts/update-view';
import { ZoomArtComponent } from '../parts/zoom-art.component';
import { TranslatePipe } from '@ngx-translate/core';

const REPORTS_URL = 'https://github.com/gge-tracker/gge-source-code-versions/blob/main/reports';
const SHOWN_UNITS = 6;
const SHOWN_SETS = 3;
const SHOWN_SMALL_PRINT = 8;

@Component({
  selector: 'app-game-update-report',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ArtworkListComponent,
    BlockTitleComponent,
    ChangeListComponent,
    ChestOddsComponent,
    DatePipe,
    EnglishNoticeComponent,
    EquipmentSetComponent,
    FactLinesComponent,
    GameArtComponent,
    GeneralCardComponent,
    ItemGalleryComponent,
    PicturePreviewComponent,
    RewardRanksComponent,
    RouterLink,
    ShowMoreComponent,
    UnitCardComponent,
    ZoomArtComponent,
    TranslatePipe,
  ],
  providers: [PicturePreviewService],
  standalone: true,
  templateUrl: './game-update-report.component.html',
  styleUrl: './game-update-report.component.css',
})
export class GameUpdateReportComponent {
  public readonly report = signal<GameUpdateReport | null>(null);
  public readonly hasFailed = signal(false);
  public readonly view = computed(() => {
    const report = this.report();
    return report ? toUpdateView(report) : null;
  });
  public readonly sections = computed(() => sectionsOf(this.view(), this.report()?.images.length ?? 0));
  public readonly sourceUrl = computed(() => `${REPORTS_URL}/${this.version()}.md`);
  public readonly locale = inject(LanguageService).getCurrentLocale();
  public readonly unitLimit = SHOWN_UNITS;
  public readonly setLimit = SHOWN_SETS;
  public readonly smallPrintLimit = SHOWN_SMALL_PRINT;
  public readonly areAllUnitsShown = signal(false);
  public readonly areAllSetsShown = signal(false);
  public readonly isAllSmallPrintShown = signal(false);
  public readonly shownUnits = computed(() => firstOf(this.view()?.units ?? [], SHOWN_UNITS, this.areAllUnitsShown()));
  public readonly shownSets = computed(() => firstOf(this.view()?.sets ?? [], SHOWN_SETS, this.areAllSetsShown()));
  public readonly shownSmallPrint = computed(() =>
    firstOf(this.view()?.smallPrint ?? [], SHOWN_SMALL_PRINT, this.isAllSmallPrintShown()),
  );
  public readonly backdrop = computed(() => {
    const background = this.report()?.cover.background;
    return background ? `url("${ApiRestService.apiUrl}assets/images/${background}.png")` : null;
  });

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

  public detailsUrlOf({ id }: GameUpdateFact): string {
    return `${this.sourceUrl()}#${id.replaceAll(/[^a-z\d]+/gi, '-')}`;
  }

  public scrollTo(anchor: string): void {
    const section = document.querySelector<HTMLElement>(`#${anchor}`);
    if (section instanceof HTMLDetailsElement) section.open = true;
    const isStill = matchMedia('(prefers-reduced-motion: reduce)').matches;
    section?.scrollIntoView({ behavior: isStill ? 'auto' : 'smooth', block: 'start' });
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

function firstOf<T>(items: T[], limit: number, areAllShown: boolean): T[] {
  return areAllShown ? items : items.slice(0, limit);
}

interface SectionLink {
  anchor: string;
  label: string;
  icon: string;
  count: number;
}

function sectionsOf(view: UpdateView | null, imageCount: number): SectionLink[] {
  if (!view) return [];
  const addedCount = view.sets.length + view.units.length + sum(view.galleries.map(({ entries }) => entries.length));
  const changeCount = sum(view.changes.map(({ subjects }) => subjects.length));
  return [
    { anchor: 'chests', label: 'gameUpdates.chestOdds', icon: 'fa-solid fa-box-open', count: view.odds.length },
    { anchor: 'rewards', label: 'gameUpdates.eventRewards', icon: 'fa-solid fa-trophy', count: view.rewards.length },
    { anchor: 'balance', label: 'gameUpdates.balance', icon: 'fa-solid fa-scale-balanced', count: changeCount },
    { anchor: 'events', label: 'Événements', icon: 'fa-solid fa-calendar-days', count: view.events.length },
    { anchor: 'generals', label: 'gameUpdates.generals', icon: 'fa-solid fa-chess-king', count: view.generals.length },
    { anchor: 'new', label: 'gameUpdates.newItems', icon: 'fa-solid fa-wand-magic-sparkles', count: addedCount },
    { anchor: 'images', label: 'gameUpdates.images', icon: 'fa-solid fa-image', count: imageCount },
    {
      anchor: 'small-print',
      label: 'gameUpdates.otherChanges',
      icon: 'fa-solid fa-gears',
      count: view.smallPrint.length,
    },
  ].filter(({ count }) => count > 0);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
