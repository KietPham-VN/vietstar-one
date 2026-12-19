// Cash at the counter, in whole VND (bigint). The server decides the amount due and the change (BR-POS-022); these
// helpers only offer amounts to tap and show the change the cashier can expect before confirming.

/** The longest amount the pad accepts: 11 digits (below OpenShift.MaxCash and any realistic payment). */
export const MAX_DIGITS = 11

/** The digits typed so far after one key of the number pad: a digit, `000`, or `back`. */
export function pressKey(digits: string, key: string): string {
  if (key === 'back') return digits.slice(0, -1)
  if (!/^\d+$/.test(key)) return digits
  const next = (digits + key).replace(/^0+(?=\d)/, '')
  return next.length > MAX_DIGITS ? digits : next
}

/** The amount the digits stand for; empty is none. */
export function digitsValue(digits: string): bigint | null {
  return /^\d+$/.test(digits) ? BigInt(digits) : null
}

const STEPS = [10_000n, 50_000n, 100_000n, 200_000n, 500_000n]

/** Up to three round amounts above `total` a customer is likely to hand over, smallest first. */
export function quickAmounts(total: bigint): bigint[] {
  const amounts = new Set<bigint>()
  for (const step of STEPS) {
    const rounded = ((total + step - 1n) / step) * step
    if (rounded > total) amounts.add(rounded)
  }
  return [...amounts].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).slice(0, 3)
}

/** The change to expect before the server confirms it, or `null` while the cash received does not cover the total. */
export function expectedChange(total: bigint, received: bigint | null): bigint | null {
  return received !== null && received >= total ? received - total : null
}
