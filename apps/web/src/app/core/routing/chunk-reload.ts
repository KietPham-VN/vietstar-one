import type { NavigationError } from '@angular/router'

const RELOAD_KEY = 'vietstar.chunk-reload'

/** A lazy route's script that no longer exists, typically after a deployment replaced the build. */
export function isStaleChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
    message,
  )
}

/**
 * Reloads the page once, at the address being opened, when a lazy route's
 * code is gone after a deployment. A second failure within the same tab
 * session is left to the error page so a broken build cannot loop.
 */
export function reloadOnStaleChunk(
  error: NavigationError,
  open: (url: string) => void = (url) => {
    window.location.assign(url)
  },
): void {
  if (typeof window === 'undefined' || !isStaleChunkError(error.error)) return
  try {
    if (sessionStorage.getItem(RELOAD_KEY) === error.url) return
    sessionStorage.setItem(RELOAD_KEY, error.url)
  } catch {
    // Storage unavailable: reload anyway; the browser's own cache breaks the loop.
  }
  // In a task of its own: the error is reported right after this handler, and a slow page would be gone before.
  setTimeout(() => {
    open(error.url)
  })
}
