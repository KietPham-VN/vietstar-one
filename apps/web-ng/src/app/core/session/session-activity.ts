// When this browser last used its session. Every authenticated call restarts
// the server's idle timer, so the session cannot end before this moment plus
// the idle timeout. The time is shared by all tabs through localStorage (it is
// not a secret: never a token or a user), so a tab that sits idle while
// another one works does not check the session early. An early check would
// itself be an authenticated call and keep the session alive. Browser only:
// nothing records activity during server rendering (no session there).

const STORAGE_KEY = 'vietstar.session.activity'

/** Fallback for this tab when localStorage is unavailable. */
let memory: number | undefined
const listeners = new Set<() => void>()

/** localStorage in a browser; undefined while rendering on the server. */
function storage(): Storage | undefined {
  return typeof localStorage === 'undefined' ? undefined : localStorage
}

const inBrowser = typeof window !== 'undefined'

function read(): number | undefined {
  try {
    const stored = Number(storage()?.getItem(STORAGE_KEY))
    if (Number.isFinite(stored) && stored > 0) return Math.max(stored, memory ?? 0)
  } catch {
    // Storage blocked: this tab's own record still applies.
  }
  return memory
}

/** The last session activity in any tab of this browser, as epoch milliseconds. */
export function lastSessionActivity(): number | undefined {
  return read()
}

/** Records that a call used the session at `at` (default now) and tells the listeners in this tab. */
export function recordSessionActivity(at: number = Date.now()): void {
  if ((read() ?? 0) >= at) return
  memory = at
  try {
    storage()?.setItem(STORAGE_KEY, String(at))
  } catch {
    // Storage blocked or full: other tabs fall back to their own record.
  }
  for (const listener of listeners) listener()
}

/** Runs `listener` whenever activity is recorded, in this tab or another one. Returns a function that stops listening. */
export function listenForSessionActivity(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener()
  }
  if (inBrowser) window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    if (inBrowser) window.removeEventListener('storage', onStorage)
  }
}

/** Forgets the record; for tests. */
export function clearSessionActivity(): void {
  memory = undefined
  try {
    storage()?.removeItem(STORAGE_KEY)
  } catch {
    // Nothing stored.
  }
}
