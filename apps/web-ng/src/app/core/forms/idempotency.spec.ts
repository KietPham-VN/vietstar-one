import { Code, ConnectError } from '@connectrpc/connect'
import { describe, expect, it } from 'vitest'
import { IdempotencyKey } from './idempotency'

// Ported from apps/web/src/lib/idempotency.test.ts (useIdempotencyKey → IdempotencyKey).

function keys() {
  const sent: string[] = []
  const attempt = new IdempotencyKey()
  const send = (fingerprint: string, outcome: 'ok' | Code) =>
    attempt
      .run(fingerprint, async (key) => {
        sent.push(key)
        if (outcome !== 'ok') throw new ConnectError('failed', outcome)
        return key
      })
      .catch(() => undefined)
  return { sent, send }
}

describe('IdempotencyKey', () => {
  it('reuses the key only to retry the same input after a transient failure', async () => {
    const { sent, send } = keys()
    await send('a', Code.Unavailable)
    await send('a', Code.DeadlineExceeded)
    await send('a', 'ok')
    expect(sent[1]).toBe(sent[0])
    expect(sent[2]).toBe(sent[0])

    await send('a', 'ok')
    expect(sent[3]).not.toBe(sent[0])
  })

  it('starts a new attempt after a definitive answer or a changed input', async () => {
    const { sent, send } = keys()
    await send('a', Code.AlreadyExists)
    await send('a', Code.Unavailable)
    expect(sent[1]).not.toBe(sent[0])

    await send('b', Code.Unavailable)
    expect(sent[2]).not.toBe(sent[1])
  })

  it('passes the result and the error through', async () => {
    const attempt = new IdempotencyKey()
    await expect(attempt.run('a', async () => 7)).resolves.toBe(7)
    await expect(
      attempt.run('a', async () => {
        throw new ConnectError('denied', Code.PermissionDenied)
      }),
    ).rejects.toThrow('denied')
  })
})
