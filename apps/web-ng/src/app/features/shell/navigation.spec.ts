import { describe, expect, it } from 'vitest'
import { P, type PermissionCode } from '../../core/identity/permissions'
import { breadcrumbTrail, DASHBOARD_LINKS, NAV_SECTIONS, QUICK_ACTIONS, visible } from './navigation'

const labels = (path: string) => breadcrumbTrail(path).map((c) => (c.to ? `${c.label}>${c.to}` : c.label))

describe('breadcrumbTrail', () => {
  it('shows the dashboard alone and single pages under home', () => {
    expect(labels('/dashboard')).toEqual(['Tổng quan'])
    expect(labels('/profile')).toEqual(['Trang chủ>/dashboard', 'Hồ sơ của tôi'])
    expect(labels('/sessions')).toEqual(['Trang chủ>/dashboard', 'Phiên đăng nhập'])
    expect(labels('/admin/audit')).toEqual(['Trang chủ>/dashboard', 'Nhật ký kiểm tra'])
    expect(labels('/admin/site')).toEqual(['Trang chủ>/dashboard', 'Thông tin liên hệ'])
  })

  it('links create and detail pages to their section', () => {
    expect(labels('/admin/users')).toEqual(['Trang chủ>/dashboard', 'Người dùng'])
    expect(labels('/admin/users/new')).toEqual(['Trang chủ>/dashboard', 'Người dùng>/admin/users', 'Thêm người dùng'])
    expect(labels('/admin/users/0190')).toEqual(['Trang chủ>/dashboard', 'Người dùng>/admin/users', 'Chi tiết người dùng'])
    expect(labels('/admin/roles/new')).toEqual(['Trang chủ>/dashboard', 'Vai trò & phân quyền>/admin/roles', 'Thêm vai trò'])
    expect(labels('/admin/roles/0190')).toEqual(['Trang chủ>/dashboard', 'Vai trò & phân quyền>/admin/roles', 'Ma trận phân quyền'])
    expect(labels('/admin/products/new')).toEqual(['Trang chủ>/dashboard', 'Sản phẩm>/admin/products', 'Thêm sản phẩm'])
    expect(labels('/admin/products/0190')).toEqual(['Trang chủ>/dashboard', 'Sản phẩm>/admin/products', 'Thông tin'])
  })

  it('falls back to home for unknown paths', () => {
    expect(labels('/admin/unknown')).toEqual(['Trang chủ>/dashboard'])
  })
})

describe('navigation table', () => {
  const none = () => false
  const holding =
    (...codes: PermissionCode[]) =>
    (code: PermissionCode) =>
      codes.includes(code)

  it('shows ungated destinations to everyone and gated ones with their permission', () => {
    expect(NAV_SECTIONS.map((s) => visible(s.items, none).map((d) => d.to))).toEqual([['/dashboard', '/profile', '/sessions'], ['/'], []])
    expect(visible(NAV_SECTIONS[2]?.items ?? [], holding(P.usersRead)).map((d) => d.to)).toEqual(['/admin/users'])
  })

  it('lists every dashboard link with a hint and every action with a permission', () => {
    expect(DASHBOARD_LINKS.map((d) => d.to)).toEqual([
      '/admin/products',
      '/admin/users',
      '/admin/roles',
      '/admin/audit',
      '/sessions',
      '/profile',
    ])
    expect(DASHBOARD_LINKS.every((d) => d.hint)).toBe(true)
    expect(visible(QUICK_ACTIONS, holding(P.rolesCreate)).map((a) => a.id)).toEqual(['new-role'])
  })
})
