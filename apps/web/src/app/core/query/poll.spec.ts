import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pollWhileVisible, type PolledDocument } from './poll'

/** A page whose visibility the test sets. */
function page() {
  const events = new EventTarget()
  const state = { visibilityState: 'visible' as DocumentVisibilityState }
  const document: PolledDocument = {
    get visibilityState() {
      return state.visibilityState
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  }
  return {
    document,
    show(visible: boolean) {
      state.visibilityState = visible ? 'visible' : 'hidden'
      events.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

describe('pollWhileVisible', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('loads at each interval', () => {
    const load = vi.fn()
    const stop = pollWhileVisible(page().document, { intervalMs: 10_000, busy: () => false, load })

    vi.advanceTimersByTime(30_000)

    expect(load).toHaveBeenCalledTimes(3)
    stop()
  })

  it('lets a load slower than the interval finish instead of starting another', () => {
    let busy = false
    const load = vi.fn(() => {
      busy = true
    })
    const stop = pollWhileVisible(page().document, { intervalMs: 10_000, busy: () => busy, load })

    // The first response takes 25 s: the ticks at 20 s and 30 s find it running.
    vi.advanceTimersByTime(30_000)
    expect(load).toHaveBeenCalledTimes(1)

    busy = false
    vi.advanceTimersByTime(10_000)
    expect(load).toHaveBeenCalledTimes(2)
    stop()
  })

  it('sends nothing while the page is hidden and loads at once when it is shown again', () => {
    const load = vi.fn()
    const tab = page()
    const stop = pollWhileVisible(tab.document, { intervalMs: 10_000, busy: () => false, load })

    tab.show(false)
    vi.advanceTimersByTime(60_000)
    expect(load).not.toHaveBeenCalled()

    tab.show(true)
    expect(load).toHaveBeenCalledTimes(1)
    stop()
  })

  it('stops', () => {
    const load = vi.fn()
    const tab = page()
    pollWhileVisible(tab.document, { intervalMs: 10_000, busy: () => false, load })()

    vi.advanceTimersByTime(30_000)
    tab.show(true)

    expect(load).not.toHaveBeenCalled()
  })
})
