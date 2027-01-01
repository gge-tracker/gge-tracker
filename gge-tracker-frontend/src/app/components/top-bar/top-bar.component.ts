import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  inject,
  input,
  ViewChild,
} from '@angular/core';
import { SidebarService } from '@ggetracker-services/sidebar.service';
import { IconComponent } from '@ggetracker-components/icon/icon.component';
import { EventBellComponent } from '@ggetracker-components/event-feed/event-bell.component';
import { ServerPickerComponent } from '@ggetracker-components/server-picker/server-picker.component';

import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { UtilitiesService } from '@ggetracker-services/utilities.service';
import { RouterModule } from '@angular/router';
import { LanguageService, SiteLanguage } from '@ggetracker-services/language.service';

@Component({
  selector: 'app-top-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [EventBellComponent, IconComponent, ServerPickerComponent, FormsModule, TranslatePipe, RouterModule],
  templateUrl: './top-bar.component.html',
  styleUrls: ['./top-bar.component.css'],
})
export class TopBarComponent implements AfterViewInit {
  @ViewChild('languageToggle') public languageToggle?: ElementRef<HTMLButtonElement>;
  public sidebarBtn = input<boolean>(true);
  public discordMemberCount = 0;
  public languageService = inject(LanguageService);
  public searchQuery: string = '';
  public languageQuery: string = '';
  public sidebarOpen = false;
  private readonly sidebarService = inject(SidebarService);
  private readonly utilitiesService = inject(UtilitiesService);
  private listener?: (event: PointerEvent) => void;
  private readonly cdr = inject(ChangeDetectorRef);

  constructor() {
    this.utilitiesService.data$.subscribe((data) => {
      this.discordMemberCount = data?.discord_member_count || 0;
    });
    this.sidebarService.isSidebarOpen$.subscribe((open) => {
      this.sidebarOpen = open;
      this.cdr.markForCheck();
    });
  }

  public isSidebarOpen(): boolean {
    return this.sidebarOpen;
  }

  public ngAfterViewInit(): void {
    this.listener = this.handlePointerDown.bind(this);
    document.addEventListener('pointerdown', this.listener, { capture: true });
    this.cdr.markForCheck();
  }

  public toggleSidebar(): void {
    this.sidebarService.toggleSidebar();
    this.cdr.markForCheck();
  }
  public onSearchChange(): void {
    this.sidebarService.setSearchQuery(this.searchQuery);
  }

  @ViewChild('languageSearch') public set languageSearch(input: ElementRef<HTMLInputElement> | undefined) {
    input?.nativeElement.focus();
  }

  public toggleLanguageMenu(): void {
    this.languageQuery = '';
    this.sidebarService.toggleLanguageMenu();
    this.cdr.markForCheck();
  }

  public get filteredLanguages(): SiteLanguage[] {
    return this.languageService.searchLangs(this.languageQuery);
  }

  public selectFirstLanguage(): void {
    const first = this.filteredLanguages[0];
    if (first) this.selectLanguage(first.code);
  }

  public onLanguagePanelKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this.sidebarService.closeLanguageMenu();
      this.languageToggle?.nativeElement.focus();
      this.cdr.markForCheck();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const panel = event.currentTarget as HTMLElement;
    const focusable = [
      ...(panel.querySelectorAll<HTMLElement>('.lang-search-input, .lang-option') as unknown as Iterable<HTMLElement>),
    ];
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    focusable[(index + step + focusable.length) % focusable.length]?.focus();
    event.preventDefault();
  }

  public isLanguageMenuOpen(): boolean {
    return this.sidebarService.isLanguageMenuOpen();
  }

  public isDevMode(): boolean {
    return !!localStorage.getItem('lang_dev');
  }

  public selectLanguage(lang: string): void {
    this.languageService.setCurrentLang(lang);
  }

  public disableDevLangOverride(): void {
    localStorage.removeItem('lang_dev');
    globalThis.location.reload();
  }

  private handlePointerDown(event: PointerEvent): void {
    const target = event.target as HTMLElement;
    const languageMenu = document.querySelector('#language-menu');
    if (languageMenu && !languageMenu.contains(target) && !target.classList.contains('language-menu-toggle')) {
      this.sidebarService.closeLanguageMenu();
      this.cdr.markForCheck();
    }
  }
}
