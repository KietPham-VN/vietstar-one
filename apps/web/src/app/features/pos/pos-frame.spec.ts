import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { ShiftService } from '@vietstar/api-client/operations/shifts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { refused, renderStaff } from '../../../testing/operations-menu'
import { findBy, hasText, PRELOAD_TIMEOUT_MS, preloadApp, type RenderedApp } from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

beforeEach(() => {
  // 00:30 on 20/12/2026 at the branch, still 19/12 in UTC.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-19T17:30:00Z') })
})
afterEach(() => {
  vi.useRealTimers()
})

function counter(getCurrentShift: () => object): Promise<RenderedApp> {
  return renderStaff('/pos/Q1', { global: [P.branchesRead, P.menuRead, P.shiftsRead, P.ordersRead, P.ordersCreate] }, (router) => {
    router.service(ShiftService, { getCurrentShift })
    router.service(MenuService, { getBranchMenu: () => ({ menu: { branchId: 'b-1', categories: [] } }) })
  })
}
const shift = (openedAt: string) => ({
  shift: { id: 's-1', branchId: 'b-1', participantIds: ['u-1'], version: 1n, openedAt: timestampFromDate(new Date(openedAt)) },
})
const shown = (app: RenderedApp) => app.root.querySelector('[data-testid="pos-shift"]')?.textContent.trim()

describe('the POS bar', () => {
  it('names the branch, the employee and the day a shift that passed midnight started', async () => {
    const app = await counter(() => shift('2026-12-19T14:15:00Z'))
    await findBy(app, () => {
      expect(shown(app)).toBe('Ca mở hôm qua, 21:15 (19/12/2026)')
    })
    const identity = app.root.querySelector('[data-testid="pos-identity"]')
    expect(hasText(identity ?? app.root, 'Quận 1 (Q1) Nhân viên: Admin')).toBe(true)
    // Nothing is cut: a counter has no way to rest a pointer on it, and a keyboard does not stop at plain text.
    // jsdom has no layout, so this looks for the classes that cut a text.
    const cutting = ['truncate', 'overflow-hidden', 'overflow-clip', 'whitespace-nowrap', 'text-nowrap', 'text-ellipsis', 'line-clamp-']
    const classes = [identity, ...(identity?.querySelectorAll('*:not(.sr-only)') ?? [])].flatMap((element) => [
      ...(element?.classList ?? []),
    ])
    expect(classes.length).toBeGreaterThan(0)
    expect(classes.filter((name) => cutting.some((each) => name.split(':').at(-1)?.startsWith(each)))).toEqual([])
  })

  it('says when the branch has no open shift', async () => {
    const app = await counter(() => ({}))
    await findBy(app, () => {
      expect(shown(app)).toBe('Chưa mở ca')
    })
  })

  it('does not claim that there is no shift when it could not be read', async () => {
    const app = await counter(refused(Code.Internal))
    await findBy(app, () => {
      expect(app.root.querySelector('vs-error-state')).not.toBeNull()
    })
    expect(shown(app)).toBeUndefined()
  })
})
