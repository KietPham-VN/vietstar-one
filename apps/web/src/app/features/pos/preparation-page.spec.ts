import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { LineStatus, OrderService } from '@vietstar/api-client/operations/orders'
import { beforeAll, describe, expect, it } from 'vitest'
import { Q1, recorder, renderStaff } from '../../../testing/operations-menu'
import { byText, click, findBy, gate, hasText, PRELOAD_TIMEOUT_MS, preloadApp, whileHeld } from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const Q2 = { ...Q1, id: 'b-2', code: 'Q2', name: 'Quận 2' }
/** One order of the branch, with one line to prepare. */
const board = (branchId: string) => ({
  id: `o-${branchId}`,
  branchId,
  ticket: branchId === 'b-1' ? 11 : 22,
  version: 1n,
  lines: [{ id: `l-${branchId}`, lineNo: 1, itemName: `Món ${branchId}`, quantity: 1, status: LineStatus.CREATED, version: 1n }],
})

async function preparation() {
  const { sent, answer } = recorder()
  const state = { hold: {} as Record<string, Promise<void> | undefined>, fail: false, start: undefined as Promise<void> | undefined }
  const app = await renderStaff('/pos/Q1/preparation', { global: [P.branchesRead, P.ordersRead, P.ordersPrepare] }, (router) => {
    router.service(BranchService, { listBranches: () => ({ branches: [Q1, Q2] }) })
    router.service(OrderService, {
      listActiveOrders: async ({ branchId }) => {
        answer('list', undefined)(branchId)
        const { fail } = state
        await state.hold[branchId]
        if (fail) throw new ConnectError('internal', Code.Internal)
        return { orders: [board(branchId)] }
      },
      startLinePreparation: async (request) => {
        answer('start', undefined)(request.lineId)
        await state.start
        throw new ConnectError('changed', Code.FailedPrecondition)
      },
    })
  })
  await findBy(app, () => {
    expect(hasText(app.root, 'Vé 11')).toBe(true)
  })
  return { app, sent, state, start: () => byText(app.root, 'button', 'Bắt đầu pha') as HTMLButtonElement }
}

describe('the preparation list', () => {
  it('shows nothing of a branch once another is chosen, and gives no late refusal to it', async () => {
    const { app, state, start } = await preparation()
    const [refusal, second] = [gate(), gate()]
    state.start = refusal.promise
    state.hold['b-2'] = second.promise
    start().click()
    void TestBed.inject(Router).navigateByUrl('/pos/Q2/preparation')
    await whileHeld(app, () => {
      expect(app.root.querySelector('.vs-skeleton, vs-loading-state')).not.toBeNull()
    })
    expect(hasText(app.root, 'Vé 11')).toBe(false)
    expect(byText(app.root, 'button', 'Tất cả (0)')).toBeTruthy()
    second.open()
    await findBy(app, () => {
      expect([hasText(app.root, 'Vé 22'), hasText(app.root, 'Vé 11')]).toEqual([true, false])
    })
    refusal.open()
    await findBy(app, () => {
      expect(start().disabled).toBe(false)
    })
    expect(app.root.querySelector('vs-error-alert')).toBeNull()
  })

  it('takes no action on an old list, and reads it again on request', async () => {
    const { app, sent, state, start } = await preparation()
    state.fail = true
    await click(app, byText(app.root, 'button', 'Làm mới'))
    const notice = await findBy(app, () => byText(app.root, 'vs-outdated-notice', /Chưa cập nhật được/))
    expect([hasText(app.root, 'Vé 11'), start().disabled]).toEqual([true, true])
    state.fail = false
    await click(app, byText(notice, 'button', 'Thử lại'))
    await findBy(app, () => {
      expect(start().disabled).toBe(false)
    })
    expect(sent['start']).toBeUndefined()
    expect(sent['list']).toHaveLength(3)
  })
})
