import { describe, expect, it } from 'vitest'
import { forgetSignIn, PENDING_SIGN_IN_MAX_AGE_MS, pendingSignIn, rememberSignIn } from './pending-sign-in'

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    clear: () => {
      values.clear()
    },
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  }
}

describe('pending sign-in', () => {
  it('remembers the target and whether it was retried', () => {
    const storage = memoryStorage()
    rememberSignIn(storage, '/admin/users?q=a#results', 1_000)
    expect(pendingSignIn(storage, 2_000)).toEqual({ target: '/admin/users?q=a#results', startedAt: 1_000, retried: false })
    rememberSignIn(storage, '/profile', 3_000, true)
    expect(pendingSignIn(storage, 3_000)?.retried).toBe(true)
  })

  it('ignores stale, future, malformed or forgotten entries', () => {
    const storage = memoryStorage()
    rememberSignIn(storage, '/profile', 0)
    expect(pendingSignIn(storage, PENDING_SIGN_IN_MAX_AGE_MS + 1)).toBeUndefined()
    rememberSignIn(storage, '/profile', 5_000)
    expect(pendingSignIn(storage, 4_000)).toBeUndefined()
    storage.setItem('vietstar.pending-sign-in', '{"target":1}')
    expect(pendingSignIn(storage, 0)).toBeUndefined()
    storage.setItem('vietstar.pending-sign-in', 'not json')
    expect(pendingSignIn(storage, 0)).toBeUndefined()
    rememberSignIn(storage, '/profile', 0)
    forgetSignIn(storage)
    expect(pendingSignIn(storage, 0)).toBeUndefined()
  })

  it('works without storage', () => {
    rememberSignIn(undefined, '/profile', 0)
    expect(pendingSignIn(undefined, 0)).toBeUndefined()
    forgetSignIn(undefined)
  })
})
