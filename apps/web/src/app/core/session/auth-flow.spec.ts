import { leaveOneTabAtATime, SIGN_IN_LOCK, SIGN_IN_LOCK_MS } from './auth-flow'

/** A LockManager that grants one holder at a time, in request order. */
class FakeLocks {
  readonly names: string[] = []
  private tail: Promise<unknown> = Promise.resolve()

  request(name: string, callback: (lock: Lock | null) => Promise<void>): Promise<void> {
    this.names.push(name)
    const run = this.tail.then(() => callback(null))
    this.tail = run.catch(() => undefined)
    return run
  }
}

function deferred() {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((r) => (resolve = r))
  return {
    promise,
    resolve: () => {
      resolve()
    },
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('leaveOneTabAtATime', () => {
  it('lets the next tab leave only once the first released the lock', async () => {
    const locks = new FakeLocks()
    const held = deferred()
    const waits: number[] = []
    const left: string[] = []
    const wait = (ms: number) => {
      waits.push(ms)
      return held.promise
    }
    leaveOneTabAtATime(locks as unknown as LockManager, () => left.push('first'), wait)
    leaveOneTabAtATime(locks as unknown as LockManager, () => left.push('second'), wait)
    await settle()
    expect(left).toEqual(['first'])
    expect(locks.names).toEqual([SIGN_IN_LOCK, SIGN_IN_LOCK])
    expect(waits).toEqual([SIGN_IN_LOCK_MS])

    held.resolve()
    await settle()
    expect(left).toEqual(['first', 'second'])
  })

  it('leaves at once without Web Locks, and once when the lock is refused', async () => {
    const left: string[] = []
    leaveOneTabAtATime(undefined, () => left.push('no locks'))
    expect(left).toEqual(['no locks'])

    const refusing = { request: () => Promise.reject(new Error('SecurityError')) }
    leaveOneTabAtATime(refusing, () => left.push('refused'))
    await settle()
    expect(left).toEqual(['no locks', 'refused'])
  })
})
