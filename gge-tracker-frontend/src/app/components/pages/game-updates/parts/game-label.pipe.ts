import { Pipe, PipeTransform } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

type Labels = Record<string, string | number>;

const LABELS: Record<string, string> = {
  'a first look at the new artwork': 'gameUpdates.firstLook',
  alliance: 'Alliance',
  bronze: 'gameUpdates.bronze',
  'build items': 'gameUpdates.buildItems',
  'build items with new levels': 'gameUpdates.buildItemLevels',
  'buildings and decorations': 'gameUpdates.buildingsAndDecorations',
  castellan: 'gameUpdates.castellan',
  chests: 'gameUpdates.chests',
  commander: 'gameUpdates.commander',
  equipment: 'gameUpdates.equipment',
  events: 'Événements',
  'fusion level': 'gameUpdates.fusionLevel',
  generals: 'gameUpdates.generals',
  gold: 'gameUpdates.gold',
  'highest level': 'gameUpdates.highestLevel',
  'highest star rating': 'gameUpdates.starRating',
  lasts: 'gameUpdates.duration',
  legendary: 'gameUpdates.legendary',
  loot: 'Butin',
  mechanics: 'gameUpdates.mechanics',
  'melee attack': 'gameUpdates.meleeAttack',
  'melee defense': 'gameUpdates.meleeDefense',
  might: 'Puissance',
  'new build item': 'gameUpdates.newBuildItems',
  'new build items': 'gameUpdates.newBuildItems',
  'new buildings and levels': 'gameUpdates.newBuildings',
  'new castellan look': 'gameUpdates.castellanLooks',
  'new castellan looks': 'gameUpdates.castellanLooks',
  'new chest reward pool': 'gameUpdates.chestPools',
  'new chest reward pools': 'gameUpdates.chestPools',
  'new commander look': 'gameUpdates.commanderLooks',
  'new commander looks': 'gameUpdates.commanderLooks',
  'new currencies': 'gameUpdates.newCurrencies',
  'new currency': 'gameUpdates.newCurrencies',
  'new decoration': 'gameUpdates.newDecorations',
  'new decorations': 'gameUpdates.newDecorations',
  'new equipment pieces and gems': 'gameUpdates.newPieces',
  'public order': 'gameUpdates.publicOrder',
  quality: 'gameUpdates.quality',
  'ranged attack': 'gameUpdates.rangedAttack',
  'ranged defense': 'gameUpdates.rangedDefense',
  rewards: 'gameUpdates.rewards',
  shops: 'gameUpdates.shops',
  silver: 'gameUpdates.silver',
  'side by side': 'gameUpdates.sideBySide',
  size: 'gameUpdates.size',
  slider: 'gameUpdates.slider',
  slot: 'gameUpdates.slotType',
  speed: 'gameUpdates.speed',
  'technical changes': 'gameUpdates.technical',
  'troops and tools': 'gameUpdates.troops',
  type: 'Type',
  'worn by': 'gameUpdates.wornBy',
};

const PATTERNS: [RegExp, string][] = [
  [/^level (?<level>[\d,]+)$/i, 'gameUpdates.level'],
  [/^levels (?<from>[\d,]+) to (?<to>[\d,]+)$/i, 'gameUpdates.levels'],
  [/^rank (?<rank>[\d,]+)$/i, 'gameUpdates.rank'],
  [/^ranks (?<from>[\d,]+) to (?<to>[\d,]+)$/i, 'gameUpdates.ranks'],
  [/^(?<points>\d+) skill points in the previous tiers$/, 'gameUpdates.needsPoints'],
  [
    /^(?<points>\d+) skill points in the previous tiers and star rating (?<stars>\d+)$/,
    'gameUpdates.needsPointsAndStars',
  ],
];

/** Translates the fixed labels of a report; any other text is game content and stays in English */
@Pipe({ name: 'gameLabel', pure: false, standalone: true })
export class GameLabelPipe extends TranslatePipe implements PipeTransform {
  public override transform(label: string): string {
    const found = keyOf(label);
    return found ? super.transform(found.key, found.values) : label;
  }
}

function keyOf(label: string): { key: string; values: Labels } | null {
  const key = LABELS[label.toLowerCase()];
  if (key) return { key, values: {} };
  for (const [pattern, patternKey] of PATTERNS) {
    const match = pattern.exec(label);
    if (match) return { key: patternKey, values: { ...match.groups } };
  }
  return null;
}
