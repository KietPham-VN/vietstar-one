import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vite-plus/test'
import { clearSessionActivity } from '../lib/session-activity'
import { closeSessionChannel } from '../lib/session-broadcast'

// The page tests render the application, whose routes load lazily. On a cold
// transform cache the first route chunk can take longer than Testing
// Library's 1 s default to appear, which failed up to four characterization
// tests per cold run on Windows before and after the Vite+ migration.
// Waiting longer changes no assertion; the 5 s test timeout still applies.
configure({ asyncUtilTimeout: 3000 })

// jsdom does not implement scrolling; the router's scroll restoration calls it.
window.scrollTo = () => {}

// jsdom has no ResizeObserver; Radix checkboxes measure themselves with it.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

afterEach(() => {
  cleanup()
  // Shared between tabs in a browser; between tests here.
  clearSessionActivity()
  closeSessionChannel()
})
