// Selling on a phone: the counter below 768 px (vietstar-one#270).
import { BreakpointObserver } from '@angular/cdk/layout'
import { Location } from '@angular/common'
import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { OrderService } from '@vietstar/api-client/operations/orders'
import { ShiftService } from '@vietstar/api-client/operations/shifts'
import { map, of } from 'rxjs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { dialogNamed, held, recorder, renderStaff } from '../../../testing/operations-menu'
import { byText, click, findBy, hasText, PRELOAD_TIMEOUT_MS, preloadApp, type RenderedApp } from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
beforeEach(() => {
  vi.spyOn(BreakpointObserver.prototype, 'observe').mockImplementation((query) =>
    of(String(query).startsWith('(max-width')).pipe(map((matches) => ({ matches, breakpoints: {} }))),
  )
})
afterEach(() => {
  vi.restoreAllMocks()
})

const line = { id: 'l-1', lineNo: 1, variantId: 'v-1', itemName: 'Cà phê đen', variantName: 'M', quantity: 1, amountVnd: 25_000n }
const order = (version: bigint, lines: object[]) => ({
  order: { id: 'o-1', branchId: 'b-1', ticket: 12, version, totalVnd: 25_000n * BigInt(lines.length), lines },
})

async function phone(url = '/pos/Q1', server: { add?: () => Promise<object>; read?: object } = {}) {
  const { sent, answer } = recorder()
  const codes = [P.branchesRead, P.menuRead, P.shiftsRead, P.ordersRead, P.ordersCreate, P.paymentsCollect, P.ordersPrepare]
  const app = await renderStaff(url, { global: codes }, (router) => {
    router.service(ShiftService, {
      getCurrentShift: () => ({ shift: { id: 's-1', branchId: 'b-1', participantIds: ['u-1'], version: 1n } }),
    })
    router.service(MenuService, {
      getBranchMenu: () => ({
        menu: {
          branchId: 'b-1',
          categories: [
            {
              categoryId: 'c-1',
              name: 'Đồ uống',
              items: [{ itemId: 'i-1', name: 'Cà phê đen', variants: [{ variantId: 'v-1', name: 'M', priceVnd: 25_000n }] }],
            },
          ],
        },
      }),
    })
    router.service(OrderService, {
      createOrder: answer('order', order(1n, [])),
      addOrderLine: server.add ?? answer('line', order(2n, [line])),
      getOrder: answer('read', server.read ?? order(2n, [line])),
      listActiveOrders: () => ({ orders: [] }),
    })
  })
  // The harness leaves the browser's Back unheard until asked.
  TestBed.inject(Router).setUpLocationChangeListener()
  return { app, sent }
}

const bar = (app: RenderedApp) => app.root.querySelector<HTMLElement>('[data-testid="order-bar"]')
const url = () => TestBed.inject(Location).path()
const back = async (app: RenderedApp) => {
  TestBed.inject(Location).back()
  await app.stable()
}
const tooSmall = (app: RenderedApp) => hasText(app.root, 'Màn hình quá nhỏ')

describe('the counter on a tablet', () => {
  it('leaves the menu usable while the lines are open', async () => {
    vi.spyOn(BreakpointObserver.prototype, 'observe').mockReturnValue(of({ matches: false, breakpoints: {} }))
    const { app } = await phone('/pos/Q1?order=o-1')
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Xem đơn')))
    expect(app.root.querySelector('section[aria-label="Thực đơn"]')?.hasAttribute('inert')).toBe(false)
  })
})

describe('the counter on a phone', () => {
  it('is offered for selling, not for preparation', async () => {
    const selling = await phone()
    await findBy(selling.app, () => byText(selling.app.root, 'button', /^Cà phê đen/))
    expect(tooSmall(selling.app)).toBe(false)
    TestBed.resetTestingModule()
    const preparing = await phone('/pos/Q1/preparation')
    await findBy(preparing.app, () => {
      expect(tooSmall(preparing.app)).toBe(true)
    })
  })

  it('confirms what was recorded and on which ticket, in a bar with the count and the total', async () => {
    const { app } = await phone()
    await click(app, await findBy(app, () => byText(app.root, 'button', /^Cà phê đen/)))
    const dialog = await findBy(app, () => dialogNamed(app, 'Cà phê đen'))
    expect(url()).toContain('view=item')
    await click(app, byText(dialog.parentElement ?? dialog, 'button', 'Thêm 1 × Cà phê đen · M'))
    await findBy(app, () => {
      expect(hasText(bar(app) ?? app.root, 'Đã thêm 1 × Cà phê đen · M vào vé 12')).toBe(true)
      expect(hasText(bar(app) ?? app.root, 'Vé 12 · 1 món')).toBe(true)
      expect(hasText(bar(app) ?? app.root, '25.000')).toBe(true)
      // The sheet is gone, and the order the line created stays in the address.
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
      expect(url()).toBe('/pos/Q1?order=o-1')
    })
  })

  it('closes the add sheet on Back and stays on the counter', async () => {
    const { app, sent } = await phone()
    await click(app, await findBy(app, () => byText(app.root, 'button', /^Cà phê đen/)))
    await findBy(app, () => dialogNamed(app, 'Cà phê đen'))
    // Back once the sheet has its history entry.
    await findBy(app, () => {
      expect(url()).toContain('view=item')
    })
    await back(app)
    await findBy(app, () => {
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
      expect(url()).toBe('/pos/Q1')
    })
    expect(sent['line']).toBeUndefined()
  })

  it('keeps the sheet of a line on its way when Back is pressed', async () => {
    const adding = held(order(2n, [line]))
    const { app } = await phone('/pos/Q1', { add: adding.answer })
    await click(app, await findBy(app, () => byText(app.root, 'button', /^Cà phê đen/)))
    const dialog = await findBy(app, () => dialogNamed(app, 'Cà phê đen'))
    await click(app, byText(dialog.parentElement ?? dialog, 'button', 'Thêm 1 × Cà phê đen · M'))
    await back(app)
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    adding.release()
    await findBy(app, () => {
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
    })
  })

  it('starts a new order from a paid one with a single step', async () => {
    const paid = order(3n, [line])
    const { app, sent } = await phone('/pos/Q1?order=o-1', { read: { order: { ...paid.order, paymentStatus: 2 } } })
    await findBy(app, () => {
      expect(hasText(bar(app) ?? app.root, 'Vé 12')).toBe(true)
    })
    await click(app, byText(app.root, 'button', /^Cà phê đen/))
    const dialog = await findBy(app, () => dialogNamed(app, 'Cà phê đen'))
    await findBy(app, () => {
      expect(url()).toBe('/pos/Q1?view=item')
    })
    await click(app, byText(dialog.parentElement ?? dialog, 'button', 'Thêm 1 × Cà phê đen · M'))
    await findBy(app, () => {
      expect(sent['order']).toHaveLength(1)
    })
  })

  it('keeps the counter when Back closes the sheet opened from a paid order', async () => {
    const paid = order(3n, [line])
    const { app } = await phone('/pos/Q1?order=o-1', { read: { order: { ...paid.order, paymentStatus: 2 } } })
    await findBy(app, () => {
      expect(hasText(bar(app) ?? app.root, 'Vé 12')).toBe(true)
    })
    await click(app, byText(app.root, 'button', /^Cà phê đen/))
    await findBy(app, () => {
      expect(url()).toBe('/pos/Q1?view=item')
    })
    await back(app)
    await findBy(app, () => {
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
      expect(url()).toBe('/pos/Q1')
    })
  })

  it('gives the sheet its history entry back when a send fails after Back', async () => {
    let fail: (() => void) | undefined
    const add = () =>
      new Promise<object>((_, reject) => {
        fail = () => {
          reject(new ConnectError('refused', Code.FailedPrecondition))
        }
      })
    const { app } = await phone('/pos/Q1', { add })
    await click(app, await findBy(app, () => byText(app.root, 'button', /^Cà phê đen/)))
    const dialog = await findBy(app, () => dialogNamed(app, 'Cà phê đen'))
    await click(app, byText(dialog.parentElement ?? dialog, 'button', 'Thêm 1 × Cà phê đen · M'))
    // The line is on its way once the server has it.
    await findBy(app, () => {
      expect(fail).toBeDefined()
    })
    await back(app)
    // The router reads the address a tick later; the order the line created is then back in it.
    await findBy(app, () => {
      expect(url()).toBe('/pos/Q1?order=o-1')
    })
    fail?.()
    await findBy(app, () => {
      expect(url()).toContain('view=item')
    })
    await back(app)
    await findBy(app, () => {
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
      expect(url()).toContain('/pos/Q1')
    })
  })

  it('opens the order over the menu, and Back returns to the menu', async () => {
    const { app } = await phone('/pos/Q1?order=o-1')
    await click(app, await findBy(app, () => byText(bar(app) ?? app.root, 'button', 'Xem đơn')))
    await findBy(app, () => {
      expect(url()).toContain('view=order')
      expect(byText(app.root, 'button', /^Thu tiền/)).toBeTruthy()
      expect(app.root.querySelector('section[aria-label="Thực đơn"]')?.hasAttribute('inert')).toBe(true)
    })
    await back(app)
    await findBy(app, () => {
      expect(url()).toBe('/pos/Q1?order=o-1')
      expect(bar(app)).not.toBeNull()
    })
  })
})
