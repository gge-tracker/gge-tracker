export function colorSteps(start: string, end: string, count: number): string[] {
  const from = hexChannels(start);
  const to = hexChannels(end);
  const last = count - 1;
  const steps = Array.from(
    { length: last },
    (_, step) =>
      '#' +
      from
        .map((value, channel) => Math.round(((to[channel] - value) / last) * step + value))
        .map((value) => value.toString(16).padStart(2, '0'))
        .join(''),
  );
  return [...steps, end];
}

function hexChannels(color: string): number[] {
  if (!/^#([\da-f]{3}|[\da-f]{6})$/i.test(color)) throw new Error(`Not a hex color: ${color}`);
  const hex = color.length === 4 ? [...color.slice(1)].map((digit) => digit + digit).join('') : color.slice(1);
  return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
}
