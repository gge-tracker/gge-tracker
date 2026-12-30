import { ChangeDetectionStrategy, Component, effect, ElementRef, inject, signal, viewChild } from '@angular/core';
import { OptionTabsComponent } from './option-tabs.component';
import { PicturePreviewService } from './picture-preview.service';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-picture-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OptionTabsComponent, TranslatePipe],
  standalone: true,
  templateUrl: './picture-preview.component.html',
  styleUrl: './picture-preview.component.css',
})
export class PicturePreviewComponent {
  public readonly preview = inject(PicturePreviewService);
  public readonly layout = signal(0);
  public readonly cut = signal(50);
  public readonly layouts = [{ label: 'Side by side' }, { label: 'Slider' }];

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    effect(() => {
      if (!this.preview.current()) return;
      this.cut.set(50);
      this.dialog().nativeElement.showModal();
    });
  }

  public close(): void {
    this.dialog().nativeElement.close();
  }

  public onBackdropClick(event: MouseEvent): void {
    if (event.target === this.dialog().nativeElement) this.close();
  }

  public moveCut(event: Event): void {
    this.cut.set(Number((event.target as HTMLInputElement).value));
  }
}
