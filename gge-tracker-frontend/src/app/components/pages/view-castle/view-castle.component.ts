import { DecimalPipe, NgStyle } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  inject,
  OnInit,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { FilterComponent } from '@ggetracker-components/filter/filter.component';
import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { GuideVideosComponent } from '@ggetracker-components/guide-videos/guide-videos.component';
import { LoadingComponent } from '@ggetracker-components/loading/loading.component';
import { PaginationComponent } from '@ggetracker-components/pagination/pagination.component';
import { SearchbarComponent } from '@ggetracker-components/searchbar/searchbar.component';
import { ISelectItem, SelectComponent } from '@ggetracker-components/select/select.component';
import { SwitchComponent } from '@ggetracker-components/switch/switch.component';
import {
  ApiPlayerCastleDataMapped,
  ApiPlayerCastleDataResponse,
  ApiPlayerCastleNameResponse,
  ApiResponse,
  CastleType,
  ConstructionItem,
  ErrorType,
  IMappedBuildingElement,
  IMappedBuildingUnknownDataElement,
} from '@ggetracker-interfaces/empire-ranking';
import { IMappedBuildingWithGround } from '@ggetracker-interfaces/view-castle';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { ServerService } from '@ggetracker-services/server.service';
import { TranslatePipe } from '@ngx-translate/core';
import { LucideDynamicIcon } from '@lucide/angular';
import { LucideCastle } from '@ggetracker-components/icon/lucide-icons';
import { BuildingImgComponent } from './app-building-img/building-img.component';
import { CastleRosterComponent, RosterCastle, RosterPlayerPick } from './castle-roster/castle-roster.component';
import { CastleGround } from './castle-iso/castle-defence-layout';
import {
  buildingAssetFile,
  CastleIsoScene,
  CastleIsoSceneBuilder,
  IsoBuildingInput,
  IsoDefenceOwner,
} from './castle-iso/castle-iso-scene';
import { CastleIsoTooltip, CastleIsoViewComponent } from './castle-iso/castle-iso-view.component';
import { ViewCastleUtilities } from './view-castle-utilities';
import {
  CastleProductionEstimate,
  CastleProductionEstimator,
  ProducedResource,
  ResourceEstimate,
} from './castle-production-estimator';
import { formatThousands, punctuate } from '@ggetracker-services/text-format.utilities';
import Modal from 'bootstrap/js/src/modal.js';
import { PunctuationPipe } from '@ggetracker-pipes/punctuation.pipe';

type CastleFilterValue = number | string | null;

/** A raw value read out of the GGE building data blob, before formatting. */
type RawBuildingValue = number | string | boolean | null;

interface EffectLabel {
  text: string;
  template: string;
}

interface ProductionChip {
  key: string;
  label: string;
  icon: string;
  perHour: number;
  detail: string;
}

type CastleView = 'iso' | 'plan' | 'canvas' | 'grid';

interface CastleTile {
  label: string;
  icon: string;
  value: string;
  danger: boolean;
}

interface ConstructionEffect {
  effectId: string;
  effectTypeID: string;
  raw: string;
  value: number;
  name: string;
}

@Component({
  selector: 'app-view-castle',
  imports: [
    PunctuationPipe,
    PaginationComponent,
    CastleRosterComponent,
    TranslatePipe,
    DecimalPipe,
    LucideDynamicIcon,
    LoadingComponent,
    FormsModule,
    BuildingImgComponent,
    SwitchComponent,
    NgStyle,
    SelectComponent,
    FilterComponent,
    SearchbarComponent,
    CastleIsoViewComponent,
    GuideVideosComponent,
  ],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './view-castle.component.html',
  styleUrl: './view-castle.component.css',
})
export class ViewCastleComponent extends GenericComponent implements OnInit {
  private static readonly WALL_DEFENSE_CAPACITY_EFFECT_TYPE_ID = '12'; // defenseUnitAmountWallCapped
  private static readonly UNIT_WALL_ABSOLUTE_AMOUNT_EFFECT_TYPE_ID = '194'; // unitWallAbsoluteAmount
  private static readonly SIGHT_RADIUS_BONUS_EFFECT_TYPE_ID = '59'; // SightRadiusBonus
  private static readonly RARENESS_NAMES: Record<number, string> = {
    0: 'unique',
    1: 'common',
    2: 'rare',
    3: 'epic',
    4: 'legendary',
  };
  private static readonly RARENESS_COLORS: Record<number, number> = {
    0: 10_686_223,
    1: 8_816_262,
    2: 6_983_196,
    3: 9_058_259,
    4: 15_687_936,
  };

  /**
   * An array containing mapped building objects along with their associated ground information.
   * Each element represents a building and its corresponding ground data within the castle view.
   */
  public buildings: IMappedBuildingWithGround[] = [];
  /**
   * An array containing mapped building data along with their associated ground information.
   * Each element represents a building and its corresponding ground details within the castle view.
   */
  public grounds: IMappedBuildingWithGround[] = [];
  /**
   * Stores the previously selected building item with its ground mapping.
   *
   * This property is used to keep track of the last selected building in the view,
   * allowing for operations such as deselection or comparison with the currently selected item.
   *
   * @type {IMappedBuildingWithGround | null}
   * @see IMappedBuildingWithGround
   */
  public previousSelectedItem: IMappedBuildingWithGround | null = null;
  @ViewChild('mapCanvas', { static: false }) public canvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild(CastleIsoViewComponent) public isoView?: CastleIsoViewComponent<IMappedBuildingWithGround>;
  public buildingStyles: Record<string, Record<string, string>> = {};
  public allVisibleBuildings: IMappedBuildingWithGround[] = [];
  public visibleBuildings: IMappedBuildingWithGround[] = [];
  public selectedItem: IMappedBuildingWithGround | null = null;
  public currentActivatedEffects: string[] = [];
  public constructionTypes: ISelectItem[] = [];
  public regroupedEffects: { effectId: string; name: string; type: string; value: number }[] = [];
  public loadItem = false;
  public loadItemPlaceholder = false;
  public countFilterActivated = 0;
  public apiPath = ApiRestService.apiUrl;
  public calculatedCastleProperties = {
    playerName: '',
    castleName: '',
    castleType: '',
    positionX: 0,
    positionY: 0,
    level: '',
    sightRadius: 0,
    guardSize: 0,
    publicOrder: {
      base: 0,
      effects: 0,
    },
    wall: {
      base: 0,
      effects: 0,
    },
    sumMight: 0,
    placeOccupied: 0,
    placeNotOccupied: 0,
    nbFloors: 0,
    maxFloors: 20,
    nbFire: 0,
  };
  public filters: {
    isInDistrict: boolean;
    hasMaxLevel: boolean;
    upgradable: boolean;
    burnable: boolean;
    minLevel: CastleFilterValue;
    maxLevel: CastleFilterValue;
    sellPriceMin: CastleFilterValue;
    sellPriceMax: CastleFilterValue;
    mightMin: CastleFilterValue;
    mightMax: CastleFilterValue;
    fireDamageMin: CastleFilterValue;
    fireDamageMax: CastleFilterValue;
    publicOrderMin: CastleFilterValue;
    publicOrderMax: CastleFilterValue;
    constructionType: string | null;
    constructionItemsSlot1: string | null;
    constructionItemsSlot2: string | null;
    constructionItemsSlot3: string | null;
  } = {
    minLevel: null,
    maxLevel: null,
    sellPriceMin: null,
    sellPriceMax: null,
    isInDistrict: false,
    mightMin: null,
    mightMax: null,
    constructionType: null,
    hasMaxLevel: false,
    upgradable: false,
    constructionItemsSlot1: null,
    constructionItemsSlot2: null,
    constructionItemsSlot3: null,
    burnable: false,
    fireDamageMin: null,
    fireDamageMax: null,
    publicOrderMin: null,
    publicOrderMax: null,
  };
  public readonly Castle = LucideCastle;
  public cid: number | null = null;
  public equipments: { [key: string]: any }[] | null = null;
  public tooltip: { x: number; y: number; text: string } | null = null;
  public focusedBuildingIndex = -1;
  public itemsInDistricts: Record<number, IMappedBuildingWithGround[]> = {};
  public searchTerm = '';
  public sortColumn: string | null = null;
  public sortAsc = true;
  public pageSize = 7;
  public canvasWidth = window.innerWidth < 1000 ? window.innerWidth - 40 : 900;
  public canvasHeight = window.innerWidth < 1000 ? window.innerWidth - 40 : 900;
  public currentPage = 1;
  public totalPages = 1;
  public castles: ApiPlayerCastleNameResponse[] = [];
  public rosterCastles: RosterCastle[] = [];
  public castleOwner = '';
  public constructionItems: { [key: string]: ConstructionItem[] } = {};
  public castleObject: ApiPlayerCastleDataMapped | null = null;
  public search = '';
  public searchedPlayerId: number | null = null;
  public canvasReady = false;
  public productionChips: ProductionChip[] = [];
  public activeView: CastleView = 'iso';
  public sideTab: 'overview' | 'buildings' = 'overview';
  public castleTiles: CastleTile[] = [];
  public expandedChip: string | null = null;
  public readonly castleViews: { key: CastleView; icon: string; label: string }[] = [
    { key: 'iso', icon: 'fa-chess-rook', label: 'Vue en jeu' },
    { key: 'plan', icon: 'fa-layer-group', label: 'Plan' },
    { key: 'canvas', icon: 'fa-map', label: 'Carte' },
    { key: 'grid', icon: 'fa-border-all', label: 'Galerie' },
  ];
  public isoScene: CastleIsoScene<IMappedBuildingWithGround> | null = null;
  public isoFileName = 'castle';
  private readonly itemsJsonUrl = 'assets/items';
  private languageJsonData?: { [key: string]: string | string[] };
  private effects: Record<string, any>[] = [];
  private effectTypes: Record<string, any>[] = [];
  private effectCaps: Record<string, any>[] = [];
  private kingdomId = 0;
  private minX = 0;
  private minY = 0;
  private maxX = 0;
  private maxY = 0;
  private cellSize = 0;
  private offsetX = 0;
  private offsetY = 0;
  private translations = {
    Niveau: '',
    Oui: '',
    Tous: '',
    Non: '',
    Aucun: 'Aucun',
    Inconnu: '',
    'Ordre public': '',
    Brûlable: '',
    Destructible: '',
    Stockable: '',
    Puissance: '',
    Commentaires: '',
    Dimensions: '',
    'Prix de vente': '',
    'Espace dans le quartier': '',
    'Objets de construction': '',
  };
  private _filteredBuildings: IMappedBuildingWithGround[] = [];
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly serverService = inject(ServerService);

  constructor() {
    super();
    this.isInLoading = true;
  }

  public readonly describeIsoBuilding = (building: IMappedBuildingWithGround): CastleIsoTooltip => ({
    title: this.capitalizeFirstLetter(this.getBuildingName(building)),
    subtitle: `${this.translations['Niveau']} ${building.data['level']}`,
  });

  public readonly isoCategoryLabel = (category: string): string =>
    String(this.languageJsonData?.[category.toUpperCase()] ?? category);

  public async ngOnInit(): Promise<void> {
    const cid = this.route.snapshot.queryParamMap.get('analysis');
    this.cid = cid ? +cid : null;
    const kid = this.route.snapshot.queryParamMap.get('kid');
    const search = this.route.snapshot.queryParamMap.get('search');
    const playerId = this.route.snapshot.queryParamMap.get('player');
    await this.translateKeys();
    if (cid && !Number.isNaN(+cid)) {
      void this.openLinkedCastle(+cid, +(kid || 0));
    } else if (playerId && !Number.isNaN(+playerId)) {
      this.search = search ?? '';
      void this.searchPlayerById(+playerId);
    } else if (search) {
      this.search = search;
      void this.searchPlayer(search);
    } else {
      void this.fetchRandomCastles();
    }
    this.isInLoading = false;
    this.cdr.detectChanges();
  }

  public onSearchChange(): void {
    this.currentPage = 1;
    this.applyFilterAndSort();
  }

  public updateCdr(): void {
    this.cdr.detectChanges();
  }

  public getSkinFromUniqueId(castleJsonData: any, uniqueId: string): any {
    const equipment = castleJsonData.equipments.find((equip: any) => equip.equipmentID === uniqueId) || null;
    if (equipment) {
      return castleJsonData.worldmapskins.find((skin: any) => skin.skinID === equipment.skinID) || null;
    }
    return null;
  }

  public async searchPlayer(playerName: string): Promise<void> {
    this.clearAllParameters();
    this.searchedPlayerId = null;
    if (!playerName) {
      this.search = '';
      await this.router.navigate([], { queryParams: { search: null } });
      await this.fetchRandomCastles();
      return;
    }
    this.castleOwner = playerName;
    this.loadItemPlaceholder = true;
    await this.router.navigate([], { queryParams: { search: playerName } });
    this.search = playerName;
    await this.displayPlayerCastles(this.apiRestService.getCastlePlayerDataByName(playerName));
  }

  public async searchPlayerById(playerId: number): Promise<void> {
    this.clearAllParameters();
    this.searchedPlayerId = playerId;
    this.castleOwner = this.search;
    this.loadItemPlaceholder = true;
    await this.router.navigate([], { queryParams: { player: playerId, search: this.search || null } });
    await this.displayPlayerCastles(this.apiRestService.getCastlePlayerDataByPlayerId(playerId));
  }

  public formatValue(value: RawBuildingValue): string {
    if (typeof value === 'number') {
      value = Math.ceil(value);
    }
    return Number.isInteger(value) && value !== null ? formatThousands(value.toString()) : this.translations['Inconnu'];
  }

  public displayUnavailableCastleMessage(): void {
    const message = this.translateService.instant('server-not-available', {
      server: this.serverService.currentServer?.name,
    });
    this.toastService.add(message, 15_000, 'error');
  }

  /**
   * Helper function to construct the URL for a construction item image based on its name.
   * This function is called from HTML templates to dynamically generate the image source for construction items.
   * @param entry The construction item entry containing the name of the item.
   * @returns The URL of the construction item image.
   */
  public getConstructionUrl(entry: ConstructionItem): string {
    const basePath = ApiRestService.apiUrl + 'assets/common/';
    const name = String(entry['name']).trim().toLowerCase();
    return `${basePath}constructionitem${name}.png`;
  }

  /**
   * Helper function to construct the URL for a castle image based on its type, level, and equipment.
   * @param castle The castle data containing type, level, and equipment information.
   * @param displayEquipment A boolean flag indicating whether to display the equipment image if available.
   * @returns The URL of the castle image, which may include the equipment image if displayEquipment is true and equipment data is available.
   */
  public getSearchCastleImg(castle: ApiPlayerCastleNameResponse, displayEquipment = false): string {
    const basePath = ApiRestService.apiUrl + 'assets/images/';
    let path, level, eqName;
    switch (castle.type) {
      case CastleType.REALM_CASTLE:
      case CastleType.CASTLE: {
        path = 'keepbuilding';
        level = castle.keepLevel;
        eqName = 'castlemapobject';
        break;
      }
      case CastleType.CAPITAL: {
        path = 'capitalmapobject';
        break;
      }
      case CastleType.CITY: {
        path = 'metropolmapobject';
        break;
      }
      case CastleType.OUTPOST: {
        path = 'outpostmapobject';
        level = castle.keepLevel;
        break;
      }
    }
    if (displayEquipment && castle.equipment?.name) {
      const cleanName = castle.equipment?.name.toLowerCase().trim().replaceAll('-_', '');
      // Special case for sand outpost which has a specific icon in the game assets
      const suffix = castle.type === CastleType.OUTPOST && cleanName === 'sand' ? 'sand802icon' : cleanName;
      return `${basePath}${eqName ?? path}special${suffix}.png`;
    }
    const leaf = level ? `level${level}.png` : 'basic.png';
    return `${basePath}${path}${leaf}`;
  }

  public async updateFilters(): Promise<void> {
    const filteredItems = this.allVisibleBuildings.filter((item) => this.matchesFilters(item));
    this.countFilterActivated = Object.values(this.filters).filter(
      (value) => value !== null && value !== undefined && value !== false,
    ).length;
    this.visibleBuildings = filteredItems;
    this.applyFilterAndSort();
    this.cdr.detectChanges();
  }

  public isBuildingDistrict(entry: IMappedBuildingWithGround): boolean {
    return entry.data['isDistrict'] === '1';
  }

  /**
   * Helper function to retrieve all buildings that belong to the same district as the given building.
   * @param building The building for which to find other buildings in the same district. This building should have a 'districtTypeID' property in its data.
   * @returns An array of buildings that belong to the same district as the given building.
   */
  public getItemsInDistrict(building: IMappedBuildingWithGround): IMappedBuildingWithGround[] {
    if (this.isBuildingDistrict(building)) {
      const districtId = Number(building.data['districtTypeID']);
      return this.itemsInDistricts[districtId] || [];
    }
    return [];
  }

  /**
   * Helper function to construct the URL for a building image based on its name, type, group, and construction items.
   * This function is called from HTML templates to dynamically generate the image source for buildings in the castle view.
   * @param entry The building entry containing the name, type, group, and construction items of the building.
   * @returns The URL of the building image, which may vary based on the building's properties and construction items.
   */
  public getBuildingAssetUrl(entry: IMappedBuildingWithGround): string {
    const name = String(entry?.data?.['name']).trim().toLowerCase();
    const level = String(entry?.data?.['type']).trim().toLowerCase();
    const category = String(entry?.data?.['group']).trim().toLowerCase();
    const basePath = ApiRestService.apiUrl + 'assets/images/';
    let ressource;
    const levelIntWithoutLevel = Number.parseInt(level.replace('level', ''), 10);
    // This is a special case for walls, gates and towers which have a different naming convention
    // in the game assets based on their quality (basic/premium) instead of their level
    if (category === 'gate' || name === 'castlewall' || category === 'tower') {
      ressource = `${basePath}castlewall.png?level=${levelIntWithoutLevel}&type=${category}&quality=${name}`;
    } else if (name === 'basic' || name === 'premium') {
      ressource = `${basePath}${name}${category}classic.png?level=${levelIntWithoutLevel}`;
    } else {
      ressource = `${basePath}${name}${category}${level}.png`;
    }
    if (entry.constructionItems[0]) {
      const split = ressource.split('level');
      const name = String(entry.constructionItems[0]['name']).trim().toLowerCase();
      ressource = `${split[0]}${name}.png`;
    }
    return `${ressource}`;
  }

  /**
   * Helper function to parse the effects of a building and return them as a comma-separated string.
   * @param effects The effects of the building, which can be a string, number, boolean, or null.
   * @returns A comma-separated string of effects, or '-' if the effects are invalid or empty.
   */
  public parseEffects(effects: string | number | boolean | null): string {
    if (!effects || typeof effects !== 'string') return '-';
    try {
      const parsed = JSON.parse(effects);
      return Array.isArray(parsed) && parsed.length > 0 ? parsed.join(', ') : '-';
    } catch {
      return '-';
    }
  }

  /**
   * Helper function to construct the display name of a building based on its name, type, and group.
   * @param building The building for which to construct the display name
   * @returns The display name of the building, which is generated using a language key based on the building's properties.
   */
  public getBuildingName(building: IMappedBuildingWithGround): string {
    return this.getBuildingNameFromData(building.data);
  }

  /**
   * Helper function to construct the display name of a building based on its data properties.
   * @param data The building data containing the name, type, and group of the building.
   * @return The display name of the building, which is generated using a language key based on the building's data properties.
   */
  public getBuildingNameFromData(data: IMappedBuildingUnknownDataElement): string {
    return this.getLangKey(String(data?.['name']), String(data?.['type']), String(data?.['group']));
  }

  public capitalizeFirstLetter(value: string | number | boolean | null): string {
    return String(value).charAt(0).toUpperCase() + String(value).slice(1);
  }

  public goToPage(page: number): void {
    this.currentPage = Math.min(this.totalPages, Math.max(1, page));
  }

  public sortBy(column: string): void {
    if (this.sortColumn === column) {
      this.sortAsc = !this.sortAsc;
    } else {
      this.sortColumn = column;
      this.sortAsc = true;
    }
    this.applyFilterAndSort();
  }

  public updateSelectedItem(item: IMappedBuildingWithGround, updatePreviousItem?: IMappedBuildingWithGround): void {
    if (updatePreviousItem) {
      this.previousSelectedItem = updatePreviousItem;
    } else {
      this.previousSelectedItem = null;
    }
    this.selectedItem = item;
    document.querySelector('#viewItemModal')?.scrollTo(0, 0);
    this.cdr.detectChanges();
  }

  public getDefaultBoxUrl(index: number, type = 'common'): string {
    return `/assets/ci/${this.getBaseNameTextId(String(index))}_${type}.png`;
  }

  public get isoHighlight(): IMappedBuildingWithGround[] | null {
    return this.searchTerm.trim() || this.countFilterActivated > 0 ? this._filteredBuildings : null;
  }

  public onIsoBuildingSelected(building: IMappedBuildingWithGround): void {
    this.updateSelectedItem(building);
    const modal = document.querySelector('#viewItemModal');
    if (modal) Modal.getOrCreateInstance(modal).show();
  }

  public setActiveView(view: CastleView): void {
    this.activeView = view;
    this.cdr.detectChanges();
  }

  public locateInCastle(building: IMappedBuildingWithGround): void {
    if (this.activeView !== 'iso' && this.activeView !== 'plan') this.activeView = 'iso';
    this.cdr.detectChanges();
    document.querySelector('.castle-stage')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => this.isoView?.focusOn(building), 350);
  }

  /**
   * Adds an image to the canvas, at the center of the specified area.
   * @param ctx The canvas rendering context.
   * @param x The x-coordinate of the image.
   * @param y The y-coordinate of the image.
   * @param w The width of the image.
   * @param h The height of the image.
   * @param imgSrc The source URL of the image.
   */
  public addImgToCanvas(
    context: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    imgSource?: string,
  ): void {
    if (imgSource) {
      const img = new Image();
      img.src = imgSource;
      img.addEventListener('load', (): void => {
        context.drawImage(img, x + w / 2 - 16, y + h / 2 - 16, 30, 30);
      });
    }
  }

  public async onRosterPlayerPick(player: RosterPlayerPick): Promise<void> {
    this.search = player.name;
    await this.searchPlayerById(player.id);
  }

  public onRosterCastle(castle: ApiPlayerCastleNameResponse): void {
    if (castle.dummy) return;
    if (castle.isAvailable) {
      void this.onCastleClick(castle);
      return;
    }
    this.displayUnavailableCastleMessage();
  }

  public async onRosterShuffle(): Promise<void> {
    this.clearAllParameters();
    await this.fetchRandomCastles();
  }

  public async onCastleClick(castleData: ApiPlayerCastleNameResponse): Promise<void> {
    this.isInLoading = true;
    const cid = castleData.id;
    this.cid = cid;
    const isOpened = await this.fetchCastleData(+cid, +(castleData.kingdomId || 0), castleData.name);
    if (isOpened) {
      await this.router.navigate([], { queryParams: { analysis: cid, kid: castleData.kingdomId } });
    }
    this.cdr.detectChanges();
  }

  public async onBackButtonClick(): Promise<void> {
    const search = this.search || this.calculatedCastleProperties.playerName;
    this.search = search;
    if (this.searchedPlayerId) {
      await this.searchPlayerById(this.searchedPlayerId);
      return;
    }
    await this.router.navigate([], { queryParams: { analysis: null, search } });
    this.clearAllParameters();
    this.cdr.detectChanges();
    await this.searchPlayer(search);
  }

  public getSumBuildingSpecificItem(item: string): number {
    const object = this.castleObject;
    if (!object) return 0;
    const list = [...object.data.buildings, ...object.data.defenses, ...object.data.gates, ...object.data.towers];
    const sum = list.reduce((accumulator, entry) => {
      return accumulator + (Number(entry?.data?.[item]) || 0);
    }, 0);
    return sum;
  }

  public onClick(event: MouseEvent): void {
    if (!this.canvasReady) return;
    const hoveredBuilding = this.getBuildingAtMouseEvent(event);
    if (!hoveredBuilding) {
      this.tooltip = null;
      return;
    }
    this.selectBuilding(hoveredBuilding);
  }

  public onMouseMove(event: MouseEvent): void {
    if (!this.canvasReady) return;
    const hoveredBuilding = this.getBuildingAtMouseEvent(event);
    if (!hoveredBuilding) {
      this.tooltip = null;
      return;
    }
    this.showTooltipFor(hoveredBuilding, event.pageX, event.pageY);
  }

  public onCanvasKeydown(event: KeyboardEvent): void {
    if (!this.canvasReady) return;
    const walkable = this.navigableBuildings;
    if (walkable.length === 0) return;

    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      const count = walkable.length;
      if (this.focusedBuildingIndex < 0) {
        this.focusedBuildingIndex = step > 0 ? 0 : count - 1;
      } else {
        this.focusedBuildingIndex = (this.focusedBuildingIndex + step + count) % count;
      }
      this.showTooltipForFocusedBuilding(walkable[this.focusedBuildingIndex]);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const focused = walkable[this.focusedBuildingIndex];
      if (focused) this.selectBuilding(focused);
      return;
    }
    if (event.key === 'Escape') {
      this.tooltip = null;
      this.focusedBuildingIndex = -1;
    }
  }

  public onCanvasBlur(): void {
    this.tooltip = null;
    this.focusedBuildingIndex = -1;
  }

  public getSlotTypeName(slotTypeID: RawBuildingValue): string {
    if (!this.languageJsonData) {
      return '-';
    }
    slotTypeID = String(slotTypeID);
    switch (slotTypeID) {
      case '1': {
        return (this.languageJsonData['CI_PRIMARYSLOT'] as string) || '-';
      }
      case '0': {
        return (this.languageJsonData['CI_APPEARANCESLOT'] as string) || '-';
      }
      case '2': {
        return (this.languageJsonData['CI_SECONDARYSLOT'] as string) || '-';
      }
      default: {
        return '';
      }
    }
  }

  public get paginatedBuildings(): IMappedBuildingWithGround[] {
    const start = (this.currentPage - 1) * this.pageSize;
    return this._filteredBuildings.slice(start, start + this.pageSize);
  }

  public get galleryBuildings(): IMappedBuildingWithGround[] {
    return this._filteredBuildings;
  }

  private async displayPlayerCastles(request: Promise<ApiResponse<ApiPlayerCastleNameResponse[]>>): Promise<void> {
    const castleJsonData = await this.fetchCastleJsonItems();
    const castleResponse = await request;
    if (!castleResponse.success) {
      console.error('Failed to fetch player data:', castleResponse);
      this.toastService.add(ErrorType.NO_PLAYER_FOUND, 5000, 'error');
      this.loadItemPlaceholder = false;
      this.cdr.detectChanges();
      return;
    }
    this.setCastles(castleResponse.data, castleJsonData);
    this.isInLoading = false;
    this.loadItemPlaceholder = false;
    this.cdr.detectChanges();
  }

  private async openLinkedCastle(cid: number, kid: number): Promise<void> {
    if (await this.fetchCastleData(cid, kid)) return;
    await this.router.navigate([], { queryParams: {}, replaceUrl: true });
    await this.fetchRandomCastles();
  }

  private async fetchCastleData(cid: number, kid: number, castleName?: string): Promise<boolean> {
    this.kingdomId = kid;
    const castleResponse = await this.apiRestService.getCastlePlayerDataByCastleID(cid, kid);
    if (!castleResponse.success) {
      console.error('Failed to fetch castle data:', castleResponse);
      this.returnToRoster(this.castleFailureMessage(castleResponse.code, castleName));
      return false;
    }
    try {
      await this.mapCastleJson(castleResponse.data);
    } catch (error) {
      console.error('Failed to display castle data:', error);
      this.returnToRoster(ErrorType.ERROR_OCCURRED);
      return false;
    }
    this.cdr.detectChanges();
    return true;
  }

  private castleFailureMessage(code?: string, castleName?: string): string {
    if (code !== 'CASTLE_IN_RUINS') return ErrorType.ERROR_OCCURRED;
    const reason = this.translateService.instant('En ruines');
    return castleName ? `${castleName} - ${reason}` : reason;
  }

  private returnToRoster(message: string): void {
    this.cid = null;
    this.canvasReady = false;
    this.isInLoading = false;
    this.toastService.add(message, 5000, 'error');
    this.cdr.detectChanges();
  }

  private async fetchCastleJsonItems(): Promise<{ [key: string]: { [key: string]: string | number }[] }> {
    try {
      const response = await this.apiRestService.apiFetch<{ [key: string]: { [key: string]: string | number }[] }>(
        ApiRestService.apiUrl + this.itemsJsonUrl,
      );
      if (!response.success) {
        console.error('Error fetching castle JSON:', response.error);
        return {};
      }
      return response.data;
    } catch (error) {
      console.error('Error during fetch:', error);
      return {};
    }
  }

  private matchesFilters(item: IMappedBuildingWithGround): boolean {
    return this.matchesStateFilters(item) && this.matchesRangeFilters(item) && this.matchesSlotFilters(item);
  }

  private matchesStateFilters(item: IMappedBuildingWithGround): boolean {
    const filters = this.filters;
    const { positionX, positionY, inDistrictID } = item.building;
    if (filters.isInDistrict === true && (positionX >= 0 || positionY >= 0 || !inDistrictID)) return false;
    if (filters.hasMaxLevel === true && item.data['upgradeWodID']) return false;
    if (filters.upgradable === true && !item.data['upgradeWodID']) return false;
    if (filters.burnable === true && item.data['burnable'] == 0) return false;
    return !(filters.constructionType && item.data['buildingGroundType'] !== filters.constructionType);
  }

  private matchesRangeFilters(item: IMappedBuildingWithGround): boolean {
    const filters = this.filters;
    const sellPrice = item.data['sellC1'] ? Number(item.data['sellC1']) : null;
    return (
      this.withinRange(Number(item.data['level']), filters.minLevel, filters.maxLevel) &&
      this.withinRange(sellPrice, filters.sellPriceMin, filters.sellPriceMax) &&
      this.withinRange(Number(item.data['mightValue']), filters.mightMin, filters.mightMax) &&
      this.withinRange(item.building['damageFactor'] * 100, filters.fireDamageMin, filters.fireDamageMax) &&
      this.withinRange(Number(item.data['publicOrder']), filters.publicOrderMin, filters.publicOrderMax)
    );
  }

  private withinRange(value: number | null, min: CastleFilterValue, max: CastleFilterValue): boolean {
    if (min && (value === null || value < Number(min))) return false;
    return !(max && (value === null || value > Number(max)));
  }

  private matchesSlotFilters(item: IMappedBuildingWithGround): boolean {
    const filters = this.filters;
    return (
      this.matchesSlot(filters.constructionItemsSlot1, item.constructionItems[0]) &&
      this.matchesSlot(filters.constructionItemsSlot2, item.constructionItems[1]) &&
      this.matchesSlot(filters.constructionItemsSlot3, item.constructionItems[2])
    );
  }

  private matchesSlot(filter: string | null, slot: unknown): boolean {
    if (filter === 'assigned') return Boolean(slot);
    if (filter === 'unassigned') return !slot;
    return true;
  }

  private clearAllParameters(): void {
    this.itemsInDistricts = {};
    this.castles = [];
    this.rosterCastles = [];
    this.buildings = [];
    this.visibleBuildings = [];
    this.tooltip = null;
    this.canvasReady = false;
    this.cid = null;
    this.castleObject = null;
    this.isoScene = null;
    this.productionChips = [];
    this.castleTiles = [];
    this.calculatedCastleProperties = {
      playerName: '',
      castleName: '',
      castleType: '',
      positionX: 0,
      positionY: 0,
      level: '',
      sightRadius: 0,
      guardSize: 0,
      publicOrder: {
        base: 0,
        effects: 0,
      },
      wall: {
        base: 0,
        effects: 0,
      },
      sumMight: 0,
      placeOccupied: 0,
      placeNotOccupied: 0,
      nbFloors: 0,
      maxFloors: 20,
      nbFire: 0,
    };
    this.cdr.detectChanges();
  }

  private toMapped(entry: IMappedBuildingElement, isGround: boolean): IMappedBuildingWithGround {
    return { building: entry.building, data: entry.data, constructionItems: entry.constructionItems, isGround };
  }

  private addBuildingToDistrict(districtId: number, entry: IMappedBuildingWithGround): void {
    if (!this.itemsInDistricts[districtId]) {
      this.itemsInDistricts[districtId] = [];
    }
    this.itemsInDistricts[districtId].push(entry);
  }

  /**
   * Computes the grid metrics for the castle map based on the visible area defined by minX, minY, maxX, and maxY.
   * This sets `cellSize`, `offsetX`, and `offsetY` which are used to render the buildings on the canvas correctly.
   * @param canvas The HTML canvas element used to render the castle map.
   */
  private computeGridMetrics(canvas: HTMLCanvasElement): void {
    const visibleWidth = this.maxX - this.minX;
    const visibleHeight = this.maxY - this.minY;
    const cellSize = Math.min(canvas.width / visibleWidth, canvas.height / visibleHeight);
    const roundedTo2Decimals = Math.round(cellSize * 100) / 100;

    this.cellSize = roundedTo2Decimals;
    this.offsetX = (canvas.width - visibleWidth * roundedTo2Decimals) / 2;
    this.offsetY = (canvas.height - visibleHeight * roundedTo2Decimals) / 2;
  }

  /**
   * Computes the minimum and maximum X and Y coordinates for the castle map based on the positions and dimensions of the floor tiles.
   * It iterates through all the floor tiles, calculates their boundaries, and updates the min and max coordinates accordingly.
   * This sets the `minX`, `minY`, `maxX`, and `maxY` properties which define the visible area of the castle map.
   * @param marginCells An optional number of cells to add as a margin around the computed bounds, default is 3.
   */
  private computeMapBoundsFromFloor(marginCells = 3): void {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const floors = this.castleObject?.data.grounds || [];
    for (const tile of floors) {
      const { positionX, positionY, rotation } = tile.building;
      const widthElement = tile.data?.['width'] ?? '1';
      const heightElement = tile.data?.['height'] ?? '1';
      const originalWidth = Number.parseInt(String(widthElement));
      const originalHeight = Number.parseInt(String(heightElement));
      const width = rotation === 1 ? originalHeight : originalWidth;
      const height = rotation === 1 ? originalWidth : originalHeight;
      minX = Math.min(minX, positionX);
      minY = Math.min(minY, positionY);
      maxX = Math.max(maxX, positionX + width);
      maxY = Math.max(maxY, positionY + height);
    }
    this.minX = minX - marginCells;
    this.minY = minY - marginCells;
    this.maxX = maxX + marginCells;
    this.maxY = maxY + marginCells;
    this.canvasReady = true;
    this.cdr.detectChanges();
  }

  private getTotalMapArea(): number {
    const floors = this.castleObject?.data.grounds || [];
    return floors.reduce((total, floor) => {
      const { width, height } = floor.data;
      return total + Number(width) * Number(height);
    }, 0);
  }

  private getPlaceOccupiedByAllBuildings(): number {
    return this.buildings.reduce((total, entry) => {
      if (!entry) return total;
      if (entry.isGround || entry.building.inDistrictID !== -1) return total;
      const widthElement = entry.data?.['width'] ?? '1';
      const heightElement = entry.data?.['height'] ?? '1';
      const originalWidth = Number.parseInt(String(widthElement));
      const originalHeight = Number.parseInt(String(heightElement));
      const width = entry.building.rotation === 1 ? originalHeight : originalWidth;
      const height = entry.building.rotation === 1 ? originalWidth : originalHeight;
      return total + width * height;
    }, 0);
  }

  private drawBuildings(): void {
    this.computeGridMetrics(this.canvasRef.nativeElement);
    const context = this.canvasRef.nativeElement.getContext('2d');
    if (!context) return;
    const canvas = this.canvasRef.nativeElement;
    context.clearRect(0, 0, canvas.width, canvas.height);
    ViewCastleUtilities.drawFloorPerimeter(
      context,
      this.castleObject,
      this.offsetX,
      this.offsetY,
      this.minX,
      this.minY,
      this.cellSize,
    );
    for (const entry of this.buildings) {
      const { positionX, positionY, inDistrictID, rotation } = entry.building;
      if (positionX < 0 && positionY < 0 && inDistrictID) {
        this.addBuildingToDistrict(inDistrictID, entry);
        continue;
      }
      const widthElement = entry.data?.['width'] ?? '1';
      const heightElement = entry.data?.['height'] ?? '1';
      const originalWidth = Number.parseInt(String(widthElement));
      const originalHeight = Number.parseInt(String(heightElement));
      const width = rotation === 1 ? originalHeight : originalWidth;
      const height = rotation === 1 ? originalWidth : originalHeight;
      if (
        positionX + width < this.minX ||
        positionX > this.maxX ||
        positionY + height < this.minY ||
        positionY > this.maxY
      ) {
        continue;
      }
      const x = ViewCastleUtilities.roundedTo2Decimals(this.offsetX + (positionX - this.minX) * this.cellSize);
      const y = ViewCastleUtilities.roundedTo2Decimals(this.offsetY + (positionY - this.minY) * this.cellSize);
      const w = ViewCastleUtilities.roundedTo2Decimals(width * this.cellSize);
      const h = ViewCastleUtilities.roundedTo2Decimals(height * this.cellSize);
      if (entry.isGround) {
        const colors = ['#000000ff', '#3a2121ff'];
        context.fillStyle = colors[0];
        context.fillRect(x, y, w, h);
      } else {
        const nameElement = entry.data?.['name'] ?? 'Unknown';
        const [color] = ViewCastleUtilities.getItemColor(String(nameElement));
        ViewCastleUtilities.drawCellModern(context, x, y, w, h, color);
      }
    }
    this.cdr.detectChanges();
  }

  /**
   * Gets the public order value for a building,
   * prioritizing deco points if available, otherwise calculating it based on fusion level.
   * @param building Building data element
   * @returns Public order value for the building
   */
  private getPublicOrderOfBuilding(building: IMappedBuildingUnknownDataElement): number {
    if (building['decoPoints']) return Number.parseInt(String(building['decoPoints']));
    return this.getFusionLevelPublicOrder(String(building['initialFusionLevel']));
  }

  /**
   * Gets the public order value based on the fusion level of a building.
   * This is an ingame mechanic where higher fusion levels provide more public order.
   * The formula is : 100 + (fusion level * 5)
   * @param level Fusion level of the building
   * @returns Calculated public order value based on fusion level
   */
  private getFusionLevelPublicOrder(level: string | number): number {
    const parsedLevel = Number.parseInt(String(level));
    if (!Number.isNaN(parsedLevel)) {
      return 100 + parsedLevel * 5;
    }
    return 0;
  }

  private async fetchGgeLanguage(): Promise<{ [key: string]: string | string[] }> {
    try {
      const currentLanguage = this.langageService.getCurrentLang();
      const response = await this.apiRestService.apiFetch<{ [key: string]: string | string[] }>(
        ApiRestService.apiUrl + 'languages/' + currentLanguage,
      );
      if (!response.success) {
        console.error('Error fetching GGE language:', response.error);
        return {};
      }
      return response.data;
    } catch (error) {
      console.error('Error during fetch:', error);
      return {};
    }
  }

  /**
   * Generates the raw building name key used for localization lookup
   * This code is based on the observed patterns in the game's source
   * code and may need adjustments if the game's localization system changes.
   * @param bt Building type
   * @param ky Key
   * @param gp Group
   * @returns Raw building name key
   */
  private getRawBuildingName(bt: string, ky: string, gp: string): string {
    const r = [ky, bt, gp].map((s) => s.trim().toUpperCase());
    const k = ['LEVEL', 'NAME', '_', '-', '', 'MOAT', 'GATE', 'WALL', 'TOWER'];
    if (r[0].startsWith(k[0])) {
      r[0] = k[4];
    } else {
      r[0] += k[2];
    }
    if ([k[5], k[8]].includes(r[2])) {
      r[0] += r[2] + k[2];
    } else if (r[2] === k[6]) {
      r[1] = r[2];
    }
    return r[1] + k[2] + r[0] + k[1];
  }

  private getLangKey(buildingType: string, key: string, group: string): string {
    if (!buildingType || !key) return '-';
    const value = this.getRawBuildingName(buildingType, key, group);
    if (!this.languageJsonData) {
      return '-';
    }
    const target: string | string[] = this.languageJsonData[value];
    if (Array.isArray(target)) {
      return target[0] || '-';
    }
    return target || '-';
  }

  private getFormatedLevel(level: number, legendaryLevel: number): string {
    return level === 70 ? `${level}/${legendaryLevel}` : `${level}`;
  }

  private applyFilterAndSort(): void {
    let filtered = this.visibleBuildings;
    if (this.searchTerm.trim()) {
      const lower = this.searchTerm.toLowerCase();
      filtered = filtered.filter(
        (m) =>
          String(m.building.wodID).toLowerCase().includes(lower) ||
          String(m.data['translatedName']).toLowerCase().includes(lower) ||
          String(m.data['level']).toLowerCase().includes(lower) ||
          String(m.data['publicOrder']).toLowerCase().includes(lower) ||
          String((m.building.damageFactor * 100) / 1 + '%')
            .toLowerCase()
            .includes(lower) ||
          String(m.data['mightValue']).toLowerCase().includes(lower) ||
          String(m.data['width']).toLowerCase().includes(lower) ||
          String(m.data['height']).toLowerCase().includes(lower) ||
          String(m.building['internalID']).toLowerCase() === lower ||
          String(m.data['sellC1']).toLowerCase().includes(lower) ||
          String(m.data['comment1']).toLowerCase().includes(lower) ||
          String(m.data['comment2']).toLowerCase().includes(lower),
      );
    }
    const sortColumn = this.sortColumn;
    if (sortColumn) {
      const nestedColumn = sortColumn.split('.');
      filtered = [...filtered].sort((a, b) => {
        const aValue = nestedColumn.reduce<any>((object, key) => object?.[key], a) ?? '';
        const bValue = nestedColumn.reduce<any>((object, key) => object?.[key], b) ?? '';
        const type = typeof aValue;
        switch (type) {
          case 'string': {
            return (
              ('' + aValue).localeCompare('' + bValue, undefined, { sensitivity: 'base' }) * (this.sortAsc ? 1 : -1)
            );
          }
          case 'number': {
            return (aValue - bValue) * (this.sortAsc ? 1 : -1);
          }
          case 'boolean': {
            if (aValue === bValue) return 0;
            return (aValue ? 1 : -1) * (this.sortAsc ? 1 : -1);
          }
          default: {
            return 0;
          }
        }
      });
    }
    this.totalPages = Math.max(1, Math.ceil(filtered.length / this.pageSize));
    this._filteredBuildings = filtered;
  }

  private computeCastleProperties(): void {
    if (!this.castleObject) return;
    const allBuildings = [
      ...this.castleObject.data.buildings,
      ...this.castleObject.data.defenses,
      ...this.castleObject.data.gates,
      ...this.castleObject.data.towers,
    ];
    let sumMight = 0;
    let sumPublicOrder = 0;
    let wallCount = 0;
    let guardSize = 0;
    for (const entry of allBuildings) {
      sumMight += Number(entry?.data?.['mightValue']) || 0;
      sumPublicOrder += Number(entry?.data?.['publicOrder']) || 0;
      wallCount += Number(entry?.data?.['unitWallCount']) || 0;
      guardSize += Number(entry?.data?.['guardSize']) || 0;
    }
    const placeOccupied = this.getPlaceOccupiedByAllBuildings();
    this.calculatedCastleProperties = {
      playerName: this.castleObject.playerName ?? '-',
      castleName: this.castleObject.castleName ?? '-',
      castleType: this.getCastleType(this.castleObject.castleType),
      level: this.getFormatedLevel(this.castleObject.level, this.castleObject.legendaryLevel ?? 0),
      positionX: this.castleObject.positionX,
      positionY: this.castleObject.positionY,
      publicOrder: {
        base: this.calculatedCastleProperties?.publicOrder.base + sumPublicOrder,
        effects: this.calculatedCastleProperties?.publicOrder.effects,
      },
      sightRadius: this.calculatedCastleProperties?.sightRadius,
      sumMight,
      guardSize,
      wall: {
        base: this.calculatedCastleProperties?.wall.base + wallCount,
        effects: this.calculatedCastleProperties?.wall.effects,
      },
      placeOccupied,
      placeNotOccupied: this.getTotalMapArea() - placeOccupied,
      nbFloors: this.castleObject.data.grounds.length,
      maxFloors: this.calculatedCastleProperties?.maxFloors ?? 0,
      nbFire: this.getFireCount(),
    };
  }

  private mapCastleCategories(
    castleData: ApiPlayerCastleDataResponse,
    buildingItems: { [key: string]: string | number }[],
    result: ApiPlayerCastleDataMapped,
  ): void {
    for (const [category, data] of Object.entries(castleData.data)) {
      for (const [index, datum] of data.entries()) {
        const item = { ...datum, internalID: '#' + datum.objectID };
        const definition = buildingItems.find((object) => object['wodID'] === item.wodID);
        if (!definition) {
          console.warn(`Item with wodID ${item.wodID} not found in items.`);
          continue;
        }
        result.data[category as keyof typeof castleData.data][index] = {
          building: item,
          data: this.mapDataObject(definition),
          constructionItems: {},
        };
      }
    }
  }

  private attachConstructionItems(
    castleData: ApiPlayerCastleDataResponse,
    constructionItems: { [key: string]: string | number }[],
    result: ApiPlayerCastleDataMapped,
  ): { [key: string]: ConstructionItem[] } {
    const mappedConstructionItems: { [key: string]: ConstructionItem[] } = {};
    for (const [oid, elements] of Object.entries(castleData.constructionItems)) {
      for (const [cid] of elements) {
        const item = constructionItems.find((object) => object['constructionItemID'] === String(cid));
        if (!item) continue;
        const targetObject = result.data.buildings.find((g) => g?.building.objectID === Number(oid));
        if (!targetObject) continue;
        const object: IMappedBuildingUnknownDataElement = this.mapConstructionItemObject(item);
        targetObject['constructionItems'][item['slotTypeID'] as string] = object;
        mappedConstructionItems[oid] = mappedConstructionItems[oid] ?? [];
        mappedConstructionItems[oid].push(object);
      }
    }
    return mappedConstructionItems;
  }

  private async mapCastleJson(castleData: ApiPlayerCastleDataResponse): Promise<void> {
    const castleJsonData = await this.fetchCastleJsonItems();
    this.effects = castleJsonData['effects'];
    this.effectTypes = castleJsonData['effecttypes'];
    this.effectCaps = castleJsonData['effectCaps'] ?? [];
    this.languageJsonData = ViewCastleUtilities.upperAllKeys(await this.fetchGgeLanguage());
    const buildingItems = castleJsonData['buildings'];
    const constructionItems = castleJsonData['constructionItems'];
    const result: ApiPlayerCastleDataMapped = {
      ...castleData,
      data: {
        buildings: [],
        defenses: [],
        gates: [],
        grounds: [],
        towers: [],
      },
      constructionItems: [],
    };
    this.mapCastleCategories(castleData, buildingItems, result);
    this.constructionItems = this.attachConstructionItems(castleData, constructionItems, result);
    this.castleObject = result;
    this.regroupedEffects = [];
    const mappedGrounds = result.data.grounds.map((g) => this.toMapped(g, true));
    const mappedBuildings = result.data.buildings.map((b) => this.toMapped(b, false));
    this.grounds = mappedGrounds;
    this.buildings = [...mappedGrounds, ...mappedBuildings];
    this.visibleBuildings = [
      ...result.data.gates.map((g) => this.toMapped(g, false)),
      ...result.data.defenses.map((d) => this.toMapped(d, false)),
      ...mappedBuildings,
      ...result.data.towers.map((t) => this.toMapped(t, false)),
    ];
    const keepElement = this.visibleBuildings.filter((b) => b && String(b.data['name']) === 'Keep');
    this.visibleBuildings = [
      ...keepElement,
      ...this.visibleBuildings.filter((b) => b && String(b.data['name']) !== 'Keep'),
    ];
    this.applyFilterAndSort();
    this.computeCastleProperties();
    this.productionChips = this.buildProductionChips(this.estimateProduction(result));
    this.castleTiles = this.buildCastleTiles();
    this.isInLoading = false;
    this.cdr.detectChanges();
    this.computeMapBoundsFromFloor();
    this.allVisibleBuildings = [...this.visibleBuildings];
    const seenTypes = new Set<string>();
    this.constructionTypes = this.visibleBuildings
      .filter((b) => b.data['buildingGroundType'])
      .map((b) => ({ label: String(b.data['buildingGroundType']), value: String(b.data['buildingGroundType']) }))
      .filter(({ value }) => {
        if (seenTypes.has(value)) return false;
        seenTypes.add(value);
        return true;
      })
      .sort((a, b) => a.label.localeCompare(b.label));
    this.constructionTypes.unshift({ label: this.translations['Tous'], value: null });
    this.drawBuildings();
    this.isoScene = this.buildIsoScene(result);
    this.isoFileName = String(result.castleName || 'castle').replaceAll(/[^\w-]+/g, '_');
    this.cdr.detectChanges();
  }

  private buildCastleTiles(): CastleTile[] {
    const properties = this.calculatedCastleProperties;
    const wallSoldiers = properties.wall.base + (properties.wall.base * properties.wall.effects) / 100;
    return [
      { label: 'Puissance', icon: '/assets/might.png', value: this.formatValue(properties.sumMight), danger: false },
      {
        label: 'Ordre public',
        icon: '/assets/publicOrder.png',
        value: this.formatValue(properties.publicOrder.base + properties.publicOrder.effects),
        danger: false,
      },
      {
        label: 'Bâtiments en feu',
        icon: '/assets/fire2.png',
        value: String(properties.nbFire),
        danger: properties.nbFire > 0,
      },
      {
        label: 'Soldats sur les murs',
        icon: '/assets/unit_walls.webp',
        value: this.formatValue(wallSoldiers),
        danger: false,
      },
      {
        label: 'Zones occupées',
        icon: '/assets/construction.webp',
        value: this.formatValue(properties.placeOccupied),
        danger: false,
      },
      {
        label: 'Extensions du château',
        icon: '/assets/expansion.webp',
        value: `${properties.nbFloors}/${properties.maxFloors}`,
        danger: false,
      },
      {
        label: 'Détection',
        icon: '/assets/detection.webp',
        value: `+${this.formatValue(properties.sightRadius)}%`,
        danger: false,
      },
    ];
  }

  private buildIsoScene(castle: ApiPlayerCastleDataMapped): CastleIsoScene<IMappedBuildingWithGround> {
    const grounds: CastleGround[] = castle.data.grounds
      .filter(Boolean)
      .map((ground) => ({ x: ground.building.positionX, y: ground.building.positionY, ...this.footprintOf(ground) }));
    const buildings: IsoBuildingInput<IMappedBuildingWithGround>[] = this.buildings
      .filter((entry) => entry && !entry.isGround && entry.building.positionX >= 0 && entry.building.positionY >= 0)
      .map((entry) => ({
        id: entry.building.objectID,
        x: entry.building.positionX,
        y: entry.building.positionY,
        ...this.footprintOf(entry),
        rotation: entry.building.rotation,
        rotateType: entry.data['rotateType'] === undefined ? null : String(entry.data['rotateType']),
        file: buildingAssetFile(entry.data, this.appearanceName(entry)),
        category: String(entry.data['originalBuildingGroundType'] ?? ''),
        damage: Math.max(0, entry.building.damageFactor || 0),
        ref: entry,
      }));
    const wall = castle.data.defenses.find((entry) => entry && String(entry.data['name']) === 'Castlewall');
    const moat = castle.data.defenses.find((entry) => entry && String(entry.data['group']) === 'Moat');
    const gate = castle.data.gates.find(Boolean);
    const towers = castle.data.towers.filter(Boolean).sort((a, b) => a.building.objectID - b.building.objectID);
    const areaId = Number(String(this.cid ?? '').slice(0, -3)) || 0;
    return new CastleIsoSceneBuilder<IMappedBuildingWithGround>().build(this.kingdomId, areaId, grounds, buildings, {
      wallLevel: Number(wall?.data['level']) || 0,
      gateType: gate?.data['type']?.toString() ?? null,
      towerType: towers[0]?.data['type']?.toString() ?? null,
      ownedTowers: towers.length,
      moat: moat ? { name: String(moat.data['name']), type: String(moat.data['type']) } : null,
      wall: this.defenceOwner(wall),
      gate: this.defenceOwner(gate),
      moatOwner: this.defenceOwner(moat),
      towers: towers
        .map((tower) => this.defenceOwner(tower))
        .filter((owner): owner is IsoDefenceOwner<IMappedBuildingWithGround> => owner !== null),
    });
  }

  private defenceOwner(entry: IMappedBuildingElement | undefined): IsoDefenceOwner<IMappedBuildingWithGround> | null {
    // The table lists defences as their own mapped entries, so the iso view must hand back those same objects
    if (!entry) return null;
    const mapped = this.allVisibleBuildings.find((candidate) => candidate.building === entry.building);
    return mapped ? { ref: mapped, damage: Math.max(0, entry.building.damageFactor || 0) } : null;
  }

  private footprintOf(entry: IMappedBuildingElement): { width: number; height: number } {
    const width = Number(entry.data['width']) || 1;
    const height = Number(entry.data['height']) || 1;
    return entry.building.rotation === 1 ? { width: height, height: width } : { width, height };
  }

  private appearanceName(entry: IMappedBuildingWithGround): string | null {
    const appearance = entry.constructionItems['0'];
    return appearance?.['name'] ? String(appearance['name']) : null;
  }

  private estimateProduction(castle: ApiPlayerCastleDataMapped): CastleProductionEstimate {
    const { publicOrder } = this.calculatedCastleProperties;
    const { buildings, defenses, gates, towers } = castle.data;
    const estimator = new CastleProductionEstimator({
      publicOrder: publicOrder.base + publicOrder.effects,
      kingdomId: this.kingdomId,
      castleType: castle.castleType,
      effects: this.effects,
      effectCaps: this.effectCaps,
    });
    return estimator.estimate([...buildings, ...defenses, ...gates, ...towers].filter(Boolean));
  }

  private buildProductionChips(estimate: CastleProductionEstimate): ProductionChip[] {
    const labels: Record<ProducedResource, string> = {
      wood: 'Bois',
      stone: 'Pierre',
      food: 'Nourriture',
      honey: 'Miel',
      beef: 'Bœuf',
    };
    const alwaysShown = new Set<ProducedResource>(['wood', 'stone', 'food']);
    const chips: ProductionChip[] = [];
    for (const [resource, value] of Object.entries(estimate.resources) as [ProducedResource, ResourceEstimate][]) {
      if (!alwaysShown.has(resource) && value.perHour <= 0) continue;
      chips.push({
        key: resource,
        label: labels[resource],
        icon: this.productionIconUrl(resource === 'beef' ? 'beefproductionincrease' : `${resource}production`),
        perHour: value.perHour,
        detail: this.translateService.instant('castle-production-detail', {
          base: this.formatRounded(value.base),
          factor: estimate.publicOrderFactor.toFixed(2),
          boost: Math.round(value.boostPercent),
          flat: this.formatRounded(value.flatBonus),
        }),
      });
    }
    const meadChip = this.buildMeadChip(estimate);
    if (meadChip) chips.push(meadChip);
    return chips;
  }

  private buildMeadChip(estimate: CastleProductionEstimate): ProductionChip | null {
    const icon = this.productionIconUrl('meadproduction');
    const mead = estimate.mead;
    if (!mead) {
      if (estimate.meadWithoutBrewery <= 0) return null;
      return { key: 'mead', label: 'Hydromel', icon, perHour: estimate.meadWithoutBrewery, detail: '' };
    }
    const limit = mead.limitedBy ? this.translateService.instant(`castle-mead-limited-${mead.limitedBy}`) : '';
    return {
      key: 'mead',
      label: 'Hydromel (max)',
      icon,
      perHour: mead.perHourAtMax,
      detail: this.translateService.instant('castle-mead-detail', {
        level: mead.breweryLevel,
        workload: mead.maxWorkloadPercent,
        limit,
        honey: this.formatRounded(mead.honeyUsedAtMax),
        food: this.formatRounded(mead.foodUsedAtMax),
        full: this.formatRounded(mead.perHourAtFull),
      }),
    };
  }

  private formatRounded(value: number): string {
    return formatThousands(Math.round(value).toString());
  }

  private productionIconUrl(asset: string): string {
    return `${ApiRestService.apiUrl}assets/common/constructionitem${asset}.png`;
  }

  private async translateKeys(): Promise<void> {
    const keys = Object.keys(this.translations) as (keyof typeof this.translations)[];
    const values = await Promise.all(keys.map((key) => this.translateService.get(key).toPromise()));
    for (const [index, key] of keys.entries()) {
      this.translations[key] = values[index];
    }
  }

  private async fetchRandomCastles(): Promise<void> {
    this.castleOwner = '';
    this.loadItemPlaceholder = true;
    this.cdr.detectChanges();
    const [castleJsonData, castleResponse] = await Promise.all([
      this.fetchCastleJsonItems(),
      this.apiRestService.getRandomCastles(),
    ]);
    this.loadItemPlaceholder = false;
    if (castleResponse.success) this.setCastles(castleResponse.data, castleJsonData);
    this.cdr.detectChanges();
  }

  private setCastles(
    castles: ApiPlayerCastleNameResponse[],
    castleJsonData: { [key: string]: { [key: string]: string | number }[] },
  ): void {
    this.castles = castles.map((castle) => ({
      ...castle,
      equipment: castle.equipmentUniqueIdSkin
        ? this.getSkinFromUniqueId(castleJsonData, String(castle.equipmentUniqueIdSkin))
        : null,
    }));
    this.rosterCastles = this.castles.map((castle) => ({
      castle,
      image: this.getSearchCastleImg(castle, true),
      typeLabel: this.getCastleType(castle.type),
    }));
  }

  private get navigableBuildings(): IMappedBuildingWithGround[] {
    return this.buildings
      .filter((b) => b && !b.isGround)
      .sort((a, b) => a.building.positionY - b.building.positionY || a.building.positionX - b.building.positionX);
  }

  private showTooltipForFocusedBuilding(focused: IMappedBuildingWithGround | undefined): void {
    if (!focused) {
      this.tooltip = null;
      return;
    }
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width / canvas.width;
    const scaleY = rect.height / canvas.height;
    const canvasX = this.offsetX + (focused.building.positionX - this.minX) * this.cellSize;
    const canvasY = this.offsetY + (focused.building.positionY - this.minY) * this.cellSize;
    this.showTooltipFor(
      focused,
      rect.left + window.scrollX + canvasX * scaleX,
      rect.top + window.scrollY + canvasY * scaleY,
    );
  }

  private selectBuilding(building: IMappedBuildingWithGround): void {
    this.searchTerm = '#' + building.building.objectID;
    this.applyFilterAndSort();
    this.sideTab = 'buildings';
    this.currentPage = 1;
    this.cdr.detectChanges();
    document.querySelector('.castle-side')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  private showTooltipFor(hoveredBuilding: IMappedBuildingWithGround, pageX: number, pageY: number): void {
    const districtItems = this.getItemsInDistrict(hoveredBuilding);
    const name = this.capitalizeFirstLetter(this.getBuildingName(hoveredBuilding));
    const objectID = hoveredBuilding.building?.objectID;
    const dimensions = `${hoveredBuilding.data?.['width']}x${hoveredBuilding.data?.['height']}`;
    const burnableFlag = hoveredBuilding?.data?.['burnable'];
    const burnable =
      burnableFlag === undefined || Number.parseInt(String(burnableFlag))
        ? this.translations['Oui']
        : this.translations['Non'];
    let info = [
      `<b>${name === '-' ? 'OID:' + objectID : name}</b> (${this.translations['Niveau']} ${hoveredBuilding.data?.['level']})`,
      '',
      `<b>${this.translations['Ordre public']}:</b> ${this.formatValue(Number(hoveredBuilding?.data['publicOrder'])) ?? this.translations['Inconnu']}`,
      `<b>${this.translations['Brûlable']}:</b> ${burnable}`,
      `<b>${this.translations['Puissance']}:</b> ${this.formatValue(Number.parseInt(String(hoveredBuilding?.data?.['mightValue']))) ?? this.translations['Inconnu']}`,
      `<b>${this.translations['Commentaires']}:</b> ${
        hoveredBuilding?.data?.['comment1'] ?? ''
      }${hoveredBuilding?.data?.['comment2'] ? ', ' + (hoveredBuilding?.data?.['comment2'] ?? this.translations['Aucun']) : ''}`,
      `<b>${this.translations['Dimensions']}:</b> ${dimensions}`,
      `<b>${this.translations['Prix de vente']}:</b> ${this.formatValue(Number.parseInt(String(hoveredBuilding?.data?.['sellC1']))) ?? this.translations['Inconnu']}`,
    ];

    if (districtItems.length > 0) {
      info.push(`<br><b>${this.translations['Espace dans le quartier']}: (${districtItems.length})</b>`);
      for (const item of districtItems) {
        info.push(
          `- ${this.capitalizeFirstLetter(this.getBuildingName(item))} (${this.translations['Niveau']} ${item.data?.['level']})`,
        );
      }
    }
    const constructionItems = Object.values(hoveredBuilding.constructionItems);
    info.push(`<br><b>${this.translations['Objets de construction']}: (${constructionItems.length})</b>`);
    const sortedConstructionItemsBySlotTypeID = [...constructionItems].sort((a, b) => {
      const slotA = Number(a['slotTypeID']);
      const slotB = Number(b['slotTypeID']);
      if (slotA === slotB) return 0;
      if (slotA === 1) return -1;
      if (slotB === 1) return 1;
      return slotA - slotB;
    });
    for (const item of sortedConstructionItemsBySlotTypeID) {
      const slotTypeName = this.getSlotTypeName(Number(item['slotTypeID']));
      info.push(
        `- ${slotTypeName} : ${this.capitalizeFirstLetter(String(item['translatedName']))} (${this.translations['Niveau']} ${item['level']})`,
      );
    }

    info = info.filter((item) => item !== null);

    this.tooltip = {
      x: pageX + 10,
      y: pageY + 10,
      text: info.join('<br>'),
    };
    const tooltipElement = globalThis.document.querySelector('#tooltip') as HTMLElement | null;
    const tooltipHeight = tooltipElement?.offsetHeight || 0;
    const tooltipWidth = (tooltipElement?.offsetWidth || 0) + 16;
    if (tooltipHeight + 30 + pageY > window.innerHeight && this.tooltip)
      this.tooltip.y = window.innerHeight - tooltipHeight - 10;
    if (this.tooltip && this.tooltip.x + tooltipWidth > window.innerWidth) {
      this.tooltip.x = window.innerWidth - tooltipWidth - 10;
    }
  }

  private getBuildingAtMouseEvent(event: MouseEvent): IMappedBuildingWithGround | null {
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const canvasX = (event.clientX - rect.left) * scaleX;
    const canvasY = (event.clientY - rect.top) * scaleY;
    const cellX = Math.floor((canvasX - this.offsetX) / this.cellSize) + this.minX;
    const cellY = Math.floor((canvasY - this.offsetY) / this.cellSize) + this.minY;
    return this.getBuildingAtCell(cellX, cellY);
  }

  private getBuildingAtCell(cellX: number, cellY: number): IMappedBuildingWithGround | null {
    return (
      this.buildings.find((b) => {
        if (!b || b.isGround) return false;
        const { positionX: x, positionY: y, rotation } = b.building;
        const originalW = Number.parseInt(String(b.data?.['width']));
        const originalH = Number.parseInt(String(b.data?.['height']));
        const w = rotation === 1 ? originalH : originalW;
        const h = rotation === 1 ? originalW : originalH;
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) return false;
        return cellX >= x && cellX < x + w && cellY >= y && cellY < y + h;
      }) ?? null
    );
  }

  private mapDataObject(data: IMappedBuildingUnknownDataElement): IMappedBuildingUnknownDataElement {
    if (!this.languageJsonData) throw new Error('Language JSON data is not loaded');
    const effects: string[] = this.getAreaSpecificEffects(data);
    return {
      ...data,
      mightValue: Number(data['mightValue']) || 0,
      level: Number(data['level']) || 0,
      publicOrder: this.getPublicOrderOfBuilding(data),
      translatedName: this.capitalizeFirstLetter(this.getBuildingNameFromData(data)),
      effects: JSON.stringify(effects),
      totalwidth: (Number(data['width']) || 0) * (Number(data['height']) || 0),
      buildingGroundType: String(this.languageJsonData[String(data['buildingGroundType'])] ?? '-'),
      originalBuildingGroundType: String(data['buildingGroundType'] ?? '-'),
    };
  }

  private getBaseNameTextId(slotTypeID: string): string | null {
    switch (slotTypeID) {
      case '0': {
        return 'ci_appearance';
      }
      case '1': {
        return 'ci_primary';
      }
      case '2': {
        return 'ci_secondary';
      }
    }
    return null;
  }

  private getBoxUrl(data: IMappedBuildingUnknownDataElement): string {
    return `/assets/ci/${this.getBaseNameTextId(String(data['slotTypeID']))}_${ViewCastleComponent.RARENESS_NAMES[Number(data['rarenessID'])] || 'unknown'}.png`.toLowerCase();
  }

  private toHex(value: number): string {
    return '#' + value.toString(16).padStart(6, '0');
  }

  private mapConstructionItemObject(data: IMappedBuildingUnknownDataElement): IMappedBuildingUnknownDataElement {
    try {
      if (!this.languageJsonData) {
        throw new Error('Language JSON data is not loaded');
      }
      const effects = [
        ...this.decoPointsEffects(data),
        ...this.legacyFieldEffects(data),
        ...this.declaredEffects(data),
      ];
      this.regroupConstructionEffects(effects);
      return this.describeConstructionItem(data, effects);
    } catch (error) {
      console.error('Error in transformData:', error);
      return { ...data, effect: null };
    }
  }

  private decoPointsEffects(data: IMappedBuildingUnknownDataElement): ConstructionEffect[] {
    if (!data['decoPoints']) return [];
    const raw = this.languageJsonData!['ci_effect_decoPoints'.toUpperCase()] as string;
    this.calculatedCastleProperties.publicOrder.effects += Number(data['decoPoints']);
    return [
      {
        effectId: 'decoPoints',
        effectTypeID: 'decoPoints',
        raw,
        value: Number(data['decoPoints']),
        name: raw.replace('{0}', String(data['decoPoints'])),
      },
    ];
  }

  private legacyFieldEffects(data: IMappedBuildingUnknownDataElement): ConstructionEffect[] {
    const effects: ConstructionEffect[] = [];
    for (const [key] of this.getLegacyEffects()) {
      if (data[key] === undefined) continue;
      const count = data[key];
      const raw = this.languageJsonData![('ci_effect_' + key).toUpperCase()] as string;
      effects.push({
        effectId: key,
        effectTypeID: key,
        raw,
        value: Number(count),
        name: raw.replace('{0}', String(count)),
      });
    }
    return effects;
  }

  private declaredEffects(data: IMappedBuildingUnknownDataElement): ConstructionEffect[] {
    const splittedEffects = data['effects'] ? String(data['effects']).split(',') : [];
    const effects: ConstructionEffect[] = [];
    for (const splittedEffect of splittedEffects) {
      if (!splittedEffect) continue;
      const [effectId, effectValue] = splittedEffect.split('&');
      const effectCode = this.effects.find((effect) => effect['effectID'] === effectId);
      effects.push({
        effectId: effectCode?.['effectID'] || 'unknown',
        effectTypeID: effectCode?.['effectTypeID'] || 'unknown',
        ...this.describeDeclaredEffect(effectCode?.['name'], effectValue),
      });
    }
    return effects;
  }

  private describeDeclaredEffect(
    key: string | undefined,
    effectValue: string,
  ): { raw: string; value: number; name: string } {
    const description = this.languageJsonData![('equip_effect_description_' + key).toUpperCase()] as string;
    if (description) {
      return { raw: description, value: Number(effectValue), name: description.replace('{0}', String(effectValue)) };
    }
    const ciEffect = this.languageJsonData![('ci_effect_' + key).toUpperCase()] as string;
    if (ciEffect) {
      return { raw: ciEffect, value: Number(effectValue), name: ciEffect.replace('{0}', String(effectValue)) };
    }
    const target = effectValue.split('+');
    const composite = this.languageJsonData![('ci_effect_' + key + '_' + target[0]).toUpperCase()] as string;
    return { raw: composite, value: Number(target[1]), name: composite.replace('{0}', String(target[1])) };
  }

  private regroupConstructionEffects(effects: ConstructionEffect[]): void {
    for (const effect of effects) {
      const name = this.capitalizeFirstLetter(
        String(effect.raw)
          .trim()
          .replaceAll(/\+?-?{0\}%?\s*/g, '')
          .toLowerCase(),
      );
      if (effect.effectTypeID === ViewCastleComponent.UNIT_WALL_ABSOLUTE_AMOUNT_EFFECT_TYPE_ID) {
        this.addWallEffect(effect);
      }
      const existing = this.regroupedEffects.find(
        (regrouped) => regrouped.effectId == effect.effectId || effect.name === name,
      );
      if (existing) {
        existing.value += Number(effect.value) || 0;
      } else {
        this.regroupedEffects.push({
          name,
          effectId: effect.effectId || 'unknown',
          type: String(effect.raw).includes('%') ? 'percentage' : 'flat',
          value: Number(effect.value) || 0,
        });
      }
    }
  }

  private addWallEffect(effect: ConstructionEffect): void {
    if (String(effect.raw).includes('%')) {
      this.calculatedCastleProperties.wall.effects +=
        (this.calculatedCastleProperties.wall.base * Number(effect.value)) / 100;
    } else {
      this.calculatedCastleProperties.wall.base += Number(effect.value) || 0;
    }
  }

  private describeConstructionItem(
    data: IMappedBuildingUnknownDataElement,
    effects: ConstructionEffect[],
  ): IMappedBuildingUnknownDataElement {
    const rarenessId = Number(data['rarenessID']);
    const mappedEffectNames = effects.map((effect) => effect.name).join(', ');

    return {
      ...data,
      isPremium: data['isPremium'] === '1',
      slotTypeName: this.getSlotTypeName(data['slotTypeID']),
      slotTypeID: Number(data['slotTypeID']) || 0,
      level: String(data['slotTypeID']) === '0' ? '1' : Number(data['level']),
      rarenessName: String(
        this.languageJsonData![
          ('equipment_rarity_' + ViewCastleComponent.RARENESS_NAMES[rarenessId] || 'unknown').toUpperCase()
        ],
      ),
      rarenessColor: this.toHex(ViewCastleComponent.RARENESS_COLORS[rarenessId] || 0),
      translatedName: String(
        this.languageJsonData![
          (this.getBaseNameTextId(String(data['slotTypeID'])) + '_' + data['name'] || 'unknown').toUpperCase()
        ],
      ),
      boxUrl: this.getBoxUrl(data),
      effect: mappedEffectNames || null,
    };
  }

  private getLegacyEffects(): [string, boolean][] {
    return [
      ['unitWallCount', false],
      ['recruitSpeedBoost', true],
      ['woodStorage', false],
      ['stoneStorage', false],
      ['ReduceResearchResourceCosts', true],
      ['Stoneproduction', false],
      ['Woodproduction', false],
      ['Foodproduction', false],
      ['foodStorage', false],
      ['unboostedFoodProduction', false],
      ['defensiveToolsSpeedBoost', true],
      ['defensiveToolsCostsReduction', true],
      ['meadStorage', false],
      ['recruitCostReduction', true],
      ['honeyStorage', false],
      ['hospitalCapacity', false],
      ['healSpeed', true],
      ['marketCarriages', false],
      ['XPBoostBuildBuildings', true],
      ['stackSize', false],
      ['glassStorage', false],
      ['Glassproduction', false],
      ['ironStorage', false],
      ['Ironproduction', false],
      ['coalStorage', false],
      ['Coalproduction', false],
      ['oilStorage', false],
      ['Oilproduction', false],
      ['offensiveToolsCostsReduction', true],
      ['feastCostsReduction', true],
      ['Meadreduction', true],
      ['surviveBoost', true],
      ['unboostedStoneProduction', false],
      ['unboostedWoodProduction', false],
      ['offensiveToolsSpeedBoost', true],
      ['espionageTravelBoost', true],
    ];
  }

  private getFireCount(): number {
    return this.visibleBuildings.filter((b) => b.building.damageFactor > 0).length;
  }

  private getAreaSpecificEffects(data: IMappedBuildingUnknownDataElement): string[] {
    const areaSpecificEffects = data['areaSpecificEffects'];
    if (!this.languageJsonData || typeof areaSpecificEffects !== 'string' || !areaSpecificEffects) {
      return [];
    }

    const labels: string[] = [];
    for (const rawEffect of areaSpecificEffects.split(',')) {
      const [id, value] = rawEffect.split('&');
      const effect = this.effects.find((candidate) => candidate['effectID'] === id);
      if (!effect) {
        console.warn(`Effect with ID ${id} not found in effects.`);
        continue;
      }

      const label = this.resolveEffectLabel(effect, value);
      if (!label) {
        console.warn(
          `Effect name for ${effect['name']} not found in language data.`,
          this.findEffectType(effect),
          data,
          value,
        );
        continue;
      }

      labels.push(label.text);
      this.accumulateEffect(effect, value, label);
    }
    return labels;
  }

  private findEffectType(effect: Record<string, any>): Record<string, any> | undefined {
    return this.effectTypes.find((effectType) => effectType['effectTypeID'] === effect['effectTypeID']);
  }

  private resolveEffectLabel(effect: Record<string, any>, value: string): EffectLabel | null {
    const tries = ['effect_name_' + effect['name'], 'equip_effect_description_' + effect['name']];
    for (const tryKey of tries) {
      const template = this.languageJsonData![tryKey.toUpperCase()] as string;
      if (!template) continue;
      const text = this.formatEffectLabel(effect, template, value);
      if (text) return { text, template };
    }
    return this.resolveCompositeEffectLabel(effect, value);
  }

  private formatEffectLabel(effect: Record<string, any>, template: string, value: string): string | null {
    const typeName = this.findEffectType(effect)!['name'];
    const ciEffectName = this.languageJsonData![('ci_effect_' + typeName).toUpperCase()];
    if (ciEffectName) return String(ciEffectName).replace('{0}', value);

    const target = value.split('+');
    if (target.length === 2) {
      return (this.languageJsonData![('ci_effect_' + typeName + '_' + target[0]).toUpperCase()] as string) ?? null;
    }
    if (template.includes('{0}')) return String(template).replace('{0}', value);

    const sign = Number(value) > 0 ? '+' : '-';
    const isFlatAmount = String(effect['name']).includes('Unboosted') || String(effect['name']).includes('Amount');
    const label = punctuate(String(template), ':', this.langageService.getCurrentLang());
    return label + ' ' + sign + value + (isFlatAmount ? '' : '%');
  }

  private resolveCompositeEffectLabel(effect: Record<string, any>, value: string): EffectLabel | null {
    const target = value.split('+');
    if (target.length !== 2) return null;
    const typeName = this.findEffectType(effect)!['name'];
    const template = this.languageJsonData![('ci_effect_' + typeName + '_' + target[0]).toUpperCase()] as string;
    if (!template) return null;
    return { text: String(template).replace('{0}', target[1]), template };
  }

  private accumulateEffect(effect: Record<string, any>, value: string, label: EffectLabel): void {
    const parsedName = label.template
      .toLowerCase()
      .replaceAll(/\+?-?{0\}%?\s*/g, '')
      .trim();
    const item = {
      name: this.capitalizeFirstLetter(parsedName),
      effectId: effect['effectID'],
      value: Number(value),
      type: label.text.includes('%') ? 'percentage' : 'flat',
    };

    if (effect['effectTypeID'] === ViewCastleComponent.WALL_DEFENSE_CAPACITY_EFFECT_TYPE_ID) {
      this.calculatedCastleProperties.wall.effects += Number(value);
    } else if (effect['effectTypeID'] === ViewCastleComponent.SIGHT_RADIUS_BONUS_EFFECT_TYPE_ID) {
      this.calculatedCastleProperties.sightRadius += Number(value);
    }

    const existing = this.regroupedEffects.find(
      (candidate) => candidate.name === item.name && candidate.effectId === item.effectId,
    );
    if (existing) {
      existing.value += item.value;
    } else {
      this.regroupedEffects.push(item);
    }
  }
}
