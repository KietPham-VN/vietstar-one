import { createRouterTransport } from '@connectrpc/connect'
import { QueryClient } from '@tanstack/react-query'
import { createMemoryHistory } from '@tanstack/react-router'
import { ScopeKind } from '@vietstar/api-client/identity'
import type { EffectivePermission } from '@vietstar/api-client/identity'
import { describe, expect, it } from 'vite-plus/test'
import { P } from '../lib/permissions'
import { createAppRouter } from '../router'
import { postLoginTarget } from './post-login-target'

const router = createAppRouter({
  queryClient: new QueryClient(),
  transport: createRouterTransport(() => {}),
  history: createMemoryHistory({ initialEntries: ['/login'] }),
})

const grants = (...codes: string[]) => codes.map((code) => ({ code, scope: { kind: ScopeKind.GLOBAL } }) as unknown as EffectivePermission)

describe('postLoginTarget', () => {
  it('returns to the preserved page with its query string and fragment', () => {
    expect(postLoginTarget(router, '/admin/users?q=an&status=active#results', grants(P.usersRead))).toBe(
      '/admin/users?q=an&status=active#results',
    )
    expect(postLoginTarget(router, '/profile?tab=password', [])).toBe('/profile?tab=password')
  })

  it('resolves pages with parameters', () => {
    expect(postLoginTarget(router, '/admin/products/p-1?tab=photos', grants(P.productsRead))).toBe('/admin/products/p-1?tab=photos')
  })

  it('falls back to the staff home page without the permission the page needs', () => {
    expect(postLoginTarget(router, '/admin/users?q=an', [])).toBe('/dashboard')
    expect(postLoginTarget(router, '/admin/roles/new', grants(P.rolesRead))).toBe('/dashboard')
  })

  it('does not count a grant limited to a branch as the permission', () => {
    const branch = [{ code: P.usersRead, scope: { kind: ScopeKind.BRANCH } }] as unknown as EffectivePermission[]
    expect(postLoginTarget(router, '/admin/users', branch)).toBe('/dashboard')
  })

  it('falls back to the staff home page for pages that do not exist', () => {
    expect(postLoginTarget(router, '/admin/nothing-here', grants(P.usersRead))).toBe('/dashboard')
    expect(postLoginTarget(router, '/admin/users/u-1/extra/segments', grants(P.usersRead))).toBe('/dashboard')
  })

  it('never leaves the site or returns to a public page', () => {
    for (const redirect of [
      undefined,
      '',
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/login?redirect=%2F',
      '/products',
    ]) {
      expect(postLoginTarget(router, redirect, grants(P.usersRead))).toBe('/dashboard')
    }
  })
})
