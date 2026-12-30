export interface GameUpdateEntry {
  version: string;
  previousVersion: string;
  seenAt: string;
  official: GameUpdateOfficialNotes | null;
  areNotesChecked: boolean;
  isNotable: boolean;
  headline: string;
  factCount: number;
  imageCount: number;
}

export interface GameUpdateOfficialNotes {
  dates: string[];
  url: string;
}

export interface GameUpdateFact {
  id: string;
  area: string;
  kind: 'new' | 'changed' | 'removed';
  title: string;
  lines: string[];
  hiddenLines: number;
}

export interface GameUpdatePoint {
  text: string;
  officialStatus: 'covered' | 'not-found' | 'no-notes' | 'unchecked';
}

export interface GameUpdateImage {
  name: string;
  kind: 'new' | 'changed';
  url: string;
  previousUrl: string | null;
}

export interface GameUpdateReport {
  version: string;
  previousVersion: string;
  seenAt: string;
  official: GameUpdateOfficialNotes | null;
  areNotesChecked: boolean;
  summary: { source: 'ai' | 'rules'; headline: string; points: GameUpdatePoint[] };
  facts: GameUpdateFact[];
  images: GameUpdateImage[];
}

export interface ApiGameUpdates {
  updates: GameUpdateEntry[];
}
