import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { LanguageService } from '@ggetracker-services/language.service';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-english-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  standalone: true,
  template: `
    @if (isShown) {
      <p class="notice">
        <img alt="" width="24" height="24" [src]="flagUrl" />
        <bdi>{{ 'gameUpdates.englishOnly' | translate }}</bdi>
      </p>
    }
  `,
  styleUrl: './english-notice.component.css',
})
export class EnglishNoticeComponent {
  private readonly languages = inject(LanguageService);
  public readonly isShown = this.languages.getCurrentLang() !== 'en';
  public readonly flagUrl = this.languages.getFlagUrlForLang('en');
}
