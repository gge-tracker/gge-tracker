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
  cover?: GameUpdateCover;
  previews?: string[];
  keywords?: string[];
}

export interface GameUpdateCover {
  background: string | null;
  figure: string | null;
}

export type Trend = 'better' | 'worse' | 'neutral';

export interface GameItem {
  name: string;
  art: string | null;
  note?: string | null;
  detail?: string | null;
  lead?: string | null;
  effects?: string[];
  stats?: GameStat[];
  text?: string | null;
  look?: string | null;
  frame?: BuildItemFrame;
  items?: { title: string; list: GameItem[] };
}

export interface GameStat {
  label: string;
  value: string;
  art?: string | null;
}

export interface BuildItemFrame {
  slot: 'appearance' | 'primary' | 'secondary';
  rarity: string;
  level: number;
  isPremium: boolean;
}

export interface ValueRow {
  label: string;
  note: string | null;
  art: string | null;
  before: string | null;
  after: string | null;
  trend: Trend;
}

export interface OddsMove extends GameItem {
  before: string;
  after: string;
  trend: 'up' | 'down';
}

export interface ChestPull {
  range: string;
  moves: OddsMove[];
  added: (GameItem & { after: string })[];
  removed: (GameItem & { before: string })[];
}

export interface SetView {
  type: 'set';
  family: string;
  tier: string | null;
  pieces: GameItem[];
  bonuses: { pieces: number; text: string }[];
}

export interface UnitView {
  type: 'unit';
  levels: string;
  statsLevel: number | null;
  text: string | null;
  stats: GameStat[];
  effects: string[];
}

export interface EventView {
  type: 'event';
  text: string | null;
  stats: GameStat[];
}

export interface SkillLevel {
  level: number;
  attack?: string | null;
  defense?: string | null;
}

export interface GeneralSkill {
  kind: 'ability' | 'bonus';
  side: 'both' | 'attack' | 'defense';
  name: string;
  art: string | null;
  maxLevel: number;
  points: number;
  slot: number | null;
  levels: SkillLevel[];
}

export interface SkillTier {
  tier: number;
  needs: string | null;
  skills: GeneralSkill[];
}

export interface GeneralView {
  type: 'general';
  isEnemy: boolean;
  rarity: string | null;
  summary: string | null;
  quote: string | null;
  story: string | null;
  stats: GameStat[];
  tree: SkillTier[];
}

export interface RewardRow {
  label: string;
  before: GameItem[];
  after: GameItem[];
}

export type FactView =
  | { type: 'gallery'; entries: GameItem[] }
  | { type: 'changes'; rows: ValueRow[] }
  | { type: 'odds'; pulls: ChestPull[] }
  | { type: 'rewards'; rows: RewardRow[] }
  | SetView
  | UnitView
  | EventView
  | GeneralView;

export interface GameUpdateOfficialNotes {
  dates: string[];
  url: string;
}

export interface GameUpdateFact {
  id: string;
  area: string;
  kind: 'new' | 'changed' | 'removed';
  title: string;
  name: string;
  isMinor: boolean;
  art: string | null;
  view: FactView | null;
  about: string | null;
  lines: string[];
  hiddenLines: number;
}

export interface GameUpdatePoint {
  title: string;
  factIds: string[];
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
  showcase: GameItem[];
  cover: GameUpdateCover;
}

export interface ApiGameUpdates {
  updates: GameUpdateEntry[];
}
