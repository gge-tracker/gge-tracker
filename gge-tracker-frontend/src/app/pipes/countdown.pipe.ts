import { Pipe, PipeTransform } from '@angular/core';
import { formatCountdown } from '@ggetracker-pages/home/home-dashboard';

@Pipe({ name: 'countdown', standalone: true })
export class CountdownPipe implements PipeTransform {
  public transform(until: string, language: string): string {
    return formatCountdown(new Date(until).getTime() - Date.now(), language);
  }
}
