import { DatePipe, formatDate } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LucideSearch } from '@ggetracker-components/icon/lucide-icons';
import { PaginationComponent } from '@ggetracker-components/pagination/pagination.component';
import { SearchbarComponent } from '@ggetracker-components/searchbar/searchbar.component';
import { GameUpdateEntry } from '@ggetracker-interfaces/game-update';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { LanguageService } from '@ggetracker-services/language.service';
import { RankingService } from '@ggetracker-services/ranking.service';
import { LucideDynamicIcon } from '@lucide/angular';
import { EnglishNoticeComponent } from './parts/english-notice.component';
import { GameArtComponent } from './parts/game-art.component';
import { TranslatePipe } from '@ngx-translate/core';

const PAGE_SIZE = 5;
const MAX_MATCHES = 4;

@Component({
  selector: 'app-game-updates',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    EnglishNoticeComponent,
    GameArtComponent,
    LucideDynamicIcon,
    PaginationComponent,
    RouterLink,
    SearchbarComponent,
    TranslatePipe,
  ],
  standalone: true,
  templateUrl: './game-updates.component.html',
  styleUrl: './game-updates.component.css',
})
export class GameUpdatesComponent {
  public readonly Search = LucideSearch;
  public readonly locale = inject(LanguageService).getCurrentLocale();
  public readonly updates = signal<GameUpdateEntry[] | null>(null);
  public readonly hasFailed = signal(false);

  public readonly search = computed(() => this.parameters().get('search') ?? '');
  public readonly found = computed(() => {
    const words = this.search().toLowerCase().split(/\s+/).filter(Boolean);
    return (this.updates() ?? []).flatMap((update) => {
      const isFound = words.every((word) => searchedText(update, this.locale).includes(word));
      return isFound ? [{ update, matches: matchesOf(update, words) }] : [];
    });
  });
  public readonly pageCount = computed(() => Math.max(1, Math.ceil(this.found().length / PAGE_SIZE)));
  public readonly page = computed(() => {
    const asked = Number.parseInt(this.parameters().get('page') ?? '1', 10) || 1;
    return Math.min(this.pageCount(), Math.max(1, asked));
  });
  public readonly shown = computed(() => this.found().slice((this.page() - 1) * PAGE_SIZE, this.page() * PAGE_SIZE));
  public readonly latestVersion = computed(() => this.updates()?.[0]?.version);

  private readonly apiRestService = inject(ApiRestService);
  private readonly rankingService = inject(RankingService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly parameters = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });

  constructor() {
    void this.load();
  }

  public searchFor(search: string): void {
    void this.router.navigate([], { queryParams: { search: search || null }, replaceUrl: true });
  }

  public async goToPage(page: number): Promise<void> {
    await this.router.navigate([], { queryParams: { page }, queryParamsHandling: 'merge' });
    this.list()?.nativeElement.scrollIntoView({ block: 'start' });
  }

  private async load(): Promise<void> {
    const response = await this.apiRestService.getGameUpdates();
    if (response.success) this.updates.set(response.data.updates);
    else this.hasFailed.set(true);
    this.rankingService.isInLoading = false;
  }
}

function searchedText({ version, headline, seenAt, keywords = [] }: GameUpdateEntry, locale: string): string {
  const dates = ['en-GB', locale].map((language) => formatDate(seenAt, 'longDate', language));
  return [version, headline, ...dates, ...keywords].join(' ').toLowerCase();
}

function matchesOf({ keywords = [] }: GameUpdateEntry, words: string[]): string[] {
  if (words.length === 0) return [];
  // why a version was found
  return keywords
    .filter((keyword) => words.every((word) => keyword.toLowerCase().includes(word)))
    .slice(0, MAX_MATCHES);
}
