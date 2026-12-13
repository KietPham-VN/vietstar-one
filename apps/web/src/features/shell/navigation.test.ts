import { describe, expect, it } from 'vitest'
import { P, type PermissionCode } from '../../lib/permissions'
import { breadcrumbTrail, DASHBOARD_LINKS, NAV_SECTIONS, QUICK_ACTIONS, visible } from './navigation'

const labels = (path: string) => breadcrumbTrail(path).map((c) => (c.to ? `${c.label}>${c.to}` : c.label))

describe('breadcrumbTrail', () => {
  it('shows the dashboard alone and single pages under home', () => {
    expect(labels('/dashboard')).toEqual(['nav.dashboard'])
    expect(labels('/profile')).toEqual(['ui.shell.home>/dashboard', 'nav.profile'])
    expect(labels('/sessions')).toEqual(['ui.shell.home>/dashboard', 'nav.sessions'])
    expect(labels('/admin/audit')).toEqual(['ui.shell.home>/dashboard', 'nav.audit'])
    expect(labels('/admin/site')).toEqual(['ui.shell.home>/dashboard', 'catalog.nav.site'])
  })

  it('links create and detail pages to their section', () => {
    expect(labels('/admin/users')).toEqual(['ui.shell.home>/dashboard', 'nav.users'])
    expect(labels('/admin/users/new')).toEqual(['ui.shell.home>/dashboard', 'nav.users>/admin/users', 'users.create.title'])
    expect(labels('/admin/users/0190')).toEqual(['ui.shell.home>/dashboard', 'nav.users>/admin/users', 'users.detail.title'])
    expect(labels('/admin/roles/new')).toEqual(['ui.shell.home>/dashboard', 'nav.roles>/admin/roles', 'roles.editor.createTitle'])
    expect(labels('/admin/roles/0190')).toEqual(['ui.shell.home>/dashboard', 'nav.roles>/admin/roles', 'ui.roles.matrix'])
    expect(labels('/admin/products/new')).toEqual(['ui.shell.home>/dashboard', 'catalog.nav.products>/admin/products', 'catalog.create.title'])
    expect(labels('/admin/products/0190')).toEqual([
      'ui.shell.home>/dashboard',
      'catalog.nav.products>/admin/products',
      'catalog.editor.tabDetails',
    ])
  })

  it('falls back to home for unknown paths', () => {
    expect(labels('/admin/unknown')).toEqual(['ui.shell.home>/dashboard'])
  })
})

describe('navigation table', () => {
  const none = () => false
  const holding = (...codes: PermissionCode[]) => (code: PermissionCode) => codes.includes(code)

  it('shows ungated destinations to everyone and gated ones with their permission', () => {
    expect(NAV_SECTIONS.map((s) => visible(s.items, none).map((d) => d.to))).toEqual([['/dashboard', '/profile', '/sessions'], ['/'], []])
    expect(visible(NAV_SECTIONS[2].items, holding(P.usersRead)).map((d) => d.to)).toEqual(['/admin/users'])
  })

  it('lists every dashboard link with a hint and every action with a permission', () => {
    expect(DASHBOARD_LINKS.map((d) => d.to)).toEqual(['/admin/products', '/admin/users', '/admin/roles', '/admin/audit', '/sessions', '/profile'])
    expect(DASHBOARD_LINKS.every((d) => d.hint)).toBe(true)
    expect(visible(QUICK_ACTIONS, holding(P.rolesCreate)).map((a) => a.id)).toEqual(['new-role'])
  })
})
