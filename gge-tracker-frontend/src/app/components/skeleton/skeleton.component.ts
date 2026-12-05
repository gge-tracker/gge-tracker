import { Component, inject, ChangeDetectionStrategy } from '@angular/core';

import { GenericComponent } from '@ggetracker-components/generic/generic.component';
import { SidebarService } from '@ggetracker-services/sidebar.service';
import { NgClass, DatePipe } from '@angular/common';
import { SidebarComponent } from '../sidebar/sidebar.component';
import { TopBarComponent } from '../top-bar/top-bar.component';
import { LoadingComponent } from '../loading/loading.component';
import { RouterOutlet } from '@angular/router';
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
}
