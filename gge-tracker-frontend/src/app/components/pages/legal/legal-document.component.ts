import { Component, ChangeDetectionStrategy, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { LucideMoon, LucideScale, LucideShieldCheck, LucideSun } from '@ggetracker-components/icon/lucide-icons';
import { LocalStorageService } from '@ggetracker-services/local-storage.service';
import { LucideDynamicIcon } from '@lucide/angular';
import { TranslatePipe } from '@ngx-translate/core';
import { LEGAL_DOCUMENTS, LegalDocument, LegalDocumentId } from './legal-documents';

const CONTACT_EMAIL = 'contact@gge-tracker.com';
const THEME_KEY = 'legalTheme';

@Component({
  selector: 'app-legal-document',
  imports: [LucideDynamicIcon, RouterLink, RouterLinkActive, TranslatePipe],
  templateUrl: './legal-document.component.html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './legal-document.component.css',
})
export class LegalDocumentComponent extends GenericComponent {
  public readonly LegalIcon = LucideScale;
  public readonly PrivacyIcon = LucideShieldCheck;
  public readonly MoonIcon = LucideMoon;
  public readonly SunIcon = LucideSun;
  public readonly document: LegalDocument;
  public readonly updatedOn: string;
  public readonly links: Record<string, string> = {
    email: `<a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>`,
    discord: '<a href="https://discord.gg/eb6WSHQqYh">Discord</a>',
    docs: '<a href="https://docs.gge-tracker.com">docs.gge-tracker.com</a>',
    cnil: '<a href="https://www.cnil.fr">www.cnil.fr</a>',
    github: '<a href="https://github.com/gge-tracker/gge-tracker">GitHub</a>',
  };

  private readonly localStorage = inject(LocalStorageService);
  public readonly darkMode = signal(this.localStorage.getItem(THEME_KEY) === 'dark');

  constructor() {
    super();
    this.isInLoading = false;
    const id = this.route.snapshot.data['document'] as LegalDocumentId;
    this.document = LEGAL_DOCUMENTS[id];
    this.updatedOn = new Intl.DateTimeFormat(this.langageService.getCurrentLocale(), {
      dateStyle: 'long',
      timeZone: 'UTC',
    }).format(new Date(this.document.updatedOn));
  }

  public toggleDarkMode(): void {
    this.darkMode.update((dark) => !dark);
    this.localStorage.setItem(THEME_KEY, this.darkMode() ? 'dark' : 'light');
  }
}
