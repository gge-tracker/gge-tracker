import { Component, inject, ChangeDetectionStrategy, Type } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { SidebarService } from '@ggetracker-services/sidebar.service';
import { NgClass, DatePipe } from '@angular/common';
import { SidebarComponent } from '../sidebar/sidebar.component';
import { TopBarComponent } from '../top-bar/top-bar.component';
import { LoadingComponent } from '../loading/loading.component';
import { ActivatedRouteSnapshot, ResolveEnd, Router, RouterOutlet } from '@angular/router';
import { FooterComponent } from '../footer/footer.component';
import { TranslatePipe } from '@ngx-translate/core';
import { LucideDynamicIcon } from '@lucide/angular';
import { LucideCircleX, LucideInfo, LucideX } from '@ggetracker-components/icon/lucide-icons';

@Component({
  selector: 'app-skeleton',
  templateUrl: './skeleton.component.html',
  styleUrls: ['./skeleton.component.css'],
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [
    NgClass,
    SidebarComponent,
    TopBarComponent,
    LoadingComponent,
    RouterOutlet,
    FooterComponent,
    DatePipe,
    TranslatePipe,
    LucideDynamicIcon,
  ],
})
export class SkeletonComponent extends GenericComponent {
  public sidebarService = inject(SidebarService);
  public readonly CircleXIcon = LucideCircleX;
  public readonly InfoIcon = LucideInfo;
  public readonly CloseIcon = LucideX;

  public isFullscreenPage = false;

  private displayedPage: Type<unknown> | null = null;

  constructor() {
    super();
    this.showLoaderWhenPageChanges();
  }

  private showLoaderWhenPageChanges(): void {
    const router = inject(Router);
    this.showRoute(this.leafRoute(router.routerState.snapshot.root));
    router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (!(event instanceof ResolveEnd)) return;
      const route = this.leafRoute(event.state.root);
      if (route.component !== this.displayedPage) this.isInLoading = true;
      this.showRoute(route);
    });
  }

  private showRoute(route: ActivatedRouteSnapshot): void {
    this.displayedPage = route.component;
    this.isFullscreenPage = route.data['fullscreen'] === true;
  }

  private leafRoute(snapshot: ActivatedRouteSnapshot): ActivatedRouteSnapshot {
    let leaf = snapshot;
    while (leaf.firstChild) leaf = leaf.firstChild;
    return leaf;
  }
}
