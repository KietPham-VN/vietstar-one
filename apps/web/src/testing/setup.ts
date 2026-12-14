import { afterEach } from 'vitest'
import { clearSessionActivity } from '../app/core/session/session-activity'
import { closeSessionChannel } from '../app/core/session/session-broadcast'

// jsdom does not implement scrolling; the router's scroll restoration calls it.
window.scrollTo = () => undefined

afterEach(() => {
  // Shared between tabs in a browser; between tests here.
  clearSessionActivity()
  closeSessionChannel()
})
