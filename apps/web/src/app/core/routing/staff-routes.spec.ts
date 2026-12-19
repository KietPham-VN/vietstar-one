import { create } from '@bufbuild/protobuf'
import { type EffectivePermission, EffectivePermissionSchema, ScopeKind } from '@vietstar/api-client/identity'
import { describe, expect, it } from 'vitest'
import { P } from '../identity/permissions'
import { canOpenStaffPath, postLoginTarget } from './staff-routes'

// Ported from 213da57:apps/web/src/auth/post-login-target.test.ts. The legacy helper
// matched against the TanStack router; this one matches the staff route
// table the Angular routes are built from.

const grants = (...codes: string[]): EffectivePermission[] =>
  codes.map((code) => create(EffectivePermissionSchema, { code, scope: { kind: ScopeKind.GLOBAL } }))

describe('canOpenStaffPath', () => {
  it('needs the lookups a page makes as well as its own permission', () => {
    const holding =
      (...codes: string[]) =>
      (code: string) =>
        codes.includes(code)
    expect(canOpenStaffPath('/operations/recipes', holding(P.recipesRead))).toBe(false)
    expect(canOpenStaffPath('/operations/recipes', holding(P.recipesRead, P.menuRead))).toBe(true)
    expect(canOpenStaffPath('/operations/stock/receive', holding(P.stockReceive, P.branchesRead))).toBe(false)
    expect(canOpenStaffPath('/pos/Q1', holding(P.ordersCreate, P.branchesRead, P.shiftsRead, P.menuRead, P.ordersRead))).toBe(true)
    expect(canOpenStaffPath('/', holding())).toBe(true)
  })

  it('sends a user back to the home page for a page whose lookups they lack', () => {
    expect(postLoginTarget('/operations/figures', grants(P.reportsSales))).toBe('/dashboard')
    expect(postLoginTarget('/operations/figures', grants(P.reportsSales, P.branchesRead))).toBe('/operations/figures')
  })
})

describe('postLoginTarget', () => {
  it('returns to the preserved page with its query string and fragment', () => {
    expect(postLoginTarget('/admin/users?q=an&status=active#results', grants(P.usersRead))).toBe('/admin/users?q=an&status=active#results')
    expect(postLoginTarget('/profile?tab=password', [])).toBe('/profile?tab=password')
  })

  it('resolves pages with parameters', () => {
    expect(postLoginTarget('/admin/products/p-1?tab=photos', grants(P.productsRead))).toBe('/admin/products/p-1?tab=photos')
  })

  it('falls back to the staff home page without the permission the page needs', () => {
    expect(postLoginTarget('/admin/users?q=an', [])).toBe('/dashboard')
    expect(postLoginTarget('/admin/roles/new', grants(P.rolesRead))).toBe('/dashboard')
  })

  it('does not count a grant limited to a branch as the permission', () => {
    const branch = [create(EffectivePermissionSchema, { code: P.usersRead, scope: { kind: ScopeKind.BRANCH } })]
    expect(postLoginTarget('/admin/users', branch)).toBe('/dashboard')
  })

  it('falls back to the staff home page for pages that do not exist', () => {
    expect(postLoginTarget('/admin/nothing-here', grants(P.usersRead))).toBe('/dashboard')
    expect(postLoginTarget('/admin/users/u-1/extra/segments', grants(P.usersRead))).toBe('/dashboard')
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
      expect(postLoginTarget(redirect, grants(P.usersRead))).toBe('/dashboard')
    }
  })
})
