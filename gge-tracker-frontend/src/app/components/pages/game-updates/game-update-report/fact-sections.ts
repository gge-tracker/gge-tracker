import { GameUpdateFact } from '@ggetracker-interfaces/game-update';

export interface FactSection {
  area: string;
  anchor: string;
  isTechnical: boolean;
  facts: GameUpdateFact[];
}

const TECHNICAL_AREA = 'Technical changes';

export function toFactSections(facts: GameUpdateFact[]): FactSection[] {
  const areas = [...new Set(facts.map((fact) => fact.area))];
  return areas
    .map((area) => ({
      area,
      anchor: area.toLowerCase().replaceAll(/[^a-z]+/g, '-'),
      isTechnical: area === TECHNICAL_AREA,
      facts: facts.filter((fact) => fact.area === area),
    }))
    .sort((a, b) => Number(a.isTechnical) - Number(b.isTechnical));
}
