export const WIDE_AREA_SPAN = 25;

export function answerBudgetKey(command: string, messageHeaders: Record<string, unknown>): string {
  if (command !== 'gaa') return command;
  const span = Number(messageHeaders.AX2) - Number(messageHeaders.AX1);
  return Number.isFinite(span) && span >= WIDE_AREA_SPAN ? 'gaa:wide' : command;
}
