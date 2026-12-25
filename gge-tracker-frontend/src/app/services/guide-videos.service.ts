import { inject, Injectable, signal } from '@angular/core';
import { DisplayedGuideVideo, GuideTopic, GuideVideo, GuideVideoCatalog } from '@ggetracker-interfaces/guide-video';
import { environment } from 'environments/environment';
import { LanguageService } from './language.service';
import { ServerService } from './server.service';

const EVERYONE = 'all';
const GLOBAL_LANGUAGE = 'en';
const MAX_DISPLAYED_VIDEOS = 4;
const VIDEO_ID = /^[\w-]{11}$/;

@Injectable({
  providedIn: 'root',
})
export class GuideVideosService {
  private readonly languageService = inject(LanguageService);
  private readonly serverService = inject(ServerService);
  private readonly videos = signal<DisplayedGuideVideo[]>([]);
  private isRequested = false;

  public async load(): Promise<void> {
    if (this.isRequested) return;
    this.isRequested = true;
    try {
      const response = await fetch(`${environment.apiUrl}videos`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.videos.set(this.selectForVisitor((await response.json()) as GuideVideoCatalog));
    } catch (error) {
      this.isRequested = false;
      console.warn('Community videos are unavailable', error);
    }
  }

  public videosAbout(topics: readonly GuideTopic[]): DisplayedGuideVideo[] {
    return this.videos()
      .filter((video) => topics.some((topic) => video.topics.includes(topic)))
      .slice(0, MAX_DISPLAYED_VIDEOS);
  }

  public thumbnailUrl(video: GuideVideo): string {
    return `${environment.apiUrl}assets/videos/${video.id}.webp`;
  }

  private selectForVisitor(catalog: GuideVideoCatalog): DisplayedGuideVideo[] {
    const audiences = new Set([EVERYONE, ...this.visitorCommunities(catalog)]);
    return catalog.videos
      .filter((video) => VIDEO_ID.test(video.id) && video.audience.some((audience) => audiences.has(audience)))
      .map((video) => this.describe(video, catalog))
      .sort(
        (a, b) =>
          Number(b.isForCommunity) - Number(a.isForCommunity) ||
          (b.publishedOn ?? '').localeCompare(a.publishedOn ?? ''),
      );
  }

  private describe(video: GuideVideo, catalog: GuideVideoCatalog): DisplayedGuideVideo {
    const isForCommunity = !video.audience.includes(EVERYONE);
    const code = isForCommunity ? catalog.communities[video.audience[0]]?.languages[0] : GLOBAL_LANGUAGE;
    return { ...video, isForCommunity, language: this.languageService.langs.find((lang) => lang.code === code) };
  }

  private visitorCommunities(catalog: GuideVideoCatalog): string[] {
    const language = this.languageService.getCurrentLang();
    const country = this.serverService.currentServer?.country ?? '';
    return Object.entries(catalog.communities)
      .filter(([, community]) => community.languages.includes(language) || community.countries.includes(country))
      .map(([name]) => name);
  }
}
