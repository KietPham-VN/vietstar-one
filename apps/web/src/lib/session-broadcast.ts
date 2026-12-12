// Tells the other tabs of this browser that the user signed out here, so they
// drop their cached data and show the sign-in page instead of failing on the
// next call. The cookie is shared, so their session is gone as well.

const CHANNEL_NAME = 'vietstar.session'

interface SessionMessage {
  type: 'signed-out'
}

/** One channel per tab: a BroadcastChannel never receives its own messages. */
let channel: BroadcastChannel | undefined

function openChannel(): BroadcastChannel | undefined {
  if (!channel && typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(CHANNEL_NAME)
  return channel
}

/** Runs `onSignedOut` when another tab signs out. Returns a function that stops listening. */
export function listenForSignOut(onSignedOut: () => void): () => void {
  const current = openChannel()
  if (!current) return () => {}
  const listener = (event: MessageEvent<SessionMessage>) => {
    if (event.data?.type === 'signed-out') onSignedOut()
  }
  current.addEventListener('message', listener)
  return () => current.removeEventListener('message', listener)
}

/** Announces a sign-out from this tab to the others (once `listenForSignOut` opened the channel). */
export function announceSignOut(): void {
  try {
    channel?.postMessage({ type: 'signed-out' } satisfies SessionMessage)
  } catch {
    // Closed or unavailable: the other tabs find out on their next call.
  }
}

/** Closes the channel; for tests. */
export function closeSessionChannel(): void {
  channel?.close()
  channel = undefined
}
