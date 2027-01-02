import { Code, ConnectError } from '@connectrpc/connect'
import { describe, expect, it, vi } from 'vitest'
import { blocker, outcomeOf, type PendingSubmission, PendingStore, RECOVERY_WINDOW_MS, stageOf } from './pending-submission'

const NOW = 1_800_000_000_000

const record: PendingSubmission = {
  v: 1,
  id: 'op-1',
  createdAt: NOW,
  userId: 'u-1',
  branchId: 'b-1',
  branchCode: 'Q1',
  shiftId: 's-1',
  orderKey: 'k-order',
  lineKey: 'k-line',
  line: { variantId: 'v-1', quantity: 2, note: 'ít đá', modifierIds: ['m-1'] },
  label: '2 × Cà phê sữa · M',
}

const context = { userId: 'u-1', branchId: 'b-1', shiftId: 's-1', allowed: true, now: NOW }

describe('the pending submission record', () => {
  it('is creating the order until it knows the order', () => {
    expect(stageOf(record)).toBe('CREATING_ORDER')
    expect(stageOf({ ...record, orderId: 'o-1' })).toBe('ADDING_LINE')
  })

  it('survives a round trip through the tab storage and is removed on clear', () => {
    const store = new PendingStore()
    expect(store.save(record)).toBe(true)
    expect(new PendingStore().read()).toEqual({ pending: record, corrupt: false })
    store.clear()
    expect(store.read()).toEqual({ corrupt: false })
  })

  it.each(['{', '{"v":2}', 'null', JSON.stringify({ ...record, lineKey: 7 }), JSON.stringify({ ...record, line: {} })])(
    'reports %s as unreadable and removes it',
    (stored) => {
      sessionStorage.setItem('vs.pos.pending', stored)
      expect(new PendingStore().read()).toEqual({ corrupt: true })
      expect(sessionStorage.getItem('vs.pos.pending')).toBeNull()
    },
  )

  it('never throws, and says so when nothing could be saved', () => {
    const full = () => {
      throw new DOMException('full', 'QuotaExceededError')
    }
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(full)
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(full)
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(full)
    const store = new PendingStore()
    expect(store.save(record)).toBe(false)
    expect(store.read()).toEqual({ corrupt: false })
    expect(() => {
      store.clear()
    }).not.toThrow()
    for (const spy of [set, get, remove]) spy.mockRestore()
  })
})

describe('what stops a pending submission from being sent again', () => {
  it('nothing in the same context within the window', () => {
    expect(blocker(record, context)).toBeUndefined()
    expect(blocker(record, { ...context, now: NOW + RECOVERY_WINDOW_MS - 1 })).toBeUndefined()
  })

  it.each([
    ['expired', { now: NOW + RECOVERY_WINDOW_MS }],
    // A clock set back makes the age unknown, so it counts as too old.
    ['expired', { now: NOW - 120_000 }],
    ['user', { userId: 'u-2' }],
    ['branch', { branchId: 'b-2' }],
    ['shift', { shiftId: 's-2' }],
    ['shift', { shiftId: undefined }],
    ['permission', { allowed: false }],
  ] as const)('%s: %o', (reason, change) => {
    expect(blocker(record, { ...context, ...change })).toBe(reason)
  })
})

describe('what an error says about the outcome', () => {
  it.each([
    [Code.Unavailable, false, 'unknown'],
    [Code.DeadlineExceeded, false, 'unknown'],
    [Code.Internal, false, 'unknown'],
    [Code.Unknown, false, 'unknown'],
    [Code.Canceled, false, 'unknown'],
    [Code.FailedPrecondition, false, 'rejected'],
    [Code.InvalidArgument, true, 'rejected'],
    [Code.NotFound, true, 'rejected'],
    [Code.Aborted, true, 'unknown'],
    [Code.AlreadyExists, false, 'conflict'],
    [Code.Unauthenticated, false, 'signed-out'],
    [Code.PermissionDenied, false, 'rejected'],
    [Code.ResourceExhausted, false, 'rejected'],
    // On a resend these are checked before the receipt, so they say nothing about the first send.
    [Code.PermissionDenied, true, 'unknown'],
    [Code.ResourceExhausted, true, 'unknown'],
  ] as const)('code %s, resend %s: %s', (code, resend, outcome) => {
    expect(outcomeOf(new ConnectError('x', code), resend)).toBe(outcome)
  })
})
