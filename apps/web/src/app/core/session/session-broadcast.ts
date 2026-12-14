// Keeps the tabs of this browser in step about the session they share through
// the cookie: a sign-out or an expired session in one tab ends it for all of
// them, and a sign-in lets a tab waiting on the sign-in page continue.
// Messages carry no data beyond their type: never a token or a user.

const CHANNEL_NAME = 'vietstar.session'

/**
 * - `signed-out`: the user signed out on purpose; the others leave without
 *   offering to come back to their page.
 * - `expired`: a call found the session gone; the others check their own.
 * - `signed-in`: a new session exists; a tab on the sign-in page continues.
 */
export type SessionEvent = 'signed-in' | 'signed-out' | 'expired'

interface SessionMessage {
  type: SessionEvent
}

function isSessionMessage(data: unknown): data is SessionMessage {
  return typeof data === 'object' && data !== null && 'type' in data
}

/** One channel per tab: a BroadcastChannel never receives its own messages. */
let channel: BroadcastChannel | undefined

function openChannel(): BroadcastChannel | undefined {
  if (!channel && typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(CHANNEL_NAME)
  return channel
}

/** Runs `handler` when another tab announces `event`. Returns a function that stops listening. */
export function listenForSessionEvent(event: SessionEvent, handler: () => void): () => void {
  const current = openChannel()
  if (!current) return () => undefined
  const listener = (message: MessageEvent<unknown>) => {
    if (isSessionMessage(message.data) && message.data.type === event) handler()
  }
  current.addEventListener('message', listener)
  return () => {
    current.removeEventListener('message', listener)
  }
}

/** Announces `event` from this tab to the others. */
export function announceSessionEvent(event: SessionEvent): void {
  try {
    openChannel()?.postMessage({ type: event } satisfies SessionMessage)
  } catch {
    // Closed or unavailable: the other tabs find out on their next call.
  }
}

/** Closes the channel; for tests. */
export function closeSessionChannel(): void {
  channel?.close()
  channel = undefined
}
