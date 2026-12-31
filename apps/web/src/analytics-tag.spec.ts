import { describe, expect, it } from 'vitest'
import { analyticsId, analyticsTag, isMeasuredAddress } from './analytics-tag'
import { contentSecurityPolicy } from './csp'

describe('the analytics setting', () => {
  it('passes on a measurement id', () => {
    expect(analyticsId({ VIETSTAR_ANALYTICS_ID: 'G-TEST123456' })).toBe('G-TEST123456')
    expect(analyticsTag('G-TEST123456')).toBe('<meta name="vietstar-analytics" content="G-TEST123456">')
  })

  it.each([undefined, '', 'UA-1234-1', 'GTM-ABC123', 'g-test123456', '"><script>'])('switches nothing on for %s', (id) => {
    expect(analyticsId({ VIETSTAR_ANALYTICS_ID: id })).toBe('')
    expect(analyticsTag('')).toBe('')
  })
})

describe('the addresses that may be measured', () => {
  it.each(['/', '/products', '/products/may-pha?ref=x', '/%70roducts', '/products;x=1', '/privacy'])('are the website: %s', (url) => {
    expect(isMeasuredAddress(url)).toBe(true)
  })

  it.each(['/dashboard', '/login?returnUrl=/products', '/products/%2e%2e/dashboard', '/products/../login', '/productsx', '/%E0%A4%A'])(
    'are not the pages the renderer opens for %s',
    (url) => {
      expect(isMeasuredAddress(url)).toBe(false)
    },
  )
})

describe('the policy of a page that may load Google Analytics', () => {
  const directives = (policy: string) => new Map(policy.split('; ').map((part) => [part.split(' ')[0], part.split(' ').slice(1)]))

  it('names Google only where scripts, pictures and connections come from, and only when asked', () => {
    expect(contentSecurityPolicy('<html></html>')).not.toContain('google')
    const strict = directives(contentSecurityPolicy('<html></html>'))
    const open = directives(contentSecurityPolicy('<html></html>', true))
    const added = [...open].map(([name, sources]) => [name, sources.filter((source) => !strict.get(name)?.includes(source))] as const)
    expect(Object.fromEntries(added.filter(([, sources]) => sources.length > 0))).toEqual({
      'script-src': ['https://www.googletagmanager.com'],
      'img-src': ['https://www.googletagmanager.com', 'https://*.google-analytics.com'],
      'connect-src': ['https://www.googletagmanager.com', 'https://*.google-analytics.com', 'https://*.google.com'],
    })
    expect([...strict].every(([name, sources]) => sources.every((source) => open.get(name)?.includes(source)))).toBe(true)
  })
})
