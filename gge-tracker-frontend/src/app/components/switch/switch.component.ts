import { Component, input, OnInit, output, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';

/**
 * A standalone switch component for toggling values
 */
@Component({
  selector: 'app-switch',
  imports: [FormsModule],
  standalone: true,
  templateUrl: './switch.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./switch.component.css'],
})
export class SwitchComponent implements OnInit {
  public id = input.required<string>();
  public ariaLabel = input<string>('');
  public defaultInput = input.required<boolean>();
  public switchEmitter = output<boolean>();
  public currentValue: boolean = false;

  public updateSwitchValue(value: boolean): void {
    this.switchEmitter.emit(value);
  }

  public ngOnInit(): void {
    this.currentValue = this.defaultInput();
  }
}
