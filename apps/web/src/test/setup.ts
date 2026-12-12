import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import '../i18n'

// jsdom does not implement scrolling; the router's scroll restoration calls it.
window.scrollTo = () => {}

afterEach(() => {
  cleanup()
})
