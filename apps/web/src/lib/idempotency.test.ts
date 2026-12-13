import { Code, ConnectError } from '@connectrpc/connect'
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vite-plus/test'
import { useIdempotencyKey } from './idempotency'

function keys() {
  const sent: string[] = []
  const { result } = renderHook(() => useIdempotencyKey())
  const send = (fingerprint: string, outcome: 'ok' | Code) =>
    result.current
      .run(fingerprint, async (key) => {
        sent.push(key)
        if (outcome !== 'ok') throw new ConnectError('failed', outcome)
        return key
      })
      .catch(() => undefined)
  return { sent, send }
}

describe('useIdempotencyKey', () => {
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
    const { result } = renderHook(() => useIdempotencyKey())
    await expect(result.current.run('a', async () => 7)).resolves.toBe(7)
    await expect(
      result.current.run('a', async () => {
        throw new ConnectError('denied', Code.PermissionDenied)
      }),
    ).rejects.toThrow('denied')
  })
})
