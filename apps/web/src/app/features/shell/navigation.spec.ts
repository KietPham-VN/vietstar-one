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

  it('places the operations pages under their section', () => {
    expect(labels('/operations/figures')).toEqual(['Trang chủ>/dashboard', 'Doanh thu trong ngày'])
    expect(labels('/operations/ingredients')).toEqual(['Trang chủ>/dashboard', 'Nguyên liệu'])
    expect(labels('/operations/audit')).toEqual(['Trang chủ>/dashboard', 'Nhật ký vận hành'])
    expect(labels('/operations/branches/new')).toEqual(['Trang chủ>/dashboard', 'Chi nhánh>/operations/branches', 'Thêm chi nhánh'])
    expect(labels('/operations/branches/Q1')).toEqual(['Trang chủ>/dashboard', 'Chi nhánh>/operations/branches', 'Chi tiết chi nhánh'])
    expect(labels('/operations/menu/items/new')).toEqual(['Trang chủ>/dashboard', 'Thực đơn>/operations/menu', 'Thêm món'])
    expect(labels('/operations/recipes/0190')).toEqual(['Trang chủ>/dashboard', 'Công thức>/operations/recipes', 'Công thức của cỡ món'])
    expect(labels('/operations/recipes/modifiers/0190')).toEqual([
      'Trang chủ>/dashboard',
      'Công thức>/operations/recipes',
      'Công thức của tùy chọn',
    ])
    expect(labels('/operations/stock/receive')).toEqual(['Trang chủ>/dashboard', 'Tồn kho>/operations/stock', 'Nhập kho'])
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
    expect(NAV_SECTIONS.map((s) => visible(s.items, none).map((d) => d.to))).toEqual([
      ['/dashboard', '/profile', '/sessions'],
      [],
      [],
      ['/'],
      [],
    ])
    expect(visible(NAV_SECTIONS[4]?.items ?? [], holding(P.usersRead)).map((d) => d.to)).toEqual(['/admin/users'])
  })

  it('shows the counter and the store set-up with the operations permissions', () => {
    const cashier = holding(P.branchesRead, P.ordersRead, P.ordersCreate, P.paymentsCollect, P.shiftsOpen)
    expect(visible(NAV_SECTIONS[1]?.items ?? [], cashier).map((d) => d.to)).toEqual(['/pos'])
    expect(visible(NAV_SECTIONS[2]?.items ?? [], cashier).map((d) => d.to)).toEqual(['/operations/branches'])
    // Figures and stock look the branches up: without that permission they would only fail, so they are not offered.
    const withoutBranches = holding(P.reportsSales, P.stockRead, P.menuRead, P.ingredientsRead, P.recipesRead)
    expect(visible(NAV_SECTIONS[1]?.items ?? [], withoutBranches)).toEqual([])
    const manager = holding(P.branchesRead, P.reportsSales, P.stockRead, P.menuRead, P.ingredientsRead, P.recipesRead)
    expect(visible(NAV_SECTIONS[1]?.items ?? [], manager).map((d) => d.to)).toEqual(['/operations/figures', '/operations/stock'])
    expect(visible(NAV_SECTIONS[2]?.items ?? [], manager).map((d) => d.to)).toEqual([
      '/operations/branches',
      '/operations/menu',
      '/operations/ingredients',
      '/operations/recipes',
    ])
  })

  it('lists every dashboard link with a hint and every action with a permission', () => {
    expect(DASHBOARD_LINKS.map((d) => d.to)).toEqual([
      '/pos',
      '/operations/figures',
      '/operations/stock',
      '/operations/audit',
      '/operations/branches',
      '/operations/menu',
      '/operations/ingredients',
      '/operations/recipes',
      '/admin/products',
      '/admin/leads',
      '/admin/users',
      '/admin/roles',
      '/admin/audit',
      '/sessions',
      '/profile',
    ])
    expect(DASHBOARD_LINKS.every((d) => d.hint)).toBe(true)
    expect(visible(QUICK_ACTIONS, holding(P.rolesCreate)).map((a) => a.id)).toEqual(['new-role'])
    expect(visible(QUICK_ACTIONS, holding(P.stockReceive, P.menuManage, P.branchesManage)).map((a) => a.id)).toEqual(['new-branch'])
    expect(
      visible(QUICK_ACTIONS, holding(P.stockReceive, P.branchesRead, P.ingredientsRead, P.menuManage, P.menuRead, P.branchesManage)).map(
        (a) => a.id,
      ),
    ).toEqual(['receive-stock', 'new-menu-item', 'new-branch'])
  })
})
