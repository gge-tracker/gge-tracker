export const LIVE_LOOT_SLOT_MINUTES = 10;

const HOURLY_READING_OVERLAP_MINUTES = 30;

export interface LootSample {
  offsetMinutes: number;
  value: number;
}

export function lootWeekSamples(hourlyWeek: (number | null)[], live: LootSample[]): LootSample[] {
  const hourly = hourlyWeek.flatMap((value, hour) => (value === null ? [] : [{ offsetMinutes: hour * 60, value }]));
  if (live.length === 0) return hourly;
  const coveredByLive = (sample: LootSample): boolean =>
    live.some(
      (reading) =>
        reading.offsetMinutes <= sample.offsetMinutes &&
        sample.offsetMinutes - reading.offsetMinutes < HOURLY_READING_OVERLAP_MINUTES,
    ) &&
    live.some(
      (reading) =>
        reading.offsetMinutes > sample.offsetMinutes &&
        reading.offsetMinutes - sample.offsetMinutes < HOURLY_READING_OVERLAP_MINUTES,
    );
  // Inside a stretch the live reads cover, an hourly point unwrapped apart would make the line jump back
  const gapsOnly = hourly.filter((sample) => !coveredByLive(sample));
  return [...gapsOnly, ...live].sort((a, b) => a.offsetMinutes - b.offsetMinutes);
}

export function lootWeekGrid(samples: LootSample[], slotMinutes: number, slotCount: number): (number | null)[] {
  const known = new Map<number, number>();
  for (const sample of samples) {
    const slot = Math.floor(sample.offsetMinutes / slotMinutes);
    if (slot >= 0 && slot < slotCount) known.set(slot, sample.value);
  }
  if (!known.has(0)) known.set(0, 0);
  const knownSlots = [...known.keys()].sort((a, b) => a - b);
  const grid: (number | null)[] = Array.from({ length: slotCount }, () => null);
  // Each slot shows the latest real reading, never an estimate between two of them
  for (let index = 0; index < knownSlots.length; index++) {
    const from = knownSlots[index];
    const to = knownSlots[index + 1] ?? from + 1;
    for (let slot = from; slot < to; slot++) grid[slot] = known.get(from)!;
  }
  return grid;
}
