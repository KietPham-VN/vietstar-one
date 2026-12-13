import { Code } from '@connectrpc/connect'
import { useMemo, useRef } from 'react'
import { connectCode } from './errors'

/** Failures where the request may or may not have reached the server. */
function isTransient(error: unknown): boolean {
  const code = connectCode(error)
  return (
    code === Code.Unavailable ||
    code === Code.DeadlineExceeded ||
    code === Code.Unknown ||
    code === Code.Canceled ||
    code === Code.Internal
  )
}

/**
 * One idempotency key per submission attempt. Retrying the identical input
 * after a transient (network) failure reuses the key so the server can return
 * the original result instead of creating a duplicate; any change to the input
 * or a definitive server answer starts a new attempt.
 */
export function useIdempotencyKey() {
  const attempt = useRef<{ key: string; fingerprint: string } | null>(null)
  return useMemo(
    () => ({
      /**
       * Sends `fingerprint`'s submission with its key. The key is kept for a
       * retry only when the outcome is unknown (a transient failure).
       */
      async run<T>(fingerprint: string, send: (idempotencyKey: string) => Promise<T>): Promise<T> {
        if (attempt.current?.fingerprint !== fingerprint) {
          attempt.current = { key: crypto.randomUUID(), fingerprint }
        }
        try {
          const result = await send(attempt.current.key)
          attempt.current = null
          return result
        } catch (error) {
          if (!isTransient(error)) attempt.current = null
          throw error
        }
      },
    }),
    [],
  )
}
