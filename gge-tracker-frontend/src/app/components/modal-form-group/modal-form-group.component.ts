import { Component, input, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'app-modal-form-group',
  imports: [],
  templateUrl: './modal-form-group.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './modal-form-group.component.css',
})
export class ModalFormGroupComponent {
  public readonly label = input<string>();
}
