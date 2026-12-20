import type { KcContext } from '../login/KcContext'

/**
 * Production stub. `ng serve` (development configuration) replaces this file
 * with dev-kc-context.development.ts, so mock contexts never reach the JAR.
 */
export function loadDevKcContext(): Promise<KcContext | undefined> {
  return Promise.resolve(undefined)
}
