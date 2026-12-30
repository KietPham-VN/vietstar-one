import { Code, ConnectError } from '@connectrpc/connect'
import { describe, expect, it } from 'vitest'
import { IdempotencyKey, IdempotencyKeys } from './idempotency'

// Ported from 213da57:apps/web/src/lib/idempotency.test.ts (useIdempotencyKey → IdempotencyKey).

function keys() {
  const sent: string[] = []
  const attempt = new IdempotencyKey()
  const send = (fingerprint: string, outcome: 'ok' | Code) =>
    attempt
      .run(fingerprint, (key) => {
        sent.push(key)
        return outcome === 'ok' ? Promise.resolve(key) : Promise.reject(new ConnectError('failed', outcome))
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

  it('reports an input as unresolved exactly while its key is kept', async () => {
    const attempt = new IdempotencyKey()
    const fail = (code: Code) => attempt.run('a', () => Promise.reject(new ConnectError('failed', code))).catch(() => undefined)
    expect(attempt.unresolved('a')).toBe(false)
    for (const code of [Code.Unavailable, Code.DeadlineExceeded, Code.Unknown, Code.Canceled, Code.Internal]) {
      await fail(code)
      expect(attempt.unresolved('a'), String(code)).toBe(true)
      expect(attempt.unresolved('b')).toBe(false)
    }
    await fail(Code.InvalidArgument)
    expect(attempt.unresolved('a')).toBe(false)
    await fail(Code.Unavailable)
    await attempt.run('a', () => Promise.resolve(1))
    expect(attempt.unresolved('a')).toBe(false)
  })

  it('passes the result and the error through', async () => {
    const attempt = new IdempotencyKey()
    await expect(attempt.run('a', () => Promise.resolve(7))).resolves.toBe(7)
    await expect(attempt.run('a', () => Promise.reject(new ConnectError('denied', Code.PermissionDenied)))).rejects.toThrow('denied')
  })
})

describe('IdempotencyKeys', () => {
  it('keeps the key of an unanswered submission while others are sent, and no longer than that', async () => {
    const attempts = new IdempotencyKeys()
    const sent: string[] = []
    const send = (fingerprint: string, answered: boolean) =>
      attempts
        .run(fingerprint, (key) => {
          sent.push(key)
          return answered ? Promise.resolve() : Promise.reject(new ConnectError('lost', Code.DeadlineExceeded))
        })
        .catch(() => undefined)

    await send('a', false)
    await send('b', true)
    await send('a', true)
    expect(sent[1]).not.toBe(sent[0])
    expect(sent[2]).toBe(sent[0])

    await send('a', true)
    expect(sent[3]).not.toBe(sent[0])
  })
})
