import {
  ChestPull,
  EventView,
  GameItem,
  GameUpdateFact,
  GameUpdatePoint,
  GameUpdateReport,
  GeneralView,
  OddsMove,
  RewardRow,
  SetView,
  UnitView,
  ValueRow,
} from '@ggetracker-interfaces/game-update';

export interface Gallery {
  title: string;
  hint?: string;
  entries: GameItem[];
}

export interface MergedChange {
  area: string;
  subjects: GameItem[];
  rows: ValueRow[];
}

export interface SetFamily {
  family: string;
  tiers: SetView[];
}

export interface NamedView<T> {
  name: string;
  art: string | null;
  content: T;
}

export interface Highlight {
  kicker: string | null;
  title: string;
  text: string;
  item: GameItem;
  stat: { label: string; before: string; after: string; trend: string } | null;
  thumbnails: GameItem[];
  isUnannounced: boolean;
  target: string;
}

export interface UpdateView {
  highlights: Highlight[];
  odds: NamedView<ChestPull[]>[];
  changes: MergedChange[];
  rewards: NamedView<RewardRow[]>[];
  events: (NamedView<EventView> & { isRemoved: boolean })[];
  generals: NamedView<GeneralView>[];
  sets: SetFamily[];
  units: NamedView<UnitView>[];
  galleries: Gallery[];
  smallPrint: GameUpdateFact[];
}

const TIERS = ['bronze', 'silver', 'gold'];
const TIER_PATTERN = /\b(gold|silver|bronze)\b/i;
const MAX_THUMBNAILS = 5;
const HINTS: Record<string, string> = {
  'build-item': 'gameUpdates.buildItemHint',
  look: 'gameUpdates.lookHint',
};

export function tierOf(name: string): string | null {
  return TIER_PATTERN.exec(name)?.[1].toLowerCase() ?? null;
}

export function toUpdateView(report: GameUpdateReport): UpdateView {
  const visible = report.facts.filter((fact) => !fact.isMinor);
  return {
    highlights: report.summary.points.map((point) => toHighlight(point, report.facts)),
    odds: viewsOf(visible, 'odds').map(({ fact, view }) => ({ name: fact.name, art: fact.art, content: view.pulls })),
    changes: toChanges(visible),
    rewards: viewsOf(visible, 'rewards').map(({ fact, view }) => ({
      name: fact.name,
      art: fact.art,
      content: view.rows,
    })),
    events: viewsOf(visible, 'event').map(({ fact, view }) => ({
      name: fact.name,
      art: fact.art,
      content: view,
      isRemoved: fact.kind === 'removed',
    })),
    generals: viewsOf(visible, 'general').map(({ fact, view }) => ({ name: fact.name, art: fact.art, content: view })),
    sets: toFamilies(viewsOf(visible, 'set').map(({ view }) => view)),
    units: viewsOf(visible, 'unit').map(({ fact, view }) => ({ name: fact.name, art: fact.art, content: view })),
    galleries: toGalleries(visible),
    smallPrint: report.facts.filter((fact) => fact.isMinor),
  };
}

type ViewType = NonNullable<GameUpdateFact['view']>['type'];
type ViewOf<T extends ViewType> = Extract<NonNullable<GameUpdateFact['view']>, { type: T }>;

function viewsOf<T extends ViewType>(facts: GameUpdateFact[], type: T): { fact: GameUpdateFact; view: ViewOf<T> }[] {
  return facts.flatMap((fact) => (fact.view?.type === type ? [{ fact, view: fact.view as ViewOf<T> }] : []));
}

function toChanges(facts: GameUpdateFact[]): MergedChange[] {
  const groups = new Map<string, MergedChange>();
  for (const { fact, view } of viewsOf(facts, 'changes')) {
    const key = JSON.stringify([fact.area, view.rows]);
    const group = groups.get(key) ?? { area: fact.area, subjects: [], rows: view.rows };
    group.subjects.push({ name: fact.name, art: fact.art });
    groups.set(key, group);
  }
  return inTierOrder([...groups.values()]);
}

/** Moves the tiers of one family next to each other, bronze first */
function inTierOrder(groups: MergedChange[]): MergedChange[] {
  const familyOf = ({ subjects }: MergedChange): string => subjects[0].name.replace(TIER_PATTERN, '');
  const rank = ({ subjects }: MergedChange): number => TIERS.indexOf(tierOf(subjects[0].name) ?? '');
  const families = groups.map(familyOf);
  return [...groups].sort((a, b) => families.indexOf(familyOf(a)) - families.indexOf(familyOf(b)) || rank(a) - rank(b));
}

function toFamilies(sets: SetView[]): SetFamily[] {
  const families = new Map<string, SetView[]>();
  for (const set of sets) families.set(set.family, [...(families.get(set.family) ?? []), set]);
  return [...families].map(([family, tiers]) => ({
    family,
    tiers: tiers.sort((a, b) => TIERS.indexOf(a.tier ?? '') - TIERS.indexOf(b.tier ?? '')),
  }));
}

function toGalleries(facts: GameUpdateFact[]): Gallery[] {
  const singles = viewsOf(facts, 'gallery').filter(({ fact }) => fact.id.startsWith('building:new'));
  const lists = viewsOf(facts, 'gallery').filter(({ fact }) => !fact.id.startsWith('building:new'));
  return [
    ...lists.map(({ fact, view }) => ({
      title: fact.name,
      hint: HINTS[fact.id.split(':')[0]],
      entries: view.entries,
    })),
    { title: 'New buildings and levels', entries: singles.flatMap(({ view }) => view.entries) },
  ].filter(({ entries }) => entries.length > 0);
}

function toHighlight(point: GameUpdatePoint, facts: GameUpdateFact[]): Highlight {
  const cited = point.factIds.flatMap((id) => facts.filter((fact) => fact.id === id));
  const lead = cited[0];
  const stat = lead ? statOf(lead) : null;
  return {
    kicker: point.text ? null : kickerOf(lead),
    title: point.title,
    text: point.text || (lead ? descriptionOf(lead) : ''),
    item: { name: lead?.name ?? '', art: lead?.art ?? null },
    stat,
    thumbnails: stat ? [] : thumbnailsOf(cited),
    isUnannounced: point.officialStatus === 'not-found',
    target: lead ? sectionOf(lead) : 'small-print',
  };
}

function statOf({ view }: GameUpdateFact): Highlight['stat'] {
  if (view?.type === 'changes') {
    const row = view.rows.find(({ before, after }) => before !== null && after !== null);
    return row ? { label: row.label, before: row.before!, after: row.after!, trend: row.trend } : null;
  }
  if (view?.type === 'odds') {
    const move = biggestMove(view.pulls.flatMap(({ moves }) => moves));
    return move
      ? { label: move.name, before: move.before, after: move.after, trend: move.trend === 'up' ? 'better' : 'worse' }
      : null;
  }
  return null;
}

/** "New general: Aeryn" already shows the name below its picture, so only its first part is left to say */
function kickerOf(fact: GameUpdateFact | undefined): string | null {
  return fact?.title.includes(': ') ? fact.title.split(': ')[0] : null;
}

function descriptionOf({ view }: GameUpdateFact): string {
  if (view?.type === 'general') return view.summary ?? '';
  if (view?.type === 'unit') return view.text ?? '';
  return view?.type === 'event' ? (/^.+?[.!?](?=\s|$)/.exec(view.text ?? '')?.[0] ?? '') : '';
}

function thumbnailsOf(facts: GameUpdateFact[]): GameItem[] {
  const isGrouped = facts.length > 1;
  const items = facts.flatMap(({ name, art, view }) => {
    if (view?.type === 'gallery') {
      return view.entries
        .slice(0, isGrouped ? 2 : MAX_THUMBNAILS + 1)
        .map((entry) => ({ name: entry.name, art: entry.look ?? entry.art }));
    }
    if (view?.type === 'set' && !isGrouped) return view.pieces;
    return [{ name, art }];
  });
  const pictured = items.filter(({ art }) => art !== null);
  return pictured.length > 1 ? pictured.slice(0, MAX_THUMBNAILS) : [];
}

function sectionOf({ isMinor, view }: GameUpdateFact): string {
  if (isMinor) return 'small-print';
  switch (view?.type) {
    case 'odds': {
      return 'chests';
    }
    case 'changes': {
      return 'balance';
    }
    case 'rewards': {
      return 'rewards';
    }
    case 'event': {
      return 'events';
    }
    case 'general': {
      return 'generals';
    }
    default: {
      return 'new';
    }
  }
}

export function ratioOf({ before, after }: OddsMove): number {
  return Number.parseFloat(after) / Number.parseFloat(before);
}

export function biggestMove(moves: OddsMove[]): OddsMove | null {
  let biggest: OddsMove | null = null;
  for (const move of moves) {
    if (!biggest || Math.abs(Math.log(ratioOf(move))) > Math.abs(Math.log(ratioOf(biggest)))) biggest = move;
  }
  return biggest;
}

export function readable(value: string | null): string {
  if (value === null) return 'none';
  return value.replaceAll(/\d{4,}/g, (digits) => Number(digits).toLocaleString('en-US'));
}
