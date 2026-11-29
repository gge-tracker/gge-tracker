import { CommonModule } from '@angular/common';
import { Component, inject, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Params, RouterModule } from '@angular/router';
import { EventTimelineComponent } from '@ggetracker-components/event-timeline/event-timeline.component';
import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { MyStandingComponent } from '@ggetracker-components/my-standing/my-standing.component';
import { LayeredSceneComponent } from '@ggetracker-components/layered-scene/layered-scene.component';
import { SearchFormComponent } from '@ggetracker-components/search-form/search-form.component';
import { TableComponent } from '@ggetracker-components/table/table.component';
import {
  ApiGrandTournamenAllianceAnalysisResponse,
  ApiDivisionRound,
  ApiGrandTournamentAlliance,
  ApiGrandTournamentSearchAlliances,
  ErrorType,
} from '@ggetracker-interfaces/empire-ranking';
import { TranslateModule } from '@ngx-translate/core';
import { GrandTournamentAnalyzeComponent } from './grand-tournament-analyze/grand-tournament-analyze.component';
import { ServerService } from '@ggetracker-services/server.service';
import { EventGame, resolveEventGame } from '@ggetracker-services/event-game.utilities';
import { MyAllianceStanding, MyStandingService } from '@ggetracker-services/my-standing.service';
import {
  DivisionMovement,
  divisionMovement,
  DivisionRule,
  divisionRule,
} from '@ggetracker-services/division-movement.utilities';

const MY_ALLIANCE_GRACE_MS = 800;

interface IGrandTournamentAlliances extends ApiGrandTournamentAlliance {
  disabled?: boolean;
}

interface IGrandTournamentSearchAlliances extends ApiGrandTournamentSearchAlliances {
  disabled?: boolean;
}

@Component({
  selector: 'app-grand-tournament',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterModule,
    SearchFormComponent,
    TranslateModule,
    TableComponent,
    GrandTournamentAnalyzeComponent,
    EventTimelineComponent,
    LayeredSceneComponent,
    MyStandingComponent,
  ],
  templateUrl: './grand-tournament.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './grand-tournament.component.css',
})
export class GrandTournamentComponent extends GenericComponent implements OnInit {
  public isDataLoading = false;
  public isEventMissing = false;
  public isSubDivisionFilterActivated = false;
  public search = '';
  public alliances: (IGrandTournamentAlliances | IGrandTournamentSearchAlliances)[] = [];
  public selectedAllianceInAnalyzer: ApiGrandTournamenAllianceAnalysisResponse | null = null;
  public analyzingAllianceId: number | null = null;
  public events: { dates: string[]; event_id: number }[] = [];
  public currentDate = '';
  public defaultDate = '';
  public division = {
    current_division: 0,
    max_division: 0,
    min_division: 0,
  };
  public subdivision = {
    current_subdivision: 0,
    max_subdivision: 0,
    min_subdivision: 0,
  };
  public pagination = {
    current_page: 1,
    total_pages: 1,
    current_items_count: 0,
    total_items_count: 0,
  };

  public divisionRound: ApiDivisionRound | null = null;
  public divisionNames = [
    'ame_division_name_1',
    'ame_division_name_2',
    'ame_division_name_3',
    'ame_division_name_4',
    'ame_division_name_5',
  ];
  public serverService = inject(ServerService);
  public game: EventGame = 'ep';
  public myAlliance: MyAllianceStanding | null = null;
  private readonly myStanding = inject(MyStandingService);

  constructor() {
    super();
    this.isInLoading = true;
  }

  public isWithDivision(object: unknown): object is { division: number } {
    return typeof object === 'object' && object !== null && 'division' in object;
  }

  public movementOf(alliance: ApiGrandTournamentAlliance): DivisionMovement | null {
    const current = this.isWithDivision(alliance) ? alliance.division : this.division.current_division;
    return divisionMovement(alliance.projected_division, current);
  }

  public get divisionRule(): DivisionRule | null {
    return divisionRule(this.divisionRound, this.division.current_division);
  }

  public async analyzeAlliance(allianceId: number): Promise<void> {
    const eventId = this.events.find((event) => event.dates.includes(this.currentDate))?.event_id;
    if (!eventId) {
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000, 'error');
      return;
    }
    this.analyzingAllianceId = allianceId;
    const response = await this.apiRestService
      .getGrandTournamentAllianceAnalysis(allianceId, eventId)
      .finally(() => (this.analyzingAllianceId = null));
    if (!response.success) {
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000, 'error');
      return;
    }
    this.selectedAllianceInAnalyzer = response.data;
    this.utilitiesService.scrollToPageTop();
  }

  public async loadAlliances(
    division: number,
    page: number,
    date: string = this.currentDate,
    subdivision?: number,
  ): Promise<void> {
    this.isDataLoading = true;
    const response = await this.apiRestService.getGrandTournamentAlliances(
      date,
      division,
      page,
      subdivision,
      this.game,
    );
    void this.updateGenericParamsInUrl(
      { page: page, date: date, subdivision: subdivision, division: division, game: this.game },
      { page: 1, date: this.defaultDate, subdivision: 0, division: 5, game: this.serverGame() },
    );
    if (!response.success) {
      this.isDataLoading = false;
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000, 'error');
      return;
    }
    const responseContent = response.data;
    this.alliances = responseContent.event.alliances.map((alliance) => {
      return {
        ...alliance,
        disabled: String(alliance.alliance_id).endsWith('999'),
      };
    });
    this.division = responseContent.event.division;
    this.divisionRound = responseContent.event.division_round ?? null;
    this.subdivision = responseContent.event.subdivision;
    this.pagination = responseContent.pagination;
    this.isDataLoading = false;
  }

  public async changeDivision(division: number): Promise<void> {
    this.search = '';
    this.isSubDivisionFilterActivated = false;
    this.subdivision.current_subdivision = 0;
    await this.loadAlliances(division, 1);
  }

  public async filterBySubDivision(division: number, subdivision: number): Promise<void> {
    this.search = '';
    this.isSubDivisionFilterActivated = true;
    this.subdivision.current_subdivision = subdivision;
    await this.loadAlliances(division, 1, this.currentDate, subdivision);
  }

  public async clearSubDivisionFilter(): Promise<void> {
    this.search = '';
    this.isSubDivisionFilterActivated = false;
    this.subdivision.current_subdivision = 0;
    await this.loadAlliances(this.division.current_division ?? 5, 1, this.currentDate);
  }

  public navigateTo(page: number): void {
    if (this.search.trim() !== '') {
      void this.searchAlliance(this.search, page);
      return;
    }
    void this.loadAlliances(this.division.current_division, page);
  }

  public loadDate(date: string): void {
    this.currentDate = date;
    if (this.search.trim() !== '') {
      void this.searchAlliance(this.search, 1);
      return;
    }
    void this.loadAlliances(this.division.current_division, 1, date);
  }

  public previousPage(): void {
    const currentSubDivision = this.isSubDivisionFilterActivated ? this.subdivision.current_subdivision : undefined;
    if (this.pagination.current_page > 1) {
      if (this.search.trim() !== '') {
        void this.searchAlliance(this.search, this.pagination.current_page - 1);
        return;
      }
      void this.loadAlliances(
        this.division.current_division,
        this.pagination.current_page - 1,
        this.currentDate,
        currentSubDivision,
      );
    }
  }

  public nextPage(): void {
    const currentSubDivision = this.isSubDivisionFilterActivated ? this.subdivision.current_subdivision : undefined;
    if (this.pagination.current_page < this.pagination.total_pages) {
      if (this.search.trim() !== '') {
        void this.searchAlliance(this.search, this.pagination.current_page + 1);
        return;
      }
      void this.loadAlliances(
        this.division.current_division,
        this.pagination.current_page + 1,
        this.currentDate,
        currentSubDivision,
      );
    }
  }

  public async ngOnInit(): Promise<void> {
    const urlParameters = this.route.snapshot.queryParams;
    this.game = resolveEventGame(urlParameters['game'], this.serverService.isE4kServer());
    await this.openTournamentWithMyAlliance(urlParameters);
    this.isInLoading = false;
  }

  public async selectGame(game: EventGame): Promise<void> {
    if (game === this.game || this.isDataLoading) return;
    this.game = game;
    this.search = '';
    this.isSubDivisionFilterActivated = false;
    this.subdivision.current_subdivision = 0;
    this.alliances = [];
    this.myAlliance = null;
    this.isInLoading = true;
    await this.openTournamentWithMyAlliance({});
    if (this.isEventMissing) {
      void this.updateGenericParamsInUrl(
        { game: this.game, page: null, date: null, subdivision: null, division: null },
        { game: this.serverGame() },
      );
    }
    this.isInLoading = false;
  }

  public async showMyAllianceSubdivision(mine: MyAllianceStanding): Promise<void> {
    this.currentDate = mine.standing.date;
    this.division.current_division = mine.standing.division;
    await this.filterBySubDivision(mine.standing.division, mine.standing.subdivision);
  }

  public async analyzeMyAlliance(mine: MyAllianceStanding): Promise<void> {
    this.currentDate = mine.standing.date;
    await this.analyzeAlliance(mine.allianceId);
  }

  public isDisabledLink(allianceId: string): boolean {
    return allianceId.endsWith('999');
  }

  public async searchAlliance(alliance: string, page = 1): Promise<void> {
    this.search = alliance;
    this.isSubDivisionFilterActivated = false;
    if (this.search.trim() === '') {
      this.division.current_division = 5;
      await this.loadAlliances(this.division.current_division, page, this.currentDate);
      return;
    }
    this.division.current_division = 0;
    const response = await this.apiRestService.getGrandTournamentSearchAlliance(
      this.currentDate,
      this.search,
      page,
      this.game,
    );
    void this.updateGenericParamsInUrl(
      {
        page: page,
        date: this.currentDate,
        subdivision: this.subdivision.current_subdivision,
        division: this.division.current_division,
        game: this.game,
      },
      { page: 1, date: this.defaultDate, subdivision: 0, division: 5, game: this.serverGame() },
    );
    if (!response.success) {
      this.toastService.add(ErrorType.NO_ALLIANCE_FOUND, 5000, 'error');
      return;
    }
    this.alliances = response.data.alliances.map((alliance) => {
      return {
        ...alliance,
        disabled: String(alliance.alliance_id).endsWith('999'),
      };
    });
    this.pagination = response.data.pagination;
  }

  private async openTournamentWithMyAlliance(urlParameters: Params): Promise<void> {
    const myAlliance = this.loadMyAlliance();
    await Promise.race([myAlliance, new Promise((resolve) => setTimeout(resolve, MY_ALLIANCE_GRACE_MS))]);
    await this.openTournament(urlParameters);
  }

  private async loadMyAlliance(): Promise<void> {
    const game = this.game;
    const mine = await this.myStanding.allianceStanding('grand_tournament', game);
    if (mine && game === this.game) this.myAlliance = mine;
  }

  private async openTournament(urlParameters: Params): Promise<void> {
    const response = await this.apiRestService.getGrandTournamentDates(this.game);
    if (!response.success) {
      this.toastService.add(ErrorType.ERROR_OCCURRED, 5000, 'error');
      return;
    }
    this.events = response.data.events;
    const latestEvent = this.events.at(-1);
    // A universe with no recorded tournament is an empty page, not a failure
    this.isEventMissing = !latestEvent || latestEvent.dates.length === 0;
    if (this.isEventMissing) return;
    this.defaultDate = latestEvent?.dates.at(-1) ?? '';
    const page = urlParameters['page'] ? Number(urlParameters['page']) : 1;
    const subdivision = urlParameters['subdivision'] ? Number(urlParameters['subdivision']) : 0;
    const division = this.parseDivision(urlParameters['division']);
    const requestedEvent = this.eventOfDate(urlParameters['date']);
    this.currentDate = requestedEvent ? urlParameters['date'] : this.defaultDate;
    this.division.current_division = division;
    this.subdivision.current_subdivision = subdivision;
    this.isSubDivisionFilterActivated = subdivision > 0;
    await this.loadAlliances(division, page, this.currentDate, subdivision > 0 ? subdivision : undefined);
  }

  private serverGame(): EventGame {
    return resolveEventGame(undefined, this.serverService.isE4kServer());
  }

  private parseDivision(value: unknown): number {
    const division = Number(value);
    return division >= 1 && division <= this.divisionNames.length ? division : this.divisionNames.length;
  }

  private eventOfDate(date: string | undefined): { dates: string[]; event_id: number } | undefined {
    return date ? this.events.find((event) => event.dates.includes(date)) : undefined;
  }
}
