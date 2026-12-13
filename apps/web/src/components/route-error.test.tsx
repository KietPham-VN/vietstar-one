import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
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
  afterEach(() => {
    page.error = null
    localStorage.removeItem('vietstar.language')
    vi.restoreAllMocks()
  })

  it('renders the Vietnamese error state for a throwing route and retries it', async () => {
    page.error = new Error('render failed')
    renderApp(contactApp())

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Không thể tải dữ liệu')
    expect(alert).toHaveTextContent('Đã xảy ra lỗi không mong muốn. Vui lòng thử lại.')
    // The public frame around the route stays usable.
    expect(screen.getAllByRole('link', { name: 'Trang chủ' }).length).toBeGreaterThan(0)

    page.error = null
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByRole('heading', { name: 'contact page' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps errors in Vietnamese with an old English preference', async () => {
    localStorage.setItem('vietstar.language', 'en')
    page.error = new Error('render failed')
    renderApp(contactApp())

    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tải dữ liệu')
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeInTheDocument()
  })

  it('offers a full reload when the route code could not be loaded', async () => {
    const reload = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload })
    page.error = new TypeError('Failed to fetch dynamically imported module: http://localhost/assets/contact-page-abc.js')
    renderApp(contactApp())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Không tải được phần này của ứng dụng. Ứng dụng có thể vừa được cập nhật; hãy tải lại trang.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại trang' }))
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('RootErrorBoundary', () => {
  it('replaces a crashed tree with the Vietnamese error state', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function Broken(): never {
      throw new Error('provider failed')
    }
    render(
      <RootErrorBoundary>
        <Broken />
      </RootErrorBoundary>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Không thể tải dữ liệu')
    expect(screen.getByRole('button', { name: 'Tải lại trang' })).toBeInTheDocument()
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
