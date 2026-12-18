import { create } from '@bufbuild/protobuf'
import { BranchMenuItemSchema } from '@vietstar/api-client/operations/menu'
import { LineStatus, type Order, OrderSchema, PaymentStatus } from '@vietstar/api-client/operations/orders'
import { describe, expect, it } from 'vitest'
import { initialSize } from './add-item-dialog'
import { digitsValue, expectedChange, pressKey, quickAmounts } from './cash'
import { matches } from './order-screen'
import { applyOrder, freshBoard, mergeBoard, waitingMinutes } from './prep-board'

describe('cash at the counter', () => {
  it('builds an amount from the number pad without leading zeros or overflow', () => {
    let digits = ''
    for (const key of ['0', '1', '000', '00']) digits = pressKey(digits, key)
    expect(digits).toBe('100000')
    expect(pressKey(digits, 'back')).toBe('10000')
    expect(pressKey('', 'back')).toBe('')
    expect(pressKey('12345678901', '1')).toBe('12345678901')
    expect(digitsValue('')).toBeNull()
    expect(digitsValue('500000')).toBe(500_000n)
  })

  it('offers round amounts above the total and the change to expect', () => {
    expect(quickAmounts(58_000n)).toEqual([60_000n, 100_000n, 200_000n])
    expect(quickAmounts(100_000n)).toEqual([200_000n, 500_000n])
    expect(expectedChange(58_000n, 100_000n)).toBe(42_000n)
    expect(expectedChange(58_000n, 58_000n)).toBe(0n)
    expect(expectedChange(58_000n, 50_000n)).toBeNull()
    expect(expectedChange(58_000n, null)).toBeNull()
  })
})

describe('add-item defaults', () => {
  const item = (...names: string[]) =>
    create(BranchMenuItemSchema, {
      itemId: 'i',
      name: 'Cà phê sữa đá',
      variants: names.map((name, i) => ({ variantId: `v${i}`, name, priceVnd: 29_000n })),
    })

  it('chooses a size only when it is unambiguous', () => {
    expect(initialSize(item(''), undefined)).toBe('v0')
    expect(initialSize(item('M', 'L'), undefined)).toBeUndefined()
    expect(initialSize(item('M', 'L'), 'v1')).toBe('v1')
    expect(initialSize(item('M', 'L'), 'gone')).toBeUndefined()
  })

  it('finds items by any word, ignoring case and diacritics', () => {
    expect(matches('Cà phê sữa đá', 'ca phe')).toBe(true)
    expect(matches('Cà phê sữa đá', 'SUA DA')).toBe(true)
    expect(matches('Cà phê sữa đá', 'trà')).toBe(false)
    expect(matches('Trà đào', '')).toBe(true)
  })
})

describe('preparation board', () => {
  const order = (id: string, ticket: number, lines: [string, LineStatus, bigint][], payment = PaymentStatus.UNPAID): Order =>
    create(OrderSchema, {
      id,
      ticket,
      paymentStatus: payment,
      createdAt: { seconds: 1_000n },
      lines: lines.map(([lineId, status, version], i) => ({ id: lineId, lineNo: i + 1, itemName: 'Cà phê', quantity: 1, status, version })),
    })

  it('lists every line not yet served, oldest order first', () => {
    const board = freshBoard([
      order('o1', 1, [
        ['a', LineStatus.CREATED, 1n],
        ['b', LineStatus.SERVED, 4n],
      ]),
      order('o2', 2, [['c', LineStatus.PREPARED, 3n]]),
    ])
    expect(board.map((card) => card.lineId)).toEqual(['a', 'c'])
  })

  it('keeps cards in place, marks changes made elsewhere and appends new lines', () => {
    const current = freshBoard([order('o1', 1, [['a', LineStatus.CREATED, 1n]]), order('o2', 2, [['b', LineStatus.CREATED, 1n]])])
    const next = mergeBoard(
      current,
      [order('o2', 2, [['b', LineStatus.PREPARING, 2n]]), order('o3', 3, [['c', LineStatus.CREATED, 1n]])],
      new Map(),
    )
    expect(next.map((card) => [card.lineId, card.changedElsewhere])).toEqual([
      ['a', true],
      ['b', true],
      ['c', false],
    ])
    expect(next[1]?.status).toBe(LineStatus.CREATED)
  })

  it('does not mark what this screen did itself', () => {
    const current = applyOrder(
      freshBoard([order('o1', 1, [['a', LineStatus.CREATED, 1n]])]),
      order('o1', 1, [['a', LineStatus.PREPARING, 2n]], PaymentStatus.PAID),
    )
    expect(current[0]).toMatchObject({ status: LineStatus.PREPARING, version: 2n, payment: PaymentStatus.PAID, changedElsewhere: false })
    const next = mergeBoard(current, [order('o1', 1, [['a', LineStatus.PREPARING, 2n]], PaymentStatus.PAID)], new Map([['a', 2n]]))
    expect(next[0]?.changedElsewhere).toBe(false)
  })

  it('counts whole minutes of waiting from the order', () => {
    expect(waitingMinutes({ seconds: 1_000n } as never, 1_000_000 + 125_000)).toBe(2)
    expect(waitingMinutes(undefined, 0)).toBe(0)
  })
})
