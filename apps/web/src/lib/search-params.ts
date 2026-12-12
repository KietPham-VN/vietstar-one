// Search-parameter validators for the router. The router has already parsed
// each value (JSON where possible, so `?created=true` is a boolean); a value
// of the wrong type or outside the allowed set is dropped rather than failing
// the route, so a stale or hand-edited link still opens the page.

/** A string of at most `max` code units, or undefined. */
export function optionalString(value: unknown, max = Number.POSITIVE_INFINITY): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined
}

export function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

/** One of `allowed`, or undefined. */
export function optionalEnum<const T extends string>(allowed: readonly T[], value: unknown): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined
}

/** Optional keys for every entry; links and navigation may leave any of them out. */
export type OptionalSearch<T> = { [K in keyof T]?: Exclude<T[K], undefined> }

/** Drops undefined entries, so they never reach the address bar or search state. */
export function definedOnly<T extends object>(search: T): OptionalSearch<T> {
  return Object.fromEntries(Object.entries(search).filter(([, value]) => value !== undefined)) as OptionalSearch<T>
}
