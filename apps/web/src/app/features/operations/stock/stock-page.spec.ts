import { Code, ConnectError, type ConnectRouter } from '@connectrpc/connect'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { InventoryService, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Q1, renderStaff } from '../../../../testing/operations-menu'
import {
  allByText,
  byText,
  click,
  fieldByLabel,
  findBy,
  gate,
  hasText,
  openHeld,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  tableByCaption,
  texts,
  waiting,
  whileHeld,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
beforeEach(() => {
  localStorage.clear()
})

const COFFEE = {
  ingredientId: 'g-1',
  ingredientName: 'Cà phê hạt',
  baseUnit: BaseUnit.GRAM,
  quantity: { milli: 1_840_000n },
  negative: false,
}
const BALANCES = { balances: [COFFEE] }

/** The stock page with an answer held for each of its three loads; `calls` are the requests, in order. */
async function heldStock() {
  const held = { branches: gate(), balances: gate(), movements: gate() }
  const calls: string[] = []
  const failing = new Set<string>()
  const answer = async <T>(name: keyof typeof held, response: T): Promise<T> => {
    calls.push(name)
    await held[name].promise
    if (failing.has(name)) throw new ConnectError('internal', Code.Internal)
    return response
  }
  const app = await renderStaff('/dashboard', { global: [P.branchesRead, P.stockRead, P.stockReceive] }, (router: ConnectRouter) => {
    router.service(BranchService, { listBranches: () => answer('branches', { branches: [Q1] }) })
    router.service(InventoryService, {
      listStockBalances: () => answer('balances', BALANCES),
      listStockMovements: () =>
        answer('movements', {
          movements: [{ id: 'm-1', ingredientId: 'g-1', type: StockMovementType.RECEIPT, quantity: { milli: 5_000n } }],
        }),
    })
  })
  await openHeld(app, '/operations/stock?branch=Q1', waiting(app))
  return { app, held, calls, failing }
}

const field = (app: RenderedApp, label: string) => fieldByLabel(app.root, label) as HTMLSelectElement
const headers = (root: ParentNode) => texts(root, 'thead th')

describe('the stock page while it loads', () => {
  it('has its structure from the start and fills each part in on its own', async () => {
    const { app, held, calls } = await heldStock()
    const branch = field(app, 'Chi nhánh')
    const type = field(app, 'Loại')
    expect([branch.disabled, field(app, 'Nguyên liệu').disabled, type.disabled]).toEqual([true, true, false])
    expect(texts(app.root, 'h2')).toEqual(['Tồn kho hiện tại', 'Lịch sử kho'])
    const [balances, movements] = [...app.root.querySelectorAll('vs-table-placeholder')]
    if (!balances || !movements) throw new Error('no placeholders')
    const pendingHeaders = [headers(balances), headers(movements)]
    // Nothing invented, and nothing to press where the data will be.
    expect([balances, movements].map((table) => texts(table, 'tbody').join(''))).toEqual(['', ''])
    expect(app.root.querySelector('vs-loading-frame button, vs-loading-frame a')).toBeNull()
    expect(allByText(app.root, 'a', 'Nhập kho')).toHaveLength(0)

    held.branches.open()
    await whileHeld(app, () => {
      expect([branch.disabled, branch.value]).toEqual([false, 'Q1'])
    })
    byText(app.root, 'a', 'Nhập kho')
    expect(app.root.contains(balances)).toBe(true)

    held.balances.open()
    await whileHeld(app, () => {
      expect(field(app, 'Nguyên liệu').value).toBe('g-1')
    })
    // The same controls all along, and the history still waits.
    expect(field(app, 'Chi nhánh')).toBe(branch)
    expect(field(app, 'Loại')).toBe(type)
    expect(app.root.contains(movements)).toBe(true)

    held.movements.open()
    const history = await findBy(app, () => tableByCaption(app.root, 'Lịch sử kho'))
    expect(calls).toEqual(['branches', 'balances', 'movements'])
    expect(headers(history)).toEqual(pendingHeaders[1])
    // The last column of the balances is named for assistive technology only.
    expect(headers(tableByCaption(app.root, 'Tồn kho hiện tại'))).toEqual(pendingHeaders[0]?.with(3, 'Lịch sử'))
  })

  it('keeps the branch in place when the balances fail, and asks only for them again', async () => {
    const { app, held, calls, failing } = await heldStock()
    failing.add('balances')
    for (const { open } of Object.values(held)) open()
    await findBy(app, () => byText(app.root, 'button', 'Thử lại'))
    expect(field(app, 'Chi nhánh').value).toBe('Q1')
    expect(hasText(app.root, 'Chi nhánh chưa có tồn kho')).toBe(false)
    failing.clear()
    await click(app, byText(app.root, 'button', 'Thử lại'))
    await findBy(app, () => tableByCaption(app.root, 'Lịch sử kho'))
    expect(calls).toEqual(['branches', 'balances', 'balances', 'movements'])
  })

  it('asks only for the movements again when they fail', async () => {
    const { app, held, calls, failing } = await heldStock()
    failing.add('movements')
    for (const { open } of Object.values(held)) open()
    await findBy(app, () => byText(app.root, 'button', 'Thử lại'))
    tableByCaption(app.root, 'Tồn kho hiện tại')
    failing.clear()
    await click(app, byText(app.root, 'button', 'Thử lại'))
    await findBy(app, () => tableByCaption(app.root, 'Lịch sử kho'))
    expect(calls).toEqual(['branches', 'balances', 'movements', 'movements'])
  })

  it('shows the failure of the branches in the page, not an empty choice', async () => {
    const { app, held, failing, calls } = await heldStock()
    failing.add('branches')
    held.branches.open()
    await findBy(app, () => byText(app.root, 'button', 'Thử lại'))
    expect(field(app, 'Chi nhánh').disabled).toBe(true)
    expect(hasText(app.root, 'Không có chi nhánh để làm việc')).toBe(false)
    failing.clear()
    held.balances.open()
    held.movements.open()
    await click(app, byText(app.root, 'button', 'Thử lại'))
    await findBy(app, () => tableByCaption(app.root, 'Lịch sử kho'))
    expect(calls).toEqual(['branches', 'branches', 'balances', 'movements'])
  })
})

describe('choosing the ingredient whose history is shown', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** The page with two ingredients, its history ending `below` px under the edge of the window. */
  async function twoIngredients(below: number) {
    const app = await renderStaff('/operations/stock?branch=Q1', { global: [P.branchesRead, P.stockRead] }, (router) =>
      router.service(InventoryService, {
        listStockBalances: () => ({ balances: [COFFEE, { ...COFFEE, ingredientId: 'g-2', ingredientName: 'Đá viên' }] }),
        listStockMovements: () => ({ movements: [] }),
      }),
    )
    const table = await findBy(app, () => tableByCaption(app.root, 'Tồn kho hiện tại'))
    const history = app.root.querySelector('section[aria-labelledby="movements-title"]')
    if (!history) throw new Error('no history')
    vi.spyOn(history, 'getBoundingClientRect').mockReturnValue({ bottom: window.innerHeight + below } as DOMRect)
    const scrolled = vi.spyOn(history, 'scrollIntoView')
    const marked = () => texts(table, 'tr.bg-primary-container td:first-child')
    return { app, scrolled, marked }
  }

  it('brings the history into view and marks the row', async () => {
    const { app, scrolled, marked } = await twoIngredients(1)
    expect(marked()).toEqual(['Cà phê hạt'])
    await click(app, byText(app.root, 'button', 'Xem lịch sử kho của Đá viên'))
    await findBy(app, () => {
      expect(marked()).toEqual(['Đá viên'])
    })
    expect(scrolled).toHaveBeenCalledTimes(1)
    // Also for the ingredient already shown: the press is always answered.
    await click(app, byText(app.root, 'button', 'Xem lịch sử kho của Đá viên'))
    expect(scrolled).toHaveBeenCalledTimes(2)
  })

  it('does not move a page that shows the whole history already', async () => {
    const { app, scrolled, marked } = await twoIngredients(0)
    await click(app, byText(app.root, 'button', 'Xem lịch sử kho của Đá viên'))
    await findBy(app, () => {
      expect(marked()).toEqual(['Đá viên'])
    })
    expect(scrolled).not.toHaveBeenCalled()
  })
})

describe('an empty stock history', () => {
  async function emptyHistory(path: string) {
    const app = await renderStaff(path, { global: [P.branchesRead, P.stockRead] }, (router) =>
      router.service(InventoryService, { listStockBalances: () => BALANCES, listStockMovements: () => ({ movements: [] }) }),
    )
    return app
  }

  it('is told apart from filters that match nothing', async () => {
    const none = await emptyHistory('/operations/stock?branch=Q1')
    await findBy(none, () => {
      expect(hasText(none.root, 'Chưa có biến động kho')).toBe(true)
    })
  })

  it('names the filters when they match nothing', async () => {
    const filtered = await emptyHistory('/operations/stock?branch=Q1&type=receipt')
    await findBy(filtered, () => {
      expect(hasText(filtered.root, 'Không có biến động kho phù hợp với bộ lọc')).toBe(true)
    })
  })
})
