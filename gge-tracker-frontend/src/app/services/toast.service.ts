import { Injectable } from '@angular/core';

export interface Toast {
  message: string;
  duration: number;
  date: Date;
  type: 'error' | 'info';
}

@Injectable({
  providedIn: 'root',
})
export class ToastService {
  public toasts: Toast[] = [];

  public add(message: string, duration = 3000, type: 'error' | 'info' = 'error'): void {
    const toast: Toast = { message, duration, date: new Date(), type };
    this.toasts.push(toast);
    setTimeout(() => this.remove(toast), duration);
  }

  public error(message: string, duration = 3000): void {
    this.add(message, duration, 'error');
  }

  public info(message: string, duration = 3000): void {
    this.add(message, duration, 'info');
  }

  public remove(toast: Toast): void {
    const index = this.toasts.indexOf(toast);
    if (index !== -1) this.toasts.splice(index, 1);
  }
}
