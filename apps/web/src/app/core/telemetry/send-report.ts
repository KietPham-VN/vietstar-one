/** Sends one report, best effort: a report that fails is not an error of its own, or it would be reported again. */
export async function sendReport(endpoint: string, body: string): Promise<void> {
  try {
    await globalThis.fetch(endpoint, {
      method: 'POST',
      // The page may be closing; the caller's identity is neither needed nor sent.
      keepalive: true,
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
  } catch {
    // Offline, blocked or no fetch.
  }
}
