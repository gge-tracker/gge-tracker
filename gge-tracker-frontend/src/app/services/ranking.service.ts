import { Injectable, signal } from '@angular/core';

@Injectable({
  providedIn: 'root',
})
export class RankingService {
  // A signal, because pages set it from their constructor while the skeleton is already being checked.
  private readonly loading = signal(true);

  public get isInLoading(): boolean {
    return this.loading();
  }

  public set isInLoading(value: boolean) {
    this.loading.set(value);
  }
}
