import { NgClass } from '@angular/common';
import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: '[appIconToggle]',
  imports: [NgClass],
  standalone: true,
  templateUrl: './icon-toggle.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './icon-toggle.component.css',
})
export class IconToggleComponent {
  @Input() public validated = false;
  @Input() public baseIcon = '';
  @Input() public disabled = false;
  @Output() public action = new EventEmitter<void>();

  public onClick(): void {
    this.action.emit();
  }
}
