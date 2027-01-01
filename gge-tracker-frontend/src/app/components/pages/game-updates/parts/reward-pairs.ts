import { GameItem, RewardRow } from '@ggetracker-interfaces/game-update';

export interface RewardMove {
  name: string;
  art: string | null;
  label: string;
  before: string | null;
  after: string | null;
  trend: 'better' | 'worse';
}

export interface RankReward {
  rank: string;
  moves: RewardMove[];
  same: GameItem[];
}

const AMOUNT = /[+-]?\d[\d,]*(?:\.\d+)?%?/;

/** Sets apart what a rank now gives differently from what stays the same */
export function toRankReward({ label, before, after }: RewardRow): RankReward {
  const left = [...before];
  const moves: RewardMove[] = [];
  const same: GameItem[] = [];
  for (const item of after) {
    const index = left.findIndex(({ name }) => name === item.name);
    const old = index === -1 ? null : left.splice(index, 1)[0];
    if (old && old.detail === item.detail) same.push(item);
    else moves.push(toMove(item, old, item));
  }
  return { rank: label, moves: [...moves, ...left.map((item) => toMove(item, item, null))], same };
}

function toMove({ name, art }: GameItem, before: GameItem | null, after: GameItem | null): RewardMove {
  const [was, is] = [before, after].map((item) => amountOf(item));
  return {
    name,
    art,
    label: labelOf((after ?? before)?.detail),
    before: was,
    after: is,
    trend: numberOf(is) >= numberOf(was) ? 'better' : 'worse',
  };
}

function amountOf(item: GameItem | null): string | null {
  if (!item) return null;
  const detail = item.detail ?? '';
  return AMOUNT.exec(detail)?.[0] ?? (detail || 'yes');
}

function labelOf(detail: string | null | undefined): string {
  const label = (detail ?? '').replace(AMOUNT, '').replace('×', '').trim();
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function numberOf(amount: string | null): number {
  return Number.parseFloat((amount ?? '0').replaceAll(',', '')) || 0;
}
