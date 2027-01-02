import { Code } from '@connectrpc/connect'
import { connectCode } from '../errors'

/** Failures where the request may or may not have reached the server. */
export function isTransient(error: unknown): boolean {
  const code = connectCode(error)
  return (
    code === Code.Unavailable || code === Code.DeadlineExceeded || code === Code.Unknown || code === Code.Canceled || code === Code.Internal
  )
}

/**
 * One idempotency key per submission attempt. Retrying the identical input
 * after a transient (network) failure reuses the key so the server can return
 * the original result instead of creating a duplicate; any change to the input
 * or a definitive server answer starts a new attempt. One instance per form.
 */
export class IdempotencyKey {
  private attempt: { key: string; fingerprint: string } | null = null

  /**
   * Sends `fingerprint`'s submission with its key. The key is kept for a
   * retry only when the outcome is unknown (a transient failure).
   */
  async run<T>(fingerprint: string, send: (idempotencyKey: string) => Promise<T>): Promise<T> {
    if (this.attempt?.fingerprint !== fingerprint) {
      this.attempt = { key: crypto.randomUUID(), fingerprint }
    }
    try {
      const result = await send(this.attempt.key)
      this.attempt = null
      return result
    } catch (error) {
      if (!isTransient(error)) this.attempt = null
      throw error
    }
  }

  /** Whether `fingerprint`'s submission is unresolved (its outcome unknown, or still in flight) and keeps its key. */
  unresolved(fingerprint: string): boolean {
    return this.attempt?.fingerprint === fingerprint
  }
}

/**
 * The attempts of a form that sends one submission after another, each adding to the ones before (receipts into stock).
 * A submission whose outcome is unknown keeps its key while others are sent: sent again, however much later, it is
 * still recorded once. Not for submissions that replace each other, where an old one must not be replayed.
 */
export class IdempotencyKeys {
  private readonly attempts = new Map<string, IdempotencyKey>()

  async run<T>(fingerprint: string, send: (idempotencyKey: string) => Promise<T>): Promise<T> {
    const attempt = this.attempts.get(fingerprint) ?? new IdempotencyKey()
    this.attempts.set(fingerprint, attempt)
    return attempt.run(fingerprint, send)
  }
}

/** Stable fingerprint of a submission (bigint-safe). */
export function fingerprintOf(values: unknown): string {
  return JSON.stringify(values, (_, value: unknown) => (typeof value === 'bigint' ? `${value.toString()}n` : value))
}
