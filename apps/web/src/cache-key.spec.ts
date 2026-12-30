import { reflectComponentType, type Type } from '@angular/core'
import { DefaultUrlSerializer } from '@angular/router'
import { RenderMode } from '@angular/ssr'
import { describe, expect, it } from 'vitest'
import { serverRoutes } from './app/app.routes.server'
import { SITE_ROUTES } from './app/features/site/site.routes'
import { cacheKey, PAGE_PARAMETERS } from './cache-key'

const sorted = (names: readonly (string | undefined)[]) => names.map((name) => name ?? '').toSorted((a, b) => a.localeCompare(b))

describe('cacheKey', () => {
  it('keeps the whole query of a path in an encoded or matrix form, which may be a rendered page', () => {
    expect(cacheKey('h', '/%70roducts?q=coffee')).not.toBe(cacheKey('h', '/%70roducts?q=tea'))
    expect(cacheKey('h', '/products;x=1?q=coffee')).not.toBe(cacheKey('h', '/products;x=1?q=tea'))
    expect(cacheKey('h', '/%70roducts')).toBe('h /%70roducts')
  })

  it('keeps the whole query of every spelling the router reads as the product list', () => {
    const serializer = new DefaultUrlSerializer()
    for (const path of ['//products', '///products', '/products//', '/(products)', '/(primary:products)', '/%70roducts', '/products;x=1']) {
      // The premise: the router finds the one segment "products" in this spelling, so the list page renders.
      const segments = serializer.parse(path).root.children['primary']?.segments.map((segment) => segment.path)
      expect(segments, path).toEqual(['products'])
      expect(cacheKey('h', `${path}?q=coffee`), path).toBe(`h ${path}?q=coffee`)
      expect(cacheKey('h', `${path}?q=coffee`), path).not.toBe(cacheKey('h', `${path}?q=tea`))
    }
  })

  it('drops what a page does not read', () => {
    expect(cacheKey('shop.test', '/?utm_source=mail&fbclid=1')).toBe(cacheKey('shop.test', '/'))
    expect(cacheKey('shop.test', '/products/may-pha?ref=x')).toBe(cacheKey('shop.test', '/products/may-pha'))
    expect(cacheKey('shop.test', '/contact?gclid=9')).toBe(cacheKey('shop.test', '/contact'))
    expect(cacheKey('shop.test', '/products?utm_source=mail')).toBe(cacheKey('shop.test', '/products'))
  })

  it('keeps what a page reads, in one order', () => {
    expect(cacheKey('shop.test', '/products?q=a')).not.toBe(cacheKey('shop.test', '/products?q=b'))
    expect(cacheKey('shop.test', '/products?q=a')).not.toBe(cacheKey('shop.test', '/products'))
    expect(cacheKey('shop.test', '/products?q=')).not.toBe(cacheKey('shop.test', '/products'))
    expect(cacheKey('shop.test', '/products?category=grinder')).not.toBe(cacheKey('shop.test', '/products?condition=grinder'))
    expect(cacheKey('shop.test', '/products?q=a&category=grinder&utm=1')).toBe(cacheKey('shop.test', '/products?category=grinder&q=a'))
    // A value cannot pass for a second parameter, and a repeated parameter is not the same as one.
    expect(cacheKey('shop.test', '/products?q=a%26category%3Dgrinder')).not.toBe(cacheKey('shop.test', '/products?q=a&category=grinder'))
    expect(cacheKey('shop.test', '/products?q=a&q=b')).not.toBe(cacheKey('shop.test', '/products?q=a'))
  })

  it('keeps the whole address when the router reads another query than the key would', () => {
    // The router stops at a second "?" and at a piece that starts with "=", and fails on a broken escape: it renders
    // the unfiltered list for these, which must not be stored as the page of the filter.
    const filtered = cacheKey('shop.test', '/products?category=grinder')
    for (const url of [
      '/products?a?&category=grinder',
      '/products?=x&category=grinder',
      '/products?x=%FF&category=grinder',
      '/products?x=%&category=grinder',
      '/products?category=grinder#top',
      '/products?q=a#b',
    ]) {
      expect(cacheKey('shop.test', url), url).toBe(`shop.test ${url}`)
      expect(cacheKey('shop.test', url), url).not.toBe(filtered)
    }
    // Empty pieces and a "?" or "=" inside a value are read alike by both.
    expect(cacheKey('shop.test', '/products?&&category=grinder&')).toBe(filtered)
    expect(cacheKey('shop.test', '/products?utm=a?b=c&category=grinder')).toBe(filtered)
  })

  it('names in a normalised key exactly the parameters the router gives the page', () => {
    const router = new DefaultUrlSerializer()
    const pieces = [
      'q=a',
      'category=grinder',
      'condition=used',
      'q=',
      'q',
      'utm=1',
      '',
      '=x',
      'a?',
      '?q=b',
      'q=a?b',
      'q=a=b',
      'q=a+b',
      'q=%C3%A0',
      'x=%FF',
      'q=a%26category%3Dgrinder',
    ]
    for (const first of pieces) {
      for (const second of pieces) {
        for (const third of ['', 'category=mill']) {
          const url = `/products?${[first, second, third].join('&')}`
          const key = cacheKey('h', url)
          if (key === `h ${url}`) continue
          const seen = router.parse(url).queryParamMap
          const expected = ['category', 'condition', 'q'].flatMap((name) =>
            seen.getAll(name).map((value) => `${name}=${encodeURIComponent(value)}`),
          )
          expect(key, url).toBe(expected.length > 0 ? `h /products?${expected.join('&')}` : 'h /products')
        }
      }
    }
  })

  it('keeps apart the contact pages whose form starts with another product, topic or search', () => {
    const pages = ['', '?product=may-a', '?product=may-b', '?topic=vita-coffee', '?q=ek43', '?q=ek44'].map((query) =>
      cacheKey('shop.test', `/contact${query}`),
    )
    expect(new Set(pages).size).toBe(pages.length)
    expect(cacheKey('shop.test', '/contact?utm_source=mail&product=may-a')).toBe(cacheKey('shop.test', '/contact?product=may-a'))
  })

  it('separates hosts and paths', () => {
    expect(cacheKey('a.test', '/')).not.toBe(cacheKey('b.test', '/'))
    expect(cacheKey('a.test', '/products/a')).not.toBe(cacheKey('a.test', '/products/b'))
    expect(cacheKey('a.test', '/products/a/b?q=1')).toBe(cacheKey('a.test', '/products/a/b'))
  })

  it('keys a client-rendered address by its path', () => {
    expect(cacheKey('shop.test', '/login?returnUrl=%2Fadmin')).toBe(cacheKey('shop.test', '/login'))
    expect(cacheKey('shop.test', '/admin/users?status=active')).toBe(cacheKey('shop.test', '/admin/users'))
    expect(cacheKey('shop.test', '/admin/users')).not.toBe(cacheKey('shop.test', '/admin/roles'))
  })

  it('lists exactly the server-rendered routes', () => {
    const rendered = serverRoutes.filter((route) => route.renderMode === RenderMode.Server).map((route) => route.path)
    expect(sorted(Object.keys(PAGE_PARAMETERS))).toEqual(sorted(rendered))
  })

  it('lists every parameter a server-rendered page binds from its address', async () => {
    // withComponentInputBinding gives a routed page its query parameters as inputs: an input that is not a path
    // parameter is a query parameter the rendered page depends on.
    const pages = SITE_ROUTES.flatMap((layout) => layout.children ?? [])
    expect(sorted(pages.map((page) => page.path))).toEqual(sorted(Object.keys(PAGE_PARAMETERS)))
    for (const page of pages) {
      const component = (await page.loadComponent?.()) as Type<unknown>
      const pathParameters = [...(page.path ?? '').matchAll(/:(\w+)/g)].map((match) => match[1])
      const bound = (reflectComponentType(component)?.inputs ?? [])
        .map((input) => input.templateName)
        .filter((name) => !pathParameters.includes(name))
      expect(sorted(bound), `/${page.path}`).toEqual(sorted(PAGE_PARAMETERS[page.path ?? ''] ?? []))
    }
    // The pages are loaded as the router loads them, which compiles them on first use.
  }, 60_000)
})
