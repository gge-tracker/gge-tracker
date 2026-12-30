import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BrandWordmarkComponent } from '@ggetracker-components/brand-wordmark/brand-wordmark.component';
import { ApiRestService } from '@ggetracker-services/api-rest.service';
import { UtilitiesService } from '@ggetracker-services/utilities.service';
import { TranslatePipe } from '@ngx-translate/core';
import package_ from '../../../../package.json';
import { EXTERNAL_LINKS } from './external-links';

@Component({
  selector: 'app-footer',
  imports: [BrandWordmarkComponent, RouterLink, TranslatePipe],
  standalone: true,
  templateUrl: './footer.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './footer.component.css',
})
export class FooterComponent {
  public readonly apiRestService = inject(ApiRestService);
  public readonly utilities = inject(UtilitiesService);
  public readonly externalLinks = EXTERNAL_LINKS;
  public readonly version = package_.version.split('-')[0].replaceAll('.', '-');
  public readonly year = new Date().getFullYear();
}
