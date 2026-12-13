// Query-parameter readers for routed pages. A value of the wrong type or
// outside the allowed set is dropped rather than failing the page, so a stale
// or hand-edited link still opens it.

import type { ParamMap } from '@angular/router'

/** A string of at most `max` code units, or undefined. */
export function optionalString(value: unknown, max = Number.POSITIVE_INFINITY): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined
}

/** `true`/`false` (as the legacy router parsed `?created=true`), or undefined. */
export function optionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return undefined
}

/** One of `allowed`, or undefined. */
export function optionalEnum<const T extends string>(allowed: readonly T[], value: unknown): T | undefined {
  return allowed.find((candidate) => candidate === value)
}

/** Optional keys for every entry; links and navigation may leave any of them out. */
export type OptionalSearch<T> = { [K in keyof T]?: Exclude<T[K], undefined> }

/** Drops undefined and empty entries, so they never reach the address bar. */
export function definedOnly<T extends object>(search: T): Partial<Record<keyof T, string | boolean>> {
  const result: Partial<Record<keyof T, string | boolean>> = {}
  for (const key of Object.keys(search) as (keyof T)[]) {
    const value: unknown = search[key]
    if (typeof value === 'string' && value !== '') result[key] = value
    else if (typeof value === 'boolean') result[key] = value
  }
  return result
}

/** A query parameter as a string, or undefined. */
export function queryParam(params: ParamMap, name: string): string | undefined {
  return params.get(name) ?? undefined
}
