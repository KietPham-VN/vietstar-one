import { canonicalAddress } from './canonical-address'

/** Runs the middleware on `url` and reports where it redirects, or `undefined` when it passes the request on. */
function redirectOf(url: string): string | undefined {
  const [path = url] = url.split('?', 1)
  const res = { setHeader: vi.fn(), redirect: vi.fn<(status: number, location: string) => void>() }
  const next = vi.fn()
  canonicalAddress({ path, originalUrl: url }, res as never, next)
  if (next.mock.calls.length) {
    expect(res.redirect).not.toHaveBeenCalled()
    return undefined
  }
  expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache')
  expect(res.redirect).toHaveBeenCalledOnce()
  const [status, location] = res.redirect.mock.calls[0] ?? []
  expect(status).toBe(301)
  return location
}

describe('canonicalAddress', () => {
  it('passes canonical addresses on', () => {
    expect(redirectOf('/')).toBeUndefined()
    expect(redirectOf('/products')).toBeUndefined()
    expect(redirectOf('/products?category=grinder')).toBeUndefined()
  })

  it('drops trailing slashes and keeps the query', () => {
    expect(redirectOf('/products/abc/?ref=x')).toBe('/products/abc?ref=x')
    expect(redirectOf('/contact//')).toBe('/contact')
  })

  it('never redirects off the site', () => {
    expect(redirectOf('//evil.example/')).toBe('/evil.example')
    expect(redirectOf('/\\evil.example/')).toBe('/evil.example')
    expect(redirectOf('/%5Cevil.example/')).toBe('/%5Cevil.example')
  })

  it('collapses a path of slashes to the home page', () => {
    expect(redirectOf('///')).toBe('/')
  })
})
