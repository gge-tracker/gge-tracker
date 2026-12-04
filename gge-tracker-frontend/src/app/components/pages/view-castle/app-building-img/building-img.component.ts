import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'app-building-img',
  imports: [CommonModule],
  standalone: true,
  templateUrl: './building-img.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./building-img.component.css'],
})
export class BuildingImgComponent {
  @Input() public src!: string;
  @Input() public alt: string = '';
  @Input() public size?: number;
  @Input() public shadow?: boolean = false;

  @Output() public loadedEmit = new EventEmitter<void>();
  @Output() public errorEmit = new EventEmitter<void>();

  public imageLoaded = false;
  public imageError = false;

  public onLoad(): void {
    this.imageLoaded = true;
    this.loadedEmit.emit();
  }

  public onError(): void {
    this.imageError = true;
    this.errorEmit.emit();
  }
}
