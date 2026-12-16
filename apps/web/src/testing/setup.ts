import { afterEach, vi } from 'vitest'
import { clearSessionActivity } from '../app/core/session/session-activity'
import { closeSessionChannel } from '../app/core/session/session-broadcast'

// A test may wait several times for the application (findBy waits up to 10 s each); the default
// 5 s per test is too short on a loaded CI runner. A passing test is unaffected.
vi.setConfig({ testTimeout: 30_000 })

// jsdom does not implement scrolling; the router's scroll restoration calls it.
window.scrollTo = () => undefined

afterEach(() => {
  // Shared between tabs in a browser; between tests here.
  clearSessionActivity()
  closeSessionChannel()
})
