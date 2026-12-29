import { afterEach } from 'vitest'
import { clearSessionActivity } from '../app/core/session/session-activity'
import { closeSessionChannel } from '../app/core/session/session-broadcast'

// jsdom does not implement scrolling; the router's scroll restoration calls it.
window.scrollTo = () => undefined
Element.prototype.scrollIntoView = () => undefined
// Nor layout: a hint in use (shared/ui/hint.ts) watches the size of its element, and whether it is on screen.
class NoLayout {
  observe = () => undefined
  unobserve = () => undefined
  disconnect = () => undefined
}
globalThis.ResizeObserver = NoLayout
globalThis.IntersectionObserver = NoLayout as unknown as typeof IntersectionObserver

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
