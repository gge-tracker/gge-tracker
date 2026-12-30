import { Injectable, signal } from '@angular/core';

export interface PreviewedPicture {
  title: string;
  url: string;
  previousUrl?: string | null;
  isOriginal?: boolean;
}

@Injectable()
export class PicturePreviewService {
  public readonly current = signal<PreviewedPicture | null>(null);
}
