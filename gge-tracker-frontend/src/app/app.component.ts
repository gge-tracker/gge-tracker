import { AfterViewInit, Component, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { NavigationProgressComponent } from '@ggetracker-components/navigation-progress/navigation-progress.component';
import { LocalStorageService } from '@ggetracker-services/local-storage.service';
import { scrollToTopOnPageChange } from './scroll-to-top-on-page-change';

const STARTUP_OVERLAY_FADE_MS = 400;
const BETA_BANNER_HIDDEN_KEY = 'beta-banner-hidden';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [RouterOutlet, NavigationProgressComponent],
})
export class AppComponent implements AfterViewInit {
  public readonly betaBannerVisible = signal(inject(LocalStorageService).getItem(BETA_BANNER_HIDDEN_KEY) !== '1');

  private readonly localStorage = inject(LocalStorageService);

  constructor() {
    scrollToTopOnPageChange();
  }

  public ngAfterViewInit(): void {
    const overlay: HTMLElement | null = document.querySelector('#startup-overlay');
    if (!overlay) return;
    requestAnimationFrame(() => {
      overlay.classList.add('startup-dismissed');
      setTimeout(() => overlay.remove(), STARTUP_OVERLAY_FADE_MS);
    });
  }

  public hideBetaBanner(): void {
    this.localStorage.setItem(BETA_BANNER_HIDDEN_KEY, '1');
    this.betaBannerVisible.set(false);
  }

  public showBetaBanner(): void {
    this.localStorage.removeItem(BETA_BANNER_HIDDEN_KEY);
    this.betaBannerVisible.set(true);
  }
}
