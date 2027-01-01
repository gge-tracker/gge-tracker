import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface CommunityVideo {
  id: string;
  title: string;
  channel: { name: string; url: string };
  durationSeconds: number | null;
  publishedOn: string | null;
  topics: string[];
  audience: string[];
}

export interface VideoCommunity {
  languages: string[];
  countries: string[];
}

export interface CommunityVideoCatalog {
  communities: Record<string, VideoCommunity>;
  videos: CommunityVideo[];
}

const EMPTY_CATALOG: CommunityVideoCatalog = { communities: {}, videos: [] };
const VIDEO_ID = /^[\w-]{11}$/;
const CHANNEL_URL_PREFIX = 'https://www.youtube.com/';

/**
 * Reads the videos folder mounted with servers.xml, so a video goes live with no release
 */
export class CommunityVideos {
  private static readonly RECHECK_MS = 10_000;

  private catalog = EMPTY_CATALOG;
  private signature = '';
  private checkedAt = Number.NEGATIVE_INFINITY;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly directory: string = process.env.VIDEOS_DIR || '/app/config/videos') {}

  private static parse(raw: string): CommunityVideoCatalog {
    const { communities, videos } = JSON.parse(raw) as CommunityVideoCatalog;
    if (!Array.isArray(videos) || typeof communities !== 'object' || communities === null) {
      throw new TypeError('expected a videos list and a communities object');
    }
    for (const [name, community] of Object.entries(communities)) {
      if (!this.isTextList(community?.languages) || !this.isTextList(community?.countries)) {
        throw new TypeError(`community ${name} needs languages and countries`);
      }
    }
    return { communities, videos: videos.map((video) => this.parseVideo(video)) };
  }

  private static parseVideo(video: CommunityVideo): CommunityVideo {
    const { id, title, channel, durationSeconds = null, publishedOn = null, topics, audience } = video;
    const isValid =
      typeof id === 'string' &&
      VIDEO_ID.test(id) &&
      typeof title === 'string' &&
      typeof channel?.name === 'string' &&
      typeof channel.url === 'string' &&
      channel.url.startsWith(CHANNEL_URL_PREFIX) &&
      this.isTextList(topics) &&
      this.isTextList(audience);
    if (!isValid) throw new TypeError(`invalid video ${id}`);
    return {
      id,
      title,
      channel: { name: channel.name, url: channel.url },
      durationSeconds,
      publishedOn,
      topics,
      audience,
    };
  }

  private static isTextList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
  }

  public async getCatalog(): Promise<CommunityVideoCatalog> {
    if (Date.now() - this.checkedAt >= CommunityVideos.RECHECK_MS) {
      this.refreshing ??= this.refresh().finally(() => (this.refreshing = null));
      await this.refreshing;
    }
    return this.catalog;
  }

  public async readThumbnail(videoId: string): Promise<Buffer | null> {
    const { videos } = await this.getCatalog();
    const video = videos.find((entry) => entry.id === videoId);
    if (!video) return null;
    return this.readIfPresent(path.join('thumbnails', `${video.id}.webp`));
  }

  private async refresh(): Promise<void> {
    try {
      const file = await this.readIfPresent('catalog.json');
      const raw = file?.toString('utf8') ?? '';
      if (raw !== this.signature) {
        this.catalog = raw === '' ? EMPTY_CATALOG : CommunityVideos.parse(raw);
        this.signature = raw;
        console.log(`[VIDEOS] ${this.catalog.videos.length} videos read from ${this.directory}`);
      }
    } catch (error) {
      console.error(`[VIDEOS] ${this.directory} rejected, keeping the previous list:`, error);
    }
    this.checkedAt = Date.now();
  }

  private async readIfPresent(file: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(path.join(this.directory, file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
}
