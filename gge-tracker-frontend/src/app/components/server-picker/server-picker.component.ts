import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  signal,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { IconComponent } from '@ggetracker-components/icon/icon.component';
import { LanguageService } from '@ggetracker-services/language.service';
import { ServerEntry, ServerService } from '@ggetracker-services/server.service';
import { ServerDirectory, ServerSectionId } from './server-directory';

@Component({
  selector: 'app-server-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [IconComponent, FormsModule, TranslatePipe],
  templateUrl: './server-picker.component.html',
  styleUrls: ['./server-picker.component.css'],
})
export class ServerPickerComponent {
  @ViewChild('trigger') public triggerButton?: ElementRef<HTMLButtonElement>;
  protected readonly serverService = inject(ServerService);
  protected readonly isOpen = signal(false);
  protected readonly query = signal('');
  protected readonly pendingServer = signal<string | null>(null);
  protected readonly sectionTitleKeys: Record<ServerSectionId, string> = {
    recent: 'Récents',
    ep: 'Goodgame Empire',
    e4k: 'Empire: Four Kingdoms',
    partner: 'Serveurs partenaires',
  };
  protected readonly recentServers = signal(this.serverService.recentServers);
  protected readonly sections = computed(() => this.directory.sections(this.query(), this.recentServers()));
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly translate = inject(TranslateService);
  private readonly languageService = inject(LanguageService);
  private builtDirectory?: ServerDirectory;
  private searchElement?: HTMLInputElement;

  @ViewChild('search') public set searchInput(input: ElementRef<HTMLInputElement> | undefined) {
    this.searchElement = input?.nativeElement;
    this.searchElement?.focus();
  }

  @HostListener('document:pointerdown', ['$event'])
  public onDocumentPointerDown(event: PointerEvent): void {
    if (this.isOpen() && !this.host.nativeElement.contains(event.target as Node)) this.isOpen.set(false);
  }

  protected toggle(): void {
    this.query.set('');
    this.isOpen.update((open) => !open);
  }

  protected isCurrent(server: ServerEntry): boolean {
    return server.name === this.serverService.currentServer?.name;
  }

  protected select(server: ServerEntry): void {
    if (this.isCurrent(server)) {
      this.close();
      return;
    }
    this.pendingServer.set(server.name);
    this.serverService.changeServer(server.name);
  }

  protected forgetRecent(server: ServerEntry): void {
    this.serverService.forgetRecentServer(server.name);
    this.recentServers.set(this.serverService.recentServers);
    this.searchElement?.focus();
  }

  protected selectFirst(): void {
    const first = this.sections()[0]?.servers[0];
    if (first) this.select(first);
  }

  protected onPanelKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this.close();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const panel = event.currentTarget as HTMLElement;
    const focusable = [
      ...(panel.querySelectorAll<HTMLElement>(
        '.server-search-input, .server-option',
      ) as unknown as Iterable<HTMLElement>),
    ];
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    focusable[(index + step + focusable.length) % focusable.length]?.focus();
    event.preventDefault();
  }

  private get directory(): ServerDirectory {
    this.builtDirectory ??= new ServerDirectory(
      this.serverService.xmlServers.filter((s) => s.enabled),
      this.languageService.currentLang,
      {
        ep: this.sectionTitleKeys.ep,
        e4k: this.sectionTitleKeys.e4k,
        partner: this.translate.instant(this.sectionTitleKeys.partner),
      },
    );
    return this.builtDirectory;
  }

  private close(): void {
    this.isOpen.set(false);
    this.triggerButton?.nativeElement.focus();
  }
}
