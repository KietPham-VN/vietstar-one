import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { LineStatus, OrderService } from '@vietstar/api-client/operations/orders'
import { beforeAll, describe, expect, it } from 'vitest'
import { part, Q1, recorder, renderStaff } from '../../../testing/operations-menu'
import {
  byText,
  click,
  findBy,
  gate,
  hasText,
  openHeld,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  texts,
  whileHeld,
} from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'
import { QueryClient } from '../../core/query/query-client'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const Q2 = { ...Q1, id: 'b-2', code: 'Q2', name: 'Quận 2' }
/** One order of the branch, with one line to prepare. */
const board = (branchId: string) => ({
  id: `o-${branchId}`,
  branchId,
  ticket: branchId === 'b-1' ? 11 : 22,
  version: 1n,
  lines: [
    {
      id: `l-${branchId}`,
      lineNo: 1,
      itemName: `Món ${branchId}`,
      quantity: 1,
      status: LineStatus.CREATED,
      version: 1n,
      modifiers: [{ name: 'Ít đường' }, { name: 'Trân châu' }],
    },
  ],
})

/** A second order of the first branch. */
const second = () => {
  const order = board('b-1')
  return { ...order, id: 'o-second', ticket: 12, lines: order.lines.map((line) => ({ ...line, id: 'l-second' })) }
}

/** The order of `lineId` once its line went to `status`. */
const moved = (lineId: string, status: LineStatus, version: bigint) => {
  const order = lineId === 'l-second' ? second() : board('b-1')
  return { ...order, version, lines: order.lines.map((line) => ({ ...line, status, version })) }
}

interface Backend {
  /** The list of a branch, by its id, waits for this. */
  hold: Record<string, Promise<void> | undefined>
  fail: boolean
  empty: boolean
  pending: Promise<void> | undefined
  /** The actions succeed (they are refused otherwise). */
  moves: boolean
  /** The first branch has a second order. */
  two: boolean
  branches: Promise<void> | undefined
  branchesFail: boolean
}

/** Renders `url` over a backend that starts as `initial` and changes with `state`. */
async function open(initial: Partial<Backend> = {}, url = '/pos/Q1/preparation') {
  const { sent, answer } = recorder()
  const state: Backend = {
    hold: {},
    fail: false,
    empty: false,
    pending: undefined,
    moves: false,
    two: false,
    branches: undefined,
    branchesFail: false,
    ...initial,
  }
  const app = await renderStaff(url, { global: [P.branchesRead, P.ordersRead, P.ordersPrepare] }, (router) => {
    router.service(BranchService, {
      listBranches: async (request) => {
        answer('branches', undefined)(request)
        const { branchesFail } = state
        await state.branches
        if (branchesFail) throw new ConnectError('internal', Code.Internal)
        return { branches: [Q1, Q2] }
      },
    })
    router.service(OrderService, {
      listActiveOrders: async ({ branchId }) => {
        answer('list', undefined)(branchId)
        const { fail } = state
        await state.hold[branchId]
        if (fail) throw new ConnectError('internal', Code.Internal)
        return { orders: state.empty ? [] : [board(branchId), ...(state.two ? [second()] : [])] }
      },
      markLinePrepared: async (request) => {
        answer('prepared', undefined)(request.lineId)
        await state.pending
        if (!state.moves) throw new ConnectError('changed', Code.FailedPrecondition)
        return { order: moved(request.lineId, LineStatus.PREPARED, 2n) }
      },
      markLineServed: (request) => {
        answer('served', undefined)(request.lineId)
        return { order: moved(request.lineId, LineStatus.SERVED, 3n) }
      },
    })
  })
  return { app, sent, state, finish: () => byText(app.root, 'button', 'Pha xong') as HTMLButtonElement }
}

async function preparation(initial: Partial<Backend> = {}) {
  const opened = await open(initial)
  await findBy(opened.app, () => {
    expect(hasText(opened.app.root, 'Vé 11')).toBe(true)
  })
  return opened
}

const EMPTY = 'Không có món nào cần pha'

describe('the preparation list', () => {
  it('shows nothing of a branch once another is chosen, and gives no late refusal to it', async () => {
    const { app, state, finish } = await preparation()
    const [refusal, second] = [gate(), gate()]
    state.pending = refusal.promise
    state.hold['b-2'] = second.promise
    finish().click()
    void TestBed.inject(Router).navigateByUrl('/pos/Q2/preparation')
    await whileHeld(app, () => {
      expect(app.root.querySelector('.vs-skeleton, vs-loading-state')).not.toBeNull()
    })
    expect(hasText(app.root, 'Vé 11')).toBe(false)
    // How many there are is not known yet: the filters give no number.
    expect(texts(app.root, '[aria-label="Lọc theo trạng thái"] button')).toEqual(['Tất cả', 'Chờ pha', 'Chờ giao'])
    expect(hasText(app.root, 'Cập nhật')).toBe(false)
    second.open()
    await findBy(app, () => {
      expect([hasText(app.root, 'Vé 22'), hasText(app.root, 'Vé 11')]).toEqual([true, false])
    })
    refusal.open()
    await findBy(app, () => {
      expect(finish().disabled).toBe(false)
    })
    expect(app.root.querySelector('vs-error-alert')).toBeNull()
  })

  it('takes no action on an old list, and reads it again on request', async () => {
    const { app, sent, state, finish } = await preparation()
    state.fail = true
    await click(app, byText(app.root, 'button', 'Làm mới'))
    const notice = await findBy(app, () => byText(app.root, 'vs-outdated-notice', /Chưa cập nhật được/))
    expect([hasText(app.root, 'Vé 11'), finish().disabled]).toEqual([true, true])
    state.fail = false
    await click(app, byText(notice, 'button', 'Thử lại'))
    await findBy(app, () => {
      expect(finish().disabled).toBe(false)
    })
    expect(sent['prepared']).toBeUndefined()
    expect(sent['list']).toHaveLength(3)
  })

  it('takes one step for two taps 400 ms apart, and the next step a moment later', async () => {
    const { app, sent, finish } = await preparation({ moves: true })
    const card = () => part(app.root, 'ul[aria-label="Món cần pha"] > li')
    const button = () => part(card(), 'button') as HTMLButtonElement
    const look = finish().className
    await click(app, finish())
    await findBy(app, () => byText(card(), 'button', 'Đã giao khách'))
    await new Promise((resolve) => setTimeout(resolve, 400))
    await click(app, button())
    expect([sent['prepared']?.length, sent['served']]).toEqual([1, undefined])
    expect(button().className, 'another step looks different').not.toBe(look)
    await findBy(app, () => {
      expect(button().disabled).toBe(false)
    })
    await click(app, button())
    await findBy(app, () => byText(card(), 'vs-preparation-tag', 'Đã giao khách'))
    expect(sent['served']).toHaveLength(1)
  })

  it('keeps a card waiting its second when another card moves meanwhile', async () => {
    const { app } = await preparation({ moves: true, two: true })
    const button = (index: number) => {
      const cards = app.root.querySelectorAll('ul[aria-label="Món cần pha"] > li')
      return part(cards[index] ?? app.root, 'button') as HTMLButtonElement
    }
    await click(app, button(0))
    await findBy(app, () => {
      expect(button(0).textContent.trim()).toBe('Đã giao khách')
    })
    await click(app, button(1))
    await findBy(app, () => {
      expect(button(1).textContent.trim()).toBe('Đã giao khách')
    })
    expect([button(0).disabled, button(1).disabled]).toEqual([true, true])
    await findBy(app, () => {
      expect([button(0).disabled, button(1).disabled]).toEqual([false, false])
    })
  })

  it('shows that it is loading, not an empty list, until the branches answered', async () => {
    const branches = gate()
    const { app } = await open({ branches: branches.promise }, '/403')
    await openHeld(app, '/pos/Q1/preparation', () => {
      expect(app.root.querySelector('vs-preparation-page vs-loading-state')).not.toBeNull()
    })
    expect(hasText(app.root, EMPTY)).toBe(false)
    branches.open()
    await findBy(app, () => byText(app.root, 'button', 'Tất cả (1)'))
  })

  it('says that the branches could not be loaded, and loads them again on request', async () => {
    const { app, sent, state } = await open({ branchesFail: true })
    const error = await findBy(app, () => byText(app.root, 'vs-preparation-page vs-error-state', /Không thể tải dữ liệu/))
    expect([hasText(app.root, EMPTY), sent['list']]).toEqual([false, undefined])
    const asked = sent['branches']?.length ?? 0
    state.branchesFail = false
    await click(app, byText(error, 'button', 'Thử lại'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Vé 11')).toBe(true)
    })
    expect(sent['branches']).toHaveLength(asked + 1)
  })

  it('reads the branches again too with "Làm mới" once they could not be', async () => {
    const { app, sent, state } = await preparation()
    await click(app, byText(app.root, 'button', 'Làm mới'))
    const asked = sent['branches']?.length ?? 0
    expect(asked, 'branches that answered are not asked for again').toBe(1)
    state.branchesFail = true
    TestBed.inject(QueryClient).invalidate(BranchService)
    await findBy(app, () => byText(app.root, 'vs-outdated-notice', /Chưa cập nhật được/))
    const failed = sent['branches']?.length ?? 0
    state.branchesFail = false
    await click(app, byText(app.root, 'button', 'Làm mới'))
    await findBy(app, () => {
      expect(app.root.querySelector('vs-outdated-notice')).toBeNull()
    })
    expect(sent['branches']).toHaveLength(failed + 1)
  })

  it('shows the empty list, with its numbers, once the server answered that nothing waits', async () => {
    const { app } = await open({ empty: true })
    await findBy(app, () => {
      expect(hasText(app.root, EMPTY)).toBe(true)
    })
    expect(byText(app.root, 'button', 'Tất cả (0)')).toBeTruthy()
  })

  it('names on the card the modifiers to prepare', async () => {
    const { app } = await preparation()
    expect(part(app.root, 'ul[aria-label="Món cần pha"] > li').textContent).toContain('Ít đường, Trân châu')
  })
})
