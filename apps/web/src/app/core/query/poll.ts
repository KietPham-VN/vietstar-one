/** What a poll needs of the page: whether it is shown, and when that changes. */
export type PolledDocument = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>

export interface PollOptions {
  readonly intervalMs: number
  /** A load is still running: the tick is skipped, since loading again would cancel it (`injectQuery`). */
  readonly busy: () => boolean
  readonly load: () => void
}

/**
 * Loads again at an interval while the page is shown. A tick that finds the previous load still running is skipped,
 * so a response slower than the interval still arrives; a hidden page sends nothing, and loads at once when it is
 * shown again. Returns what stops the poll.
 */
export function pollWhileVisible(document: PolledDocument, { intervalMs, busy, load }: PollOptions): () => void {
  const tick = () => {
    if (document.visibilityState === 'visible' && !busy()) load()
  }
  const timer = setInterval(tick, intervalMs)
  document.addEventListener('visibilitychange', tick)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', tick)
  }
}
