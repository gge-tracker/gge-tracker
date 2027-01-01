import { inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

export function scrollToTopOnPageChange(): void {
  let isHistoryNavigation = false;
  let currentPath: string | null = null;

  inject(Router)
    .events.pipe(takeUntilDestroyed())
    .subscribe((event) => {
      if (event instanceof NavigationStart) {
        isHistoryNavigation = event.navigationTrigger === 'popstate';
      } else if (event instanceof NavigationEnd) {
        const previousPath = currentPath;
        currentPath = pathOf(event.urlAfterRedirects);
        if (previousPath === null || previousPath === currentPath || isHistoryNavigation) return;
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    });
}

function pathOf(url: string): string {
  return url.split(/[?#]/, 1)[0];
}
