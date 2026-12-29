import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { GuideTopic, GuideVideo } from '@ggetracker-interfaces/guide-video';
import { GuideVideosService } from '@ggetracker-services/guide-videos.service';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'app-guide-videos',
  standalone: true,
  imports: [DatePipe, TranslatePipe],
  templateUrl: './guide-videos.component.html',
  styleUrl: './guide-videos.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[hidden]': 'videos().length === 0' },
})
export class GuideVideosComponent implements OnInit {
  public readonly discordUrl = 'https://discord.gg/eb6WSHQqYh';
  public readonly topics = input.required<readonly GuideTopic[]>();
  public readonly videos = computed(() => this.guideVideos.videosAbout(this.topics()));
  public readonly playing = signal<GuideVideo | null>(null);
  public readonly canGoBack = signal(false);
  public readonly canGoForward = signal(false);
  public readonly playerUrl = computed(() => this.playerUrlOf(this.playing()));

  private readonly guideVideos = inject(GuideVideosService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly list = viewChild<ElementRef<HTMLUListElement>>('list');
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    effect((onCleanup) => {
      const list = this.list()?.nativeElement;
      this.videos();
      if (!list) return;
      const observer = new ResizeObserver(() => this.updateArrows());
      observer.observe(list);
      onCleanup(() => observer.disconnect());
    });
  }

  public ngOnInit(): void {
    void this.guideVideos.load();
  }

  public updateArrows(): void {
    const list = this.list()?.nativeElement;
    if (!list) return;
    this.canGoBack.set(list.scrollLeft > 1);
    this.canGoForward.set(list.scrollWidth - list.clientWidth - list.scrollLeft > 1);
  }

  public scroll(direction: 1 | -1): void {
    const list = this.list()?.nativeElement;
    list?.scrollBy({ left: direction * list.clientWidth * 0.9, behavior: 'smooth' });
  }

  public thumbnailUrl(video: GuideVideo): string {
    return this.guideVideos.thumbnailUrl(video);
  }

  public watchUrl(video: GuideVideo): string {
    return `https://www.youtube.com/watch?v=${video.id}`;
  }

  public durationLabel(totalSeconds: number): string {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = String(totalSeconds % 60).padStart(2, '0');
    return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
  }

  public play(video: GuideVideo): void {
    this.playing.set(video);
    this.dialog().nativeElement.showModal();
  }

  public close(): void {
    this.dialog().nativeElement.close();
  }

  public onDialogClosed(): void {
    this.playing.set(null);
  }

  public onBackdropClick(event: MouseEvent): void {
    if (event.target === this.dialog().nativeElement) this.close();
  }

  private playerUrlOf(video: GuideVideo | null): SafeResourceUrl | null {
    if (!video) return null;
    return this.sanitizer.bypassSecurityTrustResourceUrl(
      `https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&rel=0`,
    );
  }
}
