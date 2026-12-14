import { NavigationError } from '@angular/router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reloadOnStaleChunk } from './chunk-reload'

// Ported from the "chunk load errors" part of 213da57:apps/web/src/components/route-error.test.tsx.
// Angular reports a lazy route whose code is gone as a navigation error; the
// reload is guarded per address for the tab session instead of a time window.

/** Records the full-page loads instead of performing them. */
function spyOnAssign() {
  return vi.fn<(url: string) => void>()
}

function failedNavigation(url: string, error: unknown): NavigationError {
  return new NavigationError(1, url, error)
}

describe('stale route code', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it('recognizes failed dynamic imports from each browser', () => {
    const assign = spyOnAssign()
    for (const message of [
      'Failed to fetch dynamically imported module: /chunk-a.js',
      'error loading dynamically imported module: /chunk-a.js',
      'Importing a module script failed.',
    ]) {
      sessionStorage.clear()
      reloadOnStaleChunk(failedNavigation('/admin/users', new TypeError(message)), assign)
    }
    expect(assign).toHaveBeenCalledTimes(3)

    assign.mockClear()
    reloadOnStaleChunk(failedNavigation('/admin/users', new Error('render failed')), assign)
    expect(assign).not.toHaveBeenCalled()
  })

  it('reloads at most once per address, at the address being opened', () => {
    const assign = spyOnAssign()
    const stale = new TypeError('Failed to fetch dynamically imported module: /chunk-a.js')
    reloadOnStaleChunk(failedNavigation('/admin/users?q=a', stale), assign)
    reloadOnStaleChunk(failedNavigation('/admin/users?q=a', stale), assign)
    reloadOnStaleChunk(failedNavigation('/admin/roles', stale), assign)
    expect(assign.mock.calls).toEqual([['/admin/users?q=a'], ['/admin/roles']])
  })
})
