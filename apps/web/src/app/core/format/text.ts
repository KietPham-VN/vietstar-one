/**
 * `text` without its trailing `characters` (single code units), by one backward scan: a `/[…]+$/` replace backtracks
 * quadratically on a long run that is not at the end.
 */
export function trimTrailing(text: string, characters: string): string {
  let end = text.length
  while (end > 0 && characters.includes(text.charAt(end - 1))) end--
  return text.slice(0, end)
}

/** Orders strings by UTF-16 code unit, as `Array.prototype.sort` does without a comparator. */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}
