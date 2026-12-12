// A deployment replaces the hashed JavaScript files, so a tab opened before it
// can fail to load a lazily loaded route. Reloading fetches the new index.html
// and its files; the guard keeps a broken deployment from reloading forever.

const RELOAD_KEY = 'vietstar.chunkReloadAt'
/** At most one automatic reload in this window. */
const RELOAD_GUARD_MS = 10_000

const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (?:CSS )?chunk [\w-]+ failed/i

/** True when `error` reports a lazily loaded module or its stylesheet that could not be fetched. */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'ChunkLoadError' || CHUNK_ERROR.test(error.message)
}

/** Reloads the page unless this tab already did so moments ago. Returns whether it reloads. */
export function reloadOnce(now = Date.now()): boolean {
  try {
    const last = Number(globalThis.sessionStorage?.getItem(RELOAD_KEY) ?? 0)
    if (now - last < RELOAD_GUARD_MS) return false
    globalThis.sessionStorage?.setItem(RELOAD_KEY, String(now))
  } catch {
    // Without storage there is no guard; reloading once is still better than a dead page.
  }
  window.location.reload()
  return true
}

/**
 * Vite dispatches `vite:preloadError` when a dynamic import's dependencies
 * fail to load. Reload once to pick up the new deployment; if that already
 * happened, let the error reach the route's error component instead.
 */
export function installPreloadErrorHandler(target: Window = window): void {
  target.addEventListener('vite:preloadError', (event) => {
    if (reloadOnce()) event.preventDefault()
  })
}
