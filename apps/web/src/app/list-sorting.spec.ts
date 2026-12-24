import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { InventoryService, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { choose, renderStaff, rowTexts } from '../testing/operations-menu'
import {
  byText,
  click,
  fieldByLabel,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  type RenderedApp,
  tableByCaption,
  type,
} from '../testing/render-app'
import { P } from './core/identity/permissions'

// The order of the staff lists (issue #108): chosen in the headers, or in the bar on a narrow screen, kept in the
// address and applied by the server to the whole list.

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const header = (app: RenderedApp, name: string) => {
  const cell = byText(app.root, 'th button', name).closest('th')
  if (!cell) throw new Error(`no header ${name}`)
  return cell
}
const press = (app: RenderedApp, name: string) => {
  const button = byText(app.root, 'th button', name)
  button.focus()
  return click(app, button)
}

describe('list order', () => {
  it('sorts users on the server from the first page, with the filters kept', async () => {
    const asked: [string, string, string][] = []
    const app = await renderStaff('/admin/users?q=an', { global: [P.usersRead] }, (router) =>
      router.service(UserService, {
        listUsers: (request) => {
          asked.push([request.sort, request.pageToken, request.search])
          return { users: [{ id: 'u-1', username: 'an', displayName: 'An' }], nextPageToken: request.pageToken ? '' : 'cursor-2' }
        },
      }),
    )
    await findBy(app, () => header(app, 'Người dùng'))
    expect(header(app, 'Người dùng').getAttribute('aria-sort')).toBe('none')
    await click(app, byText(app.root, 'button', 'Sau'))
    await press(app, 'Người dùng')
    await findBy(app, () => {
      expect(header(app, 'Người dùng').getAttribute('aria-sort')).toBe('ascending')
      expect(hasText(app.root, 'Trang 1')).toBe(true)
    })
    // The headers stay while the rows load: the one pressed keeps the focus.
    expect(document.activeElement).toBe(byText(app.root, 'th button', 'Người dùng'))
    await press(app, 'Người dùng')
    await findBy(app, () => {
      expect(header(app, 'Người dùng').getAttribute('aria-sort')).toBe('descending')
    })
    // Another column, then the reset; the search stays.
    await press(app, 'Ngày tạo')
    await findBy(app, () => {
      expect(header(app, 'Người dùng').getAttribute('aria-sort')).toBe('none')
    })
    await click(app, byText(app.root, 'button', 'Về thứ tự mặc định'))
    await findBy(app, () => {
      expect(asked).toEqual([
        ['', '', 'an'],
        ['', 'cursor-2', 'an'],
        ['display_name', '', 'an'],
        ['-display_name', '', 'an'],
        ['created_at', '', 'an'],
        ['', '', 'an'],
      ])
    })
    // Clearing the filters keeps the order.
    await press(app, 'Cập nhật lần cuối')
    await click(app, byText(app.root, 'button', 'Xóa bộ lọc'))
    await findBy(app, () => {
      expect(asked.at(-1)).toEqual(['updated_at', '', ''])
    })
    expect(document.activeElement).toBe(fieldByLabel(app.root, 'Tìm người dùng'))
  })

  it('shows products by the last change unless another order is chosen, also from the bar', async () => {
    const asked: string[] = []
    const app = await renderStaff('/admin/products?sort=-unknown', { global: [P.productsRead] }, (router) =>
      router.service(ProductService, {
        listProducts: (request) => {
          asked.push(request.sort)
          return { products: [{ id: 'p-1', slug: 'ek43', name: 'Máy xay EK43' }] }
        },
      }),
    )
    await findBy(app, () => {
      expect(header(app, 'Cập nhật lần cuối').getAttribute('aria-sort')).toBe('descending')
    })
    await choose(app, fieldByLabel(app.root, 'Sắp xếp theo'), 'price')
    await findBy(app, () => {
      expect(header(app, 'Giá tham khảo (VND)').getAttribute('aria-sort')).toBe('ascending')
    })
    await click(app, byText(app.root, 'button', 'Chiều sắp xếp: Tăng dần'))
    await findBy(app, () => {
      expect(asked).toEqual(['-updated_at', 'price', '-price'])
    })
  })

  it('filters and orders the roles it has, the built-in one in Vietnamese', async () => {
    const role = (id: string, name: string, description: string, count: number) => ({
      id,
      name,
      description,
      permissionCodes: Array.from({ length: count }, (_, index) => `code.${String(index)}`),
      system: name === 'Administrator',
    })
    const app = await renderStaff('/admin/roles', { global: [P.rolesRead] }, (router) =>
      router.service(RoleService, {
        listRoles: () => ({
          roles: [
            role('r-1', 'Administrator', 'Full access', 9),
            role('r-2', 'Ấm trà', 'Của quầy', 2),
            role('r-3', 'An ninh', '', 2),
            role('r-4', 'Đêm', '', 1),
          ],
        }),
      }),
    )
    const names = () => rowTexts(tableByCaption(app.root, 'Vai trò')).map((row) => row.split(' | ')[0])
    await findBy(app, () => {
      expect(names()).toEqual(['Quản trị viênVai trò có sẵn, luôn giữ mọi quyền trên toàn hệ thống.', 'Ấm tràCủa quầy', 'An ninh', 'Đêm'])
    })
    expect(hasText(app.root, 'Tổng số 4 vai trò')).toBe(true)
    await press(app, 'Tên')
    await findBy(app, () => {
      expect(names().map((name) => name?.slice(0, 3))).toEqual(['An ', 'Ấm ', 'Đêm', 'Quả'])
    })
    await press(app, 'Số quyền')
    await findBy(app, () => {
      expect(names().map((name) => name?.slice(0, 3))).toEqual(['Đêm', 'An ', 'Ấm ', 'Quả'])
    })
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate')
    await type(app, fieldByLabel(app.root, 'Tìm vai trò'), 'am tra')
    await findBy(app, () => {
      expect(names()).toEqual(['Ấm tràCủa quầy'])
      expect(hasText(app.root, '1 trong tổng số 4 vai trò')).toBe(true)
    })
    // Back leaves the page instead of undoing one key at a time.
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ replaceUrl: true }))
  })

  it('keeps the stock history’s filters in the address', async () => {
    const asked: { ingredientId: string; type: StockMovementType; oldestFirst: boolean }[] = []
    const app = await renderStaff(
      '/operations/stock?branch=Q1&ingredient=g-2&type=receipt&sort=occurred_at',
      { global: [P.branchesRead, P.stockRead] },
      (router) =>
        router.service(InventoryService, {
          listStockBalances: () => ({
            balances: [
              { ingredientId: 'g-1', ingredientName: 'Cà phê', baseUnit: BaseUnit.GRAM },
              { ingredientId: 'g-2', ingredientName: 'Sữa', baseUnit: BaseUnit.MILLILITRE },
            ],
          }),
          listStockMovements: ({ ingredientId, type: kind, oldestFirst }) => {
            asked.push({ ingredientId, type: kind, oldestFirst })
            return { movements: [] }
          },
        }),
    )
    await findBy(app, () => {
      expect(asked).toEqual([{ ingredientId: 'g-2', type: StockMovementType.RECEIPT, oldestFirst: true }])
    })
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate')
    await press(app, 'Thời điểm')
    await findBy(app, () => {
      expect(asked.at(-1)?.oldestFirst).toBe(false)
    })
    // The history is far down the page: a filter must not scroll back to the top.
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ scroll: 'manual' }))
  })

  it('asks nothing for a reversed period of the stock history', async () => {
    const asked: unknown[] = []
    const reversed = await renderStaff(
      '/operations/stock?branch=Q1&from=2026-12-21&to=2026-12-20',
      { global: [P.branchesRead, P.stockRead] },
      (router) =>
        router.service(InventoryService, {
          listStockBalances: () => ({ balances: [{ ingredientId: 'g-1', ingredientName: 'Cà phê', baseUnit: BaseUnit.GRAM }] }),
          listStockMovements: () => {
            asked.push('movements')
            return { movements: [] }
          },
        }),
    )
    await findBy(reversed, () => byText(reversed.root, '[role="alert"]', '“Từ ngày” phải trước hoặc trùng “Đến ngày”.'))
    expect(asked).toEqual([])
  })
})
