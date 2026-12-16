// Code unit order, the same order Array.prototype.sort gives without a compare function.
export function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
