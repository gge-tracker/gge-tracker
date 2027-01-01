import { SiteLanguage } from '@ggetracker-services/language.service';
import { ApiEventThresholdSlug, EventType } from './empire-ranking';

export type GuideTopic =
  | `${EventType}`
  | ApiEventThresholdSlug
  | 'rift-raid'
  | 'grand-tournament'
  | 'kingdoms-league'
  | 'storm-islands'
  | 'fortresses'
  | 'castles';

export interface GuideVideo {
  id: string;
  title: string;
  channel: { name: string; url: string };
  durationSeconds: number | null;
  publishedOn: string | null;
  topics: string[];
  audience: string[];
}

export interface DisplayedGuideVideo extends GuideVideo {
  language: SiteLanguage | undefined;
  isForCommunity: boolean;
}

export interface VideoCommunity {
  languages: string[];
  countries: string[];
}

export interface GuideVideoCatalog {
  communities: Record<string, VideoCommunity>;
  videos: GuideVideo[];
}
