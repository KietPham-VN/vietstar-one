import { describe, expect, it } from 'vitest'
import { P, type PermissionCode } from '../../core/identity/permissions'
import { STAFF_ROUTES } from '../../core/routing/staff-routes'
import { breadcrumbTrail, DASHBOARD_LINKS, NAV_SECTIONS, QUICK_ACTIONS, visible } from './navigation'

const labels = (path: string, record?: string) => breadcrumbTrail(path, record).map((c) => (c.to ? `${c.label}>${c.to}` : c.label))
const HOME = 'Tổng quan>/dashboard'

describe('breadcrumbTrail', () => {
  it('shows the dashboard alone and the lists and single pages under it', () => {
    expect(labels('/dashboard')).toEqual(['Tổng quan'])
    for (const { to, label } of NAV_SECTIONS.flatMap((section) => section.items)) {
      if (to !== '/dashboard' && to !== '/pos' && to !== '/') expect(labels(to)).toEqual([HOME, label])
    }
  })

  it('names the task of a page that adds something', () => {
    expect(labels('/admin/users/new')).toEqual([HOME, 'Người dùng>/admin/users', 'Thêm người dùng'])
    expect(labels('/admin/roles/new')).toEqual([HOME, 'Vai trò & phân quyền>/admin/roles', 'Thêm vai trò'])
    expect(labels('/admin/products/new')).toEqual([HOME, 'Sản phẩm>/admin/products', 'Thêm sản phẩm'])
    expect(labels('/operations/branches/new')).toEqual([HOME, 'Chi nhánh>/operations/branches', 'Thêm chi nhánh'])
    expect(labels('/operations/menu/items/new')).toEqual([HOME, 'Thực đơn>/operations/menu', 'Thêm món'])
    expect(labels('/operations/menu/modifier-groups/new')).toEqual([HOME, 'Thực đơn>/operations/menu', 'Thêm nhóm tùy chọn'])
    expect(labels('/operations/stock/receive')).toEqual([HOME, 'Tồn kho>/operations/stock', 'Nhập kho'])
  })

  it.each([
    ['/admin/users/0190', 'Người dùng>/admin/users', 'Chi tiết người dùng'],
    ['/admin/roles/0190', 'Vai trò & phân quyền>/admin/roles', 'Chi tiết vai trò'],
    ['/admin/products/0190', 'Sản phẩm>/admin/products', 'Chi tiết sản phẩm'],
    ['/operations/branches/Q1', 'Chi nhánh>/operations/branches', 'Chi tiết chi nhánh'],
    ['/operations/menu/items/0190', 'Thực đơn>/operations/menu', 'Chi tiết món'],
    ['/operations/menu/modifier-groups/0190', 'Thực đơn>/operations/menu', 'Chi tiết nhóm tùy chọn'],
    ['/operations/recipes/0190', 'Công thức>/operations/recipes', 'Công thức của cỡ món'],
    ['/operations/recipes/modifiers/0190', 'Công thức>/operations/recipes', 'Công thức của tùy chọn'],
  ])('ends %s with the name of the record, once it is known', (path, parent, waiting) => {
    expect(labels(path)).toEqual([HOME, parent, waiting])
    expect(labels(path, 'Tên bản ghi')).toEqual([HOME, parent, 'Tên bản ghi'])
  })

  it('puts the menu of a branch under that branch', () => {
    const branches = 'Chi nhánh>/operations/branches'
    expect(labels('/operations/branches/Q1/menu')).toEqual([HOME, branches, 'Chi nhánh Q1>/operations/branches/Q1', 'Thực đơn chi nhánh'])
    expect(labels('/operations/branches/Q%201/menu')[2]).toBe('Chi nhánh Q 1>/operations/branches/Q%201')
  })

  it('repeats no label on any staff page', () => {
    for (const { path } of STAFF_ROUTES) {
      if (path.startsWith('pos')) continue
      const trail = breadcrumbTrail(`/${path.replace(/:[^/]+/g, 'Q1')}`).map((crumb) => crumb.label)
      expect(new Set(trail).size, path).toBe(trail.length)
      expect(trail, path).not.toContain('Không tìm thấy trang')
    }
  })

  it('says that an unknown path is no page', () => {
    expect(labels('/admin/unknown')).toEqual([HOME, 'Không tìm thấy trang'])
    expect(labels('/admin/users/0190/more')).toEqual([HOME, 'Không tìm thấy trang'])
  })
})

describe('navigation table', () => {
  it('gives every page an icon of its own', () => {
    const icons = NAV_SECTIONS.flatMap((section) => section.items).map((item) => item.icon)
    expect(new Set(icons).size).toBe(icons.length)
  })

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
