// A game update moved the score scale: top 100 to 1000 needed like
// 1.7x the points on the first run after it
const SCORE_SCALE_CHANGES: Readonly<Record<string, string>> = {
  'berimond-kingdom': '2026-10-20T00:00:00.000Z',
};

export abstract class EventScoreScale {
  public static changedAt(event: string): string | null {
    return Object.hasOwn(SCORE_SCALE_CHANGES, event) ? SCORE_SCALE_CHANGES[event] : null;
  }

  public static isComparable(event: string, startedAt: string): boolean {
    const changedAt = this.changedAt(event);
    return changedAt === null || startedAt >= changedAt;
  }
}
