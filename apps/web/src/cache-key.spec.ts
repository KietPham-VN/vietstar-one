import { reflectComponentType, type Type } from '@angular/core'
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
