import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { en as enText } from '../i18n/en'
import { changeLanguage } from '../i18n'
import { vi as viText } from '../i18n/vi'
import { isChunkLoadError, reloadOnce } from '../lib/chunk-reload'
import { createTestApp, renderApp } from '../test/render-app'
import { RootErrorBoundary } from './route-error'

// The contact page stands in for any route component that throws while rendering.
const page = vi.hoisted(() => ({ error: null as Error | null }))
vi.mock('../pages/site/contact-page', () => ({
  ContactPage: () => {
    if (page.error) throw page.error
    return <h1>contact page</h1>
  },
}))

function contactApp() {
  return createTestApp('/contact', () => {})
}

describe('router error component', () => {
  beforeEach(() => {
    // React reports every caught render error on the console.
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(async () => {
    page.error = null
    vi.restoreAllMocks()
    await changeLanguage('vi')
  })

  it('renders the translated error state for a throwing route and retries it', async () => {
    page.error = new Error('render failed')
    renderApp(contactApp())

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(viText.states.errorTitle)
    expect(alert).toHaveTextContent(viText.errors.unknown)
    // The public frame around the route stays usable.
    expect(screen.getAllByRole('link', { name: viText.site.nav.home }).length).toBeGreaterThan(0)

    page.error = null
    fireEvent.click(screen.getByRole('button', { name: viText.common.retry }))
    expect(await screen.findByRole('heading', { name: 'contact page' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('follows the interface language', async () => {
    await changeLanguage('en')
    page.error = new Error('render failed')
    renderApp(contactApp())

    expect(await screen.findByRole('alert')).toHaveTextContent(enText.states.errorTitle)
    expect(screen.getByRole('button', { name: enText.common.retry })).toBeInTheDocument()
  })

  it('offers a full reload when the route code could not be loaded', async () => {
    const reload = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload })
    page.error = new TypeError('Failed to fetch dynamically imported module: http://localhost/assets/contact-page-abc.js')
    renderApp(contactApp())

    expect(await screen.findByRole('alert')).toHaveTextContent(viText.states.chunkLoadFailed)
    fireEvent.click(screen.getByRole('button', { name: viText.common.reload }))
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('RootErrorBoundary', () => {
  it('replaces a crashed tree with the translated error state', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function Broken(): never {
      throw new Error('provider failed')
    }
    render(
      <RootErrorBoundary>
        <Broken />
      </RootErrorBoundary>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent(viText.states.errorTitle)
    expect(screen.getByRole('button', { name: viText.common.reload })).toBeInTheDocument()
    vi.restoreAllMocks()
  })
})

describe('chunk load errors', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it('recognizes failed dynamic imports from each browser', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/a.js'))).toBe(true)
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: /assets/a.js'))).toBe(true)
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/a.css'))).toBe(true)
    expect(isChunkLoadError(new Error('render failed'))).toBe(false)
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false)
  })

  it('reloads at most once within the guard window', () => {
    const reload = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload })
    expect(reloadOnce(1_000_000)).toBe(true)
    expect(reloadOnce(1_005_000)).toBe(false)
    expect(reloadOnce(1_011_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })
})
