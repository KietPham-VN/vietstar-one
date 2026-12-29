import { afterEach } from 'vitest'
import { clearSessionActivity } from '../app/core/session/session-activity'
import { closeSessionChannel } from '../app/core/session/session-broadcast'

// jsdom does not implement scrolling; the router's scroll restoration calls it.
window.scrollTo = () => undefined
Element.prototype.scrollIntoView = () => undefined
// Nor layout: an open hint (shared/ui/hint.ts) watches its element's size.
globalThis.ResizeObserver = class {
  observe = () => undefined
  unobserve = () => undefined
  disconnect = () => undefined
}

afterEach(() => {
  // Shared between tabs in a browser; between tests here.
  clearSessionActivity()
  closeSessionChannel()
  // The runner shares one jsdom between test files (Angular's Vitest runner defaults to isolate: false), so what a
  // test leaves in storage reaches the next file: a pending sign-in from the login page tests sent a later staff
  // page test to that sign-in's target.
  sessionStorage.clear()
  localStorage.clear()
})
